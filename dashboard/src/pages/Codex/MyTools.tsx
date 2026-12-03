import { useEffect, useId, useState } from "react";
import { Alert, Button, Empty, List, Segmented, Spin, Typography } from "antd";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { ToolDevelopment } from "../../api/modules/publishedTools";
import { apiErrorMessage } from "../../utils/apiError";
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
          options={(["developing", "published"] as const).map((value) => ({
            label: t("toolDevelopment." + value),
            value,
          }))}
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
            renderItem={(tool) => (
              <List.Item key={tool.development_id}>
                <div
                  className={styles.myToolCard}
                  data-selected={tool.development_id === selectedId}
                >
                  <Button
                    type="link"
                    aria-pressed={tool.development_id === selectedId}
                    onClick={() => onOpen(tool)}
                    style={{ paddingInline: 0, maxWidth: "100%" }}
                  >
                    <Typography.Text ellipsis title={tool.name}>
                      {tool.name}
                    </Typography.Text>
                  </Button>
                  <Typography.Text
                    type="secondary"
                    ellipsis
                    title={tool.cwd}
                    style={{ display: "block" }}
                  >
                    {tool.cwd}
                  </Typography.Text>
                  {tool.tool_id ? (
                    <div className={styles.myToolActions}>
                      <Link
                        to={`/tool-center/${encodeURIComponent(tool.tool_id)}`}
                      >
                        {t("toolCenter.publishedLink")}
                      </Link>
                    </div>
                  ) : onAction ? (
                    <div className={styles.myToolActions}>
                      <Button
                        size="small"
                        disabled={tool.development_id === busyId}
                        onClick={() => onAction("test", tool)}
                      >
                        {t("toolDevelopment.test")}
                      </Button>
                      <Button
                        size="small"
                        type="primary"
                        disabled={tool.development_id === busyId}
                        onClick={() => onAction("publish", tool)}
                      >
                        {t("codexHub.actions.publish")}
                      </Button>
                    </div>
                  ) : null}
                </div>
              </List.Item>
            )}
          />
        )}
      </div>
    </>
  );
}
