import { request } from "../request";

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
