import { useState } from "react";
import { Alert, Button, Input, Modal, Typography } from "antd";
import { useTranslation } from "react-i18next";
import { imApi, type TaskBranch } from "../../api/modules/im";
import { publicUrl } from "../../utils/publicUrl";
import { apiErrorMessage } from "../../utils/apiError";
import ParticipantPicker, {
  NO_PARTICIPANTS,
  participantCount,
  useParticipantOptions,
} from "./ParticipantPicker";

export default function TaskConversation({
  discussionId,
  task,
  quote,
  onCreated,
}: {
  discussionId: string;
  task: { task_id: string; instruction: string; branch?: TaskBranch | null };
  quote?: string;
  onCreated?: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [created, setCreated] = useState("");
  const branch = task.branch;
  const group = branch ? branch.group_id : created;
  if (group)
    return (
      <div>
        <Typography.Link
          href={publicUrl(`/chat?im=${encodeURIComponent("group:" + group)}`)}
          target="_blank"
          rel="noopener noreferrer"
        >
          {t("answerAsk.openSession")}
        </Typography.Link>
        {branch && branch.total > 0 && (
          <Typography.Text type="secondary">
            {" "}
            · {branch.completed}/{branch.total}{" "}
            {branch.status &&
              t(`codexHub.collaboration.progress.${branch.status}`)}
          </Typography.Text>
        )}
        {branch?.result && (
          <Typography.Paragraph
            ellipsis={{
              rows: 2,
              expandable: true,
              symbol: t("codexHub.collaboration.progress.expand"),
            }}
          >
            {branch.result}
          </Typography.Paragraph>
        )}
      </div>
    );
  if (branch)
    return (
      <Typography.Text type="secondary">
        {t("answerAsk.separateSession")}
      </Typography.Text>
    );
  return (
    <>
      <Button size="small" type="link" onClick={() => setOpen(true)}>
        {t("answerAsk.split")}
      </Button>
      {open && (
        <HandoffDialog
          instruction={task.instruction}
          excerpt={quote ?? task.instruction}
          onClose={() => setOpen(false)}
          onCreate={async (body) => {
            const result = await imApi.branchTask(
              discussionId,
              task.task_id,
              body,
            );
            setCreated(result.group_id);
            onCreated?.();
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

function HandoffDialog({
  instruction,
  excerpt,
  onCreate,
  onClose,
}: {
  instruction: string;
  excerpt: string;
  onCreate: (body: Parameters<typeof imApi.branchTask>[2]) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { contacts, bots } = useParticipantOptions(true, true);
  const [picked, setPicked] = useState(NO_PARTICIPANTS);
  const [title, setTitle] = useState(
    Array.from(instruction).slice(0, 64).join(""),
  );
  const [context, setContext] = useState(
    Array.from(excerpt).slice(0, 8000).join(""),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const create = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onCreate({
        title: title.trim(),
        shared_context: context.trim(),
        member_user_ids: picked.userIds,
        agent_ids: picked.agentIds,
        node_ids: picked.nodeIds,
      });
    } catch (e) {
      setError(apiErrorMessage(e, t("messages.createFailed"), t));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t("answerAsk.split")}
      onCancel={busy ? undefined : onClose}
      closable={!busy}
      maskClosable={!busy}
      confirmLoading={busy}
      onOk={create}
      okButtonProps={{ disabled: !title.trim() || !participantCount(picked) }}
    >
      <label>
        {t("answerAsk.sessionName")}
        <Input
          maxLength={64}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label>
        {t("answerAsk.handoffContext")}
        <Input.TextArea
          rows={3}
          maxLength={8000}
          value={context}
          onChange={(e) => setContext(e.target.value)}
        />
      </label>
      <Typography.Text type="secondary">
        {t("answerAsk.audienceHint")}
      </Typography.Text>
      <ParticipantPicker
        value={picked}
        onChange={setPicked}
        contacts={contacts}
        bots={bots}
      />
      {error && <Alert type="error" message={error} />}
    </Modal>
  );
}
