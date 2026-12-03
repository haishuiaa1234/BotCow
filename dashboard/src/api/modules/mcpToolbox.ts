import { request } from "../request";

export interface ToolboxInstance {
  instance_id: string;
  name: string;
  mode: "managed" | "external";
  status: string;
  endpoint?: string | null;
}

export interface ToolboxSource {
  source_id: string;
  instance_id: string;
  name: string;
  database_type: string;
  read_only: boolean | number;
}

export interface ToolboxTool {
  tool_id: string;
  source_id: string;
  name: string;
  description: string;
  sql: string;
  parameters_json: string;
  version: number;
  status: string;
}

export interface ToolboxPublication {
  publication_id: string;
  tool_id: string;
  name?: string;
  description?: string;
  version: number;
  enabled?: boolean | number;
}

const base = "/mcp-toolbox";

export const mcpToolboxApi = {
  instances: () => request<ToolboxInstance[]>(`${base}/instances`),
  createInstance: (body: {
    name: string;
    mode: "managed" | "external";
    endpoint?: string;
  }) =>
    request<ToolboxInstance>(`${base}/instances`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  startInstance: (id: string) =>
    request<{ state: string; error: string }>(
      `${base}/instances/${encodeURIComponent(id)}/start`,
      { method: "POST" },
    ),
  sources: () => request<ToolboxSource[]>(`${base}/sources`),
  createSource: (body: {
    instance_id: string;
    name: string;
    database_type: string;
    dsn: string;
  }) =>
    request<ToolboxSource>(`${base}/sources`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  tools: () => request<ToolboxTool[]>(`${base}/tools`),
  createTool: (body: {
    source_id: string;
    name: string;
    description: string;
    sql: string;
    parameters: Record<string, unknown>;
  }) =>
    request<ToolboxTool>(`${base}/tools`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  validateTool: (id: string) =>
    request<void>(`${base}/tools/${encodeURIComponent(id)}/validate`, {
      method: "POST",
    }),
  publications: () => request<ToolboxPublication[]>(`${base}/publications`),
  publish: (id: string) =>
    request<{
      publication_id: string;
      tool_id: string;
      version: number;
      token: string;
    }>(`${base}/tools/${encodeURIComponent(id)}/publish`, { method: "POST" }),
  bindAgent: (publicationId: string, agentId: string) =>
    request<void>(
      `${base}/publications/${encodeURIComponent(
        publicationId,
      )}/agents/${encodeURIComponent(agentId)}`,
      { method: "PUT" },
    ),
};
