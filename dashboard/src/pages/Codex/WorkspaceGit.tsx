import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Empty,
  Input,
  List,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from "antd";
import { RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  base64ToBytes,
  joinRemotePath,
  type CodexGitCommit,
  type CodexGitFile,
  type CodexGitStatus,
  type CodexNodeSession,
} from "../../api/modules/codexHub";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { message } from "@/utils/antdMessage";
import { useSplitSideWidth } from "./useSplitSideWidth";
import styles from "./index.module.less";

const { Text } = Typography;

type Selected = { file: CodexGitFile; staged: boolean };

const isUntracked = (f: CodexGitFile) => f.index === "?";
const hasStaged = (f: CodexGitFile) => f.index !== " " && !isUntracked(f);
const hasUnstaged = (f: CodexGitFile) => f.worktree !== " " || isUntracked(f);

function DiffView({ diff }: { diff: string }) {
  return (
    <pre className={styles.diff}>
      {diff.split("\n").map((line, i) => {
        const cls = line.startsWith("@@")
          ? styles.diffHunk
          : line.startsWith("+") && !line.startsWith("+++")
          ? styles.diffAdd
          : line.startsWith("-") && !line.startsWith("---")
          ? styles.diffDel
          : undefined;
        return (
          <div key={i} className={cls}>
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}

/** CloudCLI-style git panel: status, diff, history; owner may stage and commit. */
export default function WorkspaceGit({
  session,
  root,
  canWrite,
}: {
  session: CodexNodeSession;
  root: string;
  canWrite: boolean;
}) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const split = useSplitSideWidth("octop_codex_git_side_width");
  const [status, setStatus] = useState<CodexGitStatus | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [commits, setCommits] = useState<CodexGitCommit[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [diff, setDiff] = useState("");
  const [diffLoading, setDiffLoading] = useState(false);
  const [commitMsg, setCommitMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const st = await session.git<CodexGitStatus>("status", root);
      setStatus(st);
      const [br, log] = await Promise.all([
        session.git<{ branches: { name: string }[] }>("branches", root),
        session.git<{ commits: CodexGitCommit[] }>("log", root),
      ]);
      setBranches(br.branches.map((b) => b.name));
      setCommits(log.commits);
    } catch (err) {
      setStatus(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [session, root]);

  useEffect(() => {
    setSelected(null);
    setDiff("");
    void refresh();
  }, [refresh]);

  const showDiff = async (sel: Selected) => {
    setSelected(sel);
    setDiffLoading(true);
    try {
      if (isUntracked(sel.file)) {
        const res = await session.call<{ dataBase64?: string }>("fs/readFile", {
          path: joinRemotePath(status?.root ?? root, sel.file.path),
        });
        const text = new TextDecoder().decode(
          base64ToBytes(res?.dataBase64 ?? ""),
        );
        setDiff(
          text
            .split("\n")
            .map((l) => `+${l}`)
            .join("\n"),
        );
      } else {
        const res = await session.git<{ diff: string }>("diff", root, {
          path: sel.file.path,
          staged: sel.staged,
        });
        setDiff(res.diff);
      }
    } catch (err) {
      setDiff(err instanceof Error ? err.message : String(err));
    } finally {
      setDiffLoading(false);
    }
  };

  const write = async (
    action: "stage" | "unstage" | "commit" | "checkout",
    args: Record<string, unknown>,
    done?: string,
  ) => {
    setBusy(true);
    try {
      await session.git(action, root, args);
      if (done) message.success(done);
      await refresh();
      return true;
    } catch (err) {
      message.error(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const staged = useMemo(
    () => (status?.files ?? []).filter(hasStaged),
    [status],
  );
  const unstaged = useMemo(
    () => (status?.files ?? []).filter(hasUnstaged),
    [status],
  );

  const fileRow = (file: CodexGitFile, isStaged: boolean) => {
    const code = isStaged
      ? file.index
      : isUntracked(file)
      ? "U"
      : file.worktree;
    const active =
      selected?.file.path === file.path && selected.staged === isStaged;
    return (
      <List.Item
        key={`${isStaged ? "s" : "w"}-${file.path}`}
        className={
          active
            ? `${styles.threadItem} ${styles.threadActive}`
            : styles.threadItem
        }
        onClick={() => void showDiff({ file, staged: isStaged })}
      >
        <Space size={6} className={styles.gitRow}>
          {canWrite && (
            <Checkbox
              checked={isStaged}
              disabled={busy}
              onClick={(e) => e.stopPropagation()}
              onChange={() =>
                void write(isStaged ? "unstage" : "stage", {
                  paths: [file.path],
                })
              }
            />
          )}
          <Tag className={styles.gitCode}>{code}</Tag>
          <Text ellipsis title={file.path}>
            {file.path}
          </Text>
        </Space>
      </List.Item>
    );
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
          <Space size={6} wrap>
            {canWrite && branches.length > 0 ? (
              <Select
                size="small"
                value={status?.branch ?? undefined}
                disabled={busy}
                style={{ minWidth: 120 }}
                options={branches.map((b) => ({ value: b, label: b }))}
                onChange={(branch) =>
                  void write(
                    "checkout",
                    { branch },
                    t("codexHub.git.switched", { branch }),
                  )
                }
              />
            ) : (
              <Tag>{status?.branch ?? "—"}</Tag>
            )}
            {!!status?.ahead && <Tag color="blue">↑{status.ahead}</Tag>}
            {!!status?.behind && <Tag color="orange">↓{status.behind}</Tag>}
          </Space>
          <Button
            size="small"
            type="text"
            icon={<RefreshCw size={14} />}
            onClick={() => void refresh()}
          />
        </div>
        <Spin spinning={loading}>
          {error ? (
            <Alert
              type="info"
              showIcon
              className={styles.panelAlert}
              message={t("codexHub.git.notRepo")}
              description={error}
            />
          ) : (
            <div className={styles.gitLists}>
              {staged.length + unstaged.length === 0 && status && (
                <Text type="secondary" className={styles.hint}>
                  {t("codexHub.git.clean")}
                </Text>
              )}
              {staged.length > 0 && (
                <List
                  size="small"
                  header={<Text strong>{t("codexHub.git.staged")}</Text>}
                  dataSource={staged}
                  renderItem={(f) => fileRow(f, true)}
                />
              )}
              {unstaged.length > 0 && (
                <List
                  size="small"
                  header={<Text strong>{t("codexHub.git.changes")}</Text>}
                  dataSource={unstaged}
                  renderItem={(f) => fileRow(f, false)}
                />
              )}
              {canWrite && status && (
                <div className={styles.commitBox}>
                  <Input.TextArea
                    value={commitMsg}
                    onChange={(e) => setCommitMsg(e.target.value)}
                    autoSize={{ minRows: 2, maxRows: 6 }}
                    placeholder={t("codexHub.git.commitPlaceholder")}
                  />
                  <Button
                    type="primary"
                    block
                    disabled={!commitMsg.trim() || staged.length === 0}
                    loading={busy}
                    onClick={async () => {
                      if (
                        await write(
                          "commit",
                          { message: commitMsg },
                          t("codexHub.git.committed"),
                        )
                      ) {
                        setCommitMsg("");
                      }
                    }}
                  >
                    {t("codexHub.git.commit", { count: staged.length })}
                  </Button>
                </div>
              )}
              {commits.length > 0 && (
                <List
                  size="small"
                  header={<Text strong>{t("codexHub.git.history")}</Text>}
                  dataSource={commits}
                  renderItem={(c) => (
                    <List.Item key={c.sha}>
                      <div className={styles.threadText}>
                        <Text ellipsis title={c.subject}>
                          <Text code>{c.short}</Text> {c.subject}
                        </Text>
                        <Text type="secondary" className={styles.threadTime}>
                          {c.author} · {formatServerDateTime(c.at, timeZone)}
                        </Text>
                      </div>
                    </List.Item>
                  )}
                />
              )}
            </div>
          )}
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
        {!selected ? (
          <Empty
            className={styles.panelEmpty}
            description={t("codexHub.git.selectFile")}
          />
        ) : (
          <>
            <div className={styles.columnHead}>
              <Text code ellipsis title={selected.file.path}>
                {selected.file.path}
              </Text>
              {selected.staged && <Tag>{t("codexHub.git.staged")}</Tag>}
            </div>
            <div className={styles.panelBody}>
              <Spin spinning={diffLoading}>
                {diff ? (
                  <DiffView diff={diff} />
                ) : (
                  <Text type="secondary">{t("codexHub.git.noDiff")}</Text>
                )}
              </Spin>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
