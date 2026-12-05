import { useEffect, useState } from "react";
import { Alert, Button, Modal, Spin, Tooltip, Typography } from "antd";
import { MessagesSquare, UserPlus, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ConversationItem } from "@openim/wasm-client-sdk";
import {
  imApi,
  type ImDiscussionKind,
  type MarkdownReference,
} from "../../api/modules/im";
import { imStore, useImSnapshot } from "../../context/imStore";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { apiErrorMessage } from "../../utils/apiError";
import { SESSION_GROUP } from "../../utils/imMessages";
import { message } from "@/utils/antdMessage";
import ChatPane from "./ChatPane";
import { FocusedTaskAnswer } from "./FocusedTaskAnswer";
import { discussionDock, useDiscussionDock, type DockEntry } from "./dockStore";
import ParticipantPicker, {
  NO_PARTICIPANTS,
  participantCount,
  useParticipantOptions,
  type Participants,
} from "./ParticipantPicker";
import styles from "./index.module.less";

const { Text } = Typography;

/**
 * The open discussion as a column beside its conversation: the page lays it
 * out next to the conversation, which narrows to make room.
 */
export default function DiscussionDock({
  kind,
  onQuote,
  onDocument,
  readOnly = false,
}: {
  kind: ImDiscussionKind;
  readOnly?: boolean;
  onQuote?: (text: string) => void;
  onDocument?: (ref: MarkdownReference) => void;
}) {
  const { t } = useTranslation();
  const entry = useDiscussionDock();
  const [adding, setAdding] = useState(false);
  if (!entry || entry.target.kind !== kind) return null;
  const { discussion, target, draft } = entry;
  const inline = kind === "codex_collaboration";
  const label = t(
    inline ? "codexHub.collaboration.title" : "messages.discussion",
  );
  const close = t(
    inline ? "codexHub.collaboration.back" : "messages.closeDiscussion",
  );

  const Container = inline ? "section" : "aside";
  return (
    <Container
      className={inline ? styles.inlineDiscussion : styles.dock}
      aria-label={label}
    >
      <div
        className={`${styles.dockHead} ${
          inline ? styles.dockHeadInline : styles.dockHeadSide
        }`}
      >
        <span className={styles.dockBrandIcon}>
          <MessagesSquare size={14} />
        </span>
        <Text strong>{label}</Text>
        <span className={styles.dockBadge}>
          {inline ? "多人协同" : "协同群聊"}
        </span>
        <span className={styles.dockActions}>
          {!readOnly && (
            <Button
              size="small"
              icon={<UserPlus size={14} />}
              onClick={() => setAdding(true)}
            >
              {t("messages.addPeople")}
            </Button>
          )}
          <Tooltip title={close}>
            <Button
              size="small"
              type="text"
              icon={<X size={15} />}
              onClick={() => discussionDock.close()}
              aria-label={close}
            />
          </Tooltip>
        </span>
      </div>
      <DiscussionChat
        key={discussion.group_id}
        discussion={discussion}
        taskAnswer={entry.taskAnswer}
        focusMessageId={entry.focusMessageId}
        draft={draft}
        onQuote={onQuote}
        onDocument={onDocument}
        readOnly={readOnly}
      />
      <PickMembersModal
        open={adding}
        title={t("messages.addPeople")}
        onClose={() => setAdding(false)}
        onPick={async (picks) => {
          const d = await imApi.startDiscussion({
            kind: target.kind,
            thread_id: target.threadId,
            agent_id: target.agentId,
            node_id: target.nodeId,
            title: target.title,
            member_user_ids: picks.userIds,
            agent_ids: picks.agentIds,
            node_ids: picks.nodeIds,
          });
          if (discussionDock.get()?.discussion.group_id === d.group_id) {
            discussionDock.open({ ...entry, discussion: d });
          }
          setAdding(false);
        }}
      />
    </Container>
  );
}

/** The discussion's group chat, once the IM session is up. */
function DiscussionChat({
  discussion,
  taskAnswer,
  focusMessageId,
  draft,
  onQuote,
  onDocument,
  readOnly,
}: Pick<DockEntry, "discussion" | "draft" | "taskAnswer" | "focusMessageId"> & {
  readOnly?: boolean;
  onQuote?: (text: string) => void;
  onDocument?: (ref: MarkdownReference) => void;
}) {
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
  if (!conv)
    return taskAnswer ? (
      <FocusedTaskAnswer target={taskAnswer} readOnly={readOnly} />
    ) : (
      <Spin className={styles.centered} />
    );
  return (
    <ChatPane
      conversation={conv}
      taskAnswer={taskAnswer}
      selfID={im.selfID}
      docked
      readOnly={readOnly}
      focusMessageId={focusMessageId}
      initialDraft={draft}
      collaboration={
        discussion.kind === "codex_collaboration" ||
        discussion.kind === "chat_collaboration"
      }
      externalComposer={onQuote}
      onDocument={onDocument}
    />
  );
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
  onPick: (picks: Participants) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { contacts, bots } = useParticipantOptions(open);
  const [picked, setPicked] = useState<Participants>(NO_PARTICIPANTS);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setPicked(NO_PARTICIPANTS);
  }, [open]);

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
      okButtonProps={{ disabled: participantCount(picked) === 0 }}
      confirmLoading={busy}
      onOk={() => void submit()}
      onCancel={onClose}
      destroyOnHidden
    >
      {hint && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 4 }}
          message={hint}
        />
      )}
      <ParticipantPicker
        contacts={contacts}
        bots={bots}
        value={picked}
        onChange={setPicked}
      />
    </Modal>
  );
}
