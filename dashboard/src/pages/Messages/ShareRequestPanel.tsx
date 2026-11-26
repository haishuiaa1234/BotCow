import { Alert, Empty, Spin } from "antd";
import { useRequest } from "ahooks";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { sessionSharingApi } from "../../api/modules/sessionSharing";
import { codexChatPath } from "../Codex/codexChat";
import { discussionDock } from "./dockStore";
import styles from "./index.module.less";

export default function ShareRequestPanel() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data, loading, error } = useRequest(
    () => sessionSharingApi.requests(),
    {
      pollingInterval: 5000,
      pollingWhenHidden: false,
    },
  );
  const requests = (data ?? []).filter(
    (r) => r.resource_id && r.session_kind !== "agent",
  );
  if (error)
    return <Alert type="warning" message={t("sessionSharing.failed")} />;
  if (loading && !data) return <Spin size="small" />;
  if (requests.length === 0)
    return <Empty description={t("sessionSharing.noRequests")} />;
  return (
    <div className={styles.taskList} aria-label={t("sessionSharing.requests")}>
      {requests.map((r) => (
        <button
          type="button"
          className={styles.taskRow}
          key={r.request_id}
          onClick={() => {
            discussionDock.close();
            navigate(codexChatPath(r.resource_id!, r.session_id, r.request_id));
          }}
        >
          <span className={styles.taskTitle}>{r.subject.label}</span>
          <span className={styles.taskStatus}>{r.requester?.label}</span>
        </button>
      ))}
    </div>
  );
}
