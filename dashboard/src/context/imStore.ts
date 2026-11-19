import { useEffect, useState, useSyncExternalStore } from "react";
import type {
  ConversationItem,
  MessageItem,
  getSDK,
} from "@openim/wasm-client-sdk";
import { imApi } from "../api/modules/im";
import { mergeConversations } from "../utils/imMessages";

declare const __OPENIM_ASSET_DIR__: string;

export type ImSdk = ReturnType<typeof getSDK>;

export interface ImSnapshot {
  phase: "idle" | "loading" | "ready" | "error";
  /** Why the last start failed or the session ended. */
  error: string | null;
  /** Octop user the session belongs to. */
  ownerId: number | null;
  /** The signed-in OpenIM user id. */
  selfID: string;
  conversations: ConversationItem[];
  unread: number;
}

/**
 * One OpenIM web SDK session per tab, started the first time Messages is
 * opened and kept across navigation so the sidebar can show unread counts.
 */
let sdk: ImSdk | null = null;
let starting: Promise<void> | null = null;
let snapshot: ImSnapshot = {
  phase: "idle",
  error: null,
  ownerId: null,
  selfID: "",
  conversations: [],
  unread: 0,
};
const listeners = new Set<() => void>();
const messageListeners = new Set<(msgs: MessageItem[]) => void>();
const groupMemberListeners = new Set<(groupID: string) => void>();

function set(patch: Partial<ImSnapshot>) {
  snapshot = { ...snapshot, ...patch };
  listeners.forEach((l) => l());
}

function errorText(err: unknown): string {
  if (err && typeof err === "object") {
    const e = err as { errMsg?: string; message?: string };
    if (e.errMsg) return e.errMsg;
    if (e.message) return e.message;
  }
  return String(err);
}

function assetUrl(name: string): string {
  return `${import.meta.env.BASE_URL}${__OPENIM_ASSET_DIR__}${name}`;
}

function loadGoRuntime(): Promise<void> {
  if ("Go" in window) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = assetUrl("wasm_exec.js");
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("failed to load wasm_exec.js"));
    document.head.appendChild(script);
  });
}

async function createSdk(): Promise<ImSdk> {
  // Loaded on first use: the SDK is large and needs a browser Worker.
  const { getSDK, CbEvents } = await import("@openim/wasm-client-sdk");
  const instance = getSDK({
    coreWasmPath: assetUrl("openIM.wasm"),
    sqlWasmPath: assetUrl("sql-wasm.wasm"),
    debug: false,
  });
  const onConversations = ({ data }: { data: ConversationItem[] }) =>
    set({ conversations: mergeConversations(snapshot.conversations, data) });
  instance.on(CbEvents.OnConversationChanged, onConversations);
  instance.on(CbEvents.OnNewConversation, onConversations);
  instance.on(CbEvents.OnTotalUnreadMessageCountChanged, ({ data }) =>
    set({ unread: data }),
  );
  instance.on(CbEvents.OnRecvNewMessages, ({ data }) =>
    messageListeners.forEach((l) => l(data)),
  );
  const onGroupMembersChanged = ({ data }: { data: { groupID: string } }) =>
    groupMemberListeners.forEach((l) => l(data.groupID));
  instance.on(CbEvents.OnJoinedGroupAdded, onGroupMembersChanged);
  instance.on(CbEvents.OnGroupMemberAdded, onGroupMembersChanged);
  instance.on(CbEvents.OnGroupMemberDeleted, onGroupMembersChanged);
  instance.on(CbEvents.OnGroupMemberInfoChanged, onGroupMembersChanged);
  const ended = (reason: string) => () =>
    set({ phase: "error", error: reason, ownerId: null });
  instance.on(CbEvents.OnKickedOffline, ended("kicked"));
  instance.on(CbEvents.OnUserTokenExpired, ended("expired"));
  instance.on(CbEvents.OnUserTokenInvalid, ended("expired"));
  return instance;
}

async function login(ownerId: number): Promise<void> {
  set({ phase: "loading", error: null });
  try {
    await loadGoRuntime();
    sdk ??= await createSdk();
    if (snapshot.selfID) {
      // A previous session (expired, or another Octop user in this tab).
      await sdk.logout().catch(() => undefined);
    }
    const session = await imApi.session();
    await sdk.login({
      userID: session.user_id,
      token: session.token,
      platformID: session.platform_id,
      apiAddr: session.api_addr,
      wsAddr: session.ws_addr,
    });
    const [list, unread] = await Promise.all([
      sdk.getAllConversationList(),
      sdk.getTotalUnreadMsgCount(),
    ]);
    set({
      phase: "ready",
      ownerId,
      selfID: session.user_id,
      conversations: mergeConversations([], list.data),
      unread: unread.data,
    });
  } catch (err) {
    set({ phase: "error", error: errorText(err), ownerId: null });
  }
}

export const imStore = {
  /** Log in for `ownerId` unless that session is already up (or starting). */
  start(ownerId: number): Promise<void> {
    if (snapshot.phase === "ready" && snapshot.ownerId === ownerId) {
      return Promise.resolve();
    }
    if (starting) return starting;
    starting = login(ownerId).finally(() => {
      starting = null;
    });
    return starting;
  },
  /** The SDK once a session is ready. */
  sdk(): ImSdk {
    if (!sdk || snapshot.phase !== "ready") throw new Error("IM not ready");
    return sdk;
  },
  onMessages(fn: (msgs: MessageItem[]) => void): () => void {
    messageListeners.add(fn);
    return () => messageListeners.delete(fn);
  },
  publishMessages(messages: MessageItem[]): void {
    messageListeners.forEach((listener) => listener(messages));
  },
  onGroupMembersChanged(fn: (groupID: string) => void): () => void {
    groupMemberListeners.add(fn);
    return () => groupMemberListeners.delete(fn);
  },
  /** Mark a conversation read and drop its "@ you" flag once it was opened. */
  markRead(conversationID: string): void {
    if (!sdk || snapshot.phase !== "ready") return;
    const conv = snapshot.conversations.find(
      (c) => c.conversationID === conversationID,
    );
    void sdk.markConversationMessageAsRead(conversationID).catch(() => {});
    if (conv && conv.groupAtType !== 0) {
      // 0 = GroupMentionType.Normal (the SDK enum module needs a Worker).
      void sdk
        .setConversation({ conversationID, groupAtType: 0 })
        .catch(() => {});
    }
    if (conv && (conv.groupAtType !== 0 || conv.unreadCount > 0)) {
      set({
        conversations: snapshot.conversations.map((c) =>
          c === conv ? { ...c, groupAtType: 0, unreadCount: 0 } : c,
        ),
        unread: Math.max(0, snapshot.unread - conv.unreadCount),
      });
    }
  },
  /** Show a conversation the server has not pushed to us yet. */
  upsertConversation(conv: ConversationItem) {
    set({ conversations: mergeConversations(snapshot.conversations, [conv]) });
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  get: (): ImSnapshot => snapshot,
};

export function useImSnapshot(): ImSnapshot {
  return useSyncExternalStore(imStore.subscribe, imStore.get);
}

let enabledCache: Promise<boolean> | null = null;

/** Whether the server has an OpenIM server configured (cached per tab). */
export function useImEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let alive = true;
    enabledCache ??= imApi
      .status()
      .then((s) => s.enabled)
      .catch(() => {
        enabledCache = null;
        return false;
      });
    void enabledCache.then((v) => alive && setEnabled(v));
    return () => {
      alive = false;
    };
  }, []);
  return enabled;
}
