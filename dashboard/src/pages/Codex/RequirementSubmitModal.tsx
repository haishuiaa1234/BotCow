import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Button,
  Descriptions,
  Form,
  Input,
  Modal,
  Radio,
  Space,
  Spin,
  Tag,
  Typography,
} from "antd";
import { useTranslation } from "react-i18next";
import {
  codexHubApi,
  type CodexDraftCandidate,
  type CodexRequirement,
  type CodexRequirementDraft,
  type CodexRequirementField,
  type CodexRequirementSubmitBody,
} from "../../api/modules/codexHub";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "@/utils/antdMessage";

const { Paragraph, Text } = Typography;

const FIELDS: CodexRequirementField[] = [
  "hospital_project_id",
  "title",
  "description",
  "acceptance_criteria",
];

const EMPTY_DRAFT: CodexRequirementDraft = {
  hospital_project_id: [],
  title: [],
  description: [],
  acceptance_criteria: [],
};

interface Props {
  open: boolean;
  nodeId: string;
  threadId: string;
  /** Title fallback when the conversation yields none (the thread name). */
  defaultTitle: string;
  onClose: () => void;
  onSubmitted: (req: CodexRequirement) => void;
}

/**
 * Submit a thread's requirement to the requirement platform: fields are read
 * from the conversation, the user picks among several matches, reviews the
 * result on a confirm step, then submits.
 */
export default function RequirementSubmitModal({
  open,
  nodeId,
  threadId,
  defaultTitle,
  onClose,
  onSubmitted,
}: Props) {
  const { t } = useTranslation();
  const [form] = Form.useForm<CodexRequirementSubmitBody>();
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState<CodexRequirementDraft>(EMPTY_DRAFT);
  const [draftError, setDraftError] = useState<unknown>(null);
  const fallbackTitle = useRef(defaultTitle);
  fallbackTitle.current = defaultTitle;
  const [picked, setPicked] = useState<Partial<Record<string, number>>>({});
  const [review, setReview] = useState<CodexRequirementSubmitBody | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setReview(null);
    setPicked({});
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
        const values: Partial<CodexRequirementSubmitBody> = {};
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

  const pick = (field: CodexRequirementField, index: number) => {
    setPicked((prev) => ({ ...prev, [field]: index }));
    form.setFieldValue(field, draft[field][index].value);
    void form.validateFields([field]).catch(() => undefined);
  };

  const toReview = async () => {
    // Invalid fields show their own errors.
    const values = await form.validateFields().catch(() => null);
    if (!values) return;
    setReview({
      hospital_project_id: values.hospital_project_id.trim(),
      title: values.title.trim(),
      description: values.description.trim(),
      acceptance_criteria: (values.acceptance_criteria ?? "").trim(),
    });
  };

  const submit = async () => {
    if (!review) return;
    setSaving(true);
    try {
      const saved = await codexHubApi.submitRequirement(
        nodeId,
        threadId,
        review,
      );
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
                  <Tag style={{ marginInlineEnd: 6 }}>
                    {t(`codexHub.requirement.sources.${c.source}`, {
                      defaultValue: c.source,
                    })}
                  </Tag>
                  <Paragraph
                    ellipsis={{ rows: 2 }}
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

  const required = [
    {
      required: true,
      whitespace: true,
      message: t("codexHub.requirement.required"),
    },
  ];

  return (
    <Modal
      open={open}
      width={720}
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
            </Descriptions>
          </Space>
        )}
      </Spin>
    </Modal>
  );
}
