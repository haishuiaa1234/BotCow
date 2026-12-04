import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Button,
  Collapse,
  Drawer,
  Flex,
  Form,
  Input,
  Segmented,
  Select,
  Spin,
  Switch,
  Typography,
} from "antd";
import { QRCodeSVG } from "qrcode.react";
import {
  codexChannelsApi,
  type CodexChannel,
  type CodexChannelSettings,
} from "../../../../api/modules/codexChannels";
import type { CodexNode } from "../../../../api/modules/codexHub";

type QrState =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "ready"; authUrl: string; scode: string }
  | { phase: "success"; botId: string }
  | { phase: "error"; reason: string };

export interface CodexChannelDrawerProps {
  open: boolean;
  editing: CodexChannel | null;
  defaultNodeId?: string;
  nodes: CodexNode[];
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}

export default function CodexChannelDrawer({
  open,
  editing,
  defaultNodeId,
  nodes,
  onClose,
  onSaved,
}: CodexChannelDrawerProps) {
  const { t } = useTranslation();
  const label = (key: string, defaultValue?: string) =>
    t(`channels.codex.${key}`, defaultValue ? { defaultValue } : undefined);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState(false);
  const [bindMode, setBindMode] = useState<"qr" | "manual">("qr");
  const [qrState, setQrState] = useState<QrState>({ phase: "idle" });
  const [form] = Form.useForm<CodexChannelSettings>();
  const scope = Form.useWatch("session_scope", form);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const qrSessionRef = useRef(0);
  const handleSaveRef = useRef<(values: CodexChannelSettings) => Promise<void>>(
    async () => undefined,
  );

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    qrSessionRef.current += 1;
  }, []);

  const startQr = useCallback(async () => {
    stopPolling();
    const session = qrSessionRef.current;
    setQrState({ phase: "loading" });
    try {
      const res = await codexChannelsApi.wecomQrcodeGenerate();
      if (session !== qrSessionRef.current) return;
      setQrState({
        phase: "ready",
        authUrl: res.auth_url,
        scode: res.scode,
      });
      pollTimerRef.current = setInterval(async () => {
        try {
          const poll = await codexChannelsApi.wecomQrcodePoll(res.scode);
          if (session !== qrSessionRef.current) return;
          if (poll.status === "success" && poll.bot_id && poll.secret) {
            stopPolling();
            form.setFieldsValue({
              bot_id: poll.bot_id,
              secret: poll.secret,
            });
            setQrState({ phase: "success", botId: poll.bot_id });
            const current = form.getFieldsValue(true) as CodexChannelSettings;
            if (current.node_id && String(current.name ?? "").trim()) {
              void handleSaveRef.current({
                ...current,
                bot_id: poll.bot_id,
                secret: poll.secret,
              });
            }
          } else if (poll.status === "error") {
            stopPolling();
            setQrState({
              phase: "error",
              reason: poll.reason ?? t("channels.qrFailed"),
            });
          }
        } catch {
          // Keep polling on transient network errors.
        }
      }, 2000);
    } catch (err: unknown) {
      if (session !== qrSessionRef.current) return;
      setQrState({
        phase: "error",
        reason: err instanceof Error ? err.message : t("channels.qrFailed"),
      });
    }
  }, [form, stopPolling, t]);

  useEffect(() => {
    if (!open) {
      stopPolling();
      setQrState({ phase: "idle" });
      setFormError(false);
      return;
    }
    if (editing) {
      setBindMode("manual");
      setQrState({ phase: "idle" });
      form.setFieldsValue(editing);
      return;
    }
    const preferredNode =
      nodes.find((n) => n.node_id === defaultNodeId) ??
      (nodes.length === 1 ? nodes[0] : undefined);
    setBindMode("qr");
    form.setFieldsValue({
      enabled: true,
      session_scope: "group",
      node_id: preferredNode?.node_id,
      name: preferredNode ? `${preferredNode.name} · ${label("wecom")}` : "",
      allowed_users: [],
      allowed_groups: [],
    });
    void startQr();
    return () => {
      stopPolling();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing, defaultNodeId]);

  const handleSave = async (values: CodexChannelSettings) => {
    setSaving(true);
    setFormError(false);
    try {
      await codexChannelsApi.save(
        {
          ...values,
          session_scope: values.session_scope ?? "group",
          secret: values.secret?.trim() || undefined,
          fixed_thread_id:
            values.session_scope === "fixed" ? values.fixed_thread_id : null,
          allowed_users: values.allowed_users ?? [],
          allowed_groups: values.allowed_groups ?? [],
        },
        editing?.channel_id,
      );
      stopPolling();
      await onSaved();
      onClose();
    } catch {
      setFormError(true);
    } finally {
      setSaving(false);
    }
  };
  handleSaveRef.current = handleSave;

  return (
    <Drawer
      open={open}
      destroyOnHidden
      width={480}
      styles={{ wrapper: { maxWidth: "100vw" } }}
      title={label(editing ? "edit" : "add")}
      onClose={() => {
        if (!saving) {
          stopPolling();
          onClose();
        }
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
      <Segmented
        block
        value={bindMode}
        onChange={(mode) => {
          const next = mode as "qr" | "manual";
          setBindMode(next);
          if (next === "qr") {
            void startQr();
          } else {
            stopPolling();
          }
        }}
        options={[
          {
            value: "qr",
            label: label("qrBind", "扫码绑定"),
          },
          {
            value: "manual",
            label: label("manualBind", "手动填写"),
          },
        ]}
        style={{ marginBottom: 16 }}
      />
      {bindMode === "qr" && (
        <div
          style={{
            marginBottom: 16,
            padding: 16,
            borderRadius: 8,
            border: "1px solid var(--fn-border-secondary)",
            background: "var(--fn-bg-secondary)",
            textAlign: "center",
          }}
        >
          {qrState.phase === "loading" && (
            <Flex vertical align="center" gap={8} style={{ padding: 24 }}>
              <Spin />
              <Typography.Text type="secondary">
                {t("channels.qrLoading")}
              </Typography.Text>
            </Flex>
          )}
          {qrState.phase === "ready" && (
            <Flex vertical align="center" gap={10}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t("channels.qrStep1")} → {t("channels.qrStep2")} →{" "}
                {t("channels.qrStep3")}
              </Typography.Text>
              <div
                style={{
                  padding: 10,
                  background: "#fff",
                  borderRadius: 8,
                  display: "inline-block",
                }}
              >
                <QRCodeSVG value={qrState.authUrl} size={184} />
              </div>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t("channels.qrScanHint")}
              </Typography.Text>
              <Button size="small" onClick={() => void startQr()}>
                {t("channels.qrRegenerate")}
              </Button>
            </Flex>
          )}
          {qrState.phase === "success" && (
            <Alert
              type="success"
              showIcon
              message={t("channels.wecomQrSuccess")}
              description={`Bot ID: ${qrState.botId}`}
            />
          )}
          {qrState.phase === "error" && (
            <Flex vertical align="center" gap={10}>
              <Alert
                type="error"
                showIcon
                message={qrState.reason}
                style={{ width: "100%", textAlign: "left" }}
              />
              <Button size="small" onClick={() => void startQr()}>
                {t("channels.qrRegenerate")}
              </Button>
            </Flex>
          )}
        </div>
      )}
      <Form
        form={form}
        preserve={false}
        layout="vertical"
        onFinish={(values) => void handleSave(values)}
      >
        <Form.Item
          name="node_id"
          label={label("machine")}
          rules={[{ required: true }]}
        >
          <Select
            disabled={!!defaultNodeId && !editing}
            onChange={(selectedId) => {
              const node = nodes.find((n) => n.node_id === selectedId);
              if (node && !String(form.getFieldValue("name") ?? "").trim()) {
                form.setFieldValue("name", `${node.name} · ${label("wecom")}`);
              }
            }}
            options={nodes.map((node) => ({
              value: node.node_id,
              label: node.name,
            }))}
          />
        </Form.Item>
        <Form.Item
          name="name"
          label={label("name")}
          rules={[{ required: true, whitespace: true }]}
        >
          <Input maxLength={80} />
        </Form.Item>
        <Form.Item
          name="bot_id"
          label={label("botId")}
          rules={[{ required: true, whitespace: true }]}
          hidden={bindMode === "qr" && qrState.phase !== "success"}
        >
          <Input autoComplete="off" />
        </Form.Item>
        <Form.Item
          name="secret"
          label={label("secret")}
          rules={[{ required: !editing, whitespace: true }]}
          hidden={bindMode === "qr"}
        >
          <Input.Password
            autoComplete="new-password"
            placeholder={editing ? label("keepSecret") : undefined}
          />
        </Form.Item>
        <Form.Item
          name="enabled"
          label={label("enabled")}
          valuePropName="checked"
        >
          <Switch />
        </Form.Item>
        <Collapse
          ghost
          size="small"
          items={[
            {
              key: "advanced",
              forceRender: true,
              label: label(
                "advanced",
                "高级设置（会话绑定与白名单，默认全部可用）",
              ),
              children: (
                <>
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
                  <Form.Item name="allowed_users" label={label("users")}>
                    <Select
                      mode="tags"
                      tokenSeparators={[",", " ", "，"]}
                      placeholder={label(
                        "usersOptional",
                        "留空表示默认所有人可用",
                      )}
                    />
                  </Form.Item>
                  <Form.Item name="allowed_groups" label={label("groups")}>
                    <Select
                      mode="tags"
                      tokenSeparators={[",", " ", "，"]}
                      placeholder={label(
                        "groupsOptional",
                        "留空表示默认所有群可用",
                      )}
                    />
                  </Form.Item>
                </>
              ),
            },
          ]}
        />
      </Form>
    </Drawer>
  );
}
