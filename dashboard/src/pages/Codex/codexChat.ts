import { useSyncExternalStore } from "react";
import type { CodexNode, CodexTeam } from "../../api/modules/codexHub";
import type { InitialThread } from "./NodeWorkspace";

/** What the 对话 page's main area shows from its Claude & Codex tab. */
export type CodexSelection =
  | { kind: "node"; nodeId: string; thread?: InitialThread | null }
  | { kind: "shared"; focus?: string | null };

interface State {
  selection: CodexSelection | null;
  teams: CodexTeam[];
  /** Every machine the signed-in user may view, across their teams. */
  nodes: CodexNode[];
}

let state: State = { selection: null, teams: [], nodes: [] };
const listeners = new Set<() => void>();

function update(next: Partial<State>) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

export const codexChat = {
  select(selection: CodexSelection | null) {
    update({ selection });
  },
  setDirectory(teams: CodexTeam[], nodes: CodexNode[]) {
    update({ teams, nodes });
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

/** 对话 page link that opens a Codex conversation. */
export function codexChatPath(nodeId: string, threadId?: string): string {
  const q = new URLSearchParams({ [CODEX_NODE_PARAM]: nodeId });
  if (threadId) q.set(CODEX_THREAD_PARAM, threadId);
  return `/chat?${q.toString()}`;
}
