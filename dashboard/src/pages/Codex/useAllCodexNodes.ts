import { useCallback, useEffect, useRef, useState } from "react";
import {
  codexHubApi,
  type CodexNode,
  type CodexTeam,
} from "../../api/modules/codexHub";

const POLL_MS = 15000;

/**
 * Every Codex team of the signed-in user and the machines in them (one entry
 * per machine), refreshed while ``active`` and the page is visible.
 */
export function useAllCodexNodes(active = true) {
  const [teams, setTeams] = useState<CodexTeam[]>([]);
  const [nodes, setNodes] = useState<CodexNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const request = ++latest.current;
    try {
      const list = await codexHubApi.listTeams();
      const perTeam = await Promise.all(
        list.map((team) => codexHubApi.listNodes(team.team_id)),
      );
      if (request !== latest.current) return;
      const seen = new Set<string>();
      const next = perTeam
        .flat()
        .filter((node) => !seen.has(node.node_id) && !!seen.add(node.node_id));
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
  }, []);

  useEffect(() => {
    if (!active) return;
    void reload();
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void reload();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [active, reload]);

  return { teams, nodes, loading, error, reload };
}
