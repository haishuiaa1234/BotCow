import { useEffect, useRef, useState } from "react";
import { Button, Segmented, Typography } from "antd";
import { Share2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";
import cx from "classnames";
import MachineSwitcher from "../../Codex/MachineSwitcher";
import {
  CODEX_NODE_PARAM,
  CODEX_THREAD_PARAM,
  codexChat,
  useCodexChat,
} from "../../Codex/codexChat";
import { useAllCodexNodes } from "../../Codex/useAllCodexNodes";
import { discussionDock } from "../../Messages/dockStore";
import codexStyles from "../../Codex/index.module.less";
import styles from "../index.module.less";

function matches(text: string | null, query: string): boolean {
  return !!text && text.toLowerCase().includes(query.trim().toLowerCase());
}

/**
 * The Bot tab of the 对话 page. Codex Bot lists the Codex mirror machines
 * this account may view; picking one shows its projects, sessions, chat and
 * task progress in the page's main area. Claude Bot is not connected yet.
 */
export default function CodexNavPanel({ query = "" }: { query?: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { teams, nodes, loading } = useAllCodexNodes();
  const { selection } = useCodexChat();
  const autoPicked = useRef(false);
  const [bot, setBot] = useState<"codex" | "claude">("codex");

  useEffect(() => {
    codexChat.setDirectory(teams, nodes);
  }, [teams, nodes]);

  // Leaving the tab gives the main area back to the expert conversation.
  useEffect(() => () => codexChat.select(null), []);

  // `/chat?codex_node=…&codex_thread=…` opens that conversation.
  const linkedNode = params.get(CODEX_NODE_PARAM);
  const linkedThread = params.get(CODEX_THREAD_PARAM);
  useEffect(() => {
    if (!linkedNode) return;
    autoPicked.current = true;
    codexChat.select({
      kind: "node",
      nodeId: linkedNode,
      thread: linkedThread
        ? { id: linkedThread, name: null, cwd: null, existing: true }
        : null,
    });
    const next = new URLSearchParams(params);
    next.delete(CODEX_NODE_PARAM);
    next.delete(CODEX_THREAD_PARAM);
    setParams(next, { replace: true });
  }, [linkedNode, linkedThread, params, setParams]);

  const usable = nodes.filter((n) => n.access !== "none");
  // Open a machine right away, like the workbench used to.
  useEffect(() => {
    if (autoPicked.current || selection || usable.length === 0) return;
    autoPicked.current = true;
    const pick = usable.find((n) => n.online) ?? usable[0];
    codexChat.select({ kind: "node", nodeId: pick.node_id });
  }, [selection, usable]);

  const listed = query.trim()
    ? usable.filter(
        (n) =>
          matches(n.name, query) ||
          matches(n.hostname, query) ||
          matches(n.owner_username, query),
      )
    : usable;
  const nodeId = selection?.kind === "node" ? selection.nodeId : null;

  const botSwitch = (
    <Segmented<"codex" | "claude">
      block
      size="small"
      className={codexStyles.chatNavBots}
      value={bot}
      onChange={(next) => {
        setBot(next);
        if (next === "claude") codexChat.select(null);
      }}
      options={[
        { value: "codex", label: t("chat.botCodex") },
        { value: "claude", label: t("chat.botClaude") },
      ]}
    />
  );

  if (bot === "claude") {
    return (
      <div className={codexStyles.chatNav}>
        {botSwitch}
        <div className={styles.sessionEmptyAgents}>
          <Typography.Text type="secondary">
            {t("chat.claudeBotEmpty")}
          </Typography.Text>
        </div>
      </div>
    );
  }

  return (
    <div className={codexStyles.chatNav}>
      {botSwitch}
      <button
        type="button"
        className={cx(
          codexStyles.chatNavShared,
          selection?.kind === "shared" && codexStyles.machineActive,
        )}
        onClick={() => codexChat.select({ kind: "shared" })}
      >
        <Share2 size={14} />
        <span>{t("codexHub.view.shared")}</span>
      </button>
      {usable.length > 0 && (
        <MachineSwitcher
          nodes={listed}
          nodeId={nodeId}
          onSelect={(next) => {
            if (discussionDock.get()?.target.kind === "codex")
              discussionDock.close();
            codexChat.select({ kind: "node", nodeId: next });
          }}
          menuFor={() => null}
          canConnect={false}
          connecting={false}
          onConnect={() => undefined}
        />
      )}
      {!loading && usable.length === 0 && (
        <div className={styles.sessionEmptyAgents}>
          <Typography.Text type="secondary">
            {t("chat.codexEmpty")}
          </Typography.Text>
          <Button type="link" onClick={() => navigate("/workbench/codex")}>
            {t("chat.codexAddMachine")}
          </Button>
        </div>
      )}
    </div>
  );
}
