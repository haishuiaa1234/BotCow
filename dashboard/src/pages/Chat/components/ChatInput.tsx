import {
  useState,
  useRef,
  useCallback,
  useEffect,
  useMemo,
  forwardRef,
  useImperativeHandle,
} from "react";
import { useTranslation } from "react-i18next";
import { App, Checkbox, Tag } from "antd";
import cx from "classnames";

import { useIsMobile } from "../../../hooks/useIsMobile";
import {
  isPwaDisplay,
  needsComposerVisualViewportFix,
} from "../../../hooks/viewport";
import { useKeepInVisualViewport } from "../../../hooks/useKeepInVisualViewport";
import { useSlashCommands } from "../../../hooks/useSlashCommands";
import SlashCommandMenu from "./SlashCommandMenu";
import type { ChatComposerAction } from "../../../api/modules/agentChat";
import { textAssistApi } from "../../../api/modules/textAssist";
import type { ChatAttachment } from "../hooks/useChat";
import type { ResolvedModel } from "../../../api/types";
import type { KnowledgeBase } from "../../../api/modules/knowledgeBases";
import type { SkillSpec } from "../../Agent/Skills/useSkills";
import type { ChatAgentOption } from "./ExpertAgentAvatar";
import type { AgentSubagentSummary } from "../../../api/modules/subagents";
import MentionPickerMenu from "./MentionPickerMenu";
import ChatInputPreviewBar from "./ChatInputPreviewBar";
import ChatInputComposerActions from "./ChatInputComposerActions";
import ChatInputActionsRow from "./ChatInputActionsRow";
import ChatQueuedMessages from "./ChatQueuedMessages";
import { useVoiceInput } from "../../../hooks/useVoiceInput";
import { useChatAttachments } from "../hooks/useChatAttachments";
import { onSteerRestore } from "../hooks/chatStore";
import { useSlashMentionInput } from "../hooks/useSlashMentionInput";
import { stripThinkingTags } from "../utils/chatAttachments";
import { isSlashCommandText } from "../utils/slashText";
import {
  ensureExpertMentions,
  mentionedExpertIds,
  toggleExpertMention,
} from "../utils/expertMention";
import {
  insertSkillSlash,
  materializeSkillSlashes,
  type SkillTokenRef,
} from "../utils/skillSlash";
import { useSkillDisplayName } from "../../Agent/Skills/skillDisplayNames";
import {
  consumePendingPrefillAttachments,
  readInputDraft,
  writeInputDraft,
} from "../hooks/chatStore";
import { resolveTurnModelRef } from "../utils/chatMessages";
import type {
  EnqueueChatItemInput,
  QueuedChatItem,
} from "../hooks/useChatMessageQueue";
import type { HitlSessionPolicy } from "../utils/hitlSessionPolicy";
import type { ChatSendOverrides } from "../hooks/useChatSend";
import {
  imApi,
  type ImBotAgent,
  type ImBotNode,
  type ImContact,
} from "../../../api/modules/im";
import { useImEnabled } from "../../../context/imStore";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import QuickMentionBar from "../../../components/QuickMentionBar";
import type { CollaborationRecipient } from "../../Codex/ChatComposer";
import styles from "../index.module.less";

/** Imperative handle exposed via ref for programmatic text injection. */
export interface ChatInputHandle {
  setPrefillText: (text: string) => void;
  setPrefillComposer: (text: string, attachments?: ChatAttachment[]) => void;
  focusComposer: () => void;
}

interface ChatInputProps {
  onSend: (
    text: string,
    attachments?: ChatAttachment[],
    overrides?: ChatSendOverrides,
  ) => void;
  /** Queue a message while the current turn is still streaming. */
  onQueue?: (item: EnqueueChatItemInput) => "ok" | "empty" | "full";
  queuedItems?: QueuedChatItem[];
  onRemoveQueued?: (id: string) => void;
  onReclaimQueued?: (id: string) => QueuedChatItem | null;
  /** Commit a local queued draft as a mid-turn steer (chip-row ↑ Steer). */
  onSteerQueued?: (id: string) => void;
  onCancel: () => void;
  onNewChat: () => void;
  onUserInput?: () => void;
  browserRecording?: boolean;
  browserReplayBusy?: boolean;
  browserLastRecordingId?: string | null;
  onStartBrowserRecording?: () => void;
  onStopBrowserRecording?: () => void;
  onReplayBrowserRecording?: () => void;
  isStreaming: boolean;
  /**
   * Team members are still producing. Queue the next message instead of
   * starting another host turn on top of them.
   */
  holdSend?: boolean;
  /** Team room: the host turn itself can still be interrupted while it is the only speaker. */
  isTeam?: boolean;
  disabled?: boolean;
  /** Pre-fill the input with this text on mount (e.g. navigated from another page). */
  initialText?: string;
  /** Called when the composer is cleared after a successful send/queue. */
  onComposerCleared?: () => void;
  composerActions?: ChatComposerAction[];
  /** Extra controls in the composer's bottom toolbar. */
  extraActions?: React.ReactNode;
  availableModels?: ResolvedModel[];
  selectedModel?: string | null;
  onModelChange?: (model: string | null) => void;
  reasoningMode?: "auto" | "enabled" | "disabled";
  reasoningEffort?: string | null;
  onReasoningChange?: (
    mode: "auto" | "enabled" | "disabled",
    effort: string | null,
  ) => void;
  conversationMode?: "ask" | "plan" | "craft";
  onConversationModeChange?: (mode: "ask" | "plan" | "craft") => void;
  hitlPolicy?: HitlSessionPolicy;
  onHitlPolicyChange?: (policy: HitlSessionPolicy) => void;
  /** Shared conversation: model, reasoning, mode, and approval stay with the owner. */
  lockThreadSettings?: boolean;
  /** Called when the user @mentions human colleagues on send (legacy fallback). */
  onMentionColleagues?: (contacts: ImContact[], messageText: string) => void;
  /** Ask @Agent or @Bot privately in inline follow-up cards (same as Bot chat). */
  onConsult?: (
    text: string,
    recipientIds: string[],
    includeSource: boolean,
    summarize: boolean,
  ) => Promise<boolean>;
  /** Open or send to a human/team collaboration room (same as Bot chat). */
  onCollaborate?: (
    text: string,
    recipients: CollaborationRecipient[],
    includeSource: boolean,
    summarize: boolean,
    openDock?: boolean,
  ) => Promise<boolean>;
  availableConnectors?: {
    mcp_server_name: string;
    label: string;
    kind: string;
  }[];
  selectedConnectors?: string[];
  onConnectorsChange?: (names: string[]) => void;
  availableKnowledgeBases?: KnowledgeBase[];
  selectedKnowledgeBaseIds?: string[];
  onKnowledgeBaseIdsChange?: (ids: string[]) => void;
  availableSkills?: SkillSpec[];
  availableAgents?: ChatAgentOption[];
  /**
   * Subset of experts the user can currently pick — only running ones
   * (stopped / failed experts would dispatch into an unloaded harness and
   * silently fail). Pass the same list as ``availableAgents`` if every
   * expert is guaranteed to be running.
   */
  availableExperts?: ChatAgentOption[];
  availableSubagents?: AgentSubagentSummary[];
  agentId?: string | null;
  threadId?: string | null;
  defaultModel?: string | null;
  contextUsedTokens?: number | null;
  contextMaxTokens?: number;
  decisionSaved?: number;
}

const ChatInput = forwardRef<ChatInputHandle, ChatInputProps>(
  function ChatInput(
    {
      onSend,
      onQueue: _onQueue,
      queuedItems = [],
      onRemoveQueued,
      onReclaimQueued,
      onSteerQueued,
      onCancel,
      onNewChat,
      onUserInput,
      browserRecording,
      browserReplayBusy,
      browserLastRecordingId,
      onStartBrowserRecording,
      onStopBrowserRecording,
      onReplayBrowserRecording,
      isStreaming,
      holdSend = false,
      isTeam = false,
      disabled,
      initialText = "",
      onComposerCleared,
      composerActions = [],
      extraActions,
      availableModels,
      selectedModel,
      onModelChange,
      reasoningMode = "auto",
      reasoningEffort = null,
      onReasoningChange,
      conversationMode = "craft",
      onConversationModeChange,
      hitlPolicy,
      onHitlPolicyChange,
      lockThreadSettings = false,
      onMentionColleagues: _onMentionColleagues,
      onConsult,
      onCollaborate,
      availableConnectors,
      selectedConnectors = [],
      onConnectorsChange,
      availableKnowledgeBases,
      selectedKnowledgeBaseIds = [],
      onKnowledgeBaseIdsChange,
      availableSkills,
      availableAgents = [],
      // Default ``availableExperts`` to the full projection so older callers
      // (and tests) keep working. Production callers in ``Chat/index.tsx``
      // explicitly pass the filtered list — keep that explicit to avoid
      // accidentally re-surfacing stopped experts in the @-picker.
      availableExperts = availableAgents,
      availableSubagents = [],
      agentId,
      threadId,
      defaultModel,
      contextUsedTokens = null,
      contextMaxTokens = 128_000,
      decisionSaved = 0,
    },
    ref,
  ) {
    const { t, i18n } = useTranslation();
    const { modal, message: antMessage } = App.useApp();
    const { commands: slashCommands, labelFor } = useSlashCommands("ui");
    const imEnabled = useImEnabled();
    const currentUser = useCurrentUser();
    const [imContacts, setImContacts] = useState<ImContact[]>([]);
    const [imCodexNodes, setImCodexNodes] = useState<ImBotNode[]>([]);
    const [imBotAgents, setImBotAgents] = useState<ImBotAgent[]>([]);
    const [recipients, setRecipients] = useState<CollaborationRecipient[]>([]);
    const [includeSource, setIncludeSource] = useState(false);
    const [summarizeSource, setSummarizeSource] = useState(false);
    const [mentionSubmitting, setMentionSubmitting] = useState(false);
    const pickedColleaguesRef = useRef<Map<string, ImContact>>(new Map());
    const recentStorageKey = `octop:chat_recent_mentions:${
      agentId || "default"
    }`;
    const [recentMentions, setRecentMentions] = useState<string[]>(() => {
      try {
        const raw = localStorage.getItem(
          `octop:chat_recent_mentions:${agentId || "default"}`,
        );
        const parsed = raw ? (JSON.parse(raw) as unknown) : [];
        return Array.isArray(parsed)
          ? parsed.filter((x): x is string => typeof x === "string")
          : [];
      } catch {
        return [];
      }
    });
    const rememberQuickMention = useCallback(
      (id: string) => {
        setRecentMentions((prev) => {
          const next = [id, ...prev.filter((x) => x !== id)].slice(0, 20);
          try {
            localStorage.setItem(recentStorageKey, JSON.stringify(next));
          } catch {
            // ignore storage errors
          }
          return next;
        });
      },
      [recentStorageKey],
    );
    useEffect(() => {
      if (!imEnabled) return;
      let alive = true;
      if (typeof imApi?.contacts === "function") {
        void imApi
          .contacts()
          .then((list) => {
            if (alive && Array.isArray(list)) setImContacts(list);
          })
          .catch(() => {});
      }
      if (typeof imApi?.bots === "function") {
        void imApi
          .bots()
          .then((res) => {
            if (!alive) return;
            if (Array.isArray(res?.codex)) {
              setImCodexNodes(res.codex);
            }
            if (Array.isArray(res?.agents)) {
              setImBotAgents(res.agents);
            }
          })
          .catch(() => {});
      }
      return () => {
        alive = false;
      };
    }, [imEnabled]);
    const skillDisplayName = useSkillDisplayName();
    const isMobile = useIsMobile();
    const shellRef = useRef<HTMLDivElement>(null);
    const [nativeDropActive, setNativeDropActive] = useState(false);
    useEffect(() => {
      const el = shellRef.current;
      if (!el) return;
      const sync = () => {
        setNativeDropActive(el.classList.contains("file-drop-target-active"));
      };
      const observer = new MutationObserver(sync);
      observer.observe(el, {
        attributes: true,
        attributeFilter: ["class"],
      });
      return () => observer.disconnect();
    }, []);
    const keepComposerInView =
      typeof window !== "undefined" &&
      !isPwaDisplay() &&
      (isMobile || needsComposerVisualViewportFix());
    useKeepInVisualViewport(shellRef, keepComposerInView);
    const [text, setText] = useState(
      () => initialText || readInputDraft(agentId, threadId),
    );
    const [polishing, setPolishing] = useState(false);
    // Track whether the user has manually edited the text after a prefill.
    // Once they start editing, we must not overwrite their input with a new
    // initialText value (e.g. from a parent re-render or a stale effect).
    const userHasEditedRef = useRef(false);
    // After submit, ignore one re-application of this exact initialText value
    // (parent may still hold the prefill string in a ref across the next render).
    const ignoreInitialTextRef = useRef<string | null>(null);

    const setComposerText = useCallback((value: string) => {
      userHasEditedRef.current = true;
      setText(value);
    }, []);

    const textRef = useRef(text);
    useEffect(() => {
      textRef.current = text;
    }, [text]);
    // Text that existed before the current voice session started; the session's
    // (possibly still refining) transcript is appended to it on every update.
    const voiceBaselineRef = useRef("");

    const applyVoiceText = useCallback(
      (spoken: string) => {
        const base = voiceBaselineRef.current.trim();
        const next = spoken.trim();
        setText(base ? (next ? `${base} ${next}` : base) : next);
        userHasEditedRef.current = true;
        onUserInput?.();
      },
      [onUserInput],
    );
    const {
      recording,
      transcribing,
      realtime: realtimeVoice,
      start: startVoice,
      stop: stopVoice,
      toggle: toggleVoice,
    } = useVoiceInput({
      onStart: () => {
        voiceBaselineRef.current = textRef.current;
      },
      onInterim: applyVoiceText,
      onText: applyVoiceText,
    });
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const {
      attachments,
      uploading,
      dragOver,
      fileInputRef,
      folderInputRef,
      handleFileSelect,
      handleFolderSelect,
      handleFileChange,
      removeAttachment,
      clearAttachments,
      restoreAttachments,
      handlePaste,
      handleDragEnter,
      handleDragLeave,
      handleDragOver,
      handleDrop,
    } = useChatAttachments(agentId);

    // Expose an imperative handle so the parent can push a new prefill without
    // triggering a prop change that would cause a re-render cascade.
    useImperativeHandle(
      ref,
      () => ({
        setPrefillText: (newText: string) => {
          userHasEditedRef.current = false;
          ignoreInitialTextRef.current = null;
          prevInitialTextRef.current = newText;
          setText(newText);
          setTimeout(() => {
            const el = textareaRef.current;
            if (el) {
              el.focus();
              el.setSelectionRange(el.value.length, el.value.length);
            }
          }, 50);
        },
        setPrefillComposer: (
          newText: string,
          nextAttachments?: ChatAttachment[],
        ) => {
          userHasEditedRef.current = false;
          ignoreInitialTextRef.current = null;
          prevInitialTextRef.current = newText;
          setText(newText);
          if (nextAttachments && nextAttachments.length > 0) {
            restoreAttachments(
              nextAttachments.map((attachment) => ({ ...attachment })),
            );
          } else {
            clearAttachments();
          }
          setTimeout(() => {
            const el = textareaRef.current;
            if (el) {
              el.focus();
              el.setSelectionRange(el.value.length, el.value.length);
            }
          }, 50);
        },
        focusComposer: () => {
          const el = textareaRef.current;
          if (!el) return;
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        },
      }),
      [clearAttachments, restoreAttachments],
    );

    // When the parent passes a non-empty initialText after mount (e.g. navigated
    // from cron-jobs), update the input value and move the cursor to the end.
    // Only fires when initialText actually changes AND the user hasn't started
    // editing yet (prevents overwriting mid-edit content).
    const prevInitialTextRef = useRef(initialText);
    const prevComposerKeyRef = useRef(`${agentId ?? ""}:${threadId ?? ""}`);
    useEffect(() => {
      if (
        ignoreInitialTextRef.current !== null &&
        initialText === ignoreInitialTextRef.current
      ) {
        // Stale post-submit prop — acknowledge without restoring cleared text.
        ignoreInitialTextRef.current = null;
        prevInitialTextRef.current = initialText;
        return;
      }
      if (ignoreInitialTextRef.current !== null) {
        // A different (or empty) prop arrived — stop ignoring.
        ignoreInitialTextRef.current = null;
      }
      if (
        initialText &&
        initialText !== prevInitialTextRef.current &&
        !userHasEditedRef.current
      ) {
        prevInitialTextRef.current = initialText;
        setText(initialText);
        // Focus the textarea so the user can immediately start editing
        setTimeout(() => {
          const el = textareaRef.current;
          if (el) {
            el.focus();
            el.setSelectionRange(el.value.length, el.value.length);
          }
        }, 50);
      }
    }, [initialText]);

    // Restore per-thread draft when switching conversations or remounting.
    useEffect(() => {
      const composerKey = `${agentId ?? ""}:${threadId ?? ""}`;
      if (composerKey === prevComposerKeyRef.current) return;
      prevComposerKeyRef.current = composerKey;
      userHasEditedRef.current = false;
      ignoreInitialTextRef.current = null;
      prevInitialTextRef.current = "";
      setText(readInputDraft(agentId, threadId));
      const pendingAttachments = consumePendingPrefillAttachments();
      if (pendingAttachments.length > 0) {
        restoreAttachments(pendingAttachments);
      } else {
        clearAttachments();
      }
    }, [agentId, threadId, initialText, clearAttachments, restoreAttachments]);

    useEffect(() => {
      return onSteerRestore((event) => {
        if (threadId && event.sessionId && event.sessionId !== threadId) {
          return;
        }
        if (event.applyToComposer === false) {
          if (event.reason === "already_drained") {
            antMessage.info(t("chat.steer.alreadyDrained"));
          } else {
            antMessage.warning(
              t("chat.steer.rejected", {
                reason: t(`chat.steer.reasons.${event.reason}`, {
                  defaultValue: event.reason,
                }),
              }),
            );
          }
          return;
        }
        const reasonLabel =
          event.reason === "withdrawn"
            ? t("chat.steer.withdrawn")
            : t("chat.steer.rejected", {
                reason: t(`chat.steer.reasons.${event.reason}`, {
                  defaultValue: event.reason,
                }),
              });
        if (event.reason === "withdrawn") antMessage.success(reasonLabel);
        else antMessage.warning(reasonLabel);
        const apply = () => {
          userHasEditedRef.current = true;
          setText(event.text);
          restoreAttachments(event.attachments ?? []);
          setTimeout(() => {
            const el = textareaRef.current;
            if (el) {
              el.focus();
              el.setSelectionRange(el.value.length, el.value.length);
            }
          }, 50);
        };
        if (text.trim() || attachments.length > 0) {
          modal.confirm({
            title: t("chat.queue.reclaimOverwriteTitle"),
            content: t("chat.queue.reclaimOverwrite"),
            okText: t("common.confirm", "确认"),
            cancelText: t("common.cancel", "取消"),
            onOk: apply,
          });
          return;
        }
        apply();
      });
    }, [threadId, text, attachments, t, antMessage, modal, restoreAttachments]);

    // Persist draft while typing so leaving /chat and returning keeps content.
    useEffect(() => {
      if (!agentId) return;
      const timer = window.setTimeout(() => {
        writeInputDraft(agentId, threadId, text);
      }, 250);
      return () => window.clearTimeout(timer);
    }, [text, agentId, threadId]);
    const submitRef = useRef<() => void>(() => {});

    const MIN_TEXTAREA_HEIGHT = isMobile ? 42 : 78;

    const toggleRecipient = useCallback(
      (r: CollaborationRecipient) => {
        rememberQuickMention(r.imId);
        setRecipients((prev) =>
          prev.some((x) => x.imId === r.imId)
            ? prev.filter((x) => x.imId !== r.imId)
            : [...prev, r],
        );
        requestAnimationFrame(() => textareaRef.current?.focus());
      },
      [rememberQuickMention],
    );

    const mentionableExperts = useMemo<ChatAgentOption[]>(() => {
      const map = new Map<string, ChatAgentOption>();
      for (const a of availableExperts ?? []) {
        if (a.agent_id !== agentId) map.set(a.agent_id, a);
      }
      for (const a of imBotAgents) {
        if (a.agent_id !== agentId && !map.has(a.agent_id)) {
          map.set(a.agent_id, { agent_id: a.agent_id, name: a.name });
        }
      }
      return Array.from(map.values());
    }, [availableExperts, imBotAgents, agentId]);

    const mentionableBots = useMemo(
      () =>
        [...imCodexNodes].sort((a, b) => {
          if (a.online !== b.online) return a.online ? -1 : 1;
          return a.name.localeCompare(b.name);
        }),
      [imCodexNodes],
    );

    const mentionablePeople = useMemo(
      () => imContacts.filter((c) => c.user_id !== currentUser?.id),
      [imContacts, currentUser?.id],
    );

    const handleSelectMentionRecipient = useCallback(
      (pick: import("./MentionPickerMenu").MentionPick): boolean => {
        if (!onConsult && !onCollaborate) return false;
        if (pick.kind === "bot") {
          toggleRecipient({
            kind: "machine",
            id: pick.node_id,
            imId: pick.im_user_id,
            name: pick.label,
            responsibleName: pick.responsible_name,
            online: pick.online,
          });
          return true;
        }
        if (pick.kind === "person") {
          toggleRecipient({
            kind: "person",
            id: pick.user_id,
            imId: pick.im_user_id,
            name: pick.label,
          });
          return true;
        }
        if (pick.kind === "agent") {
          const imAgent = imBotAgents.find((x) => x.agent_id === pick.agent_id);
          toggleRecipient({
            kind: imAgent?.kind === "team" ? "team" : "agent",
            id: pick.agent_id,
            imId: imAgent?.im_user_id ?? `octop_agent_${pick.agent_id}`,
            name: pick.label,
            responsibleName: imAgent?.responsible_name,
            mine: imAgent?.mine,
          });
          return true;
        }
        return false;
      },
      [onConsult, onCollaborate, toggleRecipient, imBotAgents],
    );

    const {
      slashMenuOpen,
      slashMenuIndex,
      setSlashMenuIndex,
      mentionMenuOpen,
      mentionMenuIndex,
      setMentionMenuIndex,
      mentionQuery,
      mentionAgents,
      slashMenuFlat,
      slashMenuGroups,
      slashPickerGroups,
      slashMenuItems,
      mentionItems,
      filesLoading,
      filesError,
      filesTruncated,
      runSlashCommand,
      matchSlashCommand,
      handleMentionSelect,
      handleSlashSelect,
      handleTextChange,
      handleKeyDown,
    } = useSlashMentionInput({
      text,
      setText: setComposerText,
      textareaRef,
      slashCommands,
      labelFor,
      locale: i18n.language,
      availableSkills,
      availableConnectors,
      availableExperts: mentionableExperts,
      availableBots: mentionableBots,
      availablePeople: mentionablePeople,
      onSelectRecipient: handleSelectMentionRecipient,
      availableSubagents,
      agentId,
      selectedConnectors,
      onConnectorsChange,
      onSend,
      onNewChat,
      onCancel,
      isStreaming,
      onSubmitRef: submitRef,
      enterToSend: !isMobile,
    });

    const skillTokenRefs = useMemo<SkillTokenRef[]>(
      () =>
        (availableSkills ?? []).map((skill) => ({
          slug: skill.slug,
          label: skillDisplayName(skill),
          emoji: skill.emoji,
        })),
      [availableSkills, skillDisplayName],
    );

    const insertSkillCommand = useCallback(
      (slug: string) => {
        userHasEditedRef.current = true;
        const ref =
          skillTokenRefs.find(
            (item) => item.slug.toLowerCase() === slug.toLowerCase(),
          ) ?? ({ slug } satisfies SkillTokenRef);
        const next = insertSkillSlash(text, ref);
        setText(next);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (!el) return;
          el.focus();
          el.setSelectionRange(next.length, next.length);
        });
      },
      [text, skillTokenRefs],
    );

    useEffect(() => {
      setRecipients([]);
      setSummarizeSource(false);
    }, [agentId, threadId]);

    const insertExpertMention = useCallback(
      (agent: ChatAgentOption) => {
        userHasEditedRef.current = true;
        const next = toggleExpertMention(text, agent.name);
        setText(next.text);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (!el) return;
          el.focus();
          el.setSelectionRange(next.cursor, next.cursor);
        });
      },
      [text],
    );

    const insertSubagentMention = useCallback(
      (subagent: AgentSubagentSummary) => {
        userHasEditedRef.current = true;
        const next = toggleExpertMention(text, subagent.slug);
        setText(next.text);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (!el) return;
          el.focus();
          el.setSelectionRange(next.cursor, next.cursor);
        });
      },
      [text],
    );

    const resetComposerAfterSubmit = useCallback(
      (prevHeight: number, submittedText: string) => {
        setText("");
        pickedColleaguesRef.current.clear();
        writeInputDraft(agentId, threadId, "");
        clearAttachments();
        userHasEditedRef.current = false;
        // Parent may re-pass the same prefill as initialText on the next render
        // (skill-card / cron keep it in a ref). Ignore that exact value once.
        ignoreInitialTextRef.current = submittedText;
        prevInitialTextRef.current = initialText;
        onComposerCleared?.();
        requestAnimationFrame(() => {
          const ta = textareaRef.current;
          if (ta && prevHeight > MIN_TEXTAREA_HEIGHT) {
            ta.style.transition = "none";
            ta.style.height = `${prevHeight}px`;
            // eslint-disable-next-line @typescript-eslint/no-unused-expressions
            ta.offsetHeight;
            ta.style.transition = "";
            ta.style.height = `${MIN_TEXTAREA_HEIGHT}px`;
          }
        });
      },
      [
        agentId,
        threadId,
        clearAttachments,
        MIN_TEXTAREA_HEIGHT,
        initialText,
        onComposerCleared,
      ],
    );

    const resolveEffectiveRecipients = useCallback(
      (wireText: string): CollaborationRecipient[] => {
        const list: CollaborationRecipient[] = [...recipients];
        const seen = new Set(list.map((r) => r.imId));
        const push = (r: CollaborationRecipient) => {
          if (seen.has(r.imId)) return;
          seen.add(r.imId);
          list.push(r);
        };
        // Match typed @Name for online/known Bots
        for (const node of imCodexNodes) {
          if (node.name && wireText.includes(`@${node.name}`)) {
            push({
              kind: "machine",
              id: node.node_id,
              imId: node.im_user_id,
              name: node.name,
              responsibleName: node.responsible_name,
              online: node.online,
            });
          }
        }
        // Match typed @Name for Experts / Teams
        const matchedExpertIds = mentionedExpertIds(
          wireText,
          (availableExperts ?? []).filter((a) => a.agent_id !== agentId),
        );
        for (const id of matchedExpertIds) {
          const imAgent = imBotAgents.find((a) => a.agent_id === id);
          const opt = (availableExperts ?? []).find((a) => a.agent_id === id);
          const name = imAgent?.name || opt?.name || id;
          push({
            kind: imAgent?.kind === "team" ? "team" : "agent",
            id,
            imId: imAgent?.im_user_id || `octop_agent_${id}`,
            name,
            responsibleName: imAgent?.responsible_name,
            mine: imAgent?.mine,
          });
        }
        // Also match any IM bot agent typed by name that wasn't in availableExperts
        for (const a of imBotAgents) {
          if (
            a.agent_id !== agentId &&
            a.name &&
            wireText.includes(`@${a.name}`)
          ) {
            push({
              kind: a.kind === "team" ? "team" : "agent",
              id: a.agent_id,
              imId: a.im_user_id,
              name: a.name,
              responsibleName: a.responsible_name,
              mine: a.mine,
            });
          }
        }
        // Match typed @Name for human colleagues
        for (const [name, contact] of pickedColleaguesRef.current.entries()) {
          if (wireText.includes(`@${name}`)) {
            push({
              kind: "person",
              id: contact.user_id,
              imId: contact.im_user_id,
              name,
            });
          }
        }
        for (const c of imContacts) {
          if (c.user_id === currentUser?.id) continue;
          const name = c.display_name || c.username;
          if (name && wireText.includes(`@${name}`)) {
            push({
              kind: "person",
              id: c.user_id,
              imId: c.im_user_id,
              name,
            });
          }
        }
        return list;
      },
      [
        recipients,
        imCodexNodes,
        imBotAgents,
        availableExperts,
        agentId,
        imContacts,
        currentUser?.id,
      ],
    );

    const submitMessage = useCallback(
      (messageOverride?: string) => {
        const actionSend = messageOverride !== undefined;
        const trimmed = (messageOverride ?? text).trim();
        const submittedAttachments = actionSend ? [] : attachments;
        const wireText = materializeSkillSlashes(
          trimmed,
          skillTokenRefs,
        ).trim();
        const effectiveRecipients = actionSend
          ? []
          : resolveEffectiveRecipients(wireText);
        const hasRecipients = effectiveRecipients.length > 0;
        if (
          (!trimmed &&
            submittedAttachments.length === 0 &&
            !hasRecipients) ||
          (disabled && !hasRecipients) ||
          mentionSubmitting
        ) {
          return;
        }
        const slashItem = !hasRecipients ? matchSlashCommand(wireText) : null;
        if (slashItem && slashItem.spec.client_action !== "none") {
          if (isStreaming || holdSend) return;
          runSlashCommand(slashItem);
          return;
        }
        const ta = textareaRef.current;
        const prevHeight = ta ? ta.getBoundingClientRect().height : 0;

        // @Agent / @Bot / @人 routing — identical to Bot chat (NodeWorkspace + ChatComposer).
        if (hasRecipients && (onConsult || onCollaborate)) {
          if (submittedAttachments.length > 0) {
            antMessage.warning(t("codexHub.collaboration.textOnly"));
            return;
          }
          const consultRecipients = effectiveRecipients.filter(
            (r) => r.kind === "agent" || r.kind === "machine",
          );
          const groupRecipients = consultRecipients.length
            ? effectiveRecipients.filter(
                (r) => r.kind === "person" || r.kind === "team",
              )
            : effectiveRecipients;
          // Strip inline @Name tokens for consult cards so the prompt stays clean.
          let consultText = wireText;
          for (const r of consultRecipients) {
            if (r.name) {
              consultText = consultText.split(`@${r.name}`).join("").trim();
            }
          }
          if (!consultText) consultText = wireText;
          if (consultRecipients.length > 0 && !consultText) {
            return;
          }
          setMentionSubmitting(true);
          void (async () => {
            try {
              if (consultRecipients.length > 0 && onConsult) {
                const accepted = await onConsult(
                  consultText,
                  consultRecipients.map((r) =>
                    r.kind === "machine" ? r.imId : String(r.id),
                  ),
                  includeSource,
                  includeSource && summarizeSource,
                );
                if (!accepted) return;
              }
              if (groupRecipients.length > 0 && onCollaborate) {
                const sent = await onCollaborate(
                  wireText,
                  groupRecipients,
                  includeSource,
                  includeSource && summarizeSource,
                  consultRecipients.length === 0,
                );
                if (!sent) return;
              }
              setRecipients([]);
              setSummarizeSource(false);
              if (!actionSend) resetComposerAfterSubmit(prevHeight, trimmed);
            } finally {
              setMentionSubmitting(false);
            }
          })();
          return;
        }

        // Non-@ conversation belongs to the current dialog: strict one-question-one-answer,
        // wait until the current reply completes before sending the next question.
        if (isStreaming || holdSend) {
          return;
        }

        const sentAttachments =
          submittedAttachments.length > 0 ? submittedAttachments : undefined;
        onSend(wireText, sentAttachments);
        if (!actionSend) resetComposerAfterSubmit(prevHeight, trimmed);
      },
      [
        text,
        attachments,
        onSend,
        onConsult,
        onCollaborate,
        resolveEffectiveRecipients,
        includeSource,
        summarizeSource,
        mentionSubmitting,
        disabled,
        isStreaming,
        holdSend,
        matchSlashCommand,
        runSlashCommand,
        resetComposerAfterSubmit,
        skillTokenRefs,
        antMessage,
        t,
      ],
    );

    const prefillComposerAction = useCallback(
      (prompt: string) => {
        setComposerText(prompt);
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (!el) return;
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        });
      },
      [setComposerText],
    );

    submitRef.current = submitMessage;

    const handleReclaimQueued = useCallback(
      (id: string) => {
        if (!onReclaimQueued) return;
        const apply = () => {
          const item = onReclaimQueued(id);
          if (!item) return;
          userHasEditedRef.current = true;
          const ctx = item.composerContext;
          const restoredText =
            ctx?.targetAgents && ctx.targetAgents.length > 0
              ? ensureExpertMentions(
                  item.text,
                  ctx.targetAgents,
                  availableAgents,
                )
              : item.text;
          setText(restoredText);
          restoreAttachments(item.attachments ?? []);
          if (ctx) {
            onConnectorsChange?.(ctx.connectors ?? []);
            onKnowledgeBaseIdsChange?.(ctx.knowledgeBaseIds ?? []);
            if (ctx.model !== undefined) {
              onModelChange?.(ctx.model);
            } else if (item.modelRef !== undefined) {
              onModelChange?.(item.modelRef);
            }
            if (ctx.reasoningMode !== undefined) {
              onReasoningChange?.(
                ctx.reasoningMode,
                ctx.reasoningEffort || null,
              );
            }
          } else if (item.modelRef !== undefined) {
            onModelChange?.(item.modelRef);
          }
          setTimeout(() => {
            const el = textareaRef.current;
            if (el) {
              el.focus();
              el.setSelectionRange(el.value.length, el.value.length);
            }
          }, 50);
        };

        if (text.trim() || attachments.length > 0) {
          modal.confirm({
            title: t("chat.queue.reclaimOverwriteTitle"),
            content: t("chat.queue.reclaimOverwrite"),
            okText: t("common.confirm", "确认"),
            cancelText: t("common.cancel", "取消"),
            onOk: apply,
          });
          return;
        }
        apply();
      },
      [
        onReclaimQueued,
        restoreAttachments,
        text,
        attachments.length,
        t,
        onConnectorsChange,
        onKnowledgeBaseIdsChange,
        onModelChange,
        onReasoningChange,
        availableAgents,
      ],
    );

    // Pixel Avatar: listen for user input.
    useEffect(() => {
      if (onUserInput && text.length > 0) {
        onUserInput();
      }
    }, [text, onUserInput]);

    const adjustHeight = useCallback(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      // Measure the content height on a detached clone instead of collapsing
      // the live textarea to height:"auto". That transient shrink reflows the
      // flex layout and makes the message list viewport (a sibling above the
      // composer) grow for a moment; browsers clamp the list scrollTop to the
      // larger viewport and the clamp STICKS after the height is restored —
      // while a reply streams, follow-pins then snap the list back down, i.e.
      // the per-keystroke up/down jitter. A clone never touches live layout.
      const target = (() => {
        const clone = ta.cloneNode(false) as HTMLTextAreaElement;
        clone.value = ta.value;
        const rect = ta.getBoundingClientRect();
        clone.style.cssText = [
          "position:fixed",
          "left:-9999px",
          "top:0",
          "visibility:hidden",
          "height:auto",
          "min-height:0",
          "max-height:none",
          "transition:none",
          `width:${rect.width}px`,
        ].join(";");
        document.body.appendChild(clone);
        const h = clone.scrollHeight;
        document.body.removeChild(clone);
        return Math.max(Math.min(h, 160), MIN_TEXTAREA_HEIGHT);
      })();
      const current = ta.getBoundingClientRect().height;
      if (Math.abs(target - current) < 0.5) return; // height unchanged
      // Disable transition during the write so the resize is instant.
      ta.style.transition = "none";
      ta.style.height = `${target}px`;
      // eslint-disable-next-line @typescript-eslint/no-unused-expressions
      ta.offsetHeight; // force reflow
      ta.style.transition = "";
    }, [MIN_TEXTAREA_HEIGHT]);

    useEffect(() => {
      adjustHeight();
    }, [text, adjustHeight]);

    const handlePolish = useCallback(async () => {
      const draft = text.trim();
      if (
        !draft ||
        !agentId ||
        polishing ||
        isStreaming ||
        holdSend ||
        disabled
      )
        return;
      setPolishing(true);
      try {
        const modelOverride = resolveTurnModelRef(selectedModel, defaultModel);
        const result = await textAssistApi.assist({
          kind: "chat.prompt",
          text: draft,
          agent_id: agentId,
          // Omit model for automatic routing; pass only an explicit picker choice.
          ...(modelOverride ? { default_model: modelOverride } : {}),
        });
        const polished = stripThinkingTags(result.text?.trim() ?? "");
        if (!polished) {
          antMessage.error(t("chat.polish.emptyResult"));
          return;
        }
        userHasEditedRef.current = true;
        setText(polished);
        setTimeout(() => {
          const el = textareaRef.current;
          if (el) {
            el.focus();
            el.setSelectionRange(el.value.length, el.value.length);
          }
        }, 50);
      } catch (err: unknown) {
        antMessage.error(
          err instanceof Error ? err.message : t("chat.polish.failed"),
        );
      } finally {
        setPolishing(false);
      }
    }, [
      text,
      agentId,
      polishing,
      isStreaming,
      holdSend,
      disabled,
      selectedModel,
      defaultModel,
      t,
    ]);

    const hasRecipients = recipients.length > 0;
    const consultMode =
      recipients.some((r) => r.kind === "agent" || r.kind === "machine") &&
      Boolean(onConsult);
    const canSend = hasRecipients
      ? !mentionSubmitting &&
        (!consultMode || Boolean(text.trim())) &&
        (Boolean(text.trim()) || recipients.some((r) => r.kind === "person"))
      : Boolean(
          (text.trim() || attachments.length > 0) &&
            !disabled &&
            !isStreaming &&
            !holdSend,
        );
    const showDrop = dragOver || nativeDropActive;

    return (
      <div
        ref={shellRef}
        id="octop-chat-file-drop"
        data-file-drop-target=""
        data-octop-chat-drop="1"
        className={cx(styles.chatInput, showDrop && styles.dropActive)}
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
      >
        <div className={styles.composerColumn} data-testid="composer-column">
          <ChatInputComposerActions
            actions={composerActions}
            label={t("experts.composerActionsTitle")}
            disabled={disabled}
            onPrefill={prefillComposerAction}
            onSend={(prompt) => submitMessage(prompt)}
          />
        </div>
        <div className={styles.inputWrapper}>
          {imEnabled &&
            (() => {
              const rank = new Map(recentMentions.map((id, i) => [id, i]));
              const codex = [...imCodexNodes]
                .sort((a, b) => {
                  const ra = rank.get(`codex:${a.node_id}`);
                  const rb = rank.get(`codex:${b.node_id}`);
                  if (ra !== undefined || rb !== undefined) {
                    return (ra ?? 9999) - (rb ?? 9999);
                  }
                  return a.name.localeCompare(b.name);
                })
                .slice(0, 5);
              const people = [...imContacts]
                .filter((c) => c.user_id !== currentUser?.id)
                .sort((a, b) => {
                  const ra = rank.get(a.im_user_id);
                  const rb = rank.get(b.im_user_id);
                  if (ra !== undefined || rb !== undefined) {
                    return (ra ?? 9999) - (rb ?? 9999);
                  }
                  const wa = a.wecom_bound ? 0 : 1;
                  const wb = b.wecom_bound ? 0 : 1;
                  if (wa !== wb) return wa - wb;
                  return (a.display_name || a.username).localeCompare(
                    b.display_name || b.username,
                  );
                })
                .slice(0, 5);
              const agentMap = new Map<
                string,
                {
                  agent_id: string;
                  name: string;
                  im_user_id: string;
                  kind?: "expert" | "team";
                  responsible_name?: string | null;
                  mine?: boolean;
                }
              >();
              for (const a of imBotAgents) {
                if (a.agent_id !== agentId) {
                  agentMap.set(a.agent_id, a);
                }
              }
              for (const a of availableExperts ?? []) {
                if (a.agent_id !== agentId && !agentMap.has(a.agent_id)) {
                  agentMap.set(a.agent_id, {
                    agent_id: a.agent_id,
                    name: a.name,
                    im_user_id: `octop_agent_${a.agent_id}`,
                  });
                }
              }
              const agents = Array.from(agentMap.values())
                .sort((a, b) => {
                  const ra = rank.get(a.im_user_id);
                  const rb = rank.get(b.im_user_id);
                  if (ra !== undefined || rb !== undefined) {
                    return (ra ?? 9999) - (rb ?? 9999);
                  }
                  return a.name.localeCompare(b.name);
                })
                .slice(0, 5);
              return (
                <>
                  {recipients.length > 0 && (
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: 6,
                        padding: "4px 10px 0",
                      }}
                    >
                      {recipients.map((r) => (
                        <Tag
                          key={r.imId}
                          closable
                          onClose={() =>
                            setRecipients((prev) =>
                              prev.filter((x) => x.imId !== r.imId),
                            )
                          }
                        >
                          @{r.name}
                        </Tag>
                      ))}
                      {consultMode && (
                        <Tag color="purple">
                          {t("codexHub.experts.destination")}
                        </Tag>
                      )}
                      <Checkbox
                        checked={includeSource}
                        disabled={mentionSubmitting || !text.trim()}
                        onChange={(e) => {
                          setIncludeSource(e.target.checked);
                          if (!e.target.checked) setSummarizeSource(false);
                        }}
                      >
                        {t("codexHub.collaboration.includeContext")}
                      </Checkbox>
                      <Checkbox
                        checked={summarizeSource}
                        disabled={
                          mentionSubmitting || !includeSource || !text.trim()
                        }
                        onChange={(e) => setSummarizeSource(e.target.checked)}
                      >
                        {t("codexHub.collaboration.summarizeContext")}
                      </Checkbox>
                    </div>
                  )}
                  <QuickMentionBar
                    groups={[
                      {
                        key: "codex",
                        title: t("chat.navScopeCodex", "Bot"),
                        items: codex.map((n) => ({
                          key: n.im_user_id || n.node_id,
                          label: n.name,
                          active: recipients.some(
                            (r) =>
                              r.imId === n.im_user_id ||
                              (r.kind === "machine" && r.id === n.node_id),
                          ),
                          onSelect: () =>
                            toggleRecipient({
                              kind: "machine",
                              id: n.node_id,
                              imId: n.im_user_id,
                              name: n.name,
                              responsibleName: n.responsible_name,
                              online: n.online,
                            }),
                        })),
                      },
                      {
                        key: "people",
                        title: t("messages.people", "同事"),
                        items: people.map((c) => {
                          const name = c.display_name || c.username;
                          return {
                            key: c.im_user_id,
                            label: name,
                            badge: c.wecom_bound ? "企微" : undefined,
                            active: recipients.some(
                              (r) => r.imId === c.im_user_id,
                            ),
                            onSelect: () =>
                              toggleRecipient({
                                kind: "person",
                                id: c.user_id,
                                imId: c.im_user_id,
                                name,
                              }),
                          };
                        }),
                      },
                      {
                        key: "agent",
                        title: t("chat.navScopeExperts", "专家"),
                        items: agents.map((a) => {
                          const imAgent = imBotAgents.find(
                            (x) => x.agent_id === a.agent_id,
                          );
                          const imId =
                            imAgent?.im_user_id ?? `octop_agent_${a.agent_id}`;
                          return {
                            key: imId,
                            label: a.name,
                            active: recipients.some(
                              (r) =>
                                r.imId === imId ||
                                ((r.kind === "agent" || r.kind === "team") &&
                                  r.id === a.agent_id),
                            ),
                            onSelect: () =>
                              toggleRecipient({
                                kind:
                                  imAgent?.kind === "team" ? "team" : "agent",
                                id: a.agent_id,
                                imId,
                                name: a.name,
                                responsibleName: imAgent?.responsible_name,
                                mine: imAgent?.mine,
                              }),
                          };
                        }),
                      },
                    ]}
                  />
                </>
              );
            })()}
          {showDrop && (
            <div className={styles.dropOverlay} data-testid="chat-drop-overlay">
              {t("upload.dropHint", "Drop files or a folder to upload")}
            </div>
          )}
          {onRemoveQueued && onReclaimQueued && (
            <ChatQueuedMessages
              items={queuedItems}
              onRemove={onRemoveQueued}
              onReclaim={handleReclaimQueued}
              onSteer={onSteerQueued}
            />
          )}
          <ChatInputPreviewBar
            attachments={attachments}
            uploading={uploading}
            selectedConnectors={selectedConnectors}
            selectedModel={selectedModel}
            availableModels={availableModels}
            availableConnectors={availableConnectors}
            availableKnowledgeBases={availableKnowledgeBases}
            onRemoveAttachment={removeAttachment}
            onConnectorsChange={onConnectorsChange}
            selectedKnowledgeBaseIds={selectedKnowledgeBaseIds}
            onKnowledgeBaseIdsChange={onKnowledgeBaseIdsChange}
            onModelChange={onModelChange}
          />

          <div className={styles.inputRow} style={{ position: "relative" }}>
            <textarea
              ref={textareaRef}
              className={styles.textarea}
              value={text}
              onChange={(e) => {
                userHasEditedRef.current = true;
                handleTextChange(e.target.value);
              }}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder={
                hasRecipients
                  ? t(
                      "codexHub.collaboration.inputPlaceholder",
                      "向已选对象提问或协同…",
                    )
                  : isStreaming || holdSend
                    ? t(
                        "chat.waitForCompletionPlaceholder",
                        "当前回复生成中，请等待完成后继续提问（或使用 @ 单独咨询其他 Bot/专家/同事）…",
                      )
                    : t("chatWelcome.inputPlaceholder", "Message workspace...")
              }
              rows={1}
              disabled={disabled}
              enterKeyHint={isMobile ? "enter" : undefined}
            />
            {/*
            Slash badge (plan §14.5): octop's HarnessProcessor handles slash
            commands server-side. The composer doesn't intercept them — it
            just surfaces a small inline pill so the user sees they're
            issuing a command, not a regular message.
          */}
            {isSlashCommandText(text) && (
              <span
                data-testid="slash-badge"
                style={{
                  position: "absolute",
                  top: 6,
                  right: 8,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  padding: "2px 8px",
                  background: "var(--fn-color-brand-bg)",
                  color: "var(--fn-color-brand)",
                  border: "1px solid var(--fn-color-brand)",
                  borderRadius: 999,
                  fontSize: 11,
                  fontWeight: 600,
                  lineHeight: "16px",
                  pointerEvents: "none",
                  userSelect: "none",
                  letterSpacing: 0.2,
                }}
              >
                /<span style={{ fontWeight: 500 }}>slash</span>
              </span>
            )}
          </div>

          {mentionMenuOpen && (
            <MentionPickerMenu
              items={mentionItems}
              query={mentionQuery}
              agents={mentionAgents}
              subagents={availableSubagents}
              filesLoading={filesLoading}
              filesError={filesError}
              filesTruncated={filesTruncated}
              activeIndex={mentionMenuIndex}
              onSelect={handleMentionSelect}
              onHover={setMentionMenuIndex}
            />
          )}

          {/* Slash command inline menu */}
          {slashMenuOpen && slashMenuFlat.length > 0 && (
            <div className={styles.slashMenu}>
              <SlashCommandMenu
                groups={slashMenuGroups}
                flatItems={slashMenuFlat}
                activeIndex={slashMenuIndex}
                disabled={isStreaming || disabled}
                variant="inline"
                itemsGridClassName={styles.slashMenuGrid}
                itemClassName={styles.slashMenuItem}
                activeClassName={styles.slashMenuItemActive}
                categoryClassName={styles.slashMenuCategory}
                labelClassName={styles.slashMenuLabel}
                cmdClassName={styles.slashMenuCmd}
                onSelect={handleSlashSelect}
                onHover={setSlashMenuIndex}
                footer={
                  <div className={styles.slashMenuHint}>
                    {t(
                      "slash.menuHint",
                      "↑↓ navigate · Enter confirm · Esc close",
                    )}
                  </div>
                }
              />
            </div>
          )}

          <ChatInputActionsRow
            isMobile={isMobile}
            isStreaming={isStreaming || holdSend}
            isTeam={isTeam}
            disabled={disabled}
            canSend={canSend}
            text={text}
            polishing={polishing}
            uploading={uploading}
            recording={recording}
            transcribing={transcribing}
            voiceHoldToTalk={realtimeVoice}
            onVoiceStart={() => void startVoice()}
            onVoiceStop={() => void stopVoice()}
            browserRecording={browserRecording}
            browserReplayBusy={browserReplayBusy}
            browserLastRecordingId={browserLastRecordingId}
            onStartBrowserRecording={onStartBrowserRecording}
            onStopBrowserRecording={onStopBrowserRecording}
            onReplayBrowserRecording={onReplayBrowserRecording}
            agentId={agentId}
            threadId={threadId}
            contextUsedTokens={contextUsedTokens}
            contextMaxTokens={contextMaxTokens}
            decisionSaved={decisionSaved}
            availableModels={availableModels}
            selectedModel={selectedModel}
            onModelChange={onModelChange}
            reasoningMode={reasoningMode}
            reasoningEffort={reasoningEffort}
            onReasoningChange={onReasoningChange}
            conversationMode={conversationMode}
            onConversationModeChange={onConversationModeChange}
            hitlPolicy={hitlPolicy}
            onHitlPolicyChange={onHitlPolicyChange}
            lockThreadSettings={lockThreadSettings}
            defaultModel={defaultModel}
            availableConnectors={availableConnectors}
            selectedConnectors={selectedConnectors}
            onConnectorsChange={onConnectorsChange}
            availableKnowledgeBases={availableKnowledgeBases}
            selectedKnowledgeBaseIds={selectedKnowledgeBaseIds}
            onKnowledgeBaseIdsChange={onKnowledgeBaseIdsChange}
            availableSkills={availableSkills}
            onInsertSkillCommand={insertSkillCommand}
            availableExperts={availableExperts.filter(
              (a) => a.agent_id !== agentId,
            )}
            onInsertExpertMention={insertExpertMention}
            availableSubagents={availableSubagents}
            onInsertSubagentMention={insertSubagentMention}
            slashPickerGroups={slashPickerGroups}
            slashMenuItems={slashMenuItems}
            onSlashShortcutSelect={handleSlashSelect}
            onFileSelect={handleFileSelect}
            onFolderSelect={handleFolderSelect}
            onNewChat={onNewChat}
            extraActions={extraActions}
            onPolish={() => void handlePolish()}
            onToggleVoice={() => toggleVoice()}
            onCancel={onCancel}
            onSubmit={() => submitMessage()}
          />

          <input
            ref={fileInputRef}
            type="file"
            multiple
            style={{ display: "none" }}
            onChange={handleFileChange}
          />
          <input
            ref={folderInputRef}
            type="file"
            multiple
            style={{ display: "none" }}
            onChange={handleFileChange}
          />
        </div>
        {!isMobile && (
          <p className={styles.aiDisclaimer}>{t("chatWelcome.aiDisclaimer")}</p>
        )}
      </div>
    );
  },
);

export default ChatInput;
