import { lazy, Suspense, useCallback, useMemo } from "react";
import { Spin } from "antd";
import { useTranslation } from "react-i18next";
import { Globe, Server, SquareTerminal, TerminalSquare } from "lucide-react";
import PageShell from "../../../layouts/PageShell";
import { usePathTabs } from "../../../hooks/usePathTabs";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { userCan, userCanAny } from "../../../utils/permissions";
import styles from "./index.module.less";

const TerminalPage = lazy(() => import("../Terminal"));
const RemoteBrowserPage = lazy(() => import("../RemoteBrowser"));
const CloudHostsPage = lazy(() => import("../CloudHosts"));
const CodexHubPage = lazy(() => import("../../Codex"));

export type WorkbenchTab = "terminal" | "browser" | "cloud" | "codex";

const WORKBENCH_TABS = [
  "browser",
  "terminal",
  "cloud",
  "codex",
] as const satisfies readonly WorkbenchTab[];

const TAB_ICONS = {
  browser: Globe,
  terminal: TerminalSquare,
  cloud: Server,
  codex: SquareTerminal,
} as const;

interface WorkbenchPageProps {
  /** True when the workbench keep-alive surface is currently shown. */
  isVisible?: boolean;
}

export default function WorkbenchPage({
  isVisible = true,
}: WorkbenchPageProps) {
  const { t } = useTranslation();
  const user = useCurrentUser();
  const isAllowed = useCallback(
    (tab: WorkbenchTab) =>
      tab === "cloud"
        ? userCanAny(user, ["browser", "terminal"])
        : tab === "codex"
        ? userCan(user, "codex_hub")
        : userCan(user, tab),
    [user],
  );
  const defaultTab: WorkbenchTab =
    WORKBENCH_TABS.find((tab) => isAllowed(tab)) ?? "terminal";

  const { activeTab, handleTabChange, isMounted } = usePathTabs({
    basePath: "/workbench",
    tabs: WORKBENCH_TABS,
    storageKey: "octop:workbench:tab",
    defaultTab,
    isAllowed,
  });

  const pathTabs = useMemo(
    () => ({
      value: activeTab,
      onChange: handleTabChange,
      options: WORKBENCH_TABS.filter((value) => isAllowed(value)).map(
        (value) => {
          const Icon = TAB_ICONS[value];
          return {
            value,
            label: t(`workbench.tabs.${value}`),
            icon: <Icon size={14} strokeWidth={1.75} />,
          };
        },
      ),
    }),
    [activeTab, handleTabChange, isAllowed, t],
  );

  const browserVisible = isVisible && activeTab === "browser";
  const terminalVisible = isVisible && activeTab === "terminal";
  const pageTitle = `${t("workbench.title")} / ${t(
    `workbench.tabs.${activeTab}`,
  )}`;

  return (
    <PageShell
      title={pageTitle}
      subtitle={t("workbench.description")}
      fill
      pathTabs={pathTabs}
    >
      <div className={styles.panels}>
        {isMounted("browser") && (
          <div
            className={styles.panel}
            style={{ display: activeTab === "browser" ? "flex" : "none" }}
            aria-hidden={activeTab !== "browser"}
          >
            <Suspense fallback={<Spin />}>
              <RemoteBrowserPage embedded isVisible={browserVisible} />
            </Suspense>
          </div>
        )}
        {isMounted("terminal") && (
          <div
            className={styles.panel}
            style={{ display: activeTab === "terminal" ? "flex" : "none" }}
            aria-hidden={activeTab !== "terminal"}
          >
            <Suspense fallback={<Spin />}>
              <TerminalPage embedded isVisible={terminalVisible} />
            </Suspense>
          </div>
        )}
        {isMounted("cloud") && (
          <div
            className={styles.panel}
            style={{ display: activeTab === "cloud" ? "flex" : "none" }}
            aria-hidden={activeTab !== "cloud"}
          >
            <Suspense fallback={<Spin />}>
              <CloudHostsPage isVisible={isVisible && activeTab === "cloud"} />
            </Suspense>
          </div>
        )}
        {isMounted("codex") && (
          <div
            className={styles.panel}
            style={{ display: activeTab === "codex" ? "flex" : "none" }}
            aria-hidden={activeTab !== "codex"}
          >
            <Suspense fallback={<Spin />}>
              <CodexHubPage
                embedded
                isVisible={isVisible && activeTab === "codex"}
              />
            </Suspense>
          </div>
        )}
      </div>
    </PageShell>
  );
}
