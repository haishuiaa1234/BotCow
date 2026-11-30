import type { ReactNode } from "react";
import {
  ChevronRight,
  Database,
  Monitor,
  Plug,
  Server,
  Workflow,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { PublishedTool } from "../../api/modules/publishedTools";
import ToolConnections from "./ToolConnections";
import { ToolRuntime, ToolStatus, UninstallTool } from "./ToolInfo";
import styles from "./catalog.module.less";

interface CardProps {
  name: string;
  to: string;
  icon: ReactNode;
  status: ReactNode;
  connections: ReactNode;
  description?: string;
  fields: ReadonlyArray<{ label: string; value: ReactNode; wide?: boolean }>;
  footer?: ReactNode;
}

export function ToolCatalogCard({
  name,
  to,
  icon,
  status,
  connections,
  description,
  fields,
  footer,
}: CardProps) {
  return (
    <article className={styles.card} aria-label={name}>
      <header className={styles.header}>
        <span className={styles.icon} aria-hidden="true">
          {icon}
        </span>
        <h2 className={styles.title}>
          <Link to={to}>
            <span>{name}</span>
            <ChevronRight size={15} aria-hidden="true" />
          </Link>
        </h2>
        <span className={styles.status}>{status}</span>
      </header>
      {connections}
      {description && <p className={styles.description}>{description}</p>}
      <dl className={styles.fields}>
        {fields.map(({ label, value, wide }) => (
          <div
            key={label}
            className={styles.field}
            data-wide={wide || undefined}
          >
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {footer && <footer className={styles.footer}>{footer}</footer>}
    </article>
  );
}

export function PublishedToolCard({
  tool,
  onRemoved,
}: {
  tool: PublishedTool;
  onRemoved: () => void;
}) {
  const { t } = useTranslation();
  const unspecified = t("toolDevelopment.unspecified");

  return (
    <ToolCatalogCard
      name={tool.name}
      to={"/tool-center/" + encodeURIComponent(tool.tool_id)}
      icon={<Workflow size={21} />}
      status={<ToolStatus tool={tool} />}
      connections={
        <ToolConnections
          source={
            tool.data_sources?.length
              ? { label: t("toolDevelopment.steps.data"), icon: Database }
              : undefined
          }
          tool={{ label: t("toolCenter.connections.tool"), icon: Workflow }}
          targets={[
            {
              label: t("toolCenter.runtimeMachine"),
              icon: tool.local_service ? Monitor : Server,
            },
            tool.systems?.trim()
              ? { label: t("toolDevelopment.systems"), icon: Plug }
              : undefined,
          ]}
        />
      }
      description={tool.description}
      fields={[
        {
          label: t("toolDevelopment.scope"),
          value: tool.applicable_scope || unspecified,
          wide: true,
        },
        {
          label: t("toolCenter.runtimeMachine"),
          value: <ToolRuntime tool={tool} />,
        },
        {
          label: t("toolDevelopment.systems"),
          value: tool.systems || unspecified,
        },
        {
          label: t("toolDevelopment.steps.data"),
          wide: true,
          value: tool.data_sources?.length ? (
            <ul className={styles.tags}>
              {tool.data_sources.map((source) => (
                <li key={source}>{t("toolDevelopment.sources." + source)}</li>
              ))}
            </ul>
          ) : (
            unspecified
          ),
        },
      ]}
      footer={
        <>
          <div className={styles.attribution}>
            <span>{t("toolCenter.owner", { name: tool.owner_name })}</span>
            <span>{t("toolCenter.version", { version: tool.version })}</span>
          </div>
          {tool.can_manage && (
            <UninstallTool tool={tool} onRemoved={onRemoved} />
          )}
        </>
      }
    />
  );
}
