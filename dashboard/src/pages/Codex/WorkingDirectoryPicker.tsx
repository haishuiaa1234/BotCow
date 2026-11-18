import { useEffect, useState } from "react";
import { Alert, Button, Input, Modal, Space, Spin, Typography } from "antd";
import { ArrowUp, Folder, FolderOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  joinRemotePath,
  type CodexDirEntry,
  type CodexNode,
  type CodexNodeSession,
} from "../../api/modules/codexHub";
import { message } from "@/utils/antdMessage";
import { getDesktopBridge } from "@/utils/desktopBridge";
import styles from "./index.module.less";

const CONNECTOR_SYSTEM = { darwin: "darwin", linux: "linux", win32: "windows" };

export default function WorkingDirectoryPicker({
  session,
  roots,
  nativeHost,
  value,
  onChange,
  disabled,
}: {
  session: CodexNodeSession | null;
  roots: string[];
  nativeHost: Pick<CodexNode, "hostname" | "platform"> | null;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const [picking, setPicking] = useState(false);
  // Null is a closed dialog; an empty stack shows the available roots.
  const [stack, setStack] = useState<string[] | null>(null);
  const [listing, setListing] = useState<{
    path: string;
    names: string[];
    error?: string;
  } | null>(null);
  const path = stack?.at(-1);

  useEffect(() => {
    if (!session || !path || disabled) return;
    let cancelled = false;
    void session
      .call<{ entries?: CodexDirEntry[] }>("fs/readDirectory", { path })
      .then(({ entries = [] }) => {
        if (cancelled) return;
        const names = entries
          .filter(({ isDirectory }) => isDirectory)
          .map(({ fileName }) => fileName)
          .sort((a, b) => a.localeCompare(b));
        setListing({ path, names });
      })
      .catch((err: Error) => {
        if (!cancelled) setListing({ path, names: [], error: err.message });
      });
    return () => {
      cancelled = true;
    };
  }, [session, path, disabled]);

  const current = listing?.path === path ? listing : null;
  const folders = path
    ? (current?.names ?? []).map((name) => ({
        name,
        path: joinRemotePath(path, name),
      }))
    : roots.map((root) => ({ name: root, path: root }));

  const openPicker = async () => {
    const desktop = getDesktopBridge();
    if (desktop && nativeHost?.hostname && nativeHost.platform) {
      setPicking(true);
      try {
        const local = await desktop.getPlatformInfo();
        const system = nativeHost.platform.split(" ", 1)[0].toLowerCase();
        if (
          local.hostname?.toLowerCase() === nativeHost.hostname.toLowerCase() &&
          CONNECTOR_SYSTEM[local.platform] === system
        ) {
          const selected = await desktop.openDirectoryPicker();
          if (selected) onChange(selected);
          return;
        }
      } catch {
        message.error(t("codexHub.directory.nativeFailed"));
      } finally {
        setPicking(false);
      }
    }
    const start = value.trim();
    setListing(null);
    setStack(start ? [start] : []);
  };

  return (
    <>
      <Space.Compact block size="small">
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={t("codexHub.thread.cwdPlaceholder")}
          aria-label={t("codexHub.directory.label")}
          disabled={disabled}
        />
        <Button
          icon={<FolderOpen size={14} />}
          disabled={disabled || !session}
          loading={picking}
          onClick={() => void openPicker()}
        >
          {t("codexHub.directory.choose")}
        </Button>
      </Space.Compact>
      <Modal
        open={stack !== null && !disabled}
        title={t("codexHub.directory.choose")}
        okText={t("codexHub.directory.use")}
        cancelText={t("common.cancel")}
        okButtonProps={{ disabled: !current || !!current.error }}
        onOk={() => {
          if (current && !current.error) onChange(current.path);
          setStack(null);
        }}
        onCancel={() => setStack(null)}
      >
        {path && (
          <Space>
            <Button
              type="text"
              icon={<ArrowUp size={14} />}
              aria-label={t("codexHub.directory.up")}
              onClick={() => {
                setListing(null);
                setStack((prev) => prev?.slice(0, -1) ?? []);
              }}
            />
            <Typography.Text code style={{ overflowWrap: "anywhere" }}>
              {path}
            </Typography.Text>
          </Space>
        )}
        {current?.error ? (
          <Alert
            type="error"
            showIcon
            message={t("codexHub.directory.loadFailed")}
            description={current.error}
          />
        ) : path && !current ? (
          <Spin />
        ) : folders.length ? (
          <div className={styles.directoryList}>
            {folders.map((folder) => (
              <Button
                key={folder.path}
                type="text"
                block
                icon={<Folder size={14} />}
                onClick={() => {
                  setListing(null);
                  setStack((prev) => [...(prev ?? []), folder.path]);
                }}
              >
                {folder.name}
              </Button>
            ))}
          </div>
        ) : (
          <Typography.Text type="secondary">
            {t(
              path ? "codexHub.directory.empty" : "codexHub.directory.noRoots",
            )}
          </Typography.Text>
        )}
      </Modal>
    </>
  );
}
