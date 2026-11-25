import { useState } from "react";
import { useRequest } from "ahooks";
import {
  Alert,
  Button,
  Card,
  Drawer,
  Empty,
  Form,
  Input,
  Modal,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from "antd";
import { GitPullRequestArrow, ListChecks, Plus, UserCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import {
  taskCenterApi as api,
  type Status,
  type Workflow,
} from "../../api/modules/taskCenter";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import PageShell from "../../layouts/PageShell";
import { apiErrorMessage } from "../../utils/apiError";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import AssignedTasks from "./Assigned";
import WorkflowEditor from "./WorkflowEditor";

function StatusTag({ status }: { status: Status }) {
  const { t } = useTranslation();
  const colors = {
    queued: "default",
    running: "processing",
    completed: "success",
    failed: "error",
    interrupted: "warning",
    skipped: "default",
  };
  return <Tag color={colors[status]}>{t("taskCenter.status." + status)}</Tag>;
}

function Failure({ error, retry }: { error: unknown; retry?: () => void }) {
  const { t } = useTranslation();
  return (
    <Alert
      type="error"
      showIcon
      message={apiErrorMessage(error, t("taskCenter.failedRequest"), t)}
      action={
        retry && (
          <Button size="small" onClick={retry}>
            {t("taskCenter.refresh")}
          </Button>
        )
      }
    />
  );
}

function RunDetails({ id, close }: { id: string; close: () => void }) {
  const { t } = useTranslation();
  const [finished, setFinished] = useState(false);
  const { data, error, refresh } = useRequest(() => api.run(id), {
    pollingInterval: finished ? 0 : 3000,
    pollingWhenHidden: false,
    onSuccess: (run) =>
      setFinished(!["running", "queued"].includes(run.status)),
  });
  return (
    <Drawer
      open
      onClose={close}
      width={560}
      title={data?.name ?? t("taskCenter.details")}
    >
      {error && <Failure error={error} retry={refresh} />}
      {!data && !error && <Spin />}
      {data && (
        <Space direction="vertical" size="middle" style={{ width: "100%" }}>
          <Space wrap>
            <StatusTag status={data.status} />
            <Typography.Text copyable>
              {data.business_id || data.run_id}
            </Typography.Text>
          </Space>
          {data.input && (
            <Card size="small" title={t("taskCenter.input")}>
              <Output text={data.input} />
            </Card>
          )}
          {data.steps.map((s, i) => (
            <Card
              key={i}
              size="small"
              title={t("taskCenter.step", { number: i + 1 }) + " · " + s.name}
              extra={<StatusTag status={s.status} />}
            >
              <Typography.Text type="secondary">
                {t("taskCenter.kind." + s.kind)} · {s.target_name}
              </Typography.Text>
              <Output text={s.template} />
              {s.result && (
                <>
                  <Typography.Text strong>
                    {t("taskCenter.output")}
                  </Typography.Text>
                  <Output text={s.result} />
                </>
              )}
              {s.error && <Alert type="error" message={s.error} />}
            </Card>
          ))}
        </Space>
      )}
    </Drawer>
  );
}

function Output({ text }: { text: string }) {
  return (
    <pre
      style={{
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
        maxHeight: 280,
        overflow: "auto",
      }}
    >
      {text}
    </pre>
  );
}

function Runs({ show }: { show: (id: string) => void }) {
  const { t } = useTranslation();
  const timezone = useServerTimezone();
  const [page, setPage] = useState(1);
  const size = 20;
  const { data, error, loading, refresh } = useRequest(
    () => api.runs(page, size),
    { refreshDeps: [page], pollingInterval: 5000, pollingWhenHidden: false },
  );
  return (
    <>
      {error && <Failure error={error} retry={refresh} />}
      <Table
        rowKey="run_id"
        loading={loading && !data}
        dataSource={data?.items}
        scroll={{ x: 700 }}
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
              description={t("taskCenter.noRuns")}
            />
          ),
        }}
        columns={[
          {
            title: t("taskCenter.task"),
            render: (_, r) => (
              <>
                <Button
                  style={{ padding: 0 }}
                  type="link"
                  onClick={() => show(r.run_id)}
                >
                  {r.name}
                </Button>
                <br />
                <Typography.Text type="secondary">
                  {r.business_id || r.run_id}
                </Typography.Text>
              </>
            ),
          },
          {
            title: t("taskCenter.executor"),
            render: (_, r) => (
              <Space size={[0, 4]} wrap>
                {Array.from(
                  new Map(
                    r.targets.map((v) => [v.kind + ":" + v.target_id, v]),
                  ).values(),
                ).map((v) => (
                  <Tag key={v.kind + ":" + v.target_id}>
                    {t("taskCenter.kind." + v.kind)} · {v.name}
                  </Tag>
                ))}
              </Space>
            ),
          },
          {
            title: t("taskCenter.state"),
            render: (_, r) => <StatusTag status={r.status} />,
          },
          {
            title: t("taskCenter.progress"),
            render: (_, r) => r.completed_steps + " / " + r.targets.length,
          },
          {
            title: t("taskCenter.dispatchedAt"),
            render: (_, r) => formatServerDateTime(r.created_at, timezone),
          },
        ]}
      />
    </>
  );
}

function DispatchModal({
  workflow,
  close,
  sent,
}: {
  workflow: Workflow;
  close: () => void;
  sent: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [form] = Form.useForm<{ business_id: string; input?: string }>();
  const { loading, error, run } = useRequest(
    async (values: { business_id: string; input?: string }) =>
      api.dispatch(
        workflow.workflow_id,
        values.input ?? "",
        values.business_id.trim(),
      ),
    {
      manual: true,
      onSuccess: (result) => sent(result.run_id),
    },
  );
  return (
    <Modal
      open
      title={t("taskCenter.dispatch") + " · " + workflow.name}
      onCancel={close}
      onOk={() => form.submit()}
      okText={t("taskCenter.dispatch")}
      confirmLoading={loading}
    >
      {error && <Failure error={error} />}
      <Form form={form} layout="vertical" onFinish={run}>
        <Form.Item
          name="business_id"
          label={t("taskCenter.businessId")}
          rules={[
            {
              required: true,
              whitespace: true,
              message: t("taskCenter.required"),
            },
          ]}
        >
          <Input maxLength={160} />
        </Form.Item>
        <Form.Item name="input" label={t("taskCenter.input")}>
          <Input.TextArea rows={4} maxLength={64000} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function Workflows({ sent }: { sent: (id: string) => void }) {
  const { t } = useTranslation();
  const flows = useRequest(api.workflows);
  const targets = useRequest(api.targets);
  const [edit, setEdit] = useState<Workflow | "new">();
  const [dispatch, setDispatch] = useState<Workflow>();
  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      <Button
        type="primary"
        icon={<Plus size={15} />}
        onClick={() => setEdit("new")}
        disabled={!targets.data}
      >
        {t("taskCenter.create")}
      </Button>
      {targets.error && (
        <Failure error={targets.error} retry={targets.refresh} />
      )}
      {flows.error && <Failure error={flows.error} retry={flows.refresh} />}
      <Table
        rowKey="workflow_id"
        loading={flows.loading}
        dataSource={flows.data}
        scroll={{ x: 600 }}
        pagination={{ pageSize: 12, hideOnSinglePage: true }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t("taskCenter.noWorkflows")}
            />
          ),
        }}
        columns={[
          {
            title: t("taskCenter.workflowName"),
            render: (_, w) => (
              <>
                <Typography.Text strong>{w.name}</Typography.Text>
                <br />
                <Typography.Text type="secondary" copyable>
                  {w.workflow_id}
                </Typography.Text>
              </>
            ),
          },
          {
            title: t("taskCenter.sequence"),
            render: (_, w) =>
              w.steps
                .map(
                  (s) => s.name + " (" + t("taskCenter.kind." + s.kind) + ")",
                )
                .join(" → "),
          },
          {
            title: t("taskCenter.actions"),
            render: (_, w) => (
              <Space>
                <Button
                  size="small"
                  disabled={!targets.data}
                  onClick={() => setEdit(w)}
                >
                  {t("taskCenter.edit")}
                </Button>
                <Button size="small" onClick={() => setDispatch(w)}>
                  {t("taskCenter.dispatch")}
                </Button>
              </Space>
            ),
          },
        ]}
      />
      {edit && targets.data && (
        <WorkflowEditor
          workflow={edit === "new" ? undefined : edit}
          targets={targets.data}
          close={() => setEdit(undefined)}
          saved={() => {
            setEdit(undefined);
            flows.refresh();
          }}
        />
      )}
      {dispatch && (
        <DispatchModal
          workflow={dispatch}
          close={() => setDispatch(undefined)}
          sent={sent}
        />
      )}
    </Space>
  );
}

export default function TaskCenterPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const requested = params.get("tab");
  const tab =
    requested === "workflows" || requested === "assigned" ? requested : "runs";
  const run = params.get("run");
  const show = (id: string) => setParams({ run: id });
  return (
    <PageShell
      title={t("nav.taskCenter")}
      pathTabs={{
        value: tab,
        onChange: (value) =>
          setParams(value === "runs" ? {} : { tab: String(value) }),
        options: [
          {
            value: "runs",
            label: t("taskCenter.runs"),
            icon: <ListChecks size={15} />,
          },
          {
            value: "workflows",
            label: t("taskCenter.workflows"),
            icon: <GitPullRequestArrow size={15} />,
          },
          {
            value: "assigned",
            label: t("taskCenter.assigned"),
            icon: <UserCheck size={15} />,
          },
        ],
      }}
    >
      {tab === "runs" && <Runs show={show} />}
      {tab === "workflows" && <Workflows sent={show} />}
      {tab === "assigned" && <AssignedTasks />}
      {tab === "runs" && run && (
        <RunDetails key={run} id={run} close={() => setParams({})} />
      )}
    </PageShell>
  );
}
