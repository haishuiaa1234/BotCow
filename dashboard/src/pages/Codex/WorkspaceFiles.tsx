import { useCallback, useEffect, useState } from "react";
import { Button, Empty, Input, Space, Spin, Tree, Typography } from "antd";
import type { DataNode, EventDataNode } from "antd/es/tree";
import { RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  base64ToBytes,
  joinRemotePath,
  utf8ToBase64,
  type CodexDirEntry,
  type CodexNodeSession,
} from "../../api/modules/codexHub";
import { HighlightedCode } from "../../components/Markdown/syntaxHighlight";
import { useTheme } from "../../context/ThemeContext";
import { message } from "@/utils/antdMessage";
import styles from "./index.module.less";

const { Text } = Typography;
const MAX_PREVIEW_BYTES = 1024 * 1024;
const HIDDEN = new Set([".git"]);

const LANGUAGES: Record<string, string> = {
  ts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  py: "python",
  json: "json",
  md: "markdown",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  sh: "bash",
  ps1: "powershell",
  css: "css",
  less: "less",
  html: "markup",
  xml: "markup",
  sql: "sql",
  go: "go",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  c: "c",
  h: "c",
  cpp: "cpp",
  cs: "csharp",
  rb: "ruby",
  php: "php",
};

function languageOf(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return LANGUAGES[ext] ?? "text";
}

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

/** CloudCLI-style file explorer for one workspace on a member's machine. */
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
  const { isDark } = useTheme();
  const [tree, setTree] = useState<DataNode[]>([]);
  const [treeLoading, setTreeLoading] = useState(false);
  const [path, setPath] = useState<string | null>(null);
  const [view, setView] = useState<FileView | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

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
    setEditing(false);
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

  const open = async (target: string) => {
    setPath(target);
    setEditing(false);
    setView(null);
    setFileLoading(true);
    try {
      const res = await session.call<{ dataBase64?: string }>("fs/readFile", {
        path: target,
      });
      setView(decode(res?.dataBase64 ?? ""));
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setFileLoading(false);
    }
  };

  const save = async () => {
    if (!path) return;
    setSaving(true);
    try {
      await session.call("fs/writeFile", {
        path,
        dataBase64: utf8ToBase64(draft),
      });
      setView({ kind: "text", text: draft });
      setEditing(false);
      message.success(t("codexHub.files.saved"));
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={styles.panelSplit}>
      <div className={styles.panelSide}>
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
        <Spin spinning={treeLoading}>
          <Tree.DirectoryTree
            treeData={tree}
            loadData={loadChildren}
            expandAction="click"
            selectedKeys={path ? [path] : []}
            onSelect={(_keys, info) => {
              if (info.node.isLeaf) void open(String(info.node.key));
            }}
          />
        </Spin>
      </div>
      <div className={styles.panelMain}>
        {!path ? (
          <Empty
            className={styles.panelEmpty}
            description={t("codexHub.files.select")}
          />
        ) : (
          <>
            <div className={styles.columnHead}>
              <Text code ellipsis title={path}>
                {path}
              </Text>
              {canEdit && view?.kind === "text" && (
                <Space size={4}>
                  {editing ? (
                    <>
                      <Button size="small" onClick={() => setEditing(false)}>
                        {t("codexHub.files.cancel")}
                      </Button>
                      <Button
                        size="small"
                        type="primary"
                        loading={saving}
                        onClick={() => void save()}
                      >
                        {t("codexHub.files.save")}
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="small"
                      onClick={() => {
                        setDraft(view.text);
                        setEditing(true);
                      }}
                    >
                      {t("codexHub.files.edit")}
                    </Button>
                  )}
                </Space>
              )}
            </div>
            <div className={styles.panelBody}>
              <Spin spinning={fileLoading}>
                {view?.kind === "binary" && (
                  <Text type="secondary">{t("codexHub.files.binary")}</Text>
                )}
                {view?.kind === "tooLarge" && (
                  <Text type="secondary">{t("codexHub.files.tooLarge")}</Text>
                )}
                {view?.kind === "text" &&
                  (editing ? (
                    <Input.TextArea
                      className={styles.editor}
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      autoSize={{ minRows: 20 }}
                      spellCheck={false}
                    />
                  ) : (
                    <HighlightedCode
                      language={languageOf(path)}
                      code={view.text}
                      isDark={isDark}
                    />
                  ))}
              </Spin>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
