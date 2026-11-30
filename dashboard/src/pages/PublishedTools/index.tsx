import { useState } from "react";
import { Alert, Button, Spin } from "antd";
import { Plus } from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { publishedToolsApi } from "../../api/modules/publishedTools";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import PageShell from "../../layouts/PageShell";
import { apiErrorMessage } from "../../utils/apiError";
import { userCan } from "../../utils/permissions";
import PublishToolModal from "./PublishToolModal";
import { useRequest } from "ahooks";
import { PublishedToolCard } from "./ToolCatalogCard";
import ToolDetail from "./ToolDetail";
import LimsQueueExample, { LimsQueueExampleCard } from "./LimsQueueExample";
import styles from "./catalog.module.less";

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
        <div className={styles.grid}>
          <LimsQueueExampleCard />
          {tools.map((tool) => (
            <PublishedToolCard
              key={tool.tool_id}
              tool={tool}
              onRemoved={refresh}
            />
          ))}
        </div>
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
