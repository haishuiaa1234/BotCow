"""Business-tool projects on the existing Codex workbench."""

from __future__ import annotations

import asyncio
import json
import re
from dataclasses import dataclass
from pathlib import PurePosixPath, PureWindowsPath
from typing import Any, Literal

from octop.infra.codex_hub.relay import CodexRelay
from octop.infra.codex_hub.service import CodexHubService
from octop.infra.db.repos._base import DbRow
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission
from octop.infra.utils.ulid import new_short_id

ToolKind = Literal["report", "lab"]
DataSource = Literal["person", "variants", "quality", "order", "batch"]


@dataclass(frozen=True)
class CatalogItem:
    id: str
    order: str
    name: str
    product: str
    project: str


# Synthetic records provide an executable fixture until a business system is connected.
TEMPLATES = (
    CatalogItem("report", "DEMO-T001", "DEMO-A", "Detection", "Report"),
    CatalogItem("lab", "DEMO-T002", "DEMO-B", "Quality", "Batch review"),
)
SAMPLES = (
    CatalogItem("routine", "DEMO-S001", "DEMO-C", "Detection", "Report"),
    CatalogItem("review", "DEMO-S002", "DEMO-D", "Quality", "Batch review"),
)


@dataclass(frozen=True)
class DevelopmentSpec:
    node_id: str
    directory: str
    name: str
    kind: ToolKind
    data_sources: list[DataSource]
    template_id: str
    sample_id: str


def fixture(sample_id: str, sources: list[DataSource]) -> dict[str, Any]:
    item = next(sample for sample in SAMPLES if sample.id == sample_id)
    review = item.id == "review"
    records: dict[str, Any] = {
        "person": {"sample_alias": item.name},
        "variants": {"reviewed_results": []},
        "quality": {"status": "review" if review else "pass"},
        "order": {"order_id": item.order, "product": item.product, "project": item.project},
        "batch": {"batch_id": "DEMO-B02" if review else "DEMO-B01"},
    }
    return {source: records[source] for source in sources}


class ToolDevelopments:
    def __init__(self, services: SharedServices) -> None:
        self._repo = services.repos.published_tool_repo
        self._codex = CodexHubService(services)

    @staticmethod
    def require_access(user: User) -> None:
        if not user_has_permission(user, "codex_hub"):
            raise OctopError.localized(ErrorCode.FORBIDDEN)

    @staticmethod
    def payload(row: DbRow) -> dict[str, Any]:
        payload = dict(row)
        sources = json.loads(str(row["data_sources"]))
        payload["data_sources"] = sources
        payload["fixture"] = fixture(str(row["sample_id"]), sources)
        return payload

    def list(self, user: User) -> list[dict[str, Any]]:
        self.require_access(user)
        return [self.payload(row) for row in self._repo.list_developments(user.id)]

    def require(self, user: User, development_id: str) -> DbRow:
        self.require_access(user)
        row = self._repo.get_development(development_id, user.id)
        if row is None:
            raise OctopError.localized(ErrorCode.NOT_FOUND)
        return row

    async def create(self, user: User, spec: DevelopmentSpec, relay: CodexRelay) -> dict[str, Any]:
        self.require_access(user)
        context = await asyncio.to_thread(self._codex.own_node, user, spec.node_id)
        windows = (context.node.platform or "").lower().startswith(("windows", "win32"))
        directory = PureWindowsPath(spec.directory) if windows else PurePosixPath(spec.directory)
        name = spec.name
        if (
            context.node.platform == "claude"
            or not directory.is_absolute()
            or ".." in directory.parts
            or name.rstrip(" .") != name
            or name in {"", ".", ".."}
            or re.search(r'[<>:"/\\|?*\x00-\x1f]', name)
            or (windows and PureWindowsPath(name).is_reserved())
            or spec.template_id not in {item.id for item in TEMPLATES}
            or spec.sample_id not in {item.id for item in SAMPLES}
        ):
            raise OctopError.localized(ErrorCode.TOOL_DEVELOPMENT_INVALID)
        cwd = str(directory / name)
        await relay.call(spec.node_id, "fs/createDirectory", {"path": cwd, "recursive": True})
        sources = list(dict.fromkeys(spec.data_sources))
        development_id = await asyncio.to_thread(
            self._repo.create_development,
            new_short_id(),
            user.id,
            spec.node_id,
            cwd,
            name,
            spec.kind,
            json.dumps(sources),
            spec.template_id,
            spec.sample_id,
        )
        if development_id is None:
            raise OctopError.localized(ErrorCode.FORBIDDEN)
        row = await asyncio.to_thread(self.require, user, development_id)
        if (
            row["kind"] != spec.kind
            or row["template_id"] != spec.template_id
            or row["sample_id"] != spec.sample_id
            or json.loads(str(row["data_sources"])) != sources
        ):
            raise OctopError.localized(ErrorCode.TOOL_DEVELOPMENT_CONFLICT)
        return self.payload(row)

    def bind_thread(self, user: User, development_id: str, thread_id: str) -> dict[str, Any]:
        self.require(user, development_id)
        self._repo.bind_development(development_id, user.id, thread_id)
        row = self.require(user, development_id)
        if row["thread_id"] != thread_id:
            raise OctopError.localized(ErrorCode.TOOL_DEVELOPMENT_CONFLICT)
        return self.payload(row)

    def sample(self, user: User, development_id: str) -> bytes:
        row = self.require(user, development_id)
        if row["thread_id"] is None or row["tool_id"] is not None:
            raise OctopError.localized(ErrorCode.TOOL_DEVELOPMENT_CONFLICT)
        return json.dumps(
            fixture(str(row["sample_id"]), json.loads(str(row["data_sources"]))),
            ensure_ascii=False,
        ).encode("utf-8")
