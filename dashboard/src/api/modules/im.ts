import { request } from "../request";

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

export interface ImGroupBody {
  member_user_ids: number[];
  name?: string;
  /** Requirement being discussed (ad-hoc groups). */
  topic?: string;
  description?: string;
  /** Codex thread whose requirement the group discusses. */
  requirement?: { node_id: string; thread_id: string };
}

export interface ImGroup {
  group_id: string;
  conversation_id: string;
  name: string;
  member_count: number;
}

export type ImDiscussionKind = "chat" | "codex";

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
}

export interface ImDiscussionBody {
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
};
