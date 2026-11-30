import { Alert, Button, Empty, List, Spin, Typography } from "antd";
import { useTranslation } from "react-i18next";
import type { ToolDevelopment } from "../../api/modules/publishedTools";
import { apiErrorMessage } from "../../utils/apiError";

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
  if (error)
    return (
      <Alert
        type="error"
        message={apiErrorMessage(error, t("toolDevelopment.failed"), t)}
      />
    );
  if (!tools) return <Spin size="small" />;
  return (
    <>
      {[false, true].map((published) => (
        <List
          key={published ? "published" : "developing"}
          size="small"
          header={t(
            published
              ? "toolDevelopment.published"
              : "toolDevelopment.developing",
          )}
          dataSource={tools.filter((tool) => !!tool.tool_id === published)}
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
      ))}
    </>
  );
}
