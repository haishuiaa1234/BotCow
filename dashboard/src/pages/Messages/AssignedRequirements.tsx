import { lazy, Suspense, useCallback, useState, type ReactNode } from "react";
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Pagination,
  Progress,
  Spin,
  Space,
  Tag,
  Typography,
} from "antd";
import { useRequest } from "ahooks";
import { useTranslation } from "react-i18next";
import {
  codexHubApi,
  type CodexAssignedRequirement,
  type CodexRequirementHandoff,
} from "../../api/modules/codexHub";
import { codexChatPath } from "../Codex/codexChat";
import { saveBlobAsFile } from "../../utils/saveBlobAsFile";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "../../utils/antdMessage";
import styles from "./index.module.less";
import ManualAcceptanceAction from "./ManualAcceptanceAction";
import { SelectHandoffWorkspace } from "./RequirementHandoffs";

const FilePreview = lazy(() => import("../Codex/FilePreview"));
type OpenWorkspace = (nodeId: string, threadId: string) => void;

function WorkspaceLink({
  workspace,
  onOpen,
}: {
  workspace: NonNullable<CodexAssignedRequirement["workspace"]>;
  onOpen?: OpenWorkspace;
}) {
  const { t } = useTranslation();
  return (
    <a
      href={codexChatPath(workspace.node_id, workspace.thread_id)}
      onClick={(event) => {
        if (
          !onOpen ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        onOpen(workspace.node_id, workspace.thread_id);
      }}
    >
      {t("codexHub.requirement.openWorkspace", {
        machine: workspace.node_name,
      })}
    </a>
  );
}

function AssignedDetail({
  number,
  onClose,
  onOpen,
}: {
  number: string;
  onClose: () => void;
  onOpen?: OpenWorkspace;
}) {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<{
    fileId: string;
    fileName: string;
  } | null>(null);
  const { data, loading, error, refresh } = useRequest(() =>
    codexHubApi.getAssignedRequirement(number),
  );
  const loadFile = useCallback(
    async (signal: AbortSignal) => {
      const blob = await codexHubApi.downloadAssignedRequirementDocument(
        number,
        preview!.fileId,
        signal,
      );
      return new Uint8Array(await blob.arrayBuffer());
    },
    [number, preview],
  );
  const download = async (file: { fileId: string; fileName: string }) => {
    try {
      const blob = await codexHubApi.downloadAssignedRequirementDocument(
        number,
        file.fileId,
      );
      await saveBlobAsFile(blob, file.fileName);
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
    }
  };
  return (
    <>
      <Drawer
        open
        width={640}
        title={t("codexHub.requirement.detailTitle", { number })}
        onClose={onClose}
      >
        {error ? (
          <Alert
            type="warning"
            message={t("codexHub.requirement.detailUnavailable")}
            action={<Button onClick={refresh}>{t("common.retry")}</Button>}
          />
        ) : loading ? (
          <Spin />
        ) : (
          data && (
            <Space direction="vertical" style={{ width: "100%" }}>
              <Typography.Title level={5}>{data.title}</Typography.Title>
              {data.workspace ? (
                <WorkspaceLink
                  workspace={data.workspace}
                  onOpen={
                    onOpen &&
                    ((node, thread) => {
                      onClose();
                      onOpen(node, thread);
                    })
                  }
                />
              ) : (
                <Typography.Text type="secondary">
                  {t("codexHub.requirement.workspaceUnavailable")}
                </Typography.Text>
              )}
              <Typography.Text strong>
                {t("codexHub.requirement.content")}
              </Typography.Text>
              <Typography.Paragraph className={styles.requirementText}>
                {descriptionLinks(data.description)}
              </Typography.Paragraph>
              <Typography.Text strong>
                {t("codexHub.requirement.acceptanceCriteria")}
              </Typography.Text>
              <Typography.Paragraph className={styles.requirementText}>
                {data.acceptanceCriteria ||
                  t("codexHub.requirement.notProvided")}
              </Typography.Paragraph>
              <Typography.Text strong>
                {t("codexHub.requirement.submittedAttachments")}
              </Typography.Text>
              {data.files.length ? (
                data.files.map((file) => (
                  <div key={file.fileId}>
                    <Button type="link" onClick={() => setPreview(file)}>
                      {file.fileName}
                    </Button>
                    <Button size="small" onClick={() => void download(file)}>
                      {t("common.download")}
                    </Button>
                  </div>
                ))
              ) : (
                <Typography.Text type="secondary">
                  {t("codexHub.requirement.noAttachments")}
                </Typography.Text>
              )}
            </Space>
          )
        )}
      </Drawer>
      {preview && (
        <Suspense fallback={<Spin />}>
          <FilePreview
            target={{ path: preview.fileName }}
            loadFile={loadFile}
            onClose={() => setPreview(null)}
          />
        </Suspense>
      )}
    </>
  );
}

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

export default function AssignedRequirements({
  selectedThreadId,
  onOpen,
}: {
  selectedThreadId?: string | null;
  onOpen?: OpenWorkspace;
}) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const [selectWorkspace, setSelectWorkspace] =
    useState<CodexRequirementHandoff | null>(null);
  const [detailNumber, setDetailNumber] = useState<string | null>(null);
  const [selectedNo, setSelectedNo] = useState<string | null>(null);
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
      {data.items.map((item) => {
        const isSelected =
          (Boolean(selectedThreadId) &&
            item.workspace?.thread_id === selectedThreadId) ||
          selectedNo === item.requirementNo;
        return (
          <article
            className={styles.requirementCard}
            data-selected={isSelected || undefined}
            data-clickable="true"
            key={item.requirementNo}
            onClick={(event) => {
              const target = event.target as HTMLElement | null;
              if (target?.closest('a, button, [role="button"]')) return;
              setSelectedNo(item.requirementNo);
              if (item.workspace && onOpen) {
                onOpen(item.workspace.node_id, item.workspace.thread_id);
              }
            }}
          >
            <div className={styles.requirementHead}>
              <div className={styles.requirementHeadMain}>
                <a
                  className={styles.requirementTitleBlock}
                  href={`${data.platform_url}/?requirement=${encodeURIComponent(
                    item.requirementNo,
                  )}`}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => setSelectedNo(item.requirementNo)}
                >
                  <span className={styles.requirementTitle}>{item.title}</span>
                </a>
                <div className={styles.requirementSubhead}>
                  <span className={styles.taskMeta}>{item.requirementNo}</span>
                  {item.handoff && (
                    <Tag color="orange" className={styles.requirementModeTag}>
                      {t("codexHub.requirement.manualHandling")}
                    </Tag>
                  )}
                  <Tag style={{ marginInlineEnd: 0 }}>
                    {t(`codexHub.requirement.statuses.${item.status}`, {
                      defaultValue: item.status,
                    })}
                  </Tag>
                </div>
              </div>
              <Button
                size="small"
                className={styles.requirementDetailToggle}
                onClick={() => {
                  setSelectedNo(item.requirementNo);
                  setDetailNumber(item.requirementNo);
                }}
              >
                {t("codexHub.requirement.viewDetails")}
              </Button>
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
            {item.handoff && (
              <Typography.Paragraph type="secondary">
                {t("codexHub.requirement.delegatedMachine", {
                  machine: item.handoff.target_node_name,
                })}
                {item.handoff.cwd && <span> · {item.handoff.cwd}</span>}
              </Typography.Paragraph>
            )}
            {item.handoff?.status === "failed" && (
              <Alert
                type="warning"
                message={t(
                  `codexHub.requirement.transferErrors.${
                    item.handoff.error ?? "prepare"
                  }`,
                )}
              />
            )}
            <div className={styles.requirementActions}>
              {item.handoff &&
                !item.workspace &&
                item.handoff.status !== "accepted" && (
                  <Button
                    size="small"
                    loading={
                      item.handoff.status === "preparing" &&
                      Date.now() / 1000 - item.handoff.updated_at < 1800
                    }
                    onClick={() => setSelectWorkspace(item.handoff!)}
                  >
                    {t("codexHub.requirement.selectWorkspace")}
                  </Button>
                )}
              <ManualAcceptanceAction
                number={item.requirementNo}
                onSubmitted={refresh}
              />
              {item.workspace && (
                <WorkspaceLink workspace={item.workspace} onOpen={onOpen} />
              )}
            </div>
          </article>
        );
      })}
      {selectWorkspace && (
        <SelectHandoffWorkspace
          item={selectWorkspace}
          onClose={() => setSelectWorkspace(null)}
          onSaved={refresh}
        />
      )}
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
      {detailNumber && (
        <AssignedDetail
          key={detailNumber}
          number={detailNumber}
          onClose={() => setDetailNumber(null)}
          onOpen={onOpen}
        />
      )}
    </>
  );
}
