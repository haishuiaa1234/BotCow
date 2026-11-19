import { useEffect, useState } from "react";
import { Alert, Button, Empty, List, Spin, Tag } from "antd";
import { Plus } from "lucide-react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  publishedToolsApi,
  type PublishedTool,
} from "../../api/modules/publishedTools";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import PageShell from "../../layouts/PageShell";
import { apiErrorMessage } from "../../utils/apiError";
import { userCan } from "../../utils/permissions";
import PublishToolModal from "./PublishToolModal";
import ToolDetail from "./ToolDetail";

export default function PublishedToolsPage() {
  const { toolId } = useParams();
  return toolId ? <ToolDetail key={toolId} toolId={toolId} /> : <ToolList />;
}

function ToolList() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const user = useCurrentUser();
  const [tools, setTools] = useState<PublishedTool[]>();
  const [error, setError] = useState("");
  const [publishing, setPublishing] = useState(false);

  useEffect(() => {
    let active = true;
    publishedToolsApi
      .list()
      .then((items) => {
        if (active) setTools(items);
      })
      .catch((cause) => {
        if (active) setError(apiErrorMessage(cause, t("toolCenter.failed"), t));
      });
    return () => {
      active = false;
    };
  }, [t]);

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
            {t("toolCenter.publish")}
          </Button>
        )
      }
    >
      {error ? (
        <Alert type="error" showIcon message={error} />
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
                <Tag color={tool.enabled ? "green" : undefined}>
                  {t(
                    tool.enabled ? "toolCenter.enabled" : "toolCenter.disabled",
                  )}
                </Tag>
              }
            >
              <List.Item.Meta
                title={
                  <Link to={`/tool-center/${tool.tool_id}`}>{tool.name}</Link>
                }
                description={
                  tool.description ||
                  t("toolCenter.version", { version: tool.version })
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
