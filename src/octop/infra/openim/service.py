"""Workspace instant messaging backed by OpenIM.

Octop users map to OpenIM users ``octop_<user id>`` and are registered on
first use. Browsers chat through the OpenIM web SDK with a user token issued
here; Octop itself only registers users and creates groups, so every member
exists in OpenIM before the group does.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

from octop.config import OpenIMConfig
from octop.i18n import tr
from octop.infra.codex_hub.requirements import RequirementService
from octop.infra.db.repos.users import UserRow
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.openim.client import WEB_PLATFORM_ID, OpenIMClient
from octop.infra.users.identity import User

_USER_PREFIX = "octop_"
GROUP_NAME_LIMIT = 60
INTRO_LIMIT = 500
KICKOFF_CONTENT_LIMIT = 2000


def im_user_id(user_id: int) -> str:
    return f"{_USER_PREFIX}{user_id}"


def _nickname(row: UserRow) -> str:
    return (row.display_name or "").strip() or row.username


def clip(text: str, limit: int) -> str:
    text = text.strip()
    return text if len(text) <= limit else text[: limit - 1] + "…"


class OpenIMService:
    def __init__(
        self, config: OpenIMConfig, services: SharedServices, client: OpenIMClient
    ) -> None:
        self._config = config
        self._services = services
        self._client = client

    async def aclose(self) -> None:
        await self._client.aclose()

    @property
    def client(self) -> OpenIMClient:
        return self._client

    # ── session & directory ──────────────────────────────────────────────

    async def session(self, user: User) -> dict[str, Any]:
        """Register the caller if needed and issue a web SDK login."""
        await self.ensure_users([user.id])
        uid = im_user_id(user.id)
        return {
            "user_id": uid,
            "token": await self._client.user_token(uid, WEB_PLATFORM_ID),
            "platform_id": WEB_PLATFORM_ID,
            "api_addr": self._config.browser_api_url,
            "ws_addr": self._config.browser_ws_url,
        }

    def contacts(self) -> list[dict[str, Any]]:
        """Active workspace users, addressable in chats and groups."""
        wecom_subjects = self._services.user_repo.list_wecom_subjects()
        return [
            {
                "user_id": row.id,
                "im_user_id": im_user_id(row.id),
                "username": row.username,
                "display_name": _nickname(row),
                "wecom_bound": row.id in wecom_subjects,
            }
            for row in self._services.user_repo.list()
        ]

    async def ensure_users(self, user_ids: list[int]) -> list[str]:
        """Register any of ``user_ids`` OpenIM does not know yet; return their IM ids.

        Unknown or disabled users are rejected so groups only hold real members.
        """
        wanted = list(dict.fromkeys(user_ids))
        rows = await asyncio.to_thread(self._active_rows, wanted)
        ids = [im_user_id(r.id) for r in rows]
        registered = await self._client.registered_user_ids(ids)
        missing = [
            {"userID": im_user_id(r.id), "nickname": _nickname(r), "faceURL": ""}
            for r in rows
            if im_user_id(r.id) not in registered
        ]
        if missing:
            await self._client.register_users(missing)
        return ids

    def _active_rows(self, user_ids: list[int]) -> list[UserRow]:
        rows: list[UserRow] = []
        for uid in user_ids:
            row = self._services.user_repo.get(uid)
            if row is None or row.disabled:
                raise OctopError(ErrorCode.NOT_FOUND, f"user {uid} not found")
            rows.append(row)
        return rows

    # ── groups ───────────────────────────────────────────────────────────

    async def create_group(
        self,
        user: User,
        *,
        member_user_ids: list[int],
        name: str = "",
        topic: str = "",
        description: str = "",
        requirement: tuple[str, str] | None = None,
        locale: str = "zh",
        bot_im_ids: list[str] | None = None,
    ) -> dict[str, Any]:
        """Create a group owned by ``user`` and post its kickoff message.

        ``requirement`` is a Codex ``(node_id, thread_id)``: the group is named
        after that ticket and opens with its summary. Otherwise ``topic`` /
        ``description`` describe an ad-hoc requirement discussion (both optional).
        """
        ex: dict[str, Any] = {"source": "octop"}
        kickoff = ""
        if requirement is not None:
            node_id, thread_id = requirement
            req = await asyncio.to_thread(
                RequirementService(self._services).get, user, node_id, thread_id
            )
            if req is None:
                raise OctopError(
                    ErrorCode.CODEX_REQUIREMENT_NOT_FOUND, "no requirement on this thread"
                )
            name = name or f"{req['number']} {req['title']}"
            description = description or req["content"]
            kickoff = tr(
                "im.requirement_kickoff",
                locale,
                number=req["number"],
                title=req["title"],
                content=clip(req["content"], KICKOFF_CONTENT_LIMIT),
            )
            ex.update(
                kind="codex_requirement",
                node_id=node_id,
                thread_id=thread_id,
                requirement_id=req["requirement_id"],
                number=req["number"],
            )
        elif topic.strip():
            name = name or topic
            kickoff = tr(
                "im.topic_kickoff",
                locale,
                title=topic.strip(),
                content=clip(description, KICKOFF_CONTENT_LIMIT),
            )
            ex["kind"] = "topic"
        name = clip(name, GROUP_NAME_LIMIT)
        if not name:
            raise OctopError(ErrorCode.IM_GROUP_INVALID, "group name is required")

        others = [uid for uid in dict.fromkeys(member_user_ids) if uid != user.id]
        if not others and not bot_im_ids:
            raise OctopError(ErrorCode.IM_GROUP_INVALID, "pick at least one other member")
        owner_im, *member_ims = await self.ensure_users([user.id, *others])
        member_ims += bot_im_ids or []
        info = await self._client.create_group(
            owner_user_id=owner_im,
            member_user_ids=member_ims,
            name=name,
            introduction=clip(description, INTRO_LIMIT),
            ex=json.dumps(ex, ensure_ascii=False),
        )
        group_id = str(info["groupID"])
        if kickoff:
            await self._client.send_group_text(
                sender_user_id=owner_im,
                sender_nickname=user.display_name or user.username,
                group_id=group_id,
                text=kickoff.strip(),
            )
        return {
            "group_id": group_id,
            "conversation_id": f"sg_{group_id}",
            "name": name,
            "member_count": len(member_ims) + 1,
        }
