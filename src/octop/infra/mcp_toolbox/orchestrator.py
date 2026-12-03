"""Generate and run one isolated MCP Toolbox Docker container per instance."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

import yaml
from cryptography.fernet import InvalidToken

from octop.infra.crypto.fernet import decrypt_str
from octop.infra.db.repos.mcp_toolbox import McpToolboxRepo
from octop.infra.db.repos.secrets import SecretRepo
from octop.infra.mcp_toolbox.docker import ContainerStatus, ToolboxDocker
from octop.infra.mcp_toolbox.service import TOOLBOX_SECRET
from octop.infra.mcp_toolbox.validation import compile_tool_sql
from octop.infra.utils.paths import PathLayout


class ToolboxOrchestrator:
    def __init__(
        self,
        *,
        repo: McpToolboxRepo,
        secrets: SecretRepo,
        paths: PathLayout,
        docker: ToolboxDocker | None = None,
    ) -> None:
        self._repo = repo
        self._secrets = secrets
        self._paths = paths
        self._docker = docker or ToolboxDocker()

    def _config_path(self, instance_id: str) -> Path:
        return self._paths.root / "mcp-toolbox" / instance_id / "toolbox.yaml"

    def _port(self, instance_id: str) -> int:
        return 51000 + (int(hashlib.sha256(instance_id.encode()).hexdigest()[:4], 16) % 1000)

    def render_config(self, instance_id: str, owner_user_id: int) -> Path:
        self._repo.get_instance(instance_id, owner_user_id)
        sources = self._repo.sources_for_instance(instance_id, owner_user_id)
        tools = self._repo.tools_for_instance(instance_id, owner_user_id)
        documents: list[dict[str, Any]] = []
        source_names: dict[str, str] = {}
        for source in sources:
            dsn = self._secrets.get(str(source["credential_key"]))
            if dsn is None:
                raise ValueError(f"missing credentials for source {source['source_id']}")
            name = str(source["name"])
            source_names[str(source["source_id"])] = name
            documents.append(
                self._source_document(
                    name,
                    str(source["database_type"]),
                    decrypt_str(self._secrets, TOOLBOX_SECRET, dsn),
                )
            )
        for tool in tools:
            database_type = next(
                str(source["database_type"])
                for source in sources
                if source["source_id"] == tool["source_id"]
            )
            params = json.loads(str(tool["parameters_json"]))
            statement, names = compile_tool_sql(str(tool["sql"]), params, database_type)
            documents.append(
                {
                    "kind": "tool",
                    "source": next(
                        (
                            source_names[str(source["source_id"])]
                            for source in sources
                            if source["source_id"] == tool["source_id"]
                        ),
                        "unknown",
                    ),
                    "name": str(tool["name"]),
                    "type": f"{database_type}-sql",
                    "description": str(tool["description"]),
                    "statement": statement,
                    "parameters": [
                        {
                            "name": name,
                            "type": str(params[name].get("type", "string")),
                            "description": str(params[name].get("description", name)),
                        }
                        for name in names
                    ],
                }
            )
        path = self._config_path(instance_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as config_file:
            config_file.write(yaml.safe_dump_all(documents, sort_keys=False))
        return path

    @staticmethod
    def _source_document(name: str, database_type: str, dsn: str) -> dict[str, Any]:
        parsed = urlparse(dsn)
        if database_type == "sqlite":
            return {"kind": "source", "name": name, "type": "sqlite", "database": dsn}
        return {
            "kind": "source",
            "name": name,
            "type": database_type,
            "host": parsed.hostname or "127.0.0.1",
            "port": parsed.port or (5432 if database_type == "postgres" else 3306),
            "database": parsed.path.lstrip("/"),
            "user": unquote(parsed.username or ""),
            "password": unquote(parsed.password or ""),
        }

    def start(self, instance_id: str, owner_user_id: int) -> ContainerStatus:
        instance = self._repo.get_instance(instance_id, owner_user_id)
        if str(instance["mode"]) == "external":
            status = ContainerStatus(
                "running" if instance["endpoint"] else "unavailable",
                "" if instance["endpoint"] else "missing endpoint",
            )
            self._repo.update_instance_status(instance_id, status.state, status.error)
            return status
        try:
            path = self.render_config(instance_id, owner_user_id)
            status = self._docker.start(instance_id, path, port=self._port(instance_id))
        except (InvalidToken, KeyError, OSError, ValueError, yaml.YAMLError):
            status = ContainerStatus("unavailable", "Toolbox configuration could not be loaded")
        self._repo.update_instance_status(instance_id, status.state, status.error)
        if status.state == "running":
            self._repo.set_instance_endpoint(
                instance_id, f"http://127.0.0.1:{self._port(instance_id)}/mcp"
            )
        return status

    def stop(self, instance_id: str, owner_user_id: int) -> ContainerStatus:
        instance = self._repo.get_instance(instance_id, owner_user_id)
        if str(instance["mode"]) == "external":
            return ContainerStatus("running")
        status = self._docker.stop(instance_id)
        self._repo.update_instance_status(instance_id, status.state, status.error)
        return status

    def health(self, instance_id: str, owner_user_id: int) -> ContainerStatus:
        instance = self._repo.get_instance(instance_id, owner_user_id)
        if str(instance["mode"]) == "external":
            return ContainerStatus("running" if instance["endpoint"] else "unavailable")
        status = self._docker.health(instance_id)
        self._repo.update_instance_status(instance_id, status.state, status.error)
        return status
