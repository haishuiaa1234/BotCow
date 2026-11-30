import { useState } from "react";
import {
  Alert,
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Select,
  Space,
  Typography,
} from "antd";
import { useTranslation } from "react-i18next";
import {
  publishedToolsApi,
  type PublishedTool,
  type ToolDevelopment,
} from "../../api/modules/publishedTools";
import { apiErrorMessage } from "../../utils/apiError";
import { useRequest } from "ahooks";
import ToolResultView from "./ToolResultView";

export type VerifiedToolPackage = { file: File; result: unknown };

interface Props {
  onClose: () => void;
  onSaved: (tool: PublishedTool) => void;
  tool?: PublishedTool;
  initialNodeId?: string;
  development?: ToolDevelopment;
  testOnly?: boolean;
  testedPackage?: VerifiedToolPackage;
  onTested?: (result: VerifiedToolPackage | undefined) => void;
  readWorkspacePackage?: (path: string) => Promise<File>;
}

export default function PublishToolModal({
  onClose,
  onSaved,
  tool,
  readWorkspacePackage,
  initialNodeId,
  development,
  testOnly = false,
  testedPackage,
  onTested,
}: Props) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<"service" | "package">(
    tool || development ? "package" : "service",
  );
  const local = mode === "service";
  const {
    data: hosts,
    error: hostError,
    loading: loadingHosts,
  } = useRequest(publishedToolsApi.hosts, { ready: local });
  const [file, setFile] = useState<File | undefined>(testedPackage?.file);
  const [path, setPath] = useState(development ? "tool.zip" : "");
  const [verified, setVerified] = useState(testedPackage);
  const [pending, setPending] = useState<"verify" | "publish">();
  const [error, setError] = useState("");
  const [form] = Form.useForm<{
    name: string;
    description: string;
    node_id: string;
    port: number;
    applicable_scope?: string;
    systems?: string;
  }>();

  async function verify() {
    setPending("verify");
    saveVerification(undefined);
    setError("");
    try {
      const selected = file ?? (await readWorkspacePackage?.(path.trim()));
      if (!selected) return;
      const result = development
        ? await publishedToolsApi.verify(selected, development.development_id)
        : await publishedToolsApi.verify(selected);
      saveVerification({ file: selected, result });
    } catch (cause) {
      setError(apiErrorMessage(cause, t("toolCenter.failed"), t));
    } finally {
      setPending(undefined);
    }
  }

  function saveVerification(value: VerifiedToolPackage | undefined) {
    setVerified(value);
    onTested?.(value);
  }

  async function publish() {
    if (!local && !verified) return;
    const values = tool ? null : await form.validateFields().catch(() => null);
    if (!tool && !values) return;
    setPending("publish");
    setError("");
    try {
      let saved: PublishedTool;
      if (local && values) {
        saved = await publishedToolsApi.publishService({
          name: values.name.trim(),
          description: values.description,
          node_id: values.node_id,
          port: values.port,
        });
      } else if (verified && values) {
        saved = development
          ? await publishedToolsApi.publish(
              verified.file,
              values.name.trim(),
              values.description ?? "",
              {
                id: development.development_id,
                scope: values.applicable_scope ?? "",
                systems: values.systems ?? "",
              },
            )
          : await publishedToolsApi.publish(
              verified.file,
              values.name.trim(),
              values.description ?? "",
            );
      } else if (verified && tool) {
        saved = await publishedToolsApi.replace(tool.tool_id, verified.file);
      } else return;
      onSaved(saved);
    } catch (cause) {
      setError(apiErrorMessage(cause, t("toolCenter.failed"), t));
    } finally {
      setPending(undefined);
    }
  }

  return (
    <Modal
      open
      title={t(
        testOnly
          ? "toolDevelopment.test"
          : development
          ? "toolDevelopment.testAndPublish"
          : tool
          ? "toolCenter.newVersion"
          : "toolCenter.publish",
      )}
      onCancel={onClose}
      closable={!pending}
      maskClosable={!pending}
      footer={testOnly ? (_, { CancelBtn }) => <CancelBtn /> : undefined}
      cancelText={testOnly ? t("common.close") : undefined}
      cancelButtonProps={{ disabled: !!pending }}
      okText={t("toolCenter.publish")}
      okButtonProps={{
        disabled:
          (!local && !verified) ||
          !!pending ||
          (local && !hosts?.some((host) => host.ready)),
      }}
      confirmLoading={pending === "publish"}
      onOk={() => void publish()}
    >
      <Space direction="vertical" size="middle" style={{ width: "100%" }}>
        {!tool && !development && (
          <Segmented
            value={mode}
            disabled={!!pending}
            options={[
              { label: t("toolCenter.localService"), value: "service" },
              { label: t("toolCenter.zipPackage"), value: "package" },
            ]}
            onChange={(value) => {
              setMode(value as "service" | "package");
              setError("");
            }}
          />
        )}
        {development ? (
          <Alert
            type="info"
            message={t("toolDevelopment.testingSample", {
              sample: t(
                "toolDevelopment.presets.sample." + development.sample_id,
              ),
            })}
          />
        ) : (
          <Typography.Paragraph
            copyable={{
              text: t(
                local ? "toolCenter.servicePrompt" : "toolCenter.codexPrompt",
              ),
            }}
            style={{ margin: 0 }}
          >
            {t(local ? "toolCenter.serviceHint" : "toolCenter.packageHint")}
          </Typography.Paragraph>
        )}
        {!tool && !testOnly && (
          <Form
            form={form}
            initialValues={{ node_id: initialNodeId, name: development?.name }}
            layout="vertical"
            disabled={!!pending}
          >
            {local && (
              <>
                <Form.Item
                  name="node_id"
                  label={t("toolCenter.computer")}
                  rules={[{ required: true }]}
                >
                  <Select
                    loading={loadingHosts}
                    options={hosts?.map((host) => ({
                      value: host.node_id,
                      label: host.ready
                        ? host.name
                        : t("toolCenter.hostNotReady", { name: host.name }),
                      disabled: !host.ready,
                    }))}
                  />
                </Form.Item>
                {hostError ? (
                  <Alert
                    type="error"
                    showIcon
                    message={apiErrorMessage(
                      hostError,
                      t("toolCenter.failed"),
                      t,
                    )}
                  />
                ) : (
                  hosts &&
                  !hosts.some((host) => host.ready) && (
                    <Alert
                      type="info"
                      showIcon
                      message={t("toolCenter.noHosts")}
                    />
                  )
                )}
                <Form.Item
                  name="port"
                  label={t("toolCenter.port")}
                  rules={[
                    { required: true, type: "number", min: 1, max: 65535 },
                  ]}
                >
                  <InputNumber min={1} max={65535} precision={0} />
                </Form.Item>
              </>
            )}
            <Form.Item
              name="name"
              label={t("toolCenter.name")}
              rules={[{ required: true, whitespace: true, max: 120 }]}
            >
              <Input maxLength={120} />
            </Form.Item>
            <Form.Item
              name="description"
              label={t("toolCenter.description")}
              style={{ marginBottom: 0 }}
            >
              <Input.TextArea maxLength={1000} rows={2} />
            </Form.Item>
            {development && (
              <>
                <Form.Item
                  name="applicable_scope"
                  label={t("toolDevelopment.scope")}
                  rules={[{ required: true, whitespace: true, max: 500 }]}
                >
                  <Input maxLength={500} />
                </Form.Item>
                <Form.Item name="systems" label={t("toolDevelopment.systems")}>
                  <Input maxLength={500} />
                </Form.Item>
              </>
            )}
          </Form>
        )}
        {!local && (
          <>
            {readWorkspacePackage && (
              <label>
                {t("toolCenter.workspacePackage")}
                <Input
                  value={path}
                  placeholder="tool.zip"
                  disabled={!!pending || !!file}
                  onChange={(event) => {
                    setPath(event.target.value);
                    saveVerification(undefined);
                    setError("");
                  }}
                />
              </label>
            )}
            <label>
              {t("toolCenter.localPackage")}{" "}
              <input
                type="file"
                accept=".zip"
                disabled={!!pending}
                onChange={(event) => {
                  setFile(event.target.files?.[0]);
                  saveVerification(undefined);
                  setError("");
                }}
              />
            </label>
            <Button
              loading={pending === "verify"}
              disabled={
                !!pending || (!file && !(readWorkspacePackage && path.trim()))
              }
              onClick={() => void verify()}
            >
              {t("toolCenter.verify")}
            </Button>
          </>
        )}
        {error && <Alert type="error" showIcon message={error} />}
        {!local && verified && (
          <>
            <Alert
              type="success"
              showIcon
              message={t("toolCenter.verified")}
              description={verified.file.name}
            />
            <ToolResultView result={verified.result} />
          </>
        )}
      </Space>
    </Modal>
  );
}
