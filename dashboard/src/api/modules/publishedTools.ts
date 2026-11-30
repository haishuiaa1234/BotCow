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
  owner_name: string;
  available: boolean;
  local_service: boolean;
  host_name: string | null;
  version: number;
  can_manage: boolean;
  api_enabled: boolean;
  applicable_scope?: string;
  systems?: string;
  data_sources?: ToolDataSource[];
}

export type ToolDataSource =
  | "person"
  | "variants"
  | "quality"
  | "order"
  | "batch";
export type ToolKind = "report" | "lab";

export interface ToolDevelopmentSettings {
  node_id: string;
  directory: string;
  name: string;
  kind: ToolKind;
  data_sources: ToolDataSource[];
  template_id: string;
  sample_id: string;
}

export interface ToolDevelopment
  extends Omit<ToolDevelopmentSettings, "directory"> {
  development_id: string;
  thread_id: string | null;
  cwd: string;
  tool_id: string | null;
  fixture: Record<string, unknown>;
}

export type CreatedToolDevelopment = ToolDevelopment & {
  thread_started: boolean;
};

export interface ToolCatalogRecord {
  id: string;
  order: string;
  name: string;
  product: string;
  project: string;
}

export const toolDevelopmentsApi = {
  list: () => request<ToolDevelopment[]>("/tool-developments"),
  catalog: () =>
    request<{ templates: ToolCatalogRecord[]; samples: ToolCatalogRecord[] }>(
      "/tool-developments/catalog",
    ),
  create: (values: ToolDevelopmentSettings) =>
    request<CreatedToolDevelopment>("/tool-developments", {
      method: "POST",
      body: JSON.stringify(values),
    }),
  bind: (id: string, threadId: string) =>
    request<ToolDevelopment>(
      "/tool-developments/" + encodeURIComponent(id) + "/session",
      {
        method: "PUT",
        body: JSON.stringify({ thread_id: threadId }),
      },
    ),
};

export interface ToolRun {
  version: number;
  result: unknown;
}

export interface RegisteredMachine {
  kind: "manual";
  target_id: string;
  name: string;
  owner_username: string;
  owner_display_name: string | null;
}

function fileBody(field: "file" | "package", file: File) {
  const body = new FormData();
  body.set(field, file);
  return body;
}

const tools = "/published-tools";

export const publishedToolsApi = {
  hosts: () =>
    request<{ node_id: string; name: string; ready: boolean }[]>(
      `${tools}/hosts`,
    ),
  publishService: (settings: {
    name: string;
    description?: string;
    node_id: string;
    port: number;
  }) =>
    request<PublishedTool>(`${tools}/services`, {
      method: "POST",
      body: JSON.stringify(settings),
    }),
  uninstall: (id: string) =>
    request<void>(`${tools}/${id}`, { method: "DELETE" }),
  list: () => request<PublishedTool[]>(tools),
  get: (id: string) => request<PublishedTool>(`${tools}/${id}`),
  verify: (file: File, developmentId?: string) => {
    const body = fileBody("package", file);
    if (developmentId) body.set("development_id", developmentId);
    return requestUpload<unknown>(`${tools}/verify`, body);
  },
  publish: (
    file: File,
    name: string,
    description: string,
    development?: { id: string; scope: string; systems: string },
  ) => {
    const body = fileBody("package", file);
    body.set("name", name);
    body.set("description", description);
    if (development) {
      body.set("development_id", development.id);
      body.set("applicable_scope", development.scope);
      body.set("systems", development.systems);
    }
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
  run: (id: string, file?: File) =>
    requestUpload<ToolRun>(
      `${tools}/${id}/run`,
      file ? fileBody("file", file) : new FormData(),
    ),
  issueToken: (id: string) =>
    request<{ token: string }>(`${tools}/${id}/token`, { method: "POST" }),
  revokeToken: (id: string) =>
    request<void>(`${tools}/${id}/token`, { method: "DELETE" }),
  externalUrl: (id: string) =>
    new URL(getApiUrl(`/v1/tool-api/${id}/run`), window.location.origin).href,
};

export const listRegisteredMachines = () =>
  request<RegisteredMachine[]>("/machines");

export interface MachineRegistration {
  name: string;
  owner_user_id: number;
}

export const registerMachine = (values: MachineRegistration) =>
  request<void>("/machines", { method: "POST", body: JSON.stringify(values) });

export const removeMachine = (machineId: string) =>
  request<void>(`/machines/${encodeURIComponent(machineId)}`, {
    method: "DELETE",
  });
