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
}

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
  verify: (file: File) =>
    requestUpload<unknown>(`${tools}/verify`, fileBody("package", file)),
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
