import { lazy, Suspense } from "react";
import { Empty, Spin } from "antd";
import { useTranslation } from "react-i18next";
import { codexChat, useCodexChat } from "./codexChat";
import styles from "./index.module.less";

const NodeWorkspace = lazy(() => import("./NodeWorkspace"));
const SharedSessions = lazy(() => import("./SharedSessions"));

/**
 * The 对话 page's main area for its Claude & Codex tab: the picked machine's
 * projects, sessions, chat and task progress, or the shared sessions.
 */
export default function CodexConversations() {
  const { t } = useTranslation();
  const { selection, teams, nodes } = useCodexChat();
  if (!selection) return null;
  let content;
  if (selection.kind === "shared") {
    content = (
      <SharedSessions
        teams={teams}
        focusShareId={selection.focus}
        onForked={(result) =>
          codexChat.select({
            kind: "node",
            nodeId: result.node_id,
            thread: {
              id: result.thread_id,
              name: result.name,
              cwd: result.cwd,
            },
          })
        }
      />
    );
  } else {
    const node = nodes.find((n) => n.node_id === selection.nodeId);
    content = node ? (
      <NodeWorkspace
        key={node.node_id}
        node={node}
        initialThread={selection.thread ?? null}
        onViewShare={(shareId) =>
          codexChat.select({ kind: "shared", focus: shareId })
        }
      />
    ) : nodes.length > 0 ? (
      <Empty description={t("codexHub.node.pick")} />
    ) : (
      <Spin />
    );
  }
  return (
    <div className={styles.chatEmbed}>
      <Suspense fallback={<Spin />}>{content}</Suspense>
    </div>
  );
}
