import { Card, Descriptions, Space, Tag, Typography } from "antd";
import {
  ArrowLeft,
  ChevronRight,
  FileCheck2,
  Inbox,
  ListChecks,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import PageShell from "../../layouts/PageShell";
import ToolResultView from "./ToolResultView";
import ToolConnections from "./ToolConnections";
import styles from "./catalog.module.less";
import sampleResult from "./limsExampleResult.json";

export function LimsQueueExampleCard() {
  const { t } = useTranslation();
  const detailsLink = (
    <Link
      className={styles.detailsLink}
      to="/tool-center/examples/lims-manifest-check"
    >
      {t("toolCenter.connections.openTool")}
      <ChevronRight size={15} aria-hidden="true" />
    </Link>
  );

  return (
    <ToolConnections
      source={{
        label: t("toolCenter.limsExample.queue"),
        icon: Inbox,
        details: (
          <>
            <Typography.Text code>{sampleResult.queue}</Typography.Text>
            <p className={styles.description}>
              {t("toolCenter.limsExample.triggerDescription")}
            </p>
          </>
        ),
      }}
      tool={{
        label: t("toolCenter.limsExample.name"),
        icon: ListChecks,
        details: (
          <>
            <div>
              <Tag color="blue">{t("toolCenter.limsExample.example")}</Tag>
            </div>
            <p className={styles.description}>
              {t("toolCenter.limsExample.description")}
            </p>
            {detailsLink}
          </>
        ),
      }}
      targets={[
        {
          label: t("toolCenter.connections.result"),
          icon: FileCheck2,
          details: (
            <>
              <p className={styles.description}>{sampleResult.summary}</p>
              {detailsLink}
            </>
          ),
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
