import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Button,
  Descriptions,
  Form,
  Input,
  Modal,
  Radio,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
  Upload,
} from "antd";
import { Upload as UploadIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  codexHubApi,
  type CodexAttachmentSlot,
  type CodexDraftCandidate,
  type CodexRequirement,
  type CodexRequirementDraft,
  type CodexRequirementField,
  type CodexRequirementFile,
  type CodexRequirementText,
} from "../../api/modules/codexHub";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "@/utils/antdMessage";
import { dataUrlBase64, readAsDataUrl } from "./chatUtils";

const { Paragraph, Text, Link } = Typography;

const FIELDS: CodexRequirementField[] = [
  "hospital_project_id",
  "title",
  "description",
  "acceptance_criteria",
];

const MB = 1024 * 1024;
/** Platform limits per attachment slot. */
const SLOTS: { slot: CodexAttachmentSlot; max: number; bytes: number }[] = [
  { slot: "document", max: 1, bytes: 20 * MB },
  { slot: "reportTemplates", max: 30, bytes: 20 * MB },
  { slot: "positiveExamples", max: 30, bytes: 50 * MB },
];

const EMPTY_DRAFT: CodexRequirementDraft = {
  hospital_project_id: [],
  title: [],
  description: [],
  acceptance_criteria: [],
  files: [],
  ai: "unavailable",
};

/** A file uploaded from this browser. */
interface UploadedFile {
  uid: string;
  name: string;
  content: string;
}

type SlotMap<T> = Record<CodexAttachmentSlot, T>;
const emptySlots = <T,>(make: () => T): SlotMap<T> => ({
  document: make(),
  reportTemplates: make(),
  positiveExamples: make(),
});

interface Review extends CodexRequirementText {
  files: SlotMap<string[]>;
}

interface Props {
  open: boolean;
  teamId?: string;
  nodeId: string;
  threadId: string;
  /** Title fallback when the conversation yields none (the thread name). */
  defaultTitle: string;
  onClose: () => void;
  onSubmitted: (req: CodexRequirement) => void;
}

/** Dashboard link that opens this conversation (the requirement's 需求原文). */
export function conversationUrl(
  teamId: string | undefined,
  nodeId: string,
  threadId: string,
): string {
  const q = new URLSearchParams();
  if (teamId) q.set("team", teamId);
  q.set("node", nodeId);
  q.set("thread", threadId);
  return `${window.location.origin}/workbench/codex?${q.toString()}`;
}

/**
 * Submit a thread's requirement to the requirement platform. Titles and
 * descriptions are AI summaries of the conversation (plus text found in it)
 * to pick from or overwrite; attachments are files the conversation names or
 * uploads. The user reviews everything on a confirm step, then submits.
 */
export default function RequirementSubmitModal({
  open,
  teamId,
  nodeId,
  threadId,
  defaultTitle,
  onClose,
  onSubmitted,
}: Props) {
  const { t } = useTranslation();
  const [form] = Form.useForm<CodexRequirementText>();
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState<CodexRequirementDraft>(EMPTY_DRAFT);
  const [draftError, setDraftError] = useState<unknown>(null);
  const fallbackTitle = useRef(defaultTitle);
  fallbackTitle.current = defaultTitle;
  const [picked, setPicked] = useState<Partial<Record<string, number>>>({});
  const [paths, setPaths] = useState<SlotMap<string[]>>(() =>
    emptySlots(() => []),
  );
  const [uploads, setUploads] = useState<SlotMap<UploadedFile[]>>(() =>
    emptySlots(() => []),
  );
  const [review, setReview] = useState<Review | null>(null);
  const [saving, setSaving] = useState(false);
  const sourceUrl = conversationUrl(teamId, nodeId, threadId);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setReview(null);
    setPicked({});
    setPaths(emptySlots(() => []));
    setUploads(emptySlots(() => []));
    setDraftError(null);
    setDraft(EMPTY_DRAFT);
    form.resetFields();
    setLoading(true);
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
        form.setFieldsValue(values);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setDraftError(err ?? new Error("draft failed"));
        form.setFieldsValue({ title: fallbackTitle.current.slice(0, 200) });
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // Load once per opening; a renamed thread must not wipe what the user typed.
  }, [open, nodeId, threadId, form]);

  const fileName = useMemo(() => {
    const names = new Map(draft.files.map((f) => [f.path, f.name]));
    return (path: string) => names.get(path) ?? path.split("/").pop() ?? path;
  }, [draft.files]);

  const pick = (field: CodexRequirementField, index: number) => {
    setPicked((prev) => ({ ...prev, [field]: index }));
    form.setFieldValue(field, draft[field][index].value);
    void form.validateFields([field]).catch(() => undefined);
  };

  const count = (slot: CodexAttachmentSlot) =>
    paths[slot].length + uploads[slot].length;

  const choosePaths = (slot: CodexAttachmentSlot, next: string[]) => {
    const { max } = SLOTS.find((s) => s.slot === slot)!;
    if (max === 1) {
      // The single document: a picked file replaces an upload.
      setPaths((p) => ({ ...p, [slot]: next.slice(-1) }));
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
    const files = emptySlots<string[]>(() => []);
    for (const { slot } of SLOTS) {
      files[slot] = [
        ...paths[slot].map(fileName),
        ...uploads[slot].map((u) => u.name),
      ];
    }
    setReview({
      hospital_project_id: values.hospital_project_id.trim(),
      title: values.title.trim(),
      description: values.description.trim(),
      acceptance_criteria: (values.acceptance_criteria ?? "").trim(),
      files,
    });
  };

  const attachments = (slot: CodexAttachmentSlot): CodexRequirementFile[] => [
    ...paths[slot].map((path) => ({ path })),
    ...uploads[slot].map((u) => ({ name: u.name, content: u.content })),
  ];

  const submit = async () => {
    if (!review) return;
    setSaving(true);
    try {
      const { files: _files, ...text } = review;
      const saved = await codexHubApi.submitRequirement(nodeId, threadId, {
        ...text,
        source_url: sourceUrl,
        document: attachments("document")[0] ?? null,
        report_templates: attachments("reportTemplates"),
        positive_examples: attachments("positiveExamples"),
      });
      onSubmitted(saved);
      message.success(
        t("codexHub.requirement.submitted", { number: saved.number }),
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

  const choices = (field: CodexRequirementField) => {
    const list: CodexDraftCandidate[] = draft[field];
    if (list.length < 2) return null;
    const short = field === "hospital_project_id";
    return (
      <div style={{ marginBottom: 8 }}>
        <Text type="warning">
          {t("codexHub.requirement.chooseCandidates", { count: list.length })}
        </Text>
        <Radio.Group
          style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}
          value={picked[field]}
          onChange={(e) => pick(field, e.target.value as number)}
          optionType={short ? "button" : "default"}
        >
          {list.map((c, i) => (
            <Radio
              key={i}
              value={i}
              style={short ? undefined : { width: "100%", alignItems: "start" }}
            >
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
                    ellipsis={{ rows: 3, expandable: true, symbol: "…" }}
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
    !loading && draftError == null && draft[field].length === 0
      ? t("codexHub.requirement.draftNone")
      : undefined;

  const attachmentField = (slot: CodexAttachmentSlot) => {
    const { max } = SLOTS.find((s) => s.slot === slot)!;
    // Files whose names suggest this slot come first.
    const files = [...draft.files].sort(
      (a, b) => Number(b.hint === slot) - Number(a.hint === slot),
    );
    return (
      <Form.Item
        key={slot}
        label={slotLabel(slot)}
        extra={t(`codexHub.requirement.attachments.${slot}Hint`)}
      >
        <Space.Compact style={{ width: "100%" }}>
          <Select
            mode="multiple"
            allowClear
            style={{ flex: 1, minWidth: 0 }}
            value={paths[slot]}
            onChange={(next: string[]) => choosePaths(slot, next)}
            placeholder={
              files.length
                ? t("codexHub.requirement.attachments.pick")
                : t("codexHub.requirement.attachments.noFiles")
            }
            disabled={!files.length}
            maxTagCount={max === 1 ? 1 : undefined}
            optionFilterProp="label"
            options={files.map((f) => ({
              value: f.path,
              label: f.name,
              title: f.path,
            }))}
            optionRender={(opt) => (
              <span title={String(opt.data.title)}>
                {opt.label}
                <Text
                  type="secondary"
                  style={{ marginInlineStart: 8, fontSize: 12 }}
                >
                  {String(opt.data.title)}
                </Text>
              </span>
            )}
          />
          <Upload
            multiple={max > 1}
            showUploadList={false}
            beforeUpload={(file) => {
              void addUpload(slot, file);
              return false;
            }}
          >
            <Button icon={<UploadIcon size={14} />}>
              {t("codexHub.requirement.attachments.upload")}
            </Button>
          </Upload>
        </Space.Compact>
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

  const sourceLink = (
    <Link href={sourceUrl} target="_blank" rel="noreferrer">
      {t("codexHub.requirement.sourceLink")}
    </Link>
  );

  return (
    <Modal
      open={open}
      width={760}
      title={t("codexHub.requirement.submitTitle")}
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
              {t("codexHub.requirement.confirmSubmit")}
            </Button>
          </Space>
        ) : (
          <Space>
            <Button onClick={onClose}>{t("common.cancel")}</Button>
            <Button
              type="primary"
              disabled={loading}
              onClick={() => void toReview()}
            >
              {t("codexHub.requirement.next")}
            </Button>
          </Space>
        )
      }
    >
      <Spin spinning={loading} tip={t("codexHub.requirement.extracting")}>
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
        {draftError == null && !loading && !review && draft.ai !== "ok" && (
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 12 }}
            message={t(
              draft.ai === "failed"
                ? "codexHub.requirement.aiFailed"
                : "codexHub.requirement.aiUnavailable",
            )}
          />
        )}
        <Form
          form={form}
          layout="vertical"
          style={review ? { display: "none" } : undefined}
        >
          <Form.Item label={label("hospital_project_id")} required>
            {choices("hospital_project_id")}
            <Form.Item noStyle name="hospital_project_id" rules={required}>
              <Input
                maxLength={64}
                placeholder={t("codexHub.requirement.projectIdPlaceholder")}
              />
            </Form.Item>
            {extra("hospital_project_id") && (
              <Text type="secondary">{extra("hospital_project_id")}</Text>
            )}
          </Form.Item>
          <Form.Item label={label("title")} required>
            {choices("title")}
            <Form.Item noStyle name="title" rules={required}>
              <Input maxLength={200} />
            </Form.Item>
          </Form.Item>
          <Form.Item label={label("description")} required>
            {choices("description")}
            <Form.Item noStyle name="description" rules={required}>
              <Input.TextArea
                rows={6}
                maxLength={10000}
                placeholder={t("codexHub.requirement.descriptionPlaceholder")}
              />
            </Form.Item>
            {extra("description") && (
              <Text type="secondary">{extra("description")}</Text>
            )}
          </Form.Item>
          <Form.Item label={label("acceptance_criteria")}>
            {choices("acceptance_criteria")}
            <Form.Item noStyle name="acceptance_criteria">
              <Input.TextArea
                rows={4}
                maxLength={5000}
                placeholder={t("codexHub.requirement.criteriaPlaceholder")}
              />
            </Form.Item>
            {extra("acceptance_criteria") && (
              <Text type="secondary">{extra("acceptance_criteria")}</Text>
            )}
          </Form.Item>
          {SLOTS.map(({ slot }) => attachmentField(slot))}
          <Form.Item
            label={t("codexHub.requirement.source")}
            extra={t("codexHub.requirement.sourceHint")}
          >
            {sourceLink}
          </Form.Item>
        </Form>
        {review && (
          <Space direction="vertical" size={12} style={{ width: "100%" }}>
            <Alert
              type="info"
              showIcon
              message={t("codexHub.requirement.confirmHint")}
            />
            <Descriptions column={1} size="small" bordered>
              {FIELDS.map((field) => (
                <Descriptions.Item key={field} label={label(field)}>
                  {review[field] ? (
                    <Paragraph style={{ whiteSpace: "pre-wrap", margin: 0 }}>
                      {review[field]}
                    </Paragraph>
                  ) : (
                    <Text type="secondary">
                      {t("codexHub.requirement.emptyValue")}
                    </Text>
                  )}
                </Descriptions.Item>
              ))}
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
              <Descriptions.Item label={t("codexHub.requirement.source")}>
                {sourceLink}
              </Descriptions.Item>
            </Descriptions>
          </Space>
        )}
      </Spin>
    </Modal>
  );
}
