import { useEffect, useId, useState } from "react";
import {
  Alert,
  Button,
  Empty,
  List,
  Segmented,
  Spin,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { Copy, ExternalLink, Play, Rocket } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { ToolDevelopment } from "../../api/modules/publishedTools";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "@/utils/antdMessage";
import styles from "../Messages/index.module.less";

type ToolScope = "developing" | "published";

export default function MyTools({
  tools,
  error,
  onOpen,
  selectedId,
  onAction,
  busyId,
}: {
  tools: ToolDevelopment[] | undefined;
  error: Error | undefined;
  onOpen: (tool: ToolDevelopment) => void;
  selectedId?: string;
  onAction?: (action: "test" | "publish", tool: ToolDevelopment) => void;
  busyId?: string;
}) {
  const { t } = useTranslation();
  const scopeGroupName = useId();
  const [scope, setScope] = useState<ToolScope>("developing");
  const selected = tools?.find((tool) => tool.development_id === selectedId);
  const selectedScope = selected
    ? selected.tool_id
      ? "published"
      : "developing"
    : undefined;
  useEffect(() => {
    if (selectedScope) setScope(selectedScope);
  }, [selectedId, selectedScope]);

  const developingCount = (tools ?? []).filter((tool) => !tool.tool_id).length;
  const publishedCount = (tools ?? []).filter((tool) => !!tool.tool_id).length;

  async function copyCwd(cwd: string) {
    try {
      await navigator.clipboard.writeText(cwd);
      message.success(t("messageCenter.pathCopied"));
    } catch {
      /* clipboard may be unavailable */
    }
  }

  return (
    <>
      <div className={styles.taskScopes}>
        <Segmented<ToolScope>
          block
          size="small"
          className={styles.panelTabs}
          name={scopeGroupName}
          value={scope}
          onChange={setScope}
          options={(["developing", "published"] as const).map((value) => {
            const count =
              value === "developing" ? developingCount : publishedCount;
            return {
              value,
              label: (
                <span>
                  {t("toolDevelopment." + value)}
                  {tools && count > 0 && (
                    <span className={styles.tabCount} aria-hidden="true">
                      {count}
                    </span>
                  )}
                </span>
              ),
            };
          })}
        />
      </div>
      <div className={styles.taskList}>
        {error ? (
          <Alert
            type="error"
            message={apiErrorMessage(error, t("toolDevelopment.failed"), t)}
          />
        ) : !tools ? (
          <Spin size="small" />
        ) : (
          <List
            size="small"
            split={false}
            dataSource={tools.filter(
              (tool) => !!tool.tool_id === (scope === "published"),
            )}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={t("toolDevelopment.empty")}
                />
              ),
            }}
            renderItem={(tool) => {
              const isPublished = Boolean(tool.tool_id);
              const isBusy = tool.development_id === busyId;
              return (
                <List.Item
                  key={tool.development_id}
                  style={{ paddingBlock: 0 }}
                >
                  <div
                    className={styles.myToolCard}
                    data-selected={tool.development_id === selectedId}
                    data-published={isPublished || undefined}
                    data-busy={isBusy || undefined}
                  >
                    <div className={styles.myToolHead}>
                      <Button
                        type="link"
                        aria-pressed={tool.development_id === selectedId}
                        onClick={() => onOpen(tool)}
                        style={{
                          paddingInline: 0,
                          height: "auto",
                          maxWidth: "100%",
                          fontWeight: 600,
                        }}
                      >
                        <Typography.Text ellipsis title={tool.name}>
                          {tool.name}
                        </Typography.Text>
                      </Button>
                      <Tag
                        color={
                          isBusy ? "blue" : isPublished ? "green" : "orange"
                        }
                        style={{ marginInlineEnd: 0, flexShrink: 0 }}
                      >
                        {isBusy
                          ? t("taskCenter.status.running")
                          : t(
                              isPublished
                                ? "toolDevelopment.published"
                                : "toolDevelopment.developing",
                            )}
                      </Tag>
                    </div>
                    <div className={styles.myToolPathRow}>
                      <span className={styles.myToolPath} title={tool.cwd}>
                        {tool.cwd}
                      </span>
                      <Tooltip title={t("messageCenter.copyPath")}>
                        <button
                          type="button"
                          className={styles.myToolCopyBtn}
                          aria-label={t("messageCenter.copyPath")}
                          onClick={() => void copyCwd(tool.cwd)}
                        >
                          <Copy size={12} />
                        </button>
                      </Tooltip>
                    </div>
                    {tool.tool_id ? (
                      <div className={styles.myToolActions}>
                        <Link
                          to={`/tool-center/${encodeURIComponent(
                            tool.tool_id,
                          )}`}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            fontSize: 12,
                          }}
                        >
                          <ExternalLink size={12} />
                          {t("toolCenter.publishedLink")}
                        </Link>
                      </div>
                    ) : onAction ? (
                      <div className={styles.myToolActions}>
                        <Button
                          size="small"
                          icon={<Play size={12} />}
                          disabled={isBusy}
                          onClick={() => onAction("test", tool)}
                        >
                          {t("toolDevelopment.test")}
                        </Button>
                        <Button
                          size="small"
                          type="primary"
                          icon={<Rocket size={12} />}
                          disabled={isBusy}
                          onClick={() => onAction("publish", tool)}
                        >
                          {t("codexHub.actions.publish")}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                </List.Item>
              );
            }}
          />
        )}
      </div>
    </>
  );
}
