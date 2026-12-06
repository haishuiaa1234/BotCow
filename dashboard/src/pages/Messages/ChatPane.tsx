import { AnswerQuestions } from "./AnswerQuestions";
import { FocusedTaskAnswer, waitingForReply } from "./FocusedTaskAnswer";
import { revealAnswer, type GroupAnswerTarget } from "./taskNavigation";
import TaskConversation from "./TaskConversation";
import AnswerText from "./AnswerText";
import {
  MarkdownReferenceBar,
  useMarkdownProject,
} from "./MarkdownReferenceBar";
import {
  Fragment,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Avatar,
  Button,
  Image,
  Mentions,
  Popover,
  Select,
  Spin,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import {
  Bot,
  FileText,
  ImagePlus,
  Paperclip,
  Quote,
  SendHorizontal,
  TerminalSquare,
  Users,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  ConversationItem,
  GroupMemberItem,
  MessageItem,
} from "@openim/wasm-client-sdk";
import MarkdownActions from "./MarkdownActions";
import {
  imApi,
  type ImDiscussion,
  type MarkdownReference,
} from "../../api/modules/im";
import { imStore } from "../../context/imStore";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { apiErrorMessage } from "../../utils/apiError";
import { formatMessageTime } from "../../utils/formatMessageTime";
import { publicUrl } from "../../utils/publicUrl";
import {
  AT_ALL,
  SESSION_GROUP,
  appendMessages,
  belongsTo,
  botKind,
  contextLines,
  displayText,
  encodeMentions,
  formatBytes,
  mentionSegments,
  messageKind,
  messageText,
} from "../../utils/imMessages";
import { message as toast } from "@/utils/antdMessage";
import QuickMentionBar from "../../components/QuickMentionBar";
import { CaptureAssetButton } from "../../components/CaptureAssetModal";
import { codexChatPath } from "../Codex/codexChat";
import styles from "./index.module.less";

// Pulls in the Codex thread renderer; load it only when opened.
const TranscriptPanel = lazy(() => import("./TranscriptPanel"));
const FilePreview = lazy(() => import("../Codex/FilePreview"));

interface ResultFile {
  id: string;
  name: string;
}

const { Text } = Typography;
const PAGE = 30;
const MEMBER_PAGE = 1000;
const MEMBER_PREVIEW = 5;
/** `MessageViewType.History`; the SDK module itself loads lazily. */
const HISTORY_VIEW = 0;
/** OpenIM GroupMemberRole (the SDK enum module needs a Worker, so literals). */
const ROLE_OWNER = 100;
const ROLE_ADMIN = 60;
/** Recent messages handed to an @-mentioned bot as context. */
const CONTEXT_MESSAGES = 20;
const PARTICIPANT_COLORS = [
  "#1d4ed8",
  "#0f766e",
  "#7c3aed",
  "#be123c",
  "#9a3412",
  "#3f6212",
  "#155e75",
  "#9d174d",
];

function participantColor(id: string) {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = Math.imul(hash, 31) + id.charCodeAt(i);
  }
  return PARTICIPANT_COLORS[(hash >>> 0) % PARTICIPANT_COLORS.length];
}

/** Upload key for the SDK; `crypto.randomUUID` needs a secure context. */
function uploadId(): string {
  return `${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

function imageSize(file: File): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new window.Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
      URL.revokeObjectURL(url);
    };
    img.onerror = () => resolve({ width: 0, height: 0 });
    img.src = url;
  });
}

interface Props {
  taskAnswer?: GroupAnswerTarget;
  focusMessageId?: string;
  conversation: ConversationItem;
  selfID: string;
  /** Docked beside the conversation itself: no link back to it. */
  docked?: boolean;
  readOnly?: boolean;
  initialDraft?: { text: string; mentions: ReadonlyMap<string, string> };
  collaboration?: boolean;
  externalComposer?: (quote: string) => void;
  onDocument?: (ref: MarkdownReference) => void;
}

interface Participant {
  id: string;
  name: string;
  faceURL?: string;
  showID: boolean;
}

export default function ChatPane({
  conversation,
  taskAnswer,
  focusMessageId,
  selfID,
  docked,
  readOnly,
  initialDraft,
  collaboration,
  externalComposer,
  onDocument,
}: Props) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const isGroup = conversation.conversationType === SESSION_GROUP;
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [members, setMembers] = useState<GroupMemberItem[]>([]);
  const memberRequest = useRef<symbol | null>(null);
  const [documentRef, setDocumentRef] = useState<MarkdownReference | null>(
    null,
  );
  const [documentBot, setDocumentBot] = useState<string>();
  const attached =
    documentRef?.group === conversation.groupID ? documentRef : null;
  const [eligibleBots, setEligibleBots] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    if (attached)
      imApi
        .bots(true)
        .then(({ agents, codex }) => {
          if (active)
            setEligibleBots(
              [
                ...agents.filter((a) => a.kind !== "team"),
                ...codex.filter((n) => n.online),
              ].map((b) => b.im_user_id),
            );
        })
        .catch((err) => {
          if (active)
            toast.error(apiErrorMessage(err, t("messages.loadFailed"), t));
        });
    return () => {
      active = false;
    };
  }, [attached, t]);
  const project = useMarkdownProject(
    attached,
    attached && documentBot?.startsWith("octop_codex_")
      ? documentBot.slice("octop_codex_".length)
      : undefined,
  );
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const picked = useRef(new Map<string, string>());
  const mentioning = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const imageInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  /** Keeps the @-mention list inside this pane (docks, dialogs). */
  const composerRef = useRef<HTMLDivElement>(null);
  const [discussion, setDiscussion] = useState<ImDiscussion | null>(null);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [wecomBoundIds, setWecomBoundIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [recentMentions, setRecentMentions] = useState<string[]>([]);
  const recentStorageKey = `octop:im_recent_mentions:${conversation.conversationID}`;
  useEffect(() => {
    try {
      const raw = localStorage.getItem(recentStorageKey);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      setRecentMentions(
        Array.isArray(parsed)
          ? parsed.filter((x): x is string => typeof x === "string")
          : [],
      );
    } catch {
      setRecentMentions([]);
    }
  }, [recentStorageKey]);
  const rememberMention = useCallback(
    (userID: string) => {
      setRecentMentions((prev) => {
        const next = [userID, ...prev.filter((id) => id !== userID)].slice(
          0,
          20,
        );
        try {
          localStorage.setItem(recentStorageKey, JSON.stringify(next));
        } catch {
          // ignore storage quota errors
        }
        return next;
      });
    },
    [recentStorageKey],
  );
  useEffect(() => {
    if (!isGroup || typeof imApi.contacts !== "function") return;
    let alive = true;
    void imApi
      .contacts()
      .then((list) => {
        if (!alive) return;
        setWecomBoundIds(
          new Set(list.filter((c) => c.wecom_bound).map((c) => c.im_user_id)),
        );
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [isGroup]);
  const [preview, setPreview] = useState<
    (ResultFile & { groupId: string }) | null
  >(null);
  const loadPreview = useCallback(
    async (signal: AbortSignal) => {
      if (!preview) throw new Error("No file selected");
      const blob = await imApi.groupArtifact(
        preview.groupId,
        preview.id,
        signal,
      );
      return new Uint8Array(await blob.arrayBuffer());
    },
    [preview],
  );
  const everyone = t("messages.everyone");
  const explicitMentions =
    collaboration ||
    discussion?.kind === "codex_collaboration" ||
    discussion?.kind === "task_collaboration" ||
    discussion?.kind === "direct_collaboration";
  const convId = conversation.conversationID;
  const peer = !isGroup && /^octop_(\d+)$/.exec(conversation.userID)?.[1];

  const markRead = useCallback(() => imStore.markRead(convId), [convId]);

  // History, newest page first.
  useEffect(() => {
    let alive = true;
    setMessages([]);
    setLoading(true);
    setDraft("");
    picked.current.clear();
    setDocumentRef(null);
    setDocumentBot(undefined);
    stickToBottom.current = true;
    imStore
      .sdk()
      .getAdvancedHistoryMessageList({
        conversationID: convId,
        count: PAGE,
        startClientMsgID: "",
        viewType: HISTORY_VIEW,
      })
      .then(({ data }) => {
        if (!alive) return;
        setMessages((prev) => appendMessages(data.messageList, prev));
        setHasMore(!data.isEnd);
      })
      .catch(() => alive && toast.error(t("messages.loadFailed")))
      .finally(() => alive && setLoading(false));
    markRead();
    return () => {
      alive = false;
    };
  }, [convId, markRead, t]);

  useEffect(() => {
    if (!initialDraft) return;
    setDraft(initialDraft.text);
    picked.current = new Map(initialDraft.mentions);
  }, [convId, initialDraft]);

  // Group members feed the @ picker and the member list.
  const groupID = conversation.groupID;
  const refreshMembers = useCallback(async () => {
    const request = Symbol();
    memberRequest.current = request;
    const sdk = imStore.sdk();
    const roster: GroupMemberItem[] = [];
    for (;;) {
      const { data } = await sdk.getGroupMemberList({
        groupID,
        filter: 0,
        offset: roster.length,
        count: MEMBER_PAGE,
      });
      roster.push(...data);
      if (data.length < MEMBER_PAGE) break;
    }
    if (memberRequest.current === request) setMembers(roster);
    return roster;
  }, [groupID]);
  useEffect(() => {
    setMembers([]);
    if (!isGroup) return;
    const refresh = () => void refreshMembers().catch(() => undefined);
    const unsubscribe = imStore.onGroupMembersChanged((changedGroupID) => {
      if (changedGroupID === groupID) refresh();
    });
    refresh();
    return () => {
      memberRequest.current = null;
      unsubscribe();
    };
  }, [groupID, isGroup, refreshMembers]);

  // A group bound to a conversation links back to it (read-only).
  useEffect(() => {
    setDiscussion(null);
    if (!isGroup) return;
    let alive = true;
    imApi
      .discussionByGroup(conversation.groupID)
      .then((d) => alive && setDiscussion(d))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [isGroup, conversation.groupID]);

  // Live messages for this conversation.
  useEffect(
    () =>
      imStore.onMessages((incoming) => {
        const mine = incoming.filter((m) => belongsTo(m, conversation));
        if (!mine.length) return;
        setMessages((prev) => appendMessages(prev, mine));
        markRead();
      }),
    [conversation, markRead],
  );

  useEffect(() => {
    const el = listRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const loadMore = async () => {
    const first = messages[0];
    if (!first) return;
    const el = listRef.current;
    const before = el?.scrollHeight ?? 0;
    stickToBottom.current = false;
    const { data } = await imStore.sdk().getAdvancedHistoryMessageList({
      conversationID: convId,
      count: PAGE,
      startClientMsgID: first.clientMsgID,
      viewType: HISTORY_VIEW,
    });
    setMessages((prev) => [...data.messageList, ...prev]);
    setHasMore(!data.isEnd);
    requestAnimationFrame(() => {
      if (el) el.scrollTop = el.scrollHeight - before;
    });
  };

  const focusedRef = useRef<HTMLDivElement>(null);
  const focusMessageRef = useRef<HTMLDivElement>(null);
  const matchingId =
    taskAnswer &&
    messages.find((msg) => botMetadata(msg).taskId === taskAnswer.task.task_id)
      ?.clientMsgID;
  const cursor = messages[0]?.clientMsgID;
  const focusedMessage = focusMessageId
    ? messages.find((msg) => msg.clientMsgID === focusMessageId)
    : undefined;
  useEffect(() => {
    if (!focusMessageId || loading || !focusedMessage) return;
    stickToBottom.current = false;
    revealAnswer(focusMessageRef.current);
  }, [focusMessageId, focusedMessage, loading]);
  useEffect(() => {
    if (!focusMessageId || loading || focusedMessage || !hasMore || !cursor)
      return;
    let cancelled = false;
    imStore
      .sdk()
      .getAdvancedHistoryMessageList({
        conversationID: convId,
        count: PAGE,
        startClientMsgID: cursor,
        viewType: HISTORY_VIEW,
      })
      .then(({ data }) => {
        if (cancelled) return;
        setHasMore(
          !data.isEnd &&
            !!data.messageList.length &&
            data.messageList[0].clientMsgID !== cursor,
        );
        if (data.messageList.length)
          setMessages((prev) => appendMessages(data.messageList, prev));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [focusMessageId, focusedMessage, loading, hasMore, cursor, convId]);
  useEffect(() => {
    if (!taskAnswer || loading) return;
    stickToBottom.current = false;
    revealAnswer(focusedRef.current);
  }, [taskAnswer, matchingId, loading]);
  // A completed task may point into an older page of the group transcript.
  useEffect(() => {
    if (
      !taskAnswer ||
      waitingForReply(taskAnswer.task.status) ||
      matchingId ||
      loading ||
      !hasMore ||
      !cursor
    )
      return;
    let cancelled = false;
    imStore
      .sdk()
      .getAdvancedHistoryMessageList({
        conversationID: convId,
        count: PAGE,
        startClientMsgID: cursor,
        viewType: HISTORY_VIEW,
      })
      .then(({ data }) => {
        if (cancelled) return;
        const older = data.messageList;
        setHasMore(
          !data.isEnd && !!older.length && older[0].clientMsgID !== cursor,
        );
        if (older.length) setMessages((prev) => appendMessages(older, prev));
      })
      .catch(() => {
        /* The selected task's saved answer remains visible. */
      });
    return () => {
      cancelled = true;
    };
  }, [taskAnswer, matchingId, loading, hasMore, cursor, convId]);

  /** Show a created message right away, then swap in the sent one. */
  const deliver = async (msg: MessageItem) => {
    stickToBottom.current = true;
    setMessages((prev) => appendMessages(prev, [msg]));
    const { data: sent } = await imStore.sdk().sendMessage({
      recvID: isGroup ? "" : conversation.userID,
      groupID: isGroup ? conversation.groupID : "",
      message: msg,
    });
    setMessages((prev) => appendMessages(prev, [sent]));
    return sent;
  };

  /** @-mentioned experts / Codex machines answer in the group (server-side). */
  const askBots = (
    text: string,
    mentioned: string[],
    current: GroupMemberItem[],
  ) => {
    const bots = current.filter(
      (m) => mentioned.includes(m.userID) && botKind(m.userID),
    );
    if (!isGroup || !bots.length) return;
    const context = contextLines(messages, CONTEXT_MESSAGES, everyone);
    for (const bot of bots) {
      const name = bot.nickname || bot.userID;
      imApi
        .ask(conversation.groupID, { bot_user_id: bot.userID, text, context })
        .then(() => {
          if (!explicitMentions) toast.info(t("messages.botWorking", { name }));
        })
        .catch((err) =>
          toast.error(apiErrorMessage(err, t("messages.botAskFailed"), t)),
        );
    }
  };

  const failed = (err: unknown) => {
    const e = err as { errMsg?: string };
    toast.error(e?.errMsg || t("messages.sendFailed"));
  };

  const send = async () => {
    const text = draft.trim();
    if (
      !text ||
      sending ||
      (attached && (!discussion || !documentBot || !project.ready))
    )
      return;
    setSending(true);
    try {
      const sdk = imStore.sdk();
      if (attached && documentBot && discussion) {
        const member = members.find((m) => m.userID === documentBot);
        if (!member) return;
        const name = member.nickname || member.userID;
        const groupText = `@${name} [${attached.doc.title} · v${attached.doc.version}] ${text}`;
        const at = encodeMentions(
          groupText,
          new Map([[name, documentBot]]),
          true,
        );
        const { data: msg } = await sdk.createTextAtMessage({
          text: at.text,
          atUserIDList: at.atUserIDList,
          atUsersInfo: at.atUsersInfo,
        });
        const sent = await deliver(msg);
        await imApi.dispatchCollaboration(discussion.discussion_id, {
          message_id: sent.clientMsgID,
          text: groupText,
          user_ids: [],
          bot_user_ids: [documentBot],
          context: contextLines(messages, CONTEXT_MESSAGES, everyone),
          include_source_context: false,
          summarize_source_context: false,
          selection: {
            ...attached.range,
            ...(project.cwd ? { cwd: project.cwd } : {}),
          },
        });
        setDocumentRef(null);
        setDocumentBot(undefined);
        setDraft("");
        picked.current.clear();
        return;
      }
      // Members may have joined since the list was loaded (an expert pulled in
      // a moment ago), and "@Name" typed without picking from the list counts.
      const current =
        isGroup && text.includes("@")
          ? await refreshMembers().catch(() => members)
          : members;
      for (const m of current) {
        const name = m.nickname || m.userID;
        if (
          !explicitMentions &&
          m.userID !== selfID &&
          text.includes(`@${name}`)
        ) {
          if (!picked.current.has(name)) picked.current.set(name, m.userID);
        }
      }
      const at = encodeMentions(text, picked.current, explicitMentions);
      const { data: msg } = at.atUserIDList.length
        ? await sdk.createTextAtMessage({
            text: at.text,
            atUserIDList: at.atUserIDList,
            atUsersInfo: at.atUsersInfo,
          })
        : await sdk.createTextMessage(text);
      await deliver(msg);
      setDraft("");
      picked.current.clear();
      askBots(text, at.atUserIDList, current);
      const hasAtAll = at.atUserIDList.includes(AT_ALL);
      const humanMentions = hasAtAll
        ? current
            .filter((m) => m.userID !== selfID && !botKind(m.userID))
            .map((m) => m.userID)
        : at.atUserIDList.filter((id) => id !== AT_ALL && !botKind(id));
      const targetId = isGroup ? conversation.groupID : conversation.userID;
      if (humanMentions.length > 0 && targetId) {
        const botImUserIds = current
          .filter((m) => !!botKind(m.userID))
          .map((m) => m.userID);
        void imApi
          .notifyWecomMentions({
            mentioned_im_user_ids: humanMentions,
            target_kind: isGroup ? "group" : "direct",
            target_id: targetId,
            target_label: conversation.showName || "",
            message_text: text,
            bot_im_user_ids: botImUserIds,
            agent_id: discussion?.agent_id ?? null,
            node_id: discussion?.node_id ?? null,
          })
          .then((res) => {
            if (res.notified.length > 0) {
              toast.success(`已通过企业微信提醒 ${res.notified.length} 位成员`);
            } else if (res.skipped.length > 0) {
              const reasons = new Set(res.skipped.map((s) => s.reason));
              if (reasons.has("no_wecom_channel")) {
                toast.warning("未检测到已连接的企业微信通道，无法推送 @ 提醒");
              } else if (reasons.has("no_wecom_identity")) {
                toast.warning("被 @ 成员尚未绑定企业微信账号，无法推送提醒");
              } else if (reasons.has("push_failed")) {
                const detail = res.skipped.find((s) => s.detail)?.detail;
                toast.warning(
                  detail
                    ? `企业微信推送失败：${detail}`
                    : "企业微信推送失败，请检查机器人可见范围或通道状态",
                );
              }
            }
          })
          .catch(() => {});
      }
    } catch (err) {
      if (attached)
        toast.error(apiErrorMessage(err, t("messages.sendFailed"), t));
      else failed(err);
    } finally {
      setSending(false);
    }
  };

  /** Images go as pictures (previewed inline), everything else as files. */
  const sendFile = async (file: File, asImage: boolean) => {
    try {
      const sdk = imStore.sdk();
      if (asImage) {
        const { width, height } = await imageSize(file);
        const picture = {
          uuid: uploadId(),
          type: file.type,
          size: file.size,
          width,
          height,
          url: URL.createObjectURL(file),
        };
        const { data } = await sdk.createImageMessageByFile({
          sourcePicture: picture,
          bigPicture: picture,
          snapshotPicture: picture,
          sourcePath: "",
          file,
        });
        await deliver(data);
      } else {
        const { data } = await sdk.createFileMessageByFile({
          filePath: "",
          fileName: file.name,
          uuid: uploadId(),
          sourceUrl: "",
          fileSize: file.size,
          fileType: file.type,
          file,
        });
        await deliver(data);
      }
    } catch (err) {
      failed(err);
    }
  };

  const pickFiles = (files: FileList | null, asImage: boolean) => {
    for (const f of Array.from(files ?? [])) {
      void sendFile(f, asImage && f.type.startsWith("image/"));
    }
  };

  const viewConversation =
    discussion &&
    !docked &&
    (discussion.kind === "codex" || discussion.kind === "chat")
      ? () => setTranscriptOpen(true)
      : undefined;
  const showTranscript = !!discussion && transcriptOpen;
  const sortedMembers = useMemo(
    () =>
      [...members].sort(
        (a, b) =>
          b.roleLevel - a.roleLevel ||
          (a.nickname || a.userID).localeCompare(b.nickname || b.userID),
      ),
    [members],
  );
  const { membersById, duplicateNames } = useMemo(() => {
    const membersById = new Map<string, GroupMemberItem>();
    const names = new Set<string>();
    const duplicateNames = new Set<string>();
    for (const member of members) {
      membersById.set(member.userID, member);
      const name = member.nickname || member.userID;
      if (names.has(name)) duplicateNames.add(name);
      names.add(name);
    }
    return { membersById, duplicateNames };
  }, [members]);
  const mentionValueFor = useCallback(
    (m: GroupMemberItem) => {
      const name = m.nickname || m.userID;
      return explicitMentions && (duplicateNames.has(name) || name === everyone)
        ? `${name} (${m.userID})`
        : name;
    },
    [duplicateNames, everyone, explicitMentions],
  );
  const mentionOptions = isGroup
    ? [
        { value: everyone, key: AT_ALL, label: `@${everyone}` },
        ...members
          .filter((m) => m.userID !== selfID)
          .map((m) => {
            const value = mentionValueFor(m);
            const label =
              !botKind(m.userID) && wecomBoundIds.has(m.userID)
                ? `${value}（企微可达）`
                : value;
            return { value, key: m.userID, label };
          }),
      ]
    : [];
  const quickGroups = useMemo(() => {
    if (!isGroup) return [];
    const recentRank = new Map(recentMentions.map((id, idx) => [id, idx]));
    const others = members.filter((m) => m.userID !== selfID);
    const sortBucket = (list: GroupMemberItem[], preferWecom: boolean) =>
      [...list].sort((a, b) => {
        const ra = recentRank.get(a.userID);
        const rb = recentRank.get(b.userID);
        if (ra !== undefined || rb !== undefined) {
          return (ra ?? 9999) - (rb ?? 9999);
        }
        if (preferWecom) {
          const wa = wecomBoundIds.has(a.userID) ? 0 : 1;
          const wb = wecomBoundIds.has(b.userID) ? 0 : 1;
          if (wa !== wb) return wa - wb;
        }
        return (a.nickname || a.userID).localeCompare(b.nickname || b.userID);
      });
    const people = sortBucket(
      others.filter((m) => !botKind(m.userID)),
      true,
    ).slice(0, 5);
    const agents = sortBucket(
      others.filter((m) => botKind(m.userID) === "agent"),
      false,
    ).slice(0, 5);
    const codex = sortBucket(
      others.filter((m) => botKind(m.userID) === "codex"),
      false,
    ).slice(0, 5);
    return [
      { key: "codex", title: t("chat.navScopeCodex", "Bot"), items: codex },
      { key: "people", title: t("messages.people", "同事"), items: people },
      { key: "agent", title: t("chat.navScopeExperts", "专家"), items: agents },
    ];
  }, [isGroup, members, recentMentions, selfID, wecomBoundIds]);
  const insertQuickMention = useCallback(
    (m: GroupMemberItem) => {
      const value = mentionValueFor(m);
      picked.current.set(value, m.userID);
      rememberMention(m.userID);
      setDraft((prev) => {
        const sep = !prev || /\s$/.test(prev) ? "" : " ";
        return `${prev}${sep}@${value} `;
      });
    },
    [mentionValueFor, rememberMention],
  );
  const memberPreview = sortedMembers.slice(0, MEMBER_PREVIEW);
  const previewNames = memberPreview.map((m) => {
    const name = m.nickname || m.userID;
    return duplicateNames.has(name) ? `${name} (${m.userID})` : name;
  });
  const remainingMembers = sortedMembers.length - MEMBER_PREVIEW;
  const memberListTitle = t("messages.groupMembers", { count: members.length });

  const pane = (
    <div className={styles.chatSplit}>
      <div
        className={`${styles.chat} ${
          showTranscript ? styles.chatCollapsed : ""
        }`}
      >
        <div className={styles.chatHead}>
          <Text strong ellipsis className={styles.chatTitle}>
            {conversation.showName}
          </Text>
          {discussion?.kind === "task_collaboration" &&
            discussion.shared_context && (
              <details className={styles.sharedExcerpt}>
                <summary>{t("answerAsk.handoffContext")}</summary>
                <p>{discussion.shared_context}</p>
              </details>
            )}
          {isGroup && members.length > 0 && (
            <Popover
              trigger="click"
              placement="bottomLeft"
              title={memberListTitle}
              content={
                <MemberList
                  members={sortedMembers}
                  selfID={selfID}
                  duplicateNames={duplicateNames}
                />
              }
              onOpenChange={(open) => {
                if (open) void refreshMembers().catch(() => undefined);
              }}
            >
              <Button
                size="small"
                type="text"
                className={styles.memberCount}
                aria-label={`${memberListTitle} ${previewNames.join(" · ")}`}
              >
                <Users size={14} />
                <span className={styles.memberNames}>
                  {memberPreview.map((m) => (
                    <ParticipantIdentity
                      key={m.userID}
                      id={m.userID}
                      name={m.nickname || m.userID}
                      faceURL={m.faceURL}
                      showID={duplicateNames.has(m.nickname || m.userID)}
                      compact
                    />
                  ))}
                </span>
                {remainingMembers > 0 && <span>+{remainingMembers}</span>}
              </Button>
            </Popover>
          )}
        </div>
        {isGroup && !readOnly && !attached && quickGroups.length > 0 && (
          <QuickMentionBar
            groups={quickGroups.map((group) => ({
              key: group.key,
              title: group.title,
              items: group.items.map((m) => {
                const val = mentionValueFor(m);
                const wecom = !botKind(m.userID) && wecomBoundIds.has(m.userID);
                return {
                  key: m.userID,
                  label: m.nickname || m.userID,
                  badge: wecom ? "企微" : undefined,
                  active: !externalComposer && draft.includes(`@${val}`),
                  onSelect: () => {
                    if (externalComposer) {
                      rememberMention(m.userID);
                      externalComposer(`@${val} `);
                    } else {
                      insertQuickMention(m);
                    }
                  },
                };
              }),
            }))}
          />
        )}
        <div
          className={styles.messageList}
          ref={listRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            stickToBottom.current =
              el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
        >
          {loading ? (
            <Spin className={styles.centered} />
          ) : (
            <>
              {hasMore && (
                <Button
                  type="link"
                  size="small"
                  className={styles.loadMore}
                  onClick={() => void loadMore()}
                >
                  {t("messages.loadMore")}
                </Button>
              )}
              {messages.map((m) => {
                const id = m.sendID;
                const member = id ? membersById.get(id) : undefined;
                const name = member?.nickname || m.senderNickname || id;
                const sender =
                  isGroup && id && name
                    ? {
                        id,
                        name,
                        faceURL: member?.faceURL || m.senderFaceUrl,
                        showID: duplicateNames.has(name),
                      }
                    : undefined;
                const row = (
                  <MessageRow
                    key={m.clientMsgID}
                    msg={m}
                    mine={id === selfID}
                    everyone={everyone}
                    time={formatMessageTime(
                      m.sendTime || m.createTime,
                      timeZone,
                    )}
                    sender={sender}
                    onViewConversation={viewConversation}
                    markdownGroup={explicitMentions ? groupID : undefined}
                    onDocument={
                      onDocument ??
                      (!externalComposer &&
                      discussion?.kind === "codex_collaboration"
                        ? (ref) => {
                            setDocumentBot(undefined);
                            setDocumentRef(ref);
                          }
                        : undefined)
                    }
                    onOpenArtifact={
                      isGroup
                        ? (file) => setPreview({ ...file, groupId: groupID })
                        : undefined
                    }
                    onQuote={
                      explicitMentions && !sending && messageKind(m) === "text"
                        ? () => {
                            const quote = displayText(m, everyone)
                              .slice(0, 1000)
                              .replaceAll("@", "＠");
                            const quoted = quote
                              .split("\n")
                              .map((line) => `> ${line}`)
                              .join("\n");
                            if (externalComposer) externalComposer(quoted);
                            else
                              setDraft(
                                (prev) =>
                                  `${
                                    prev ? `${prev.trimEnd()}\n\n` : ""
                                  }${quoted}\n\n`,
                              );
                          }
                        : undefined
                    }
                  />
                );
                return taskAnswer && m.clientMsgID === matchingId ? (
                  <div
                    key={m.clientMsgID}
                    ref={focusedRef}
                    tabIndex={-1}
                    className={styles.taskAnswer}
                  >
                    {row}
                    <TaskConversation
                      discussionId={taskAnswer.room.discussion_id}
                      task={taskAnswer.task}
                    />
                  </div>
                ) : focusMessageId === m.clientMsgID ? (
                  <div
                    key={m.clientMsgID}
                    ref={focusMessageRef}
                    tabIndex={-1}
                    className={styles.taskAnswer}
                  >
                    {row}
                  </div>
                ) : (
                  row
                );
              })}
              {taskAnswer && !matchingId && (
                <div
                  key={taskAnswer.task.task_id}
                  ref={focusedRef}
                  tabIndex={-1}
                  className={styles.taskAnswer}
                >
                  <FocusedTaskAnswer target={taskAnswer} />
                </div>
              )}
            </>
          )}
        </div>
        {!externalComposer && !readOnly && (
          <div
            ref={composerRef}
            className={styles.composer}
            onPaste={(e) => {
              const files = e.clipboardData?.files;
              if (files?.length) {
                e.preventDefault();
                pickFiles(files, true);
              }
            }}
          >
            <div className={styles.composerCard}>
              {attached && (
                <div className={styles.composerAttached}>
                  <MarkdownReferenceBar
                    reference={attached}
                    project={project}
                    onClear={() => setDocumentRef(null)}
                  />
                  <Select
                    aria-label={t("markdown.recipient")}
                    placeholder={t("markdown.recipient")}
                    value={documentBot}
                    style={{ minWidth: 170 }}
                    onChange={setDocumentBot}
                    options={members
                      .filter((m) => eligibleBots.includes(m.userID))
                      .map((m) => ({
                        value: m.userID,
                        label: `@${m.nickname || m.userID}`,
                      }))}
                  />
                </div>
              )}
              <Mentions
                className={styles.composerMentions}
                variant="borderless"
                value={draft}
                readOnly={sending}
                autoSize={{ minRows: 2, maxRows: 8 }}
                placement="top"
                getPopupContainer={() => composerRef.current ?? document.body}
                placeholder={
                  isGroup
                    ? t("messages.inputPlaceholderGroup")
                    : t("messages.inputPlaceholder")
                }
                options={attached ? [] : mentionOptions}
                filterOption={(input, option) => {
                  const q = input.toLowerCase();
                  const label = (option as { label?: unknown } | undefined)
                    ?.label;
                  return (
                    String(option?.value ?? "")
                      .toLowerCase()
                      .includes(q) ||
                    String(label ?? "")
                      .toLowerCase()
                      .includes(q)
                  );
                }}
                onSearch={() => {
                  // Starting a mention: pick up anyone who joined meanwhile.
                  if (!mentioning.current && isGroup)
                    void refreshMembers().catch(() => undefined);
                  mentioning.current = true;
                }}
                onSelect={(option) => {
                  mentioning.current = false;
                  if (option.key && option.value) {
                    picked.current.set(
                      String(option.value),
                      String(option.key),
                    );
                    rememberMention(String(option.key));
                  }
                }}
                onBlur={() => {
                  mentioning.current = false;
                }}
                onChange={(value) => {
                  setDraft(value);
                  if (!/@[^\s@]*$/.test(value)) mentioning.current = false;
                }}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing &&
                    !mentioning.current
                  ) {
                    e.preventDefault();
                    void send();
                  }
                }}
              />
              <div className={styles.composerActionsRow}>
                <div className={styles.attach}>
                  <Tooltip title={t("messages.sendImage")}>
                    <Button
                      type="text"
                      className={styles.composerToolBtn}
                      icon={<ImagePlus size={16} />}
                      onClick={() => imageInput.current?.click()}
                      aria-label={t("messages.sendImage")}
                    />
                  </Tooltip>
                  <Tooltip title={t("messages.sendFile")}>
                    <Button
                      type="text"
                      className={styles.composerToolBtn}
                      icon={<Paperclip size={16} />}
                      onClick={() => fileInput.current?.click()}
                      aria-label={t("messages.sendFile")}
                    />
                  </Tooltip>
                  <input
                    ref={imageInput}
                    type="file"
                    accept="image/*"
                    multiple
                    hidden
                    onChange={(e) => {
                      pickFiles(e.target.files, true);
                      e.target.value = "";
                    }}
                  />
                  <input
                    ref={fileInput}
                    type="file"
                    multiple
                    hidden
                    onChange={(e) => {
                      pickFiles(e.target.files, false);
                      e.target.value = "";
                    }}
                  />
                </div>
                <Tooltip title={t("messages.send")}>
                  <Button
                    type="primary"
                    className={styles.composerSendBtn}
                    icon={<SendHorizontal size={16} />}
                    loading={sending}
                    disabled={
                      !draft.trim() ||
                      (!!attached && (!documentBot || !project.ready))
                    }
                    onClick={() => void send()}
                    aria-label={t("messages.send")}
                  />
                </Tooltip>
              </div>
            </div>
          </div>
        )}
      </div>
      {showTranscript && (
        <Suspense fallback={<Spin className={styles.centered} />}>
          <TranscriptPanel
            discussion={discussion}
            onClose={() => setTranscriptOpen(false)}
          />
        </Suspense>
      )}
      {preview?.groupId === groupID && (
        <Suspense fallback={<Spin className={styles.centered} />}>
          <FilePreview
            key={preview.id}
            target={{ path: preview.name }}
            loadFile={loadPreview}
            onClose={() => setPreview(null)}
          />
        </Suspense>
      )}
    </div>
  );
  return (
    <AnswerQuestions
      surface={
        discussion &&
        discussion.group_id === conversation.groupID &&
        (discussion.kind === "codex_collaboration" ||
          discussion.kind === "chat_collaboration" ||
          discussion.kind === "task_collaboration" ||
          discussion.kind === "direct_collaboration")
          ? {
              kind: discussion.kind,
              readOnly,
              memberIds:
                discussion.kind === "task_collaboration" ||
                discussion.kind === "direct_collaboration"
                  ? members.map((m) => m.userID)
                  : undefined,
              threadId: discussion.thread_id,
              nodeId: discussion.node_id ?? undefined,
              agentId: discussion.agent_id ?? undefined,
              origin: "group",
              discussionId: discussion.discussion_id,
            }
          : peer
          ? { kind: "direct_collaboration", threadId: peer, origin: "thread" }
          : null
      }
      ids={messages
        .filter((m) => messageKind(m) === "text")
        .map((m) => m.clientMsgID)}
    >
      {pane}
    </AnswerQuestions>
  );
}

function botMetadata(msg: MessageItem): {
  taskId?: string;
  execution?: string;
  document?: string;
  proposal?: string;
  files?: ResultFile[];
} {
  const kind = botKind(msg.sendID || "");
  if (!msg.ex || !kind) return {};
  try {
    const data = JSON.parse(msg.ex);
    const { team, node, thread } = data?.codex_execution ?? {};
    const execution =
      kind === "codex" &&
      [team, node, thread].every((value) => typeof value === "string" && value)
        ? publicUrl(codexChatPath(node, thread))
        : undefined;
    const rawFiles: unknown[] = Array.isArray(data?.group_artifacts)
      ? data.group_artifacts
      : [];
    const files = rawFiles.slice(0, 5).filter((file): file is ResultFile => {
      const ref = file as Partial<ResultFile> | null;
      return (
        !!ref &&
        typeof ref.id === "string" &&
        /^[a-f0-9]{32}$/.test(ref.id) &&
        typeof ref.name === "string" &&
        !!ref.name &&
        !/[/\\]/.test(ref.name)
      );
    });
    const validId = (id: unknown): id is string =>
      typeof id === "string" && /^[a-f0-9]{32}$/.test(id);
    return {
      taskId:
        typeof data?.collaboration_task === "string"
          ? data.collaboration_task
          : typeof data?.answer_question === "string"
          ? data.answer_question
          : undefined,
      execution,
      files,
      document: validId(data.markdown_document)
        ? data.markdown_document
        : undefined,
      proposal: validId(data.markdown_proposal)
        ? data.markdown_proposal
        : undefined,
    };
  } catch {
    return {};
  }
}

function MessageRow({
  msg,
  mine,
  everyone,
  time,
  sender,
  onViewConversation,
  onQuote,
  onOpenArtifact,
  markdownGroup,
  onDocument,
}: {
  markdownGroup?: string;
  onDocument?: (ref: MarkdownReference) => void;
  msg: MessageItem;
  mine: boolean;
  everyone: string;
  time: string;
  sender?: Participant;
  /** Turns "View conversation" in the text into a link to the transcript. */
  onViewConversation?: () => void;
  onQuote?: () => void;
  onOpenArtifact?: (file: ResultFile) => void;
}) {
  const { t } = useTranslation();
  const kind = messageKind(msg);
  if (kind === "notice") {
    return <div className={styles.notice}>{t("messages.groupNotice")}</div>;
  }
  const atMe = msg.atTextElem?.isAtSelf;
  const rawText = kind === "text" ? messageText(msg) : "";
  const { execution, files, document, proposal } = botMetadata(msg);
  return (
    <div className={mine ? styles.rowMine : styles.row}>
      <div className={styles.meta}>
        {sender ? (
          <span className={styles.senderIdentity}>
            <ParticipantIdentity {...sender} />
            <ParticipantTag id={sender.id} mine={mine} />
          </span>
        ) : (
          !mine && <span>{msg.senderNickname || msg.sendID}</span>
        )}
        <span>{time}</span>
        {onQuote && (
          <Tooltip title={t("codexHub.collaboration.quote")}>
            <Button
              type="text"
              size="small"
              icon={<Quote size={13} />}
              aria-label={t("codexHub.collaboration.quote")}
              onClick={onQuote}
            />
          </Tooltip>
        )}
        {kind === "text" && rawText.trim() && (
          <CaptureAssetButton text={rawText} className={styles.captureBtn} />
        )}
        {execution && (
          <a href={execution} target="_blank" rel="noreferrer">
            {t("codexHub.collaboration.execution")}
          </a>
        )}
      </div>
      <div
        className={`${styles.bubble} ${mine ? styles.bubbleMine : ""} ${
          atMe ? styles.bubbleAtMe : ""
        }`}
      >
        {kind === "image" ? (
          <Image
            width={200}
            src={
              msg.pictureElem?.snapshotPicture?.url ||
              msg.pictureElem?.sourcePicture?.url
            }
            preview={{ src: msg.pictureElem?.sourcePicture?.url }}
          />
        ) : kind === "file" ? (
          <a
            className={styles.fileCard}
            href={msg.fileElem?.sourceUrl || undefined}
            target="_blank"
            rel="noreferrer"
            download={msg.fileElem?.fileName}
          >
            <FileText size={20} />
            <span className={styles.fileName}>{msg.fileElem?.fileName}</span>
            <Text type="secondary">
              {formatBytes(msg.fileElem?.fileSize ?? 0)}
            </Text>
          </a>
        ) : kind === "text" ? (
          <AnswerText id={msg.clientMsgID}>
            {mentionSegments(
              messageText(msg),
              msg.atTextElem?.atUsersInfo,
              everyone,
            ).map((s, i) =>
              s.mention ? (
                <span key={i} className={styles.mention}>
                  {s.text}
                </span>
              ) : (
                <span key={i}>
                  {onViewConversation ? (
                    <TranscriptLinks
                      text={s.text}
                      label={t("messages.viewConversation")}
                      onClick={onViewConversation}
                    />
                  ) : (
                    s.text
                  )}
                </span>
              ),
            )}
          </AnswerText>
        ) : (
          <Text type="secondary">{t("messages.unsupported")}</Text>
        )}
        {markdownGroup &&
          kind === "file" &&
          msg.fileElem?.sourceUrl &&
          /\.(md|markdown)$/i.test(msg.fileElem.fileName || "") && (
            <MarkdownActions
              group={markdownGroup}
              onSelect={onDocument}
              source={{
                kind: "upload",
                id: msg.clientMsgID,
                title: msg.fileElem.fileName,
                url: msg.fileElem.sourceUrl,
                bytes: msg.fileElem.fileSize,
              }}
            />
          )}
        {markdownGroup &&
          botKind(msg.sendID || "") &&
          kind === "text" &&
          (document ? (
            <MarkdownActions
              group={markdownGroup}
              source={{ kind: "document", id: document, proposal }}
              onSelect={onDocument}
            />
          ) : (
            <MarkdownActions
              group={markdownGroup}
              source={{
                kind: "message",
                id: msg.clientMsgID,
                title: (
                  messageText(msg).split("\n")[0].trim() ||
                  t("markdown.current")
                ).slice(0, 100),
                text: messageText(msg),
              }}
              onSelect={onDocument}
            />
          ))}
        {onOpenArtifact &&
          files?.map((file) => (
            <Fragment key={file.id}>
              {!(markdownGroup && /\.(md|markdown)$/i.test(file.name)) && (
                <Button
                  key={file.id}
                  type="text"
                  className={styles.fileCard}
                  icon={<FileText size={16} />}
                  title={t("common.preview")}
                  onClick={() => onOpenArtifact(file)}
                >
                  <span className={styles.fileName}>{file.name}</span>
                </Button>
              )}
              {markdownGroup && /\.(md|markdown)$/i.test(file.name) && (
                <MarkdownActions
                  group={markdownGroup}
                  source={{ kind: "file", id: file.id, title: file.name }}
                  onSelect={onDocument}
                />
              )}
            </Fragment>
          ))}
      </div>
    </div>
  );
}

/** `text` with every occurrence of `label` rendered as a link. */
function TranscriptLinks({
  text,
  label,
  onClick,
}: {
  text: string;
  label: string;
  onClick: () => void;
}) {
  const parts = text.split(label);
  return (
    <>
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && (
            <a
              role="button"
              className={styles.inlineLink}
              onClick={(e) => {
                e.preventDefault();
                onClick();
              }}
            >
              {label}
            </a>
          )}
          {part}
        </Fragment>
      ))}
    </>
  );
}

function ParticipantIdentity({
  id,
  name,
  faceURL,
  showID,
  compact,
}: Participant & { compact?: boolean }) {
  const kind = botKind(id);
  const iconSize = compact ? 12 : 16;
  const icon =
    kind === "agent" ? (
      <Bot size={iconSize} />
    ) : kind === "codex" ? (
      <TerminalSquare size={iconSize} />
    ) : undefined;

  return (
    <span className={styles.participantIdentity}>
      <Avatar
        aria-hidden="true"
        className={styles.participantAvatar}
        size={compact ? 20 : 30}
        src={kind ? undefined : faceURL}
        icon={icon}
        style={{ backgroundColor: participantColor(id) }}
      >
        {[...name.trim()].slice(0, 2).join("").toUpperCase()}
      </Avatar>
      <span className={styles.participantName}>
        <span>{name}</span>
        {showID && <small>{id}</small>}
      </span>
    </span>
  );
}

function ParticipantTag({ id, mine }: { id: string; mine: boolean }) {
  const { t } = useTranslation();
  if (mine) return <Tag>{t("messages.me")}</Tag>;
  const kind = botKind(id);
  if (kind === "agent")
    return <Tag color="purple">{t("messages.botAgent")}</Tag>;
  if (kind === "codex") return <Tag color="cyan">{t("messages.botCodex")}</Tag>;
  return null;
}

function MemberList({
  members,
  selfID,
  duplicateNames,
}: {
  members: GroupMemberItem[];
  selfID: string;
  duplicateNames: ReadonlySet<string>;
}) {
  const { t } = useTranslation();
  return (
    <ul className={styles.groupMemberList}>
      {members.map((m) => (
        <li key={m.userID}>
          <ParticipantIdentity
            id={m.userID}
            name={m.nickname || m.userID}
            faceURL={m.faceURL}
            showID={duplicateNames.has(m.nickname || m.userID)}
          />
          <ParticipantTag id={m.userID} mine={m.userID === selfID} />
          {m.roleLevel === ROLE_OWNER && (
            <Tag color="gold">{t("messages.groupOwner")}</Tag>
          )}
          {m.roleLevel === ROLE_ADMIN && (
            <Tag color="blue">{t("messages.groupAdmin")}</Tag>
          )}
        </li>
      ))}
    </ul>
  );
}
