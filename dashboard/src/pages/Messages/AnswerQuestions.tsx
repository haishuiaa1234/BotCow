import { useTranslation } from "react-i18next";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  imApi,
  type AnswerOrigin,
  type AnswerReply,
} from "../../api/modules/im";

export interface AnswerSurface {
  readOnly?: boolean;
  kind:
    | "codex_collaboration"
    | "chat_collaboration"
    | "task_collaboration"
    | "direct_collaboration";
  memberIds?: string[];
  threadId: string;
  agentId?: string;
  nodeId?: string;
  discussionId?: string;
  origin: AnswerOrigin;
}

export interface AnswerTarget {
  id: string;
  imId: string;
  name: string;
  machine: boolean;
}
interface AnswerActions {
  readOnly?: boolean;
  focusTask?: { task_id: string };
  replies: AnswerReply[];
  discussionId?: string;
  memberIds?: string[];
  direct: boolean;
  refresh: () => void;
  continueReply: (
    row: AnswerReply,
    text: string,
    requestId: string,
  ) => Promise<void>;
  ask: (
    id: string,
    quote: string,
    target: AnswerTarget,
    question: string,
    requestId: string,
    parentId?: string,
  ) => Promise<void>;
}

const Context = createContext<AnswerActions | null>(null);
export const useAnswerQuestions = () => useContext(Context);
const pending = new Set([
  "queued",
  "running",
  "tool",
  "command",
  "editing",
  "writing",
]);

export function AnswerQuestions({
  surface,
  ids,
  focusTask,
  children,
}: {
  surface?: AnswerSurface | null;
  ids: string[];
  focusTask?: { task_id: string };
  children: ReactNode;
}) {
  if (!surface)
    return <Context.Provider value={null}>{children}</Context.Provider>;
  return (
    <BoundQuestions
      key={JSON.stringify([
        surface.kind,
        surface.nodeId,
        surface.agentId,
        surface.threadId,
        surface.origin,
      ])}
      surface={surface}
      ids={ids}
      focusTask={focusTask}
    >
      {children}
    </BoundQuestions>
  );
}

function BoundQuestions({
  surface,
  ids,
  focusTask,
  children,
}: {
  surface: AnswerSurface;
  ids: string[];
  focusTask?: { task_id: string };
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { kind, threadId, nodeId, agentId, origin, discussionId } = surface;
  const [createdId, setCreatedId] = useState<string>();
  const [replies, setReplies] = useState<AnswerReply[]>([]);
  const [revision, setRevision] = useState(0);
  const direct = kind === "direct_collaboration" && !discussionId;
  const knownRoom = discussionId || createdId;
  const idsKey = JSON.stringify([...new Set(ids.filter(Boolean))].sort());
  // Serialize room creation/invitations when two questions are sent before the first returns.
  const invitations = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    const ids: string[] = JSON.parse(idsKey);
    if (!ids.length) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        let room = knownRoom;
        if (!room && !direct && kind !== "task_collaboration") {
          const found = await imApi.findDiscussion(kind, threadId);
          room = found?.discussion_id;
        }
        if ((!room && !direct) || controller.signal.aborted) return;
        if (room) setCreatedId(room);
        const rows: AnswerReply[] = [];
        for (let i = 0; i < ids.length; i += 100) {
          rows.push(
            ...(direct
              ? await imApi.directReplies(
                  threadId,
                  ids.slice(i, i + 100),
                  controller.signal,
                )
              : await imApi.answerReplies(
                  room!,
                  origin,
                  ids.slice(i, i + 100),
                  controller.signal,
                )),
          );
        }
        if (controller.signal.aborted) return;
        setReplies(rows);
        if (rows.some((r) => pending.has(r.status)))
          timer = setTimeout(refresh, 1500);
        else if (rows.some((r) => r.branch?.group_id))
          timer = setTimeout(refresh, 5000);
      } catch {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 5000);
      }
    }
    void refresh();
    const revisit = () => setRevision((v) => v + 1);
    window.addEventListener("focus", revisit);
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener("focus", revisit);
    };
  }, [kind, threadId, origin, knownRoom, idsKey, revision, direct, focusTask]);

  async function ask(
    answerId: string,
    quote: string,
    target: AnswerTarget,
    question: string,
    requestId: string,
    parentId?: string,
  ) {
    if (
      kind === "task_collaboration" ||
      (kind === "direct_collaboration" && discussionId)
    ) {
      if (!discussionId || !surface.memberIds?.includes(target.imId))
        throw new Error(t("messages.sendFailed"));
      await sendQuestion(
        discussionId,
        answerId,
        quote,
        target.imId,
        target.name,
        question,
        requestId,
        parentId,
      );
      return;
    }
    const invite = invitations.current.then(() =>
      imApi.startDiscussion({
        kind,
        thread_id: threadId,
        node_id: nodeId,
        agent_id: agentId,
        member_user_ids: [],
        agent_ids: target.machine ? [] : [target.id],
        node_ids: target.machine ? [target.id] : [],
      }),
    );
    invitations.current = invite.catch(() => undefined);
    const room = await invite;
    if (discussionId && discussionId !== room.discussion_id)
      throw new Error(t("messages.sendFailed"));
    if (!direct) setCreatedId(room.discussion_id);
    await sendQuestion(
      room.discussion_id,
      answerId,
      quote,
      target.imId,
      target.name,
      question,
      requestId,
      parentId,
    );
  }

  async function continueReply(
    row: AnswerReply,
    question: string,
    requestId: string,
  ) {
    const roomId = row.discussion_id || knownRoom;
    if (!roomId || !row.bot_user_id) throw new Error(t("messages.sendFailed"));
    await sendQuestion(
      roomId,
      row.answer_id,
      row.quote,
      row.bot_user_id,
      row.recipient,
      question,
      requestId,
      row.task_id,
    );
  }

  async function sendQuestion(
    roomId: string,
    answerId: string,
    quote: string,
    botId: string,
    name: string,
    question: string,
    requestId: string,
    parentId?: string,
  ) {
    const receipt = await imApi.dispatchCollaboration(roomId, {
      message_id: requestId,
      answer_quote: {
        answer_id: answerId,
        origin,
        quote,
        parent_task_id: parentId,
      },
      text: question,
      bot_user_ids: [botId],
      user_ids: [],
      context: [],
      include_source_context: false,
    });
    const task = receipt.task_id;
    if (task)
      setReplies((current) =>
        current.some((r) => r.task_id === task)
          ? current
          : [
              ...current,
              {
                task_id: task,
                discussion_id: roomId,
                answer_id: answerId,
                quote,
                bot_user_id: botId,
                parent_task_id: parentId,
                instruction: question,
                recipient: name,
                status: "queued",
                result: "",
              },
            ],
      );
    setRevision((v) => v + 1);
  }
  return (
    <Context.Provider
      value={{
        replies,
        readOnly: surface.readOnly,
        focusTask,
        ask,
        discussionId: knownRoom,
        direct,
        memberIds: surface.memberIds,
        refresh: () => setRevision((v) => v + 1),
        continueReply,
      }}
    >
      {children}
    </Context.Provider>
  );
}
