import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Table,
} from "antd";
import { useTranslation } from "react-i18next";
import {
  agentSharingApi,
  type ShareUserOption,
} from "../../api/modules/agentSharing";
import {
  listRegisteredMachines,
  registerMachine,
  removeMachine,
  type MachineRegistration,
  type RegisteredMachine,
} from "../../api/modules/publishedTools";
import PageShell from "../../layouts/PageShell";
import { apiErrorMessage } from "../../utils/apiError";

export default function ExecutorsPage() {
  const { t } = useTranslation();
  const [machines, setMachines] = useState<RegisteredMachine[]>();
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [owners, setOwners] = useState<ShareUserOption[]>();
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<string>();
  const [form] = Form.useForm<MachineRegistration>();

  useEffect(() => {
    let active = true;
    listRegisteredMachines()
      .then((rows) => {
        if (active) {
          setMachines(rows);
          setError("");
        }
      })
      .catch((cause) => {
        if (active) setError(apiErrorMessage(cause, t("toolCenter.failed"), t));
      });
    return () => {
      active = false;
    };
  }, [revision, t]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setOwners(undefined);
    agentSharingApi
      .options()
      .then(({ users }) => {
        if (active) setOwners(users);
      })
      .catch((cause) => {
        if (active)
          setFormError(apiErrorMessage(cause, t("toolCenter.failed"), t));
      });
    return () => {
      active = false;
    };
  }, [open, t]);

  async function save(values: MachineRegistration) {
    setSaving(true);
    setFormError("");
    try {
      await registerMachine(values);
      setOpen(false);
      form.resetFields();
      setRevision((value) => value + 1);
    } catch (cause) {
      setFormError(apiErrorMessage(cause, t("toolCenter.failed"), t));
    } finally {
      setSaving(false);
    }
  }

  async function remove(id: string) {
    setRemoving(id);
    try {
      await removeMachine(id);
      setRevision((value) => value + 1);
    } catch (cause) {
      setError(apiErrorMessage(cause, t("toolCenter.failed"), t));
    } finally {
      setRemoving(undefined);
    }
  }

  return (
    <PageShell
      title={t("nav.toolExecutors")}
      actions={
        <Button
          type="primary"
          onClick={() => {
            setFormError("");
            setOpen(true);
          }}
        >
          {t("toolCenter.registerMachine")}
        </Button>
      }
    >
      {error && <Alert type="error" showIcon message={error} />}
      <Table<RegisteredMachine>
        rowKey="target_id"
        dataSource={machines}
        loading={!machines && !error}
        locale={{ emptyText: t("toolCenter.noMachines") }}
        columns={[
          { title: t("toolCenter.machineName"), dataIndex: "name" },
          {
            title: t("toolCenter.machineOwner"),
            render: (_, machine) =>
              machine.owner_display_name
                ? `${machine.owner_display_name} (${machine.owner_username})`
                : machine.owner_username,
          },
          {
            title: t("common.actions"),
            render: (_, machine) => (
              <Popconfirm
                title={t("toolCenter.removeMachineConfirm")}
                onConfirm={() => remove(machine.target_id)}
              >
                <Button
                  type="link"
                  danger
                  loading={removing === machine.target_id}
                  disabled={!!removing}
                >
                  {t("toolCenter.removeMachine")}
                </Button>
              </Popconfirm>
            ),
          },
        ]}
      />
      <Modal
        open={open}
        title={t("toolCenter.registerMachine")}
        okText={t("common.save")}
        cancelText={t("common.cancel")}
        onOk={() => form.submit()}
        confirmLoading={saving}
        okButtonProps={{ disabled: !owners?.length }}
        onCancel={() => {
          if (!saving) {
            setOpen(false);
            form.resetFields();
          }
        }}
      >
        {formError && <Alert type="error" showIcon message={formError} />}
        <Form form={form} layout="vertical" onFinish={save}>
          <Form.Item
            name="name"
            label={t("toolCenter.machineName")}
            rules={[
              {
                required: true,
                whitespace: true,
                message: t("toolCenter.machineNameRequired"),
              },
            ]}
          >
            <Input maxLength={120} />
          </Form.Item>
          <Form.Item
            name="owner_user_id"
            label={t("toolCenter.machineOwner")}
            rules={[
              { required: true, message: t("toolCenter.machineOwnerRequired") },
            ]}
          >
            <Select
              showSearch
              optionFilterProp="label"
              loading={!owners && !formError}
              options={owners?.map((owner) => ({
                value: owner.id,
                label: owner.display_name
                  ? `${owner.display_name} (${owner.username})`
                  : owner.username,
              }))}
            />
          </Form.Item>
        </Form>
      </Modal>
    </PageShell>
  );
}
