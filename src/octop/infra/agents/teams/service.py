"""Team roster rules and host-expert helpers."""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from octop.infra.agents.experts.avatar import (
    agent_avatar_api_path,
    display_agent_icon_url,
    read_workspace_avatar,
)
from octop.infra.agents.settings.tool_catalog import BUILTIN_TOOL_CATALOG
from octop.infra.agents.teams.jobs import TeamJobTracker
from octop.infra.db.repos.agents import AgentRow
from octop.infra.db.services import RepoBundle
from octop.infra.errors import ErrorCode, OctopError

TEAM_KIND = "team"
EXPERT_KIND = "expert"
TEAM_TEMPLATE_NAME = "team-host"
TEAM_MIN_MEMBERS = 2
TEAM_AVATAR_URL = "/experts/avatars/team-host.svg"
TEMPLATE_DIR = Path(__file__).resolve().parent / "template"
TEAM_MANIFEST_WORKSPACE = ".octop/manifest.json"

# Hosts only dispatch and keep light memory/time — members do the work.
HOST_TOOLS_ALLOWED: frozenset[str] = frozenset(
    {
        "agent_list",
        "ask_agent",
        "bot_list",
        "dispatch_bot",
        "orca_run_dag",
        "orca_retry_task",
        "orca_get_run",
        "memory_search",
        "memory_get",
        "current_time",
    }
)

HostMode = Literal["dedicated", "agent", "codex"]
VALID_HOST_MODES: frozenset[str] = frozenset({"dedicated", "agent", "codex"})

OrchestrationMode = Literal["conversational", "orca_dag"]
VALID_ORCHESTRATION_MODES: frozenset[str] = frozenset({"conversational", "orca_dag"})


@dataclass(frozen=True)
class TeamOrchestrationConfig:
    mode: OrchestrationMode = "conversational"
    max_retries: int = 1
    default_worktree: bool = True
    require_approval: bool = False

    def to_manifest(self) -> dict[str, Any]:
        return {
            "mode": self.mode,
            "max_retries": max(0, min(5, int(self.max_retries))),
            "default_worktree": bool(self.default_worktree),
            "require_approval": bool(self.require_approval),
        }

    @classmethod
    def from_manifest(cls, raw: Any) -> TeamOrchestrationConfig:
        if not isinstance(raw, dict):
            return cls()
        raw_mode = str(raw.get("mode") or "conversational").strip()
        mode: OrchestrationMode = (
            raw_mode if raw_mode in VALID_ORCHESTRATION_MODES else "conversational"  # type: ignore[assignment]
        )
        raw_retries = raw.get("max_retries", 1)
        try:
            max_retries = max(0, min(5, int(raw_retries)))
        except (TypeError, ValueError):
            max_retries = 1
        default_worktree = bool(raw.get("default_worktree", True))
        require_approval = bool(raw.get("require_approval", False))
        return cls(
            mode=mode,
            max_retries=max_retries,
            default_worktree=default_worktree,
            require_approval=require_approval,
        )


@dataclass(frozen=True)
class TeamHostConfig:
    mode: HostMode = "dedicated"
    ref_id: str | None = None
    instructions: str = ""

    def to_manifest(self) -> dict[str, Any]:
        return {
            "mode": self.mode,
            "ref_id": self.ref_id if self.mode != "dedicated" else None,
            "instructions": self.instructions,
        }

    @classmethod
    def from_manifest(cls, raw: Any) -> TeamHostConfig:
        if not isinstance(raw, dict):
            return cls()
        raw_mode = str(raw.get("mode") or "dedicated").strip()
        mode: HostMode = raw_mode if raw_mode in VALID_HOST_MODES else "dedicated"  # type: ignore[assignment]
        ref_raw = raw.get("ref_id")
        ref_id = str(ref_raw).strip() if isinstance(ref_raw, str) and ref_raw.strip() else None
        if mode == "dedicated":
            ref_id = None
        instructions = str(raw.get("instructions") or "")
        return cls(mode=mode, ref_id=ref_id, instructions=instructions)


HOST_TOOLS_DISABLED: frozenset[str] = frozenset(
    entry.name for entry in BUILTIN_TOOL_CATALOG if entry.name not in HOST_TOOLS_ALLOWED
)


def host_tools_disabled(extra: frozenset[str] | set[str] | tuple[str, ...] = ()) -> frozenset[str]:
    """Denylist for a team host: catalog minus the dispatch allowlist."""
    return frozenset(extra) | HOST_TOOLS_DISABLED


def agent_kind(row: AgentRow | None) -> str:
    if row is None:
        return EXPERT_KIND
    kind = getattr(row, "kind", None) or EXPERT_KIND
    return TEAM_KIND if kind == TEAM_KIND else EXPERT_KIND


def is_team_agent(row: AgentRow | None) -> bool:
    return agent_kind(row) == TEAM_KIND


_LEGACY_TEAM_AVATARS = frozenset(
    {
        "/experts/avatars/multi-agent-orchestrator.svg",
    }
)


def team_icon_url(stored: str | None) -> str:
    """Public team portrait; bundled cartoon when none is stored."""
    text = str(stored or "").strip()
    if not text or text in _LEGACY_TEAM_AVATARS:
        return TEAM_AVATAR_URL
    return text


def _user_may_use_member(row: AgentRow, user: Any, *, repos: Any | None = None) -> bool:
    if user is None:
        return False
    if repos is not None:
        from octop.infra.users.groups import expert_visible_to  # noqa: PLC0415

        return expert_visible_to(
            repos, row, user_id=user.id, is_admin=bool(getattr(user, "is_admin", False))
        )
    if getattr(user, "is_admin", False):
        return True
    if row.user_id is not None and row.user_id == getattr(user, "id", None):
        return True
    return int(getattr(row, "is_shared", 0) or 0) == 1


def _member_icon_url(team_id: str, member: AgentRow) -> str | None:
    icon_url = display_agent_icon_url(
        agent_id=member.agent_id, stored=member.icon_url, updated_at=member.updated_at
    )
    local = agent_avatar_api_path(member.agent_id)
    if icon_url and icon_url.partition("?")[0] == local:
        return icon_url.replace(local, f"/api/teams/{team_id}/members/{member.agent_id}/avatar", 1)
    return icon_url


def _normalize_member_ids(raw: Any) -> list[str]:
    if not isinstance(raw, list):
        return []
    seen: set[str] = set()
    out: list[str] = []
    for item in raw:
        member_id = str(item or "").strip()
        if not member_id or member_id in seen:
            continue
        seen.add(member_id)
        out.append(member_id)
    return out


def _member_ids_from_manifest(data: dict[str, Any]) -> list[str]:
    return _normalize_member_ids(data.get("members") or data.get("member"))


def _bot_member_ids_from_manifest(data: dict[str, Any]) -> list[str]:
    return _normalize_member_ids(data.get("bot_members"))


def _host_config_from_manifest(data: dict[str, Any]) -> TeamHostConfig:
    return TeamHostConfig.from_manifest(data.get("host"))


def _user_may_operate_bot(repos: RepoBundle, user: Any, node_id: str) -> Any | None:
    """Return CodexNodeRow if *user* has OPERATE access under current Codex Hub rules."""
    if user is None:
        return None
    from octop.infra.codex_hub.policy import NodeAccess, node_access  # noqa: PLC0415

    node = repos.codex_hub_repo.get_node(node_id)
    if node is None:
        return None
    member = repos.codex_hub_repo.get_member(node.team_id, int(user.id))
    if member is None:
        return None
    access = node_access(
        member_role=member.role,
        is_node_owner=(node.owner_user_id == int(user.id)),
        node_shared=node.shared,
    )
    if access < NodeAccess.OPERATE:
        return None
    return node


async def _read_workspace_manifest(workspace: Any) -> dict[str, Any]:
    reader = getattr(workspace, "aread_text", None)
    if reader is None:
        return {}
    try:
        text = await reader(TEAM_MANIFEST_WORKSPACE)
    except Exception:
        return {}
    if not text or not str(text).strip():
        return {}
    try:
        data = json.loads(str(text))
    except json.JSONDecodeError:
        return {}
    return data if isinstance(data, dict) else {}


class TeamService:
    def __init__(
        self,
        repos: RepoBundle,
        jobs: TeamJobTracker | None = None,
        workspace_for: Callable[[str], Any] | None = None,
        is_bot_online: Callable[[str], bool] | None = None,
    ) -> None:
        self._repos = repos
        self.jobs = jobs or TeamJobTracker()
        self._workspace_for = workspace_for
        self._is_bot_online = is_bot_online

    def set_bot_online_checker(self, checker: Callable[[str], bool] | None) -> None:
        self._is_bot_online = checker

    def _workspace(self, team_agent_id: str) -> Any | None:
        if self._workspace_for is None:
            return None
        try:
            return self._workspace_for(team_agent_id)
        except (OSError, TypeError, ValueError):
            return None

    def _read_manifest(self, team_agent_id: str) -> dict[str, Any]:
        workspace = self._workspace(team_agent_id)
        if workspace is None:
            return {}
        reader = getattr(workspace, "read_text", None)
        if reader is None:
            return {}
        try:
            text = reader(TEAM_MANIFEST_WORKSPACE)
        except Exception:
            return {}
        if not text or not str(text).strip():
            return {}
        try:
            data = json.loads(str(text))
        except json.JSONDecodeError:
            return {}
        return data if isinstance(data, dict) else {}

    def _write_manifest(
        self,
        team_agent_id: str,
        member_ids: list[str],
        *,
        bot_member_ids: list[str] | None = None,
        host: TeamHostConfig | None = None,
        orchestration: TeamOrchestrationConfig | None = None,
    ) -> None:
        workspace = self._workspace(team_agent_id)
        writer = getattr(workspace, "write_text", None) if workspace is not None else None
        if workspace is None or writer is None:
            raise OctopError(
                ErrorCode.AGENT_NOT_FOUND,
                f"workspace missing for team {team_agent_id!r}",
                details={"team_agent_id": team_agent_id},
            )
        data = dict(self._read_manifest(team_agent_id))
        data["kind"] = TEAM_KIND
        data["members"] = list(member_ids)
        if bot_member_ids is not None:
            data["bot_members"] = list(bot_member_ids)
        if host is not None:
            data["host"] = host.to_manifest()
        if orchestration is not None:
            data["orchestration"] = orchestration.to_manifest()
        content = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
        try:
            writer(TEAM_MANIFEST_WORKSPACE, content, force=True)
        except TypeError:
            writer(TEAM_MANIFEST_WORKSPACE, content)

    def member_ids(self, team_agent_id: str) -> list[str]:
        return _member_ids_from_manifest(self._read_manifest(team_agent_id))

    def bot_member_ids(self, team_agent_id: str) -> list[str]:
        return _bot_member_ids_from_manifest(self._read_manifest(team_agent_id))

    def host_config(self, team_agent_id: str) -> TeamHostConfig:
        return _host_config_from_manifest(self._read_manifest(team_agent_id))

    def orchestration_config(self, team_agent_id: str) -> TeamOrchestrationConfig:
        return TeamOrchestrationConfig.from_manifest(
            self._read_manifest(team_agent_id).get("orchestration")
        )

    def set_orchestration(self, team_agent_id: str, orchestration: TeamOrchestrationConfig) -> None:
        self._write_manifest(
            team_agent_id,
            self.member_ids(team_agent_id),
            bot_member_ids=self.bot_member_ids(team_agent_id),
            orchestration=orchestration,
        )

    def visible_bot_member_ids(self, team_agent_id: str) -> list[str]:
        """Persisted bot roster minus deleted Codex nodes. Does not rewrite disk."""
        out: list[str] = []
        for node_id in self.bot_member_ids(team_agent_id):
            if self._repos.codex_hub_repo.get_node(node_id) is None:
                continue
            out.append(node_id)
        return out

    def visible_member_ids(self, team_agent_id: str) -> list[str]:
        """Persisted roster minus deleted / team-host ids. Does not rewrite disk."""
        out: list[str] = []
        for member_id in self.member_ids(team_agent_id):
            row = self._repos.agent_repo.get(member_id)
            if row is None or is_team_agent(row):
                continue
            out.append(member_id)
        return out

    def validate_member_ids(self, user: Any, member_ids: list[str]) -> list[str]:
        """Treat *member_ids* as the complete next roster, not incremental adds.

        Missing, unusable, or team-host ids raise ``TEAM_MEMBER_INVALID``.
        Fewer than ``TEAM_MIN_MEMBERS`` usable experts is ``TEAM_MEMBERS_TOO_FEW``.
        """
        agents, _, _ = self.validate_roster(user, member_ids)
        return agents

    def validate_roster(
        self,
        user: Any,
        member_ids: list[str],
        *,
        bot_member_ids: list[str] | None = None,
        host_mode: str = "dedicated",
        host_ref_id: str | None = None,
        host_instructions: str = "",
    ) -> tuple[list[str], list[str], TeamHostConfig]:
        """Validate combined Agent + Bot roster and dual-mode host settings."""
        seen: set[str] = set()
        out_agents: list[str] = []
        invalid_agents: list[str] = []
        for raw in member_ids:
            member_id = str(raw or "").strip()
            if not member_id or member_id in seen:
                continue
            seen.add(member_id)
            row = self._repos.agent_repo.get(member_id)
            if (
                row is None
                or is_team_agent(row)
                or not _user_may_use_member(row, user, repos=self._repos)
            ):
                invalid_agents.append(member_id)
                continue
            out_agents.append(member_id)

        seen_bots: set[str] = set()
        out_bots: list[str] = []
        invalid_bots: list[str] = []
        for raw_bot in bot_member_ids or []:
            node_id = str(raw_bot or "").strip()
            if not node_id or node_id in seen_bots:
                continue
            seen_bots.add(node_id)
            if _user_may_operate_bot(self._repos, user, node_id) is None:
                invalid_bots.append(node_id)
                continue
            out_bots.append(node_id)

        raw_mode = str(host_mode or "dedicated").strip()
        if raw_mode not in VALID_HOST_MODES:
            raise OctopError(
                ErrorCode.TEAM_MEMBER_INVALID,
                f"invalid team host_mode {raw_mode!r}",
                details={"host_mode": raw_mode},
            )
        mode: HostMode = raw_mode  # type: ignore[assignment]
        ref_id = str(host_ref_id or "").strip() or None
        if mode == "dedicated":
            ref_id = None
        elif mode == "agent":
            host_row = self._repos.agent_repo.get(ref_id) if ref_id else None
            if (
                host_row is None
                or is_team_agent(host_row)
                or not _user_may_use_member(host_row, user, repos=self._repos)
            ):
                raise OctopError(
                    ErrorCode.TEAM_MEMBER_INVALID,
                    "selected host agent cannot be used",
                    details={"host_ref_id": ref_id},
                )
        elif mode == "codex" and (
            not ref_id or _user_may_operate_bot(self._repos, user, ref_id) is None
        ):
            raise OctopError(
                ErrorCode.TEAM_MEMBER_INVALID,
                "selected host bot cannot be operated",
                details={"host_ref_id": ref_id},
            )

        if invalid_agents or invalid_bots:
            details: dict[str, Any] = {}
            if invalid_agents:
                details["member_agent_ids"] = invalid_agents
            if invalid_bots:
                details["bot_member_ids"] = invalid_bots
            raise OctopError(
                ErrorCode.TEAM_MEMBER_INVALID,
                "one or more team members cannot be used",
                details=details,
            )
        if len(out_agents) + len(out_bots) < TEAM_MIN_MEMBERS:
            raise OctopError(
                ErrorCode.TEAM_MEMBERS_TOO_FEW,
                f"a team needs at least {TEAM_MIN_MEMBERS} members",
                details={"min_members": TEAM_MIN_MEMBERS},
            )
        host_cfg = TeamHostConfig(
            mode=mode,
            ref_id=ref_id,
            instructions=str(host_instructions or ""),
        )
        return out_agents, out_bots, host_cfg

    def assert_roster_writable(
        self,
        team_agent_id: str,
        next_member_ids: list[str],
    ) -> None:
        current = set(self.member_ids(team_agent_id))
        removed = current - set(next_member_ids)
        busy = self.jobs.busy_member_ids(team_agent_id)
        blocked = sorted(removed & busy)
        if blocked:
            raise OctopError(
                ErrorCode.TEAM_MEMBER_BUSY,
                "cannot remove a member with an in-flight team job",
                details={"member_agent_ids": blocked},
            )

    def assert_can_delete_agent(self, agent_id: str) -> None:
        row = self._repos.agent_repo.get(agent_id)
        if row is None:
            raise OctopError(ErrorCode.AGENT_NOT_FOUND, f"agent {agent_id!r} not found")
        if is_team_agent(row):
            busy = self.jobs.busy_member_ids(agent_id)
            if busy:
                raise OctopError(
                    ErrorCode.TEAM_MEMBER_BUSY,
                    "cannot delete a team while members have in-flight jobs",
                    details={"member_agent_ids": sorted(busy)},
                )
            return
        if self.jobs.is_member_busy(agent_id):
            raise OctopError(
                ErrorCode.TEAM_MEMBER_BUSY,
                "cannot delete an expert with an in-flight team job",
                details={"member_agent_id": agent_id},
            )

    def replace_members(self, team_agent_id: str, member_ids: list[str]) -> None:
        self._write_manifest(team_agent_id, list(member_ids))

    def replace_roster(
        self,
        team_agent_id: str,
        member_ids: list[str],
        *,
        bot_member_ids: list[str] | None = None,
        host: TeamHostConfig | None = None,
    ) -> None:
        self._write_manifest(
            team_agent_id,
            list(member_ids),
            bot_member_ids=list(bot_member_ids) if bot_member_ids is not None else None,
            host=host,
        )

    def drop_member(self, member_id: str) -> list[str]:
        """Remove an expert from every team roster. Returns changed team ids."""
        target = str(member_id or "").strip()
        if not target:
            return []
        changed: list[str] = []
        for row in self._repos.agent_repo.list_all():
            if not is_team_agent(row):
                continue
            current = self.member_ids(row.agent_id)
            if target not in current:
                continue
            self.replace_members(row.agent_id, [item for item in current if item != target])
            changed.append(row.agent_id)
        return changed

    def team_payload(self, row: AgentRow, *, viewer_user_id: int | None = None) -> dict[str, Any]:
        from octop.infra.users.groups import RESOURCE_EXPERT, GroupAccess  # noqa: PLC0415

        ids = self.visible_member_ids(row.agent_id)
        member_rows = [self._repos.agent_repo.get(member_id) for member_id in ids]
        bot_ids = self.visible_bot_member_ids(row.agent_id)
        bot_rows = [self._repos.codex_hub_repo.get_node(node_id) for node_id in bot_ids]
        host_cfg = self.host_config(row.agent_id)
        orch_cfg = self.orchestration_config(row.agent_id)
        owner = self._repos.user_repo.get(row.user_id) if row.user_id is not None else None
        share_targets = self._repos.agent_share_target_repo.list_for_agent(row.agent_id)
        return {
            **GroupAccess(self._repos).visibility(
                RESOURCE_EXPERT, row.agent_id, shared=bool(int(row.is_shared or 0))
            ),
            "team_id": row.agent_id,
            "agent_id": row.agent_id,
            "name": row.name,
            "description": row.description,
            "default_model": row.default_model,
            "color": row.color,
            "icon_name": row.icon_name,
            "icon_url": team_icon_url(row.icon_url),
            "welcome_message": row.welcome_message,
            "state": row.last_state or "unknown",
            "kind": TEAM_KIND,
            "is_shared": bool(int(row.is_shared or 0)),
            "is_owner": row.user_id is not None and row.user_id == viewer_user_id,
            "owner_username": owner.username if owner is not None else None,
            "host_mode": host_cfg.mode,
            "host_ref_id": host_cfg.ref_id,
            "host_instructions": host_cfg.instructions,
            "orchestration_mode": orch_cfg.mode,
            "orchestration_config": orch_cfg.to_manifest(),
            "member_ids": ids,
            "members": [
                {
                    "agent_id": member.agent_id,
                    "name": member.name,
                    "color": member.color,
                    "icon_name": member.icon_name,
                    "icon_url": _member_icon_url(row.agent_id, member),
                    "state": member.last_state or "unknown",
                    "is_shared": bool(int(member.is_shared or 0)),
                    "user_id": member.user_id,
                }
                for member in member_rows
                if member is not None
            ],
            "bot_member_ids": bot_ids,
            "bot_members": [
                {
                    "node_id": bot.node_id,
                    "name": bot.name,
                    "team_id": bot.team_id,
                    "owner_user_id": bot.owner_user_id,
                    "shared": bool(bot.shared),
                    "online": bool(self._is_bot_online(bot.node_id))
                    if self._is_bot_online is not None
                    else False,
                    "platform": bot.platform,
                }
                for bot in bot_rows
                if bot is not None
            ],
            "shared_user_ids": [
                int(target.target_id) for target in share_targets if target.target_type == "user"
            ],
            "shared_role_ids": [
                target.target_id for target in share_targets if target.target_type == "role"
            ],
        }

    async def member_avatar(self, team_id: str, member_id: str) -> tuple[bytes, str]:
        """Read only the avatar of a currently usable member; caller checks host access."""
        host = self._repos.agent_repo.get(team_id)
        member = self._repos.agent_repo.get(member_id)
        owner = (
            self._repos.user_repo.get(host.user_id)
            if host is not None and host.user_id is not None
            else None
        )
        if (
            host is None
            or not is_team_agent(host)
            or member is None
            or is_team_agent(member)
            or member_id not in self.member_ids(team_id)
            or not (
                (owner is not None and owner.role == "admin")
                or _user_may_use_member(member, owner, repos=self._repos)
            )
        ):
            raise OctopError(ErrorCode.TEAM_MEMBER_INVALID, "member not accessible through team")
        workspace = self._workspace(member_id)
        found = await read_workspace_avatar(workspace) if workspace is not None else None
        if found is None:
            raise OctopError(ErrorCode.NOT_FOUND, "avatar not uploaded")
        return found

    def list_for_user(self, user_id: int) -> list[dict[str, Any]]:
        owned = self._repos.agent_repo.list_by_user(user_id)
        user = self._repos.user_repo.get(user_id)
        shared = self._repos.agent_repo.list_shared(
            exclude_user_id=user_id,
            user_id=user_id,
            role_id=user.role if user is not None else None,
            viewer_user_id=None if user is not None and user.role == "admin" else user_id,
        )
        rows = {row.agent_id: row for row in [*owned, *shared]}
        return [
            self.team_payload(row, viewer_user_id=user_id)
            for row in rows.values()
            if is_team_agent(row)
        ]


async def seed_team_template(
    workspace: Any,
    *,
    member_ids: list[str] | None = None,
    bot_member_ids: list[str] | None = None,
    host: TeamHostConfig | None = None,
) -> None:
    pairs: list[tuple[str, bytes]] = []
    if not TEMPLATE_DIR.is_dir():
        return
    roster = _normalize_member_ids(member_ids) if member_ids is not None else None
    bots = _normalize_member_ids(bot_member_ids) if bot_member_ids is not None else None
    host_cfg = host
    if roster is None or bots is None or host_cfg is None:
        existing = await _read_workspace_manifest(workspace)
        if existing:
            if roster is None:
                roster = _member_ids_from_manifest(existing)
            if bots is None:
                bots = _bot_member_ids_from_manifest(existing)
            if host_cfg is None:
                host_cfg = _host_config_from_manifest(existing)
    for path in sorted(TEMPLATE_DIR.iterdir()):
        if not path.is_file() or path.name.startswith("."):
            continue
        if path.name == "manifest.json":
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                data = {}
            if not isinstance(data, dict):
                data = {}
            data["kind"] = TEAM_KIND
            if roster is not None:
                data["members"] = roster
            else:
                data.setdefault("members", [])
            if bots is not None:
                data["bot_members"] = bots
            else:
                data.setdefault("bot_members", [])
            if host_cfg is not None:
                data["host"] = host_cfg.to_manifest()
            else:
                data.setdefault("host", TeamHostConfig().to_manifest())
            pairs.append(
                (
                    TEAM_MANIFEST_WORKSPACE,
                    (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode("utf-8"),
                )
            )
            continue
        pairs.append((path.name, path.read_bytes()))
    if pairs:
        await workspace.aupload_many(pairs)
