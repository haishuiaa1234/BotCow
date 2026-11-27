import { Button, Empty, Spin } from "antd";
import { useRequest } from "ahooks";
import type { MessageItem } from "@openim/wasm-client-sdk";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { imApi } from "../../api/modules/im";
import { sessionSharingApi } from "../../api/modules/sessionSharing";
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
export default function MessageCenter({
  mentions,
  selectedMessageId,
  onSelectMessage,
  onOpenThread,
}: {
  mentions: Mentions;
  selectedMessageId?: string | null;
  onSelectMessage?: (id: string) => void;
  onOpenThread?: (
    nodeId: string,
    threadId: string,
    focusMessageId?: string,
  ) => void;
}) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const { phase } = useImSnapshot();
  const navigate = useNavigate();
  const everyone = t("messages.everyone");
  const { data: shared } = useRequest(() => sessionSharingApi.incoming(), {
    pollingInterval: 5000,
    pollingWhenHidden: false,
  });
  async function openConversation(msg: MessageItem, focusMessageId: string) {
    mentions.markRead([msg.clientMsgID]);
    onSelectMessage?.(msg.clientMsgID);
    const group = msg.sessionType === SESSION_GROUP;
    try {
      if (group && msg.groupID) {
        const discussion = await imApi.discussionByGroup(msg.groupID);
        if (
          discussion?.kind === "codex_collaboration" &&
          discussion.node_id &&
          discussion.thread_id
        ) {
          const sharing = await sessionSharingApi
            .state("codex", discussion.thread_id, discussion.node_id)
            .catch(() => null);
          if (sharing?.permission)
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
          else discussionDock.close();
          if (onOpenThread) {
            onOpenThread(
              discussion.node_id,
              discussion.thread_id,
              focusMessageId,
            );
            return;
          }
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
  if (phase === "error" && !shared?.length) {
    return <Empty description={t("messageCenter.unavailable")} />;
  }
  if (!mentions.ready && !shared?.length) return <Spin size="small" />;
  return (
    <>
      {shared?.map((item) => {
        const selectedId = `shared:${item.node_id}:${item.session_id}`;
        return (
          <button
            type="button"
            key={JSON.stringify([item.node_id, item.session_id])}
            className={`${styles.mentionRow} ${
              selectedMessageId === selectedId ? styles.taskRowSelected : ""
            }`}
            title={item.question ?? undefined}
            onClick={() => {
              onSelectMessage?.(selectedId);
              discussionDock.close();
              if (onOpenThread) {
                onOpenThread(item.node_id, item.session_id);
                return;
              }
              navigate(codexChatPath(item.node_id, item.session_id));
            }}
          >
            <span className={styles.mentionHead}>
              <strong className={styles.taskTitle}>{item.node_name}</strong>
              <time className={styles.taskStatus}>
                {formatServerDateTime(item.updated_at, timeZone)}
              </time>
            </span>
            {item.question && (
              <span className={styles.mentionText}>{item.question}</span>
            )}
            <span className={styles.mentionText}>
              {t(
                item.revoked
                  ? "sessionSharing.revoked"
                  : "sessionSharing.active",
              )}
            </span>
          </button>
        );
      })}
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
      {mentions.items.length === 0 && !shared?.length ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t("messageCenter.empty")}
        />
      ) : (
        mentions.items.map((msg) => {
          const unread = mentions.isUnread(msg);
          const sender = msg.senderNickname || msg.sendID || "";
          const text = displayText(msg, everyone);
          const quote =
            msg.atTextElem?.quoteMessage ?? msg.quoteElem?.quoteMessage;
          const quotedText = quote ? displayText(quote, everyone) : "";
          return (
            <button
              key={msg.clientMsgID}
              type="button"
              className={`${styles.mentionRow} ${
                selectedMessageId === msg.clientMsgID
                  ? styles.taskRowSelected
                  : ""
              }`}
              data-unread={unread || undefined}
              onClick={() =>
                void openConversation(
                  msg,
                  quote?.clientMsgID ?? msg.clientMsgID,
                )
              }
              title={quotedText ? `${text}\n${quotedText}` : text}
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
              {quotedText && (
                <span className={styles.mentionText}>{quotedText}</span>
              )}
            </button>
          );
        })
      )}
    </>
  );
}
