import {
  Button,
  Dropdown,
  Tag,
  Tooltip,
  Typography,
  type MenuProps,
} from "antd";
import { Eye, Lock, Monitor, MoreHorizontal, Users, Zap } from "lucide-react";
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
  sections,
  nodeId,
  botMeta,
  onSelect,
  menuFor,
  canConnect,
  connecting,
  onConnect,
}: {
  nodes: CodexNode[];
  sections?: Array<{
    key: string;
    label: React.ReactNode;
    nodes: CodexNode[];
    emphasized?: boolean;
  }>;
  nodeId: string | null;
  botMeta?: (node: CodexNode) => string;
  onSelect: (nodeId: string) => void;
  menuFor: (node: CodexNode) => MenuProps | null;
  canConnect: boolean;
  connecting: boolean;
  onConnect: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={styles.sideSection}>
      <div className={styles.sideHead}>
        <Text strong>
          {t("codexHub.node.title")} · {nodes.length}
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
      <div className={styles.machineGroups}>
        {(sections ?? [{ key: "all", label: null, nodes }]).map((section) => (
          <div
            key={section.key}
            className={
              section.emphasized ? styles.machineGroupMine : styles.machineGroup
            }
          >
            {section.label && (
              <div className={styles.machineGroupTitle}>{section.label}</div>
            )}
            <div className={styles.machineList}>
              {section.nodes.length === 0 && (
                <Text type="secondary" className={styles.hint}>
                  {t("codexHub.node.empty")}
                </Text>
              )}
              {section.nodes.map((n) => {
                const menu = menuFor(n);
                const usable = n.access !== "none";
                return (
                  <div
                    key={n.node_id}
                    role="button"
                    tabIndex={0}
                    aria-disabled={!usable}
                    className={[
                      styles.machineItem,
                      n.node_id === nodeId ? styles.machineActive : "",
                      usable ? "" : styles.machineDisabled,
                    ].join(" ")}
                    onClick={() => usable && onSelect(n.node_id)}
                    onKeyDown={(e) => {
                      if (usable && (e.key === "Enter" || e.key === " ")) {
                        onSelect(n.node_id);
                      }
                    }}
                  >
                    <span className={styles.machineIcon}>
                      <Monitor size={16} />
                      <span
                        className={
                          n.online ? styles.dotOnline : styles.dotOffline
                        }
                      />
                    </span>
                    <div className={styles.machineText}>
                      <span className={styles.machineName}>
                        <Text strong ellipsis>
                          {n.name}
                        </Text>
                        <ShareBadge shared={n.shared} />
                      </span>
                      <Text
                        type="secondary"
                        ellipsis={{ tooltip: botMeta?.(n) }}
                        className={styles.machineMeta}
                      >
                        {botMeta
                          ? botMeta(n)
                          : [n.owner_username, n.hostname]
                              .filter(Boolean)
                              .join(" · ")}
                      </Text>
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
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
