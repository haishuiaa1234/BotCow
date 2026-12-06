import { CodexNodeSession, CodexRpcError } from "../../api/modules/codexHub";
import { TURN_ID, type CodexItem } from "./ThreadItemView";

export interface ThreadSummary {
  id: string;
  projectId?: string | null;
  name?: string | null;
  preview?: string | null;
  cwd?: string | null;
  createdAt?: number;
  updatedAt?: number;
}

export const ALL_WORKSPACES = "__all__";
export type WorkspaceTab = "chat" | "files" | "git" | "terminal";

export interface CodexProject {
  id: string;
  name?: string | null;
  roots?: unknown[];
  recencyAt?: number | null;
}

export function projectRoot(project: CodexProject): string | null {
  const first = project.roots?.[0];
  if (typeof first === "string") return first;
  if (first && typeof first === "object" && "path" in first) {
    const value = (first as { path?: unknown }).path;
    return typeof value === "string" ? value : null;
  }
  return null;
}

export const projectParams = { limit: 10, sortKey: "recencyAt" };
export const recentParams = {
  limit: 25,
  sortKey: "updated_at",
  useStateDbOnly: true,
};
export const PROJECT_THREAD_PAGE = 5;
export const TURN_PAGE = 20;

export function sortThreads(a: ThreadSummary, b: ThreadSummary) {
  return (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0);
}

export function projectKey(id: string) {
  return `project:${id}`;
}

export function toolProjectId(developmentId: string) {
  return "tool-development:" + developmentId;
}

/** Last path segment, for both POSIX and Windows cwd values. */
export function workspaceLabel(cwd: string): string {
  const parts = cwd.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? cwd;
}

/** Another Codex client (IDE / desktop app) holds the thread open for writing. */
export function isWriterLock(err: unknown): boolean {
  return /active writer/i.test(
    err instanceof Error ? err.message : String(err),
  );
}

export type Turn = { id?: string; items?: CodexItem[]; itemsView?: string };

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

export function upsert(items: CodexItem[], next: CodexItem): CodexItem[] {
  const idx = items.findIndex((i) => i.id === next.id);
  if (idx < 0) return [...items, next];
  const copy = items.slice();
  copy[idx] = { ...copy[idx], ...next };
  return copy;
}

export function appendField(
  items: CodexItem[],
  itemId: string,
  type: string,
  field: string,
  delta: string,
  turnId?: string,
): CodexItem[] {
  const idx = items.findIndex((i) => i.id === itemId);
  if (idx < 0) {
    return [
      ...items,
      {
        id: itemId,
        type,
        [field]: delta,
        ...(turnId ? { [TURN_ID]: turnId } : {}),
      },
    ];
  }
  const copy = items.slice();
  const prev = copy[idx][field];
  copy[idx] = {
    ...copy[idx],
    [field]: `${typeof prev === "string" ? prev : ""}${delta}`,
    ...(turnId && typeof copy[idx][TURN_ID] !== "string"
      ? { [TURN_ID]: turnId }
      : {}),
  };
  return copy;
}

export type OlderHistory = { cursor: string } | { turns: Turn[] };
export type HistoryPage = { turns: Turn[]; older: OlderHistory | null };

export async function listTurnPage(
  session: CodexNodeSession,
  threadId: string,
  cursor?: string,
  itemsView: "summary" | "full" = "full",
): Promise<HistoryPage> {
  const page = await session.call<{
    data?: Turn[];
    nextCursor?: string | null;
  }>("thread/turns/list", {
    threadId,
    cursor: cursor ?? null,
    limit: TURN_PAGE,
    sortDirection: "desc",
    itemsView,
  });
  return {
    turns: [...(page?.data ?? [])].reverse(),
    older: page?.nextCursor ? { cursor: page.nextCursor } : null,
  };
}

export function legacyTurnPage(turns: Turn[]): HistoryPage {
  const start = Math.max(0, turns.length - TURN_PAGE);
  return {
    turns: turns.slice(start),
    older: start ? { turns: turns.slice(0, start) } : null,
  };
}

/** Read without taking the writer slot from Codex desktop or the IDE. */
export async function readThreadTurns(
  session: CodexNodeSession,
  threadId: string,
  itemsView: "summary" | "full" = "summary",
): Promise<HistoryPage> {
  try {
    return await listTurnPage(session, threadId, undefined, itemsView);
  } catch (err) {
    if (
      !(err instanceof CodexRpcError && err.code === "-32601") &&
      !/method not found|unknown method|unrecognized method|thread is not paginated|paginated_threads is not supported/i.test(
        String(err),
      )
    ) {
      throw err;
    }
    const res = await session.call<{ thread?: { turns?: Turn[] } }>(
      "thread/read",
      { threadId, includeTurns: true },
    );
    return legacyTurnPage(res?.thread?.turns ?? []);
  }
}

/** Background refresh of the session list / open session (changes made in the
 * Codex app or IDE do not reach this page as live events). */
export const AUTO_REFRESH_MS = 8000;
/** Allow for fractional scroll positions and high-DPI subpixel offsets at the bottom. */
export const STICK_PX = 24;

/** Only compared when the session's `updatedAt` moved, not on every tick. */
export function itemsEqual(a: CodexItem[], b: CodexItem[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (
      x.id !== y.id ||
      x.type !== y.type ||
      x.status !== y.status ||
      x.text !== y.text ||
      x.command !== y.command ||
      x.aggregatedOutput !== y.aggregatedOutput ||
      x.query !== y.query ||
      x[TURN_ID] !== y[TURN_ID] ||
      x.content !== y.content ||
      x.changes !== y.changes ||
      x.result !== y.result ||
      x.error !== y.error
    ) {
      return false;
    }
  }
  return true;
}

/** Flatten turns, tagging every item with its turn for process grouping. */
export function turnItems(turns: Turn[]): CodexItem[] {
  return turns.flatMap((turn) =>
    (turn.items ?? []).map((item) =>
      turn.id ? { ...item, [TURN_ID]: turn.id } : item,
    ),
  );
}

export const NO_CWD = "__none__";
