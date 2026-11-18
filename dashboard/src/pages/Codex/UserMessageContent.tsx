import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Markdown from "../../components/Markdown/LazyMarkdown";
import styles from "./index.module.less";

interface QuestionReply {
  question: string;
  answer: string;
}

/** Desktop question-picker replies are stored as a user message, too. */
export function questionReplies(text: string): QuestionReply[] | null {
  const match =
    /^\s*<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>\s*$/.exec(
      text,
    );
  if (!match) return null;
  try {
    const replies: unknown = JSON.parse(match[1]);
    if (
      !Array.isArray(replies) ||
      replies.length === 0 ||
      !replies.every(
        (reply) =>
          reply &&
          typeof reply === "object" &&
          typeof reply.question === "string" &&
          typeof reply.answer === "string",
      )
    )
      return null;
    return replies;
  } catch {
    // A quoted example or an older payload must remain readable in full.
    return null;
  }
}

export default function UserMessageContent({
  text,
  onOpenFile,
}: {
  text: string;
  onOpenFile?: (href: string) => void;
}) {
  const { t } = useTranslation();
  const contentRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const replies = questionReplies(text);

  useEffect(() => {
    setExpanded(false);
  }, [text]);

  useEffect(() => {
    const content = contentRef.current;
    if (!content || expanded) return;
    const measure = () =>
      setOverflowing(content.scrollHeight > content.clientHeight + 1);
    measure();
    // Also measure after lazy Markdown loads and when the reading column resizes.
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [text, expanded]);

  return (
    <>
      <div
        ref={contentRef}
        data-codex-user-content
        className={
          expanded
            ? styles.userContent
            : `${styles.userContent} ${styles.userContentCollapsed}`
        }
      >
        {replies ? (
          <dl className={styles.userReplies}>
            {replies.map((reply, index) => (
              <div key={index}>
                <dt>
                  <Markdown
                    className={styles.userMarkdown}
                    content={reply.question}
                    onLocalLinkClick={onOpenFile}
                  />
                </dt>
                <dd>
                  <Markdown
                    className={styles.userMarkdown}
                    content={reply.answer}
                    onLocalLinkClick={onOpenFile}
                  />
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <Markdown
            className={styles.userMarkdown}
            content={text}
            onLocalLinkClick={onOpenFile}
          />
        )}
      </div>
      {overflowing && (
        <button
          type="button"
          className={styles.userExpand}
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {t(
            expanded
              ? "codexHub.message.showLess"
              : "codexHub.message.showMore",
          )}
        </button>
      )}
    </>
  );
}
