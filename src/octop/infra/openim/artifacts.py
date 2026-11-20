"""Immutable copies of bot results, readable by current group members."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import re
from collections.abc import Awaitable, Callable, Iterable
from pathlib import Path
from typing import TypedDict
from uuid import uuid4

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.openim.documents import MAX_TEXT, Document, GroupDocuments, invalid
from octop.infra.openim.service import OpenIMService, im_user_id
from octop.infra.users.identity import User

MAX_ARTIFACT_BYTES = 20 * 1024 * 1024
MAX_ARTIFACTS = 5
logger = logging.getLogger(__name__)


class GroupArtifact(TypedDict):
    id: str
    name: str


class GroupArtifacts:
    def __init__(self, im: OpenIMService, root: Path) -> None:
        self._im = im
        self._root = root
        self.documents = GroupDocuments(im, root / "markdown")

    def _directory(self, group_id: str) -> Path:
        return self._root / hashlib.sha256(group_id.encode()).hexdigest()

    async def capture(
        self,
        group_id: str,
        files: Iterable[tuple[str, str]],
        read: Callable[[str, str], Awaitable[bytes | None]],
    ) -> list[GroupArtifact]:
        """Read a bounded number of result files without losing the text on a read failure."""
        out: list[GroupArtifact] = []
        for owner, path in list(dict.fromkeys(files))[: MAX_ARTIFACTS * 2]:
            try:
                data = await read(owner, path)
                ref = await self._store(group_id, path.replace("\\", "/").rsplit("/", 1)[-1], data)
            except (OSError, OctopError, ValueError):
                logger.debug("Unable to copy a group artifact", exc_info=True)
                continue
            if ref is not None:
                out.append(ref)
                if len(out) == MAX_ARTIFACTS:
                    break
        return out

    async def _store(self, group_id: str, name: str, data: bytes | None) -> GroupArtifact | None:
        if data is None or len(data) > MAX_ARTIFACT_BYTES:
            return None
        file_id = uuid4().hex
        path = self._directory(group_id) / file_id

        def write() -> None:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)

        await asyncio.to_thread(write)
        # The file id is posted only after its bytes have been written.
        return {"id": file_id, "name": name}

    async def open_document(
        self, user: User, group: str, source: str, title: str, text: str
    ) -> Document:
        if source.startswith("file:"):
            path = await self.read(user, group, source.removeprefix("file:"))

            def load() -> str:
                with path.open("rb") as stream:
                    data = stream.read(MAX_TEXT * 4 + 1)
                if len(data) > MAX_TEXT * 4:
                    raise invalid()
                try:
                    value = data.decode("utf-8-sig")
                except UnicodeDecodeError as exc:
                    raise invalid() from exc
                if len(value) > MAX_TEXT:
                    raise invalid()
                return value

            text = await asyncio.to_thread(load)
        else:
            await self.documents.require_member(user, group)
        return await asyncio.to_thread(self.documents.open, group, source, title, text)

    async def read(self, user: User, group_id: str, file_id: str) -> Path:
        missing = OctopError(ErrorCode.NOT_FOUND, "group file not found")
        if not re.fullmatch(r"[a-f0-9]{32}", file_id):
            raise missing
        uid = im_user_id(user.id)
        if uid not in await self._im.client.group_member_ids(group_id, [uid]):
            raise missing
        path = self._directory(group_id) / file_id
        if not await asyncio.to_thread(path.is_file):
            raise missing
        return path
