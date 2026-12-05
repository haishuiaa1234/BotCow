import {
  MarkdownReferenceBar,
  useMarkdownProject,
} from "../Messages/MarkdownReferenceBar";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  Button,
  Checkbox,
  Image,
  Input,
  Segmented,
  Select,
  Tag,
  Tooltip,
} from "antd";
import type { TextAreaRef } from "antd/es/input/TextArea";
import {
  Bot,
  File as FileIcon,
  ImagePlus,
  Paperclip,
  Send,
  Square,
  TerminalSquare,
  User,
  Users,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { message } from "@/utils/antdMessage";
import {
  type MarkdownReference,
  type MarkdownSelection,
} from "../../api/modules/im";
import { useParticipantOptions } from "../Messages/ParticipantPicker";
import {
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  contextLeftPercent,
  mentionAt,
  parseSlash,
  readAsDataUrl,
  type TokenUsageInfo,
} from "./chatUtils";
import styles from "./index.module.less";

/** Subset of app-server `Model` the picker needs. */
export interface CodexModel {
  id: string;
  model: string;
  displayName?: string;
  hidden?: boolean;
  isDefault?: boolean;
  defaultReasoningEffort?: string;
  supportedReasoningEfforts?: {
    reasoningEffort: string;
    description?: string;
  }[];
  inputModalities?: string[];
}

export interface ComposerSubmit {
  text: string;
  /** `data:` URLs, sent as app-server `image` inputs. */
  images: string[];
  /** Other files, written into the session directory before the turn. */
  files: UploadFile[];
}

export interface UploadFile {
  name: string;
  /** `data:` URL of the file content. */
  dataUrl: string;
}

/** Slash commands handled by the workbench (`/model` stays in here). */
export type SlashCommandName =
  | "new"
  | "model"
  | "review"
  | "compact"
  | "fork"
  | "status";

const SLASH_COMMANDS: { name: SlashCommandName; takesArg?: boolean }[] = [
  { name: "new" },
  { name: "model" },
  { name: "review", takesArg: true },
  { name: "compact" },
  { name: "fork" },
  { name: "status" },
];

export interface FileMatch {
  /** Inserted into the message (relative to the session directory). */
  path: string;
  fileName: string;
}

interface Attachment {
  id: string;
  url: string;
}

interface PendingFile extends UploadFile {
  id: string;
}

export type CollaborationRecipient = {
  imId: string;
  name: string;
  responsibleName?: string | null;
  mine?: boolean;
} & (
  | { kind: "person"; id: number }
  | { kind: "agent" | "team"; id: string }
  | { kind: "machine"; id: string; online?: boolean }
);

/** Keep human collaboration rooms separate from inline Bot answer cards. */
export function splitCollaborationRecipients(
  recipients: CollaborationRecipient[],
): {
  people: CollaborationRecipient[];
  bots: CollaborationRecipient[];
} {
  return {
    people: recipients.filter((recipient) => recipient.kind === "person"),
    bots: recipients.filter((recipient) => recipient.kind !== "person"),
  };
}

const recipientLabels: Record<CollaborationRecipient["kind"], string> = {
  person: "messages.pickColleagues",
  agent: "messages.pickExperts",
  team: "messages.pickTeams",
  machine: "messages.pickCodex",
};

type Suggestion =
  | { kind: "slash"; name: SlashCommandName; takesArg?: boolean }
  | { kind: "file"; match: FileMatch }
  | { kind: "recipient"; recipient: CollaborationRecipient };

/**
 * Message box like the Codex client: model / reasoning effort picker, pasted
 * or dropped screenshots, `@` file mentions, `/` commands, Enter to send, and
 * steering while a turn runs.
 */
export default function ChatComposer({
  models,
  model,
  effort,
  activeModel,
  activeEffort,
  onModelChange,
  onEffortChange,
  running,
  sending,
  disabled,
  usage,
  prefill,
  searchFiles,
  canUploadFiles = false,
  onSubmit,
  onConsult,
  onCollaborate,
  canSelectRecipients = true,
  collaborationThreadId,
  collaborationOpen,
  onReturnToThread,
  collaborationQuote,
  markdownRef,
  clearMarkdown,
  onCommand,
  onInterrupt,
  tools,
}: {
  models: CodexModel[];
  /** Explicit choice for the next turns; null follows the thread / config. */
  model: string | null;
  effort: string | null;
  /** What the thread currently runs with (shown when nothing is picked). */
  activeModel: string | null;
  activeEffort: string | null;
  onModelChange: (model: string | null) => void;
  onEffortChange: (effort: string | null) => void;
  running: boolean;
  sending: boolean;
  disabled: boolean;
  usage: TokenUsageInfo | null;
  /** Put text back in the box (e.g. "edit and resend"); `seq` re-triggers. */
  prefill?: { text: string; seq: number; append?: boolean } | null;
  /** Fuzzy file search under the session directory; null disables `@`. */
  searchFiles: ((query: string) => Promise<FileMatch[]>) | null;
  /** Machine owner: non-image files may be uploaded to the machine. */
  canUploadFiles?: boolean;
  onSubmit: (input: ComposerSubmit) => Promise<boolean>;
  onConsult?: (
    text: string,
    recipientIds: string[],
    includeSource: boolean,
    summarize: boolean,
  ) => Promise<boolean>;
  onCollaborate?: (
    text: string,
    recipients: CollaborationRecipient[],
    includeSource: boolean,
    summarizeSource: boolean,
    selection?: MarkdownSelection,
    openDock?: boolean,
  ) => Promise<boolean>;
  canSelectRecipients?: boolean;
  collaborationThreadId: string | null;
  collaborationOpen?: boolean;
  onReturnToThread: () => void;
  markdownRef?: MarkdownReference | null;
  clearMarkdown?: () => void;
  collaborationQuote?: { text: string } | null;
  onCommand?: (name: SlashCommandName, arg: string) => Promise<boolean>;
  onInterrupt: () => void;
  /** Extra controls shown right after the model / effort pickers. */
  tools?: ReactNode;
}) {
  const { t } = useTranslation();
  const [sourceDraft, setSourceDraft] = useState("");
  const [groupDraft, setGroupDraft] = useState("");
  const draft = collaborationOpen ? groupDraft : sourceDraft;
  const setDraft = collaborationOpen ? setGroupDraft : setSourceDraft;
  const [caret, setCaret] = useState(0);
  const [images, setImages] = useState<Attachment[]>([]);
  const [files, setFiles] = useState<FileMatch[]>([]);
  const [uploads, setUploads] = useState<PendingFile[]>([]);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const [recipients, setRecipients] = useState<CollaborationRecipient[]>([]);
  const [opening, setOpening] = useState(false);
  const consultRecipients =
    onConsult && !collaborationOpen && !markdownRef
      ? recipients.filter((r) => r.kind === "agent" || r.kind === "machine")
      : [];
  const consult = consultRecipients.length > 0;
  const addressed = !!collaborationOpen || recipients.length > 0;
  const [includeSource, setIncludeSource] = useState(true);
  const [summarizeSource, setSummarizeSource] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const uploadRef = useRef<HTMLInputElement | null>(null);
  const areaRef = useRef<TextAreaRef | null>(null);
  const suggestionList = useRef<HTMLUListElement | null>(null);
  const machine = markdownRef
    ? recipients.find((r) => r.kind === "machine")?.id
    : undefined;
  const project = useMarkdownProject(markdownRef, machine);
  useEffect(() => {
    if (!markdownRef) return;
    setRecipients([]);
    setDismissed(null);
    setGroupDraft((prev) => (prev.trimEnd() ? prev.trimEnd() + " @" : "@"));
    requestAnimationFrame(() => {
      const el = areaRef.current?.resizableTextArea?.textArea;
      if (el) {
        el.focus();
        setCaret(el.value.length);
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });
  }, [markdownRef, setGroupDraft]);
  const lastScope = useRef({
    threadId: collaborationThreadId,
    open: collaborationOpen,
  });
  useLayoutEffect(() => {
    const previous = lastScope.current;
    lastScope.current = {
      threadId: collaborationThreadId,
      open: collaborationOpen,
    };
    if (previous.threadId !== collaborationThreadId) {
      setGroupDraft("");
      if (!previous.open && recipients.length) setSourceDraft("");
      setIncludeSource(true);
      setSummarizeSource(false);
    } else if (!previous.open || collaborationOpen) {
      return;
    }
    clearMarkdown?.();
    setRecipients([]);
  }, [
    collaborationThreadId,
    collaborationOpen,
    recipients.length,
    clearMarkdown,
  ]);

  useEffect(() => {
    if (!collaborationQuote) return;
    setGroupDraft((prev) =>
      [prev.trimEnd(), collaborationQuote.text, ""]
        .filter((s, i) => s || i > 0)
        .join("\n\n"),
    );
    areaRef.current?.focus();
  }, [collaborationQuote, setGroupDraft]);

  useEffect(() => {
    if (!prefill) return;
    setSourceDraft((prev) =>
      prefill.append && prev.trim()
        ? prev.trimEnd() + "\n\n" + prefill.text
        : prefill.text,
    );
    setRecipients([]);
    setCaret(prefill.text.length);
    areaRef.current?.focus({ cursor: "end" });
  }, [prefill]);

  const shownModel = model ?? activeModel;
  const current = models.find(
    (m) => m.model === shownModel || m.id === shownModel,
  );
  const efforts = current?.supportedReasoningEfforts ?? [];
  const shownEffort = effort ?? activeEffort ?? current?.defaultReasoningEffort;

  const slash = addressed || !onCommand ? null : parseSlash(draft);
  const mention = slash ? null : mentionAt(draft, caret);
  const mentionQuery =
    mention && searchFiles && !markdownRef && !addressed ? mention.query : null;
  const canPickRecipients = !!onCollaborate && canSelectRecipients;
  const pickRecipients = canPickRecipients && !!mention;
  const { contacts, bots: botCandidates } = useParticipantOptions(
    canPickRecipients,
    true,
  );
  const [recentMentions, setRecentMentions] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem("octop:codex_recent_mentions");
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed)
        ? parsed.filter((x): x is string => typeof x === "string")
        : [];
    } catch {
      return [];
    }
  });
  const rememberRecipient = (imId: string) => {
    setRecentMentions((prev) => {
      const next = [imId, ...prev.filter((x) => x !== imId)].slice(0, 20);
      try {
        localStorage.setItem(
          "octop:codex_recent_mentions",
          JSON.stringify(next),
        );
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };
  const toggleQuickRecipient = (r: CollaborationRecipient) => {
    rememberRecipient(r.imId);
    setRecipients((prev) =>
      prev.some((x) => x.imId === r.imId)
        ? prev.filter((x) => x.imId !== r.imId)
        : [...prev, r],
    );
    areaRef.current?.focus();
  };
  const filteredRecipients: CollaborationRecipient[] =
    pickRecipients && mention
      ? [
          ...contacts.map((c) => ({
            kind: "person" as const,
            id: c.user_id,
            imId: c.im_user_id,
            name: c.display_name || c.username,
          })),
          ...botCandidates.agents.map((a) => ({
            kind: a.kind === "team" ? ("team" as const) : ("agent" as const),
            id: a.agent_id,
            imId: a.im_user_id,
            name: a.name,
            responsibleName: a.responsible_name,
            mine: a.mine,
          })),
          ...botCandidates.codex
            .filter((n) => n.online)
            .map((n) => ({
              kind: "machine" as const,
              id: n.node_id,
              imId: n.im_user_id,
              name: n.name,
              responsibleName: n.responsible_name,
              online: n.online,
            })),
        ].filter((r) => {
          if (
            markdownRef &&
            (r.kind === "team" || r.kind === "person" || recipients.length)
          )
            return false;
          const query = mention.query.toLowerCase();
          return (
            (r.name.toLowerCase().includes(query) ||
              (r.kind === "machine" &&
                r.responsibleName?.toLowerCase().includes(query)) ||
              t(recipientLabels[r.kind]).toLowerCase().includes(query)) &&
            !recipients.some((picked) => picked.imId === r.imId)
          );
        })
      : [];
  const matchingRecipients = (
    ["person", "agent", "team", "machine"] as const
  ).flatMap((kind) => {
    const matches = filteredRecipients.filter(
      (recipient) => recipient.kind === kind,
    );
    return kind === "agent" || kind === "machine"
      ? matches
      : matches.slice(0, 4);
  });

  useEffect(() => {
    if (mentionQuery === null || !searchFiles) {
      setFiles([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      searchFiles(mentionQuery)
        .then((found) => {
          if (!cancelled) setFiles(found.slice(0, 20));
        })
        .catch(() => {
          if (!cancelled) setFiles([]);
        });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [mentionQuery, searchFiles]);

  const suggestions: Suggestion[] =
    slash && !slash.complete
      ? SLASH_COMMANDS.filter((c) => c.name.startsWith(slash.name)).map(
          (c) => ({ kind: "slash", ...c }),
        )
      : mention
      ? [
          ...matchingRecipients.map((recipient) => ({
            kind: "recipient" as const,
            recipient,
          })),
          ...(mentionQuery !== null
            ? files.map((match) => ({ kind: "file" as const, match }))
            : []),
        ]
      : [];
  const popupKey =
    slash && !slash.complete
      ? `/${slash.name}`
      : mention
      ? `@${mention.start}`
      : null;
  const showPopup =
    suggestions.length > 0 && popupKey !== null && popupKey !== dismissed;

  useEffect(() => setActive(0), [popupKey, suggestions.length]);

  const addFiles = async (picked: Iterable<File>) => {
    for (const file of picked) {
      if (!file.type.startsWith("image/")) {
        if (!canUploadFiles) {
          message.warning(t("codexHub.composer.fileOwnerOnly"));
          continue;
        }
        if (file.size > MAX_FILE_BYTES) {
          message.warning(t("codexHub.composer.fileTooLarge"));
          continue;
        }
        try {
          const dataUrl = await readAsDataUrl(file);
          setUploads((prev) => [
            ...prev,
            {
              id: `${Date.now()}-${prev.length}`,
              name: file.name || "file",
              dataUrl,
            },
          ]);
        } catch (err) {
          message.error(err instanceof Error ? err.message : String(err));
        }
        continue;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        message.warning(t("codexHub.composer.imageTooLarge"));
        continue;
      }
      try {
        const url = await readAsDataUrl(file);
        setImages((prev) => [
          ...prev,
          { id: `${Date.now()}-${prev.length}`, url },
        ]);
      } catch (err) {
        message.error(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = Array.from(e.clipboardData.files).filter(
      (f) => canUploadFiles || f.type.startsWith("image/"),
    );
    if (pasted.length === 0) return;
    e.preventDefault();
    void addFiles(pasted);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    void addFiles(Array.from(e.dataTransfer.files));
  };

  const canSend =
    (!disabled || addressed) &&
    (!consult || !!draft.trim()) &&
    (!markdownRef ||
      (recipients.length === 1 && !!draft.trim() && project.ready)) &&
    (!!draft.trim() ||
      recipients.length > 0 ||
      (!collaborationOpen && (images.length > 0 || uploads.length > 0)));

  const runCommand = async (name: SlashCommandName, arg: string) => {
    setDraft("");
    if (name === "model") {
      setModelOpen(true);
      return;
    }
    const ok = await onCommand?.(name, arg);
    if (!ok) setDraft(arg ? `/${name} ${arg}` : `/${name}`);
  };

  const submit = async () => {
    if (!canSend || sending || opening) return;
    if (addressed) {
      if (
        !onCollaborate ||
        (!collaborationOpen && (images.length || uploads.length))
      ) {
        message.warning(t("codexHub.collaboration.textOnly"));
        return;
      }
      setOpening(true);
      try {
        const text = draft.trim();
        const groupRecipients = consult
          ? recipients.filter((r) => r.kind === "person" || r.kind === "team")
          : recipients;
        if (consult && onConsult) {
          const accepted = await onConsult(
            text,
            consultRecipients.map((r) =>
              r.kind === "machine" ? r.imId : String(r.id),
            ),
            includeSource,
            includeSource && summarizeSource,
          );
          if (!accepted) return;
          setRecipients(groupRecipients);
        }
        if (!consult || groupRecipients.length) {
          const sent = await onCollaborate(
            text,
            groupRecipients,
            groupRecipients.length > 0 && includeSource,
            groupRecipients.length > 0 && includeSource && summarizeSource,
            markdownRef
              ? {
                  ...markdownRef.range,
                  ...(project.cwd ? { cwd: project.cwd } : {}),
                }
              : undefined,
            !consult,
          );
          if (!sent) return;
        }
        if (markdownRef) clearMarkdown?.();
        setDraft("");
        setRecipients([]);
        setSummarizeSource(false);
      } finally {
        setOpening(false);
      }
      return;
    }
    const cmd = onCommand && parseSlash(draft.trim());
    const known = cmd && SLASH_COMMANDS.find((c) => c.name === cmd.name);
    if (cmd && known && images.length === 0 && uploads.length === 0) {
      await runCommand(known.name, cmd.arg);
      return;
    }
    const ok = await onSubmit({
      text: draft.trim(),
      images: images.map((x) => x.url),
      files: uploads.map(({ name, dataUrl }) => ({ name, dataUrl })),
    });
    if (ok) {
      setDraft("");
      setImages([]);
      setUploads([]);
    }
  };

  const pick = (s: Suggestion) => {
    if (s.kind === "slash") {
      if (s.takesArg) {
        setDraft(`/${s.name} `);
        setCaret(s.name.length + 2);
      } else {
        void runCommand(s.name, "");
      }
      return;
    }
    if (!mention) return;
    const before = draft.slice(0, mention.start);
    const after = draft.slice(caret);
    if (s.kind === "recipient") {
      setRecipients((prev) => [...prev, s.recipient]);
    }
    const inserted = s.kind === "file" ? `${s.match.path} ` : "";
    const next = `${before}${inserted}${after.replace(/^\S*/, "")}`;
    const pos = before.length + inserted.length;
    setDraft(next);
    setCaret(pos);
    requestAnimationFrame(() => {
      const el = areaRef.current?.resizableTextArea?.textArea;
      el?.focus();
      el?.setSelectionRange(pos, pos);
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (showPopup) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        const next = (active + step + suggestions.length) % suggestions.length;
        setActive(next);
        suggestionList.current?.children[next]?.scrollIntoView?.({
          block: "nearest",
        });
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pick(suggestions[Math.min(active, suggestions.length - 1)]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissed(popupKey);
        return;
      }
    }
    if (e.key === "Escape" && running && !addressed) {
      e.preventDefault();
      onInterrupt();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  };

  const visibleModels = models.filter(
    (m) => !m.hidden || m.model === shownModel,
  );
  const left = usage ? contextLeftPercent(usage) : null;

  return (
    <div
      className={styles.composerBox}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={addressed ? (e) => e.preventDefault() : onDrop}
    >
      {showPopup && (
        <ul className={styles.suggestions} role="listbox" ref={suggestionList}>
          {suggestions.map((s, idx) => (
            <li
              key={
                s.kind === "slash"
                  ? s.name
                  : s.kind === "file"
                  ? s.match.path
                  : s.recipient.imId
              }
              role="option"
              aria-selected={idx === active}
              className={idx === active ? styles.suggestionActive : undefined}
              onMouseEnter={() => setActive(idx)}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(s);
              }}
            >
              {s.kind === "slash" ? (
                <>
                  <code>/{s.name}</code>
                  <span className={styles.suggestionHint}>
                    {t(`codexHub.slash.${s.name}`)}
                  </span>
                </>
              ) : s.kind === "recipient" ? (
                <>
                  {s.recipient.kind === "machine" ? (
                    <TerminalSquare size={14} />
                  ) : s.recipient.kind === "agent" ? (
                    <Bot size={14} />
                  ) : s.recipient.kind === "team" ? (
                    <Users size={14} />
                  ) : (
                    <User size={14} />
                  )}
                  <span>{s.recipient.name}</span>
                  <span className={styles.suggestionHint}>
                    {t(recipientLabels[s.recipient.kind])}
                    {s.recipient.kind === "machine" &&
                    s.recipient.responsibleName
                      ? ` · ${t("chat.botOwner", {
                          name: s.recipient.responsibleName,
                        })}`
                      : ""}
                  </span>
                </>
              ) : (
                <>
                  <FileIcon size={13} />
                  <span>{s.match.fileName}</span>
                  <span className={styles.suggestionHint}>{s.match.path}</span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {markdownRef && (
        <div className={styles.attachRow}>
          <MarkdownReferenceBar
            reference={markdownRef}
            project={project}
            onClear={clearMarkdown}
          />
        </div>
      )}
      {recipients.length > 0 && (
        <div className={styles.recipientRow}>
          {recipients.map((r) => (
            <Tag
              key={r.imId}
              closable
              onClose={() =>
                setRecipients((prev) => prev.filter((x) => x.imId !== r.imId))
              }
            >
              @{r.name}
            </Tag>
          ))}
        </div>
      )}
      {canPickRecipients && (
        <div className={styles.quickMentionBar}>
          {(() => {
            const rank = new Map(recentMentions.map((id, i) => [id, i]));
            const people = [...contacts]
              .sort((a, b) => {
                const ra = rank.get(a.im_user_id);
                const rb = rank.get(b.im_user_id);
                if (ra !== undefined || rb !== undefined) {
                  return (ra ?? 9999) - (rb ?? 9999);
                }
                const wa = a.wecom_bound ? 0 : 1;
                const wb = b.wecom_bound ? 0 : 1;
                if (wa !== wb) return wa - wb;
                return (a.display_name || a.username).localeCompare(
                  b.display_name || b.username,
                );
              })
              .slice(0, 3);
            const agents = [...botCandidates.agents]
              .sort((a, b) => {
                const ra = rank.get(a.im_user_id);
                const rb = rank.get(b.im_user_id);
                if (ra !== undefined || rb !== undefined) {
                  return (ra ?? 9999) - (rb ?? 9999);
                }
                return a.name.localeCompare(b.name);
              })
              .slice(0, 3);
            const codex = [...botCandidates.codex]
              .sort((a, b) => {
                const ra = rank.get(a.im_user_id);
                const rb = rank.get(b.im_user_id);
                if (ra !== undefined || rb !== undefined) {
                  return (ra ?? 9999) - (rb ?? 9999);
                }
                return a.name.localeCompare(b.name);
              })
              .slice(0, 3);
            return (
              <>
                <div className={styles.quickMentionGroup}>
                  <span className={styles.quickMentionLabel}>Codex</span>
                  {codex.length === 0 ? (
                    <span className={styles.quickMentionEmpty}>暂无</span>
                  ) : (
                    codex.map((n) => {
                      const active = recipients.some(
                        (r) => r.imId === n.im_user_id,
                      );
                      return (
                        <button
                          key={n.im_user_id}
                          type="button"
                          className={`${styles.quickMentionChip} ${
                            active ? styles.quickMentionChipActive : ""
                          }`}
                          onClick={() =>
                            toggleQuickRecipient({
                              kind: "machine",
                              id: n.node_id,
                              imId: n.im_user_id,
                              name: n.name,
                            })
                          }
                        >
                          <span>@{n.name}</span>
                        </button>
                      );
                    })
                  )}
                </div>
                <div className={styles.quickMentionGroup}>
                  <span className={styles.quickMentionLabel}>同事</span>
                  {people.length === 0 ? (
                    <span className={styles.quickMentionEmpty}>暂无</span>
                  ) : (
                    people.map((c) => {
                      const name = c.display_name || c.username;
                      const active = recipients.some(
                        (r) => r.imId === c.im_user_id,
                      );
                      return (
                        <button
                          key={c.im_user_id}
                          type="button"
                          className={`${styles.quickMentionChip} ${
                            active ? styles.quickMentionChipActive : ""
                          }`}
                          onClick={() =>
                            toggleQuickRecipient({
                              kind: "person",
                              id: c.user_id,
                              imId: c.im_user_id,
                              name,
                            })
                          }
                        >
                          <span>@{name}</span>
                          {c.wecom_bound && (
                            <span className={styles.quickMentionWecom}>
                              企微
                            </span>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
                <div className={styles.quickMentionGroup}>
                  <span className={styles.quickMentionLabel}>Agent</span>
                  {agents.length === 0 ? (
                    <span className={styles.quickMentionEmpty}>暂无</span>
                  ) : (
                    agents.map((a) => {
                      const active = recipients.some(
                        (r) => r.imId === a.im_user_id,
                      );
                      return (
                        <button
                          key={a.im_user_id}
                          type="button"
                          className={`${styles.quickMentionChip} ${
                            active ? styles.quickMentionChipActive : ""
                          }`}
                          onClick={() =>
                            toggleQuickRecipient({
                              kind: a.kind === "team" ? "team" : "agent",
                              id: a.agent_id,
                              imId: a.im_user_id,
                              name: a.name,
                            })
                          }
                        >
                          <span>@{a.name}</span>
                        </button>
                      );
                    })
                  )}
                </div>
              </>
            );
          })()}
        </div>
      )}
      {!addressed && (
        <span className={styles.nativeContext}>
          {t("codexHub.experts.nativeTarget")}
        </span>
      )}
      {consult && <Tag color="purple">{t("codexHub.experts.destination")}</Tag>}
      {!consult && (collaborationOpen || recipients.length > 0) && (
        <Segmented
          aria-label={t("codexHub.collaboration.destination")}
          size="small"
          value={addressed ? "collaboration" : "codex"}
          disabled={recipients.length > 0 || opening}
          onChange={onReturnToThread}
          options={[
            { value: "codex", label: t("codexHub.collaboration.source") },
            {
              value: "collaboration",
              label: t("codexHub.collaboration.title"),
            },
          ]}
        />
      )}
      {recipients.length > 0 && (
        <div>
          <Checkbox
            checked={includeSource}
            disabled={opening || !draft.trim()}
            onChange={(event) => {
              setIncludeSource(event.target.checked);
              if (!event.target.checked) setSummarizeSource(false);
            }}
          >
            {t("codexHub.collaboration.includeContext")}
          </Checkbox>
          <Checkbox
            checked={summarizeSource}
            disabled={opening || !includeSource || !draft.trim()}
            onChange={(event) => setSummarizeSource(event.target.checked)}
          >
            {t("codexHub.collaboration.summarizeContext")}
          </Checkbox>
        </div>
      )}
      {!collaborationOpen && images.length > 0 && (
        <Image.PreviewGroup>
          <div className={styles.attachRow}>
            {images.map((img) => (
              <div key={img.id} className={styles.attachItem}>
                <Image src={img.url} alt="" className={styles.thumb} />
                <button
                  type="button"
                  className={styles.attachRemove}
                  aria-label={t("codexHub.composer.removeImage")}
                  onClick={() =>
                    setImages((prev) => prev.filter((x) => x.id !== img.id))
                  }
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        </Image.PreviewGroup>
      )}
      {!collaborationOpen && uploads.length > 0 && (
        <div className={styles.attachRow}>
          {uploads.map((f) => (
            <span key={f.id} className={styles.fileChip}>
              <FileIcon size={13} />
              <span className={styles.fileChipName}>{f.name}</span>
              <button
                type="button"
                className={styles.fileChipRemove}
                aria-label={t("codexHub.composer.removeFile")}
                onClick={() =>
                  setUploads((prev) => prev.filter((x) => x.id !== f.id))
                }
              >
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <Input.TextArea
        ref={areaRef}
        value={draft}
        readOnly={opening}
        variant="borderless"
        onChange={(e) => {
          setDraft(e.target.value);
          setCaret(e.target.selectionStart ?? e.target.value.length);
          setDismissed(null);
        }}
        onSelect={(e) =>
          setCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)
        }
        onPaste={addressed ? undefined : onPaste}
        onKeyDown={onKeyDown}
        autoSize={{ minRows: 3, maxRows: 16 }}
        placeholder={
          consult
            ? t("codexHub.experts.placeholder")
            : addressed
            ? t("codexHub.collaboration.inputPlaceholder")
            : running
            ? t("codexHub.composer.steerPlaceholder")
            : t("codexHub.thread.inputPlaceholder")
        }
      />
      <div className={styles.composerBar}>
        <div className={styles.composerTools}>
          {!addressed && (
            <>
              <Tooltip title={t("codexHub.composer.addImage")}>
                <Button
                  size="small"
                  type="text"
                  icon={<ImagePlus size={15} />}
                  onClick={() => fileRef.current?.click()}
                />
              </Tooltip>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                data-testid="codex-image-input"
                onChange={(e) => {
                  const picked = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  void addFiles(picked);
                }}
              />
              {canUploadFiles && (
                <>
                  <Tooltip title={t("codexHub.composer.addFile")}>
                    <Button
                      size="small"
                      type="text"
                      aria-label={t("codexHub.composer.addFileLabel")}
                      icon={<Paperclip size={15} />}
                      onClick={() => uploadRef.current?.click()}
                    />
                  </Tooltip>
                  <input
                    ref={uploadRef}
                    type="file"
                    multiple
                    hidden
                    data-testid="codex-file-input"
                    onChange={(e) => {
                      const picked = Array.from(e.target.files ?? []);
                      e.target.value = "";
                      void addFiles(picked);
                    }}
                  />
                </>
              )}
              <Select
                size="small"
                variant="borderless"
                popupMatchSelectWidth={false}
                className={styles.modelSelect}
                open={modelOpen}
                onOpenChange={setModelOpen}
                value={shownModel ?? undefined}
                placeholder={t("codexHub.composer.modelDefault")}
                onChange={(value: string) => {
                  onModelChange(value);
                  onEffortChange(null);
                }}
                options={visibleModels.map((m) => ({
                  value: m.model,
                  label: m.displayName || m.model,
                }))}
              />
              {efforts.length > 0 && (
                <Select
                  size="small"
                  variant="borderless"
                  popupMatchSelectWidth={false}
                  className={styles.effortSelect}
                  value={shownEffort ?? undefined}
                  onChange={(value: string) => onEffortChange(value)}
                  options={efforts.map((e) => ({
                    value: e.reasoningEffort,
                    label: t(`codexHub.composer.effort.${e.reasoningEffort}`, {
                      defaultValue: e.reasoningEffort,
                    }),
                    title: e.description,
                  }))}
                />
              )}
            </>
          )}
          {tools}
          {!addressed && usage && (
            <Tooltip
              title={t("codexHub.composer.usageDetail", {
                total: usage.total.toLocaleString(),
                input: usage.input.toLocaleString(),
                cached: usage.cachedInput.toLocaleString(),
                output: usage.output.toLocaleString(),
                reasoning: usage.reasoning.toLocaleString(),
              })}
            >
              <span className={styles.usage} data-testid="codex-usage">
                {left !== null
                  ? t("codexHub.composer.contextLeft", { percent: left })
                  : t("codexHub.composer.tokens", {
                      count: usage.total,
                    })}
              </span>
            </Tooltip>
          )}
        </div>
        <div className={styles.composerActions}>
          {!addressed && running && (
            <Tooltip title={t("codexHub.thread.interrupt")}>
              <Button
                danger
                size="small"
                icon={<Square size={14} />}
                onClick={onInterrupt}
              />
            </Tooltip>
          )}
          <Tooltip
            title={
              !addressed && running ? t("codexHub.composer.steer") : undefined
            }
          >
            <Button
              type="primary"
              size="small"
              aria-label={t("codexHub.composer.send")}
              icon={<Send size={14} />}
              loading={sending || opening}
              disabled={!canSend}
              onClick={() => void submit()}
            />
          </Tooltip>
        </div>
      </div>
    </div>
  );
}
