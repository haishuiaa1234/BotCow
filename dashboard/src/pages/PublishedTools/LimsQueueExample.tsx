import { Card, Descriptions, Space, Tag, Typography } from "antd";
import { ArrowLeft, FileCheck2, Inbox, ListChecks } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import PageShell from "../../layouts/PageShell";
import ToolResultView from "./ToolResultView";
import { ToolCatalogCard } from "./ToolCatalogCard";
import ToolConnections from "./ToolConnections";
import sampleResult from "./limsExampleResult.json";

export function LimsQueueExampleCard() {
  const { t } = useTranslation();

  return (
    <ToolCatalogCard
      name={t("toolCenter.limsExample.name")}
      to="/tool-center/examples/lims-manifest-check"
      icon={<ListChecks size={21} />}
      status={<Tag color="blue">{t("toolCenter.limsExample.example")}</Tag>}
      connections={
        <ToolConnections
          source={{ label: t("toolCenter.limsExample.queue"), icon: Inbox }}
          tool={{ label: t("toolCenter.limsExample.name"), icon: ListChecks }}
          targets={[
            { label: t("toolCenter.connections.result"), icon: FileCheck2 },
          ]}
        />
      }
      description={t("toolCenter.limsExample.description")}
      fields={[
        {
          label: t("toolCenter.limsExample.subscription"),
          value: t("toolCenter.limsExample.trigger"),
        },
        {
          label: t("toolCenter.limsExample.queue"),
          value: <Typography.Text code>{sampleResult.queue}</Typography.Text>,
        },
      ]}
    />
  );
}

export default function LimsQueueExample() {
  const { t } = useTranslation();

  return (
    <PageShell
      title={t("toolCenter.limsExample.name")}
      subtitle={t("toolCenter.limsExample.description")}
      actions={
        <Link to="/tool-center">
          <Space size="small">
            <ArrowLeft size={15} aria-hidden />
            {t("nav.toolCenter")}
          </Space>
        </Link>
      }
    >
      <Space direction="vertical" size="middle" style={{ width: "100%" }}>
        <Card
          size="small"
          title={t("toolCenter.limsExample.subscription")}
          extra={<Tag color="blue">{t("toolCenter.limsExample.example")}</Tag>}
        >
          <Descriptions
            size="small"
            column={{ xs: 1, sm: 1, md: 2, lg: 2, xl: 2, xxl: 2 }}
            items={[
              {
                key: "trigger",
                label: t("toolCenter.limsExample.trigger"),
                children: t("toolCenter.limsExample.triggerDescription"),
              },
              {
                key: "queue",
                label: t("toolCenter.limsExample.queue"),
                children: (
                  <Typography.Text code>{sampleResult.queue}</Typography.Text>
                ),
              },
            ]}
          />
        </Card>
        <Card size="small" title={t("toolCenter.limsExample.run")}>
          <Space direction="vertical" style={{ width: "100%" }}>
            <Descriptions
              size="small"
              column={{ xs: 1, sm: 1, md: 2, lg: 2, xl: 2, xxl: 2 }}
              items={[
                {
                  key: "request",
                  label: t("toolCenter.limsExample.request"),
                  children: (
                    <Typography.Text code>
                      {sampleResult.request_id}
                    </Typography.Text>
                  ),
                },
                {
                  key: "status",
                  label: t("toolCenter.limsExample.status"),
                  children: (
                    <Tag color="green">
                      {t(`toolCenter.limsExample.${sampleResult.status}`)}
                    </Tag>
                  ),
                },
              ]}
            />
            <Typography.Text>{sampleResult.summary}</Typography.Text>
            <ToolResultView result={{ files: sampleResult.files }} />
          </Space>
        </Card>
      </Space>
    </PageShell>
  );
}
