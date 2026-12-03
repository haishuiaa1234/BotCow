"""Application service for MCP Toolbox resources."""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
from typing import Any

from octop.infra.crypto.fernet import encrypt_str
from octop.infra.db.repos.mcp_toolbox import McpToolboxRepo
from octop.infra.db.repos.secrets import SecretRepo
from octop.infra.mcp_toolbox.validation import compile_tool_sql
from octop.infra.utils.ulid import new_ulid

TOOLBOX_SECRET = "mcp_toolbox_fernet"


class McpToolboxService:
    def __init__(self, repo: McpToolboxRepo, secret_repo: SecretRepo | None = None) -> None:
        self.repo = repo
        self.secret_repo = secret_repo

    def create_source(self, owner_user_id: int, body: dict[str, Any]) -> dict[str, Any]:
        instance = self.repo.get_instance(body["instance_id"], owner_user_id)
        if instance["mode"] == "managed" and self.repo.sources_for_instance(
            body["instance_id"], owner_user_id
        ):
            raise ValueError("a managed instance is limited to one data source")
        source_id = new_ulid()
        credential_key = f"mcp_toolbox/source/{source_id}"
        self.repo.create_source(
            source_id,
            body["instance_id"],
            owner_user_id,
            body["name"].strip(),
            body["database_type"],
            credential_key,
        )
        assert self.secret_repo is not None
        self.secret_repo.put(
            credential_key, encrypt_str(self.secret_repo, TOOLBOX_SECRET, body["dsn"])
        )
        result = {key: value for key, value in body.items() if key != "dsn"}
        result.update({"source_id": source_id, "read_only": True})
        return result

    def create_tool(self, owner_user_id: int, body: dict[str, Any]) -> dict[str, Any]:
        source = next(
            (
                row
                for row in self.repo.list_sources(owner_user_id)
                if row["source_id"] == body["source_id"]
            ),
            None,
        )
        if source is None:
            raise KeyError(body["source_id"])
        parameters = dict(body.get("parameters") or {})
        if any(
            not isinstance(spec, dict)
            or spec.get("type") not in ("string", "integer", "number", "boolean")
            for spec in parameters.values()
        ):
            raise ValueError("unsupported parameter type")
        compile_tool_sql(body["sql"], parameters, str(source["database_type"]))
        tool_id = new_ulid()
        self.repo.create_tool(
            tool_id,
            body["source_id"],
            owner_user_id,
            body["name"].strip(),
            body.get("description", "").strip(),
            body["sql"].strip(),
            parameters,
        )
        result = dict(body)
        result.update(
            {
                "tool_id": tool_id,
                "status": "draft",
                "version": 0,
                "parameters_json": json.dumps(parameters),
            }
        )
        return result

    def validate_tool(self, owner_user_id: int, tool_id: str) -> None:
        row = self.repo.get_tool(tool_id, owner_user_id=owner_user_id)
        source = next(
            (
                source
                for source in self.repo.list_sources(owner_user_id)
                if source["source_id"] == row["source_id"]
            ),
            None,
        )
        if source is None:
            raise KeyError(row["source_id"])
        compile_tool_sql(
            str(row["sql"]), json.loads(row["parameters_json"]), str(source["database_type"])
        )

    def publish(self, owner_user_id: int, tool_id: str) -> tuple[dict[str, Any], str]:
        self.validate_tool(owner_user_id, tool_id)
        token = "mtb_" + secrets.token_urlsafe(32)
        publication_id = new_ulid()
        token_key = f"mcp_toolbox/publication/{publication_id}"
        if self.secret_repo is not None:
            self.secret_repo.put(token_key, encrypt_str(self.secret_repo, TOOLBOX_SECRET, token))
        version = self.repo.publish(
            publication_id,
            tool_id,
            owner_user_id,
            token_key=token_key,
            token_hash=hashlib.sha256(token.encode()).hexdigest(),
        )
        return {"publication_id": publication_id, "tool_id": tool_id, "version": version}, token

    def authenticate(self, publication_id: str, token: str) -> dict[str, Any] | None:
        row = self.repo.get_publication_context(publication_id)
        if row is None or not row["enabled"] or not row["api_enabled"]:
            return None
        expected = str(row["token_hash"] or "")
        actual = hashlib.sha256(token.encode()).hexdigest()
        if not expected or not hmac.compare_digest(expected, actual):
            return None
        return dict(row)
