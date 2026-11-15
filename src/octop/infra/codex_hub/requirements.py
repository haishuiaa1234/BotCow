"""Requirement tickets submitted from a Codex thread.

One ticket per (node, thread). The requirement platform is not integrated yet:
``LocalRequirementPlatform`` issues ticket numbers and the status / progress /
result live only in ``codex_requirements``. Replace it with the platform client
(and sync status from it) once that API is available; the HTTP surface and the
dashboard only talk to ``RequirementService``.
"""

from __future__ import annotations

import json
import secrets
from datetime import UTC, datetime
from typing import Any, Protocol

from octop.infra.codex_hub.policy import NodeAccess
from octop.infra.codex_hub.service import CodexHubService
from octop.infra.db.repos._base import now_ts
from octop.infra.db.repos.codex_hub import CodexRequirementRow
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.utils.ulid import new_short_id

# Lifecycle shown in the dashboard, in order; ``rejected`` ends it early.
STATUSES = ("submitted", "accepted", "developing", "testing", "done", "rejected")


class RequirementPlatform(Protocol):
    def submit(self, *, title: str, content: str) -> str:
        """Create the ticket on the platform; returns its number."""

    def update(self, number: str, *, title: str, content: str) -> None:
        """Push edited title / content to an existing ticket."""


class LocalRequirementPlatform:
    """Placeholder until the requirement platform is connected."""

    def submit(self, *, title: str, content: str) -> str:
        day = datetime.now(UTC).strftime("%Y%m%d")
        return f"REQ-{day}-{secrets.token_hex(3).upper()}"

    def update(self, number: str, *, title: str, content: str) -> None:
        return None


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

    def submit(
        self, user: User, node_id: str, thread_id: str, *, title: str, content: str
    ) -> dict[str, Any]:
        self._require_operate(user, node_id)
        repo = self._services.codex_hub_repo
        if repo.get_requirement(node_id, thread_id) is not None:
            raise OctopError(ErrorCode.CODEX_REQUIREMENT_EXISTS, "requirement already submitted")
        title, content = _clean(title, 200), _clean(content, 10000)
        number = self._platform.submit(title=title, content=content)
        row = repo.create_requirement(
            requirement_id=new_short_id(),
            number=number,
            node_id=node_id,
            thread_id=thread_id,
            title=title,
            content=content,
            events=json.dumps([_event("submitted", user)], ensure_ascii=False),
            created_by=user.id,
        )
        self._audit(user, "submit", row)
        return self._dict(row)

    def update(
        self, user: User, node_id: str, thread_id: str, *, title: str, content: str
    ) -> dict[str, Any]:
        self._require_operate(user, node_id)
        repo = self._services.codex_hub_repo
        row = repo.get_requirement(node_id, thread_id)
        if row is None:
            raise OctopError(ErrorCode.CODEX_REQUIREMENT_NOT_FOUND, "requirement not found")
        title, content = _clean(title, 200), _clean(content, 10000)
        self._platform.update(row.number, title=title, content=content)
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

    def _audit(self, user: User, action: str, row: CodexRequirementRow) -> None:
        self._services.audit_repo.write(
            actor=user.username,
            action=f"codex_hub.requirement.{action}",
            target=row.node_id,
            payload=json.dumps({"thread_id": row.thread_id, "number": row.number}),
        )

    def _require_operate(self, user: User, node_id: str) -> None:
        if self._hub.node_context(user, node_id).access < NodeAccess.OPERATE:
            raise OctopError(ErrorCode.FORBIDDEN, "view-only access to this machine")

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


def _event(kind: str, user: User) -> dict[str, Any]:
    return {"at": now_ts(), "kind": kind, "by": user.username}


def _events(row: CodexRequirementRow) -> list[dict[str, Any]]:
    try:
        value = json.loads(row.events)
    except ValueError:
        return []
    return [e for e in value if isinstance(e, dict)] if isinstance(value, list) else []


def _clean(value: str, limit: int) -> str:
    text = (value or "").strip()
    if not text or len(text) > limit:
        raise OctopError(ErrorCode.FORBIDDEN, f"must be 1-{limit} characters", status=400)
    return text
