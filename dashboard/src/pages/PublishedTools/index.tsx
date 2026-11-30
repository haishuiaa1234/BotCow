import { useState } from "react";
import { Alert, Button, Card, List, Space, Spin, Typography } from "antd";
import { Plus } from "lucide-react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { publishedToolsApi } from "../../api/modules/publishedTools";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import PageShell from "../../layouts/PageShell";
import { apiErrorMessage } from "../../utils/apiError";
import { userCan } from "../../utils/permissions";
import PublishToolModal from "./PublishToolModal";
import { useRequest } from "ahooks";
import { ToolInfo, UninstallTool } from "./ToolInfo";
import ToolDetail from "./ToolDetail";
import LimsQueueExample, { LimsQueueExampleCard } from "./LimsQueueExample";

export default function PublishedToolsPage({
  example = false,
}: {
  example?: boolean;
}) {
  const { toolId } = useParams();
  if (example) return <LimsQueueExample />;
  return toolId ? <ToolDetail key={toolId} toolId={toolId} /> : <ToolList />;
}

function ToolList() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const user = useCurrentUser();
  const {
    data: tools,
    error,
    refresh,
  } = useRequest(publishedToolsApi.list, {
    pollingInterval: 30000,
    pollingWhenHidden: false,
    refreshOnWindowFocus: true,
  });
  const [publishing, setPublishing] = useState(false);

  return (
    <PageShell
      title={t("nav.toolCenter")}
      actions={
        userCan(user, "tool_publish") && (
          <Button
            type="primary"
            icon={<Plus size={15} />}
            onClick={() => setPublishing(true)}
          >
            {t("toolCenter.add")}
          </Button>
        )
      }
    >
      {error ? (
        <Alert
          type="error"
          showIcon
          message={apiErrorMessage(error, t("toolCenter.failed"), t)}
        />
      ) : !tools ? (
        <Spin />
      ) : (
        <List
          dataSource={[
            { key: "lims-queue-example", tool: null },
            ...tools.map((tool) => ({ key: tool.tool_id, tool })),
          ]}
          grid={{ gutter: 16, xs: 1, sm: 2, xl: 3 }}
          renderItem={({ tool }) =>
            tool ? (
              <List.Item>
                <Card
                  size="small"
                  title={
                    <Link to={`/tool-center/${tool.tool_id}`}>{tool.name}</Link>
                  }
                  extra={
                    tool.can_manage && (
                      <UninstallTool tool={tool} onRemoved={refresh} />
                    )
                  }
                >
                  <Space
                    direction="vertical"
                    size="small"
                    style={{ width: "100%" }}
                  >
                    <Typography.Text>
                      {tool.description ||
                        t("toolCenter.version", { version: tool.version })}
                    </Typography.Text>
                    <ToolInfo tool={tool} />
                  </Space>
                </Card>
              </List.Item>
            ) : (
              <List.Item>
                <LimsQueueExampleCard />
              </List.Item>
            )
          }
        />
      )}
      {publishing && (
        <PublishToolModal
          onClose={() => setPublishing(false)}
          onSaved={(tool) => {
            setPublishing(false);
            navigate(`/tool-center/${tool.tool_id}`);
          }}
        />
      )}
    </PageShell>
  );
}
