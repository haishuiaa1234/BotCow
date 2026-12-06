import { request, requestBlob } from "../request";

/** OpenIM web SDK login issued by Octop. */
export interface ImSession {
  user_id: string;
  token: string;
  platform_id: number;
  api_addr: string;
  ws_addr: string;
}

/** A workspace user you can message. */
export interface ImContact {
  user_id: number;
  im_user_id: string;
  username: string;
  display_name: string;
  wecom_bound?: boolean;
}

/** Experts, teams and Codex machines added to a group alongside people. */
export interface ImBotPicks {
  /** Experts and teams available for the target conversation. */
  agent_ids?: string[];
  /** Codex machines you operate. */
  node_ids?: string[];
}

export interface ImBotAgent {
  agent_id: string;
  name: string;
  kind?: "expert" | "team";
  im_user_id: string;
  responsible_user_id?: number | null;
  responsible_name?: string | null;
  mine?: boolean;
}

export interface ImBotNode {
  node_id: string;
  name: string;
  online: boolean;
  im_user_id: string;
  responsible_name?: string | null;
}

export interface ImBotCandidates {
  agents: ImBotAgent[];
  codex: ImBotNode[];
}

export interface ImAskBody {
  bot_user_id: string;
  text: string;
  /** Recent group messages as "name: text", oldest first. */
  context: string[];
}

export type CollaborationTaskStatus =
  | "queued"
  | "running"
  | "tool"
  | "command"
  | "editing"
  | "writing"
  | "needs_input"
  | "completed"
  | "failed"
  | "interrupted";

export interface TaskBranch {
  group_id?: string | null;
  total: number;
  completed: number;
  status?: CollaborationTaskStatus | null;
  result: string;
}

export interface CollaborationTask {
  asker_name?: string | null;
  completed_at?: number | null;
  source_answer_id?: string | null;
  branch?: TaskBranch | null;
  task_id: string;
  recipient: string;
  instruction: string;
  status: CollaborationTaskStatus;
  result: string;
  steps_done: number;
  steps_total: number;
  execution?: { team: string; node: string; thread: string } | null;
  created_at: number;
}

export interface GroupMarkdown {
  id: string;
  title: string;
  version: number;
  text: string;
}
export interface MarkdownSelection {
  id: string;
  version: number;
  start: number;
  end: number;
  cwd?: string;
}
export interface MarkdownReference {
  group: string;
  doc: GroupMarkdown;
  range: MarkdownSelection;
}
export interface MarkdownProposal {
  accepted: boolean;
  id: string;
  selection: MarkdownSelection;
  original: string;
  replacement: string;
}
function documents(group: string) {
  return `/im/groups/${encodeURIComponent(group)}/documents`;
}

export type AnswerOrigin = "thread" | "group";
export interface AnswerQuote {
  parent_task_id?: string;
  origin: AnswerOrigin;
  answer_id: string;
  quote: string;
}
export interface AnswerReply {
  discussion_id?: string;
  bot_user_id?: string | null;
  parent_task_id?: string | null;
  branch?: TaskBranch | null;
  task_id: string;
  answer_id: string;
  recipient: string;
  instruction: string;
  quote: string;
  status: CollaborationTaskStatus;
  result: string;
}
export interface ImCollaborationDispatch {
  answer_quote?: AnswerQuote;
  message_id?: string;
  selection?: MarkdownSelection;
  text: string;
  user_ids: number[];
  bot_user_ids: string[];
  context: string[];
  include_source_context: boolean;
  summarize_source_context?: boolean;
}

export interface ImGroupBody extends ImBotPicks {
  member_user_ids: number[];
  name?: string;
  /** Requirement being discussed (ad-hoc groups). */
  topic?: string;
  description?: string;
}

export interface ImGroup {
  group_id: string;
  conversation_id: string;
  name: string;
  member_count: number;
}

export type ImDiscussionKind =
  | "chat"
  | "chat_collaboration"
  | "direct_collaboration"
  | "codex"
  | "codex_collaboration";

/** A group chat bound to one conversation (expert chat thread or Codex session). */
export interface ImDiscussion {
  discussion_id: string;
  kind: ImDiscussionKind | "task_collaboration";
  shared_context?: string;
  agent_id: string | null;
  node_id: string | null;
  thread_id: string;
  group_id: string;
  conversation_id: string;
  title: string;
  owner_user_id: number;
  is_owner: boolean;
  continuing_agent_ids?: string[];
}

export interface ImDiscussionBody extends ImBotPicks {
  kind: ImDiscussionKind;
  thread_id: string;
  agent_id?: string;
  node_id?: string;
  title?: string;
  member_user_ids: number[];
}

/** One content block of an expert chat message (as in thread history). */
export interface TranscriptBlock {
  type: string;
  text?: string;
  thinking?: string;
  name?: string;
}

export interface TranscriptMessage {
  role: string;
  content: string | TranscriptBlock[];
  /** Epoch milliseconds, when known. */
  timestamp?: number;
}

/** The discussed conversation, read-only. */
export interface ImTranscript {
  kind: ImDiscussionKind;
  title: string;
  /** Chat history is still being prepared; retry shortly. */
  loading: boolean;
  messages: TranscriptMessage[];
  has_more: boolean;
  /** Codex session: `{ thread, turns }`. */
  snapshot: { turns?: unknown[] } | null;
}

export interface ExpertTurn {
  asker_user_id?: number;
  asker_name?: string | null;
  created_at?: number | null;
  completed_at?: number | null;
  question_id: string;
  anchor: string;
  agent_id: string;
  name: string;
  position: number;
  turn_index: number;
  question: string;
  answer: string;
  status: "running" | "completed" | "failed" | "needs_input" | "interrupted";
  /** Who sent this follow-up, when not the asker (the recipient's responsible person). */
  author_name?: string | null;
}

export interface ExpertQuestionBody {
  question_id: string;
  question: string;
  agent_ids: string[];
  anchor?: string;
  include_source?: boolean;
  summarize?: boolean;
  turn_index?: number;
}

const expertPath = (node: string, thread: string) =>
  `/codex/nodes/${encodeURIComponent(node)}/threads/${encodeURIComponent(
    thread,
  )}/expert-questions`;

const chatExpertPath = (agentId: string, thread: string) =>
  `/agents/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(
    thread,
  )}/expert-questions`;

export const imApi = {
  expertTurns: (node: string, thread: string) =>
    request<ExpertTurn[]>(expertPath(node, thread)),
  askExperts: (node: string, thread: string, body: ExpertQuestionBody) =>
    request<{ accepted: boolean }>(expertPath(node, thread), {
      method: "POST",
      body: JSON.stringify(body),
    }),
  chatExpertTurns: (agentId: string, thread: string) =>
    request<ExpertTurn[]>(chatExpertPath(agentId, thread)),
  askChatExperts: (agentId: string, thread: string, body: ExpertQuestionBody) =>
    request<{ accepted: boolean }>(chatExpertPath(agentId, thread), {
      method: "POST",
      body: JSON.stringify(body),
    }),
  openDocument: (group: string, source: string, title: string, text: string) =>
    request<GroupMarkdown>(documents(group), {
      method: "POST",
      body: JSON.stringify({ source, title, text }),
    }),
  document: (group: string, id: string) =>
    request<GroupMarkdown>(`${documents(group)}/${encodeURIComponent(id)}`),
  saveDocument: (group: string, doc: GroupMarkdown, text: string) =>
    request<GroupMarkdown>(
      `${documents(group)}/${encodeURIComponent(doc.id)}`,
      { method: "PUT", body: JSON.stringify({ version: doc.version, text }) },
    ),
  proposal: (group: string, doc: string, id: string) =>
    request<MarkdownProposal>(
      `${documents(group)}/${encodeURIComponent(
        doc,
      )}/proposals/${encodeURIComponent(id)}`,
    ),
  acceptProposal: (group: string, doc: string, id: string) =>
    request<GroupMarkdown>(
      `${documents(group)}/${encodeURIComponent(
        doc,
      )}/proposals/${encodeURIComponent(id)}/accept`,
      { method: "POST" },
    ),
  directories: (node: string) =>
    request<string[]>(`/im/codex/${encodeURIComponent(node)}/directories`),
  groupArtifact: (groupId: string, id: string, signal?: AbortSignal) =>
    requestBlob(
      `/im/groups/${encodeURIComponent(groupId)}/artifacts/${encodeURIComponent(
        id,
      )}`,
      { signal },
    ),
  branchTask: (
    id: string,
    task: string,
    body: ImBotPicks & {
      title: string;
      shared_context: string;
      member_user_ids: number[];
    },
  ) =>
    request<{ group_id: string }>(
      `/im/discussions/${encodeURIComponent(id)}/tasks/${encodeURIComponent(
        task,
      )}/branch`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  taskAnswer: (room: string, task: string, signal?: AbortSignal) =>
    request<CollaborationTask>(
      `/im/discussions/${encodeURIComponent(room)}/tasks/${encodeURIComponent(
        task,
      )}`,
      { signal },
    ),
  collaborationTasks: (
    id: string,
    limit: number,
    offset: number,
    signal?: AbortSignal,
  ) =>
    request<{ total: number; completed: number; tasks: CollaborationTask[] }>(
      `/im/discussions/${encodeURIComponent(
        id,
      )}/tasks?limit=${limit}&offset=${offset}`,
      { signal },
    ),
  directReplies: (peerId: string, answerIds: string[], signal: AbortSignal) =>
    request<AnswerReply[]>(
      `/im/contacts/${encodeURIComponent(peerId)}/answer-replies`,
      {
        method: "POST",
        body: JSON.stringify({ origin: "thread", answer_ids: answerIds }),
        signal,
      },
    ),
  answerReplies: (
    id: string,
    origin: AnswerOrigin,
    answerIds: string[],
    signal?: AbortSignal,
  ) =>
    request<AnswerReply[]>(
      `/im/discussions/${encodeURIComponent(id)}/answer-replies`,
      {
        method: "POST",
        body: JSON.stringify({ origin, answer_ids: answerIds }),
        signal,
      },
    ),
  dispatchCollaboration: (id: string, body: ImCollaborationDispatch) =>
    request<{ accepted: boolean; task_id?: string }>(
      `/im/discussions/${encodeURIComponent(id)}/dispatch`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    ),
  findDiscussion: (kind: ImDiscussionKind, threadId: string) =>
    request<ImDiscussion | null>(
      `/im/discussions/lookup?kind=${kind}&thread_id=${encodeURIComponent(
        threadId,
      )}`,
    ),
  discussionByGroup: (groupId: string) =>
    request<ImDiscussion | null>(
      `/im/discussions/by-group/${encodeURIComponent(groupId)}`,
    ),
  startDiscussion: (body: ImDiscussionBody) =>
    request<ImDiscussion>("/im/discussions", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  transcript: (discussionId: string, offset = 0) =>
    request<ImTranscript>(
      `/im/discussions/${encodeURIComponent(
        discussionId,
      )}/transcript?offset=${offset}`,
    ),

  status: () => request<{ enabled: boolean }>("/im/status"),
  session: () => request<ImSession>("/im/session", { method: "POST" }),
  contacts: () => request<ImContact[]>("/im/contacts"),
  ensureUsers: (userIds: number[]) =>
    request<{ im_user_ids: string[] }>("/im/users/ensure", {
      method: "POST",
      body: JSON.stringify({ user_ids: userIds }),
    }),
  createGroup: (body: ImGroupBody) =>
    request<ImGroup>("/im/groups", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  bots: (collaboration = false) =>
    request<ImBotCandidates>(
      collaboration ? "/im/bots?collaboration=true" : "/im/bots",
    ),
  /** Have an @-mentioned expert or Codex machine answer in the group. */
  ask: (groupId: string, body: ImAskBody) =>
    request<{ accepted: boolean }>(
      `/im/groups/${encodeURIComponent(groupId)}/ask`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  notifyWecomMentions: (body: {
    mentioned_im_user_ids: string[];
    target_kind: "group" | "direct";
    target_id: string;
    target_label?: string;
    message_text?: string;
    bot_im_user_ids?: string[];
    agent_id?: string | null;
    node_id?: string | null;
  }) =>
    request<{
      notified: { im_user_id: string; user_id: number; wecom_userid: string }[];
      skipped: { im_user_id: string; reason: string; detail?: string }[];
    }>("/im/mentions/notify-wecom", {
      method: "POST",
      body: JSON.stringify(body),
    }),
};
