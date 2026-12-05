import { request } from "../request";

export type ShareSubjectType =
  | "user"
  | "agent"
  | "codex_node"
  | "claude_node"
  | "antigravity_node";
export type SessionKind = "agent" | "codex" | "claude" | "antigravity";
export type SharePermission = "read" | "chat";
export type ShareStatus = "active" | "revoked" | "pending";

export interface ShareSubject {
  type: ShareSubjectType;
  id: string;
  label: string;
  username?: string | null;
  responsible_name?: string | null;
  online?: boolean | null;
}

export interface SessionShare {
  share_id: string;
  session_kind: SessionKind;
  session_id: string;
  subject: ShareSubject;
  permission: SharePermission;
  status: ShareStatus;
  owner?: boolean;
  created_at?: number;
  updated_at?: number;
}

export interface ShareRequest {
  request_id: string;
  session_kind: SessionKind;
  session_id: string;
  resource_id?: string;
  requester_user_id?: number;
  requester?: ShareSubject;
  subject: ShareSubject;
  requested_permission: SharePermission;
  status: "pending" | "approved" | "rejected" | "revoked";
  reason?: string | null;
  created_at?: number;
  updated_at?: number;
}

export interface SessionSharingState {
  session_kind: SessionKind;
  session_id: string;
  permission: "owner" | SharePermission | null;
  status: "private" | "active" | "revoked";
  can_request_again: boolean;
  request_pending?: boolean;
  shares: SessionShare[];
}

const encoded = (value: string) => encodeURIComponent(value);

export const sessionSharingApi = {
  incoming: () =>
    request<
      Array<{
        node_id: string;
        node_name: string;
        session_id: string;
        updated_at: number;
        revoked: boolean;
        question: string | null;
      }>
    >("/session-share/incoming"),
  machineGrants: (nodeId: string) =>
    request<SessionShare[]>(`/session-share/machine/${encoded(nodeId)}/grants`),
  grantMachine: (
    nodeId: string,
    subjects: Array<{ type: ShareSubjectType; id: string }>,
  ) =>
    request<SessionShare[]>(
      `/session-share/machine/${encoded(nodeId)}/grants`,
      {
        method: "POST",
        body: JSON.stringify({ subjects }),
      },
    ),
  requestMachine: (nodeId: string, reason?: string) =>
    request<ShareRequest>(
      `/session-share/machine/${encoded(nodeId)}/requests`,
      {
        method: "POST",
        body: JSON.stringify({ reason }),
      },
    ),
  subjects: (sessionKind: SessionKind, sessionId: string) =>
    request<ShareSubject[]>(
      `/session-share/subjects?session_kind=${encoded(
        sessionKind,
      )}&session_id=${encoded(sessionId)}`,
    ),
  state: (sessionKind: SessionKind, sessionId: string, resourceId?: string) =>
    request<SessionSharingState>(
      `/session-share/${encoded(sessionKind)}/${encoded(sessionId)}${
        resourceId ? `?resource_id=${encoded(resourceId)}` : ""
      }`,
    ),
  requests: (scope: "owner" | "mine" = "owner") =>
    request<ShareRequest[]>(`/session-share/requests?scope=${scope}`),
  grant: (
    sessionKind: SessionKind,
    sessionId: string,
    resourceId: string,
    body: {
      subjects: Array<{ type: ShareSubjectType; id: string }>;
      permission: SharePermission;
    },
  ) =>
    request<SessionSharingState>(
      `/session-share/${encoded(sessionKind)}/${encoded(
        sessionId,
      )}/grants?resource_id=${encoded(resourceId)}`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  createRequest: (body: {
    session_kind: SessionKind;
    session_id: string;
    resource_id: string;
    permission: SharePermission;
    reason?: string;
  }) =>
    request<ShareRequest>("/session-share/requests", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  approve: (requestId: string, permission: SharePermission) =>
    request<SessionShare>(
      `/session-share/requests/${encoded(requestId)}/approve`,
      {
        method: "POST",
        body: JSON.stringify({ permission }),
      },
    ),
  reject: (requestId: string) =>
    request<void>(`/session-share/requests/${encoded(requestId)}/reject`, {
      method: "POST",
    }),
  revoke: (shareId: string) =>
    request<void>(`/session-share/${encoded(shareId)}`, { method: "DELETE" }),
  close: (sessionKind: SessionKind, sessionId: string, resourceId: string) =>
    request<SessionSharingState>(
      `/session-share/${encoded(sessionKind)}/${encoded(
        sessionId,
      )}/close?resource_id=${encoded(resourceId)}`,
      { method: "POST" },
    ),
};
