import { isRemoteShadowAgent } from "../../../utils/remoteExpert";
import { isTeamAgent } from "../../../utils/teamAgent";

/** Classic chat-nav filter under the search box. */
export type ChatNavScope = "codex" | "experts" | "teams" | "cloud";

/** Claude & Codex comes first; it needs the Codex mirror permission. */
export const CHAT_NAV_SCOPES: readonly ChatNavScope[] = [
  "codex",
  "experts",
  "teams",
  "cloud",
];

type NavAgent = {
  kind?: string | null;
  bridge?: boolean | null;
  agent_id?: string | null;
};

/**
 * Claude & Codex by default. A linked expert conversation opens its expert or
 * team tab instead.
 */
export function initialChatNavScope(
  agent: { kind?: string | null } | null | undefined,
  { routed, codex }: { routed: boolean; codex: boolean },
): ChatNavScope {
  if (codex && new URLSearchParams(window.location.search).has("codex_node"))
    return "codex";
  if (codex && !routed) return "codex";
  return agent && isTeamAgent(agent) ? "teams" : "experts";
}

/**
 * Experts include cloud experts. Teams include cloud teams.
 * Cloud is every remote shadow, expert or team.
 */
export function matchesChatNavScope(
  agent: NavAgent,
  scope: ChatNavScope,
): boolean {
  if (scope === "codex") return false;
  if (scope === "cloud") return isRemoteShadowAgent(agent);
  if (scope === "teams") return isTeamAgent(agent);
  return !isTeamAgent(agent);
}
