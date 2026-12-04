import { useState } from "react";
import { Alert, Button, Input, Modal, Space, Typography } from "antd";
import { useRequest } from "ahooks";
import { useTranslation } from "react-i18next";
import { codexHubApi } from "../../api/modules/codexHub";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "../../utils/antdMessage";

const MAX_BYTES = 100 * 1024 * 1024;

export default function ManualAcceptanceAction({
  number,
  onSubmitted,
}: {
  number: string;
  onSubmitted?: () => void;
}) {
  const { t } = useTranslation();
  const { data, refresh } = useRequest(
    () => codexHubApi.getAssignedRequirement(number),
    {
      pollingInterval: 30_000,
      pollingWhenHidden: false,
    },
  );
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reviewed, setReviewed] = useState<{
    revision: number;
    deliveryId: string | null;
  } | null>(null);
  const submit = async () => {
    if (!data || !reviewed || busy || !note.trim()) return;
    setBusy(true);
    setError("");
    try {
      if (file && file.size > MAX_BYTES)
        throw new Error(t("codexHub.requirement.manualFileLimit"));
      const content = file
        ? await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () =>
              resolve(String(reader.result).split(",", 2)[1]);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(file);
          })
        : null;
      await codexHubApi.submitManualAcceptance(number, {
        expectedRevision: reviewed.revision,
        expectedDeliveryId: reviewed.deliveryId,
        note: note.trim(),
        url: url.trim() || null,
        file: file && content ? { name: file.name, content } : null,
      });
      setOpen(false);
      refresh();
      onSubmitted?.();
      window.dispatchEvent(new Event("codex-requirement-changed"));
      message.success(t("codexHub.requirement.manualSubmitted"));
    } catch (reason) {
      setError(apiErrorMessage(reason, t("codexHub.failed"), t));
    } finally {
      setBusy(false);
    }
  };
  if (
    !open &&
    !(data?.handlingMode === "manual" && data.canSubmitManualAcceptance)
  )
    return null;
  return (
    <>
      <Button
        size="small"
        onClick={() => {
          setNote("");
          setUrl("");
          setFile(null);
          setError("");
          setReviewed({
            revision: data!.revision!,
            deliveryId: data!.delivery?.deliveryId ?? null,
          });
          setOpen(true);
        }}
      >
        {t("codexHub.requirement.submitManualAcceptance")}
      </Button>
      <Modal
        open={open}
        title={t("codexHub.requirement.submitManualAcceptance")}
        okText={t("codexHub.requirement.submitForAcceptance")}
        cancelText={t("common.cancel")}
        confirmLoading={busy}
        okButtonProps={{
          disabled: !note.trim() || !data?.canSubmitManualAcceptance,
        }}
        cancelButtonProps={{ disabled: busy }}
        closable={!busy}
        maskClosable={!busy}
        keyboard={!busy}
        onOk={() => void submit()}
        onCancel={() => setOpen(false)}
        destroyOnClose
      >
        <Space direction="vertical" style={{ width: "100%" }}>
          <Typography.Text>
            {number} · {data?.title}
          </Typography.Text>
          <Typography.Text type="secondary">
            {t("codexHub.requirement.manualAcceptanceHint")}
          </Typography.Text>
          <Input.TextArea
            aria-label={t("codexHub.requirement.manualResult")}
            placeholder={t("codexHub.requirement.manualResult")}
            rows={5}
            maxLength={4000}
            value={note}
            disabled={busy}
            onChange={(event) => setNote(event.target.value)}
          />
          <Input
            aria-label={t("codexHub.requirement.manualResultUrl")}
            placeholder={t("codexHub.requirement.manualResultUrl")}
            maxLength={2048}
            value={url}
            disabled={busy}
            onChange={(event) => setUrl(event.target.value)}
          />
          <input
            type="file"
            aria-label={t("codexHub.requirement.manualResultFile")}
            disabled={busy}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
          <Typography.Text type="secondary">
            {t("codexHub.requirement.manualFileLimit")}
          </Typography.Text>
          {error && <Alert type="error" showIcon message={error} />}
        </Space>
      </Modal>
    </>
  );
}
