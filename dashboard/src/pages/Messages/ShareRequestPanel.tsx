import { useEffect, useState } from "react";
import { Alert, Button, Empty, Modal, Radio, Space, Tag } from "antd";
import { useTranslation } from "react-i18next";
import {
  sessionSharingApi,
  type SharePermission,
  type ShareRequest,
} from "../../api/modules/sessionSharing";
import styles from "./index.module.less";

/** Shared-session requests shown beside task progress and messages. */
export default function ShareRequestPanel() {
  const { t } = useTranslation();
  const [items, setItems] = useState<ShareRequest[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ShareRequest | null>(null);
  const [permission, setPermission] = useState<SharePermission>("chat");

  async function refresh() {
    setLoading(true);
    try {
      setItems(await sessionSharingApi.requests("owner"));
      setError(null);
    } catch {
      setError(t("messageCenter.shareRequestsLoadFailed"));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function approve() {
    if (!selected) return;
    await sessionSharingApi.approve(selected.request_id, permission);
    setSelected(null);
    await refresh();
  }

  async function reject(requestId: string) {
    await sessionSharingApi.reject(requestId);
    await refresh();
  }

  if (error) return <Alert type="warning" message={error} />;
  if (!loading && items.length === 0) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={t("messageCenter.shareRequestsEmpty")}
      />
    );
  }
  return (
    <div
      className={styles.taskList}
      aria-label={t("messageCenter.shareRequests")}
    >
      {items.map((item) => (
        <div className={styles.taskRow} key={item.request_id}>
          <span className={styles.taskTitle}>
            {item.requester_user_id ?? ""} · {item.subject.label}
          </span>
          <span className={styles.taskStatus}>
            <Tag>
              {item.requested_permission === "chat"
                ? t("chat.sharePermissionChat")
                : t("chat.sharePermissionRead")}
            </Tag>
          </span>
          <Space size="small">
            <Button
              size="small"
              type="primary"
              onClick={() => setSelected(item)}
            >
              {t("messageCenter.shareApprove")}
            </Button>
            <Button size="small" onClick={() => void reject(item.request_id)}>
              {t("messageCenter.shareReject")}
            </Button>
          </Space>
        </div>
      ))}
      <Modal
        open={selected != null}
        title={t("messageCenter.shareApprove")}
        onCancel={() => setSelected(null)}
        onOk={() => void approve()}
      >
        <Radio.Group
          value={permission}
          onChange={(event) => setPermission(event.target.value)}
        >
          <Radio value="read">{t("chat.sharePermissionRead")}</Radio>
          <Radio value="chat">{t("chat.sharePermissionChat")}</Radio>
        </Radio.Group>
      </Modal>
    </div>
  );
}
