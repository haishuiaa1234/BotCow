import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  Popconfirm,
  Select,
  Space,
  Spin,
  Switch,
  Typography,
} from "antd";
import { ArrowLeft, Play, Upload } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  agentSharingApi,
  type ShareUserOption,
} from "../../api/modules/agentSharing";
import {
  publishedToolsApi,
  type PublishedTool,
  type ToolRun,
  type ToolSettings,
} from "../../api/modules/publishedTools";
import PageShell from "../../layouts/PageShell";
import { apiErrorMessage } from "../../utils/apiError";
import { routerBasename } from "../../utils/publicUrl";
import PublishToolModal from "./PublishToolModal";
import { useRequest } from "ahooks";
import { ToolInfo, UninstallTool } from "./ToolInfo";
import ToolResultView from "./ToolResultView";

export default function ToolDetail({ toolId }: { toolId: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const {
    data: tool,
    error,
    mutate: setTool,
  } = useRequest(() => publishedToolsApi.get(toolId), {
    refreshDeps: [toolId],
    pollingInterval: 30000,
    pollingWhenHidden: false,
    refreshOnWindowFocus: true,
  });

  return (
    <PageShell
      title={tool?.name ?? t("nav.toolCenter")}
      subtitle={tool?.description}
      actions={
        <Link to="/tool-center">
          <Space>
            <ArrowLeft size={15} /> {t("nav.toolCenter")}
          </Space>
        </Link>
      }
    >
      {error ? (
        <Alert
          type="error"
          showIcon
          message={apiErrorMessage(error, t("toolCenter.failed"), t)}
        />
      ) : !tool ? (
        <Spin />
      ) : (
        <Space direction="vertical" size="large" style={{ width: "100%" }}>
          <Space wrap>
            <ToolInfo tool={tool} />
            <Typography.Text type="secondary">
              {t("toolCenter.version", { version: tool.version })}
            </Typography.Text>
            {tool.can_manage && (
              <UninstallTool
                tool={tool}
                onRemoved={() => navigate("/tool-center", { replace: true })}
              />
            )}
          </Space>
          <RunTool tool={tool} />
          {tool.can_manage && <ManageTool tool={tool} onChange={setTool} />}
        </Space>
      )}
    </PageShell>
  );
}

type InputKind = "file" | "text" | "json" | "none";

function RunTool({ tool }: { tool: PublishedTool }) {
  const { t } = useTranslation();
  const [inputKind, setInputKind] = useState<InputKind>("file");
  const [file, setFile] = useState<File>();
  const [text, setText] = useState("");
  const [run, setRun] = useState<ToolRun>();
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);

  async function submit() {
    setError("");
    setRun(undefined);
    if (inputKind === "json") {
      try {
        JSON.parse(text);
      } catch {
        setError(t("toolCenter.invalidJson"));
        return;
      }
    }
    const input =
      inputKind === "text" || inputKind === "json"
        ? new File([text], inputKind === "json" ? "input.json" : "input.txt")
        : inputKind === "file"
        ? file
        : undefined;
    setRunning(true);
    try {
      setRun(await publishedToolsApi.run(tool.tool_id, input));
    } catch (cause) {
      setError(apiErrorMessage(cause, t("toolCenter.failed"), t));
    } finally {
      setRunning(false);
    }
  }

  return (
    <Card title={t("toolCenter.run")} size="small">
      <Space direction="vertical" style={{ width: "100%" }}>
        <Select<InputKind>
          aria-label={t("toolCenter.inputKind")}
          value={inputKind}
          disabled={running || !tool.available}
          options={(["file", "text", "json", "none"] as const).map((kind) => ({
            value: kind,
            label: t(`toolCenter.inputKinds.${kind}`),
          }))}
          onChange={(kind) => {
            setInputKind(kind);
            setFile(undefined);
            setError("");
            setRun(undefined);
          }}
        />
        {(inputKind === "text" || inputKind === "json") && (
          <Input.TextArea
            aria-label={t(`toolCenter.inputKinds.${inputKind}`)}
            rows={4}
            value={text}
            disabled={running || !tool.available}
            onChange={(event) => {
              setText(event.target.value);
              setError("");
              setRun(undefined);
            }}
          />
        )}
        <Space wrap>
          {inputKind === "file" && (
            <label>
              {t("toolCenter.input")}{" "}
              <input
                type="file"
                disabled={running || !tool.available}
                onChange={(event) => {
                  setFile(event.target.files?.[0]);
                  setError("");
                  setRun(undefined);
                }}
              />
            </label>
          )}
          <Button
            type="primary"
            icon={<Play size={14} />}
            loading={running}
            disabled={(inputKind === "file" && !file) || !tool.available}
            onClick={() => void submit()}
          >
            {t("toolCenter.run")}
          </Button>
        </Space>
        {error && <Alert type="error" showIcon message={error} />}
        {run && (
          <>
            <Typography.Text type="secondary">
              {t("toolCenter.version", { version: run.version })}
            </Typography.Text>
            <ToolResultView result={run.result} />
          </>
        )}
      </Space>
    </Card>
  );
}

function ManageTool({
  tool,
  onChange,
}: {
  tool: PublishedTool;
  onChange: (tool: PublishedTool) => void;
}) {
  const { t } = useTranslation();
  const [options, setOptions] = useState<ShareUserOption[]>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [versioning, setVersioning] = useState(false);
  const [token, setToken] = useState("");
  const [updatingToken, setUpdatingToken] = useState(false);
  const [form] = Form.useForm<ToolSettings>();
  const link = `${window.location.origin}${
    routerBasename() ?? ""
  }/tool-center/${tool.tool_id}`;
  const endpoint = publishedToolsApi.externalUrl(tool.tool_id);

  useEffect(() => {
    let active = true;
    agentSharingApi
      .options()
      .then(({ users }) => {
        if (active) setOptions(users);
      })
      .catch((cause) => {
        if (active) setError(apiErrorMessage(cause, t("toolCenter.failed"), t));
      });
    return () => {
      active = false;
    };
  }, [t]);

  async function save(values: ToolSettings) {
    setSaving(true);
    setError("");
    try {
      onChange(await publishedToolsApi.update(tool.tool_id, values));
    } catch (cause) {
      setError(apiErrorMessage(cause, t("toolCenter.failed"), t));
    } finally {
      setSaving(false);
    }
  }

  async function changeToken(enable: boolean) {
    setUpdatingToken(true);
    setError("");
    try {
      if (enable)
        setToken((await publishedToolsApi.issueToken(tool.tool_id)).token);
      else {
        await publishedToolsApi.revokeToken(tool.tool_id);
        setToken("");
      }
      onChange({ ...tool, api_enabled: enable });
    } catch (cause) {
      setError(apiErrorMessage(cause, t("toolCenter.failed"), t));
    } finally {
      setUpdatingToken(false);
    }
  }

  return (
    <>
      {error && <Alert type="error" showIcon message={error} />}
      <Card
        title={t("toolCenter.manage")}
        size="small"
        extra={
          !tool.local_service && (
            <Button
              icon={<Upload size={14} />}
              onClick={() => setVersioning(true)}
            >
              {t("toolCenter.newVersion")}
            </Button>
          )
        }
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={tool}
          disabled={saving || updatingToken}
          onFinish={(values) => void save(values)}
        >
          <Form.Item
            name="name"
            label={t("toolCenter.name")}
            rules={[{ required: true, whitespace: true, max: 120 }]}
          >
            <Input maxLength={120} />
          </Form.Item>
          <Form.Item name="description" label={t("toolCenter.description")}>
            <Input.TextArea rows={2} maxLength={1000} />
          </Form.Item>
          <Form.Item
            name="enabled"
            label={t("toolCenter.enabled")}
            valuePropName="checked"
          >
            <Switch />
          </Form.Item>
          <Form.Item name="shared_user_ids" label={t("toolCenter.shareUsers")}>
            <Select
              mode="multiple"
              showSearch
              optionFilterProp="label"
              loading={!options && !error}
              disabled={!options}
              options={options
                ?.filter((user) => user.id !== tool.owner_user_id)
                .map((user) => ({
                  value: user.id,
                  label: user.display_name
                    ? `${user.display_name} (${user.username})`
                    : user.username,
                }))}
            />
          </Form.Item>
          <Space wrap>
            <Button htmlType="submit" type="primary" loading={saving}>
              {t("common.save")}
            </Button>
            <Typography.Text copyable={{ text: link }}>
              {t("toolCenter.shareLink")}
            </Typography.Text>
          </Space>
        </Form>
      </Card>
      <Card title={t("toolCenter.api")} size="small">
        <Space direction="vertical" style={{ width: "100%" }}>
          <Typography.Paragraph
            copyable={{ text: endpoint }}
            code
            style={{ overflowWrap: "anywhere", margin: 0 }}
          >
            POST {endpoint}
          </Typography.Paragraph>
          <Typography.Text type="secondary">
            {t("toolCenter.apiHint")}
          </Typography.Text>
          <Space wrap>
            {tool.api_enabled ? (
              <>
                <Popconfirm
                  title={t("toolCenter.rotateConfirm")}
                  onConfirm={() => changeToken(true)}
                >
                  <Button loading={updatingToken} disabled={saving}>
                    {t("toolCenter.rotate")}
                  </Button>
                </Popconfirm>
                <Popconfirm
                  title={t("toolCenter.revokeConfirm")}
                  onConfirm={() => changeToken(false)}
                >
                  <Button danger disabled={saving || updatingToken}>
                    {t("toolCenter.revoke")}
                  </Button>
                </Popconfirm>
              </>
            ) : (
              <Button
                onClick={() => void changeToken(true)}
                loading={updatingToken}
                disabled={saving}
              >
                {t("toolCenter.enableApi")}
              </Button>
            )}
          </Space>
          {token && (
            <Alert
              type="warning"
              showIcon
              message={t("toolCenter.tokenOnce")}
              description={
                <Typography.Text
                  copyable
                  code
                  style={{ overflowWrap: "anywhere" }}
                >
                  {token}
                </Typography.Text>
              }
            />
          )}
        </Space>
      </Card>
      {versioning && (
        <PublishToolModal
          tool={tool}
          onClose={() => setVersioning(false)}
          onSaved={(value) => {
            setVersioning(false);
            onChange(value);
          }}
        />
      )}
    </>
  );
}
