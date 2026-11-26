import { useCallback, useEffect, useRef, useState } from "react";
import {
  codexHubApi,
  type CodexNode,
  type CodexTeam,
} from "../../api/modules/codexHub";

const POLL_MS = 15000;

/**
 * Registered Bot machines, refreshed while the page is visible.
 */
export function useAllCodexNodes(active = true, catalog = false) {
  const [teams, setTeams] = useState<CodexTeam[]>([]);
  const [nodes, setNodes] = useState<CodexNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const request = ++latest.current;
    try {
      const list = catalog ? [] : await codexHubApi.listTeams();
      const next = catalog
        ? await codexHubApi.listBots()
        : (
            await Promise.all(
              list.map((team) => codexHubApi.listNodes(team.team_id)),
            )
          ).flat();
      if (request !== latest.current) return;
      setTeams(list);
      setNodes((prev) =>
        JSON.stringify(prev) === JSON.stringify(next) ? prev : next,
      );
      setError(null);
    } catch (err) {
      if (request === latest.current) setError(err);
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [catalog]);

  useEffect(() => {
    if (!active) return;
    void reload();
    const timer = window.setInterval(
      () => {
        if (document.visibilityState !== "hidden") void reload();
      },
      catalog ? 5000 : POLL_MS,
    );
    return () => window.clearInterval(timer);
  }, [active, catalog, reload]);

  return { teams, nodes, loading, error, reload };
}
