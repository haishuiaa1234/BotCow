import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Button, Empty, Input, Space, Spin, Tag, Tree, Typography } from "antd";
import type { DataNode, EventDataNode } from "antd/es/tree";
import { Download, RefreshCw, Save, Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  base64ToBytes,
  joinRemotePath,
  utf8ToBase64,
  type CodexDirEntry,
  type CodexNodeSession,
} from "../../api/modules/codexHub";
import { message } from "@/utils/antdMessage";
import { modal } from "@/utils/antdModal";
import { downloadCodexFile } from "./downloadFile";
import { useSplitSideWidth } from "./useSplitSideWidth";
import styles from "./index.module.less";

const CodeEditor = lazy(() => import("./CodeEditor"));

const { Text } = Typography;
const MAX_PREVIEW_BYTES = 1024 * 1024;
const HIDDEN = new Set([".git"]);

type FileView =
  | { kind: "text"; text: string }
  | { kind: "binary" }
  | { kind: "tooLarge" };

function decode(dataBase64: string): FileView {
  if (dataBase64.length * 0.75 > MAX_PREVIEW_BYTES) return { kind: "tooLarge" };
  const bytes = base64ToBytes(dataBase64);
  if (bytes.subarray(0, 8000).includes(0)) return { kind: "binary" };
  return { kind: "text", text: new TextDecoder().decode(bytes) };
}

function toNodes(dir: string, entries: CodexDirEntry[]): DataNode[] {
  return entries
    .filter((e) => !HIDDEN.has(e.fileName))
    .sort((a, b) =>
      a.isDirectory === b.isDirectory
        ? a.fileName.localeCompare(b.fileName)
        : a.isDirectory
        ? -1
        : 1,
    )
    .map((e) => ({
      key: joinRemotePath(dir, e.fileName),
      title: e.fileName,
      isLeaf: !e.isDirectory,
    }));
}

function attach(
  nodes: DataNode[],
  key: string,
  children: DataNode[],
): DataNode[] {
  return nodes.map((n) =>
    n.key === key
      ? { ...n, children }
      : n.children
      ? { ...n, children: attach(n.children, key, children) }
      : n,
  );
}

function filterTreeNodes(nodes: DataNode[], query: string): DataNode[] {
  const result: DataNode[] = [];
  for (const node of nodes) {
    const title = typeof node.title === "string" ? node.title : "";
    const filteredChildren = node.children
      ? filterTreeNodes(node.children, query)
      : undefined;
    if (
      title.toLowerCase().includes(query) ||
      (filteredChildren && filteredChildren.length > 0)
    ) {
      result.push(
        filteredChildren ? { ...node, children: filteredChildren } : node,
      );
    }
  }
  return result;
}

/** CloudCLI-style file explorer + CodeMirror editor for one workspace. */
export default function WorkspaceFiles({
  session,
  root,
  canEdit,
}: {
  session: CodexNodeSession;
  root: string;
  canEdit: boolean;
}) {
  const { t } = useTranslation();
  const [tree, setTree] = useState<DataNode[]>([]);
  const [filter, setFilter] = useState("");
  const [treeLoading, setTreeLoading] = useState(false);
  const [path, setPath] = useState<string | null>(null);
  const [view, setView] = useState<FileView | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const dirty = view?.kind === "text" && draft !== view.text;
  const split = useSplitSideWidth("octop_codex_files_side_width");
  const visibleTree = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? filterTreeNodes(tree, q) : tree;
  }, [tree, filter]);

  const list = useCallback(
    async (dir: string) => {
      const res = await session.call<{ entries?: CodexDirEntry[] }>(
        "fs/readDirectory",
        { path: dir },
      );
      return toNodes(dir, res?.entries ?? []);
    },
    [session],
  );

  const loadRoot = useCallback(async () => {
    setTreeLoading(true);
    try {
      setTree(await list(root));
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
      setTree([]);
    } finally {
      setTreeLoading(false);
    }
  }, [list, root]);

  useEffect(() => {
    setPath(null);
    setView(null);
    void loadRoot();
  }, [loadRoot]);

  const loadChildren = async (node: EventDataNode<DataNode>) => {
    if (node.children) return;
    try {
      const children = await list(String(node.key));
      setTree((prev) => attach(prev, String(node.key), children));
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    }
  };

  const loadFile = async (target: string) => {
    setPath(target);
    setView(null);
    setFileLoading(true);
    try {
      const res = await session.call<{ dataBase64?: string }>("fs/readFile", {
        path: target,
      });
      const next = decode(res?.dataBase64 ?? "");
      setView(next);
      setDraft(next.kind === "text" ? next.text : "");
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setFileLoading(false);
    }
  };

  const open = (target: string) => {
    if (target === path) return;
    if (dirty) {
      modal.confirm({
        title: t("codexHub.files.unsaved"),
        content: t("codexHub.files.discard"),
        okText: t("codexHub.files.discardConfirm"),
        okButtonProps: { danger: true },
        cancelText: t("common.cancel"),
        onOk: () => loadFile(target),
      });
      return;
    }
    void loadFile(target);
  };

  const save = async () => {
    if (!path || !dirty) return;
    setSaving(true);
    try {
      await session.call("fs/writeFile", {
        path,
        dataBase64: utf8ToBase64(draft),
      });
      setView({ kind: "text", text: draft });
      message.success(t("codexHub.files.saved"));
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const download = async () => {
    if (!path) return;
    setDownloading(true);
    try {
      await downloadCodexFile(session, path);
    } catch (err) {
      message.error(err instanceof Error ? err.message : t("codexHub.failed"));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div
      className={styles.panelSplit}
      data-resizing={split.resizing || undefined}
    >
      <div
        className={styles.panelSide}
        style={{ flexBasis: `${split.width}px` }}
      >
        <div className={styles.columnHead}>
          <Text type="secondary" ellipsis title={root}>
            {root}
          </Text>
          <Button
            size="small"
            type="text"
            icon={<RefreshCw size={14} />}
            onClick={() => void loadRoot()}
          />
        </div>
        <div className={styles.fileFilterBox}>
          <Input
            size="small"
            allowClear
            prefix={<Search size={12} />}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t("codexHub.files.filterPlaceholder")}
          />
        </div>
        <Spin spinning={treeLoading}>
          <Tree.DirectoryTree
            treeData={visibleTree}
            loadData={loadChildren}
            expandAction="click"
            selectedKeys={path ? [path] : []}
            onSelect={(_keys, info) => {
              if (info.node.isLeaf) open(String(info.node.key));
            }}
          />
        </Spin>
      </div>
      <div
        className={styles.panelResizer}
        role="separator"
        aria-orientation="vertical"
        title={t("messageCenter.resizeDock")}
        onPointerDown={split.onResizeStart}
        onDoubleClick={split.resetWidth}
      />
      <div className={styles.panelMain}>
        {!path ? (
          <Empty
            className={styles.panelEmpty}
            description={t("codexHub.files.select")}
          />
        ) : (
          <>
            <div className={styles.columnHead}>
              <Space size={6} className={styles.filePath}>
                <Text code ellipsis title={path}>
                  {path}
                </Text>
                {!canEdit && <Tag>{t("codexHub.files.readOnly")}</Tag>}
                {dirty && (
                  <Tag color="orange">{t("codexHub.files.unsaved")}</Tag>
                )}
              </Space>
              <Space size={6}>
                <Button
                  size="small"
                  icon={<Download size={12} />}
                  disabled={fileLoading || !view}
                  loading={downloading}
                  onClick={() => void download()}
                >
                  {t("codexHub.preview.download")}
                </Button>
                {canEdit && view?.kind === "text" && (
                  <Button
                    size="small"
                    type="primary"
                    icon={<Save size={12} />}
                    disabled={!dirty}
                    loading={saving}
                    onClick={() => void save()}
                  >
                    {t("codexHub.files.save")}
                  </Button>
                )}
              </Space>
            </div>
            <div
              className={styles.editorBody}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                  e.preventDefault();
                  void save();
                }
              }}
            >
              <Spin spinning={fileLoading}>
                {view?.kind === "binary" && (
                  <Text type="secondary" className={styles.hint}>
                    {t("codexHub.files.binary")}
                  </Text>
                )}
                {view?.kind === "tooLarge" && (
                  <Text type="secondary" className={styles.hint}>
                    {t("codexHub.files.tooLarge")}
                  </Text>
                )}
              </Spin>
              {view?.kind === "text" && (
                <Suspense fallback={<Spin />}>
                  <CodeEditor
                    path={path}
                    value={draft}
                    readOnly={!canEdit}
                    onChange={setDraft}
                  />
                </Suspense>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
