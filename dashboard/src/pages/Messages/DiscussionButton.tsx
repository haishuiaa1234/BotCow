import { useEffect, useState } from "react";
import { Alert, Button, Drawer, Modal, Select, Spin, Tooltip } from "antd";
import { MessagesSquare, UserPlus } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ConversationItem } from "@openim/wasm-client-sdk";
import {
  imApi,
  type ImContact,
  type ImDiscussion,
  type ImDiscussionKind,
} from "../../api/modules/im";
import { imStore, useImEnabled, useImSnapshot } from "../../context/imStore";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { apiErrorMessage } from "../../utils/apiError";
import { SESSION_GROUP } from "../../utils/imMessages";
import { message } from "@/utils/antdMessage";
import ChatPane from "./ChatPane";
import styles from "./index.module.less";

interface Props {
  kind: ImDiscussionKind;
  threadId: string;
  /** Expert of a chat thread. */
  agentId?: string;
  /** Machine of a Codex session. */
  nodeId?: string;
  title: string;
  /** May open the conversation up (owner of a chat, operator of a Codex machine). */
  canStart: boolean;
  /** Render as a compact icon button (title bars). */
  compact?: boolean;
}

/**
 * "Discuss" on a conversation: pull colleagues into a group chat bound to it.
 * Members chat in a side drawer and can read the conversation read-only.
 */
export default function DiscussionButton(props: Props) {
  const enabled = useImEnabled();
  if (!enabled) return null;
  return <DiscussionButtonInner {...props} />;
}

function DiscussionButtonInner({
  kind,
  threadId,
  agentId,
  nodeId,
  title,
  canStart,
  compact,
}: Props) {
  const { t } = useTranslation();
  const [discussion, setDiscussion] = useState<ImDiscussion | null>(null);
  const [picking, setPicking] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    setDiscussion(null);
    setOpen(false);
    imApi
      .findDiscussion(kind, threadId)
      .then((d) => alive && setDiscussion(d))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [kind, threadId]);

  if (!discussion && !canStart) return null;
  const label = discussion ? t("messages.discussion") : t("messages.discuss");
  const onClick = () => (discussion ? setOpen(true) : setPicking(true));

  return (
    <>
      <Tooltip title={discussion ? undefined : t("messages.discussHint")}>
        {compact ? (
          <button
            type="button"
            className={styles.titleBarBtn}
            onClick={onClick}
            aria-label={label}
            title={label}
          >
            <MessagesSquare size={14} strokeWidth={2} aria-hidden />
          </button>
        ) : (
          <Button
            size="small"
            type="text"
            icon={<MessagesSquare size={14} />}
            onClick={onClick}
          >
            {label}
          </Button>
        )}
      </Tooltip>
      <PickMembersModal
        open={picking}
        title={
          discussion ? t("messages.addPeople") : t("messages.discussTitle")
        }
        hint={discussion ? undefined : t("messages.discussShareHint")}
        onClose={() => setPicking(false)}
        onPick={async (ids) => {
          const d = await imApi.startDiscussion({
            kind,
            thread_id: threadId,
            agent_id: agentId,
            node_id: nodeId,
            title,
            member_user_ids: ids,
          });
          setDiscussion(d);
          setPicking(false);
          setOpen(true);
        }}
      />
      <Drawer
        open={open && !!discussion}
        onClose={() => setOpen(false)}
        width={460}
        mask={false}
        title={discussion?.title}
        extra={
          <Button
            size="small"
            icon={<UserPlus size={14} />}
            onClick={() => setPicking(true)}
          >
            {t("messages.addPeople")}
          </Button>
        }
        styles={{ body: { padding: 0, display: "flex" } }}
      >
        {discussion && <DiscussionChat discussion={discussion} />}
      </Drawer>
    </>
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
  return <ChatPane conversation={conv} selfID={im.selfID} />;
}

function PickMembersModal({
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
