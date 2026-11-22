import { useState } from "react";
import { Alert, Button, Empty, List, Space, Spin } from "antd";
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

export default function PublishedToolsPage() {
  const { toolId } = useParams();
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
          dataSource={tools}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t("toolCenter.empty")}
              />
            ),
          }}
          renderItem={(tool) => (
            <List.Item
              key={tool.tool_id}
              extra={
                tool.can_manage && (
                  <UninstallTool tool={tool} onRemoved={refresh} />
                )
              }
            >
              <List.Item.Meta
                title={
                  <Link to={`/tool-center/${tool.tool_id}`}>{tool.name}</Link>
                }
                description={
                  <Space direction="vertical" size={2}>
                    {tool.description ||
                      t("toolCenter.version", { version: tool.version })}
                    <ToolInfo tool={tool} />
                  </Space>
                }
              />
            </List.Item>
          )}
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
