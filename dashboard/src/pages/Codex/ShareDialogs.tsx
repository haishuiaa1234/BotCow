import { useEffect, useState } from "react";
import { Form, Input, Modal, Select, Typography } from "antd";
import { useTranslation } from "react-i18next";
import {
  codexHubApi,
  type CodexForkResult,
  type CodexNode,
  type CodexShare,
  type CodexTeam,
} from "../../api/modules/codexHub";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "@/utils/antdMessage";

const { Paragraph } = Typography;

/** Share (or re-snapshot) the open thread so others can read and fork it. */
export function ShareThreadModal({
  open,
  nodeId,
  threadId,
  defaultTitle,
  existing,
  onClose,
  onShared,
}: {
  open: boolean;
  nodeId: string;
  threadId: string | null;
  defaultTitle: string;
  /** This thread's current share, when it is already shared. */
  existing: CodexShare | null;
  onClose: () => void;
  onShared: (share: CodexShare) => void;
}) {
  const { t } = useTranslation();
  const [form] = Form.useForm<{ title: string; description?: string }>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    form.setFieldsValue({
      title: (existing?.title ?? defaultTitle).slice(0, 120),
      description: existing?.description ?? "",
    });
  }, [open, existing, defaultTitle, form]);

  const submit = async () => {
    if (!threadId) return;
    const values = await form.validateFields();
    setSaving(true);
    try {
      const share = await codexHubApi.shareThread({
        node_id: nodeId,
        thread_id: threadId,
        title: values.title.trim(),
        description: values.description?.trim() || null,
      });
      message.success(
        t(existing ? "codexHub.share.refreshed" : "codexHub.share.shared"),
      );
      onShared(share);
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={t(
        existing ? "codexHub.share.refreshTitle" : "codexHub.share.title",
      )}
      okText={t(existing ? "codexHub.share.refreshOk" : "codexHub.share.ok")}
      confirmLoading={saving}
      onCancel={onClose}
      onOk={() => void submit()}
      destroyOnHidden
    >
      <Paragraph type="secondary">{t("codexHub.share.hint")}</Paragraph>
      <Form form={form} layout="vertical">
        <Form.Item
          name="title"
          label={t("codexHub.share.name")}
          rules={[{ required: true, whitespace: true, max: 120 }]}
        >
          <Input />
        </Form.Item>
        <Form.Item name="description" label={t("codexHub.share.description")}>
          <Input.TextArea
            autoSize={{ minRows: 2, maxRows: 6 }}
            maxLength={2000}
            placeholder={t("codexHub.share.descriptionPlaceholder")}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}

/** Pick one of my machines (and a directory) to continue a shared session on. */
export function ForkShareModal({
  share,
  teams,
  onClose,
  onForked,
}: {
  share: CodexShare | null;
  teams: CodexTeam[];
  onClose: () => void;
  onForked: (result: CodexForkResult) => void;
}) {
  const { t } = useTranslation();
  const myId = useCurrentUser()?.id;
  const [form] = Form.useForm<{ node_id: string; cwd: string }>();
  const [nodes, setNodes] = useState<CodexNode[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!share || myId == null) return;
    let cancelled = false;
    setLoading(true);
    Promise.all(teams.map((x) => codexHubApi.listNodes(x.team_id)))
      .then((lists) => {
        if (cancelled) return;
        const mine = lists
          .flat()
          .filter((n) => n.owner_user_id === myId)
          .sort((a, b) => Number(b.online) - Number(a.online));
        setNodes(mine);
        const pick =
          mine.find((n) => n.online && n.node_id === share.node_id) ??
          mine.find((n) => n.online);
        form.setFieldsValue({
          node_id: pick?.node_id,
          cwd: pick?.node_id === share.node_id ? share.cwd ?? "" : "",
        });
      })
      .catch((err) =>
        message.error(apiErrorMessage(err, t("codexHub.failed"), t)),
      )
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [share, teams, myId, form, t]);

  const submit = async () => {
    if (!share) return;
    const values = await form.validateFields();
    setSaving(true);
    try {
      const result = await codexHubApi.forkShare(share.share_id, {
        node_id: values.node_id,
        cwd: values.cwd.trim(),
      });
      message.success(t("codexHub.share.forked"));
      onForked(result);
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={share !== null}
      title={t("codexHub.share.forkTitle", { title: share?.title ?? "" })}
      okText={t("codexHub.share.forkOk")}
      okButtonProps={{ disabled: !nodes.some((n) => n.online) }}
      confirmLoading={saving}
      onCancel={onClose}
      onOk={() => void submit()}
      destroyOnHidden
    >
      <Paragraph type="secondary">{t("codexHub.share.forkHint")}</Paragraph>
      <Form form={form} layout="vertical">
        <Form.Item
          name="node_id"
          label={t("codexHub.share.forkMachine")}
          rules={[{ required: true }]}
          extra={
            !loading && nodes.length === 0
              ? t("codexHub.share.forkNoMachine")
              : undefined
          }
        >
          <Select
            loading={loading}
            options={nodes.map((n) => ({
              value: n.node_id,
              disabled: !n.online,
              label: n.online
                ? n.name
                : `${n.name} · ${t("codexHub.share.offline")}`,
            }))}
            onChange={(value: string) =>
              form.setFieldValue(
                "cwd",
                value === share?.node_id ? share?.cwd ?? "" : "",
              )
            }
          />
        </Form.Item>
        <Form.Item
          name="cwd"
          label={t("codexHub.share.forkCwd")}
          extra={t("codexHub.share.forkCwdHint")}
          rules={[{ required: true, whitespace: true }]}
        >
          <Input placeholder={share?.cwd ?? ""} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
