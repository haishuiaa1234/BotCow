import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Button, Empty, Flex, Popconfirm, Switch, Tooltip } from "antd";
import cx from "classnames";
import {
  CheckCircle,
  Loader2,
  Monitor,
  Plug,
  Plus,
  RadioTower,
  RefreshCw,
  Trash2,
} from "lucide-react";
import {
  codexChannelsApi,
  type CodexChannel,
} from "../../../api/modules/codexChannels";
import { codexHubApi, type CodexNode } from "../../../api/modules/codexHub";
import { CardSkeleton } from "../../../components/Skeleton";
import selectorStyles from "../../../components/AgentSelector.module.less";
import { CHANNEL_ICONS } from "./components/constants";
import CodexChannelDrawer from "./components/CodexChannelDrawer";
import styles from "./index.module.less";

export default function CodexChannelsPanel({ nodeId }: { nodeId?: string }) {
  const { t } = useTranslation();
  const label = (key: string) => t(`channels.codex.${key}`);
  const [rows, setRows] = useState<CodexChannel[]>([]);
  const [nodes, setNodes] = useState<CodexNode[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | undefined>(
    nodeId,
  );
  const [editing, setEditing] = useState<CodexChannel | null>();
  const [loading, setLoading] = useState(true);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string>();
  const [probing, setProbing] = useState<string>();
  const [feedback, setFeedback] = useState<{ key: string; ok: boolean }>();

  const activeNodeId = nodeId ?? selectedNodeId;

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [channels, machines] = await Promise.all([
        codexChannelsApi.list(nodeId),
        codexHubApi.listBots(),
      ]);
      const operable = machines
        .filter((node) => node.access === "operate" && node.kind !== "claude")
        .sort((a, b) => Number(b.online) - Number(a.online));
      setRows(channels);
      setNodes(operable);
      if (!nodeId) {
        setSelectedNodeId((cur) =>
          cur && operable.some((n) => n.node_id === cur)
            ? cur
            : operable[0]?.node_id,
        );
      }
    } catch {
      setFeedback({ key: "loadError", ok: false });
    } finally {
      setLoading(false);
    }
  }, [nodeId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const open = (row: CodexChannel | null) => {
    setEditing(row);
  };

  const toggleEnabled = async (row: CodexChannel, checked: boolean) => {
    setTogglingId(row.channel_id);
    try {
      await codexChannelsApi.save(
        {
          name: row.name,
          node_id: row.node_id,
          bot_id: row.bot_id,
          session_scope: row.session_scope,
          fixed_thread_id: row.fixed_thread_id,
          allowed_users: row.allowed_users,
          allowed_groups: row.allowed_groups,
          enabled: checked,
        },
        row.channel_id,
      );
      await reload();
    } catch {
      setFeedback({ key: "saveError", ok: false });
    } finally {
      setTogglingId(undefined);
    }
  };

  const probe = async (row: CodexChannel) => {
    setProbing(row.channel_id);
    try {
      const result = await codexChannelsApi.test(row.channel_id);
      setFeedback({
        ok: result.ok && result.node_online,
        key: result.ok
          ? result.node_online
            ? "testOk"
            : "offline"
          : "testFailed",
      });
      await reload();
    } catch {
      setFeedback({ ok: false, key: "testFailed" });
    } finally {
      setProbing(undefined);
    }
  };

  const remove = async (row: CodexChannel) => {
    try {
      await codexChannelsApi.remove(row.channel_id);
      setFeedback(undefined);
      await reload();
    } catch {
      setFeedback({ ok: false, key: "deleteError" });
    }
  };

  const visibleRows = activeNodeId
    ? rows.filter((row) => row.node_id === activeNodeId)
    : rows;

  const renderStatusBadge = (row: CodexChannel) => {
    if (probing === row.channel_id) {
      return (
        <span className={cx(styles.statusBadge, styles.statusChecking)}>
          <Loader2 size={14} />
          {t("channels.checking")}
        </span>
      );
    }
    if (!row.enabled) {
      return (
        <span className={cx(styles.statusBadge, styles.statusInactive)}>
          {label("disabled")}
        </span>
      );
    }
    if (!row.node_online) {
      return (
        <span className={cx(styles.statusBadge, styles.statusDisconnected)}>
          <Plug size={14} />
          {label("offline")}
        </span>
      );
    }
    if (row.connected) {
      return (
        <span className={cx(styles.statusBadge, styles.statusConnected)}>
          <CheckCircle size={14} />
          {label("connected")}
        </span>
      );
    }
    return (
      <span className={cx(styles.statusBadge, styles.statusDisconnected)}>
        <Plug size={14} />
        {label("disconnected")}
      </span>
    );
  };

  return (
    <div className={styles.channelsPanel}>
      {!nodeId && nodes.length > 0 && (
        <div
          className={selectorStyles.wrap}
          style={{
            marginBottom: 14,
            padding: "8px 12px",
            borderRadius: "var(--fn-radius-lg)",
            border: "1px solid var(--fn-border-secondary)",
            background: "var(--fn-bg-primary)",
          }}
        >
          <div className={selectorStyles.row}>
            <span className={selectorStyles.label}>Codex</span>
            <div
              className={selectorStyles.track}
              style={{ flexWrap: "wrap", gap: "6px 8px" }}
            >
              {nodes.map((node) => {
                const active = node.node_id === activeNodeId;
                return (
                  <button
                    key={node.node_id}
                    type="button"
                    className={
                      active ? selectorStyles.chipActive : selectorStyles.chip
                    }
                    style={
                      active
                        ? ({
                            "--chip-accent": "#10b981",
                          } as React.CSSProperties)
                        : undefined
                    }
                    onClick={() => setSelectedNodeId(node.node_id)}
                  >
                    <span className={selectorStyles.chipIcon}>
                      <Monitor size={13} />
                    </span>
                    <span className={selectorStyles.chipName}>{node.name}</span>
                    <span
                      className={selectorStyles.stateDot}
                      data-state={node.online ? "running" : "stopped"}
                    />
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <div className={styles.channelsToolbar}>
        <span className={styles.channelsStats}>
          {t("channels.statsSummary", {
            supported: 1,
            configured: visibleRows.length,
          })}
        </span>
        <Flex gap={8}>
          <Button
            icon={<RefreshCw size={14} />}
            loading={loading}
            onClick={() => void reload()}
          >
            {label("refresh")}
          </Button>
          {nodes.length > 0 && (
            <Button
              type="primary"
              icon={<Plus size={14} />}
              onClick={() => open(null)}
            >
              {label("add")}
            </Button>
          )}
        </Flex>
      </div>

      {feedback && (
        <Alert
          type={feedback.ok ? "success" : "error"}
          showIcon
          closable
          message={label(feedback.key)}
          onClose={() => setFeedback(undefined)}
          style={{ marginBottom: 12 }}
        />
      )}

      {loading && rows.length === 0 ? (
        <div className={styles.channelsBody}>
          <CardSkeleton count={1} />
        </div>
      ) : !nodes.length ? (
        <div className={styles.channelsBody}>
          <Empty description={label("noNodes")} style={{ marginTop: 32 }} />
        </div>
      ) : visibleRows.length === 0 ? (
        <div className={styles.channelsBody}>
          <div className={styles.channelsGrid}>
            <div
              role="button"
              tabIndex={0}
              className={cx(
                styles.channelCard,
                styles.normal,
                hoverId === "preset-wecom" && styles.hover,
              )}
              onClick={() => open(null)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  open(null);
                }
              }}
              onMouseEnter={() => setHoverId("preset-wecom")}
              onMouseLeave={() => setHoverId(null)}
            >
              <div className={styles.cardTop}>
                <img
                  src={CHANNEL_ICONS.wecom}
                  alt={label("wecom")}
                  className={styles.channelIcon}
                />
                <span className={styles.cardTitle}>{label("wecom")}</span>
                <span onClick={(e) => e.stopPropagation()}>
                  <Switch
                    size="small"
                    checked={false}
                    onChange={() => open(null)}
                  />
                </span>
              </div>
              <p className={styles.cardDescription}>
                {t("channels.wecomDesc")}
              </p>
              <div className={styles.cardBottom}>
                <span className={cx(styles.statusBadge, styles.statusInactive)}>
                  <Plug size={14} />
                  {label("disabled")}
                </span>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className={styles.channelsBody}>
          <div className={styles.channelsGrid}>
            {visibleRows.map((row) => {
              const desc = [row.bot_id, label(row.session_scope)]
                .filter(Boolean)
                .join(" · ");
              return (
                <div
                  key={row.channel_id}
                  role="button"
                  tabIndex={0}
                  className={cx(
                    styles.channelCard,
                    row.enabled ? styles.enabled : styles.normal,
                    hoverId === row.channel_id && styles.hover,
                  )}
                  onClick={() => open(row)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      open(row);
                    }
                  }}
                  onMouseEnter={() => setHoverId(row.channel_id)}
                  onMouseLeave={() => setHoverId(null)}
                >
                  <div className={styles.cardTop}>
                    <img
                      src={CHANNEL_ICONS.wecom}
                      alt={label("wecom")}
                      className={styles.channelIcon}
                    />
                    <span className={styles.cardTitle}>{row.name}</span>
                    <span onClick={(e) => e.stopPropagation()}>
                      <Switch
                        size="small"
                        checked={row.enabled}
                        loading={togglingId === row.channel_id}
                        onChange={(checked) => void toggleEnabled(row, checked)}
                      />
                    </span>
                  </div>
                  <p className={styles.cardDescription} title={desc}>
                    {desc}
                  </p>
                  <div
                    className={styles.cardBottom}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    {renderStatusBadge(row)}
                    <Flex
                      gap={2}
                      onClick={(e) => e.stopPropagation()}
                      style={{ flexShrink: 0 }}
                    >
                      <Tooltip title={label("test")}>
                        <Button
                          size="small"
                          type="text"
                          aria-label={label("test")}
                          loading={probing === row.channel_id}
                          icon={<RadioTower size={14} />}
                          onClick={() => void probe(row)}
                        />
                      </Tooltip>
                      <Popconfirm
                        title={label("confirmDelete")}
                        onConfirm={() => void remove(row)}
                      >
                        <Button
                          size="small"
                          type="text"
                          danger
                          title={label("delete")}
                          aria-label={label("delete")}
                          icon={<Trash2 size={14} />}
                        />
                      </Popconfirm>
                    </Flex>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <CodexChannelDrawer
        open={editing !== undefined}
        editing={editing ?? null}
        defaultNodeId={activeNodeId}
        nodes={nodes}
        onClose={() => setEditing(undefined)}
        onSaved={async () => {
          setFeedback(undefined);
          await reload();
        }}
      />
    </div>
  );
}
