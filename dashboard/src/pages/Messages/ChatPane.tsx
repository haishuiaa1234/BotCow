import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Mentions, Spin, Typography } from "antd";
import { SendHorizontal, Users } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  ConversationItem,
  GroupMemberItem,
  MessageItem,
} from "@openim/wasm-client-sdk";
import { imStore } from "../../context/imStore";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { formatMessageTime } from "../../utils/formatMessageTime";
import {
  AT_ALL,
  SESSION_GROUP,
  appendMessages,
  belongsTo,
  encodeMentions,
  mentionSegments,
  messageKind,
  messageText,
} from "../../utils/imMessages";
import { message as toast } from "@/utils/antdMessage";
import styles from "./index.module.less";

const { Text } = Typography;
const PAGE = 30;
/** `MessageViewType.History`; the SDK module itself loads lazily. */
const HISTORY_VIEW = 0;

interface Props {
  conversation: ConversationItem;
  selfID: string;
}

export default function ChatPane({ conversation, selfID }: Props) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const isGroup = conversation.conversationType === SESSION_GROUP;
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [members, setMembers] = useState<GroupMemberItem[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const picked = useRef(new Map<string, string>());
  const mentioning = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const everyone = t("messages.everyone");
  const convId = conversation.conversationID;

  const markRead = useCallback(() => {
    void imStore
      .sdk()
      .markConversationMessageAsRead(convId)
      .catch(() => undefined);
  }, [convId]);

  // History, newest page first.
  useEffect(() => {
    let alive = true;
    setMessages([]);
    setLoading(true);
    setDraft("");
    picked.current.clear();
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
        setMessages(data.messageList);
        setHasMore(!data.isEnd);
      })
      .catch(() => alive && toast.error(t("messages.loadFailed")))
      .finally(() => alive && setLoading(false));
    markRead();
    return () => {
      alive = false;
    };
  }, [convId, markRead, t]);

  // Group members feed the @ picker.
  useEffect(() => {
    setMembers([]);
    if (!isGroup) return;
    let alive = true;
    imStore
      .sdk()
      .getGroupMemberList({
        groupID: conversation.groupID,
        filter: 0,
        offset: 0,
        count: 1000,
      })
      .then(({ data }) => alive && setMembers(data))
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

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      const sdk = imStore.sdk();
      const at = encodeMentions(text, picked.current);
      const { data: msg } = at.atUserIDList.length
        ? await sdk.createTextAtMessage({
            text: at.text,
            atUserIDList: at.atUserIDList,
            atUsersInfo: at.atUsersInfo,
          })
        : await sdk.createTextMessage(text);
      stickToBottom.current = true;
      setMessages((prev) => appendMessages(prev, [msg]));
      setDraft("");
      picked.current.clear();
      const { data: sent } = await sdk.sendMessage({
        recvID: isGroup ? "" : conversation.userID,
        groupID: isGroup ? conversation.groupID : "",
        message: msg,
      });
      setMessages((prev) => appendMessages(prev, [sent]));
    } catch (err) {
      const e = err as { errMsg?: string };
      toast.error(e?.errMsg || t("messages.sendFailed"));
    } finally {
      setSending(false);
    }
  };

  const mentionOptions = isGroup
    ? [
        { value: everyone, key: AT_ALL, label: `@${everyone}` },
        ...members
          .filter((m) => m.userID !== selfID)
          .map((m) => ({
            value: m.nickname || m.userID,
            key: m.userID,
            label: m.nickname || m.userID,
          })),
      ]
    : [];

  return (
    <div className={styles.chat}>
      <div className={styles.chatHead}>
        <Text strong ellipsis>
          {conversation.showName}
        </Text>
        {isGroup && members.length > 0 && (
          <Text type="secondary" className={styles.memberCount}>
            <Users size={14} /> {members.length}
          </Text>
        )}
      </div>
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
            {messages.map((m) => (
              <MessageRow
                key={m.clientMsgID}
                msg={m}
                mine={m.sendID === selfID}
                everyone={everyone}
                time={formatMessageTime(m.sendTime || m.createTime, timeZone)}
              />
            ))}
          </>
        )}
      </div>
      <div className={styles.composer}>
        <Mentions
          value={draft}
          autoSize={{ minRows: 2, maxRows: 8 }}
          placeholder={
            isGroup
              ? t("messages.inputPlaceholderGroup")
              : t("messages.inputPlaceholder")
          }
          options={mentionOptions}
          filterOption={(input, option) =>
            String(option?.value ?? "")
              .toLowerCase()
              .includes(input.toLowerCase())
          }
          onSearch={() => {
            mentioning.current = true;
          }}
          onSelect={(option) => {
            mentioning.current = false;
            if (option.key && option.value) {
              picked.current.set(String(option.value), String(option.key));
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
        <Button
          type="primary"
          icon={<SendHorizontal size={16} />}
          loading={sending}
          disabled={!draft.trim()}
          onClick={() => void send()}
          aria-label={t("messages.send")}
        >
          {t("messages.send")}
        </Button>
      </div>
    </div>
  );
}

function MessageRow({
  msg,
  mine,
  everyone,
  time,
}: {
  msg: MessageItem;
  mine: boolean;
  everyone: string;
  time: string;
}) {
  const { t } = useTranslation();
  const kind = messageKind(msg);
  if (kind === "notice") {
    return <div className={styles.notice}>{t("messages.groupNotice")}</div>;
  }
  const atMe = msg.atTextElem?.isAtSelf;
  return (
    <div className={mine ? styles.rowMine : styles.row}>
      <div className={styles.meta}>
        {!mine && <span>{msg.senderNickname || msg.sendID}</span>}
        <span>{time}</span>
      </div>
      <div
        className={`${styles.bubble} ${mine ? styles.bubbleMine : ""} ${
          atMe ? styles.bubbleAtMe : ""
        }`}
      >
        {kind === "text" ? (
          mentionSegments(
            messageText(msg),
            msg.atTextElem?.atUsersInfo,
            everyone,
          ).map((s, i) =>
            s.mention ? (
              <span key={i} className={styles.mention}>
                {s.text}
              </span>
            ) : (
              <span key={i}>{s.text}</span>
            ),
          )
        ) : (
          <Text type="secondary">{t("messages.unsupported")}</Text>
        )}
      </div>
    </div>
  );
}
