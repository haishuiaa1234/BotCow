import { useCallback, useRef, useState, type RefObject } from "react";
import type { CodexNodeSession } from "../../api/modules/codexHub";

interface Page<T> {
  items: T[];
  nextCursor: string | null;
  loading: boolean;
  error: string | null;
}

export function mergeById<T extends { id: string }>(first: T[], rest: T[]) {
  const seen = new Set(first.map(({ id }) => id));
  return [...first, ...rest.filter(({ id }) => !seen.has(id))];
}

export function usePagedCodexList<T extends { id: string }>(
  sessionRef: RefObject<CodexNodeSession>,
  method: "project/list" | "thread/list",
) {
  const [pages, setPages] = useState<Record<string, Page<T>>>({});
  const requests = useRef(new Map<string, object>());

  const clear = useCallback((key?: string) => {
    if (key === undefined) {
      requests.current.clear();
      setPages({});
      return;
    }
    requests.current.delete(key);
    setPages((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const load = useCallback(
    async (
      key: string,
      params: Record<string, unknown>,
      cursor?: string,
      background = false,
    ) => {
      const session = sessionRef.current;
      if (!session || requests.current.has(key)) return;
      const request = {};
      requests.current.set(key, request);
      const isCurrent = () =>
        session === sessionRef.current && requests.current.get(key) === request;
      if (!background) {
        setPages((prev) => ({
          ...prev,
          [key]: {
            items: prev[key]?.items ?? [],
            nextCursor: prev[key]?.nextCursor ?? null,
            loading: true,
            error: null,
          },
        }));
      }
      try {
        const res = await session.call<{
          data?: T[];
          nextCursor?: string | null;
        }>(method, { ...params, ...(cursor ? { cursor } : {}) });
        if (!isCurrent()) return;
        const items = res?.data ?? [];
        const nextCursor = res?.nextCursor || null;
        setPages((prev) => {
          const prior = prev[key];
          const cached = prior?.items ?? [];
          return {
            ...prev,
            [key]: {
              items: cursor
                ? mergeById(cached, items)
                : background && nextCursor
                ? mergeById(items, cached)
                : items,
              nextCursor:
                background && prior && nextCursor
                  ? prior.nextCursor
                  : nextCursor,
              loading: false,
              error: null,
            },
          };
        });
        return items;
      } catch (err) {
        if (!background && isCurrent()) {
          setPages((prev) => ({
            ...prev,
            [key]: {
              ...prev[key],
              loading: false,
              error: err instanceof Error ? err.message : String(err),
            },
          }));
        }
      } finally {
        if (requests.current.get(key) === request) requests.current.delete(key);
      }
    },
    [method, sessionRef],
  );

  return { pages, load, clear };
}
