import { request } from "../request";

export type CodexChannelScope = "user" | "group" | "fixed";

export interface CodexChannelSettings {
  name: string;
  node_id: string;
  bot_id: string;
  secret?: string;
  session_scope: CodexChannelScope;
  fixed_thread_id: string | null;
  allowed_users: string[];
  allowed_groups: string[];
  enabled: boolean;
}

export interface CodexChannel extends Omit<CodexChannelSettings, "secret"> {
  channel_id: string;
  connected: boolean;
  node_online: boolean;
}

const base = "/codex/channels";
const path = (id: string) => `${base}/${encodeURIComponent(id)}`;

export const codexChannelsApi = {
  list: (nodeId?: string) =>
    request<CodexChannel[]>(
      nodeId ? `${base}?node_id=${encodeURIComponent(nodeId)}` : base,
    ),
  save: (body: CodexChannelSettings, id?: string) =>
    request<CodexChannel>(id ? path(id) : base, {
      method: id ? "PATCH" : "POST",
      body: JSON.stringify(body),
    }),
  remove: (id: string) => request<void>(path(id), { method: "DELETE" }),
  test: (id: string) =>
    request<{ ok: boolean; node_online: boolean }>(`${path(id)}/test`, {
      method: "POST",
    }),
  wecomQrcodeGenerate: () =>
    request<{ scode: string; auth_url: string }>(
      `${base}/wecom/qrcode/generate`,
      { method: "POST" },
    ),
  wecomQrcodePoll: (scode: string) =>
    request<{
      status: "waiting" | "success" | "error";
      bot_id?: string;
      secret?: string;
      reason?: string;
    }>(`${base}/wecom/qrcode/poll`, {
      method: "POST",
      body: JSON.stringify({ scode }),
    }),
};
