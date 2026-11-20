import { useEffect, useRef, useState } from "react";
import { Alert, Button, Drawer, Space, Typography } from "antd";
import { useTranslation } from "react-i18next";
import {
  imApi,
  type GroupMarkdown,
  type MarkdownProposal,
  type MarkdownReference,
} from "../../api/modules/im";
import { message } from "@/utils/antdMessage";
import { apiErrorMessage } from "../../utils/apiError";

export type MarkdownSource =
  | { kind: "message"; id: string; title: string; text: string }
  | { kind: "file"; id: string; title: string }
  | { kind: "upload"; id: string; title: string; url: string; bytes: number }
  | { kind: "document"; id: string; proposal?: string };

function markdownRange(text: string, start: number, end: number) {
  return {
    start: Array.from(text.slice(0, start)).length,
    end: Array.from(text.slice(0, end)).length,
  };
}

// Preserve surrounding lines once; mark the changed block on each side.
function changeLines(before: string, after: string) {
  const a = before.split("\n"),
    b = after.split("\n");
  let head = 0,
    tail = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  while (
    tail < Math.min(a.length, b.length) - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++;
  return {
    head: a.slice(0, head),
    removed: a.slice(head, a.length - tail),
    added: b.slice(head, b.length - tail),
    tail: a.slice(a.length - tail),
  };
}

export default function MarkdownActions({
  group,
  source,
  onSelect,
}: {
  group: string;
  source: MarkdownSource;
  onSelect?: (ref: MarkdownReference) => void;
}) {
  const { t } = useTranslation();
  const [doc, setDoc] = useState<GroupMarkdown | null>(null);
  const [proposal, setProposal] = useState<MarkdownProposal | null>(null);
  const [busy, setBusy] = useState(false);
  const [range, setRange] = useState({ start: 0, end: 0 });
  const [draft, setDraft] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [applied, setApplied] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (
      !doc ||
      !proposal ||
      doc.version !== proposal.selection.version ||
      !editor.current
    )
      return;
    const chars = Array.from(doc.text);
    const { start, end } = proposal.selection;
    editor.current.focus({ preventScroll: true });
    editor.current.setSelectionRange(
      chars.slice(0, start).join("").length,
      chars.slice(0, end).join("").length,
    );
    setRange({ start, end });
  }, [doc, proposal]);
  function select(item: GroupMarkdown, whole: boolean) {
    onSelect?.({
      group,
      doc: item,
      range: {
        id: item.id,
        version: item.version,
        ...(whole ? { start: 0, end: Array.from(item.text).length } : range),
      },
    });
    setDoc(null);
  }
  async function open(whole = false) {
    setBusy(true);
    try {
      let item: GroupMarkdown;
      let suggestion: MarkdownProposal | null = null;
      if (source.kind === "document") {
        item = await imApi.document(group, source.id);
        if (source.proposal)
          suggestion = await imApi.proposal(group, source.id, source.proposal);
      } else {
        let text: string;
        if (source.kind === "upload") {
          const url = new URL(source.url, window.location.href);
          if (
            !["https:", "http:"].includes(url.protocol) ||
            source.bytes > 128000
          )
            throw new Error(t("markdown.tooLarge"));
          const response = await fetch(url, {
            credentials: "omit",
            referrerPolicy: "no-referrer",
          });
          if (!response.ok || !response.body)
            throw new Error(t("messages.loadFailed"));
          const reader = response.body.getReader();
          const decoder = new TextDecoder("utf-8", { fatal: true });
          text = "";
          let bytes = 0;
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              bytes += value.byteLength;
              if (bytes > 128000) throw new Error(t("markdown.tooLarge"));
              text += decoder.decode(value, { stream: true });
            }
            text += decoder.decode();
          } finally {
            await reader.cancel();
          }
        } else text = source.kind === "message" ? source.text : "";
        if (Array.from(text).length > 32000)
          throw new Error(t("markdown.tooLarge"));
        item = await imApi.openDocument(
          group,
          `${source.kind}:${source.id}`,
          source.title,
          text,
        );
      }
      setRange({ start: 0, end: 0 });
      setDraft(null);
      setConflict(false);
      setApplied(!!suggestion?.accepted);
      setProposal(suggestion);
      if (whole) select(item, true);
      else setDoc(item);
    } catch (e) {
      message.error(apiErrorMessage(e, t("messages.loadFailed"), t));
    } finally {
      setBusy(false);
    }
  }
  async function refreshLatest(id: string) {
    try {
      setDoc(await imApi.document(group, id));
      setRange({ start: 0, end: 0 });
    } catch (error) {
      message.error(apiErrorMessage(error, t("messages.loadFailed"), t));
    }
  }
  async function accept() {
    if (!doc || !proposal) return;
    setBusy(true);
    try {
      setDoc(await imApi.acceptProposal(group, doc.id, proposal.id));
      setApplied(true);
      setRange({ start: 0, end: 0 });
    } catch (e) {
      if (e instanceof Error && /Request failed: 409\b/.test(e.message)) {
        setConflict(true);
        await refreshLatest(doc.id);
        message.warning(t("markdown.stale"));
      } else message.error(apiErrorMessage(e, t("messages.loadFailed"), t));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!doc || draft === null) return;
    setBusy(true);
    try {
      setDoc(await imApi.saveDocument(group, doc, draft));
      setDraft(null);
      setRange({ start: 0, end: 0 });
    } catch (e) {
      if (e instanceof Error && /Request failed: 409\b/.test(e.message)) {
        setConflict(true);
        await refreshLatest(doc.id);
      } else message.error(apiErrorMessage(e, t("messages.loadFailed"), t));
    } finally {
      setBusy(false);
    }
  }
  const diff = proposal && changeLines(proposal.original, proposal.replacement);
  const stale =
    !!doc &&
    !!proposal &&
    doc.version !== proposal.selection.version &&
    !applied;
  const selection = range.end > range.start;
  return (
    <>
      <Space wrap>
        <Button
          type="link"
          size="small"
          loading={busy}
          onClick={() => void open()}
        >
          {source.kind === "file" || source.kind === "upload"
            ? source.title
            : t(
                source.kind === "document" && source.proposal
                  ? "markdown.review"
                  : source.kind === "message"
                  ? "markdown.useAnswer"
                  : "markdown.open",
              )}
        </Button>
        {onSelect && source.kind !== "message" && (
          <Button
            size="small"
            type="link"
            disabled={busy}
            onClick={() => void open(true)}
          >
            {t("markdown.collaborate")}
          </Button>
        )}
      </Space>
      {doc && (
        <Drawer
          title={`${doc.title} · v${doc.version}`}
          open
          width="min(640px, 95vw)"
          onClose={() => setDoc(null)}
        >
          {(stale || conflict) && (
            <Alert showIcon type="warning" message={t("markdown.stale")} />
          )}
          {applied && (
            <Alert showIcon type="success" message={t("markdown.applied")} />
          )}
          {proposal && diff && (
            <section aria-label={t("markdown.review")}>
              <Typography.Title level={5}>
                {t("markdown.review")} · v{proposal.selection.version}
              </Typography.Title>
              <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                {diff.head.map((s, i) => (
                  <div key={i}>{s}</div>
                ))}
                {diff.removed.map((s, i) => (
                  <div
                    key={i}
                    style={{ background: "#ffe4e4", color: "#681818" }}
                  >
                    − {s}
                  </div>
                ))}
                {diff.added.map((s, i) => (
                  <div
                    key={i}
                    style={{ background: "#dbf4e3", color: "#184c30" }}
                  >
                    + {s}
                  </div>
                ))}
                {diff.tail.map((s, i) => (
                  <div key={i}>{s}</div>
                ))}
              </pre>
              {!stale && !applied && !conflict && (
                <Button
                  type="primary"
                  loading={busy}
                  onClick={() => void accept()}
                >
                  {t("markdown.accept")}
                </Button>
              )}
            </section>
          )}
          <Typography.Title level={5}>{t("markdown.current")}</Typography.Title>
          <textarea
            ref={editor}
            readOnly
            aria-label={t("markdown.current")}
            value={doc.text}
            style={{
              width: "100%",
              minHeight: 300,
              fontFamily: "monospace",
              whiteSpace: "pre-wrap",
            }}
            onSelect={(e) =>
              setRange(
                markdownRange(
                  doc.text,
                  e.currentTarget.selectionStart,
                  e.currentTarget.selectionEnd,
                ),
              )
            }
          />
          {draft !== null && (
            <textarea
              aria-label={t("markdown.edit")}
              value={draft}
              style={{ width: "100%", minHeight: 240, fontFamily: "monospace" }}
              onChange={(e) => setDraft(e.target.value)}
            />
          )}
          {!proposal && (
            <Space>
              <Button
                onClick={() => {
                  setDraft(draft === null ? doc.text : null);
                  setConflict(false);
                }}
              >
                {t(draft === null ? "markdown.edit" : "common.cancel")}
              </Button>
              {draft !== null && (
                <Button
                  disabled={
                    conflict ||
                    draft === doc.text ||
                    Array.from(draft).length > 32000
                  }
                  loading={busy}
                  onClick={() => void save()}
                >
                  {t("common.save")}
                </Button>
              )}
            </Space>
          )}
          {onSelect && draft === null && (
            <Space wrap>
              <Button type="primary" onClick={() => select(doc, !selection)}>
                {t(
                  selection
                    ? "markdown.mentionSelection"
                    : "markdown.mentionWhole",
                )}
              </Button>
            </Space>
          )}
        </Drawer>
      )}
    </>
  );
}
