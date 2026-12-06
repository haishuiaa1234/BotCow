"""Admin-side REST client for OpenIM Server v3.8.

Only the calls the workspace needs: register users, issue user tokens, create
groups and post a group text message. Every call uses the admin token obtained
with the shared ``secret``; browsers talk to OpenIM directly with user tokens.
"""

from __future__ import annotations

import time
from typing import Any

import httpx

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.utils.ulid import new_short_id

# OpenIM platform IDs: 5 = Web.
WEB_PLATFORM_ID = 5
# OpenIM session types: 3 = group (v3 "working group").
GROUP_SESSION_TYPE = 3
TEXT_CONTENT_TYPE = 101
# v3 groups are "working groups".
WORKING_GROUP_TYPE = 2

# errCode values that mean the admin token is no longer usable.
_TOKEN_ERRORS = frozenset({1501, 1502, 1503, 1504, 1505, 1506, 1507})
# Refresh the admin token this long before OpenIM says it expires.
_TOKEN_MARGIN_SECONDS = 300


class OpenIMClient:
    def __init__(
        self,
        api_url: str,
        secret: str,
        admin_user_id: str,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        timeout: float = 10.0,
    ) -> None:
        self._secret = secret
        self._admin_user_id = admin_user_id
        self._http = httpx.AsyncClient(base_url=api_url, transport=transport, timeout=timeout)
        self._admin_token = ""
        self._admin_token_expires = 0.0

    async def aclose(self) -> None:
        await self._http.aclose()

    # ── users ────────────────────────────────────────────────────────────

    async def registered_user_ids(self, user_ids: list[str]) -> set[str]:
        data = await self._call("/user/account_check", {"checkUserIDs": user_ids})
        results = (data or {}).get("results") or []
        return {str(r["userID"]) for r in results if int(r.get("accountStatus") or 0) == 1}

    async def register_users(self, users: list[dict[str, str]]) -> None:
        """``users``: ``[{"userID", "nickname", "faceURL"}]``."""
        await self._call("/user/user_register", {"users": users})

    async def user_token(self, user_id: str, platform_id: int = WEB_PLATFORM_ID) -> str:
        data = await self._call(
            "/auth/get_user_token", {"platformID": platform_id, "userID": user_id}
        )
        return str(data["token"])

    # ── groups / messages ────────────────────────────────────────────────

    async def create_group(
        self,
        *,
        owner_user_id: str,
        member_user_ids: list[str],
        name: str,
        group_id: str | None = None,
        introduction: str = "",
        ex: str = "",
    ) -> dict[str, Any]:
        data = await self._call(
            "/group/create_group",
            {
                "ownerUserID": owner_user_id,
                "memberUserIDs": member_user_ids,
                "adminUserIDs": [],
                "groupInfo": {
                    **({"groupID": group_id} if group_id else {}),
                    "groupName": name,
                    "introduction": introduction,
                    "ex": ex,
                    "groupType": WORKING_GROUP_TYPE,
                },
            },
        )
        info: dict[str, Any] = data["groupInfo"]
        return info

    async def group_member_ids(self, group_id: str, user_ids: list[str]) -> set[str]:
        """Which of ``user_ids`` are currently in the group."""
        data = await self._call(
            "/group/get_group_members_info", {"groupID": group_id, "userIDs": user_ids}
        )
        return {str(m["userID"]) for m in (data or {}).get("members") or []}

    async def group_members(self, group_id: str, user_ids: list[str]) -> list[dict[str, Any]]:
        """Member records (``userID``, ``nickname``, ``ex``, ...) of those in the group."""
        data = await self._call(
            "/group/get_group_members_info", {"groupID": group_id, "userIDs": user_ids}
        )
        return list((data or {}).get("members") or [])

    async def set_member_ex(self, group_id: str, user_id: str, ex: str) -> None:
        await self._call(
            "/group/set_group_member_info",
            {"members": [{"groupID": group_id, "userID": user_id, "ex": ex}]},
        )

    async def invite_to_group(self, group_id: str, user_ids: list[str]) -> None:
        await self._call(
            "/group/invite_user_to_group",
            {"groupID": group_id, "invitedUserIDs": user_ids, "reason": ""},
        )

    async def send_group_text(
        self, *, sender_user_id: str, sender_nickname: str, group_id: str, text: str, ex: str = ""
    ) -> None:
        await self._send_text(sender_user_id, sender_nickname, text, group_id=group_id, ex=ex)

    async def send_direct_text(
        self,
        *,
        sender_user_id: str,
        sender_nickname: str,
        recipient: str,
        text: str,
        ex: str = "",
    ) -> None:
        await self._send_text(sender_user_id, sender_nickname, text, recipient=recipient, ex=ex)

    async def _send_text(
        self,
        sender_user_id: str,
        sender_nickname: str,
        text: str,
        *,
        group_id: str = "",
        recipient: str = "",
        ex: str = "",
    ) -> None:
        await self._call(
            "/msg/send_msg",
            {
                "sendID": sender_user_id,
                "recvID": recipient,
                "groupID": group_id,
                "senderNickname": sender_nickname,
                "senderPlatformID": WEB_PLATFORM_ID,
                "content": {"content": text},
                "contentType": TEXT_CONTENT_TYPE,
                "sessionType": GROUP_SESSION_TYPE if group_id else 1,
                "isOnlineOnly": False,
                "notOfflinePush": False,
                **({"ex": ex} if ex else {}),
            },
        )

    # ── transport ────────────────────────────────────────────────────────

    async def _call(self, path: str, body: dict[str, Any]) -> Any:
        token = await self._token()
        try:
            return await self._post(path, body, token)
        except _TokenRejected:
            self._admin_token = ""
            return await self._post(path, body, await self._token())

    async def _token(self) -> str:
        if self._admin_token and time.time() < self._admin_token_expires:
            return self._admin_token
        data = await self._post(
            "/auth/get_admin_token",
            {"secret": self._secret, "userID": self._admin_user_id},
            None,
        )
        self._admin_token = str(data["token"])
        ttl = int(data.get("expireTimeSeconds") or 0)
        self._admin_token_expires = time.time() + max(ttl - _TOKEN_MARGIN_SECONDS, 60)
        return self._admin_token

    async def _post(self, path: str, body: dict[str, Any], token: str | None) -> Any:
        headers = {"operationID": f"octop-{new_short_id()}"}
        if token:
            headers["token"] = token
        try:
            resp = await self._http.post(path, json=body, headers=headers)
            resp.raise_for_status()
            payload = resp.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise _upstream(f"{path}: {type(exc).__name__}") from exc
        code = int(payload.get("errCode") or 0)
        if code == 0:
            return payload.get("data")
        if token and code in _TOKEN_ERRORS:
            raise _TokenRejected
        raise _upstream(f"{path}: {code} {payload.get('errMsg') or ''}".strip())


class _TokenRejected(Exception):
    pass


def _upstream(reason: str) -> OctopError:
    return OctopError(
        ErrorCode.IM_UPSTREAM_ERROR, f"OpenIM request failed: {reason}", details={"reason": reason}
    )
