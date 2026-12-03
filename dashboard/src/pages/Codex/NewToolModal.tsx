import { useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Descriptions,
  Input,
  Modal,
  Select,
  Space,
  Steps,
} from "antd";
import { useRequest } from "ahooks";
import { useTranslation } from "react-i18next";
import { joinRemotePath } from "../../api/modules/codexHub";
import {
  toolDevelopmentsApi,
  type CreatedToolDevelopment,
  type ToolCatalogRecord,
  type ToolDataSource,
  type ToolKind,
} from "../../api/modules/publishedTools";
import { apiErrorMessage } from "../../utils/apiError";

const sources: ToolDataSource[] = [
  "person",
  "variants",
  "quality",
  "order",
  "batch",
];
const toolKinds: ToolKind[] = ["report", "lab"];
const searchFields = ["order", "name", "product", "project"] as const;
const steps = ["setup", "limsQueries", "template", "sample", "review"] as const;

export default function NewToolModal({
  nodeId,
  defaultDirectory,
  onClose,
  onCreated,
}: {
  nodeId: string;
  defaultDirectory: string;
  onClose: () => void;
  onCreated: (tool: CreatedToolDevelopment) => void;
}) {
  const { t } = useTranslation();
  const {
    data: catalog,
    error: catalogError,
    refresh,
    loading,
  } = useRequest(toolDevelopmentsApi.catalog);
  const [step, setStep] = useState(0);
  const [directory, setDirectory] = useState(defaultDirectory);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ToolKind>("report");
  const [dataSources, setDataSources] = useState<ToolDataSource[]>([]);
  const [template, setTemplate] = useState<string>();
  const [sample, setSample] = useState<string>();
  const [field, setField] = useState<(typeof searchFields)[number]>("order");
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const final = step === steps.length - 1;
  const validName =
    !!name.trim() && !/[<>:"/\\|?*]/.test(name) && !/^\.+$/.test(name.trim());
  const ready = [
    !!directory.trim() && validName,
    !!dataSources.length,
    !!template,
    !!sample,
    !!template && !!sample,
  ][step];

  function changeStep(value: number) {
    setStep(value);
    setQuery("");
    setField("order");
    setError("");
  }

  async function advance() {
    if (!ready || saving) return;
    if (!final) {
      changeStep(step + 1);
      return;
    }
    if (!template || !sample) return;
    setSaving(true);
    setError("");
    try {
      onCreated(
        await toolDevelopmentsApi.create({
          node_id: nodeId,
          directory: directory.trim(),
          name: name.trim(),
          kind,
          data_sources: dataSources,
          template_id: template,
          sample_id: sample,
        }),
      );
    } catch (cause) {
      setError(apiErrorMessage(cause, t("toolDevelopment.failed"), t));
    } finally {
      setSaving(false);
    }
  }

  const label = (record: ToolCatalogRecord, key: "template" | "sample") =>
    t("toolDevelopment.presets." + key + "." + record.id);
  const catalogValue = (value: string) =>
    t("toolDevelopment.catalogValues." + value, { defaultValue: value });
  const options = (rows: ToolCatalogRecord[], key: "template" | "sample") =>
    rows.map((record) => ({
      value: record.id,
      label: [
        label(record, key),
        ...searchFields.map((value) => catalogValue(record[value])),
      ].join(" · "),
      matches: record[field] + " " + catalogValue(record[field]),
    }));
  const reviewLabel = (key: string) => t("toolDevelopment.steps." + key);
  const pickTemplate = step === 2;
  const presetKind = pickTemplate ? "template" : "sample";

  return (
    <Modal
      open
      width={680}
      title={t("toolDevelopment.create")}
      okText={t(final ? "toolDevelopment.start" : "toolDevelopment.next")}
      okButtonProps={{ disabled: !ready || saving }}
      onOk={() => void advance()}
      onCancel={onClose}
      cancelButtonProps={{ disabled: saving }}
      closable={!saving}
      keyboard={!saving}
      maskClosable={false}
      confirmLoading={saving}
      footer={(_, { CancelBtn, OkBtn }) => (
        <>
          <CancelBtn />
          {step > 0 && (
            <Button disabled={saving} onClick={() => changeStep(step - 1)}>
              {t("toolDevelopment.previous")}
            </Button>
          )}
          <OkBtn />
        </>
      )}
    >
      <Space direction="vertical" style={{ width: "100%" }} size="middle">
        <Steps
          size="small"
          current={step}
          items={steps.map((key) => ({ title: reviewLabel(key) }))}
        />
        {step === 0 && (
          <>
            <label>
              {t("toolDevelopment.directory")}
              <Input
                value={directory}
                onChange={(event) => setDirectory(event.target.value)}
              />
            </label>
            <label>
              {t("toolCenter.name")}
              <Input
                maxLength={120}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <Select
              aria-label={t("toolDevelopment.kind")}
              value={kind}
              onChange={setKind}
              style={{ width: "100%" }}
              options={toolKinds.map((value) => ({
                value,
                label: t("toolDevelopment.kinds." + value),
              }))}
            />
          </>
        )}
        {step === 1 && (
          <>
            <Alert type="info" message={t("toolDevelopment.limsQueryHint")} />
            <div role="group" aria-label={reviewLabel("limsQueries")}>
              <Checkbox.Group
                value={dataSources}
                onChange={setDataSources}
                options={sources.map((value) => ({
                  value,
                  label: t("toolDevelopment.sources." + value),
                }))}
              />
            </div>
          </>
        )}
        {(step === 2 || step === 3) && (
          <>
            <Alert type="info" message={t("toolDevelopment.presetHint")} />
            {catalogError && (
              <Alert
                type="error"
                message={apiErrorMessage(
                  catalogError,
                  t("toolDevelopment.failed"),
                  t,
                )}
                action={
                  <Button size="small" onClick={refresh}>
                    {t("toolDevelopment.retry")}
                  </Button>
                }
              />
            )}
            <Select
              aria-label={t("toolDevelopment.searchField")}
              value={field}
              onChange={(value) => {
                setField(value);
                setQuery("");
              }}
              style={{ width: "100%" }}
              options={searchFields.map((value) => ({
                value,
                label: t("toolDevelopment.fields." + value),
              }))}
            />
            <Select
              aria-label={reviewLabel(presetKind)}
              placeholder={t("toolDevelopment.search")}
              showSearch
              searchValue={query}
              onSearch={setQuery}
              loading={loading}
              value={pickTemplate ? template : sample}
              onChange={(value) => {
                if (pickTemplate) setTemplate(value);
                else setSample(value);
                setQuery("");
              }}
              style={{ width: "100%" }}
              options={options(
                (pickTemplate ? catalog?.templates : catalog?.samples) ?? [],
                presetKind,
              )}
              filterOption={(input, option) =>
                !!option?.matches
                  .toLowerCase()
                  .includes(input.trim().toLowerCase())
              }
            />
          </>
        )}
        {final && (
          <Descriptions
            size="small"
            column={1}
            items={[
              { key: "name", label: t("toolCenter.name"), children: name },
              {
                key: "dir",
                label: t("toolDevelopment.projectPath"),
                children: joinRemotePath(directory.trim(), name.trim()),
              },
              {
                key: "kind",
                label: t("toolDevelopment.kind"),
                children: t("toolDevelopment.kinds." + kind),
              },
              {
                key: "data",
                label: reviewLabel("limsQueries"),
                children: dataSources
                  .map((value) => t("toolDevelopment.sources." + value))
                  .join(" · "),
              },
              {
                key: "template",
                label: reviewLabel("template"),
                children: t("toolDevelopment.presets.template." + template),
              },
              {
                key: "sample",
                label: reviewLabel("sample"),
                children: t("toolDevelopment.presets.sample." + sample),
              },
            ]}
          />
        )}
        {error && <Alert type="error" showIcon message={error} />}
      </Space>
    </Modal>
  );
}
