import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import cx from "classnames";
import Markdown from "../../components/Markdown/LazyMarkdown";
import { TURN_ID, str, type CodexItem } from "./ThreadItemView";
import ThreadItemView from "./ThreadItemView";
import type { CodexNodeSession } from "../../api/modules/codexHub";
import styles from "./index.module.less";

const PROCESS_ITEM_TYPES = new Set([
  "reasoning",
  "commandExecution",
  "fileChange",
  "mcpToolCall",
  "imageView",
  "webSearch",
]);

/** Items that belong in the single per-turn thinking/tool process fold. */
export function isCodexProcessItem(item: CodexItem): boolean {
  return PROCESS_ITEM_TYPES.has(item.type);
}

function reasoningText(item: CodexItem): string {
  return [item.summary, item.summaryText].map(str).filter(Boolean).join("\n");
}

function processItemsWithContent(items: CodexItem[]): CodexItem[] {
  return items.filter(
    (item) => item.type !== "reasoning" || reasoningText(item).trim(),
  );
}

interface CodexProcessSummaryProps {
  items: CodexItem[];
  session?: CodexNodeSession | null;
  threadId?: string | null;
  onOpenFile?: (href: string) => void;
  onDownloadFile?: (href: string) => void;
  isStreaming?: boolean;
}

/** Codex equivalent of the local Chat process summary: one fold per turn. */
function CodexProcessSummary({
  items,
  session,
  threadId,
  onOpenFile,
  onDownloadFile,
  isStreaming = false,
}: CodexProcessSummaryProps) {
  const { t } = useTranslation();
  const contentItems = useMemo(() => processItemsWithContent(items), [items]);
  const thinkingCount = contentItems.filter(
    (item) => item.type === "reasoning",
  ).length;
  const toolCount = contentItems.length - thinkingCount;
  const [expanded, setExpanded] = useState(false);
  const userToggledRef = useRef(false);
  const prevStreaming = useRef(isStreaming);

  useEffect(() => {
    if (prevStreaming.current === isStreaming) return;
    const wasStreaming = prevStreaming.current;
    prevStreaming.current = isStreaming;
    if ((isStreaming || wasStreaming) && !userToggledRef.current) {
      setExpanded(false);
    }
  }, [isStreaming]);

  if (contentItems.length === 0) return null;

  const liveHint = isStreaming
    ? contentItems.some(
        (item) =>
          item.type === "commandExecution" && item.status === "inProgress",
      )
      ? t("chat.processRunningTools", { defaultValue: "正在调用工具" })
      : contentItems.some((item) => item.type === "reasoning")
      ? t("chat.processThinkingLive", { defaultValue: "深度思考中" })
      : t("chat.processOrganizing", { defaultValue: "整理结果中" })
    : null;
  const summaryText =
    toolCount > 0 && thinkingCount > 0
      ? t("chat.processSummary", {
          tools: toolCount,
          thinking: thinkingCount,
          defaultValue: "已调用 {{tools}} 次工具，{{thinking}} 次深度思考",
        })
      : toolCount > 0
      ? t("chat.processSummaryToolsOnly", {
          tools: toolCount,
          defaultValue: "已调用 {{tools}} 次工具",
        })
      : t("chat.processSummaryThinkingOnly", {
          thinking: thinkingCount,
          defaultValue: "{{thinking}} 次深度思考",
        });

  return (
    <div className={styles.processSummary} data-codex-process-summary="">
      <button
        type="button"
        className={cx(
          styles.processSummaryToggle,
          liveHint && styles.processSummaryToggleLive,
        )}
        onClick={() => {
          userToggledRef.current = true;
          setExpanded((value) => !value);
        }}
        aria-expanded={expanded}
        aria-busy={liveHint ? true : undefined}
      >
        <span className={styles.processSummaryText}>
          {liveHint ? (
            <span className={styles.processLiveHint} aria-live="polite">
              <span className={styles.processLiveLabel}>{liveHint}</span>
              <span className={styles.processLiveDots} aria-hidden="true">
                <span className={styles.thinkingDot} />
                <span className={styles.thinkingDot} />
                <span className={styles.thinkingDot} />
              </span>
            </span>
          ) : (
            summaryText
          )}
        </span>
        <ChevronRight
          size={14}
          className={cx(
            styles.processSummaryChevron,
            expanded && styles.processSummaryChevronOpen,
          )}
        />
      </button>
      {expanded && (
        <div className={styles.processSummaryBody}>
          {contentItems.map((item) =>
            item.type === "reasoning" ? (
              <div key={item.id} className={styles.processThinkingItem}>
                <Markdown
                  className={styles.agentMarkdown}
                  content={reasoningText(item)}
                  isStreaming={isStreaming}
                />
              </div>
            ) : (
              <div key={item.id} className={styles.processToolItem}>
                <ThreadItemView
                  item={item}
                  session={session}
                  threadId={threadId}
                  onOpenFile={onOpenFile}
                  onDownloadFile={onDownloadFile}
                />
              </div>
            ),
          )}
        </div>
      )}
    </div>
  );
}

export function codexProcessKey(item: CodexItem): string {
  const turnId = item[TURN_ID];
  return typeof turnId === "string" ? `turn:${turnId}` : "live";
}

/** Only a process group tied to the active turn can show live status. */
export function processIsStreaming(
  processKey: string,
  runningTurn: string | null,
): boolean {
  return Boolean(runningTurn) && processKey === `turn:${runningTurn}`;
}

export default memo(CodexProcessSummary);
