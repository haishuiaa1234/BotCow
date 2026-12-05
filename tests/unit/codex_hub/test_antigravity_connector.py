"""Unit tests for Antigravity Bot connector, machine_kind parity, and BotDispatcher."""

from __future__ import annotations

import asyncio
import base64
import json
import uuid
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest

from octop.config import OctopConfig
from octop.infra.codex_hub.antigravity_connector import (
    AntigravityAppBridge,
    AntigravityConnector,
    AntigravityDesktop,
    _configure_sidecar,
)
from octop.infra.codex_hub.dispatcher import BotDispatcher
from octop.infra.codex_hub.session_access import is_rpc_bot, machine_kind
from octop.infra.db.migrate import run_migrations
from octop.infra.db.pool import SqlitePool
from octop.infra.db.services import RepoBundle, SharedServices
from octop.infra.utils.paths import PathLayout


async def _fake_stream(
    prompt: str, cwd: str | None, history: list[dict[str, Any]]
) -> AsyncIterator[str]:
    yield f"echo({len(history)}): "
    yield prompt


@pytest.mark.asyncio
async def test_antigravity_bridge_thread_turn_and_persistence(tmp_path: Path) -> None:
    ws_dir = tmp_path / "repo"
    ws_dir.mkdir()
    state_file = tmp_path / "threads.json"

    bridge = AntigravityAppBridge(
        workspace_roots=[str(ws_dir)],
        state_path=state_file,
        turn_stream=_fake_stream,
    )
    events: list[dict[str, Any]] = []

    def emit(ev: dict[str, Any]) -> None:
        events.append(ev)

    init = await bridge.handle_rpc({"id": 1, "method": "initialize", "params": {}}, emit)
    assert init is not None and init["result"]["serverInfo"]["name"] == "antigravity-connector"

    started = await bridge.handle_rpc({"id": 2, "method": "thread/start", "params": {}}, emit)
    assert started is not None
    tid = started["result"]["thread"]["id"]
    assert tid.startswith("agy-")

    turn_resp = await bridge.handle_rpc(
        {
            "id": 3,
            "method": "turn/start",
            "params": {"threadId": tid, "input": [{"type": "text", "text": "hello agy"}]},
        },
        emit,
    )
    assert turn_resp is not None and turn_resp["result"]["turn"]["status"] == "inProgress"

    # Wait for background turn task to emit turn/completed
    for _ in range(50):
        if any(e.get("method") == "turn/completed" for e in events):
            break
        await asyncio.sleep(0.01)

    methods = [e.get("method") for e in events]
    assert "turn/started" in methods
    assert "item/agentMessage/delta" in methods
    assert "item/completed" in methods
    assert "turn/completed" in methods

    completed_items = [e["params"]["item"] for e in events if e.get("method") == "item/completed"]
    assert completed_items[0]["text"] == "echo(0): hello agy"

    # Verify thread survives bridge restart
    reloaded = AntigravityAppBridge(
        workspace_roots=[str(ws_dir)],
        state_path=state_file,
        turn_stream=_fake_stream,
    )
    listed = await reloaded.handle_rpc({"id": 4, "method": "thread/list", "params": {}}, emit)
    assert listed is not None
    assert len(listed["result"]["data"]) == 1
    assert listed["result"]["data"][0]["id"] == tid


@pytest.mark.asyncio
async def test_antigravity_bridge_filesystem_scoping(tmp_path: Path) -> None:
    ws_dir = tmp_path / "allowed"
    outside = tmp_path / "secret.txt"
    ws_dir.mkdir()
    outside.write_text("top-secret", encoding="utf-8")

    bridge = AntigravityAppBridge(
        workspace_roots=[str(ws_dir)],
        state_path=tmp_path / "threads.json",
        turn_stream=_fake_stream,
    )
    events: list[dict[str, Any]] = []

    target = ws_dir / "note.txt"
    w_resp = await bridge.handle_rpc(
        {
            "id": 1,
            "method": "fs/writeFile",
            "params": {
                "path": str(target),
                "dataBase64": base64.b64encode(b"hi antigravity").decode("ascii"),
            },
        },
        events.append,
    )
    assert w_resp is not None and w_resp["result"]["ok"] is True

    r_resp = await bridge.handle_rpc(
        {"id": 2, "method": "fs/readFile", "params": {"path": str(target)}},
        events.append,
    )
    assert r_resp is not None
    assert base64.b64decode(r_resp["result"]["dataBase64"]) == b"hi antigravity"

    # Outside workspace_roots must fail
    denied = await bridge.handle_rpc(
        {"id": 3, "method": "fs/readFile", "params": {"path": str(outside)}},
        events.append,
    )
    assert denied is not None and "error" in denied


@pytest.mark.asyncio
async def test_sidecar_uses_native_project_and_session_for_each_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    workspace = tmp_path / "项目 files"
    workspace.mkdir()
    gemini = tmp_path / ".gemini"
    projects = gemini / "config" / "projects"
    projects.mkdir(parents=True)
    uri = workspace.as_uri()
    if workspace.drive:
        uri = uri.replace(f"/{workspace.drive}/", f"/{workspace.drive[0]}%3A/", 1)
    (projects / "project-id.json").write_text(
        json.dumps(
            {
                "id": "project-id",
                "name": "My Project",
                "projectResources": {"resources": [{"gitFolder": {"folderUri": uri}}]},
            }
        ),
        encoding="utf-8",
    )
    native_id = str(uuid.uuid4())
    transcript = (
        gemini
        / "antigravity"
        / "brain"
        / native_id
        / ".system_generated"
        / "logs"
        / "transcript.jsonl"
    )
    transcript.parent.mkdir(parents=True)
    session = {
        "id": native_id,
        "metadata": {"projectId": "project-id", "createTime": "2026-12-05T02:00:00Z"},
        "annotations": {"title": "Original desktop title"},
        "state": {"runState": "RUN_STATE_IDLE"},
    }
    received: list[str] = []
    desktop = AntigravityDesktop("127.0.0.1:8080", "test-token", gemini)

    async def call(method: str, body: dict[str, Any], *, desktop: bool = False) -> dict[str, Any]:
        if method == "CreateConversation":
            assert body == {"projectId": "project-id"}
            return {"conversation": session}
        if method == "ListConversations":
            return {"conversations": [session]}
        if method == "GetConversation":
            assert body == {"conversationId": native_id}
            return session
        assert method == "SendUserCascadeMessage" and desktop
        assert body["cascadeId"] == native_id
        text = body["items"][0]["text"]
        index = len(received) * 2
        received.append(text)
        with transcript.open("a", encoding="utf-8") as stream:
            stream.write(
                json.dumps(
                    {
                        "step_index": index,
                        "type": "USER_INPUT",
                        "content": f"<USER_REQUEST>\n{text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>private</ADDITIONAL_METADATA>",
                    }
                )
                + "\n"
            )
            stream.write(
                json.dumps(
                    {
                        "step_index": index + 1,
                        "type": "PLANNER_RESPONSE",
                        "content": f"reply {text}",
                        "thinking": "not part of the visible reply",
                    }
                )
                + "\n"
            )
        return {}

    monkeypatch.setattr(desktop, "call", call)
    state_path = tmp_path / "legacy.json"
    bridge = AntigravityAppBridge(desktop=desktop, state_path=state_path)
    events: list[dict[str, Any]] = []
    completed = asyncio.Event()

    def emit(event: dict[str, Any]) -> None:
        events.append(event)
        if event["method"] == "turn/completed":
            completed.set()

    async def rpc(method: str, **params: Any) -> dict[str, Any]:
        reply = await bridge.handle_rpc({"id": 1, "method": method, "params": params}, emit)
        assert reply and "result" in reply, reply
        return dict(reply["result"])

    assert (await rpc("project/list"))["data"] == [
        {"id": "project-id", "name": "My Project", "roots": [{"path": str(workspace)}]}
    ]
    assert (await rpc("thread/list", searchTerm="original desktop"))["data"][0]["id"] == native_id
    assert (await rpc("thread/start", cwd=str(workspace)))["thread"]["id"] == native_id
    for prompt in ("hello", "继续"):
        assert (await rpc("thread/resume", threadId=native_id))["thread"]["id"] == native_id
        completed.clear()
        await rpc("turn/start", threadId=native_id, input=[{"type": "text", "text": prompt}])
        await asyncio.wait_for(completed.wait(), 5)
        assert events[-1]["params"]["turn"]["status"] == "completed"

    first = await rpc("thread/turns/list", threadId=native_id, limit=1, sortDirection="desc")
    assert first["nextCursor"]
    assert (first["data"][0]["items"][0]["content"]) == [{"type": "text", "text": "继续"}]
    assert first["data"][0]["items"][1]["text"] == "reply 继续"
    second = await rpc("thread/turns/list", threadId=native_id, cursor=first["nextCursor"], limit=1)
    assert second["data"][0]["items"][1]["text"] == "reply hello"
    assert received == ["hello", "继续"]
    assert not state_path.exists()


def test_sidecar_registration_preserves_existing_app_config(tmp_path: Path) -> None:
    gemini = tmp_path / ".gemini"
    app_config = gemini / "config" / "config.json"
    app_config.parent.mkdir(parents=True)
    app_config.write_text('{"sidecars":{"another":{"enabled":true}},"keep":true}', encoding="utf-8")
    connection = tmp_path / "connector.json"
    connection.write_text('{"token":"private-to-connector"}', encoding="utf-8")

    _configure_sidecar(gemini, connection, enabled=True)
    manifest_path = app_config.parent / "sidecars" / "octop-antigravity" / "sidecar.json"
    manifest = manifest_path.read_text(encoding="utf-8")
    assert json.loads(manifest)["args"][-3:] == ["--config", str(connection), "--sidecar"]
    assert "private-to-connector" not in manifest
    assert json.loads(app_config.read_text(encoding="utf-8"))["sidecars"]["octop-antigravity"] == {
        "enabled": True
    }

    _configure_sidecar(gemini, connection, enabled=False)
    assert json.loads(app_config.read_text(encoding="utf-8")) == {
        "keep": True,
        "sidecars": {"another": {"enabled": True}, "octop-antigravity": {"enabled": False}},
    }


def test_antigravity_connector_hello_and_dispatcher_parity(tmp_path: Path) -> None:
    conn = AntigravityConnector(
        server_url="https://example.com",
        token="cxn_tok123",
        workspace_roots=[str(tmp_path)],
        state_path=tmp_path / "threads.json",
    )
    assert conn.ws_url == "wss://example.com/api/codex/connector/ws"
    info = conn.hello_info()
    assert info["platform"] == "antigravity"

    # Verify machine_kind, is_rpc_bot, and BotDispatcher parity
    pool = SqlitePool(tmp_path / "octop.db")
    run_migrations(pool)
    repos = RepoBundle.from_pool(pool)
    services = SharedServices(
        config=OctopConfig(bind_host="127.0.0.1", port=8080),
        paths=PathLayout(tmp_path),
        repos=repos,
    )
    uid = repos.user_repo.create(username="alice", password_hash="h", role="member")
    alice = repos.user_repo.get(uid)
    assert alice is not None

    team = repos.codex_hub_repo.create_team(
        team_id="t-agy", name="Bots", description=None, owner_user_id=alice.id
    )
    agy_node = repos.codex_hub_repo.create_node(
        node_id="agy-1",
        team_id=team.team_id,
        owner_user_id=alice.id,
        name="Alice Antigravity",
        token_hash="h-agy",
        shared=True,
    )
    repos.codex_hub_repo.touch_node(
        "agy-1", hostname="host", platform="antigravity", codex_version="antigravity-sdk"
    )
    claude_node = repos.codex_hub_repo.create_node(
        node_id="cl-1",
        team_id=team.team_id,
        owner_user_id=alice.id,
        name="Alice Claude",
        token_hash="h-cl",
        shared=True,
    )
    repos.codex_hub_repo.touch_node("cl-1", hostname="host", platform="claude", codex_version="1.0")

    agy_row = repos.codex_hub_repo.get_node(agy_node.node_id)
    cl_row = repos.codex_hub_repo.get_node(claude_node.node_id)
    assert agy_row is not None and cl_row is not None
    assert machine_kind(agy_row) == "antigravity"
    assert is_rpc_bot(agy_row) is True
    assert machine_kind(cl_row) == "claude"
    assert is_rpc_bot(cl_row) is True

    class _Relay:
        def is_online(self, nid: str) -> bool:
            return nid in {"agy-1", "cl-1"}

        def link_info(self, nid: str) -> dict[str, Any]:
            return {"platform": "antigravity" if nid == "agy-1" else "claude"}

    dispatcher = BotDispatcher(services, _Relay())  # type: ignore[arg-type]
    bots = dispatcher.list_allowed_bots(alice)
    assert {b["node_id"]: b["kind"] for b in bots} == {
        "agy-1": "antigravity",
        "cl-1": "claude",
    }


def test_antigravity_installer_assets_exist_and_footer_parses(tmp_path: Path) -> None:
    import json
    import subprocess
    import sys

    scripts_dir = Path(__file__).resolve().parents[3] / "src/octop/infra/codex_hub/scripts"
    exe = scripts_dir / "workspace-antigravity-setup.exe"
    ps1 = scripts_dir / "antigravity-connect.ps1"
    sh = scripts_dir / "antigravity-connect.sh"
    assert exe.is_file() and exe.stat().st_size > 1000
    assert ps1.is_file()
    assert sh.is_file()

    if sys.platform == "win32":
        payload = (
            "OCTOP-ANTIGRAVITY-SETUP-1\n"
            + json.dumps(
                {
                    "server": "https://workspace.example.com",
                    "credential": "cxn_" + "a" * 43,
                }
            )
        ).encode("utf-8")
        footer = payload.ljust(1024, b" ")
        staged = tmp_path / "workspace-antigravity-setup.exe"
        staged.write_bytes(exe.read_bytes() + footer)
        out = subprocess.check_output(
            [
                "powershell.exe",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(ps1),
                "-ShowSetupSite",
                "-SetupFile",
                str(staged),
            ],
            text=True,
        ).strip()
        assert out == "https://workspace.example.com"

        # Also verify standalone setup.json mode (used by .zip installer bundle)
        setup_json = tmp_path / "setup.json"
        setup_json.write_text(
            json.dumps(
                {
                    "server": "https://zip.example.com",
                    "credential": "cxn_" + "b" * 43,
                }
            ),
            encoding="utf-8",
        )
        out_json = subprocess.check_output(
            [
                "powershell.exe",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(ps1),
                "-ShowSetupSite",
                "-SetupFile",
                str(setup_json),
            ],
            text=True,
        ).strip()
        assert out_json == "https://zip.example.com"


def test_antigravity_windows_setup_zip_endpoint(tmp_path: Path) -> None:
    import io
    import json
    import subprocess
    import sys
    import zipfile

    from octop.api.routers.codex_hub import AntigravityZipIn, antigravity_windows_setup_zip

    resp = antigravity_windows_setup_zip(
        AntigravityZipIn(
            server="https://workspace.example.com/",
            credential="cxe_" + "z" * 43,
            enrollment_id="enr-1",
        ),
        _user=None,  # type: ignore[arg-type]
    )
    assert resp.media_type == "application/zip"
    with zipfile.ZipFile(io.BytesIO(resp.body)) as zf:
        names = set(zf.namelist())
        assert names == {"workspace-antigravity-setup.exe"}
        exe_data = zf.read("workspace-antigravity-setup.exe")

    # Verify self-contained footer so double-clicking inside the zip works without extraction
    footer = exe_data[-1024:].decode("utf-8").rstrip()
    header, raw_json = footer.split("\n", 1)
    assert header == "OCTOP-ANTIGRAVITY-SETUP-1"
    assert json.loads(raw_json) == {
        "server": "https://workspace.example.com",
        "credential": "cxe_" + "z" * 43,
        "enrollment_id": "enr-1",
    }

    if sys.platform == "win32":
        alone = tmp_path / "workspace-antigravity-setup.exe"
        alone.write_bytes(exe_data)
        ps1 = (
            Path(__file__).resolve().parents[3]
            / "src/octop/infra/codex_hub/scripts/antigravity-connect.ps1"
        )
        out = subprocess.check_output(
            [
                "powershell.exe",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(ps1),
                "-ShowSetupSite",
                "-SetupFile",
                str(alone),
            ],
            text=True,
        ).strip()
        assert out == "https://workspace.example.com"


def test_claude_connector_and_windows_setup_zip(tmp_path: Path) -> None:
    import io
    import json
    import zipfile

    from octop.api.routers.codex_hub import AntigravityZipIn, claude_windows_setup_zip
    from octop.infra.codex_hub.claude_connector import ClaudeConnector

    conn = ClaudeConnector(
        server_url="https://workspace.example.com",
        token="cxn_" + "c" * 43,
        workspace_roots=[str(tmp_path)],
        state_path=tmp_path / "claude-threads.json",
    )
    assert conn.hello_info()["platform"] == "claude"
    assert conn.ws_url.startswith("wss://workspace.example.com/api/codex/connector/ws?token=")

    resp = claude_windows_setup_zip(
        AntigravityZipIn(
            server="https://workspace.example.com/",
            credential="cxe_" + "c" * 43,
            enrollment_id="enr-cl",
        ),
        _user=None,  # type: ignore[arg-type]
    )
    assert resp.media_type == "application/zip"
    with zipfile.ZipFile(io.BytesIO(resp.body)) as zf:
        assert set(zf.namelist()) == {"workspace-claude-setup.exe"}
        exe_data = zf.read("workspace-claude-setup.exe")
    footer = exe_data[-1024:].decode("utf-8").rstrip()
    header, raw_json = footer.split("\n", 1)
    assert header == "OCTOP-CLAUDE-SETUP-1"
    assert json.loads(raw_json)["server"] == "https://workspace.example.com"
