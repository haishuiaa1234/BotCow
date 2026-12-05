import { lazy, Suspense } from "react";
import { Empty, Spin } from "antd";
import { useTranslation } from "react-i18next";
import { useCodexChat } from "./codexChat";
import styles from "./index.module.less";

const NodeWorkspace = lazy(() => import("./NodeWorkspace"));

export default function CodexConversations({
  onSidebarChatSelect,
}: {
  onSidebarChatSelect: () => void;
}) {
  const { t } = useTranslation();
  const { selection, nodes, sidebarTarget } = useCodexChat();
  if (!selection) return null;
  const node = nodes.find((n) => n.node_id === selection.nodeId);
  return (
    <div className={styles.chatEmbed}>
      <Suspense fallback={<Spin />}>
        {node ? (
          <NodeWorkspace
            key={node.node_id}
            node={node}
            sidebarTarget={sidebarTarget}
            onSidebarChatSelect={onSidebarChatSelect}
            useCatalogAccess
            initialThread={selection.thread ?? null}
            initialDevelopment={selection.development}
            shareRequestId={selection.shareRequestId}
            newChatNonce={selection.newChatNonce}
          />
        ) : nodes.length > 0 ? (
          <Empty description={t("codexHub.node.pick")} />
        ) : (
          <Spin />
        )}
      </Suspense>
    </div>
  );
}
