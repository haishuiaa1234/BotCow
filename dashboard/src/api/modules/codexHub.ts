import { getApiUrl, getWsUrl } from "../config";
import { getAuthToken, request, requestBlob } from "../request";

export type CodexTeamRole = "owner" | "admin" | "member" | "viewer";
export type CodexNodeAccess = "operate" | "view" | "none";

export interface CodexTeam {
  team_id: string;
  name: string;
  description: string | null;
  owner_user_id: number;
  my_role: CodexTeamRole | null;
  created_at: number;
  updated_at: number;
}

export interface CodexMember {
  user_id: number;
  username: string;
  display_name: string | null;
  role: CodexTeamRole;
  created_at: number;
}

/** A user a team manager can add (`/member-candidates`). */
export interface CodexMemberCandidate {
  user_id: number;
  username: string;
  display_name: string | null;
  /** Holds the codex_hub module permission; otherwise cannot open the page. */
  has_access: boolean;
}

export interface CodexNode {
  can_resume_enrollment?: boolean;
  kind?: "codex" | "claude" | "antigravity";
  mine?: boolean;
  responsible_user_id?: number | null;
  responsible_name?: string | null;
  session_owner?: boolean;
  visible_thread_ids?: string[] | null;
  node_id: string;
  team_id: string;
  name: string;
  shared: boolean;
  owner_user_id: number;
  owner_username: string | null;
  hostname: string | null;
  platform: string | null;
  codex_version: string | null;
  last_seen_at: number | null;
  access: CodexNodeAccess;
  created_at: number;
  online: boolean;
  viewers: string[];
}

export interface CodexNodeToken {
  node: CodexNode;
  token: string;
}

export interface CodexEnrollment {
  enrollment_id: string;
  node_id: string;
  code: string;
  expires_at: number;
}

export type CodexEnrollmentState =
  | "pending"
  | "connecting"
  | "online"
  | "expired";

export type CodexRequirementStatus =
  | "submitted"
  | "accepted"
  | "developing"
  | "testing"
  | "done"
  | "rejected"
  | "withdrawn";

/** Requirement ticket submitted from a Codex thread (one per thread). */
export interface CodexRequirement {
  requirement_id: string;
  /** Ticket number on the requirement platform. */
  number: string;
  node_id: string;
  thread_id: string;
  title: string;
  content: string;
  files?: { fileId: string; fileName: string; role: string; size: number }[];
  status: CodexRequirementStatus;
  /** 0-100 */
  progress: number;
  /** Completion result once done. */
  result: string | null;
  events: {
    at: number;
    kind: string;
    by: string | null;
    hospital_project_id?: string | null;
    /** Platform scoring total (scorePassed / scoreRejected events). */
    score?: number | null;
    score_summary?: string | null;
    score_suggestions?: string[] | null;
    /** Attached file names (submitted event). */
    attachments?: string[] | null;
  }[];
  created_by: string | null;
  created_at: number;
  updated_at: number;
  platform_status?: string | null;
  owner?: string | null;
  developer?: string | null;
  can_accept?: boolean;
  handling_mode?: "agent" | "manual";
  handoff?: {
    target_node_id?: string;
    target_thread_id?: string;
    target_node_name?: string;
    cwd?: string | null;
    at?: number;
    documents?: string[];
  } | null;
  incoming_handoff?: boolean;
  handoff_request?: CodexRequirementHandoff | null;
  delivery?: {
    deliveryId?: string;
    invalidated?: boolean;
    acceptance?: {
      url?: string | null;
      packageUrl?: string | null;
      note?: string;
      package?: {
        fileId: string;
        fileName: string;
        size: number;
        downloadUrl?: string | null;
      } | null;
    } | null;
    decisions?: Record<string, { decision: string; note?: string }>;
  } | null;
}

export type CodexSubmittedRequirement = Pick<
  CodexRequirement,
  "requirement_id" | "number" | "node_id" | "thread_id" | "title" | "status"
> & { score_passed: boolean | null };

export interface CodexHospital {
  id: number;
  name: string;
  projectId: string | null;
}

export interface CodexResponsible {
  id: string;
  name: string;
  department: string;
}

export interface CodexAssignedRequirement {
  requirementNo: string;
  title: string;
  description: string;
  responsibleName: string;
  hospitalProjectId: string | null;
  status: string;
  progress: number;
  workspace?: {
    node_id: string;
    thread_id: string;
    node_name: string;
  } | null;
  handoff?: CodexRequirementHandoff | null;
}

export interface CodexRequirementHandoff {
  request_id: string;
  requirement_id: string;
  number: string;
  title: string;
  source_node_id: string;
  source_thread_id: string;
  requested_by: number;
  requested_by_name: string;
  target_node_id: string;
  target_node_name: string;
  target_user_id: number;
  status:
    | "pending"
    | "preparing"
    | "failed"
    | "accepted"
    | "rejected"
    | "cancelled";
  created_at: number;
  updated_at: number;
  cwd: string | null;
  repository_ready: boolean;
  target_thread_id: string | null;
  error:
    | "clone"
    | "prepare"
    | "interrupted"
    | "directory"
    | "download"
    | "create_chat"
    | "copy_documents"
    | "responsible"
    | "save"
    | null;
}

export interface CodexAssignedRequirementDetail
  extends CodexAssignedRequirement {
  acceptanceCriteria: string;
  files: { fileId: string; fileName: string; role: string; size: number }[];
  revision?: number;
  handlingMode?: "agent" | "manual";
  canSubmitManualAcceptance?: boolean;
  delivery?: CodexRequirement["delivery"] | null;
}

export interface ManualAcceptanceBody {
  expectedRevision: number;
  expectedDeliveryId: string | null;
  note: string;
  url: string | null;
  file: { name: string; content: string } | null;
}

/** Text fields sent to the requirement platform when submitting. */
export interface CodexRequirementText {
  hospital_project_id: string;
  title: string;
  description: string;
  acceptance_criteria: string;
}

/** An attachment: a file the conversation names (`path`) or an upload. */
export interface CodexRequirementFile {
  path?: string;
  name?: string;
  /** Uploaded bytes as base64, no `data:` prefix. */
  content?: string;
}

/** A screenshot the text cites as `![说明]({{image:<ref>}})`. */
export interface CodexRequirementImage extends CodexRequirementFile {
  ref: string;
}

export interface CodexRequirementSubmitBody extends CodexRequirementText {
  responsible_id?: string;
  /** Link to the conversation, appended to the description as 需求原文. */
  source_url?: string;
  images?: CodexRequirementImage[];
  document?: CodexRequirementFile | null;
  report_templates?: CodexRequirementFile[];
  positive_examples?: CodexRequirementFile[];
}

export interface CodexRequirementEdit extends CodexRequirementText {
  expected_revision: number;
  editable: boolean;
  platform_status?: string | null;
  existing_attachments: string[];
}

export interface CodexQualifiedExampleFile {
  fileId: string;
  fileName: string;
  role: string;
  size: number;
  image: boolean;
}

export interface CodexRequirementUpdateBody extends CodexRequirementSubmitBody {
  expected_revision: number;
}

export type CodexRequirementField = keyof CodexRequirementText;

export interface CodexDraftCandidate {
  value: string;
  /** `ai` for a model summary, otherwise where it was found in the conversation. */
  source: string;
}

export type CodexAttachmentSlot =
  | "document"
  | "reportTemplates"
  | "positiveExamples";

/** A file the conversation names, on the Codex machine. */
export interface CodexDraftFile {
  path: string;
  name: string;
}

/** Candidates per field (best first) and the files the conversation names. */
export type CodexRequirementDraft = Record<
  CodexRequirementField,
  CodexDraftCandidate[]
> & {
  files: CodexDraftFile[];
};

/** Fields the host model summarizes. */
export type CodexAiField = "title" | "description" | "acceptance_criteria";

/** AI candidates for one field (`/suggestions/{field}`). */
export interface CodexRequirementSuggestions {
  model_ref?: string;
  field: CodexAiField;
  candidates: string[];
  /** False when no host model is configured. */
  available: boolean;
  /** Why model calls failed (some or all); empty otherwise. */
  error: string;
}

export interface CodexRequirementSuggestionsBatch {
  title: CodexRequirementSuggestions;
  description: CodexRequirementSuggestions;
  acceptance_criteria: CodexRequirementSuggestions;
}

const requirementPath = (nodeId: string, threadId: string) =>
  `/codex/nodes/${nodeId}/threads/${encodeURIComponent(threadId)}/requirement`;
/** A session someone shared (`/codex/shares`); a server-side snapshot. */
export interface CodexShare {
  share_id: string;
  title: string;
  description: string | null;
  owner_user_id: number;
  owner_username: string | null;
  owner_display_name: string | null;
  /** Machine it was shared from; `node_name` is null once that machine is removed. */
  node_id: string;
  node_name: string | null;
  thread_id: string;
  cwd: string | null;
  model: string | null;
  turn_count: number;
  fork_count: number;
  mine: boolean;
  can_manage: boolean;
  created_at: number;
  /** When the snapshot was last taken or edited. */
  updated_at: number;
}

export interface CodexShareDetail extends CodexShare {
  snapshot: {
    thread?: Record<string, unknown>;
    turns?: { id?: string; items?: Record<string, unknown>[] }[];
  };
}

export interface CodexShareLookup {
  share: CodexShare | null;
  fork_origin: CodexShare | null;
}

export interface CodexForkResult {
  node_id: string;
  team_id: string;
  thread_id: string;
  name: string | null;
  cwd: string | null;
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  body: JSON.stringify(body),
});

export const codexHubApi = {
  listBots: () => request<CodexNode[]>("/codex/bots"),
  listTeams: () => request<CodexTeam[]>("/codex/teams"),
  createTeam: (body: { name: string; description?: string | null }) =>
    request<CodexTeam>("/codex/teams", json(body)),
  updateTeam: (
    teamId: string,
    body: { name: string; description?: string | null },
  ) =>
    request<CodexTeam>(`/codex/teams/${teamId}`, {
      ...json(body),
      method: "PATCH",
    }),
  deleteTeam: (teamId: string) =>
    request(`/codex/teams/${teamId}`, { method: "DELETE" }),

  listMembers: (teamId: string) =>
    request<CodexMember[]>(`/codex/teams/${teamId}/members`),
  listMemberCandidates: (teamId: string) =>
    request<CodexMemberCandidate[]>(`/codex/teams/${teamId}/member-candidates`),
  addMember: (teamId: string, body: { username: string; role: string }) =>
    request(`/codex/teams/${teamId}/members`, json(body)),
  updateMember: (teamId: string, userId: number, role: string) =>
    request(`/codex/teams/${teamId}/members/${userId}`, {
      ...json({ role }),
      method: "PATCH",
    }),
  removeMember: (teamId: string, userId: number) =>
    request(`/codex/teams/${teamId}/members/${userId}`, { method: "DELETE" }),

  listNodes: (teamId: string) =>
    request<CodexNode[]>(`/codex/teams/${teamId}/nodes`),
  createNode: (
    teamId: string,
    body: {
      name: string;
      shared: boolean;
      kind?: "codex" | "claude" | "antigravity";
    },
  ) => request<CodexNodeToken>(`/codex/teams/${teamId}/nodes`, json(body)),
  createEnrollment: (
    teamId: string,
    body: {
      name: string;
      shared: boolean;
      kind?: "codex" | "claude" | "antigravity";
    },
  ) =>
    request<CodexEnrollment>(`/codex/teams/${teamId}/enrollments`, json(body)),
  refreshEnrollment: (nodeId: string) =>
    request<CodexEnrollment>(`/codex/nodes/${nodeId}/enrollment`, {
      method: "POST",
    }),
  enrollmentStatus: (enrollment: CodexEnrollment, signal: AbortSignal) =>
    request<{ state: CodexEnrollmentState; node_id: string }>(
      `/codex/nodes/${enrollment.node_id}/enrollment/${enrollment.enrollment_id}`,
      { signal },
    ),
  updateNode: (nodeId: string, body: { name: string; shared: boolean }) =>
    request<CodexNode>(`/codex/nodes/${nodeId}`, {
      ...json(body),
      method: "PATCH",
    }),
  rotateNodeToken: (nodeId: string) =>
    request<CodexNodeToken>(`/codex/nodes/${nodeId}/token`, {
      method: "POST",
    }),
  deleteNode: (nodeId: string) =>
    request(`/codex/nodes/${nodeId}`, { method: "DELETE" }),

  listRequirements: (nodeId: string) =>
    request<CodexRequirement[]>(`/codex/nodes/${nodeId}/requirements`),
  getQualifiedExampleFiles: () =>
    request<CodexQualifiedExampleFile[]>("/codex/requirement-example"),
  downloadQualifiedExampleFile: (fileId: string, signal?: AbortSignal) =>
    requestBlob(
      `/codex/requirement-example/files/${encodeURIComponent(fileId)}`,
      { signal },
    ),
  listAssignedRequirements: (page = 1) =>
    request<{
      items: CodexAssignedRequirement[];
      total: number;
      page: number;
      pageSize: number;
      platform_url: string | null;
    }>(`/codex/requirements/assigned?page=${page}&page_size=10`),
  getAssignedRequirement: (number: string) =>
    request<CodexAssignedRequirementDetail>(
      `/codex/requirements/assigned/${encodeURIComponent(number)}`,
    ),
  submitManualAcceptance: (number: string, body: ManualAcceptanceBody) =>
    request<CodexAssignedRequirementDetail>(
      `/codex/requirements/assigned/${encodeURIComponent(
        number,
      )}/manual-acceptance`,
      json(body),
    ),
  downloadAssignedRequirementDocument: (
    number: string,
    fileId: string,
    signal?: AbortSignal,
  ) =>
    requestBlob(
      `/codex/requirements/assigned/${encodeURIComponent(
        number,
      )}/files/${encodeURIComponent(fileId)}`,
      { signal },
    ),
  listSubmittedRequirements: (hospital = "") =>
    request<{
      items: CodexSubmittedRequirement[];
      platform_url: string | null;
    }>(
      "/codex/requirements/submitted" +
        (hospital ? `?${new URLSearchParams({ hospital })}` : ""),
    ),
  getRequirement: (nodeId: string, threadId: string) =>
    request<CodexRequirement | null>(requirementPath(nodeId, threadId)),
  downloadRequirementFile: (
    nodeId: string,
    threadId: string,
    fileId: string,
    signal?: AbortSignal,
  ) =>
    requestBlob(
      `${requirementPath(nodeId, threadId)}/files/${encodeURIComponent(
        fileId,
      )}`,
      { signal },
    ),
  downloadAcceptancePackage: (
    nodeId: string,
    threadId: string,
    fileId: string,
  ) =>
    requestBlob(
      `${requirementPath(nodeId, threadId)}/delivery/${encodeURIComponent(
        fileId,
      )}`,
    ),
  acceptRequirementDelivery: (
    nodeId: string,
    threadId: string,
    body: {
      delivery_id: string;
      decision: "passed" | "rejected";
      note: string;
    },
  ) =>
    request<CodexRequirement>(
      `${requirementPath(nodeId, threadId)}/acceptance`,
      json(body),
    ),
  retryRequirementScore: (nodeId: string, threadId: string) =>
    request<CodexRequirement | null>(
      `${requirementPath(nodeId, threadId)}/score-retry`,
      json({}),
    ),
  setRequirementHandlingMode: (
    nodeId: string,
    threadId: string,
    mode: "agent" | "manual",
  ) =>
    request<CodexRequirement | null>(
      `${requirementPath(nodeId, threadId)}/handling`,
      json({ mode }),
    ),
  handoffRequirement: (
    nodeId: string,
    threadId: string,
    body: { target_node_id: string },
  ) =>
    request<CodexRequirementHandoff>(
      `${requirementPath(nodeId, threadId)}/handoff`,
      json(body),
    ),
  listRequirementHandoffs: () =>
    request<CodexRequirementHandoff[]>("/codex/requirement-handoffs"),
  handoffDirectories: (id: string, path = "") =>
    request<{ roots: string[]; entries: CodexDirEntry[] }>(
      `/codex/requirement-handoffs/${encodeURIComponent(
        id,
      )}/directories?${new URLSearchParams({ path })}`,
    ),
  acceptRequirementHandoff: (id: string, parent_directory: string) =>
    request<CodexRequirementHandoff>(
      `/codex/requirement-handoffs/${encodeURIComponent(id)}/accept`,
      json({ parent_directory }),
    ),
  rejectRequirementHandoff: (id: string) =>
    request<CodexRequirementHandoff>(
      `/codex/requirement-handoffs/${encodeURIComponent(id)}/reject`,
      json({}),
    ),
  cancelRequirementHandoff: (id: string) =>
    request<CodexRequirementHandoff>(
      `/codex/requirement-handoffs/${encodeURIComponent(id)}/cancel`,
      json({}),
    ),
  getRequirementHospitals: (nodeId: string) =>
    request<{ items: CodexHospital[] } | null>(
      `/codex/nodes/${nodeId}/requirements/hospitals`,
    ),
  getRequirementResponsibles: (nodeId: string) =>
    request<{ items: CodexResponsible[] } | null>(
      `/codex/nodes/${nodeId}/requirements/responsibles`,
    ),
  getRequirementDraft: (nodeId: string, threadId: string) =>
    request<CodexRequirementDraft>(
      `${requirementPath(nodeId, threadId)}/draft`,
    ),
  getRequirementEdit: (nodeId: string, threadId: string) =>
    request<CodexRequirementEdit>(`${requirementPath(nodeId, threadId)}/edit`),
  getRequirementSuggestions: (
    nodeId: string,
    threadId: string,
    field: CodexAiField,
  ) =>
    request<CodexRequirementSuggestions>(
      `${requirementPath(nodeId, threadId)}/suggestions/${field}`,
    ),
  getRequirementSuggestionsBatch: (nodeId: string, threadId: string) =>
    request<CodexRequirementSuggestionsBatch>(
      `${requirementPath(nodeId, threadId)}/suggestions`,
    ),
  publishAgent: (
    nodeId: string,
    threadId: string,
    body: { name: string; instructions: string },
  ) =>
    request<{ agent_id: string }>(
      `/codex/nodes/${nodeId}/threads/${encodeURIComponent(
        threadId,
      )}/publish-agent`,
      json(body),
    ),
  submitRequirement: (
    nodeId: string,
    threadId: string,
    body: CodexRequirementSubmitBody,
  ) => request<CodexRequirement>(requirementPath(nodeId, threadId), json(body)),
  updateRequirement: (
    nodeId: string,
    threadId: string,
    body: CodexRequirementUpdateBody,
  ) =>
    request<CodexRequirement>(requirementPath(nodeId, threadId), {
      ...json(body),
      method: "PUT",
    }),
  withdrawRequirement: (nodeId: string, threadId: string) =>
    request(requirementPath(nodeId, threadId), { method: "DELETE" }),
  listShares: () => request<CodexShare[]>("/codex/shares"),
  getShare: (shareId: string) =>
    request<CodexShareDetail>(`/codex/shares/${shareId}`),
  /** Share (or re-snapshot) one of my threads. */
  shareThread: (body: {
    node_id: string;
    thread_id: string;
    title?: string | null;
    description?: string | null;
  }) => request<CodexShare>("/codex/shares", json(body)),
  lookupShare: (nodeId: string, threadId: string) =>
    request<CodexShareLookup>(
      `/codex/shares/lookup?${new URLSearchParams({
        node_id: nodeId,
        thread_id: threadId,
      })}`,
    ),
  updateShare: (
    shareId: string,
    body: { title: string; description?: string | null },
  ) =>
    request<CodexShare>(`/codex/shares/${shareId}`, {
      ...json(body),
      method: "PATCH",
    }),
  deleteShare: (shareId: string) =>
    request(`/codex/shares/${shareId}`, { method: "DELETE" }),
  forkShare: (
    shareId: string,
    body: { node_id: string; cwd?: string | null },
  ) => request<CodexForkResult>(`/codex/shares/${shareId}/fork`, json(body)),
};

/** Base URL a member's machine uses to reach this Octop server. */
export function codexServerUrl(): string {
  const ws = new URL(getWsUrl("/"), window.location.href);
  return `${ws.protocol === "wss:" ? "https:" : "http:"}//${ws.host}`;
}

export function supportsCodexEnrollment(): boolean {
  const api = new URL(getApiUrl("/"), window.location.href);
  return (
    api.pathname === "/api/" &&
    (api.protocol === "https:" ||
      (api.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(api.hostname)))
  );
}

/** Packaged CLI command, for machines that already have Octop installed. */
export function codexConnectCommand(token: string): string {
  return `octop codex connect --server ${codexServerUrl()} --token ${token}`;
}

export function antigravityConnectCommand(
  token: string,
  fullAccess = true,
): string {
  const server = codexServerUrl();
  const flag = fullAccess ? "" : " --no-turbo";
  return `curl -fsSL ${server}/api/codex/antigravity-connector.py -o antigravity_connector.py && python3 antigravity_connector.py --server ${server} --token ${token}${flag}`;
}

export function claudeConnectCommand(token: string, fullAccess = true): string {
  const server = codexServerUrl();
  const flag = fullAccess ? "" : " --no-dangerously-skip-permissions";
  return `curl -fsSL ${server}/api/codex/claude-connector.py -o claude_connector.py && python3 claude_connector.py --server ${server} --token ${token}${flag}`;
}

export type CodexOs = "windows" | "mac" | "linux";

export function detectCodexOs(): CodexOs {
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("windows")) return "windows";
  if (ua.includes("mac")) return "mac";
  return "linux";
}

/** One line that installs/signs in Codex if needed and starts the connector. */
export function codexOneLiner(os: CodexOs, token: string): string {
  const server = codexServerUrl();
  if (os === "windows") {
    return `$env:OCTOP_CODEX_SERVER='${server}'; $env:OCTOP_CODEX_TOKEN='${token}'; irm ${server}/api/codex/connect.ps1 | iex`;
  }
  return `curl -fsSL ${server}/api/codex/connect.sh | OCTOP_CODEX_SERVER=${server} OCTOP_CODEX_TOKEN=${token} sh`;
}

export function codexEnrollmentCommand(code: string): string {
  const server = codexServerUrl();
  return `curl -fsSL '${server}/api/codex/connect.sh' | OCTOP_CODEX_SERVER='${server}' OCTOP_CODEX_TOKEN= OCTOP_CODEX_ENROLLMENT='${code}' sh`;
}

export function antigravityOneLiner(
  os: CodexOs,
  token: string,
  fullAccess = true,
): string {
  const server = codexServerUrl();
  const fullVal = fullAccess ? "1" : "0";
  if (os === "windows") {
    return `$env:OCTOP_CODEX_SERVER='${server}'; $env:OCTOP_CODEX_TOKEN='${token}'; $env:OCTOP_BOT_FULL_ACCESS='${fullVal}'; irm ${server}/api/codex/antigravity-connect.ps1 | iex`;
  }
  return `curl -fsSL ${server}/api/codex/antigravity-connect.sh | OCTOP_CODEX_SERVER='${server}' OCTOP_CODEX_TOKEN='${token}' OCTOP_BOT_FULL_ACCESS=${fullVal} sh`;
}

export function antigravityEnrollmentCommand(
  code: string,
  fullAccess = true,
): string {
  const server = codexServerUrl();
  const fullVal = fullAccess ? "1" : "0";
  return `curl -fsSL ${server}/api/codex/antigravity-connect.sh | OCTOP_CODEX_SERVER='${server}' OCTOP_CODEX_ENROLLMENT='${code}' OCTOP_BOT_FULL_ACCESS=${fullVal} sh`;
}

export function claudeOneLiner(
  os: CodexOs,
  token: string,
  fullAccess = true,
): string {
  const server = codexServerUrl();
  const fullVal = fullAccess ? "1" : "0";
  if (os === "windows") {
    return `$env:OCTOP_CODEX_SERVER='${server}'; $env:OCTOP_CODEX_TOKEN='${token}'; $env:OCTOP_BOT_FULL_ACCESS='${fullVal}'; irm ${server}/api/codex/claude-connect.ps1 | iex`;
  }
  return `curl -fsSL ${server}/api/codex/claude-connect.sh | OCTOP_CODEX_SERVER='${server}' OCTOP_CODEX_TOKEN='${token}' OCTOP_BOT_FULL_ACCESS=${fullVal} sh`;
}

export function claudeEnrollmentCommand(
  code: string,
  fullAccess = true,
): string {
  const server = codexServerUrl();
  const fullVal = fullAccess ? "1" : "0";
  return `curl -fsSL ${server}/api/codex/claude-connect.sh | OCTOP_CODEX_SERVER='${server}' OCTOP_CODEX_ENROLLMENT='${code}' OCTOP_BOT_FULL_ACCESS=${fullVal} sh`;
}

export async function claudeWindowsInstaller(
  prepare: () => Promise<{ credential: string; enrollment_id?: string }>,
  options?: { fullAccess?: boolean },
): Promise<Blob> {
  const api = new URL(getWsUrl("/"), window.location.href);
  const protocol = api.protocol === "wss:" ? "https:" : "http:";
  const server = `${protocol}//${api.host}${api.pathname.replace(
    /\/api\/$/,
    "",
  )}`;
  const creds = await prepare();
  return requestBlob("/codex/claude-windows-setup.zip", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      server,
      ...creds,
      full_access: options?.fullAccess ?? true,
    }),
  });
}

export async function antigravityWindowsInstaller(
  prepare: () => Promise<{ credential: string; enrollment_id?: string }>,
  options?: { fullAccess?: boolean },
): Promise<Blob> {
  const api = new URL(getWsUrl("/"), window.location.href);
  const protocol = api.protocol === "wss:" ? "https:" : "http:";
  const server = `${protocol}//${api.host}${api.pathname.replace(
    /\/api\/$/,
    "",
  )}`;
  const creds = await prepare();
  return requestBlob("/codex/antigravity-windows-setup.zip", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      server,
      ...creds,
      full_access: options?.fullAccess ?? true,
    }),
  });
}

export async function codexWindowsInstaller(
  prepare: () => Promise<{ credential: string; enrollment_id?: string }>,
): Promise<Blob> {
  const template = await requestBlob("/codex/windows-setup.exe");
  const api = new URL(getWsUrl("/"), window.location.href);
  const protocol = api.protocol === "wss:" ? "https:" : "http:";
  const server = `${protocol}//${api.host}${api.pathname.replace(
    /\/api\/$/,
    "",
  )}`;
  const payload = new TextEncoder().encode(
    `OCTOP-CODEX-SETUP-3\n${JSON.stringify({ server, ...(await prepare()) })}`,
  );
  const footer = new Uint8Array(1024).fill(32);
  footer.set(payload);
  return new Blob([template, footer], { type: template.type });
}

// ── live node session ───────────────────────────────────────────────────

export interface CodexPendingRequest {
  request_id: string;
  method: string;
  params: Record<string, unknown> | null;
  thread_id: string | null;
  created_at: number;
}

export type CodexSessionFrame =
  | {
      op: "hello" | "node";
      online: boolean;
      info: Record<string, unknown> | null;
      requests: CodexPendingRequest[];
      access?: CodexNodeAccess;
      is_node_owner?: boolean;
    }
  | {
      op: "event";
      method: string;
      params: Record<string, unknown> | null;
      thread_id: string | null;
    }
  | ({ op: "request" } & CodexPendingRequest)
  | { op: "resolved"; request_id: string };

export type CodexGitAction =
  | "status"
  | "diff"
  | "log"
  | "branches"
  | "stage"
  | "unstage"
  | "commit"
  | "checkout";

export interface CodexGitFile {
  index: string;
  worktree: string;
  path: string;
  orig?: string;
}

export interface CodexGitStatus {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: CodexGitFile[];
  truncated: boolean;
  /** Repository top level; status paths are relative to it. */
  root: string;
}

export interface CodexGitCommit {
  sha: string;
  short: string;
  author: string;
  at: number;
  subject: string;
}

export interface CodexDirEntry {
  fileName: string;
  isDirectory: boolean;
  isFile: boolean;
}

export function utf8ToBase64(text: string): string {
  let bin = "";
  for (const byte of new TextEncoder().encode(text)) {
    bin += String.fromCharCode(byte);
  }
  return btoa(bin);
}

export function base64ToBytes(data: string): Uint8Array {
  const bin = atob(data);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/** Join a child name onto a remote path, keeping that machine's separator. */
export function joinRemotePath(dir: string, name: string): string {
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
}

/** Is `path` the workspace `root` or inside it (POSIX or Windows paths)? */
export function remotePathWithin(path: string, root: string): boolean {
  const norm = (p: string) => {
    const s = p
      .replace(/\\/g, "/")
      .replace(/^\/\/\?\/(?=[a-z]:)/i, "")
      .replace(/\/+$/, "");
    return /^[a-zA-Z]:/.test(s) ? s.toLowerCase() : s;
  };
  const a = norm(path);
  const b = norm(root);
  return a === b || a.startsWith(`${b}/`);
}

export class CodexRpcError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

type Waiter = {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
};

/**
 * One dashboard session for a Codex machine: allow-listed app-server calls,
 * live events, and approval answers over `/api/codex/nodes/{id}/ws`.
 */
export class CodexNodeSession {
  private ws: WebSocket | null = null;
  private seq = 0;
  private waiters = new Map<number, Waiter>();
  private closed = false;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly nodeId: string;
  private readonly onFrame: (frame: CodexSessionFrame) => void;
  private readonly onSocket: (open: boolean) => void;

  constructor(
    nodeId: string,
    onFrame: (frame: CodexSessionFrame) => void,
    onSocket: (open: boolean) => void,
  ) {
    this.nodeId = nodeId;
    this.onFrame = onFrame;
    this.onSocket = onSocket;
    this.open();
  }

  private open(): void {
    const token = getAuthToken() ?? "";
    const base = getWsUrl(`/codex/nodes/${this.nodeId}/ws`);
    const ws = new WebSocket(`${base}?${new URLSearchParams({ token })}`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.onSocket(true);
    };
    ws.onmessage = (ev) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.op === "result" || msg.op === "error") {
        const waiter = this.waiters.get(Number(msg.id));
        if (!waiter) return;
        this.waiters.delete(Number(msg.id));
        if (msg.op === "result") waiter.resolve(msg.result);
        else
          waiter.reject(
            new CodexRpcError(String(msg.code ?? ""), String(msg.message)),
          );
        return;
      }
      if (msg.op === "pong") return;
      this.onFrame(msg as unknown as CodexSessionFrame);
    };
    ws.onclose = () => {
      this.onSocket(false);
      for (const waiter of this.waiters.values()) {
        waiter.reject(new CodexRpcError("DISCONNECTED", "disconnected"));
      }
      this.waiters.clear();
      if (this.closed) return;
      const delay = Math.min(1000 * 2 ** this.retry, 15000);
      this.retry += 1;
      this.timer = setTimeout(() => this.open(), delay);
    };
  }

  private send(payload: Record<string, unknown>): Promise<unknown> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new CodexRpcError("DISCONNECTED", "not connected"));
    }
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.waiters.set(id, { resolve, reject });
      ws.send(JSON.stringify({ ...payload, id }));
    });
  }

  call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    return this.send({ op: "call", method, params }) as Promise<T>;
  }

  respond(
    requestId: string,
    answer: { result?: unknown; error?: { code: number; message: string } },
  ): Promise<unknown> {
    return this.send({ op: "respond", request_id: requestId, ...answer });
  }

  /** Fixed git action in a workspace; the server builds the command line. */
  git<T = unknown>(
    action: CodexGitAction,
    cwd: string,
    args: Record<string, unknown> = {},
  ): Promise<T> {
    return this.send({ op: "git", action, cwd, args }) as Promise<T>;
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close();
  }
}
