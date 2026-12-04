import {
  Button,
  Dropdown,
  Tag,
  Tooltip,
  Typography,
  type MenuProps,
} from "antd";
import {
  ChevronDown,
  ChevronRight,
  Eye,
  Lock,
  Monitor,
  MoreHorizontal,
  Users,
  Zap,
} from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CodexNode } from "../../api/modules/codexHub";
import styles from "./index.module.less";

const { Text } = Typography;

/** "Team" / "Only me" badge telling who can use a machine. */
export function ShareBadge({ shared }: { shared: boolean }) {
  const { t } = useTranslation();
  return (
    <Tooltip
      title={t(shared ? "codexHub.node.sharedTip" : "codexHub.node.privateTip")}
    >
      <Tag
        bordered={false}
        color={shared ? "blue" : "default"}
        icon={shared ? <Users size={10} /> : <Lock size={10} />}
        className={styles.shareBadge}
      >
        {t(shared ? "codexHub.node.shared" : "codexHub.node.private")}
      </Tag>
    </Tooltip>
  );
}

/** Sidebar section listing the team's machines (CloudCLI-style project rail). */
export default function MachineSwitcher({
  nodes,
  emptyState,
  nodeId,
  expandedNodeId,
  details,
  machineIcon,
  botMeta,
  heading,
  emphasized = false,
  onSelect,
  menuFor,
  canConnect,
  connecting,
  onConnect,
  botMetaTooltip,
}: {
  nodes: CodexNode[];
  emptyState?: ReactNode;
  nodeId: string | null;
  expandedNodeId?: string | null;
  details?: ReactNode;
  machineIcon?: (node: CodexNode) => ReactNode;
  botMeta?: (node: CodexNode) => ReactNode;
  botMetaTooltip?: (node: CodexNode) => string;
  heading?: string;
  emphasized?: boolean;
  onSelect: (nodeId: string) => void;
  menuFor: (node: CodexNode) => MenuProps | null;
  canConnect: boolean;
  connecting: boolean;
  onConnect: () => void;
}) {
  const { t } = useTranslation();
  const label = heading ?? t("codexHub.node.title");
  const sortedNodes = [...nodes].sort((a, b) => {
    const aUsable = a.access !== "none" ? 1 : 0;
    const bUsable = b.access !== "none" ? 1 : 0;
    if (aUsable !== bUsable) return bUsable - aUsable;
    if (a.online !== b.online) return a.online ? -1 : 1;
    return 0;
  });
  return (
    <section
      aria-label={label}
      className={
        emphasized
          ? `${styles.sideSection} ${styles.machineGroupMine}`
          : styles.sideSection
      }
    >
      <div className={styles.sideHead}>
        <Text strong>
          {label} · {nodes.length}
        </Text>
        {canConnect && (
          <Tooltip title={t("codexHub.connect.quickHint")}>
            <Button
              size="small"
              type="primary"
              ghost
              icon={<Zap size={12} />}
              loading={connecting}
              onClick={onConnect}
            >
              {t("codexHub.connect.quickShort")}
            </Button>
          </Tooltip>
        )}
      </div>
      <div className={styles.machineList}>
        {nodes.length === 0 &&
          (emptyState ?? (
            <Text type="secondary" className={styles.hint}>
              {t("codexHub.node.empty")}
            </Text>
          ))}
        {sortedNodes.map((n) => {
          const menu = menuFor(n);
          const usable = n.access !== "none";
          const expanded = expandedNodeId === n.node_id;
          const machine = (
            <div
              role="button"
              tabIndex={0}
              aria-disabled={!usable}
              aria-expanded={
                usable && expandedNodeId !== undefined ? expanded : undefined
              }
              className={[
                styles.machineItem,
                n.node_id === nodeId ? styles.machineActive : "",
                !n.online && usable ? styles.machineOffline : "",
                usable ? "" : styles.machineDisabled,
              ].join(" ")}
              onClick={() => usable && onSelect(n.node_id)}
              onKeyDown={(e) => {
                if (
                  usable &&
                  e.target === e.currentTarget &&
                  (e.key === "Enter" || e.key === " ")
                ) {
                  e.preventDefault();
                  onSelect(n.node_id);
                }
              }}
            >
              {usable &&
                expandedNodeId !== undefined &&
                (expanded ? (
                  <ChevronDown size={12} />
                ) : (
                  <ChevronRight size={12} />
                ))}
              <span className={styles.machineIcon}>
                {machineIcon?.(n) ?? <Monitor size={16} />}
                <span
                  className={n.online ? styles.dotOnline : styles.dotOffline}
                />
              </span>
              <div className={styles.machineText}>
                <span className={styles.machineName}>
                  <Text strong ellipsis>
                    {n.name}
                  </Text>
                  {!botMeta && <ShareBadge shared={n.shared} />}
                </span>
                {botMeta ? (
                  <Tooltip title={botMetaTooltip?.(n)}>
                    <Text type="secondary" className={styles.machineBotMeta}>
                      {botMeta(n)}
                    </Text>
                  </Tooltip>
                ) : (
                  <Text
                    type="secondary"
                    ellipsis
                    className={styles.machineMeta}
                  >
                    {[n.owner_username, n.hostname].filter(Boolean).join(" · ")}
                  </Text>
                )}
              </div>
              {n.viewers.length > 0 && (
                <Tooltip
                  title={t("codexHub.node.viewers", {
                    names: n.viewers.join(", "),
                  })}
                >
                  <span className={styles.machineViewers}>
                    <Eye size={12} /> {n.viewers.length}
                  </span>
                </Tooltip>
              )}
              {menu && (
                <Dropdown menu={menu} trigger={["click"]}>
                  <Button
                    size="small"
                    type="text"
                    icon={<MoreHorizontal size={14} />}
                    onClick={(e) => e.stopPropagation()}
                  />
                </Dropdown>
              )}
            </div>
          );
          return (
            <Fragment key={n.node_id}>
              {machine}
              {usable && expanded && details}
            </Fragment>
          );
        })}
      </div>
    </section>
  );
}
