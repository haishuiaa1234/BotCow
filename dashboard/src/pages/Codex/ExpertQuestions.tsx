import { useLayoutEffect, useEffect, useMemo, useRef, useState } from "react";
import { Button, Input } from "antd";
import { useTranslation } from "react-i18next";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import Markdown from "../../components/Markdown/LazyMarkdown";
import {
  imApi,
  type ExpertQuestionBody,
  type ExpertTurn,
} from "../../api/modules/im";
import { message } from "@/utils/antdMessage";
import { apiErrorMessage } from "../../utils/apiError";
import { questionId } from "../../utils/questionId";
import {
  revealAnswer,
  type ExpertAnswerTarget,
} from "../Messages/taskNavigation";
import styles from "./index.module.less";

export function useExpertQuestions(
  node: string,
  thread: string | null,
  userId: number | undefined,
  sourceKind: "codex" | "chat" = "codex",
) {
  const { t } = useTranslation();
  const scope = JSON.stringify([sourceKind, node, thread, userId]);
  const active = useRef(scope);
  active.current = scope;
  const [snapshot, setSnapshot] = useState<{
    scope: string;
    rows: ExpertTurn[];
  }>();
  const [revision, refresh] = useState(0);
  const [loadFailed, setLoadFailed] = useState("");
  const retry = useRef<{ signature: string; id: string }>();
  useEffect(() => {
    if (!node || !thread || !userId) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const rows =
          sourceKind === "chat"
            ? await imApi.chatExpertTurns(node, thread!)
            : await imApi.expertTurns(node, thread!);
        if (disposed) return;
        setLoadFailed("");
        setSnapshot({ scope, rows });
        timer = setTimeout(
          read,
          rows.some((row) => row.status === "running") ? 1000 : 5000,
        );
      } catch {
        if (!disposed) {
          setLoadFailed(scope);
          timer = setTimeout(read, 5000);
        }
      }
    }
    void read();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [scope, sourceKind, node, thread, userId, revision]);

  async function ask(body: ExpertQuestionBody, threadOverride?: string) {
    const targetThread = threadOverride ?? thread;
    if (!node || !targetThread) return false;
    try {
      if (sourceKind === "chat") {
        await imApi.askChatExperts(node, targetThread, body);
      } else {
        await imApi.askExperts(node, targetThread, body);
      }
      if (active.current !== scope && !threadOverride) return false;
      refresh((n) => n + 1);
      return true;
    } catch (err) {
      if (active.current === scope || threadOverride) {
        message.error(apiErrorMessage(err, t("codexHub.failed"), t));
        refresh((n) => n + 1);
      }
      return false;
    }
  }
  async function start(
    question: string,
    recipientIds: string[],
    anchor: string,
    include: boolean,
    summarize: boolean,
    threadOverride?: string,
  ) {
    const signature = JSON.stringify([
      scope,
      threadOverride ?? thread,
      question,
      recipientIds,
      anchor,
      include,
      summarize,
    ]);
    if (retry.current?.signature !== signature)
      retry.current = { signature, id: questionId() };
    const ok = await ask(
      {
        question_id: retry.current.id,
        question,
        agent_ids: recipientIds,
        anchor,
        include_source: include,
        summarize,
      },
      threadOverride,
    );
    if (ok) retry.current = undefined;
    return ok;
  }
  const groups = useMemo(() => {
    const result = new Map<string, ExpertTurn[]>();
    if (snapshot?.scope === scope)
      for (const turn of snapshot.rows) {
        const key = JSON.stringify([turn.asker_user_id, turn.question_id]);
        const group = result.get(key);
        if (group) group.push(turn);
        else result.set(key, [turn]);
      }
    return Array.from(result.values());
  }, [snapshot, scope]);
  return { groups, ask, start, loadFailed: loadFailed === scope };
}

type CardActions = {
  focus?: ExpertAnswerTarget;
  /** Omit for a read-only view (no follow-up). */
  ask?: (body: ExpertQuestionBody) => Promise<boolean>;
  /** Omit where there is no composer to quote into (the task center). */
  quote?: (text: string) => void;
};

export function ExpertQuestion({
  turns,
  focus,
  ask,
  quote,
}: { turns: ExpertTurn[] } & CardActions) {
  const cards = new Map<string, ExpertTurn[]>();
  for (const turn of turns) {
    const card = cards.get(turn.agent_id);
    if (card) card.push(turn);
    else cards.set(turn.agent_id, [turn]);
  }
  const orderedCards = Array.from(cards.values()).sort(
    (a, b) => a[0].position - b[0].position,
  );
  return (
    <section className={styles.expertQuestion}>
      <ExpertPrompt
        recipients={orderedCards.map((card) => card[0].name)}
        question={turns[0].question}
      />
      {orderedCards.map((card) => (
        <ExpertCard
          key={card[0].agent_id}
          turns={card}
          focus={
            focus?.question_id === card[0].question_id &&
            focus?.agent_id === card[0].agent_id
              ? focus
              : undefined
          }
          defaultOpen={cards.size <= 2}
          ask={ask}
          quote={quote}
        />
      ))}
    </section>
  );
}

function ExpertPrompt({
  recipients,
  question,
  author,
}: {
  recipients: string[];
  question: string;
  author?: string | null;
}) {
  const { t } = useTranslation();
  return (
    <div className={styles.expertPrompt}>
      <span className={styles.expertContext}>
        {author && t("codexHub.experts.askedBy", { name: author }) + " · "}
        {t("codexHub.experts.context", {
          recipients: recipients.map((name) => `@${name}`).join(" "),
        })}
      </span>
      <span>{question}</span>
    </div>
  );
}

function ExpertCard({
  turns,
  defaultOpen,
  focus,
  ask,
  quote,
}: { turns: ExpertTurn[]; defaultOpen: boolean } & CardActions) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(defaultOpen);
  const answerRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (focus) setOpen(true);
  }, [focus]);
  useLayoutEffect(() => {
    if (!open || !focus) return;
    const frame = requestAnimationFrame(() => revealAnswer(answerRef.current));
    return () => cancelAnimationFrame(frame);
  }, [open, focus]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const last = turns[turns.length - 1];
  async function send() {
    if (!ask || !draft.trim() || sending || last.status === "running") return;
    setSending(true);
    const ok = await ask({
      question_id: last.question_id,
      agent_ids: [last.agent_id],
      question: draft.trim(),
      turn_index: last.turn_index + 1,
    });
    if (ok) {
      setDraft("");
      setEditing(false);
    }
    setSending(false);
  }
  return (
    <article className={styles.expertCard}>
      <button
        type="button"
        aria-expanded={open}
        className={styles.expertHeader}
        onClick={() => setOpen(!open)}
      >
        <span aria-hidden>{open ? "▾" : "▸"}</span>
        <strong>{last.name}</strong>
        <span>{t("codexHub.collaboration.progress." + last.status)}</span>
        {!open && last.answer && (
          <span className={styles.expertSnippet}>
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              allowedElements={["strong", "em", "code", "del"]}
              unwrapDisallowed
              skipHtml
            >
              {last.answer}
            </ReactMarkdown>
          </span>
        )}
      </button>
      {open && (
        <div className={styles.expertContent}>
          {turns.map((turn) => (
            <div
              key={turn.turn_index}
              tabIndex={-1}
              ref={
                focus?.turn_index === turn.turn_index ? answerRef : undefined
              }
              className={styles.taskAnswerTarget}
            >
              {turn.turn_index > 0 && (
                <ExpertPrompt
                  recipients={[turn.name]}
                  question={turn.question}
                  author={turn.author_name}
                />
              )}
              {turn.status !== "completed" && (
                <small>
                  {t("codexHub.collaboration.progress." + turn.status)}
                </small>
              )}
              {turn.answer && <Markdown content={turn.answer} />}
              {quote && turn.status === "completed" && turn.answer && (
                <Button
                  size="small"
                  type="link"
                  onClick={() => quote(`@${turn.name}\n${turn.answer}`)}
                >
                  {t("codexHub.experts.quote")}
                </Button>
              )}
            </div>
          ))}
          {ask &&
            last.status !== "running" &&
            (editing ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void send();
                }}
              >
                <label className={styles.expertContext}>
                  {t("codexHub.experts.followTarget", { name: last.name })}
                  <Input.TextArea
                    disabled={sending}
                    autoFocus
                    value={draft}
                    maxLength={10000}
                    aria-label={t("codexHub.experts.follow")}
                    onChange={(e) => setDraft(e.target.value)}
                    autoSize={{ minRows: 1, maxRows: 6 }}
                  />
                </label>
                <Button
                  size="small"
                  htmlType="submit"
                  loading={sending}
                  disabled={!draft.trim()}
                >
                  {t("codexHub.composer.send")}
                </Button>
              </form>
            ) : (
              <Button size="small" type="link" onClick={() => setEditing(true)}>
                {t("codexHub.experts.follow")}
              </Button>
            ))}
        </div>
      )}
    </article>
  );
}
