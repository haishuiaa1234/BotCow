"""Requirement tickets submitted from a Codex thread.

One ticket per (node, thread). With ``requirement_platform.token`` configured,
``HttpRequirementPlatform`` creates the ticket on the requirement platform
(``POST /api/v1/requirements``) and the platform's number and scoring are kept
in ``codex_requirements``. Without a token, ``LocalRequirementPlatform`` issues
a placeholder number and nothing leaves Octop. Edits and withdrawals stay local:
the platform's change endpoints are not wired yet.
"""

from __future__ import annotations

import hashlib
import json
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Protocol

import httpx

from octop.config import RequirementPlatformConfig
from octop.infra.codex_hub.mentions import RpcCaller, read_thread
from octop.infra.codex_hub.policy import NodeAccess
from octop.infra.codex_hub.requirement_draft import (
    CRITERIA_MAX,
    DESCRIPTION_MAX,
    TITLE_MAX,
    extract_draft,
)
from octop.infra.codex_hub.service import CodexHubService
from octop.infra.db.repos._base import now_ts
from octop.infra.db.repos.codex_hub import CodexRequirementRow
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.utils.ulid import new_short_id

# Lifecycle shown in the dashboard, in order; ``rejected`` ends it early.
STATUSES = ("submitted", "accepted", "developing", "testing", "done", "rejected")
# Stored ``content`` = description, then this header and the acceptance criteria.
CRITERIA_HEADER = "【验收条件】"
# The platform scores synchronously before answering; that took over a minute in testing.
_TIMEOUT = 300.0


@dataclass(frozen=True)
class RequirementDraft:
    hospital_project_id: str
    title: str
    description: str
    acceptance_criteria: str = ""

    def payload(self) -> dict[str, Any]:
        body: dict[str, Any] = {
            "hospitalProjectId": self.hospital_project_id,
            "title": self.title,
            "description": self.description,
            "deliveryMode": "archive",
        }
        if self.acceptance_criteria:
            body["acceptanceCriteria"] = self.acceptance_criteria
        return body


@dataclass(frozen=True)
class PlatformReceipt:
    number: str
    scoring_passed: bool | None = None
    score: float | None = None


class RequirementPlatform(Protocol):
    async def submit(self, draft: RequirementDraft, *, idempotency_key: str) -> PlatformReceipt:
        """Create the ticket on the platform."""


class LocalRequirementPlatform:
    """Placeholder used when no platform token is configured."""

    async def submit(self, draft: RequirementDraft, *, idempotency_key: str) -> PlatformReceipt:
        day = datetime.now(UTC).strftime("%Y%m%d")
        return PlatformReceipt(number=f"REQ-{day}-{secrets.token_hex(3).upper()}")


class HttpRequirementPlatform:
    def __init__(
        self, url: str, token: str, *, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self._url = url.rstrip("/") + "/api/v1/requirements"
        self._token = token
        self._transport = transport

    async def submit(self, draft: RequirementDraft, *, idempotency_key: str) -> PlatformReceipt:
        headers = {
            "Authorization": f"Bearer {self._token}",
            "Idempotency-Key": idempotency_key,
        }
        try:
            async with httpx.AsyncClient(timeout=_TIMEOUT, transport=self._transport) as client:
                resp = await client.post(self._url, json=draft.payload(), headers=headers)
        except httpx.HTTPError as exc:
            raise _platform_error(f"{type(exc).__name__}: {exc}") from exc
        if resp.status_code not in (200, 201):
            raise _platform_error(f"HTTP {resp.status_code}: {_error_text(resp)}")
        try:
            data = resp.json()
        except ValueError as exc:
            raise _platform_error("response is not JSON") from exc
        number = data.get("requirementNo") if isinstance(data, dict) else None
        if not isinstance(number, str) or not number:
            raise _platform_error("response has no requirementNo")
        passed = data.get("scoringPassed")
        total = ((data.get("assessment") or {}).get("score") or {}).get("total")
        return PlatformReceipt(
            number=number,
            scoring_passed=passed if isinstance(passed, bool) else None,
            score=float(total) if isinstance(total, int | float) else None,
        )


def platform_from_config(cfg: RequirementPlatformConfig | None) -> RequirementPlatform:
    if cfg is not None and cfg.enabled:
        return HttpRequirementPlatform(cfg.url, cfg.token)
    return LocalRequirementPlatform()


def idempotency_key(node_id: str, thread_id: str, draft: RequirementDraft) -> str:
    """Same thread + same content → same key, so a retried submit is not duplicated."""
    digest = hashlib.sha256(
        json.dumps(draft.payload(), ensure_ascii=False, sort_keys=True).encode()
    ).hexdigest()[:24]
    return f"octop-{node_id}-{thread_id}-{digest}"[:128]


class RequirementService:
    def __init__(
        self, services: SharedServices, platform: RequirementPlatform | None = None
    ) -> None:
        self._services = services
        self._hub = CodexHubService(services)
        self._platform = platform or LocalRequirementPlatform()

    def get(self, user: User, node_id: str, thread_id: str) -> dict[str, Any] | None:
        self._hub.node_context(user, node_id)
        row = self._services.codex_hub_repo.get_requirement(node_id, thread_id)
        return self._dict(row) if row else None

    def list_for_node(self, user: User, node_id: str) -> list[dict[str, Any]]:
        """Every requirement on a machine — the session list shows their progress."""
        self._hub.node_context(user, node_id)
        return [self._dict(r) for r in self._services.codex_hub_repo.list_requirements(node_id)]

    def require_operate(self, user: User, node_id: str) -> None:
        if self._hub.node_context(user, node_id).access < NodeAccess.OPERATE:
            raise OctopError(ErrorCode.FORBIDDEN, "view-only access to this machine")

    async def draft(
        self, user: User, node_id: str, thread_id: str, relay: RpcCaller
    ) -> dict[str, list[dict[str, str]]]:
        """Candidates for each submit field, read from the thread's conversation."""
        self.require_operate(user, node_id)
        thread, turns = await read_thread(relay, node_id, thread_id)
        return extract_draft(thread if isinstance(thread, dict) else {}, turns)

    async def submit(
        self,
        user: User,
        node_id: str,
        thread_id: str,
        *,
        hospital_project_id: str,
        title: str,
        description: str,
        acceptance_criteria: str = "",
    ) -> dict[str, Any]:
        self.require_operate(user, node_id)
        repo = self._services.codex_hub_repo
        if repo.get_requirement(node_id, thread_id) is not None:
            raise OctopError(ErrorCode.CODEX_REQUIREMENT_EXISTS, "requirement already submitted")
        draft = RequirementDraft(
            hospital_project_id=_clean(hospital_project_id, 64),
            title=_clean(title, TITLE_MAX),
            description=_clean(description, DESCRIPTION_MAX),
            acceptance_criteria=(acceptance_criteria or "").strip()[:CRITERIA_MAX].strip(),
        )
        receipt = await self._platform.submit(
            draft, idempotency_key=idempotency_key(node_id, thread_id, draft)
        )
        events = [_event("submitted", user, hospital_project_id=draft.hospital_project_id)]
        if receipt.scoring_passed is not None:
            events.append(
                _event(
                    "scorePassed" if receipt.scoring_passed else "scoreRejected",
                    None,
                    score=receipt.score,
                )
            )
        row = repo.create_requirement(
            requirement_id=new_short_id(),
            number=receipt.number,
            node_id=node_id,
            thread_id=thread_id,
            title=draft.title,
            content=compose_content(draft.description, draft.acceptance_criteria),
            status="rejected" if receipt.scoring_passed is False else "submitted",
            events=json.dumps(events, ensure_ascii=False),
            created_by=user.id,
        )
        self._audit(user, "submit", row)
        return self._dict(row)

    def update(
        self, user: User, node_id: str, thread_id: str, *, title: str, content: str
    ) -> dict[str, Any]:
        self.require_operate(user, node_id)
        repo = self._services.codex_hub_repo
        row = repo.get_requirement(node_id, thread_id)
        if row is None:
            raise OctopError(ErrorCode.CODEX_REQUIREMENT_NOT_FOUND, "requirement not found")
        title, content = _clean(title, TITLE_MAX), _clean(content, DESCRIPTION_MAX)
        events = [*_events(row), _event("updated", user)]
        repo.update_requirement(
            row.requirement_id,
            title=title,
            content=content,
            events=json.dumps(events, ensure_ascii=False),
        )
        fresh = repo.get_requirement(node_id, thread_id)
        assert fresh is not None  # noqa: S101
        self._audit(user, "update", fresh)
        return self._dict(fresh)

    def withdraw(self, user: User, node_id: str, thread_id: str) -> None:
        """Remove the thread's ticket from Octop so it can be submitted again.

        The platform has no withdraw endpoint wired yet; the audit log keeps the number.
        """
        self.require_operate(user, node_id)
        repo = self._services.codex_hub_repo
        row = repo.get_requirement(node_id, thread_id)
        if row is None:
            raise OctopError(ErrorCode.CODEX_REQUIREMENT_NOT_FOUND, "requirement not found")
        repo.delete_requirement(row.requirement_id)
        self._audit(user, "withdraw", row)

    def _audit(self, user: User, action: str, row: CodexRequirementRow) -> None:
        self._services.audit_repo.write(
            actor=user.username,
            action=f"codex_hub.requirement.{action}",
            target=row.node_id,
            payload=json.dumps({"thread_id": row.thread_id, "number": row.number}),
        )

    def _dict(self, row: CodexRequirementRow) -> dict[str, Any]:
        creator = self._services.user_repo.get(row.created_by)
        return {
            "requirement_id": row.requirement_id,
            "number": row.number,
            "node_id": row.node_id,
            "thread_id": row.thread_id,
            "title": row.title,
            "content": row.content,
            "status": row.status,
            "progress": row.progress,
            "result": row.result,
            "events": _events(row),
            "created_by": creator.username if creator else None,
            "created_at": row.created_at,
            "updated_at": row.updated_at,
        }


def compose_content(description: str, acceptance_criteria: str) -> str:
    if not acceptance_criteria:
        return description
    return f"{description}\n\n{CRITERIA_HEADER}\n{acceptance_criteria}"


def _event(kind: str, user: User | None, **extra: Any) -> dict[str, Any]:
    event: dict[str, Any] = {"at": now_ts(), "kind": kind, "by": user.username if user else None}
    event.update({k: v for k, v in extra.items() if v is not None})
    return event


def _events(row: CodexRequirementRow) -> list[dict[str, Any]]:
    try:
        value = json.loads(row.events)
    except ValueError:
        return []
    return [e for e in value if isinstance(e, dict)] if isinstance(value, list) else []


def _error_text(resp: httpx.Response) -> str:
    try:
        data = resp.json()
    except ValueError:
        return resp.text[:300]
    if isinstance(data, dict):
        for key in ("message", "detail", "error", "title"):
            value = data.get(key)
            if isinstance(value, str) and value:
                return value[:300]
            if isinstance(value, dict) and isinstance(value.get("message"), str):
                return str(value["message"])[:300]
    return json.dumps(data, ensure_ascii=False)[:300]


def _platform_error(reason: str) -> OctopError:
    return OctopError(
        ErrorCode.CODEX_REQUIREMENT_PLATFORM_ERROR,
        f"requirement platform: {reason}",
        details={"reason": reason},
    )


def _clean(value: str, limit: int) -> str:
    text = (value or "").strip()
    if not text or len(text) > limit:
        raise OctopError(ErrorCode.FORBIDDEN, f"must be 1-{limit} characters", status=400)
    return text
