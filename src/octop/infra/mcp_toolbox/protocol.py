"""Expose exactly one published tool and invoke it with the MCP SDK."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Mapping
from typing import Any

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from mcp.shared.version import SUPPORTED_PROTOCOL_VERSIONS

from octop.infra.errors import ErrorCode, OctopError


async def invoke(context: Mapping[str, Any], arguments: dict[str, Any]) -> dict[str, Any]:
    endpoint = context.get("endpoint")
    if not isinstance(endpoint, str) or context.get("instance_status") != "running":
        raise OctopError.localized(ErrorCode.TOOL_RUNNER_UNAVAILABLE, status=503)
    try:
        async with (
            asyncio.timeout(12),
            httpx.AsyncClient(trust_env=False, follow_redirects=False) as client,
            streamable_http_client(endpoint, http_client=client) as (read, write, _),
            ClientSession(read, write) as session,
        ):
            await session.initialize()
            result = await session.call_tool(str(context["tool_name"]), arguments)
    except Exception:
        raise OctopError.localized(ErrorCode.TOOL_RUNNER_UNAVAILABLE, status=503) from None
    if result.isError:
        raise OctopError.localized(ErrorCode.TOOL_RUN_FAILED)
    payload = result.model_dump(mode="json", by_alias=True, exclude_none=True)
    if len(json.dumps(payload)) > 1_000_000:
        raise OctopError.localized(ErrorCode.TOOL_RESULT_INVALID)
    return payload


async def published_mcp(
    context: Mapping[str, Any], request: dict[str, Any]
) -> dict[str, Any] | None:
    method = request.get("method")
    request_id = request.get("id")
    if method == "notifications/initialized" and "id" not in request:
        return None
    base = {"jsonrpc": "2.0", "id": request_id}
    params = request.get("params", {})
    if not isinstance(params, dict):
        return {**base, "error": {"code": -32602, "message": "Invalid params"}}
    if method == "initialize":
        requested = params.get("protocolVersion")
        return {
            **base,
            "result": {
                "protocolVersion": requested
                if requested in SUPPORTED_PROTOCOL_VERSIONS
                else SUPPORTED_PROTOCOL_VERSIONS[-1],
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "workspace-mcp-toolbox", "version": "1.0"},
            },
        }
    if method == "ping":
        return {**base, "result": {}}
    if method == "tools/list":
        properties = json.loads(context["parameters_json"])
        return {
            **base,
            "result": {
                "tools": [
                    {
                        "name": context["tool_name"],
                        "description": context["description"],
                        "inputSchema": {
                            "type": "object",
                            "properties": properties,
                            "required": list(properties),
                            "additionalProperties": False,
                        },
                    }
                ]
            },
        }
    if method == "tools/call":
        arguments = params.get("arguments", {})
        if params.get("name") != context["tool_name"] or not isinstance(arguments, dict):
            return {**base, "error": {"code": -32602, "message": "Invalid tool or arguments"}}
        try:
            result = await invoke(context, arguments)
        except OctopError as exc:
            result = {"isError": True, "content": [{"type": "text", "text": exc.code.value}]}
        return {**base, "result": result}
    return {**base, "error": {"code": -32601, "message": "Method not found"}}
