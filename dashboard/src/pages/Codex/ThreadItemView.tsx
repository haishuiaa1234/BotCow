import { memo, useEffect, useState } from "react";
import {
  Button,
  Collapse,
  Divider,
  Image,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { GitFork, Pencil } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  base64ToBytes,
  type CodexNodeSession,
} from "../../api/modules/codexHub";
import AnswerText from "../Messages/AnswerText";
import {
  BotKindBadge,
  BotKindIcon,
  botKindMeta,
  type BotVisualKind,
} from "../../components/BotKindIcon";
import Markdown from "../../components/Markdown/LazyMarkdown";
import { DiffLines, DiffStat } from "./DiffView";
import { fileName, mimeType, splitDiff, splitFileCitations } from "./chatUtils";
import FileCitation from "./FileCitation";
import UserMessageContent from "./UserMessageContent";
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

type ImagePart = { url: string } | { path: string };

/** Images attached to a user message (`image` url or `localImage` path). */
export function userMessageImages(item: CodexItem): ImagePart[] {
  if (!Array.isArray(item.content)) return [];
  const out: ImagePart[] = [];
  for (const raw of item.content) {
    const part = (raw ?? {}) as Record<string, unknown>;
    if (part.type === "image" && typeof part.url === "string") {
      out.push({ url: part.url });
    } else if (part.type === "localImage" && typeof part.path === "string") {
      out.push({ path: part.path });
    }
  }
  return out;
}

/** Text parts of an MCP tool result (`content` is MCP `ContentBlock[]`). */
export function mcpResultText(item: CodexItem): string {
  const result = (item.result ?? null) as {
    content?: unknown[];
    structuredContent?: unknown;
  } | null;
  const error = (item.error ?? null) as { message?: unknown } | null;
  if (error?.message) return str(error.message);
  if (!result) return "";
  const parts = (result.content ?? []).map((c) => {
    const block = (c ?? {}) as Record<string, unknown>;
    if (block.type === "text") return str(block.text);
    return `[${str(block.type) || "content"}]`;
  });
  if (parts.length === 0 && result.structuredContent != null) {
    return JSON.stringify(result.structuredContent, null, 2);
  }
  return parts.join("\n");
}

/** Turn an item belongs to (set by the workbench when loading or streaming). */
export const TURN_ID = "_turnId";

export type UserMessageAction = "fork" | "edit";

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

/** Image stored on the Codex machine, loaded through `fs/readFile`. */
export function RemoteImage({
  session,
  path,
}: {
  session?: CodexNodeSession | null;
  path: string;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!session) return;
    let url: string | null = null;
    let cancelled = false;
    session
      .call<{ dataBase64?: string }>("fs/readFile", { path })
      .then((res) => {
        if (cancelled) return;
        const bytes = new Uint8Array(base64ToBytes(res?.dataBase64 ?? ""));
        url = URL.createObjectURL(new Blob([bytes], { type: mimeType(path) }));
        setSrc(url);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [session, path]);
  if (!src) {
    return (
      <Text type="secondary" className={styles.imagePlaceholder}>
        {failed ? fileName(path) : "…"}
      </Text>
    );
  }
  return <Image src={src} alt={fileName(path)} className={styles.thumb} />;
}

function ThreadItemView({
  item,
  session,
  onOpenFile,
  onDownloadFile,
  onUserAction,
  threadId,
  botKind,
  botName,
}: {
  item: CodexItem;
  session?: CodexNodeSession | null;
  /** Thread shown: lets teammates download files the answer cites. */
  threadId?: string | null;
  /** Open a file link / path from this item in the preview drawer. */
  onOpenFile?: (href: string) => void;
  onDownloadFile?: (href: string) => void;
  /** Fork from / edit and resend a user message (needs its turn id). */
  onUserAction?: (action: UserMessageAction, item: CodexItem) => void;
  botKind?: BotVisualKind;
  botName?: string;
}) {
  const { t } = useTranslation();
  switch (item.type) {
    case "userMessage": {
      const text = userMessageText(item);
      const images = userMessageImages(item);
      return (
        <div className={styles.userBubble}>
          <span className={styles.nativeContext}>
            {t("codexHub.experts.nativeContext")}
          </span>
          {images.length > 0 && (
            <Image.PreviewGroup>
              <div className={styles.thumbRow}>
                {images.map((img, idx) =>
                  "url" in img ? (
                    <Image
                      key={idx}
                      src={img.url}
                      alt=""
                      className={styles.thumb}
                    />
                  ) : (
                    <RemoteImage key={idx} session={session} path={img.path} />
                  ),
                )}
              </div>
            </Image.PreviewGroup>
          )}
          {text && <UserMessageContent text={text} onOpenFile={onOpenFile} />}
          {onUserAction && typeof item[TURN_ID] === "string" && (
            <div className={styles.userActions}>
              <Tooltip title={t("codexHub.message.edit")}>
                <Button
                  size="small"
                  type="text"
                  aria-label={t("codexHub.message.edit")}
                  icon={<Pencil size={12} />}
                  onClick={() => onUserAction("edit", item)}
                />
              </Tooltip>
              <Tooltip title={t("codexHub.message.fork")}>
                <Button
                  size="small"
                  type="text"
                  aria-label={t("codexHub.message.fork")}
                  icon={<GitFork size={12} />}
                  onClick={() => onUserAction("fork", item)}
                />
              </Tooltip>
            </div>
          )}
        </div>
      );
    }
    case "agentMessage": {
      const runnerLabel = botKind ? t(botKindMeta(botKind).labelKey) : null;
      return (
        <div className={styles.agentBlock}>
          {botKind && runnerLabel && (
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                marginBottom: 6,
              }}
            >
              <BotKindIcon
                kind={botKind}
                size={14}
                framed
                alt={runnerLabel}
              />
              {botName && (
                <span style={{ fontSize: 12, fontWeight: 500 }}>{botName}</span>
              )}
              <BotKindBadge kind={botKind} label={runnerLabel} compact />
            </div>
          )}
          <span className={styles.nativeContext}>
            {t("codexHub.experts.nativeContext")}
          </span>
          <AnswerText id={item.id}>
            {splitFileCitations(str(item.text)).map((part, idx) =>
              part.kind === "file" ? (
                <FileCitation
                  key={idx}
                  path={part.path}
                  session={session}
                  threadId={threadId}
                  onOpenFile={onOpenFile}
                />
              ) : (
                <Markdown
                  key={idx}
                  className={styles.agentMarkdown}
                  content={part.text}
                  onLocalLinkClick={onOpenFile}
                  onLocalLinkDownload={onDownloadFile}
                />
              ),
            )}
          </AnswerText>
        </div>
      );
    }
    case "plan":
      return (
        <div className={`${styles.agentBlock} ${styles.planBlock}`}>
          <Text type="secondary" className={styles.itemLabel}>
            {t("codexHub.item.plan")}
          </Text>
          <Markdown
            className={styles.agentMarkdown}
            content={str(item.text)}
            onLocalLinkClick={onOpenFile}
            onLocalLinkDownload={onDownloadFile}
          />
        </div>
      );
    case "reasoning": {
      const text = reasoningText(item);
      if (!text) return null;
      return (
        <Collapse
          size="small"
          ghost
          className={styles.reasoningBlock}
          items={[
            {
              key: "r",
              label: (
                <Text type="secondary">{t("codexHub.item.reasoning")}</Text>
              ),
              children: (
                <Markdown className={styles.agentMarkdown} content={text} />
              ),
            },
          ]}
        />
      );
    }
    case "commandExecution": {
      const output = str(item.aggregatedOutput);
      return (
        <div className={`${styles.toolBlock} ${styles.commandBlock}`}>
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
        <div className={`${styles.toolBlock} ${styles.fileChangeBlock}`}>
          <div className={styles.toolHead}>
            <Text strong>{t("codexHub.item.fileChange")}</Text>
            {statusTag(item.status)}
          </div>
          <Collapse
            size="small"
            ghost
            items={changes.map((raw, idx) => {
              const change = (raw ?? {}) as Record<string, unknown>;
              const kind =
                change.kind && typeof change.kind === "object"
                  ? str((change.kind as { type?: unknown }).type)
                  : str(change.kind);
              const path = str(change.path);
              const lines = splitDiff(str(change.diff)).flatMap((f) => f.lines);
              const added = lines.filter((l) => l.startsWith("+")).length;
              const removed = lines.filter((l) => l.startsWith("-")).length;
              return {
                key: `${path}-${idx}`,
                label: (
                  <span className={styles.diffFileHead}>
                    <Tag>{kind}</Tag>
                    {onOpenFile && kind !== "delete" ? (
                      <Typography.Link
                        className={styles.diffPath}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenFile(path);
                        }}
                      >
                        {path}
                      </Typography.Link>
                    ) : (
                      <code className={styles.diffPath}>{path}</code>
                    )}
                    {lines.length > 0 && (
                      <DiffStat added={added} removed={removed} />
                    )}
                  </span>
                ),
                children: lines.length > 0 ? <DiffLines lines={lines} /> : null,
              };
            })}
          />
        </div>
      );
    }
    case "mcpToolCall": {
      const args =
        item.arguments == null ? "" : JSON.stringify(item.arguments, null, 2);
      const output = mcpResultText(item);
      return (
        <div className={`${styles.toolBlock} ${styles.mcpBlock}`}>
          <Collapse
            size="small"
            ghost
            items={[
              {
                key: "mcp",
                label: (
                  <span className={styles.toolHead}>
                    <Text strong>
                      {t("codexHub.item.tool")} {str(item.server)}.
                      {str(item.tool)}
                    </Text>
                    {statusTag(item.status)}
                  </span>
                ),
                children: (
                  <>
                    {args && args !== "{}" && (
                      <>
                        <Text type="secondary">
                          {t("codexHub.item.arguments")}
                        </Text>
                        <pre className={styles.output}>{args}</pre>
                      </>
                    )}
                    {output && (
                      <>
                        <Text type={item.error ? "danger" : "secondary"}>
                          {item.error
                            ? t("codexHub.item.error")
                            : t("codexHub.item.result")}
                        </Text>
                        <pre className={styles.output}>{output}</pre>
                      </>
                    )}
                  </>
                ),
              },
            ]}
          />
        </div>
      );
    }
    case "contextCompaction":
      return (
        <Divider plain className={styles.itemDivider}>
          {t("codexHub.item.compacted")}
        </Divider>
      );
    case "enteredReviewMode":
      return (
        <Divider plain className={styles.itemDivider}>
          {t("codexHub.item.reviewStarted")}
        </Divider>
      );
    case "exitedReviewMode":
      return (
        <div className={`${styles.agentBlock} ${styles.reviewBlock}`}>
          <Text type="secondary" className={styles.itemLabel}>
            {t("codexHub.item.review")}
          </Text>
          <Markdown
            className={styles.agentMarkdown}
            content={str(item.review)}
            onLocalLinkClick={onOpenFile}
            onLocalLinkDownload={onDownloadFile}
          />
        </div>
      );
    case "imageView":
      return (
        <div className={`${styles.toolBlock} ${styles.imageBlock}`}>
          <Text type="secondary">
            {t("codexHub.item.imageView")}:{" "}
            {onOpenFile ? (
              <Typography.Link onClick={() => onOpenFile(str(item.path))}>
                {str(item.path)}
              </Typography.Link>
            ) : (
              <code>{str(item.path)}</code>
            )}
          </Text>
          <div className={styles.thumbRow}>
            <RemoteImage session={session} path={str(item.path)} />
          </div>
        </div>
      );
    case "webSearch":
      return (
        <div className={`${styles.toolBlock} ${styles.webSearchBlock}`}>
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
          className={styles.unknownBlock}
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

export default memo(ThreadItemView);
