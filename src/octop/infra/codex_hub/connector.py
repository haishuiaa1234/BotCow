"""Local connector: bridge this machine's ``codex app-server`` to a workspace server.

Runs on a team member's machine (``octop codex connect``). It spawns the
official ``codex app-server`` over stdio — so every thread lives in the same
``~/.codex`` the local CLI / IDE / desktop app use — and keeps one outbound
WebSocket to the server's Codex Hub. JSON-RPC frames pass through unchanged
apart from:

* the ``initialize`` handshake, done once here per app-server process;
* optional ``workspace_roots``: ``cwd`` / file paths sent from the web must
  stay under them; read-only file calls may also reach the working directory
  of a thread app-server has reported (e.g. one started in the Codex app);
  Exact-file reads of thread citations verified by the hub are also allowed;
* server→client requests (approvals) are replayed after a reconnect until
  answered, so a dropped socket never strands a running turn.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import date
from http.client import HTTPConnection, HTTPException
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit, urlunsplit

import websockets

logger = logging.getLogger(__name__)

# 2: experimentalApi (project/list, process/spawn) + workspace roots in hello.
# 3: project-less threads get their own chat folder and count as user threads;
#    reconnect within a second after a server restart.
# 4: with workspace roots, read-only file calls also reach known thread directories.
# 5: verbatim (``\\?\D:\...``) Windows paths compare like plain ones.
# 6: exact-file read grants for thread citations validated by the hub.
# 7: remove empty directories from the project folder picker.
# 8: publish and invoke an explicitly identified loopback tool service.
# 9: release the local thread writer between mirror turns.
CONNECTOR_VERSION = "9"
_INIT_ID = "octop-init"
_UNSUBSCRIBE_PREFIX = "octop-unsubscribe:"
_TURN_START_METHODS = {"turn/start", "review/start", "thread/compact/start"}
# A single thread/read response can include hundreds of turns and exceed the
# default 64 MiB stream limit. Keep the stdio and hub frame limits aligned.
_STDIO_LIMIT = 128 * 1024 * 1024
# Background service (pythonw / launchd / systemd): never flash a console
# window for the codex child processes on Windows.
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
_CWD_METHODS = frozenset(
    {"thread/start", "turn/start", "thread/fork", "review/start", "command/exec", "process/spawn"}
)
# cwd defaults to the first workspace root when omitted.
_CWD_DEFAULT_METHODS = frozenset({"thread/start", "command/exec", "process/spawn"})
_REMOVE_DIRECTORY = "octop/removeDirectory"
_PATH_METHODS = frozenset(
    {
        "fs/readDirectory",
        "fs/readFile",
        "fs/getMetadata",
        "fs/writeFile",
        "fs/createDirectory",
        _REMOVE_DIRECTORY,
    }
)
# File calls that only read: also allowed inside known thread directories.
_READ_PATH_METHODS = frozenset({"fs/readDirectory", "fs/readFile", "fs/getMetadata"})
_URL_DRIVE = re.compile(r"^[/\\]+(?=[A-Za-z]:)")
# ``\\?\D:\...`` / ``\\?\UNC\server\share\...``: canonicalized Windows paths.
_VERBATIM = re.compile(r"^[/\\]{2}\?[/\\](UNC[/\\])?", re.IGNORECASE)
# Same as the Codex desktop app, so its chat list shows web-started threads.
_THREAD_SOURCE = "user"


def _local_tool_request(method: str, params: dict[str, Any]) -> Any:
    port = params.get("port")
    if type(port) is not int or not 1 <= port <= 65535:
        raise ValueError("invalid service port")

    def request(path: str, *, limit: int, body: bytes | None = None) -> Any:
        conn = HTTPConnection("127.0.0.1", port, timeout=3 if body is None else 30)
        try:
            conn.request(
                "GET" if body is None else "POST", path, body, {"Content-Type": "application/json"}
            )
            response = conn.getresponse()
            if response.status != 200:
                raise ValueError("service unavailable")
            data = response.read(limit + 1)
            if len(data) > limit:
                raise ValueError("service response too large")
            value = json.loads(data)
            json.dumps(value, ensure_ascii=False, allow_nan=False).encode("utf-8")
            return value
        finally:
            conn.close()

    manifest = request("/.well-known/octop-tool", limit=4096)
    key = manifest.get("octop_tool") if isinstance(manifest, dict) else None
    if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", key):
        raise ValueError("invalid tool identity")
    if method == "octop/toolHealth":
        return key
    if key != params.get("key"):
        raise ValueError("tool identity changed")
    body = json.dumps(
        {"filename": params.get("filename"), "content_base64": params["content_base64"]}
    ).encode()
    return request(f"/octop-tools/{key}/run", body=body, limit=8 * 1024 * 1024)


def connector_ws_url(server_url: str) -> str:
    parts = urlsplit(server_url.strip().rstrip("/"))
    scheme = {"https": "wss", "http": "ws"}.get(parts.scheme, parts.scheme)
    path = parts.path.rstrip("/") + "/api/codex/connector/ws"
    return urlunsplit((scheme, parts.netloc, path, "", ""))


def _desktop_codex_bins() -> list[str]:
    """``codex`` binaries bundled with the Codex desktop app (Windows)."""
    if sys.platform != "win32":
        return []
    base = Path(os.environ.get("LOCALAPPDATA", "")) / "OpenAI" / "Codex" / "bin"
    return [str(p) for p in base.glob("*/codex.exe")] if base.is_dir() else []


def _version_key(version: str | None) -> tuple[int, ...]:
    match = re.search(r"(\d+)\.(\d+)\.(\d+)", version or "")
    return tuple(int(x) for x in match.groups()) if match else ()


def resolve_codex_bin(codex_bin: str | None) -> str:
    """Newest of the configured / PATH ``codex`` and the desktop app's bundled one.

    The desktop app writes threads in formats an older CLI cannot open
    (``paginated_threads is not supported yet``), so a stale npm install must
    not win over the app's own up-to-date binary.
    """
    candidates = [b for b in [shutil.which(codex_bin or "codex"), *_desktop_codex_bins()] if b]
    if not candidates:
        raise FileNotFoundError(
            f"codex executable not found ({codex_bin or 'codex'}); install the Codex CLI first"
        )
    if len(candidates) == 1:
        return candidates[0]
    return max(candidates, key=lambda b: _version_key(codex_version(b)))


def codex_version(codex_bin: str) -> str | None:
    try:
        out = subprocess.run(  # noqa: S603
            [codex_bin, "--version"],
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
            creationflags=_NO_WINDOW,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    text = (out.stdout or out.stderr or "").strip()
    return text.splitlines()[0][:128] if text else None


def cwd_allowed(cwd: str, roots: Sequence[Path]) -> bool:
    if not roots:
        return True
    try:
        local = _local_path(cwd)
        target = Path(local).expanduser().resolve()
    except (OSError, RuntimeError):
        return False
    return any(target == root or root in target.parents for root in roots)


def _thread_dirs(msg: dict[str, Any]) -> list[Path]:
    """Working directories of the threads in an app-server response.

    Filesystem roots and the home directory itself are skipped: they would
    open the whole disk.
    """
    result = msg.get("result")
    if not isinstance(result, dict):
        return []
    threads = [result.get("thread"), *(result.get("data") or [])]
    found: list[Path] = []
    home = Path.home().resolve()
    for thread in threads:
        cwd = thread.get("cwd") if isinstance(thread, dict) else None
        if not isinstance(cwd, str) or not cwd:
            continue
        try:
            path = Path(_local_path(cwd)).expanduser().resolve()
        except (OSError, RuntimeError):
            continue
        if path.parent != path and path != home:
            found.append(path)
    return found


def _local_path(path: str) -> str:
    """Convert browser URL-style Windows paths to paths for app-server."""
    if os.name == "nt":
        # ``pathlib`` turns ``\\?\D:\x`` into the drive-relative ``D:x``.
        path = _VERBATIM.sub(lambda m: "\\\\" if m.group(1) else "", path)
        # ``/D:/...`` is a valid browser/URL spelling but is not an absolute
        # Windows path to Rust's ``AbsolutePathBuf`` deserializer.
        return _URL_DRIVE.sub("", path)
    return path


def new_chat_dir(base: Path | None = None, today: date | None = None) -> Path:
    """A fresh ``~/Documents/Codex/<date>/new-chat[-N]`` folder, like the desktop app.

    Without one, app-server runs a project-less thread in the connector's own
    directory, next to its token.
    """
    parent = (base or Path.home() / "Documents" / "Codex") / (today or date.today()).isoformat()
    parent.mkdir(parents=True, exist_ok=True)
    n = 1
    while True:
        target = parent / ("new-chat" if n == 1 else f"new-chat-{n}")
        try:
            target.mkdir()
        except FileExistsError:
            n += 1
            continue
        return target


def _prepare_thread_start(msg: dict[str, Any], roots: Sequence[Path]) -> None:
    if msg.get("method") != "thread/start":
        return
    params = msg.get("params")
    if not isinstance(params, dict):
        params = {}
        msg["params"] = params
    params.setdefault("threadSource", _THREAD_SOURCE)
    if not params.get("cwd") and not roots:
        params["cwd"] = str(new_chat_dir())


def _normalize_message_paths(msg: dict[str, Any]) -> None:
    """Normalize remote path parameters before forwarding to local Codex."""
    method = msg.get("method")
    params = msg.get("params")
    if not isinstance(params, dict):
        return
    if method in _PATH_METHODS and isinstance(params.get("path"), str):
        params["path"] = _local_path(params["path"])
    elif method == "fuzzyFileSearch":
        roots = params.get("roots")
        if isinstance(roots, list):
            params["roots"] = [
                _local_path(root) if isinstance(root, str) else root for root in roots
            ]
    elif method in _CWD_METHODS and isinstance(params.get("cwd"), str):
        params["cwd"] = _local_path(params["cwd"])


def _remove_empty_directory(path: object, roots: Sequence[Path]) -> None:
    if not isinstance(path, str):
        raise ValueError("an absolute directory path is required")
    target = Path(path)
    if not target.is_absolute():
        raise ValueError("an absolute directory path is required")
    resolved = target.resolve(strict=True)
    if resolved == resolved.parent or resolved in roots:
        raise ValueError("a workspace or filesystem root cannot be removed")
    if roots and not any(root in resolved.parents for root in roots):
        raise ValueError("directory is outside allowed workspace roots")
    if target.is_symlink() or target.is_junction():
        raise ValueError("directory links cannot be removed")
    resolved.rmdir()


class AppServerProcess:
    """``codex app-server`` child process speaking line-delimited JSON-RPC."""

    def __init__(self, argv: Sequence[str]) -> None:
        self._argv = list(argv)
        self._proc: asyncio.subprocess.Process | None = None
        self._write_lock = asyncio.Lock()

    async def start(self) -> None:
        self._proc = await asyncio.create_subprocess_exec(
            *self._argv,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            limit=_STDIO_LIMIT,
            creationflags=_NO_WINDOW,
        )
        asyncio.create_task(self._drain_stderr())

    @property
    def alive(self) -> bool:
        return self._proc is not None and self._proc.returncode is None

    async def send(self, msg: dict[str, Any]) -> None:
        assert self._proc is not None and self._proc.stdin is not None  # noqa: S101
        line = json.dumps(msg, ensure_ascii=False) + "\n"
        async with self._write_lock:
            self._proc.stdin.write(line.encode("utf-8"))
            await self._proc.stdin.drain()

    async def recv(self) -> dict[str, Any] | None:
        """Next JSON message, or ``None`` when the process exits."""
        assert self._proc is not None and self._proc.stdout is not None  # noqa: S101
        while True:
            raw = await self._proc.stdout.readline()
            if not raw:
                return None
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                logger.debug("app-server non-JSON line: %r", raw[:200])
                continue
            if isinstance(msg, dict):
                return msg

    async def stop(self) -> None:
        if self._proc is None or self._proc.returncode is not None:
            return
        self._proc.terminate()
        try:
            await asyncio.wait_for(self._proc.wait(), timeout=5)
        except TimeoutError:
            self._proc.kill()

    async def _drain_stderr(self) -> None:
        assert self._proc is not None and self._proc.stderr is not None  # noqa: S101
        while True:
            line = await self._proc.stderr.readline()
            if not line:
                return
            logger.debug("codex: %s", line.decode("utf-8", "replace").rstrip())


@dataclass
class _MirrorTurns:
    outstanding: int = 0
    accepted_ids: set[str] = field(default_factory=set)
    completed: bool = False


class CodexConnector:
    def __init__(
        self,
        *,
        server_url: str,
        token: str,
        codex_bin: str | None = None,
        workspace_roots: Sequence[str] = (),
    ) -> None:
        self.ws_url = connector_ws_url(server_url)
        self._token = token
        self._bin = resolve_codex_bin(codex_bin)
        self.argv = [self._bin, "app-server", "-c", "thread_unload_delay_secs=0"]
        self._roots = [Path(_local_path(r)).expanduser().resolve() for r in workspace_roots]
        self._thread_dirs: set[Path] = set()
        self._app: AppServerProcess | None = None
        self._ws: Any = None
        self._ws_lock = asyncio.Lock()
        self._unanswered: dict[str, dict[str, Any]] = {}
        self._init_waiter: asyncio.Future[Any] | None = None
        self._linked = False
        self._starting: dict[str, str] = {}
        self._turns: dict[str, _MirrorTurns] = {}

    def hello(self) -> dict[str, Any]:
        return {
            "t": "hello",
            "hostname": socket.gethostname(),
            "platform": f"{platform.system()} {platform.machine()}".strip(),
            "codex_version": codex_version(self._bin),
            "connector": CONNECTOR_VERSION,
            "workspace_roots": [str(r) for r in self._roots],
        }

    async def run_forever(self) -> None:
        pump: asyncio.Task[None] | None = None
        backoff = 1.0
        try:
            while True:
                if self._app is None or not self._app.alive:
                    if pump is not None:
                        pump.cancel()
                    await self._start_app_server()
                    pump = asyncio.create_task(self._pump_app_server())
                self._linked = False
                try:
                    await self._serve_socket()
                except (OSError, websockets.exceptions.WebSocketException) as exc:
                    if _is_auth_rejection(exc):
                        raise PermissionError("server rejected the connector token") from exc
                    logger.warning("hub connection lost: %s", exc)
                if self._linked:
                    # A dropped link (server restart: close 1012) retries at
                    # once; only failed connects back off.
                    backoff = 1.0
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 30.0)
        finally:
            if pump is not None:
                pump.cancel()
            if self._app is not None:
                await self._app.stop()

    async def _start_app_server(self) -> None:
        self._unanswered.clear()
        self._starting.clear()
        self._turns.clear()
        self._app = AppServerProcess(self.argv)
        await self._app.start()
        self._init_waiter = asyncio.get_running_loop().create_future()
        reader = asyncio.create_task(self._read_until_initialized())
        await self._app.send(
            {
                "id": _INIT_ID,
                "method": "initialize",
                "params": {
                    "clientInfo": {
                        "name": "octop_codex_hub",
                        "title": "workspace Codex Mirror",
                        "version": CONNECTOR_VERSION,
                    },
                    # Unlocks project/list and process/spawn (web terminal).
                    "capabilities": {"experimentalApi": True},
                },
            }
        )
        try:
            await asyncio.wait_for(self._init_waiter, timeout=60)
        finally:
            reader.cancel()
        await self._app.send({"method": "initialized", "params": {}})
        logger.info("codex app-server ready (%s)", self._bin)

    async def _read_until_initialized(self) -> None:
        assert self._app is not None and self._init_waiter is not None  # noqa: S101
        while not self._init_waiter.done():
            msg = await self._app.recv()
            if msg is None:
                self._init_waiter.set_exception(RuntimeError("codex app-server exited"))
                return
            if msg.get("id") == _INIT_ID:
                if msg.get("error"):
                    self._init_waiter.set_exception(RuntimeError(str(msg["error"])))
                else:
                    self._init_waiter.set_result(msg.get("result"))

    async def _pump_app_server(self) -> None:
        """app-server stdout → hub (or buffered while the socket is down)."""
        assert self._app is not None  # noqa: S101
        while True:
            msg = await self._app.recv()
            if msg is None:
                logger.warning("codex app-server exited; restarting")
                await self._close_ws()
                return
            rpc_id = str(msg.get("id"))
            if "method" not in msg and rpc_id.startswith(_UNSUBSCRIBE_PREFIX):
                if msg.get("error"):
                    logger.warning("Codex could not release %s: %s", rpc_id, msg["error"])
                continue
            release = self._finished_thread(msg)
            if release is not None:
                # Order unsubscribe before any browser can react to the completion.
                await self._app.send(
                    {
                        "id": _UNSUBSCRIBE_PREFIX + release,
                        "method": "thread/unsubscribe",
                        "params": {"threadId": release},
                    }
                )
            if "method" in msg and msg.get("id") is not None:
                self._unanswered[str(msg["id"])] = msg
            if self._roots:
                self._thread_dirs.update(_thread_dirs(msg))
            await self._to_hub(msg)

    def _finished_thread(self, msg: dict[str, Any]) -> str | None:
        """Release after the last requested turn, including starts already in flight."""
        if msg.get("method") == "turn/completed":
            thread_id = msg["params"]["threadId"]
            state = self._turns.get(thread_id)
            if state is None:
                return None  # An unsolicited turn, e.g. a child agent.
            state.completed = True
        elif "method" not in msg:
            thread_id = self._starting.pop(str(msg.get("id")), None)
            if thread_id is None:
                return None
            state = self._turns.get(thread_id)
            if state is None:
                return None
            if not msg.get("error"):
                # Concurrent turn/start calls can join the SAME running turn.
                turn_id = msg["result"].get("turn", {}).get("id")
                if not turn_id or turn_id not in state.accepted_ids:
                    if turn_id:
                        state.accepted_ids.add(turn_id)
                    return None
        else:
            return None
        state.outstanding -= 1
        if state.outstanding:
            return None
        del self._turns[thread_id]
        return str(thread_id) if state.completed else None

    async def _serve_socket(self) -> None:
        headers = {"Authorization": f"Bearer {self._token}"}
        async with _ws_connect(self.ws_url, headers) as ws:
            tool_calls: set[asyncio.Task[None]] = set()
            self._ws = ws
            try:
                await ws.send(json.dumps(self.hello()))
                self._linked = True
                for pending in list(self._unanswered.values()):
                    await self._to_hub(pending)
                logger.info("connected to %s", self.ws_url)
                async for raw in ws:
                    frame = json.loads(raw)
                    if isinstance(frame, dict) and frame.get("t") == "rpc":
                        msg = frame.get("m")
                        if isinstance(msg, dict) and msg.get("method") in (
                            "octop/toolHealth",
                            "octop/toolRun",
                        ):
                            if len(tool_calls) >= 16:
                                await self._to_hub(
                                    {"id": msg.get("id"), "error": {"message": "tool service busy"}}
                                )
                            else:
                                task = asyncio.create_task(self._local_tool_call(msg))
                                tool_calls.add(task)
                                task.add_done_callback(tool_calls.discard)
                        else:
                            await self._from_hub(msg)
            finally:
                for task in tool_calls:
                    task.cancel()
                await asyncio.gather(*tool_calls, return_exceptions=True)
                self._ws = None

    async def _local_tool_call(self, msg: dict[str, Any]) -> None:
        reply = {"id": msg.get("id")}
        try:
            reply["result"] = await asyncio.to_thread(
                _local_tool_request, msg["method"], msg["params"]
            )
        except (OSError, HTTPException, ValueError, KeyError, TypeError, RecursionError):
            reply["error"] = {
                "message": "local tool service unavailable or returned an invalid response"
            }
        await self._to_hub(reply)

    async def _from_hub(self, msg: Any) -> None:
        if not isinstance(msg, dict) or self._app is None or not self._app.alive:
            return
        if msg.get("method") in ("initialize", "initialized"):
            return
        _normalize_message_paths(msg)
        _prepare_thread_start(msg, self._roots)
        if "method" not in msg and msg.get("id") is not None:
            self._unanswered.pop(str(msg["id"]), None)
        rejection = self._check_cwd(msg)
        if rejection is not None:
            await self._to_hub(rejection)
            return
        if msg.get("method") == _REMOVE_DIRECTORY:
            reply: dict[str, Any] = {"id": msg.get("id")}
            try:
                await asyncio.to_thread(
                    _remove_empty_directory, msg["params"].get("path"), self._roots
                )
            except (OSError, RuntimeError, ValueError) as exc:
                reply["error"] = {"code": -32602, "message": str(exc)}
            else:
                reply["result"] = {}
            await self._to_hub(reply)
            return
        if msg.get("method") in _TURN_START_METHODS:
            thread_id = msg["params"].get("threadId")
            if isinstance(thread_id, str):
                self._starting[str(msg["id"])] = thread_id
                self._turns.setdefault(thread_id, _MirrorTurns()).outstanding += 1
        await self._app.send(msg)

    def _check_cwd(self, msg: dict[str, Any]) -> dict[str, Any] | None:
        method = msg.get("method")
        if method is None:
            return None
        params = msg.get("params")
        if not isinstance(params, dict):
            params = {}
            msg["params"] = params
        cited_path = params.pop("octopCitedPath", None)
        if not self._roots:
            return None
        # Sent only after the hub checks the actual thread history. This is
        # scoped to one exact file and cannot authorize writes or directories.
        if (
            method in {"fs/readFile", "fs/getMetadata"}
            and isinstance(cited_path, str)
            and cited_path == params.get("path")
        ):
            return None
        if method in _PATH_METHODS:
            paths = [params.get("path")]
        elif method == "fuzzyFileSearch":
            roots = params.get("roots")
            paths = list(roots) if isinstance(roots, list) and roots else [None]
        elif method in _CWD_METHODS:
            cwd = params.get("cwd")
            if not cwd:
                if method in _CWD_DEFAULT_METHODS:
                    params["cwd"] = str(self._roots[0])
                return None
            paths = [cwd]
        else:
            return None
        allowed = self._roots
        if method in _READ_PATH_METHODS:
            allowed = [*self._roots, *self._thread_dirs]
        for path in paths:
            if not path or not cwd_allowed(str(path), allowed):
                return {
                    "id": msg.get("id"),
                    "error": {
                        "code": -32602,
                        "message": f"path outside allowed workspace roots: {path} "
                        f"(connector {CONNECTOR_VERSION})",
                    },
                }
        return None

    async def _to_hub(self, msg: dict[str, Any]) -> None:
        ws = self._ws
        if ws is None:
            return
        async with self._ws_lock:
            with contextlib.suppress(Exception):
                await ws.send(json.dumps({"t": "rpc", "m": msg}, ensure_ascii=False))

    async def _close_ws(self) -> None:
        ws = self._ws
        if ws is not None:
            with contextlib.suppress(Exception):
                await ws.close()


def _ws_connect(url: str, headers: dict[str, str]) -> Any:
    kwargs: dict[str, Any] = {"max_size": _STDIO_LIMIT, "ping_interval": 20}
    try:
        from websockets.asyncio.client import connect  # noqa: PLC0415

        return connect(url, additional_headers=headers, **kwargs)
    except ImportError:  # websockets < 14
        return websockets.connect(url, extra_headers=headers, **kwargs)


def _is_auth_rejection(exc: BaseException) -> bool:
    response = getattr(exc, "response", None)
    status = getattr(response, "status_code", None) or getattr(exc, "status_code", None)
    if status in (401, 403):
        return True
    rcvd = getattr(exc, "rcvd", None)
    return getattr(rcvd, "code", None) == 4001


def _load_config(path: str | None) -> dict[str, Any]:
    if not path:
        return {}
    # utf-8-sig: Windows PowerShell 5.1 writes a BOM.
    data = json.loads(Path(path).expanduser().read_text(encoding="utf-8-sig"))
    return data if isinstance(data, dict) else {}


def _setup_logging(verbose: bool, log_file: str | None) -> None:
    level = logging.DEBUG if verbose else logging.INFO
    fmt = "%(asctime)s %(levelname)s %(message)s"
    if not log_file:
        logging.basicConfig(level=level, format=fmt)
        return
    from logging.handlers import RotatingFileHandler  # noqa: PLC0415

    handler = RotatingFileHandler(
        Path(log_file).expanduser(), maxBytes=1_000_000, backupCount=3, encoding="utf-8"
    )
    handler.setFormatter(logging.Formatter(fmt))
    logging.basicConfig(level=level, handlers=[handler], force=True)


def main(argv: Sequence[str] | None = None) -> int:
    """Standalone entry: the server serves this file at ``/api/codex/connector.py``.

    Lets a machine join with only Python + ``websockets`` installed (no workspace
    package). ``octop codex connect`` is the packaged equivalent. The one-click
    scripts run it as a background service with ``--config`` (keeps the token
    out of the process list) and ``--log-file``.
    """
    import argparse  # noqa: PLC0415
    import os  # noqa: PLC0415

    parser = argparse.ArgumentParser(description="Connect this machine's Codex CLI to workspace.")
    parser.add_argument("--config", help="JSON file with server / token / codex_bin")
    parser.add_argument("--server")
    parser.add_argument("--token")
    parser.add_argument("--codex-bin", default=None)
    parser.add_argument("--workspace-root", action="append", default=[])
    parser.add_argument("--log-file", default=None)
    parser.add_argument("-v", "--verbose", action="store_true")
    args = parser.parse_args(argv)
    conf = _load_config(args.config)
    server = args.server or conf.get("server") or os.environ.get("OCTOP_CODEX_SERVER")
    token = args.token or conf.get("token") or os.environ.get("OCTOP_CODEX_TOKEN")
    if not server or not token:
        parser.error(
            "--server and --token are required (or --config / OCTOP_CODEX_SERVER / OCTOP_CODEX_TOKEN)"
        )
    roots = args.workspace_root or list(conf.get("workspace_roots") or [])
    _setup_logging(args.verbose, args.log_file)
    try:
        connector = CodexConnector(
            server_url=str(server),
            token=str(token),
            codex_bin=args.codex_bin or conf.get("codex_bin"),
            workspace_roots=roots,
        )
    except FileNotFoundError as exc:
        logger.error("%s", exc)
        return 1
    logger.info("Connecting local Codex to %s (Ctrl+C to stop)", connector.ws_url)
    try:
        asyncio.run(connector.run_forever())
    except PermissionError as exc:
        # Token revoked / machine removed: exit cleanly so service managers
        # (systemd on-failure, launchd SuccessfulExit, Task Scheduler) stop
        # restarting it.
        logger.error("%s; stopping", exc)
        return 0
    except KeyboardInterrupt:
        logger.info("Stopped.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
