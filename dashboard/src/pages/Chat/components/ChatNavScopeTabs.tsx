import { useTranslation } from "react-i18next";
import { useEffect } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import cx from "classnames";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { CODEX_NODE_PARAM } from "../../Codex/codexChat";
import { CHAT_NAV_SCOPES, type ChatNavScope } from "../utils/chatNavScope";
import styles from "../index.module.less";

const NAV_SCOPE_LABELS: Record<
  ChatNavScope,
  { key: string; fallback: string; emptyKey: string; emptyFallback: string }
> = {
  codex: {
    key: "chat.navScopeCodex",
    fallback: "Bot",
    emptyKey: "chat.codexEmpty",
    emptyFallback: "还没有可查看的机器",
  },
  experts: {
    key: "chat.navScopeExperts",
    fallback: "专家",
    emptyKey: "chat.navScopeEmptyExperts",
    emptyFallback: "还没有专家",
  },
  teams: {
    key: "chat.navScopeTeams",
    fallback: "团队",
    emptyKey: "chat.navScopeEmptyTeams",
    emptyFallback: "还没有团队",
  },
  cloud: {
    key: "chat.navScopeCloud",
    fallback: "云端",
    emptyKey: "chat.navScopeEmptyCloud",
    emptyFallback: "还没有云端协同",
  },
};

export function chatNavScopeEmptyCopy(scope: ChatNavScope): {
  key: string;
  fallback: string;
} {
  const meta = NAV_SCOPE_LABELS[scope];
  return { key: meta.emptyKey, fallback: meta.emptyFallback };
}

const NAV_SCOPE_CREATE: Partial<
  Record<ChatNavScope, { key: string; fallback: string; to: string }>
> = {
  teams: {
    key: "chat.navScopeCreateTeam",
    fallback: "创建第一个团队",
    to: "/experts?tab=teams",
  },
  cloud: {
    key: "chat.navScopeCreateCloud",
    fallback: "添加云端协同",
    to: "/bridge",
  },
};

/** Empty team / cloud list, with a link to create the first one. */
export function ChatNavScopeEmpty({ scope }: { scope: ChatNavScope }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const copy = chatNavScopeEmptyCopy(scope);
  const action = NAV_SCOPE_CREATE[scope];
  return (
    <div className={styles.sessionEmptyAgents}>
      <p className={styles.sessionEmptyAgentsText}>
        {t(copy.key, copy.fallback)}
      </p>
      {action ? (
        <button
          type="button"
          className={styles.sessionEmptyAgentsLink}
          onClick={() => navigate(action.to)}
        >
          {t(action.key, action.fallback)}
        </button>
      ) : null}
    </div>
  );
}

/** Whether this account sees the Bot tab. */
export function useCodexNavScope(): boolean {
  return !!useCurrentUser();
}

/**
 * Opening 对话 (plain `/chat`, e.g. from the main nav) shows Bot,
 * also once the signed-in user (and so the permission) has loaded.
 */
export function useCodexDefaultScope(
  codex: boolean,
  setScope: (scope: ChatNavScope) => void,
) {
  const location = useLocation();
  const navigationType = useNavigationType();
  useEffect(() => {
    if (
      codex &&
      location.pathname === "/chat" &&
      (navigationType !== "REPLACE" ||
        new URLSearchParams(location.search).has(CODEX_NODE_PARAM))
    )
      setScope("codex");
  }, [
    codex,
    location.key,
    location.pathname,
    location.search,
    navigationType,
    setScope,
  ]);
}

/** Bot / expert / team / cloud switch under the chat nav search box. */
export default function ChatNavScopeTabs({
  value,
  onChange,
}: {
  value: ChatNavScope;
  onChange: (scope: ChatNavScope) => void;
}) {
  const { t } = useTranslation();
  const codex = useCodexNavScope();
  const scopes = CHAT_NAV_SCOPES.filter((scope) => codex || scope !== "codex");
  return (
    <div className={styles.sessionScopeTabs} role="tablist">
      {scopes.map((scope) => {
        const meta = NAV_SCOPE_LABELS[scope];
        const selected = value === scope;
        return (
          <button
            key={scope}
            type="button"
            role="tab"
            aria-selected={selected}
            className={cx(
              styles.sessionScopeTab,
              selected && styles.sessionScopeTabActive,
            )}
            onClick={() => onChange(scope)}
          >
            {t(meta.key, meta.fallback)}
          </button>
        );
      })}
    </div>
  );
}
