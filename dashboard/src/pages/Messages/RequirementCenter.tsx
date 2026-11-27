import { useId, useState } from "react";
import {
  Alert,
  Button,
  Empty,
  Pagination,
  Progress,
  Segmented,
  Spin,
  Steps,
  Tag,
  Timeline,
} from "antd";
import { useRequest } from "ahooks";
import { ClipboardCheck, Gauge, Pencil, Star } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import {
  codexHubApi,
  type CodexRequirement,
  type CodexRequirementStatus,
} from "../../api/modules/codexHub";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { codexChatPath } from "../Codex/codexChat";
import RequirementSubmitModal from "../Codex/RequirementSubmitModal";
import styles from "./index.module.less";

const PAGE_SIZE = 10;
const DETAIL_REFRESH_MS = 30_000;
type Scope = "mySubmitted" | "myAssigned";
type Panel = "progress" | "score" | "acceptance";
type RequirementSummary = Pick<
  CodexRequirement,
  "requirement_id" | "number" | "node_id" | "thread_id" | "title" | "status"
>;

const FLOW: CodexRequirementStatus[] = [
  "submitted",
  "accepted",
  "developing",
  "testing",
  "done",
];

function acceptanceCriteria(content: string) {
  const marker = "\n\n【验收条件】\n";
  const index = content.lastIndexOf(marker);
  return index >= 0 ? content.slice(index + marker.length).trim() : "";
}

function RequirementCard({
  item,
  timeZone,
  selected,
  onOpen,
}: {
  item: RequirementSummary;
  timeZone: string;
  selected: boolean;
  onOpen?: (nodeId: string, threadId: string) => void;
}) {
  const { t } = useTranslation();
  const detailId = useId();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [editing, setEditing] = useState<CodexRequirement | null>(null);
  const {
    data: req,
    loading,
    error,
    refresh,
    mutate,
    cancel,
  } = useRequest(
    async () =>
      codexHubApi.getRequirement
        ? codexHubApi.getRequirement(item.node_id, item.thread_id)
        : null,
    { pollingInterval: DETAIL_REFRESH_MS, pollingWhenHidden: false },
  );
  const title = req?.title ?? item.title;
  const status = req?.status ?? item.status;
  const statusLabel = (value: CodexRequirementStatus) =>
    t(`codexHub.requirement.statuses.${value}`);
  const events = [...(req?.events ?? [])].reverse();
  const hospital = events.find((event) => event.hospital_project_id)
    ?.hospital_project_id;
  const score = events.find(
    (event) => event.kind === "scorePassed" || event.kind === "scoreRejected",
  );
  const qualification = score
    ? t(
        score.kind === "scorePassed"
          ? "codexHub.requirement.qualified"
          : "codexHub.requirement.notQualified",
      )
    : null;
  const attachmentNames = [
    ...new Set(events.flatMap((event) => event.attachments ?? [])),
  ];
  const missingValue = req ? t("codexHub.requirement.notProvided") : "–";
  const actions = [
    {
      key: "progress",
      icon: Gauge,
      label: t("codexHub.requirement.progress"),
      summary: req ? `${req.progress}%` : null,
    },
    {
      key: "score",
      icon: Star,
      label: t("codexHub.requirement.scoreButton"),
      summary: score
        ? [score.score, qualification]
            .filter((value) => value != null)
            .join(" · ")
        : null,
    },
    {
      key: "acceptance",
      icon: ClipboardCheck,
      label: t("codexHub.requirement.acceptanceButton"),
      summary: null,
    },
  ] as const;
  const steps: CodexRequirementStatus[] =
    status === "rejected" ? ["submitted", "rejected"] : FLOW;

  return (
    <article className={styles.requirementCard}>
      <div className={styles.requirementHead}>
        <Link
          to={codexChatPath(item.node_id, item.thread_id)}
          className={`${styles.requirementTitleBlock} ${
            selected ? styles.taskRowSelected : ""
          }`}
          onClick={(event) => {
            if (!onOpen) return;
            event.preventDefault();
            onOpen(item.node_id, item.thread_id);
          }}
        >
          <span className={styles.requirementTitle}>{title}</span>
          <span className={styles.taskMeta}>{item.number}</span>
        </Link>
        <Tag>{statusLabel(status)}</Tag>
      </div>
      <dl className={styles.requirementMeta}>
        <div>
          <dt>{t("codexHub.requirement.hospital")}</dt>
          <dd>{hospital ?? missingValue}</dd>
        </div>
        <div>
          <dt>{t("codexHub.requirement.createdBy")}</dt>
          <dd>{req?.created_by ?? missingValue}</dd>
        </div>
        <div>
          <dt>{t("codexHub.requirement.owner")}</dt>
          <dd>{t("codexHub.requirement.unassigned")}</dd>
        </div>
      </dl>
      <div className={styles.requirementActions}>
        {actions.map(({ key, icon: Icon, label, summary }) => (
          <Button
            key={key}
            size="small"
            type={panel === key ? "primary" : "default"}
            icon={<Icon size={14} />}
            aria-expanded={panel === key}
            aria-controls={panel === key ? detailId : undefined}
            onClick={() =>
              setPanel((current) => (current === key ? null : key))
            }
          >
            {label}
            {summary && ` · ${summary}`}
          </Button>
        ))}
      </div>
      {panel && (
        <div className={styles.requirementDetail} id={detailId}>
          {!req ? (
            loading ? (
              <Spin size="small" />
            ) : error ? (
              <Alert
                type="warning"
                message={t("codexHub.requirement.detailUnavailable")}
                action={
                  <Button size="small" onClick={refresh}>
                    {t("codexHub.requirement.retry")}
                  </Button>
                }
              />
            ) : (
              <span>{t("codexHub.requirement.detailEmpty")}</span>
            )
          ) : panel === "progress" ? (
            <>
              <Progress
                percent={req.progress}
                status={status === "rejected" ? "exception" : undefined}
              />
              <Steps
                size="small"
                direction="vertical"
                current={
                  status === "done" ? steps.length : steps.indexOf(status)
                }
                status={status === "rejected" ? "error" : "process"}
                items={steps.map((value) => ({ title: statusLabel(value) }))}
              />
              {events.length > 0 && (
                <Timeline
                  items={events.map((event) => ({
                    children: [
                      t(`codexHub.requirement.events.${event.kind}`, {
                        defaultValue: event.kind,
                      }),
                      event.by,
                      formatServerDateTime(event.at, timeZone),
                    ]
                      .filter(Boolean)
                      .join(" · "),
                  }))}
                />
              )}
            </>
          ) : panel === "score" ? (
            <>
              {score ? (
                <div>
                  {score.score != null && (
                    <strong>
                      {t("codexHub.requirement.score", { score: score.score })}{" "}
                    </strong>
                  )}
                  <Tag color={score.kind === "scorePassed" ? "green" : "red"}>
                    {qualification}
                  </Tag>
                </div>
              ) : (
                <span>{t("codexHub.requirement.noScore")}</span>
              )}
              <p className={styles.requirementText}>
                {t("codexHub.requirement.noScoreAdvice")}
              </p>
              <Button
                size="small"
                icon={<Pencil size={14} />}
                onClick={() => setEditing(req)}
              >
                {t("codexHub.requirement.editButton")}
              </Button>
            </>
          ) : (
            <>
              <div>
                <strong>
                  {t("codexHub.requirement.fields.acceptance_criteria")}
                </strong>
                <p className={styles.requirementText}>
                  {acceptanceCriteria(req.content) || missingValue}
                </p>
              </div>
              <div>
                <strong>{t("codexHub.requirement.reportSource")}</strong>
                <p className={styles.requirementText}>
                  {t("codexHub.requirement.noReportSource")}
                </p>
              </div>
              <div>
                <strong>{t("codexHub.requirement.acceptanceDocuments")}</strong>
                <p className={styles.requirementText}>
                  {t("codexHub.requirement.noAttachments")}
                </p>
              </div>
              {attachmentNames.length > 0 && (
                <div>
                  <strong>
                    {t("codexHub.requirement.submittedAttachments")}
                  </strong>
                  <ul className={styles.requirementFiles}>
                    {attachmentNames.map((name) => (
                      <li key={name}>{name}</li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      )}
      {editing && (
        <RequirementSubmitModal
          open
          requirement={editing}
          nodeId={editing.node_id}
          threadId={editing.thread_id}
          defaultTitle={editing.title}
          onClose={() => setEditing(null)}
          onSubmitted={(updated) => {
            cancel();
            mutate(updated);
            refresh();
            setEditing(null);
          }}
          canUsePool={false}
        />
      )}
    </article>
  );
}

export default function RequirementCenter({
  selectedThreadId,
  onOpen,
}: {
  selectedThreadId?: string | null;
  onOpen?: (nodeId: string, threadId: string) => void;
}) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const [scope, setScope] = useState<Scope>("mySubmitted");
  const [page, setPage] = useState(1);
  const { data, loading, error } = useRequest(
    codexHubApi.listSubmittedRequirements,
  );
  const items = data?.items ?? [];
  const offset = (page - 1) * PAGE_SIZE;

  return (
    <>
      <div className={styles.taskScopes}>
        <Segmented<Scope>
          block
          size="small"
          className={styles.panelTabs}
          options={(["mySubmitted", "myAssigned"] as const).map((value) => ({
            label: t(`codexHub.requirement.${value}`),
            value,
          }))}
          value={scope}
          onChange={(next) => {
            setScope(next);
            setPage(1);
          }}
        />
      </div>
      <div className={styles.taskList}>
        {scope === "myAssigned" ? (
          <Alert
            type="info"
            message={t("codexHub.requirement.assignmentsUnavailable")}
            description={
              data?.platform_url && (
                <a href={data.platform_url} target="_blank" rel="noreferrer">
                  {t("codexHub.requirement.openReqFlow")}
                </a>
              )
            }
          />
        ) : loading ? (
          <Spin size="small" />
        ) : error ? (
          <Alert
            type="warning"
            message={t("codexHub.requirement.submissionsUnavailable")}
          />
        ) : items.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t("codexHub.requirement.noSubmissions")}
          />
        ) : (
          <>
            {items.slice(offset, offset + PAGE_SIZE).map((item) => (
              <RequirementCard
                key={item.requirement_id}
                item={item}
                timeZone={timeZone}
                selected={selectedThreadId === item.thread_id}
                onOpen={onOpen}
              />
            ))}
            {items.length > PAGE_SIZE && (
              <Pagination
                simple
                size="small"
                current={page}
                pageSize={PAGE_SIZE}
                total={items.length}
                onChange={setPage}
              />
            )}
          </>
        )}
      </div>
    </>
  );
}
