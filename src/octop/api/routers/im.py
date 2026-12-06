"""Workspace instant messaging (OpenIM).

Octop issues OpenIM logins and creates groups; the dashboard sends and receives
messages with the OpenIM web SDK directly.
"""

from __future__ import annotations

import asyncio
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, StringConstraints

from octop.api.deps import current_user, get_server, require_permission
from octop.api.routers.chat.serialize import _load_projected_thread_messages
from octop.infra.codex_hub.expert_questions import ExpertQuestions
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.openim.artifacts import GroupArtifacts
from octop.infra.openim.bots import GroupBotService, collaboration_task_id
from octop.infra.openim.discussions import DiscussionService
from octop.infra.openim.documents import MAX_TEXT, Document, Proposal, Selection
from octop.infra.openim.task_progress import AnswerQuote
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission
from octop.infra.utils.locale import resolve_request_locale

router = APIRouter()


class StatusOut(BaseModel):
    enabled: bool = Field(description="False until an OpenIM server is configured")


class SessionOut(BaseModel):
    user_id: str = Field(description="The caller's OpenIM user id")
    token: str = Field(description="OpenIM user token for the web SDK")
    platform_id: int = Field(description="OpenIM platform id (5 = Web)")
    api_addr: str = Field(description="OpenIM API address the browser uses")
    ws_addr: str = Field(description="OpenIM WebSocket address the browser uses")


class ContactOut(BaseModel):
    user_id: int
    im_user_id: str = Field(description="OpenIM user id of this workspace user")
    username: str
    display_name: str
    wecom_bound: bool = Field(
        default=False, description="Whether this user has a linked WeCom SSO identity"
    )


class EnsureUsersBody(BaseModel):
    user_ids: list[int] = Field(..., min_length=1, max_length=500)


class EnsureUsersOut(BaseModel):
    im_user_ids: list[str]


class RequirementRef(BaseModel):
    node_id: str = Field(..., min_length=1)
    thread_id: str = Field(..., min_length=1)


class GroupBody(BaseModel):
    member_user_ids: list[int] = Field(
        default_factory=list,
        max_length=500,
        description="Workspace user ids; the caller is added",
    )
    agent_ids: list[str] = Field(
        default_factory=list, max_length=50, description="Your own experts to add to the group"
    )
    node_ids: list[str] = Field(
        default_factory=list, max_length=50, description="Codex machines you operate to add"
    )
    name: str = Field(default="", max_length=120, description="Defaults to the topic")
    topic: str = Field(
        default="", max_length=200, description="Requirement being discussed (ad-hoc groups)"
    )
    description: str = Field(default="", max_length=10000)
    requirement: RequirementRef | None = Field(
        default=None, description="Codex thread whose requirement the group discusses"
    )


class GroupOut(BaseModel):
    group_id: str
    conversation_id: str = Field(description="OpenIM conversation id of the group")
    name: str
    member_count: int


@router.get(
    "/im/status",
    summary="Whether workspace messaging is available",
    response_model=StatusOut,
)
async def im_status(
    _user: User = Depends(current_user), server: Any = Depends(get_server)
) -> StatusOut:
    cfg = server.config.openim if server.config else None
    return StatusOut(enabled=bool(cfg and cfg.enabled))


@router.post(
    "/im/session",
    summary="Get an OpenIM web login",
    description="Registers the caller in OpenIM on first use and issues a user token "
    "plus the API / WebSocket addresses for the OpenIM web SDK.",
    response_model=SessionOut,
)
async def im_session(
    user: User = Depends(current_user), server: Any = Depends(get_server)
) -> SessionOut:
    return SessionOut(**await server.openim().session(user))


@router.get(
    "/im/contacts",
    summary="List people you can message",
    description="Active workspace users with their OpenIM ids.",
    response_model=list[ContactOut],
)
def im_contacts(
    _user: User = Depends(current_user), server: Any = Depends(get_server)
) -> list[ContactOut]:
    return [ContactOut(**c) for c in server.openim().contacts()]


@router.post(
    "/im/users/ensure",
    summary="Make sure users exist in OpenIM",
    description="Registers workspace users OpenIM has not seen yet, so a direct chat "
    "can reach someone who has never opened messaging.",
    response_model=EnsureUsersOut,
)
async def im_ensure_users(
    body: EnsureUsersBody,
    _user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> EnsureUsersOut:
    return EnsureUsersOut(im_user_ids=await server.openim().ensure_users(body.user_ids))


@router.post(
    "/im/groups",
    summary="Start a group chat",
    description="Creates an OpenIM group owned by the caller. With ``requirement`` the "
    "group is named after that Codex requirement and opens with its summary; with "
    "``topic`` it opens with the topic and description.",
    response_model=GroupOut,
)
async def im_create_group(
    body: GroupBody,
    request: Request,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> GroupOut:
    req = body.requirement
    bots_svc = _bots(server)
    bots = await bots_svc.resolve(user, body.agent_ids, body.node_ids)
    bot_ids = await bots_svc.register(bots)
    out = await server.openim().create_group(
        user,
        bot_im_ids=bot_ids,
        member_user_ids=body.member_user_ids,
        name=body.name,
        topic=body.topic,
        description=body.description,
        requirement=(req.node_id, req.thread_id) if req else None,
        locale=resolve_request_locale(request),
    )
    await bots_svc.bind(user, out["group_id"], bots)
    return GroupOut(**out)


# ── discussions: a group chat bound to one conversation ─────────────────────


class DiscussionBody(BaseModel):
    kind: Literal[
        "chat", "chat_collaboration", "codex", "codex_collaboration", "direct_collaboration"
    ] = Field(
        description="Expert chat discussion, Codex discussion, or Codex collaboration without transcript sharing"
    )
    thread_id: str = Field(..., min_length=1)
    agent_id: str | None = Field(default=None, description="Expert of a chat thread")
    node_id: str | None = Field(default=None, description="Machine of a Codex session")
    title: str = Field(default="", max_length=120, description="Defaults to the thread title")
    member_user_ids: list[int] = Field(default_factory=list, max_length=500)
    agent_ids: list[str] = Field(
        default_factory=list, max_length=50, description="Your own experts to add to the group"
    )
    node_ids: list[str] = Field(
        default_factory=list, max_length=50, description="Codex machines you operate to add"
    )


class DiscussionOut(BaseModel):
    shared_context: str = ""
    discussion_id: str
    kind: str
    agent_id: str | None
    node_id: str | None
    thread_id: str
    group_id: str
    conversation_id: str = Field(description="OpenIM conversation id of the group")
    title: str
    owner_user_id: int
    is_owner: bool
    continuing_agent_ids: list[str] = Field(
        default_factory=list,
        description="Selected experts already in a conversation with this sender; follow-ups need no history snapshot.",
    )


class TranscriptOut(BaseModel):
    kind: str
    title: str
    loading: bool = Field(
        default=False, description="Chat history is still being prepared; retry shortly"
    )
    messages: list[dict[str, Any]] = Field(
        default_factory=list, description="Chat thread messages, as in thread history"
    )
    has_more: bool = False
    snapshot: dict[str, Any] | None = Field(
        default=None, description="Codex session: {thread, turns}"
    )


def _discussions(server: Any) -> DiscussionService:
    return DiscussionService(
        server.openim(),
        server.services,
        server.app_runtime.gateway.thread_registry,
        server.codex_relay,
    )


@router.get(
    "/im/discussions/lookup",
    summary="Find a conversation's discussion",
    description="Null when the conversation has no discussion, or the caller is neither "
    "its owner nor a member.",
    response_model=DiscussionOut | None,
)
async def find_discussion(
    kind: Literal["chat", "chat_collaboration", "codex", "codex_collaboration"],
    thread_id: str,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> DiscussionOut | None:
    out = await _discussions(server).find(user, kind, thread_id)
    return DiscussionOut(**out) if out else None


@router.get(
    "/im/discussions/by-group/{group_id}",
    summary="The conversation a group chat discusses",
    description="Null for ordinary groups, or when the caller is not a member.",
    response_model=DiscussionOut | None,
)
async def discussion_by_group(
    group_id: str,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> DiscussionOut | None:
    out = await _discussions(server).by_group(user, group_id)
    return DiscussionOut(**out) if out else None


@router.post(
    "/im/discussions",
    summary="Pull colleagues into a conversation",
    description="First call creates a group bound to the conversation (owner of a chat "
    "thread, or an operator of the Codex machine); later calls by the owner or any "
    "member add people. An explicit mention grants session access when dispatched.",
    response_model=DiscussionOut,
)
async def start_discussion(
    body: DiscussionBody,
    request: Request,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> DiscussionOut:
    if body.kind in ("codex", "codex_collaboration"):
        for key in ("codex_hub", "codex_discussion"):
            if not user_has_permission(user, key):
                raise OctopError(
                    ErrorCode.FORBIDDEN, "permission required", details={"permission": key}
                )
    bots_svc = _bots(server)
    bots = await bots_svc.resolve(
        user,
        body.agent_ids,
        body.node_ids,
        collaboration=body.kind
        in ("codex_collaboration", "chat_collaboration", "direct_collaboration"),
    )
    out = await _discussions(server).start(
        user,
        bot_im_ids=await bots_svc.register(bots),
        kind=body.kind,
        thread_id=body.thread_id,
        agent_id=body.agent_id,
        node_id=body.node_id,
        title=body.title,
        member_user_ids=body.member_user_ids,
        locale=resolve_request_locale(request),
    )
    await bots_svc.bind(user, out["group_id"], bots)
    if body.kind == "codex_collaboration":
        out["continuing_agent_ids"] = await asyncio.to_thread(
            bots_svc.continuing_agents, out["discussion_id"], user.id, bots
        )
    return DiscussionOut(**out)


@router.get(
    "/im/discussions/{discussion_id}/transcript",
    summary="Read the discussed conversation",
    description="Read-only, for the discussion's owner and members. Chat threads page "
    "like thread history (oldest page last); Codex sessions are read live from the "
    "machine, which must be online.",
    response_model=TranscriptOut,
)
async def discussion_transcript(
    discussion_id: str,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> TranscriptOut:
    svc = _discussions(server)
    row = await svc.require_reader(user, discussion_id)
    if row.kind == "codex":
        await svc.require_source_access(user, row)
        snapshot = await svc.codex_transcript(row)
        return TranscriptOut(kind=row.kind, title=row.title, snapshot=snapshot)
    repo = server.services.thread_message_repo
    if await asyncio.to_thread(repo.projection_status, row.thread_id) != "ready":
        return TranscriptOut(kind=row.kind, title=row.title, loading=True)
    messages, has_more = await asyncio.to_thread(
        _load_projected_thread_messages,
        server,
        row.agent_id or "",
        row.thread_id,
        limit,
        user=user,
        offset=offset,
    )
    return TranscriptOut(kind=row.kind, title=row.title, messages=messages, has_more=has_more)


# ── experts and Codex machines in a group ───────────────────────────────────


def _bots(server: Any) -> GroupBotService:
    gateway = server.app_runtime.gateway
    bots = GroupBotService(
        server.openim(),
        server.services,
        agents=server.app_runtime.agent_registry,
        threads=gateway.thread_registry,
        relay=server.codex_relay,
        artifacts=_artifacts(server),
        processor=gateway.processor,
        bridge=server.app_runtime.bridge_manager,
    )
    gateway.processor.teams.set_result_listener(bots.publish_team_result)
    return bots


def _artifacts(server: Any) -> GroupArtifacts:
    return GroupArtifacts(server.openim(), server.paths.root / "im-artifacts")


@router.get(
    "/im/groups/{group_id}/artifacts/{file_id}",
    summary="Read a group bot's result file",
    description="Returns a copy of the result file to current group members.",
    response_class=FileResponse,
    responses={200: {"content": {"application/octet-stream": {}}}},
)
async def group_artifact(
    group_id: str,
    file_id: str,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> FileResponse:
    await _discussions(server).require_group_source_access(user, group_id)
    path = await _artifacts(server).read(user, group_id, file_id)
    return FileResponse(
        path,
        media_type="application/octet-stream",
        headers={
            "Cache-Control": "private, no-store",
            "Content-Disposition": "attachment",
            "X-Content-Type-Options": "nosniff",
        },
    )


class EditDocumentBody(BaseModel):
    version: int = Field(ge=1)
    text: str = Field(max_length=MAX_TEXT)


@router.put(
    "/im/groups/{group_id}/documents/{doc_id}",
    summary="Save a human edit to a version of the group document",
    response_model=Document,
)
async def edit_markdown(
    group_id: str,
    doc_id: str,
    body: EditDocumentBody,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> Document:
    docs = _artifacts(server).documents
    await docs.require_member(user, group_id)
    base = await asyncio.to_thread(docs.snapshot, group_id, doc_id, body.version)
    return await asyncio.to_thread(docs.revise, group_id, base, body.text)


class OpenDocumentBody(BaseModel):
    source: str = Field(
        min_length=1,
        max_length=256,
        description="Stable group message or Markdown attachment identifier",
    )
    title: str = Field(min_length=1, max_length=160)
    text: str = Field(max_length=MAX_TEXT)


@router.post(
    "/im/groups/{group_id}/documents",
    summary="Open a shared Markdown document",
    response_model=Document,
)
async def open_markdown(
    group_id: str,
    body: OpenDocumentBody,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> Document:
    return await _artifacts(server).open_document(
        user, group_id, body.source, body.title, body.text
    )


@router.get(
    "/im/groups/{group_id}/documents/{doc_id}",
    summary="Read the latest shared Markdown version",
    response_model=Document,
)
async def read_markdown(
    group_id: str,
    doc_id: str,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> Document:
    docs = _artifacts(server).documents
    await docs.require_member(user, group_id)
    return await asyncio.to_thread(docs.snapshot, group_id, doc_id)


@router.get(
    "/im/groups/{group_id}/documents/{doc_id}/proposals/{proposal_id}",
    summary="Review a proposed Markdown replacement",
    response_model=Proposal,
)
async def read_proposal(
    group_id: str,
    doc_id: str,
    proposal_id: str,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> Proposal:
    docs = _artifacts(server).documents
    await docs.require_member(user, group_id)
    return await asyncio.to_thread(docs.proposal, group_id, doc_id, proposal_id)


@router.post(
    "/im/groups/{group_id}/documents/{doc_id}/proposals/{proposal_id}/accept",
    summary="Apply a reviewed Markdown replacement",
    description="Requires current group membership. A conflicting version returns HTTP 409.",
    response_model=Document,
)
async def accept_proposal(
    group_id: str,
    doc_id: str,
    proposal_id: str,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> Document:
    docs = _artifacts(server).documents
    await docs.require_member(user, group_id)
    return await asyncio.to_thread(docs.accept, group_id, doc_id, proposal_id)


@router.get(
    "/im/codex/{node_id}/directories",
    summary="List project directories for Markdown collaboration",
    response_model=list[str],
)
async def codex_directories(
    node_id: str, user: User = Depends(current_user), server: Any = Depends(get_server)
) -> list[str]:
    return await _bots(server).project_directories(user, node_id)


class BotAgentOut(BaseModel):
    agent_id: str
    name: str
    kind: Literal["expert", "team"]
    im_user_id: str = Field(description="OpenIM user id the expert or team chats as")
    responsible_user_id: int | None = None
    responsible_name: str | None = None
    mine: bool = False


class BotNodeOut(BaseModel):
    node_id: str
    name: str
    online: bool
    im_user_id: str = Field(description="OpenIM user id the machine chats as")
    responsible_user_id: int | None = None
    responsible_name: str | None = None
    mine: bool = False


class BotCandidatesOut(BaseModel):
    agents: list[BotAgentOut]
    codex: list[BotNodeOut]


class GroupBotsBody(BaseModel):
    agent_ids: list[str] = Field(default_factory=list, max_length=50)
    node_ids: list[str] = Field(default_factory=list, max_length=50)


class AskBody(BaseModel):
    bot_user_id: str = Field(..., min_length=1, description="OpenIM user id of the @-mentioned bot")
    text: str = Field(..., min_length=1, max_length=10000, description="The message, as sent")
    context: list[str] = Field(
        default_factory=list,
        max_length=50,
        description="Recent group messages as 'name: text', oldest first",
    )


class AskOut(BaseModel):
    accepted: bool = True


class DispatchOut(AskOut):
    task_id: str | None = Field(
        default=None, description="Stable task identifier for an inline answer question"
    )


class CollaborationExecutionOut(BaseModel):
    team: str
    node: str
    thread: str


class TaskBranchBody(BaseModel):
    title: str = Field(min_length=1, max_length=64)
    shared_context: str = Field(
        default="",
        max_length=8000,
        description="Only this confirmed excerpt is carried into the new session.",
    )
    member_user_ids: list[int] = Field(default_factory=list, max_length=50)
    agent_ids: list[str] = Field(default_factory=list, max_length=50)
    node_ids: list[str] = Field(default_factory=list, max_length=50)


class TaskBranchOut(BaseModel):
    group_id: str


class TaskBranchProgress(BaseModel):
    group_id: str | None = None
    total: int = 0
    completed: int = 0
    status: str | None = None
    result: str = ""


@router.post(
    "/im/discussions/{discussion_id}/tasks/{task_id}/branch",
    summary="Continue a task in an independent group",
    description="Current group members choose the new audience and excerpt. Retrying opens the existing session if the caller is a member.",
    response_model=TaskBranchOut,
)
async def branch_task(
    discussion_id: str,
    task_id: str,
    body: TaskBranchBody,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> TaskBranchOut:
    group = await _bots(server).branch_task(
        user,
        discussion_id,
        task_id,
        title=body.title,
        context=body.shared_context,
        member_user_ids=body.member_user_ids,
        agent_ids=body.agent_ids,
        node_ids=body.node_ids,
    )
    return TaskBranchOut(group_id=group)


class CollaborationTaskOut(BaseModel):
    asker_name: str | None = Field(default=None, description="Display name of the requester.")
    completed_at: int | None = Field(
        default=None, description="Successful completion time in epoch seconds, when recorded."
    )
    source_answer_id: str | None = Field(
        default=None, description="Original thread answer for a selected-passage question."
    )
    branch: TaskBranchProgress | None = None
    task_id: str
    recipient: str
    instruction: str
    status: Literal[
        "queued",
        "running",
        "tool",
        "command",
        "editing",
        "writing",
        "needs_input",
        "completed",
        "failed",
        "interrupted",
    ]
    result: str
    created_at: int
    steps_done: int = 0
    steps_total: int = 0
    execution: CollaborationExecutionOut | None = Field(
        default=None,
        description="Link target for a persistent Codex session. Opening it requires access to the machine.",
    )


@router.get(
    "/im/discussions/{discussion_id}/tasks/{task_id}",
    summary="Read the answer to one collaboration task",
    description="Returns the saved answer and current progress for a member of the discussion.",
    response_model=CollaborationTaskOut,
)
async def collaboration_task_answer(
    discussion_id: str,
    task_id: str,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> CollaborationTaskOut:
    row = await _discussions(server).task_answer(user, discussion_id, task_id)
    return CollaborationTaskOut.model_validate(row)


class CollaborationTaskPage(BaseModel):
    total: int
    completed: int
    tasks: list[CollaborationTaskOut]


@router.get(
    "/im/discussions/{discussion_id}/tasks",
    summary="Get collaboration task progress",
    description="Current group members can inspect each mentioned executor's progress and delivered result.",
    response_model=CollaborationTaskPage,
)
async def collaboration_tasks(
    discussion_id: str,
    limit: int = Query(10, ge=0, le=50, description="Use zero for counts only."),
    offset: int = Query(0, ge=0),
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> CollaborationTaskPage:
    total, completed, rows = await _discussions(server).collaboration_tasks(
        user, discussion_id, limit, offset
    )
    return CollaborationTaskPage(
        total=total,
        completed=completed,
        tasks=[CollaborationTaskOut.model_validate(row) for row in rows],
    )


class AnswerQuery(BaseModel):
    origin: Literal["thread", "group"]
    answer_ids: list[str] = Field(min_length=1, max_length=100)


class AnswerReply(BaseModel):
    discussion_id: str
    branch: TaskBranchProgress | None = None
    bot_user_id: str | None = None
    parent_task_id: str | None = None
    task_id: str
    answer_id: str
    quote: str
    recipient: str
    instruction: str
    status: str
    result: str


@router.post(
    "/im/contacts/{peer_id}/answer-replies",
    summary="Read your follow-ups on a colleague's messages",
    description="Returns only excerpts shared by the caller with individual executors for this contact.",
    response_model=list[AnswerReply],
)
async def direct_replies(
    peer_id: int,
    body: AnswerQuery,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[AnswerReply]:
    rows = await _discussions(server).direct_replies(user, peer_id, body.answer_ids)
    return [AnswerReply.model_validate(row) for row in rows]


@router.post(
    "/im/discussions/{discussion_id}/answer-replies",
    summary="Read follow-ups attached to visible answers",
    description="Current group members can retrieve questions and replies for up to 100 answers in one conversation surface.",
    response_model=list[AnswerReply],
)
async def answer_replies(
    discussion_id: str,
    body: AnswerQuery,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[AnswerReply]:
    rows = await _discussions(server).answer_questions(
        user, discussion_id, body.origin, body.answer_ids
    )
    return [AnswerReply.model_validate(row) for row in rows]


class CollaborationDispatchBody(BaseModel):
    answer_quote: AnswerQuote | None = Field(
        default=None,
        description="Selected text and its source answer. Dispatch with one executor and a unique message_id.",
    )
    message_id: str | None = Field(
        default=None,
        max_length=256,
        description="Group message identifier. Retries reuse its existing executor assignments.",
    )
    selection: Selection | None = None
    text: str = Field(..., min_length=1, max_length=10000)
    user_ids: list[int] = Field(default_factory=list, max_length=50)
    bot_user_ids: list[str] = Field(default_factory=list, max_length=50)
    context: list[str] = Field(default_factory=list, max_length=50)
    include_source_context: bool = Field(
        default=False, description="Share recent source chat text only with the named recipients"
    )
    summarize_source_context: bool = Field(
        default=False, description="Summarize the shared source chat text before sending it"
    )


@router.post(
    "/im/discussions/{discussion_id}/dispatch",
    summary="Dispatch to named collaboration members",
    description="After the group message is sent, dispatch to named bots and optionally send "
    "recent source conversation text privately to the named people and bots. Oversized group "
    "history is compacted server-side while the recent message tail is retained.",
    response_model=DispatchOut,
    response_model_exclude_none=True,
    status_code=202,
)
async def dispatch_collaboration(
    discussion_id: str,
    body: CollaborationDispatchBody,
    request: Request,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> DispatchOut:
    for task in await _bots(server).dispatch_collaboration(
        user,
        discussion_id,
        text=body.text,
        user_ids=body.user_ids,
        bot_user_ids=body.bot_user_ids,
        context=body.context,
        include_source=body.include_source_context,
        summarize_source=body.summarize_source_context,
        message_id=body.message_id,
        selection=body.selection,
        answer_quote=body.answer_quote,
        locale=resolve_request_locale(request),
    ):
        _RUNNING.add(task)
        task.add_done_callback(_RUNNING.discard)
    if body.answer_quote and body.message_id:
        return DispatchOut(
            task_id=collaboration_task_id(
                discussion_id, user.id, body.bot_user_ids[0], body.message_id
            )
        )
    return DispatchOut()


@router.get(
    "/im/bots",
    summary="Experts, teams and Codex machines you can add to a group",
    description="For collaboration, includes every online Codex and visible experts.",
    response_model=BotCandidatesOut,
)
async def bot_candidates(
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
    collaboration: bool = Query(
        default=False, description="List the recipients available for collaboration"
    ),
) -> BotCandidatesOut:
    out = await _bots(server).candidates(user, collaboration=collaboration)
    return BotCandidatesOut.model_validate(out)


@router.post(
    "/im/groups/{group_id}/bots",
    summary="Add experts or Codex machines to a group",
    description="The caller must be in the group. An expert answers as its owner; a "
    "Codex machine runs for whoever @-mentions it, who needs operate access.",
    response_model=AskOut,
)
async def add_group_bots(
    group_id: str,
    body: GroupBotsBody,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> AskOut:
    svc = _bots(server)
    bots = await svc.resolve(user, body.agent_ids, body.node_ids)
    await svc.add(user, group_id, bots)
    return AskOut()


@router.post(
    "/im/groups/{group_id}/ask",
    summary="Have an @-mentioned expert or Codex machine answer",
    description="Called by the dashboard after sending a message that @-mentions a bot. "
    "Returns at once; the bot runs the request and posts its answer to the group.",
    response_model=AskOut,
    status_code=202,
)
async def ask_group_bot(
    group_id: str,
    body: AskBody,
    request: Request,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> AskOut:
    task = await _bots(server).ask(
        user,
        group_id,
        body.bot_user_id,
        text=body.text,
        context=body.context,
        locale=resolve_request_locale(request),
    )
    _RUNNING.add(task)
    task.add_done_callback(_RUNNING.discard)
    return AskOut()


# Keep background answers referenced until they finish.
_RUNNING: set[asyncio.Task[None]] = set()


class ExpertTurnOut(BaseModel):
    asker_user_id: int = Field(
        validation_alias="user_id", description="Account that started this question."
    )
    asker_name: str | None = Field(
        default=None, description="Display name of the account that started this question."
    )
    created_at: int | None = Field(
        default=None, description="Question time in epoch seconds, when recorded."
    )
    completed_at: int | None = Field(
        default=None, description="Successful completion time in epoch seconds, when recorded."
    )
    question_id: str
    anchor: str
    agent_id: str = Field(description="Stable recipient key to use when following up on this card.")
    name: str
    position: int
    turn_index: int
    question: str
    status: str
    answer: str
    author_name: str | None = Field(
        default=None,
        description="Set when someone other than the asker (the recipient's responsible person) sent this follow-up.",
    )


class ExpertQuestionBody(BaseModel):
    question_id: UUID = Field(description="Stable id shared by the cards for one question.")
    anchor: str = Field(default="", max_length=512, description="Preceding native transcript item.")
    agent_ids: list[Annotated[str, StringConstraints(min_length=1, max_length=512)]] = Field(
        min_length=1,
        max_length=50,
        description="Ordered recipients: expert IDs or Codex machine im_user_id values from the bot candidates. For a follow-up, use the card's agent_id.",
    )
    turn_index: int = Field(
        default=0, ge=0, description="For a follow-up, the next index on one expert card."
    )
    question: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=10000)
    ]
    include_source: bool = False
    summarize: bool = False


_expert_path = "/codex/nodes/{node_id}/threads/{thread_id}/expert-questions"
_expert_permissions = [
    Depends(require_permission("codex_hub")),
    Depends(require_permission("codex_discussion")),
]


@router.get(
    _expert_path,
    summary="Read inline expert and Codex answers in an accessible chat",
    response_model=list[ExpertTurnOut],
)
async def expert_questions(
    node_id: str,
    thread_id: str,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[ExpertTurnOut]:
    svc = ExpertQuestions(server.services)
    return [ExpertTurnOut(**row) for row in await svc.visible_history(user, node_id, thread_id)]


@router.post(
    _expert_path,
    summary="Ask experts and Codex machines privately in a workbench chat",
    description="Dispatches one turn per recipient. Read the cards from this chat's history. Reuse the question id and turn index when retrying.",
    status_code=202,
    response_model=AskOut,
    dependencies=_expert_permissions,
)
async def ask_experts(
    node_id: str,
    thread_id: str,
    body: ExpertQuestionBody,
    request: Request,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> AskOut:
    svc = ExpertQuestions(server.services)
    scope = await svc.scope(user, node_id, thread_id)
    await svc.ask(
        scope,
        user,
        _bots(server),
        _discussions(server),
        question_id=str(body.question_id),
        anchor=body.anchor,
        agent_ids=body.agent_ids,
        turn_index=body.turn_index,
        question=body.question,
        include_source=body.include_source,
        summarize=body.summarize,
        locale=resolve_request_locale(request),
    )
    return AskOut()


_chat_expert_path = "/agents/{agent_id}/threads/{thread_id}/expert-questions"


@router.get(
    _chat_expert_path,
    summary="Read inline expert and Bot answers in an expert or team chat thread",
    response_model=list[ExpertTurnOut],
)
async def chat_expert_questions(
    agent_id: str,
    thread_id: str,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> list[ExpertTurnOut]:
    svc = ExpertQuestions(server.services, source_kind="chat")
    return [ExpertTurnOut(**row) for row in await svc.visible_history(user, agent_id, thread_id)]


@router.post(
    _chat_expert_path,
    summary="Ask experts and Bots privately in an expert or team chat thread",
    description="Dispatches one turn per recipient. Read the cards from this thread's history. Reuse the question id and turn index when retrying.",
    status_code=202,
    response_model=AskOut,
)
async def ask_chat_experts(
    agent_id: str,
    thread_id: str,
    body: ExpertQuestionBody,
    request: Request,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> AskOut:
    svc = ExpertQuestions(server.services, source_kind="chat")
    scope = await svc.scope(user, agent_id, thread_id)
    await svc.ask(
        scope,
        user,
        _bots(server),
        _discussions(server),
        question_id=str(body.question_id),
        anchor=body.anchor,
        agent_ids=body.agent_ids,
        turn_index=body.turn_index,
        question=body.question,
        include_source=body.include_source,
        summarize=body.summarize,
        locale=resolve_request_locale(request),
    )
    return AskOut()


class NotifyWecomMentionsBody(BaseModel):
    mentioned_im_user_ids: list[str] = Field(..., min_length=1, max_length=50)
    target_kind: Literal["group", "direct"]
    target_id: str = Field(..., min_length=1, max_length=200)
    target_label: str = Field(default="", max_length=200)
    message_text: str = Field(default="", max_length=10000)
    bot_im_user_ids: list[str] = Field(default_factory=list, max_length=50)
    agent_id: str | None = Field(default=None, max_length=120)
    node_id: str | None = Field(default=None, max_length=120)


class NotifyWecomMentionsOut(BaseModel):
    notified: list[dict[str, Any]]
    skipped: list[dict[str, str]]


@router.post(
    "/im/mentions/notify-wecom",
    summary="Push Workspace @mentions to linked WeCom accounts for two-way reply",
    response_model=NotifyWecomMentionsOut,
)
async def notify_wecom_mentions(
    body: NotifyWecomMentionsBody,
    user: User = Depends(current_user),
    server: Any = Depends(get_server),
) -> NotifyWecomMentionsOut:
    if server.app_runtime is None:
        raise OctopError(ErrorCode.IM_NOT_CONFIGURED, "Gateway is not running")
    res = await server.wecom_bridge.notify_mentions(
        gateway=server.app_runtime.gateway,
        user_repo=server.services.user_repo,
        sender=user,
        mentioned_im_user_ids=body.mentioned_im_user_ids,
        target_kind=body.target_kind,
        target_id=body.target_id,
        target_label=body.target_label,
        message_text=body.message_text,
        bot_im_user_ids=body.bot_im_user_ids,
        agent_id=body.agent_id,
        node_id=body.node_id,
    )
    return NotifyWecomMentionsOut(**res)
