import { useState } from "react";
import { Alert, Empty, Pagination, Segmented, Spin } from "antd";
import { useRequest } from "ahooks";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { codexHubApi } from "../../api/modules/codexHub";
import { codexChatPath } from "../Codex/codexChat";
import styles from "./index.module.less";

const PAGE_SIZE = 10;
type Scope = "mySubmitted" | "myAssigned";

export default function RequirementCenter({
  selectedThreadId,
  onOpen,
}: {
  selectedThreadId?: string | null;
  onOpen?: (nodeId: string, threadId: string) => void;
}) {
  const { t } = useTranslation();
  const [scope, setScope] = useState<Scope>("mySubmitted");
  const [page, setPage] = useState(1);
  const { data, loading, error } = useRequest(
    codexHubApi.listSubmittedRequirements,
  );
  const items = data?.items ?? [];
  const offset = (page - 1) * PAGE_SIZE;

  return (
    <>
      <div className={styles.taskScopes}>
        <Segmented<Scope>
          block
          size="small"
          className={styles.panelTabs}
          options={(["mySubmitted", "myAssigned"] as const).map((value) => ({
            label: t(`codexHub.requirement.${value}`),
            value,
          }))}
          value={scope}
          onChange={setScope}
        />
      </div>
      <div className={styles.taskList}>
        {scope === "myAssigned" ? (
          <Alert
            type="info"
            message={t("codexHub.requirement.assignmentsUnavailable")}
            description={
              data?.platform_url && (
                <a href={data.platform_url} target="_blank" rel="noreferrer">
                  {t("codexHub.requirement.openReqFlow")}
                </a>
              )
            }
          />
        ) : loading ? (
          <Spin size="small" />
        ) : error ? (
          <Alert
            type="warning"
            message={t("codexHub.requirement.submissionsUnavailable")}
          />
        ) : items.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t("codexHub.requirement.noSubmissions")}
          />
        ) : (
          <>
            {items.slice(offset, offset + PAGE_SIZE).map((item) => (
              <Link
                key={item.requirement_id}
                to={codexChatPath(item.node_id, item.thread_id)}
                className={`${styles.taskRow} ${
                  selectedThreadId === item.thread_id
                    ? styles.taskRowSelected
                    : ""
                }`}
                title={`${item.number} · ${item.title}`}
                onClick={(event) => {
                  if (!onOpen) return;
                  event.preventDefault();
                  onOpen(item.node_id, item.thread_id);
                }}
              >
                <span className={styles.taskTitle}>{item.title}</span>
                <span className={styles.taskStatus}>
                  {t(`codexHub.requirement.statuses.${item.status}`)}
                </span>
                <span className={styles.taskMeta}>{item.number}</span>
              </Link>
            ))}
            {items.length > PAGE_SIZE && (
              <Pagination
                simple
                size="small"
                current={page}
                pageSize={PAGE_SIZE}
                total={items.length}
                onChange={setPage}
              />
            )}
          </>
        )}
      </div>
    </>
  );
}
