import { useEffect, useState } from "react";
import { Form, Input, Modal } from "antd";
import { useTranslation } from "react-i18next";
import { imApi, type ImContact, type ImGroup } from "../../api/modules/im";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import MemberPicker from "./MemberPicker";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "@/utils/antdMessage";

const NAME_LIMIT = 60;

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: (group: ImGroup) => void;
}

/** Pick people and start a group chat with them. */
export default function CreateImGroupModal({
  open,
  onClose,
  onCreated,
}: Props) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [contacts, setContacts] = useState<ImContact[]>([]);
  const [picked, setPicked] = useState<number[]>([]);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPicked([]);
    setName("");
    let alive = true;
    imApi
      .contacts()
      .then((list) => alive && setContacts(list))
      .catch((err) =>
        message.error(apiErrorMessage(err, t("messages.loadFailed"), t)),
      );
    return () => {
      alive = false;
    };
  }, [open, t]);

  const others = contacts.filter((c) => c.user_id !== me?.id);
  const byId = new Map(others.map((c) => [c.user_id, c]));
  const defaultName = [
    me?.display_name || me?.username,
    ...picked.map((id) => byId.get(id)?.display_name),
  ]
    .filter(Boolean)
    .join("、")
    .slice(0, NAME_LIMIT);

  const submit = async () => {
    if (!picked.length) {
      message.warning(t("messages.membersRequired"));
      return;
    }
    setSaving(true);
    try {
      const group = await imApi.createGroup({
        member_user_ids: picked,
        name: name.trim() || defaultName,
      });
      message.success(t("messages.groupCreated", { name: group.name }));
      onCreated(group);
    } catch (err) {
      message.error(apiErrorMessage(err, t("messages.createFailed"), t));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={t("messages.newGroupTitle")}
      okText={t("messages.createGroup")}
      okButtonProps={{ disabled: !picked.length }}
      confirmLoading={saving}
      onOk={() => void submit()}
      onCancel={onClose}
      destroyOnHidden
    >
      <MemberPicker contacts={others} value={picked} onChange={setPicked} />
      <Form layout="vertical" style={{ marginTop: 16 }}>
        <Form.Item
          label={t("messages.groupName")}
          extra={t("messages.groupNameHint")}
        >
          <Input
            maxLength={NAME_LIMIT}
            value={name}
            placeholder={defaultName}
            onChange={(e) => setName(e.target.value)}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}
