import { lazy, Suspense, useCallback, useEffect, useId, useState } from "react";
import {
  Alert,
  Button,
  Empty,
  Input,
  Modal,
  Pagination,
  Popconfirm,
  Progress,
  Segmented,
  Select,
  Spin,
  Steps,
  Tag,
  Timeline,
} from "antd";
import { useDebounce, useRequest } from "ahooks";
import {
  ClipboardCheck,
  Download,
  Gauge,
  Paperclip,
  Pencil,
  Star,
  TriangleAlert,
  Undo2,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import {
  codexHubApi,
  type CodexRequirement,
  type CodexRequirementStatus,
  type CodexSubmittedRequirement,
  type CodexNode,
} from "../../api/modules/codexHub";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { message } from "../../utils/antdMessage";
import { saveBlobAsFile } from "../../utils/saveBlobAsFile";
import { apiErrorMessage } from "../../utils/apiError";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { codexChatPath } from "../Codex/codexChat";
import RequirementSubmitModal from "../Codex/RequirementSubmitModal";
import AssignedRequirements from "./AssignedRequirements";
import RequirementHandoffs from "./RequirementHandoffs";
import styles from "./index.module.less";

const FilePreview = lazy(() => import("../Codex/FilePreview"));
const PAGE_SIZE = 10;
const DETAIL_REFRESH_MS = 30_000;
type Scope = "mySubmitted" | "myAssigned";
type Panel = "progress" | "score" | "acceptance" | "details";
type QuickFilter = "rejected" | "notQualified";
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
  canOperate,
  onOpen,
  onUpdated,
  onWithdrawn,
  machines,
}: {
  item: CodexSubmittedRequirement;
  timeZone: string;
  selected: boolean;
  canOperate: boolean;
  onOpen?: (nodeId: string, threadId: string) => void;
  onUpdated: () => void;
  onWithdrawn: (id: string) => void;
  machines: CodexNode[];
}) {
  const { t } = useTranslation();
  const detailId = useId();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [editing, setEditing] = useState<CodexRequirement | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const [changingHandling, setChangingHandling] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffNode, setHandoffNode] = useState<string>();
  const [handoffLoading, setHandoffLoading] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [acceptanceNote, setAcceptanceNote] = useState("");
  const [preview, setPreview] = useState<{
    fileId: string;
    fileName: string;
  } | null>(null);
  const loadFile = useCallback(
    async (signal: AbortSignal) => {
      const blob = await codexHubApi.downloadRequirementFile(
        item.node_id,
        item.thread_id,
        preview!.fileId,
        signal,
      );
      return new Uint8Array(await blob.arrayBuffer());
    },
    [item.node_id, item.thread_id, preview],
  );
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
    {
      pollingInterval: DETAIL_REFRESH_MS,
      pollingWhenHidden: false,
      onSuccess: (value) => {
        if (value && value.status !== item.status) onUpdated();
      },
    },
  );
  const title = req?.title ?? item.title;
  const status = req?.status ?? item.status;
  const itemHandlingMode = req?.handling_mode ?? "agent";
  const acceptance = req?.delivery?.acceptance;
  const decision = !req?.delivery?.invalidated
    ? req?.delivery?.decisions?.[item.number]
    : undefined;
  const statusLabel = (value: CodexRequirementStatus) =>
    t(`codexHub.requirement.statuses.${value}`);
  const events = [...(req?.events ?? [])].reverse();
  const hospital = events.find((event) => event.hospital_project_id)
    ?.hospital_project_id;
  const currentScoreIndex = events.findIndex((event) =>
    ["submitted", "updated"].includes(event.kind),
  );
  const score = events
    .slice(0, currentScoreIndex < 0 ? events.length : currentScoreIndex)
    .find((event) =>
      ["scorePassed", "scoreRejected", "scorePending", "scoreFailed"].includes(
        event.kind,
      ),
    );
  const rejected = status === "rejected";
  const failedScore = score?.kind === "scoreRejected";
  const progressTone = rejected
    ? "danger"
    : status === "done"
    ? "success"
    : (req?.progress ?? 0) > 0
    ? "warning"
    : undefined;
  const qualification = score
    ? t(
        score.kind === "scorePending" || score.kind === "scoreFailed"
          ? `codexHub.requirement.events.${score.kind}`
          : score.kind === "scorePassed"
          ? "codexHub.requirement.qualified"
          : "codexHub.requirement.notQualified",
      )
    : null;
  const missingValue = req ? t("codexHub.requirement.notProvided") : "–";
  const actions = [
    {
      key: "progress",
      icon: rejected ? TriangleAlert : Gauge,
      label: t("codexHub.requirement.progress"),
      summary: [req ? `${req.progress}%` : null, statusLabel(status)]
        .filter(Boolean)
        .join(" · "),
      danger: rejected,
      tone: progressTone,
    },
    {
      key: "score",
      icon: failedScore ? TriangleAlert : Star,
      label: t("codexHub.requirement.scoreButton"),
      summary: score
        ? [score.score, qualification]
            .filter((value) => value != null)
            .join(" · ")
        : null,
      danger: failedScore,
      tone: failedScore
        ? "danger"
        : score?.kind === "scorePassed"
        ? "success"
        : undefined,
    },
  ] as const;
  const steps: CodexRequirementStatus[] = rejected
    ? ["submitted", "rejected"]
    : FLOW;

  const withdraw = async () => {
    if (!canOperate || withdrawing) return;
    setWithdrawing(true);
    try {
      await codexHubApi.withdrawRequirement(item.node_id, item.thread_id);
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
      setWithdrawing(false);
      return;
    }
    onWithdrawn(item.requirement_id);
    message.success(t("codexHub.requirement.withdrawn"));
  };

  const changeHandling = async () => {
    if (!canOperate || changingHandling) return;
    const mode = itemHandlingMode === "manual" ? "agent" : "manual";
    setChangingHandling(true);
    try {
      const updated = await codexHubApi.setRequirementHandlingMode(
        item.node_id,
        item.thread_id,
        mode,
      );
      if (updated) mutate(updated);
      onUpdated();
      message.success(
        t(
          `codexHub.requirement.${
            mode === "manual" ? "manualHandlingSaved" : "agentHandlingSaved"
          }`,
        ),
      );
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
    } finally {
      setChangingHandling(false);
    }
  };

  const handoff = async () => {
    if (!handoffNode || handoffLoading) return;
    setHandoffLoading(true);
    try {
      const updated = await codexHubApi.handoffRequirement(
        item.node_id,
        item.thread_id,
        { target_node_id: handoffNode },
      );
      if (req) mutate({ ...req, handoff_request: updated });
      setHandoffOpen(false);
      onUpdated();
      message.success(t("codexHub.requirement.handoffSaved"));
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
    } finally {
      setHandoffLoading(false);
    }
  };

  const downloadPackage = async () => {
    if (!acceptance?.package) return;
    try {
      const blob = await codexHubApi.downloadAcceptancePackage(
        item.node_id,
        item.thread_id,
        acceptance.package.fileId,
      );
      await saveBlobAsFile(blob, acceptance.package.fileName);
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
    }
  };
  const downloadSubmittedFile = async (file: {
    fileId: string;
    fileName: string;
  }) => {
    try {
      const blob = await codexHubApi.downloadRequirementFile(
        item.node_id,
        item.thread_id,
        file.fileId,
      );
      await saveBlobAsFile(blob, file.fileName);
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
    }
  };
  const acceptDelivery = async (value: "passed" | "rejected") => {
    if (!req?.delivery?.deliveryId) return;
    if (value === "rejected" && !acceptanceNote.trim()) {
      message.error(t("codexHub.requirement.rejectionReasonRequired"));
      return;
    }
    setAccepting(true);
    try {
      const updated = await codexHubApi.acceptRequirementDelivery(
        item.node_id,
        item.thread_id,
        {
          delivery_id: req.delivery.deliveryId,
          decision: value,
          note: acceptanceNote.trim(),
        },
      );
      mutate(updated);
      onUpdated();
      message.success(t("codexHub.requirement.acceptanceSaved"));
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
    } finally {
      setAccepting(false);
    }
  };

  const readyForAcceptance = Boolean(
    canOperate &&
      req?.can_accept &&
      req?.platform_status === "ReadyForAcceptance" &&
      !decision,
  );
  const contentPreview = req?.content
    ? req.content.split("\n\n【验收条件】\n")[0].trim()
    : "";
  const ownerValue =
    req?.owner ?? req?.developer ?? t("codexHub.requirement.unassigned");
  const hospitalValue = hospital ?? missingValue;
  const createdByValue = req?.created_by ?? missingValue;
  const acceptanceSummary =
    (decision
      ? t(`codexHub.requirement.decisions.${decision.decision}`)
      : null) ||
    req?.result?.trim() ||
    null;

  return (
    <article
      className={styles.requirementCard}
      data-status={status}
      data-ready={readyForAcceptance || undefined}
      data-attention={rejected || failedScore || undefined}
    >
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
          <span className={styles.requirementNumber}>{item.number}</span>
          <span className={styles.requirementTitle}>{title}</span>
        </Link>
        <div className={styles.requirementHeadRight}>
          <Tag
            color={itemHandlingMode === "manual" ? "orange" : "blue"}
            style={{ marginInlineEnd: 0 }}
          >
            {t(
              itemHandlingMode === "manual"
                ? "codexHub.requirement.manualHandling"
                : "codexHub.requirement.agentHandling",
            )}
          </Tag>
          <Button
            size="small"
            type={panel === "details" ? "primary" : "default"}
            aria-expanded={panel === "details"}
            aria-controls={panel === "details" ? detailId : undefined}
            onClick={() =>
              setPanel((current) => (current === "details" ? null : "details"))
            }
          >
            {t("codexHub.requirement.viewDetails")}
          </Button>
        </div>
      </div>
      {req && panel !== "progress" && (
        <div
          className={styles.requirementProgressTrack}
          data-tone={progressTone ?? "brand"}
          aria-hidden="true"
        >
          <span
            className={styles.requirementProgressFill}
            style={{
              width: `${Math.max(0, Math.min(100, req.progress))}%`,
            }}
          />
        </div>
      )}
      {contentPreview && panel !== "details" && (
        <p className={styles.requirementSummary} title={contentPreview}>
          {contentPreview}
        </p>
      )}
      <dl className={styles.requirementMeta}>
        <div>
          <dt>{t("codexHub.requirement.hospital")}</dt>
          <dd title={hospitalValue}>{hospitalValue}</dd>
        </div>
        <div>
          <dt>{t("codexHub.requirement.createdBy")}</dt>
          <dd title={createdByValue}>{createdByValue}</dd>
        </div>
        <div>
          <dt>{t("codexHub.requirement.owner")}</dt>
          <dd title={ownerValue}>{ownerValue}</dd>
        </div>
      </dl>
      {panel !== "details" && req?.files && req.files.length > 0 && (
        <div className={styles.requirementAttachStrip}>
          {req.files.map((file) => (
            <button
              key={file.fileId}
              type="button"
              className={styles.requirementAttachPill}
              title={file.fileName}
              onClick={() => setPreview(file)}
            >
              <Paperclip size={11} />
              <span>{file.fileName}</span>
            </button>
          ))}
        </div>
      )}
      {readyForAcceptance && panel !== "acceptance" && (
        <div className={styles.requirementInlineBanner} data-tone="warning">
          <div className={styles.requirementInlineBannerHead}>
            <span>{t("messageCenter.readyForAcceptance")}</span>
            <Button
              size="small"
              type="primary"
              onClick={() => setPanel("acceptance")}
            >
              {t("messageCenter.goAccept")}
            </Button>
          </div>
          {acceptance?.note && (
            <p className={styles.requirementInlineBannerText}>
              {acceptance.note}
            </p>
          )}
          {acceptance?.package && (
            <div className={styles.requirementInlineBannerActions}>
              <Button
                size="small"
                icon={<Download size={12} />}
                onClick={() => void downloadPackage()}
              >
                {acceptance.package.fileName}
              </Button>
            </div>
          )}
        </div>
      )}
      {failedScore && score?.score_summary && panel !== "score" && (
        <div className={styles.requirementInlineBanner} data-tone="danger">
          <p className={styles.requirementInlineBannerText}>
            {score.score_summary}
          </p>
        </div>
      )}
      {!readyForAcceptance && acceptanceSummary && panel !== "acceptance" && (
        <div
          className={styles.requirementInlineBanner}
          data-tone={
            decision?.decision === "rejected"
              ? "danger"
              : status === "done" || decision?.decision === "passed"
              ? "success"
              : undefined
          }
        >
          <p className={styles.requirementInlineBannerText}>
            {decision?.note
              ? `${acceptanceSummary} · ${decision.note}`
              : acceptanceSummary}
          </p>
        </div>
      )}
      <div className={styles.requirementActions}>
        {actions.map(({ key, icon: Icon, label, summary, danger, tone }) => (
          <Button
            key={key}
            size="small"
            type={panel === key && !tone ? "primary" : "default"}
            danger={danger}
            data-tone={tone}
            icon={<Icon size={12} />}
            aria-label={summary ? `${label} · ${summary}` : label}
            title={summary ? `${label} · ${summary}` : undefined}
            aria-expanded={panel === key}
            aria-controls={panel === key ? detailId : undefined}
            onClick={() =>
              setPanel((current) => (current === key ? null : key))
            }
          >
            {summary ? (
              <span>
                <span className={styles.requirementActionLabel}>
                  {label} ·{" "}
                </span>
                {summary}
              </span>
            ) : (
              label
            )}
          </Button>
        ))}
      </div>
      <div className={styles.requirementCommands}>
        <Button
          size="small"
          type={panel === "acceptance" ? "primary" : "default"}
          icon={<ClipboardCheck size={14} />}
          aria-expanded={panel === "acceptance"}
          aria-controls={panel === "acceptance" ? detailId : undefined}
          onClick={() =>
            setPanel((current) =>
              current === "acceptance" ? null : "acceptance",
            )
          }
        >
          {t("codexHub.requirement.acceptanceButton")}
        </Button>
        {canOperate && (
          <>
            {req?.can_accept && status !== "withdrawn" && (
              <Popconfirm
                title={t(
                  `codexHub.requirement.${
                    itemHandlingMode === "manual"
                      ? "confirmAgentHandling"
                      : "confirmManualHandling"
                  }`,
                )}
                okText={t("common.confirm")}
                cancelText={t("common.cancel")}
                okButtonProps={{ loading: changingHandling }}
                onConfirm={changeHandling}
              >
                <Button
                  className={styles.requirementManualButton}
                  size="small"
                  loading={changingHandling}
                >
                  {t(
                    `codexHub.requirement.${
                      itemHandlingMode === "manual"
                        ? "returnToAgent"
                        : "manualHandling"
                    }`,
                  )}
                </Button>
              </Popconfirm>
            )}
            {itemHandlingMode === "manual" &&
              !req?.handoff?.target_thread_id &&
              req?.handoff_request?.status !== "accepted" && (
                <Button
                  size="small"
                  onClick={() => {
                    setHandoffNode(undefined);
                    setHandoffOpen(true);
                  }}
                  disabled={
                    !machines.some(
                      (node) =>
                        node.platform !== "claude" &&
                        node.node_id !== item.node_id,
                    )
                  }
                >
                  {t("codexHub.requirement.handoff")}
                </Button>
              )}
            <Button
              size="small"
              icon={<Pencil size={14} />}
              disabled={!req || withdrawing}
              onClick={() => setEditing(req ?? null)}
            >
              {t("codexHub.requirement.update")}
            </Button>
            <Popconfirm
              title={t("codexHub.requirement.withdrawConfirm", {
                number: item.number,
              })}
              description={t("codexHub.requirement.withdrawHint")}
              okText={t("codexHub.requirement.withdraw")}
              okButtonProps={{ danger: true, loading: withdrawing }}
              onConfirm={withdraw}
            >
              <Button
                size="small"
                danger
                icon={<Undo2 size={14} />}
                loading={withdrawing}
              >
                {t("codexHub.requirement.withdraw")}
              </Button>
            </Popconfirm>
          </>
        )}
      </div>
      {req?.handoff?.target_thread_id && (
        <Alert
          type="info"
          message={t("codexHub.requirement.handoffTarget", {
            machine: req.handoff.target_node_name ?? req.handoff.target_node_id,
          })}
          action={
            <Button
              size="small"
              onClick={() =>
                req.handoff?.target_node_id && req.handoff?.target_thread_id
                  ? onOpen?.(
                      req.handoff.target_node_id,
                      req.handoff.target_thread_id,
                    )
                  : undefined
              }
            >
              {t("codexHub.requirement.openHandoff")}
            </Button>
          }
        />
      )}
      {req?.handoff_request &&
        req.handoff_request.status !== "cancelled" &&
        !req.handoff?.target_thread_id && (
          <Alert
            type={req.handoff_request.status === "failed" ? "warning" : "info"}
            message={t(
              `codexHub.requirement.transferStates.${req.handoff_request.status}`,
            )}
            description={req.handoff_request.target_node_name}
            action={
              req.can_accept &&
              ["pending", "failed"].includes(req.handoff_request.status) ? (
                <Button
                  size="small"
                  onClick={async () => {
                    try {
                      const updated =
                        await codexHubApi.cancelRequirementHandoff(
                          req.handoff_request!.request_id,
                        );
                      mutate({ ...req, handoff_request: updated });
                    } catch (err) {
                      message.error(
                        apiErrorMessage(err, t("codexHub.failed"), t),
                      );
                    }
                  }}
                >
                  {t("codexHub.requirement.cancelTransfer")}
                </Button>
              ) : undefined
            }
          />
        )}
      <Modal
        open={handoffOpen}
        title={t("codexHub.requirement.handoffTitle")}
        okText={t("codexHub.requirement.handoff")}
        cancelText={t("common.cancel")}
        confirmLoading={handoffLoading}
        okButtonProps={{ disabled: !handoffNode }}
        onOk={handoff}
        onCancel={() => setHandoffOpen(false)}
      >
        <p>{t("codexHub.requirement.transferRequestHint")}</p>
        <Select
          style={{ width: "100%" }}
          placeholder={t("codexHub.requirement.handoffMachinePlaceholder")}
          value={handoffNode}
          onChange={setHandoffNode}
          options={machines
            .filter(
              (node) =>
                node.platform !== "claude" && node.node_id !== item.node_id,
            )
            .map((node) => ({
              value: node.node_id,
              label: node.responsible_name
                ? `${node.name} · ${node.responsible_name}`
                : node.name,
            }))}
        />
      </Modal>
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
                status={
                  rejected
                    ? "exception"
                    : status === "done"
                    ? "success"
                    : "normal"
                }
                strokeColor={
                  progressTone === "warning"
                    ? "var(--fn-color-warning)"
                    : undefined
                }
              />
              <Steps
                size="small"
                direction="vertical"
                current={
                  status === "done" ? steps.length : steps.indexOf(status)
                }
                status={rejected ? "error" : "process"}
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
                  <Tag
                    color={
                      score.kind === "scorePassed"
                        ? "green"
                        : score.kind === "scorePending"
                        ? "blue"
                        : "red"
                    }
                  >
                    {qualification}
                  </Tag>
                  {score.score_summary && (
                    <p className={styles.requirementText}>
                      {score.score_summary}
                    </p>
                  )}
                  {score.score_suggestions &&
                    score.score_suggestions.length > 0 && (
                      <ul className={styles.requirementFiles}>
                        {score.score_suggestions.map((suggestion) => (
                          <li key={suggestion}>{suggestion}</li>
                        ))}
                      </ul>
                    )}
                </div>
              ) : (
                <span>{t("codexHub.requirement.noScore")}</span>
              )}
              {!score?.score_suggestions?.length && (
                <p className={styles.requirementText}>
                  {t("codexHub.requirement.noScoreAdvice")}
                </p>
              )}
            </>
          ) : panel === "details" ? (
            <>
              <div>
                <strong>{t("codexHub.requirement.content")}</strong>
                <p className={styles.requirementText}>
                  {req.content.split("\n\n【验收条件】\n")[0]}
                </p>
              </div>
              <div>
                <strong>
                  {t("codexHub.requirement.fields.acceptance_criteria")}
                </strong>
                <p className={styles.requirementText}>
                  {acceptanceCriteria(req.content) || missingValue}
                </p>
              </div>
              <div>
                <strong>
                  {t("codexHub.requirement.submittedAttachments")}
                </strong>
                {req.files?.length ? (
                  <ul className={styles.requirementFiles}>
                    {req.files.map((file) => (
                      <li key={file.fileId}>
                        <Button
                          type="link"
                          size="small"
                          onClick={() => setPreview(file)}
                        >
                          {file.fileName}
                        </Button>
                        <Button
                          size="small"
                          onClick={() => void downloadSubmittedFile(file)}
                        >
                          {t("common.download")}
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className={styles.requirementText}>
                    {t("codexHub.requirement.noAttachments")}
                  </p>
                )}
              </div>
            </>
          ) : (
            <>
              <div>
                <strong>{t("codexHub.requirement.acceptanceResult")}</strong>
                {req.delivery?.invalidated && (
                  <Alert
                    type="warning"
                    message={t("codexHub.requirement.deliveryInvalidated")}
                  />
                )}
                <p className={styles.requirementText}>
                  {(decision
                    ? t(`codexHub.requirement.decisions.${decision.decision}`)
                    : null) ||
                    req?.result?.trim() ||
                    t("codexHub.requirement.noAcceptanceResult")}
                </p>
                {decision?.note && (
                  <p className={styles.requirementText}>{decision.note}</p>
                )}
              </div>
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
                  {acceptance?.url || acceptance?.packageUrl ? (
                    <>
                      {acceptance.url && (
                        <a
                          href={acceptance.url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {acceptance.url}
                        </a>
                      )}
                      {acceptance.packageUrl && (
                        <a
                          href={acceptance.packageUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {acceptance.packageUrl}
                        </a>
                      )}
                    </>
                  ) : (
                    t("codexHub.requirement.noReportSource")
                  )}
                </p>
              </div>
              <div>
                <strong>{t("codexHub.requirement.acceptanceDocuments")}</strong>
                {acceptance?.package ? (
                  <Button type="link" onClick={downloadPackage}>
                    {acceptance.package.fileName}
                  </Button>
                ) : (
                  <p className={styles.requirementText}>
                    {t("codexHub.requirement.noAttachments")}
                  </p>
                )}
              </div>
              {acceptance?.note && (
                <p className={styles.requirementText}>{acceptance.note}</p>
              )}
              {canOperate &&
                req.can_accept &&
                req.platform_status === "ReadyForAcceptance" &&
                !decision && (
                  <div>
                    <Input.TextArea
                      aria-label={t("codexHub.requirement.acceptanceNote")}
                      placeholder={t("codexHub.requirement.acceptanceNote")}
                      value={acceptanceNote}
                      onChange={(event) =>
                        setAcceptanceNote(event.target.value)
                      }
                      maxLength={4000}
                    />
                    <Popconfirm
                      title={t("codexHub.requirement.confirmAcceptance")}
                      onConfirm={() => acceptDelivery("passed")}
                    >
                      <Button type="primary" loading={accepting}>
                        {t("codexHub.requirement.acceptPassed")}
                      </Button>
                    </Popconfirm>
                    <Button
                      danger
                      disabled={accepting}
                      onClick={() => acceptDelivery("rejected")}
                    >
                      {t("codexHub.requirement.acceptRejected")}
                    </Button>
                  </div>
                )}
            </>
          )}
        </div>
      )}
      {canOperate && editing && (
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
            onUpdated();
            setEditing(null);
          }}
          canUsePool={false}
        />
      )}
      {preview && (
        <Suspense fallback={<Spin />}>
          <FilePreview
            target={{ path: preview.fileName }}
            loadFile={loadFile}
            onClose={() => setPreview(null)}
          />
        </Suspense>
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
  const [hospital, setHospital] = useState("");
  const hospitalQuery = useDebounce(hospital.trim(), { wait: 300 });
  const [status, setStatus] = useState<CodexRequirementStatus>();
  const [quickFilter, setQuickFilter] = useState<QuickFilter>();
  const { data, loading, error, mutate, refresh } = useRequest(
    () => codexHubApi.listSubmittedRequirements(hospitalQuery),
    { refreshDeps: [hospitalQuery], refreshOnWindowFocus: true },
  );
  useEffect(() => {
    const revisit = () => {
      setPage(1);
      refresh();
    };
    window.addEventListener("codex-requirement-changed", revisit);
    return () =>
      window.removeEventListener("codex-requirement-changed", revisit);
  }, [refresh]);
  const items = data?.items ?? [];
  const filteredItems = items.filter(
    (item) =>
      (!status || item.status === status) &&
      (quickFilter !== "rejected" || item.status === "rejected") &&
      (quickFilter !== "notQualified" || item.score_passed === false),
  );
  const hasFilters = !!(hospitalQuery || status || quickFilter);
  const { data: machines } = useRequest(codexHubApi.listBots, {
    ready: scope === "mySubmitted" && items.length > 0,
    refreshOnWindowFocus: true,
  });
  const currentPage = Math.min(
    page,
    Math.max(1, Math.ceil(filteredItems.length / PAGE_SIZE)),
  );
  const offset = (currentPage - 1) * PAGE_SIZE;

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
      {scope === "mySubmitted" && (
        <div className={styles.requirementFilters}>
          <Input
            aria-label={t("codexHub.requirement.hospital")}
            placeholder={t("codexHub.requirement.hospital")}
            size="small"
            allowClear
            maxLength={200}
            value={hospital}
            onChange={(event) => {
              setHospital(event.target.value);
              setPage(1);
            }}
          />
          <Select<CodexRequirementStatus>
            aria-label={t("codexHub.requirement.progress")}
            placeholder={t("codexHub.requirement.progress")}
            size="small"
            allowClear
            popupMatchSelectWidth={false}
            value={status}
            options={FLOW.map((value) => ({
              value,
              label: t(`codexHub.requirement.statuses.${value}`),
            }))}
            onChange={(next) => {
              setStatus(next);
              if (next && quickFilter === "rejected") setQuickFilter(undefined);
              setPage(1);
            }}
          />
          <Select<QuickFilter>
            aria-label={t("codexHub.requirement.status")}
            placeholder={t("codexHub.requirement.status")}
            size="small"
            allowClear
            popupMatchSelectWidth={false}
            value={quickFilter}
            options={[
              {
                value: "rejected",
                label: t("codexHub.requirement.statuses.rejected"),
              },
              {
                value: "notQualified",
                label: t("codexHub.requirement.notQualified"),
              },
            ]}
            onChange={(next) => {
              setQuickFilter(next);
              if (next === "rejected") setStatus(undefined);
              setPage(1);
            }}
          />
        </div>
      )}
      <div className={styles.taskList}>
        {scope === "myAssigned" ? (
          <>
            <RequirementHandoffs onOpen={onOpen} />
            <AssignedRequirements onOpen={onOpen} />
          </>
        ) : (loading && !data) || hospitalQuery !== hospital.trim() ? (
          <Spin size="small" />
        ) : error ? (
          <Alert
            type="warning"
            message={t("codexHub.requirement.submissionsUnavailable")}
          />
        ) : filteredItems.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t(
              hasFilters
                ? "resourceAudience.empty"
                : "codexHub.requirement.noSubmissions",
            )}
          />
        ) : (
          <>
            {filteredItems.slice(offset, offset + PAGE_SIZE).map((item) => (
              <RequirementCard
                key={item.requirement_id}
                item={item}
                timeZone={timeZone}
                selected={selectedThreadId === item.thread_id}
                canOperate={
                  machines?.some(
                    (node) =>
                      node.node_id === item.node_id &&
                      node.access === "operate",
                  ) ?? false
                }
                onOpen={onOpen}
                onUpdated={refresh}
                onWithdrawn={(id) => {
                  mutate(
                    (current) =>
                      current && {
                        ...current,
                        items: current.items.filter(
                          (entry) => entry.requirement_id !== id,
                        ),
                      },
                  );
                  setPage(
                    Math.min(
                      currentPage,
                      Math.max(
                        1,
                        Math.ceil((filteredItems.length - 1) / PAGE_SIZE),
                      ),
                    ),
                  );
                }}
                machines={machines ?? []}
              />
            ))}
            {filteredItems.length > PAGE_SIZE && (
              <Pagination
                simple
                size="small"
                current={currentPage}
                pageSize={PAGE_SIZE}
                total={filteredItems.length}
                onChange={setPage}
              />
            )}
          </>
        )}
      </div>
    </>
  );
}
