"""Requirement tickets submitted from a Codex thread.

One ticket per (node, thread). With ``requirement_platform.token`` configured,
``HttpRequirementPlatform`` creates the ticket on the requirement platform
(``POST /api/v1/requirements``) and the platform's number and scoring are kept
in ``codex_requirements``. Without a token, ``LocalRequirementPlatform`` issues
a placeholder number and nothing leaves Octop. Editing reads the current platform
revision and updates the original ticket; one withdrawal action updates both systems.

The draft (text found in the thread, files it names) comes back at once; AI
candidates (``requirement_ai``) are requested in the background so the user
can keep typing while they arrive. Attachments are files the conversation
names (read from the machine at submit time) or uploads.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import json
import logging
import re
import secrets
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal, Protocol
from urllib.parse import quote, unquote
from weakref import WeakValueDictionary

import httpx
from pydantic import BaseModel, Field, ValidationError

from octop.config import RequirementPlatformConfig
from octop.i18n import tr
from octop.infra.agents.providers import ProviderStore
from octop.infra.codex_hub.mentions import RpcCaller, read_thread
from octop.infra.codex_hub.relay import CodexRelay
from octop.infra.codex_hub.requirement_ai import AI_FIELDS, AiField, suggest_all, suggest_field
from octop.infra.codex_hub.requirement_draft import (
    CRITERIA_MAX,
    DESCRIPTION_MAX,
    TITLE_MAX,
    allowed_file,
    extract_draft,
    thread_files,
)
from octop.infra.codex_hub.requirement_handoffs import (
    TRANSFER_PREFIX,
    HandoffPreparationError,
    RequirementHandoffRequest,
)
from octop.infra.codex_hub.requirement_people import (
    AssignedRequirementDetail,
    AssignedRequirements,
    RequirementWorkspace,
)
from octop.infra.codex_hub.requirement_sync import (
    RequirementSnapshot,
    platform_snapshot,
    requirement_files,
)
from octop.infra.codex_hub.session_access import BotSessionAccess
from octop.infra.codex_hub.share import start_fork
from octop.infra.codex_hub.workspace import path_within
from octop.infra.db.repos._base import now_ts
from octop.infra.db.repos.codex_hub import CodexNodeRow, CodexRequirementRow
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.utils.ulid import new_short_id

logger = logging.getLogger(__name__)
_handoff_locks: WeakValueDictionary[tuple[int, str, str], asyncio.Lock] = WeakValueDictionary()
_QUALIFIED_EXAMPLE_DIR = Path(__file__).with_name("examples") / "report-date"

# Lifecycle shown in the dashboard, in order; ``rejected`` ends it early.
STATUSES = ("submitted", "accepted", "developing", "testing", "done", "rejected")
# Stored ``content`` = description, then this header and the acceptance criteria.
CRITERIA_HEADER = "【验收条件】"
# The platform may finish scoring asynchronously after accepting the submission.
_TIMEOUT = 300.0
# Appended to the description: a link back to the conversation it came from.
SOURCE_LABEL = "需求原文："
SOURCE_LINK_TEXT = "查看 Codex 会话"
_URL_MAX = 2000
_MB = 1024 * 1024
# Platform limits per attachment slot: (max files, max bytes per file).
ATTACHMENT_SLOTS = {
    "images": (30, 5 * _MB),
    "document": (1, 20 * _MB),
    "reportTemplates": (30, 20 * _MB),
    "positiveExamples": (30, 50 * _MB),
}
# Screenshots are referenced from the text as ![说明]({{image:<ref>}}).
_IMAGE_REF = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
_IMAGE_TYPES = frozenset({"png", "jpg", "jpeg", "gif", "webp"})


@dataclass(frozen=True)
class AttachmentIn:
    """A file to attach: a ``path`` the conversation names, or an upload's base64.

    Screenshots (the ``images`` slot) also carry the ``ref`` the text cites.
    """

    name: str = ""
    path: str = ""
    content: str = ""
    ref: str = ""


@dataclass(frozen=True)
class Attachment:
    name: str
    size: int
    content: str
    ref: str = ""

    def payload(self) -> dict[str, Any]:
        body = {"ref": self.ref} if self.ref else {}
        return {**body, "name": self.name, "size": self.size, "content": self.content}


@dataclass(frozen=True)
class RequirementDraft:
    hospital_project_id: str
    title: str
    description: str
    acceptance_criteria: str = ""
    attachments: dict[str, tuple[Attachment, ...]] = field(default_factory=dict)
    conversation_id: str = ""
    responsible_id: str = ""

    def payload(self) -> dict[str, Any]:
        body: dict[str, Any] = {
            "hospitalProjectId": self.hospital_project_id,
            "title": self.title,
            "description": self.description,
            # Codex submissions are managed workbench tasks so the platform can
            # claim, deliver, and accept them.
            "deliveryMode": "publish",
        }
        if self.acceptance_criteria:
            body["acceptanceCriteria"] = self.acceptance_criteria
        if self.conversation_id:
            body["conversationId"] = self.conversation_id
        if self.responsible_id:
            body["responsibleId"] = self.responsible_id
        for slot, files in self.attachments.items():
            if not files:
                continue
            if slot == "document":
                body[slot] = {"format": "file", "encoding": "base64", **files[0].payload()}
            else:
                body[slot] = [f.payload() for f in files]
        return body

    def attachment_names(self) -> list[str]:
        return [f.name for files in self.attachments.values() for f in files]


@dataclass(frozen=True)
class PlatformReceipt:
    number: str
    scoring_passed: bool | None = None
    score: float | None = None
    score_summary: str | None = None
    score_suggestions: tuple[str, ...] = ()
    score_status: str | None = None
    revision: int | None = None


class Hospital(BaseModel):
    id: int
    name: str
    projectId: str | None = Field(description="Project number used to submit a requirement")


class HospitalDirectory(BaseModel):
    items: list[Hospital]


class Responsible(BaseModel):
    id: str
    name: str
    department: str = ""


class ResponsibleDirectory(BaseModel):
    items: list[Responsible]


class RequirementPlatform(Protocol):
    async def hospitals(self, q: str) -> HospitalDirectory | None:
        """Return matching hospitals, or None in local-only mode."""

    async def submit(self, draft: RequirementDraft, *, idempotency_key: str) -> PlatformReceipt:
        """Create the ticket on the platform."""

    async def get(self, number: str) -> dict[str, Any]:
        """Read the submitter's current ticket and revision."""

    async def download(
        self, number: str, file_id: str, *, image: bool = False
    ) -> tuple[bytes, str, str]:
        """Download a file that belongs to a requirement."""

    async def update(
        self, number: str, draft: RequirementDraft, *, revision: int, idempotency_key: str
    ) -> PlatformReceipt:
        """Update the same ticket, rejecting a stale revision."""


class LocalRequirementPlatform:
    """Placeholder used when no platform token is configured."""

    async def hospitals(self, q: str) -> None:
        return None

    async def submit(self, draft: RequirementDraft, *, idempotency_key: str) -> PlatformReceipt:
        day = datetime.now(UTC).strftime("%Y%m%d")
        return PlatformReceipt(number=f"REQ-{day}-{secrets.token_hex(3).upper()}")

    async def get(self, number: str) -> dict[str, Any]:
        raise _platform_error("requirement platform token is not configured")

    async def download(
        self, number: str, file_id: str, *, image: bool = False
    ) -> tuple[bytes, str, str]:
        raise _platform_error("requirement platform token is not configured")

    async def update(
        self, number: str, draft: RequirementDraft, *, revision: int, idempotency_key: str
    ) -> PlatformReceipt:
        raise _platform_error("requirement platform token is not configured")


class HttpRequirementPlatform:
    def __init__(
        self, url: str, token: str, *, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self.url = url.rstrip("/")
        self._external_url = url.rstrip("/") + "/api/v1/external"
        self._url = url.rstrip("/") + "/api/v1/requirements"
        self._token = token
        self._transport = transport

    async def hospitals(self, q: str) -> HospitalDirectory:
        data = await self._request(
            "GET", self._external_url + "/hospitals", params={"q": q} if q else None
        )
        try:
            return HospitalDirectory.model_validate(data, strict=True)
        except ValidationError as exc:
            raise _platform_error("invalid hospital directory response") from exc

    async def responsibles(self) -> ResponsibleDirectory:
        data = await self._request("GET", self._external_url + "/users")
        try:
            directory = ResponsibleDirectory.model_validate(data, strict=True)
        except ValidationError as exc:
            raise _platform_error("invalid responsible directory response") from exc
        people: dict[str, Responsible] = {}
        for user in sorted(directory.items, key=lambda u: (not u.id.startswith("wecom:"), u.id)):
            name = user.name.strip()
            if name:
                people.setdefault(name, user.model_copy(update={"name": name}))
        return ResponsibleDirectory(items=[people[name] for name in sorted(people)])

    async def assigned_requirements(
        self, name: str, page: int, page_size: int
    ) -> AssignedRequirements:
        data = await self._request(
            "GET",
            self._external_url + "/assigned-requirements",
            params={"name": name, "page": str(page), "pageSize": str(page_size)},
            timeout=15.0,
        )
        try:
            result = AssignedRequirements.model_validate(data, strict=True)
        except ValidationError as exc:
            raise _platform_error("invalid assigned requirements response") from exc
        for item in result.items:
            snapshot = platform_snapshot(item.model_dump(), item.requirementNo)
            if snapshot:
                item.status = snapshot.status
                item.progress = snapshot.progress
        return result.model_copy(update={"platform_url": self.url})

    async def submit(self, draft: RequirementDraft, *, idempotency_key: str) -> PlatformReceipt:
        data = await self._request(
            "POST", self._external_url + "/workbench/requirements", draft.payload(), idempotency_key
        )
        return self._receipt(data)

    async def get(self, number: str) -> dict[str, Any]:
        url = self._external_url + "/requirements/" + quote(number, safe="")
        data = await self._request("GET", url, timeout=15.0)
        if data.get("requirementNo") != number:
            raise _platform_error("response requirementNo does not match the requested ticket")
        revision = data.get("revision")
        if not isinstance(revision, int) or isinstance(revision, bool) or revision < 1:
            raise _platform_error("response has no valid revision")
        return data

    async def assigned_detail(self, name: str, number: str) -> AssignedRequirementDetail:
        data = await self._request(
            "GET",
            self._external_url + "/assigned-requirements/" + quote(number, safe=""),
            params={"name": name},
            timeout=15.0,
        )
        try:
            result = AssignedRequirementDetail.model_validate(data, strict=True)
        except ValidationError as exc:
            raise _platform_error("invalid assigned requirement detail response") from exc
        if result.requirementNo != number or result.responsibleName.strip() != name:
            raise _platform_error("assigned requirement response does not match the caller")
        snapshot = platform_snapshot(data, number)
        if snapshot:
            result.status = snapshot.status
            result.progress = snapshot.progress
        return result

    async def download(
        self, number: str, file_id: str, *, assignee: str | None = None, image: bool = False
    ) -> tuple[bytes, str, str]:
        url = (
            self._external_url
            + ("/assigned-requirements/" if assignee is not None else "/requirements/")
            + quote(number, safe="")
            + ("/images/" if image else "/files/")
            + quote(file_id, safe="")
        )
        headers = {"Authorization": f"Bearer {self._token}"}
        try:
            async with httpx.AsyncClient(timeout=60.0, transport=self._transport) as client:
                response = await client.get(
                    url,
                    headers=headers,
                    params={"name": assignee} if assignee is not None else None,
                )
        except httpx.HTTPError as exc:
            raise _platform_error(f"{type(exc).__name__}: {exc}") from exc
        if response.status_code != 200:
            raise _response_error(response)
        disposition = response.headers.get("content-disposition", "")
        match = re.search(r"filename\*=UTF-8''([^;]+)", disposition, re.IGNORECASE)
        filename = unquote(match.group(1)) if match else f"acceptance-{file_id}"
        return (
            response.content,
            filename,
            response.headers.get("content-type", "application/octet-stream"),
        )

    async def submit_manual_acceptance(
        self, number: str, name: str, body: dict[str, Any]
    ) -> AssignedRequirementDetail:
        key = (
            "octop-manual-"
            + hashlib.sha256(json.dumps([number, name, body], sort_keys=True).encode()).hexdigest()
        )
        data = await self._request(
            "POST",
            self._external_url
            + "/assigned-requirements/"
            + quote(number, safe="")
            + "/manual-acceptance",
            body,
            key,
            params={"name": name},
        )
        result = AssignedRequirementDetail.model_validate(data, strict=True)
        if result.requirementNo != number or result.responsibleName.strip() != name:
            raise _platform_error("manual acceptance response does not match the caller")
        snapshot = platform_snapshot(data, number)
        if snapshot:
            result.status = snapshot.status
            result.progress = snapshot.progress
        return result

    async def confirm_responsible(self, number: str, name: str, revision: int) -> None:
        key = (
            "octop-responsible-"
            + hashlib.sha256(f"{number}:{name}:{revision}".encode()).hexdigest()
        )
        data = await self._request(
            "POST",
            self._external_url + "/requirements/" + quote(number, safe="") + "/responsible",
            {"name": name, "expectedRevision": revision},
            key,
        )
        if data.get("responsibleName", "").strip() != name.strip():
            raise _platform_error("platform did not confirm the handoff responsible")

    async def retry_score(self, number: str, revision: int) -> None:
        await self._request(
            "POST",
            self._external_url + "/requirements/" + quote(number, safe="") + "/score-retry",
            {"expectedRevision": revision},
            "octop-score-retry-" + secrets.token_hex(16),
        )

    async def accept(self, number: str, delivery_id: str, decision: str, note: str) -> None:
        body = {"expectedDeliveryId": delivery_id, "decision": decision, "note": note}
        key = (
            "octop-accept-"
            + hashlib.sha256(json.dumps([number, body], sort_keys=True).encode()).hexdigest()
        )
        await self._request(
            "POST",
            self._external_url + "/requirements/" + quote(number, safe="") + "/acceptance",
            body,
            key,
        )

    async def set_handling_mode(
        self, number: str, mode: Literal["agent", "manual"]
    ) -> dict[str, Any]:
        key = "octop-handling-" + secrets.token_hex(16)
        data = await self._request(
            "POST",
            self._external_url + "/requirements/" + quote(number, safe="") + "/handling",
            {"mode": mode},
            key,
        )
        if data.get("requirementNo") != number or data.get("handlingMode") != mode:
            raise _platform_error("platform did not confirm handling mode for this requirement")
        return data

    async def withdraw(self, number: str, revision: int, reason: str) -> None:
        await self._request(
            "POST",
            self._url + "/" + quote(number, safe="") + "/withdraw",
            {"expectedRevision": revision, "reason": reason},
            "octop-withdraw-" + hashlib.sha256(f"{number}:{revision}".encode()).hexdigest(),
        )

    async def update(
        self, number: str, draft: RequirementDraft, *, revision: int, idempotency_key: str
    ) -> PlatformReceipt:
        body = draft.payload()
        body.pop("hospitalProjectId")
        body.pop("deliveryMode")
        body["expectedRevision"] = revision
        body["acceptanceCriteria"] = draft.acceptance_criteria
        data = await self._request(
            "PATCH", self._url + "/" + quote(number, safe=""), body, idempotency_key
        )
        receipt = self._receipt(data)
        if receipt.number != number:
            raise _platform_error("response requirementNo does not match the updated ticket")
        return receipt

    async def _request(
        self,
        method: str,
        url: str,
        body: dict[str, Any] | None = None,
        key: str = "",
        *,
        params: dict[str, str] | None = None,
        timeout: float = _TIMEOUT,
    ) -> dict[str, Any]:
        headers = {
            "Authorization": f"Bearer {self._token}",
        }
        if key:
            headers["Idempotency-Key"] = key
        try:
            async with httpx.AsyncClient(timeout=timeout, transport=self._transport) as client:
                resp = await client.request(method, url, json=body, headers=headers, params=params)
        except httpx.HTTPError as exc:
            raise _platform_error(f"{type(exc).__name__}: {exc}") from exc
        if resp.status_code not in ((200,) if method == "GET" else (200, 201)):
            raise _response_error(resp)
        try:
            data = resp.json()
        except ValueError as exc:
            raise _platform_error("response is not JSON") from exc
        if not isinstance(data, dict):
            raise _platform_error("response is not an object")
        return data

    @staticmethod
    def _receipt(data: dict[str, Any]) -> PlatformReceipt:
        number = data.get("requirementNo")
        if not isinstance(number, str) or not number:
            raise _platform_error("response has no requirementNo")
        passed = data.get("scoringPassed")
        assessment = data.get("assessment")
        if not isinstance(assessment, dict):
            assessment = {}
        score_data = assessment.get("score")
        if not isinstance(score_data, dict):
            score_data = {}
        total = score_data.get("total")
        summary = score_data.get("summary")
        if not isinstance(summary, str) or not summary.strip():
            summary = assessment.get("summary")
        if not isinstance(summary, str) or not summary.strip():
            summary = None
        raw_suggestions = assessment.get("improvements")
        if not isinstance(raw_suggestions, list):
            raw_suggestions = assessment.get("suggestions")
        suggestions = tuple(
            str(value).strip()
            for value in (raw_suggestions if isinstance(raw_suggestions, list) else [])
            if isinstance(value, str) and value.strip()
        )
        return PlatformReceipt(
            number=number,
            scoring_passed=passed if isinstance(passed, bool) else None,
            score=float(total)
            if isinstance(total, int | float) and not isinstance(total, bool)
            else None,
            score_summary=summary,
            score_suggestions=suggestions,
            score_status=assessment.get("status")
            if isinstance(assessment.get("status"), str)
            else None,
            revision=data.get("revision") if isinstance(data.get("revision"), int) else None,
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
        self._platform = platform or LocalRequirementPlatform()

    def get(self, user: User, node_id: str, thread_id: str) -> dict[str, Any] | None:
        if not self.session_access(user, node_id).can_read(thread_id):
            raise OctopError(ErrorCode.FORBIDDEN, "cannot read the source session")
        row = self._services.codex_hub_repo.get_requirement(node_id, thread_id)
        return self._dict(row) if row else self.handoff_snapshot(user, node_id, thread_id)

    async def qualified_example_files(self, user: User) -> list[dict[str, Any]]:
        """Return metadata for the bundled, read-only qualified requirement example."""
        manifest = await asyncio.to_thread(self._read_qualified_example_manifest)
        return manifest

    async def download_qualified_example_file(
        self, user: User, file_id: str
    ) -> tuple[bytes, str, str]:
        """Read one bundled example file after fixed manifest membership validation."""
        manifest = await asyncio.to_thread(self._read_qualified_example_manifest)
        item = next((entry for entry in manifest if entry["fileId"] == file_id), None)
        if item is None:
            raise OctopError(ErrorCode.NOT_FOUND, "file not in the qualified requirement example")
        path = _QUALIFIED_EXAMPLE_DIR / file_id
        try:
            content = await asyncio.to_thread(path.read_bytes)
        except OSError as exc:
            raise OctopError(ErrorCode.NOT_FOUND, "qualified example file is unavailable") from exc
        if hashlib.sha256(content).hexdigest() != item["sha256"]:
            raise OctopError(
                ErrorCode.CODEX_REQUIREMENT_PLATFORM_ERROR,
                "qualified example file checksum mismatch",
            )
        return content, item["fileName"], item["mediaType"]

    @staticmethod
    def _read_qualified_example_manifest() -> list[dict[str, Any]]:
        try:
            data = json.loads(
                (_QUALIFIED_EXAMPLE_DIR / "manifest.json").read_text(encoding="utf-8")
            )
        except (OSError, ValueError) as exc:
            raise OctopError(
                ErrorCode.CODEX_REQUIREMENT_PLATFORM_ERROR, "qualified example manifest unavailable"
            ) from exc
        if not isinstance(data, list):
            raise OctopError(
                ErrorCode.CODEX_REQUIREMENT_PLATFORM_ERROR, "qualified example manifest is invalid"
            )
        return [entry for entry in data if isinstance(entry, dict)]

    async def download_delivery_file(
        self, user: User, node_id: str, thread_id: str, file_id: str
    ) -> tuple[bytes, str, str]:
        if not self.session_access(user, node_id).can_read(thread_id):
            raise OctopError(ErrorCode.FORBIDDEN, "cannot read the source session")
        row = self._services.codex_hub_repo.get_requirement(node_id, thread_id)
        if row is None or not isinstance(self._platform, HttpRequirementPlatform):
            raise OctopError(ErrorCode.CODEX_REQUIREMENT_NOT_FOUND, "requirement not found")
        submission = next(
            (e for e in reversed(_events(row)) if e.get("kind") in ("submitted", "updated")), {}
        )
        if submission.get("platform_url") != self._platform.url:
            raise _platform_error(
                "original platform is unknown or differs from the configured platform"
            )
        return await self._platform.download(row.number, file_id)

    async def download_submitted_file(
        self, user: User, node_id: str, thread_id: str, file_id: str
    ) -> tuple[bytes, str, str]:
        if not self.session_access(user, node_id).can_read(thread_id):
            raise OctopError(ErrorCode.FORBIDDEN, "cannot read the source session")
        row = self._services.codex_hub_repo.get_requirement(node_id, thread_id)
        if row is None or not isinstance(self._platform, HttpRequirementPlatform):
            raise OctopError(ErrorCode.CODEX_REQUIREMENT_NOT_FOUND, "requirement not found")
        self._require_original_platform(row)
        data = await self._platform.get(row.number)
        file = next((file for file in requirement_files(data) if file.fileId == file_id), None)
        if file is None:
            raise OctopError(ErrorCode.NOT_FOUND, "document not in this requirement")
        return await self._platform.download(row.number, file_id, image=file.image)

    async def accept_delivery(
        self, user: User, node_id: str, thread_id: str, delivery_id: str, decision: str, note: str
    ) -> dict[str, Any] | None:
        self.require_operate(user, node_id)
        row = self._services.codex_hub_repo.get_requirement(node_id, thread_id)
        if row is None or not isinstance(self._platform, HttpRequirementPlatform):
            raise OctopError(ErrorCode.CODEX_REQUIREMENT_NOT_FOUND, "requirement not found")
        if row.created_by != user.id:
            raise OctopError(ErrorCode.FORBIDDEN, "only the original submitter may accept delivery")
        self._require_original_platform(row)
        await self._platform.accept(row.number, delivery_id, decision, note)
        self._audit(user, "acceptance", row)
        return await self.refresh_score(user, node_id, thread_id)

    async def retry_score(self, user: User, node_id: str, thread_id: str) -> dict[str, Any] | None:
        self.require_operate(user, node_id)
        row = self._services.codex_hub_repo.get_requirement(node_id, thread_id)
        if row is None or not isinstance(self._platform, HttpRequirementPlatform):
            raise OctopError(ErrorCode.CODEX_REQUIREMENT_NOT_FOUND, "requirement not found")
        if row.created_by != user.id:
            raise OctopError(ErrorCode.FORBIDDEN, "only the original submitter may retry scoring")
        self._require_original_platform(row)
        data = await self._platform.get(row.number)
        await self._platform.retry_score(row.number, data["revision"])
        self._audit(user, "score_retry", row)
        return await self.refresh_score(user, node_id, thread_id)

    async def set_handling_mode(
        self, user: User, node_id: str, thread_id: str, mode: Literal["agent", "manual"]
    ) -> dict[str, Any] | None:
        self.require_operate(user, node_id)
        row = self._services.codex_hub_repo.get_requirement(node_id, thread_id)
        if row is None or not isinstance(self._platform, HttpRequirementPlatform):
            raise OctopError(ErrorCode.CODEX_REQUIREMENT_NOT_FOUND, "requirement not found")
        if row.created_by != user.id:
            raise OctopError(
                ErrorCode.FORBIDDEN, "only the original submitter may change handling mode"
            )
        self._require_original_platform(row)
        await self._platform.set_handling_mode(row.number, mode)
        fresh = self._services.codex_hub_repo.get_requirement(node_id, thread_id)
        if fresh is None or fresh.requirement_id != row.requirement_id:
            raise OctopError(ErrorCode.CODEX_REQUIREMENT_NOT_FOUND, "requirement not found")
        row = fresh
        events = _events(row)
        kind = "manualHandling" if mode == "manual" else "agentHandling"
        latest = next(
            (e for e in reversed(events) if e.get("kind") in {"manualHandling", "agentHandling"}),
            None,
        )
        if latest is None or latest.get("kind") != kind:
            events.append(_event(kind, user))
        for event in events:
            if event.get("kind") == "platformSync":
                event["snapshot"]["handling_mode"] = mode
        self._services.codex_hub_repo.update_requirement_score(
            row.requirement_id,
            expected_events=row.events,
            events=json.dumps(events, ensure_ascii=False),
            status=row.status,
            progress=row.progress,
            result=row.result,
        )
        self._audit(user, "handling_" + mode, row)
        fresh = self._services.codex_hub_repo.get_requirement(node_id, thread_id)
        return self._dict(fresh) if fresh else None

    async def confirm_handoff_responsible(self, number: str, name: str, revision: int) -> None:
        if not isinstance(self._platform, HttpRequirementPlatform):
            raise _platform_error("requirement platform is not configured")
        await self._platform.confirm_responsible(number, name, revision)

    def handoff_snapshot(self, user: User, node_id: str, thread_id: str) -> dict[str, Any] | None:
        if not self.session_access(user, node_id).can_read(thread_id):
            raise OctopError(ErrorCode.FORBIDDEN, "cannot read target session")
        raw = self._services.settings_repo.get(f"codex_requirement_handoff:{node_id}:{thread_id}")
        return json.loads(raw) if raw else None

    async def validate_handoff(
        self, user: User, node_id: str, thread_id: str, target_node_id: str
    ) -> tuple[CodexRequirementRow, CodexNodeRow, dict[str, Any]]:
        self.require_operate(user, node_id)
        repo = self._services.codex_hub_repo
        row = repo.get_requirement(node_id, thread_id)
        if row is None:
            raise OctopError(ErrorCode.CODEX_REQUIREMENT_NOT_FOUND, "requirement not found")
        if row.created_by != user.id:
            raise OctopError(ErrorCode.FORBIDDEN, "only the submitter may hand off")
        if any(event.get("kind") == "manualHandoff" for event in _events(row)):
            raise OctopError(ErrorCode.FORBIDDEN, "requirement already handed off", status=409)
        self._require_original_platform(row)
        if not isinstance(self._platform, HttpRequirementPlatform):
            raise _platform_error("requirement platform is not configured")
        target = repo.get_node(target_node_id)
        source = repo.get_node(node_id)
        member = repo.get_member(target.team_id, user.id) if target else None
        if (
            target is None
            or source is None
            or target.team_id != source.team_id
            or member is None
            or member.role == "viewer"
        ):
            raise OctopError(ErrorCode.FORBIDDEN, "target must belong to the same team")
        if target_node_id == node_id or target.platform == "claude":
            raise OctopError(ErrorCode.FORBIDDEN, "choose another Codex machine")
        # Read the original platform before dispatch; never hand off stale content or mode.
        data = await self._platform.get(row.number)
        if data.get("handlingMode") != "manual" or data.get("status") in {"Completed", "Withdrawn"}:
            raise OctopError(
                ErrorCode.FORBIDDEN, tr("requirements.handoff_manual_required", user.locale)
            )
        return row, target, data

    async def deliver_handoff(
        self, user: User, request: RequirementHandoffRequest, recipient: User, relay: CodexRelay
    ) -> dict[str, Any]:
        key = (id(relay), request.source_node_id, request.source_thread_id)
        lock = _handoff_locks.setdefault(key, asyncio.Lock())
        async with lock:
            return await self._deliver_handoff(user, request, recipient, relay)

    async def _deliver_handoff(
        self, user: User, request: RequirementHandoffRequest, recipient: User, relay: CodexRelay
    ) -> dict[str, Any]:
        repo = self._services.codex_hub_repo
        if not isinstance(self._platform, HttpRequirementPlatform):
            raise _platform_error("requirement platform is not configured")
        if (
            request.status != "preparing"
            or not request.cwd
            or not request.repository_ready
            or self._services.settings_repo.get(TRANSFER_PREFIX + request.requirement_id)
            != request.encoded()
        ):
            raise OctopError(ErrorCode.FORBIDDEN, "handoff has not been prepared")
        node_id, thread_id, target_node_id, cwd = (
            request.source_node_id,
            request.source_thread_id,
            request.target_node_id,
            request.cwd,
        )
        row, target, data = await self.validate_handoff(user, node_id, thread_id, target_node_id)
        responsible_id = (
            self._services.repos.responsible_repo.get("codex", target_node_id)
            or target.owner_user_id
        )
        responsible = self._services.user_repo.get(responsible_id)
        responsible_label = (
            (responsible.display_name or responsible.username).strip() if responsible else ""
        )
        same_responsible = recipient.id == responsible_id or bool(
            responsible_label and responsible_label == recipient.label.strip()
        )
        if not same_responsible or row.requirement_id != request.requirement_id:
            raise OctopError(ErrorCode.FORBIDDEN, "handoff recipient or source changed")
        current = self._dict(row)
        documents: list[dict[str, str]] = []
        for item in [*data.get("files", []), *data.get("images", [])]:
            file_id = item.get("fileId") or item.get("id")
            name = item.get("fileName") or item.get("name")
            if not isinstance(file_id, (str, int)) or not isinstance(name, str) or not name:
                raise _platform_error("attachment is missing its file id or name")
            documents.append({"file_id": str(file_id), "name": name})
        current.update(
            title=data.get("title", row.title),
            content=compose_content(
                data.get("description", row.content), data.get("acceptanceCriteria", "")
            ),
            documents=documents,
            handling_mode="manual",
        )
        instructions = tr(
            "requirements.handoff_context",
            user.locale,
            content=json.dumps(
                {
                    "number": row.number,
                    "title": current["title"],
                    "content": current["content"],
                    "documents": documents,
                },
                ensure_ascii=False,
            ),
        )
        # Downloads complete before creating a target thread, so a platform outage leaves no empty thread.
        stage = "download"
        try:
            files = []
            for document in documents:
                content, _, _ = await self._platform.download(row.number, document["file_id"])
                files.append((document["name"], content))
            stage = "create_chat"
            thread = await start_fork(
                relay,
                target_node_id,
                cwd=(cwd or "").strip() or None,
                instructions=instructions,
                name=f"{row.number} · {current['title']}"[:120],
            )
            target_thread_id = str(thread["id"])
            try:
                actual_cwd = str(thread.get("cwd") or "")
                if not (path_within(actual_cwd, [cwd]) and path_within(cwd, [actual_cwd])):
                    raise _platform_error(
                        "target thread did not use the confirmed working directory"
                    )
                stage = "copy_documents"
                copied = await self._copy_handoff_documents(
                    relay,
                    target_node_id,
                    str(thread.get("cwd") or cwd or ""),
                    row.requirement_id,
                    instructions,
                    files,
                )
                # Empty Codex threads are omitted from ordinary desktop lists. Send a
                # receipt after copying the files, retaining the machine's local policies.
                stage = "create_chat"
                await relay.call(
                    target_node_id,
                    "turn/start",
                    {
                        "threadId": target_thread_id,
                        "input": [
                            {
                                "type": "text",
                                "text": tr(
                                    "requirements.handoff_received",
                                    recipient.locale,
                                    number=row.number,
                                    title=current["title"],
                                ),
                            }
                        ],
                    },
                )
                stage = "save"
                event = _event(
                    "manualHandoff",
                    user,
                    target_node_id=target_node_id,
                    target_thread_id=target_thread_id,
                    target_node_name=target.name,
                    target_user_id=responsible_id,
                    target_user_name=(responsible.display_name or responsible.username)
                    if responsible
                    else None,
                    source_node_id=node_id,
                    source_thread_id=thread_id,
                    cwd=thread.get("cwd"),
                    platform_url=self._platform.url,
                    documents=copied,
                    request_id=request.request_id,
                    confirmed_by=recipient.username,
                )
                for recipient_id in {user.id, responsible_id, recipient.id} - {
                    target.owner_user_id
                }:
                    self._services.session_share_repo.upsert_share(
                        session_kind="codex",
                        resource_id=target_node_id,
                        session_id=target_thread_id,
                        owner_user_id=target.owner_user_id,
                        subject_type="user",
                        subject_id=str(recipient_id),
                        permission="chat",
                        requested_by=user.id,
                        reviewed_by=user.id,
                        status="active",
                    )
                snapshot = {
                    **current,
                    "node_id": target_node_id,
                    "thread_id": target_thread_id,
                    "handoff": event,
                    "can_accept": False,
                    "incoming_handoff": True,
                }
                fresh = repo.get_requirement(node_id, thread_id)
                accepted_request = request.model_copy(
                    update={
                        "status": "accepted",
                        "target_thread_id": target_thread_id,
                        "updated_at": now_ts(),
                        "error": None,
                    }
                )
                if fresh is None or not repo.save_requirement_handoff(
                    row.requirement_id,
                    expected_events=fresh.events,
                    events=json.dumps([*_events(fresh), event], ensure_ascii=False),
                    key=f"codex_requirement_handoff:{target_node_id}:{target_thread_id}",
                    value=json.dumps(snapshot, ensure_ascii=False),
                    transfer_before=request.encoded(),
                    transfer_after=accepted_request.encoded(),
                ):
                    raise OctopError(
                        ErrorCode.FORBIDDEN,
                        tr("requirements.handoff_changed", user.locale),
                        status=409,
                    )
            except BaseException:
                try:
                    await relay.call(
                        target_node_id, "thread/archive", {"threadId": target_thread_id}
                    )
                except OctopError:
                    logger.warning("could not archive failed handoff thread %s", target_thread_id)
                raise
        except Exception as exc:
            raise HandoffPreparationError(stage) from exc
        self._audit(user, "handoff", row)
        return {**current, "handoff": event, "can_accept": True}

    async def _copy_handoff_documents(
        self,
        relay: RpcCaller,
        node_id: str,
        cwd: str,
        requirement_id: str,
        brief: str,
        files: list[tuple[str, bytes]],
    ) -> list[str]:
        if not cwd:
            raise _platform_error("target thread has no working directory")
        separator = "\\" if "\\" in cwd else "/"
        directory = (
            cwd.rstrip("\\/")
            + separator
            + ".octop-requirements"
            + separator
            + requirement_id
            + "-"
            + secrets.token_hex(4)
        )
        await relay.call(node_id, "fs/createDirectory", {"path": directory, "recursive": True})
        copied = []
        # Prefix every attachment so duplicate or reserved filenames never overwrite the brief.
        for index, (name, content) in enumerate([("README.md", brief.encode()), *files]):
            safe_name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).rstrip(" .") or "document"
            path = f"{directory}{separator}{index:02d}-{safe_name}"
            await relay.call(
                node_id,
                "fs/writeFile",
                {
                    "path": path,
                    "dataBase64": base64.b64encode(content).decode(),
                },
            )
            copied.append(path)
        return copied

    def assigned(self, user: User) -> list[dict[str, Any]]:
        items = []
        for node in self._services.codex_hub_repo.list_all_nodes():
            access = BotSessionAccess(self._services, node, user.id)
            for raw in self._services.codex_hub_repo.list_requirement_handoffs(node.node_id):
                value = json.loads(raw)
                target = self._services.user_repo.get(value["handoff"]["target_user_id"])
                target_label = (target.display_name or target.username).strip() if target else ""
                same_responsible = user.id == value["handoff"]["target_user_id"] or bool(
                    target_label and target_label == user.label.strip()
                )
                if same_responsible and access.can_read(value["thread_id"]):
                    items.append(value)
        return sorted(items, key=lambda item: item["handoff"]["at"], reverse=True)

    async def download_handoff_document(
        self,
        user: User,
        node_id: str,
        thread_id: str,
        file_id: str,
    ) -> tuple[bytes, str, str]:
        snapshot = self.handoff_snapshot(user, node_id, thread_id)
        if snapshot is None or not any(d["file_id"] == file_id for d in snapshot["documents"]):
            raise OctopError(ErrorCode.NOT_FOUND, "document not in this handoff")
        if (
            not isinstance(self._platform, HttpRequirementPlatform)
            or self._platform.url != snapshot["handoff"]["platform_url"]
        ):
            raise _platform_error("original platform differs from the configured platform")
        return await self._platform.download(snapshot["number"], file_id)

    async def withdraw_from_platform(self, user: User, node_id: str, thread_id: str) -> None:
        self.require_operate(user, node_id)
        row = self._services.codex_hub_repo.get_requirement(node_id, thread_id)
        if row is None:
            raise OctopError(ErrorCode.CODEX_REQUIREMENT_NOT_FOUND, "requirement not found")
        if isinstance(self._platform, HttpRequirementPlatform):
            self._require_original_platform(row)
            data = await self._platform.get(row.number)
            await self._platform.withdraw(
                row.number, data["revision"], tr("requirements.withdraw_reason", user.locale)
            )
        self.withdraw(user, node_id, thread_id)

    async def refresh_score(
        self, user: User, node_id: str, thread_id: str
    ) -> dict[str, Any] | None:
        """Refresh scoring, development progress, and versioned acceptance materials."""
        if not self.session_access(user, node_id).can_read(thread_id):
            raise OctopError(ErrorCode.FORBIDDEN, "cannot read the source session")
        row = self._services.codex_hub_repo.get_requirement(node_id, thread_id)
        if row is None:
            return self.handoff_snapshot(user, node_id, thread_id)
        if not isinstance(self._platform, HttpRequirementPlatform):
            return self._dict(row)
        events = _events(row)
        submission = next(
            (e for e in reversed(events) if e.get("kind") in ("submitted", "updated")), {}
        )
        # Old tickets have no recorded origin. Never query them by number against
        # a new environment: production and test allocate numbers independently.
        if submission.get("platform_url") != self._platform.url:
            return self._dict(row)
        latest_score = _latest_score(events)
        status = row.status
        try:
            platform_data = await self._platform.get(row.number)
            receipt = self._platform._receipt(platform_data)
            snapshot = platform_snapshot(platform_data, row.number)
        except (OctopError, ValidationError):
            logger.warning("platform requirement refresh failed requirement=%s", row.requirement_id)
            return self._dict(row)
        if receipt.revision != submission.get("revision"):
            return self._dict(row)
        event = _score_event(receipt)
        if event is not None and not (
            latest_score and {**latest_score, "at": event["at"]} == event
        ):
            if latest_score:
                events.remove(latest_score)
            events.append(event)
            if status in ("submitted", "rejected") and receipt.scoring_passed is not None:
                status = "rejected" if receipt.scoring_passed is False else "submitted"
        old_snapshot = next((e for e in reversed(events) if e.get("kind") == "platformSync"), None)
        if snapshot is not None:
            state = snapshot.model_dump(mode="json")
            if not old_snapshot or old_snapshot.get("snapshot") != state:
                if old_snapshot:
                    events.remove(old_snapshot)
                events.append(_event("platformSync", None, snapshot=state))
        encoded = json.dumps(events, ensure_ascii=False)
        if events != _events(row):
            self._services.codex_hub_repo.update_requirement_score(
                row.requirement_id,
                expected_events=row.events,
                events=encoded,
                status=snapshot.status if snapshot else status,
                progress=snapshot.progress if snapshot else row.progress,
                result=snapshot.result if snapshot else row.result,
            )
        fresh = self._services.codex_hub_repo.get_requirement(node_id, thread_id)
        return self._dict(fresh) if fresh else None

    def list_for_node(self, user: User, node_id: str) -> list[dict[str, Any]]:
        """Every requirement on a machine — the session list shows their progress."""
        access = self.session_access(user, node_id)
        values = [
            self._dict(r)
            for r in self._services.codex_hub_repo.list_requirements(node_id)
            if access.can_read(r.thread_id)
        ]
        for raw in self._services.codex_hub_repo.list_requirement_handoffs(node_id):
            try:
                value = json.loads(raw)
            except ValueError:
                continue
            if isinstance(value, dict) and access.can_read(str(value.get("thread_id") or "")):
                values.append(value)
        return sorted(values, key=lambda item: int(item.get("updated_at") or 0), reverse=True)

    async def list_submitted(self, user: User, hospital: str = "") -> list[dict[str, Any]]:
        rows = await asyncio.get_running_loop().run_in_executor(None, self._submitted_rows, user)
        summaries = []
        for row in rows:
            events = list(reversed(_events(row)))
            project_id = next(
                (e["hospital_project_id"] for e in events if e.get("hospital_project_id")),
                None,
            )
            score = _latest_score(_events(row))
            summaries.append(
                {
                    "requirement_id": row.requirement_id,
                    "number": row.number,
                    "node_id": row.node_id,
                    "thread_id": row.thread_id,
                    "title": row.title,
                    "status": row.status,
                    "score_passed": score["kind"] == "scorePassed"
                    if score and score["kind"] in ("scorePassed", "scoreRejected")
                    else None,
                    "hospital_project_id": project_id,
                }
            )

        query = hospital.strip()
        if not query or not any(item["hospital_project_id"] for item in summaries):
            return summaries if not query else []
        project_ids = {query.casefold()}
        if not any(
            (item["hospital_project_id"] or "").casefold() in project_ids for item in summaries
        ):
            directory = await self._platform.hospitals(query)
            if directory is not None:
                project_ids.update(h.projectId.casefold() for h in directory.items if h.projectId)
        return [
            item
            for item in summaries
            if (item["hospital_project_id"] or "").casefold() in project_ids
        ]

    def _submitted_rows(self, user: User) -> list[CodexRequirementRow]:
        repo = self._services.codex_hub_repo
        access_by_node: dict[str, BotSessionAccess | None] = {}
        rows = []
        for row in repo.list_submitted_requirements(user.id):
            if row.node_id not in access_by_node:
                node = repo.get_node(row.node_id)
                access_by_node[row.node_id] = (
                    BotSessionAccess(self._services, node, user.id) if node is not None else None
                )
            access = access_by_node[row.node_id]
            if access is not None and access.can_read(row.thread_id):
                rows.append(row)
        return rows

    def session_access(self, user: User, node_id: str) -> BotSessionAccess:
        node = self._services.codex_hub_repo.get_node(node_id)
        if node is None:
            raise OctopError(ErrorCode.NOT_FOUND, "machine not found")
        return BotSessionAccess(self._services, node, user.id)

    def require_operate(self, user: User, node_id: str) -> None:
        if not self.session_access(user, node_id).all_sessions:
            raise OctopError(ErrorCode.FORBIDDEN, "view-only access to this machine")

    async def hospitals(self, user: User, node_id: str, q: str) -> HospitalDirectory | None:
        self.require_operate(user, node_id)
        return await self._platform.hospitals(q.strip())

    async def responsibles(self, user: User, node_id: str) -> ResponsibleDirectory | None:
        self.require_operate(user, node_id)
        if not isinstance(self._platform, HttpRequirementPlatform):
            return None
        return await self._platform.responsibles()

    async def list_assigned(self, user: User, page: int, page_size: int) -> AssignedRequirements:
        if not isinstance(self._platform, HttpRequirementPlatform):
            return AssignedRequirements(items=[], total=0, page=page, pageSize=page_size)
        # The browser cannot supply another person's name to widen this query.
        name = (user.display_name or "").strip() or user.username.strip()
        result = await self._platform.assigned_requirements(name, page, page_size)
        workspaces = await asyncio.get_running_loop().run_in_executor(
            None, self._assigned_workspaces, user, [item.requirementNo for item in result.items]
        )
        handoffs = await asyncio.get_running_loop().run_in_executor(
            None, self._assigned_handoffs, user
        )
        for item in result.items:
            item.workspace = workspaces.get(item.requirementNo)
            item.handoff = handoffs.get(item.requirementNo)
            if item.handoff and (
                not item.workspace or item.workspace.node_id != item.handoff["target_node_id"]
            ):
                item.workspace = None
        return result

    def _assigned_handoffs(self, user: User) -> dict[str, dict[str, Any]]:
        handoffs = {}
        for raw in self._services.codex_hub_repo.list_requirement_transfers():
            transfer = json.loads(raw)
            if transfer["status"] in {"cancelled", "rejected"}:
                continue
            target = self._services.user_repo.get(transfer["target_user_id"])
            if target is None or (
                target.id != user.id
                and (target.display_name or target.username).strip()
                != (user.display_name or user.username).strip()
            ):
                continue
            handoffs[transfer["number"]] = transfer
        return handoffs

    def _assigned_workspaces(
        self, user: User, numbers: list[str]
    ) -> dict[str, RequirementWorkspace]:
        if not numbers or not isinstance(self._platform, HttpRequirementPlatform):
            return {}
        repo = self._services.codex_hub_repo
        workspaces: dict[str, RequirementWorkspace] = {}
        for incoming in self.assigned(user):
            event = incoming["handoff"]
            if incoming["number"] in numbers and event.get("platform_url") == self._platform.url:
                workspaces.setdefault(
                    incoming["number"],
                    RequirementWorkspace(
                        node_id=incoming["node_id"],
                        thread_id=incoming["thread_id"],
                        node_name=event.get("target_node_name") or incoming["node_id"],
                    ),
                )
        for row in repo.requirements_by_numbers(numbers):
            if row.number in workspaces:
                continue
            node = repo.get_node(row.node_id)
            submission = next(
                (e for e in reversed(_events(row)) if e.get("kind") in {"submitted", "updated"}), {}
            )
            if (
                node is not None
                and submission.get("platform_url") == self._platform.url
                and BotSessionAccess(self._services, node, user.id).can_read(row.thread_id)
            ):
                workspaces[row.number] = RequirementWorkspace(
                    node_id=row.node_id, thread_id=row.thread_id, node_name=node.name
                )
        return workspaces

    async def assigned_detail(self, user: User, number: str) -> AssignedRequirementDetail:
        if not isinstance(self._platform, HttpRequirementPlatform):
            raise OctopError(ErrorCode.CODEX_REQUIREMENT_NOT_FOUND, "requirement not found")
        name = (user.display_name or "").strip() or user.username.strip()
        try:
            result = await self._platform.assigned_detail(name, number)
        except OctopError as exc:
            if exc.details.get("platform_status") == 404:
                raise OctopError(ErrorCode.NOT_FOUND, "assigned requirement not found") from exc
            raise
        workspaces = await asyncio.get_running_loop().run_in_executor(
            None, self._assigned_workspaces, user, [number]
        )
        result.workspace = workspaces.get(number)
        handoffs = await asyncio.get_running_loop().run_in_executor(
            None, self._assigned_handoffs, user
        )
        result.handoff = handoffs.get(number)
        if result.handoff and (
            not result.workspace or result.workspace.node_id != result.handoff["target_node_id"]
        ):
            result.workspace = None
        return result

    async def download_assigned_document(
        self, user: User, number: str, file_id: str
    ) -> tuple[bytes, str, str]:
        detail = await self.assigned_detail(user, number)
        if not any(file.fileId == file_id for file in detail.files):
            raise OctopError(ErrorCode.NOT_FOUND, "document not in this requirement")
        assert isinstance(self._platform, HttpRequirementPlatform)
        name = (user.display_name or "").strip() or user.username.strip()
        return await self._platform.download(number, file_id, assignee=name)

    async def submit_manual_acceptance(
        self, user: User, number: str, body: dict[str, Any]
    ) -> AssignedRequirementDetail:
        detail = await self.assigned_detail(user, number)
        if detail.handlingMode != "manual" or not detail.canSubmitManualAcceptance:
            raise OctopError(
                ErrorCode.FORBIDDEN, "only an assigned manual requirement can submit acceptance"
            )
        assert isinstance(self._platform, HttpRequirementPlatform)
        name = (user.display_name or "").strip() or user.username.strip()
        result = await self._platform.submit_manual_acceptance(number, name, body)
        result.workspace = detail.workspace
        return result

    async def draft(
        self, user: User, node_id: str, thread_id: str, relay: RpcCaller
    ) -> dict[str, Any]:
        """Candidates found verbatim in the thread and the files it names (fast, no model)."""
        self.require_operate(user, node_id)
        thread, turns = await read_thread(relay, node_id, thread_id)
        meta = thread if isinstance(thread, dict) else {}
        out: dict[str, Any] = dict(extract_draft(meta, turns))
        out["files"] = thread_files(meta, turns)
        return out

    def _priority_model_ref(self) -> str | None:
        providers = ProviderStore(provider_repo=self._services.provider_repo)
        provider, model = self._services.settings_repo.get_active_model()
        active_ref = f"{provider}/{model}" if provider and model else None
        if active_ref and "gpt" in model.lower() and providers.is_model_ref_usable(active_ref):
            return active_ref
        for candidate in providers.list_auto_route_candidates(needs_multimodal=False):
            _, _, model_id = candidate.ref.partition("/")
            if "gpt" in model_id.lower():
                return candidate.ref
        if active_ref and providers.is_model_ref_usable(active_ref):
            return active_ref
        return None

    async def suggestions(
        self,
        user: User,
        node_id: str,
        thread_id: str,
        name: AiField,
        relay: RpcCaller,
        models: Any,
    ) -> dict[str, Any]:
        """AI candidates for one field; a model failure is reported, not raised."""
        self.require_operate(user, node_id)
        out: dict[str, Any] = {"field": name, "candidates": [], "available": models is not None}
        out["error"] = ""
        if models is None:
            return out
        thread, turns = await read_thread(relay, node_id, thread_id)
        started = time.monotonic()
        try:
            model_ref = await asyncio.get_running_loop().run_in_executor(
                None, self._priority_model_ref
            )
            ai = await suggest_field(models, turns, name, model_ref)
        except Exception as exc:
            logger.warning("requirement %s summary failed node=%s", name, node_id, exc_info=True)
            out["error"] = f"{type(exc).__name__}: {exc}"[:300]
            return out
        logger.info(
            "requirement %s summary node=%s model_ref=%s calls=%d failed=%d took=%.1fs",
            name,
            node_id,
            ai.model_ref,
            ai.calls,
            len(ai.errors),
            time.monotonic() - started,
        )
        if ai.errors:
            logger.warning("requirement %s summary errors node=%s: %s", name, node_id, ai.errors)
            out["error"] = "; ".join(dict.fromkeys(ai.errors))[:300]
        out["candidates"] = ai.values
        out["model_ref"] = ai.model_ref
        return out

    async def suggestions_all(
        self,
        user: User,
        node_id: str,
        thread_id: str,
        relay: RpcCaller,
        models: Any,
    ) -> dict[str, dict[str, Any]]:
        """AI candidates for all fields, sharing one thread read and model call."""
        self.require_operate(user, node_id)
        out: dict[str, dict[str, Any]] = {
            name: {
                "field": name,
                "candidates": [],
                "available": models is not None,
                "error": "",
            }
            for name in AI_FIELDS
        }
        if models is None:
            return out
        started = time.monotonic()
        _thread, turns = await read_thread(relay, node_id, thread_id)
        read_time = time.monotonic() - started
        model_ref = await asyncio.get_running_loop().run_in_executor(None, self._priority_model_ref)
        batch = await suggest_all(models, turns, model_ref)
        fallback_names = batch.missing
        total_calls = batch.title.calls
        if fallback_names:
            fallback = await asyncio.gather(
                *(suggest_field(models, turns, name, model_ref) for name in fallback_names),
                return_exceptions=True,
            )
            for name, ai in zip(fallback_names, fallback, strict=True):
                field_out = out[name]
                if isinstance(ai, BaseException):
                    if not isinstance(ai, Exception):
                        raise ai
                    field_out["error"] = f"{type(ai).__name__}: {ai}"[:300]
                    continue
                total_calls += ai.calls
                field_out["candidates"] = ai.values
                field_out["model_ref"] = ai.model_ref
                field_out["error"] = "; ".join(dict.fromkeys(ai.errors))[:300]
        for name in AI_FIELDS:
            if name in fallback_names:
                continue
            ai = getattr(batch, name)
            out[name]["candidates"] = ai.values
            out[name]["model_ref"] = ai.model_ref
            out[name]["error"] = "; ".join(dict.fromkeys(ai.errors))[:300]
        logger.info(
            "requirement summary batch node=%s model_ref=%s calls=%d fallback=%d read=%.2fs model=%.2fs",
            node_id,
            batch.title.model_ref,
            total_calls,
            len(fallback_names),
            read_time,
            time.monotonic() - started - read_time,
        )
        return out

    async def submit(
        self,
        user: User,
        node_id: str,
        thread_id: str,
        *,
        hospital_project_id: str,
        responsible_id: str = "wecom:MengFanlan",
        title: str,
        description: str,
        acceptance_criteria: str = "",
        source_url: str = "",
        attachments: dict[str, list[AttachmentIn]] | None = None,
        relay: RpcCaller | None = None,
    ) -> dict[str, Any]:
        self.require_operate(user, node_id)
        repo = self._services.codex_hub_repo
        if repo.get_requirement(node_id, thread_id) is not None:
            raise OctopError(ErrorCode.CODEX_REQUIREMENT_EXISTS, "requirement already submitted")
        draft = RequirementDraft(
            hospital_project_id=_clean(hospital_project_id, 64),
            title=_clean(title, TITLE_MAX),
            description=with_source(_clean(description, DESCRIPTION_MAX), source_url),
            acceptance_criteria=(acceptance_criteria or "").strip()[:CRITERIA_MAX].strip(),
            attachments=await _load_attachments(relay, node_id, thread_id, attachments or {}),
            conversation_id=thread_id,
            responsible_id=_clean(responsible_id, 200),
        )
        key = idempotency_key(node_id, thread_id, draft)
        epoch = self._services.settings_repo.get(f"codex_requirement_epoch:{node_id}:{thread_id}")
        if epoch:
            key = "octop-resubmit-" + hashlib.sha256(f"{epoch}:{key}".encode()).hexdigest()
        receipt = await self._platform.submit(draft, idempotency_key=key)
        events = [
            _event(
                "submitted",
                user,
                hospital_project_id=draft.hospital_project_id,
                attachments=draft.attachment_names() or None,
                platform_url=self._platform.url
                if isinstance(self._platform, HttpRequirementPlatform)
                else None,
                revision=receipt.revision,
            )
        ]
        score_event = _score_event(receipt)
        if score_event:
            events.append(score_event)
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

    async def edit(self, user: User, node_id: str, thread_id: str) -> dict[str, Any]:
        self.require_operate(user, node_id)
        row = self._services.codex_hub_repo.get_requirement(node_id, thread_id)
        if row is None:
            raise OctopError(ErrorCode.CODEX_REQUIREMENT_NOT_FOUND, "requirement not found")
        self._require_original_platform(row)
        data = await self._platform.get(row.number)
        return {
            "expected_revision": data["revision"],
            "editable": data.get("editable") is True,
            "platform_status": data.get("status"),
            "hospital_project_id": data.get("hospitalProjectId", ""),
            "title": data.get("title", row.title),
            "description": data.get("description", ""),
            "acceptance_criteria": data.get("acceptanceCriteria", ""),
            "existing_attachments": [
                file.get("fileName") or file["name"]
                for file in [*data.get("files", []), *data.get("images", [])]
            ],
        }

    async def update(
        self,
        user: User,
        node_id: str,
        thread_id: str,
        *,
        expected_revision: int,
        hospital_project_id: str,
        title: str,
        description: str,
        acceptance_criteria: str = "",
        source_url: str = "",
        attachments: dict[str, list[AttachmentIn]] | None = None,
        relay: RpcCaller | None = None,
    ) -> dict[str, Any]:
        self.require_operate(user, node_id)
        repo = self._services.codex_hub_repo
        row = repo.get_requirement(node_id, thread_id)
        if row is None:
            raise OctopError(ErrorCode.CODEX_REQUIREMENT_NOT_FOUND, "requirement not found")
        self._require_original_platform(row)
        draft = RequirementDraft(
            hospital_project_id=_clean(hospital_project_id, 64),
            title=_clean(title, TITLE_MAX),
            description=with_source(_clean(description, DESCRIPTION_MAX), source_url),
            acceptance_criteria=(acceptance_criteria or "").strip()[:CRITERIA_MAX].strip(),
            attachments=await _load_attachments(relay, node_id, thread_id, attachments or {}),
            conversation_id=thread_id,
        )
        key = idempotency_key(node_id, thread_id, draft)
        edit_key = (
            "octop-edit-"
            + hashlib.sha256(f"{row.number}:{expected_revision}:{key}".encode()).hexdigest()
        )
        receipt = await self._platform.update(
            row.number, draft, revision=expected_revision, idempotency_key=edit_key
        )
        events = [
            *[e for e in _events(row) if e.get("kind") != "platformSync"],
            _event(
                "updated",
                user,
                attachments=draft.attachment_names() or None,
                platform_url=self._platform.url
                if isinstance(self._platform, HttpRequirementPlatform)
                else None,
                revision=receipt.revision,
            ),
        ]
        score_event = _score_event(receipt)
        if score_event:
            events.append(score_event)
        repo.update_requirement(
            row.requirement_id,
            title=draft.title,
            content=compose_content(draft.description, draft.acceptance_criteria),
            events=json.dumps(events, ensure_ascii=False),
            status="rejected" if receipt.scoring_passed is False else "submitted",
        )
        fresh = repo.get_requirement(node_id, thread_id)
        assert fresh is not None  # noqa: S101
        self._audit(user, "update", fresh)
        return self._dict(fresh)

    def withdraw(self, user: User, node_id: str, thread_id: str) -> None:
        """Remove the thread's ticket from Octop so it can be submitted again.

        Called after remote withdrawal succeeds, or directly in local-only mode.
        The audit log keeps the original number.
        """
        self.require_operate(user, node_id)
        repo = self._services.codex_hub_repo
        row = repo.get_requirement(node_id, thread_id)
        if row is None:
            raise OctopError(ErrorCode.CODEX_REQUIREMENT_NOT_FOUND, "requirement not found")
        # Retried submissions stay idempotent, while a deliberate submission
        # after withdrawal gets a new receipt instead of reviving the old one.
        self._services.settings_repo.set(
            f"codex_requirement_epoch:{node_id}:{thread_id}", row.requirement_id
        )
        repo.delete_requirement(row.requirement_id)
        self._audit(user, "withdraw", row)

    def _require_original_platform(self, row: CodexRequirementRow) -> None:
        if isinstance(self._platform, HttpRequirementPlatform):
            submission = next(
                (e for e in reversed(_events(row)) if e.get("kind") in ("submitted", "updated")), {}
            )
            if submission.get("platform_url") != self._platform.url:
                raise _platform_error(
                    "original platform is unknown or differs from the configured platform; verify the original record before editing"
                )

    def _audit(self, user: User, action: str, row: CodexRequirementRow) -> None:
        self._services.audit_repo.write(
            actor=user.username,
            action=f"codex_hub.requirement.{action}",
            target=row.node_id,
            payload=json.dumps({"thread_id": row.thread_id, "number": row.number}),
        )

    def _dict(self, row: CodexRequirementRow) -> dict[str, Any]:
        creator = self._services.user_repo.get(row.created_by)
        events = _events(row)
        synced = next(
            (e.get("snapshot") for e in reversed(events) if e.get("kind") == "platformSync"), None
        )
        snapshot = RequirementSnapshot.model_validate(synced) if synced else None
        handling_event = next(
            (e for e in reversed(events) if e.get("kind") in {"manualHandling", "agentHandling"}),
            None,
        )
        handoff_event = next(
            (e for e in reversed(events) if e.get("kind") == "manualHandoff"), None
        )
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
            "events": [e for e in events if e.get("kind") != "platformSync"],
            "created_by": creator.username if creator else None,
            "created_at": row.created_at,
            "updated_at": row.updated_at,
            "platform_status": snapshot.platform_status if snapshot else None,
            "owner": snapshot.owner if snapshot else None,
            "developer": snapshot.developer if snapshot else None,
            "delivery": snapshot.delivery.model_dump(mode="json")
            if snapshot and snapshot.delivery
            else None,
            "files": [file.model_dump() for file in snapshot.files] if snapshot else [],
            "handling_mode": snapshot.handling_mode
            if snapshot
            else (
                "manual"
                if handling_event and handling_event.get("kind") == "manualHandling"
                else "agent"
            ),
            "handoff": handoff_event,
            "handoff_request": (
                json.loads(raw_request)
                if (
                    raw_request := self._services.settings_repo.get(
                        TRANSFER_PREFIX + row.requirement_id
                    )
                )
                else None
            ),
        }


def with_source(description: str, source_url: str) -> str:
    """Append the link to the conversation the requirement came from."""
    url = (source_url or "").strip()
    if not url:
        return description
    if len(url) > _URL_MAX or not re.match(r"^https?://[^\s()<>]+$", url):
        raise OctopError(ErrorCode.FORBIDDEN, "source_url must be an http(s) URL", status=400)
    suffix = f"\n\n{SOURCE_LABEL}[{SOURCE_LINK_TEXT}]({url})"
    return description if description.endswith(suffix) else description + suffix


async def _load_attachments(
    relay: RpcCaller | None,
    node_id: str,
    thread_id: str,
    given: dict[str, list[AttachmentIn]],
) -> dict[str, tuple[Attachment, ...]]:
    """Read / decode every attachment and enforce the platform's limits."""
    out: dict[str, tuple[Attachment, ...]] = {}
    files: list[dict[str, str]] | None = None
    refs: set[str] = set()
    for slot, items in given.items():
        if slot not in ATTACHMENT_SLOTS:
            raise _attachment_error(f"unknown attachment slot {slot}")
        max_count, max_bytes = ATTACHMENT_SLOTS[slot]
        if len(items) > max_count:
            raise _attachment_error(f"{slot}: at most {max_count} file(s)")
        loaded: list[Attachment] = []
        for item in items:
            name, content = item.name.strip(), item.content
            if item.path:
                if relay is None:
                    raise _attachment_error(f"{item.path}: machine unavailable")
                if files is None:
                    thread, turns = await read_thread(relay, node_id, thread_id)
                    files = thread_files(thread if isinstance(thread, dict) else {}, turns)
                path = allowed_file(item.path, files)
                if path is None:
                    raise _attachment_error(f"{item.path}: not named in this conversation")
                name = name or path.rsplit("/", 1)[-1]
                try:
                    res = await relay.call(node_id, "fs/readFile", {"path": path})
                except Exception as exc:  # noqa: BLE001 - reported to the user
                    raise _attachment_error(f"{name}: {exc}") from exc
                data = res.get("dataBase64") if isinstance(res, dict) else None
                content = data if isinstance(data, str) else ""
            if not name or len(name) > 255:
                raise _attachment_error("attachment name must be 1-255 characters")
            if slot == "images":
                if not _IMAGE_REF.match(item.ref) or item.ref in refs:
                    raise _attachment_error(f"{name}: each screenshot needs a unique ref")
                refs.add(item.ref)
                if name.rsplit(".", 1)[-1].lower() not in _IMAGE_TYPES:
                    raise _attachment_error(f"{name}: screenshots must be PNG, JPEG, GIF or WebP")
            try:
                size = len(base64.b64decode(content, validate=True))
            except (binascii.Error, ValueError) as exc:
                raise _attachment_error(f"{name}: content is not base64") from exc
            if size == 0:
                raise _attachment_error(f"{name}: file is empty")
            if size > max_bytes:
                raise _attachment_error(f"{name}: larger than {max_bytes // _MB} MB")
            ref = item.ref if slot == "images" else ""
            loaded.append(Attachment(name=name, size=size, content=content, ref=ref))
        out[slot] = tuple(loaded)
    return out


def _attachment_error(reason: str) -> OctopError:
    return OctopError(
        ErrorCode.CODEX_REQUIREMENT_ATTACHMENT_INVALID,
        f"attachment: {reason}",
        details={"reason": reason},
    )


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


def _latest_score(events: list[dict[str, Any]]) -> dict[str, Any] | None:
    for event in reversed(events):
        if event.get("kind") in ("submitted", "updated"):
            return None
        if event.get("kind") in ("scorePassed", "scoreRejected", "scorePending", "scoreFailed"):
            return event
    return None


def _score_event(receipt: PlatformReceipt) -> dict[str, Any] | None:
    if receipt.scoring_passed is not None:
        kind = "scorePassed" if receipt.scoring_passed else "scoreRejected"
    elif receipt.score_status in ("SCORING", "FAILED"):
        kind = "scoreFailed" if receipt.score_status == "FAILED" else "scorePending"
    else:
        return None
    return _event(
        kind,
        None,
        score=receipt.score,
        score_summary=receipt.score_summary,
        score_suggestions=list(receipt.score_suggestions) or None,
    )


def _response_error(resp: httpx.Response) -> OctopError:
    message = resp.text[:300]
    code = None
    try:
        data = resp.json()
    except ValueError:
        data = None
    if isinstance(data, dict):
        code = data.get("code")
        for key in ("message", "detail", "error", "title"):
            value = data.get(key)
            if isinstance(value, str) and value:
                message = value[:300]
                break
            if isinstance(value, dict) and isinstance(value.get("message"), str):
                code = value.get("code") or code
                message = value["message"][:300]
                break
    reason = f"HTTP {resp.status_code}: " + (f"{code}: " if code else "") + message
    error = _platform_error(reason)
    error.details.update(platform_status=resp.status_code, platform_code=code)
    return error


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
