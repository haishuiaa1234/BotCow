import { Button, Empty, Spin } from "antd";
import type { MessageItem } from "@openim/wasm-client-sdk";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { imApi } from "../../api/modules/im";
import { useImSnapshot } from "../../context/imStore";
import type { Mentions } from "../../context/ImMentionsContext";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { message } from "@/utils/antdMessage";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { SESSION_GROUP, displayText } from "../../utils/imMessages";
import { codexChatPath } from "../Codex/codexChat";
import { discussionDock } from "./dockStore";
import styles from "./index.module.less";

/** The 消息中心 list: click a mention to open its conversation in the chat page. */
export default function MessageCenter({ mentions }: { mentions: Mentions }) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const { phase } = useImSnapshot();
  const navigate = useNavigate();
  const everyone = t("messages.everyone");
  async function openConversation(msg: MessageItem) {
    mentions.markRead([msg.clientMsgID]);
    const focusMessageId =
      msg.atTextElem?.quoteMessage?.clientMsgID ??
      msg.quoteElem?.quoteMessage?.clientMsgID ??
      msg.clientMsgID;
    const group = msg.sessionType === SESSION_GROUP;
    try {
      if (group && msg.groupID) {
        const discussion = await imApi.discussionByGroup(msg.groupID);
        if (
          discussion?.kind === "codex_collaboration" &&
          discussion.node_id &&
          discussion.thread_id
        ) {
          discussionDock.open({
            focusMessageId,
            discussion,
            target: {
              kind: discussion.kind,
              threadId: discussion.thread_id,
              nodeId: discussion.node_id,
              title: discussion.title,
            },
          });
          navigate(codexChatPath(discussion.node_id, discussion.thread_id));
          return;
        }
        if (
          discussion?.kind === "chat_collaboration" &&
          discussion.agent_id &&
          discussion.thread_id
        ) {
          discussionDock.open({
            focusMessageId,
            discussion,
            target: {
              kind: discussion.kind,
              threadId: discussion.thread_id,
              agentId: discussion.agent_id,
              title: discussion.title,
            },
          });
          navigate(
            `/chat/${encodeURIComponent(
              discussion.agent_id,
            )}/${encodeURIComponent(discussion.thread_id)}`,
          );
          return;
        }
      }
      const kind = group ? "group" : "user";
      const id = (group ? msg.groupID : msg.sendID) ?? "";
      const params = new URLSearchParams({
        im: `${kind}:${id}`,
        im_msg: focusMessageId,
      });
      navigate(`/chat?${params.toString()}`);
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
    </>
  );
}
