import { useEffect, useState } from "react";
import { Alert, Button, Modal, Select, Spin, Tooltip, Typography } from "antd";
import { MessagesSquare, UserPlus, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ConversationItem } from "@openim/wasm-client-sdk";
import {
  imApi,
  type ImContact,
  type ImDiscussion,
  type ImDiscussionKind,
} from "../../api/modules/im";
import { imStore, useImSnapshot } from "../../context/imStore";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { apiErrorMessage } from "../../utils/apiError";
import { SESSION_GROUP } from "../../utils/imMessages";
import { message } from "@/utils/antdMessage";
import ChatPane from "./ChatPane";
import { discussionDock, useDiscussionDock } from "./dockStore";
import styles from "./index.module.less";

const { Text } = Typography;

/**
 * The open discussion as a column beside its conversation: the page lays it
 * out next to the conversation, which narrows to make room.
 */
export default function DiscussionDock({ kind }: { kind: ImDiscussionKind }) {
  const { t } = useTranslation();
  const entry = useDiscussionDock();
  const [adding, setAdding] = useState(false);
  if (!entry || entry.target.kind !== kind) return null;
  const { discussion, target } = entry;

  return (
    <aside className={styles.dock} aria-label={t("messages.discussion")}>
      <div className={styles.dockHead}>
        <MessagesSquare size={15} />
        <Text strong>{t("messages.discussion")}</Text>
        <span className={styles.dockActions}>
          <Button
            size="small"
            icon={<UserPlus size={14} />}
            onClick={() => setAdding(true)}
          >
            {t("messages.addPeople")}
          </Button>
          <Tooltip title={t("messages.closeDiscussion")}>
            <Button
              size="small"
              type="text"
              icon={<X size={15} />}
              onClick={() => discussionDock.close()}
              aria-label={t("messages.closeDiscussion")}
            />
          </Tooltip>
        </span>
      </div>
      <DiscussionChat discussion={discussion} />
      <PickMembersModal
        open={adding}
        title={t("messages.addPeople")}
        onClose={() => setAdding(false)}
        onPick={async (ids) => {
          const d = await imApi.startDiscussion({
            kind: target.kind,
            thread_id: target.threadId,
            agent_id: target.agentId,
            node_id: target.nodeId,
            title: target.title,
            member_user_ids: ids,
          });
          discussionDock.open({ discussion: d, target });
          setAdding(false);
        }}
      />
    </aside>
  );
}

/** The discussion's group chat, once the IM session is up. */
function DiscussionChat({ discussion }: { discussion: ImDiscussion }) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const im = useImSnapshot();
  const [conv, setConv] = useState<ConversationItem | null>(null);

  useEffect(() => {
    if (me) void imStore.start(me.id);
  }, [me]);

  useEffect(() => {
    setConv(null);
    if (im.phase !== "ready") return;
    let alive = true;
    imStore
      .sdk()
      .getOneConversation({
        sourceID: discussion.group_id,
        sessionType: SESSION_GROUP,
      })
      .then(({ data }) => {
        if (!alive) return;
        imStore.upsertConversation(data);
        setConv(data);
      })
      .catch(() => message.error(t("messages.loadFailed")));
    return () => {
      alive = false;
    };
  }, [im.phase, discussion.group_id, t]);

  if (im.phase === "error") {
    return (
      <Alert
        type="warning"
        showIcon
        style={{ margin: 16 }}
        message={t("messages.connectFailed")}
        action={
          <Button size="small" onClick={() => me && imStore.start(me.id)}>
            {t("messages.reconnect")}
          </Button>
        }
      />
    );
  }
  if (!conv) return <Spin className={styles.centered} />;
  return <ChatPane conversation={conv} selfID={im.selfID} docked />;
}

export function PickMembersModal({
  open,
  title,
  hint,
  onClose,
  onPick,
}: {
  open: boolean;
  title: string;
  hint?: string;
  onClose: () => void;
  onPick: (userIds: number[]) => Promise<void>;
}) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [contacts, setContacts] = useState<ImContact[]>([]);
  const [picked, setPicked] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPicked([]);
    imApi
      .contacts()
      .then(setContacts)
      .catch((err) =>
        message.error(apiErrorMessage(err, t("messages.loadFailed"), t)),
      );
  }, [open, t]);

  const submit = async () => {
    setBusy(true);
    try {
      await onPick(picked);
    } catch (err) {
      message.error(apiErrorMessage(err, t("messages.createFailed"), t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={title}
      okText={t("messages.confirmAdd")}
      okButtonProps={{ disabled: picked.length === 0 }}
      confirmLoading={busy}
      onOk={() => void submit()}
      onCancel={onClose}
      destroyOnHidden
    >
      {hint && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={hint}
        />
      )}
      <Select
        mode="multiple"
        style={{ width: "100%" }}
        optionFilterProp="label"
        placeholder={t("messages.membersPlaceholder")}
        value={picked}
        onChange={setPicked}
        options={contacts
          .filter((c) => c.user_id !== me?.id)
          .map((c) => ({
            value: c.user_id,
            label:
              c.display_name === c.username
                ? c.username
                : `${c.display_name} (${c.username})`,
          }))}
      />
    </Modal>
  );
}
