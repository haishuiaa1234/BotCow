import { useEffect, useState } from "react";
import {
  Alert,
  Empty,
  List,
  Pagination,
  Progress,
  Space,
  Tag,
  Typography,
} from "antd";
import { ListChecks } from "lucide-react";
import { useTranslation } from "react-i18next";
import { imApi } from "../../api/modules/im";

import { useServerTimezone } from "../../hooks/useServerTimezone";
import { publicUrl } from "../../utils/publicUrl";
import { formatServerDateTime } from "../../utils/formatMessageTime";

import TaskConversation from "./TaskConversation";
import styles from "./index.module.less";

export default function CollaborationProgress({
  threadId,
  discussionId,
}: {
  threadId: string | null;
  discussionId?: string;
}) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const [snapshot, setSnapshot] = useState<Awaited<
    ReturnType<typeof imApi.collaborationTasks>
  > | null>(null);
  const [room, setRoom] = useState(discussionId);
  const [failed, setFailed] = useState(false);

  const [page, setPage] = useState(1);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    if (!threadId) return;
    const thread = threadId;
    let id = discussionId;
    async function refresh() {
      try {
        id ??= (await imApi.findDiscussion("codex_collaboration", thread))
          ?.discussion_id;
        if (controller.signal.aborted) return;
        if (!id) {
          setSnapshot({ total: 0, completed: 0, tasks: [] });
          setFailed(false);
          return;
        }
        setRoom(id);
        const rows = await imApi.collaborationTasks(
          id,
          10,
          (page - 1) * 10,
          controller.signal,
        );
        if (!controller.signal.aborted) {
          setSnapshot(rows);
          setFailed(false);
        }
      } catch {
        if (!controller.signal.aborted) {
          setSnapshot(null);
          setFailed(true);
        }
      } finally {
        if (!controller.signal.aborted)
          timer = setTimeout(refresh, id ? 2500 : 10000);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [threadId, discussionId, page]);

  const { total = 0, completed = 0, tasks = [] } = snapshot ?? {};
  const title = t("codexHub.collaboration.progress.title");
  return (
    <aside className={styles.taskPanel} aria-label={title}>
      <div className={styles.dockHead}>
        <ListChecks size={15} />
        <Typography.Text strong>{title}</Typography.Text>
        {snapshot && (
          <Typography.Text type="secondary">
            {completed}/{total}
          </Typography.Text>
        )}
      </div>
      <div className={styles.taskList}>
        {failed ? (
          <Alert
            type="warning"
            showIcon
            message={t("codexHub.collaboration.progress.loadFailed")}
          />
        ) : (
          <List
            loading={!!threadId && snapshot === null}
            dataSource={tasks}
            pagination={false}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={t("codexHub.collaboration.progress.empty")}
                />
              ),
            }}
            renderItem={(task) => (
              <List.Item key={task.task_id}>
                <div style={{ width: "100%", overflowWrap: "anywhere" }}>
                  <Space wrap>
                    <Typography.Text strong>{task.recipient}</Typography.Text>
                    <Tag
                      color={
                        task.status === "completed"
                          ? "green"
                          : task.status === "failed"
                          ? "red"
                          : "blue"
                      }
                    >
                      {t(`codexHub.collaboration.progress.${task.status}`)}
                    </Tag>
                    <Typography.Text type="secondary">
                      {formatServerDateTime(task.created_at, timeZone)}
                    </Typography.Text>
                  </Space>
                  <div>{task.instruction}</div>
                  {task.steps_total > 0 && (
                    <Progress
                      size="small"
                      percent={Math.round(
                        (task.steps_done / task.steps_total) * 100,
                      )}
                      format={() => `${task.steps_done}/${task.steps_total}`}
                    />
                  )}
                  {task.execution && (
                    <Typography.Link
                      target="_blank"
                      rel="noopener noreferrer"
                      href={publicUrl(
                        `/workbench/codex?${new URLSearchParams(
                          task.execution,
                        )}`,
                      )}
                    >
                      {t("codexHub.collaboration.progress.openExecution")}
                    </Typography.Link>
                  )}
                  {task.result && (
                    <Typography.Paragraph
                      type="secondary"
                      style={{ whiteSpace: "pre-wrap", marginBottom: 0 }}
                      ellipsis={{
                        rows: 3,
                        expandable: true,
                        symbol: t("codexHub.collaboration.progress.expand"),
                      }}
                    >
                      {task.result}
                    </Typography.Paragraph>
                  )}
                  {room && <TaskConversation discussionId={room} task={task} />}
                </div>
              </List.Item>
            )}
          />
        )}
        {total > 10 && (
          <Pagination
            size="small"
            current={page}
            pageSize={10}
            total={total}
            showSizeChanger={false}
            onChange={setPage}
          />
        )}
      </div>
    </aside>
  );
}
