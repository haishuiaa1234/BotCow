"""In-process relay between browser sessions and connected local Codex nodes.

Each online node is one outbound WebSocket from a member's machine; behind it
the connector runs ``codex app-server`` on that machine's own ``~/.codex``.
The relay multiplexes JSON-RPC calls from many browsers onto that single
connection, fans app-server notifications out to every browser watching the
node, and holds server→client requests (approvals) until a teammate with
operate access answers.

Frames on the node socket: ``{"t": "rpc", "m": <json-rpc message>}``.
Frames to browsers: ``{"op": "event" | "request" | "resolved" | "node", ...}``.
"""

from __future__ import annotations

import asyncio
import contextlib
import itertools
import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from octop.infra.codex_hub.mentions import ThreadMentions
from octop.infra.codex_hub.policy import NodeAccess, thread_id_of
from octop.infra.codex_hub.workspace import WorkspaceIndex
from octop.infra.errors import ErrorCode, OctopError

logger = logging.getLogger(__name__)

SendFn = Callable[[dict[str, Any]], Awaitable[None]]
CloseFn = Callable[[], Awaitable[None]]
EventFn = Callable[[str, Any], None]

DEFAULT_CALL_TIMEOUT = 120.0


@dataclass
class PendingRequest:
    """A server→client JSON-RPC request from app-server awaiting an answer."""

    request_id: str
    rpc_id: Any
    method: str
    params: Any
    thread_id: str | None
    created_at: int

    def to_public(self) -> dict[str, Any]:
        return {
            "request_id": self.request_id,
            "method": self.method,
            "params": self.params,
            "thread_id": self.thread_id,
            "created_at": self.created_at,
        }


@dataclass
class NodeLink:
    node_id: str
    send: SendFn
    close: CloseFn | None = None
    info: dict[str, Any] = field(default_factory=dict)
    connected_at: int = field(default_factory=lambda: int(time.time()))
    calls: dict[str, asyncio.Future[Any]] = field(default_factory=dict)
    requests: dict[str, PendingRequest] = field(default_factory=dict)


@dataclass(eq=False)
class BrowserClient:
    node_id: str
    user_id: int
    username: str
    access: NodeAccess
    is_node_owner: bool
    send: SendFn


class CodexRelay:
    def __init__(self) -> None:
        self._links: dict[str, NodeLink] = {}
        self._clients: dict[str, set[BrowserClient]] = {}
        # Web-terminal processes: (node_id, processHandle) -> the one browser
        # that spawned it. Their output never fans out to other viewers.
        self._procs: dict[tuple[str, str], BrowserClient] = {}
        self._seq = itertools.count(1)
        self.workspaces = WorkspaceIndex()
        self.mentions = ThreadMentions()
        # Server-side listeners for one thread's notifications: (node_id, thread_id).
        self._listeners: dict[tuple[str, str], set[EventFn]] = {}
        self._request_listeners: dict[tuple[str, str], set[EventFn]] = {}

    # ── node side ────────────────────────────────────────────────────────

    def is_online(self, node_id: str) -> bool:
        return node_id in self._links

    def link_info(self, node_id: str) -> dict[str, Any] | None:
        link = self._links.get(node_id)
        if link is None:
            return None
        return {**link.info, "connected_at": link.connected_at}

    def pending_thread_requests(
        self, node_id: str, thread_id: str | None = None
    ) -> list[PendingRequest]:
        """Return currently unresolved server→client requests for *node_id*."""
        link = self._links.get(node_id)
        if link is None:
            return []
        reqs = list(link.requests.values())
        if thread_id is not None:
            reqs = [r for r in reqs if r.thread_id == thread_id]
        return reqs

    async def attach_node(
        self,
        node_id: str,
        send: SendFn,
        info: dict[str, Any],
        *,
        close: CloseFn | None = None,
    ) -> NodeLink:
        previous = self._links.get(node_id)
        if previous is not None:
            self._fail_link(previous, "node reconnected")
            await _close_quietly(previous)
        link = NodeLink(node_id=node_id, send=send, close=close, info=dict(info))
        self._links[node_id] = link
        await self._broadcast(node_id, self._node_frame(node_id))
        return link

    async def detach_node(self, link: NodeLink) -> None:
        if self._links.get(link.node_id) is not link:
            return
        del self._links[link.node_id]
        self.workspaces.forget(link.node_id)
        self.mentions.forget(link.node_id)
        self._procs = {k: c for k, c in self._procs.items() if k[0] != link.node_id}
        self._fail_link(link, "node disconnected")
        await self._broadcast(link.node_id, self._node_frame(link.node_id))

    def _fail_link(self, link: NodeLink, reason: str) -> None:
        for fut in link.calls.values():
            if not fut.done():
                fut.set_exception(OctopError(ErrorCode.CODEX_NODE_OFFLINE, reason))
        link.calls.clear()
        link.requests.clear()

    async def on_node_message(self, link: NodeLink, msg: Any) -> None:
        if not isinstance(msg, dict):
            return
        method = msg.get("method")
        has_id = "id" in msg and msg.get("id") is not None
        if method is None and has_id:
            fut = link.calls.pop(str(msg["id"]), None)
            if fut is not None and not fut.done():
                if "error" in msg and msg["error"] is not None:
                    fut.set_exception(_rpc_error(msg["error"]))
                else:
                    fut.set_result(msg.get("result"))
            return
        if not isinstance(method, str):
            return
        params = msg.get("params")
        if has_id:
            pending = PendingRequest(
                request_id=f"r{next(self._seq)}",
                rpc_id=msg["id"],
                method=method,
                params=params,
                thread_id=thread_id_of(params),
                created_at=int(time.time()),
            )
            link.requests[pending.request_id] = pending
            self._notify(self._request_listeners, link.node_id, pending.thread_id, method, params)
            await self._broadcast(link.node_id, {"op": "request", **pending.to_public()})
            return
        if method.startswith("process/") or method.startswith("command/exec"):
            await self._route_process_event(link.node_id, method, params)
            return
        if method == "serverRequest/resolved" and isinstance(params, dict):
            rpc_id = params.get("requestId")
            for pending in list(link.requests.values()):
                if pending.rpc_id == rpc_id:
                    link.requests.pop(pending.request_id, None)
                    await self._broadcast(
                        link.node_id, {"op": "resolved", "request_id": pending.request_id}
                    )
        thread_id = thread_id_of(params)
        self._notify(self._listeners, link.node_id, thread_id, method, params)
        await self._broadcast(
            link.node_id,
            {"op": "event", "method": method, "params": params, "thread_id": thread_id},
        )

    @staticmethod
    def _notify(
        listeners: dict[tuple[str, str], set[EventFn]],
        node_id: str,
        thread_id: str | None,
        method: str,
        params: Any,
    ) -> None:
        for fn in list(listeners.get((node_id, thread_id or ""), ())):
            try:
                fn(method, params)
            except Exception:
                logger.exception("codex thread listener failed")

    def listen(
        self, node_id: str, thread_id: str, fn: EventFn, *, requests: bool = False
    ) -> Callable[[], None]:
        """Subscribe to either notifications or approval requests for a thread."""
        key = (node_id, thread_id)
        listeners = self._request_listeners if requests else self._listeners
        listeners.setdefault(key, set()).add(fn)

        def stop() -> None:
            fns = listeners.get(key)
            if fns is not None:
                fns.discard(fn)
                if not fns:
                    del listeners[key]

        return stop

    async def call(
        self,
        node_id: str,
        method: str,
        params: dict[str, Any],
        *,
        timeout: float = DEFAULT_CALL_TIMEOUT,
    ) -> Any:
        link = self._require_link(node_id)
        rpc_id = f"h{next(self._seq)}"
        fut: asyncio.Future[Any] = asyncio.get_running_loop().create_future()
        link.calls[rpc_id] = fut
        try:
            await link.send({"t": "rpc", "m": {"id": rpc_id, "method": method, "params": params}})
            return await asyncio.wait_for(fut, timeout=timeout)
        except TimeoutError as exc:
            raise OctopError(ErrorCode.INTERNAL_ERROR, f"{method} timed out", status=504) from exc
        finally:
            link.calls.pop(rpc_id, None)

    async def respond(
        self,
        node_id: str,
        request_id: str,
        *,
        result: Any = None,
        error: dict[str, Any] | None = None,
    ) -> PendingRequest:
        """Answer a pending app-server request; first answer wins."""
        link = self._require_link(node_id)
        pending = link.requests.pop(request_id, None)
        if pending is None:
            raise OctopError(ErrorCode.NOT_FOUND, "request already resolved", status=409)
        reply: dict[str, Any] = {"id": pending.rpc_id}
        if error is not None:
            reply["error"] = error
        else:
            reply["result"] = result if result is not None else {}
        await link.send({"t": "rpc", "m": reply})
        await self._broadcast(node_id, {"op": "resolved", "request_id": request_id})
        return pending

    # ── web terminal processes ───────────────────────────────────────────

    def bind_process(self, client: BrowserClient, handle: str) -> None:
        self._procs[(client.node_id, handle)] = client

    def process_owner(self, node_id: str, handle: Any) -> BrowserClient | None:
        if not isinstance(handle, str):
            return None
        return self._procs.get((node_id, handle))

    def release_process(self, node_id: str, handle: str) -> None:
        self._procs.pop((node_id, handle), None)

    async def _route_process_event(self, node_id: str, method: str, params: Any) -> None:
        handle = params.get("processHandle") if isinstance(params, dict) else None
        client = self.process_owner(node_id, handle)
        if client is None:
            return
        if method == "process/exited" and isinstance(handle, str):
            self.release_process(node_id, handle)
        with contextlib.suppress(Exception):
            await client.send(
                {"op": "event", "method": method, "params": params, "thread_id": None}
            )

    def pending_requests(self, node_id: str) -> list[dict[str, Any]]:
        link = self._links.get(node_id)
        if link is None:
            return []
        return [p.to_public() for p in link.requests.values()]

    def _require_link(self, node_id: str) -> NodeLink:
        link = self._links.get(node_id)
        if link is None:
            raise OctopError(ErrorCode.CODEX_NODE_OFFLINE, "node offline")
        return link

    def _node_frame(self, node_id: str) -> dict[str, Any]:
        return {
            "op": "node",
            "online": self.is_online(node_id),
            "info": self.link_info(node_id),
            "requests": self.pending_requests(node_id),
        }

    # ── browser side ─────────────────────────────────────────────────────

    def add_client(self, client: BrowserClient) -> dict[str, Any]:
        self._clients.setdefault(client.node_id, set()).add(client)
        return self._node_frame(client.node_id)

    def remove_client(self, client: BrowserClient) -> list[str]:
        """Forget a browser; returns its still-running terminal handles to kill."""
        handles = [
            h for (nid, h), c in self._procs.items() if c is client and nid == client.node_id
        ]
        for handle in handles:
            self._procs.pop((client.node_id, handle), None)
        clients = self._clients.get(client.node_id)
        if clients is not None:
            clients.discard(client)
            if not clients:
                self._clients.pop(client.node_id, None)
        return handles

    def viewers(self, node_id: str) -> list[str]:
        return sorted({c.username for c in self._clients.get(node_id, set())})

    async def disconnect_node(self, node_id: str) -> None:
        """Drop the live node link and close its socket (token rotated / node deleted)."""
        link = self._links.get(node_id)
        if link is not None:
            await self.detach_node(link)
            await _close_quietly(link)

    async def _broadcast(self, node_id: str, frame: dict[str, Any]) -> None:
        for client in list(self._clients.get(node_id, set())):
            with contextlib.suppress(Exception):
                await client.send(frame)


async def _close_quietly(link: NodeLink) -> None:
    if link.close is not None:
        with contextlib.suppress(Exception):
            await link.close()


def _rpc_error(err: Any) -> OctopError:
    message = str(err.get("message") or "codex error") if isinstance(err, dict) else str(err)
    return OctopError(ErrorCode.INTERNAL_ERROR, message, status=502)
