import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Flex,
  Form,
  Input,
  List,
  Popconfirm,
  Select,
  Switch,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { Pencil, Plus, RadioTower, RefreshCw, Trash2 } from "lucide-react";
import {
  codexChannelsApi,
  type CodexChannel,
  type CodexChannelSettings,
} from "../../../api/modules/codexChannels";
import { codexHubApi, type CodexNode } from "../../../api/modules/codexHub";

export default function CodexChannelsPanel() {
  const { t } = useTranslation();
  const label = (key: string) => t(`channels.codex.${key}`);
  const [rows, setRows] = useState<CodexChannel[]>([]);
  const [nodes, setNodes] = useState<CodexNode[]>([]);
  const [editing, setEditing] = useState<CodexChannel | null>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [probing, setProbing] = useState<string>();
  const [feedback, setFeedback] = useState<{ key: string; ok: boolean }>();
  const [formError, setFormError] = useState(false);
  const [form] = Form.useForm<CodexChannelSettings>();
  const scope = Form.useWatch("session_scope", form);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [channels, machines] = await Promise.all([
        codexChannelsApi.list(),
        codexHubApi.listBots(),
      ]);
      setRows(channels);
      setNodes(
        machines.filter(
          (node) => node.access === "operate" && node.kind !== "claude",
        ),
      );
    } catch {
      setFeedback({ key: "loadError", ok: false });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const open = (row: CodexChannel | null) => {
    setEditing(row);
    setFormError(false);
  };

  const save = async (values: CodexChannelSettings) => {
    setSaving(true);
    setFormError(false);
    try {
      await codexChannelsApi.save(
        {
          ...values,
          secret: values.secret?.trim() || undefined,
          fixed_thread_id:
            values.session_scope === "fixed" ? values.fixed_thread_id : null,
          allowed_groups: values.allowed_groups ?? [],
        },
        editing?.channel_id,
      );
      setEditing(undefined);
      setFeedback(undefined);
      await reload();
    } catch {
      setFormError(true);
    } finally {
      setSaving(false);
    }
  };

  const probe = async (row: CodexChannel) => {
    setProbing(row.channel_id);
    try {
      const result = await codexChannelsApi.test(row.channel_id);
      setFeedback({
        ok: result.ok && result.node_online,
        key: result.ok
          ? result.node_online
            ? "testOk"
            : "offline"
          : "testFailed",
      });
      await reload();
    } catch {
      setFeedback({ ok: false, key: "testFailed" });
    } finally {
      setProbing(undefined);
    }
  };

  const remove = async (row: CodexChannel) => {
    try {
      await codexChannelsApi.remove(row.channel_id);
      setFeedback(undefined);
      await reload();
    } catch {
      setFeedback({ ok: false, key: "deleteError" });
    }
  };

  return (
    <Flex vertical gap="middle" style={{ overflow: "auto", padding: 16 }}>
      <Flex align="center" justify="space-between" wrap gap="small">
        <Typography.Title level={5} style={{ margin: 0 }}>
          {label("wecom")}
        </Typography.Title>
        <Flex gap="small">
          <Tooltip title={label("refresh")}>
            <Button
              aria-label={label("refresh")}
              icon={<RefreshCw size={15} />}
              disabled={loading}
              onClick={() => void reload()}
            />
          </Tooltip>
          <Button
            type="primary"
            disabled={loading || nodes.length === 0}
            icon={<Plus size={16} />}
            onClick={() => open(null)}
          >
            {label("add")}
          </Button>
        </Flex>
      </Flex>
      {feedback && (
        <Alert
          showIcon
          type={feedback.ok ? "success" : "warning"}
          message={label(feedback.key)}
          closable
          onClose={() => setFeedback(undefined)}
        />
      )}
      <List
        loading={loading}
        dataSource={rows}
        rowKey="channel_id"
        locale={{
          emptyText: (
            <Empty description={label(nodes.length ? "empty" : "noNodes")} />
          ),
        }}
        renderItem={(row) => (
          <List.Item>
            <Flex
              align="center"
              justify="space-between"
              wrap
              gap="middle"
              style={{ width: "100%", minWidth: 0 }}
            >
              <Flex
                vertical
                gap={4}
                style={{ minWidth: 0, overflowWrap: "anywhere" }}
              >
                <Typography.Text strong>{row.name}</Typography.Text>
                <Typography.Text type="secondary">
                  {nodes.find((node) => node.node_id === row.node_id)?.name ??
                    row.node_id}{" "}
                  · {label(row.session_scope)}
                </Typography.Text>
              </Flex>
              <Flex align="center" wrap gap={4}>
                <Tag
                  color={
                    row.enabled && row.connected && row.node_online
                      ? "success"
                      : "default"
                  }
                >
                  {label(
                    !row.enabled
                      ? "disabled"
                      : !row.connected
                      ? "disconnected"
                      : !row.node_online
                      ? "offline"
                      : "connected",
                  )}
                </Tag>
                <Tooltip title={label("test")}>
                  <Button
                    type="text"
                    aria-label={label("test")}
                    loading={probing === row.channel_id}
                    icon={<RadioTower size={16} />}
                    onClick={() => void probe(row)}
                  />
                </Tooltip>
                <Tooltip title={label("edit")}>
                  <Button
                    type="text"
                    aria-label={label("edit")}
                    icon={<Pencil size={16} />}
                    onClick={() => open(row)}
                  />
                </Tooltip>
                <Popconfirm
                  title={label("confirmDelete")}
                  okButtonProps={{ danger: true }}
                  onConfirm={() => remove(row)}
                >
                  <Button
                    type="text"
                    danger
                    title={label("delete")}
                    aria-label={label("delete")}
                    icon={<Trash2 size={16} />}
                  />
                </Popconfirm>
              </Flex>
            </Flex>
          </List.Item>
        )}
      />
      <Drawer
        open={editing !== undefined}
        destroyOnHidden
        width={480}
        styles={{ wrapper: { maxWidth: "100vw" } }}
        title={label(editing ? "edit" : "add")}
        onClose={() => {
          if (!saving) setEditing(undefined);
        }}
        extra={
          <Button type="primary" loading={saving} onClick={() => form.submit()}>
            {label("save")}
          </Button>
        }
      >
        {formError && (
          <Alert
            type="error"
            showIcon
            message={label("saveError")}
            style={{ marginBottom: 16 }}
          />
        )}
        <Form
          form={form}
          preserve={false}
          layout="vertical"
          initialValues={
            editing ?? {
              enabled: true,
              session_scope: "group",
              allowed_users: [],
              allowed_groups: [],
            }
          }
          onFinish={(values) => void save(values)}
        >
          <Form.Item
            name="name"
            label={label("name")}
            rules={[{ required: true, whitespace: true }]}
          >
            <Input maxLength={80} />
          </Form.Item>
          <Form.Item
            name="node_id"
            label={label("machine")}
            rules={[{ required: true }]}
          >
            <Select
              options={nodes.map((node) => ({
                value: node.node_id,
                label: node.name,
              }))}
            />
          </Form.Item>
          <Form.Item
            name="bot_id"
            label={label("botId")}
            rules={[{ required: true, whitespace: true }]}
          >
            <Input autoComplete="off" />
          </Form.Item>
          <Form.Item
            name="secret"
            label={label("secret")}
            rules={[{ required: !editing, whitespace: true }]}
          >
            <Input.Password
              autoComplete="new-password"
              placeholder={editing ? label("keepSecret") : undefined}
            />
          </Form.Item>
          <Form.Item
            name="session_scope"
            label={label("scope")}
            rules={[{ required: true }]}
          >
            <Select
              options={["group", "user", "fixed"].map((key) => ({
                value: key,
                label: label(key),
              }))}
            />
          </Form.Item>
          {scope === "fixed" && (
            <Form.Item
              name="fixed_thread_id"
              label={label("thread")}
              rules={[{ required: true, whitespace: true }]}
            >
              <Input />
            </Form.Item>
          )}
          <Form.Item
            name="allowed_users"
            label={label("users")}
            rules={[{ required: true, type: "array", min: 1 }]}
          >
            <Select mode="tags" tokenSeparators={[",", " ", "，"]} />
          </Form.Item>
          <Form.Item name="allowed_groups" label={label("groups")}>
            <Select mode="tags" tokenSeparators={[",", " ", "，"]} />
          </Form.Item>
          <Form.Item
            name="enabled"
            label={label("enabled")}
            valuePropName="checked"
          >
            <Switch />
          </Form.Item>
        </Form>
      </Drawer>
    </Flex>
  );
}
