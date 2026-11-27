import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Typography } from "antd";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";
import { responsibleApi } from "../../../api/modules/taskCenter";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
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
 * The Bot tab of the 对话 page. Codex and Claude are listed together; picking
 * a Codex machine shows its projects, sessions, chat and task progress.
 */
export default function CodexNavPanel({ query = "" }: { query?: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { teams, nodes, loading } = useAllCodexNodes();
  const currentUser = useCurrentUser();
  const { selection } = useCodexChat();
  const autoPicked = useRef(false);
  const [responsibleByNode, setResponsibleByNode] = useState<
    Record<string, { name: string; userId: number }>
  >({});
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

  const usable = useMemo(
    () => nodes.filter((n) => n.access !== "none"),
    [nodes],
  );
  useEffect(() => {
    if (usable.length === 0) return;
    let cancelled = false;
    void Promise.all(
      usable.map(async (node) => {
        try {
          const responsible = await responsibleApi.get("codex", node.node_id);
          return [
            node.node_id,
            { name: responsible.name, userId: responsible.user_id },
          ] as const;
        } catch {
          return [
            node.node_id,
            { name: node.owner_username || "", userId: node.owner_user_id },
          ] as const;
        }
      }),
    ).then((entries) => {
      if (!cancelled) setResponsibleByNode(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
    };
  }, [usable]);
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
          matches(n.owner_username, query) ||
          matches(responsibleByNode[n.node_id]?.name ?? null, query),
      )
    : usable;
  const nodeId = selection?.kind === "node" ? selection.nodeId : null;
  const mine = listed.filter(
    (node) => responsibleByNode[node.node_id]?.userId === currentUser?.id,
  );
  const others = listed.filter(
    (node) => responsibleByNode[node.node_id]?.userId !== currentUser?.id,
  );

  return (
    <div className={codexStyles.chatNav}>
      {usable.length > 0 && (
        <MachineSwitcher
          nodes={listed}
          sections={[
            {
              key: "mine",
              label: `${t("chat.myMachines")} · ${mine.length}`,
              nodes: mine,
              emphasized: true,
            },
            {
              key: "others",
              label: `${t("chat.otherMachines")} · ${others.length}`,
              nodes: others,
            },
          ]}
          nodeId={nodeId}
          botMeta={(node) =>
            `${t("chat.botCodex")} · ${t("chat.botOwner", {
              name:
                responsibleByNode[node.node_id]?.name ||
                t("chat.botOwnerUnset"),
            })}`
          }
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
