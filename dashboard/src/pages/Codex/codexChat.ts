import { useSyncExternalStore } from "react";
import type { CodexNode, CodexTeam } from "../../api/modules/codexHub";
import type { InitialThread } from "./NodeWorkspace";
import type { ToolDevelopment } from "../../api/modules/publishedTools";
import { imApi } from "../../api/modules/im";
import { discussionDock } from "../Messages/dockStore";

/** What the 对话 page's main area shows from its Bot tab. */
export type CodexSelection = {
  kind: "node";
  nodeId: string;
  thread?: InitialThread | null;
  development?: ToolDevelopment;
  shareRequestId?: string | null;
  /** Bumped when navigating to open a fresh blank chat dialog on this machine. */
  newChatNonce?: number;
};

interface State {
  selection: CodexSelection | null;
  teams: CodexTeam[];
  /** Every machine the signed-in user may view, across their teams. */
  nodes: CodexNode[];
  sidebarTarget: HTMLElement | null;
}

let state: State = {
  selection: null,
  teams: [],
  nodes: [],
  sidebarTarget: null,
};
const listeners = new Set<() => void>();

function update(next: Partial<State>) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

export const codexChat = {
  select(selection: CodexSelection | null) {
    update({ selection });
  },
  finishShareRequest(requestId: string) {
    if (state.selection?.shareRequestId === requestId)
      update({ selection: { ...state.selection, shareRequestId: null } });
  },
  setDirectory(teams: CodexTeam[], nodes: CodexNode[]) {
    update({ teams, nodes });
  },
  setSidebarTarget(sidebarTarget: HTMLElement | null) {
    if (state.sidebarTarget !== sidebarTarget) update({ sidebarTarget });
  },
  get: (): State => state,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export function useCodexChat(): State {
  return useSyncExternalStore(codexChat.subscribe, codexChat.get);
}

export const CODEX_NODE_PARAM = "codex_node";
export const CODEX_THREAD_PARAM = "codex_thread";
export const CODEX_SHARE_REQUEST_PARAM = "codex_share_request";
export const CODEX_NEW_PARAM = "codex_new";

/** 对话 page link that opens a Codex conversation (or starts a new one). */
export function codexChatPath(
  nodeId: string,
  threadId?: string,
  shareRequestId?: string,
  options?: { newChat?: boolean },
): string {
  const q = new URLSearchParams({ [CODEX_NODE_PARAM]: nodeId });
  if (threadId) q.set(CODEX_THREAD_PARAM, threadId);
  if (shareRequestId) q.set(CODEX_SHARE_REQUEST_PARAM, shareRequestId);
  if (options?.newChat) q.set(CODEX_NEW_PARAM, "1");
  return `/chat?${q.toString()}`;
}

/** Open the live conversation, including its discussion for a group task. */
export async function openBotTask(
  nodeId: string,
  threadId: string,
  source: "workbench" | "collaboration",
  navigate: (path: string) => void,
) {
  discussionDock.close();
  if (source === "collaboration") {
    const room = await imApi
      .findDiscussion("codex_collaboration", threadId)
      .catch(() => null);
    if (room?.node_id === nodeId)
      discussionDock.open({
        discussion: room,
        target: {
          kind: "codex_collaboration",
          nodeId,
          threadId,
          title: room.title,
        },
      });
  }
  navigate(codexChatPath(nodeId, threadId));
}
