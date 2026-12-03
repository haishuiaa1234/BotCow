import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Modal } from "antd";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Bot,
  Globe,
  Moon,
  PanelLeft,
  Rows3,
  Search,
  Server,
  SquareTerminal,
  Sun,
  TerminalSquare,
} from "lucide-react";
import { buildNavSections } from "../../layouts/sidebarNav";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useServerCapabilities } from "../../hooks/useServerCapabilities";
import { useAgent } from "../../context/AgentContext";
import { useTheme } from "../../context/ThemeContext";
import { useWebsites } from "../../pages/Websites/useWebsites";
import { openWebsiteFromMenu } from "../../pages/Websites/navigation";
import { userCan, userCanAny } from "../../utils/permissions";
import styles from "./index.module.less";

export const OPEN_COMMAND_PALETTE_EVENT = "octop:open-command-palette";

export function openCommandPalette(): void {
  window.dispatchEvent(new Event(OPEN_COMMAND_PALETTE_EVENT));
}

interface PaletteEntry {
  id: string;
  group: "pages" | "websites" | "agents" | "actions";
  title: string;
  meta?: string;
  keywords: string;
  icon: ReactNode;
  run: () => void;
}

const NAV_KEYWORDS: Record<string, string> = {
  chat: "chat conversation message im 需求 对话 聊天 消息",
  experts: "experts agents bot 专家 智能体",
  tasks: "cron schedule automation 自动化 定时 任务",
  "token-usage": "token usage cost quota 统计 用量",
  personalization: "skills memory subagents mbti 个性化 技能 记忆 人格",
  "knowledge-bases": "knowledge rag vector 知识库 文档",
  "skill-packages": "skill packages 技能包",
  connectors: "connectors mcp oauth 连接器",
  channels: "channels wecom feishu dingtalk telegram 通道 渠道 企微 飞书 钉钉",
  bridge: "bridge remote cloud 云端协同 桥接",
  workbench: "workbench codex terminal browser cloud 工作台 终端 浏览器",
  "tool-center": "tools lims publish 工具中心 工具开发",
  "mcp-toolbox": "mcp toolbox sql database postgres mysql 开发中心 数据库",
  "tool-executors": "executors machines nodes 机器管理 执行节点",
  "remote-desktop": "desktop phone mobile 远程桌面 手机",
  acp: "acp runner cursor codebuddy kimi 协作",
  "admin-users": "users roles groups sso oidc ldap 用户 角色 权限 组织",
  models: "models providers llm ollama voice 模型 供应商 语音",
  "admin-feedback": "benchmark evaluation feedback 评测 反馈",
  "admin-security": "security audit hitl pii 安全 审计 防护",
  "admin-storage": "storage cos s3 docker sandbox 存储 沙箱",
  "admin-plugins": "plugins market 插件",
  "admin-websites": "websites embed links 网站管理 业务网站",
  "admin-advanced":
    "advanced env backup tls update 应用设置 环境变量 备份 更新",
};

function isCodeSurfaceFocused(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(
    target.closest(".xterm, .monaco-editor, .cm-editor, [data-no-cmdk]"),
  );
}

interface CommandPaletteProps {
  onToggleSidebar?: () => void;
}

export default function CommandPalette({
  onToggleSidebar,
}: CommandPaletteProps) {
  const [open, setOpen] = useState(false);

  const close = useCallback(() => {
    setOpen(false);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "k"
      ) {
        if (!open && isCodeSurfaceFocused(event.target)) return;
        event.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    const onOpenEvent = () => {
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, onOpenEvent);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, onOpenEvent);
    };
  }, [open]);

  if (!open) return null;

  return (
    <CommandPaletteDialog onClose={close} onToggleSidebar={onToggleSidebar} />
  );
}

function CommandPaletteDialog({
  onClose,
  onToggleSidebar,
}: {
  onClose: () => void;
  onToggleSidebar?: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const user = useCurrentUser();
  const { mobileEnabled } = useServerCapabilities();
  const { agents } = useAgent();
  const { isDark, toggle, density, setDensity } = useTheme();
  const websites = useWebsites();

  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
  }, []);

  const entries = useMemo<PaletteEntry[]>(() => {
    const out: PaletteEntry[] = [];
    const sections = buildNavSections(user, { mobileEnabled });
    for (const section of sections) {
      const groupTitle = section.groupKey ? t(section.groupKey) : undefined;
      for (const item of section.items) {
        const title = item.label || t(item.labelKey);
        out.push({
          id: `page:${item.key}`,
          group: "pages",
          title,
          meta: groupTitle,
          keywords: `${title} ${item.path} ${item.key} ${
            NAV_KEYWORDS[item.key] ?? ""
          }`.toLowerCase(),
          icon: item.icon,
          run: () => navigate(item.path),
        });
      }
    }

    // Direct shortcuts for Workbench tabs when permitted.
    const workbenchTitle = t("workbench.title");
    if (userCan(user, "codex_hub")) {
      const label = `${workbenchTitle} / ${t("workbench.tabs.codex")}`;
      out.push({
        id: "page:workbench:codex",
        group: "pages",
        title: label,
        meta: "/workbench/codex",
        keywords: `${label} codex hub 需求 协作 开发`.toLowerCase(),
        icon: <SquareTerminal size={15} strokeWidth={1.8} />,
        run: () => navigate("/workbench/codex"),
      });
    }
    if (userCan(user, "terminal")) {
      const label = `${workbenchTitle} / ${t("workbench.tabs.terminal")}`;
      out.push({
        id: "page:workbench:terminal",
        group: "pages",
        title: label,
        meta: "/workbench/terminal",
        keywords: `${label} terminal shell bash 终端`.toLowerCase(),
        icon: <TerminalSquare size={15} strokeWidth={1.8} />,
        run: () => navigate("/workbench/terminal"),
      });
    }
    if (userCan(user, "browser")) {
      const label = `${workbenchTitle} / ${t("workbench.tabs.browser")}`;
      out.push({
        id: "page:workbench:browser",
        group: "pages",
        title: label,
        meta: "/workbench/browser",
        keywords: `${label} browser chrome 浏览器`.toLowerCase(),
        icon: <Globe size={15} strokeWidth={1.8} />,
        run: () => navigate("/workbench/browser"),
      });
    }
    if (userCanAny(user, ["browser", "terminal"])) {
      const label = `${workbenchTitle} / ${t("workbench.tabs.cloud")}`;
      out.push({
        id: "page:workbench:cloud",
        group: "pages",
        title: label,
        meta: "/workbench/cloud",
        keywords: `${label} cloud host 云主机`.toLowerCase(),
        icon: <Server size={15} strokeWidth={1.8} />,
        run: () => navigate("/workbench/cloud"),
      });
    }

    for (const site of websites) {
      out.push({
        id: `website:${site.website_id}`,
        group: "websites",
        title: site.name,
        meta: site.url,
        keywords: `${site.name} ${site.url} website 业务网站`.toLowerCase(),
        icon: <Globe size={15} strokeWidth={1.8} />,
        run: () => {
          if (!openWebsiteFromMenu(site)) {
            navigate(`/websites/${site.website_id}`);
          }
        },
      });
    }

    for (const agent of agents) {
      out.push({
        id: `agent:${agent.agent_id}`,
        group: "agents",
        title: agent.name,
        meta: agent.agent_id,
        keywords:
          `${agent.name} ${agent.agent_id} agent expert 专家`.toLowerCase(),
        icon: <Bot size={15} strokeWidth={1.8} />,
        run: () => navigate(`/chat/${encodeURIComponent(agent.agent_id)}`),
      });
    }

    out.push({
      id: "action:theme",
      group: "actions",
      title: t("commandPalette.actionToggleTheme"),
      meta: isDark ? t("account.themeDark") : t("account.themeLight"),
      keywords: "theme dark light appearance 主题 浅色 深色 暗黑".toLowerCase(),
      icon: isDark ? (
        <Sun size={15} strokeWidth={1.8} />
      ) : (
        <Moon size={15} strokeWidth={1.8} />
      ),
      run: () => toggle(),
    });

    out.push({
      id: "action:density",
      group: "actions",
      title: t("commandPalette.actionToggleDensity"),
      meta:
        density === "compact"
          ? t("account.densityCompact")
          : t("account.densityDefault"),
      keywords: "density compact comfortable 密度 紧凑 默认".toLowerCase(),
      icon: <Rows3 size={15} strokeWidth={1.8} />,
      run: () => setDensity(density === "compact" ? "comfortable" : "compact"),
    });

    if (onToggleSidebar) {
      out.push({
        id: "action:sidebar",
        group: "actions",
        title: t("commandPalette.actionToggleSidebar"),
        keywords:
          "sidebar nav collapse expand 侧边栏 导航 展开 收起".toLowerCase(),
        icon: <PanelLeft size={15} strokeWidth={1.8} />,
        run: () => onToggleSidebar(),
      });
    }

    return out;
  }, [
    agents,
    density,
    isDark,
    mobileEnabled,
    navigate,
    onToggleSidebar,
    setDensity,
    t,
    toggle,
    user,
    websites,
  ]);

  const filtered = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return entries;
    return entries.filter((entry) =>
      terms.every((term) => entry.keywords.includes(term)),
    );
  }, [entries, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const runEntry = useCallback(
    (entry: PaletteEntry | undefined) => {
      if (!entry) return;
      onClose();
      entry.run();
    },
    [onClose],
  );

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (filtered.length > 0) {
        setActiveIndex((prev) => (prev + 1) % filtered.length);
      }
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (filtered.length > 0) {
        setActiveIndex(
          (prev) => (prev - 1 + filtered.length) % filtered.length,
        );
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      runEntry(filtered[activeIndex]);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  };

  useEffect(() => {
    if (!listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(
      `[data-palette-idx="${activeIndex}"]`,
    );
    activeEl?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex]);

  const grouped = useMemo(() => {
    const order: PaletteEntry["group"][] = [
      "pages",
      "websites",
      "agents",
      "actions",
    ];
    const labels: Record<PaletteEntry["group"], string> = {
      pages: t("commandPalette.groupPages"),
      websites: t("commandPalette.groupWebsites"),
      agents: t("commandPalette.groupAgents"),
      actions: t("commandPalette.groupActions"),
    };
    const buckets: {
      key: PaletteEntry["group"];
      label: string;
      items: { entry: PaletteEntry; flatIndex: number }[];
    }[] = [];
    for (const group of order) {
      const items: { entry: PaletteEntry; flatIndex: number }[] = [];
      filtered.forEach((entry, idx) => {
        if (entry.group === group) items.push({ entry, flatIndex: idx });
      });
      if (items.length > 0) {
        buckets.push({ key: group, label: labels[group], items });
      }
    }
    return buckets;
  }, [filtered, t]);

  return (
    <Modal
      open
      onCancel={onClose}
      footer={null}
      closable={false}
      width={540}
      style={{ top: "14vh" }}
      className={styles.modal}
      destroyOnClose
    >
      <div className={styles.searchRow}>
        <Search size={16} strokeWidth={1.8} className={styles.searchIcon} />
        <input
          ref={inputRef}
          type="text"
          className={styles.searchInput}
          placeholder={t("commandPalette.placeholder")}
          aria-label={t("commandPalette.placeholder")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleInputKeyDown}
        />
        <kbd className={styles.escHint}>ESC</kbd>
      </div>

      <div className={styles.list} ref={listRef} role="listbox">
        {grouped.length === 0 ? (
          <div className={styles.empty}>{t("commandPalette.empty")}</div>
        ) : (
          grouped.map((group) => (
            <div key={group.key} className={styles.group}>
              <div className={styles.groupLabel}>{group.label}</div>
              {group.items.map(({ entry, flatIndex }) => {
                const active = flatIndex === activeIndex;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    data-palette-idx={flatIndex}
                    className={`${styles.item} ${
                      active ? styles.itemActive : ""
                    }`}
                    onMouseEnter={() => setActiveIndex(flatIndex)}
                    onClick={() => runEntry(entry)}
                  >
                    <span className={styles.itemMain}>
                      <span className={styles.itemIcon}>{entry.icon}</span>
                      <span className={styles.itemTitle}>{entry.title}</span>
                    </span>
                    {entry.meta && (
                      <span className={styles.itemMeta}>{entry.meta}</span>
                    )}
                  </button>
                );
              })}
            </div>
          ))
        )}
      </div>

      <div className={styles.footer}>
        <div className={styles.footerHints}>
          <span>{t("commandPalette.hintNavigate")}</span>
          <span>{t("commandPalette.hintConfirm")}</span>
          <span>{t("commandPalette.hintClose")}</span>
        </div>
      </div>
    </Modal>
  );
}
