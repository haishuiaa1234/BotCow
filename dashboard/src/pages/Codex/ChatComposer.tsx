import { useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { Button, Image, Input, Select, Tooltip } from "antd";
import { ImagePlus, Send, Square, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { message } from "@/utils/antdMessage";
import { MAX_IMAGE_BYTES, readAsDataUrl } from "./chatUtils";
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

interface Attachment {
  id: string;
  url: string;
}

/**
 * Message box like the Codex client: model / reasoning effort picker, pasted
 * or dropped screenshots, Enter to send, and steering while a turn runs.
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
  onSubmit,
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
  onSubmit: (input: ComposerSubmit) => Promise<boolean>;
  onInterrupt: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState("");
  const [images, setImages] = useState<Attachment[]>([]);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const shownModel = model ?? activeModel;
  const current = models.find(
    (m) => m.model === shownModel || m.id === shownModel,
  );
  const efforts = current?.supportedReasoningEfforts ?? [];
  const shownEffort = effort ?? activeEffort ?? current?.defaultReasoningEffort;

  const addFiles = async (files: Iterable<File>) => {
    for (const file of files) {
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
    const files = Array.from(e.clipboardData.files).filter((f) =>
      f.type.startsWith("image/"),
    );
    if (files.length === 0) return;
    e.preventDefault();
    void addFiles(files);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    void addFiles(Array.from(e.dataTransfer.files));
  };

  const canSend = !disabled && (!!draft.trim() || images.length > 0);

  const submit = async () => {
    if (!canSend || sending) return;
    const ok = await onSubmit({
      text: draft.trim(),
      images: images.map((x) => x.url),
    });
    if (ok) {
      setDraft("");
      setImages([]);
    }
  };

  const visibleModels = models.filter(
    (m) => !m.hidden || m.model === shownModel,
  );

  return (
    <div
      className={styles.composerBox}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={onDrop}
    >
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
        value={draft}
        variant="borderless"
        onChange={(e) => setDraft(e.target.value)}
        onPaste={onPaste}
        autoSize={{ minRows: 1, maxRows: 10 }}
        placeholder={
          running
            ? t("codexHub.composer.steerPlaceholder")
            : t("codexHub.thread.inputPlaceholder")
        }
        onPressEnter={(e) => {
          if (!e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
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
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              void addFiles(files);
            }}
          />
          <Select
            size="small"
            variant="borderless"
            popupMatchSelectWidth={false}
            className={styles.modelSelect}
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
