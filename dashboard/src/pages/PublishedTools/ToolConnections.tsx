import type { LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import styles from "./catalog.module.less";

interface ConnectionNode {
  label: string;
  icon: LucideIcon;
}

export default function ToolConnections({
  source,
  tool,
  targets: [first, second],
}: {
  source?: ConnectionNode;
  tool: ConnectionNode;
  targets: [ConnectionNode, ConnectionNode?];
}) {
  const { t } = useTranslation();
  return (
    <div
      className={styles.connections}
      role="img"
      aria-label={[
        t("toolCenter.connections.label"),
        source?.label,
        tool.label,
        first.label,
        second?.label,
      ]
        .filter(Boolean)
        .join(" · ")}
    >
      <svg
        className={styles.connectionLines}
        viewBox="0 0 300 140"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {source && <path d="M50 62 H150" />}
        {second ? (
          <>
            <path d="M150 62 C201 62 199 31 250 31" />
            <path d="M150 62 C201 62 199 93 250 93" />
          </>
        ) : (
          <path d="M150 62 H250" />
        )}
      </svg>
      {source && <Node node={source} position="source" outgoing />}
      <Node node={tool} position="tool" incoming={!!source} outgoing />
      <Node node={first} position={second ? "upper" : "target"} incoming />
      {second && <Node node={second} position="lower" incoming />}
    </div>
  );
}

function Node({
  node: { label, icon: Icon },
  position,
  incoming,
  outgoing,
}: {
  node: ConnectionNode;
  position: "source" | "tool" | "upper" | "lower" | "target";
  incoming?: boolean;
  outgoing?: boolean;
}) {
  return (
    <div className={styles.connectionNode} data-position={position}>
      <div
        className={styles.connectionIcon}
        data-incoming={incoming}
        data-outgoing={outgoing}
      >
        <Icon size={19} aria-hidden="true" />
      </div>
      <span>{label}</span>
    </div>
  );
}
