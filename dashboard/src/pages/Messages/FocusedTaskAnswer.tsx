import { useEffect, useState } from "react";
import { Alert, Typography } from "antd";
import { useTranslation } from "react-i18next";
import { imApi, type CollaborationTaskStatus } from "../../api/modules/im";
import Markdown from "../../components/Markdown/LazyMarkdown";
import { publicUrl } from "../../utils/publicUrl";
import { codexChatPath } from "../Codex/codexChat";
import TaskConversation from "./TaskConversation";
import type { GroupAnswerTarget } from "./taskNavigation";

export function waitingForReply(status: CollaborationTaskStatus) {
  return [
    "queued",
    "running",
    "tool",
    "command",
    "editing",
    "writing",
  ].includes(status);
}

/** A pending answer or a saved result from before group replies had task IDs. */
export function FocusedTaskAnswer({
  target,
  readOnly,
}: {
  target: GroupAnswerTarget;
  readOnly?: boolean;
}) {
  const { t } = useTranslation();
  const [task, setTask] = useState(target.task);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const row = await imApi.taskAnswer(
          target.room.discussion_id,
          target.task.task_id,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setTask(row);
        setFailed(false);
        if (waitingForReply(row.status)) timer = setTimeout(read, 1500);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [target]);
  return (
    <section>
      <strong>
        {t("codexHub.collaboration.title")} · @{task.recipient}
      </strong>
      <p>{task.instruction}</p>
      {failed ? (
        <Alert
          type="warning"
          message={t("codexHub.collaboration.progress.loadFailed")}
        />
      ) : (
        <>
          <Typography.Text type="secondary">
            {t("codexHub.collaboration.progress." + task.status)}
          </Typography.Text>
          {task.result && <Markdown content={task.result} />}
          {task.execution && (
            <a
              href={publicUrl(
                codexChatPath(task.execution.node, task.execution.thread),
              )}
              target="_blank"
              rel="noreferrer"
            >
              {t("codexHub.collaboration.progress.openExecution")}
            </a>
          )}
          {!readOnly && (
            <TaskConversation
              discussionId={target.room.discussion_id}
              task={task}
            />
          )}
        </>
      )}
    </section>
  );
}
