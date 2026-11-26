import { useState } from "react";
import { useRequest } from "ahooks";
import {
  Alert,
  Button,
  Empty,
  Modal,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from "antd";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { openBotTask } from "../Codex/codexChat";
import type { ExpertQuestionBody } from "../../api/modules/im";
import {
  responsibleApi as api,
  type AssignedTask,
} from "../../api/modules/taskCenter";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { message } from "@/utils/antdMessage";
import { apiErrorMessage } from "../../utils/apiError";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { ExpertQuestion } from "../Codex/ExpertQuestions";

const STATUS_COLORS: Record<string, string> = {
  running: "processing",
  completed: "success",
  failed: "error",
  interrupted: "warning",
  needs_input: "warning",
};

function TaskStatus({ status }: { status: string }) {
  const { t } = useTranslation();
  return (
    <Tag color={STATUS_COLORS[status] ?? "default"}>
      {t("codexHub.collaboration.progress." + status)}
    </Tag>
  );
}

/**
 * The task's conversation, shown with the same card as in the workbench.
 * With `nodeId` it is a read-only view of a task on that Codex machine.
 */
export function AssignedConversation({
  id,
  nodeId,
  close,
}: {
  id: string;
  nodeId?: string;
  close: () => void;
}) {
  const { t } = useTranslation();
  const [running, setRunning] = useState(true);
  const load = () => (nodeId ? api.nodeTask(nodeId, id) : api.task(id));
  const { data, error, refresh } = useRequest(load, {
    pollingInterval: running ? 2000 : 0,
    pollingWhenHidden: false,
    onSuccess: (task) =>
      setRunning(task.history.some((turn) => turn.status === "running")),
  });
  async function ask(body: ExpertQuestionBody) {
    try {
      await api.reply(id, body.question);
      setRunning(true);
      refresh();
      return true;
    } catch (cause) {
      message.error(apiErrorMessage(cause, t("taskCenter.replyFailed"), t));
      return false;
    }
  }
  return (
    <Modal
      open
      width={760}
      footer={null}
      onCancel={close}
      title={
        data
          ? `${t("taskCenter.targetKind." + data.target_kind)} · ${
              data.target_name
            }`
          : t("taskCenter.details")
      }
    >
      {error && (
        <Alert
          type="error"
          showIcon
          message={apiErrorMessage(error, t("taskCenter.failedRequest"), t)}
        />
      )}
      {!data && !error && <Spin />}
      {data && (
        <Space direction="vertical" style={{ width: "100%" }}>
          <Typography.Text type="secondary">
            {t("taskCenter.source." + data.source)}
            {data.asker_name &&
              ` · ${t("taskCenter.asker")}: ${data.asker_name}`}
          </Typography.Text>
          {data.source === "collaboration" && (
            <Alert
              type="info"
              showIcon
              message={t("taskCenter.collaborationHint")}
            />
          )}
          {data.history.length > 0 && (
            <ExpertQuestion
              turns={data.history}
              ask={nodeId ? undefined : ask}
            />
          )}
        </Space>
      )}
    </Modal>
  );
}

export default function AssignedTasks() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const timezone = useServerTimezone();
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string>();
  const size = 20;
  const { data, error, loading, refresh } = useRequest(
    () => api.tasks(page, size),
    { refreshDeps: [page], pollingInterval: 5000, pollingWhenHidden: false },
  );
  const time = (value: number | null) =>
    value ? formatServerDateTime(value, timezone) : "-";
  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      <Typography.Text type="secondary">
        {t("taskCenter.assignedHelp")}
      </Typography.Text>
      {error && (
        <Alert
          type="error"
          showIcon
          message={apiErrorMessage(error, t("taskCenter.failedRequest"), t)}
          action={
            <Button size="small" onClick={refresh}>
              {t("taskCenter.refresh")}
            </Button>
          }
        />
      )}
      <Table<AssignedTask>
        rowKey="task_id"
        loading={loading && !data}
        dataSource={data?.items}
        scroll={{ x: 760 }}
        pagination={{
          current: page,
          pageSize: size,
          total: data?.total ?? 0,
          onChange: setPage,
          showSizeChanger: false,
        }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t("taskCenter.noAssigned")}
            />
          ),
        }}
        columns={[
          {
            title: t("taskCenter.assignedTask"),
            render: (_, r) => (
              <Button
                type="link"
                style={{
                  padding: 0,
                  height: "auto",
                  textAlign: "start",
                  whiteSpace: "normal",
                }}
                onClick={() => {
                  if (r.node_id && r.thread_id) {
                    void openBotTask(
                      r.node_id,
                      r.thread_id,
                      r.source,
                      navigate,
                    );
                  } else setOpen(r.task_id);
                }}
              >
                <Typography.Paragraph
                  ellipsis={{ rows: 2 }}
                  style={{ margin: 0, color: "inherit" }}
                >
                  {r.source_restricted
                    ? t("sessionSharing.noAccess")
                    : r.question}
                </Typography.Paragraph>
              </Button>
            ),
          },
          {
            title: t("taskCenter.assignedTarget"),
            render: (_, r) => (
              <Tag>
                {t("taskCenter.targetKind." + r.target_kind)} · {r.target_name}
              </Tag>
            ),
          },
          {
            title: t("taskCenter.asker"),
            render: (_, r) => (
              <>
                {r.asker_name ?? "-"}
                <br />
                <Typography.Text type="secondary">
                  {t("taskCenter.source." + r.source)}
                </Typography.Text>
              </>
            ),
          },
          {
            title: t("taskCenter.state"),
            render: (_, r) => <TaskStatus status={r.status} />,
          },
          { title: t("taskCenter.turns"), dataIndex: "turns", width: 70 },
          {
            title: t("taskCenter.lastActive"),
            render: (_, r) => time(r.updated_at ?? r.created_at),
          },
        ]}
      />
      {open && (
        <AssignedConversation
          key={open}
          id={open}
          close={() => {
            setOpen(undefined);
            refresh();
          }}
        />
      )}
    </Space>
  );
}
