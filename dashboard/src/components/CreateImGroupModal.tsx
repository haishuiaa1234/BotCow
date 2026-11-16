import { useEffect, useState } from "react";
import { Form, Input, Modal, Select } from "antd";
import { useTranslation } from "react-i18next";
import { imApi, type ImContact, type ImGroup } from "../api/modules/im";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { apiErrorMessage } from "../utils/apiError";
import { message } from "@/utils/antdMessage";

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: (group: ImGroup) => void;
}

interface Values {
  topic?: string;
  description?: string;
  name?: string;
  members: number[];
}

/** Pick people and start a group chat about a requirement typed here. */
export default function CreateImGroupModal({
  open,
  onClose,
  onCreated,
}: Props) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [form] = Form.useForm<Values>();
  const [contacts, setContacts] = useState<ImContact[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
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

  const submit = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      const group = await imApi.createGroup({
        member_user_ids: v.members,
        name: v.name?.trim() || undefined,
        topic: v.topic?.trim() || undefined,
        description: v.description?.trim() || undefined,
      });
      message.success(t("messages.groupCreated", { name: group.name }));
      onCreated(group);
    } catch (err) {
      message.error(apiErrorMessage(err, t("messages.createFailed"), t));
    } finally {
      setSaving(false);
    }
  };

  const options = contacts
    .filter((c) => c.user_id !== me?.id)
    .map((c) => ({
      value: c.user_id,
      label:
        c.display_name === c.username
          ? c.username
          : `${c.display_name} (${c.username})`,
    }));

  return (
    <Modal
      open={open}
      title={t("messages.newGroupTitle")}
      okText={t("messages.createGroup")}
      confirmLoading={saving}
      onOk={() => void submit()}
      onCancel={onClose}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" preserve={false}>
        <Form.Item
          name="topic"
          label={t("messages.topic")}
          rules={[
            {
              required: true,
              whitespace: true,
              message: t("messages.topicRequired"),
            },
          ]}
        >
          <Input maxLength={200} placeholder={t("messages.topicPlaceholder")} />
        </Form.Item>
        <Form.Item name="description" label={t("messages.description")}>
          <Input.TextArea
            rows={4}
            maxLength={10000}
            placeholder={t("messages.descriptionPlaceholder")}
          />
        </Form.Item>
        <Form.Item
          name="members"
          label={t("messages.members")}
          rules={[{ required: true, message: t("messages.membersRequired") }]}
        >
          <Select
            mode="multiple"
            allowClear
            optionFilterProp="label"
            options={options}
            placeholder={t("messages.membersPlaceholder")}
          />
        </Form.Item>
        <Form.Item
          name="name"
          label={t("messages.groupName")}
          extra={t("messages.groupNameHint")}
        >
          <Input maxLength={60} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
