"""Manage WeCom connections attached to Codex Hub machines."""

from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, Request
from pydantic import BaseModel

from octop.api.deps import get_server, require_permission
from octop.infra.codex_hub.channel_service import ChannelSettings, CodexChannelService
from octop.infra.codex_hub.wecom import connection_config, owner_can_operate
from octop.infra.db.repos.codex_channels import CodexChannelRow
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.gateway.channels import qr_bind
from octop.infra.users.identity import User
from octop.infra.utils.locale import resolve_request_locale

logger = logging.getLogger(__name__)
_SCODE_RE = re.compile(r"^[A-Za-z0-9._-]{1,200}$")

router = APIRouter(prefix="/codex/channels", dependencies=[Depends(require_permission("channels"))])
_codex_user = require_permission("codex_hub")


class ChannelOut(BaseModel):
    channel_id: str
    node_id: str
    name: str
    session_scope: str
    fixed_thread_id: str | None
    enabled: bool
    bot_id: str
    allowed_users: list[str]
    allowed_groups: list[str]
    connected: bool
    node_online: bool


class ProbeOut(BaseModel):
    ok: bool
    node_online: bool
    error: str | None = None


def _out(server: Any, row: CodexChannelRow) -> ChannelOut:
    config = json.loads(row.config_json)
    status = server.app_runtime.gateway.get_runtime_status(row.channel_id)
    return ChannelOut(
        channel_id=row.channel_id,
        node_id=row.node_id,
        name=row.name,
        session_scope=row.session_scope,
        fixed_thread_id=row.fixed_thread_id,
        enabled=row.enabled,
        bot_id=config["bot_id"],
        allowed_users=config["allowed_users"],
        allowed_groups=config["allowed_groups"],
        connected=bool(status and status.connected),
        node_online=server.codex_relay.is_online(row.node_id),
    )


@router.get("", summary="List my Codex WeCom channels")
async def list_channels(
    node_id: str | None = None,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> list[ChannelOut]:
    rows = await asyncio.to_thread(CodexChannelService(server.services).list, user)
    if node_id:
        rows = [row for row in rows if row.node_id == node_id]
    return [_out(server, row) for row in rows]


@router.get("/{channel_id}", summary="Read a Codex WeCom channel without its secret")
async def channel_detail(
    channel_id: str, user: User = Depends(_codex_user), server: Any = Depends(get_server)
) -> ChannelOut:
    row = await asyncio.to_thread(CodexChannelService(server.services).get, user, channel_id)
    return _out(server, row)


@router.post("", status_code=201, summary="Create a Codex WeCom channel")
async def create_channel(
    body: ChannelSettings, user: User = Depends(_codex_user), server: Any = Depends(get_server)
) -> ChannelOut:
    row = await asyncio.to_thread(CodexChannelService(server.services).save, user, body)
    await server.app_runtime.gateway.refresh_codex_channel(row.channel_id)
    return _out(server, row)


@router.patch("/{channel_id}", summary="Replace Codex WeCom settings; omit secret to retain it")
async def update_channel(
    channel_id: str,
    body: ChannelSettings,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> ChannelOut:
    row = await asyncio.to_thread(CodexChannelService(server.services).save, user, body, channel_id)
    await server.app_runtime.gateway.refresh_codex_channel(channel_id)
    return _out(server, row)


@router.delete("/{channel_id}", status_code=204, summary="Delete a Codex WeCom channel")
async def delete_channel(
    channel_id: str, user: User = Depends(_codex_user), server: Any = Depends(get_server)
) -> None:
    await asyncio.to_thread(CodexChannelService(server.services).delete, user, channel_id)
    await server.app_runtime.gateway.refresh_codex_channel(channel_id)


@router.post("/{channel_id}/test", summary="Check the WeCom connection and Codex node status")
async def test_channel(
    channel_id: str,
    request: Request,
    user: User = Depends(_codex_user),
    server: Any = Depends(get_server),
) -> ProbeOut:
    row = await asyncio.to_thread(CodexChannelService(server.services).get, user, channel_id)
    if not await asyncio.to_thread(
        owner_can_operate, server.services.repos, row.owner_user_id, row.node_id
    ):
        raise OctopError(ErrorCode.FORBIDDEN, "Codex operate access required")
    gw = server.app_runtime.gateway
    status = gw.get_runtime_status(channel_id)
    online = server.codex_relay.is_online(row.node_id)
    if status and status.connected:
        return ProbeOut(ok=True, node_online=online)
    if row.enabled:
        # Do not open a second connection with the same active bot credentials.
        return ProbeOut(ok=False, node_online=online)
    config = await asyncio.to_thread(connection_config, server.services.repos, row)
    result = await gw.probe_config(
        agent_id="", kind="wecom", config=config, locale=resolve_request_locale(request)
    )
    return ProbeOut(ok=bool(result.get("ok")), node_online=online)


@router.post(
    "/wecom/qrcode/generate",
    summary="Generate a WeCom AI Bot registration QR code for Codex",
)
async def codex_wecom_qrcode_generate(
    _user: User = Depends(_codex_user),
) -> dict[str, Any]:
    """Generate a WeCom AI Bot QR code without requiring an Agent ID."""
    try:
        return await qr_bind.wecom_qr_generate()
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Failed to fetch Codex WeCom QR code")
        raise HTTPException(status_code=502, detail=f"Failed to fetch QR code: {exc}") from exc


@router.post(
    "/wecom/qrcode/poll",
    summary="Poll WeCom AI Bot QR registration result for Codex",
)
async def codex_wecom_qrcode_poll(
    scode: str = Body(..., embed=True),
    _user: User = Depends(_codex_user),
) -> dict[str, Any]:
    """Poll WeCom QR scan result and return bot credentials when confirmed."""
    if not _SCODE_RE.match(scode):
        raise HTTPException(status_code=400, detail="Invalid scode")
    try:
        return await qr_bind.wecom_qr_poll(scode)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Failed to poll Codex WeCom QR result")
        raise HTTPException(status_code=502, detail=f"Failed to poll QR result: {exc}") from exc
