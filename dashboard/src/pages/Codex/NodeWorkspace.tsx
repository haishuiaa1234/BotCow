import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Badge,
  Button,
  Empty,
  Input,
  List,
  Select,
  Space,
  Spin,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { Plus, RefreshCw, Send, Square } from "lucide-react";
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
import ThreadItemView, { str, type CodexItem } from "./ThreadItemView";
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

export default function NodeWorkspace({ node }: { node: CodexNode }) {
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
  const [draft, setDraft] = useState("");
  const [cwd, setCwd] = useState("");
  const [sending, setSending] = useState(false);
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
      case "turn/started":
        setRunningTurn(str(asRecord(params.turn).id) || "running");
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

  const openThread = useCallback(async (id: string) => {
    const session = sessionRef.current;
    if (!session) return;
    setThreadId(id);
    setItems([]);
    setError(null);
    setRunningTurn(null);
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

  const visibleThreads = useMemo(
    () =>
      workspace === ALL_WORKSPACES
        ? threads
        : threads.filter((x) => x.cwd && remotePathWithin(x.cwd, workspace)),
    [threads, workspace],
  );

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

  const newThread = () => {
    setThreadId(null);
    setItems([]);
    setError(null);
    setRunningTurn(null);
    setLocked(false);
    setCwd(workspace === ALL_WORKSPACES ? "" : workspace);
  };

  const chooseWorkspace = (value: string) => {
    setWorkspace(value);
    if (!threadId) setCwd(value === ALL_WORKSPACES ? "" : value);
  };

  /** Take the writer slot for an existing thread; false when another client holds it. */
  const ensureWritable = async (
    session: CodexNodeSession,
    id: string,
  ): Promise<boolean> => {
    if (resumedRef.current.has(id)) return true;
    try {
      await session.call("thread/resume", { threadId: id });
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

  const send = async () => {
    const session = sessionRef.current;
    const text = draft.trim();
    if (!session || !text) return;
    setSending(true);
    setError(null);
    try {
      let id = threadId;
      if (id && !(await ensureWritable(session, id))) return;
      if (!id) {
        const res = await session.call<{ thread?: { id?: string } }>(
          "thread/start",
          cwd.trim() ? { cwd: cwd.trim() } : {},
        );
        id = res?.thread?.id ?? null;
        if (!id) throw new Error("thread/start returned no id");
        resumedRef.current.add(id);
        setThreadId(id);
        threadRef.current = id;
      }
      setItems((prev) => [
        ...prev,
        {
          id: `local-${Date.now()}`,
          type: "userMessage",
          content: [{ type: "text", text }],
        },
      ]);
      setDraft("");
      await session.call("turn/start", {
        threadId: id,
        input: [{ type: "text", text }],
      });
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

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

  if (!online) {
    return (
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
    );
  }

  const pickWorkspace = (
    <Empty
      className={styles.panelEmpty}
      description={t("codexHub.workspace.pick")}
    />
  );

  const chatPane = (
    <>
      <div className={styles.columnHead}>
        <Space size={8} wrap>
          <Text strong>
            {threadId
              ? t("codexHub.thread.current")
              : t("codexHub.thread.draft")}
          </Text>
          {threadId && (
            <Text type="secondary" copyable>
              {threadId}
            </Text>
          )}
          {!canOperate && <Tag>{t("codexHub.access.view")}</Tag>}
          {!socketOpen && (
            <Tag color="orange">{t("codexHub.node.reconnecting")}</Tag>
          )}
        </Space>
        {runningTurn && canOperate && (
          <Button
            size="small"
            danger
            icon={<Square size={12} />}
            onClick={() => void interrupt()}
          >
            {t("codexHub.thread.interrupt")}
          </Button>
        )}
      </div>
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
            <ThreadItemView key={item.id} item={item} />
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
        {runningTurn && (
          <Text type="secondary" className={styles.hint}>
            <Spin size="small" /> {t("codexHub.thread.running")}
          </Text>
        )}
        <div ref={bottomRef} />
      </div>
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
          <div className={styles.composerRow}>
            <Input.TextArea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              autoSize={{ minRows: 1, maxRows: 8 }}
              placeholder={t("codexHub.thread.inputPlaceholder")}
              onPressEnter={(e) => {
                if (!e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <Button
              type="primary"
              icon={<Send size={14} />}
              loading={sending}
              disabled={!draft.trim() || !socketOpen}
              onClick={() => void send()}
            />
          </div>
        </div>
      )}
    </>
  );

  return (
    <div className={styles.workspace}>
      <div className={styles.threadColumn}>
        <div className={styles.columnHead}>
          <Text strong>{t("codexHub.thread.title")}</Text>
          <Space size={4}>
            <Tooltip title={t("codexHub.thread.refresh")}>
              <Button
                size="small"
                type="text"
                icon={<RefreshCw size={14} />}
                onClick={() => void loadThreads()}
              />
            </Tooltip>
            {canOperate && (
              <Button
                size="small"
                icon={<Plus size={14} />}
                onClick={newThread}
              >
                {t("codexHub.thread.new")}
              </Button>
            )}
          </Space>
        </div>
        {workspaces.length > 0 && (
          <div className={styles.workspacePicker}>
            <Select
              size="small"
              value={workspace}
              onChange={chooseWorkspace}
              popupMatchSelectWidth={false}
              style={{ width: "100%" }}
              options={[
                {
                  value: ALL_WORKSPACES,
                  label: t("codexHub.workspace.all", { count: threads.length }),
                },
                ...workspaces.map((w) => ({
                  value: w.path,
                  title: w.path,
                  label: `${w.name || workspaceLabel(w.path)} (${w.count})`,
                })),
              ]}
            />
            {workspace !== ALL_WORKSPACES && (
              <Text type="secondary" ellipsis className={styles.workspacePath}>
                {workspace}
              </Text>
            )}
          </div>
        )}
        <Spin spinning={threadsLoading}>
          <List
            size="small"
            dataSource={visibleThreads}
            locale={{ emptyText: t("codexHub.thread.empty") }}
            renderItem={(thread) => {
              const pending = requests.filter(
                (r) => r.thread_id === thread.id,
              ).length;
              return (
                <List.Item
                  className={
                    thread.id === threadId
                      ? `${styles.threadItem} ${styles.threadActive}`
                      : styles.threadItem
                  }
                  onClick={() => void openThread(thread.id)}
                >
                  <div className={styles.threadText}>
                    <Badge count={pending} size="small" offset={[8, 0]}>
                      <Text ellipsis className={styles.threadName}>
                        {thread.name || thread.preview || thread.id}
                      </Text>
                    </Badge>
                    <Text type="secondary" className={styles.threadTime}>
                      {workspace === ALL_WORKSPACES && thread.cwd
                        ? `${workspaceLabel(thread.cwd)} · `
                        : ""}
                      {formatServerDateTime(
                        thread.updatedAt ?? thread.createdAt ?? 0,
                        timeZone,
                      )}
                    </Text>
                  </div>
                </List.Item>
              );
            }}
          />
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

      <div className={styles.conversation}>
        <Tabs
          size="small"
          activeKey={tab}
          onChange={(key) => setTab(key as WorkspaceTab)}
          className={styles.workspaceTabs}
          tabBarStyle={{ margin: 0, paddingInline: 12 }}
          items={[
            {
              key: "chat",
              label: t("codexHub.tab.chat"),
              children: <div className={styles.chatPane}>{chatPane}</div>,
            },
            {
              key: "files",
              label: t("codexHub.tab.files"),
              children:
                session && activeRoot ? (
                  <WorkspaceFiles
                    session={session}
                    root={activeRoot}
                    canEdit={isOwner}
                  />
                ) : (
                  pickWorkspace
                ),
            },
            {
              key: "git",
              label: t("codexHub.tab.git"),
              children:
                session && activeRoot ? (
                  <WorkspaceGit
                    session={session}
                    root={activeRoot}
                    canWrite={isOwner}
                  />
                ) : (
                  pickWorkspace
                ),
            },
            ...(isOwner
              ? [
                  {
                    key: "terminal",
                    label: t("codexHub.tab.terminal"),
                    children:
                      session && activeRoot ? (
                        <WorkspaceTerminal
                          key={activeRoot}
                          session={session}
                          root={activeRoot}
                          subscribe={subscribeProcess}
                        />
                      ) : (
                        pickWorkspace
                      ),
                  },
                ]
              : []),
          ]}
        />
      </div>
    </div>
  );
}
