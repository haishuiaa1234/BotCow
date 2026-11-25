import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Empty, Modal, Spin } from "antd";
import type { ConversationItem, MessageItem } from "@openim/wasm-client-sdk";
import { useTranslation } from "react-i18next";
import { imStore, useImSnapshot } from "../../context/imStore";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { message } from "@/utils/antdMessage";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import {
  AT_ALL,
  SESSION_GROUP,
  SESSION_SINGLE,
  displayText,
} from "../../utils/imMessages";
import ChatPane from "./ChatPane";
import styles from "./index.module.less";

const AT_TEXT = 106;
const LIMIT = 200;

/** Whether a message @-mentions `selfID` (or everyone) and came from someone else. */
export function mentionsMe(msg: MessageItem, selfID: string): boolean {
  if (msg.contentType !== AT_TEXT || !selfID || msg.sendID === selfID) {
    return false;
  }
  const at = msg.atTextElem;
  return Boolean(
    at &&
      (at.isAtSelf ||
        at.atUserList?.includes(selfID) ||
        at.atUserList?.includes(AT_ALL)),
  );
}

function readKey(selfID: string) {
  return `octop.messageCenter.read.${selfID}`;
}

function loadRead(selfID: string): Set<string> {
  try {
    const raw = localStorage.getItem(readKey(selfID));
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

function saveRead(selfID: string, ids: Set<string>) {
  try {
    // Keep the most recent ids; older mentions fall out of the list anyway.
    localStorage.setItem(
      readKey(selfID),
      JSON.stringify(Array.from(ids).slice(-LIMIT * 2)),
    );
  } catch {
    /* storage unavailable: read marks last for this page view */
  }
}

export interface Mentions {
  ready: boolean;
  items: MessageItem[];
  unread: number;
  isUnread: (msg: MessageItem) => boolean;
  markRead: (ids: string[]) => void;
}

/**
 * Messages in which colleagues @-mentioned the signed-in user, newest first.
 * Read from the OpenIM SDK's local store and refreshed as conversations change.
 */
export function useMentions(): Mentions {
  const im = useImSnapshot();
  const { selfID, phase, conversations } = im;
  const [items, setItems] = useState<MessageItem[] | null>(null);
  const [read, setRead] = useState<Set<string>>(() => loadRead(selfID));
  useEffect(() => setRead(loadRead(selfID)), [selfID]);
  useEffect(() => {
    if (phase !== "ready" || !selfID) return;
    let alive = true;
    const timer = setTimeout(() => {
      imStore
        .sdk()
        .searchLocalMessages({
          conversationID: "",
          keywordList: [],
          messageTypeList: [AT_TEXT],
          searchTimePosition: 0,
          searchTimePeriod: 0,
          pageIndex: 1,
          count: LIMIT,
        })
        .then(({ data }) => {
          if (!alive) return;
          const found = (data.searchResultItems ?? [])
            .flatMap((item) => item.messageList)
            .filter((msg) => mentionsMe(msg, selfID))
            .sort((a, b) => b.sendTime - a.sendTime);
          setItems(found.slice(0, LIMIT));
        })
        .catch(() => alive && setItems((prev) => prev ?? []));
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [phase, selfID, conversations]);
  // New mentions show up before the conversation list catches up.
  useEffect(() => {
    if (!selfID) return;
    return imStore.onMessages((msgs) => {
      const fresh = msgs.filter((msg) => mentionsMe(msg, selfID));
      if (!fresh.length) return;
      setItems((prev) => {
        const seen = new Set((prev ?? []).map((m) => m.clientMsgID));
        return [
          ...fresh.filter((m) => !seen.has(m.clientMsgID)),
          ...(prev ?? []),
        ]
          .sort((a, b) => b.sendTime - a.sendTime)
          .slice(0, LIMIT);
      });
    });
  }, [selfID]);
  const isUnread = useCallback(
    (msg: MessageItem) => !msg.isRead && !read.has(msg.clientMsgID),
    [read],
  );
  const markRead = useCallback(
    (ids: string[]) =>
      setRead((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.add(id));
        saveRead(selfID, next);
        return next;
      }),
    [selfID],
  );
  const list = useMemo(() => items ?? [], [items]);
  return {
    ready: phase === "ready" && items !== null,
    items: list,
    unread: list.filter(isUnread).length,
    isUnread,
    markRead,
  };
}

/** The 消息中心 list: click a mention to open its conversation in a dialog. */
export default function MessageCenter({ mentions }: { mentions: Mentions }) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const { selfID, phase } = useImSnapshot();
  const [open, setOpen] = useState<ConversationItem | null>(null);
  const everyone = t("messages.everyone");
  async function openConversation(msg: MessageItem) {
    mentions.markRead([msg.clientMsgID]);
    const group = msg.sessionType === SESSION_GROUP;
    try {
      const { data } = await imStore.sdk().getOneConversation({
        sourceID: (group ? msg.groupID : msg.sendID) ?? "",
        sessionType: group ? SESSION_GROUP : SESSION_SINGLE,
      });
      imStore.upsertConversation(data);
      setOpen(data);
    } catch {
      message.error(t("messages.loadFailed"));
    }
  }
  if (phase === "error") {
    return <Empty description={t("messageCenter.unavailable")} />;
  }
  if (!mentions.ready) return <Spin size="small" />;
  return (
    <>
      {mentions.unread > 0 && (
        <div className={styles.mentionActions}>
          <Button
            size="small"
            type="link"
            onClick={() =>
              mentions.markRead(mentions.items.map((m) => m.clientMsgID))
            }
          >
            {t("messageCenter.markAllRead")}
          </Button>
        </div>
      )}
      {mentions.items.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t("messageCenter.empty")}
        />
      ) : (
        mentions.items.map((msg) => {
          const unread = mentions.isUnread(msg);
          const sender = msg.senderNickname || msg.sendID || "";
          const text = displayText(msg, everyone);
          return (
            <button
              key={msg.clientMsgID}
              type="button"
              className={styles.mentionRow}
              data-unread={unread || undefined}
              onClick={() => void openConversation(msg)}
              title={`${sender}: ${text}`}
            >
              <span className={styles.mentionHead}>
                {unread && (
                  <span
                    className={styles.unreadDot}
                    aria-label={t("messageCenter.unread")}
                  />
                )}
                <strong className={styles.taskTitle}>{sender}</strong>
                <time className={styles.taskStatus}>
                  {formatServerDateTime(msg.sendTime / 1000, timeZone)}
                </time>
              </span>
              <span className={styles.mentionText}>{text}</span>
            </button>
          );
        })
      )}
      <Modal
        open={open !== null}
        onCancel={() => setOpen(null)}
        footer={null}
        width={760}
        destroyOnClose
        title={open?.showName}
        styles={{ body: { height: "70vh", display: "flex", padding: 0 } }}
      >
        {open && selfID && <ChatPane conversation={open} selfID={selfID} />}
      </Modal>
    </>
  );
}
