import { useCallback, useSyncExternalStore } from "react";

/**
 * Per-conversation pool of files a user picked while previewing them, offered
 * as attachments when the conversation's requirement is submitted. Paths only,
 * kept in this browser (localStorage).
 */
const PREFIX = "octop.codex.requirementPool";
const EVENT = "octop-codex-requirement-pool";
const EMPTY: string[] = [];
const cache = new Map<string, { raw: string | null; paths: string[] }>();

const keyOf = (nodeId: string, threadId: string) =>
  `${PREFIX}:${nodeId}:${threadId}`;

function load(key: string): string[] {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(key);
  } catch {
    raw = null;
  }
  const hit = cache.get(key);
  if (hit && hit.raw === raw) return hit.paths;
  let paths = EMPTY;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      paths = parsed.filter((p): p is string => typeof p === "string");
    }
  } catch {
    paths = EMPTY;
  }
  cache.set(key, { raw, paths });
  return paths;
}

function save(key: string, paths: string[]) {
  try {
    if (paths.length) window.localStorage.setItem(key, JSON.stringify(paths));
    else window.localStorage.removeItem(key);
  } catch {
    // Storage blocked: the pool just does not persist.
    cache.set(key, { raw: null, paths });
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void) {
  const onStorage = (e: StorageEvent) => {
    if (!e.key || e.key.startsWith(PREFIX)) onChange();
  };
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

export function useRequirementPool(nodeId: string, threadId: string | null) {
  const key = threadId ? keyOf(nodeId, threadId) : null;
  const paths = useSyncExternalStore(subscribe, () =>
    key ? load(key) : EMPTY,
  );
  const add = useCallback(
    (path: string) => {
      if (key && !load(key).includes(path)) save(key, [...load(key), path]);
    },
    [key],
  );
  const remove = useCallback(
    (path: string) => {
      if (key)
        save(
          key,
          load(key).filter((p) => p !== path),
        );
    },
    [key],
  );
  const clear = useCallback(() => {
    if (key) save(key, []);
  }, [key]);
  return { paths, add, remove, clear };
}
