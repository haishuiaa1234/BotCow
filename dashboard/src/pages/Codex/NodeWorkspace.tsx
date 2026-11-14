import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Alert,
  Badge,
  Button,
  Empty,
  Input,
  Segmented,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderTree,
  GitBranch,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  SquareTerminal,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  CodexNodeSession,
  remotePathWithin,
  type CodexNode,
  type CodexNodeAccess,
  type CodexPendingRequest,
  type CodexSessionFrame,
} from "../../api/modules/codexHub";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { message } from "@/utils/antdMessage";
import ChatComposer, {
  type CodexModel,
  type ComposerSubmit,
} from "./ChatComposer";
import FilePreview from "./FilePreview";
import ThreadItemView, { str, type CodexItem } from "./ThreadItemView";
import { PlanCard, TurnDiffCard, type TurnPlan } from "./TurnProgress";
import { parseFileRef, type FileRef } from "./chatUtils";
import WorkspaceFiles from "./WorkspaceFiles";
import WorkspaceGit from "./WorkspaceGit";
import WorkspaceTerminal, { type ProcessListener } from "./WorkspaceTerminal";
import styles from "./index.module.less";

const { Text } = Typography;

interface ThreadSummary {
  id: string;
  name?: string | null;
  preview?: string | null;
  cwd?: string | null;
  createdAt?: number;
  updatedAt?: number;
}

const ALL_WORKSPACES = "__all__";
type WorkspaceTab = "chat" | "files" | "git" | "terminal";

interface CodexProject {
  id?: string;
  name?: string | null;
  roots?: unknown[];
}

function projectRoot(project: CodexProject): string | null {
  const first = project.roots?.[0];
  if (typeof first === "string") return first;
  if (first && typeof first === "object" && "path" in first) {
    const value = (first as { path?: unknown }).path;
    return typeof value === "string" ? value : null;
  }
  return null;
}
const THREAD_PAGE = 100;

/** Last path segment, for both POSIX and Windows cwd values. */
export function workspaceLabel(cwd: string): string {
  const parts = cwd.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? cwd;
}

/** Another Codex client (IDE / desktop app) holds the thread open for writing. */
function isWriterLock(err: unknown): boolean {
  return /active writer/i.test(
    err instanceof Error ? err.message : String(err),
  );
}

type Turn = { id?: string; items?: CodexItem[] };

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

function upsert(items: CodexItem[], next: CodexItem): CodexItem[] {
  const idx = items.findIndex((i) => i.id === next.id);
  if (idx < 0) return [...items, next];
  const copy = items.slice();
  copy[idx] = { ...copy[idx], ...next };
  return copy;
}

function appendField(
  items: CodexItem[],
  itemId: string,
  type: string,
  field: string,
  delta: string,
): CodexItem[] {
  const idx = items.findIndex((i) => i.id === itemId);
  if (idx < 0) return [...items, { id: itemId, type, [field]: delta }];
  const copy = items.slice();
  const prev = copy[idx][field];
  copy[idx] = {
    ...copy[idx],
    [field]: `${typeof prev === "string" ? prev : ""}${delta}`,
  };
  return copy;
}

const APPROVAL_DECISIONS = ["accept", "acceptForSession", "decline"] as const;

const NO_CWD = "__none__";

/**
 * CloudCLI-style workbench for one machine: sidebar (machines, then projects
 * with their sessions) and a main area with Chat / Terminal / Files / Git.
 */
export default function NodeWorkspace({
  node,
  sidebarTop,
}: {
  node: CodexNode;
  sidebarTop?: ReactNode;
}) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const sessionRef = useRef<CodexNodeSession | null>(null);
  const [socketOpen, setSocketOpen] = useState(false);
  const [online, setOnline] = useState(node.online);
  const [access, setAccess] = useState<CodexNodeAccess>(node.access);
  const [isOwner, setIsOwner] = useState(false);
  const [session, setSession] = useState<CodexNodeSession | null>(null);
  const [projects, setProjects] = useState<CodexProject[]>([]);
  const [tab, setTab] = useState<WorkspaceTab>("chat");
  const [opened, setOpened] = useState<Set<WorkspaceTab>>(new Set(["chat"]));
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const processListeners = useRef(new Map<string, ProcessListener>());
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<string>(ALL_WORKSPACES);
  const [locked, setLocked] = useState(false);
  const resumedRef = useRef<Set<string>>(new Set());
  const [threadId, setThreadId] = useState<string | null>(null);
  const [items, setItems] = useState<CodexItem[]>([]);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [runningTurn, setRunningTurn] = useState<string | null>(null);
  const [requests, setRequests] = useState<CodexPendingRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [cwd, setCwd] = useState("");
  const [sending, setSending] = useState(false);
  const [models, setModels] = useState<CodexModel[]>([]);
  const [model, setModel] = useState<string | null>(null);
  const [effort, setEffort] = useState<string | null>(null);
  const [activeModel, setActiveModel] = useState<string | null>(null);
  const [activeEffort, setActiveEffort] = useState<string | null>(null);
  const [plan, setPlan] = useState<TurnPlan | null>(null);
  const [turnDiff, setTurnDiff] = useState("");
  const [preview, setPreview] = useState<FileRef | null>(null);
  const threadRef = useRef<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  threadRef.current = threadId;
  const canOperate = access === "operate";

  const onFrame = useCallback((frame: CodexSessionFrame) => {
    if (frame.op === "hello" || frame.op === "node") {
      setOnline(frame.online);
      setRequests(frame.requests ?? []);
      if (frame.access) setAccess(frame.access);
      if (frame.op === "hello") setIsOwner(!!frame.is_node_owner);
      return;
    }
    if (frame.op === "request") {
      setRequests((prev) => [
        ...prev.filter((r) => r.request_id !== frame.request_id),
        frame,
      ]);
      return;
    }
    if (frame.op === "resolved") {
      setRequests((prev) =>
        prev.filter((r) => r.request_id !== frame.request_id),
      );
      return;
    }
    if (frame.op !== "event") return;
    if (frame.method.startsWith("process/")) {
      const params = asRecord(frame.params);
      const handle = params.processHandle;
      if (typeof handle === "string") {
        processListeners.current.get(handle)?.(frame.method, params);
      }
      return;
    }
    if (frame.method === "thread/started") {
      const thread = asRecord(asRecord(frame.params).thread);
      if (typeof thread.id === "string") {
        setThreads((prev) =>
          prev.some((x) => x.id === thread.id)
            ? prev
            : [thread as unknown as ThreadSummary, ...prev],
        );
      }
      return;
    }
    if (!frame.thread_id || frame.thread_id !== threadRef.current) return;
    const params = asRecord(frame.params);
    const itemId = typeof params.itemId === "string" ? params.itemId : "";
    const delta = typeof params.delta === "string" ? params.delta : "";
    switch (frame.method) {
      case "item/started":
      case "item/completed": {
        const item = asRecord(params.item) as CodexItem;
        if (!item.id) return;
        setItems((prev) => {
          const base =
            item.type === "userMessage"
              ? prev.filter((i) => !i.id.startsWith("local-"))
              : prev;
          return upsert(base, item);
        });
        return;
      }
      case "item/agentMessage/delta":
        setItems((prev) =>
          appendField(prev, itemId, "agentMessage", "text", delta),
        );
        return;
      case "item/commandExecution/outputDelta":
        setItems((prev) =>
          appendField(
            prev,
            itemId,
            "commandExecution",
            "aggregatedOutput",
            delta,
          ),
        );
        return;
      case "item/reasoning/summaryTextDelta":
        setItems((prev) =>
          appendField(prev, itemId, "reasoning", "summaryText", delta),
        );
        return;
      case "item/plan/delta":
        setItems((prev) => appendField(prev, itemId, "plan", "text", delta));
        return;
      case "turn/plan/updated": {
        const steps = Array.isArray(params.plan) ? params.plan : [];
        setPlan({
          explanation:
            typeof params.explanation === "string" ? params.explanation : null,
          steps: steps.map((raw) => {
            const step = asRecord(raw);
            return { step: str(step.step), status: str(step.status) };
          }),
        });
        return;
      }
      case "turn/diff/updated":
        setTurnDiff(typeof params.diff === "string" ? params.diff : "");
        return;
      case "turn/started":
        setRunningTurn(str(asRecord(params.turn).id) || "running");
        setPlan(null);
        setTurnDiff("");
        return;
      case "turn/completed": {
        setRunningTurn(null);
        const turn = asRecord(params.turn);
        if (turn.status === "failed") {
          setError(str(asRecord(turn.error).message) || "turn failed");
        }
        return;
      }
      case "error":
        setError(str(asRecord(params.error).message) || "error");
        return;
      default:
        return;
    }
  }, []);

  useEffect(() => {
    const session = new CodexNodeSession(node.node_id, onFrame, setSocketOpen);
    sessionRef.current = session;
    setSession(session);
    setThreadId(null);
    setItems([]);
    setThreads([]);
    setProjects([]);
    setWorkspace(ALL_WORKSPACES);
    setTab("chat");
    setOpened(new Set(["chat"]));
    setExpanded(new Set());
    resumedRef.current = new Set();
    return () => {
      session.close();
      sessionRef.current = null;
      setSession(null);
    };
  }, [node.node_id, onFrame]);

  const loadThreads = useCallback(async (cursor?: string) => {
    const session = sessionRef.current;
    if (!session) return;
    setThreadsLoading(true);
    try {
      const res = await session.call<{
        data?: ThreadSummary[];
        nextCursor?: string | null;
      }>(
        "thread/list",
        cursor ? { limit: THREAD_PAGE, cursor } : { limit: THREAD_PAGE },
      );
      const page = res?.data ?? [];
      setThreads((prev) => {
        if (!cursor) return page;
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...page.filter((x) => !seen.has(x.id))];
      });
      setNextCursor(res?.nextCursor ?? null);
      if (!cursor) {
        // Codex projects (desktop app); older connectors lack this method.
        session
          .call<{ data?: CodexProject[] }>("project/list", {})
          .then((r) => setProjects(r?.data ?? []))
          .catch(() => setProjects([]));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setThreadsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (socketOpen && online) void loadThreads();
  }, [socketOpen, online, loadThreads]);

  useEffect(() => {
    const session = sessionRef.current;
    if (!session || !socketOpen || !online) return;
    session
      .call<{ data?: CodexModel[] }>("model/list", {})
      .then((res) => {
        const list = res?.data ?? [];
        setModels(list);
        const fallback = list.find((m) => m.isDefault);
        setActiveModel((prev) => prev ?? fallback?.model ?? null);
      })
      .catch(() => setModels([]));
  }, [socketOpen, online]);

  /** Thread settings echoed by `thread/start` / `thread/resume`. */
  const applyThreadSettings = (res: unknown) => {
    const r = asRecord(res);
    if (typeof r.model === "string") setActiveModel(r.model);
    if (typeof r.reasoningEffort === "string") {
      setActiveEffort(r.reasoningEffort);
    }
  };

  const resetTurnState = () => {
    setRunningTurn(null);
    setPlan(null);
    setTurnDiff("");
    setModel(null);
    setEffort(null);
    setActiveEffort(null);
  };

  const openThread = useCallback(async (id: string) => {
    const session = sessionRef.current;
    if (!session) return;
    setThreadId(id);
    setItems([]);
    setError(null);
    resetTurnState();
    setLocked(false);
    setItemsLoading(true);
    try {
      // Read-only snapshot: works even while the local IDE / desktop app holds
      // the thread. Resuming (taking the writer slot) waits until we send.
      const res = await session.call<{ thread?: { turns?: Turn[] } }>(
        "thread/read",
        { threadId: id, includeTurns: true },
      );
      const turns = res?.thread?.turns ?? [];
      if (threadRef.current === id) {
        setItems(turns.flatMap((turn) => turn.items ?? []));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setItemsLoading(false);
    }
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [items.length, requests.length]);

  const workspaces = useMemo(() => {
    // Codex projects first (named), then any other thread cwd (CloudCLI-style).
    const named = projects
      .map((p) => ({ path: projectRoot(p), name: p.name ?? null }))
      .filter((p): p is { path: string; name: string | null } => !!p.path);
    const byCwd = new Map<string, { count: number; latest: number }>();
    for (const x of threads) {
      if (!x.cwd || named.some((p) => remotePathWithin(x.cwd!, p.path))) {
        continue;
      }
      const cur = byCwd.get(x.cwd) ?? { count: 0, latest: 0 };
      cur.count += 1;
      cur.latest = Math.max(cur.latest, x.updatedAt ?? x.createdAt ?? 0);
      byCwd.set(x.cwd, cur);
    }
    return [
      ...named.map((p) => ({
        path: p.path,
        name: p.name,
        count: threads.filter((x) => x.cwd && remotePathWithin(x.cwd, p.path))
          .length,
      })),
      ...[...byCwd.entries()]
        .sort((a, b) => b[1].latest - a[1].latest)
        .map(([path, v]) => ({ path, name: null, count: v.count })),
    ];
  }, [threads, projects]);

  const activeRoot =
    workspace !== ALL_WORKSPACES
      ? workspace
      : threads.find((x) => x.id === threadId)?.cwd ?? null;

  const subscribeProcess = useCallback(
    (handle: string, listener: ProcessListener) => {
      processListeners.current.set(handle, listener);
      return () => {
        processListeners.current.delete(handle);
      };
    },
    [],
  );

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const match = (x: ThreadSummary) =>
      !q || `${x.name ?? ""} ${x.preview ?? ""}`.toLowerCase().includes(q);
    const out = workspaces.map((w) => ({
      path: w.path,
      label: w.name || workspaceLabel(w.path),
      threads: threads.filter(
        (x) => x.cwd && remotePathWithin(x.cwd, w.path) && match(x),
      ),
    }));
    const loose = threads.filter((x) => !x.cwd && match(x));
    if (loose.length > 0) {
      out.push({
        path: NO_CWD,
        label: t("codexHub.project.other"),
        threads: loose,
      });
    }
    return q ? out.filter((g) => g.threads.length > 0) : out;
  }, [workspaces, threads, query, t]);

  // Open the most recent project once the list first arrives.
  useEffect(() => {
    if (expanded.size === 0 && groups.length > 0) {
      setExpanded(new Set([groups[0].path]));
    }
  }, [groups, expanded.size]);

  const newThread = (path?: string) => {
    const target = path ?? (workspace === ALL_WORKSPACES ? "" : workspace);
    if (path && path !== NO_CWD) setWorkspace(path);
    setThreadId(null);
    setItems([]);
    setError(null);
    resetTurnState();
    setLocked(false);
    setTab("chat");
    setCwd(target === NO_CWD ? "" : target);
  };

  const toggleProject = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
    if (path === NO_CWD) return;
    setWorkspace(path);
    if (!threadId) setCwd(path);
  };

  const openTab = (next: WorkspaceTab) => {
    setTab(next);
    setOpened((prev) => (prev.has(next) ? prev : new Set(prev).add(next)));
  };

  /** Take the writer slot for an existing thread; false when another client holds it. */
  const ensureWritable = async (
    session: CodexNodeSession,
    id: string,
  ): Promise<boolean> => {
    if (resumedRef.current.has(id)) return true;
    try {
      applyThreadSettings(
        await session.call("thread/resume", { threadId: id }),
      );
    } catch (err) {
      if (isWriterLock(err)) {
        setLocked(true);
        return false;
      }
      throw err;
    }
    resumedRef.current.add(id);
    return true;
  };

  const forkAndContinue = async () => {
    const session = sessionRef.current;
    if (!session || !threadId) return;
    try {
      const res = await session.call<{ thread?: ThreadSummary }>(
        "thread/fork",
        { threadId },
      );
      const forked = res?.thread;
      if (!forked?.id) throw new Error("thread/fork returned no id");
      resumedRef.current.add(forked.id);
      setThreads((prev) =>
        prev.some((x) => x.id === forked.id) ? prev : [forked, ...prev],
      );
      setThreadId(forked.id);
      threadRef.current = forked.id;
      setLocked(false);
      message.success(t("codexHub.thread.forked"));
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  };

  const send = async ({ text, images }: ComposerSubmit): Promise<boolean> => {
    const session = sessionRef.current;
    if (!session || (!text && images.length === 0)) return false;
    const input = [
      ...(text ? [{ type: "text", text }] : []),
      ...images.map((url) => ({ type: "image", url })),
    ];
    setSending(true);
    setError(null);
    try {
      let id = threadId;
      if (id && !(await ensureWritable(session, id))) return false;
      if (!id) {
        const res = await session.call<{ thread?: { id?: string } }>(
          "thread/start",
          cwd.trim() ? { cwd: cwd.trim() } : {},
        );
        id = res?.thread?.id ?? null;
        if (!id) throw new Error("thread/start returned no id");
        applyThreadSettings(res);
        resumedRef.current.add(id);
        setThreadId(id);
        threadRef.current = id;
      }
      setItems((prev) => [
        ...prev,
        { id: `local-${Date.now()}`, type: "userMessage", content: input },
      ]);
      if (runningTurn && runningTurn !== "running") {
        // Like the Codex client: add input to the running turn.
        await session.call("turn/steer", {
          threadId: id,
          input,
          expectedTurnId: runningTurn,
        });
        return true;
      }
      const res = await session.call<{ turn?: { id?: string } }>("turn/start", {
        threadId: id,
        input,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
      });
      const turnId = res?.turn?.id;
      if (turnId) setRunningTurn(turnId);
      if (model) setActiveModel(model);
      if (effort) setActiveEffort(effort);
      return true;
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setSending(false);
    }
  };

  const openFile = useCallback(
    (href: string) => {
      const base =
        threads.find((x) => x.id === threadId)?.cwd ||
        cwd.trim() ||
        (workspace !== ALL_WORKSPACES ? workspace : null);
      const ref = parseFileRef(href, base);
      if (ref) setPreview(ref);
      else message.warning(t("codexHub.preview.unresolved", { path: href }));
    },
    [threads, threadId, cwd, workspace, t],
  );

  const interrupt = async () => {
    const session = sessionRef.current;
    if (!session || !threadId || !runningTurn) return;
    try {
      await session.call("turn/interrupt", { threadId, turnId: runningTurn });
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  };

  const answer = async (req: CodexPendingRequest, decision: string) => {
    const session = sessionRef.current;
    if (!session) return;
    const isApproval = req.method.endsWith("/requestApproval");
    const isElicitation = req.method === "mcpServer/elicitation/request";
    try {
      if (isApproval && req.method !== "item/permissions/requestApproval") {
        await session.respond(req.request_id, { result: { decision } });
      } else if (isElicitation) {
        await session.respond(req.request_id, {
          result: { action: "decline", content: null },
        });
      } else {
        await session.respond(req.request_id, {
          error: { code: -32000, message: "declined from Octop web" },
        });
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  };

  const visibleRequests = useMemo(
    () =>
      requests.filter(
        (r) => !r.thread_id || !threadId || r.thread_id === threadId,
      ),
    [requests, threadId],
  );

  const pickWorkspace = (
    <Empty
      className={styles.panelEmpty}
      description={t("codexHub.workspace.pick")}
    />
  );

  const chatPane = (
    <>
      <div className={styles.messages}>
        {error && (
          <Alert
            type="error"
            showIcon
            closable
            message={error}
            onClose={() => setError(null)}
          />
        )}
        {locked && (
          <Alert
            type="info"
            showIcon
            message={t("codexHub.thread.lockedTitle")}
            description={t("codexHub.thread.lockedHint")}
            action={
              canOperate ? (
                <Button size="small" onClick={() => void forkAndContinue()}>
                  {t("codexHub.thread.forkContinue")}
                </Button>
              ) : undefined
            }
          />
        )}
        <Spin spinning={itemsLoading}>
          {items.length === 0 && !itemsLoading && (
            <Text type="secondary" className={styles.hint}>
              {threadId
                ? t("codexHub.thread.noItems")
                : t("codexHub.thread.draftHint")}
            </Text>
          )}
          {items.map((item) => (
            <ThreadItemView
              key={item.id}
              item={item}
              session={session}
              onOpenFile={openFile}
            />
          ))}
        </Spin>
        {visibleRequests.map((req) => (
          <Alert
            key={req.request_id}
            type="warning"
            className={styles.approval}
            message={t("codexHub.request.title", { method: req.method })}
            description={
              <div>
                <pre className={styles.output}>
                  {str(req.params?.command) ||
                    str(req.params?.reason) ||
                    JSON.stringify(req.params, null, 2)}
                </pre>
                {canOperate ? (
                  <Space wrap>
                    {req.method.endsWith("/requestApproval") &&
                    req.method !== "item/permissions/requestApproval" ? (
                      APPROVAL_DECISIONS.map((d) => (
                        <Button
                          key={d}
                          size="small"
                          type={d === "accept" ? "primary" : "default"}
                          danger={d === "decline"}
                          onClick={() => void answer(req, d)}
                        >
                          {t(`codexHub.request.${d}`)}
                        </Button>
                      ))
                    ) : (
                      <Button
                        size="small"
                        danger
                        onClick={() => void answer(req, "decline")}
                      >
                        {t("codexHub.request.decline")}
                      </Button>
                    )}
                  </Space>
                ) : (
                  <Text type="secondary">{t("codexHub.request.viewOnly")}</Text>
                )}
              </div>
            }
          />
        ))}
        {turnDiff && <TurnDiffCard diff={turnDiff} onOpenFile={openFile} />}
        {runningTurn && (
          <Text type="secondary" className={styles.hint}>
            <Spin size="small" /> {t("codexHub.thread.running")}
          </Text>
        )}
        <div ref={bottomRef} />
      </div>
      {plan && plan.steps.length > 0 && <PlanCard plan={plan} />}
      {canOperate && (
        <div className={styles.composer}>
          {!threadId && (
            <Input
              size="small"
              value={cwd}
              onChange={(e) => setCwd(e.target.value)}
              placeholder={t("codexHub.thread.cwdPlaceholder")}
              addonBefore="cwd"
            />
          )}
          <ChatComposer
            models={models}
            model={model}
            effort={effort}
            activeModel={activeModel}
            activeEffort={activeEffort}
            onModelChange={setModel}
            onEffortChange={setEffort}
            running={!!runningTurn}
            sending={sending}
            disabled={!socketOpen}
            onSubmit={send}
            onInterrupt={() => void interrupt()}
          />
        </div>
      )}
    </>
  );

  const currentThread = threads.find((x) => x.id === threadId);
  const title = threadId
    ? currentThread?.name || currentThread?.preview || threadId
    : t("codexHub.thread.draft");
  const tabs: { value: WorkspaceTab; label: string; icon: ReactNode }[] = [
    {
      value: "chat",
      label: t("codexHub.tab.chat"),
      icon: <MessageSquare size={14} />,
    },
    ...(isOwner
      ? [
          {
            value: "terminal" as const,
            label: t("codexHub.tab.terminal"),
            icon: <SquareTerminal size={14} />,
          },
        ]
      : []),
    {
      value: "files",
      label: t("codexHub.tab.files"),
      icon: <FolderTree size={14} />,
    },
    {
      value: "git",
      label: t("codexHub.tab.git"),
      icon: <GitBranch size={14} />,
    },
  ];
  const pane = (key: WorkspaceTab, body: ReactNode) =>
    opened.has(key) ? (
      <div key={key} className={tab === key ? styles.pane : styles.paneHidden}>
        {body}
      </div>
    ) : null;

  return (
    <div className={styles.app}>
      <aside className={styles.sidebar}>
        {sidebarTop}
        <div className={styles.sideSection}>
          <div className={styles.sideHead}>
            <Text strong>{t("codexHub.project.title")}</Text>
            <Space size={2}>
              <Tooltip title={t("codexHub.thread.refresh")}>
                <Button
                  size="small"
                  type="text"
                  icon={<RefreshCw size={14} />}
                  onClick={() => void loadThreads()}
                />
              </Tooltip>
              {canOperate && online && (
                <Tooltip title={t("codexHub.thread.new")}>
                  <Button
                    size="small"
                    type="text"
                    icon={<Plus size={14} />}
                    onClick={() => newThread()}
                  />
                </Tooltip>
              )}
            </Space>
          </div>
          <Input
            size="small"
            allowClear
            prefix={<Search size={12} />}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("codexHub.project.search")}
          />
        </div>
        <div className={styles.projectTree}>
          <Spin spinning={threadsLoading}>
            {groups.length === 0 && (
              <Text type="secondary" className={styles.hint}>
                {online
                  ? t("codexHub.thread.empty")
                  : t("codexHub.node.offlineTitle")}
              </Text>
            )}
            {groups.map((g) => {
              const open = expanded.has(g.path) || !!query.trim();
              return (
                <div key={g.path} className={styles.project}>
                  <div
                    role="button"
                    tabIndex={0}
                    title={g.path === NO_CWD ? undefined : g.path}
                    className={
                      workspace === g.path
                        ? `${styles.projectHead} ${styles.projectActive}`
                        : styles.projectHead
                    }
                    onClick={() => toggleProject(g.path)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") toggleProject(g.path);
                    }}
                  >
                    {open ? (
                      <ChevronDown size={14} />
                    ) : (
                      <ChevronRight size={14} />
                    )}
                    <Folder size={14} />
                    <span className={styles.projectName}>{g.label}</span>
                    <span className={styles.projectCount}>
                      {g.threads.length}
                    </span>
                    {canOperate && online && g.path !== NO_CWD && (
                      <Button
                        size="small"
                        type="text"
                        className={styles.projectAdd}
                        icon={<Plus size={12} />}
                        onClick={(e) => {
                          e.stopPropagation();
                          newThread(g.path);
                        }}
                      />
                    )}
                  </div>
                  {open &&
                    g.threads.map((thread) => {
                      const pending = requests.filter(
                        (r) => r.thread_id === thread.id,
                      ).length;
                      return (
                        <div
                          key={thread.id}
                          role="button"
                          tabIndex={0}
                          className={
                            thread.id === threadId
                              ? `${styles.sessionItem} ${styles.sessionActive}`
                              : styles.sessionItem
                          }
                          onClick={() => {
                            if (g.path !== NO_CWD) setWorkspace(g.path);
                            setTab("chat");
                            void openThread(thread.id);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void openThread(thread.id);
                          }}
                        >
                          <MessageSquare
                            size={12}
                            className={styles.sessionIcon}
                          />
                          <div className={styles.threadText}>
                            <Badge count={pending} size="small" offset={[8, 0]}>
                              <Text ellipsis className={styles.threadName}>
                                {thread.name || thread.preview || thread.id}
                              </Text>
                            </Badge>
                            <Text
                              type="secondary"
                              className={styles.threadTime}
                            >
                              {formatServerDateTime(
                                thread.updatedAt ?? thread.createdAt ?? 0,
                                timeZone,
                              )}
                            </Text>
                          </div>
                        </div>
                      );
                    })}
                </div>
              );
            })}
            {nextCursor && (
              <Button
                type="link"
                size="small"
                block
                onClick={() => void loadThreads(nextCursor)}
              >
                {t("codexHub.thread.loadMore")}
              </Button>
            )}
          </Spin>
        </div>
      </aside>

      <main className={styles.appMain}>
        <div className={styles.mainHead}>
          <div className={styles.crumbs}>
            <Text type="secondary" className={styles.crumbMachine}>
              {node.name}
            </Text>
            {activeRoot && (
              <Tag icon={<Folder size={12} />} className={styles.crumbProject}>
                {workspaceLabel(activeRoot)}
              </Tag>
            )}
            <Text strong ellipsis className={styles.crumbTitle}>
              {tab === "chat" ? title : ""}
            </Text>
            {!canOperate && <Tag>{t("codexHub.access.view")}</Tag>}
            {!socketOpen && (
              <Tag color="orange">{t("codexHub.node.reconnecting")}</Tag>
            )}
          </div>
          <Segmented<WorkspaceTab>
            size="small"
            value={tab}
            onChange={openTab}
            options={tabs.map((x) => ({
              value: x.value,
              label: (
                <span className={styles.tabLabel}>
                  {x.icon}
                  <span>{x.label}</span>
                </span>
              ),
            }))}
          />
        </div>
        {!online ? (
          <div className={styles.workspaceEmpty}>
            <Empty
              description={
                <Space direction="vertical" size={4}>
                  <Text strong>{t("codexHub.node.offlineTitle")}</Text>
                  <Text type="secondary">{t("codexHub.node.offlineHint")}</Text>
                </Space>
              }
            />
          </div>
        ) : (
          <div className={styles.mainBody}>
            {pane("chat", <div className={styles.chatPane}>{chatPane}</div>)}
            {pane(
              "terminal",
              session && activeRoot && isOwner ? (
                <WorkspaceTerminal
                  key={activeRoot}
                  session={session}
                  root={activeRoot}
                  subscribe={subscribeProcess}
                />
              ) : (
                pickWorkspace
              ),
            )}
            {pane(
              "files",
              session && activeRoot ? (
                <WorkspaceFiles
                  session={session}
                  root={activeRoot}
                  canEdit={isOwner}
                />
              ) : (
                pickWorkspace
              ),
            )}
            {pane(
              "git",
              session && activeRoot ? (
                <WorkspaceGit
                  session={session}
                  root={activeRoot}
                  canWrite={isOwner}
                />
              ) : (
                pickWorkspace
              ),
            )}
          </div>
        )}
      </main>
      <FilePreview
        session={session}
        target={preview}
        onClose={() => setPreview(null)}
      />
    </div>
  );
}
