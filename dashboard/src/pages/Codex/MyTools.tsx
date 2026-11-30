import { useId, useState } from "react";
import { Alert, Button, Empty, List, Segmented, Spin, Typography } from "antd";
import { useTranslation } from "react-i18next";
import type { ToolDevelopment } from "../../api/modules/publishedTools";
import { apiErrorMessage } from "../../utils/apiError";
import styles from "../Messages/index.module.less";

type ToolScope = "developing" | "published";

export default function MyTools({
  tools,
  error,
  onOpen,
}: {
  tools: ToolDevelopment[] | undefined;
  error: Error | undefined;
  onOpen: (tool: ToolDevelopment) => void;
}) {
  const { t } = useTranslation();
  const scopeGroupName = useId();
  const [scope, setScope] = useState<ToolScope>("developing");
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
                <div style={{ minWidth: 0, width: "100%" }}>
                  <Button
                    type="link"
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
                </div>
              </List.Item>
            )}
          />
        )}
      </div>
    </>
  );
}
