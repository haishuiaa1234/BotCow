"""Codex Hub domain service — teams, members, nodes and their access rules."""

from __future__ import annotations

import hashlib
import json
import secrets
import time
from dataclasses import dataclass
from typing import Any, Literal

from octop.infra.codex_hub.policy import (
    ASSIGNABLE_ROLES,
    ROLE_ADMIN,
    ROLE_OWNER,
    ROLE_VIEWER,
    NodeAccess,
    is_manager,
    node_access,
)
from octop.infra.codex_hub.session_access import BotSessionAccess, machine_kind
from octop.infra.db.repos.codex_hub import (
    CodexEnrollmentRow,
    CodexHubRepo,
    CodexNodeRow,
    CodexShareRow,
    CodexTeamRow,
)
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission
from octop.infra.utils.ulid import new_short_id

NODE_TOKEN_PREFIX = "cxn_"
SHARE_TITLE_MAX = 120


def hash_node_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def new_node_token() -> str:
    return NODE_TOKEN_PREFIX + secrets.token_urlsafe(32)


ENROLLMENT_PREFIX = "cxe_"
ENROLLMENT_TTL_SECONDS = 10 * 60


def new_enrollment_code() -> str:
    return ENROLLMENT_PREFIX + secrets.token_urlsafe(32)


@dataclass(frozen=True)
class NodeContext:
    node: CodexNodeRow
    member_role: str
    access: NodeAccess
    is_node_owner: bool


class CodexHubService:
    def __init__(self, services: SharedServices) -> None:
        self._services = services

    @property
    def _repo(self) -> CodexHubRepo:
        return self._services.codex_hub_repo

    def _audit(self, user: User, action: str, target: str, **payload: Any) -> None:
        self._services.audit_repo.write(
            actor=user.username,
            action=f"codex_hub.{action}",
            target=target,
            payload=json.dumps(payload, ensure_ascii=False) if payload else None,
        )

    # ── teams ────────────────────────────────────────────────────────────

    def list_teams(self, user: User) -> list[dict[str, Any]]:
        out = []
        for team in self._repo.list_teams_for_user(user.id):
            member = self._repo.get_member(team.team_id, user.id)
            out.append(self._team_dict(team, member.role if member else None))
        return out

    def create_team(self, user: User, *, name: str, description: str | None) -> dict[str, Any]:
        team = self._repo.create_team(
            team_id=new_short_id(),
            name=_clean_name(name),
            description=(description or "").strip() or None,
            owner_user_id=user.id,
        )
        self._audit(user, "team.create", team.team_id, name=team.name)
        return self._team_dict(team, ROLE_OWNER)

    def update_team(
        self, user: User, team_id: str, *, name: str, description: str | None
    ) -> dict[str, Any]:
        team, role = self._require_team(user, team_id)
        _require(is_manager(role))
        self._repo.update_team(
            team_id, name=_clean_name(name), description=(description or "").strip() or None
        )
        self._audit(user, "team.update", team_id, name=name)
        refreshed = self._repo.get_team(team_id)
        assert refreshed is not None  # noqa: S101
        return self._team_dict(refreshed, role)

    def delete_team(self, user: User, team_id: str) -> list[str]:
        """Delete a team; returns its node ids so callers can drop live links."""
        _team, role = self._require_team(user, team_id)
        _require(role == ROLE_OWNER)
        node_ids = [n.node_id for n in self._repo.list_nodes(team_id)]
        self._repo.delete_team(team_id)
        self._audit(user, "team.delete", team_id)
        return node_ids

    def _require_team(self, user: User, team_id: str) -> tuple[CodexTeamRow, str]:
        team = self._repo.get_team(team_id)
        member = self._repo.get_member(team_id, user.id) if team else None
        if team is None or member is None:
            raise OctopError(ErrorCode.CODEX_TEAM_NOT_FOUND, "team not found")
        return team, member.role

    @staticmethod
    def _team_dict(team: CodexTeamRow, role: str | None) -> dict[str, Any]:
        return {
            "team_id": team.team_id,
            "name": team.name,
            "description": team.description,
            "owner_user_id": team.owner_user_id,
            "my_role": role,
            "created_at": team.created_at,
            "updated_at": team.updated_at,
        }

    # ── members ──────────────────────────────────────────────────────────

    def list_members(self, user: User, team_id: str) -> list[dict[str, Any]]:
        self._require_team(user, team_id)
        return [
            {
                "user_id": m.user_id,
                "username": m.username,
                "display_name": m.display_name,
                "role": m.role,
                "created_at": m.created_at,
            }
            for m in self._repo.list_members(team_id)
        ]

    def member_candidates(self, user: User, team_id: str) -> list[dict[str, Any]]:
        """Active users a team manager can add (not yet members).

        ``has_access`` tells whether the user also holds the ``codex_hub``
        module permission; without it they cannot open Codex Hub.
        """
        _team, my_role = self._require_team(user, team_id)
        _require(is_manager(my_role))
        members = {m.user_id for m in self._repo.list_members(team_id)}
        out: list[dict[str, Any]] = []
        for row in self._services.user_repo.list():
            if row.id in members:
                continue
            probe = User(
                id=row.id,
                username=row.username,
                role=str(row.role),
                display_name=row.display_name,
                permissions=list(row.permissions),
            )
            out.append(
                {
                    "user_id": row.id,
                    "username": row.username,
                    "display_name": row.display_name,
                    "has_access": user_has_permission(probe, "codex_hub"),
                }
            )
        return out

    def add_member(self, user: User, team_id: str, *, username: str, role: str) -> None:
        _team, my_role = self._require_team(user, team_id)
        self._check_role_change(my_role, role)
        target = self._services.user_repo.get_by_username(username.strip())
        if target is None:
            raise OctopError(ErrorCode.NOT_FOUND, "user not found")
        existing = self._repo.get_member(team_id, target.id)
        if existing is not None:
            self._check_target(my_role, existing.role)
        self._repo.upsert_member(team_id, target.id, role)
        self._audit(user, "member.add", team_id, username=target.username, role=role)

    def update_member(self, user: User, team_id: str, user_id: int, *, role: str) -> None:
        _team, my_role = self._require_team(user, team_id)
        self._check_role_change(my_role, role)
        existing = self._repo.get_member(team_id, user_id)
        if existing is None:
            raise OctopError(ErrorCode.NOT_FOUND, "member not found")
        self._check_target(my_role, existing.role)
        self._repo.upsert_member(team_id, user_id, role)
        self._audit(user, "member.update", team_id, username=existing.username, role=role)

    def remove_member(self, user: User, team_id: str, user_id: int) -> None:
        _team, my_role = self._require_team(user, team_id)
        existing = self._repo.get_member(team_id, user_id)
        if existing is None:
            raise OctopError(ErrorCode.NOT_FOUND, "member not found")
        if user_id != user.id:
            _require(is_manager(my_role))
            self._check_target(my_role, existing.role)
        _require(existing.role != ROLE_OWNER)
        self._repo.remove_member(team_id, user_id)
        self._audit(user, "member.remove", team_id, username=existing.username)

    @staticmethod
    def _check_role_change(my_role: str, new_role: str) -> None:
        if new_role not in ASSIGNABLE_ROLES:
            raise OctopError(ErrorCode.FORBIDDEN, f"invalid role: {new_role}", status=400)
        _require(is_manager(my_role))
        if new_role == ROLE_ADMIN:
            _require(my_role == ROLE_OWNER)

    @staticmethod
    def _check_target(my_role: str, target_role: str) -> None:
        """Owners manage everyone; admins only manage members and viewers."""
        _require(target_role != ROLE_OWNER)
        if my_role == ROLE_ADMIN:
            _require(target_role not in (ROLE_ADMIN, ROLE_OWNER))

    # ── nodes ────────────────────────────────────────────────────────────

    def _responsible_user_id(self, node: CodexNodeRow) -> int:
        responsible_id = self._services.repos.responsible_repo.get("codex", node.node_id)
        return int(responsible_id) if responsible_id is not None else int(node.owner_user_id)

    def list_nodes(self, user: User, team_id: str) -> list[dict[str, Any]]:
        _team, role = self._require_team(user, team_id)
        out = []
        for node in self._repo.list_nodes(team_id):
            is_responsible = self._responsible_user_id(node) == user.id
            has_machine_grant = BotSessionAccess(self._services, node, user.id).all_sessions
            if is_responsible or has_machine_grant:
                access = NodeAccess.OPERATE
            else:
                access = node_access(
                    member_role=role,
                    is_node_owner=node.owner_user_id == user.id,
                    node_shared=node.shared,
                )
            data = self.node_dict(node, access, viewer_user_id=user.id)
            data["can_resume_enrollment"] = (
                role != ROLE_VIEWER
                and (node.owner_user_id == user.id or is_responsible)
                and node.last_seen_at is None
                and self._repo.has_enrollment(node.node_id)
            )
            out.append(data)
        return out

    def create_node(
        self,
        user: User,
        team_id: str,
        *,
        name: str,
        shared: bool,
        kind: Literal["codex", "claude", "antigravity"] | None = None,
    ) -> tuple[dict[str, Any], str]:
        _team, role = self._require_team(user, team_id)
        _require(role != ROLE_VIEWER)
        token = new_node_token()
        node = self._repo.create_node(
            node_id=new_short_id(),
            team_id=team_id,
            owner_user_id=user.id,
            name=_clean_name(name),
            token_hash=hash_node_token(token),
            shared=shared,
            platform=kind if kind in {"claude", "antigravity"} else None,
        )
        self._audit(user, "node.create", node.node_id, team_id=team_id, name=node.name)
        return self.node_dict(node, NodeAccess.OPERATE, viewer_user_id=user.id), token

    def update_node(self, user: User, node_id: str, *, name: str, shared: bool) -> dict[str, Any]:
        ctx = self.node_context(user, node_id, manage=True)
        self._repo.update_node(node_id, name=_clean_name(name), shared=shared)
        self._audit(user, "node.update", node_id, name=name, shared=shared)
        node = self._repo.get_node(node_id)
        assert node is not None  # noqa: S101
        return self.node_dict(node, ctx.access)

    def rotate_token(self, user: User, node_id: str) -> str:
        self.node_context(user, node_id, manage=True)
        token = new_node_token()
        self._repo.set_node_token(node_id, hash_node_token(token))
        self._audit(user, "node.rotate_token", node_id)
        return token

    @staticmethod
    def _new_enrollment(user: User, node_id: str) -> tuple[CodexEnrollmentRow, str]:
        now = int(time.time())
        code = new_enrollment_code()
        return CodexEnrollmentRow(
            enrollment_id=new_short_id(),
            node_id=node_id,
            owner_user_id=user.id,
            code_hash=hash_node_token(code),
            created_at=now,
            expires_at=now + ENROLLMENT_TTL_SECONDS,
            consumed_at=None,
        ), code

    def create_enrollment(
        self,
        user: User,
        team_id: str,
        *,
        name: str,
        shared: bool,
        kind: Literal["codex", "claude", "antigravity"] | None = None,
    ) -> tuple[CodexEnrollmentRow, str]:
        _team, role = self._require_team(user, team_id)
        _require(role != ROLE_VIEWER)
        intent, code = self._new_enrollment(user, new_short_id())
        node = self._repo.create_node(
            node_id=intent.node_id,
            team_id=team_id,
            owner_user_id=user.id,
            name=_clean_name(name),
            token_hash=hash_node_token(new_node_token()),
            shared=shared,
            platform=kind if kind in {"claude", "antigravity"} else None,
            enrollment=intent,
        )
        self._audit(user, "node.create", node.node_id, team_id=team_id, name=node.name)
        return intent, code

    def refresh_enrollment(self, user: User, node_id: str) -> tuple[CodexEnrollmentRow, str]:
        ctx = self.node_context(user, node_id, manage=True)
        _require(ctx.is_node_owner and ctx.member_role != ROLE_VIEWER)
        intent, code = self._new_enrollment(user, node_id)
        if not self._repo.refresh_enrollment(intent):
            raise OctopError(ErrorCode.CODEX_NODE_NOT_FOUND, "pending enrollment not found")
        self._audit(user, "node.enrollment.create", node_id)
        return intent, code

    def redeem_enrollment(
        self, code: str, existing_token: str | None = None
    ) -> tuple[str, str] | None:
        if not code.startswith(ENROLLMENT_PREFIX):
            return None
        token = new_node_token()
        result = self._repo.redeem_enrollment(
            hash_node_token(code),
            hash_node_token(token),
            now=int(time.time()),
            existing_token_hash=hash_node_token(existing_token) if existing_token else None,
        )
        if result is None:
            return None
        node_id, reused = result
        return node_id, existing_token if reused and existing_token else token

    def enrollment_state(
        self, user: User, node_id: str, enrollment_id: str
    ) -> Literal["pending", "connecting", "expired"]:
        ctx = self.node_context(user, node_id)
        row = self._repo.get_enrollment(enrollment_id)
        if row is None or row.node_id != ctx.node.node_id or row.owner_user_id != user.id:
            raise OctopError(ErrorCode.CODEX_NODE_NOT_FOUND, "enrollment not found")
        if row.expires_at <= int(time.time()):
            return "expired"
        return "connecting" if row.consumed_at is not None else "pending"

    def delete_node(self, user: User, node_id: str) -> None:
        self.node_context(user, node_id, manage=True)
        self._repo.delete_node(node_id)
        self._audit(user, "node.delete", node_id)

    def node_context(self, user: User, node_id: str, *, manage: bool = False) -> NodeContext:
        """Resolve the caller's access to a node.

        ``manage`` (rename / rotate / delete) is allowed for the node's responsible user,
        the node owner, and team owners/admins; otherwise at least view access is required.
        """
        node = self._repo.get_node(node_id)
        member = self._repo.get_member(node.team_id, user.id) if node else None
        if node is None or member is None:
            raise OctopError(ErrorCode.CODEX_NODE_NOT_FOUND, "node not found")
        is_owner = node.owner_user_id == user.id
        is_responsible = self._responsible_user_id(node) == user.id
        has_machine_grant = BotSessionAccess(self._services, node, user.id).all_sessions
        if is_responsible or has_machine_grant:
            access = NodeAccess.OPERATE
        else:
            access = node_access(
                member_role=member.role, is_node_owner=is_owner, node_shared=node.shared
            )
        if manage:
            _require(is_responsible or is_owner or is_manager(member.role))
        elif access is NodeAccess.NONE:
            raise OctopError(ErrorCode.CODEX_NODE_NOT_FOUND, "node not found")
        return NodeContext(
            node=node, member_role=member.role, access=access, is_node_owner=is_owner
        )

    def authenticate_node(self, token: str) -> CodexNodeRow | None:
        if not token.startswith(NODE_TOKEN_PREFIX):
            return None
        return self._repo.get_node_by_token_hash(hash_node_token(token))

    def touch_node(self, node_id: str, info: dict[str, Any]) -> None:
        self._repo.touch_node(
            node_id,
            hostname=_short(info.get("hostname")),
            platform=_short(info.get("platform")),
            codex_version=_short(info.get("codex_version")),
        )

    def audit_rpc(self, user: User, node_id: str, method: str, thread_id: str | None) -> None:
        self._audit(user, f"rpc.{method}", node_id, thread_id=thread_id)

    def node_dict(
        self,
        node: CodexNodeRow,
        access: NodeAccess,
        *,
        viewer_user_id: int | None = None,
    ) -> dict[str, Any]:
        owner = self._services.user_repo.get(node.owner_user_id)
        responsible_id = self._responsible_user_id(node)
        responsible = self._services.user_repo.get(responsible_id)
        data: dict[str, Any] = {
            "node_id": node.node_id,
            "team_id": node.team_id,
            "name": node.name,
            "shared": node.shared,
            "owner_user_id": node.owner_user_id,
            "owner_username": owner.username if owner else None,
            "responsible_user_id": responsible_id,
            "responsible_name": (responsible.display_name or responsible.username)
            if responsible
            else None,
            "hostname": node.hostname,
            "platform": node.platform,
            "codex_version": node.codex_version,
            "last_seen_at": node.last_seen_at,
            "access": access.name.lower(),
            "kind": machine_kind(node),
            "created_at": node.created_at,
        }
        if viewer_user_id is not None:
            data["mine"] = responsible_id == viewer_user_id
        return data

    async def publish_agent(
        self,
        user: User,
        node_id: str,
        thread_id: str,
        registry: Any,
        *,
        name: str,
        instructions: str,
    ) -> str:
        """Seed a new owned agent and publish its reviewed instructions as a template."""
        from octop.infra.agents.experts.published_creation import publish_agent_expert
        from octop.infra.agents.manager import AgentCreateSpec

        node = self._repo.get_node(node_id)
        _require(node is not None and BotSessionAccess(self._services, node, user.id).all_sessions)

        async def seed_and_publish(row: Any, workspace: Any) -> None:
            await workspace.awrite_text("SOUL.md", instructions, force=True)
            await publish_agent_expert(
                services=self._services,
                registry=registry,
                user=user,
                source=row,
                workspace=workspace,
                name=name,
            )

        row = await registry.create(
            AgentCreateSpec(name=name, user_id=user.id),
            workspace_initializer=seed_and_publish,
            defer_bootstrap=True,
        )
        self._audit(user, "agent.publish", row.agent_id, node_id=node_id, thread_id=thread_id)
        return str(row.agent_id)

    # ── shared sessions ──────────────────────────────────────────────────
    # Shares are visible to every user with the codex_hub permission; only
    # the machine owner can share its threads, and forks land on a machine
    # the forker owns.

    def own_node(self, user: User, node_id: str) -> NodeContext:
        ctx = self.node_context(user, node_id)
        _require(ctx.is_node_owner)
        return ctx

    def save_share(
        self,
        user: User,
        node_id: str,
        thread_id: str,
        *,
        title: str | None,
        description: str | None,
        snapshot: dict[str, Any],
        snapshot_json: str,
    ) -> dict[str, Any]:
        self.own_node(user, node_id)
        raw_meta, raw_turns = snapshot.get("thread"), snapshot.get("turns")
        meta: dict[str, Any] = raw_meta if isinstance(raw_meta, dict) else {}
        turns: list[Any] = raw_turns if isinstance(raw_turns, list) else []
        fallback = meta.get("name") or meta.get("preview") or "Codex"
        share_id = self._repo.upsert_share(
            share_id=new_short_id(),
            owner_user_id=user.id,
            node_id=node_id,
            thread_id=thread_id,
            title=_share_title(title or str(fallback)),
            description=(description or "").strip()[:2000] or None,
            cwd=_short(meta.get("cwd"), 1024),
            model=_short(meta.get("model")),
            turn_count=len(turns),
            snapshot=snapshot_json,
        )
        self._audit(user, "share.save", share_id, node_id=node_id, thread_id=thread_id)
        return self.get_share(user, share_id, with_snapshot=False)

    def list_shares(self, user: User) -> list[dict[str, Any]]:
        return [
            self._share_dict(user, row)
            for row in self._repo.list_shares()
            if self._may_read_share(user, row)
        ]

    def get_share(self, user: User, share_id: str, *, with_snapshot: bool = True) -> dict[str, Any]:
        row = self._require_share(share_id, with_snapshot=with_snapshot)
        _require(self._may_read_share(user, row))
        out = self._share_dict(user, row)
        if with_snapshot:
            out["snapshot"] = json.loads(row.snapshot or "{}")
        return out

    def share_snapshot(self, user: User, share_id: str) -> tuple[CodexShareRow, dict[str, Any]]:
        row = self._require_share(share_id, with_snapshot=True)
        _require(self._may_read_share(user, row))
        return row, json.loads(row.snapshot or "{}")

    def find_share(self, user: User, node_id: str, thread_id: str) -> dict[str, Any] | None:
        """The share of a thread on a node the caller can see, if any."""
        self.node_context(user, node_id)
        row = self._repo.find_share(node_id, thread_id)
        return self._share_dict(user, row) if row and self._may_read_share(user, row) else None

    def _may_read_share(self, user: User, row: CodexShareRow) -> bool:
        node = self._repo.get_node(row.node_id)
        return node is not None and BotSessionAccess(self._services, node, user.id).can_read(
            row.thread_id
        )

    def update_share(
        self, user: User, share_id: str, *, title: str, description: str | None
    ) -> dict[str, Any]:
        row = self._require_share(share_id)
        _require(self._can_manage_share(user, row))
        self._repo.update_share(
            share_id,
            title=_share_title(title),
            description=(description or "").strip()[:2000] or None,
        )
        self._audit(user, "share.update", share_id)
        return self.get_share(user, share_id, with_snapshot=False)

    def delete_share(self, user: User, share_id: str) -> None:
        row = self._require_share(share_id)
        _require(self._can_manage_share(user, row))
        self._repo.delete_share(share_id)
        self._audit(user, "share.delete", share_id)

    def record_fork(self, user: User, share_id: str, node_id: str, thread_id: str) -> None:
        self._repo.record_fork(
            share_id=share_id, user_id=user.id, node_id=node_id, thread_id=thread_id
        )
        self._audit(user, "share.fork", share_id, node_id=node_id, thread_id=thread_id)

    def fork_origin(self, user: User, node_id: str, thread_id: str) -> dict[str, Any] | None:
        self.node_context(user, node_id)
        row = self._repo.fork_origin(node_id, thread_id)
        return self._share_dict(user, row) if row else None

    def _require_share(self, share_id: str, *, with_snapshot: bool = False) -> CodexShareRow:
        row = self._repo.get_share(share_id, with_snapshot=with_snapshot)
        if row is None:
            raise OctopError(ErrorCode.CODEX_SHARE_NOT_FOUND, "share not found")
        return row

    @staticmethod
    def _can_manage_share(user: User, row: CodexShareRow) -> bool:
        return row.owner_user_id == user.id or user.is_admin

    def _share_dict(self, user: User, row: CodexShareRow) -> dict[str, Any]:
        return {
            "share_id": row.share_id,
            "title": row.title,
            "description": row.description,
            "owner_user_id": row.owner_user_id,
            "owner_username": row.owner_username,
            "owner_display_name": row.owner_display_name,
            "node_id": row.node_id,
            "node_name": row.node_name,
            "thread_id": row.thread_id,
            "cwd": row.cwd,
            "model": row.model,
            "turn_count": row.turn_count,
            "fork_count": row.fork_count,
            "mine": row.owner_user_id == user.id,
            "can_manage": self._can_manage_share(user, row),
            "created_at": row.created_at,
            "updated_at": row.updated_at,
        }


def _require(ok: bool) -> None:
    if not ok:
        raise OctopError(ErrorCode.FORBIDDEN, "insufficient team role")


def _clean_name(name: str) -> str:
    cleaned = (name or "").strip()
    if not cleaned or len(cleaned) > 64:
        raise OctopError(ErrorCode.FORBIDDEN, "name must be 1-64 characters", status=400)
    return cleaned


def _short(value: Any, limit: int = 128) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    return value.strip()[:limit]


def _share_title(title: str) -> str:
    cleaned = " ".join((title or "").split())
    if not cleaned:
        raise OctopError(ErrorCode.FORBIDDEN, "title must not be empty", status=400)
    return cleaned[:SHARE_TITLE_MAX]
