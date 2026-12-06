import { useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "antd";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Cpu,
  FileText,
  GitBranch,
  Loader2,
  Maximize2,
  MessageSquare,
  ShieldAlert,
  Sparkles,
  User,
} from "lucide-react";
import {
  BotKindIcon,
  botKindDisplayName,
  resolveBotKind,
} from "../../../components/BotKindIcon";
import type {
  BotDispatchProgressItem,
  ChatMessage,
  OrcaDagRunSnapshot,
  OrcaDagTaskProgress,
} from "../hooks/sseHelpers";
import styles from "./TeamExecutionProgressBar.module.less";

export interface TeamAgentLookup {
  agent_id: string;
  name?: string | null;
}

export interface TeamExecutionProgressBarProps {
  hostAgentId?: string | null;
  hostName?: string | null;
  isStreaming: boolean;
  thinkingStartedAt?: number | null;
  messages: ChatMessage[];
  liveSpeakers: string[];
  botProgress: BotDispatchProgressItem[];
  orcaDagRun?: OrcaDagRunSnapshot | null;
  agents: TeamAgentLookup[];
  /** "banner" renders as top sticky strip; "dock" renders as compact cards inside the right-side Task Progress panel. */
  variant?: "banner" | "dock";
}

type ParticipantStatus =
  | "pending"
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "blocked"
  | "circuit_broken"
  | "timeout";

export interface ParticipantProgress {
  key: string;
  category: "host" | "bot" | "agent";
  name: string;
  taskTitle?: string | null;
  botKind?: "codex" | "claude" | "antigravity";
  status: ParticipantStatus;
  detail: string;
  resultText?: string | null;
  dagTaskId?: string;
  dependsOn?: string[];
  responsibleName?: string | null;
  attempts?: number;
  maxRetries?: number;
  worktreeBranch?: string | null;
  changedFilesCount?: number;
  elapsedMs?: number;
}

function summarizeTaskTitle(raw: unknown, maxLen = 72): string | null {
  if (typeof raw !== "string") return null;
  const firstLine =
    raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) || "";
  if (!firstLine) return null;
  const compact = firstLine.replace(/\s+/g, " ");
  return compact.length > maxLen ? `${compact.slice(0, maxLen)}…` : compact;
}

function lastUserQuestion(
  messages: ChatMessage[],
  fallbackGoal?: string | null,
): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "user") {
      const text =
        typeof messages[i].content === "string"
          ? messages[i].content.trim()
          : "";
      if (text) return text;
    }
  }
  const goal = (fallbackGoal || "").trim();
  return goal || null;
}

function extractToolTextResult(rawOutput: unknown): string | null {
  if (typeof rawOutput !== "string") return null;
  const trimmed = rawOutput.trim();
  if (!trimmed) return null;
  const parsed = safeParseJson(trimmed);
  if (parsed) {
    for (const key of ["result", "reply", "output", "content", "error"]) {
      const val = parsed[key];
      if (typeof val === "string" && val.trim()) {
        return val.trim();
      }
    }
  }
  return trimmed;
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

function extractOrcaDagFromMessages(
  turnMsgs: ChatMessage[],
): OrcaDagRunSnapshot | null {
  for (let i = turnMsgs.length - 1; i >= 0; i -= 1) {
    const msg = turnMsgs[i];
    if (msg.role !== "assistant" || msg.toolData?.name !== "orca_run_dag") {
      continue;
    }
    const out = safeParseJson(msg.toolData.output);
    const args = safeParseJson(msg.toolData.arguments);
    const source = out ?? args;
    if (!source) continue;
    const rawTasks = Array.isArray(source.tasks) ? source.tasks : [];
    if (rawTasks.length === 0) continue;
    const inFlight = msg.toolData.output === undefined;
    const tasks: OrcaDagTaskProgress[] = [];
    for (const item of rawTasks) {
      if (!item || typeof item !== "object") continue;
      const t = item as Record<string, unknown>;
      const id = typeof t.id === "string" ? t.id.trim() : "";
      if (!id) continue;
      const rawStatus =
        typeof t.status === "string"
          ? t.status
          : inFlight
          ? "running"
          : "completed";
      const status: OrcaDagTaskProgress["status"] =
        rawStatus === "pending" ||
        rawStatus === "ready" ||
        rawStatus === "running" ||
        rawStatus === "completed" ||
        rawStatus === "failed" ||
        rawStatus === "blocked" ||
        rawStatus === "circuit_broken"
          ? rawStatus
          : "pending";
      tasks.push({
        id,
        title:
          typeof t.title === "string" && t.title.trim() ? t.title.trim() : id,
        targetType: t.target_type === "agent" ? "agent" : "bot",
        dependsOn: Array.isArray(t.depends_on)
          ? t.depends_on.filter((x): x is string => typeof x === "string")
          : [],
        status,
        attempts: typeof t.attempts === "number" ? t.attempts : 0,
        maxRetries: typeof t.max_retries === "number" ? t.max_retries : 0,
        assignedName:
          typeof t.assigned_name === "string"
            ? t.assigned_name
            : typeof t.target_id === "string"
            ? t.target_id
            : null,
        assignedKind:
          typeof t.assigned_kind === "string"
            ? t.assigned_kind
            : typeof t.kind === "string"
            ? t.kind
            : null,
        responsibleName:
          typeof t.responsible_name === "string" ? t.responsible_name : null,
        liveSummary: typeof t.live_summary === "string" ? t.live_summary : null,
        output:
          typeof t.output === "string" && t.output.trim()
            ? t.output.trim()
            : null,
        error: typeof t.error === "string" ? t.error : null,
        worktreeBranch:
          typeof t.worktree_branch === "string" ? t.worktree_branch : null,
        changedFiles: Array.isArray(t.changed_files)
          ? t.changed_files.filter((x): x is string => typeof x === "string")
          : [],
        elapsedMs: typeof t.elapsed_ms === "number" ? t.elapsed_ms : undefined,
      });
    }
    if (tasks.length === 0) continue;
    const rawRunStatus =
      typeof source.status === "string"
        ? source.status
        : inFlight
        ? "running"
        : "completed";
    const status: OrcaDagRunSnapshot["status"] =
      rawRunStatus === "running" ||
      rawRunStatus === "completed" ||
      rawRunStatus === "failed" ||
      rawRunStatus === "partial"
        ? rawRunStatus
        : "completed";
    return {
      runId:
        (typeof source.run_id === "string" && source.run_id) || `msg:${msg.id}`,
      goal: typeof source.goal === "string" ? source.goal : "",
      status,
      tasks,
    };
  }
  // Fallback for persisted codex-host Orca DAG markdown summary after page reload
  for (let i = turnMsgs.length - 1; i >= 0; i -= 1) {
    const msg = turnMsgs[i];
    if (msg.role !== "assistant" || typeof msg.content !== "string") continue;
    const head = msg.content.match(
      /###\s*Orca DAG 执行结果\s*\(`([^`]+)`,\s*状态:\s*`([^`]+)`\)/,
    );
    if (!head) continue;
    const tasks: OrcaDagTaskProgress[] = [];
    const lines = msg.content.split(/\r?\n/);
    const bulletRe =
      /^-\s*\*\*\[([^\]]+)\]\s*([^*]+?)\*\*\s*\(`([^`]+)`(?:[^)]*?负责人:\s*([^·`)]+))?(?:[^)]*?分支:\s*`([^`]+)`)?[^)]*\)/;
    for (let idx = 0; idx < lines.length; idx += 1) {
      const m = lines[idx].match(bulletRe);
      if (!m) continue;
      const rawStatus = m[3].trim();
      const status: OrcaDagTaskProgress["status"] =
        rawStatus === "pending" ||
        rawStatus === "ready" ||
        rawStatus === "running" ||
        rawStatus === "completed" ||
        rawStatus === "failed" ||
        rawStatus === "blocked" ||
        rawStatus === "circuit_broken"
          ? rawStatus
          : "completed";
      const bodyLines: string[] = [];
      let nextIdx = idx + 1;
      while (nextIdx < lines.length && !bulletRe.test(lines[nextIdx])) {
        if (/^###\s/.test(lines[nextIdx])) break;
        if (lines[nextIdx].startsWith("  ") || lines[nextIdx].trim() === "") {
          bodyLines.push(lines[nextIdx].replace(/^  /, ""));
          nextIdx += 1;
        } else {
          break;
        }
      }
      const outputText = bodyLines.join("\n").trim() || null;
      tasks.push({
        id: m[1].trim(),
        title: m[2].trim(),
        targetType: "bot",
        dependsOn: [],
        status,
        attempts: 1,
        maxRetries: 1,
        responsibleName: m[4]?.trim() || null,
        output: outputText,
        worktreeBranch: m[5]?.trim() || null,
      });
    }
    if (tasks.length > 0) {
      return {
        runId: head[1],
        goal: "",
        status:
          head[2] === "running" || head[2] === "failed" || head[2] === "partial"
            ? head[2]
            : "completed",
        tasks,
      };
    }
  }
  return null;
}

export function deriveTeamExecutionProgress(
  props: TeamExecutionProgressBarProps,
): ParticipantProgress[] {
  const {
    hostAgentId,
    hostName,
    isStreaming,
    messages,
    liveSpeakers,
    botProgress,
    orcaDagRun,
    agents,
  } = props;
  const hostId = (hostAgentId || "").trim();
  const agentNameById = new Map<string, string>();
  for (const a of agents) {
    if (a.agent_id) {
      agentNameById.set(a.agent_id, (a.name || "").trim() || a.agent_id);
    }
  }

  const turnMsgs = lastTurnMessages(messages);
  const resolvedDag = orcaDagRun ?? extractOrcaDagFromMessages(turnMsgs);

  // 0. If an Orca DAG run is active/present in this turn (live or persisted in tool output),
  //    show its structured multi-subtask progress!
  if (resolvedDag && resolvedDag.tasks.length > 0) {
    return resolvedDag.tasks.map((task) => {
      const visualKind =
        task.targetType === "bot"
          ? resolveBotKind({ kind: task.assignedKind })
          : undefined;
      const mappedStatus: ParticipantStatus =
        task.status === "ready" ? "running" : task.status;
      const workerLabel =
        task.assignedName ||
        (task.targetType === "bot" ? "自动路由 Bot" : "专家成员");
      const detail =
        task.error ||
        (task.status === "pending"
          ? task.dependsOn.length
            ? `等待上游 ${task.dependsOn.join(", ")}`
            : "排队中…"
          : task.status === "ready"
          ? `${workerLabel} · 已就绪，即将派发…`
          : task.status === "running"
          ? task.liveSummary
            ? `${workerLabel} · ${task.liveSummary}`
            : `${workerLabel} 执行中…`
          : task.status === "completed"
          ? `${workerLabel} 已完成`
          : task.status === "blocked"
          ? "上游失败已阻塞"
          : task.status === "circuit_broken"
          ? `${workerLabel} 重试耗尽已熔断`
          : `${workerLabel} 执行失败`);
      const resultText =
        (typeof task.output === "string" && task.output.trim()) ||
        (typeof task.error === "string" && task.error.trim()) ||
        null;
      return {
        key: `dag:${resolvedDag.runId}:${task.id}`,
        category: task.targetType === "bot" ? "bot" : "agent",
        name: workerLabel,
        taskTitle: task.title,
        botKind: visualKind,
        status: mappedStatus,
        detail,
        resultText,
        dagTaskId: task.id,
        dependsOn: task.dependsOn,
        responsibleName: task.responsibleName,
        attempts: task.attempts,
        maxRetries: task.maxRetries,
        worktreeBranch: task.worktreeBranch,
        changedFilesCount: task.changedFiles?.length ?? 0,
        elapsedMs: task.elapsedMs,
      };
    });
  }

  // Index dispatch_bot tool calls by node_id so live botProgress rows can also show taskTitle & resultText
  const botToolMetaByNode = new Map<
    string,
    { taskTitle: string | null; resultText: string | null }
  >();
  for (const msg of turnMsgs) {
    if (msg.role !== "assistant" || msg.toolData?.name !== "dispatch_bot") {
      continue;
    }
    const out = safeParseJson(msg.toolData.output);
    const args = safeParseJson(msg.toolData.arguments);
    const nodeId =
      (typeof out?.node_id === "string" && out.node_id) ||
      (typeof args?.node_id === "string" && args.node_id) ||
      "";
    if (!nodeId) continue;
    botToolMetaByNode.set(nodeId, {
      taskTitle: summarizeTaskTitle(args?.title ?? args?.task),
      resultText: extractToolTextResult(msg.toolData.output),
    });
  }

  const botItems: ParticipantProgress[] = [];
  const seenBotNodes = new Set<string>();

  // 1. Live remote Bot progress from WS `bot_dispatch_progress` frames.
  for (const bp of botProgress) {
    seenBotNodes.add(bp.nodeId);
    const toolMeta = botToolMetaByNode.get(bp.nodeId);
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
    const resultText =
      toolMeta?.resultText ||
      (status === "failed" || status === "timeout" ? bp.error || null : null);
    botItems.push({
      key: `bot:${bp.key}`,
      category: "bot",
      name: bp.nodeName || bp.nodeId,
      taskTitle: toolMeta?.taskTitle ?? null,
      botKind: visualKind,
      status,
      detail,
      resultText,
      worktreeBranch: bp.worktreeBranch,
      changedFilesCount: bp.changedFiles?.length ?? 0,
      elapsedMs: bp.elapsedMs,
    });
  }

  // 2. Inspect current-turn messages for:
  //    (a) `dispatch_bot` tool calls (immediate visibility + reload fallback)
  //    (b) `ask_agent` tool calls (immediate visibility before expert emits tokens)
  //    (c) Expert Agent members participating in this turn
  const liveSet = new Set(liveSpeakers.map((s) => s.trim()).filter(Boolean));
  const expertMap = new Map<string, ParticipantProgress>();
  let hostActiveTool: string | null = null;

  for (const msg of turnMsgs) {
    if (msg.role !== "assistant") continue;

    // Track host's own in-flight tool (e.g. bot_list, ask_agent, dispatch_bot)
    const msgSpeaker = (msg.speakerAgentId || "").trim();
    if (
      (!msgSpeaker || msgSpeaker === hostId) &&
      msg.toolData?.name &&
      msg.toolData.output === undefined
    ) {
      hostActiveTool = msg.toolData.name;
    }

    // Fallback / immediate visibility for `dispatch_bot` tool calls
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
        const taskTitle = summarizeTaskTitle(args?.title ?? args?.task);
        const resultText = extractToolTextResult(msg.toolData.output);
        botItems.push({
          key,
          category: "bot",
          name:
            (typeof out?.node_name === "string" && out.node_name) ||
            nodeId ||
            botKindDisplayName(visualKind),
          taskTitle,
          botKind: visualKind,
          status,
          detail: inFlight
            ? `${botKindDisplayName(visualKind)} 派发执行中…`
            : typeof out?.error === "string" && out.error
            ? out.error
            : "已完成",
          resultText,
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

    // Immediate visibility for `ask_agent` tool calls before member emits first chunk
    if (msg.toolData?.name === "ask_agent") {
      const args = safeParseJson(msg.toolData.arguments);
      const targetId =
        (typeof args?.agent_id === "string" && args.agent_id.trim()) ||
        (typeof args?.to_agent_id === "string" && args.to_agent_id.trim()) ||
        (typeof args?.target_agent_id === "string" &&
          args.target_agent_id.trim()) ||
        (typeof args?.member === "string" && args.member.trim()) ||
        "";
      if (targetId && targetId !== hostId) {
        const inFlight = msg.toolData.output === undefined;
        const prev = expertMap.get(targetId);
        const taskTitle =
          summarizeTaskTitle(
            args?.title ?? args?.question ?? args?.task ?? args?.message,
          ) ?? prev?.taskTitle;
        const toolResult = extractToolTextResult(msg.toolData.output);
        expertMap.set(targetId, {
          key: `agent:${targetId}`,
          category: "agent",
          name: agentNameById.get(targetId) || targetId,
          taskTitle,
          status: prev?.status ?? (inFlight ? "running" : "completed"),
          detail: prev?.detail ?? (inFlight ? "已派发，等待响应…" : "已完成"),
          resultText: prev?.resultText || toolResult,
        });
      }
    }

    // Track Expert Agent members & Codex Host Bots (non-host speakers)
    if (!msgSpeaker || msgSpeaker === hostId || msgSpeaker.startsWith("bot:")) {
      continue;
    }
    if (msgSpeaker.startsWith("codex:")) {
      const nodeId = msgSpeaker.slice("codex:".length);
      const isRunning = liveSet.has(msgSpeaker) || msg.status === "streaming";
      const contentText =
        typeof msg.content === "string" ? msg.content.trim() : "";
      if (!seenBotNodes.has(nodeId)) {
        seenBotNodes.add(nodeId);
        botItems.push({
          key: `codex-host:${nodeId}`,
          category: "bot",
          name: (hostName || "").trim() || nodeId,
          taskTitle: summarizeTaskTitle(lastUserQuestion(messages)),
          botKind: "codex",
          status: isRunning ? "running" : "completed",
          detail: isRunning ? "主持 Bot 正在处理…" : "已完成",
          resultText: contentText || null,
        });
      }
      continue;
    }
    const name = agentNameById.get(msgSpeaker) || msgSpeaker;
    const hasPendingHitl = Boolean(
      msg.hitlData && msg.hitlData.status === "pending",
    );
    const inFlightTool =
      msg.toolData && msg.toolData.output === undefined
        ? msg.toolData.name
        : null;
    const isRunning =
      liveSet.has(msgSpeaker) ||
      msg.status === "streaming" ||
      Boolean(inFlightTool);

    const prev = expertMap.get(msgSpeaker);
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
    const msgContent =
      !msg.toolData && typeof msg.content === "string"
        ? msg.content.trim()
        : "";
    const mergedResult = msgContent
      ? prev?.resultText && !prev.resultText.includes(msgContent)
        ? `${prev.resultText}\n\n${msgContent}`
        : msgContent
      : prev?.resultText ?? null;

    expertMap.set(msgSpeaker, {
      key: `agent:${msgSpeaker}`,
      category: "agent",
      name,
      taskTitle: prev?.taskTitle ?? null,
      status,
      detail,
      resultText: mergedResult,
    });
  }

  // Include liveSpeakers that haven't emitted a message yet
  for (const speaker of liveSet) {
    if (
      !speaker ||
      speaker === hostId ||
      speaker.startsWith("bot:") ||
      speaker.startsWith("codex:")
    ) {
      continue;
    }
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

  const memberItems = [...botItems, ...expertMap.values()];

  // 3. Second-0 Host coordinator row:
  //    Show immediately when the team turn starts streaming (before any bot/expert
  //    is dispatched), or while the host is wrapping up after members finish.
  const hostStreaming =
    isStreaming || (hostId ? liveSet.has(hostId) : false) || liveSet.has("");
  const anyMemberRunning = memberItems.some(
    (m) => m.status === "running" || m.status === "waiting_approval",
  );

  if (hostStreaming && (memberItems.length === 0 || !anyMemberRunning)) {
    const coordinatorName =
      (hostName || "").trim() ||
      (hostId ? agentNameById.get(hostId) : "") ||
      "团队主持人";
    const detail =
      memberItems.length > 0
        ? "正在汇总成员结果…"
        : hostActiveTool
        ? `正在调度 (${hostActiveTool})…`
        : "正在分析任务并调度成员…";
    return [
      {
        key: `host:${hostId || "coordinator"}`,
        category: "host",
        name: coordinatorName,
        status: "running",
        detail,
      },
      ...memberItems,
    ];
  }

  return memberItems;
}

export default function TeamExecutionProgressBar(
  props: TeamExecutionProgressBarProps,
) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(false);
  const [questionExpanded, setQuestionExpanded] = useState(false);
  const [expandedResults, setExpandedResults] = useState<
    Record<string, boolean>
  >({});
  const [modalItem, setModalItem] = useState<ParticipantProgress | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const items = useMemo(() => deriveTeamExecutionProgress(props), [props]);
  const questionText = useMemo(
    () => lastUserQuestion(props.messages, props.orcaDagRun?.goal),
    [props.messages, props.orcaDagRun?.goal],
  );
  const isLongQuestion = Boolean(
    questionText && (questionText.length > 72 || questionText.includes("\n")),
  );

  // Reset question expansion when switching to a new user prompt
  useEffect(() => {
    setQuestionExpanded(false);
  }, [questionText]);

  const runningCount = items.filter(
    (i) => i.status === "running" || i.status === "waiting_approval",
  ).length;
  const completedCount = items.filter((i) => i.status === "completed").length;

  // Auto-expand when a new execution wave starts (0 -> >0 running)
  const prevRunningRef = useRef(0);
  useEffect(() => {
    if (runningCount > 0 && prevRunningRef.current === 0) {
      setCollapsed(false);
    }
    prevRunningRef.current = runningCount;
  }, [runningCount]);

  if (items.length === 0) return null;

  const toggleResult = (key: string) => {
    setExpandedResults((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleCopyResult = (key: string, text: string) => {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((cur) => (cur === key ? null : cur));
    }, 1500);
  };

  return (
    <div
      className={styles.banner}
      data-variant={props.variant ?? "banner"}
      data-testid="team-execution-progress-bar"
      aria-live="polite"
    >
      <div className={styles.inner}>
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
            {(props.orcaDagRun || items.some((i) => Boolean(i.dagTaskId))) && (
              <span className={styles.dagBadge}>Orca DAG</span>
            )}
            <span className={styles.counts}>
              {runningCount > 0
                ? t("chat.teamProgress.runningCount", {
                    running: runningCount,
                    total: items.length,
                    defaultValue: "{{running}} 进行中 · 共 {{total}} 项",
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

        {!collapsed && questionText && (
          <div
            className={styles.questionBox}
            data-testid="team-progress-question"
          >
            <MessageSquare size={12} className={styles.questionIcon} />
            <div
              className={`${styles.questionText} ${
                questionExpanded ? styles.questionExpanded : ""
              }`}
              title={questionText}
            >
              {questionText}
            </div>
            {isLongQuestion && (
              <button
                type="button"
                className={styles.questionToggle}
                onClick={() => setQuestionExpanded((v) => !v)}
              >
                {questionExpanded
                  ? t("chat.teamProgress.collapseQuestion", "收起")
                  : t("chat.teamProgress.expandQuestion", "展开")}
              </button>
            )}
          </div>
        )}

        {!collapsed && (
          <div className={styles.list}>
            {items.map((item) => {
              const elapsed = formatElapsed(item.elapsedMs);
              const isResultExpanded = Boolean(expandedResults[item.key]);
              const hasResult = Boolean(item.resultText);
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
                    ) : item.category === "host" ? (
                      <Cpu size={14} className={styles.hostIcon} />
                    ) : (
                      <Sparkles size={14} className={styles.agentIcon} />
                    )}
                  </span>
                  {item.dagTaskId && (
                    <span className={styles.dagTaskId}>{item.dagTaskId}</span>
                  )}
                  <span className={styles.name} title={item.name}>
                    {item.name}
                  </span>
                  {item.dependsOn && item.dependsOn.length > 0 && (
                    <span className={styles.depHint}>
                      ← {item.dependsOn.join(", ")}
                    </span>
                  )}
                  <span
                    className={styles.roleTag}
                    data-category={item.category}
                  >
                    {item.category === "bot"
                      ? botKindDisplayName(item.botKind || "codex")
                      : item.category === "host"
                      ? t("chat.teamProgress.hostTag", "调度")
                      : t("chat.teamProgress.expertTag", "专家")}
                  </span>
                  {item.taskTitle && (
                    <span
                      className={styles.taskTitle}
                      title={item.taskTitle}
                      data-testid="team-progress-task-title"
                    >
                      {item.taskTitle}
                    </span>
                  )}
                  <span className={styles.detail} title={item.detail}>
                    {item.detail}
                  </span>
                  {item.responsibleName && (
                    <span
                      className={styles.ownerBadge}
                      data-alert={
                        item.status === "failed" ||
                        item.status === "circuit_broken" ||
                        item.status === "timeout"
                          ? "true"
                          : "false"
                      }
                      title={`${t(
                        "chat.teamProgress.responsible",
                        "负责人",
                      )}: ${item.responsibleName}`}
                    >
                      <User size={11} />
                      <span>
                        {t("chat.teamProgress.responsible", "负责人")}:{" "}
                        {item.responsibleName}
                      </span>
                    </span>
                  )}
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
                    {item.status === "pending" && (
                      <>
                        <Clock size={11} />
                        <span>{t("chat.teamProgress.pending", "排队中")}</span>
                      </>
                    )}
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
                    {item.status === "blocked" && (
                      <>
                        <AlertCircle size={11} />
                        <span>{t("chat.teamProgress.blocked", "已阻塞")}</span>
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
                    {item.status === "circuit_broken" && (
                      <>
                        <AlertCircle size={11} />
                        <span>
                          {t("chat.teamProgress.circuitBroken", "已熔断")}
                        </span>
                      </>
                    )}
                    {item.status === "failed" && (
                      <>
                        <AlertCircle size={11} />
                        <span>{t("chat.teamProgress.failed", "失败")}</span>
                      </>
                    )}
                  </span>
                  {hasResult && (
                    <button
                      type="button"
                      className={styles.resultToggleBtn}
                      aria-expanded={isResultExpanded}
                      onClick={() => toggleResult(item.key)}
                    >
                      <FileText size={11} />
                      <span>
                        {isResultExpanded
                          ? t("chat.teamProgress.hideResult", "收起结果")
                          : t("chat.teamProgress.viewResult", "查看结果")}
                      </span>
                      {isResultExpanded ? (
                        <ChevronUp size={11} />
                      ) : (
                        <ChevronDown size={11} />
                      )}
                    </button>
                  )}
                  {hasResult && isResultExpanded && (
                    <div
                      className={styles.resultPanel}
                      data-testid={`team-progress-result-${item.key}`}
                    >
                      <div className={styles.resultToolbar}>
                        <button
                          type="button"
                          className={styles.resultToolbarBtn}
                          onClick={() =>
                            handleCopyResult(item.key, item.resultText || "")
                          }
                        >
                          {copiedKey === item.key ? (
                            <Check size={11} />
                          ) : (
                            <Copy size={11} />
                          )}
                          <span>
                            {copiedKey === item.key
                              ? t("chat.teamProgress.copied", "已复制")
                              : t("chat.teamProgress.copyResult", "复制")}
                          </span>
                        </button>
                        <button
                          type="button"
                          className={styles.resultToolbarBtn}
                          onClick={() => setModalItem(item)}
                        >
                          <Maximize2 size={11} />
                          <span>
                            {t("chat.teamProgress.fullView", "完整视图")}
                          </span>
                        </button>
                      </div>
                      <div className={styles.resultContent}>
                        {item.resultText}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      <Modal
        open={Boolean(modalItem)}
        onCancel={() => setModalItem(null)}
        footer={null}
        width={780}
        destroyOnClose
        title={
          modalItem ? (
            <div className={styles.modalHeader}>
              <span className={styles.modalTitleName}>{modalItem.name}</span>
              {modalItem.dagTaskId && (
                <span className={styles.dagTaskId}>{modalItem.dagTaskId}</span>
              )}
              {modalItem.taskTitle && (
                <span className={styles.modalTaskTitle}>
                  {modalItem.taskTitle}
                </span>
              )}
              <button
                type="button"
                className={styles.resultToolbarBtn}
                onClick={() =>
                  handleCopyResult(
                    `modal:${modalItem.key}`,
                    modalItem.resultText || "",
                  )
                }
              >
                {copiedKey === `modal:${modalItem.key}` ? (
                  <Check size={12} />
                ) : (
                  <Copy size={12} />
                )}
                <span>
                  {copiedKey === `modal:${modalItem.key}`
                    ? t("chat.teamProgress.copied", "已复制")
                    : t("chat.teamProgress.copyAll", "复制全部")}
                </span>
              </button>
            </div>
          ) : null
        }
      >
        <div
          className={styles.modalResultBody}
          data-testid="team-progress-modal-result"
        >
          {modalItem?.resultText}
        </div>
      </Modal>
    </div>
  );
}
