import { useCallback, useEffect, useState } from "react";
import { Button, Modal, Select, Space, Tag } from "antd";
import { useTranslation } from "react-i18next";
import type { CodexNode } from "../../api/modules/codexHub";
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

const keyOf = ({ type, id }: ShareSubject) => JSON.stringify([type, id]);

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
        label: `${s.label} · ${t("sessionSharing.type." + s.type)}`,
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
    if (!open) return;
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
  }, [open, kind, thread, user?.id, t]);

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
  const requestSent = state.request_pending ?? requested;
  return (
    <Space size={4} wrap aria-label={t("sessionSharing.title")}>
      <Tag color={state.status === "active" ? "green" : undefined}>
        {t("sessionSharing." + state.status)}
      </Tag>
      {state.shares.map((item) => (
        <Tag key={item.share_id}>{item.subject.label}</Tag>
      ))}
      {state.can_request_again && (
        <Button
          size="small"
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
            requestSent ? "sessionSharing.requested" : "sessionSharing.request",
          )}
        </Button>
      )}
      {owner && (
        <>
          <Button
            size="small"
            onClick={() => {
              setRequest(undefined);
              setSelected([]);
              setOpen(true);
            }}
          >
            {t("sessionSharing.share")}
          </Button>
          {state.shares.length > 0 && (
            <Button
              size="small"
              loading={working}
              onClick={() =>
                void run(() =>
                  sessionSharingApi.close(kind, thread, node.node_id),
                )
              }
            >
              {t("sessionSharing.close")}
            </Button>
          )}
          <Modal
            open={open}
            onCancel={closeDialog}
            onOk={() => void grant()}
            okText={t("sessionSharing.share")}
            title={t("sessionSharing.share")}
            confirmLoading={working}
            okButtonProps={{ disabled: selected.length === 0 }}
          >
            <SubjectSelect
              subjects={subjects}
              values={selected}
              onChange={setSelected}
            />
          </Modal>
        </>
      )}
    </Space>
  );
}

export function MachineSessionPermissions({
  node,
  onClose,
}: {
  node: CodexNode;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [shares, setShares] = useState<SessionShare[]>([]);
  const [subjects, setSubjects] = useState<ShareSubject[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [working, setWorking] = useState(false);
  const report = (err: unknown) =>
    message.error(apiErrorMessage(err, t("sessionSharing.failed"), t));
  useEffect(() => {
    let live = true;
    void Promise.all([
      sessionSharingApi.machineGrants(node.node_id),
      sessionSharingApi.subjects(node.kind ?? "codex", ""),
    ])
      .then(([rows, candidates]) => {
        if (!live) return;
        setShares(rows);
        setSubjects(
          candidates.filter(
            (s) => s.type === "user" && s.id !== String(node.owner_user_id),
          ),
        );
      })
      .catch(() => {
        if (live) message.error(t("sessionSharing.failed"));
      });
    return () => {
      live = false;
    };
  }, [node.node_id, node.owner_user_id, node.kind, t]);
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
        <div>
          {shares.map((s) => (
            <Tag
              key={s.share_id}
              closable
              onClose={(event) => {
                event.preventDefault();
                void sessionSharingApi
                  .revoke(s.share_id)
                  .then(() =>
                    setShares((rows) =>
                      rows.filter((r) => r.share_id !== s.share_id),
                    ),
                  )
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
