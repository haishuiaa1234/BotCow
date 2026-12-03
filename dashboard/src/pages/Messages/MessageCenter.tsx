import { useState } from "react";
import { Button, Empty, Spin, Tag, Tooltip } from "antd";
import { useRequest } from "ahooks";
import type { MessageItem } from "@openim/wasm-client-sdk";
import { Check } from "lucide-react";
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

type MentionFilter = "all" | "unread";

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
  const [filter, setFilter] = useState<MentionFilter>("all");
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

  const sharedList = shared ?? [];
  const visibleMentions =
    filter === "unread"
      ? mentions.items.filter((msg) => mentions.isUnread(msg))
      : mentions.items;
  const showSectionLabels = sharedList.length > 0 && mentions.items.length > 0;

  return (
    <>
      {mentions.items.length > 0 && (
        <div className={styles.mentionActions}>
          <div className={styles.dockFilterChips}>
            <button
              type="button"
              className={styles.dockFilterChip}
              data-active={filter === "all" || undefined}
              onClick={() => setFilter("all")}
            >
              {t("messageCenter.filterAll")}
            </button>
            <button
              type="button"
              className={styles.dockFilterChip}
              data-active={filter === "unread" || undefined}
              onClick={() => setFilter("unread")}
            >
              {t("messageCenter.filterUnread")}
              {mentions.unread > 0 ? ` (${mentions.unread})` : ""}
            </button>
          </div>
          {mentions.unread > 0 && (
            <Button
              size="small"
              type="link"
              onClick={() =>
                mentions.markRead(mentions.items.map((m) => m.clientMsgID))
              }
            >
              {t("messageCenter.markAllRead")}
            </Button>
          )}
        </div>
      )}

      {showSectionLabels && (
        <div className={styles.dockSectionLabel}>
          {t("messageCenter.sectionShared")}
        </div>
      )}
      {sharedList.map((item) => {
        const selectedId = `shared:${item.node_id}:${item.session_id}`;
        return (
          <div
            key={JSON.stringify([item.node_id, item.session_id])}
            className={styles.mentionCardWrap}
            data-shared="true"
            data-revoked={item.revoked || undefined}
          >
            <button
              type="button"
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
                <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                  {t("sessionSharing.sharedBadge")}
                </Tag>
                <strong className={styles.taskTitle}>{item.node_name}</strong>
                <time className={styles.taskStatus}>
                  {formatServerDateTime(item.updated_at, timeZone)}
                </time>
              </span>
              {item.question && (
                <span className={styles.mentionText}>{item.question}</span>
              )}
              <span>
                <Tag
                  color={item.revoked ? "default" : "green"}
                  style={{ marginInlineEnd: 0 }}
                >
                  {t(
                    item.revoked
                      ? "sessionSharing.revoked"
                      : "sessionSharing.active",
                  )}
                </Tag>
              </span>
            </button>
          </div>
        );
      })}

      {showSectionLabels && (
        <div className={styles.dockSectionLabel}>
          {t("messageCenter.sectionMentions")}
        </div>
      )}
      {mentions.items.length === 0 && !sharedList.length ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t("messageCenter.empty")}
        />
      ) : visibleMentions.length === 0 && filter === "unread" ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t("messageCenter.noUnread")}
        />
      ) : (
        visibleMentions.map((msg) => {
          const unread = mentions.isUnread(msg);
          const sender = msg.senderNickname || msg.sendID || "";
          const text = displayText(msg, everyone);
          const quote =
            msg.atTextElem?.quoteMessage ?? msg.quoteElem?.quoteMessage;
          const quotedText = quote ? displayText(quote, everyone) : "";
          return (
            <div
              key={msg.clientMsgID}
              className={styles.mentionCardWrap}
              data-unread={unread || undefined}
            >
              <button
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
                  <span className={styles.mentionQuote}>{quotedText}</span>
                )}
              </button>
              {unread && (
                <Tooltip title={t("messageCenter.markRead")}>
                  <button
                    type="button"
                    className={styles.mentionMarkReadBtn}
                    aria-label={t("messageCenter.markRead")}
                    onClick={() => mentions.markRead([msg.clientMsgID])}
                  >
                    <Check size={13} />
                  </button>
                </Tooltip>
              )}
            </div>
          );
        })
      )}
    </>
  );
}
