import { useSyncExternalStore } from "react";
import type { ConversationItem } from "@openim/wasm-client-sdk";
import type { GroupAnswerTarget } from "./taskNavigation";
import type { ImDiscussion, ImDiscussionKind } from "../../api/modules/im";

/** The conversation a discussion belongs to (for adding people later). */
export interface DiscussionTarget {
  kind: ImDiscussionKind;
  threadId: string;
  agentId?: string;
  nodeId?: string;
  title: string;
}

export interface DockEntry {
  taskAnswer?: GroupAnswerTarget;
  focusMessageId?: string;
  discussion: ImDiscussion;
  target: DiscussionTarget;
  draft?: { text: string; mentions: Map<string, string> };
}

/**
 * Which discussion is docked beside its conversation. The button that opens
 * it and the column the page lays out next to the conversation share this.
 */
let current: DockEntry | null = null;
const listeners = new Set<() => void>();

function set(next: DockEntry | null) {
  current = next;
  listeners.forEach((l) => l());
}

export const discussionDock = {
  open: (entry: DockEntry) => set(entry),
  close: () => set(null),
  get: (): DockEntry | null => current,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export function useDiscussionDock(): DockEntry | null {
  return useSyncExternalStore(discussionDock.subscribe, discussionDock.get);
}

/**
 * The colleague chat shown in the 对话 page's main area (picked in its
 * 同事 tab), in place of the expert conversation.
 */
let view: ConversationItem | null = null;
let viewFocusMessageId: string | undefined;
const viewListeners = new Set<() => void>();

export const imView = {
  show(conv: ConversationItem | null, focusMessageId?: string) {
    view = conv;
    viewFocusMessageId = focusMessageId;
    viewListeners.forEach((l) => l());
  },
  get: (): ConversationItem | null => view,
  getFocusMessageId: (): string | undefined => viewFocusMessageId,
  subscribe(fn: () => void): () => void {
    viewListeners.add(fn);
    return () => viewListeners.delete(fn);
  },
};

export function useImView(): ConversationItem | null {
  return useSyncExternalStore(imView.subscribe, imView.get);
}

export function useImViewFocusMessageId(): string | undefined {
  return useSyncExternalStore(imView.subscribe, imView.getFocusMessageId);
}
