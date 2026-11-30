import { Wrench, type LucideIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import styles from "./catalog.module.less";

interface ConnectionNode {
  label: string;
  icon: LucideIcon;
  details: ReactNode;
}

type Position = "source" | "tool" | "upper" | "lower" | "target";

export default function ToolConnections({
  description,
  titlePath,
  status,
  source,
  tool,
  targets: [first, second],
}: {
  description?: string;
  titlePath?: string;
  status: ReactNode;
  source?: ConnectionNode;
  tool: Omit<ConnectionNode, "icon">;
  targets: [ConnectionNode, ConnectionNode?];
}) {
  const { t } = useTranslation();
  const panelId = useId();
  const titleId = panelId + "-title";
  const [activePosition, setActivePosition] = useState<Position | null>(null);
  const nodes: [Position, ConnectionNode | undefined][] = [
    ["source", source],
    ["tool", { ...tool, icon: Wrench }],
    [second ? "upper" : "target", first],
    ["lower", second],
  ];
  const activeNode = nodes.find(
    ([position]) => position === activePosition,
  )?.[1];

  return (
    <article className={styles.card} aria-labelledby={titleId}>
      <header className={styles.cardHeader}>
        <h2 id={titleId} className={styles.cardTitle}>
          {titlePath ? <Link to={titlePath}>{tool.label}</Link> : tool.label}
        </h2>
        <div className={styles.cardStatus}>{status}</div>
        {description?.trim() && (
          <p className={styles.description}>{description}</p>
        )}
      </header>
      <div
        className={styles.connections}
        role="group"
        aria-label={t("toolCenter.connections.label")}
      >
        <svg
          className={styles.connectionLines}
          viewBox="0 0 300 156"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {source && <path d="M50 70 H150" />}
          {second ? (
            <>
              <path d="M150 70 H176" />
              <path d="M176 70 C205 70 204 35 233 35 H250" />
              <path d="M176 70 C205 70 204 105 233 105 H250" />
            </>
          ) : (
            <path d="M150 70 H250" />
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
              aria-label={position === "tool" ? label : undefined}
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
              <span className={styles.connectionLabel}>
                {position === "tool" ? t("toolCenter.connections.tool") : label}
              </span>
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
