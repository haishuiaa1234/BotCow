"""Bindings to existing Octop resources that can be used as future executors."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from octop.infra.codex_hub.policy import NodeAccess, node_access
from octop.infra.db.repos.tool_executors import RegisteredMachine as RegisteredMachine
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission
from octop.infra.utils.ulid import new_short_id

ExecutorKind = Literal["machine", "agent", "codex"]


@dataclass(frozen=True)
class ExecutorTarget:
    kind: ExecutorKind
    target_id: str
    name: str


@dataclass(frozen=True)
class ExecutorBinding:
    executor_id: str
    owner_user_id: int
    kind: ExecutorKind
    target_id: str
    name: str | None


class ToolExecutors:
    def __init__(self, services: SharedServices) -> None:
        self._services = services
        self._repo = services.repos.tool_executor_repo

    def registered_machines(self) -> list[RegisteredMachine]:
        return self._repo.registered_machines()

    def register_machine(self, owner_user_id: int, name: str) -> None:
        if not self._repo.register_machine(new_short_id(), owner_user_id, name):
            raise OctopError(ErrorCode.NOT_FOUND, "active machine owner not found")

    def remove_machine(self, machine_id: str) -> None:
        self._repo.remove_machine(machine_id)

    def targets(self, user: User) -> list[ExecutorTarget]:
        targets = [
            ExecutorTarget("agent", row.agent_id, row.name)
            for row in self._services.agent_repo.list_by_user(user.id, include_disabled=False)
        ]
        if user_has_permission(user, "bridge"):
            targets.extend(
                ExecutorTarget("machine", row.connection_id, row.display_name or row.connection_id)
                for row in self._services.bridge_connection_repo.list_for_owner(user.id)
            )
        if user_has_permission(user, "codex_hub"):
            for team in self._services.codex_hub_repo.list_teams_for_user(user.id):
                member = self._services.codex_hub_repo.get_member(team.team_id, user.id)
                for node in self._services.codex_hub_repo.list_nodes(team.team_id):
                    access = node_access(
                        member_role=member.role if member else None,
                        is_node_owner=node.owner_user_id == user.id,
                        node_shared=node.shared,
                    )
                    if access is NodeAccess.OPERATE:
                        targets.append(ExecutorTarget("codex", node.node_id, node.name))
        return targets

    def list(self, user: User) -> list[ExecutorBinding]:
        names = {(target.kind, target.target_id): target.name for target in self.targets(user)}
        return [
            ExecutorBinding(
                executor_id=row["executor_id"],
                owner_user_id=row["owner_user_id"],
                kind=row["kind"],
                target_id=row["target_id"],
                name=names.get((row["kind"], row["target_id"])),
            )
            for row in self._repo.list(user.id)
        ]

    def attach(self, user: User, kind: ExecutorKind, target_id: str) -> None:
        if not any((item.kind, item.target_id) == (kind, target_id) for item in self.targets(user)):
            raise OctopError(ErrorCode.NOT_FOUND, "executor target not found")
        self._repo.attach(new_short_id(), user.id, kind, target_id)

    def detach(self, user: User, executor_id: str) -> None:
        self._repo.detach(executor_id, user.id)
