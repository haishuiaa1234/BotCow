import { useState } from "react";
import { Alert, Button, Input, Modal, Space, Spin, Typography } from "antd";
import { useRequest } from "ahooks";
import { useTranslation } from "react-i18next";
import {
  codexHubApi,
  joinRemotePath,
  type CodexRequirementHandoff,
} from "../../api/modules/codexHub";
import { message } from "../../utils/antdMessage";
import { apiErrorMessage } from "../../utils/apiError";
import { codexChatPath } from "../Codex/codexChat";
import styles from "./index.module.less";
import ManualAcceptanceAction from "./ManualAcceptanceAction";

function AcceptHandoff({
  item,
  onClose,
  onSaved,
}: {
  item: CodexRequirementHandoff;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [parent, setParent] = useState("");
  const [browse, setBrowse] = useState("");
  const [stack, setStack] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<CodexRequirementHandoff["error"]>(null);
  const { data, loading, error } = useRequest(
    () => codexHubApi.handoffDirectories(item.request_id, browse),
    { refreshDeps: [browse] },
  );
  const choose = (path: string) => {
    setStack([...stack, browse]);
    setBrowse(path);
    setParent(path);
  };
  const accept = async () => {
    if (!parent.trim() || busy) return;
    setBusy(true);
    setFailed(null);
    try {
      const result = await codexHubApi.acceptRequirementHandoff(
        item.request_id,
        parent.trim(),
      );
      onSaved();
      if (result.status === "failed") setFailed(result.error ?? "prepare");
      else onClose();
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
    } finally {
      setBusy(false);
    }
  };
  const choices = browse
    ? data?.entries.map((entry) => ({
        label: entry.fileName,
        path: joinRemotePath(browse, entry.fileName),
      }))
    : data?.roots.map((path) => ({ label: path, path }));
  return (
    <Modal
      open
      title={t("codexHub.requirement.confirmTransfer")}
      okText={t("codexHub.requirement.acceptAndPrepare")}
      cancelText={t("common.cancel")}
      confirmLoading={busy}
      okButtonProps={{ disabled: !parent.trim() || busy }}
      cancelButtonProps={{ disabled: busy }}
      maskClosable={!busy}
      keyboard={!busy}
      closable={!busy}
      onCancel={onClose}
      onOk={() => void accept()}
    >
      <p>
        {item.number} · {item.title}
      </p>
      <p>
        {t("codexHub.requirement.transferPathHint", {
          machine: item.target_node_name,
        })}
      </p>
      <Input
        aria-label={t("codexHub.requirement.transferParent")}
        value={parent}
        disabled={busy}
        placeholder={t("codexHub.requirement.transferParent")}
        onChange={(event) => setParent(event.target.value)}
      />
      {parent.trim() && (
        <Typography.Paragraph copyable>{parent.trim()}</Typography.Paragraph>
      )}
      {stack.length > 0 && (
        <Button
          disabled={busy}
          onClick={() => {
            setBrowse(stack.at(-1)!);
            setStack(stack.slice(0, -1));
          }}
        >
          {t("codexHub.directory.up")}
        </Button>
      )}
      {error ? (
        <Alert
          type="warning"
          message={t("codexHub.requirement.transferDirectoriesFailed")}
        />
      ) : loading ? (
        <Spin />
      ) : (
        <Space
          direction="vertical"
          style={{ width: "100%", maxHeight: 220, overflow: "auto" }}
        >
          {choices?.map((entry) => (
            <Button
              key={entry.path}
              type="link"
              disabled={busy}
              onClick={() => choose(entry.path)}
            >
              {entry.label}
            </Button>
          ))}
        </Space>
      )}
      <p>{t("codexHub.requirement.transferCloneHint")}</p>
      {busy && (
        <Alert
          type="info"
          message={t("codexHub.requirement.transferStates.preparing")}
        />
      )}
      {failed && (
        <Alert
          type="error"
          message={t(`codexHub.requirement.transferErrors.${failed}`)}
        />
      )}
    </Modal>
  );
}

export default function RequirementHandoffs({
  onOpen,
  onChanged,
}: {
  onOpen?: (nodeId: string, threadId: string) => void;
  onChanged?: () => void;
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<CodexRequirementHandoff | null>(
    null,
  );
  const { data, error, refresh } = useRequest(
    () =>
      codexHubApi.listRequirementHandoffs
        ? codexHubApi.listRequirementHandoffs()
        : Promise.resolve([] as CodexRequirementHandoff[]),
    {
      pollingInterval: 8000,
      pollingWhenHidden: false,
      refreshOnWindowFocus: true,
    },
  );
  const updated = () => {
    refresh();
    onChanged?.();
  };
  if (error)
    return (
      <Alert
        type="warning"
        message={t("codexHub.requirement.transferListFailed")}
        action={<Button onClick={refresh}>{t("common.retry")}</Button>}
      />
    );
  const visible =
    data?.filter((item) => !["cancelled", "rejected"].includes(item.status)) ??
    [];
  return (
    <>
      {visible.map((item) => (
        <article key={item.request_id} className={styles.requirementCard}>
          <strong>
            {item.number} · {item.title}
          </strong>
          <p>
            {t("codexHub.requirement.transferFrom", {
              name: item.requested_by_name,
              machine: item.target_node_name,
            })}
          </p>
          <p>{t(`codexHub.requirement.transferStates.${item.status}`)}</p>
          {item.status === "failed" && (
            <Alert
              type="warning"
              message={t(
                `codexHub.requirement.transferErrors.${
                  item.error ?? "prepare"
                }`,
              )}
            />
          )}
          {item.cwd && (
            <Typography.Paragraph copyable>{item.cwd}</Typography.Paragraph>
          )}
          {item.status === "preparing" &&
            Date.now() / 1000 - item.updated_at >= 1800 && (
              <Button onClick={() => setSelected(item)}>
                {t("common.retry")}
              </Button>
            )}
          {["pending", "failed"].includes(item.status) && (
            <Space wrap>
              <Button onClick={() => setSelected(item)}>
                {t("codexHub.requirement.confirmTransfer")}
              </Button>
              <Button
                danger
                onClick={async () => {
                  try {
                    await codexHubApi.rejectRequirementHandoff(item.request_id);
                    updated();
                  } catch (err) {
                    message.error(
                      apiErrorMessage(err, t("codexHub.failed"), t),
                    );
                  }
                }}
              >
                {t("codexHub.requirement.rejectTransfer")}
              </Button>
            </Space>
          )}
          {item.status === "accepted" && item.target_thread_id && (
            <a
              href={codexChatPath(item.target_node_id, item.target_thread_id)}
              onClick={(event) => {
                if (!onOpen) return;
                event.preventDefault();
                onOpen(item.target_node_id, item.target_thread_id!);
              }}
            >
              {t("codexHub.requirement.openHandoff")}
            </a>
          )}
          {item.status === "accepted" && (
            <ManualAcceptanceAction
              number={item.number}
              onSubmitted={updated}
            />
          )}
        </article>
      ))}
      {selected && (
        <AcceptHandoff
          item={selected}
          onClose={() => setSelected(null)}
          onSaved={updated}
        />
      )}
    </>
  );
}
