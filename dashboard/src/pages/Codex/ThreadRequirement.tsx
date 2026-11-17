import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Form,
  Input,
  Modal,
  Popconfirm,
  Progress,
  Space,
  Steps,
  Tag,
  Timeline,
  Tooltip,
  Typography,
} from "antd";
import { ClipboardList, FilePlus2, FilePen, Undo2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  codexHubApi,
  type CodexRequirement,
  type CodexRequirementBody,
  type CodexRequirementStatus,
} from "../../api/modules/codexHub";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { apiErrorMessage } from "../../utils/apiError";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { message } from "@/utils/antdMessage";
import { REQUIREMENT_STATUS_COLOR } from "./requirementStatus";
import RequirementSubmitModal from "./RequirementSubmitModal";

const { Paragraph, Text } = Typography;

/** Normal lifecycle; `rejected` ends it early. */
const FLOW: CodexRequirementStatus[] = [
  "submitted",
  "accepted",
  "developing",
  "testing",
  "done",
];

interface Props {
  /** Team of the machine; lets the requirement link back to this conversation. */
  teamId?: string;
  nodeId: string;
  threadId: string;
  canOperate: boolean;
  /** Title fallback for a new requirement (the thread name). */
  defaultTitle: string;
  /** Called after a submit / update so the session list can refresh. */
  onChange?: (req: CodexRequirement) => void;
  /** Called after the requirement is withdrawn. */
  onWithdraw?: () => void;
  /** Reads a machine file for requirement attachments (see the submit modal). */
  readFile?: (path: string) => Promise<string>;
}

/**
 * The thread's requirement ticket number (opens progress / result, where
 * operators can update or withdraw it) and, for operators, a Submit button.
 * Sits after the composer's model picker.
 */
export default function ThreadRequirement({
  teamId,
  nodeId,
  threadId,
  canOperate,
  defaultTitle,
  onChange,
  onWithdraw,
  readFile,
}: Props) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const [req, setReq] = useState<CodexRequirement | null>(null);
  const [mode, setMode] = useState<"submit" | "update" | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [form] = Form.useForm<CodexRequirementBody>();

  useEffect(() => {
    let alive = true;
    setReq(null);
    codexHubApi
      .getRequirement(nodeId, threadId)
      .then((r) => alive && setReq(r ?? null))
      .catch(() => alive && setReq(null));
    return () => {
      alive = false;
    };
  }, [nodeId, threadId]);

  const open = (next: "submit" | "update") => {
    if (next === "update" && req) {
      form.setFieldsValue({ title: req.title, content: req.content });
    }
    setMode(next);
  };

  const saved = (next: CodexRequirement) => {
    setReq(next);
    onChange?.(next);
    setMode(null);
  };

  const save = async () => {
    const body = await form.validateFields();
    setSaving(true);
    try {
      saved(await codexHubApi.updateRequirement(nodeId, threadId, body));
      message.success(t("codexHub.requirement.updated"));
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
    } finally {
      setSaving(false);
    }
  };

  const withdraw = async () => {
    setWithdrawing(true);
    try {
      await codexHubApi.withdrawRequirement(nodeId, threadId);
      setDetailOpen(false);
      setReq(null);
      onWithdraw?.();
      message.success(t("codexHub.requirement.withdrawn"));
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
    } finally {
      setWithdrawing(false);
    }
  };

  const statusLabel = (s: CodexRequirementStatus) =>
    t(`codexHub.requirement.statuses.${s}`);
  const stepIndex = req ? FLOW.indexOf(req.status) : -1;

  return (
    <Space size={4} wrap={false}>
      {req && (
        <Tooltip title={t("codexHub.requirement.viewProgress")}>
          <Tag
            color={REQUIREMENT_STATUS_COLOR[req.status]}
            icon={<ClipboardList size={12} />}
            style={{ cursor: "pointer", marginInlineEnd: 0 }}
            onClick={() => setDetailOpen(true)}
            role="button"
          >
            {req.number} · {statusLabel(req.status)}
          </Tag>
        </Tooltip>
      )}
      {canOperate && (
        <Button
          size="small"
          type="text"
          icon={<FilePlus2 size={14} />}
          disabled={!!req}
          onClick={() => open("submit")}
        >
          {t("codexHub.requirement.submit")}
        </Button>
      )}

      <RequirementSubmitModal
        open={mode === "submit"}
        teamId={teamId}
        nodeId={nodeId}
        threadId={threadId}
        defaultTitle={defaultTitle}
        onClose={() => setMode(null)}
        onSubmitted={saved}
        readFile={readFile}
      />

      <Modal
        open={mode === "update"}
        title={t("codexHub.requirement.updateTitle", { number: req?.number })}
        okText={t("codexHub.requirement.update")}
        confirmLoading={saving}
        onOk={() => void save()}
        onCancel={() => setMode(null)}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item
            name="title"
            label={t("codexHub.requirement.fieldTitle")}
            rules={[
              {
                required: true,
                whitespace: true,
                message: t("codexHub.requirement.required"),
              },
            ]}
          >
            <Input maxLength={200} />
          </Form.Item>
          <Form.Item
            name="content"
            label={t("codexHub.requirement.fieldContent")}
            rules={[
              {
                required: true,
                whitespace: true,
                message: t("codexHub.requirement.required"),
              },
            ]}
          >
            <Input.TextArea
              rows={6}
              maxLength={10000}
              placeholder={t("codexHub.requirement.contentPlaceholder")}
            />
          </Form.Item>
        </Form>
      </Modal>

      <Drawer
        open={detailOpen && !!req}
        onClose={() => setDetailOpen(false)}
        width={520}
        title={
          req
            ? t("codexHub.requirement.detailTitle", { number: req.number })
            : ""
        }
        extra={
          canOperate && req ? (
            <Space size={8}>
              <Button
                size="small"
                icon={<FilePen size={14} />}
                onClick={() => open("update")}
              >
                {t("codexHub.requirement.update")}
              </Button>
              <Popconfirm
                title={t("codexHub.requirement.withdrawConfirm", {
                  number: req.number,
                })}
                description={t("codexHub.requirement.withdrawHint")}
                okText={t("codexHub.requirement.withdraw")}
                okButtonProps={{ danger: true, loading: withdrawing }}
                onConfirm={withdraw}
              >
                <Button size="small" danger icon={<Undo2 size={14} />}>
                  {t("codexHub.requirement.withdraw")}
                </Button>
              </Popconfirm>
            </Space>
          ) : null
        }
      >
        {req && (
          <Space direction="vertical" size={16} style={{ width: "100%" }}>
            <Alert
              type="info"
              showIcon
              message={t("codexHub.requirement.platformPending")}
            />
            <Text strong>{req.title}</Text>
            <Steps
              size="small"
              direction="vertical"
              current={req.status === "rejected" ? 0 : stepIndex}
              status={
                req.status === "rejected"
                  ? "error"
                  : req.status === "done"
                  ? "finish"
                  : "process"
              }
              items={(req.status === "rejected"
                ? (["submitted", "rejected"] as CodexRequirementStatus[])
                : FLOW
              ).map((s) => ({ title: statusLabel(s) }))}
            />
            <div>
              <Text type="secondary">{t("codexHub.requirement.progress")}</Text>
              <Progress
                percent={req.progress}
                status={req.status === "rejected" ? "exception" : undefined}
              />
            </div>
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label={t("codexHub.requirement.status")}>
                <Tag color={REQUIREMENT_STATUS_COLOR[req.status]}>
                  {statusLabel(req.status)}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label={t("codexHub.requirement.result")}>
                {req.result ? (
                  <Paragraph style={{ whiteSpace: "pre-wrap", margin: 0 }}>
                    {req.result}
                  </Paragraph>
                ) : (
                  <Text type="secondary">
                    {t("codexHub.requirement.noResult")}
                  </Text>
                )}
              </Descriptions.Item>
              <Descriptions.Item label={t("codexHub.requirement.content")}>
                <Paragraph style={{ whiteSpace: "pre-wrap", margin: 0 }}>
                  {req.content}
                </Paragraph>
              </Descriptions.Item>
              <Descriptions.Item label={t("codexHub.requirement.createdBy")}>
                {req.created_by ?? "—"}
              </Descriptions.Item>
              <Descriptions.Item label={t("codexHub.requirement.updatedAt")}>
                {formatServerDateTime(req.updated_at, timeZone)}
              </Descriptions.Item>
            </Descriptions>
            <div>
              <Text type="secondary">{t("codexHub.requirement.history")}</Text>
              <Timeline
                style={{ marginTop: 12 }}
                items={[...req.events].reverse().map((e) => ({
                  children: (
                    <span>
                      {t(`codexHub.requirement.events.${e.kind}`, {
                        defaultValue: e.kind,
                      })}
                      {e.by ? ` · ${e.by}` : ""}
                      {e.hospital_project_id
                        ? ` · ${e.hospital_project_id}`
                        : ""}
                      {e.score != null
                        ? ` · ${t("codexHub.requirement.score", {
                            score: e.score,
                          })}`
                        : ""}
                      {e.attachments?.length
                        ? ` · ${t("codexHub.requirement.attachments.count", {
                            count: e.attachments.length,
                          })}`
                        : ""}
                      <Text type="secondary">
                        {" "}
                        · {formatServerDateTime(e.at, timeZone)}
                      </Text>
                    </span>
                  ),
                }))}
              />
            </div>
          </Space>
        )}
      </Drawer>
    </Space>
  );
}
