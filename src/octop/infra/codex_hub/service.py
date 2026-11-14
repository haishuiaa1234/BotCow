"""Codex Hub domain service — teams, members, nodes and their access rules."""

from __future__ import annotations

import hashlib
import json
import secrets
from dataclasses import dataclass
from typing import Any

from octop.infra.codex_hub.policy import (
    ASSIGNABLE_ROLES,
    ROLE_ADMIN,
    ROLE_OWNER,
    ROLE_VIEWER,
    NodeAccess,
    is_manager,
    node_access,
)
from octop.infra.db.repos.codex_hub import CodexHubRepo, CodexNodeRow, CodexTeamRow
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission
from octop.infra.utils.ulid import new_short_id

NODE_TOKEN_PREFIX = "cxn_"


def hash_node_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def new_node_token() -> str:
    return NODE_TOKEN_PREFIX + secrets.token_urlsafe(32)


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

    def list_nodes(self, user: User, team_id: str) -> list[dict[str, Any]]:
        _team, role = self._require_team(user, team_id)
        out = []
        for node in self._repo.list_nodes(team_id):
            access = node_access(
                member_role=role,
                is_node_owner=node.owner_user_id == user.id,
                node_shared=node.shared,
            )
            if access is NodeAccess.NONE and not is_manager(role):
                continue
            out.append(self.node_dict(node, access))
        return out

    def create_node(
        self, user: User, team_id: str, *, name: str, shared: bool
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
        )
        self._audit(user, "node.create", node.node_id, team_id=team_id, name=node.name)
        return self.node_dict(node, NodeAccess.OPERATE), token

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

    def delete_node(self, user: User, node_id: str) -> None:
        self.node_context(user, node_id, manage=True)
        self._repo.delete_node(node_id)
        self._audit(user, "node.delete", node_id)

    def node_context(self, user: User, node_id: str, *, manage: bool = False) -> NodeContext:
        """Resolve the caller's access to a node.

        ``manage`` (rename / rotate / delete) is allowed for the node owner and
        team owners/admins; otherwise at least view access is required.
        """
        node = self._repo.get_node(node_id)
        member = self._repo.get_member(node.team_id, user.id) if node else None
        if node is None or member is None:
            raise OctopError(ErrorCode.CODEX_NODE_NOT_FOUND, "node not found")
        is_owner = node.owner_user_id == user.id
        access = node_access(
            member_role=member.role, is_node_owner=is_owner, node_shared=node.shared
        )
        if manage:
            _require(is_owner or is_manager(member.role))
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

    def node_dict(self, node: CodexNodeRow, access: NodeAccess) -> dict[str, Any]:
        owner = self._services.user_repo.get(node.owner_user_id)
        return {
            "node_id": node.node_id,
            "team_id": node.team_id,
            "name": node.name,
            "shared": node.shared,
            "owner_user_id": node.owner_user_id,
            "owner_username": owner.username if owner else None,
            "hostname": node.hostname,
            "platform": node.platform,
            "codex_version": node.codex_version,
            "last_seen_at": node.last_seen_at,
            "access": access.name.lower(),
            "created_at": node.created_at,
        }


def _require(ok: bool) -> None:
    if not ok:
        raise OctopError(ErrorCode.FORBIDDEN, "insufficient team role")


def _clean_name(name: str) -> str:
    cleaned = (name or "").strip()
    if not cleaned or len(cleaned) > 64:
        raise OctopError(ErrorCode.FORBIDDEN, "name must be 1-64 characters", status=400)
    return cleaned


def _short(value: Any) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    return value.strip()[:128]
