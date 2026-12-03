import { useMemo, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Empty,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
  message,
} from "antd";
import { Database, Play, Rocket, ShieldCheck } from "lucide-react";
import { useRequest } from "ahooks";
import { useTranslation } from "react-i18next";
import { useAgent } from "../../context/AgentContext";
import PageShell from "../../layouts/PageShell";
import { mcpToolboxApi, ToolboxTool } from "../../api/modules/mcpToolbox";
import { getApiUrl } from "../../api/config";
import { apiErrorMessage } from "../../utils/apiError";
import styles from "./index.module.less";

export default function McpToolboxPage() {
  const { t } = useTranslation();
  const { agents } = useAgent();
  const [activeTool, setActiveTool] = useState<ToolboxTool | null>(null);
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const tools = useRequest(mcpToolboxApi.tools);
  const sources = useRequest(mcpToolboxApi.sources);
  const instances = useRequest(mcpToolboxApi.instances);
  const publications = useRequest(mcpToolboxApi.publications);
  const [form] = Form.useForm();
  const [instanceForm] = Form.useForm();
  const [sourceForm] = Form.useForm();
  const [bindingForm] = Form.useForm();

  const sourceOptions = useMemo(
    () =>
      (sources.data ?? []).map((item) => ({
        label: item.name,
        value: item.source_id,
      })),
    [sources.data],
  );

  async function saveTool(values: {
    source_id: string;
    name: string;
    description: string;
    sql: string;
    parameters: string;
  }) {
    try {
      const parameters = values.parameters.trim()
        ? JSON.parse(values.parameters)
        : {};
      const created = await mcpToolboxApi.createTool({ ...values, parameters });
      setActiveTool(created);
      await tools.refresh();
      message.success(t("mcpToolbox.saved"));
    } catch (error) {
      message.error(apiErrorMessage(error, t("mcpToolbox.failed"), t));
    }
  }

  async function validate() {
    if (!activeTool) return;
    try {
      await mcpToolboxApi.validateTool(activeTool.tool_id);
      message.success(t("mcpToolbox.valid"));
    } catch (error) {
      message.error(apiErrorMessage(error, t("mcpToolbox.failed"), t));
    }
  }

  async function createInstance(values: {
    name: string;
    mode: "managed" | "external";
    endpoint?: string;
  }) {
    try {
      await mcpToolboxApi.createInstance(values);
      await instances.refresh();
      message.success(t("mcpToolbox.created"));
      instanceForm.resetFields();
    } catch (error) {
      message.error(apiErrorMessage(error, t("mcpToolbox.failed"), t));
    }
  }

  async function createSource(values: {
    instance_id: string;
    name: string;
    database_type: string;
    dsn: string;
  }) {
    try {
      await mcpToolboxApi.createSource(values);
      await sources.refresh();
      message.success(t("mcpToolbox.created"));
      sourceForm.resetFields();
    } catch (error) {
      message.error(apiErrorMessage(error, t("mcpToolbox.failed"), t));
    }
  }

  async function startInstance(id: string) {
    try {
      const result = await mcpToolboxApi.startInstance(id);
      await instances.refresh();
      message[result.state === "running" ? "success" : "warning"](
        result.error || result.state,
      );
    } catch (error) {
      message.error(apiErrorMessage(error, t("mcpToolbox.failed"), t));
    }
  }

  async function bindAgent(values: {
    publication_id: string;
    agent_id: string;
  }) {
    try {
      await mcpToolboxApi.bindAgent(values.publication_id, values.agent_id);
      message.success(t("mcpToolbox.bound"));
      bindingForm.resetFields();
    } catch (error) {
      message.error(apiErrorMessage(error, t("mcpToolbox.failed"), t));
    }
  }

  async function publish() {
    if (!activeTool) return;
    try {
      const result = await mcpToolboxApi.publish(activeTool.tool_id);
      await publications.refresh();
      setIssuedToken(result.token);
    } catch (error) {
      message.error(apiErrorMessage(error, t("mcpToolbox.failed"), t));
    }
  }

  return (
    <PageShell title={t("nav.mcpToolbox")} subtitle={t("mcpToolbox.subtitle")}>
      <Modal
        title={t("mcpToolbox.published")}
        open={issuedToken !== null}
        onCancel={() => setIssuedToken(null)}
        onOk={() => setIssuedToken(null)}
      >
        <Typography.Paragraph copyable style={{ overflowWrap: "anywhere" }}>
          {issuedToken}
        </Typography.Paragraph>
      </Modal>
      <Tabs
        items={[
          {
            key: "tools",
            label: (
              <span>
                <Rocket size={14} /> {t("mcpToolbox.tools")}
              </span>
            ),
            children: (
              <div className={styles.layout}>
                <Card
                  title={t("mcpToolbox.toolList")}
                  extra={<ShieldCheck size={18} />}
                >
                  <Table
                    rowKey="tool_id"
                    size="small"
                    loading={tools.loading}
                    dataSource={tools.data ?? []}
                    pagination={false}
                    onRow={(row) => ({ onClick: () => setActiveTool(row) })}
                    columns={[
                      { title: t("mcpToolbox.name"), dataIndex: "name" },
                      {
                        title: t("mcpToolbox.status"),
                        dataIndex: "status",
                        render: (value: string) => (
                          <Tag className={styles.status}>{value}</Tag>
                        ),
                      },
                    ]}
                    locale={{
                      emptyText: (
                        <Empty
                          image={Empty.PRESENTED_IMAGE_SIMPLE}
                          description={t("mcpToolbox.empty")}
                        />
                      ),
                    }}
                  />
                </Card>
                <Card
                  title={
                    activeTool ? t("mcpToolbox.edit") : t("mcpToolbox.newTool")
                  }
                >
                  <Form
                    form={form}
                    layout="vertical"
                    onFinish={saveTool}
                    initialValues={{ parameters: "{}" }}
                  >
                    <Form.Item
                      name="source_id"
                      label={t("mcpToolbox.source")}
                      rules={[{ required: true }]}
                    >
                      <Select options={sourceOptions} />
                    </Form.Item>
                    <Form.Item
                      name="name"
                      label={t("mcpToolbox.name")}
                      rules={[{ required: true }]}
                    >
                      <Input />
                    </Form.Item>
                    <Form.Item
                      name="description"
                      label={t("mcpToolbox.description")}
                    >
                      <Input />
                    </Form.Item>
                    <Form.Item
                      name="sql"
                      label="SQL"
                      rules={[{ required: true }]}
                    >
                      <Input.TextArea
                        className={styles.editor}
                        placeholder="SELECT ... WHERE id = :id"
                      />
                    </Form.Item>
                    <Form.Item
                      name="parameters"
                      label={t("mcpToolbox.parameters")}
                    >
                      <Input.TextArea
                        rows={4}
                        placeholder='{"id":{"type":"string"}}'
                      />
                    </Form.Item>
                    <Space wrap>
                      <Button htmlType="submit" type="primary">
                        {t("mcpToolbox.save")}
                      </Button>
                      <Button
                        icon={<ShieldCheck size={15} />}
                        onClick={validate}
                        disabled={!activeTool}
                      >
                        {t("mcpToolbox.validate")}
                      </Button>
                      <Button
                        icon={<Play size={15} />}
                        onClick={publish}
                        disabled={!activeTool}
                      >
                        {t("mcpToolbox.publish")}
                      </Button>
                    </Space>
                  </Form>
                </Card>
              </div>
            ),
          },
          {
            key: "sources",
            label: (
              <span>
                <Database size={14} /> {t("mcpToolbox.sources")}
              </span>
            ),
            children: (
              <Space direction="vertical" size={16} style={{ width: "100%" }}>
                <Alert
                  type="info"
                  showIcon
                  message={t("mcpToolbox.dockerNote")}
                />
                <Card title={t("mcpToolbox.instance")}>
                  <Form
                    form={instanceForm}
                    layout="inline"
                    onFinish={createInstance}
                  >
                    <Form.Item name="name" rules={[{ required: true }]}>
                      <Input placeholder={t("mcpToolbox.name")} />
                    </Form.Item>
                    <Form.Item name="mode" initialValue="managed">
                      <Select
                        style={{ width: 140 }}
                        options={[
                          { label: t("mcpToolbox.managed"), value: "managed" },
                          {
                            label: t("mcpToolbox.external"),
                            value: "external",
                          },
                        ]}
                      />
                    </Form.Item>
                    <Form.Item name="endpoint">
                      <Input placeholder="MCP URL (external)" />
                    </Form.Item>
                    <Button htmlType="submit" type="primary">
                      {t("mcpToolbox.createInstance")}
                    </Button>
                  </Form>
                  <Table
                    rowKey="instance_id"
                    size="small"
                    loading={instances.loading}
                    dataSource={instances.data ?? []}
                    pagination={false}
                    columns={[
                      { title: t("mcpToolbox.name"), dataIndex: "name" },
                      {
                        title: t("mcpToolbox.status"),
                        dataIndex: "status",
                        render: (value: string) => <Tag>{value}</Tag>,
                      },
                      {
                        title: t("mcpToolbox.actions"),
                        render: (_, row) => (
                          <Button
                            size="small"
                            onClick={() => startInstance(row.instance_id)}
                          >
                            {t("mcpToolbox.start")}
                          </Button>
                        ),
                      },
                    ]}
                  />
                </Card>
                <Card title={t("mcpToolbox.source")}>
                  <Form
                    form={sourceForm}
                    layout="inline"
                    onFinish={createSource}
                  >
                    <Form.Item name="instance_id" rules={[{ required: true }]}>
                      <Select
                        style={{ width: 180 }}
                        placeholder={t("mcpToolbox.instance")}
                        options={(instances.data ?? []).map((item) => ({
                          label: item.name,
                          value: item.instance_id,
                        }))}
                      />
                    </Form.Item>
                    <Form.Item name="name" rules={[{ required: true }]}>
                      <Input placeholder={t("mcpToolbox.name")} />
                    </Form.Item>
                    <Form.Item name="database_type" initialValue="postgres">
                      <Select
                        style={{ width: 140 }}
                        options={[
                          { label: "PostgreSQL", value: "postgres" },
                          { label: "MySQL", value: "mysql" },
                          { label: "SQLite", value: "sqlite" },
                        ]}
                      />
                    </Form.Item>
                    <Form.Item name="dsn" rules={[{ required: true }]}>
                      <Input.Password placeholder="DSN" />
                    </Form.Item>
                    <Button htmlType="submit">
                      {t("mcpToolbox.createSource")}
                    </Button>
                  </Form>
                </Card>
              </Space>
            ),
          },
          {
            key: "publications",
            label: t("mcpToolbox.publications"),
            children: (
              <Space direction="vertical" style={{ width: "100%" }}>
                <Table
                  rowKey="publication_id"
                  loading={publications.loading}
                  dataSource={publications.data ?? []}
                  expandable={{
                    expandedRowRender: (row) => (
                      <Space direction="vertical">
                        {(["mcp", "run"] as const).map((kind) => (
                          <Typography.Paragraph
                            key={kind}
                            copyable
                            style={{
                              overflowWrap: "anywhere",
                              marginBottom: 0,
                            }}
                          >
                            {
                              new URL(
                                getApiUrl(
                                  `/v1/mcp-toolbox/${encodeURIComponent(
                                    row.publication_id,
                                  )}/${kind}`,
                                ),
                                window.location.origin,
                              ).href
                            }
                          </Typography.Paragraph>
                        ))}
                      </Space>
                    ),
                  }}
                  columns={[
                    { title: t("mcpToolbox.name"), dataIndex: "name" },
                    { title: t("mcpToolbox.version"), dataIndex: "version" },
                  ]}
                />
                <Card title={t("mcpToolbox.bindAgent")}>
                  <Form form={bindingForm} layout="inline" onFinish={bindAgent}>
                    <Form.Item
                      name="publication_id"
                      rules={[{ required: true }]}
                    >
                      <Select
                        style={{ width: 240 }}
                        placeholder={t("mcpToolbox.publication")}
                        options={(publications.data ?? []).map((item) => ({
                          label: `${item.name ?? item.tool_id} v${
                            item.version
                          }`,
                          value: item.publication_id,
                        }))}
                      />
                    </Form.Item>
                    <Form.Item name="agent_id" rules={[{ required: true }]}>
                      <Select
                        style={{ width: 220 }}
                        placeholder="Agent"
                        options={agents
                          .filter(
                            (agent) =>
                              agent.is_owner &&
                              !agent.is_shared &&
                              agent.kind !== "team",
                          )
                          .map((agent) => ({
                            label: agent.name,
                            value: agent.agent_id,
                          }))}
                      />
                    </Form.Item>
                    <Button htmlType="submit" type="primary">
                      {t("mcpToolbox.bind")}
                    </Button>
                  </Form>
                </Card>
              </Space>
            ),
          },
        ]}
      />
    </PageShell>
  );
}
