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
}

export interface ImBotNode {
  node_id: string;
  name: string;
  online: boolean;
  im_user_id: string;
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

export interface CollaborationTask {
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

export interface ImCollaborationDispatch {
  message_id?: string;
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

export type ImDiscussionKind = "chat" | "codex" | "codex_collaboration";

/** A group chat bound to one conversation (expert chat thread or Codex session). */
export interface ImDiscussion {
  discussion_id: string;
  kind: ImDiscussionKind;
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

export const imApi = {
  groupArtifact: (groupId: string, id: string, signal?: AbortSignal) =>
    requestBlob(
      `/im/groups/${encodeURIComponent(groupId)}/artifacts/${encodeURIComponent(
        id,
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
  dispatchCollaboration: (id: string, body: ImCollaborationDispatch) =>
    request<{ accepted: boolean }>(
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
};
