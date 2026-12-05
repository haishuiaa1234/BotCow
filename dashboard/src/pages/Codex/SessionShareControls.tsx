import { useCallback, useEffect, useState } from "react";
import { Button, Modal, Select, Space, Tag } from "antd";
import {
  Bot,
  ChevronDown,
  Share2,
  UserRound,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { CodexNode } from "../../api/modules/codexHub";
import { BotKindIcon } from "../../components/BotKindIcon";
import {
  sessionSharingApi,
  type SessionShare,
  type SessionSharingState,
  type ShareRequest,
  type ShareSubject,
} from "../../api/modules/sessionSharing";
import { message } from "@/utils/antdMessage";
import { apiErrorMessage } from "../../utils/apiError";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { codexChat } from "./codexChat";
import styles from "./index.module.less";

const keyOf = ({ type, id }: ShareSubject) => JSON.stringify([type, id]);
const subjectIcons = {
  user: UserRound,
  agent: Bot,
  codex_node: ({ size = 14 }: { size?: number }) => (
    <BotKindIcon kind="codex" size={size} alt="Codex" />
  ),
  claude_node: ({ size = 14 }: { size?: number }) => (
    <BotKindIcon kind="claude" size={size} alt="Claude" />
  ),
  antigravity_node: ({ size = 14 }: { size?: number }) => (
    <BotKindIcon kind="antigravity" size={size} alt="Antigravity" />
  ),
};

export function useBotShareState(node: CodexNode, thread: string | null) {
  const kind = node.kind ?? "codex";
  const key = JSON.stringify([kind, node.node_id, thread]);
  const [snapshot, setSnapshot] = useState<{
    key: string;
    value: SessionSharingState;
  }>();
  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      if (!thread) return;
      const value = await sessionSharingApi.state(kind, thread, node.node_id);
      if (!signal?.aborted) setSnapshot({ key, value });
    },
    [kind, node.node_id, thread, key],
  );
  useEffect(() => {
    if (!thread) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        await refresh(abort.signal);
      } catch {
        if (!abort.signal.aborted) setSnapshot(undefined);
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(poll, 3000);
      }
    }
    void poll();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [refresh, thread]);
  return { state: snapshot?.key === key ? snapshot.value : undefined, refresh };
}

function SubjectSelect({
  subjects,
  values,
  onChange,
}: {
  subjects: ShareSubject[];
  values: string[];
  onChange: (next: string[]) => void;
}) {
  const { t } = useTranslation();
  return (
    <Select
      aria-label={t("sessionSharing.subjects")}
      mode="multiple"
      optionFilterProp="label"
      placeholder={t("sessionSharing.subjects")}
      style={{ width: "100%" }}
      value={values}
      onChange={onChange}
      options={subjects.map((s) => ({
        value: keyOf(s),
        label: [
          s.label,
          t("sessionSharing.type." + s.type),
          s.type === "codex_node" && s.responsible_name
            ? t("chat.botOwner", { name: s.responsible_name })
            : s.responsible_name,
        ]
          .filter(Boolean)
          .join(" · "),
      }))}
    />
  );
}

export function SessionShareControls({
  node,
  thread,
  requestId,
  state,
  refresh,
}: {
  node: CodexNode;
  thread: string;
  requestId?: string | null;
  state?: SessionSharingState;
  refresh: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const user = useCurrentUser();
  const kind = node.kind ?? "codex";
  const owner = state?.permission === "owner";
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [subjects, setSubjects] = useState<ShareSubject[]>([]);
  const [request, setRequest] = useState<ShareRequest>();
  const [working, setWorking] = useState(false);
  const [requested, setRequested] = useState(false);
  const report = (err: unknown) =>
    message.error(apiErrorMessage(err, t("sessionSharing.failed"), t));

  useEffect(() => {
    if (!owner || !requestId) return;
    let live = true;
    void sessionSharingApi
      .requests()
      .then((rows) => {
        const match = rows.find(
          (r) =>
            r.request_id === requestId &&
            r.session_id === thread &&
            r.resource_id === node.node_id,
        );
        if (live && match) {
          setRequest(match);
          setSelected([keyOf(match.subject)]);
          setOpen(true);
        }
      })
      .catch(() => {
        if (live) message.error(t("sessionSharing.failed"));
      });
    return () => {
      live = false;
    };
  }, [owner, requestId, thread, node.node_id, t]);

  useEffect(() => {
    if (!open || !owner) return;
    let live = true;
    void sessionSharingApi
      .subjects(kind, thread)
      .then((rows) => {
        if (live)
          setSubjects(
            rows.filter((s) => s.type !== "user" || s.id !== String(user?.id)),
          );
      })
      .catch(() => {
        if (live) message.error(t("sessionSharing.failed"));
      });
    return () => {
      live = false;
    };
  }, [open, owner, kind, thread, user?.id, t]);

  async function run(action: () => Promise<unknown>) {
    setWorking(true);
    try {
      await action();
      await refresh();
    } catch (err) {
      report(err);
    } finally {
      setWorking(false);
    }
  }

  async function grant() {
    const pending = request?.subject;
    const picked = subjects.filter((s) => selected.includes(keyOf(s)));
    if (
      pending &&
      selected.includes(keyOf(pending)) &&
      !picked.some((s) => keyOf(s) === keyOf(pending))
    )
      picked.push(pending);
    if (!picked.length) return;
    await run(async () => {
      const approval =
        request && picked.some((s) => keyOf(s) === keyOf(request.subject));
      const additional = approval
        ? picked.filter((s) => keyOf(s) !== keyOf(request.subject))
        : picked;
      if (additional.length)
        await sessionSharingApi.grant(kind, thread, node.node_id, {
          subjects: additional.map(({ type, id }) => ({ type, id })),
          permission: "read",
        });
      if (approval) await sessionSharingApi.approve(request.request_id, "read");
      closeDialog();
    });
  }

  function closeDialog() {
    if (requestId) codexChat.finishShareRequest(requestId);
    setOpen(false);
    setRequest(undefined);
  }

  if (!state) return null;
  const active = state.shares.length > 0;
  const granted = new Set(state.shares.map(({ subject }) => keyOf(subject)));
  const status = t("sessionSharing." + state.status);
  const requestSent = state.request_pending ?? requested;
  return (
    <>
      <Button
        type="text"
        size="small"
        className={
          active
            ? `${styles.shareStatus} ${styles.shareStatusActive}`
            : styles.shareStatus
        }
        aria-haspopup="dialog"
        aria-expanded={open}
        icon={<Share2 size={13} />}
        onClick={() => {
          setRequest(undefined);
          setSelected([]);
          setOpen(true);
        }}
      >
        {status}
        {active && (
          <span className={styles.shareCount}>{state.shares.length}</span>
        )}
        <ChevronDown size={12} aria-hidden />
      </Button>
      <Modal
        open={open}
        centered
        width={480}
        title={t("sessionSharing.title")}
        onCancel={closeDialog}
        onOk={() => void grant()}
        okText={t(
          request
            ? "sessionSharing.share"
            : active
            ? "sessionSharing.add"
            : "sessionSharing.enable",
        )}
        confirmLoading={working}
        closable={!working}
        keyboard={!working}
        maskClosable={!working}
        okButtonProps={{ disabled: selected.length === 0 }}
        cancelButtonProps={{ disabled: working }}
        footer={
          owner ? (
            (_, { OkBtn, CancelBtn }) => (
              <div className={styles.shareActions}>
                {active && (
                  <Button
                    danger
                    type="text"
                    disabled={working}
                    onClick={() =>
                      void run(() =>
                        sessionSharingApi.close(kind, thread, node.node_id),
                      )
                    }
                  >
                    {t("sessionSharing.close")}
                  </Button>
                )}
                <Space>
                  <CancelBtn />
                  <OkBtn />
                </Space>
              </div>
            )
          ) : state.can_request_again ? (
            <Button
              type="primary"
              loading={working}
              disabled={requestSent}
              onClick={() =>
                void run(async () => {
                  await sessionSharingApi.createRequest({
                    session_kind: kind,
                    session_id: thread,
                    resource_id: node.node_id,
                    permission: "read",
                  });
                  setRequested(true);
                })
              }
            >
              {t(
                requestSent
                  ? "sessionSharing.requested"
                  : "sessionSharing.request",
              )}
            </Button>
          ) : null
        }
      >
        {active ? (
          <div className={styles.shareRoster}>
            <table>
              <thead>
                <tr>
                  <th scope="col">{t("sessionSharing.recipient")}</th>
                  <th scope="col">{t("sessionSharing.responsible")}</th>
                </tr>
              </thead>
              <tbody>
                {state.shares.map(({ share_id, subject }) => {
                  const Icon = subjectIcons[subject.type];
                  return (
                    <tr key={share_id}>
                      <td>
                        <div className={styles.shareRecipient}>
                          <Icon size={16} aria-hidden />
                          <div>
                            <strong>{subject.label}</strong>
                            <small>
                              {t("sessionSharing.type." + subject.type)}
                            </small>
                          </div>
                        </div>
                      </td>
                      <td>
                        {subject.type === "user"
                          ? t("sessionSharing.self")
                          : subject.type === "codex_node"
                          ? t("chat.botOwner", {
                              name:
                                subject.responsible_name ||
                                t("chat.botOwnerUnset"),
                            })
                          : subject.responsible_name ?? "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className={styles.shareEmpty}>
            {state.status === "revoked" ? status : t("sessionSharing.empty")}
          </div>
        )}
        {owner && (
          <div className={styles.sharePicker}>
            <SubjectSelect
              subjects={subjects.filter(
                (subject) =>
                  !granted.has(keyOf(subject)) ||
                  selected.includes(keyOf(subject)),
              )}
              values={selected}
              onChange={setSelected}
            />
          </div>
        )}
      </Modal>
    </>
  );
}

export function MachineSessionPermissions({
  node,
  onClose,
  onUpdated,
}: {
  node: CodexNode;
  onClose: () => void;
  onUpdated?: () => void;
}) {
  const { t } = useTranslation();
  const [shares, setShares] = useState<SessionShare[]>([]);
  const [requests, setRequests] = useState<ShareRequest[]>([]);
  const [subjects, setSubjects] = useState<ShareSubject[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [working, setWorking] = useState(false);
  const report = (err: unknown) =>
    message.error(apiErrorMessage(err, t("sessionSharing.failed"), t));
  const loadData = useCallback(async () => {
    const [rows, candidates, pending] = await Promise.all([
      sessionSharingApi.machineGrants(node.node_id),
      sessionSharingApi.subjects(node.kind ?? "codex", ""),
      sessionSharingApi.requests("owner").catch(() => [] as ShareRequest[]),
    ]);
    setShares(rows);
    setRequests(
      pending.filter(
        (r) =>
          r.status === "pending" &&
          r.resource_id === node.node_id &&
          !r.session_id,
      ),
    );
    setSubjects(
      candidates.filter(
        (s) =>
          s.type === "user" &&
          s.id !== String(node.owner_user_id) &&
          s.id !== String(node.responsible_user_id ?? ""),
      ),
    );
  }, [node.node_id, node.owner_user_id, node.responsible_user_id, node.kind]);
  useEffect(() => {
    let live = true;
    void loadData().catch(() => {
      if (live) message.error(t("sessionSharing.failed"));
    });
    return () => {
      live = false;
    };
  }, [loadData, t]);
  async function grant() {
    setWorking(true);
    try {
      const updated = await sessionSharingApi.grantMachine(
        node.node_id,
        subjects
          .filter((s) => selected.includes(keyOf(s)))
          .map(({ type, id }) => ({ type, id })),
      );
      setShares(updated);
      setSelected([]);
      onUpdated?.();
    } catch (err) {
      report(err);
    } finally {
      setWorking(false);
    }
  }
  async function reviewRequest(reqId: string, approve: boolean) {
    setWorking(true);
    try {
      if (approve) {
        await sessionSharingApi.approve(reqId, "chat");
        message.success(t("codexHub.shareRequest.approved"));
      } else {
        await sessionSharingApi.reject(reqId);
        message.success(t("codexHub.shareRequest.rejected"));
      }
      await loadData();
      onUpdated?.();
    } catch (err) {
      report(err);
    } finally {
      setWorking(false);
    }
  }
  return (
    <Modal
      open
      title={t("sessionSharing.allSessions") + " · " + node.name}
      onCancel={onClose}
      onOk={() => void grant()}
      confirmLoading={working}
      okButtonProps={{ disabled: selected.length === 0 }}
    >
      <Space direction="vertical" style={{ width: "100%" }}>
        {requests.length > 0 && (
          <div>
            <div style={{ fontWeight: 500, marginBottom: 6 }}>
              {t("codexHub.shareRequest.pendingTitle")}
            </div>
            <Space direction="vertical" style={{ width: "100%" }} size={6}>
              {requests.map((req) => (
                <div
                  key={req.request_id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    padding: "6px 10px",
                    borderRadius: 6,
                    background: "var(--fn-bg-secondary, rgba(0,0,0,0.03))",
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 500 }}>{req.subject.label}</div>
                    {req.reason && (
                      <div style={{ fontSize: 12, opacity: 0.72 }}>
                        {req.reason}
                      </div>
                    )}
                  </div>
                  <Space size={6}>
                    <Button
                      size="small"
                      type="primary"
                      loading={working}
                      onClick={() => void reviewRequest(req.request_id, true)}
                    >
                      {t("codexHub.shareRequest.approve")}
                    </Button>
                    <Button
                      size="small"
                      danger
                      loading={working}
                      onClick={() => void reviewRequest(req.request_id, false)}
                    >
                      {t("codexHub.shareRequest.reject")}
                    </Button>
                  </Space>
                </div>
              ))}
            </Space>
          </div>
        )}
        <div>
          {shares.map((s) => (
            <Tag
              key={s.share_id}
              closable
              onClose={(event) => {
                event.preventDefault();
                void sessionSharingApi
                  .revoke(s.share_id)
                  .then(() => {
                    setShares((rows) =>
                      rows.filter((r) => r.share_id !== s.share_id),
                    );
                    onUpdated?.();
                  })
                  .catch(report);
              }}
            >
              {s.subject.label}
            </Tag>
          ))}
        </div>
        <SubjectSelect
          subjects={subjects}
          values={selected}
          onChange={setSelected}
        />
      </Space>
    </Modal>
  );
}
