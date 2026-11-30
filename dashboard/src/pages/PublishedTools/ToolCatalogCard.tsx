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
    <ToolConnections
      source={
        tool.data_sources?.length
          ? {
              label: t("toolDevelopment.steps.data"),
              icon: Database,
              details: (
                <ul className={styles.tags}>
                  {tool.data_sources.map((source) => (
                    <li key={source}>
                      {t("toolDevelopment.sources." + source)}
                    </li>
                  ))}
                </ul>
              ),
            }
          : undefined
      }
      tool={{
        label: tool.name,
        icon: Workflow,
        details: (
          <>
            {tool.description && (
              <p className={styles.description}>{tool.description}</p>
            )}
            <dl className={styles.field}>
              <dt>{t("toolDevelopment.scope")}</dt>
              <dd>{tool.applicable_scope || unspecified}</dd>
            </dl>
            <div className={styles.attribution}>
              <span>{t("toolCenter.owner", { name: tool.owner_name })}</span>
              <span>{t("toolCenter.version", { version: tool.version })}</span>
            </div>
            <div className={styles.actions}>
              <Link
                className={styles.detailsLink}
                to={"/tool-center/" + encodeURIComponent(tool.tool_id)}
              >
                {t("toolCenter.connections.openTool")}
                <ChevronRight size={15} aria-hidden="true" />
              </Link>
              {tool.can_manage && (
                <UninstallTool tool={tool} onRemoved={onRemoved} />
              )}
            </div>
          </>
        ),
      }}
      targets={[
        {
          label: t("toolCenter.runtimeMachine"),
          icon: tool.local_service ? Monitor : Server,
          details: (
            <div className={styles.actions}>
              <ToolRuntime tool={tool} />
              <ToolStatus tool={tool} />
            </div>
          ),
        },
        tool.systems?.trim()
          ? {
              label: t("toolDevelopment.systems"),
              icon: Plug,
              details: tool.systems,
            }
          : undefined,
      ]}
    />
  );
}
