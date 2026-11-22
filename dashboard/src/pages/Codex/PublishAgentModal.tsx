import { useState } from "react";
import { Alert, Button, Form, Input, Modal } from "antd";
import { useTranslation } from "react-i18next";
import { codexHubApi } from "../../api/modules/codexHub";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "@/utils/antdMessage";

interface Props {
  nodeId: string;
  threadId: string;
  title: string;
  conversation: string;
  readInstructions?: () => Promise<string>;
  onClose: () => void;
}

export default function PublishAgentModal({
  nodeId,
  threadId,
  title,
  conversation,
  readInstructions,
  onClose,
}: Props) {
  const { t } = useTranslation();
  const [name, setName] = useState(title.slice(0, 80));
  const [instructions, setInstructions] = useState(conversation);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function loadWorkspace() {
    if (!readInstructions) return;
    setLoading(true);
    setError("");
    try {
      const data = atob(await readInstructions());
      const text = new TextDecoder("utf-8", { fatal: true }).decode(
        Uint8Array.from(data, (c) => c.charCodeAt(0)),
      );
      if (!text.trim()) throw new Error(t("codexHub.actions.emptyFile"));
      setInstructions(text);
    } catch (err) {
      setError(apiErrorMessage(err, t("codexHub.failed"), t));
    } finally {
      setLoading(false);
    }
  }

  async function publish() {
    setSaving(true);
    setError("");
    try {
      await codexHubApi.publishAgent(nodeId, threadId, {
        name: name.trim(),
        instructions: instructions.trim(),
      });
      message.success(t("codexHub.actions.published"));
      onClose();
    } catch (err) {
      setError(apiErrorMessage(err, t("codexHub.failed"), t));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      title={t("codexHub.actions.publishAgent")}
      onCancel={onClose}
      closable={!saving}
      maskClosable={!saving}
      keyboard={!saving}
      cancelButtonProps={{ disabled: saving }}
      okText={t("codexHub.actions.publish")}
      confirmLoading={saving}
      onOk={() => void publish()}
      okButtonProps={{
        disabled:
          loading ||
          !name.trim() ||
          !instructions.trim() ||
          instructions.length > 32000,
      }}
    >
      <Form layout="vertical" disabled={saving || loading}>
        <Form.Item
          label={t("experts.published.fieldName")}
          htmlFor="codex-publish-agent-name"
        >
          <Input
            id="codex-publish-agent-name"
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
          />
        </Form.Item>
        <Form.Item
          label={t("codexHub.actions.instructions")}
          htmlFor="codex-publish-agent-instructions"
          help={t("codexHub.actions.instructionsHint")}
        >
          <Input.TextArea
            id="codex-publish-agent-instructions"
            value={instructions}
            rows={10}
            showCount
            maxLength={32000}
            onChange={(e) => setInstructions(e.target.value)}
          />
        </Form.Item>
        {readInstructions && (
          <Button
            loading={loading}
            disabled={saving}
            onClick={() => void loadWorkspace()}
          >
            {t("codexHub.actions.loadWorkspace")}
          </Button>
        )}
        {error && <Alert type="error" showIcon message={error} />}
      </Form>
    </Modal>
  );
}
