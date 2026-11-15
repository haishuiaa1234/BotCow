import { useState } from "react";
import { Button, Tooltip, Typography } from "antd";
import {
  Download,
  Eye,
  File,
  FileImage,
  FileSpreadsheet,
  FileText,
  Presentation,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  base64ToBytes,
  type CodexNodeSession,
} from "../../api/modules/codexHub";
import { message } from "@/utils/antdMessage";
import { saveBlobAsFile } from "../../utils/saveBlobAsFile";
import { fileName, mimeType } from "./chatUtils";
import styles from "./index.module.less";

const { Text } = Typography;

function FileIcon({ path }: { path: string }) {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (["xlsx", "xls", "xlsm", "csv"].includes(ext)) {
    return <FileSpreadsheet size={20} color="#1d6f42" />;
  }
  if (["docx", "doc", "md", "txt"].includes(ext)) {
    return <FileText size={20} color="#2b579a" />;
  }
  if (ext === "pdf") return <FileText size={20} color="#d93025" />;
  if (["pptx", "ppt"].includes(ext)) {
    return <Presentation size={20} color="#c43e1c" />;
  }
  if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(ext)) {
    return <FileImage size={20} />;
  }
  return <File size={20} />;
}

function folderOf(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut > 0 ? path.slice(0, cut) : "";
}

/**
 * A file Codex produced or cites (`:codex-file-citation{path=…}` in an
 * answer), shown as a card like the Codex app: click to preview, or download.
 */
export default function FileCitation({
  path,
  session,
  threadId,
  onOpenFile,
}: {
  path: string;
  session?: CodexNodeSession | null;
  threadId?: string | null;
  onOpenFile?: (path: string) => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const name = fileName(path);

  const download = async () => {
    if (!session) return;
    setBusy(true);
    try {
      const res = await session.call<{ dataBase64?: string }>(
        "fs/readFile",
        threadId ? { path, octopThreadId: threadId } : { path },
      );
      const bytes = new Uint8Array(base64ToBytes(res?.dataBase64 ?? ""));
      await saveBlobAsFile(new Blob([bytes], { type: mimeType(path) }), name);
    } catch (err) {
      message.error(err instanceof Error ? err.message : t("codexHub.failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.fileCitation} data-testid="codex-file-citation">
      <button
        type="button"
        className={styles.fileCitationMain}
        disabled={!onOpenFile}
        onClick={() => onOpenFile?.(path)}
        title={path}
      >
        <FileIcon path={path} />
        <span className={styles.fileCitationText}>
          <Text strong ellipsis>
            {name}
          </Text>
          <Text type="secondary" ellipsis className={styles.fileCitationPath}>
            {folderOf(path)}
          </Text>
        </span>
      </button>
      {onOpenFile && (
        <Tooltip title={t("common.preview")}>
          <Button
            type="text"
            size="small"
            icon={<Eye size={15} />}
            aria-label={t("common.preview")}
            onClick={() => onOpenFile(path)}
          />
        </Tooltip>
      )}
      {session && (
        <Tooltip title={t("codexHub.preview.download")}>
          <Button
            type="text"
            size="small"
            loading={busy}
            icon={<Download size={15} />}
            aria-label={t("codexHub.preview.download")}
            onClick={() => void download()}
          />
        </Tooltip>
      )}
    </div>
  );
}
