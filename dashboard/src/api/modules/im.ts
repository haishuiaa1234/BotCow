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

export const imApi = {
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
