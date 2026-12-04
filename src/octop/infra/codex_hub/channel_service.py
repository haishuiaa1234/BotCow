"""Configuration and permissions for Codex WeCom channels."""

from __future__ import annotations

import json
from typing import Annotated, Literal

from pydantic import BaseModel, Field, SecretStr, StringConstraints

from octop.infra.codex_hub.wecom import SECRET_PURPOSE, owner_can_operate
from octop.infra.crypto.fernet import seal_text
from octop.infra.db.repos.codex_channels import CodexChannelRow
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.utils.ulid import new_ulid

Identifier = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256)]
SessionScope = Literal["user", "group", "fixed"]


class ChannelSettings(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    node_id: Identifier
    bot_id: Identifier
    secret: SecretStr | None = Field(default=None, description="Required on create; write-only.")
    session_scope: SessionScope = "group"
    fixed_thread_id: Identifier | None = None
    allowed_users: list[Identifier] = Field(default_factory=list, max_length=100)
    allowed_groups: list[Identifier] = Field(default_factory=list, max_length=100)
    enabled: bool = True


class CodexChannelService:
    def __init__(self, services: SharedServices) -> None:
        self._services = services
        self._repo = services.codex_channel_repo

    def list(self, user: User) -> list[CodexChannelRow]:
        return self._repo.list_by_owner(user.id)

    def get(self, user: User, channel_id: str) -> CodexChannelRow:
        row = self._repo.get(channel_id)
        if row is None or row.owner_user_id != user.id:
            raise OctopError(ErrorCode.NOT_FOUND, "channel not found")
        return row

    def delete(self, user: User, channel_id: str) -> None:
        self._repo.delete(self.get(user, channel_id).channel_id)

    def save(
        self, user: User, body: ChannelSettings, channel_id: str | None = None
    ) -> CodexChannelRow:
        current = self.get(user, channel_id) if channel_id else None
        if not owner_can_operate(self._services.repos, user.id, body.node_id):
            raise OctopError(ErrorCode.FORBIDDEN, "Codex operate access required")
        users, groups = sorted(set(body.allowed_users)), sorted(set(body.allowed_groups))
        if (body.session_scope == "fixed") != bool(body.fixed_thread_id) or (
            body.session_scope == "fixed" and (len(groups) > 1 or (not groups and len(users) > 1))
        ):
            raise OctopError(ErrorCode.CODEX_CHANNEL_INVALID_BINDING, "invalid fixed binding")
        if any(
            row.name == body.name and row.channel_id != channel_id
            for row in self._repo.list_by_owner(user.id)
        ):
            raise OctopError(ErrorCode.CHANNEL_NAME_TAKEN, "channel name already in use")
        previous = json.loads(current.config_json) if current else {}
        raw_secret = body.secret.get_secret_value().strip() if body.secret else ""
        if not raw_secret and (not current or body.bot_id != previous.get("bot_id")):
            raise OctopError(ErrorCode.CHANNEL_INVALID_CREDENTIALS, "WeCom bot secret is required")
        secret = (
            seal_text(self._services.secret_repo, SECRET_PURPOSE, raw_secret)
            if raw_secret
            else previous["secret"]
        )
        config = json.dumps(
            {
                "bot_id": body.bot_id,
                "secret": secret,
                "allowed_users": users,
                "allowed_groups": groups,
            }
        )
        if current:
            self._repo.update(
                current.channel_id,
                name=body.name,
                node_id=body.node_id,
                session_scope=body.session_scope,
                fixed_thread_id=body.fixed_thread_id,
                config_json=config,
                enabled=body.enabled,
                reset_sessions=body.bot_id != previous.get("bot_id"),
            )
            return self.get(user, current.channel_id)
        channel_id = self._repo.create(
            channel_id=new_ulid(),
            owner_user_id=user.id,
            node_id=body.node_id,
            name=body.name,
            session_scope=body.session_scope,
            config_json=config,
            fixed_thread_id=body.fixed_thread_id,
            enabled=body.enabled,
        )
        return self.get(user, channel_id)
