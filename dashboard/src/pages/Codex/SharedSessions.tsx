import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button,
  Empty,
  Input,
  Modal,
  Segmented,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import {
  Folder,
  GitFork,
  Monitor,
  Pencil,
  RefreshCw,
  Search,
  Share2,
  Trash2,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  codexHubApi,
  type CodexForkResult,
  type CodexShare,
  type CodexShareDetail,
  type CodexTeam,
} from "../../api/modules/codexHub";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { apiErrorMessage } from "../../utils/apiError";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { message } from "@/utils/antdMessage";
import { turnItems, workspaceLabel, type Turn } from "./NodeWorkspace";
import { ForkShareModal } from "./ShareDialogs";
import ThreadItemView, { type CodexItem } from "./ThreadItemView";
import styles from "./index.module.less";

const { Paragraph, Text } = Typography;

type Filter = "all" | "mine";

export function shareAuthor(share: CodexShare): string {
  return share.owner_display_name || share.owner_username || "—";
}

/** Everyone's shared Codex sessions: browse a snapshot, fork it onto my machine. */
export default function SharedSessions({
  teams,
  focusShareId,
  onForked,
}: {
  teams: CodexTeam[];
  /** Select this share once the list loads (e.g. from a fork banner). */
  focusShareId?: string | null;
  onForked: (result: CodexForkResult, share: CodexShare) => void;
}) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const [shares, setShares] = useState<CodexShare[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<CodexShareDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [forking, setForking] = useState<CodexShare | null>(null);
  const [editing, setEditing] = useState<CodexShare | null>(null);

  const fail = useCallback(
    (err: unknown) =>
      message.error(apiErrorMessage(err, t("codexHub.failed"), t)),
    [t],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setShares(await codexHubApi.listShares());
    } catch (err) {
      fail(err);
    } finally {
      setLoading(false);
    }
  }, [fail]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (focusShareId) setSelected(focusShareId);
  }, [focusShareId]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return shares.filter(
      (s) =>
        (filter === "all" || s.mine) &&
        (!q ||
          `${s.title} ${s.description ?? ""} ${shareAuthor(s)} ${
            s.node_name ?? ""
          }`
            .toLowerCase()
            .includes(q)),
    );
  }, [shares, filter, query]);

  useEffect(() => {
    if (loading) return;
    if (selected && shares.some((s) => s.share_id === selected)) return;
    setSelected(visible[0]?.share_id ?? null);
  }, [loading, shares, visible, selected]);

  useEffect(() => {
    if (!selected) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    codexHubApi
      .getShare(selected)
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch((err) => {
        if (!cancelled) {
          setDetail(null);
          fail(err);
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected, fail]);

  const items = useMemo<CodexItem[]>(
    () => turnItems((detail?.snapshot.turns ?? []) as Turn[]),
    [detail],
  );

  const current = shares.find((s) => s.share_id === selected) ?? null;

  const unshare = (share: CodexShare) =>
    Modal.confirm({
      title: t("codexHub.share.deleteConfirm", { title: share.title }),
      content: t("codexHub.share.deleteHint"),
      okButtonProps: { danger: true },
      onOk: () =>
        codexHubApi.deleteShare(share.share_id).then(() => {
          setSelected(null);
          void load();
        }, fail),
    });

  return (
    <div className={styles.app}>
      <aside className={styles.sidebar}>
        <div className={styles.sideSection}>
          <div className={styles.sideHead}>
            <Text strong>
              {t("codexHub.share.listTitle")} · {visible.length}
            </Text>
            <Tooltip title={t("codexHub.thread.refresh")}>
              <Button
                size="small"
                type="text"
                icon={<RefreshCw size={14} />}
                onClick={() => void load()}
              />
            </Tooltip>
          </div>
          <Segmented<Filter>
            size="small"
            block
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: t("codexHub.share.filterAll") },
              { value: "mine", label: t("codexHub.share.filterMine") },
            ]}
          />
          <Input
            size="small"
            allowClear
            prefix={<Search size={12} />}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("codexHub.share.search")}
          />
        </div>
        <div className={styles.projectTree}>
          <Spin spinning={loading}>
            {!loading && visible.length === 0 && (
              <Text type="secondary" className={styles.hint}>
                {t(
                  filter === "mine"
                    ? "codexHub.share.emptyMine"
                    : "codexHub.share.empty",
                )}
              </Text>
            )}
            {visible.map((s) => (
              <div
                key={s.share_id}
                role="button"
                tabIndex={0}
                className={
                  s.share_id === selected
                    ? `${styles.shareItem} ${styles.sessionActive}`
                    : styles.shareItem
                }
                onClick={() => setSelected(s.share_id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") setSelected(s.share_id);
                }}
              >
                <Share2 size={12} className={styles.sessionIcon} />
                <div className={styles.threadText}>
                  <Text ellipsis className={styles.threadName}>
                    {s.title}
                  </Text>
                  <Text type="secondary" className={styles.threadTime}>
                    {shareAuthor(s)} ·{" "}
                    {formatServerDateTime(s.updated_at, timeZone)}
                    {s.fork_count > 0 &&
                      ` · ${t("codexHub.share.forkCount", {
                        count: s.fork_count,
                      })}`}
                  </Text>
                </div>
              </div>
            ))}
          </Spin>
        </div>
      </aside>
      <main className={styles.appMain}>
        {!current ? (
          <div className={styles.workspaceEmpty}>
            <Empty description={t("codexHub.share.pick")} />
          </div>
        ) : (
          <>
            <div className={styles.mainHead}>
              <div className={styles.crumbs}>
                <Text strong ellipsis className={styles.crumbTitle}>
                  {current.title}
                </Text>
                <Text type="secondary">{shareAuthor(current)}</Text>
              </div>
              <Space size={4} wrap>
                <Button
                  type="primary"
                  icon={<GitFork size={14} />}
                  onClick={() => setForking(current)}
                >
                  {t("codexHub.share.fork")}
                </Button>
                {current.can_manage && (
                  <>
                    <Tooltip title={t("codexHub.share.edit")}>
                      <Button
                        icon={<Pencil size={14} />}
                        onClick={() => setEditing(current)}
                      />
                    </Tooltip>
                    <Tooltip title={t("codexHub.share.delete")}>
                      <Button
                        danger
                        icon={<Trash2 size={14} />}
                        onClick={() => unshare(current)}
                      />
                    </Tooltip>
                  </>
                )}
              </Space>
            </div>
            <div className={styles.messages}>
              <div className={styles.shareMeta}>
                {current.description && (
                  <Paragraph className={styles.shareDescription}>
                    {current.description}
                  </Paragraph>
                )}
                <Space size={[4, 4]} wrap>
                  <Tag icon={<Monitor size={12} />}>
                    {current.node_name ?? t("codexHub.share.nodeRemoved")}
                  </Tag>
                  {current.cwd && (
                    <Tooltip title={current.cwd}>
                      <Tag icon={<Folder size={12} />}>
                        {workspaceLabel(current.cwd)}
                      </Tag>
                    </Tooltip>
                  )}
                  {current.model && <Tag>{current.model}</Tag>}
                  <Tag>
                    {t("codexHub.share.turns", { count: current.turn_count })}
                  </Tag>
                  <Text type="secondary">
                    {t("codexHub.share.snapshotAt", {
                      time: formatServerDateTime(current.updated_at, timeZone),
                    })}
                  </Text>
                </Space>
              </div>
              <Spin spinning={detailLoading}>
                {!detailLoading && items.length === 0 && (
                  <Text type="secondary" className={styles.hint}>
                    {t("codexHub.thread.noItems")}
                  </Text>
                )}
                {items.map((item, i) => (
                  <ThreadItemView key={item.id || i} item={item} />
                ))}
              </Spin>
            </div>
          </>
        )}
      </main>
      <ForkShareModal
        share={forking}
        teams={teams}
        onClose={() => setForking(null)}
        onForked={(result) => {
          const share = forking;
          setForking(null);
          void load();
          if (share) onForked(result, share);
        }}
      />
      <EditShareModal
        share={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          void load();
        }}
        onError={fail}
      />
    </div>
  );
}

function EditShareModal({
  share,
  onClose,
  onSaved,
  onError,
}: {
  share: CodexShare | null;
  onClose: () => void;
  onSaved: () => void;
  onError: (err: unknown) => void;
}) {
  const { t } = useTranslation();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  useEffect(() => {
    setTitle(share?.title ?? "");
    setDescription(share?.description ?? "");
  }, [share]);
  return (
    <Modal
      open={share !== null}
      title={t("codexHub.share.edit")}
      okButtonProps={{ disabled: !title.trim() }}
      onCancel={onClose}
      onOk={() =>
        share &&
        codexHubApi
          .updateShare(share.share_id, {
            title: title.trim(),
            description: description.trim() || null,
          })
          .then(onSaved, onError)
      }
      destroyOnHidden
    >
      <Space direction="vertical" style={{ width: "100%" }}>
        <Input
          value={title}
          maxLength={120}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={t("codexHub.share.name")}
        />
        <Input.TextArea
          value={description}
          maxLength={2000}
          autoSize={{ minRows: 2, maxRows: 6 }}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t("codexHub.share.descriptionPlaceholder")}
        />
      </Space>
    </Modal>
  );
}
