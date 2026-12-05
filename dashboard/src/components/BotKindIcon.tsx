import anthropicIcon from "../assets/providers/anthropic.png";
import geminiIcon from "../assets/providers/gemini.png";
import openaiIcon from "../assets/providers/openai.png";

export type BotVisualKind = "codex" | "claude" | "antigravity";

export function resolveBotKind(input: {
  kind?: string | null;
  platform?: string | null;
}): BotVisualKind {
  if (input.kind === "claude" || input.platform === "claude") return "claude";
  if (input.kind === "antigravity" || input.platform === "antigravity")
    return "antigravity";
  return "codex";
}

export interface BotKindMeta {
  src: string;
  accent: string;
  gradient: string;
  softBg: string;
  border: string;
  labelKey: string;
}

export function botKindMeta(kind: BotVisualKind): BotKindMeta {
  if (kind === "claude") {
    return {
      src: anthropicIcon,
      accent: "#d97757",
      gradient: "linear-gradient(135deg, #d97757 0%, #c25e3c 100%)",
      softBg: "rgba(217, 119, 87, 0.14)",
      border: "rgba(217, 119, 87, 0.32)",
      labelKey: "acp.runner_claude_code",
    };
  }
  if (kind === "antigravity") {
    return {
      src: geminiIcon,
      accent: "#4285f4",
      gradient:
        "linear-gradient(135deg, #4285f4 0%, #8b5cf6 52%, #06b6d4 100%)",
      softBg:
        "linear-gradient(135deg, rgba(66,133,244,0.14) 0%, rgba(139,92,246,0.14) 52%, rgba(6,182,212,0.14) 100%)",
      border: "rgba(99, 102, 241, 0.32)",
      labelKey: "acp.runner_antigravity",
    };
  }
  return {
    src: openaiIcon,
    accent: "#10a37f",
    gradient: "linear-gradient(135deg, #10a37f 0%, #0d9488 100%)",
    softBg: "rgba(16, 163, 127, 0.13)",
    border: "rgba(16, 163, 127, 0.30)",
    labelKey: "acp.runner_codex",
  };
}

export function BotKindIcon({
  kind,
  size = 18,
  alt,
  framed = false,
}: {
  kind: BotVisualKind;
  size?: number;
  alt: string;
  framed?: boolean;
}) {
  const meta = botKindMeta(kind);
  const img = (
    <img
      src={meta.src}
      alt={alt}
      width={size}
      height={size}
      style={{ display: "block", objectFit: "contain" }}
    />
  );
  if (!framed) return img;
  const box = Math.round(size + 8);
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: box,
        height: box,
        borderRadius: Math.max(6, Math.round(box * 0.28)),
        background: meta.softBg,
        border: `1px solid ${meta.border}`,
        flexShrink: 0,
      }}
    >
      {img}
    </span>
  );
}

export function BotKindBadge({
  kind,
  label,
  compact = false,
}: {
  kind: BotVisualKind;
  label: string;
  compact?: boolean;
}) {
  const meta = botKindMeta(kind);
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: compact ? 4 : 5,
        padding: compact ? "1px 6px" : "2px 8px",
        borderRadius: 999,
        fontSize: compact ? 11 : 12,
        fontWeight: 500,
        lineHeight: 1.4,
        color: meta.accent,
        background: meta.softBg,
        border: `1px solid ${meta.border}`,
        whiteSpace: "nowrap",
      }}
    >
      <img
        src={meta.src}
        alt=""
        aria-hidden
        width={compact ? 11 : 12}
        height={compact ? 11 : 12}
        style={{ display: "block", objectFit: "contain" }}
      />
      <span>{label}</span>
    </span>
  );
}
