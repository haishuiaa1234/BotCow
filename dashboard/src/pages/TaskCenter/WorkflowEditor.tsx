import { useState } from "react";
import { Alert, Button, Card, Form, Input, Modal, Select, Space } from "antd";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  taskCenterApi,
  type Workflow,
  type Target,
} from "../../api/modules/taskCenter";
import { apiErrorMessage } from "../../utils/apiError";

interface Fields {
  name: string;
  steps: { name: string; executor?: string; template: string }[];
}
const blank = { name: "", template: "{{previous}}" };
const keyOf = (target: Pick<Target, "kind" | "target_id">) =>
  target.kind + ":" + target.target_id;

export default function WorkflowEditor({
  workflow,
  targets,
  close,
  saved,
}: {
  workflow?: Workflow;
  targets: Target[];
  close: () => void;
  saved: () => void;
}) {
  const { t } = useTranslation();
  const [form] = Form.useForm<Fields>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const required = [
    { required: true, whitespace: true, message: t("taskCenter.required") },
  ];
  const options = (["agent", "codex", "tool"] as const)
    .map((kind) => ({
      label: t("taskCenter.kind." + kind),
      options: targets
        .filter((target) => target.kind === kind)
        .map((target) => ({ value: keyOf(target), label: target.name })),
    }))
    .filter((group) => group.options.length);
  async function save(values: Fields) {
    setBusy(true);
    setError("");
    try {
      const steps = values.steps.map((step) => {
        const target = targets.find((item) => keyOf(item) === step.executor);
        if (!target) throw new Error(t("taskCenter.targetMissing"));
        return {
          name: step.name,
          kind: target.kind,
          target_id: target.target_id,
          template: step.template ?? "",
        };
      });
      await taskCenterApi.save(
        { name: values.name, steps },
        workflow?.workflow_id,
      );
      saved();
    } catch (e) {
      setError(apiErrorMessage(e, t("taskCenter.failedRequest"), t));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      title={t(workflow ? "taskCenter.edit" : "taskCenter.create")}
      width={680}
      onCancel={close}
      onOk={() => form.submit()}
      confirmLoading={busy}
      okButtonProps={{ disabled: !targets.length }}
      okText={t("taskCenter.save")}
    >
      {error && <Alert type="error" showIcon message={error} />}
      {!targets.length && (
        <Alert type="info" showIcon message={t("taskCenter.noTargets")} />
      )}
      <Form
        form={form}
        layout="vertical"
        onFinish={save}
        initialValues={{
          name: workflow?.name ?? "",
          steps: workflow?.steps.map((s) => ({ ...s, executor: keyOf(s) })) ?? [
            blank,
          ],
        }}
      >
        <Form.Item
          name="name"
          label={t("taskCenter.workflowName")}
          rules={required}
        >
          <Input maxLength={160} />
        </Form.Item>
        <Form.List name="steps">
          {(fields, { add, remove, move }) => (
            <Space direction="vertical" style={{ width: "100%" }}>
              {fields.map(({ key, name }, i) => (
                <Card
                  key={key}
                  size="small"
                  title={t("taskCenter.step", { number: i + 1 })}
                  extra={
                    <Space.Compact>
                      <Button
                        aria-label={t("taskCenter.up")}
                        disabled={!i}
                        onClick={() => move(i, i - 1)}
                        icon={<ArrowUp size={14} />}
                      />
                      <Button
                        aria-label={t("taskCenter.down")}
                        disabled={i === fields.length - 1}
                        onClick={() => move(i, i + 1)}
                        icon={<ArrowDown size={14} />}
                      />
                      <Button
                        aria-label={t("taskCenter.remove")}
                        disabled={fields.length === 1}
                        onClick={() => remove(i)}
                        icon={<Trash2 size={14} />}
                      />
                    </Space.Compact>
                  }
                >
                  <Form.Item
                    name={[name, "name"]}
                    label={t("taskCenter.stepName")}
                    rules={required}
                  >
                    <Input maxLength={160} />
                  </Form.Item>
                  <Form.Item
                    name={[name, "executor"]}
                    label={t("taskCenter.executor")}
                    rules={required}
                  >
                    <Select
                      showSearch
                      optionFilterProp="label"
                      options={options}
                    />
                  </Form.Item>
                  <Form.Item
                    name={[name, "template"]}
                    label={t("taskCenter.template")}
                    extra={t("taskCenter.templateHelp", {
                      input: "{{input}}",
                      previous: "{{previous}}",
                    })}
                  >
                    <Input.TextArea rows={2} maxLength={16000} />
                  </Form.Item>
                </Card>
              ))}
              <Button
                icon={<Plus size={14} />}
                disabled={fields.length >= 32}
                onClick={() => add({ ...blank })}
              >
                {t("taskCenter.add")}
              </Button>
            </Space>
          )}
        </Form.List>
      </Form>
    </Modal>
  );
}
