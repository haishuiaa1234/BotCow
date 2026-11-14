import { Collapse, Tag, Typography } from "antd";
import { useTranslation } from "react-i18next";
import Markdown from "../../components/Markdown/LazyMarkdown";
import styles from "./index.module.less";

/** One app-server ThreadItem (shape varies by `type`). */
export type CodexItem = Record<string, unknown> & { id: string; type: string };

const { Text } = Typography;

/** Render loosely-typed app-server fields as text. */
export function str(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(str).join(" ");
  if (value == null) return "";
  return JSON.stringify(value);
}

export function userMessageText(item: CodexItem): string {
  const content = item.content;
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        part && typeof part === "object" && "text" in part
          ? str((part as { text: unknown }).text)
          : "",
      )
      .filter(Boolean)
      .join("\n");
  }
  return str(item.text ?? content);
}

function reasoningText(item: CodexItem): string {
  const parts = [item.summary, item.summaryText].map(str).filter(Boolean);
  return parts.join("\n");
}

function statusTag(status: unknown) {
  const s = str(status);
  if (!s) return null;
  const color =
    s === "completed"
      ? "green"
      : s === "failed" || s === "declined"
      ? "red"
      : s === "inProgress"
      ? "blue"
      : "default";
  return <Tag color={color}>{s}</Tag>;
}

export default function ThreadItemView({ item }: { item: CodexItem }) {
  const { t } = useTranslation();
  switch (item.type) {
    case "userMessage":
      return (
        <div className={styles.userBubble}>
          <Text className={styles.userText}>{userMessageText(item)}</Text>
        </div>
      );
    case "agentMessage":
      return (
        <div className={styles.agentBlock}>
          <Markdown content={str(item.text)} />
        </div>
      );
    case "plan":
      return (
        <div className={styles.agentBlock}>
          <Text type="secondary">{t("codexHub.item.plan")}</Text>
          <Markdown content={str(item.text)} />
        </div>
      );
    case "reasoning": {
      const text = reasoningText(item);
      if (!text) return null;
      return (
        <Collapse
          size="small"
          ghost
          items={[
            {
              key: "r",
              label: (
                <Text type="secondary">{t("codexHub.item.reasoning")}</Text>
              ),
              children: <Markdown content={text} />,
            },
          ]}
        />
      );
    }
    case "commandExecution": {
      const output = str(item.aggregatedOutput);
      return (
        <div className={styles.toolBlock}>
          <div className={styles.toolHead}>
            <code className={styles.command}>$ {str(item.command)}</code>
            {statusTag(item.status)}
            {item.exitCode != null && (
              <Text type="secondary">exit {str(item.exitCode)}</Text>
            )}
          </div>
          {output && <pre className={styles.output}>{output}</pre>}
        </div>
      );
    }
    case "fileChange": {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      return (
        <div className={styles.toolBlock}>
          <div className={styles.toolHead}>
            <Text strong>{t("codexHub.item.fileChange")}</Text>
            {statusTag(item.status)}
          </div>
          {changes.map((raw, idx) => {
            const change = (raw ?? {}) as Record<string, unknown>;
            const kind =
              change.kind && typeof change.kind === "object"
                ? str((change.kind as { type?: unknown }).type)
                : str(change.kind);
            return (
              <div key={`${str(change.path)}-${idx}`}>
                <div>
                  <Tag>{kind}</Tag>
                  <code>{str(change.path)}</code>
                </div>
                {change.diff ? (
                  <pre className={styles.output}>{str(change.diff)}</pre>
                ) : null}
              </div>
            );
          })}
        </div>
      );
    }
    case "mcpToolCall":
      return (
        <div className={styles.toolBlock}>
          <div className={styles.toolHead}>
            <Text strong>
              {t("codexHub.item.tool")} {str(item.server)}.{str(item.tool)}
            </Text>
            {statusTag(item.status)}
          </div>
        </div>
      );
    case "imageView":
      return (
        <div className={styles.toolBlock}>
          <Text type="secondary">
            {t("codexHub.item.imageView")}: <code>{str(item.path)}</code>
          </Text>
        </div>
      );
    case "webSearch":
      return (
        <div className={styles.toolBlock}>
          <Text type="secondary">
            {t("codexHub.item.webSearch")}: {str(item.query)}
          </Text>
        </div>
      );
    default:
      return (
        <Collapse
          size="small"
          ghost
          items={[
            {
              key: "x",
              label: <Text type="secondary">{item.type}</Text>,
              children: (
                <pre className={styles.output}>
                  {JSON.stringify(item, null, 2)}
                </pre>
              ),
            },
          ]}
        />
      );
  }
}
