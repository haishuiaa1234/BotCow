import { useEffect, useRef, useState } from "react";
import { Alert, Button, Image, Space, Spin, Typography } from "antd";
import { Download, Image as ImageIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  codexHubApi,
  type CodexQualifiedExampleFile,
} from "../../api/modules/codexHub";
import { apiErrorMessage } from "../../utils/apiError";
import { saveBlobAsFile } from "../../utils/saveBlobAsFile";
import { message } from "@/utils/antdMessage";
import styles from "./index.module.less";

const { Text } = Typography;

export default function QualifiedExampleMaterials() {
  const { t } = useTranslation();
  const [files, setFiles] = useState<CodexQualifiedExampleFile[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ url: string; name: string } | null>(
    null,
  );
  const controller = useRef<AbortController>();

  useEffect(() => {
    const current = new AbortController();
    controller.current = current;
    return () => current.abort();
  }, []);

  useEffect(() => {
    let active = true;
    setError(null);
    codexHubApi.getQualifiedExampleFiles().then(
      (result) => active && setFiles(result),
      (err: unknown) => active && setError(err),
    );
    return () => {
      active = false;
    };
  }, [attempt]);

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview.url);
    };
  }, [preview]);

  const openFile = async (file: CodexQualifiedExampleFile, view: boolean) => {
    setPending(file.fileId);
    try {
      const signal = controller.current?.signal;
      const blob = await codexHubApi.downloadQualifiedExampleFile(
        file.fileId,
        signal,
      );
      if (signal?.aborted) return;
      if (view) {
        setPreview({ url: URL.createObjectURL(blob), name: file.fileName });
      } else {
        await saveBlobAsFile(blob, file.fileName);
      }
    } catch (err) {
      if (controller.current?.signal.aborted) return;
      message.error(
        apiErrorMessage(
          err,
          t("codexHub.requirement.exampleMaterialsFailed"),
          t,
        ),
      );
    } finally {
      setPending(null);
    }
  };

  return (
    <Space direction="vertical" size={10} style={{ width: "100%" }}>
      {error != null ? (
        <Alert
          type="error"
          showIcon
          message={t("codexHub.requirement.exampleMaterialsFailed")}
          action={
            <Button onClick={() => setAttempt((n) => n + 1)}>
              {t("common.retry")}
            </Button>
          }
        />
      ) : files === null ? (
        <Spin />
      ) : (
        files.map((file) => (
          <div key={file.fileId} className={styles.requirementExampleFile}>
            <div className={styles.requirementExampleFileName}>
              <Text>{file.fileName}</Text>
              <Text type="secondary">{Math.ceil(file.size / 1024)} KB</Text>
            </div>
            <Space size={4}>
              {file.image && (
                <Button
                  size="small"
                  icon={<ImageIcon size={14} />}
                  disabled={pending !== null}
                  onClick={() => void openFile(file, true)}
                >
                  {t("codexHub.requirement.exampleViewImage")}
                </Button>
              )}
              <Button
                size="small"
                icon={<Download size={14} />}
                loading={pending === file.fileId}
                disabled={pending !== null && pending !== file.fileId}
                onClick={() => void openFile(file, false)}
              >
                {t("common.download")}
              </Button>
            </Space>
          </div>
        ))
      )}
      {preview && (
        <Image
          src={preview.url}
          alt={preview.name}
          style={{ display: "none" }}
          preview={{
            visible: true,
            onVisibleChange: (visible) => {
              if (!visible) setPreview(null);
            },
          }}
        />
      )}
    </Space>
  );
}
