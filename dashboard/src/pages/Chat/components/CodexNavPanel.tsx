import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Tooltip, Typography } from "antd";
import { Sparkles, Zap } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import type { CodexNode } from "../../../api/modules/codexHub";
import anthropicIcon from "../../../assets/providers/anthropic.png";
import openaiIcon from "../../../assets/providers/openai.png";
import MachineSwitcher from "../../Codex/MachineSwitcher";
import {
  CODEX_NEW_PARAM,
  CODEX_NODE_PARAM,
  CODEX_SHARE_REQUEST_PARAM,
  CODEX_THREAD_PARAM,
  codexChat,
  useCodexChat,
} from "../../Codex/codexChat";
import { useAllCodexNodes } from "../../Codex/useAllCodexNodes";
import { useCodexQuickConnect } from "../../Codex/useCodexQuickConnect";
import { MachineSessionPermissions } from "../../Codex/SessionShareControls";
import { discussionDock, imView } from "../../Messages/dockStore";
import codexStyles from "../../Codex/index.module.less";
import styles from "../index.module.less";

function matches(text: string | null, query: string): boolean {
  return !!text && text.toLowerCase().includes(query.trim().toLowerCase());
}

/**
 * The Bot tab of the 对话 page. Codex and Claude are listed together; picking
 * a Codex machine shows its projects, sessions, chat and task progress.
 */
export default function CodexNavPanel({ query = "" }: { query?: string }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const { teams, nodes, loading, error, reload } = useAllCodexNodes(true, true);
  const { connect, connecting, dialogs } = useCodexQuickConnect(reload);
  const { selection } = useCodexChat();
  const autoPicked = useRef(false);
  const [expandedNodeId, setExpandedNodeId] = useState<string | null>(null);
  const [permissionsNode, setPermissionsNode] = useState<CodexNode>();
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    codexChat.setDirectory(teams, nodes);
  }, [teams, nodes]);

  // Leaving the tab gives the main area back to the expert conversation.
  useEffect(() => () => codexChat.select(null), []);

  // `/chat?codex_node=…&codex_thread=…` opens that conversation; `&codex_new=1` starts a fresh chat.
  const linkedNode = params.get(CODEX_NODE_PARAM);
  const linkedThread = params.get(CODEX_THREAD_PARAM);
  const linkedRequest = params.get(CODEX_SHARE_REQUEST_PARAM);
  const linkedNew = params.get(CODEX_NEW_PARAM) === "1";
  useEffect(() => {
    if (!linkedNode) return;
    autoPicked.current = true;
    setExpandedNodeId(linkedNode);
    imView.show(null);
    if (linkedNew) discussionDock.close();
    codexChat.select({
      kind: "node",
      nodeId: linkedNode,
      shareRequestId: linkedRequest,
      thread: linkedThread
        ? { id: linkedThread, name: null, cwd: null, existing: true }
        : null,
      ...(linkedNew ? { newChatNonce: Date.now() } : {}),
    });
    const next = new URLSearchParams(params);
    next.delete(CODEX_NODE_PARAM);
    next.delete(CODEX_THREAD_PARAM);
    next.delete(CODEX_SHARE_REQUEST_PARAM);
    next.delete(CODEX_NEW_PARAM);
    setParams(next, { replace: true });
  }, [linkedNode, linkedThread, linkedRequest, linkedNew, params, setParams]);

  const usable = useMemo(
    () => nodes.filter((n) => n.access !== "none"),
    [nodes],
  );
  // Open a machine right away, like the workbench used to.
  useEffect(() => {
    if (autoPicked.current || selection || usable.length === 0) return;
    autoPicked.current = true;
    const pick = usable.find((n) => n.online) ?? usable[0];
    codexChat.select({ kind: "node", nodeId: pick.node_id });
  }, [selection, usable]);

  const listed = query.trim()
    ? nodes.filter(
        (n) =>
          matches(n.name, query) ||
          matches(n.hostname, query) ||
          matches(n.owner_username, query) ||
          matches(n.responsible_name ?? null, query),
      )
    : nodes;
  const nodeId = selection?.kind === "node" ? selection.nodeId : null;
  useEffect(() => {
    if (selection?.thread) setExpandedNodeId(selection.nodeId);
  }, [selection]);

  const showQuickConnect =
    !loading && error == null && !nodes.some((node) => node.mine);
  const quickConnect = showQuickConnect ? (
    <div className={styles.sessionEmptyAgents}>
      {nodes.length === 0 && (
        <Typography.Text
          type="secondary"
          className={styles.sessionEmptyAgentsText}
        >
          {t("chat.codexEmpty")}
        </Typography.Text>
      )}
      <Button
        type="primary"
        icon={<Zap size={14} />}
        loading={connecting}
        onClick={() => void connect()}
      >
        {t("chat.codexQuickConnect")}
      </Button>
    </div>
  ) : undefined;

  return (
    <div className={codexStyles.chatNav}>
      {[true, false].map((mine) => {
        const group = listed.filter((n) => !!n.mine === mine);
        return (
          (group.length > 0 || (mine && showQuickConnect)) && (
            <MachineSwitcher
              key={String(mine)}
              heading={t(mine ? "chat.myMachines" : "chat.otherMachines")}
              emphasized={mine}
              nodes={group}
              emptyState={mine ? quickConnect : undefined}
              nodeId={nodeId}
              expandedNodeId={expandedNodeId}
              details={
                <div
                  className={codexStyles.machineProjects}
                  ref={codexChat.setSidebarTarget}
                />
              }
              machineIcon={(node) => {
                if (node.kind === "antigravity") {
                  const label = t("acp.runner_antigravity");
                  return (
                    <Tooltip title={label}>
                      <span
                        role="img"
                        aria-label={label}
                        style={{ display: "inline-flex", alignItems: "center" }}
                      >
                        <Sparkles size={16} />
                      </span>
                    </Tooltip>
                  );
                }
                const claude = node.kind === "claude";
                const label = t(
                  claude ? "acp.runner_claude_code" : "acp.runner_codex",
                );
                return (
                  <Tooltip title={label}>
                    <img
                      src={claude ? anthropicIcon : openaiIcon}
                      alt={label}
                      width={16}
                      height={16}
                    />
                  </Tooltip>
                );
              }}
              botMeta={(node) =>
                t("chat.botOwner", {
                  name: node.responsible_name || t("chat.botOwnerUnset"),
                })
              }
              botMetaTooltip={(node) =>
                t("chat.botOwner", {
                  name: node.responsible_name || t("chat.botOwnerUnset"),
                })
              }
              onSelect={(next) => {
                setExpandedNodeId(expandedNodeId === next ? null : next);
                if (nodeId === next) return;
                if (discussionDock.get()?.target.kind === "codex")
                  discussionDock.close();
                codexChat.select({ kind: "node", nodeId: next });
              }}
              menuFor={(node) =>
                node.session_owner
                  ? {
                      items: [
                        {
                          key: "sessions",
                          label: t("sessionSharing.allSessions"),
                        },
                      ],
                      onClick: ({ domEvent }) => {
                        domEvent.stopPropagation();
                        setPermissionsNode(node);
                      },
                    }
                  : null
              }
              canConnect={false}
              connecting={false}
              onConnect={() => undefined}
            />
          )
        );
      })}
      {permissionsNode && (
        <MachineSessionPermissions
          node={permissionsNode}
          onClose={() => setPermissionsNode(undefined)}
        />
      )}
      {!loading && error != null && nodes.length === 0 && (
        <div className={styles.sessionEmptyAgents}>
          <Typography.Text
            role="alert"
            type="danger"
            className={styles.sessionEmptyAgentsText}
          >
            {t("chat.codexLoadFailed")}
          </Typography.Text>
          <Button
            loading={retrying}
            onClick={() => {
              setRetrying(true);
              void reload().finally(() => setRetrying(false));
            }}
          >
            {t("common.retry")}
          </Button>
        </div>
      )}
      {dialogs}
    </div>
  );
}
