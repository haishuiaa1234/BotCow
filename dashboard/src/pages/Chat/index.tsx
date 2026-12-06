import { useState, useCallback, useEffect, useRef, useMemo } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams, useLocation } from "react-router-dom";
import {
  PanelLeftOpen,
  GraduationCap,
  Users,
  Globe,
  FilePen,
  Terminal,
  FolderOpen,
  Activity,
} from "lucide-react";
import { Alert, Button, Tooltip } from "antd";
import cx from "classnames";
import { message as antMessage } from "@/utils/antdMessage";
import { showConfirmModal } from "../../utils/confirmModal";
import PlanReadyCard from "./components/PlanReadyCard";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useHitlEnabled } from "../../hooks/useHitlEnabled";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { navAllowed, userCan } from "../../utils/permissions";
import { useChat } from "./hooks/useChat";
import { useSessions, fetchAndSyncSessionArtifacts } from "./hooks/useSessions";
import * as chatStore from "./hooks/chatStore";
import { formatRunUsage, assistantTurnsFromEnd } from "./utils/chatMessages";
import { useChatSidebarState } from "./hooks/useChatSidebarState";
import { useChatHistoryRail } from "./hooks/useChatHistoryRail";
import { useChatDockPanel } from "./hooks/useChatDockPanel";
import { useChatSend, type ChatSendOverrides } from "./hooks/useChatSend";
import {
  useChatMessageQueue,
  type ChatQueueFlushContext,
  type QueuedChatItem,
} from "./hooks/useChatMessageQueue";
import { useChatNavigation } from "./hooks/useChatNavigation";
import { useChatSessionActions } from "./hooks/useChatSessionActions";

import { useChatComposerResources } from "./hooks/useChatComposerResources";
import type { HitlSessionPolicy } from "./utils/hitlSessionPolicy";
import {
  mergeAllowTools,
  parseHitlSessionPolicy,
} from "./utils/hitlSessionPolicy";
import { useChatContextWindow } from "./hooks/useChatContextWindow";
import {
  disableProviderStreamUsage,
  providerIdForTurn,
} from "../../utils/disableProviderStreamUsage";
import { useBrowserToolDetection } from "./hooks/useBrowserToolDetection";
import { useSkillRecordingWorkflow } from "./hooks/useSkillRecordingWorkflow";
import { listDockFilePathsForTree } from "./utils/dockFilePath";
import {
  shouldJumpToChromeInstall,
  WORKBENCH_BROWSER_PATH,
} from "./utils/chromeInstallGate";
import { isFileToolName } from "./constants";
import { browserApi } from "../../api/modules/browser";
import { octopAgentsApi } from "../../api/modules/octopAgents";
import { octopThreadsApi } from "../../api/modules/octopThreads";
import type { TokenUsage } from "../../api/types";
import type { ChatAttachment } from "./hooks/useChat";
import MessageList from "./components/MessageList";
import TeamExecutionProgressBar, {
  deriveTeamExecutionProgress,
} from "./components/TeamExecutionProgressBar";
import { FeedbackProvider } from "./FeedbackContext";
import ChatInput, { type ChatInputHandle } from "./components/ChatInput";
import WelcomeScreen from "./components/WelcomeScreen";
import AgentNotReadyScreen from "./components/AgentNotReadyScreen";
import ModelConfigEmpty from "./components/ModelConfigEmpty";
import AgentProfileDrawer from "../../components/AgentProfileDrawer";
import TrajectoryDrawer from "./components/TrajectoryDrawer";
import { useExpertChatWelcome } from "./hooks/useExpertQuickCards";
import { useSkills } from "../Agent/Skills/useSkills";
import { useChatSubagents } from "./hooks/useChatSubagents";
import {
  useAgent,
  selectEnabledExperts,
  projectChatAgentOption,
} from "../../context/AgentContext";
import { useLayoutMode } from "../../context/LayoutModeContext";
import { useBrowserSessionState } from "../../hooks/useBrowserSessionState";
import { prefetchVoiceConfig } from "../../hooks/useVoiceConfig";
import {
  canReadAgentRuntimeStatus,
  chatSkillCatalogAgentId,
  isSharedExpertViewer,
} from "../../utils/sharedExpert";
import { isTeamAgent } from "../../utils/teamAgent";
import ChatDockPanels from "./components/ChatDockPanels";
import type { ChatDockAddTabHandlers } from "./components/ChatDockPanel";
import { ChatFilePreviewProvider } from "./ChatFilePreviewContext";
import { ChatAgentProfileProvider } from "./ChatAgentProfileContext";
import { useSharedTeamMembers } from "./hooks/useSharedTeamMembers";
import {
  ChatToolDockProvider,
  dockTabIdForToolCall,
} from "./ChatToolDockContext";
import ChatSidebarPanel from "./components/ChatSidebarPanel";
import ChatTitleBar from "./components/ChatTitleBar";
import DiscussionButton from "../Messages/DiscussionButton";
import DiscussionDock from "../Messages/DiscussionDock";
import CollaborationProgress from "../Messages/CollaborationProgress";
import type {
  ExpertAnswerTarget,
  GroupAnswerTarget,
} from "../Messages/taskNavigation";
import ChatPane from "../Messages/ChatPane";
import { imApi, type ImContact } from "../../api/modules/im";
import { contextLines, encodeMentions } from "../../utils/imMessages";
import { useExpertQuestions } from "../Codex/ExpertQuestions";
import type { CollaborationRecipient } from "../Codex/ChatComposer";
import {
  discussionDock,
  imView,
  useDiscussionDock,
  useImView,
  useImViewFocusMessageId,
} from "../Messages/dockStore";
import ImLinkOpener from "../Messages/ImLinkOpener";
import CodexConversations from "../Codex/CodexConversations";
import { useCodexChat } from "../Codex/codexChat";
import { AnswerQuestions } from "../Messages/AnswerQuestions";
import { imStore, useImEnabled, useImSnapshot } from "../../context/imStore";
import SessionShareMark from "./components/SessionShareMark";
import TeamChatBadge from "./components/TeamChatBadge";
import RemoteExpertHint from "./components/RemoteExpertHint";
import ChatComposerChrome from "./components/ChatComposerChrome";
import AskQuestionCard from "./components/AskQuestionCard";
import {
  findAutoResumableApproval,
  findPendingAsk,
  hasPendingHitl,
} from "./utils/pendingHitl";
import { isAgentChatReady } from "../../utils/agentError";
import { useMemoryMaintenance } from "./hooks/useMemoryMaintenance";
import MemoryMaintenanceBanner from "./components/MemoryMaintenanceBanner";
import { useHistoryMigration } from "./hooks/useHistoryMigration";
import HistoryMigrationBanner from "./components/HistoryMigrationBanner";
import { apiErrorMessage } from "../../utils/apiError";
import PwaInstallPrompt from "../../components/PwaInstallPrompt";
import { promptNeedsUserInput } from "../../utils/quickInputPrefill";
import { OPEN_NAV_RECORDS_EVENT } from "../../layouts/chatHistoryRail";
import {
  usePluginToolUis,
  setPluginUiDockHandlers,
} from "../../plugins/toolRenderers";
import styles from "./index.module.less";

export default function ChatPage() {
  return <ChatPageInner />;
}

function ChatPageInner() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  prefetchVoiceConfig();
  const { agentId: routeAgentId, threadId } = useParams<{
    agentId?: string;
    threadId?: string;
  }>();
  usePluginToolUis({
    agentId: routeAgentId ?? null,
    threadId: threadId ?? null,
  });
  const isMobile = useIsMobile();
  const user = useCurrentUser();
  const { layoutMode } = useLayoutMode();
  const isMinimalLayout = layoutMode === "minimal";
  const canTerminal = userCan(user, "terminal");
  const canConfigureModels = navAllowed(user, "models");
  const chatHistoryRail = useChatHistoryRail();
  const [browserRecording, setBrowserRecording] = useState(false);
  const [browserRecordingId, setBrowserRecordingId] = useState<string | null>(
    null,
  );
  const [, setBrowserLastRecordingId] = useState<string | null>(null);
  const {
    sidebarOpen,
    setSidebarOpen,
    sidebarWidth,
    isSidebarResizing,
    sidebarElRef,
    handleSidebarResizeStart,
  } = useChatSidebarState(isMobile);

  // Pre-fill text from router state or module-level pending prefill
  // (set by cron-jobs suggestions before navigating here).
  // Stored as a ref (not state) so it never triggers a parent re-render —
  // re-renders would cause ChatInput to receive a new initialText prop and
  // potentially overwrite text the user is already editing.
  const prefillInputRef = useRef(
    chatStore.consumePendingPrefillText() ||
      ((location.state as { prefillInput?: string } | null)?.prefillInput ??
        ""),
  );
  // Imperative handle to push a new prefill into the already-mounted ChatInput.
  const chatInputRef = useRef<ChatInputHandle | null>(null);

  // Clear the router state after consuming prefillInput so it doesn't persist
  // on subsequent visits or page refreshes.
  useEffect(() => {
    if (prefillInputRef.current) {
      navigate(location.pathname, { replace: true, state: {} });
    }
    // Only run once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // When location.state arrives with a new prefillInput (component already mounted,
  // user navigated here again from another page), push it imperatively so we
  // never trigger a parent re-render that could disrupt the user's editing.
  useEffect(() => {
    const pending = chatStore.consumePendingPrefillText();
    const val =
      pending ||
      ((location.state as { prefillInput?: string } | null)?.prefillInput ??
        "");
    if (val && val !== prefillInputRef.current) {
      prefillInputRef.current = val;
      chatInputRef.current?.setPrefillText(val);
      navigate(location.pathname, { replace: true, state: {} });
    }
  }, [location.state, location.pathname, navigate]);

  const activeThreadId = threadId || null;

  const {
    activeAgentId,
    agents,
    setActiveAgent,
    refresh: refreshAgents,
    loading: agentsLoading,
  } = useAgent();
  const resolvedAgentId = routeAgentId || activeAgentId;
  const imConversation = useImView();
  const imFocusMessageId = useImViewFocusMessageId();
  const codexSelection = useCodexChat().selection;
  const imSelfID = useImSnapshot().selfID;
  const imEnabled = useImEnabled();
  const discussion = useDiscussionDock();
  const activeChatDiscussion =
    discussion?.target.threadId === activeThreadId &&
    discussion.target.agentId === resolvedAgentId &&
    discussion.target.kind === "chat_collaboration"
      ? discussion.discussion
      : undefined;
  // Colleague messages: connect up front so unread counts show in the nav.
  useEffect(() => {
    if (imEnabled && user) void imStore.start(user.id);
  }, [imEnabled, user]);
  // On phones, keep the drawer open while browsing a machine's projects.
  useEffect(() => {
    if (
      isMobile &&
      (imConversation || codexSelection?.thread || codexSelection?.newChatNonce)
    )
      setSidebarOpen(false);
  }, [imConversation, codexSelection, isMobile, setSidebarOpen]);
  // Opening an expert conversation gives the main area back to it.
  useEffect(() => {
    imView.show(null);
  }, [routeAgentId, threadId]);
  const hitlEnabled = useHitlEnabled(resolvedAgentId);
  const activeAgent = useMemo(
    () => agents.find((a) => a.agent_id === resolvedAgentId) ?? null,
    [agents, resolvedAgentId],
  );
  const sharedTeamMembers = useSharedTeamMembers(activeAgent);
  const agentChatReady = isAgentChatReady(activeAgent?.state, activeAgent);
  const trajectoryEnabled =
    activeAgent !== null && activeAgent.config?.enable_trajectory !== false;
  const sharedExpertViewer = isSharedExpertViewer(activeAgent ?? {}, user);
  const isTeamChat = isTeamAgent(activeAgent);
  const [agentProfileOpen, setAgentProfileOpen] = useState(false);
  const [profileAgentId, setProfileAgentId] = useState<string | null>(null);
  const profileAgent = useMemo(() => {
    if (!profileAgentId || profileAgentId === activeAgent?.agent_id) {
      return activeAgent;
    }
    const found = agents.find((item) => item.agent_id === profileAgentId);
    if (found) return found;
    if (!activeAgent) return null;
    return {
      ...activeAgent,
      agent_id: profileAgentId,
      name: profileAgentId,
      kind: "expert",
      member_ids: undefined,
      description: null,
    };
  }, [profileAgentId, agents, activeAgent]);
  const profileOpenLabel = isTeamChat
    ? t("chat.agentProfile.openTeam")
    : t("chat.agentProfile.open");
  const ProfileIcon = isTeamChat ? Users : GraduationCap;
  const noAgents = !agentsLoading && agents.length === 0;

  // Sidebar only lists "enabled" experts (harness running). Stopped / failed
  // experts are hidden so the nav stays focused on agents that can actually
  // chat right now — including the focused expert the user just stopped. The
  // main panel still renders ``AgentNotReadyScreen`` on the same URL so users
  // see a clear path back to ``/experts`` to re-enable it.
  const sidebarAgents = useMemo(
    () => selectEnabledExperts(agents, resolvedAgentId, { pinActive: false }),
    [agents, resolvedAgentId],
  );

  /**
   * Experts the user owns that are not chat-ready. The history rail only lists
   * agents that can chat, so it needs this to tell "you have no experts" apart
   * from "none of yours are running" before offering the create-expert nudge.
   */
  const unreadyExperts = Math.max(0, agents.length - sidebarAgents.length);

  const {
    status: memoryMaint,
    visible: memoryMaintVisible,
    blocking: memoryMaintBlocking,
    connectionLost: memoryMaintConnectionLost,
  } = useMemoryMaintenance(
    resolvedAgentId,
    agentChatReady &&
      !noAgents &&
      canReadAgentRuntimeStatus(activeAgent ?? {}, user),
  );
  const historyMigration = useHistoryMigration(
    resolvedAgentId,
    agentChatReady && !noAgents && !sharedExpertViewer,
  );

  useEffect(() => {
    void refreshAgents({ silent: true });
  }, [refreshAgents]);

  const {
    quickCards: expertQuickCards,
    composerActions: expertComposerActions,
    welcomeSuffix,
  } = useExpertChatWelcome(activeAgent);
  const { skills: chatSkills } = useSkills(
    chatSkillCatalogAgentId(resolvedAgentId, agentChatReady, agentsLoading),
  );
  const chatSubagents = useChatSubagents(
    chatSkillCatalogAgentId(resolvedAgentId, agentChatReady, agentsLoading),
  );
  const [trajectoryDrawerOpen, setTrajectoryDrawerOpen] = useState(false);
  const [turnRailVisible, setTurnRailVisible] = useState(false);
  const {
    sessions,
    loading: sessionsLoading,
    hasMore: sessionsHasMore,
    loadingMore: sessionsLoadingMore,
    createSession,
    deleteSession,
    renameSession,
    pinSession,
    fetchSessions,
    loadMoreSessions,
    fetchAllSessions,
    ensureThreadInList,
    clearUnreadCounts,
  } = useSessions(resolvedAgentId ?? null);

  const handleLoadMoreSessions = useCallback(() => {
    void loadMoreSessions(activeThreadId ?? undefined);
  }, [loadMoreSessions, activeThreadId]);

  const handleFetchAllSessions = useCallback(() => {
    void fetchAllSessions(activeThreadId ?? undefined);
  }, [fetchAllSessions, activeThreadId]);

  useEffect(() => {
    if (routeAgentId && routeAgentId !== activeAgentId) {
      setActiveAgent(routeAgentId);
    }
  }, [routeAgentId, activeAgentId, setActiveAgent]);

  // Agent profile is agent-scoped — close when switching between two agents.
  const prevProfileAgentRef = useRef(resolvedAgentId);
  useEffect(() => {
    const prev = prevProfileAgentRef.current;
    prevProfileAgentRef.current = resolvedAgentId;
    if (prev == null || resolvedAgentId == null || prev === resolvedAgentId) {
      return;
    }
    setAgentProfileOpen(false);
    setProfileAgentId(null);
    setTrajectoryDrawerOpen(false);
  }, [resolvedAgentId]);

  // Weak stream resume may skip intermediate tokens — hint once after rebind.
  useEffect(() => {
    return chatStore.onStreamEvent((event) => {
      if (event.kind === "streamResume") {
        const key = activeThreadId || "__empty__";
        if (event.sessionId !== key) return;
        antMessage.info(t("chat.streamResumed"));
        return;
      }
      if (event.kind !== "streamEnd") return;
      const key = activeThreadId || "__empty__";
      if (event.sessionId !== key || !resolvedAgentId || key === "__empty__") {
        return;
      }
      void fetchAndSyncSessionArtifacts(resolvedAgentId, key);
    });
  }, [activeThreadId, resolvedAgentId, t]);

  // Refresh thread artifacts after file-producing tools finish (mid-turn updates).
  useEffect(() => {
    return chatStore.onToolEvent((event) => {
      if (event.kind !== "toolDone") return;
      const key = activeThreadId || "__empty__";
      if (event.sessionId !== key || !resolvedAgentId || key === "__empty__") {
        return;
      }
      if (!isFileToolName(event.toolName)) return;
      void fetchAndSyncSessionArtifacts(resolvedAgentId, key);
    });
  }, [activeThreadId, resolvedAgentId]);

  const {
    messages,
    isStreaming,
    thinkingStartedAt,
    historyLoading,
    historyError,
    historyHasMore,
    historyLoadingMore,
    historyRefreshing,
    historyHydrated,
    runUsage,
    contextUsage,
    pendingPlanPath,
    liveSpeakers,
    activeTurnId,
    botProgress,
    orcaDagRun,
    sendMessage,
    editAndResend,
    cancelStream,
    loadHistory,
    loadMoreHistory,
    refreshHistory,
    retryHistory,
    clearMessages,
    resumeHitl,
  } = useChat(activeThreadId, resolvedAgentId, isTeamChat);

  const hasPendingHitlPause = useMemo(
    () => hasPendingHitl(messages),
    [messages],
  );
  const pendingAsk = useMemo(() => findPendingAsk(messages), [messages]);
  const autoResumedApprovalRef = useRef<string | null>(null);

  const refreshBrowserRef = useRef<() => void>(() => {});

  const { hasBrowserTool, setHasBrowserTool } = useBrowserToolDetection(
    activeThreadId,
    messages,
    () => refreshBrowserRef.current(),
  );

  const {
    sessionId: browserSessionId,
    state: browserSessionState,
    controlOwner: browserControlOwner,
    environment: browserEnvironment,
    refresh: refreshBrowserSession,
  } = useBrowserSessionState(
    threadId,
    hasBrowserTool,
    activeAgent?.bridge ? activeAgent.bridge_connection_id : null,
  );

  refreshBrowserRef.current = refreshBrowserSession;

  const {
    dockOpen,
    dockMode,
    openTabs,
    activeTabId,
    panelSizes: dockPanelSizes,
    isResizing: dockIsResizing,
    handleResizeStart: dockHandleResizeStart,
    handleClose: handleDockClose,
    handleModeChange: handleDockModeChange,
    openFileList,
    openFileAt,
    openKnowledgeCitation,
    openWorkspaceTab,
    openBrowserTab,
    openTerminalTab,
    toggleBrowserPanel,
    toggleWorkspacePanel,
    toggleTerminalPanel,
    openToolUiTab,
    focusToolUiTab,
    closeTab: closeDockTab,
    setActiveTab: setDockActiveTab,
  } = useChatDockPanel(isMobile, resolvedAgentId);

  const chromeCheckInFlightRef = useRef(false);
  const bridgeConnectionId =
    activeAgent?.bridge && activeAgent.bridge_connection_id
      ? activeAgent.bridge_connection_id
      : null;
  const ensureChromeThen = useCallback(
    async (then: () => void) => {
      // A live session means Chrome is already running — skip the probe.
      if (!browserSessionId) {
        if (chromeCheckInFlightRef.current) return;
        chromeCheckInFlightRef.current = true;
        try {
          const env = await browserApi.checkEnvStatus(resolvedAgentId);
          if (shouldJumpToChromeInstall(env)) {
            // Peer Chromium install is not tunneled — only nudge local install UX.
            if (bridgeConnectionId) {
              showConfirmModal(
                {
                  title: t("browserWorkspace.chromeMissingTitle"),
                  content: t("chat.remoteExpert.manageToast"),
                  okText: t("common.confirm"),
                  cancelText: t("common.cancel"),
                },
                { isMobile },
              );
              return;
            }
            showConfirmModal(
              {
                title: t("browserWorkspace.chromeMissingTitle"),
                content: t("browserWorkspace.chromeMissingJumpToInstall"),
                okText: t("common.confirm"),
                cancelText: t("common.cancel"),
                onOk: () => {
                  navigate(WORKBENCH_BROWSER_PATH);
                },
              },
              { isMobile },
            );
            return;
          }
        } catch {
          // Probe failed — keep the existing open-panel behavior.
        } finally {
          chromeCheckInFlightRef.current = false;
        }
      }
      then();
    },
    [
      browserSessionId,
      bridgeConnectionId,
      isMobile,
      navigate,
      resolvedAgentId,
      t,
    ],
  );

  const handleToggleBrowserPanel = useCallback(() => {
    void ensureChromeThen(toggleBrowserPanel);
  }, [ensureChromeThen, toggleBrowserPanel]);

  const handleOpenBrowserTab = useCallback(() => {
    void ensureChromeThen(openBrowserTab);
  }, [ensureChromeThen, openBrowserTab]);

  const dockAddTab = useMemo((): ChatDockAddTabHandlers => {
    const handlers: ChatDockAddTabHandlers = {
      onOpenBrowser: handleOpenBrowserTab,
    };
    if (!sharedExpertViewer) {
      handlers.onOpenWorkspace = openWorkspaceTab;
      handlers.workspaceDisabled = !agentChatReady;
      handlers.workspaceDisabledHint = t("workspace.requiresRunning");
      handlers.onOpenFiles = openFileList;
    }
    if (canTerminal) {
      handlers.onOpenTerminal = openTerminalTab;
    }
    return handlers;
  }, [
    agentChatReady,
    canTerminal,
    handleOpenBrowserTab,
    openFileList,
    openTerminalTab,
    openWorkspaceTab,
    sharedExpertViewer,
    t,
  ]);

  const closeToolUiPanel = useCallback(
    (callId: string) => {
      closeDockTab(dockTabIdForToolCall(callId));
    },
    [closeDockTab],
  );

  useEffect(() => {
    setPluginUiDockHandlers({
      openSidePanel: openToolUiTab,
      closeSidePanel: closeToolUiPanel,
    });
    return () => setPluginUiDockHandlers({});
  }, [openToolUiTab, closeToolUiPanel]);

  const composerSession = useMemo(
    () => sessions.find((session) => session.id === activeThreadId) ?? null,
    [sessions, activeThreadId],
  );

  const panelFilePaths = useMemo(() => {
    const fromTabs = openTabs
      .filter((tab) => tab.kind === "file")
      .map((tab) => ({
        path: tab.path,
        ...(tab.agentId ? { agentId: tab.agentId } : {}),
      }));
    const fromThread = (composerSession?.artifacts ?? []).map((item) => ({
      path: item.path,
      ...(item.agent_id ? { agentId: item.agent_id } : {}),
    }));
    return listDockFilePathsForTree(
      [...fromThread, ...fromTabs],
      resolvedAgentId,
    );
  }, [openTabs, resolvedAgentId, composerSession?.artifacts]);

  const dockAgentNameById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const a of agents) {
      if (a.agent_id) map[a.agent_id] = a.name || a.agent_id;
    }
    return map;
  }, [agents]);

  const {
    selectedModel,
    setSelectedModel,
    selectedConnectors,
    selectedKnowledgeBaseIds,
    chatConnectors,
    chatKnowledgeBases,
    availableModels,
    modelsReady,
    activeModelRef,
    preferredModel,
    reasoningMode,
    reasoningEffort,
    handleReasoningChange,
    conversationMode,
    handleConversationModeChange,
    hitlPolicy,
    handleHitlPolicyChange,
    handleConnectorsChange,
    handleKnowledgeBaseIdsChange,
  } = useChatComposerResources(
    resolvedAgentId,
    activeThreadId,
    composerSession?.modelRef,
    composerSession?.reasoningMode,
    composerSession?.reasoningEffort,
    composerSession?.conversationMode,
    composerSession?.hitlPolicy,
    composerSession?.owned !== false,
  );

  const { contextMaxTokens, contextUsedTokens } = useChatContextWindow(
    messages,
    contextUsage,
    selectedModel,
    availableModels,
    activeAgent?.default_model,
    preferredModel || activeModelRef,
    activeAgent,
  );

  const sessionUsage = useMemo(() => {
    const acc: TokenUsage = {};
    for (const msg of messages) {
      const u = msg.usage;
      if (!u) continue;
      if (typeof u.input_tokens === "number") {
        acc.input_tokens = (acc.input_tokens || 0) + u.input_tokens;
      }
      if (typeof u.cache_read_tokens === "number") {
        acc.cache_read_tokens =
          (acc.cache_read_tokens || 0) + u.cache_read_tokens;
      }
      if (typeof u.output_tokens === "number") {
        acc.output_tokens = (acc.output_tokens || 0) + u.output_tokens;
      }
      if (typeof u.total_tokens === "number") {
        acc.total_tokens = (acc.total_tokens || 0) + u.total_tokens;
      }
      if (typeof u.decision_saved === "number") {
        acc.decision_saved = (acc.decision_saved || 0) + u.decision_saved;
      }
    }
    if (
      !acc.input_tokens &&
      !acc.output_tokens &&
      !acc.total_tokens &&
      !acc.decision_saved
    ) {
      return null;
    }
    return acc;
  }, [messages]);
  const decisionSaved =
    (sessionUsage?.decision_saved ?? 0) +
    (isStreaming ? runUsage?.decision_saved ?? 0 : 0);
  const sessionUsageLabel = formatRunUsage(sessionUsage, {
    input: t("chatUsage.input"),
    output: t("chatUsage.output"),
    total: t("chatUsage.total"),
    cacheHit: t("chatUsage.cacheHit"),
    decisionSaved: t("chatUsage.decisionSaved"),
  });

  const { resetNavForAgentSwitch, markInitialNavDone } = useChatNavigation({
    routeAgentId,
    threadId,
    resolvedAgentId,
    activeThreadId,
    sessions,
    sessionsLoading,
    prefillInputRef,
    loadHistory,
    clearMessages,
    ensureThreadInList,
    fetchSessions,
    refreshAgents,
  });

  // Full projection — used by surfaces that render an *existing* agent chip
  // (the preview bar above the composer and historical message chips). They
  // must still find an expert that was running when the user picked it but
  // has since been stopped, otherwise the chip silently vanishes.
  const chatAgentOptions = useMemo(
    () => [
      ...agents.map(projectChatAgentOption),
      ...sharedTeamMembers.filter(
        (member) => !agents.some((agent) => agent.agent_id === member.agent_id),
      ),
    ],
    [agents, sharedTeamMembers],
  );
  // Subset for the chat-side *pickers* (`@` button popover, `@` mention menu).
  // Only running experts — picking a stopped one would dispatch into an
  // unloaded harness and silently fail.
  // Bridge sessions: only peers on the same connection (local ask_agent
  // cannot reach them; peer ask_agent cannot reach local experts).
  const chatAgentOptionsPickable = useMemo(() => {
    let list = selectEnabledExperts(agents, null, { pinActive: false });
    if (activeAgent?.bridge && activeAgent.bridge_connection_id) {
      const cid = activeAgent.bridge_connection_id;
      list = list.filter(
        (item) => item.bridge && item.bridge_connection_id === cid,
      );
    } else {
      list = list.filter((item) => !item.bridge);
    }
    return list.map(projectChatAgentOption);
  }, [agents, activeAgent?.bridge, activeAgent?.bridge_connection_id]);
  const teamExpertOptions = useMemo(() => {
    if (!isTeamChat) return chatAgentOptionsPickable;
    const ids = new Set([
      ...(activeAgent?.member_ids ?? []),
      ...sharedTeamMembers.map((member) => member.agent_id),
    ]);
    return chatAgentOptions.filter((item) => ids.has(item.agent_id));
  }, [
    isTeamChat,
    activeAgent?.member_ids,
    chatAgentOptions,
    chatAgentOptionsPickable,
    sharedTeamMembers,
  ]);

  const composerLookups = useMemo(
    () => ({
      skills: chatSkills,
      connectors: chatConnectors,
      knowledgeBases: chatKnowledgeBases,
      agents: chatAgentOptions,
      models: availableModels,
    }),
    [
      chatSkills,
      chatConnectors,
      chatKnowledgeBases,
      chatAgentOptions,
      availableModels,
    ],
  );

  const { handleSend } = useChatSend({
    resolvedAgentId,
    activeThreadId,
    selectedModel,
    selectedConnectors,
    selectedKnowledgeBaseIds,
    reasoningMode,
    reasoningEffort,
    conversationMode,
    hitlPolicy,
    defaultModel: activeAgent?.default_model ?? null,
    sendMessage,
    createSession,
    onAutoRecordingStarted: useCallback((recordingId: string) => {
      setBrowserRecording(true);
      setBrowserRecordingId(recordingId);
      setBrowserLastRecordingId(recordingId);
    }, []),
    t,
  });

  // --- Skill recording workflow ---
  const { interceptUserMessage } = useSkillRecordingWorkflow({
    agentId: resolvedAgentId,
    threadId: activeThreadId,
    browserRecording,
    browserRecordingId,
    setBrowserRecording,
    setBrowserRecordingId,
    setBrowserLastRecordingId,
  });

  const sharedTurnBusy = useCallback(
    (threadId?: string | null) => {
      const id = threadId || activeThreadId || "";
      if (!id) return false;
      const session =
        id === activeThreadId
          ? composerSession
          : sessions.find((item) => item.id === id);
      if (!session?.contributed) return false;
      return chatStore.sharedTurnBlocksSender(id, user?.id, true);
    },
    [activeThreadId, composerSession, sessions, user?.id],
  );

  useEffect(() => {
    return chatStore.onSharedTurnBusy((event) => {
      if (
        event.sessionId &&
        activeThreadId &&
        event.sessionId !== activeThreadId
      ) {
        return;
      }
      antMessage.warning(t("chat.sharedTurnBusy"));
    });
  }, [activeThreadId, t]);

  // Wrap handleSend: skill-recording keywords, then pending HITL routing.
  // An open ask pause must become respond-resume (not a new turn); any other
  // pending HITL must not start a turn that would cancel the interrupt.
  const wrappedHandleSend = useCallback(
    (
      text: string,
      attachments?: ChatAttachment[],
      overrides?: ChatSendOverrides,
    ) => {
      const targetThreadId = overrides?.threadId ?? activeThreadId ?? undefined;
      if (sharedTurnBusy(targetThreadId)) {
        antMessage.warning(t("chat.sharedTurnBusy"));
        return;
      }
      if (interceptUserMessage(text)) {
        // The workflow intercepted the message — don't send it to the agent
        return;
      }
      const ask =
        targetThreadId && targetThreadId === activeThreadId
          ? pendingAsk
          : targetThreadId
          ? findPendingAsk(chatStore.getSnapshot(targetThreadId).messages)
          : pendingAsk;
      if (ask) {
        const trimmed = text.trim();
        if (attachments && attachments.length > 0) {
          antMessage.warning(t("chat.ask.useCardForAttachments"));
          return;
        }
        if (!trimmed) return;
        resumeHitl(
          ask.actions.map(() => ({ type: "respond", message: trimmed })),
          targetThreadId,
        );
        return;
      }
      const blocked =
        targetThreadId && targetThreadId === activeThreadId
          ? hasPendingHitlPause
          : targetThreadId
          ? hasPendingHitl(chatStore.getSnapshot(targetThreadId).messages)
          : hasPendingHitlPause;
      if (blocked) {
        antMessage.warning(t("chat.hitl.finishPendingFirst"));
        return;
      }
      handleSend(text, attachments, overrides);
    },
    [
      interceptUserMessage,
      handleSend,
      pendingAsk,
      hasPendingHitlPause,
      activeThreadId,
      resumeHitl,
      sharedTurnBusy,
      t,
    ],
  );

  const flushQueuedItem = useCallback(
    (item: QueuedChatItem, ctx: ChatQueueFlushContext): boolean => {
      if (!ctx.threadId) {
        antMessage.error(t("chat.queue.flushFailed"));
        return false;
      }
      // Bypass skill-recording intercept — queued text must not be swallowed
      // after it has already left the queue. Target the queued thread/agent so
      // background streamEnd flushes do not send into the active session.
      const ok = handleSend(item.text, item.attachments, {
        composerContext: item.composerContext,
        modelRef: item.modelRef,
        selectedModel: item.composerContext?.model ?? item.modelRef ?? null,
        selectedConnectors: item.composerContext?.connectors,
        selectedKnowledgeBaseIds: item.composerContext?.knowledgeBaseIds,
        selectedTargetAgents: item.composerContext?.targetAgents,
        threadId: ctx.threadId,
        agentId: ctx.agentId || undefined,
      });
      if (!ok) {
        antMessage.error(t("chat.queue.flushFailed"));
      }
      return ok;
    },
    [handleSend, t],
  );

  const membersStillTalking =
    isTeamChat &&
    liveSpeakers.some(
      (id) => id.trim() && id !== (activeAgent?.agent_id ?? ""),
    );

  const shouldDeferQueueFlush = useCallback(
    (threadId: string) => {
      const snap = chatStore.getSnapshot(threadId);
      if (hasPendingHitl(snap.messages)) return true;
      if (!isTeamChat) return false;
      const hostId = activeAgent?.agent_id ?? "";
      return snap.liveSpeakers.some((id) => id.trim() && id !== hostId);
    },
    [activeAgent?.agent_id, isTeamChat],
  );

  const {
    items: queuedItems,
    enqueue: enqueueQueued,
    remove: removeQueued,
    reclaim: reclaimQueued,
    clear: clearQueued,
  } = useChatMessageQueue({
    agentId: resolvedAgentId,
    threadId: activeThreadId,
    isStreaming: isStreaming || membersStillTalking,
    onFlush: flushQueuedItem,
    shouldDeferFlush: shouldDeferQueueFlush,
  });

  // While streaming, Enter/Send parks a local chip; ↑ Steer on the chip row
  // commits sendSteerWhileBusy. The click always acts: the
  // server routes delivery=auto (busy → steer queue, idle → new turn); a
  // dead socket degrades to the normal send path — never a silent no-op.
  const enqueueUnlessSharedBusy = useCallback<typeof enqueueQueued>(
    (input) => {
      if (sharedTurnBusy(activeThreadId)) {
        antMessage.warning(t("chat.sharedTurnBusy"));
        return "empty";
      }
      return enqueueQueued(input);
    },
    [activeThreadId, enqueueQueued, sharedTurnBusy, t],
  );

  const handleSteerQueued = useCallback(
    (id: string) => {
      const key = activeThreadId || "";
      const item = queuedItems.find((q) => q.id === id);
      if (!item || !key) return;
      if (sharedTurnBusy(key)) {
        antMessage.warning(t("chat.sharedTurnBusy"));
        return;
      }
      const turnId = activeTurnId || chatStore.getActiveTurnId(key) || "";
      const result = chatStore.sendSteerWhileBusy(key, item.text, {
        expectedTurnId: turnId || undefined,
        attachments: item.attachments,
      });
      if (result === "empty") return;
      removeQueued(id);
      if (result === "no_socket") {
        wrappedHandleSend(item.text, item.attachments);
      }
    },
    [
      activeThreadId,
      activeTurnId,
      queuedItems,
      removeQueued,
      sharedTurnBusy,
      t,
      wrappedHandleSend,
    ],
  );

  const handleWithdrawSteer = useCallback(
    (messageId: string) => {
      const key = activeThreadId || "";
      if (!key) return;
      const result = chatStore.withdrawCommittedSteer(key, messageId);
      if (result === "pending_ack") {
        antMessage.info(t("chat.steer.withdrawPending"));
      }
    },
    [activeThreadId, t],
  );

  // Committed steers live in the transcript (optimistic row settled by
  // server frames) — the chip panel holds only uncommitted local drafts
  // (the queue row settles on commit).
  const displayQueuedItems = queuedItems;

  const markAgentRead = useCallback(
    (agentId: string) => {
      if (!agentId) return;
      void octopAgentsApi
        .markRead(agentId)
        .then(() => {
          clearUnreadCounts(agentId);
          return refreshAgents({ silent: true });
        })
        .catch(() => {});
    },
    [clearUnreadCounts, refreshAgents],
  );

  const {
    handleNewChat: startNewChat,
    handleNewChatWithAgent,
    handleSelectSession,
    navigateToAgent,
    handleDeleteSession,
  } = useChatSessionActions({
    resolvedAgentId,
    activeThreadId,
    sessions,
    isMobile,
    setActiveAgent,
    setSidebarOpen,
    setSelectedModel,
    setHasBrowserTool,
    deleteSession,
    clearMessages,
    resetNavForAgentSwitch,
    markInitialNavDone,
    markAgentRead,
  });

  const handleNewChat = useCallback(() => {
    clearQueued();
    startNewChat();
  }, [clearQueued, startNewChat]);

  useEffect(() => {
    return chatStore.onSlashAction((ev) => {
      if (ev.action === "switch_agent" && ev.agent_id) {
        navigateToAgent(ev.agent_id);
      }
      if (
        ev.action === "set_conversation_mode" &&
        (ev.mode === "ask" || ev.mode === "plan" || ev.mode === "craft")
      ) {
        handleConversationModeChange(ev.mode);
      }
    });
  }, [navigateToAgent, handleConversationModeChange]);

  const handlePromptClick = useCallback(
    (text: string, options?: { prefill?: boolean }) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      if (options?.prefill || promptNeedsUserInput(text)) {
        prefillInputRef.current = trimmed;
        chatInputRef.current?.setPrefillText(trimmed);
        return;
      }
      wrappedHandleSend(trimmed);
    },
    [wrappedHandleSend],
  );

  const handleAcpPermissionSelect = useCallback(
    (permissionMessage: string) => {
      wrappedHandleSend(permissionMessage);
    },
    [wrappedHandleSend],
  );

  const handleHitlDecision = useCallback(
    (
      decisions: Array<{ type: string; message?: string }>,
      policy?: HitlSessionPolicy,
      pendingId?: string,
    ) => {
      if (policy) {
        const next =
          policy.mode === "allow_tools"
            ? mergeAllowTools(hitlPolicy, policy.tools ?? [])
            : policy;
        const pending = findAutoResumableApproval(next, messages);
        if (pending && activeThreadId) {
          autoResumedApprovalRef.current = `${activeThreadId}:${pending.messageId}`;
        }
        handleHitlPolicyChange(next, { persist: false });
        resumeHitl(
          decisions,
          activeThreadId ?? undefined,
          undefined,
          next,
          pendingId ?? pending?.pendingId,
        );
        return;
      }
      resumeHitl(
        decisions,
        activeThreadId ?? undefined,
        undefined,
        undefined,
        pendingId,
      );
    },
    [resumeHitl, activeThreadId, handleHitlPolicyChange, hitlPolicy, messages],
  );

  const handleComposerHitlPolicyChange = useCallback(
    (policy: HitlSessionPolicy) => {
      const pending = findAutoResumableApproval(policy, messages);
      handleHitlPolicyChange(policy, { persist: !pending });
      if (!pending) return;
      if (activeThreadId) {
        autoResumedApprovalRef.current = `${activeThreadId}:${pending.messageId}`;
      }
      resumeHitl(
        pending.actions.map(() => ({ type: "approve" })),
        activeThreadId ?? undefined,
        undefined,
        policy,
        pending.pendingId,
      );
    },
    [handleHitlPolicyChange, messages, resumeHitl, activeThreadId],
  );

  useEffect(() => {
    if (isStreaming || !activeThreadId) return;
    const sessionPolicy = parseHitlSessionPolicy(composerSession?.hitlPolicy);
    const threadId = activeThreadId;
    // A pause can be projected twice. Wait until the latest card is the one
    // we resume, instead of approving an id the next frame already expired.
    const timer = window.setTimeout(() => {
      const pending = findAutoResumableApproval(
        sessionPolicy,
        chatStore.getSnapshot(threadId).messages,
      );
      if (!pending?.pendingId) {
        autoResumedApprovalRef.current = null;
        return;
      }
      const resumeKey = `${threadId}:${pending.messageId}`;
      if (autoResumedApprovalRef.current === resumeKey) return;
      autoResumedApprovalRef.current = resumeKey;
      resumeHitl(
        pending.actions.map(() => ({ type: "approve" })),
        threadId,
        undefined,
        sessionPolicy,
        pending.pendingId,
      );
    }, 50);
    return () => window.clearTimeout(timer);
  }, [
    composerSession?.hitlPolicy,
    messages,
    activeThreadId,
    resumeHitl,
    isStreaming,
  ]);

  /** Close an ask pause without answering: ``respond`` is the only decision
   *  the agent allows for ``ask_user_question``, so tell it to wrap up. */
  const handleAskDismiss = useCallback(
    (actions: unknown[]) => {
      resumeHitl(
        actions.map(() => ({
          type: "respond",
          message: t("chat.ask.dismissMessage"),
        })),
        activeThreadId ?? undefined,
        true,
      );
    },
    [resumeHitl, activeThreadId, t],
  );

  useEffect(() => {
    let cancelled = false;
    browserApi
      .recordReplayStatus()
      .then((status) => {
        if (cancelled) return;
        setBrowserRecording(Boolean(status.active));
        setBrowserRecordingId(status.active?.recordingId ?? null);
        if (status.latestRecordingId) {
          setBrowserLastRecordingId(status.latestRecordingId);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // Regenerate: re-send the last user message before this assistant message
  const handleRegenerate = useCallback(
    (messageId: string) => {
      if (hasPendingHitlPause) {
        antMessage.warning(t("chat.hitl.finishPendingFirst"));
        return;
      }
      const idx = messages.findIndex((m) => m.id === messageId);
      if (idx < 0) return;
      // Find the user message that preceded this assistant response
      let userMsg: (typeof messages)[0] | undefined;
      for (let i = idx - 1; i >= 0; i--) {
        if (messages[i].role === "user") {
          userMsg = messages[i];
          break;
        }
      }
      if (!userMsg) return;
      wrappedHandleSend(userMsg.content, userMsg.attachments);
    },
    [messages, wrappedHandleSend, hasPendingHitlPause, t],
  );

  const handleDisableStreamUsage = useCallback(async () => {
    let lastUserModel: string | null = null;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === "user") {
        lastUserModel = messages[i].composerContext?.model ?? null;
        break;
      }
    }
    const providerId = providerIdForTurn(availableModels, [
      lastUserModel,
      selectedModel,
      activeAgent?.default_model,
      preferredModel,
      activeModelRef,
    ]);
    if (providerId == null) {
      antMessage.error(t("chat.disableStreamUsageFailed"));
      return false;
    }
    try {
      await disableProviderStreamUsage(providerId);
      antMessage.success(t("chat.disableStreamUsageSuccess"));
      return true;
    } catch {
      antMessage.error(t("chat.disableStreamUsageFailed"));
      return false;
    }
  }, [
    availableModels,
    selectedModel,
    activeAgent?.default_model,
    preferredModel,
    activeModelRef,
    messages,
    t,
  ]);

  // Edit user message: truncate history from that message onwards, replace
  // its content, and re-send — mirrors Claude / ChatGPT "edit message" behaviour.
  const handleEditUserMessage = useCallback(
    (messageId: string, newText: string) => {
      if (!activeThreadId) return;
      if (hasPendingHitlPause) {
        antMessage.warning(t("chat.hitl.finishPendingFirst"));
        return;
      }
      editAndResend(messageId, newText, "", resolvedAgentId ?? "");
    },
    [activeThreadId, editAndResend, resolvedAgentId, hasPendingHitlPause, t],
  );

  const [forking, setForking] = useState(false);
  const forkDisabled = forking || isStreaming || hasPendingHitlPause;
  const forkDisabledHint =
    !forking && (isStreaming || hasPendingHitlPause)
      ? t("chat.forkDisabledWhileBusy")
      : undefined;
  const hasAssistantReply = useMemo(
    () =>
      messages.some(
        (message) =>
          message.role === "assistant" &&
          !message.toolData &&
          Boolean(
            (message.content && message.content.trim()) ||
              (message.attachments && message.attachments.length > 0),
          ),
      ),
    [messages],
  );
  const sessionForkDisabled = forkDisabled || !hasAssistantReply;
  const sessionForkDisabledHint = !hasAssistantReply
    ? t("chat.forkNoAssistant")
    : forkDisabledHint;

  const navigateToForkedThread = useCallback(
    async (
      agent: string,
      created: { thread_id: string; copied_messages: number },
    ) => {
      await ensureThreadInList(created.thread_id);
      navigate(`/chat/${agent}/${created.thread_id}`);
      antMessage.success(
        created.copied_messages > 0
          ? t("chat.forkSuccess")
          : t("chat.forkSuccessEmpty"),
      );
    },
    [ensureThreadInList, navigate, t],
  );

  const handleForkAssistantMessage = useCallback(
    async (messageId: string) => {
      const agent = resolvedAgentId;
      if (!agent || !activeThreadId || forkDisabled) return;
      const idx = messages.findIndex((message) => message.id === messageId);
      if (idx < 0) return;
      const assistantMsg = messages[idx];
      if (assistantMsg.role !== "assistant" || assistantMsg.toolData) return;
      const turnsFromEnd = assistantTurnsFromEnd(messages, messageId);
      if (turnsFromEnd < 1) return;
      setForking(true);
      try {
        const created = await octopThreadsApi.fork(agent, activeThreadId, {
          message_id: messageId,
          content: assistantMsg.content,
          assistant_turns_from_end: turnsFromEnd,
        });
        await navigateToForkedThread(agent, created);
      } catch (error) {
        antMessage.error(apiErrorMessage(error, t("chat.forkFailed"), t));
      } finally {
        setForking(false);
      }
    },
    [
      activeThreadId,
      forkDisabled,
      messages,
      navigateToForkedThread,
      resolvedAgentId,
      t,
    ],
  );

  const handleForkSession = useCallback(
    async (threadId: string, agentId?: string | null) => {
      const agent = agentId || resolvedAgentId;
      if (!agent || !threadId || forking) return;
      if (threadId === activeThreadId && (isStreaming || hasPendingHitlPause)) {
        antMessage.warning(t("chat.forkDisabledWhileBusy"));
        return;
      }
      if (threadId === activeThreadId && !hasAssistantReply) {
        antMessage.warning(t("chat.forkNoAssistant"));
        return;
      }
      setForking(true);
      try {
        const created = await octopThreadsApi.fork(agent, threadId, {
          assistant_turns_from_end: 1,
        });
        await navigateToForkedThread(agent, created);
      } catch (error) {
        antMessage.error(apiErrorMessage(error, t("chat.forkFailed"), t));
      } finally {
        setForking(false);
      }
    },
    [
      activeThreadId,
      forking,
      hasAssistantReply,
      hasPendingHitlPause,
      isStreaming,
      navigateToForkedThread,
      resolvedAgentId,
      t,
    ],
  );

  const hasMessages = messages.length > 0;
  // On hard refresh / deep-link into a thread, messages start empty. Showing
  // Welcome until history returns looks like a full page flash. Keep the list
  // shell while that thread is still hydrating.
  const awaitingThreadHistory = Boolean(
    activeThreadId &&
      !hasMessages &&
      !historyError &&
      (historyLoading || !historyHydrated),
  );
  const chatExperts = useExpertQuestions(
    resolvedAgentId ?? "",
    imEnabled && !imConversation && !codexSelection ? activeThreadId : null,
    user?.id,
    "chat",
  );
  const [expertFocus, setExpertFocus] = useState<ExpertAnswerTarget>();

  const showWelcome =
    !hasMessages &&
    chatExperts.groups.length === 0 &&
    !awaitingThreadHistory;

  useEffect(() => {
    if (showWelcome || !agentChatReady || noAgents) {
      setTurnRailVisible(false);
    }
  }, [showWelcome, agentChatReady, noAgents]);

  const activeSession = useMemo(() => {
    if (!activeThreadId || showWelcome) return null;
    return (
      sessions.find((s) => s.id === activeThreadId) ?? {
        id: activeThreadId,
        name: "New Chat",
        threadId: activeThreadId,
        updatedAt: null,
        channelType: "dashboard",
        isActive: true,
        hasActivity: true,
        pinned: false,
      }
    );
  }, [activeThreadId, sessions, showWelcome]);

  const activeSessionTitle = useMemo(() => {
    if (!activeSession) return null;
    const name = activeSession.name?.trim();
    if (!name || name === "New Chat") return t("chatWelcome.newChat");
    return name;
  }, [activeSession, t]);

  const ensureChatThreadId = useCallback(async (): Promise<string | null> => {
    if (activeThreadId) return activeThreadId;
    if (!resolvedAgentId) return null;
    try {
      const created = createSession();
      const resolved = await created.resolvedId;
      return resolved || created.session.threadId || created.session.id || null;
    } catch {
      return null;
    }
  }, [activeThreadId, resolvedAgentId, createSession]);

  const handleChatConsult = useCallback(
    async (
      text: string,
      recipientIds: string[],
      includeSource: boolean,
      summarize: boolean,
    ): Promise<boolean> => {
      if (!imEnabled || !resolvedAgentId) return false;
      const targetThreadId = await ensureChatThreadId();
      if (!targetThreadId) return false;
      const anchor = messages[messages.length - 1]?.id ?? "";
      return chatExperts.start(
        text,
        recipientIds,
        anchor,
        includeSource,
        summarize,
        targetThreadId,
      );
    },
    [imEnabled, resolvedAgentId, ensureChatThreadId, messages, chatExperts],
  );

  const openChatCollaboration = useCallback(
    async (
      text: string,
      recipients: CollaborationRecipient[],
      includeSource: boolean,
      summarizeSource: boolean,
      openDock = true,
    ): Promise<boolean> => {
      if (!imEnabled || !resolvedAgentId || !user) return false;
      const targetThreadId = await ensureChatThreadId();
      if (!targetThreadId) return false;
      const title = activeSessionTitle || t("chatWelcome.newChat");
      const target = {
        kind: "chat_collaboration" as const,
        threadId: targetThreadId,
        agentId: resolvedAgentId,
        title,
      };
      try {
        const collabDiscussion = recipients.length
          ? await imApi.startDiscussion({
              kind: target.kind,
              thread_id: targetThreadId,
              agent_id: resolvedAgentId,
              title,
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
          : null;
        if (!collabDiscussion) return false;
        const mentions = new Map<string, string>();
        for (const { name, imId } of recipients) {
          let label = name;
          for (let suffix = 2; mentions.has(label); suffix++)
            label = `${name} (${suffix})`;
          mentions.set(label, imId);
        }
        if (!text) {
          discussionDock.open({ discussion: collabDiscussion, target });
          return true;
        }
        await imStore.start(user.id);
        const sdk = imStore.sdk();
        const groupText = [
          ...Array.from(mentions.keys(), (name) => `@${name}`),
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
              !collabDiscussion.continuing_agent_ids?.includes(r.id)),
        );
        const context = needsGroupHistory
          ? await sdk
              .getAdvancedHistoryMessageList({
                conversationID: collabDiscussion.conversation_id,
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
        const { data: sent } = await sdk.sendMessage({
          recvID: "",
          groupID: collabDiscussion.group_id,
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
                target_id: collabDiscussion.group_id,
                target_label: collabDiscussion.title,
                message_text: groupText,
                bot_im_user_ids: botIds,
                agent_id: resolvedAgentId,
              })
              .then((res) => {
                if (res.notified.length > 0) {
                  antMessage.success(
                    `已通过企业微信提醒 ${res.notified.length} 位成员`,
                  );
                } else if (res.skipped.length > 0) {
                  const reasons = new Set(res.skipped.map((s) => s.reason));
                  if (reasons.has("no_wecom_channel")) {
                    antMessage.warning(
                      "未检测到已连接的企业微信通道，无法推送 @ 提醒",
                    );
                  } else if (reasons.has("no_wecom_identity")) {
                    antMessage.warning(
                      "被 @ 成员尚未绑定企业微信账号，无法推送提醒",
                    );
                  } else if (reasons.has("push_failed")) {
                    const detail = res.skipped.find((s) => s.detail)?.detail;
                    antMessage.warning(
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
            await imApi.dispatchCollaboration(collabDiscussion.discussion_id, {
              message_id: sent.clientMsgID,
              text: groupText,
              user_ids: recipients.flatMap((r) =>
                r.kind === "person" ? [r.id] : [],
              ),
              bot_user_ids: botIds,
              context,
              include_source_context: includeSource,
              summarize_source_context: summarizeSource,
            });
          } catch (err) {
            antMessage.warning(
              apiErrorMessage(
                err,
                t("codexHub.collaboration.dispatchFailed"),
                t,
              ),
            );
          }
        }
        if (openDock) {
          discussionDock.open({ discussion: collabDiscussion, target });
        }
        return true;
      } catch (err) {
        antMessage.error(
          apiErrorMessage(err, t("messages.createFailed"), t),
        );
        return false;
      }
    },
    [
      imEnabled,
      resolvedAgentId,
      user,
      ensureChatThreadId,
      activeSessionTitle,
      t,
    ],
  );

  const handleMentionColleagues = useCallback(
    (contacts: ImContact[], messageText: string) => {
      if (!contacts.length || !resolvedAgentId || !activeSession?.threadId) {
        return;
      }
      const threadId = activeSession.threadId;
      const title = activeSessionTitle || "协同讨论";
      void (async () => {
        try {
          let discussion = await imApi
            .findDiscussion("chat", threadId)
            .catch(() => null);
          if (!discussion) {
            discussion = await imApi.startDiscussion({
              kind: "chat",
              thread_id: threadId,
              agent_id: resolvedAgentId,
              title,
              member_user_ids: contacts.map((c) => c.user_id),
            });
          }
          discussionDock.open({
            discussion,
            target: {
              kind: "chat",
              threadId,
              agentId: resolvedAgentId,
              title,
            },
          });
          const res = await imApi.notifyWecomMentions({
            mentioned_im_user_ids: contacts.map((c) => c.im_user_id),
            target_kind: "group",
            target_id: discussion.group_id,
            target_label: discussion.title,
            message_text: messageText,
            agent_id: resolvedAgentId,
          });
          if (res.notified.length > 0) {
            antMessage.success(
              `已拉起协同并通过企业微信提醒 ${res.notified.length} 位同事`,
            );
          } else if (res.skipped.length > 0) {
            const reasons = new Set(res.skipped.map((s) => s.reason));
            if (reasons.has("no_wecom_channel")) {
              antMessage.warning("已拉起协同，但未检测到已连接的企业微信通道");
            } else if (reasons.has("no_wecom_identity")) {
              antMessage.warning("已拉起协同，但被 @ 同事尚未绑定企业微信账号");
            } else if (reasons.has("push_failed")) {
              const detail = res.skipped.find((s) => s.detail)?.detail;
              antMessage.warning(
                detail ? `企业微信推送失败：${detail}` : "企业微信推送失败",
              );
            }
          }
        } catch {
          antMessage.warning("拉起协同或推送企业微信提醒失败");
        }
      })();
    },
    [resolvedAgentId, activeSession?.threadId, activeSessionTitle],
  );

  const showChatProgress =
    imEnabled &&
    resolvedAgentId &&
    !imConversation &&
    !codexSelection &&
    !(
      discussion?.target.kind === "chat" &&
      discussion.target.threadId === activeThreadId
    ) &&
    !(dockOpen && dockMode === "right");
  const openChatCollaborationTask = useCallback(
    ({ room, task }: GroupAnswerTarget) => {
      if (!activeThreadId || !resolvedAgentId) return;
      discussionDock.open({
        discussion: room,
        taskAnswer: { room, task },
        target: {
          kind: "chat_collaboration",
          threadId: activeThreadId,
          agentId: resolvedAgentId,
          title: room.title,
        },
      });
    },
    [activeThreadId, resolvedAgentId],
  );

  const chatSidebarPanel = (
    <ChatSidebarPanel
      isMobile={isMobile}
      sidebarOpen={sidebarOpen}
      sidebarWidth={sidebarWidth}
      isSidebarResizing={isSidebarResizing}
      sidebarElRef={sidebarElRef}
      agents={sidebarAgents}
      unreadyExperts={unreadyExperts}
      sessions={sessions}
      activeThreadId={activeThreadId}
      resolvedAgentId={resolvedAgentId}
      sessionsHasMore={sessionsHasMore}
      sessionsLoadingMore={sessionsLoadingMore}
      onLoadMoreSessions={handleLoadMoreSessions}
      onFetchAllSessions={handleFetchAllSessions}
      onSelectSession={(sessionId, agentId) => {
        setActiveAgent(agentId);
        if (agentId && agentId !== resolvedAgentId) {
          markAgentRead(agentId);
          void octopThreadsApi.rebind(agentId, sessionId).catch(() => {});
          navigate(`/chat/${agentId}/${sessionId}`);
          if (isMobile) setSidebarOpen(false);
          return;
        }
        handleSelectSession(sessionId);
      }}
      onAgentSelect={navigateToAgent}
      onNewChatWithAgent={(agentId) => {
        clearQueued();
        handleNewChatWithAgent(agentId);
      }}
      onDeleteSession={handleDeleteSession}
      onRenameSession={renameSession}
      onPinSession={pinSession}
      onForkSession={handleForkSession}
      forkDisabled={sessionForkDisabled}
      forkDisabledHint={sessionForkDisabledHint}
      onSidebarOpenChange={setSidebarOpen}
      onSidebarResizeStart={handleSidebarResizeStart}
      layoutRail={!isMinimalLayout}
      navEmbedded={isMinimalLayout}
    />
  );

  return (
    <ChatFilePreviewProvider
      openFilePreview={openFileAt}
      openKnowledgeCitation={openKnowledgeCitation}
    >
      <ChatToolDockProvider
        dockOpen={dockOpen}
        openTabs={openTabs}
        activeTabId={activeTabId}
        openToolUiPanel={openToolUiTab}
        closeToolUiPanel={closeToolUiPanel}
        focusToolUiPanel={focusToolUiTab}
      >
        {chatHistoryRail
          ? createPortal(chatSidebarPanel, chatHistoryRail)
          : null}
        <div
          className={cx(
            styles.chatPage,
            dockIsResizing && styles.panelResizeActive,
            dockOpen && dockMode === "bottom" && styles.chatPageWithBottomDock,
            showChatProgress && styles.chatPageWithProgress,
          )}
        >
          {imEnabled && <ImLinkOpener />}
          {/* A colleague chat (opened from a link) or a Codex machine picked
              in the Bot tab takes the main area; the expert
              conversation stays mounted underneath. */}
          {imConversation && imSelfID ? (
            <div className={styles.chatMain}>
              {isMobile && (
                <div className={styles.mobileToolbar}>
                  <button
                    className={styles.menuBtn}
                    onClick={() => setSidebarOpen(true)}
                    aria-label={t("chat.navScopeColleagues", "同事")}
                  >
                    <PanelLeftOpen size={18} strokeWidth={1.8} />
                  </button>
                </div>
              )}
              <ChatPane
                conversation={imConversation}
                selfID={imSelfID}
                focusMessageId={imFocusMessageId}
              />
            </div>
          ) : codexSelection ? (
            <div className={styles.chatMain}>
              {isMobile && (
                <div className={styles.mobileToolbar}>
                  <button
                    className={styles.menuBtn}
                    onClick={() => setSidebarOpen(true)}
                    aria-label={t("chat.navScopeCodex")}
                  >
                    <PanelLeftOpen size={18} strokeWidth={1.8} />
                  </button>
                </div>
              )}
              <CodexConversations
                onSidebarChatSelect={() => {
                  if (isMobile) setSidebarOpen(false);
                }}
              />
            </div>
          ) : null}
          {/* Main chat area */}
          <div
            className={cx(
              styles.chatMain,
              turnRailVisible && styles.chatMainWithTurnRail,
            )}
            style={
              imConversation || codexSelection ? { display: "none" } : undefined
            }
          >
            {/* Mobile toolbar — session list + optional title + agent profile */}
            {isMobile && (
              <div className={styles.mobileToolbar}>
                <button
                  className={styles.menuBtn}
                  onClick={() => {
                    if (isMinimalLayout) {
                      window.dispatchEvent(new Event(OPEN_NAV_RECORDS_EVENT));
                      return;
                    }
                    setSidebarOpen(!sidebarOpen);
                  }}
                  title={t("nav.chatHistory") || "会话列表"}
                >
                  <PanelLeftOpen size={18} strokeWidth={1.8} />
                </button>
                {activeSessionTitle && (
                  <div
                    className={styles.mobileTitle}
                    title={activeSessionTitle}
                  >
                    <span className={styles.mobileTitleText}>
                      {activeSessionTitle}
                    </span>
                    <SessionShareMark
                      contributed={activeSession?.contributed}
                      owned={activeSession?.owned}
                    />
                    <TeamChatBadge show={isTeamChat} />
                    <RemoteExpertHint agent={activeAgent} />
                  </div>
                )}
                {resolvedAgentId && !sharedExpertViewer && (
                  <div className={styles.mobileToolbarRight}>
                    <button
                      className={styles.menuBtn}
                      onClick={() => setAgentProfileOpen(true)}
                      title={profileOpenLabel}
                      aria-label={profileOpenLabel}
                    >
                      <ProfileIcon size={18} strokeWidth={1.8} />
                    </button>
                    <button
                      className={styles.menuBtn}
                      onClick={toggleWorkspacePanel}
                      disabled={!agentChatReady}
                      title={
                        agentChatReady
                          ? t("chat.openWorkspace", "工作区")
                          : t("workspace.requiresRunning")
                      }
                      aria-label={t("chat.openWorkspace", "工作区")}
                    >
                      <FolderOpen size={18} strokeWidth={1.8} />
                    </button>
                    <button
                      className={styles.menuBtn}
                      onClick={() => void handleToggleBrowserPanel()}
                      title={t("chat.openBrowser")}
                      aria-label={t("chat.openBrowser")}
                    >
                      <Globe size={18} strokeWidth={1.8} />
                    </button>
                    {!sharedExpertViewer && panelFilePaths.length > 0 && (
                      <button
                        className={styles.menuBtn}
                        onClick={() => openFileList()}
                        title={t("chat.modifiedFiles", {
                          count: panelFilePaths.length,
                          defaultValue: "已修改文件（{{count}}）",
                        })}
                        aria-label={t("chat.modifiedFiles", {
                          count: panelFilePaths.length,
                          defaultValue: "已修改文件（{{count}}）",
                        })}
                      >
                        <FilePen size={18} strokeWidth={1.8} />
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {!isMobile &&
              (activeSession && activeSessionTitle ? (
                <ChatTitleBar
                  session={activeSession}
                  title={activeSessionTitle}
                  onRename={renameSession}
                  onPin={pinSession}
                  onFork={handleForkSession}
                  onDelete={handleDeleteSession}
                  forkDisabled={sessionForkDisabled}
                  forkDisabledHint={sessionForkDisabledHint}
                  isTeam={isTeamChat}
                  agent={activeAgent}
                />
              ) : (
                /* Empty chat: same row, same bounds — the composer must not
                   jump up before the first message exists. */
                <div className={styles.chatTitleBarEmpty} />
              ))}

            {memoryMaintVisible && memoryMaint && (
              <MemoryMaintenanceBanner
                status={memoryMaint}
                blocking={memoryMaintBlocking}
                connectionLost={memoryMaintConnectionLost}
              />
            )}

            {historyMigration.visible && historyMigration.status && (
              <HistoryMigrationBanner
                status={historyMigration.status}
                starting={historyMigration.starting}
                startFailed={historyMigration.startFailed}
                onStart={() => void historyMigration.start()}
              />
            )}

            {historyError && (
              <Alert
                type="error"
                showIcon
                message={t("chat.historyLoadFailed")}
                action={
                  <Button
                    size="small"
                    loading={
                      historyLoading || historyRefreshing || historyLoadingMore
                    }
                    onClick={() => void retryHistory()}
                  >
                    {t("chat.historyRetry")}
                  </Button>
                }
              />
            )}
            {isTeamChat && !showChatProgress ? (
              <TeamExecutionProgressBar
                hostAgentId={resolvedAgentId}
                hostName={activeAgent?.name}
                isStreaming={isStreaming}
                thinkingStartedAt={thinkingStartedAt}
                messages={messages}
                liveSpeakers={liveSpeakers}
                botProgress={botProgress}
                orcaDagRun={orcaDagRun}
                agents={[...agents, ...sharedTeamMembers]}
                variant="banner"
              />
            ) : null}
            <div className={styles.chatContent}>
              {!agentChatReady || noAgents ? (
                <AgentNotReadyScreen
                  agent={activeAgent}
                  noAgents={noAgents}
                  loading={agentsLoading}
                  canConfigureModels={canConfigureModels}
                />
              ) : showWelcome && modelsReady && availableModels.length === 0 ? (
                <ModelConfigEmpty canConfigure={canConfigureModels} />
              ) : showWelcome ? (
                <WelcomeScreen
                  agentName={activeAgent?.name ?? null}
                  welcomeSuffix={welcomeSuffix}
                  quickCards={expertQuickCards}
                  onPromptClick={handlePromptClick}
                  hideMascot={isStreaming || liveSpeakers.length > 0}
                  isTeam={isTeamChat}
                />
              ) : (
                <ChatAgentProfileProvider
                  canOpen={Boolean(resolvedAgentId) && !sharedExpertViewer}
                  teamMembers={sharedTeamMembers}
                  onOpen={(agentId) => {
                    setProfileAgentId(
                      agentId && agentId !== resolvedAgentId ? agentId : null,
                    );
                    setAgentProfileOpen(true);
                  }}
                  isTeam={isTeamChat}
                >
                  <FeedbackProvider
                    agentId={resolvedAgentId}
                    threadId={activeThreadId}
                    enabled={
                      composerSession !== null &&
                      composerSession.owned !== false
                    }
                    onRefresh={() => void refreshHistory()}
                  >
                    <AnswerQuestions
                      surface={
                        imEnabled &&
                        composerSession !== null &&
                        composerSession.owned !== false &&
                        activeThreadId &&
                        resolvedAgentId
                          ? {
                              kind: "chat_collaboration",
                              threadId: activeThreadId,
                              agentId: resolvedAgentId,
                              origin: "thread",
                            }
                          : null
                      }
                      ids={messages
                        .filter((m) => m.role === "assistant")
                        .map((m) => m.feedbackMessageId || m.id)}
                    >
                      <MessageList
                        messages={messages}
                        agentId={resolvedAgentId}
                        composerLookups={composerLookups}
                        loading={awaitingThreadHistory}
                        expertGroups={chatExperts.groups}
                        expertFocus={expertFocus}
                        onAskExpert={
                          imEnabled && resolvedAgentId && activeThreadId
                            ? chatExperts.ask
                            : undefined
                        }
                        onQuoteExpert={(quoted) =>
                          chatInputRef.current?.setPrefillText(quoted)
                        }
                        currentUserId={user?.id}
                        historyHasMore={historyHasMore}
                        historyLoadingMore={historyLoadingMore}
                        historyRefreshing={historyRefreshing}
                        onLoadMoreHistory={loadMoreHistory}
                        onRefreshHistory={refreshHistory}
                        isStreaming={isStreaming}
                        liveSpeakers={liveSpeakers}
                        thinkingStartedAt={thinkingStartedAt}
                        sessionKey={activeThreadId ?? undefined}
                        onRegenerate={handleRegenerate}
                        onDisableStreamUsage={handleDisableStreamUsage}
                        onEditUserMessage={handleEditUserMessage}
                        onWithdrawSteer={handleWithdrawSteer}
                        onForkAssistantMessage={handleForkAssistantMessage}
                        forkDisabled={forkDisabled}
                        forkDisabledHint={forkDisabledHint}
                        onAcpPermissionSelect={handleAcpPermissionSelect}
                        onHitlDecision={handleHitlDecision}
                        onTurnRailVisibilityChange={setTurnRailVisible}
                        onOpenBrowser={
                          hasBrowserTool ? openBrowserTab : undefined
                        }
                        onEditFile={
                          !sharedExpertViewer && panelFilePaths.length > 0
                            ? openFileList
                            : undefined
                        }
                      />
                    </AnswerQuestions>
                  </FeedbackProvider>
                </ChatAgentProfileProvider>
              )}
            </div>

            {!isMobile &&
              !dockOpen &&
              !agentProfileOpen &&
              !trajectoryDrawerOpen && (
                <div className={styles.chatFloatActions}>
                  {/* PWA install first when available — same column as browser / experts. */}
                  <PwaInstallPrompt appearance="chatFloat" />
                  {resolvedAgentId && !sharedExpertViewer && (
                    <>
                      <Tooltip
                        title={profileOpenLabel}
                        mouseEnterDelay={0.35}
                        placement="left"
                      >
                        <span className={styles.chatFloatBtnWrap}>
                          <button
                            type="button"
                            className={styles.agentProfileBtn}
                            onClick={() => setAgentProfileOpen(true)}
                            aria-label={profileOpenLabel}
                          >
                            <ProfileIcon size={20} strokeWidth={2.1} />
                          </button>
                        </span>
                      </Tooltip>
                      <Tooltip
                        title={
                          agentChatReady
                            ? t("chat.openWorkspace", "工作区")
                            : t("workspace.requiresRunning")
                        }
                        mouseEnterDelay={0.35}
                        placement="left"
                      >
                        <span className={styles.chatFloatBtnWrap}>
                          <button
                            type="button"
                            className={styles.chatFloatBtn}
                            disabled={!agentChatReady}
                            onClick={toggleWorkspacePanel}
                            aria-label={t("chat.openWorkspace", "工作区")}
                          >
                            <FolderOpen size={20} strokeWidth={2.1} />
                          </button>
                        </span>
                      </Tooltip>
                    </>
                  )}
                  {!sharedExpertViewer && panelFilePaths.length > 0 && (
                    <Tooltip
                      title={t("chat.modifiedFiles", {
                        count: panelFilePaths.length,
                        defaultValue: "已修改文件（{{count}}）",
                      })}
                      mouseEnterDelay={0.35}
                      placement="left"
                    >
                      <span className={styles.chatFloatBtnWrap}>
                        <button
                          type="button"
                          className={styles.chatFloatBtn}
                          onClick={() => openFileList()}
                          aria-label={t("chat.modifiedFiles", {
                            count: panelFilePaths.length,
                            defaultValue: "已修改文件（{{count}}）",
                          })}
                        >
                          <FilePen size={20} strokeWidth={2.1} />
                        </button>
                        {panelFilePaths.length > 1 && (
                          <span className={styles.chatFloatBadge}>
                            {panelFilePaths.length > 99
                              ? "99+"
                              : panelFilePaths.length}
                          </span>
                        )}
                      </span>
                    </Tooltip>
                  )}
                  {canTerminal && (
                    <Tooltip
                      title={t("chat.openTerminal", "打开终端")}
                      mouseEnterDelay={0.35}
                      placement="left"
                    >
                      <span className={styles.chatFloatBtnWrap}>
                        <button
                          type="button"
                          className={styles.terminalFloatBtn}
                          onClick={toggleTerminalPanel}
                          aria-label={t("chat.openTerminal", "打开终端")}
                        >
                          <Terminal size={20} strokeWidth={2.1} />
                        </button>
                      </span>
                    </Tooltip>
                  )}
                  {trajectoryEnabled && (
                    <Tooltip
                      title={
                        !agentChatReady
                          ? t("workspace.requiresRunning")
                          : !activeThreadId
                          ? t(
                              "chat.trajectorySelectSession",
                              "Select a session to view trajectory",
                            )
                          : t("chat.openTrajectory", "运行轨迹")
                      }
                      mouseEnterDelay={0.35}
                      placement="left"
                    >
                      <span className={styles.chatFloatBtnWrap}>
                        <button
                          type="button"
                          className={styles.chatFloatBtn}
                          disabled={!activeThreadId || !agentChatReady}
                          onClick={() => setTrajectoryDrawerOpen(true)}
                          aria-label={t("chat.openTrajectory", "运行轨迹")}
                        >
                          <Activity size={20} strokeWidth={2.1} />
                        </button>
                      </span>
                    </Tooltip>
                  )}
                  <Tooltip
                    title={
                      browserSessionId
                        ? t("browserWorkspace.browserStatusActive", {
                            owner:
                              browserControlOwner === "agent"
                                ? t("browserWorkspace.agentControl")
                                : t("browserWorkspace.userTakeover"),
                          })
                        : t("browserWorkspace.browserStatusIdle")
                    }
                    mouseEnterDelay={0.35}
                    placement="left"
                  >
                    <span className={styles.chatFloatBtnWrap}>
                      <button
                        type="button"
                        className={cx(
                          styles.browserStatusBtn,
                          browserSessionId && styles.browserStatusActive,
                          browserSessionId &&
                            (browserSessionState === "awaiting_user_auth" ||
                              browserSessionState === "authenticating") &&
                            styles.browserStatusAuth,
                          browserSessionId &&
                            browserControlOwner === "user" &&
                            styles.browserStatusTakeover,
                        )}
                        onClick={() => void handleToggleBrowserPanel()}
                        aria-label={t("chat.openBrowser")}
                      >
                        <Globe size={20} strokeWidth={2.1} />
                        {browserSessionId && (
                          <span
                            className={cx(
                              styles.browserStatusDot,
                              styles[`browserStatus_${browserControlOwner}`],
                            )}
                          />
                        )}
                      </button>
                    </span>
                  </Tooltip>
                </div>
              )}

            <ChatComposerChrome sessionUsageLabel={sessionUsageLabel} />
            {pendingAsk ? (
              <div className={styles.askQuestionDock}>
                <div className={styles.askQuestionDockInner}>
                  <AskQuestionCard
                    key={pendingAsk.messageId}
                    questions={pendingAsk.questions}
                    status="pending"
                    docked
                    onSubmit={(answer) =>
                      handleHitlDecision(
                        pendingAsk.actions.map(() => ({
                          type: "respond",
                          message: answer,
                        })),
                      )
                    }
                    onDismiss={() => handleAskDismiss(pendingAsk.actions)}
                  />
                </div>
              </div>
            ) : null}
            {conversationMode === "plan" && pendingPlanPath ? (
              <div className={styles.askQuestionDock}>
                <div className={styles.askQuestionDockInner}>
                  <PlanReadyCard
                    path={pendingPlanPath}
                    onExecute={() => {
                      const path = pendingPlanPath;
                      if (activeThreadId) {
                        chatStore.setPendingPlanPath(activeThreadId, null);
                      }
                      handleConversationModeChange("craft", { persist: false });
                      wrappedHandleSend(
                        t("chat.conversationMode.executeUtterance", { path }),
                        undefined,
                        { conversationMode: "craft" },
                      );
                    }}
                    onKeepEditing={() => chatInputRef.current?.focusComposer()}
                  />
                </div>
              </div>
            ) : null}
            {!showWelcome && modelsReady && availableModels.length === 0 ? (
              <div className={styles.modelConfigDock}>
                <div className={styles.modelConfigDockInner}>
                  <Alert
                    type="info"
                    showIcon
                    message={t("modelConfig.promptTitle")}
                    description={
                      canConfigureModels
                        ? t("modelConfig.promptMessage")
                        : t("modelConfig.promptMessageNoPermission")
                    }
                    action={
                      canConfigureModels ? (
                        <Button
                          type="primary"
                          size="small"
                          onClick={() => navigate("/admin/models")}
                        >
                          {t("modelConfig.configureButton")}
                        </Button>
                      ) : null
                    }
                  />
                </div>
              </div>
            ) : null}
            <ChatInput
              ref={chatInputRef}
              composerActions={expertComposerActions}
              extraActions={
                resolvedAgentId && activeSession ? (
                  <DiscussionButton
                    kind="chat"
                    agentId={resolvedAgentId}
                    threadId={activeSession.threadId}
                    title={activeSessionTitle ?? ""}
                    canStart={activeSession.owned !== false}
                  />
                ) : null
              }
              onSend={wrappedHandleSend}
              onMentionColleagues={handleMentionColleagues}
              onConsult={
                imEnabled && resolvedAgentId ? handleChatConsult : undefined
              }
              onCollaborate={
                imEnabled && resolvedAgentId ? openChatCollaboration : undefined
              }
              onQueue={enqueueUnlessSharedBusy}
              queuedItems={displayQueuedItems}
              onRemoveQueued={removeQueued}
              onReclaimQueued={reclaimQueued}
              onSteerQueued={handleSteerQueued}
              onCancel={cancelStream}
              onNewChat={handleNewChat}
              isStreaming={isStreaming}
              holdSend={membersStillTalking}
              isTeam={isTeamChat}
              disabled={
                !agentChatReady ||
                noAgents ||
                memoryMaintBlocking ||
                !modelsReady ||
                availableModels.length === 0
              }
              initialText={prefillInputRef.current}
              onComposerCleared={() => {
                prefillInputRef.current = "";
              }}
              availableModels={availableModels}
              selectedModel={selectedModel}
              onModelChange={setSelectedModel}
              reasoningMode={reasoningMode}
              reasoningEffort={reasoningEffort}
              onReasoningChange={handleReasoningChange}
              conversationMode={conversationMode}
              onConversationModeChange={handleConversationModeChange}
              hitlPolicy={hitlPolicy}
              onHitlPolicyChange={
                hitlEnabled ? handleComposerHitlPolicyChange : undefined
              }
              lockThreadSettings={composerSession?.owned === false}
              availableConnectors={isTeamChat ? undefined : chatConnectors}
              selectedConnectors={isTeamChat ? [] : selectedConnectors}
              onConnectorsChange={
                isTeamChat ? undefined : handleConnectorsChange
              }
              availableKnowledgeBases={
                isTeamChat ? undefined : chatKnowledgeBases
              }
              selectedKnowledgeBaseIds={
                isTeamChat ? [] : selectedKnowledgeBaseIds
              }
              onKnowledgeBaseIdsChange={
                isTeamChat ? undefined : handleKnowledgeBaseIdsChange
              }
              availableSkills={isTeamChat ? undefined : chatSkills}
              availableAgents={chatAgentOptions}
              availableExperts={
                isTeamChat
                  ? [
                      ...teamExpertOptions,
                      ...chatAgentOptionsPickable.filter(
                        (opt) =>
                          !teamExpertOptions.some(
                            (m) => m.agent_id === opt.agent_id,
                          ),
                      ),
                    ]
                  : chatAgentOptionsPickable
              }
              availableSubagents={isTeamChat ? undefined : chatSubagents}
              agentId={resolvedAgentId}
              threadId={activeThreadId}
              defaultModel={activeAgent?.default_model ?? null}
              contextUsedTokens={contextUsedTokens}
              contextMaxTokens={contextMaxTokens}
              decisionSaved={decisionSaved}
            />
          </div>

          {!imConversation && !codexSelection && (
            <>
              <DiscussionDock kind="chat" />
              {activeChatDiscussion && (
                <DiscussionDock kind="chat_collaboration" />
              )}
              {showChatProgress && (
                <CollaborationProgress
                  key={JSON.stringify([
                    user?.id,
                    resolvedAgentId,
                    activeThreadId,
                  ])}
                  mode="chat"
                  threadId={activeThreadId}
                  experts={chatExperts.groups}
                  onExpert={setExpertFocus}
                  onGroup={openChatCollaborationTask}
                  hasTeamExecution={
                    isTeamChat &&
                    deriveTeamExecutionProgress({
                      hostAgentId: resolvedAgentId,
                      hostName: activeAgent?.name,
                      isStreaming,
                      thinkingStartedAt,
                      messages,
                      liveSpeakers,
                      botProgress,
                      orcaDagRun,
                      agents: [...agents, ...sharedTeamMembers],
                    }).length > 0
                  }
                  teamExecution={
                    isTeamChat ? (
                      <TeamExecutionProgressBar
                        hostAgentId={resolvedAgentId}
                        hostName={activeAgent?.name}
                        isStreaming={isStreaming}
                        thinkingStartedAt={thinkingStartedAt}
                        messages={messages}
                        liveSpeakers={liveSpeakers}
                        botProgress={botProgress}
                        orcaDagRun={orcaDagRun}
                        agents={[...agents, ...sharedTeamMembers]}
                        variant="dock"
                      />
                    ) : undefined
                  }
                />
              )}
            </>
          )}

          <ChatDockPanels
            isMobile={isMobile}
            dockOpen={dockOpen}
            dockMode={dockMode}
            isResizing={dockIsResizing}
            panelSizes={dockPanelSizes}
            agentId={resolvedAgentId ?? ""}
            filePaths={sharedExpertViewer ? [] : panelFilePaths}
            agentNameById={dockAgentNameById}
            openTabs={openTabs}
            activeTabId={activeTabId}
            onSelectTab={setDockActiveTab}
            onCloseTab={closeDockTab}
            onOpenFile={openFileAt}
            browserEnvironment={browserEnvironment}
            bridgeConnectionId={bridgeConnectionId}
            threadId={activeThreadId}
            isStreamingTurn={isStreaming}
            onModeChange={handleDockModeChange}
            onClose={handleDockClose}
            onResizeStart={dockHandleResizeStart}
            addTab={dockAddTab}
          />

          {!sharedExpertViewer && (
            <AgentProfileDrawer
              open={agentProfileOpen}
              agent={profileAgent}
              isMobile={isMobile}
              onClose={() => {
                setAgentProfileOpen(false);
                setProfileAgentId(null);
              }}
            />
          )}
          {trajectoryEnabled && (
            <TrajectoryDrawer
              agentId={resolvedAgentId ?? ""}
              threadId={activeThreadId}
              open={trajectoryDrawerOpen}
              onClose={() => setTrajectoryDrawerOpen(false)}
            />
          )}
        </div>
      </ChatToolDockProvider>
    </ChatFilePreviewProvider>
  );
}
