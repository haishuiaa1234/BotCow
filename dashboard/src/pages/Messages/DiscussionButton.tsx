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
}: Props) {
  const { t } = useTranslation();
  const [discussion, setDiscussion] = useState<ImDiscussion | null>(null);
  const [picking, setPicking] = useState(false);
  const docked = useDiscussionDock();
  const inline = kind === "codex_collaboration";
  const target: DiscussionTarget = { kind, threadId, agentId, nodeId, title };
  const openHere =
    docked?.target.kind === kind &&
    docked.target.threadId === threadId &&
    docked.target.nodeId === nodeId;
  const current = openHere ? docked.discussion : discussion;
  const isOpen = !!current && openHere;

  useEffect(() => {
    if (openHere) setDiscussion(docked.discussion);
  }, [openHere, docked]);

  useEffect(() => {
    let alive = true;
    setDiscussion(null);
    // Another conversation's discussion does not stay docked here.
    const open = discussionDock.get();
    if (
      open &&
      open.target.kind === kind &&
      (open.target.threadId !== threadId || open.target.nodeId !== nodeId)
    )
      discussionDock.close();
    imApi
      .findDiscussion(kind, threadId)
      .then((d) => alive && setDiscussion(d))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [kind, nodeId, threadId]);

  if (!current && !canStart) return null;
  const label = inline
    ? t("codexHub.collaboration.title")
    : current
    ? t("messages.discussion")
    : t("messages.discuss");
  const onClick = () => {
    if (!current) setPicking(true);
    else if (isOpen) discussionDock.close();
    else discussionDock.open({ discussion: current, target });
  };

  return (
    <>
      <Tooltip
        title={inline || current ? undefined : t("messages.discussHint")}
      >
        <Button
          size="small"
          type={isOpen ? "link" : "text"}
          icon={<MessagesSquare size={14} />}
          onClick={onClick}
          aria-pressed={isOpen}
        >
          {label}
        </Button>
      </Tooltip>
      <PickMembersModal
        open={picking}
        title={t(
          inline ? "codexHub.collaboration.confirm" : "messages.discussTitle",
        )}
        hint={inline ? undefined : t("messages.discussShareHint")}
        onClose={() => setPicking(false)}
        onPick={async (picks) => {
          const d = await imApi.startDiscussion({
            kind,
            thread_id: threadId,
            agent_id: agentId,
            node_id: nodeId,
            title,
            member_user_ids: picks.userIds,
            agent_ids: picks.agentIds,
            node_ids: picks.nodeIds,
          });
          setDiscussion(d);
          setPicking(false);
          discussionDock.open({ discussion: d, target });
        }}
      />
    </>
  );
}
