/**
 * Shared Shi Xiao He mascot (served from ``dashboard/public``).
 * Prefer ``OctopEmptyMascot`` / ``EmptyState variant="mascot"`` over hardcoding.
 */
export const LUMI_MASCOT_SRC = `${
  import.meta.env.BASE_URL
}octop-mascot-empty.png`;
export const OCTOP_EMPTY_MASCOT_SRC = LUMI_MASCOT_SRC;

export type AuroraMascotVariant =
  | "welcome"
  | "thinking"
  | "connecting"
  | "empty";

const AURORA_MASCOTS: Record<AuroraMascotVariant, string> = {
  welcome: `${import.meta.env.BASE_URL}octop-mascot-empty.png`,
  thinking: `${import.meta.env.BASE_URL}octop-mascot-empty.png`,
  connecting: `${import.meta.env.BASE_URL}octop-mascot-empty.png`,
  empty: `${import.meta.env.BASE_URL}octop-mascot-empty.png`,
};

export function getAuroraMascotSrc(
  variant: AuroraMascotVariant,
): string {
  return AURORA_MASCOTS[variant];
}
