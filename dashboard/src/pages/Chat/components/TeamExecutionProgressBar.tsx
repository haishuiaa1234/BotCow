import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  GitBranch,
  Loader2,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import {
  BotKindIcon,
  botKindDisplayName,
  resolveBotKind,
} from "../../../components/BotKindIcon";
import type { ChatMessage } from "../hooks/sseHelpers";
import type { BotDispatchProgressItem } from "../hooks/sseHelpers";
import styles from "./TeamExecutionProgressBar.module.less";

export interface TeamAgentLookup {
  agent_id: string;
  name?: string | null;
}

export interface TeamExecutionProgressBarProps {
  hostAgentId?: string | null;
  messages: ChatMessage[];
  liveSpeakers: string[];
  botProgress: BotDispatchProgressItem[];
  agents: TeamAgentLookup[];
}

type ParticipantStatus =
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "timeout";

interface ParticipantProgress {
  key: string;
  category: "bot" | "agent";
  name: string;
  botKind?: "codex" | "claude" | "antigravity";
  status: ParticipantStatus;
  detail: string;
  worktreeBranch?: string | null;
  changedFilesCount?: number;
  elapsedMs?: number;
}

function formatElapsed(ms?: number): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function lastTurnMessages(messages: ChatMessage[]): ChatMessage[] {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  return lastUserIdx >= 0 ? messages.slice(lastUserIdx + 1) : messages;
}

function safeParseJson(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function deriveTeamExecutionProgress(
  props: TeamExecutionProgressBarProps,
): ParticipantProgress[] {
  const { hostAgentId, messages, liveSpeakers, botProgress, agents } = props;
  const hostId = (hostAgentId || "").trim();
  const agentNameById = new Map<string, string>();
  for (const a of agents) {
    if (a.agent_id) {
      agentNameById.set(a.agent_id, (a.name || "").trim() || a.agent_id);
    }
  }

  const items: ParticipantProgress[] = [];
  const seenBotNodes = new Set<string>();

  // 1. Live remote Bot progress from WS `bot_dispatch_progress` frames.
  for (const bp of botProgress) {
    seenBotNodes.add(bp.nodeId);
    const visualKind = resolveBotKind({ kind: bp.kind });
    const status: ParticipantStatus =
      bp.phase === "completed"
        ? "completed"
        : bp.phase === "failed"
        ? "failed"
        : bp.phase === "timeout"
        ? "timeout"
        : "running";
    const detail =
      status === "failed" || status === "timeout"
        ? bp.error || (status === "timeout" ? "超时已中止" : "执行失败")
        : bp.summary ||
          (bp.delta ? bp.delta.slice(0, 80) : "") ||
          (status === "completed"
            ? "已完成"
            : `${botKindDisplayName(visualKind)} 正在处理…`);
    items.push({
      key: `bot:${bp.key}`,
      category: "bot",
      name: bp.nodeName || bp.nodeId,
      botKind: visualKind,
      status,
      detail,
      worktreeBranch: bp.worktreeBranch,
      changedFilesCount: bp.changedFiles?.length ?? 0,
      elapsedMs: bp.elapsedMs,
    });
  }

  // 2. Inspect current-turn messages for:
  //    (a) fallback `dispatch_bot` tool calls (if page refreshed mid/post turn)
  //    (b) Expert Agent members participating in this turn
  const turnMsgs = lastTurnMessages(messages);
  const liveSet = new Set(liveSpeakers.map((s) => s.trim()).filter(Boolean));
  const expertMap = new Map<string, ParticipantProgress>();

  for (const msg of turnMsgs) {
    if (msg.role !== "assistant") continue;

    // Fallback for `dispatch_bot` tool calls not yet in `botProgress`
    if (msg.toolData?.name === "dispatch_bot") {
      const out = safeParseJson(msg.toolData.output);
      const args = safeParseJson(msg.toolData.arguments);
      const nodeId =
        (typeof out?.node_id === "string" && out.node_id) ||
        (typeof args?.node_id === "string" && args.node_id) ||
        "";
      if (!nodeId || !seenBotNodes.has(nodeId)) {
        const key = `bot-tool:${msg.id}`;
        const inFlight = msg.toolData.output === undefined;
        const rawStatus = typeof out?.status === "string" ? out.status : "";
        const status: ParticipantStatus = inFlight
          ? "running"
          : rawStatus === "timeout"
          ? "timeout"
          : rawStatus === "failed" || Boolean(out?.error)
          ? "failed"
          : "completed";
        const kindHint = typeof args?.kind === "string" ? args.kind : undefined;
        const visualKind = resolveBotKind({ kind: kindHint });
        const changed = Array.isArray(out?.changed_files)
          ? out.changed_files.length
          : 0;
        items.push({
          key,
          category: "bot",
          name:
            (typeof out?.node_name === "string" && out.node_name) ||
            nodeId ||
            botKindDisplayName(visualKind),
          botKind: visualKind,
          status,
          detail: inFlight
            ? `${botKindDisplayName(visualKind)} 正在处理…`
            : typeof out?.error === "string" && out.error
            ? out.error
            : "已完成",
          worktreeBranch:
            typeof out?.worktree_branch === "string"
              ? out.worktree_branch
              : null,
          changedFilesCount: changed,
          elapsedMs:
            typeof out?.elapsed_ms === "number" ? out.elapsed_ms : undefined,
        });
      }
    }

    // Track Expert Agent members (non-host speakers)
    const speaker = (msg.speakerAgentId || "").trim();
    if (!speaker || speaker === hostId || speaker.startsWith("bot:")) continue;
    const name = agentNameById.get(speaker) || speaker;
    const hasPendingHitl = Boolean(
      msg.hitlData && msg.hitlData.status === "pending",
    );
    const inFlightTool =
      msg.toolData && msg.toolData.output === undefined
        ? msg.toolData.name
        : null;
    const isRunning =
      liveSet.has(speaker) ||
      msg.status === "streaming" ||
      Boolean(inFlightTool);

    const prev = expertMap.get(speaker);
    const status: ParticipantStatus = hasPendingHitl
      ? "waiting_approval"
      : isRunning
      ? "running"
      : prev?.status === "waiting_approval"
      ? "waiting_approval"
      : "completed";
    const detail = hasPendingHitl
      ? "等待人工审批…"
      : inFlightTool
      ? `正在调用 ${inFlightTool}…`
      : isRunning
      ? "正在思考与生成…"
      : "已完成";

    expertMap.set(speaker, {
      key: `agent:${speaker}`,
      category: "agent",
      name,
      status,
      detail,
    });
  }

  // Include liveSpeakers that haven't emitted a message yet
  for (const speaker of liveSet) {
    if (!speaker || speaker === hostId || speaker.startsWith("bot:")) continue;
    if (!expertMap.has(speaker)) {
      expertMap.set(speaker, {
        key: `agent:${speaker}`,
        category: "agent",
        name: agentNameById.get(speaker) || speaker,
        status: "running",
        detail: "正在处理…",
      });
    }
  }

  return [...items, ...expertMap.values()];
}

export default function TeamExecutionProgressBar(
  props: TeamExecutionProgressBarProps,
) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(false);

  const items = useMemo(() => deriveTeamExecutionProgress(props), [props]);

  if (items.length === 0) return null;

  const runningCount = items.filter(
    (i) => i.status === "running" || i.status === "waiting_approval",
  ).length;
  const completedCount = items.filter((i) => i.status === "completed").length;

  return (
    <div
      className={styles.wrap}
      data-testid="team-execution-progress-bar"
      aria-live="polite"
    >
      <div className={styles.card}>
        <button
          type="button"
          className={styles.header}
          onClick={() => setCollapsed((v) => !v)}
          aria-expanded={!collapsed}
        >
          <span className={styles.headerLeft}>
            {runningCount > 0 ? (
              <Loader2 size={14} className={styles.spin} />
            ) : (
              <CheckCircle2 size={14} className={styles.doneIcon} />
            )}
            <span className={styles.title}>
              {t("chat.teamProgress.title", "团队执行进度")}
            </span>
            <span className={styles.counts}>
              {runningCount > 0
                ? t("chat.teamProgress.runningCount", {
                    running: runningCount,
                    total: items.length,
                    defaultValue: "{{running}} 进行中 · 共 {{total}} 个成员",
                  })
                : t("chat.teamProgress.doneCount", {
                    completed: completedCount,
                    total: items.length,
                    defaultValue: "{{completed}}/{{total}} 已完成",
                  })}
            </span>
          </span>
          {collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
        </button>

        {!collapsed && (
          <div className={styles.list}>
            {items.map((item) => {
              const elapsed = formatElapsed(item.elapsedMs);
              return (
                <div
                  key={item.key}
                  className={styles.row}
                  data-status={item.status}
                >
                  <span className={styles.avatar}>
                    {item.category === "bot" ? (
                      <BotKindIcon
                        kind={item.botKind || "codex"}
                        size={14}
                        alt=""
                      />
                    ) : (
                      <Sparkles size={14} className={styles.agentIcon} />
                    )}
                  </span>
                  <span className={styles.name} title={item.name}>
                    {item.name}
                  </span>
                  <span className={styles.roleTag}>
                    {item.category === "bot"
                      ? botKindDisplayName(item.botKind || "codex")
                      : t("chat.teamProgress.expertTag", "专家")}
                  </span>
                  <span className={styles.detail} title={item.detail}>
                    {item.detail}
                  </span>
                  {item.worktreeBranch && (
                    <span
                      className={styles.worktreeBadge}
                      title={item.worktreeBranch}
                    >
                      <GitBranch size={11} />
                      <span>{item.worktreeBranch}</span>
                      {item.changedFilesCount ? (
                        <span className={styles.filesCount}>
                          · {item.changedFilesCount} 文件
                        </span>
                      ) : null}
                    </span>
                  )}
                  <span className={styles.statusPill} data-status={item.status}>
                    {item.status === "running" && (
                      <>
                        <Loader2 size={11} className={styles.spin} />
                        <span>{t("chat.teamProgress.running", "执行中")}</span>
                      </>
                    )}
                    {item.status === "waiting_approval" && (
                      <>
                        <ShieldAlert size={11} />
                        <span>
                          {t("chat.teamProgress.waitingApproval", "待审批")}
                        </span>
                      </>
                    )}
                    {item.status === "completed" && (
                      <>
                        <CheckCircle2 size={11} />
                        <span>
                          {elapsed ||
                            t("chat.teamProgress.completed", "已完成")}
                        </span>
                      </>
                    )}
                    {item.status === "timeout" && (
                      <>
                        <Clock size={11} />
                        <span>{t("chat.teamProgress.timeout", "超时")}</span>
                      </>
                    )}
                    {item.status === "failed" && (
                      <>
                        <AlertCircle size={11} />
                        <span>{t("chat.teamProgress.failed", "失败")}</span>
                      </>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
