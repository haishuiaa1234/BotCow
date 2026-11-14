import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import { Button, Image, Input, Select, Tooltip } from "antd";
import type { TextAreaRef } from "antd/es/input/TextArea";
import { File as FileIcon, ImagePlus, Send, Square, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { message } from "@/utils/antdMessage";
import {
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

type Suggestion =
  | { kind: "slash"; name: SlashCommandName; takesArg?: boolean }
  | { kind: "file"; match: FileMatch };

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
  onSubmit,
  onCommand,
  onInterrupt,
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
  prefill?: { text: string; seq: number } | null;
  /** Fuzzy file search under the session directory; null disables `@`. */
  searchFiles: ((query: string) => Promise<FileMatch[]>) | null;
  onSubmit: (input: ComposerSubmit) => Promise<boolean>;
  onCommand: (name: SlashCommandName, arg: string) => Promise<boolean>;
  onInterrupt: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState("");
  const [caret, setCaret] = useState(0);
  const [images, setImages] = useState<Attachment[]>([]);
  const [files, setFiles] = useState<FileMatch[]>([]);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const areaRef = useRef<TextAreaRef | null>(null);

  useEffect(() => {
    if (!prefill) return;
    setDraft(prefill.text);
    setCaret(prefill.text.length);
    areaRef.current?.focus({ cursor: "end" });
  }, [prefill]);

  const shownModel = model ?? activeModel;
  const current = models.find(
    (m) => m.model === shownModel || m.id === shownModel,
  );
  const efforts = current?.supportedReasoningEfforts ?? [];
  const shownEffort = effort ?? activeEffort ?? current?.defaultReasoningEffort;

  const slash = parseSlash(draft);
  const mention = slash ? null : mentionAt(draft, caret);
  const mentionQuery = mention && searchFiles ? mention.query : null;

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
      : mentionQuery !== null
      ? files.map((match) => ({ kind: "file", match }))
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
      if (!file.type.startsWith("image/")) continue;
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
    const pasted = Array.from(e.clipboardData.files).filter((f) =>
      f.type.startsWith("image/"),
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

  const canSend = !disabled && (!!draft.trim() || images.length > 0);

  const runCommand = async (name: SlashCommandName, arg: string) => {
    setDraft("");
    if (name === "model") {
      setModelOpen(true);
      return;
    }
    const ok = await onCommand(name, arg);
    if (!ok) setDraft(arg ? `/${name} ${arg}` : `/${name}`);
  };

  const submit = async () => {
    if (!canSend || sending) return;
    const cmd = parseSlash(draft.trim());
    const known = cmd && SLASH_COMMANDS.find((c) => c.name === cmd.name);
    if (cmd && known && images.length === 0) {
      await runCommand(known.name, cmd.arg);
      return;
    }
    const ok = await onSubmit({
      text: draft.trim(),
      images: images.map((x) => x.url),
    });
    if (ok) {
      setDraft("");
      setImages([]);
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
    const inserted = `${s.match.path} `;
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
        setActive((i) => (i + step + suggestions.length) % suggestions.length);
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
    if (e.key === "Escape" && running) {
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
      onDrop={onDrop}
    >
      {showPopup && (
        <ul className={styles.suggestions} role="listbox">
          {suggestions.map((s, idx) => (
            <li
              key={s.kind === "slash" ? s.name : s.match.path}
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
      {images.length > 0 && (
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
      <Input.TextArea
        ref={areaRef}
        value={draft}
        variant="borderless"
        onChange={(e) => {
          setDraft(e.target.value);
          setCaret(e.target.selectionStart ?? e.target.value.length);
          setDismissed(null);
        }}
        onSelect={(e) =>
          setCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)
        }
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        autoSize={{ minRows: 3, maxRows: 16 }}
        placeholder={
          running
            ? t("codexHub.composer.steerPlaceholder")
            : t("codexHub.thread.inputPlaceholder")
        }
      />
      <div className={styles.composerBar}>
        <div className={styles.composerTools}>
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
          {usage && (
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
          {running && (
            <Tooltip title={t("codexHub.thread.interrupt")}>
              <Button
                danger
                size="small"
                icon={<Square size={14} />}
                onClick={onInterrupt}
              />
            </Tooltip>
          )}
          <Tooltip title={running ? t("codexHub.composer.steer") : undefined}>
            <Button
              type="primary"
              size="small"
              aria-label={t("codexHub.composer.send")}
              icon={<Send size={14} />}
              loading={sending}
              disabled={!canSend}
              onClick={() => void submit()}
            />
          </Tooltip>
        </div>
      </div>
    </div>
  );
}
