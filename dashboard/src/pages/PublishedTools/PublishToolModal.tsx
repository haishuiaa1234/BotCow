import { useState } from "react";
import { Alert, Button, Form, Input, Modal, Space, Typography } from "antd";
import { useTranslation } from "react-i18next";
import {
  publishedToolsApi,
  type PublishedTool,
  type ToolOutput,
} from "../../api/modules/publishedTools";
import { apiErrorMessage } from "../../utils/apiError";
import ToolResultView from "./ToolResultView";

interface Props {
  onClose: () => void;
  onSaved: (tool: PublishedTool) => void;
  tool?: PublishedTool;
  readWorkspacePackage?: (path: string) => Promise<File>;
}

export default function PublishToolModal({
  onClose,
  onSaved,
  tool,
  readWorkspacePackage,
}: Props) {
  const { t } = useTranslation();
  const [file, setFile] = useState<File>();
  const [path, setPath] = useState("");
  const [verified, setVerified] = useState<{
    file: File;
    result: ToolOutput;
  }>();
  const [pending, setPending] = useState<"verify" | "publish">();
  const [error, setError] = useState("");
  const [form] = Form.useForm<{ name: string; description: string }>();

  async function verify() {
    setPending("verify");
    setVerified(undefined);
    setError("");
    try {
      const selected = file ?? (await readWorkspacePackage?.(path.trim()));
      if (!selected) return;
      const result = await publishedToolsApi.verify(selected);
      setVerified({ file: selected, result });
    } catch (cause) {
      setError(apiErrorMessage(cause, t("toolCenter.failed"), t));
    } finally {
      setPending(undefined);
    }
  }

  async function publish() {
    if (!verified) return;
    const values = tool ? null : await form.validateFields().catch(() => null);
    if (!tool && !values) return;
    setPending("publish");
    setError("");
    try {
      const saved = values
        ? await publishedToolsApi.publish(
            verified.file,
            values.name.trim(),
            values.description ?? "",
          )
        : await publishedToolsApi.replace(tool!.tool_id, verified.file);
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
      title={t(tool ? "toolCenter.newVersion" : "toolCenter.publish")}
      onCancel={onClose}
      closable={!pending}
      maskClosable={!pending}
      cancelButtonProps={{ disabled: !!pending }}
      okText={t("toolCenter.publish")}
      okButtonProps={{ disabled: !verified || !!pending }}
      confirmLoading={pending === "publish"}
      onOk={() => void publish()}
    >
      <Space direction="vertical" size="middle" style={{ width: "100%" }}>
        <Typography.Paragraph
          copyable={{ text: t("toolCenter.codexPrompt") }}
          style={{ margin: 0 }}
        >
          {t("toolCenter.packageHint")}
        </Typography.Paragraph>
        {!tool && (
          <Form form={form} layout="vertical" disabled={!!pending}>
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
          </Form>
        )}
        {readWorkspacePackage && (
          <label>
            {t("toolCenter.workspacePackage")}
            <Input
              value={path}
              placeholder="tool.zip"
              disabled={!!pending || !!file}
              onChange={(event) => {
                setPath(event.target.value);
                setVerified(undefined);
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
              setVerified(undefined);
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
        {error && <Alert type="error" showIcon message={error} />}
        {verified && (
          <>
            <Alert type="success" showIcon message={t("toolCenter.verified")} />
            <ToolResultView result={verified.result} />
          </>
        )}
      </Space>
    </Modal>
  );
}
