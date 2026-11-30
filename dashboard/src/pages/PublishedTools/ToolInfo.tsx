import {
  App,
  Button,
  Descriptions,
  Popconfirm,
  Space,
  Tag,
  Typography,
} from "antd";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  publishedToolsApi,
  type PublishedTool,
} from "../../api/modules/publishedTools";
import { apiErrorMessage } from "../../utils/apiError";

export function ToolInfo({ tool }: { tool: PublishedTool }) {
  const { t } = useTranslation();
  const status = !tool.enabled
    ? "disabled"
    : tool.available
    ? "online"
    : "offline";
  return (
    <Space direction="vertical" size={4}>
      <Space wrap>
        <Tag
          color={tool.available ? "green" : tool.enabled ? "orange" : undefined}
        >
          {t(`toolCenter.${status}`)}
        </Tag>
        <Typography.Text type="secondary">
          {t("toolCenter.owner", { name: tool.owner_name })}
        </Typography.Text>
      </Space>
      <Descriptions
        column={1}
        size="small"
        items={[
          {
            key: "scope",
            label: t("toolDevelopment.scope"),
            children: tool.applicable_scope || t("toolDevelopment.unspecified"),
          },
          {
            key: "sources",
            label: t("toolDevelopment.steps.data"),
            children:
              tool.data_sources
                ?.map((source) => t("toolDevelopment.sources." + source))
                .join(" · ") || t("toolDevelopment.unspecified"),
          },
          {
            key: "systems",
            label: t("toolDevelopment.systems"),
            children: tool.systems || t("toolDevelopment.unspecified"),
          },
        ]}
      />
      <Typography.Text type="secondary">
        {tool.local_service
          ? t("toolCenter.host", {
              name: tool.host_name ?? t("toolCenter.hostRemoved"),
            })
          : t("toolCenter.defaultExecutor")}
      </Typography.Text>
    </Space>
  );
}

export function UninstallTool({
  tool,
  onRemoved,
}: {
  tool: PublishedTool;
  onRemoved: () => void;
}) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const [pending, setPending] = useState(false);
  async function uninstall() {
    setPending(true);
    try {
      await publishedToolsApi.uninstall(tool.tool_id);
      onRemoved();
    } catch (cause) {
      void message.error(apiErrorMessage(cause, t("toolCenter.failed"), t));
    } finally {
      setPending(false);
    }
  }
  return (
    <Popconfirm
      title={t("toolCenter.uninstallConfirm", { name: tool.name })}
      description={t("toolCenter.uninstallEffect")}
      okText={t("toolCenter.uninstall")}
      okButtonProps={{ danger: true }}
      onConfirm={uninstall}
    >
      <Button size="small" danger loading={pending}>
        {t("toolCenter.uninstall")}
      </Button>
    </Popconfirm>
  );
}
