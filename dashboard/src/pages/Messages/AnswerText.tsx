import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Button, Input, Spin, Typography } from "antd";
import { useTranslation } from "react-i18next";
import { imApi, type ImBotCandidates } from "../../api/modules/im";
import Markdown from "../../components/Markdown/LazyMarkdown";
import { apiErrorMessage } from "../../utils/apiError";
import { isImeComposing } from "../../utils/ime";
import { type AnswerTarget, useAnswerQuestions } from "./AnswerQuestions";
import styles from "./AnswerText.module.less";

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
  useEffect(() => {
    if (!menu) return;
    popup.current?.focus({ preventScroll: true });
    let live = true;
    imApi
      .bots(true)
      .then((data) => {
        if (live) setBots(data);
      })
      .catch((e) => {
        if (live) setError(apiErrorMessage(e, t("messages.loadFailed"), t));
      });
    return () => {
      live = false;
    };
  }, [menu, t]);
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
        const key = Array.from(
          crypto.getRandomValues(new Uint8Array(16)),
          (byte) => byte.toString(16).padStart(2, "0"),
        ).join("");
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
          {rows.map((row) => (
            <div key={row.task_id} className={styles.reply}>
              <strong className={styles.recipient}>{row.recipient}</strong>
              <blockquote>{row.quote}</blockquote>
              <p>{row.instruction}</p>
              {row.result && (
                <Markdown className={styles.replyBody} content={row.result} />
              )}
              {row.status !== "completed" && (
                <Typography.Text className={styles.status} type="secondary">
                  {t(`codexHub.collaboration.progress.${row.status}`)}
                </Typography.Text>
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
                  <small>{t("answerAsk.shared")}</small>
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
