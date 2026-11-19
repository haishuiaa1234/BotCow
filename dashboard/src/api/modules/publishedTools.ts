import { getApiUrl } from "../config";
import { request, requestUpload } from "../request";

export interface ToolSettings {
  name: string;
  description: string;
  enabled: boolean;
  shared_user_ids: number[];
}

export interface PublishedTool extends ToolSettings {
  tool_id: string;
  owner_user_id: number;
  version: number;
  can_manage: boolean;
  api_enabled: boolean;
}

export type ToolOutput = Record<string, unknown>;

export interface ToolRun {
  version: number;
  result: ToolOutput;
}

export type ExecutorKind = "machine" | "agent" | "codex";

export interface ExecutorTarget {
  kind: ExecutorKind;
  target_id: string;
  name: string;
}

export interface ToolExecutor extends Omit<ExecutorTarget, "name"> {
  executor_id: string;
  owner_user_id: number;
  name: string | null;
}

function fileBody(field: "file" | "package", file: File) {
  const body = new FormData();
  body.set(field, file);
  return body;
}

const tools = "/published-tools";
const executors = "/tool-executors";

export const publishedToolsApi = {
  list: () => request<PublishedTool[]>(tools),
  get: (id: string) => request<PublishedTool>(`${tools}/${id}`),
  verify: (file: File) =>
    requestUpload<ToolOutput>(`${tools}/verify`, fileBody("package", file)),
  publish: (file: File, name: string, description: string) => {
    const body = fileBody("package", file);
    body.set("name", name);
    body.set("description", description);
    return requestUpload<PublishedTool>(tools, body);
  },
  update: (id: string, values: ToolSettings) =>
    request<PublishedTool>(`${tools}/${id}`, {
      method: "PUT",
      body: JSON.stringify(values),
    }),
  replace: (id: string, file: File) =>
    requestUpload<PublishedTool>(
      `${tools}/${id}/package`,
      fileBody("package", file),
      {
        method: "PUT",
      },
    ),
  run: (id: string, file: File) =>
    requestUpload<ToolRun>(`${tools}/${id}/run`, fileBody("file", file)),
  issueToken: (id: string) =>
    request<{ token: string }>(`${tools}/${id}/token`, { method: "POST" }),
  revokeToken: (id: string) =>
    request<void>(`${tools}/${id}/token`, { method: "DELETE" }),
  externalUrl: (id: string) =>
    new URL(getApiUrl(`/v1/tool-api/${id}/run`), window.location.origin).href,
};

export const toolExecutorsApi = {
  list: () => request<ToolExecutor[]>(executors),
  targets: () => request<ExecutorTarget[]>(`${executors}/targets`),
  attach: (target: ExecutorTarget) =>
    request<void>(executors, {
      method: "POST",
      body: JSON.stringify({ kind: target.kind, target_id: target.target_id }),
    }),
  detach: (id: string) =>
    request<void>(`${executors}/${id}`, { method: "DELETE" }),
};
