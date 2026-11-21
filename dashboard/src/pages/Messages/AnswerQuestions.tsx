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
  kind: "codex_collaboration" | "chat_collaboration";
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
  replies: AnswerReply[];
  ask: (
    id: string,
    quote: string,
    target: AnswerTarget,
    question: string,
    requestId: string,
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
  children,
}: {
  surface?: AnswerSurface | null;
  ids: string[];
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
    >
      {children}
    </BoundQuestions>
  );
}

function BoundQuestions({
  surface,
  ids,
  children,
}: {
  surface: AnswerSurface;
  ids: string[];
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { kind, threadId, nodeId, agentId, origin, discussionId } = surface;
  const [createdId, setCreatedId] = useState<string>();
  const [replies, setReplies] = useState<AnswerReply[]>([]);
  const [revision, setRevision] = useState(0);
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
        if (!room) {
          const found = await imApi.findDiscussion(kind, threadId);
          room = found?.discussion_id;
        }
        if (!room || controller.signal.aborted) return;
        const rows: AnswerReply[] = [];
        for (let i = 0; i < ids.length; i += 100) {
          rows.push(
            ...(await imApi.answerReplies(
              room,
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
  }, [kind, threadId, origin, knownRoom, idsKey, revision]);

  async function ask(
    answerId: string,
    quote: string,
    target: AnswerTarget,
    question: string,
    requestId: string,
  ) {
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
    setCreatedId(room.discussion_id);
    const receipt = await imApi.dispatchCollaboration(room.discussion_id, {
      message_id: requestId,
      answer_quote: { answer_id: answerId, origin, quote },
      text: question,
      bot_user_ids: [target.imId],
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
                answer_id: answerId,
                quote,
                instruction: question,
                recipient: target.name,
                status: "queued",
                result: "",
              },
            ],
      );
    setRevision((v) => v + 1);
  }
  return (
    <Context.Provider value={{ replies, ask }}>{children}</Context.Provider>
  );
}
