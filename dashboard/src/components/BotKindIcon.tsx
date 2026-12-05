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

export function botKindMeta(kind: BotVisualKind): {
  src: string;
  accent: string;
  labelKey: string;
} {
  if (kind === "claude") {
    return {
      src: anthropicIcon,
      accent: "#d97757",
      labelKey: "acp.runner_claude_code",
    };
  }
  if (kind === "antigravity") {
    return {
      src: geminiIcon,
      accent: "#0ea5e9",
      labelKey: "acp.runner_antigravity",
    };
  }
  return {
    src: openaiIcon,
    accent: "#6366f1",
    labelKey: "acp.runner_codex",
  };
}

export function BotKindIcon({
  kind,
  size = 18,
  alt,
}: {
  kind: BotVisualKind;
  size?: number;
  alt: string;
}) {
  const { src } = botKindMeta(kind);
  return <img src={src} alt={alt} width={size} height={size} />;
}
