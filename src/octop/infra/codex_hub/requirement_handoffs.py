"""Requirement transfers and workspace preparation on the target machine."""

from __future__ import annotations

import asyncio
import json
import logging
import re
from pathlib import PurePosixPath, PureWindowsPath
from typing import TYPE_CHECKING, Literal

from pydantic import BaseModel

from octop.infra.codex_hub.workspace import is_sensitive, path_within
from octop.infra.db.repos._base import now_ts
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.utils.ulid import new_short_id

if TYPE_CHECKING:
    from octop.infra.codex_hub.relay import CodexRelay
    from octop.infra.codex_hub.requirements import RequirementService
    from octop.infra.db.services import SharedServices

# REPORT_REPOSITORY = "https://e.coding.net/geneseeq/baogaozidonghua/Geneseeq_OncologyReportAutomation.git"
# REPORT_BRANCH = "master"  # Automatic cloning is paused; use the selected existing workspace.
TRANSFER_PREFIX = "codex_requirement_transfer:"
PREPARATION_LEASE = 1800
logger = logging.getLogger(__name__)


class HandoffPreparationError(Exception):
    def __init__(self, stage: str) -> None:
        self.stage = stage
        super().__init__(stage)


class RequirementHandoffRequest(BaseModel):
    request_id: str
    requirement_id: str
    number: str
    title: str
    source_node_id: str
    source_thread_id: str
    requested_by: int
    requested_by_name: str
    target_node_id: str
    target_node_name: str
    target_user_id: int
    status: Literal["pending", "preparing", "failed", "accepted", "rejected", "cancelled"] = (
        "pending"
    )
    created_at: int
    updated_at: int
    cwd: str | None = None
    repository_ready: bool = False
    target_thread_id: str | None = None
    error: (
        Literal[
            "clone",
            "prepare",
            "interrupted",
            "directory",
            "download",
            "create_chat",
            "copy_documents",
            "responsible",
            "save",
        ]
        | None
    ) = None

    def encoded(self) -> str:
        return self.model_dump_json()


class HandoffDirectoryEntry(BaseModel):
    fileName: str
    isDirectory: bool
    isFile: bool = False


class HandoffDirectories(BaseModel):
    roots: list[str]
    entries: list[HandoffDirectoryEntry] = []


def workspace_path(directory: str) -> str:
    directory = directory.strip()
    windows = bool(re.match(r"^[A-Za-z]:", directory)) or directory.startswith("\\\\")
    path = PureWindowsPath(directory) if windows else PurePosixPath(directory)
    if not path.is_absolute() or ".." in path.parts or any(ord(char) < 32 for char in directory):
        raise ValueError("absolute workspace directory required")
    return str(path)


class RequirementHandoffs:
    def __init__(
        self, services: SharedServices, requirements: RequirementService, relay: CodexRelay
    ) -> None:
        self.services = services
        self.requirements = requirements
        self.relay = relay

    def _all(self) -> list[RequirementHandoffRequest]:
        return [
            RequirementHandoffRequest.model_validate_json(raw)
            for raw in self.services.codex_hub_repo.list_requirement_transfers()
        ]

    def _responsible(self, node_id: str) -> int:
        node = self.services.codex_hub_repo.get_node(node_id)
        if node is None:
            raise OctopError(ErrorCode.CODEX_NODE_NOT_FOUND, "machine not found")
        return self.services.repos.responsible_repo.get("codex", node_id) or node.owner_user_id

    def _is_responsible_login(self, user: User, expected_id: int) -> bool:
        if user.id == expected_id:
            return True
        expected = self.services.user_repo.get(expected_id)
        expected_label = (expected.display_name or expected.username).strip() if expected else ""
        return bool(expected_label and expected_label == user.label.strip())

    def _get(self, request_id: str) -> RequirementHandoffRequest:
        request = next((item for item in self._all() if item.request_id == request_id), None)
        if request is None:
            raise OctopError(ErrorCode.NOT_FOUND, "handoff request not found")
        return request

    def _receiver(self, user: User, request_id: str) -> RequirementHandoffRequest:
        request = self._get(request_id)
        if not self._is_responsible_login(user, self._responsible(request.target_node_id)):
            raise OctopError(
                ErrorCode.FORBIDDEN,
                "only the target machine responsible may choose a workspace",
            )
        return request

    def _save(self, before: RequirementHandoffRequest, after: RequirementHandoffRequest) -> None:
        if not self.services.codex_hub_repo.compare_requirement_transfer(
            before.requirement_id, before.encoded(), after.encoded()
        ):
            raise OctopError(ErrorCode.FORBIDDEN, "handoff request changed", status=409)

    def incoming(self, user: User) -> list[RequirementHandoffRequest]:
        responsible_nodes = {
            node.node_id
            for node in self.services.codex_hub_repo.list_all_nodes()
            if self._is_responsible_login(user, self._responsible(node.node_id))
        }
        items = []
        for item in self._all():
            if item.target_node_id not in responsible_nodes:
                continue
            source = self.services.codex_hub_repo.get_requirement(
                item.source_node_id, item.source_thread_id
            )
            # Older versions allowed a new request after an already completed handoff.
            if (
                item.status != "accepted"
                and source
                and any(event.get("kind") == "manualHandoff" for event in json.loads(source.events))
            ):
                continue
            items.append(item)
        return sorted(
            items,
            key=lambda item: item.updated_at,
            reverse=True,
        )

    async def create(
        self, user: User, node_id: str, thread_id: str, target_node_id: str
    ) -> RequirementHandoffRequest:
        row, target, data = await self.requirements.validate_handoff(
            user, node_id, thread_id, target_node_id
        )
        previous_raw = self.services.settings_repo.get(TRANSFER_PREFIX + row.requirement_id)
        if previous_raw:
            previous = RequirementHandoffRequest.model_validate_json(previous_raw)
            if previous.status in {"pending", "preparing", "failed"}:
                if previous.target_node_id == target_node_id:
                    return previous
                raise OctopError(ErrorCode.FORBIDDEN, "another handoff is pending", status=409)
            if previous.status == "accepted":
                raise OctopError(ErrorCode.FORBIDDEN, "requirement already handed off", status=409)
        target_user = self.services.user_repo.get(self._responsible(target_node_id))
        if target_user is None:
            raise OctopError(ErrorCode.FORBIDDEN, "target machine responsible no longer exists")
        await self.requirements.confirm_handoff_responsible(
            row.number,
            (target_user.display_name or target_user.username).strip(),
            int(data["revision"]),
        )
        request = RequirementHandoffRequest(
            request_id=new_short_id(),
            requirement_id=row.requirement_id,
            number=row.number,
            title=data.get("title") or row.title,
            source_node_id=node_id,
            source_thread_id=thread_id,
            requested_by=user.id,
            requested_by_name=user.label,
            target_node_id=target_node_id,
            target_node_name=target.name,
            target_user_id=self._responsible(target_node_id),
            created_at=now_ts(),
            updated_at=now_ts(),
        )
        if not self.services.codex_hub_repo.compare_requirement_transfer(
            row.requirement_id, previous_raw, request.encoded()
        ):
            raise OctopError(ErrorCode.FORBIDDEN, "handoff request changed", status=409)
        self.requirements._audit(user, "handoff_requested", row)
        return request

    def reject(self, user: User, request_id: str) -> RequirementHandoffRequest:
        before = self._receiver(user, request_id)
        if before.status == "rejected":
            return before
        if before.status not in {"pending", "failed"}:
            raise OctopError(ErrorCode.FORBIDDEN, "handoff is not awaiting a decision", status=409)
        after = before.model_copy(update={"status": "rejected", "updated_at": now_ts()})
        self._save(before, after)
        return after

    def cancel(self, user: User, request_id: str) -> RequirementHandoffRequest:
        before = self._get(request_id)
        if before.requested_by != user.id:
            raise OctopError(ErrorCode.FORBIDDEN, "only the requester may cancel")
        if before.status == "cancelled":
            return before
        if before.status not in {"pending", "failed"}:
            raise OctopError(ErrorCode.FORBIDDEN, "handoff cannot be cancelled", status=409)
        after = before.model_copy(update={"status": "cancelled", "updated_at": now_ts()})
        self._save(before, after)
        return after

    async def directories(self, user: User, request_id: str, path: str) -> HandoffDirectories:
        request = self._receiver(user, request_id)
        if not self.relay.is_online(request.target_node_id):
            raise OctopError(ErrorCode.CODEX_NODE_OFFLINE, "target machine is offline")
        roots = await self.relay.workspaces.roots(self.relay, request.target_node_id)
        if not path:
            return HandoffDirectories(roots=roots)
        self._check_path(request, path, user, roots)
        result = await self.relay.call(request.target_node_id, "fs/readDirectory", {"path": path})
        return HandoffDirectories(
            roots=roots,
            entries=[
                HandoffDirectoryEntry.model_validate(entry)
                for entry in result.get("entries", [])
                if entry.get("isDirectory")
            ],
        )

    def _check_path(
        self, request: RequirementHandoffRequest, parent: str, user: User, roots: list[str]
    ) -> str:
        try:
            cwd = workspace_path(parent)
        except ValueError as exc:
            raise OctopError(ErrorCode.FORBIDDEN, "choose an absolute workspace directory") from exc
        node = self.services.codex_hub_repo.get_node(request.target_node_id)
        configured = (self.relay.link_info(request.target_node_id) or {}).get("workspace_roots")
        allowed = configured or (roots if node is None or node.owner_user_id != user.id else [])
        if is_sensitive(cwd) or (allowed and not path_within(cwd, allowed)):
            raise OctopError(ErrorCode.FORBIDDEN, "path outside target workspace roots")
        if node is not None and node.owner_user_id != user.id and not allowed:
            raise OctopError(ErrorCode.FORBIDDEN, "target has no allowed workspace roots")
        return cwd

    async def accept(
        self, user: User, request_id: str, parent_directory: str
    ) -> RequirementHandoffRequest:
        before = self._receiver(user, request_id)
        if before.status == "accepted":
            return before
        if before.status == "preparing" and now_ts() - before.updated_at < PREPARATION_LEASE:
            return before
        if before.status not in {"pending", "failed", "preparing"}:
            raise OctopError(ErrorCode.FORBIDDEN, "handoff is no longer pending", status=409)
        if not self.relay.is_online(before.target_node_id):
            raise OctopError(ErrorCode.CODEX_NODE_OFFLINE, "target machine is offline")
        roots = await self.relay.workspaces.roots(self.relay, before.target_node_id)
        cwd = self._check_path(before, parent_directory, user, roots)
        current = before.model_copy(
            update={
                "status": "preparing",
                "updated_at": now_ts(),
                "cwd": cwd,
                "error": None,
                "repository_ready": False,
            }
        )
        self._save(before, current)
        stage = "prepare"
        try:
            sender_row = self.services.user_repo.get(current.requested_by)
            if sender_row is None:
                raise OctopError(ErrorCode.FORBIDDEN, "requester no longer exists")
            sender = User(
                id=sender_row.id,
                username=sender_row.username,
                role=sender_row.role,
                display_name=sender_row.display_name,
            )
            row, _, _ = await self.requirements.validate_handoff(
                sender, current.source_node_id, current.source_thread_id, current.target_node_id
            )
            if row.requirement_id != current.requirement_id:
                raise OctopError(ErrorCode.FORBIDDEN, "source requirement changed")
            # Use the selected existing checkout directly, including any local changes.
            stage = "directory"
            await self.relay.call(current.target_node_id, "fs/readDirectory", {"path": cwd})
            # Automatic clone and origin checks are paused while reusing an existing workspace.
            # stage = "clone"
            # if not current.repository_ready:
            #     result = await self.relay.call(
            #         current.target_node_id,
            #         "command/exec",
            #         {
            #             "command": [
            #                 "git",
            #                 "-c",
            #                 "credential.interactive=never",
            #                 "clone",
            #                 "--branch",
            #                 REPORT_BRANCH,
            #                 "--single-branch",
            #                 "--",
            #                 REPORT_REPOSITORY,
            #                 cwd,
            #             ],
            #             "cwd": parent_directory.strip(),
            #             "sandboxPolicy": {"type": "dangerFullAccess"},
            #             "timeoutMs": 300000,
            #             "env": {"GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "Never"},
            #         },
            #         timeout=330,
            #     )
            #     if result.get("exitCode") != 0:
            #         raise ValueError("clone failed")
            #     prepared = current.model_copy(
            #         update={"repository_ready": True, "updated_at": now_ts()}
            #     )
            #     self._save(current, prepared)
            #     current = prepared
            # # A failed later step may be retried; never reset or clean an existing checkout.
            # verified = await self.relay.call(
            #     current.target_node_id,
            #     "command/exec",
            #     {
            #         "command": ["git", "remote", "get-url", "origin"],
            #         "cwd": cwd,
            #     },
            # )
            # if (
            #     verified.get("exitCode") != 0
            #     or str(verified.get("stdout") or "").strip() != REPORT_REPOSITORY
            # ):
            #     raise ValueError("repository verification failed")
            prepared = current.model_copy(update={"repository_ready": True, "updated_at": now_ts()})
            self._save(current, prepared)
            current = prepared
            stage = "prepare"
            await asyncio.wait_for(
                self.requirements.deliver_handoff(sender, current, user, self.relay), timeout=600
            )
            return self._get(request_id)
        except BaseException as exc:
            if isinstance(exc, HandoffPreparationError):
                stage = exc.stage
            if isinstance(exc, Exception):
                logger.exception("Requirement handoff %s failed at %s", request_id, stage)
            failed = current.model_copy(
                update={
                    "status": "failed",
                    "updated_at": now_ts(),
                    "error": "interrupted" if isinstance(exc, asyncio.CancelledError) else stage,
                }
            )
            self.services.codex_hub_repo.compare_requirement_transfer(
                current.requirement_id, current.encoded(), failed.encoded()
            )
            if isinstance(exc, (asyncio.CancelledError, KeyboardInterrupt, SystemExit)):
                raise
            return self._get(request_id)
