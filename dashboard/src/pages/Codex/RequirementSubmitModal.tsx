import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Descriptions,
  Drawer,
  Dropdown,
  Form,
  Input,
  Modal,
  Radio,
  Select,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
  Upload,
} from "antd";
import type { TextAreaRef } from "antd/es/input/TextArea";
import { FileText, FileUp, ImagePlus } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  codexHubApi,
  type CodexAiField,
  type CodexAttachmentSlot,
  type CodexDraftCandidate,
  type CodexDraftFile,
  type CodexHospital,
  type CodexResponsible,
  type CodexRequirement,
  type CodexRequirementEdit,
  type CodexRequirementDraft,
  type CodexRequirementField,
  type CodexRequirementFile,
  type CodexRequirementImage,
  type CodexRequirementText,
} from "../../api/modules/codexHub";
import { apiErrorMessage, parseApiError } from "../../utils/apiError";
import { message } from "@/utils/antdMessage";
import { dataUrlBase64, readAsDataUrl } from "./chatUtils";
import { useRequirementPool } from "./requirementPool";
import { codexChatPath } from "./codexChat";
import styles from "./index.module.less";
import QualifiedExampleMaterials from "./QualifiedExampleMaterials";

const { Paragraph, Text, Link } = Typography;

const FIELDS: CodexRequirementField[] = [
  "hospital_project_id",
  "title",
  "description",
  "acceptance_criteria",
];
/** Fields the host model summarizes. */
const AI_FIELDS: CodexAiField[] = [
  "title",
  "description",
  "acceptance_criteria",
];
const isAiField = (f: CodexRequirementField): f is CodexAiField =>
  (AI_FIELDS as string[]).includes(f);

/** One field's AI summary as it arrives. */
interface AiState {
  modelRef?: string;
  status: "loading" | "done" | "unavailable";
  candidates: string[];
  error: string;
}
const aiLoading = (): Record<CodexAiField, AiState> => ({
  title: { status: "loading", candidates: [], error: "" },
  description: { status: "loading", candidates: [], error: "" },
  acceptance_criteria: { status: "loading", candidates: [], error: "" },
});

/** Text fields that may cite screenshots. */
type ImageField = "description" | "acceptance_criteria";

const MB = 1024 * 1024;
/** Platform limits per attachment slot. */
const SLOTS: { slot: CodexAttachmentSlot; max: number; bytes: number }[] = [
  { slot: "document", max: 1, bytes: 20 * MB },
  { slot: "reportTemplates", max: 30, bytes: 20 * MB },
  { slot: "positiveExamples", max: 30, bytes: 50 * MB },
];
const IMAGE_MAX = 30;
const IMAGE_BYTES = 5 * MB;
const IMAGE_RE = /\.(png|jpe?g|gif|webp)$/i;

const EMPTY_DRAFT: CodexRequirementDraft = {
  hospital_project_id: [],
  title: [],
  description: [],
  acceptance_criteria: [],
  files: [],
};

/** A file uploaded from this browser. */
interface UploadedFile {
  uid: string;
  name: string;
  content: string;
}

/** A screenshot cited in the text as ![…]({{image:ref}}). */
interface Screenshot {
  ref: string;
  name: string;
  /** A conversation image on the machine… */
  path?: string;
  /** …or an upload's base64. */
  content?: string;
}

type SlotMap<T> = Record<CodexAttachmentSlot, T>;
const emptySlots = <T,>(make: () => T): SlotMap<T> => ({
  document: make(),
  reportTemplates: make(),
  positiveExamples: make(),
});

interface Review extends CodexRequirementText {
  hospitalName?: string;
  responsible_id?: string;
  responsibleLabel?: string;
  files: SlotMap<string[]>;
  images: Screenshot[];
}

interface Props {
  open: boolean;
  /** Existing ticket when editing; the same form and review steps are reused. */
  requirement?: CodexRequirement | null;
  nodeId: string;
  threadId: string;
  /** Title fallback when the conversation yields none (the thread name). */
  defaultTitle: string;
  onClose: () => void;
  /** Called after either a new submission or an update is saved. */
  onSubmitted: (req: CodexRequirement) => void;
  /**
   * Base64 of a file on the machine, read with this browser's preview access.
   * Pool files the conversation never names are sent this way.
   */
  canUsePool?: boolean;
  readFile?: (path: string) => Promise<string>;
}

const baseName = (path: string) => path.split(/[\\/]/).pop() || path;
/** Decoded size of base64 content. */
const base64Bytes = (b64: string) =>
  Math.floor((b64.length * 3) / 4) - (b64.match(/=+$/)?.[0].length ?? 0);

/** Dashboard link that opens this conversation (the requirement's 需求原文). */
export function conversationUrl(nodeId: string, threadId: string): string {
  return `${window.location.origin}${codexChatPath(nodeId, threadId)}`;
}

const imageTag = (shot: Screenshot) =>
  `![${shot.name.replace(/\.[^.]+$/, "")}]({{image:${shot.ref}}})`;

/** Screenshots the text still cites (deleting a reference drops the image). */
const citedShots = (shots: Screenshot[], ...texts: string[]) =>
  shots.filter((s) => texts.some((x) => x.includes(`{{image:${s.ref}}}`)));

/**
 * Submit or update a thread's requirement on the requirement platform. Titles and
 * descriptions are AI summaries of the conversation (plus text found in it)
 * to pick from or overwrite; screenshots are cited inline; attachments are
 * files the conversation names or uploads. The user reviews everything on a
 * confirm step, then saves. Editing prefills the current platform ticket and
 * submits its revision, keeping attachment categories without new files.
 */
export default function RequirementSubmitModal({
  open,
  requirement,
  nodeId,
  threadId,
  defaultTitle,
  onClose,
  onSubmitted,
  readFile,
  canUsePool = true,
}: Props) {
  const { t } = useTranslation();
  const pool = useRequirementPool(nodeId, canUsePool ? threadId : null);
  const [form] = Form.useForm<
    CodexRequirementText & { hospital_id?: string; responsible_id?: string }
  >();
  // null means local submissions; undefined means the lookup has not succeeded.
  const [hospitals, setHospitals] = useState<CodexHospital[] | null>();
  const [hospitalError, setHospitalError] = useState<unknown>(null);
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const [responsibles, setResponsibles] = useState<CodexResponsible[] | null>();
  const [responsibleError, setResponsibleError] = useState<unknown>(null);
  const [responsibleAttempt, setResponsibleAttempt] = useState(0);
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState<CodexRequirementDraft>(EMPTY_DRAFT);
  const [draftError, setDraftError] = useState<unknown>(null);
  const [editing, setEditing] = useState<CodexRequirementEdit | null>(null);
  const [editError, setEditError] = useState<unknown>(null);
  const fallbackTitle = useRef(defaultTitle);
  fallbackTitle.current = defaultTitle;
  const [ai, setAi] = useState(aiLoading);
  // The picked candidate's text (indices shift as AI candidates arrive).
  const [picked, setPicked] = useState<Partial<Record<string, string>>>({});
  const [paths, setPaths] = useState<SlotMap<string[]>>(() =>
    emptySlots(() => []),
  );
  const [uploads, setUploads] = useState<SlotMap<UploadedFile[]>>(() =>
    emptySlots(() => []),
  );
  const [shots, setShots] = useState<Screenshot[]>([]);
  const areas = useRef<Record<ImageField, TextAreaRef | null>>({
    description: null,
    acceptance_criteria: null,
  });
  const imageInput = useRef<HTMLInputElement>(null);
  const imageTarget = useRef<ImageField>("description");
  const [review, setReview] = useState<Review | null>(null);
  const [exampleOpen, setExampleOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const sourceUrl = conversationUrl(nodeId, threadId);

  useEffect(() => {
    if (!open || requirement) return;
    let active = true;
    setHospitals(undefined);
    setHospitalError(null);
    codexHubApi
      .getRequirementHospitals(nodeId)
      .then((result) => {
        if (active) setHospitals(result === null ? null : result.items);
      })
      .catch((err: unknown) => {
        if (active) setHospitalError(err);
      });
    return () => {
      active = false;
    };
  }, [open, requirement, nodeId, lookupAttempt]);

  useEffect(() => {
    if (!open || requirement) return;
    let active = true;
    setResponsibles(undefined);
    setResponsibleError(null);
    codexHubApi
      .getRequirementResponsibles(nodeId)
      .then((result) => {
        if (!active) return;
        setResponsibles(result?.items ?? null);
        if (result && !form.isFieldTouched("responsible_id")) {
          form.setFieldValue(
            "responsible_id",
            result.items.some((user) => user.id === "wecom:MengFanlan")
              ? "wecom:MengFanlan"
              : undefined,
          );
        }
        if (!result) form.setFieldValue("responsible_id", undefined);
      })
      .catch((err: unknown) => {
        if (active) setResponsibleError(err);
      });
    return () => {
      active = false;
    };
  }, [open, requirement, nodeId, responsibleAttempt, form]);

  const responsibleOptions = useMemo(
    () =>
      responsibles?.map((user) => ({
        value: user.id,
        label: user.name,
      })),
    [responsibles],
  );

  const hospitalOptions = useMemo(
    () =>
      hospitals?.map(({ id, name, projectId }) => ({
        value: String(id),
        label: `${name} · ${
          projectId || t("codexHub.requirement.missingProject")
        }`,
        name,
        projectId,
        disabled: !projectId,
      })),
    [hospitals, t],
  );

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setReview(null);
    setExampleOpen(false);
    setPicked({});
    setPaths(emptySlots(() => []));
    setUploads(emptySlots(() => []));
    setShots([]);
    setDraftError(null);
    setEditing(null);
    setEditError(null);
    setDraft(EMPTY_DRAFT);
    setAi(aiLoading());
    form.resetFields();
    if (!requirement) form.setFieldValue("responsible_id", "wecom:MengFanlan");
    if (requirement) {
      codexHubApi
        .getRequirementEdit(nodeId, threadId)
        .then((current) => {
          if (!alive) return;
          setEditing(current);
          for (const field of FIELDS) {
            if (!form.isFieldTouched(field))
              form.setFieldValue(field, current[field]);
          }
        })
        .catch((err: unknown) => {
          if (alive) setEditError(err ?? new Error("edit failed"));
        });
    }
    setLoading(true);
    // Fill only what the user has not typed meanwhile — nothing here blocks input.
    const fillEmpty = (values: Partial<CodexRequirementText>) => {
      if (requirement) return;
      for (const field of Object.keys(values) as CodexRequirementField[]) {
        const value = values[field];
        if (!String(form.getFieldValue(field) ?? "").trim()) {
          form.setFieldValue(field, value);
        }
      }
    };
    codexHubApi
      .getRequirementDraft(nodeId, threadId)
      .then((d) => {
        if (!alive) return;
        setDraft(d);
        // One match prefills the field; several wait for the user's choice.
        const values: Partial<CodexRequirementText> = {};
        for (const field of FIELDS) {
          if (d[field].length === 1) values[field] = d[field][0].value;
        }
        if (!values.title && d.title.length === 0) {
          values.title = fallbackTitle.current.slice(0, 200);
        }
        fillEmpty(values);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setDraftError(err ?? new Error("draft failed"));
        fillEmpty({ title: fallbackTitle.current.slice(0, 200) });
      })
      .finally(() => alive && setLoading(false));
    // One batch request shares the thread read and model context across fields.
    codexHubApi
      .getRequirementSuggestionsBatch(nodeId, threadId)
      .then((result) => {
        if (!alive) return;
        setAi((cur) => {
          const next = { ...cur };
          for (const field of AI_FIELDS) {
            const res = result[field];
            next[field] = {
              status: res.available ? "done" : "unavailable",
              candidates: res.candidates,
              modelRef: res.model_ref,
              error: res.error,
            };
          }
          return next;
        });
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setAi((cur) => {
          const next = { ...cur };
          for (const field of AI_FIELDS) {
            next[field] = {
              status: "done",
              candidates: [],
              error: apiErrorMessage(err, t("codexHub.failed"), t),
            };
          }
          return next;
        });
      });
    return () => {
      alive = false;
    };
    // Load once per opening; a renamed thread must not wipe what the user typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, nodeId, threadId, form]);

  /** Attachment choices: only the files the user added to the pool. */
  const poolFiles = useMemo(
    (): CodexDraftFile[] =>
      pool.paths.map((path) => ({ path, name: baseName(path) })),
    [pool.paths],
  );
  const fileName = useMemo(() => {
    const names = new Map(draft.files.map((f) => [f.path, f.name]));
    return (path: string) => names.get(path) ?? baseName(path);
  }, [draft.files]);
  const threadImages = draft.files.filter((f) => IMAGE_RE.test(f.name));

  /** AI candidates first, then the text found in the conversation. */
  const candidates = (field: CodexRequirementField): CodexDraftCandidate[] => {
    const fromAi = isAiField(field) ? ai[field].candidates : [];
    return [
      ...fromAi.map((value) => ({ value, source: "ai" })),
      ...draft[field].filter((c) => !fromAi.includes(c.value)),
    ];
  };

  const pick = (field: CodexRequirementField, value: string) => {
    setPicked((prev) => ({ ...prev, [field]: value }));
    form.setFieldValue(field, value);
    void form.validateFields([field]).catch(() => undefined);
  };

  /** Cite a screenshot at the caret of a text field. */
  const insertShot = (field: ImageField, shot: Omit<Screenshot, "ref">) => {
    const same = shot.path
      ? shots.find((s) => s.path === shot.path)
      : undefined;
    if (!same && shots.length >= IMAGE_MAX) {
      message.warning(
        t("codexHub.requirement.images.tooMany", { count: IMAGE_MAX }),
      );
      return;
    }
    const full: Screenshot = same ?? {
      ...shot,
      ref: `fig${shots.length + 1}`,
    };
    if (!same) setShots((cur) => [...cur, full]);
    const text = String(form.getFieldValue(field) ?? "");
    const area = areas.current[field]?.resizableTextArea?.textArea;
    const at = area ? area.selectionStart : text.length;
    const tag = imageTag(full);
    form.setFieldValue(field, text.slice(0, at) + tag + text.slice(at));
    void form.validateFields([field]).catch(() => undefined);
  };

  const uploadShot = async (file: File) => {
    if (!IMAGE_RE.test(file.name)) {
      message.error(t("codexHub.requirement.images.type"));
      return;
    }
    if (file.size > IMAGE_BYTES) {
      message.error(
        t("codexHub.requirement.attachments.tooLarge", {
          name: file.name,
          mb: IMAGE_BYTES / MB,
        }),
      );
      return;
    }
    try {
      const content = dataUrlBase64(await readAsDataUrl(file));
      insertShot(imageTarget.current, { name: file.name, content });
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
    }
  };

  const count = (slot: CodexAttachmentSlot) =>
    paths[slot].length + uploads[slot].length;

  const choosePaths = (slot: CodexAttachmentSlot, next: string[]) => {
    const { max } = SLOTS.find((s) => s.slot === slot)!;
    if (max === 1) {
      // The single document: the newly ticked file replaces the previous one
      // (and any upload).
      const added = next.filter((p) => !paths[slot].includes(p));
      next = added.length ? added.slice(-1) : next.slice(0, 1);
      setPaths((p) => ({ ...p, [slot]: next }));
      if (next.length) setUploads((u) => ({ ...u, [slot]: [] }));
      return;
    }
    if (next.length + uploads[slot].length > max) {
      message.warning(
        t("codexHub.requirement.attachments.tooMany", { count: max }),
      );
      return;
    }
    setPaths((p) => ({ ...p, [slot]: next }));
  };

  const addUpload = async (slot: CodexAttachmentSlot, file: File) => {
    const { max, bytes } = SLOTS.find((s) => s.slot === slot)!;
    if (file.size > bytes) {
      message.error(
        t("codexHub.requirement.attachments.tooLarge", {
          name: file.name,
          mb: bytes / MB,
        }),
      );
      return;
    }
    if (max > 1 && count(slot) >= max) {
      message.warning(
        t("codexHub.requirement.attachments.tooMany", { count: max }),
      );
      return;
    }
    try {
      const content = dataUrlBase64(await readAsDataUrl(file));
      const entry = {
        uid: `${Date.now()}-${file.name}`,
        name: file.name,
        content,
      };
      setUploads((u) => ({
        ...u,
        [slot]: max === 1 ? [entry] : [...u[slot], entry],
      }));
      if (max === 1) setPaths((p) => ({ ...p, [slot]: [] }));
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
    }
  };

  const toReview = async () => {
    // Invalid fields show their own errors.
    const values = await form.validateFields().catch(() => null);
    if (!values) return;
    const hospital = requirement
      ? undefined
      : hospitals?.find((item) => String(item.id) === values.hospital_id);
    if (!requirement && hospitals !== null && !hospital?.projectId) return;
    const files = emptySlots<string[]>(() => []);
    for (const { slot } of SLOTS) {
      files[slot] = [
        ...paths[slot].map(fileName),
        ...uploads[slot].map((u) => u.name),
      ];
    }
    const description = values.description.trim();
    const criteria = (values.acceptance_criteria ?? "").trim();
    setReview({
      hospital_project_id:
        hospital?.projectId ?? values.hospital_project_id.trim(),
      hospitalName: hospital?.name,
      ...(!requirement && responsibles !== null
        ? {
            responsible_id: values.responsible_id,
            responsibleLabel: responsibleOptions?.find(
              (option) => option.value === values.responsible_id,
            )?.label,
          }
        : {}),
      title: values.title.trim(),
      description,
      acceptance_criteria: criteria,
      files,
      images: citedShots(shots, description, criteria),
    });
  };

  const attachments = async (
    slot: CodexAttachmentSlot,
  ): Promise<CodexRequirementFile[]> => {
    const { bytes } = SLOTS.find((s) => s.slot === slot)!;
    const named = new Set(draft.files.map((f) => f.path));
    const picked = await Promise.all(
      paths[slot].map(async (path): Promise<CodexRequirementFile> => {
        // The server reads files the conversation names; others come from here.
        if (named.has(path) || !readFile) return { path };
        const name = fileName(path);
        const content = await readFile(path);
        if (base64Bytes(content) > bytes) {
          throw new Error(
            t("codexHub.requirement.attachments.tooLarge", {
              name,
              mb: bytes / MB,
            }),
          );
        }
        return { name, content };
      }),
    );
    return [
      ...picked,
      ...uploads[slot].map((u) => ({ name: u.name, content: u.content })),
    ];
  };

  const submit = async () => {
    if (!review) return;
    if (requirement && (!editing || !editing.editable)) return;
    setSaving(true);
    try {
      const {
        files: _files,
        hospitalName: _hospitalName,
        responsibleLabel: _responsibleLabel,
        images,
        ...text
      } = review;
      const [document, reportTemplates, positiveExamples] = await Promise.all(
        SLOTS.map(({ slot }) => attachments(slot)),
      );
      const body = {
        ...text,
        source_url: sourceUrl,
        images: images.map(
          (s): CodexRequirementImage =>
            s.path
              ? { ref: s.ref, path: s.path }
              : { ref: s.ref, name: s.name, content: s.content },
        ),
        document: document[0] ?? null,
        report_templates: reportTemplates,
        positive_examples: positiveExamples,
      };
      const saved = requirement
        ? await codexHubApi.updateRequirement(nodeId, threadId, {
            ...body,
            expected_revision: editing!.expected_revision,
          })
        : await codexHubApi.submitRequirement(nodeId, threadId, body);
      pool.clear();
      onSubmitted(saved);
      window.dispatchEvent(new Event("codex-requirement-changed"));
      message.success(
        t(
          requirement
            ? "codexHub.requirement.updated"
            : "codexHub.requirement.submitted",
          {
            number: saved.number,
          },
        ),
      );
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
    } finally {
      setSaving(false);
    }
  };

  const label = (field: CodexRequirementField) =>
    t(`codexHub.requirement.fields.${field}`);
  const slotLabel = (slot: CodexAttachmentSlot) =>
    t(`codexHub.requirement.attachments.${slot}`);

  /** One field's AI progress: still running, failed, or no model. */
  const aiStatus = (field: CodexRequirementField) => {
    if (!isAiField(field)) return null;
    const state = ai[field];
    if (state.status === "loading") {
      return (
        <div className={styles.requirementAi}>
          <Spin size="small" />
          <Text type="secondary">{t("codexHub.requirement.aiLoading")}</Text>
        </div>
      );
    }
    if (state.status === "unavailable") {
      return (
        <Text type="secondary" className={styles.requirementAi}>
          {t("codexHub.requirement.aiUnavailable")}
        </Text>
      );
    }
    if (!state.error) return null;
    return (
      <Text type="warning" className={styles.requirementAi}>
        {t(
          state.candidates.length
            ? "codexHub.requirement.aiPartial"
            : "codexHub.requirement.aiFailed",
          { reason: state.error },
        )}
      </Text>
    );
  };

  const choices = (field: CodexRequirementField) => {
    if (requirement && field === "hospital_project_id") return null;
    const list = candidates(field);
    const status = aiStatus(field);
    // A single conversation match was prefilled; AI candidates always show.
    if (list.length < 2 && !list.some((c) => c.source === "ai")) return status;
    const short = field === "hospital_project_id";
    return (
      <div className={styles.requirementChoices}>
        {status}
        <Text type="warning">
          {t("codexHub.requirement.chooseCandidates", { count: list.length })}
        </Text>
        <Radio.Group
          className={
            short
              ? styles.requirementShortChoices
              : styles.requirementTextChoices
          }
          value={picked[field]}
          onChange={(e) => pick(field, e.target.value as string)}
          optionType={short ? "button" : "default"}
        >
          {list.map((c, i) => (
            <Radio key={i} value={c.value}>
              {short ? (
                c.value
              ) : (
                <span>
                  <Tag
                    color={c.source === "ai" ? "purple" : undefined}
                    style={{ marginInlineEnd: 6 }}
                  >
                    {t(`codexHub.requirement.sources.${c.source}`, {
                      defaultValue: c.source,
                    })}
                  </Tag>
                  <Paragraph
                    ellipsis={{ rows: 2, expandable: true, symbol: "…" }}
                    style={{
                      display: "inline",
                      margin: 0,
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {c.value}
                  </Paragraph>
                </span>
              )}
            </Radio>
          ))}
        </Radio.Group>
      </div>
    );
  };

  const extra = (field: CodexRequirementField) =>
    !loading &&
    draftError == null &&
    candidates(field).length === 0 &&
    (!isAiField(field) || ai[field].status !== "loading")
      ? t("codexHub.requirement.draftNone")
      : undefined;

  /** Field label with the insert-screenshot button on the right. */
  const imageLabel = (field: ImageField) => (
    <span className={styles.requirementLabel}>
      <span>{label(field)}</span>
      <Dropdown
        trigger={["click"]}
        menu={{
          items: [
            {
              key: "",
              label: t("codexHub.requirement.images.upload"),
            },
            ...threadImages.map((f) => ({
              key: f.path,
              label: (
                <span title={f.path}>
                  {t("codexHub.requirement.images.fromThread")} · {f.name}
                </span>
              ),
            })),
          ],
          onClick: ({ key }) => {
            if (key) {
              insertShot(field, { name: fileName(key), path: key });
              return;
            }
            imageTarget.current = field;
            imageInput.current?.click();
          },
        }}
      >
        <Tooltip title={t("codexHub.requirement.images.insert")}>
          <Button
            size="small"
            aria-label={t("codexHub.requirement.images.insert")}
            icon={<ImagePlus size={14} />}
          />
        </Tooltip>
      </Dropdown>
    </span>
  );

  const attachmentField = (slot: CodexAttachmentSlot) => {
    const { max } = SLOTS.find((s) => s.slot === slot)!;
    // The same pool files in every slot; the user decides.
    const files = poolFiles;
    const Icon = slot === "document" ? FileText : FileUp;
    return (
      <Form.Item
        key={slot}
        className={styles.requirementAttachment}
        label={`${slotLabel(slot)}${t(
          "codexHub.requirement.attachments.optional",
        )}`}
      >
        {/* Pool files, listed to tick; uploads go below. */}
        <div className={styles.requirementFiles}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {files.length
              ? t("codexHub.requirement.attachments.fromThreadList")
              : t("codexHub.requirement.attachments.noFiles")}
          </Text>
          {files.length > 0 && (
            <Checkbox.Group
              className={styles.requirementFileList}
              value={paths[slot]}
              onChange={(next) => choosePaths(slot, next.map(String))}
            >
              {files.map((f) => (
                <Checkbox key={f.path} value={f.path} title={f.path}>
                  <span>{f.name}</span>
                  <Text
                    type="secondary"
                    ellipsis
                    className={styles.requirementFilePath}
                  >
                    {f.path}
                  </Text>
                </Checkbox>
              ))}
            </Checkbox.Group>
          )}
        </div>
        <Upload.Dragger
          className={styles.requirementDrop}
          multiple={max > 1}
          showUploadList={false}
          beforeUpload={(file) => {
            void addUpload(slot, file);
            return false;
          }}
        >
          <span className={styles.requirementDropBody}>
            <Icon size={18} />
            <span>
              <Text strong>{t("codexHub.requirement.attachments.select")}</Text>
              <br />
              <Text type="secondary" style={{ fontSize: 12 }}>
                {t(`codexHub.requirement.attachments.${slot}Hint`)}
              </Text>
            </span>
          </span>
        </Upload.Dragger>
        {uploads[slot].length > 0 && (
          <div style={{ marginTop: 6 }}>
            {uploads[slot].map((u) => (
              <Tag
                key={u.uid}
                closable
                onClose={() =>
                  setUploads((cur) => ({
                    ...cur,
                    [slot]: cur[slot].filter((x) => x.uid !== u.uid),
                  }))
                }
              >
                {t("codexHub.requirement.attachments.uploaded")} · {u.name}
              </Tag>
            ))}
          </div>
        )}
      </Form.Item>
    );
  };

  const required = [
    {
      required: true,
      whitespace: true,
      message: t("codexHub.requirement.required"),
    },
  ];

  const lookupDetails = parseApiError(hospitalError)?.details;
  const lookupMessage =
    lookupDetails?.platform_status === 401
      ? t("codexHub.requirement.invalidHospitalToken")
      : lookupDetails?.platform_status === 503 &&
        lookupDetails.platform_code === "HOSPITAL_UNAVAILABLE"
      ? t("codexHub.requirement.hospitalsUnavailable")
      : t("codexHub.requirement.hospitalLookupFailed", {
          reason:
            lookupDetails?.reason ??
            apiErrorMessage(hospitalError, t("codexHub.failed")),
        });

  const sourceLink = (
    <Link href={sourceUrl} target="_blank" rel="noreferrer">
      {t("codexHub.requirement.sourceLink")}
    </Link>
  );

  const textArea = (field: ImageField, rows: number, max: number) => (
    <Form.Item
      label={imageLabel(field)}
      required
      className={styles.requirementTextField}
    >
      {choices(field)}
      <Form.Item noStyle name={field} rules={required}>
        <Input.TextArea
          ref={(el) => {
            areas.current[field] = el;
          }}
          rows={rows}
          maxLength={max}
          placeholder={t(
            field === "description"
              ? "codexHub.requirement.descriptionPlaceholder"
              : "codexHub.requirement.criteriaPlaceholder",
          )}
        />
      </Form.Item>
      {extra(field) && <Text type="secondary">{extra(field)}</Text>}
    </Form.Item>
  );

  return (
    <Modal
      open={open}
      width={1160}
      centered
      classNames={{ body: styles.requirementModalBody }}
      title={
        requirement
          ? t("codexHub.requirement.updateTitle", {
              number: requirement.number,
            })
          : t("codexHub.requirement.submitTitle")
      }
      onCancel={onClose}
      destroyOnHidden
      footer={
        review ? (
          <Space>
            <Button onClick={() => setReview(null)} disabled={saving}>
              {t("codexHub.requirement.back")}
            </Button>
            <Button
              type="primary"
              loading={saving}
              onClick={() => void submit()}
            >
              {t(
                requirement
                  ? "codexHub.requirement.confirmUpdate"
                  : "codexHub.requirement.confirmSubmit",
              )}
            </Button>
          </Space>
        ) : (
          <Space>
            <Button onClick={onClose}>{t("common.cancel")}</Button>
            <Button
              type="primary"
              disabled={
                requirement
                  ? !editing?.editable
                  : hospitals === undefined || responsibles === undefined
              }
              onClick={() => void toReview()}
            >
              {t("codexHub.requirement.next")}
            </Button>
          </Space>
        )
      }
    >
      <div>
        {requirement && !editing && !editError && (
          <Alert
            type="info"
            showIcon
            icon={<Spin size="small" />}
            style={{ marginBottom: 12 }}
            message={t("codexHub.requirement.extracting")}
          />
        )}
        {editError != null && (
          <Alert
            type="error"
            showIcon
            style={{ marginBottom: 12 }}
            message={t("codexHub.requirement.editFailed", {
              reason: apiErrorMessage(editError, t("codexHub.failed"), t),
            })}
          />
        )}
        {editing && !editing.editable && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message={t(
              editing.platform_status === "Scoring"
                ? "codexHub.requirement.scoringNotEditable"
                : "codexHub.requirement.notEditable",
            )}
          />
        )}
        {loading && !review && !requirement && (
          <Alert
            type="info"
            showIcon
            icon={<Spin size="small" />}
            style={{ marginBottom: 12 }}
            message={t("codexHub.requirement.extracting")}
          />
        )}
        {!review && ai.title.modelRef && (
          <Text type="secondary" className={styles.requirementAi}>
            {t("codexHub.requirement.aiModel", { model: ai.title.modelRef })}
          </Text>
        )}
        {draftError != null && !review && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message={t("codexHub.requirement.draftFailed", {
              reason: apiErrorMessage(draftError, t("codexHub.failed"), t),
            })}
          />
        )}
        <input
          ref={imageInput}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          data-testid="requirement-image-input"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void uploadShot(file);
          }}
        />
        <Form
          form={form}
          layout="vertical"
          className={styles.requirementForm}
          style={review ? { display: "none" } : undefined}
        >
          {!requirement && (
            <Alert
              type="info"
              showIcon
              className={styles.requirementExampleHint}
              message={
                <Space size={8} wrap>
                  <Text>{t("codexHub.requirement.exampleHint")}</Text>
                  <Button type="link" onClick={() => setExampleOpen(true)}>
                    {t("codexHub.requirement.viewQualifiedExample")}
                  </Button>
                </Space>
              }
            />
          )}
          <div className={styles.requirementHospitalFields}>
            {!requirement && hospitals !== null ? (
              <Form.Item
                name="hospital_id"
                className={styles.requirementHospital}
                label={label("hospital_project_id")}
                rules={required}
                extra={
                  hospitalError != null && (
                    <Text type="danger">
                      {lookupMessage}
                      <Button
                        type="link"
                        onClick={() => setLookupAttempt((n) => n + 1)}
                      >
                        {t("common.retry")}
                      </Button>
                    </Text>
                  )
                }
              >
                <Select
                  showSearch
                  allowClear
                  disabled={hospitals === undefined}
                  loading={hospitals === undefined && !hospitalError}
                  placeholder={t("codexHub.requirement.searchHospital")}
                  options={hospitalOptions}
                  filterOption={(input, option) => {
                    const q = input.trim().toLowerCase();
                    return (
                      !!option &&
                      (option.name.toLowerCase().includes(q) ||
                        option.projectId?.toLowerCase() === q)
                    );
                  }}
                  notFoundContent={t("codexHub.requirement.noHospitals")}
                />
              </Form.Item>
            ) : (
              <Form.Item
                label={label("hospital_project_id")}
                required
                className={styles.requirementHospital}
              >
                {choices("hospital_project_id")}
                <Form.Item noStyle name="hospital_project_id" rules={required}>
                  <Input
                    maxLength={64}
                    disabled={!!requirement}
                    placeholder={t("codexHub.requirement.projectIdPlaceholder")}
                  />
                </Form.Item>
                {extra("hospital_project_id") && (
                  <Text type="secondary">{extra("hospital_project_id")}</Text>
                )}
                {requirement && (
                  <Text type="secondary">
                    {t("codexHub.requirement.projectLocked")}
                  </Text>
                )}
              </Form.Item>
            )}
            {!requirement && responsibles !== null && (
              <Form.Item
                name="responsible_id"
                label={t("codexHub.requirement.responsible")}
                rules={required}
                extra={
                  responsibleError != null && (
                    <Text type="danger">
                      {t("codexHub.requirement.responsiblesUnavailable")}
                      <Button
                        type="link"
                        onClick={() => setResponsibleAttempt((n) => n + 1)}
                      >
                        {t("common.retry")}
                      </Button>
                    </Text>
                  )
                }
              >
                <Select
                  aria-label={t("codexHub.requirement.responsible")}
                  showSearch
                  optionFilterProp="label"
                  options={responsibleOptions}
                  loading={responsibles === undefined && !responsibleError}
                  disabled={responsibles === undefined}
                />
              </Form.Item>
            )}
          </div>
          <Form.Item
            label={label("title")}
            required
            className={styles.requirementTitle}
          >
            {choices("title")}
            <Form.Item noStyle name="title" rules={required}>
              <Input maxLength={200} />
            </Form.Item>
          </Form.Item>
          {textArea("description", 4, 10000)}
          {textArea("acceptance_criteria", 4, 5000)}
          {!!editing?.existing_attachments.length && (
            <Form.Item
              label={t("codexHub.requirement.existingAttachments")}
              extra={t("codexHub.requirement.keepAttachmentsHint")}
              className={styles.requirementFullRow}
            >
              {editing.existing_attachments.map((name, index) => (
                <Tag key={index}>{name}</Tag>
              ))}
            </Form.Item>
          )}
          {SLOTS.map(({ slot }) => attachmentField(slot))}
          <div className={styles.requirementSource}>
            <Text strong>{t("codexHub.requirement.source")}</Text>
            {sourceLink}
            <Text type="secondary">{t("codexHub.requirement.sourceHint")}</Text>
          </div>
        </Form>
        {review && (
          <Space direction="vertical" size={12} style={{ width: "100%" }}>
            <Alert
              type="info"
              showIcon
              message={t(
                requirement
                  ? "codexHub.requirement.confirmUpdateHint"
                  : "codexHub.requirement.confirmHint",
              )}
            />
            <Descriptions
              column={{ xs: 1, sm: 1, md: 2, lg: 2, xl: 2, xxl: 2 }}
              size="small"
              bordered
            >
              {!!editing?.existing_attachments.length && (
                <Descriptions.Item
                  label={t("codexHub.requirement.existingAttachments")}
                  span="filled"
                >
                  {editing.existing_attachments.map((name, index) => (
                    <Tag key={index}>{name}</Tag>
                  ))}
                  <Text type="secondary">
                    {t("codexHub.requirement.keepAttachmentsHint")}
                  </Text>
                </Descriptions.Item>
              )}
              {FIELDS.map((field) => (
                <Descriptions.Item key={field} label={label(field)}>
                  {review[field] ? (
                    <Paragraph className={styles.requirementReviewText}>
                      {field === "hospital_project_id" && review.hospitalName
                        ? `${review.hospitalName} · ${review[field]}`
                        : review[field]}
                    </Paragraph>
                  ) : (
                    <Text type="secondary">
                      {t("codexHub.requirement.emptyValue")}
                    </Text>
                  )}
                </Descriptions.Item>
              ))}
              {!requirement && review.responsibleLabel && (
                <Descriptions.Item
                  label={t("codexHub.requirement.responsible")}
                >
                  {review.responsibleLabel}
                </Descriptions.Item>
              )}
              <Descriptions.Item label={t("codexHub.requirement.images.label")}>
                {review.images.length ? (
                  review.images.map((s) => (
                    <Tag key={s.ref}>
                      {s.ref} · {s.name}
                    </Tag>
                  ))
                ) : (
                  <Text type="secondary">
                    {t("codexHub.requirement.attachments.none")}
                  </Text>
                )}
              </Descriptions.Item>
              {SLOTS.map(({ slot }) => (
                <Descriptions.Item key={slot} label={slotLabel(slot)}>
                  {review.files[slot].length ? (
                    review.files[slot].map((name, i) => (
                      <Tag key={i}>{name}</Tag>
                    ))
                  ) : (
                    <Text type="secondary">
                      {t("codexHub.requirement.attachments.none")}
                    </Text>
                  )}
                </Descriptions.Item>
              ))}
              <Descriptions.Item
                label={t("codexHub.requirement.source")}
                span="filled"
              >
                {sourceLink}
              </Descriptions.Item>
            </Descriptions>
          </Space>
        )}
        <Drawer
          open={exampleOpen && open && !requirement}
          width={560}
          title={t("codexHub.requirement.exampleTitle")}
          onClose={() => setExampleOpen(false)}
          destroyOnHidden
        >
          <Space direction="vertical" size={16} style={{ width: "100%" }}>
            <Text type="secondary">
              {t("codexHub.requirement.exampleSource")}
            </Text>
            <Alert
              type="success"
              showIcon
              message={t("codexHub.requirement.exampleQualified")}
              description={t("codexHub.requirement.exampleQualifiedHint")}
            />
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item
                label={t("codexHub.requirement.fields.hospital_project_id")}
              >
                <Text strong>J210</Text>
                <br />
                <Text type="secondary">
                  {t("codexHub.requirement.exampleHospital")}
                </Text>
              </Descriptions.Item>
              <Descriptions.Item label={t("codexHub.requirement.fields.title")}>
                <Paragraph className={styles.requirementExampleText}>
                  {t("codexHub.requirement.exampleTitleText")}
                </Paragraph>
              </Descriptions.Item>
              <Descriptions.Item
                label={t("codexHub.requirement.fields.description")}
              >
                <Paragraph className={styles.requirementExampleText}>
                  {t("codexHub.requirement.exampleDescription")}
                </Paragraph>
              </Descriptions.Item>
              <Descriptions.Item
                label={t("codexHub.requirement.fields.acceptance_criteria")}
              >
                <Paragraph className={styles.requirementExampleText}>
                  {t("codexHub.requirement.exampleAcceptance")}
                </Paragraph>
              </Descriptions.Item>
            </Descriptions>
            <div>
              <Text strong>{t("codexHub.requirement.exampleScoreTitle")}</Text>
              <div className={styles.requirementExampleScore}>
                {[
                  ["context", 10],
                  ["scope", 15],
                  ["rules", 20],
                  ["acceptance", 15],
                  ["impact", 10],
                  ["reportTemplate", 10],
                ].map(([key, score]) => (
                  <Tag key={key} color="green">
                    {t(`codexHub.requirement.exampleScores.${key}`)} {score}/
                    {score}
                  </Tag>
                ))}
              </div>
              <Text type="secondary">
                {t("codexHub.requirement.exampleScoreHint")}
              </Text>
            </div>
            <div>
              <Text strong>
                {t("codexHub.requirement.exampleAttachmentsTitle")}
              </Text>
              <Paragraph className={styles.requirementExampleText}>
                {t("codexHub.requirement.exampleAttachments")}
              </Paragraph>
              {exampleOpen && <QualifiedExampleMaterials />}
            </div>
            <Text type="secondary">
              {t("codexHub.requirement.exampleCopyHint")}
            </Text>
          </Space>
        </Drawer>
      </div>
    </Modal>
  );
}
