import type { LucideIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import styles from "./catalog.module.less";

interface ConnectionNode {
  label: string;
  icon: LucideIcon;
  details: ReactNode;
}

type Position = "source" | "tool" | "upper" | "lower" | "target";

export default function ToolConnections({
  status,
  source,
  tool,
  targets: [first, second],
}: {
  status: ReactNode;
  source?: ConnectionNode;
  tool: ConnectionNode;
  targets: [ConnectionNode, ConnectionNode?];
}) {
  const { t } = useTranslation();
  const panelId = useId();
  const [activePosition, setActivePosition] = useState<Position | null>(null);
  const nodes: [Position, ConnectionNode | undefined][] = [
    ["source", source],
    ["tool", tool],
    [second ? "upper" : "target", first],
    ["lower", second],
  ];
  const activeNode = nodes.find(
    ([position]) => position === activePosition,
  )?.[1];

  return (
    <article className={styles.card} aria-label={tool.label}>
      <div
        className={styles.connections}
        role="group"
        aria-label={t("toolCenter.connections.label")}
      >
        <div className={styles.connectionStatus}>{status}</div>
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
        {nodes.map(([position, node]) => {
          if (!node) return null;
          const { icon: Icon, label } = node;
          const expanded = activePosition === position;
          return (
            <button
              key={position}
              type="button"
              id={panelId + "-" + position}
              className={styles.connectionNode}
              data-position={position}
              title={label}
              aria-expanded={expanded}
              aria-controls={panelId}
              onClick={() => setActivePosition(expanded ? null : position)}
            >
              <span
                className={styles.connectionIcon}
                data-incoming={
                  position !== "source" && (position !== "tool" || !!source)
                }
                data-outgoing={position === "source" || position === "tool"}
              >
                <Icon size={19} aria-hidden="true" />
              </span>
              <span className={styles.connectionLabel}>{label}</span>
            </button>
          );
        })}
      </div>
      <section
        id={panelId}
        className={styles.details}
        aria-labelledby={
          activeNode ? panelId + "-" + activePosition : undefined
        }
        hidden={!activeNode}
      >
        {activeNode?.details}
      </section>
    </article>
  );
}
