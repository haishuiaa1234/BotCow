import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Alert, Button, Drawer, Empty, Space, Spin, Typography } from "antd";
import { Download, ListChecks, ListPlus } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  base64ToBytes,
  type CodexNodeSession,
} from "../../api/modules/codexHub";
import Markdown from "../../components/Markdown/LazyMarkdown";
import { getDocKind } from "../../utils/docKind";
import { saveBlobAsFile } from "../../utils/saveBlobAsFile";
import { message } from "@/utils/antdMessage";
import { fileName, mimeType, previewKind, type FileRef } from "./chatUtils";
import { useRequirementPool } from "./requirementPool";
import styles from "./index.module.less";

const CodeEditor = lazy(() => import("./CodeEditor"));
// Same Word / Excel / PowerPoint / PDF viewer as the agent workspace.
const DocumentPreviewCore = lazy(
  () => import("../../components/DocumentPreviewCore"),
);

const { Text } = Typography;
/** Larger files are offered as a download only. */
const MAX_PREVIEW_BYTES = 20 * 1024 * 1024;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;

type Loaded =
  | { kind: "error"; message: string }
  | { kind: "data"; bytes: Uint8Array };

function isBinary(bytes: Uint8Array): boolean {
  return bytes.subarray(0, 8000).includes(0);
}

/** Read-only preview of a file on the Codex machine (via `fs/readFile`). */
export default function FilePreview({
  session,
  loadFile,
  target,
  nodeId = "",
  threadId,
  onClose,
}: {
  session?: CodexNodeSession | null;
  /** Optional reader for a shared file that has already been copied off the machine. */
  loadFile?: (signal: AbortSignal) => Promise<Uint8Array>;
  target: FileRef | null;
  /** Machine of the thread; with `threadId` enables the requirement pool. */
  nodeId?: string;
  /** Thread the link came from: teammates may open paths it mentions. */
  threadId?: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const path = target?.path ?? "";
  const pool = useRequirementPool(nodeId, nodeId ? threadId ?? null : null);
  const pooled = pool.paths.includes(path);

  useEffect(() => {
    if ((!session && !loadFile) || !path) return;
    const controller = new AbortController();
    setLoaded(null);
    const read = loadFile
      ? loadFile(controller.signal)
      : session!
          .call<{ dataBase64?: string }>(
            "fs/readFile",
            threadId ? { path, octopThreadId: threadId } : { path },
          )
          .then((res) => base64ToBytes(res?.dataBase64 ?? ""));
    read
      .then((bytes) => {
        if (!controller.signal.aborted) {
          setLoaded({
            kind: "data",
            bytes,
          });
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setLoaded({
            kind: "error",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      });
    return () => controller.abort();
  }, [session, loadFile, path, threadId]);

  const blob = useMemo(() => {
    if (loaded?.kind !== "data") return null;
    const copy = new Uint8Array(loaded.bytes);
    return new Blob([copy], { type: mimeType(path) });
  }, [loaded, path]);
  const blobUrl = useMemo(
    () => (blob ? URL.createObjectURL(blob) : null),
    [blob],
  );
  const fetchBlob = useCallback(
    () => (blob ? Promise.resolve(blob) : Promise.reject(new Error("empty"))),
    [blob],
  );
  const download = useCallback(async () => {
    if (!blob) return;
    try {
      await saveBlobAsFile(blob, fileName(path));
    } catch (err) {
      message.error(err instanceof Error ? err.message : t("codexHub.failed"));
    }
  }, [blob, path, t]);

  useEffect(
    () => () => {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    },
    [blobUrl],
  );

  const kind = previewKind(path);
  const docKind = getDocKind(path);

  const body = () => {
    if (!loaded) return <Spin className={styles.previewSpin} />;
    if (loaded.kind === "error") {
      return <Alert type="error" showIcon message={loaded.message} />;
    }
    const { bytes } = loaded;
    if (bytes.length > MAX_PREVIEW_BYTES) {
      return <Empty description={t("codexHub.preview.tooLarge")} />;
    }
    if (kind === "image" && blobUrl) {
      return (
        <div className={styles.previewImage}>
          <img src={blobUrl} alt={fileName(path)} />
        </div>
      );
    }
    if (docKind && blob) {
      return (
        <div className={styles.previewDocument} data-testid="codex-doc-preview">
          <Suspense fallback={<Spin className={styles.previewSpin} />}>
            <DocumentPreviewCore
              key={path}
              kind={docKind}
              filename={fileName(path)}
              fetchBlob={fetchBlob}
              onDownload={download}
            />
          </Suspense>
        </div>
      );
    }
    if (isBinary(bytes)) {
      return <Empty description={t("codexHub.preview.binary")} />;
    }
    if (bytes.length > MAX_TEXT_BYTES) {
      return <Empty description={t("codexHub.preview.tooLarge")} />;
    }
    const text = new TextDecoder().decode(bytes);
    if (kind === "markdown") {
      return (
        <div className={styles.previewMarkdown}>
          <Markdown content={text} />
        </div>
      );
    }
    if (kind === "html") {
      // Sandboxed: no scripts, no same-origin access to Octop.
      return (
        <iframe
          className={styles.previewFrame}
          sandbox=""
          srcDoc={text}
          title={path}
        />
      );
    }
    return (
      <div className={styles.previewCode}>
        <Suspense fallback={<Spin />}>
          <CodeEditor path={path} value={text} readOnly />
        </Suspense>
      </div>
    );
  };

  return (
    <Drawer
      open={!!target}
      onClose={onClose}
      width="min(960px, 92vw)"
      destroyOnHidden
      title={
        <div className={styles.previewTitle}>
          <Text strong>{fileName(path)}</Text>
          <Text type="secondary" ellipsis className={styles.previewPath}>
            {path}
            {target?.line ? `:${target.line}` : ""}
          </Text>
        </div>
      }
      extra={
        <Space size={8}>
          {nodeId && threadId && path && (
            <Button
              size="small"
              type={pooled ? "default" : "primary"}
              ghost={!pooled}
              icon={pooled ? <ListChecks size={14} /> : <ListPlus size={14} />}
              title={t(
                pooled
                  ? "codexHub.preview.poolRemoveHint"
                  : "codexHub.preview.poolAddHint",
              )}
              onClick={() => (pooled ? pool.remove(path) : pool.add(path))}
            >
              {t(
                pooled ? "codexHub.preview.pooled" : "codexHub.preview.poolAdd",
              )}
            </Button>
          )}
          {blob && (
            <Button
              size="small"
              icon={<Download size={14} />}
              onClick={() => void download()}
            >
              {t("codexHub.preview.download")}
            </Button>
          )}
        </Space>
      }
    >
      {body()}
    </Drawer>
  );
}
