import { useEffect, useState } from "react";
import { Alert, Modal, Select, Typography } from "antd";
import { useTranslation } from "react-i18next";
import {
  agentSharingApi,
  type ShareUserOption,
} from "../api/modules/agentSharing";
import { responsibleApi, type OwnerKind } from "../api/modules/taskCenter";
import { message } from "@/utils/antdMessage";
import { apiErrorMessage } from "../utils/apiError";

/** Choose who is responsible for an agent, team or Codex machine. */
export default function ResponsibleModal({
  kind,
  targetId,
  targetName,
  onClose,
}: {
  kind: OwnerKind;
  targetId: string;
  targetName: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [users, setUsers] = useState<ShareUserOption[]>();
  const [selected, setSelected] = useState<number>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([responsibleApi.get(kind, targetId), agentSharingApi.options()])
      .then(([current, options]) => {
        if (!active) return;
        setUsers(options.users);
        setSelected(current.user_id);
      })
      .catch((cause) => {
        if (active)
          setError(apiErrorMessage(cause, t("responsible.failed"), t));
      });
    return () => {
      active = false;
    };
  }, [kind, targetId, t]);

  async function save() {
    if (selected === undefined) return;
    setSaving(true);
    try {
      await responsibleApi.set(kind, targetId, selected);
      message.success(t("responsible.saved"));
      onClose();
    } catch (cause) {
      setError(apiErrorMessage(cause, t("responsible.failed"), t));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      title={t("responsible.title", { name: targetName })}
      onCancel={onClose}
      onOk={() => void save()}
      okButtonProps={{ disabled: selected === undefined }}
      confirmLoading={saving}
      destroyOnHidden
    >
      {error && <Alert type="error" showIcon message={error} />}
      <Typography.Paragraph type="secondary">
        {t("responsible.help")}
      </Typography.Paragraph>
      <Select
        showSearch
        style={{ width: "100%" }}
        loading={!users && !error}
        value={selected}
        onChange={setSelected}
        aria-label={t("responsible.label")}
        optionFilterProp="label"
        options={users?.map((u) => ({
          value: u.id,
          label: u.display_name
            ? `${u.display_name} (${u.username})`
            : u.username,
        }))}
      />
    </Modal>
  );
}
