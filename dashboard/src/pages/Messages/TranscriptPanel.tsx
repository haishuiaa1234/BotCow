import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Button, Empty, Spin, Tag, Typography } from "antd";
import { Wrench, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  imApi,
  type ImDiscussion,
  type ImTranscript,
  type TranscriptMessage,
} from "../../api/modules/im";
import LazyMarkdown from "../../components/Markdown/LazyMarkdown";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { apiErrorMessage } from "../../utils/apiError";
import {
  formatMessageTime,
  resolveMessageTimestampMs,
} from "../../utils/formatMessageTime";
import { turnItems, type Turn } from "../Codex/NodeWorkspace";
import ThreadItemView, { type CodexItem } from "../Codex/ThreadItemView";
import styles from "./index.module.less";

const { Text } = Typography;

/** A Codex turn with the start time the app-server reports (epoch seconds). */
type TimedTurn = Turn & { startedAt?: number | null };

interface Props {
  discussion: ImDiscussion;
  onClose: () => void;
}

/**
 * The conversation a discussion is about, read-only for its members, shown
 * as a column to the right of the group chat.
 */
export default function TranscriptPanel({ discussion, onClose }: Props) {
  const { t } = useTranslation();
  const [data, setData] = useState<ImTranscript | null>(null);
  const [messages, setMessages] = useState<TranscriptMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = discussion.discussion_id;

  const load = useCallback(
    async (offset: number) => {
      if (!id) return;
      setLoading(true);
      setError(null);
      try {
        const out = await imApi.transcript(id, offset);
        setData(out);
        setMessages((prev) =>
          offset ? [...out.messages, ...prev] : out.messages,
        );
      } catch (err) {
        setError(apiErrorMessage(err, t("messages.transcriptFailed"), t));
      } finally {
        setLoading(false);
      }
    },
    [id, t],
  );

  useEffect(() => {
    setData(null);
    setMessages([]);
    if (id) void load(0);
  }, [id, load]);

  const timeZone = useServerTimezone();
  const codexTurns = useMemo(
    () =>
      ((data?.snapshot?.turns ?? []) as TimedTurn[])
        .map((turn) => ({
          id: turn.id,
          time: turn.startedAt
            ? formatMessageTime(turn.startedAt * 1000, timeZone)
            : "",
          items: turnItems([turn]) as CodexItem[],
        }))
        .filter((turn) => turn.items.length > 0),
    [data, timeZone],
  );

  return (
    <aside
      className={styles.transcriptPanel}
      aria-label={t("messages.transcriptTitle")}
    >
      <div className={styles.chatHead}>
        <Text strong ellipsis>
          {t("messages.transcriptTitle")}
          <Text type="secondary"> · {discussion.title}</Text>
        </Text>
        <Button
          size="small"
          type="text"
          icon={<X size={16} />}
          className={styles.headAction}
          onClick={onClose}
          aria-label={t("messages.closeTranscript")}
        />
      </div>
      <div className={styles.transcriptBody}>
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={t("messages.transcriptReadOnly")}
        />
        {error ? (
          <Alert type="warning" showIcon message={error} />
        ) : !data ? (
          <Spin className={styles.centered} />
        ) : data.loading ? (
          <Alert
            type="info"
            message={t("messages.transcriptPreparing")}
            action={
              <Button size="small" onClick={() => void load(0)}>
                {t("messages.retry")}
              </Button>
            }
          />
        ) : data.kind === "codex" ? (
          codexTurns.length ? (
            codexTurns.map((turn, i) => (
              <Fragment key={turn.id || i}>
                {turn.time && (
                  <div className={styles.transcriptTime}>{turn.time}</div>
                )}
                {turn.items.map((item, j) => (
                  <ThreadItemView key={item.id || j} item={item} />
                ))}
              </Fragment>
            ))
          ) : (
            <Empty description={t("messages.transcriptEmpty")} />
          )
        ) : (
          <div className={styles.transcript}>
            {data.has_more && (
              <Button
                type="link"
                size="small"
                loading={loading}
                className={styles.loadMore}
                onClick={() => void load(messages.length)}
              >
                {t("messages.loadMore")}
              </Button>
            )}
            {messages.length === 0 && (
              <Empty description={t("messages.transcriptEmpty")} />
            )}
            {messages.map((m, i) => (
              <TranscriptRow key={i} msg={m} timeZone={timeZone} />
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}

function TranscriptRow({
  msg,
  timeZone,
}: {
  msg: TranscriptMessage;
  timeZone?: string;
}) {
  const { t } = useTranslation();
  if (msg.role !== "user" && msg.role !== "assistant") return null;
  const blocks =
    typeof msg.content === "string"
      ? [{ type: "text", text: msg.content }]
      : msg.content;
  const text = blocks
    .filter((b) => b.type === "text" && b.text)
    .map((b) => b.text)
    .join("\n\n");
  const tools = blocks.filter((b) => b.type === "tool_use" && b.name);
  if (!text && !tools.length) return null;
  const user = msg.role === "user";
  return (
    <div className={user ? styles.rowMine : styles.row}>
      <div className={styles.meta}>
        <span>
          {user ? t("messages.transcriptUser") : t("messages.transcriptAi")}
        </span>
        <span>
          {formatMessageTime(
            resolveMessageTimestampMs(msg.timestamp),
            timeZone,
          )}
        </span>
      </div>
      {tools.length > 0 && (
        <div>
          {tools.map((b, i) => (
            <Tag key={i} icon={<Wrench size={10} />}>
              {b.name}
            </Tag>
          ))}
        </div>
      )}
      {text && (
        <div className={`${styles.bubble} ${user ? styles.bubbleMine : ""}`}>
          {user ? text : <LazyMarkdown content={text} />}
        </div>
      )}
    </div>
  );
}
