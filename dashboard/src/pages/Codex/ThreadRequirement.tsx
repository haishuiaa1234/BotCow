import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Form,
  Input,
  Modal,
  Progress,
  Space,
  Steps,
  Tag,
  Timeline,
  Tooltip,
  Typography,
} from "antd";
import { ClipboardList, FilePlus2, FilePen } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  codexHubApi,
  type CodexRequirement,
  type CodexRequirementBody,
  type CodexRequirementStatus,
} from "../../api/modules/codexHub";
import { useImEnabled } from "../../context/imStore";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { apiErrorMessage } from "../../utils/apiError";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { message } from "@/utils/antdMessage";
import RequirementGroupButton from "./RequirementGroupButton";
import { REQUIREMENT_STATUS_COLOR } from "./requirementStatus";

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
  nodeId: string;
  threadId: string;
  canOperate: boolean;
  /** Prefills the title of a new requirement (the thread name). */
  defaultTitle: string;
  /** Called after a submit / update so the session list can refresh. */
  onChange?: (req: CodexRequirement) => void;
}

/**
 * The thread's requirement ticket number (opens progress / result) and, for
 * operators, Submit / Update buttons. Sits after the composer's model picker.
 */
export default function ThreadRequirement({
  nodeId,
  threadId,
  canOperate,
  defaultTitle,
  onChange,
}: Props) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const [req, setReq] = useState<CodexRequirement | null>(null);
  const [mode, setMode] = useState<"submit" | "update" | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const imEnabled = useImEnabled();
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
    form.setFieldsValue(
      next === "update" && req
        ? { title: req.title, content: req.content }
        : { title: defaultTitle.slice(0, 200), content: "" },
    );
    setMode(next);
  };

  const save = async () => {
    const body = await form.validateFields();
    setSaving(true);
    try {
      const saved =
        mode === "update"
          ? await codexHubApi.updateRequirement(nodeId, threadId, body)
          : await codexHubApi.submitRequirement(nodeId, threadId, body);
      setReq(saved);
      onChange?.(saved);
      setMode(null);
      message.success(
        mode === "update"
          ? t("codexHub.requirement.updated")
          : t("codexHub.requirement.submitted", { number: saved.number }),
      );
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
    } finally {
      setSaving(false);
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
      {req && imEnabled && (
        <RequirementGroupButton
          nodeId={nodeId}
          threadId={threadId}
          label={`${req.number} ${req.title}`}
        />
      )}
      {canOperate && (
        <>
          <Button
            size="small"
            type="text"
            icon={<FilePlus2 size={14} />}
            disabled={!!req}
            onClick={() => open("submit")}
          >
            {t("codexHub.requirement.submit")}
          </Button>
          <Tooltip
            title={!req ? t("codexHub.requirement.needSubmit") : undefined}
          >
            <Button
              size="small"
              type="text"
              icon={<FilePen size={14} />}
              disabled={!req}
              onClick={() => open("update")}
            >
              {t("codexHub.requirement.update")}
            </Button>
          </Tooltip>
        </>
      )}

      <Modal
        open={mode !== null}
        title={
          mode === "update"
            ? t("codexHub.requirement.updateTitle", { number: req?.number })
            : t("codexHub.requirement.submitTitle")
        }
        okText={
          mode === "update"
            ? t("codexHub.requirement.update")
            : t("codexHub.requirement.submit")
        }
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
