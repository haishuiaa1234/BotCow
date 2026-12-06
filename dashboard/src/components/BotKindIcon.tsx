import { useId } from "react";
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
  accent: string;
  gradient: string;
  softBg: string;
  border: string;
  labelKey: string;
}

export function botKindDisplayName(kind: BotVisualKind): string {
  if (kind === "claude") return "Claude";
  if (kind === "antigravity") return "Antigravity";
  return "Codex";
}

export function botKindMeta(kind: BotVisualKind): BotKindMeta {
  if (kind === "claude") {
    return {
      accent: "#d97757",
      gradient: "linear-gradient(135deg, #d97757 0%, #c25e3c 100%)",
      softBg: "rgba(217, 119, 87, 0.14)",
      border: "rgba(217, 119, 87, 0.32)",
      labelKey: "acp.runner_claude_code",
    };
  }
  if (kind === "antigravity") {
    return {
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
    accent: "#10a37f",
    gradient: "linear-gradient(135deg, #10a37f 0%, #0d9488 100%)",
    softBg: "rgba(16, 163, 127, 0.13)",
    border: "rgba(16, 163, 127, 0.30)",
    labelKey: "acp.runner_codex",
  };
}

/** Anthropic Claude terracotta sunburst spark. */
function ClaudeSparkSvg({ size, alt }: { size: number; alt: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      role={alt ? "img" : undefined}
      aria-label={alt || undefined}
      aria-hidden={alt ? undefined : true}
      style={{ display: "block", flexShrink: 0 }}
    >
      <path
        d="M12 2.25L13.35 8.15L17.9 4.15L15.3 9.55L21.35 8.95L16.15 12L21.35 15.05L15.3 14.45L17.9 19.85L13.35 15.85L12 21.75L10.65 15.85L6.1 19.85L8.7 14.45L2.65 15.05L7.85 12L2.65 8.95L8.7 9.55L6.1 4.15L10.65 8.15L12 2.25Z"
        fill="#D97757"
      />
    </svg>
  );
}

/** Google Gemini aurora 4-point sparkle. */
function GeminiSparkSvg({ size, alt }: { size: number; alt: string }) {
  const gradId = useId();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      role={alt ? "img" : undefined}
      aria-label={alt || undefined}
      aria-hidden={alt ? undefined : true}
      style={{ display: "block", flexShrink: 0 }}
    >
      <defs>
        <linearGradient
          id={gradId}
          x1="2"
          y1="2"
          x2="22"
          y2="22"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#4285F4" />
          <stop offset="52%" stopColor="#8B5CF6" />
          <stop offset="100%" stopColor="#06B6D4" />
        </linearGradient>
      </defs>
      <path
        d="M12 1.75C12.55 7.45 16.55 11.45 22.25 12C16.55 12.55 12.55 16.55 12 22.25C11.45 16.55 7.45 12.55 1.75 12C7.45 11.45 11.45 7.45 12 1.75Z"
        fill={`url(#${gradId})`}
      />
    </svg>
  );
}

function BotGlyph({
  kind,
  size,
  alt,
}: {
  kind: BotVisualKind;
  size: number;
  alt: string;
}) {
  if (kind === "claude") return <ClaudeSparkSvg size={size} alt={alt} />;
  if (kind === "antigravity") return <GeminiSparkSvg size={size} alt={alt} />;
  return (
    <img
      src={openaiIcon}
      alt={alt}
      width={size}
      height={size}
      style={{
        display: "block",
        objectFit: "contain",
        borderRadius: Math.max(3, Math.round(size * 0.22)),
      }}
    />
  );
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
  const glyph = <BotGlyph kind={kind} size={size} alt={alt} />;
  if (!framed) return glyph;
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
      {glyph}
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
      <BotGlyph kind={kind} size={compact ? 12 : 13} alt="" />
      <span>{label}</span>
    </span>
  );
}

export function botKindSegmentOptions() {
  const items: Array<{ value: BotVisualKind; text: string }> = [
    { value: "codex", text: "Codex Bot" },
    { value: "claude", text: "Claude Bot" },
    { value: "antigravity", text: "Antigravity Bot" },
  ];
  return items.map(({ value, text }) => ({
    value,
    label: (
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
        }}
      >
        <BotGlyph kind={value} size={14} alt="" />
        <span>{text}</span>
      </span>
    ),
  }));
}
