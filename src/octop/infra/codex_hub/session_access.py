"""Session visibility for registered Bot machines."""

from typing import Any, Literal

from octop.infra.db.repos.codex_hub import CodexNodeRow
from octop.infra.db.repos.session_shares import SessionShareRow
from octop.infra.db.services import RepoBundle, SharedServices
from octop.infra.session_sharing import AccessLevel, SessionRef, SessionSharingService, ShareSubject

BotMachineKind = Literal["claude", "codex", "antigravity"]


def machine_kind(node: CodexNodeRow) -> BotMachineKind:
    if node.platform == "claude":
        return "claude"
    if node.platform == "antigravity":
        return "antigravity"
    return "codex"


def is_rpc_bot(node: CodexNodeRow) -> bool:
    """True for Bot machines speaking the Codex Hub JSON-RPC protocol."""
    return machine_kind(node) in {"codex", "claude", "antigravity"}


def machine_scope(node: CodexNodeRow) -> SessionRef:
    # A blank thread ID represents the whole machine and is never a real thread.
    return SessionRef(machine_kind(node), "", node.node_id)


def granted_permission(row: SessionShareRow) -> Literal["read", "chat"]:
    # Older Bot mentions stored read access alongside the notification question.
    if row.permission == "chat" or (
        row.session_kind in {"codex", "claude", "antigravity"}
        and row.session_id
        and row.question is not None
    ):
        return "chat"
    return "read"


def share_mentioned(
    services: SharedServices,
    node: CodexNodeRow,
    thread_id: str,
    user_id: int,
    subjects: list[ShareSubject],
    *,
    question: str,
) -> None:
    if not BotSessionAccess(services, node, user_id).all_sessions:
        return
    sharing = SessionSharingService(services.session_share_repo)
    ref = SessionRef(machine_kind(node), thread_id, node.node_id)
    recipients = dict.fromkeys(subjects)
    for subject in subjects:
        if subject.type != "codex_node":
            continue
        responsible = services.repos.responsible_repo.get("codex", subject.id)
        if responsible is not None:
            target = services.codex_hub_repo.get_node(subject.id)
            # A machine grant already covers its owner. A delegate needs their own grant.
            if target is not None and responsible != target.owner_user_id:
                recipients[ShareSubject("user", str(responsible))] = None
    for subject in recipients:
        if subject.type == "user" and subject.id in {str(user_id), str(node.owner_user_id)}:
            continue
        existing = sharing.access(ref, user_id=user_id, subject=subject)
        if existing.can_chat and existing.share is not None:
            if existing.share.question != question:
                sharing.repo.update_question(existing.share, question)
        else:
            sharing.repo.upsert_share(
                session_kind=ref.kind,
                resource_id=ref.resource_id,
                session_id=ref.session_id,
                owner_user_id=node.owner_user_id,
                subject_type=subject.type,
                subject_id=subject.id,
                permission="chat",
                requested_by=user_id,
                status="active",
                reviewed_by=user_id,
                question=question,
            )


class BotSessionAccess:
    def __init__(
        self, services: SharedServices | RepoBundle, node: CodexNodeRow, user_id: int
    ) -> None:
        self.owner = user_id == node.owner_user_id
        self.grants: dict[str, list[SessionShareRow]] = {}
        if not self.owner:
            for row in services.session_share_repo.list_node_shares_for_user(user_id, node.node_id):
                if row.owner_user_id == node.owner_user_id and row.session_kind == machine_kind(
                    node
                ):
                    self.grants.setdefault(row.session_id, []).append(row)

    @property
    def all_sessions(self) -> bool:
        return self.owner or any(
            row.status == "active" and row.permission == "chat" for row in self.grants.get("", ())
        )

    def level(self, thread_id: str) -> AccessLevel:
        if self.owner:
            return "owner"
        if self.all_sessions:
            return "chat"
        rows = self.grants.get(thread_id, ())
        if any(row.status == "active" and granted_permission(row) == "chat" for row in rows):
            return "chat"
        if any(row.status == "active" for row in rows):
            return "read"
        if any(row.status == "revoked" for row in rows):
            return "revoked"
        return "none"

    def can_read(self, thread_id: str) -> bool:
        return self.level(thread_id) in {"owner", "chat", "read"}

    def can_chat(self, thread_id: str) -> bool:
        return self.level(thread_id) in {"owner", "chat"}

    @property
    def thread_ids(self) -> set[str]:
        return {key for key in self.grants if key and self.can_read(key)}


def shared_projects(threads: list[dict[str, Any]]) -> dict[str, Any]:
    projects: dict[str, dict[str, Any]] = {}
    for thread in threads:
        cwd = thread.get("cwd")
        if isinstance(cwd, str) and cwd:
            projects.setdefault(
                cwd,
                {
                    "id": cwd,
                    "name": cwd.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1] or cwd,
                    "roots": [cwd],
                    "recencyAt": None,
                },
            )
    return {"data": list(projects.values()), "nextCursor": None}


def shared_threads(threads: list[dict[str, Any]], params: dict[str, Any]) -> dict[str, Any]:
    cwd = params.get("cwd")
    search = str(params.get("searchTerm") or "").casefold()
    visible = [
        thread
        for thread in threads
        if (cwd is None or thread.get("cwd") == cwd)
        and (
            not search
            or search in f"{thread.get('name') or ''} {thread.get('preview') or ''}".casefold()
        )
    ]
    visible.sort(key=lambda thread: (thread.get("updatedAt") or 0, thread["id"]), reverse=True)
    return {"data": visible, "nextCursor": None}
