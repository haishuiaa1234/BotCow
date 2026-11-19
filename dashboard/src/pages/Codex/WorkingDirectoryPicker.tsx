import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Input,
  Modal,
  Popconfirm,
  Space,
  Spin,
  Typography,
} from "antd";
import { ArrowUp, Folder, FolderOpen, FolderPlus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  joinRemotePath,
  remotePathWithin,
  type CodexDirEntry,
  type CodexNode,
  type CodexNodeSession,
} from "../../api/modules/codexHub";
import { message } from "@/utils/antdMessage";
import { getDesktopBridge } from "@/utils/desktopBridge";
import styles from "./index.module.less";

const CONNECTOR_SYSTEM = { darwin: "darwin", linux: "linux", win32: "windows" };

function samePath(first: string, second: string): boolean {
  return remotePathWithin(first, second) && remotePathWithin(second, first);
}

export default function WorkingDirectoryPicker({
  session,
  roots,
  ownerHost,
  canDeleteDirectories,
  value,
  onChange,
  disabled,
}: {
  session: CodexNodeSession | null;
  roots: string[];
  ownerHost: Pick<CodexNode, "hostname" | "platform"> | null;
  canDeleteDirectories: boolean;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const [picking, setPicking] = useState(false);
  const [canPickNative, setCanPickNative] = useState(false);
  // Null is a closed dialog; an empty stack shows the available roots.
  const [stack, setStack] = useState<string[] | null>(null);
  const [listing, setListing] = useState<{
    path: string;
    names: string[];
    error?: string;
  } | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [newName, setNewName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<{
    title: string;
    detail: string;
  } | null>(null);
  const [revision, setRevision] = useState(0);
  const path = stack?.at(-1);
  const open = stack !== null && !disabled;

  useEffect(() => {
    const desktop = getDesktopBridge();
    if (!open || !desktop || !ownerHost?.hostname || !ownerHost.platform) {
      return;
    }
    const hostname = ownerHost.hostname.toLowerCase();
    const system = ownerHost.platform.split(" ", 1)[0].toLowerCase();
    let cancelled = false;
    void desktop.getPlatformInfo().then(
      (local) => {
        if (!cancelled) {
          setCanPickNative(
            local.hostname?.toLowerCase() === hostname &&
              CONNECTOR_SYSTEM[local.platform] === system,
          );
        }
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [open, ownerHost?.hostname, ownerHost?.platform]);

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
  }, [session, path, disabled, revision]);

  const current = listing?.path === path ? listing : null;
  const folders = path
    ? (current?.names ?? []).map((name) => ({
        name,
        path: joinRemotePath(path, name),
      }))
    : roots.map((root) => ({ name: root, path: root }));
  const selected = folders.find((folder) => folder.path === selectedPath);
  const usablePath = selected?.path ?? (current?.error ? null : current?.path);
  const canCreate = !!ownerHost && !!current && !current.error;
  const deleteTarget =
    ownerHost &&
    canDeleteDirectories &&
    path &&
    selected &&
    !roots.some((root) => samePath(root, selected.path))
      ? selected
      : null;

  const navigate = (next: string[] | null) => {
    setListing(null);
    setSelectedPath(null);
    setNewName(null);
    setActionError(null);
    setStack(next);
  };

  const openNativePicker = async () => {
    const desktop = getDesktopBridge();
    if (!desktop) return;
    setPicking(true);
    try {
      const picked = await desktop.openDirectoryPicker();
      if (picked) {
        onChange(picked);
        navigate(null);
      }
    } catch {
      message.error(t("codexHub.directory.nativeFailed"));
    } finally {
      setPicking(false);
    }
  };

  const goUp = () => {
    if (!stack || !path) return;
    if (stack.length > 1 || roots.some((root) => samePath(root, path))) {
      navigate(stack.slice(0, -1));
      return;
    }
    const parent = path.replace(/[\\/]+$/, "").match(/^(.*[\\/])[^\\/]+$/)?.[1];
    navigate(parent ? [parent] : []);
  };

  const changeFolder = async (
    method: "fs/createDirectory" | "octop/removeDirectory",
    target: string,
  ) => {
    if (!session || busy) return;
    const creating = method === "fs/createDirectory";
    setBusy(true);
    setActionError(null);
    try {
      await session.call(
        method,
        creating ? { path: target, recursive: false } : { path: target },
      );
      if (!creating && samePath(value.trim(), target)) onChange("");
      setNewName(null);
      setSelectedPath(creating ? target : null);
      setListing(null);
      setRevision((previous) => previous + 1);
    } catch (error) {
      setActionError({
        title: t(
          creating
            ? "codexHub.directory.createFailed"
            : "codexHub.directory.deleteFailed",
        ),
        detail: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusy(false);
    }
  };

  const name = newName?.trim() ?? "";
  const windows = /^windows\b/i.test(ownerHost?.platform ?? "");
  const validName =
    !!name &&
    name !== "." &&
    name !== ".." &&
    !/[\\/]/.test(name) &&
    !(windows && /[<>:"|?*]|\.$/.test(name));
  const createFolder = () => {
    if (path && canCreate && validName) {
      void changeFolder("fs/createDirectory", joinRemotePath(path, name));
    }
  };

  return (
    <>
      <Space.Compact block size="small">
        <Button
          icon={<FolderPlus size={14} />}
          disabled={disabled || !session}
          onClick={() => {
            const start = value.trim();
            setCanPickNative(false);
            navigate(start ? [start] : []);
          }}
        >
          {t("codexHub.project.create")}
        </Button>
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={t("codexHub.thread.cwdPlaceholder")}
          aria-label={t("codexHub.directory.label")}
          disabled={disabled}
        />
      </Space.Compact>
      <Modal
        open={open}
        title={t("codexHub.directory.choose")}
        okText={t("codexHub.directory.use")}
        cancelText={t("common.cancel")}
        okButtonProps={{
          disabled: !usablePath || busy || picking || newName !== null,
        }}
        cancelButtonProps={{ disabled: busy || picking }}
        maskClosable={!busy && !picking}
        keyboard={!busy && !picking}
        closable={!busy && !picking}
        onOk={() => {
          if (!usablePath || busy) return;
          onChange(usablePath);
          navigate(null);
        }}
        onCancel={() => navigate(null)}
      >
        <Space wrap className={styles.directoryToolbar}>
          {path && (
            <Button
              icon={<ArrowUp size={14} />}
              aria-label={t("codexHub.directory.up")}
              title={t("codexHub.directory.up")}
              disabled={busy || picking}
              onClick={goUp}
            />
          )}
          {ownerHost && (
            <Button
              icon={<FolderPlus size={14} />}
              disabled={!canCreate || busy || picking || newName !== null}
              onClick={() => {
                setNewName("");
                setActionError(null);
              }}
            >
              {t("codexHub.directory.create")}
            </Button>
          )}
          {ownerHost && canDeleteDirectories && (
            <Popconfirm
              title={t("codexHub.directory.confirmDelete", {
                name: deleteTarget?.name,
              })}
              description={t("codexHub.directory.confirmDeleteDetail")}
              okText={t("common.delete")}
              cancelText={t("common.cancel")}
              okButtonProps={{ danger: true }}
              disabled={!deleteTarget || busy || picking || newName !== null}
              onConfirm={() =>
                deleteTarget &&
                changeFolder("octop/removeDirectory", deleteTarget.path)
              }
            >
              <Button
                danger
                icon={<Trash2 size={14} />}
                disabled={!deleteTarget || busy || picking || newName !== null}
              >
                {t("common.delete")}
              </Button>
            </Popconfirm>
          )}
          {canPickNative && (
            <Button
              icon={<FolderOpen size={14} />}
              disabled={busy}
              loading={picking}
              onClick={() => void openNativePicker()}
            >
              {t("codexHub.directory.browseLocal")}
            </Button>
          )}
        </Space>
        {path && (
          <Typography.Text code className={styles.directoryPath}>
            {path}
          </Typography.Text>
        )}
        {newName !== null && (
          <Space.Compact block className={styles.directoryCreate}>
            <Input
              autoFocus
              aria-label={t("codexHub.directory.name")}
              placeholder={t("codexHub.directory.name")}
              value={newName}
              disabled={busy}
              onChange={(event) => setNewName(event.target.value)}
              onPressEnter={createFolder}
            />
            <Button
              type="primary"
              disabled={!validName}
              loading={busy}
              onClick={createFolder}
            >
              {t("common.create")}
            </Button>
            <Button disabled={busy} onClick={() => setNewName(null)}>
              {t("common.cancel")}
            </Button>
          </Space.Compact>
        )}
        {actionError && (
          <Alert
            type="error"
            showIcon
            message={actionError.title}
            description={actionError.detail}
          />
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
                aria-pressed={selected?.path === folder.path}
                disabled={busy || picking}
                onClick={() => setSelectedPath(folder.path)}
                onDoubleClick={() => navigate([...(stack ?? []), folder.path])}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    navigate([...(stack ?? []), folder.path]);
                  }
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
