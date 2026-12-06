import {
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useRequest } from "ahooks";
import {
  Alert,
  Badge,
  Button,
  Dropdown,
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
  ArrowDown,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderTree,
  FlaskConical,
  GitBranch,
  GitFork,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  SquareTerminal,
  Upload,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";
import type { VerifiedToolPackage } from "../PublishedTools/PublishToolModal";
import {
  codexHubApi,
  CodexNodeSession,
  CodexRpcError,
  joinRemotePath,
  remotePathWithin,
  type CodexNode,
  type CodexNodeAccess,
  type CodexRequirement,
  type CodexPendingRequest,
  type CodexSessionFrame,
  type CodexShareLookup,
} from "../../api/modules/codexHub";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import {
  toolDevelopmentsApi,
  type ToolDevelopment,
} from "../../api/modules/publishedTools";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { userCan } from "../../utils/permissions";
import { message } from "@/utils/antdMessage";
import {
  imApi,
  type MarkdownReference,
  type MarkdownSelection,
} from "../../api/modules/im";
import { AnswerQuestions } from "../Messages/AnswerQuestions";
import { imStore, useImEnabled } from "../../context/imStore";
import { contextLines, encodeMentions } from "../../utils/imMessages";
import { apiErrorMessage } from "../../utils/apiError";
import { discussionDock, useDiscussionDock } from "../Messages/dockStore";
import { modal } from "@/utils/antdModal";
import { ExpertQuestion, useExpertQuestions } from "./ExpertQuestions";
import ChatComposer, {
  type CollaborationRecipient,
  type CodexModel,
  type ComposerSubmit,
  type FileMatch,
  type SlashCommandName,
  type UploadFile,
} from "./ChatComposer";
import { downloadCodexFile } from "./downloadFile";
import {
  BotKindBadge,
  BotKindIcon,
  botKindDisplayName,
  botKindMeta,
  resolveBotKind,
} from "../../components/BotKindIcon";
import { ShareBadge } from "./MachineSwitcher";
import RequestCard, { type RequestAnswer } from "./RequestCard";
import { SessionShareControls, useBotShareState } from "./SessionShareControls";
import ThreadItemView, {
  TURN_ID,
  str,
  userMessageText,
  type CodexItem,
  type UserMessageAction,
} from "./ThreadItemView";
import CodexProcessSummary, {
  codexProcessKey,
  isCodexProcessItem,
  processIsStreaming,
} from "./CodexProcessSummary";
import { PlanCard, TurnDiffCard, type TurnPlan } from "./TurnProgress";
import DiscussionButton from "../Messages/DiscussionButton";
import {
  type ExpertAnswerTarget,
  type GroupAnswerTarget,
} from "../Messages/taskNavigation";
import CollaborationProgress from "../Messages/CollaborationProgress";
import { codexChat } from "./codexChat";
import DiscussionDock from "../Messages/DiscussionDock";
import ThreadRequirement from "./ThreadRequirement";
import RequirementBadge from "./RequirementBadge";
import RequirementPoolButton from "./RequirementPoolButton";
import {
  contextLeftPercent,
  dataUrlBase64,
  parseFileRef,
  toTokenUsage,
  UPLOAD_DIR,
  uploadedFilesNote,
  uploadFileName,
  type FileRef,
  type TokenUsageInfo,
} from "./chatUtils";
import WorkingDirectoryPicker from "./WorkingDirectoryPicker";
import NewToolModal from "./NewToolModal";
import MyTools from "./MyTools";
import type { ProcessListener } from "./WorkspaceTerminal";
import { mergeById, usePagedCodexList } from "./usePagedCodexList";
import styles from "./index.module.less";

const { Text } = Typography;
const FilePreview = lazy(() => import("./FilePreview"));
const WorkspaceFiles = lazy(() => import("./WorkspaceFiles"));
const WorkspaceGit = lazy(() => import("./WorkspaceGit"));
const WorkspaceTerminal = lazy(() => import("./WorkspaceTerminal"));
const PublishAgentModal = lazy(() => import("./PublishAgentModal"));
const PublishToolModal = lazy(
  () => import("../PublishedTools/PublishToolModal"),
);

interface ThreadSummary {
  id: string;
  projectId?: string | null;
  name?: string | null;
  preview?: string | null;
  cwd?: string | null;
  createdAt?: number;
  updatedAt?: number;
}

const ALL_WORKSPACES = "__all__";
type WorkspaceTab = "chat" | "files" | "git" | "terminal";

interface CodexProject {
  id: string;
  name?: string | null;
  roots?: unknown[];
  recencyAt?: number | null;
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
const projectParams = { limit: 10, sortKey: "recencyAt" };
const recentParams = { limit: 25, sortKey: "updated_at", useStateDbOnly: true };
const PROJECT_THREAD_PAGE = 5;
const TURN_PAGE = 20;

function sortThreads(a: ThreadSummary, b: ThreadSummary) {
  return (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0);
}

function projectKey(id: string) {
  return `project:${id}`;
}

function toolProjectId(developmentId: string) {
  return "tool-development:" + developmentId;
}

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

export type Turn = { id?: string; items?: CodexItem[]; itemsView?: string };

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
  turnId?: string,
): CodexItem[] {
  const idx = items.findIndex((i) => i.id === itemId);
  if (idx < 0) {
    return [
      ...items,
      {
        id: itemId,
        type,
        [field]: delta,
        ...(turnId ? { [TURN_ID]: turnId } : {}),
      },
    ];
  }
  const copy = items.slice();
  const prev = copy[idx][field];
  copy[idx] = {
    ...copy[idx],
    [field]: `${typeof prev === "string" ? prev : ""}${delta}`,
    ...(turnId && typeof copy[idx][TURN_ID] !== "string"
      ? { [TURN_ID]: turnId }
      : {}),
  };
  return copy;
}

type OlderHistory = { cursor: string } | { turns: Turn[] };
type HistoryPage = { turns: Turn[]; older: OlderHistory | null };

async function listTurnPage(
  session: CodexNodeSession,
  threadId: string,
  cursor?: string,
  itemsView: "summary" | "full" = "full",
): Promise<HistoryPage> {
  const page = await session.call<{
    data?: Turn[];
    nextCursor?: string | null;
  }>("thread/turns/list", {
    threadId,
    cursor: cursor ?? null,
    limit: TURN_PAGE,
    sortDirection: "desc",
    itemsView,
  });
  return {
    turns: [...(page?.data ?? [])].reverse(),
    older: page?.nextCursor ? { cursor: page.nextCursor } : null,
  };
}

function legacyTurnPage(turns: Turn[]): HistoryPage {
  const start = Math.max(0, turns.length - TURN_PAGE);
  return {
    turns: turns.slice(start),
    older: start ? { turns: turns.slice(0, start) } : null,
  };
}

/** Read without taking the writer slot from Codex desktop or the IDE. */
async function readThreadTurns(
  session: CodexNodeSession,
  threadId: string,
  itemsView: "summary" | "full" = "summary",
): Promise<HistoryPage> {
  try {
    return await listTurnPage(session, threadId, undefined, itemsView);
  } catch (err) {
    if (
      !(err instanceof CodexRpcError && err.code === "-32601") &&
      !/method not found|unknown method|unrecognized method|thread is not paginated|paginated_threads is not supported/i.test(
        String(err),
      )
    ) {
      throw err;
    }
    const res = await session.call<{ thread?: { turns?: Turn[] } }>(
      "thread/read",
      { threadId, includeTurns: true },
    );
    return legacyTurnPage(res?.thread?.turns ?? []);
  }
}

/** Background refresh of the session list / open session (changes made in the
 * Codex app or IDE do not reach this page as live events). */
export const AUTO_REFRESH_MS = 8000;
/** Allow for fractional scroll positions and high-DPI subpixel offsets at the bottom. */
const STICK_PX = 24;

/** Only compared when the session's `updatedAt` moved, not on every tick. */
function itemsEqual(a: CodexItem[], b: CodexItem[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (
      x.id !== y.id ||
      x.type !== y.type ||
      x.status !== y.status ||
      x.text !== y.text ||
      x.command !== y.command ||
      x.aggregatedOutput !== y.aggregatedOutput ||
      x.query !== y.query ||
      x[TURN_ID] !== y[TURN_ID] ||
      x.content !== y.content ||
      x.changes !== y.changes ||
      x.result !== y.result ||
      x.error !== y.error
    ) {
      return false;
    }
  }
  return true;
}

/** Flatten turns, tagging every item with its turn for process grouping. */
export function turnItems(turns: Turn[]): CodexItem[] {
  return turns.flatMap((turn) =>
    (turn.items ?? []).map((item) =>
      turn.id ? { ...item, [TURN_ID]: turn.id } : item,
    ),
  );
}

const NO_CWD = "__none__";

/**
 * CloudCLI-style workbench for one machine: sidebar (machines, then projects
 * with their sessions) and a main area with Chat / Terminal / Files / Git.
 */
/** A thread to open on arrival (just forked from a shared session). */
export interface InitialThread {
  id: string;
  name: string | null;
  cwd: string | null;
  /** An existing thread (opened from a link) rather than one just forked. */
  existing?: boolean;
}

function WorkspaceSidebar({
  target,
  children,
}: {
  target?: HTMLElement | null;
  children: ReactNode;
}) {
  if (target === undefined)
    return <aside className={styles.sidebar}>{children}</aside>;
  return target ? createPortal(children, target) : null;
}

export default function NodeWorkspace({
  node,
  sidebarTop,
  sidebarTarget,
  onSidebarChatSelect,
  initialThread,
  initialDevelopment,
  shareRequestId,
  newChatNonce,
  useCatalogAccess = false,
  onViewShare,
  isVisible = true,
}: {
  node: CodexNode;
  sidebarTop?: ReactNode;
  /** Omit for the standalone rail, or pass null while the machine is collapsed. */
  sidebarTarget?: HTMLElement | null;
  onSidebarChatSelect?: () => void;
  initialThread?: InitialThread | null;
  initialDevelopment?: ToolDevelopment;
  shareRequestId?: string | null;
  newChatNonce?: number;
  useCatalogAccess?: boolean;
  /** Show a shared session in the shared-sessions view. */
  onViewShare?: (shareId: string) => void;
  isVisible?: boolean;
}) {
  const { t } = useTranslation();
  const isAntigravitySidecar =
    node.platform === "antigravity" &&
    node.codex_version === "antigravity-sidecar";
  const user = useCurrentUser();
  const [markdownRef, setMarkdownRef] = useState<MarkdownReference | null>(
    null,
  );
  const [collaborationQuote, setCollaborationQuote] = useState<{
    text: string;
  } | null>(null);
  const [publishingAgentThread, setPublishingAgentThread] = useState<string>();
  const [toolAction, setToolAction] = useState<{
    action: "test" | "publish";
    development?: ToolDevelopment;
    cwd: string;
    threadId: string | null;
  }>();
  const [testedPackages, setTestedPackages] = useState<
    Record<string, VerifiedToolPackage | undefined>
  >({});
  const navigate = useNavigate();
  const canUsePool = userCan(user, "codex_file_pool");
  const canDiscuss = userCan(user, "codex_discussion");
  const canPublishTool = userCan(user, "tool_publish");
  const canPublishAgent = userCan(user, "codex_publish_agent");
  const canPublishKnowledge = userCan(user, "knowledge_bases");
  const canPublishSkill = userCan(user, "skill_packages");
  const canUseMyTools = canPublishTool && userCan(user, "codex_hub");
  const [creatingTool, setCreatingTool] = useState(false);
  const [draftDevelopment, setDraftDevelopment] =
    useState<ToolDevelopment | null>(null);
  const pendingDevelopmentThread = useRef<{
    developmentId: string;
    id: string;
  } | null>(null);
  const initialDevelopmentRef = useRef<ToolDevelopment>();
  const {
    data: developments,
    error: developmentsError,
    mutate: setDevelopments,
  } = useRequest(toolDevelopmentsApi.list, {
    ready: isVisible && canUseMyTools,
    refreshOnWindowFocus: true,
  });
  const rememberDevelopment = (tool: ToolDevelopment) =>
    setDevelopments((items) => [
      tool,
      ...(items ?? []).filter(
        (item) => item.development_id !== tool.development_id,
      ),
    ]);
  const nodeDevelopments = useMemo(
    () => (developments ?? []).filter((tool) => tool.node_id === node.node_id),
    [developments, node.node_id],
  );
  const nodeDevelopmentsRef = useRef(nodeDevelopments);
  nodeDevelopmentsRef.current = nodeDevelopments;
  const publishOptions = [
    {
      key: "agent",
      label: t("codexHub.actions.publishKind.agent"),
      allowed: canPublishAgent,
    },
    {
      key: "knowledge",
      label: t("codexHub.actions.publishKind.knowledge"),
      allowed: canPublishKnowledge,
    },
    {
      key: "skill",
      label: t("codexHub.actions.publishKind.skill"),
      allowed: canPublishSkill,
    },
    {
      key: "tool",
      label: t("codexHub.actions.publishKind.tool"),
      allowed: canPublishTool,
    },
  ]
    .filter((item) => item.allowed)
    .map(({ key, label }) => ({ key, label }));
  const timeZone = useServerTimezone();
  const sessionRef = useRef<CodexNodeSession | null>(null);
  const [socketOpen, setSocketOpen] = useState(false);
  const [online, setOnline] = useState(node.online);
  const [access, setAccess] = useState<CodexNodeAccess>(node.access);
  const [isOwner, setIsOwner] = useState(false);
  const [canDeleteDirectories, setCanDeleteDirectories] = useState(false);
  const [workspaceRoots, setWorkspaceRoots] = useState<string[]>([]);
  const [session, setSession] = useState<CodexNodeSession | null>(null);
  const {
    pages: projectPages,
    load: loadProjects,
    clear: clearProjectPage,
  } = usePagedCodexList<CodexProject>(sessionRef, "project/list");
  const {
    pages: threadPages,
    load: loadThreads,
    clear: clearThreadPage,
  } = usePagedCodexList<ThreadSummary>(sessionRef, "thread/list");
  const [tab, setTab] = useState<WorkspaceTab>("chat");
  const [opened, setOpened] = useState<Set<WorkspaceTab>>(new Set(["chat"]));
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const processListeners = useRef(new Map<string, ProcessListener>());
  const [localThreads, setLocalThreads] = useState<ThreadSummary[]>([]);
  const [requirements, setRequirements] = useState<
    Record<string, CodexRequirement>
  >({});
  const requirementsRequest = useRef({ id: 0 });
  const incomingRequirements = useMemo(
    () => Object.values(requirements).filter((req) => req.incoming_handoff),
    [requirements],
  );
  const [workspace, setWorkspace] = useState<string>(ALL_WORKSPACES);
  const [sideView, setSideView] = useState<"projects" | "recent">("projects");
  const search = query.trim();
  const searchKey = `search:${search}`;
  const projectPage = projectPages.projects;
  const recentPage = threadPages.recent;
  const listPage = search ? threadPages[searchKey] : recentPage;
  const projectCursor = projectPage?.nextCursor;
  const listCursor = listPage?.nextCursor;
  const ready = isVisible && socketOpen && online;
  // The machine-wide listing can scan session files. Give the project's first
  // page priority, then use the shared list to pick up older unassigned chats.
  const canLoadRecent =
    sideView === "recent" ||
    Array.from(expanded).some((id) => {
      const page = threadPages[projectKey(id)];
      return page && !page.loading;
    });
  const isListed = useCallback(
    (thread: ThreadSummary) =>
      !node.visible_thread_ids || node.visible_thread_ids.includes(thread.id),
    [node.visible_thread_ids],
  );
  const threads = useMemo(() => {
    const summaries = Object.values(threadPages).flatMap(({ items }) => items);
    const toolThreads = nodeDevelopments.flatMap<ThreadSummary>(
      ({ thread_id, name, cwd }) =>
        thread_id ? [{ id: thread_id, name, cwd }] : [],
    );
    return Array.from(
      new Map(
        [
          ...incomingRequirements.map<ThreadSummary>((req) => ({
            id: req.thread_id,
            name: `${req.number} · ${req.title}`,
            cwd: req.handoff?.cwd,
          })),
          ...toolThreads,
          ...localThreads,
          ...summaries,
          ...(recentPage?.items ?? []),
        ].map((thread) => [thread.id, thread]),
      ).values(),
    ).filter(isListed);
  }, [
    incomingRequirements,
    nodeDevelopments,
    localThreads,
    threadPages,
    recentPage,
    isListed,
  ]);
  const [locked, setLocked] = useState(false);
  const resumedRef = useRef<Set<string>>(new Set());
  const [threadId, setThreadId] = useState<string | null>(null);
  const [items, setItems] = useState<CodexItem[]>([]);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [historyView, setHistoryView] = useState<
    "summary" | "loading" | "full" | null
  >(null);
  const [olderHistory, setOlderHistory] = useState<OlderHistory | null>(null);
  const [olderLoading, setOlderLoading] = useState(false);
  const historyRequest = useRef(0);
  const messagesRef = useRef<HTMLDivElement>(null);
  const prependAnchor = useRef<{ height: number; top: number } | null>(null);
  const [runningTurn, setRunningTurn] = useState<string | null>(null);
  const runningTurnRef = useRef<string | null>(null);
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
  const [usage, setUsage] = useState<TokenUsageInfo | null>(null);
  const [prefill, setPrefill] = useState<{
    text: string;
    seq: number;
    append?: boolean;
  } | null>(null);
  const [shareInfo, setShareInfo] = useState<CodexShareLookup | null>(null);
  const initialRef = useRef<InitialThread | null>(null);
  const deferredHistory = useRef(false);
  const blockedThread = useRef<string | null>(null);
  const threadRef = useRef<string | null>(null);
  const messageItemsRef = useRef<HTMLDivElement>(null);
  // Auto-refresh bookkeeping: whether the reader follows the bottom, the
  // last `updatedAt` already shown per thread, and what must not be disturbed.
  const stickRef = useRef(true);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const scrollToBottom = useCallback(() => {
    const el = messagesRef.current;
    stickRef.current = true;
    setShowScrollBottom(false);
    if (!el) return;
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, []);
  useEffect(() => {
    setShowScrollBottom(false);
  }, [threadId]);
  const seenUpdateRef = useRef(new Map<string, number | null>());
  const threadsRef = useRef<ThreadSummary[]>([]);
  const itemsRef = useRef<CodexItem[]>([]);
  const busyRef = useRef(false);
  threadsRef.current = threads;
  itemsRef.current = items;
  const shareThreadId = threadId ?? initialThread?.id ?? null;
  const sharing = useBotShareState(node, shareThreadId);
  const machineAccess = useCatalogAccess ? node.access : access;
  const canOperateMachine = machineAccess === "operate";
  const activeDevelopment = threadId
    ? nodeDevelopments.find((tool) => tool.thread_id === threadId)
    : draftDevelopment;
  const catalogScope = JSON.stringify([
    node.node_id,
    node.access,
    node.visible_thread_ids,
  ]);
  const previousCatalogScope = useRef(catalogScope);
  useLayoutEffect(() => {
    if (previousCatalogScope.current === catalogScope) return;
    previousCatalogScope.current = catalogScope;
    clearProjectPage();
    clearThreadPage();
  }, [catalogScope, clearProjectPage, clearThreadPage]);
  const hasShareState = Boolean(sharing.state);
  const denied =
    !!shareThreadId &&
    !isOwner &&
    (sharing.state ? !sharing.state.permission : !canOperateMachine);
  const selectedToolId = denied ? undefined : activeDevelopment?.development_id;
  const permission = sharing.state?.permission;
  const canOperate =
    !denied &&
    (sharing.state
      ? permission === "chat" || permission === "owner"
      : canOperateMachine);
  const messagingEnabled = useImEnabled();
  const imEnabled = messagingEnabled && canDiscuss;
  const experts = useExpertQuestions(
    node.node_id,
    messagingEnabled && !denied && isVisible ? threadId : null,
    user?.id,
  );
  const [nativeJump, setNativeJump] = useState<GroupAnswerTarget>();
  const jumpAttempt = useRef<{
    target: GroupAnswerTarget;
    page: OlderHistory | "summary";
  }>();
  const [expertFocus, setExpertFocus] = useState<ExpertAnswerTarget>();
  const dock = useDiscussionDock();
  const collaborationOpen =
    imEnabled &&
    dock?.target.kind === "codex_collaboration" &&
    dock.target.threadId === threadId &&
    dock.target.nodeId === node.node_id;

  const onFrame = useCallback((frame: CodexSessionFrame) => {
    if (frame.op === "hello" || frame.op === "node") {
      // A completed turn may have been missed while either socket was offline.
      resumedRef.current.clear();
      setOnline(frame.online);
      setRequests(frame.requests ?? []);
      setCanDeleteDirectories(Number(frame.info?.connector) >= 7);
      const roots = frame.info?.workspace_roots;
      setWorkspaceRoots(
        Array.isArray(roots)
          ? roots.filter(
              (root): root is string => typeof root === "string" && !!root,
            )
          : [],
      );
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
        setLocalThreads((prev) =>
          prev.some((x) => x.id === thread.id)
            ? prev
            : [thread as unknown as ThreadSummary, ...prev],
        );
      }
      return;
    }
    if (frame.method === "turn/completed" && frame.thread_id) {
      resumedRef.current.delete(frame.thread_id);
    }
    if (!frame.thread_id || frame.thread_id !== threadRef.current) return;
    const params = asRecord(frame.params);
    const itemId = typeof params.itemId === "string" ? params.itemId : "";
    const delta = typeof params.delta === "string" ? params.delta : "";
    const eventTurnId =
      typeof params.turnId === "string"
        ? params.turnId
        : runningTurnRef.current ?? undefined;
    switch (frame.method) {
      case "item/started":
      case "item/completed": {
        const raw = asRecord(params.item) as CodexItem;
        if (!raw.id) return;
        const item = eventTurnId ? { ...raw, [TURN_ID]: eventTurnId } : raw;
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
          appendField(prev, itemId, "agentMessage", "text", delta, eventTurnId),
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
            eventTurnId,
          ),
        );
        return;
      case "item/reasoning/summaryTextDelta":
        setItems((prev) =>
          appendField(
            prev,
            itemId,
            "reasoning",
            "summaryText",
            delta,
            eventTurnId,
          ),
        );
        return;
      case "item/plan/delta":
        setItems((prev) =>
          appendField(prev, itemId, "plan", "text", delta, eventTurnId),
        );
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
      case "thread/tokenUsage/updated":
        setUsage(toTokenUsage(params));
        return;
      case "turn/diff/updated":
        setTurnDiff(typeof params.diff === "string" ? params.diff : "");
        return;
      case "turn/started":
        runningTurnRef.current = str(asRecord(params.turn).id) || "running";
        setRunningTurn(runningTurnRef.current);
        setPlan(null);
        setTurnDiff("");
        return;
      case "turn/completed": {
        runningTurnRef.current = null;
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
    ++historyRequest.current;
    threadRef.current = null;
    setPublishingAgentThread(undefined);
    setToolAction(undefined);
    setThreadId(null);
    setItems([]);
    setLocalThreads([]);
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

  const loadRequirements = useCallback(async () => {
    const request = ++requirementsRequest.current.id;
    try {
      const list = await codexHubApi.listRequirements(node.node_id);
      if (request === requirementsRequest.current.id)
        setRequirements(Object.fromEntries(list.map((r) => [r.thread_id, r])));
    } catch {
      // Keep received workspaces visible if a background refresh fails.
    }
  }, [node.node_id]);
  useEffect(() => {
    setRequirements({});
  }, [node.node_id]);
  useEffect(() => {
    if (!isVisible) return;
    const requests = requirementsRequest.current;
    void loadRequirements();
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadRequirements();
    }, AUTO_REFRESH_MS);
    return () => {
      ++requests.id;
      window.clearInterval(timer);
    };
  }, [isVisible, loadRequirements]);
  const requirementChanged = useCallback((req: CodexRequirement) => {
    setRequirements((prev) => ({ ...prev, [req.thread_id]: req }));
  }, []);
  const requirementWithdrawn = useCallback((id: string) => {
    setRequirements((prev) => {
      const { [id]: _gone, ...rest } = prev;
      return rest;
    });
  }, []);

  useEffect(() => {
    if (ready && !projectPage) void loadProjects("projects", projectParams);
  }, [ready, projectPage, loadProjects]);

  useEffect(() => {
    if (ready && canLoadRecent && !search && !recentPage)
      void loadThreads("recent", recentParams);
  }, [ready, canLoadRecent, search, recentPage, loadThreads]);

  useEffect(() => {
    if (!ready || !search) return;
    const timer = window.setTimeout(() => {
      void loadThreads(searchKey, { ...recentParams, searchTerm: search });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      clearThreadPage(searchKey);
    };
  }, [ready, search, searchKey, catalogScope, loadThreads, clearThreadPage]);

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

  const resetTurnState = useCallback(() => {
    runningTurnRef.current = null;
    setRunningTurn(null);
    setPlan(null);
    setTurnDiff("");
    setModel(null);
    setEffort(null);
    setActiveEffort(null);
    setUsage(null);
  }, []);

  const fillToolPrompt = useCallback(
    (tool: ToolDevelopment) => {
      setPrefill({
        seq: Date.now(),
        text: t("toolDevelopment.prompt", {
          name: tool.name,
          kind: t("toolDevelopment.kinds." + tool.kind),
          sources: tool.data_sources
            .map((source) => t("toolDevelopment.sources." + source))
            .join(" · "),
          template: t("toolDevelopment.presets.template." + tool.template_id),
          templateInstructions: t(
            "toolDevelopment.templateInstructions." + tool.template_id,
          ),
          sample: t("toolDevelopment.presets.sample." + tool.sample_id),
          fixture: JSON.stringify(tool.fixture, null, 2),
        }),
      });
    },
    [t],
  );

  const openThread = useCallback(
    async (id: string, loadHistory = true) => {
      const session = sessionRef.current;
      if (!session) return;
      const request = ++historyRequest.current;
      const isCurrent = () =>
        session === sessionRef.current &&
        request === historyRequest.current &&
        id === threadRef.current;
      threadRef.current = id;
      setDraftDevelopment(null);
      setPrefill(null);
      setPublishingAgentThread(undefined);
      setThreadId(id);
      setItems([]);
      setHistoryView(null);
      setOlderHistory(null);
      setOlderLoading(false);
      prependAnchor.current = null;
      setError(null);
      resetTurnState();
      setLocked(false);
      setItemsLoading(loadHistory);
      if (!loadHistory) return;
      if (!threadsRef.current.some((thread) => thread.id === id)) {
        // A direct link can open a conversation outside the loaded sidebar pages.
        void session
          .call<{ thread?: ThreadSummary }>("thread/read", { threadId: id })
          .then(({ thread }) => {
            if (isCurrent() && thread?.id === id) {
              setLocalThreads((prev) => mergeById([thread], prev));
            }
          })
          .catch(() => undefined);
      }
      try {
        const page = await readThreadTurns(session, id);
        if (!isCurrent()) return;
        if (!page.turns.length) {
          const tool = nodeDevelopmentsRef.current.find(
            (item) => item.thread_id === id && !item.tool_id,
          );
          if (tool) fillToolPrompt(tool);
        }
        setHistoryView(
          page.turns.some((turn) => turn.itemsView === "summary")
            ? "summary"
            : null,
        );
        setItems((live) => {
          const history = turnItems(page.turns);
          const known = new Set(history.map(({ id }) => id));
          return [...history, ...live.filter(({ id }) => !known.has(id))];
        });
        setOlderHistory(page.older);
        stickRef.current = true;
        seenUpdateRef.current.set(
          id,
          threadsRef.current.find((x) => x.id === id)?.updatedAt ?? null,
        );
      } catch (err) {
        if (isCurrent())
          setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (request === historyRequest.current) setItemsLoading(false);
      }
    },
    [fillToolPrompt, resetTurnState],
  );

  const loadExecutionDetails = useCallback(async () => {
    const session = sessionRef.current;
    if (!session || !threadId || historyView !== "summary" || olderLoading)
      return;
    const request = historyRequest.current;
    const isCurrent = () =>
      session === sessionRef.current &&
      request === historyRequest.current &&
      threadId === threadRef.current;
    setHistoryView("loading");
    setError(null);
    try {
      const page = await readThreadTurns(session, threadId, "full");
      if (!isCurrent()) return;
      const full = turnItems(page.turns);
      const loadedIds = new Set(full.map(({ id }) => id));
      const loadedTurns = new Set(page.turns.map(({ id }) => id));
      setItems((current) => {
        const remaining = current.filter(({ id }) => !loadedIds.has(id));
        const firstMatch = remaining.findIndex(
          (item) =>
            typeof item[TURN_ID] === "string" && loadedTurns.has(item[TURN_ID]),
        );
        const firstLoaded = current.findIndex(({ id }) => loadedIds.has(id));
        const insertAt =
          firstLoaded < 0
            ? firstMatch < 0
              ? remaining.length
              : firstMatch
            : firstLoaded;
        return [
          ...remaining.slice(0, insertAt),
          ...full,
          ...remaining.slice(insertAt),
        ];
      });
      setHistoryView("full");
    } catch (err) {
      if (isCurrent()) {
        setError(err instanceof Error ? err.message : String(err));
        setHistoryView("summary");
      }
    }
  }, [threadId, historyView, olderLoading]);

  const loadOlderHistory = useCallback(async () => {
    const session = sessionRef.current;
    if (
      !session ||
      !threadId ||
      !olderHistory ||
      olderLoading ||
      historyView === "loading"
    )
      return;
    const request = historyRequest.current;
    const isCurrent = () =>
      session === sessionRef.current &&
      request === historyRequest.current &&
      threadId === threadRef.current;
    setOlderLoading(true);
    try {
      const page =
        "cursor" in olderHistory
          ? await listTurnPage(session, threadId, olderHistory.cursor)
          : legacyTurnPage(olderHistory.turns);
      if (!isCurrent()) return;
      const messages = messagesRef.current;
      if (messages) {
        prependAnchor.current = {
          height: messages.scrollHeight,
          top: messages.scrollTop,
        };
      }
      stickRef.current = false;
      setItems((current) => {
        const known = new Set(current.map(({ id }) => id));
        return [
          ...turnItems(page.turns).filter(({ id }) => !known.has(id)),
          ...current,
        ];
      });
      setOlderHistory(page.older);
    } catch (err) {
      if (isCurrent())
        setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (isCurrent()) setOlderLoading(false);
    }
  }, [threadId, olderHistory, olderLoading, historyView]);

  useLayoutEffect(() => {
    const anchor = prependAnchor.current;
    const messages = messagesRef.current;
    if (!anchor || !messages) return;
    messages.scrollTop = anchor.top + messages.scrollHeight - anchor.height;
    prependAnchor.current = null;
  }, [items]);

  // A thread just forked from a shared session: started by the server, it
  // has no turns yet (so it cannot be read or resumed) and is already loaded.
  useEffect(() => {
    if (!initialThread || initialRef.current === initialThread) return;
    const connected = socketOpen && online;
    if (initialThread.existing) {
      setTab("chat");
      if (initialThread.cwd) setWorkspace(initialThread.cwd);
      if (
        threadRef.current !== initialThread.id ||
        (connected && deferredHistory.current)
      ) {
        deferredHistory.current = !connected;
        void openThread(initialThread.id, connected);
      }
      if (connected) initialRef.current = initialThread;
      return;
    }
    if (!connected) return;
    initialRef.current = initialThread;
    const summary: ThreadSummary = {
      id: initialThread.id,
      name: initialThread.name,
      cwd: initialThread.cwd,
      createdAt: Math.floor(Date.now() / 1000),
    };
    setLocalThreads((prev) =>
      prev.some((x) => x.id === summary.id) ? prev : [summary, ...prev],
    );
    if (initialThread.cwd) setWorkspace(initialThread.cwd);
    resumedRef.current.add(initialThread.id);
    setTab("chat");
    ++historyRequest.current;
    threadRef.current = initialThread.id;
    setThreadId(initialThread.id);
    setItems([]);
    setHistoryView(null);
    setItemsLoading(false);
    setOlderHistory(null);
    setOlderLoading(false);
    setError(null);
    setLocked(false);
  }, [initialThread, socketOpen, online, openThread]);

  useEffect(() => {
    if (hasShareState && denied) {
      blockedThread.current = shareThreadId;
      ++historyRequest.current;
      setItems([]);
      setPreview(null);
      return;
    }
    if (
      permission &&
      socketOpen &&
      online &&
      threadId &&
      threadId === blockedThread.current
    ) {
      blockedThread.current = null;
      void openThread(threadId);
    }
  }, [
    hasShareState,
    denied,
    shareThreadId,
    permission,
    threadId,
    socketOpen,
    online,
    openThread,
  ]);

  useEffect(() => {
    setShareInfo(null);
    if (!threadId) return;
    let cancelled = false;
    codexHubApi
      .lookupShare(node.node_id, threadId)
      .then((info) => {
        if (!cancelled) setShareInfo(info);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [node.node_id, threadId]);

  const followMessages = useCallback(() => {
    const messages = messagesRef.current;
    if (messages && stickRef.current)
      messages.scrollTop = messages.scrollHeight;
  }, []);

  useLayoutEffect(() => {
    if (isVisible && tab === "chat") followMessages();
  }, [isVisible, tab, threadId, items, followMessages]);

  useLayoutEffect(() => {
    const messages = messagesRef.current;
    const messageItems = messageItemsRef.current;
    if (!isVisible || tab !== "chat" || !messages || !messageItems) return;
    if (typeof ResizeObserver === "undefined") return;
    // Markdown, images and embedded answers can resize after the React commit.
    let rafId = 0;
    const scheduleFollow = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        followMessages();
      });
    };
    const observer = new ResizeObserver(scheduleFollow);
    observer.observe(messages);
    observer.observe(messageItems);
    return () => {
      observer.disconnect();
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [isVisible, tab, online, denied, followMessages]);

  busyRef.current =
    sending ||
    itemsLoading ||
    olderLoading ||
    historyView === "loading" ||
    !!runningTurn;

  // Quietly pick up sessions / messages written by the Codex app or IDE: no
  // spinner, no error banner, never while a turn runs or a load / send is in
  // flight here, and the open session only when its `updatedAt` moved.
  useEffect(() => {
    if (!ready || (!canLoadRecent && !threadId)) return;
    let stopped = false;
    let inFlight = false;
    const tick = async () => {
      const session = sessionRef.current;
      if (!session || inFlight || busyRef.current || document.hidden) return;
      inFlight = true;
      try {
        const page = await loadThreads("recent", recentParams, undefined, true);
        if (
          !page ||
          stopped ||
          session !== sessionRef.current ||
          busyRef.current
        )
          return;
        const id = threadRef.current;
        const current = id ? page.find((x) => x.id === id) : undefined;
        if (!id || !current || busyRef.current) return;
        const updated = current.updatedAt ?? null;
        if (!seenUpdateRef.current.has(id)) {
          seenUpdateRef.current.set(id, updated);
          return;
        }
        if (seenUpdateRef.current.get(id) === updated) return;
        const history = await readThreadTurns(
          session,
          id,
          historyView === "full" ? "full" : "summary",
        );
        if (stopped || threadRef.current !== id || busyRef.current) return;
        if (historyView !== "full") {
          setHistoryView(
            history.turns.some((turn) => turn.itemsView === "summary")
              ? "summary"
              : null,
          );
        }
        seenUpdateRef.current.set(id, updated);
        const next = turnItems(history.turns);
        const ids = new Set(next.map(({ id }) => id));
        if (
          itemsRef.current.length &&
          !itemsRef.current.some(({ id }) => ids.has(id))
        ) {
          setOlderHistory(history.older);
        }
        setItems((prev) => {
          const overlap = prev.findIndex(({ id }) => ids.has(id));
          const merged =
            overlap < 0 ? next : [...prev.slice(0, overlap), ...next];
          return itemsEqual(prev, merged) ? prev : merged;
        });
      } catch {
        // Best effort: the manual refresh still reports errors.
      } finally {
        inFlight = false;
      }
    };
    const timer = window.setInterval(() => void tick(), AUTO_REFRESH_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [ready, canLoadRecent, threadId, historyView, loadThreads]);

  const workspaces = useMemo(() => {
    const matched = new Set<string>();
    const nativeProjects = (projectPage?.items ?? []).flatMap((project) => {
      const path = projectRoot(project);
      if (!path) return [];
      const tool = nodeDevelopments.find(
        ({ cwd }) => remotePathWithin(cwd, path) && remotePathWithin(path, cwd),
      );
      if (tool) matched.add(tool.development_id);
      return [
        {
          id: tool ? toolProjectId(tool.development_id) : project.id,
          projectId: project.id,
          handoffThreadId: null,
          path,
          label: project.name || workspaceLabel(path),
          threadParams: {
            ...recentParams,
            limit: PROJECT_THREAD_PAGE,
            // Older sessions can have a working directory but no project assignment.
            ...(project.recencyAt === null
              ? { cwd: path }
              : { projectId: project.id }),
          },
        },
      ];
    });
    return [
      ...incomingRequirements.map((req) => ({
        id: `requirement-handoff:${req.thread_id}`,
        projectId: null,
        handoffThreadId: req.thread_id,
        path: req.handoff?.cwd || NO_CWD,
        label: `${req.number} · ${req.title}`,
        threadParams: recentParams,
      })),
      ...nodeDevelopments
        .filter((tool) => !matched.has(tool.development_id))
        .map((tool) => ({
          id: toolProjectId(tool.development_id),
          projectId: null,
          handoffThreadId: null,
          path: tool.cwd,
          label: tool.name,
          threadParams: {
            ...recentParams,
            limit: PROJECT_THREAD_PAGE,
            cwd: tool.cwd,
          },
        })),
      ...nativeProjects,
    ];
  }, [incomingRequirements, nodeDevelopments, projectPage?.items]);

  const activeSidebarThread = denied
    ? undefined
    : threads.find((thread) => thread.id === threadId);
  const activeProjectId =
    workspaces.find(
      (project) =>
        project.handoffThreadId && project.handoffThreadId === threadId,
    )?.id ??
    (activeSidebarThread?.projectId
      ? workspaces.find(
          (project) => project.projectId === activeSidebarThread.projectId,
        )?.id
      : workspaces
          .filter(
            (project) =>
              !project.handoffThreadId &&
              activeSidebarThread?.cwd &&
              remotePathWithin(activeSidebarThread.cwd, project.path),
          )
          .sort((a, b) => b.path.length - a.path.length)[0]?.id);

  useEffect(() => {
    if (activeProjectId)
      setExpanded((prev) =>
        prev.has(activeProjectId) ? prev : new Set([...prev, activeProjectId]),
      );
  }, [threadId, activeProjectId]);

  useEffect(() => {
    if (!ready || sideView !== "projects" || search) return;
    for (const { id, threadParams, handoffThreadId } of workspaces) {
      const key = projectKey(id);
      if (!handoffThreadId && expanded.has(id) && !threadPages[key])
        void loadThreads(key, threadParams);
    }
  }, [ready, sideView, search, workspaces, expanded, threadPages, loadThreads]);

  const directoryRoots = useMemo(() => {
    if (workspaceRoots.length) return [...new Set(workspaceRoots)];
    const paths = [
      ...workspaces.map(({ path }) => path),
      ...threads.flatMap(({ cwd }) => (cwd ? [cwd] : [])),
    ];
    if (isOwner) {
      const drives = paths.flatMap((path) => {
        const drive = path.match(/^[a-z]:[\\/]/i)?.[0];
        return drive ? [drive] : [];
      });
      const windows =
        /^windows\b/i.test(node.platform ?? "") || drives.length > 0;
      paths.unshift(...(windows ? (drives.length ? drives : ["C:\\"]) : ["/"]));
    }
    return [...new Set(paths)];
  }, [workspaceRoots, workspaces, threads, isOwner, node.platform]);

  const activeRoot = !threadId
    ? cwd.trim() || null
    : workspace !== ALL_WORKSPACES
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

  const recentThreads = useMemo(() => {
    if (!search)
      return mergeById(recentPage?.items ?? [], [
        ...(activeSidebarThread ? [activeSidebarThread] : []),
        ...localThreads.filter(
          (thread) => thread.id !== activeSidebarThread?.id,
        ),
      ])
        .filter(isListed)
        .sort(sortThreads);
    const term = search.toLowerCase();
    const matches = (thread: ThreadSummary) =>
      `${thread.name ?? ""} ${thread.preview ?? ""}`
        .toLowerCase()
        .includes(term);
    // Older app-servers can ignore searchTerm and return an unfiltered page.
    return mergeById(
      (listPage?.items ?? []).filter(
        (thread) => isListed(thread) && matches(thread),
      ),
      threads.filter(matches),
    ).sort(sortThreads);
  }, [
    search,
    recentPage,
    listPage,
    localThreads,
    threads,
    isListed,
    activeSidebarThread,
  ]);

  const refreshSidebar = () => {
    if (search) {
      void loadThreads(searchKey, { ...recentParams, searchTerm: search });
    } else {
      if (sideView === "projects") {
        void loadProjects("projects", projectParams);
        for (const project of workspaces) {
          if (!project.handoffThreadId && expanded.has(project.id))
            void loadThreads(projectKey(project.id), project.threadParams);
        }
      }
      if (canLoadRecent) void loadThreads("recent", recentParams);
    }
    void loadRequirements();
  };

  const newThread = useCallback(
    (path?: string) => {
      const target = path ?? (workspace === ALL_WORKSPACES ? "" : workspace);
      if (path && path !== NO_CWD) setWorkspace(path);
      ++historyRequest.current;
      threadRef.current = null;
      setDraftDevelopment(null);
      setPrefill(null);
      setThreadId(null);
      setItems([]);
      setHistoryView(null);
      setItemsLoading(false);
      setOlderHistory(null);
      setOlderLoading(false);
      setError(null);
      resetTurnState();
      setLocked(false);
      setTab("chat");
      setCwd(target === NO_CWD ? "" : target);
    },
    [workspace, resetTurnState],
  );

  const newChatNonceRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!newChatNonce || newChatNonceRef.current === newChatNonce) return;
    newChatNonceRef.current = newChatNonce;
    newThread();
  }, [newChatNonce, newThread]);

  const openToolDraft = useCallback(
    (tool: ToolDevelopment) => {
      newThread(tool.cwd);
      setDraftDevelopment(tool);
      fillToolPrompt(tool);
    },
    [fillToolPrompt, newThread],
  );

  useEffect(() => {
    if (
      !initialDevelopment ||
      initialDevelopmentRef.current === initialDevelopment
    )
      return;
    initialDevelopmentRef.current = initialDevelopment;
    openToolDraft(initialDevelopment);
  }, [initialDevelopment, openToolDraft]);

  const openToolProject = (tool: ToolDevelopment, justStarted = false) => {
    discussionDock.close();
    if (tool.node_id !== node.node_id) {
      codexChat.select({
        kind: "node",
        nodeId: tool.node_id,
        ...(tool.thread_id
          ? {
              thread: {
                id: tool.thread_id,
                name: tool.name,
                cwd: tool.cwd,
                existing: true,
              },
            }
          : { development: tool }),
      });
    } else {
      setSideView("projects");
      setQuery("");
      setExpanded((previous) =>
        new Set(previous).add(toolProjectId(tool.development_id)),
      );
      if (tool.thread_id) {
        setWorkspace(tool.cwd);
        setTab("chat");
        if (threadRef.current !== tool.thread_id || justStarted)
          void openThread(tool.thread_id, !justStarted && socketOpen && online);
        if (justStarted) {
          resumedRef.current.add(tool.thread_id);
          fillToolPrompt(tool);
          void loadProjects("projects", projectParams);
        }
      } else {
        openToolDraft(tool);
      }
    }
  };

  const toggleProject = ({
    id,
    path,
    threadParams,
    handoffThreadId,
  }: (typeof workspaces)[number]) => {
    const key = projectKey(id);
    const open = expanded.has(id);
    if (!handoffThreadId && !open && ready && threadPages[key]?.error) {
      void loadThreads(key, threadParams);
    }
    setExpanded((prev) => {
      const next = new Set(prev);
      if (open) next.delete(id);
      else next.add(id);
      return next;
    });
    if (path !== NO_CWD) {
      setWorkspace(path);
      if (!threadId) setCwd(path);
    }
    if (handoffThreadId) {
      if (handoffThreadId !== threadId) void openThread(handoffThreadId);
      setTab("chat");
      onSidebarChatSelect?.();
    }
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
      const res = await session.call("thread/resume", {
        threadId: id,
        excludeTurns: true,
      });
      applyThreadSettings(res);
      const thread = asRecord(asRecord(res).thread);
      if (asRecord(thread.status).type === "idle" && threadRef.current === id) {
        runningTurnRef.current = null;
        setRunningTurn(null);
      }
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

  /** `thread/fork`; with `lastTurnId`, keep history up to that turn only. */
  const forkAndContinue = async (lastTurnId?: string) => {
    const session = sessionRef.current;
    if (!session || !threadId) return false;
    try {
      const res = await session.call<{ thread?: ThreadSummary }>(
        "thread/fork",
        lastTurnId ? { threadId, lastTurnId } : { threadId },
      );
      const forked = res?.thread;
      if (!forked?.id) throw new Error("thread/fork returned no id");
      resumedRef.current.add(forked.id);
      setLocalThreads((prev) =>
        prev.some((x) => x.id === forked.id) ? prev : [forked, ...prev],
      );
      if (lastTurnId) {
        await openThread(forked.id);
      } else {
        ++historyRequest.current;
        setThreadId(forked.id);
        threadRef.current = forked.id;
        setItemsLoading(false);
        setOlderHistory(null);
        setOlderLoading(false);
      }
      setLocked(false);
      message.success(t("codexHub.thread.forked"));
      return true;
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
      return false;
    }
  };

  /**
   * Current thread, writable; starts a new one in `cwd` when none is open.
   * Also returns the thread's working directory (where uploads go).
   */
  const ensureThread = async (
    session: CodexNodeSession,
  ): Promise<{ id: string; cwd: string | null } | null> => {
    if (threadId) {
      if (!(await ensureWritable(session, threadId))) return null;
      const known = threads.find((x) => x.id === threadId)?.cwd ?? null;
      return { id: threadId, cwd: known };
    }
    const directory = draftDevelopment?.cwd ?? cwd.trim();
    const pending = pendingDevelopmentThread.current;
    let id =
      pending?.developmentId === draftDevelopment?.development_id
        ? pending?.id
        : undefined;
    let resolvedDirectory = directory || null;
    if (!id) {
      const res = await session.call<{
        thread?: { id?: string; cwd?: string | null };
      }>("thread/start", directory ? { cwd: directory } : {});
      id = res?.thread?.id;
      if (!id) throw new Error("thread/start returned no id");
      resolvedDirectory = res.thread?.cwd ?? resolvedDirectory;
      applyThreadSettings(res);
    }
    if (draftDevelopment) {
      pendingDevelopmentThread.current = {
        developmentId: draftDevelopment.development_id,
        id,
      };
      const linked = await toolDevelopmentsApi.bind(
        draftDevelopment.development_id,
        id,
      );
      pendingDevelopmentThread.current = null;
      rememberDevelopment(linked);
      setLocalThreads((items) =>
        mergeById([{ id, name: linked.name, cwd: linked.cwd }], items),
      );
      void session
        .call("thread/name/set", { threadId: id, name: linked.name })
        .catch(() => undefined);
      refreshSidebar();
    }
    resumedRef.current.add(id);
    setThreadId(id);
    threadRef.current = id;
    return { id, cwd: resolvedDirectory };
  };

  /** Write uploads under `<cwd>/.codex-uploads/` on the machine (owner only). */
  const uploadFiles = async (
    session: CodexNodeSession,
    dir: string | null,
    files: UploadFile[],
  ): Promise<string[]> => {
    if (files.length === 0) return [];
    if (!dir) throw new Error(t("codexHub.composer.fileNeedCwd"));
    const target = joinRemotePath(dir, UPLOAD_DIR);
    await session.call("fs/createDirectory", { path: target, recursive: true });
    const paths: string[] = [];
    for (const file of files) {
      const path = joinRemotePath(target, uploadFileName(file.name));
      await session.call("fs/writeFile", {
        path,
        dataBase64: dataUrlBase64(file.dataUrl),
      });
      paths.push(path);
    }
    return paths;
  };

  const send = async ({
    text: typed,
    images,
    files,
  }: ComposerSubmit): Promise<boolean> => {
    const session = sessionRef.current;
    if (!session || (!typed && images.length === 0 && files.length === 0)) {
      return false;
    }
    stickRef.current = true;
    setSending(true);
    setError(null);
    try {
      const thread = await ensureThread(session);
      if (!thread) return false;
      const { id } = thread;
      const uploaded = await uploadFiles(session, thread.cwd, files);
      const text = [typed, uploadedFilesNote(uploaded)]
        .filter(Boolean)
        .join("\n\n");
      const input = [
        ...(text ? [{ type: "text", text }] : []),
        ...images.map((url) => ({ type: "image", url })),
      ];
      setItems((prev) => [
        ...prev,
        { id: `local-${Date.now()}`, type: "userMessage", content: input },
      ]);
      const activeTurn = runningTurnRef.current;
      if (activeTurn && activeTurn !== "running") {
        // Like the Codex client: add input to the running turn.
        await session.call("turn/steer", {
          threadId: id,
          input,
          expectedTurnId: activeTurn,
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
      if (turnId) {
        runningTurnRef.current = turnId;
        setRunningTurn(turnId);
      }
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

  const resolveFile = useCallback(
    (href: string) => {
      const base =
        threads.find((x) => x.id === threadId)?.cwd ||
        cwd.trim() ||
        (workspace !== ALL_WORKSPACES ? workspace : null);
      const ref = parseFileRef(href, base);
      if (!ref)
        message.warning(t("codexHub.preview.unresolved", { path: href }));
      return ref;
    },
    [threads, threadId, cwd, workspace, t],
  );

  /** A machine file's base64, with the same thread access as the preview. */
  const readMachineFile = useCallback(
    async (path: string, id = threadRef.current) => {
      const session = sessionRef.current;
      if (!session) throw new Error("offline");
      const res = await session.call<{ dataBase64?: string }>(
        "fs/readFile",
        id ? { path, octopThreadId: id } : { path },
      );
      return res?.dataBase64 ?? "";
    },
    [],
  );

  const openFile = useCallback(
    (href: string) => {
      const ref = resolveFile(href);
      if (ref) setPreview(ref);
    },
    [resolveFile],
  );

  const downloadFile = useCallback(
    async (href: string) => {
      const ref = resolveFile(href);
      const current = sessionRef.current;
      if (!ref || !current) return;
      try {
        await downloadCodexFile(current, ref.path, threadId);
      } catch (err) {
        message.error(
          err instanceof Error ? err.message : t("codexHub.failed"),
        );
      }
    },
    [resolveFile, threadId, t],
  );

  const handleDownloadFile = useCallback(
    (href: string) => {
      void downloadFile(href);
    },
    [downloadFile],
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

  const answer = async (req: CodexPendingRequest, ans: RequestAnswer) => {
    const session = sessionRef.current;
    if (!session) return;
    try {
      await session.respond(req.request_id, ans);
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  };

  /** Session directory used for `@` file search. */
  const searchRoot =
    threads.find((x) => x.id === threadId)?.cwd ||
    cwd.trim() ||
    (workspace !== ALL_WORKSPACES ? workspace : "");

  function openToolAction(
    action: "test" | "publish",
    development?: ToolDevelopment,
  ) {
    setToolAction({
      action,
      development,
      cwd: development?.cwd ?? searchRoot,
      threadId: development ? development.thread_id : threadId,
    });
  }

  async function readWorkspacePackage(
    path: string,
    cwd: string,
    packageThreadId: string | null,
  ): Promise<File> {
    const ref = parseFileRef(path, cwd);
    if (
      !cwd ||
      !ref ||
      !remotePathWithin(ref.path, cwd) ||
      ref.path.split(/[\\/]/).includes("..") ||
      !/\.zip$/i.test(ref.path)
    ) {
      throw new Error(t("toolCenter.workspacePathInvalid"));
    }
    const data = await readMachineFile(ref.path, packageThreadId);
    if (data.length > Math.ceil((2 * 1024 * 1024) / 3) * 4) {
      throw new Error(t("apiErrors.ATTACHMENT_TOO_LARGE", { max_mb: 2 }));
    }
    const bytes = Uint8Array.from(atob(data), (character) =>
      character.charCodeAt(0),
    );
    return new File([bytes], ref.path.split(/[\\/]/).pop() ?? "tool.zip", {
      type: "application/zip",
    });
  }

  const searchFiles = useMemo(() => {
    if (!searchRoot) return null;
    return async (query: string): Promise<FileMatch[]> => {
      const session = sessionRef.current;
      if (!session || !query) return [];
      const res = await session.call<{
        files?: { path?: string; file_name?: string }[];
      }>("fuzzyFileSearch", {
        query,
        roots: [searchRoot],
        cancellationToken: null,
      });
      return (res?.files ?? [])
        .filter((f) => typeof f.path === "string")
        .map((f) => ({
          path: f.path!,
          fileName: f.file_name || f.path!,
        }));
    };
  }, [searchRoot]);

  const showStatus = () => {
    const left = usage ? contextLeftPercent(usage) : null;
    const rows: [string, string][] = [
      [t("codexHub.status.model"), model ?? activeModel ?? "—"],
      [t("codexHub.status.effort"), effort ?? activeEffort ?? "—"],
      [t("codexHub.status.cwd"), searchRoot || "—"],
      [t("codexHub.status.thread"), threadId ?? "—"],
      [t("codexHub.status.tokens"), usage ? usage.total.toLocaleString() : "—"],
      [t("codexHub.status.context"), left !== null ? `${left}%` : "—"],
    ];
    modal.info({
      title: t("codexHub.status.title"),
      content: (
        <dl className={styles.statusList}>
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      ),
    });
  };

  const runCommand = async (
    name: SlashCommandName,
    arg: string,
  ): Promise<boolean> => {
    const session = sessionRef.current;
    if (!session) return false;
    if (name === "new") {
      newThread();
      return true;
    }
    if (name === "status") {
      showStatus();
      return true;
    }
    if (name === "fork") {
      if (!threadId) {
        message.info(t("codexHub.slash.needThread"));
        return false;
      }
      return forkAndContinue();
    }
    if (runningTurn) {
      message.info(t("codexHub.slash.busy"));
      return false;
    }
    try {
      if (name === "compact") {
        if (!threadId) {
          message.info(t("codexHub.slash.needThread"));
          return false;
        }
        const id = (await ensureThread(session))?.id;
        if (!id) return false;
        await session.call("thread/compact/start", { threadId: id });
        message.success(t("codexHub.slash.compacting"));
        return true;
      }
      // review
      const id = (await ensureThread(session))?.id;
      if (!id) return false;
      const res = await session.call<{ turn?: { id?: string } }>(
        "review/start",
        {
          threadId: id,
          target: arg
            ? { type: "custom", instructions: arg }
            : { type: "uncommittedChanges" },
        },
      );
      if (res?.turn?.id) {
        runningTurnRef.current = res.turn.id;
        setRunningTurn(res.turn.id);
      }
      return true;
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
      return false;
    }
  };

  const editFrom = async (item: CodexItem) => {
    const session = sessionRef.current;
    const turnId = item[TURN_ID];
    if (!session || !threadId || typeof turnId !== "string") return;
    try {
      if (!(await ensureWritable(session, threadId))) return;
      await session.call("thread/revert", {
        threadId,
        beforeTurnId: turnId,
      });
      await openThread(threadId);
      setPrefill({ text: userMessageText(item), seq: Date.now() });
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  };

  const onUserAction = (action: UserMessageAction, item: CodexItem) => {
    if (runningTurn) {
      message.info(t("codexHub.slash.busy"));
      return;
    }
    const turnId = item[TURN_ID];
    if (typeof turnId !== "string") return;
    if (action === "fork") {
      void forkAndContinue(turnId);
      return;
    }
    modal.confirm({
      title: t("codexHub.message.editTitle"),
      content: t("codexHub.message.editHint"),
      okText: t("codexHub.message.editOk"),
      onOk: () => editFrom(item),
    });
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

  const currentThread = threads.find((x) => x.id === threadId);
  const title =
    activeDevelopment?.name ??
    (threadId
      ? currentThread?.name || currentThread?.preview || threadId
      : t("codexHub.thread.draft"));
  const processGroups = useMemo(() => {
    const groups = new Map<string, CodexItem[]>();
    items.forEach((item) => {
      if (!isCodexProcessItem(item)) return;
      const key = codexProcessKey(item);
      const group = groups.get(key) ?? [];
      group.push(item);
      groups.set(key, group);
    });
    return groups;
  }, [items]);
  const openCollaboration = async (
    text: string,
    recipients: CollaborationRecipient[],
    includeSource: boolean,
    summarizeSource: boolean,
    selection?: MarkdownSelection,
    openDock = true,
  ) => {
    if (!threadId || !canOperate || !imEnabled || !user) return false;
    if (!canOperateMachine && (recipients.length || selection)) return false;
    const target = {
      kind: "codex_collaboration" as const,
      threadId,
      nodeId: node.node_id,
      title: "",
    };
    try {
      const discussion = recipients.length
        ? await imApi.startDiscussion({
            kind: target.kind,
            thread_id: threadId,
            node_id: node.node_id,
            member_user_ids: recipients.flatMap((r) =>
              r.kind === "person" ? [r.id] : [],
            ),
            node_ids: recipients.flatMap((r) =>
              r.kind === "machine" ? [r.id] : [],
            ),
            agent_ids: recipients.flatMap((r) =>
              r.kind === "agent" || r.kind === "team" ? [r.id] : [],
            ),
          })
        : collaborationOpen
        ? dock?.discussion
        : null;
      if (
        !discussion ||
        (selection && markdownRef?.group !== discussion.group_id)
      )
        return false;
      if (threadId !== threadRef.current) return false;
      const mentions = new Map<string, string>();
      for (const { name, imId } of recipients) {
        let label = name;
        for (let suffix = 2; mentions.has(label); suffix++)
          label = `${name} (${suffix})`;
        mentions.set(label, imId);
      }
      if (!text) {
        discussionDock.open({ discussion, target });
        return true;
      }
      await imStore.start(user.id);
      if (threadId !== threadRef.current) return false;
      const sdk = imStore.sdk();
      const groupText = [
        ...Array.from(mentions.keys(), (name) => `@${name}`),
        ...(selection && markdownRef
          ? [`[${markdownRef.doc.title} · v${selection.version}]`]
          : []),
        text,
      ]
        .join(" ")
        .trim();
      const at = encodeMentions(groupText, mentions, true);
      const botIds = recipients.flatMap((r) =>
        r.kind === "person" ? [] : [r.imId],
      );
      const needsGroupHistory = recipients.some(
        (r) =>
          r.kind !== "person" &&
          (r.kind !== "agent" ||
            !discussion.continuing_agent_ids?.includes(r.id)),
      );
      const context = needsGroupHistory
        ? await sdk
            .getAdvancedHistoryMessageList({
              conversationID: discussion.conversation_id,
              count: 30,
              startClientMsgID: "",
              viewType: 0,
            })
            .then(({ data }) =>
              contextLines(data.messageList, 30, t("messages.everyone")),
            )
            .catch(() => [])
        : [];
      const { data: outgoing } = at.atUserIDList.length
        ? await sdk.createTextAtMessage({
            text: at.text,
            atUserIDList: at.atUserIDList,
            atUsersInfo: at.atUsersInfo,
          })
        : await sdk.createTextMessage(groupText);
      if (threadId !== threadRef.current) return false;
      const { data: sent } = await sdk.sendMessage({
        recvID: "",
        groupID: discussion.group_id,
        message: outgoing,
      });
      imStore.publishMessages([sent]);
      if (recipients.length) {
        const humanImIds = recipients
          .filter((r) => r.kind === "person")
          .map((r) => r.imId);
        if (
          humanImIds.length > 0 &&
          typeof imApi.notifyWecomMentions === "function"
        ) {
          void imApi
            .notifyWecomMentions({
              mentioned_im_user_ids: humanImIds,
              target_kind: "group",
              target_id: discussion.group_id,
              target_label: discussion.title,
              message_text: groupText,
              bot_im_user_ids: botIds,
              node_id: node.node_id,
            })
            .then((res) => {
              if (res.notified.length > 0) {
                message.success(
                  `已通过企业微信提醒 ${res.notified.length} 位成员`,
                );
              } else if (res.skipped.length > 0) {
                const reasons = new Set(res.skipped.map((s) => s.reason));
                if (reasons.has("no_wecom_channel")) {
                  message.warning(
                    "未检测到已连接的企业微信通道，无法推送 @ 提醒",
                  );
                } else if (reasons.has("no_wecom_identity")) {
                  message.warning(
                    "被 @ 成员尚未绑定企业微信账号，无法推送提醒",
                  );
                } else if (reasons.has("push_failed")) {
                  const detail = res.skipped.find((s) => s.detail)?.detail;
                  message.warning(
                    detail
                      ? `企业微信推送失败：${detail}`
                      : "企业微信推送失败，请检查机器人可见范围或通道状态",
                  );
                }
              }
            })
            .catch(() => {});
        }
        try {
          await imApi.dispatchCollaboration(discussion.discussion_id, {
            message_id: sent.clientMsgID,
            text: groupText,
            user_ids: recipients.flatMap((r) =>
              r.kind === "person" ? [r.id] : [],
            ),
            bot_user_ids: botIds,
            context,
            include_source_context: includeSource,
            summarize_source_context: summarizeSource,
            ...(selection ? { selection } : {}),
          });
        } catch (err) {
          message.warning(
            apiErrorMessage(err, t("codexHub.collaboration.dispatchFailed"), t),
          );
          if (selection) return false;
        }
      }
      if (threadId !== threadRef.current) return false;
      if (openDock && !collaborationOpen)
        discussionDock.open({ discussion, target });
      return true;
    } catch (err) {
      message.error(apiErrorMessage(err, t("messages.createFailed"), t));
      return false;
    }
  };

  const showGroupReply = useCallback(
    (target: GroupAnswerTarget) => {
      if (!threadId) return;
      discussionDock.open({
        discussion: target.room,
        target: {
          kind: "codex_collaboration",
          threadId,
          nodeId: node.node_id,
          title,
        },
        taskAnswer: target,
      });
    },
    [threadId, node.node_id, title],
  );

  function openGroupAnswer(target: GroupAnswerTarget) {
    stickRef.current = false;
    setExpertFocus(undefined);
    if (target.task.source_answer_id && canOperate && online) {
      if (collaborationOpen) discussionDock.close();
      setNativeJump({ ...target, task: { ...target.task } });
    } else {
      setNativeJump(undefined);
      showGroupReply(target);
    }
  }

  useEffect(() => {
    if (!nativeJump) return;
    if (
      !isVisible ||
      nativeJump.room.thread_id !== threadId ||
      nativeJump.room.node_id !== node.node_id ||
      collaborationOpen ||
      !imEnabled
    ) {
      setNativeJump(undefined);
      return;
    }
    if (
      itemsLoading ||
      olderLoading ||
      historyView === "loading" ||
      items.some(
        (item) =>
          item.id === nativeJump.task.source_answer_id &&
          item.type === "agentMessage",
      )
    )
      return;
    const page = historyView === "summary" ? "summary" : olderHistory;
    if (
      page &&
      (jumpAttempt.current?.target !== nativeJump ||
        jumpAttempt.current.page !== page)
    ) {
      jumpAttempt.current = { target: nativeJump, page };
      if (page === "summary") void loadExecutionDetails();
      else void loadOlderHistory();
    } else if (!page || error) {
      setNativeJump(undefined);
      showGroupReply(nativeJump);
    }
  }, [
    nativeJump,
    isVisible,
    threadId,
    node.node_id,
    collaborationOpen,
    imEnabled,
    itemsLoading,
    olderLoading,
    historyView,
    items,
    olderHistory,
    error,
    loadExecutionDetails,
    loadOlderHistory,
    showGroupReply,
  ]);

  const onUserActionRef = useRef(onUserAction);
  onUserActionRef.current = onUserAction;
  const stableUserAction = useCallback(
    (action: UserMessageAction, item: CodexItem) => {
      onUserActionRef.current(action, item);
    },
    [],
  );

  const chatPane = (
    <>
      <div
        ref={messagesRef}
        className={styles.messages}
        onScroll={(e) => {
          const el = e.currentTarget;
          const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
          stickRef.current = dist <= STICK_PX;
          const shouldShow = dist > 180;
          setShowScrollBottom((prev) =>
            prev === shouldShow ? prev : shouldShow,
          );
        }}
      >
        {error && (
          <Alert
            type="error"
            showIcon
            closable
            message={error}
            onClose={() => setError(null)}
          />
        )}
        {shareInfo?.fork_origin && (
          <Alert
            type="info"
            showIcon
            icon={<GitFork size={16} />}
            message={t("codexHub.share.forkedFrom", {
              title: shareInfo.fork_origin.title,
              author:
                shareInfo.fork_origin.owner_display_name ||
                shareInfo.fork_origin.owner_username ||
                "—",
            })}
            description={t("codexHub.share.forkedFromHint")}
            action={
              onViewShare ? (
                <Button
                  size="small"
                  onClick={() => onViewShare(shareInfo.fork_origin!.share_id)}
                >
                  {t("codexHub.share.viewOriginal")}
                </Button>
              ) : undefined
            }
          />
        )}
        {locked && (
          <Alert
            type="info"
            showIcon
            message={t("codexHub.thread.lockedTitle")}
            description={t("codexHub.thread.lockedHint")}
            action={
              canOperate && canOperateMachine ? (
                <Button size="small" onClick={() => void forkAndContinue()}>
                  {t("codexHub.thread.forkContinue")}
                </Button>
              ) : undefined
            }
          />
        )}
        <Spin spinning={itemsLoading}>
          {(historyView === "summary" || historyView === "loading") && (
            <Button
              type="link"
              block
              loading={historyView === "loading"}
              disabled={olderLoading}
              onClick={() => void loadExecutionDetails()}
            >
              {t("codexHub.thread.loadExecutionDetails")}
            </Button>
          )}
          {olderHistory && (
            <Button
              type="link"
              block
              loading={olderLoading}
              disabled={historyView === "loading"}
              onClick={() => void loadOlderHistory()}
            >
              {t("messages.loadMore")}
            </Button>
          )}
          {experts.loadFailed && (
            <Text type="secondary">{t("codexHub.experts.loadFailed")}</Text>
          )}
          {items.length === 0 && !experts.groups.length && !itemsLoading && (
            <Text type="secondary" className={styles.hint}>
              {threadId
                ? t("codexHub.thread.noItems")
                : t(
                    isAntigravitySidecar
                      ? "codexHub.thread.antigravityDraftHint"
                      : "codexHub.thread.draftHint",
                  )}
            </Text>
          )}
          {(() => {
            const renderedProcesses = new Set<string>();
            const nativeIds = new Set(items.map((item) => item.id));
            const byAnchor = new Map<string, ReactNode[]>();
            for (const group of experts.groups) {
              const anchor = nativeIds.has(group[0].anchor)
                ? group[0].anchor
                : "";
              const card = (
                <ExpertQuestion
                  key={JSON.stringify([
                    group[0].asker_user_id,
                    group[0].question_id,
                  ])}
                  turns={group}
                  focus={expertFocus}
                  ask={
                    canOperate &&
                    (group[0].asker_user_id ?? user?.id) === user?.id
                      ? experts.ask
                      : undefined
                  }
                  quote={(text) =>
                    setPrefill({ text, seq: Date.now(), append: true })
                  }
                />
              );
              byAnchor.set(anchor, [...(byAnchor.get(anchor) ?? []), card]);
            }
            function renderItem(item: CodexItem) {
              if (isCodexProcessItem(item)) {
                const processKey = codexProcessKey(item);
                if (renderedProcesses.has(processKey)) return null;
                renderedProcesses.add(processKey);
                return (
                  <CodexProcessSummary
                    key={`process-${processKey}`}
                    items={processGroups.get(processKey) ?? [item]}
                    session={session}
                    threadId={threadId}
                    onOpenFile={openFile}
                    onDownloadFile={handleDownloadFile}
                    isStreaming={processIsStreaming(processKey, runningTurn)}
                  />
                );
              }
              return (
                <ThreadItemView
                  key={item.id}
                  item={item}
                  session={session}
                  threadId={threadId}
                  onOpenFile={openFile}
                  onDownloadFile={handleDownloadFile}
                  botKind={resolveBotKind(node)}
                  botName={node.name}
                  onUserAction={
                    canOperate && canOperateMachine
                      ? stableUserAction
                      : undefined
                  }
                />
              );
            }
            return (
              <div ref={messageItemsRef}>
                {byAnchor.get("")}
                {items.map((item) => (
                  <Fragment key={item.id}>
                    {renderItem(item)}
                    {byAnchor.get(item.id)}
                  </Fragment>
                ))}
              </div>
            );
          })()}
        </Spin>
        {canOperate &&
          !threadId &&
          !draftDevelopment &&
          items.length === 0 &&
          !itemsLoading && (
            <div className={styles.draftProject}>
              <Space wrap>
                {!isAntigravitySidecar && (
                  <WorkingDirectoryPicker
                    session={session}
                    roots={directoryRoots}
                    ownerHost={isOwner ? node : null}
                    canDeleteDirectories={canDeleteDirectories}
                    value={cwd}
                    onChange={async (directory) => {
                      if (directory) {
                        await session!.call("octop/ensureProject", {
                          cwd: directory,
                        });
                      }
                      setCwd(directory);
                      refreshSidebar();
                    }}
                    disabled={!socketOpen || sending}
                  />
                )}
                {canUseMyTools &&
                  node.owner_user_id === user?.id &&
                  node.platform !== "claude" && (
                    <Button
                      type="primary"
                      icon={<FlaskConical size={15} />}
                      disabled={!ready || !isOwner || sending}
                      onClick={() => setCreatingTool(true)}
                    >
                      {t("toolDevelopment.create")}
                    </Button>
                  )}
              </Space>
            </div>
          )}
        {creatingTool && user && (
          <NewToolModal
            nodeId={node.node_id}
            defaultDirectory={
              /^(windows|win32)\b/i.test(node.platform ?? "")
                ? "D:\\" + user.username
                : cwd.trim() || directoryRoots[0] || "/"
            }
            onClose={() => setCreatingTool(false)}
            onCreated={(tool) => {
              setCreatingTool(false);
              rememberDevelopment(tool);
              openToolProject(tool, tool.thread_started);
            }}
          />
        )}
        {visibleRequests.map((req) => (
          <RequestCard
            key={req.request_id}
            req={req}
            canOperate={canOperate}
            onAnswer={(ans) => void answer(req, ans)}
          />
        ))}
        {turnDiff && <TurnDiffCard diff={turnDiff} onOpenFile={openFile} />}
        {runningTurn && (() => {
          const kind = resolveBotKind(node);
          const botBrand = botKindDisplayName(kind);
          return (
            <Text
              type="secondary"
              className={styles.hint}
              style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
            >
              <Spin size="small" />
              <BotKindIcon kind={kind} size={14} alt={botBrand} />
              <span>{t("codexHub.thread.running", { bot: botBrand })}</span>
            </Text>
          );
        })()}
      </div>
      {showScrollBottom && (
        <Tooltip
          title={t(
            runningTurn
              ? "codexHub.chatScroll.newOutput"
              : "codexHub.chatScroll.scrollToBottom",
          )}
          placement="left"
        >
          <button
            type="button"
            className={styles.scrollBottomBtn}
            data-streaming={runningTurn ? "true" : undefined}
            aria-label={t(
              runningTurn
                ? "codexHub.chatScroll.newOutput"
                : "codexHub.chatScroll.scrollToBottom",
            )}
            onClick={scrollToBottom}
          >
            <ArrowDown size={15} />
            {runningTurn && (
              <span>{t("codexHub.chatScroll.scrollToBottom")}</span>
            )}
          </button>
        </Tooltip>
      )}
      {plan && plan.steps.length > 0 && <PlanCard plan={plan} />}
    </>
  );
  const sharedComposer = canOperate && (
    <div className={styles.composer}>
      {!threadId && (
        <Input
          size="small"
          value={cwd}
          onChange={(event) => setCwd(event.target.value)}
          placeholder={t("codexHub.thread.cwdPlaceholder")}
          aria-label={t("codexHub.directory.label")}
          disabled={!socketOpen || sending || !!draftDevelopment}
        />
      )}
      <ChatComposer
        botLabel={botKindDisplayName(resolveBotKind(node))}
        nativeTargetLabel={
          node.platform === "antigravity"
            ? t("codexHub.experts.antigravityTarget")
            : undefined
        }
        key={draftDevelopment?.development_id ?? "chat"}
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
        usage={usage}
        prefill={prefill}
        searchFiles={canOperateMachine ? searchFiles : null}
        canUploadFiles={isOwner}
        onSubmit={send}
        onConsult={
          canOperateMachine && imEnabled && threadId
            ? (text, agents, include, summarize) =>
                experts.start(
                  text,
                  agents,
                  items[items.length - 1]?.id ?? "",
                  include,
                  summarize,
                )
            : undefined
        }
        collaborationThreadId={threadId}
        collaborationOpen={collaborationOpen}
        onReturnToThread={() => discussionDock.close()}
        collaborationQuote={collaborationQuote}
        markdownRef={
          collaborationOpen && markdownRef?.group === dock?.discussion.group_id
            ? markdownRef
            : null
        }
        clearMarkdown={() => setMarkdownRef(null)}
        onCollaborate={
          imEnabled && threadId && (canOperateMachine || collaborationOpen)
            ? openCollaboration
            : undefined
        }
        canSelectRecipients={canOperateMachine}
        onCommand={canOperateMachine ? runCommand : undefined}
        onInterrupt={() => void interrupt()}
        tools={
          threadId ? (
            <>
              <ThreadRequirement
                nodeId={node.node_id}
                threadId={threadId}
                canOperate={
                  canOperateMachine && userCan(user, "codex_requirement")
                }
                canUsePool={canOperateMachine && canUsePool}
                defaultTitle={title}
                onChange={requirementChanged}
                onWithdraw={() => requirementWithdrawn(threadId)}
                readFile={readMachineFile}
              />
              {canDiscuss && (
                <DiscussionButton
                  kind="codex_collaboration"
                  nodeId={node.node_id}
                  threadId={threadId}
                  title=""
                  canStart={canOperateMachine}
                />
              )}
              {canOperateMachine && canUsePool && (
                <RequirementPoolButton
                  nodeId={node.node_id}
                  threadId={threadId}
                  onOpen={(path) => setPreview({ path })}
                />
              )}
              {canOperateMachine && publishOptions.length > 0 && (
                <Dropdown
                  trigger={["click"]}
                  menu={{
                    items: publishOptions,
                    onClick: ({ key }) => {
                      switch (key) {
                        case "agent":
                          setPublishingAgentThread(threadId);
                          break;
                        case "knowledge":
                          navigate("/knowledge-bases?publish=1");
                          break;
                        case "skill":
                          navigate("/skill-packages?publish=1");
                          break;
                        case "tool":
                          if (activeDevelopment?.tool_id)
                            navigate(
                              `/tool-center/${encodeURIComponent(
                                activeDevelopment.tool_id,
                              )}`,
                            );
                          else
                            openToolAction(
                              "publish",
                              activeDevelopment ?? undefined,
                            );
                          break;
                      }
                    },
                  }}
                >
                  <Button size="small" type="text" icon={<Upload size={15} />}>
                    {t("codexHub.actions.publish")}
                  </Button>
                </Dropdown>
              )}
              {(["codex_submit_result", "codex_check_result"] as const).map(
                (key) =>
                  userCan(user, key) && (
                    <Tooltip
                      key={key}
                      trigger={["hover", "focus"]}
                      title={t("codexHub.actions.pendingPlatform")}
                    >
                      <span tabIndex={0}>
                        <Button size="small" type="text" disabled>
                          {t(
                            key === "codex_submit_result"
                              ? "codexHub.actions.submitResult"
                              : "codexHub.actions.checkResult",
                          )}
                        </Button>
                      </span>
                    </Tooltip>
                  ),
              )}
            </>
          ) : null
        }
      />
      {threadId && canPublishAgent && threadId === publishingAgentThread && (
        <Suspense fallback={<Spin size="small" />}>
          <PublishAgentModal
            nodeId={node.node_id}
            threadId={threadId}
            title={title}
            conversation={items
              .map((item) =>
                item.type === "userMessage"
                  ? userMessageText(item)
                  : item.type === "agentMessage"
                  ? str(item.text)
                  : "",
              )
              .filter(Boolean)
              .join("\n\n")}
            readInstructions={
              socketOpen && searchRoot
                ? () => readMachineFile(joinRemotePath(searchRoot, "AGENTS.md"))
                : undefined
            }
            onClose={() => setPublishingAgentThread(undefined)}
          />
        </Suspense>
      )}
    </div>
  );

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
    ...(canOperateMachine
      ? [
          {
            value: "files" as const,
            label: t("codexHub.tab.files"),
            icon: <FolderTree size={14} />,
          },
          {
            value: "git" as const,
            label: t("codexHub.tab.git"),
            icon: <GitBranch size={14} />,
          },
        ]
      : []),
  ];
  const pane = (key: WorkspaceTab, body: ReactNode) =>
    opened.has(key) ? (
      <div key={key} className={tab === key ? styles.pane : styles.paneHidden}>
        <Suspense fallback={<Spin size="small" />}>{body}</Suspense>
      </div>
    ) : null;

  function openPanelThread(targetNodeId: string, targetThreadId: string) {
    if (targetNodeId === node.node_id) {
      setQuery("");
      if (targetThreadId === threadId && activeProjectId)
        setExpanded((prev) =>
          prev.has(activeProjectId)
            ? prev
            : new Set([...prev, activeProjectId]),
        );
      if (!useCatalogAccess) {
        if (targetThreadId !== threadId) void openThread(targetThreadId);
        return;
      }
    }
    codexChat.select({
      kind: "node",
      nodeId: targetNodeId,
      thread: {
        id: targetThreadId,
        name: null,
        cwd: null,
        existing: true,
      },
    });
  }

  /** One session row; `project` is set when listed under a project. */
  const renderThread = (thread: ThreadSummary, project: string | null) => {
    const pending = requests.filter((r) => r.thread_id === thread.id).length;
    const active = thread.id === activeSidebarThread?.id;
    const select = () => {
      if (project) setWorkspace(project);
      setLocalThreads((prev) =>
        prev.some((row) => row.id === thread.id) ? prev : [...prev, thread],
      );
      setTab("chat");
      void openThread(thread.id);
      onSidebarChatSelect?.();
    };
    return (
      <div
        key={thread.id}
        role="button"
        tabIndex={0}
        aria-current={active || undefined}
        className={`${styles.sessionItem} ${
          active ? styles.sessionActive : ""
        }`}
        onClick={select}
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.target === e.currentTarget) select();
        }}
      >
        <MessageSquare size={12} className={styles.sessionIcon} />
        <div className={styles.threadText}>
          <Badge count={pending} size="small" offset={[8, 0]}>
            <Text ellipsis className={styles.threadName}>
              {thread.name || thread.preview || thread.id}
            </Text>
          </Badge>
          <Text type="secondary" className={styles.threadTime}>
            {formatServerDateTime(
              thread.updatedAt ?? thread.createdAt ?? 0,
              timeZone,
            )}
          </Text>
          {requirements[thread.id] && (
            <RequirementBadge req={requirements[thread.id]} />
          )}
        </div>
      </div>
    );
  };

  return (
    <div className={styles.app}>
      <WorkspaceSidebar target={sidebarTarget}>
        {sidebarTop}
        <div className={styles.sideSection}>
          <div className={styles.sideHead}>
            <Segmented<"projects" | "recent">
              size="small"
              value={sideView}
              onChange={setSideView}
              options={[
                { value: "projects", label: t("codexHub.project.title") },
                { value: "recent", label: t("codexHub.project.recent") },
              ]}
            />
            <Space size={2}>
              <Tooltip title={t("codexHub.thread.refresh")}>
                <Button
                  size="small"
                  type="text"
                  icon={<RefreshCw size={14} />}
                  disabled={!ready}
                  onClick={refreshSidebar}
                />
              </Tooltip>
              {canOperateMachine && online && (
                <Tooltip title={t("codexHub.thread.new")}>
                  <Button
                    size="small"
                    type="text"
                    icon={<Plus size={14} />}
                    aria-label={t("codexHub.thread.new")}
                    onClick={() => {
                      newThread();
                      onSidebarChatSelect?.();
                    }}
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
          {!online ? (
            <Text type="secondary" className={styles.hint}>
              {t("codexHub.node.offlineTitle")}
            </Text>
          ) : search || sideView === "recent" ? (
            <Spin
              spinning={
                !listPage || (listPage.loading && !listPage.items.length)
              }
            >
              {listPage?.error && (
                <Alert type="error" message={listPage.error} />
              )}
              {recentThreads.map((thread) => renderThread(thread, null))}
              {listPage &&
                !listPage.loading &&
                !listPage.error &&
                recentThreads.length === 0 && (
                  <Text type="secondary" className={styles.hint}>
                    {t("codexHub.thread.empty")}
                  </Text>
                )}
              {listCursor && (
                <Button
                  type="link"
                  size="small"
                  block
                  loading={listPage?.loading}
                  disabled={!ready}
                  onClick={() =>
                    void loadThreads(
                      search ? searchKey : "recent",
                      search
                        ? { ...recentParams, searchTerm: search }
                        : recentParams,
                      listCursor,
                    )
                  }
                >
                  {t("codexHub.thread.more")}
                </Button>
              )}
            </Spin>
          ) : (
            <Spin
              spinning={
                !workspaces.length && (!projectPage || projectPage.loading)
              }
            >
              {projectPage?.error ? (
                <Alert
                  type="warning"
                  showIcon
                  className={styles.hint}
                  message={
                    /experimentalApi|method not found|unknown method|unrecognized method/i.test(
                      projectPage.error,
                    )
                      ? t("codexHub.project.unavailable")
                      : projectPage.error
                  }
                />
              ) : projectPage &&
                !projectPage.loading &&
                workspaces.length === 0 ? (
                <Text type="secondary" className={styles.hint}>
                  {t("codexHub.project.empty")}
                </Text>
              ) : null}
              {activeSidebarThread &&
                !activeProjectId &&
                renderThread(activeSidebarThread, null)}
              {workspaces.map((project) => {
                const { id, path, label, handoffThreadId } = project;
                const key = projectKey(id);
                const page = threadPages[key];
                const open = expanded.has(id);
                // Older desktop/CLI sessions can lack projectId. Keep the path
                // matches from the shared, paginated recent list, including subfolders.
                const projectThreads = open
                  ? handoffThreadId
                    ? threads.filter((thread) => thread.id === handoffThreadId)
                    : mergeById(
                        threads.filter(
                          (thread) =>
                            (project.projectId &&
                              thread.projectId === project.projectId) ||
                            ((!thread.projectId || !project.projectId) &&
                              thread.cwd &&
                              remotePathWithin(thread.cwd, path)),
                        ),
                        (page?.items ?? []).filter(
                          (thread) =>
                            isListed(thread) &&
                            !thread.cwd &&
                            !thread.projectId,
                        ),
                      ).sort(sortThreads)
                  : [];
                const loading = !handoffThreadId && (!page || page.loading);
                const recentLoading =
                  !handoffThreadId && (!recentPage || recentPage.loading);
                const moreFromProject = !!page?.nextCursor;
                const moreCursor = handoffThreadId
                  ? null
                  : moreFromProject
                  ? page.nextCursor
                  : recentPage?.nextCursor;
                return (
                  <div key={id} className={styles.project}>
                    <div
                      role="button"
                      tabIndex={0}
                      title={path}
                      aria-expanded={open}
                      className={
                        (
                          threadId
                            ? activeProjectId === id
                            : !handoffThreadId && workspace === path
                        )
                          ? `${styles.projectHead} ${styles.projectActive}`
                          : styles.projectHead
                      }
                      onClick={() => toggleProject(project)}
                      onKeyDown={(e) => {
                        if (
                          e.target === e.currentTarget &&
                          (e.key === "Enter" || e.key === " ")
                        ) {
                          e.preventDefault();
                          toggleProject(project);
                        }
                      }}
                    >
                      {open ? (
                        <ChevronDown size={14} />
                      ) : (
                        <ChevronRight size={14} />
                      )}
                      <Folder size={14} />
                      <span className={styles.projectName}>{label}</span>
                      {canOperateMachine && !handoffThreadId && (
                        <Button
                          size="small"
                          type="text"
                          className={styles.projectAdd}
                          icon={<Plus size={12} />}
                          aria-label={t("codexHub.thread.new")}
                          title={t("codexHub.thread.new")}
                          onClick={(e) => {
                            e.stopPropagation();
                            newThread(path);
                            onSidebarChatSelect?.();
                          }}
                        />
                      )}
                    </div>
                    {open && (
                      <>
                        {projectThreads.map((thread) =>
                          renderThread(thread, path),
                        )}
                        {!handoffThreadId &&
                          recentPage?.error &&
                          !moreFromProject && (
                            <Alert type="error" message={recentPage.error} />
                          )}
                        {!projectThreads.length &&
                        (loading || recentLoading) ? (
                          <div className={styles.hint}>
                            <Spin size="small" />
                          </div>
                        ) : !recentPage?.error &&
                          !projectThreads.length &&
                          !moreCursor ? (
                          <Text type="secondary" className={styles.hint}>
                            {t("codexHub.thread.empty")}
                          </Text>
                        ) : null}
                        {moreCursor && (
                          <Button
                            type="link"
                            size="small"
                            block
                            loading={moreFromProject ? loading : recentLoading}
                            disabled={!ready || loading}
                            onClick={() =>
                              void (moreFromProject
                                ? loadThreads(
                                    key,
                                    project.threadParams,
                                    moreCursor,
                                  )
                                : loadThreads(
                                    "recent",
                                    recentParams,
                                    moreCursor,
                                  ))
                            }
                          >
                            {t("codexHub.thread.more")}
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
              {projectCursor && (
                <Button
                  type="link"
                  size="small"
                  block
                  loading={projectPage?.loading}
                  disabled={!ready}
                  onClick={() =>
                    void loadProjects("projects", projectParams, projectCursor)
                  }
                >
                  {t("codexHub.project.more")}
                </Button>
              )}
            </Spin>
          )}
        </div>
      </WorkspaceSidebar>

      {canPublishTool && toolAction && (
        <Suspense fallback={<Spin size="small" />}>
          <PublishToolModal
            development={toolAction.development}
            testOnly={toolAction.action === "test"}
            initialNodeId={isOwner ? node.node_id : undefined}
            testedPackage={
              toolAction.action === "publish" && toolAction.development
                ? testedPackages[toolAction.development.development_id]
                : undefined
            }
            onTested={(result) => {
              const id = toolAction.development?.development_id;
              if (id)
                setTestedPackages((previous) => ({
                  ...previous,
                  [id]: result,
                }));
            }}
            readWorkspacePackage={
              socketOpen &&
              online &&
              canOperateMachine &&
              toolAction.cwd &&
              (!toolAction.development ||
                toolAction.development.node_id === node.node_id)
                ? (path) =>
                    readWorkspacePackage(
                      path,
                      toolAction.cwd,
                      toolAction.threadId,
                    )
                : undefined
            }
            onClose={() => setToolAction(undefined)}
            onSaved={(tool) => {
              if (toolAction.development) {
                const developmentId = toolAction.development.development_id;
                rememberDevelopment({
                  ...toolAction.development,
                  tool_id: tool.tool_id,
                });
                setTestedPackages((previous) => ({
                  ...previous,
                  [developmentId]: undefined,
                }));
              }
              setToolAction(undefined);
              message.success(
                <Link to={`/tool-center/${encodeURIComponent(tool.tool_id)}`}>
                  {t("toolCenter.publishedLink")}
                </Link>,
              );
            }}
          />
        </Suspense>
      )}

      <main className={styles.appMain}>
        <div className={styles.mainHead}>
          <div className={styles.crumbs}>
            {(() => {
              const botKind = resolveBotKind(node);
              const runnerLabel = t(botKindMeta(botKind).labelKey);
              return (
                <>
                  <BotKindIcon
                    kind={botKind}
                    size={15}
                    framed
                    alt={runnerLabel}
                  />
                  <Text type="secondary" className={styles.crumbMachine}>
                    {node.name}
                  </Text>
                  <BotKindBadge kind={botKind} label={runnerLabel} compact />
                </>
              );
            })()}
            <ShareBadge shared={node.shared} />
            {activeRoot && (
              <Tag icon={<Folder size={12} />} className={styles.crumbProject}>
                {workspaceLabel(activeRoot)}
              </Tag>
            )}
            <Text strong ellipsis className={styles.crumbTitle}>
              {tab === "chat" ? title : ""}
            </Text>
            {tab === "chat" && threadId && !canOperate && (
              <>
                <ThreadRequirement
                  nodeId={node.node_id}
                  threadId={threadId}
                  canOperate={false}
                  defaultTitle={title}
                />
                {canDiscuss && (
                  <DiscussionButton
                    kind="codex"
                    nodeId={node.node_id}
                    threadId={threadId}
                    title={title}
                    canStart={false}
                  />
                )}
              </>
            )}
            {tab === "chat" && threadId && !canOperate && canDiscuss && (
              <DiscussionButton
                kind="codex_collaboration"
                nodeId={node.node_id}
                threadId={threadId}
                title=""
                canStart={false}
              />
            )}
            {tab === "chat" && shareThreadId && (
              <SessionShareControls
                key={shareThreadId}
                node={node}
                thread={shareThreadId}
                state={sharing.state}
                refresh={sharing.refresh}
                requestId={
                  initialThread?.id === shareThreadId ? shareRequestId : null
                }
              />
            )}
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
        <div className={styles.mainBody}>
          {pane(
            "chat",
            <div className={styles.chatWithDock}>
              <div className={styles.sharedChat}>
                <div className={styles.chatPane}>
                  {denied ? (
                    <Empty
                      description={t(
                        sharing.state?.status === "revoked"
                          ? "sessionSharing.revoked"
                          : "sessionSharing.noAccess",
                      )}
                    />
                  ) : !online ? (
                    <div className={styles.workspaceEmpty}>
                      <Empty description={t("codexHub.node.offlineTitle")} />
                    </div>
                  ) : (
                    <AnswerQuestions
                      focusTask={nativeJump?.task}
                      surface={
                        messagingEnabled && threadId
                          ? {
                              kind: "codex_collaboration",
                              readOnly: !canOperateMachine || !canOperate,
                              threadId,
                              nodeId: node.node_id,
                              origin: "thread",
                            }
                          : null
                      }
                      ids={items
                        .filter((i) => i.type === "agentMessage")
                        .map((i) => i.id)}
                    >
                      {chatPane}
                    </AnswerQuestions>
                  )}
                </div>
                {collaborationOpen && !denied && (
                  <DiscussionDock
                    kind="codex_collaboration"
                    readOnly={!canOperate}
                    onDocument={canOperateMachine ? setMarkdownRef : undefined}
                    onQuote={
                      canOperate
                        ? (text) => setCollaborationQuote({ text })
                        : undefined
                    }
                  />
                )}
                {online && sharedComposer}
              </div>
              {!collaborationOpen && !denied && <DiscussionDock kind="codex" />}
              {isVisible && tab === "chat" && (
                <CollaborationProgress
                  myTools={
                    canUseMyTools ? (
                      <MyTools
                        tools={developments}
                        error={developmentsError}
                        onOpen={openToolProject}
                        selectedId={selectedToolId}
                        busyId={runningTurn ? selectedToolId : undefined}
                        onAction={openToolAction}
                      />
                    ) : undefined
                  }
                  threadId={denied ? null : threadId}
                  nodeId={node.node_id}
                  experts={denied ? [] : experts.groups}
                  onExpert={(turn) => {
                    if (threadId) openPanelThread(node.node_id, threadId);
                    stickRef.current = false;
                    if (collaborationOpen) discussionDock.close();
                    setNativeJump(undefined);
                    setExpertFocus({
                      question_id: turn.question_id,
                      agent_id: turn.agent_id,
                      turn_index: turn.turn_index,
                    });
                  }}
                  onGroup={(target) => {
                    if (threadId) openPanelThread(node.node_id, threadId);
                    openGroupAnswer(target);
                  }}
                  onOpenThread={openPanelThread}
                  discussion={
                    collaborationOpen && !denied ? dock.discussion : undefined
                  }
                />
              )}
            </div>,
          )}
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
      </main>
      {preview && !denied && (
        <Suspense fallback={null}>
          <FilePreview
            session={session}
            target={preview}
            nodeId={canOperate && canUsePool ? node.node_id : ""}
            threadId={threadId}
            onClose={() => setPreview(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
