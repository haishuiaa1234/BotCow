import { useState } from "react";
import { Button, Empty, Modal, Spin } from "antd";
import type { ConversationItem, MessageItem } from "@openim/wasm-client-sdk";
import { useTranslation } from "react-i18next";
import type { Mentions } from "../../context/ImMentionsContext";
import { imStore, useImSnapshot } from "../../context/imStore";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { message } from "@/utils/antdMessage";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import {
  SESSION_GROUP,
  SESSION_SINGLE,
  displayText,
} from "../../utils/imMessages";
import ChatPane from "./ChatPane";
import styles from "./index.module.less";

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
