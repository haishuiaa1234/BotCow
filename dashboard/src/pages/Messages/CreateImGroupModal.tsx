import { useEffect, useState } from "react";
import { Form, Input, Modal } from "antd";
import { useTranslation } from "react-i18next";
import { imApi, type ImGroup } from "../../api/modules/im";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import ParticipantPicker, {
  NO_PARTICIPANTS,
  participantCount,
  useParticipantOptions,
  type Participants,
} from "./ParticipantPicker";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "@/utils/antdMessage";

const NAME_LIMIT = 60;

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: (group: ImGroup) => void;
}

/** Pick colleagues, experts or Codex machines and start a group chat. */
export default function CreateImGroupModal({
  open,
  onClose,
  onCreated,
}: Props) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const { contacts, bots } = useParticipantOptions(open);
  const [picked, setPicked] = useState<Participants>(NO_PARTICIPANTS);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPicked(NO_PARTICIPANTS);
    setName("");
  }, [open]);

  const people = new Map(contacts.map((c) => [c.user_id, c.display_name]));
  const agents = new Map(bots.agents.map((a) => [a.agent_id, a.name]));
  const nodes = new Map(bots.codex.map((n) => [n.node_id, n.name]));
  const defaultName = [
    me?.display_name || me?.username,
    ...picked.userIds.map((id) => people.get(id)),
    ...picked.agentIds.map((id) => agents.get(id)),
    ...picked.nodeIds.map((id) => nodes.get(id)),
  ]
    .filter(Boolean)
    .join("、")
    .slice(0, NAME_LIMIT);

  const submit = async () => {
    if (!participantCount(picked)) {
      message.warning(t("messages.membersRequired"));
      return;
    }
    setSaving(true);
    try {
      const group = await imApi.createGroup({
        member_user_ids: picked.userIds,
        agent_ids: picked.agentIds,
        node_ids: picked.nodeIds,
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
      okButtonProps={{ disabled: !participantCount(picked) }}
      confirmLoading={saving}
      onOk={() => void submit()}
      onCancel={onClose}
      destroyOnHidden
    >
      <ParticipantPicker
        contacts={contacts}
        bots={bots}
        value={picked}
        onChange={setPicked}
      />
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
