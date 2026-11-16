"""OpenIM admin client: token caching, re-login and error mapping."""

from __future__ import annotations

import json

import httpx
import pytest

from octop.config import load_config
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.openim.client import OpenIMClient


def _ok(data: object) -> httpx.Response:
    return httpx.Response(200, json={"errCode": 0, "errMsg": "", "data": data})


async def test_admin_token_cached_and_refreshed_when_rejected() -> None:
    logins: list[str] = []
    seen_tokens: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/auth/get_admin_token":
            logins.append(json.loads(request.content)["secret"])
            return _ok({"token": f"admin-{len(logins)}", "expireTimeSeconds": 86400})
        seen_tokens.append(request.headers["token"])
        if request.headers["token"] == "admin-1" and len(seen_tokens) > 1:
            return httpx.Response(200, json={"errCode": 1501, "errMsg": "token expired"})
        return _ok({"token": "user-token"})

    client = OpenIMClient("http://im", "s", "imAdmin", transport=httpx.MockTransport(handler))
    assert await client.user_token("u1") == "user-token"
    assert await client.user_token("u1") == "user-token"
    assert logins == ["s", "s"]
    assert seen_tokens == ["admin-1", "admin-1", "admin-2"]
    await client.aclose()


async def test_errors_become_im_upstream_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/auth/get_admin_token":
            return _ok({"token": "t", "expireTimeSeconds": 86400})
        return httpx.Response(200, json={"errCode": 1004, "errMsg": "RecordNotFoundError"})

    client = OpenIMClient("http://im", "s", "imAdmin", transport=httpx.MockTransport(handler))
    with pytest.raises(OctopError) as exc:
        await client.user_token("u1")
    assert exc.value.code is ErrorCode.IM_UPSTREAM_ERROR
    assert "1004" in exc.value.details["reason"]
    await client.aclose()


async def test_unreachable_server_is_upstream_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    client = OpenIMClient("http://im", "s", "imAdmin", transport=httpx.MockTransport(handler))
    with pytest.raises(OctopError) as exc:
        await client.registered_user_ids(["u1"])
    assert exc.value.code is ErrorCode.IM_UPSTREAM_ERROR
    await client.aclose()


def test_openim_config_from_file_and_env(tmp_path, monkeypatch) -> None:  # type: ignore[no-untyped-def]
    for name in (
        "OCTOP_OPENIM_API_URL",
        "OCTOP_OPENIM_WS_URL",
        "OCTOP_OPENIM_CLIENT_API_URL",
        "OCTOP_OPENIM_CLIENT_WS_URL",
        "OCTOP_OPENIM_SECRET",
        "OCTOP_OPENIM_ADMIN_USER_ID",
    ):
        monkeypatch.delenv(name, raising=False)
    path = tmp_path / "config.json"
    cfg = load_config(path).openim
    assert not cfg.enabled
    # The secret-bearing section is never written into a fresh config.json.
    assert "openim" not in json.loads(path.read_text(encoding="utf-8"))

    path.write_text(
        json.dumps(
            {"openim": {"api_url": "http://10.0.0.5:10002/", "ws_url": "ws://10.0.0.5:10001"}}
        ),
        encoding="utf-8",
    )
    cfg = load_config(path).openim
    assert not cfg.enabled  # no secret yet
    monkeypatch.setenv("OCTOP_OPENIM_SECRET", "s3cret")
    monkeypatch.setenv("OCTOP_OPENIM_CLIENT_WS_URL", "wss://im.example.com/ws")
    cfg = load_config(path).openim
    assert cfg.enabled
    assert cfg.api_url == "http://10.0.0.5:10002"
    assert (cfg.browser_api_url, cfg.browser_ws_url) == (
        "http://10.0.0.5:10002",
        "wss://im.example.com/ws",
    )
    assert cfg.admin_user_id == "imAdmin"
