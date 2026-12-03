import { useState, type ReactNode } from "react";
import {
  Alert,
  Button,
  Empty,
  Pagination,
  Progress,
  Spin,
  Tag,
  Typography,
} from "antd";
import { useRequest } from "ahooks";
import { useTranslation } from "react-i18next";
import { codexHubApi } from "../../api/modules/codexHub";
import styles from "./index.module.less";

function descriptionLinks(text: string): ReactNode[] {
  const links = /\[([^\]\r\n]+)\]\\?\((https?\\?:\/\/[^\s]*?)\\?\)/g;
  const parts: ReactNode[] = [];
  let offset = 0;
  for (const match of text.matchAll(links)) {
    const href = match[2].replace(/\\([:&()])/g, "$1");
    try {
      const url = new URL(href);
      if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    } catch {
      continue;
    }
    parts.push(text.slice(offset, match.index));
    parts.push(
      <a
        key={match.index}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
      >
        {match[1]}
      </a>,
    );
    offset = match.index + match[0].length;
  }
  parts.push(text.slice(offset));
  return parts;
}

export default function AssignedRequirements() {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const { data, loading, error, refresh } = useRequest(
    () => codexHubApi.listAssignedRequirements(page),
    {
      refreshDeps: [page],
      pollingInterval: 30_000,
      refreshOnWindowFocus: true,
    },
  );
  if (error)
    return (
      <Alert
        type="warning"
        message={t("codexHub.requirement.assignmentsUnavailable")}
        action={<Button onClick={refresh}>{t("common.retry")}</Button>}
      />
    );
  if (loading && (!data || data.page !== page)) return <Spin size="small" />;
  if (!data?.items.length)
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={t("codexHub.requirement.noAssignments")}
      />
    );
  return (
    <>
      {data.items.map((item) => (
        <article className={styles.requirementCard} key={item.requirementNo}>
          <div className={styles.requirementHead}>
            <a
              className={styles.requirementTitleBlock}
              href={`${data.platform_url}/?requirement=${encodeURIComponent(
                item.requirementNo,
              )}`}
              target="_blank"
              rel="noreferrer"
            >
              <span className={styles.requirementTitle}>{item.title}</span>
              <span className={styles.taskMeta}>{item.requirementNo}</span>
            </a>
            <Tag>
              {t(`codexHub.requirement.statuses.${item.status}`, {
                defaultValue: item.status,
              })}
            </Tag>
          </div>
          <dl className={styles.requirementMeta}>
            <div>
              <dt>{t("codexHub.requirement.hospital")}</dt>
              <dd>
                {item.hospitalProjectId ||
                  t("codexHub.requirement.notProvided")}
              </dd>
            </div>
            <div>
              <dt>{t("codexHub.requirement.responsible")}</dt>
              <dd>{item.responsibleName}</dd>
            </div>
          </dl>
          <Progress percent={item.progress} size="small" />
          <Typography.Paragraph
            ellipsis={{ rows: 3, expandable: true }}
            className={styles.requirementText}
          >
            {descriptionLinks(item.description)}
          </Typography.Paragraph>
        </article>
      ))}
      {data.total > data.pageSize && (
        <Pagination
          simple
          size="small"
          current={page}
          pageSize={data.pageSize}
          total={data.total}
          onChange={setPage}
        />
      )}
    </>
  );
}
