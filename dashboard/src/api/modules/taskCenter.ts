import { request } from "../request";
import type { ExpertTurn } from "./im";

export type Kind = "agent" | "codex" | "tool";
export interface Target {
  kind: Kind;
  target_id: string;
  name: string;
}
export interface Step {
  name: string;
  kind: Kind;
  target_id: string;
  template: string;
}
export interface Definition {
  name: string;
  steps: Step[];
}
export interface Workflow extends Definition {
  workflow_id: string;
}
export type Status =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "skipped"
  | "interrupted";
export interface RunSummary {
  run_id: string;
  business_id: string | null;
  name: string;
  status: Status;
  targets: Target[];
  completed_steps: number;
  created_at: number;
}
export interface Run extends RunSummary {
  workflow_id: string;
  input: string;
  steps: (Step & {
    target_name: string;
    status: Status;
    result: string;
    error: string;
  })[];
}

const base = "/task-center";
export const taskCenterApi = {
  workflows: () => request<Workflow[]>(base + "/workflows"),
  targets: () => request<Target[]>(base + "/targets"),
  save: (definition: Definition, id?: string) =>
    request<Workflow>(
      base + "/workflows" + (id ? "/" + encodeURIComponent(id) : ""),
      {
        method: id ? "PUT" : "POST",
        body: JSON.stringify(definition),
      },
    ),
  dispatch: (workflow_id: string, input: string, business_id: string) =>
    request<{ run_id: string }>(base + "/runs", {
      method: "POST",
      body: JSON.stringify({ workflow_id, input, business_id }),
    }),
  runs: (page: number, size: number) =>
    request<{ items: RunSummary[]; total: number }>(
      base + "/runs?limit=" + size + "&offset=" + (page - 1) * size,
    ),
  run: (id: string) => request<Run>(base + "/runs/" + encodeURIComponent(id)),
};

export type OwnerKind = "agent" | "codex";
export interface Responsible {
  user_id: number;
  name: string;
  /** False while the creator is responsible by default. */
  assigned: boolean;
}
export interface AssignedTask {
  node_id?: string | null;
  thread_id?: string | null;
  source_restricted?: boolean;
  task_id: string;
  source: "workbench" | "collaboration";
  target_kind: "agent" | "team" | "codex";
  target_id: string;
  target_name: string;
  question: string;
  status: string;
  turns: number;
  asker_name: string | null;
  created_at: number | null;
  updated_at: number | null;
  completed_at: number | null;
}
export interface AssignedTaskDetail extends AssignedTask {
  history: ExpertTurn[];
}

const responsiblePath = (kind: OwnerKind, id: string) =>
  `${base}/responsible/${kind}/${encodeURIComponent(id)}`;
const assignedPath = (id: string) =>
  `${base}/assigned/${encodeURIComponent(id)}`;

export const responsibleApi = {
  get: (kind: OwnerKind, id: string) =>
    request<Responsible>(responsiblePath(kind, id)),
  set: (kind: OwnerKind, id: string, user_id: number) =>
    request<Responsible>(responsiblePath(kind, id), {
      method: "PUT",
      body: JSON.stringify({ user_id }),
    }),
  tasks: (page: number, size: number) =>
    request<{ items: AssignedTask[]; total: number }>(
      `${base}/assigned?limit=${size}&offset=${(page - 1) * size}`,
    ),
  task: (id: string) => request<AssignedTaskDetail>(assignedPath(id)),
  /** Every task asked on a Codex machine, whoever is responsible for it. */
  nodeTasks: (nodeId: string, page: number, size: number) =>
    request<{ items: AssignedTask[]; total: number }>(
      `${base}/nodes/${encodeURIComponent(nodeId)}/tasks?limit=${size}&offset=${
        (page - 1) * size
      }`,
    ),
  nodeTask: (nodeId: string, id: string) =>
    request<AssignedTaskDetail>(
      `${base}/nodes/${encodeURIComponent(nodeId)}/tasks/${encodeURIComponent(
        id,
      )}`,
    ),
  reply: (id: string, text: string) =>
    request<{ accepted: boolean }>(assignedPath(id) + "/reply", {
      method: "POST",
      body: JSON.stringify({ text }),
    }),
};
