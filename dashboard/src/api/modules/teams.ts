import { request } from "../request";
import type { ResourceVisibilityMode } from "./userGroups";

export type TeamHostMode = "dedicated" | "agent" | "codex";
export type TeamOrchestrationMode = "conversational" | "orca_dag";

export interface TeamOrchestrationConfig {
  mode?: TeamOrchestrationMode;
  max_retries?: number;
  default_worktree?: boolean;
  require_approval?: boolean;
}

export interface TeamMemberSummary {
  agent_id: string;
  name: string;
  color?: string | null;
  icon_name?: string | null;
  icon_url?: string | null;
  state?: string;
  is_shared?: boolean;
  user_id?: number | null;
}

export interface TeamBotMemberSummary {
  node_id: string;
  name: string;
  team_id: string;
  owner_user_id: number;
  shared: boolean;
  online: boolean;
  platform?: string | null;
}

export interface AvailableBotNode {
  node_id: string;
  name: string;
  team_id: string;
  online: boolean;
  active_turns: number;
  platform?: string | null;
  hostname?: string | null;
  shared: boolean;
  is_owner: boolean;
}

export interface TeamRecord {
  team_id: string;
  agent_id: string;
  name: string;
  description?: string | null;
  default_model?: string | null;
  color?: string | null;
  icon_name?: string | null;
  icon_url?: string | null;
  welcome_message?: string | null;
  state?: string;
  kind: "team";
  is_shared: boolean;
  visibility?: ResourceVisibilityMode;
  group_ids?: string[];
  shared_user_ids: number[];
  shared_role_ids: string[];
  is_owner: boolean;
  owner_username: string | null;
  host_mode?: TeamHostMode;
  host_ref_id?: string | null;
  host_instructions?: string;
  orchestration_mode?: TeamOrchestrationMode;
  orchestration_config?: TeamOrchestrationConfig;
  member_ids: string[];
  members: TeamMemberSummary[];
  bot_member_ids?: string[];
  bot_members?: TeamBotMemberSummary[];
}

export interface TeamWriteBody {
  name?: string;
  description?: string | null;
  default_model?: string | null;
  color?: string | null;
  icon_name?: string | null;
  icon_url?: string | null;
  welcome_message?: string | null;
  is_shared?: boolean;
  visibility?: ResourceVisibilityMode;
  group_ids?: string[];
  shared_user_ids?: number[];
  shared_role_ids?: string[];
  member_ids?: string[];
  bot_member_ids?: string[];
  host_mode?: TeamHostMode;
  host_ref_id?: string | null;
  host_instructions?: string;
  orchestration_mode?: TeamOrchestrationMode;
  orchestration_config?: TeamOrchestrationConfig;
  /** Create only. Matches the id segment of the default workspace path. */
  agent_id?: string;
  /** Create only: backend and, for a filesystem root, optional workspace_dir. */
  config?: Record<string, unknown>;
}

export interface TeamTemplateFile {
  name: string;
  content: string;
}

export const teamsApi = {
  list: () => request<TeamRecord[]>("/teams"),
  availableBots: () => request<AvailableBotNode[]>("/teams/available-bots"),
  templateFiles: () => request<TeamTemplateFile[]>("/teams/template"),
  get: (teamId: string) => request<TeamRecord>(`/teams/${teamId}`),
  create: (body: TeamWriteBody & { name: string; member_ids: string[] }) =>
    request<TeamRecord>("/teams", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  update: (teamId: string, body: TeamWriteBody) =>
    request<TeamRecord>(`/teams/${teamId}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  remove: (teamId: string) =>
    request<void>(`/teams/${teamId}`, { method: "DELETE" }),
};
