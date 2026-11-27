import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Button, Input, Select, Spin, Typography } from "antd";
import { useTranslation } from "react-i18next";
import {
  imApi,
  type AnswerReply,
  type ImBotCandidates,
} from "../../api/modules/im";
import Markdown from "../../components/Markdown/LazyMarkdown";
import { apiErrorMessage } from "../../utils/apiError";
import { isImeComposing } from "../../utils/ime";
import { type AnswerTarget, useAnswerQuestions } from "./AnswerQuestions";
import { revealAnswer } from "./taskNavigation";
import TaskConversation from "./TaskConversation";
import styles from "./AnswerText.module.less";

import { questionId } from "../../utils/questionId";

interface SelectionMenu {
  quote: string;
  x: number;
  y: number;
  range: Range;
  anchorTop: number;
  anchorLeft: number;
}
export default function AnswerText({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  const actions = useAnswerQuestions();
  if (!actions || !id) return <>{children}</>;
  return (
    <SelectableAnswer key={id} id={id}>
      {children}
    </SelectableAnswer>
  );
}

function orderedReplies(rows: AnswerReply[]) {
  const ids = new Set(rows.map((row) => row.task_id));
  const children = new Map<string, AnswerReply[]>();
  for (const row of rows) {
    const parent =
      row.parent_task_id && ids.has(row.parent_task_id)
        ? row.parent_task_id
        : "";
    const siblings = children.get(parent) ?? [];
    siblings.push(row);
    children.set(parent, siblings);
  }
  const stack = [...(children.get("") ?? [])].reverse();
  const ordered: AnswerReply[] = [];
  while (stack.length) {
    const row = stack.pop()!;
    ordered.push(row);
    stack.push(...[...(children.get(row.task_id) ?? [])].reverse());
  }
  return ordered;
}

function SelectableAnswer({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const actions = useAnswerQuestions()!;
  const [menu, setMenu] = useState<SelectionMenu | null>(null);
  const [bots, setBots] = useState<ImBotCandidates | null>(null);
  const [target, setTarget] = useState<AnswerTarget | null>(null);
  const [question, setQuestion] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const lastRequest = useRef<{
    question: string;
    target: string;
    id: string;
  }>();
  const popup = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const tooLong = !!menu && Array.from(menu.quote).length > 8000;
  const rows = actions.replies.filter((r) => r.answer_id === id);
  const focused = useRef<HTMLDivElement>(null);
  const hasFocused =
    !!actions.focusTask &&
    rows.some((row) => row.task_id === actions.focusTask?.task_id);
  useLayoutEffect(() => {
    if (hasFocused) revealAnswer(focused.current);
  }, [hasFocused, actions.focusTask]);
  useEffect(() => {
    if (!menu) return;
    popup.current?.focus({ preventScroll: true });
    let live = true;
    imApi
      .bots(true)
      .then((data) => {
        if (live)
          setBots(
            actions.memberIds
              ? {
                  agents: data.agents.filter((a) =>
                    actions.memberIds!.includes(a.im_user_id),
                  ),
                  codex: data.codex.filter((n) =>
                    actions.memberIds!.includes(n.im_user_id),
                  ),
                }
              : data,
          );
      })
      .catch((e) => {
        if (live) setError(apiErrorMessage(e, t("messages.loadFailed"), t));
      });
    return () => {
      live = false;
    };
  }, [menu, t, actions.memberIds]);
  useEffect(() => {
    if (!menu) return;
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape" && !sending.current) setMenu(null);
    }
    function outside(e: PointerEvent) {
      if (!target && !popup.current?.contains(e.target as Node)) setMenu(null);
    }
    document.addEventListener("keydown", escape);
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("keydown", escape);
      document.removeEventListener("pointerdown", outside);
    };
  }, [menu, target]);
  useEffect(() => {
    if (
      !menu ||
      typeof Highlight === "undefined" ||
      !globalThis.CSS?.highlights
    )
      return;
    const highlight = new Highlight(menu.range);
    CSS.highlights.set("octop-answer-quote", highlight);
    return () => {
      if (CSS.highlights.get("octop-answer-quote") === highlight)
        CSS.highlights.delete("octop-answer-quote");
    };
  }, [menu]);
  useLayoutEffect(() => {
    if (!menu || !popup.current) return;
    const place = () => {
      if (!popup.current) return;
      const { width, height } = popup.current.getBoundingClientRect();
      const anchor = menu.range.getBoundingClientRect?.();
      const x = menu.x + (anchor ? anchor.left - menu.anchorLeft : 0);
      const y = menu.y + (anchor ? anchor.top - menu.anchorTop : 0);
      setPosition({
        left: Math.max(6, Math.min(x, window.innerWidth - width - 6)),
        top: Math.max(6, Math.min(y + 6, window.innerHeight - height - 6)),
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [menu, target, bots, error]);

  function open(e: MouseEvent<HTMLDivElement>) {
    if (actions.readOnly) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1)
      return;
    const range = selection.getRangeAt(0);
    if (
      !e.currentTarget.contains(range.startContainer) ||
      !e.currentTarget.contains(range.endContainer)
    )
      return;
    const quote = selection.toString();
    if (!quote.trim()) return;
    const rects = Array.from(range.getClientRects?.() ?? []);
    if (
      (e.clientX || e.clientY) &&
      rects.length &&
      !rects.some(
        (r) =>
          e.clientX >= r.left &&
          e.clientX <= r.right &&
          e.clientY >= r.top &&
          e.clientY <= r.bottom,
      )
    )
      return;
    if (sending.current) return;
    e.preventDefault();
    e.stopPropagation();
    setBots(null);
    setTarget(null);
    setQuestion("");
    setError("");
    lastRequest.current = undefined;
    const anchor = range.getBoundingClientRect?.();
    setMenu({
      quote,
      x: e.clientX || rects[0]?.left || 0,
      y: e.clientY || rects[0]?.bottom || 0,
      range: range.cloneRange(),
      anchorTop: anchor?.top ?? 0,
      anchorLeft: anchor?.left ?? 0,
    });
  }
  async function submit() {
    if (!menu || !target || !question.trim() || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const instruction = question.trim();
      if (
        lastRequest.current?.question !== instruction ||
        lastRequest.current.target !== target.imId
      ) {
        const key = questionId();
        lastRequest.current = {
          question: instruction,
          target: target.imId,
          id: key,
        };
      }
      await actions.ask(
        id,
        menu.quote,
        target,
        instruction,
        lastRequest.current.id,
      );
      setMenu(null);
    } catch (e) {
      setError(apiErrorMessage(e, t("messages.sendFailed"), t));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <div onContextMenu={open}>{children}</div>
      {rows.length > 0 && (
        <section
          className={styles.replies}
          aria-label={t("answerAsk.replies")}
          aria-live="polite"
        >
          {orderedReplies(rows).map((row) => (
            <div
              key={row.task_id}
              tabIndex={-1}
              ref={
                actions.focusTask?.task_id === row.task_id ? focused : undefined
              }
              className={styles.reply}
              data-continuation={row.parent_task_id ? true : undefined}
            >
              <div className={styles.question}>
                <strong className={styles.recipient}>
                  {row.parent_task_id && "↳ "}
                  {t("answerAsk.replyContext")} · @{row.recipient}
                </strong>
                {!row.parent_task_id && <blockquote>{row.quote}</blockquote>}
                <p>{row.instruction}</p>
              </div>
              {row.result && (
                <Markdown className={styles.replyBody} content={row.result} />
              )}
              {row.status !== "completed" && (
                <Typography.Text type="secondary">
                  {t(`codexHub.collaboration.progress.${row.status}`)}
                </Typography.Text>
              )}
              {!actions.readOnly && (
                <div className={styles.replyActions}>
                  {[
                    "completed",
                    "needs_input",
                    "interrupted",
                    "failed",
                  ].includes(row.status) && <ContinueAnswer row={row} />}
                  {(row.discussion_id || actions.discussionId) && (
                    <TaskConversation
                      discussionId={
                        (row.discussion_id || actions.discussionId)!
                      }
                      task={row}
                      quote={row.quote}
                      onCreated={actions.refresh}
                    />
                  )}
                </div>
              )}
            </div>
          ))}
        </section>
      )}
      {menu &&
        createPortal(
          <div
            ref={popup}
            className={styles.popup}
            style={position}
            tabIndex={-1}
            role="dialog"
            aria-label={t("answerAsk.title")}
          >
            <div className={styles.heading}>
              <strong>
                {target
                  ? t("answerAsk.ask", { name: target.name })
                  : t("answerAsk.title")}
              </strong>
              <Button
                size="small"
                type="text"
                disabled={busy}
                onClick={() => setMenu(null)}
                aria-label={t("common.close")}
              >
                ×
              </Button>
            </div>
            {target ? (
              <>
                <blockquote>{menu.quote}</blockquote>
                <Input.TextArea
                  autoFocus
                  value={question}
                  maxLength={10000}
                  autoSize={{ minRows: 2, maxRows: 6 }}
                  disabled={busy}
                  aria-label={t("answerAsk.question")}
                  placeholder={t("answerAsk.question")}
                  onChange={(e) => setQuestion(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      !e.shiftKey &&
                      !isImeComposing(e)
                    ) {
                      e.preventDefault();
                      void submit();
                    }
                  }}
                />
                <div className={styles.footer}>
                  <small>
                    {t(
                      actions.direct
                        ? "answerAsk.sharedDirect"
                        : "answerAsk.shared",
                    )}
                  </small>
                  <Button
                    size="small"
                    type="primary"
                    loading={busy}
                    disabled={!question.trim()}
                    onClick={() => void submit()}
                  >
                    {t("messages.send")}
                  </Button>
                </div>
              </>
            ) : (
              <>
                {tooLong && (
                  <Typography.Text type="warning">
                    {t("answerAsk.tooLong")}
                  </Typography.Text>
                )}
                {!bots && !error && <Spin size="small" />}
                {bots && (
                  <>
                    <small>{t("answerAsk.experts")}</small>
                    {bots.agents
                      .filter((a) => a.kind !== "team")
                      .map((a) => (
                        <button
                          type="button"
                          key={a.im_user_id}
                          disabled={tooLong}
                          onClick={() =>
                            setTarget({
                              id: a.agent_id,
                              imId: a.im_user_id,
                              name: a.name,
                              machine: false,
                            })
                          }
                        >
                          {a.name}
                        </button>
                      ))}
                    <small>Codex</small>
                    {bots.codex.map((n) => (
                      <button
                        type="button"
                        key={n.im_user_id}
                        disabled={!n.online || tooLong}
                        onClick={() =>
                          setTarget({
                            id: n.node_id,
                            imId: n.im_user_id,
                            name: n.name,
                            machine: true,
                          })
                        }
                      >
                        {n.name}
                        {!n.online && ` · ${t("answerAsk.offline")}`}
                      </button>
                    ))}
                    {!bots.agents.some((a) => a.kind !== "team") &&
                      !bots.codex.some((n) => n.online) && (
                        <Typography.Text type="secondary">
                          {t("answerAsk.empty")}
                        </Typography.Text>
                      )}
                  </>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(menu.quote);
                      setMenu(null);
                    } catch {
                      setError(t("answerAsk.copyHint"));
                    }
                  }}
                >
                  {t("common.copy")}
                </button>
              </>
            )}
            {error && (
              <Typography.Text role="alert" type="danger">
                {error}
              </Typography.Text>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}

function ContinueAnswer({ row }: { row: AnswerReply }) {
  const { t } = useTranslation();
  const actions = useAnswerQuestions()!;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [candidates, setCandidates] = useState<AnswerTarget[]>([]);
  const [picked, setPicked] = useState<AnswerTarget>();
  const edit = async () => {
    setEditing(true);
    if (row.bot_user_id) return;
    try {
      const bots = await imApi.bots(true);
      setCandidates(
        [
          ...bots.agents
            .filter((a) => a.kind !== "team")
            .map((a) => ({
              id: a.agent_id,
              imId: a.im_user_id,
              name: a.name,
              machine: false,
            })),
          ...bots.codex
            .filter((n) => n.online)
            .map((n) => ({
              id: n.node_id,
              imId: n.im_user_id,
              name: n.name,
              machine: true,
            })),
        ].filter(
          (candidate) =>
            !actions.memberIds || actions.memberIds.includes(candidate.imId),
        ),
      );
    } catch (e) {
      setError(apiErrorMessage(e, t("messages.loadFailed"), t));
    }
  };
  const request = useRef<{ text: string; id: string }>();
  const sending = useRef(false);
  async function send() {
    const text = draft.trim();
    if (!text || sending.current || (!row.bot_user_id && !picked)) return;
    sending.current = true;
    setBusy(true);
    setError("");
    if (request.current?.text !== text)
      request.current = { text, id: questionId() };
    try {
      if (picked && !row.bot_user_id)
        await actions.ask(
          row.answer_id,
          row.quote,
          picked,
          text,
          request.current.id,
          row.task_id,
        );
      else await actions.continueReply(row, text, request.current.id);
      request.current = undefined;
      setDraft("");
      setEditing(false);
    } catch (e) {
      setError(apiErrorMessage(e, t("messages.sendFailed"), t));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  if (!editing)
    return (
      <Button size="small" type="link" onClick={edit}>
        {t("answerAsk.continue")}
      </Button>
    );
  return (
    <div className={styles.continueForm}>
      {!row.bot_user_id && (
        <Select
          aria-label={t("markdown.recipient")}
          placeholder={t("markdown.recipient")}
          value={picked?.imId}
          onChange={(id) => setPicked(candidates.find((c) => c.imId === id))}
          options={candidates.map((c) => ({ value: c.imId, label: c.name }))}
        />
      )}
      <Input.TextArea
        autoFocus
        aria-label={t("answerAsk.continue")}
        value={draft}
        maxLength={10000}
        disabled={busy}
        autoSize={{ minRows: 1, maxRows: 5 }}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !isImeComposing(e)) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <Button
        size="small"
        type="primary"
        onClick={send}
        disabled={!draft.trim() || (!row.bot_user_id && !picked)}
        loading={busy}
      >
        {t("messages.send")}
      </Button>
      <Button
        size="small"
        type="text"
        onClick={() => setEditing(false)}
        disabled={busy}
      >
        {t("common.cancel")}
      </Button>
      {error && (
        <Typography.Text role="alert" type="danger">
          {error}
        </Typography.Text>
      )}
    </div>
  );
}
