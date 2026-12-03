import { useState } from "react";
import { Alert, Button, Empty, Popconfirm, Spin, Tag } from "antd";
import { useRequest } from "ahooks";
import { Check, ExternalLink, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import {
  sessionSharingApi,
  type ShareRequest,
} from "../../api/modules/sessionSharing";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "@/utils/antdMessage";
import { codexChatPath } from "../Codex/codexChat";
import { discussionDock } from "./dockStore";
import styles from "./index.module.less";

export default function ShareRequestPanel({
  onChanged,
}: {
  onChanged?: () => void;
}) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const navigate = useNavigate();
  const [busyId, setBusyId] = useState<string | null>(null);
  const { data, loading, error, refresh } = useRequest(
    () => sessionSharingApi.requests(),
    {
      pollingInterval: 5000,
      pollingWhenHidden: false,
    },
  );
  const requests = (data ?? []).filter(
    (r) => r.resource_id && r.session_kind !== "agent",
  );

  async function handleApprove(req: ShareRequest) {
    if (busyId) return;
    setBusyId(req.request_id);
    try {
      await sessionSharingApi.approve(
        req.request_id,
        req.requested_permission ?? "read",
      );
      message.success(t("sessionSharing.approved"));
      refresh();
      onChanged?.();
    } catch (err) {
      message.error(apiErrorMessage(err, t("sessionSharing.failed"), t));
    } finally {
      setBusyId(null);
    }
  }

  async function handleReject(req: ShareRequest) {
    if (busyId) return;
    setBusyId(req.request_id);
    try {
      await sessionSharingApi.reject(req.request_id);
      message.success(t("sessionSharing.rejected"));
      refresh();
      onChanged?.();
    } catch (err) {
      message.error(apiErrorMessage(err, t("sessionSharing.failed"), t));
    } finally {
      setBusyId(null);
    }
  }

  function openSession(req: ShareRequest) {
    discussionDock.close();
    navigate(codexChatPath(req.resource_id!, req.session_id, req.request_id));
  }

  if (error)
    return <Alert type="warning" message={t("sessionSharing.failed")} />;
  if (loading && !data) return <Spin size="small" />;
  if (requests.length === 0)
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={t("sessionSharing.noRequests")}
      />
    );
  return (
    <div className={styles.taskList} aria-label={t("sessionSharing.requests")}>
      {requests.map((r) => {
        const busy = busyId === r.request_id;
        const permLabel = t(
          r.requested_permission === "chat"
            ? "sessionSharing.permChat"
            : "sessionSharing.permRead",
        );
        return (
          <article className={styles.shareRequestCard} key={r.request_id}>
            <div className={styles.shareRequestHead}>
              <button
                type="button"
                className={styles.shareRequestTitleBtn}
                onClick={() => openSession(r)}
              >
                <span className={styles.requirementTitle}>
                  {r.subject.label}
                </span>
              </button>
              <Tag
                color={r.requested_permission === "chat" ? "orange" : "blue"}
              >
                {permLabel}
              </Tag>
            </div>
            <div className={styles.shareRequestMeta}>
              {r.requester?.label && <span>{r.requester.label}</span>}
              {r.created_at != null && (
                <time>{formatServerDateTime(r.created_at, timeZone)}</time>
              )}
            </div>
            {r.reason?.trim() && (
              <p className={styles.shareRequestReason}>{r.reason.trim()}</p>
            )}
            <div className={styles.shareRequestActions}>
              <Button
                size="small"
                type="primary"
                icon={<Check size={13} />}
                loading={busy}
                disabled={Boolean(busyId) && !busy}
                onClick={() => void handleApprove(r)}
              >
                {t("messageCenter.shareApprove")}
              </Button>
              <Popconfirm
                title={t("sessionSharing.confirmReject")}
                okText={t("messageCenter.shareReject")}
                cancelText={t("common.cancel")}
                okButtonProps={{ danger: true, loading: busy }}
                onConfirm={() => handleReject(r)}
              >
                <Button
                  size="small"
                  danger
                  icon={<X size={13} />}
                  disabled={Boolean(busyId)}
                >
                  {t("messageCenter.shareReject")}
                </Button>
              </Popconfirm>
              <Button
                size="small"
                type="text"
                icon={<ExternalLink size={12} />}
                onClick={() => openSession(r)}
              >
                {t("sessionSharing.openSession")}
              </Button>
            </div>
          </article>
        );
      })}
    </div>
  );
}
