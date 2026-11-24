"""Local connector against a fake app-server and a fake hub socket."""

from __future__ import annotations

import asyncio
import json
import os
import sys
from collections.abc import Iterator
from datetime import date
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock

import pytest
import websockets

from octop.infra.codex_hub.connector import (
    _STDIO_LIMIT,
    AppServerProcess,
    CodexConnector,
    _local_path,
    _normalize_message_paths,
    _prepare_thread_start,
    _thread_dirs,
    connector_ws_url,
    cwd_allowed,
    new_chat_dir,
)

FAKE = Path(__file__).with_name("fake_app_server.py")


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["completed", "failed", "interrupted"])
async def test_releases_only_the_finished_thread_even_offline(status: str) -> None:
    connector = CodexConnector(server_url="http://hub", token="test", codex_bin=sys.executable)
    assert connector.argv[-2:] == ["-c", "thread_unload_delay_secs=0"]
    app = AsyncMock(spec=AppServerProcess)
    connector._app = app
    for rpc_id, thread_id in (("h1", "first"), ("h2", "second"), ("h3", "first")):
        await connector._from_hub(
            {"method": "turn/start", "id": rpc_id, "params": {"threadId": thread_id}}
        )
    completed = {
        "method": "turn/completed",
        "params": {"threadId": "first", "turn": {"id": "t1", "status": status}},
    }

    # A second start for the same thread is still pending. Even if it fails,
    # release the completed conversation and leave the other thread running.
    def replies() -> Iterator[dict[str, Any] | None]:
        yield {"id": "h1", "result": {"turn": {"id": "t1"}}}
        yield {"id": "h2", "result": {"turn": {"id": "t2"}}}
        yield {"method": "item/completed", "params": {"threadId": "second"}}
        yield completed
        assert app.send.await_count == 3
        yield {"id": "h3", "error": {"message": "turn rejected"}}
        yield None

    app.recv.side_effect = replies()
    await connector._pump_app_server()
    releases = [
        call.args[0]
        for call in app.send.await_args_list
        if call.args[0]["method"] == "thread/unsubscribe"
    ]
    assert len(releases) == 1
    assert releases[0]["params"] == {"threadId": "first"}


@pytest.mark.asyncio
async def test_two_starts_joining_one_turn_release_on_its_single_completion() -> None:
    connector = CodexConnector(server_url="http://hub", token="test", codex_bin=sys.executable)
    app = AsyncMock(spec=AppServerProcess)
    connector._app = app
    for rpc_id in ("h1", "h2"):
        await connector._from_hub(
            {"method": "turn/start", "id": rpc_id, "params": {"threadId": "thread"}}
        )
        assert connector._finished_thread({"id": rpc_id, "result": {"turn": {"id": "t1"}}}) is None
    assert (
        connector._finished_thread(
            {"method": "turn/completed", "params": {"threadId": "thread", "turn": {"id": "t1"}}}
        )
        == "thread"
    )


def test_connector_ws_url() -> None:
    assert connector_ws_url("https://a.example/") == "wss://a.example/api/codex/connector/ws"
    assert connector_ws_url("http://h:8080/octop") == "ws://h:8080/octop/api/codex/connector/ws"


def test_cwd_allowed(tmp_path: Path) -> None:
    root = tmp_path.resolve()
    assert cwd_allowed(str(root / "a" / "b"), [root])
    assert cwd_allowed(str(root), [root])
    assert not cwd_allowed(str(root.parent), [root])
    assert cwd_allowed(str(root.parent), [])


@pytest.mark.skipif(os.name != "nt", reason="Windows URL paths are Windows-only")
def test_cwd_allowed_accepts_url_style_windows_path() -> None:
    root = Path("D:/work/code/GENESIS-Agent").resolve()
    assert cwd_allowed("/D:/work/code/GENESIS-Agent/docs/report.md", [root])


@pytest.mark.skipif(os.name != "nt", reason="Windows URL paths are Windows-only")
def test_normalize_message_paths_before_app_server() -> None:
    msg = {
        "method": "fs/readFile",
        "params": {"path": "/D:/work/code/GENESIS-Agent/docs/report.md"},
    }
    _normalize_message_paths(msg)
    assert msg["params"]["path"] == "D:/work/code/GENESIS-Agent/docs/report.md"
    assert _local_path("/D:/work/code/GENESIS-Agent") == "D:/work/code/GENESIS-Agent"


def test_new_chat_dir_is_fresh_per_thread(tmp_path: Path) -> None:
    day = date(2026, 11, 17)
    first = new_chat_dir(tmp_path, day)
    second = new_chat_dir(tmp_path, day)
    assert first == tmp_path / "2026-11-17" / "new-chat"
    assert second == tmp_path / "2026-11-17" / "new-chat-2"
    assert first.is_dir() and second.is_dir()


def test_project_less_thread_gets_chat_folder_and_user_source(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    msg: dict[str, Any] = {"id": 1, "method": "thread/start", "params": {}}
    _prepare_thread_start(msg, [])
    cwd = Path(msg["params"]["cwd"])
    assert cwd.parent.parent == tmp_path / "Documents" / "Codex" and cwd.is_dir()
    assert msg["params"]["threadSource"] == "user"

    # A chosen project and workspace-root defaults are left alone.
    project = {"id": 2, "method": "thread/start", "params": {"cwd": "D:/WMS"}}
    _prepare_thread_start(project, [])
    assert project["params"] == {"cwd": "D:/WMS", "threadSource": "user"}
    rooted: dict[str, Any] = {"id": 3, "method": "thread/start"}
    _prepare_thread_start(rooted, [tmp_path])
    assert rooted["params"] == {"threadSource": "user"}
    other = {"id": 4, "method": "turn/start", "params": {}}
    _prepare_thread_start(other, [])
    assert other["params"] == {}


def test_read_only_file_calls_reach_known_thread_dirs(tmp_path: Path) -> None:
    root = (tmp_path / "root").resolve()
    project = (tmp_path / "验收GENESIS").resolve()
    connector = CodexConnector(
        server_url="http://h", token="t", codex_bin=sys.executable, workspace_roots=[str(root)]
    )
    report = str(project / "outputs" / "报告.pdf")

    def check(method: str, path: str) -> dict[str, Any] | None:
        return connector._check_cwd({"id": 1, "method": method, "params": {"path": path}})

    assert check("fs/readFile", report) is not None
    # A thread started elsewhere (e.g. the Codex app) reports its directory.
    connector._thread_dirs.update(
        _thread_dirs({"id": 2, "result": {"data": [{"id": "t1", "cwd": str(project)}]}})
    )
    assert check("fs/readFile", report) is None
    assert check("fs/getMetadata", report) is None
    assert check("fs/readDirectory", str(project / "outputs")) is None
    # Writes and working directories still need a workspace root.
    assert check("fs/writeFile", report) is not None
    assert check("fs/createDirectory", str(project / "new")) is not None
    started = {"id": 3, "method": "thread/start", "params": {"cwd": str(project)}}
    assert connector._check_cwd(started) is not None
    assert check("fs/readFile", str(tmp_path / "secret.txt")) is not None


@pytest.mark.skipif(os.name != "nt", reason="Windows verbatim paths")
def test_verbatim_windows_paths_compare_like_plain_ones() -> None:
    assert _local_path("\\\\?\\D:\\work\\验收GENESIS") == "D:\\work\\验收GENESIS"
    assert _local_path("//?/d:/work") == "d:/work"
    assert _local_path("\\\\?\\UNC\\srv\\share\\p") == "\\\\srv\\share\\p"
    dirs = _thread_dirs({"result": {"thread": {"cwd": "\\\\?\\D:\\work\\验收GENESIS"}}})
    assert cwd_allowed("d:/work/验收GENESIS/outputs/报告.pdf", dirs)
    assert not cwd_allowed("d:/work/other/报告.pdf", dirs)


def test_thread_dirs_skip_disk_roots_and_home(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    disk_root = Path(tmp_path.anchor)
    msg = {
        "id": 1,
        "result": {
            "thread": {"cwd": str(tmp_path / "proj")},
            "data": [{"cwd": str(disk_root)}, {"cwd": str(tmp_path)}, {"cwd": ""}, "x"],
        },
    }
    assert _thread_dirs(msg) == [(tmp_path / "proj").resolve()]
    assert _thread_dirs({"method": "turn/started", "params": {}}) == []


@pytest.mark.asyncio
async def test_app_server_recv_handles_large_json_line() -> None:
    reader = asyncio.StreamReader(limit=_STDIO_LIMIT)
    process = AppServerProcess([sys.executable])
    process._proc = type("Proc", (), {"stdout": reader, "stdin": None, "returncode": None})()
    payload = {"id": "large", "result": {"data": "x" * (64 * 1024 * 1024)}}
    reader.feed_data((json.dumps(payload) + "\n").encode())
    reader.feed_eof()

    assert await process.recv() == payload


@pytest.mark.asyncio
async def test_connector_relays_and_enforces_roots(tmp_path: Path) -> None:
    root = tmp_path.resolve()
    frames: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
    sockets: list[Any] = []
    seen_auth: list[str | None] = []

    async def hub(ws: Any) -> None:
        request = getattr(ws, "request", None)
        headers = request.headers if request is not None else ws.request_headers
        seen_auth.append(headers.get("Authorization"))
        sockets.append(ws)
        async for raw in ws:
            await frames.put(json.loads(raw))

    async with websockets.serve(hub, "127.0.0.1", 0) as srv:
        port = list(srv.sockets)[0].getsockname()[1]
        connector = CodexConnector(
            server_url=f"http://127.0.0.1:{port}",
            token="cxn_test",
            codex_bin=sys.executable,
            workspace_roots=[str(root)],
        )
        connector.argv = [sys.executable, str(FAKE)]
        task = asyncio.create_task(connector.run_forever())
        try:
            hello = await asyncio.wait_for(frames.get(), 30)
            assert hello["t"] == "hello"
            assert seen_auth == ["Bearer cxn_test"]
            ws = sockets[0]

            async def rpc(m: dict[str, Any]) -> None:
                await ws.send(json.dumps({"t": "rpc", "m": m}))

            async def next_rpc() -> dict[str, Any]:
                frame = await asyncio.wait_for(frames.get(), 10)
                assert frame["t"] == "rpc"
                msg: dict[str, Any] = frame["m"]
                return msg

            # The hub cannot re-initialize; ordinary calls pass straight through.
            await rpc({"id": "x", "method": "initialize", "params": {}})
            await rpc({"id": "h1", "method": "thread/list", "params": {}})
            assert await next_rpc() == {
                "id": "h1",
                "result": {"data": [{"id": "t1"}], "nextCursor": None},
            }

            # cwd outside the allowed roots is rejected locally …
            await rpc({"id": "h2", "method": "thread/start", "params": {"cwd": str(root.parent)}})
            err = await next_rpc()
            assert err["id"] == "h2" and err["error"]["code"] == -32602
            # Same for file paths and git / terminal working directories.
            outside = str(root.parent / "secret.txt")
            await rpc({"id": "h2b", "method": "fs/readFile", "params": {"path": outside}})
            assert (await next_rpc())["error"]["code"] == -32602
            await rpc(
                {"id": "h2d", "method": "fs/createDirectory", "params": {"path": str(root.parent)}}
            )
            assert (await next_rpc())["error"]["code"] == -32602
            await rpc({"id": "h2c", "method": "command/exec", "params": {"cwd": str(root.parent)}})
            assert (await next_rpc())["error"]["code"] == -32602

            folder = root / "folder"
            folder.mkdir()
            file = folder / "keep.txt"
            file.write_text("keep", encoding="utf-8")
            for protected in (root.parent, root, folder, file):
                await rpc(
                    {
                        "id": "remove",
                        "method": "octop/removeDirectory",
                        "params": {"path": str(protected)},
                    }
                )
                assert (await next_rpc())["error"]["code"] == -32602
            assert file.read_text(encoding="utf-8") == "keep"
            file.unlink()
            await rpc(
                {"id": "remove", "method": "octop/removeDirectory", "params": {"path": str(folder)}}
            )
            assert await next_rpc() == {"id": "remove", "result": {}}
            assert not folder.exists()

            # … and a missing cwd defaults to the first root.
            await rpc({"id": "h3", "method": "thread/start", "params": {}})
            assert (await next_rpc())["result"]["thread"]["cwd"] == str(root)
            approval = await next_rpc()
            assert approval["method"] == "item/fileChange/requestApproval"

            # Answering a server request reaches app-server after initialized.
            await rpc({"id": 7, "result": {"decision": "accept"}})
            answered = await next_rpc()
            assert answered == {"method": "test/answered", "params": {"id": 7, "ok": True}}
        finally:
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task


@pytest.mark.asyncio
async def test_reconnects_at_once_after_server_restart() -> None:
    """A dropped link (close 1012) must not inherit earlier backoff."""
    hellos: list[float] = []

    async def hub(ws: Any) -> None:
        await ws.recv()
        hellos.append(asyncio.get_running_loop().time())
        if len(hellos) < 4:
            await ws.close(1012, "service restart")
        else:
            await ws.wait_closed()

    async with websockets.serve(hub, "127.0.0.1", 0) as srv:
        port = list(srv.sockets)[0].getsockname()[1]
        connector = CodexConnector(
            server_url=f"http://127.0.0.1:{port}", token="cxn_test", codex_bin=sys.executable
        )
        connector.argv = [sys.executable, str(FAKE)]
        task = asyncio.create_task(connector.run_forever())
        try:
            for _ in range(200):
                if len(hellos) >= 4:
                    break
                await asyncio.sleep(0.1)
            assert len(hellos) >= 4
            # 1 s per retry; doubling would need 1 + 2 + 4 = 7 s.
            assert hellos[3] - hellos[0] < 5
        finally:
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
