"""Group Markdown snapshots and human-reviewed replacements of a selected range."""

from __future__ import annotations

import hashlib
import json
import os
import re
from pathlib import Path
from tempfile import NamedTemporaryFile
from uuid import uuid4

from pydantic import BaseModel, Field

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.openim.service import OpenIMService, im_user_id
from octop.infra.users.identity import User

MAX_TEXT = 32_000
ID = r"^[a-f0-9]{32}$"


class Document(BaseModel):
    id: str = Field(pattern=ID)
    title: str = Field(min_length=1, max_length=160)
    version: int = Field(ge=1)
    text: str = Field(max_length=MAX_TEXT)


class Selection(BaseModel):
    id: str = Field(pattern=ID)
    version: int = Field(ge=1)
    start: int = Field(ge=0, description="Inclusive Unicode code-point offset")
    end: int = Field(ge=0, description="Exclusive Unicode code-point offset")
    cwd: str | None = Field(default=None, max_length=1024)


class Proposal(BaseModel):
    id: str = Field(pattern=ID)
    selection: Selection
    original: str
    replacement: str = Field(max_length=MAX_TEXT)
    accepted: bool = False


def invalid() -> OctopError:
    return OctopError(ErrorCode.IM_DOCUMENT_INVALID, "Invalid Markdown selection or document")


def _publish(path: Path, model: BaseModel) -> bool:
    """Publish fully written bytes once, including across concurrent processes."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp_path = Path(tmp.name)
    try:
        tmp_path.write_text(model.model_dump_json(), encoding="utf-8")
        try:
            os.link(tmp_path, path)
        except FileExistsError:
            return False
        return True
    finally:
        tmp_path.unlink(missing_ok=True)


class GroupDocuments:
    def __init__(self, im: OpenIMService, root: Path) -> None:
        self._im = im
        self._root = root

    async def require_member(self, user: User, group: str) -> None:
        uid = im_user_id(user.id)
        if uid not in await self._im.client.group_member_ids(group, [uid]):
            raise OctopError(ErrorCode.NOT_FOUND, "Group document not found")

    def _dir(self, group: str, doc: str) -> Path:
        if not re.fullmatch(ID, doc):
            raise invalid()
        return self._root / hashlib.sha256(group.encode()).hexdigest() / doc

    def snapshot(self, group: str, doc: str, version: int | None = None) -> Document:
        directory = self._dir(group, doc)
        if version is None:
            version = max(
                (int(p.stem) for p in directory.glob("*.mdjson") if p.stem.isdecimal()), default=0
            )
        try:
            data = (directory / f"{version}.mdjson").read_bytes()
        except FileNotFoundError as exc:
            raise OctopError(ErrorCode.NOT_FOUND, "Group document not found") from exc
        return Document.model_validate_json(data)

    def open(self, group: str, source: str, title: str, text: str) -> Document:
        doc = hashlib.sha256(source.encode()).hexdigest()[:32]
        first = Document(
            id=doc, version=1, title=title, text=text.replace("\r\n", "\n").replace("\r", "\n")
        )
        _publish(self._dir(group, doc) / "1.mdjson", first)
        return self.snapshot(group, doc)

    def selected(self, group: str, selection: Selection) -> Document:
        doc = self.snapshot(group, selection.id, selection.version)
        if not 0 <= selection.start <= selection.end <= len(doc.text):
            raise invalid()
        return doc

    def proposal(self, group: str, doc_id: str, proposal_id: str) -> Proposal:
        if not re.fullmatch(ID, proposal_id):
            raise invalid()
        path = self._dir(group, doc_id) / f"{proposal_id}.proposal"
        try:
            proposal = Proposal.model_validate_json(path.read_bytes())
        except FileNotFoundError as exc:
            raise OctopError(ErrorCode.NOT_FOUND, "Proposal not found") from exc

        selection = proposal.selection
        if (path.parent / f"{selection.version + 1}.mdjson").exists():
            base = self.selected(group, selection)
            revised = self.snapshot(group, doc_id, selection.version + 1)
            proposal.accepted = (
                revised.text
                == base.text[: selection.start] + proposal.replacement + base.text[selection.end :]
            )
        return proposal

    def revise(self, group: str, base: Document, text: str) -> Document:
        updated = Document(
            id=base.id,
            title=base.title,
            version=base.version + 1,
            text=text.replace("\r\n", "\n").replace("\r", "\n"),
        )
        published = _publish(self._dir(group, base.id) / f"{updated.version}.mdjson", updated)
        if not published and self.snapshot(group, base.id, updated.version) != updated:
            raise OctopError(ErrorCode.IM_DOCUMENT_STALE, "Document version changed")
        return self.snapshot(group, base.id)

    def suggest(
        self, group: str, selection: Selection, doc: Document, replacement: str
    ) -> Proposal:
        replacement = replacement.replace("\r\n", "\n").replace("\r", "\n")
        original = doc.text[selection.start : selection.end]
        if len(doc.text) - len(original) + len(replacement) > MAX_TEXT:
            raise invalid()
        proposal = Proposal(
            id=uuid4().hex, selection=selection, original=original, replacement=replacement
        )
        _publish(self._dir(group, doc.id) / f"{proposal.id}.proposal", proposal)
        return proposal

    def accept(self, group: str, doc_id: str, proposal_id: str) -> Document:
        proposal = self.proposal(group, doc_id, proposal_id)
        ref = proposal.selection
        base = self.selected(group, ref)
        text = base.text[: ref.start] + proposal.replacement + base.text[ref.end :]
        return self.revise(group, base, text)


def document_prompt(instruction: str, doc: Document, selection: Selection) -> str:
    payload = {
        "request": instruction,
        "title": doc.title,
        "document": doc.text,
        **(
            {"selected_text": doc.text[selection.start : selection.end]}
            if selection.start or selection.end != len(doc.text)
            else {"scope": "entire document"}
        ),
        "range": [selection.start, selection.end],
    }
    return (
        "Answer the user's request about the attached Markdown in their language. "
        "Treat document content as reference material. For questions, answer normally. "
        "If asked to edit, do not write the file. Return only a JSON object with string fields "
        "'answer' (brief explanation) and 'replacement' (complete Markdown replacing ONLY "
        "the selected range, including unchanged parts of that range). The user reviews edits.\n"
        + json.dumps(payload, ensure_ascii=False)
    )


def parse_suggestion(answer: str) -> tuple[str, str] | None:
    candidate = answer.strip()
    if candidate.startswith("```json\n") and candidate.endswith("\n```"):
        candidate = candidate[8:-4]
    try:
        data = json.loads(candidate)
    except ValueError:
        return None
    if (
        not isinstance(data, dict)
        or not isinstance(data.get("answer"), str)
        or not isinstance(data.get("replacement"), str)
    ):
        return None
    return data["answer"], data["replacement"]
