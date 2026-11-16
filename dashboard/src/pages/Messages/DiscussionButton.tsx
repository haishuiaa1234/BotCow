import { useEffect, useState } from "react";
import { Button, Tooltip } from "antd";
import { MessagesSquare } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  imApi,
  type ImDiscussion,
  type ImDiscussionKind,
} from "../../api/modules/im";
import { useImEnabled } from "../../context/imStore";
import { PickMembersModal } from "./DiscussionDock";
import {
  discussionDock,
  useDiscussionDock,
  type DiscussionTarget,
} from "./dockStore";
import styles from "./index.module.less";

interface Props {
  kind: ImDiscussionKind;
  threadId: string;
  /** Expert of a chat thread. */
  agentId?: string;
  /** Machine of a Codex session. */
  nodeId?: string;
  title: string;
  /** May open the conversation up (owner of a chat, operator of a Codex machine). */
  canStart: boolean;
  /** Render as a compact icon button (title bars). */
  compact?: boolean;
}

/**
 * "Discuss" on a conversation: pull colleagues into a group chat bound to it.
 * The chat opens as a column beside the conversation (`DiscussionDock`).
 */
export default function DiscussionButton(props: Props) {
  const enabled = useImEnabled();
  if (!enabled) return null;
  return <DiscussionButtonInner {...props} />;
}

function DiscussionButtonInner({
  kind,
  threadId,
  agentId,
  nodeId,
  title,
  canStart,
  compact,
}: Props) {
  const { t } = useTranslation();
  const [discussion, setDiscussion] = useState<ImDiscussion | null>(null);
  const [picking, setPicking] = useState(false);
  const docked = useDiscussionDock();
  const target: DiscussionTarget = { kind, threadId, agentId, nodeId, title };
  const isOpen =
    !!discussion &&
    docked?.discussion.discussion_id === discussion.discussion_id;

  useEffect(() => {
    let alive = true;
    setDiscussion(null);
    // Another conversation's discussion does not stay docked here.
    const open = discussionDock.get();
    if (open && open.target.threadId !== threadId) discussionDock.close();
    imApi
      .findDiscussion(kind, threadId)
      .then((d) => alive && setDiscussion(d))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [kind, threadId]);

  if (!discussion && !canStart) return null;
  const label = discussion ? t("messages.discussion") : t("messages.discuss");
  const onClick = () => {
    if (!discussion) setPicking(true);
    else if (isOpen) discussionDock.close();
    else discussionDock.open({ discussion, target });
  };

  return (
    <>
      <Tooltip title={discussion ? undefined : t("messages.discussHint")}>
        {compact ? (
          <button
            type="button"
            className={`${styles.titleBarBtn} ${
              isOpen ? styles.titleBarBtnActive : ""
            }`}
            onClick={onClick}
            aria-label={label}
            aria-pressed={isOpen}
            title={label}
          >
            <MessagesSquare size={14} strokeWidth={2} aria-hidden />
          </button>
        ) : (
          <Button
            size="small"
            type={isOpen ? "link" : "text"}
            icon={<MessagesSquare size={14} />}
            onClick={onClick}
            aria-pressed={isOpen}
          >
            {label}
          </Button>
        )}
      </Tooltip>
      <PickMembersModal
        open={picking}
        title={t("messages.discussTitle")}
        hint={t("messages.discussShareHint")}
        onClose={() => setPicking(false)}
        onPick={async (ids) => {
          const d = await imApi.startDiscussion({
            kind,
            thread_id: threadId,
            agent_id: agentId,
            node_id: nodeId,
            title,
            member_user_ids: ids,
          });
          setDiscussion(d);
          setPicking(false);
          discussionDock.open({ discussion: d, target });
        }}
      />
    </>
  );
}
