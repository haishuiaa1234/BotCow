import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useState,
  type MouseEvent,
} from "react";
import {
  Alert,
  Button,
  Empty,
  Input,
  Modal,
  Pagination,
  Popconfirm,
  Popover,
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
  Gauge,
  MoreHorizontal,
  Pencil,
  Send,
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
import { imApi, type ImContact } from "../../api/modules/im";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { message } from "../../utils/antdMessage";
import { copyText } from "../../utils/copyText";
import { saveBlobAsFile } from "../../utils/saveBlobAsFile";
import { apiErrorMessage } from "../../utils/apiError";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { codexChatPath } from "../Codex/codexChat";
import RequirementSubmitModal from "../Codex/RequirementSubmitModal";
import AssignedRequirements from "./AssignedRequirements";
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
  const [retryingScore, setRetryingScore] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffNode, setHandoffNode] = useState<string>();
  const [handoffLoading, setHandoffLoading] = useState(false);
  const [handoffError, setHandoffError] = useState("");
  const [accepting, setAccepting] = useState(false);
  const [acceptanceNote, setAcceptanceNote] = useState("");
  const [wecomSending, setWecomSending] = useState(false);
  const [wecomPickerOpen, setWecomPickerOpen] = useState(false);
  const [wecomContacts, setWecomContacts] = useState<ImContact[]>([]);
  const [selectedWecomIds, setSelectedWecomIds] = useState<string[]>([]);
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

  const retryScore = async () => {
    if (!canOperate || retryingScore) return;
    setRetryingScore(true);
    cancel();
    try {
      const updated = await codexHubApi.retryRequirementScore(
        item.node_id,
        item.thread_id,
      );
      if (updated) mutate(updated);
      onUpdated();
      message.success(t("codexHub.requirement.scoreRetryQueued"));
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
    } finally {
      refresh();
      setRetryingScore(false);
    }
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
    setHandoffError("");
    let current = req;
    try {
      if (itemHandlingMode !== "manual") {
        const handling = await codexHubApi.setRequirementHandlingMode(
          item.node_id,
          item.thread_id,
          "manual",
        );
        if (handling) {
          current = handling;
          mutate(handling);
        }
      }
      const updated = await codexHubApi.handoffRequirement(
        item.node_id,
        item.thread_id,
        { target_node_id: handoffNode },
      );
      if (current) mutate({ ...current, handoff_request: updated });
      setHandoffOpen(false);
      onUpdated();
      message.success(t("codexHub.requirement.handoffSaved"));
    } catch (err) {
      setHandoffError(apiErrorMessage(err, t("codexHub.failed"), t));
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

  const sendRejectionToWecom = async (explicitIds?: string[]) => {
    if (wecomSending) return;
    setWecomSending(true);
    try {
      const contacts =
        wecomContacts.length > 0 ? wecomContacts : await imApi.contacts();
      if (wecomContacts.length === 0) setWecomContacts(contacts);

      let targetIds = explicitIds?.filter(Boolean) ?? [];
      if (targetIds.length === 0) {
        const candidates = [req?.created_by, req?.owner, req?.developer]
          .map((v) => (v || "").trim().toLowerCase())
          .filter(Boolean);
        targetIds = contacts
          .filter((c) => {
            const uname = c.username.trim().toLowerCase();
            const dname = (c.display_name || "").trim().toLowerCase();
            return candidates.some((cand) => cand === uname || cand === dname);
          })
          .map((c) => c.im_user_id);
      }

      if (targetIds.length === 0) {
        setWecomPickerOpen(true);
        return;
      }

      const existing = await imApi
        .findDiscussion("codex_collaboration", item.thread_id)
        .catch(() => null);
      const discussion =
        existing ??
        (await imApi.startDiscussion({
          kind: "codex_collaboration",
          title: `${item.number} ${title}`.slice(0, 60),
          thread_id: item.thread_id,
          node_id: item.node_id,
          member_user_ids: [],
        }));

      const noteText =
        (decision?.note || "").trim() ||
        acceptanceNote.trim() ||
        (req?.result || "").trim();
      const summary = [
        `【需求验收不通过】${item.number} ${title}`,
        noteText ? `异常原因：${noteText}` : "请查看需求详情并跟进处理。",
      ].join("\n");

      const res = await imApi.notifyWecomMentions({
        mentioned_im_user_ids: Array.from(new Set(targetIds)),
        target_kind: "group",
        target_id: discussion.group_id,
        target_label: discussion.title,
        message_text: summary,
        node_id: item.node_id,
      });
      setWecomPickerOpen(false);
      if (res.notified.length > 0) {
        message.success(
          t("codexHub.requirement.notifyWecomSent", {
            count: res.notified.length,
          }),
        );
      } else {
        message.warning(t("codexHub.requirement.notifyWecomNoRecipient"));
      }
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
    } finally {
      setWecomSending(false);
    }
  };

  const handleCardClick = (event: MouseEvent<HTMLElement>) => {
    if (!onOpen) return;
    const target = event.target as HTMLElement | null;
    if (
      target?.closest(
        'a, button, input, textarea, select, label, [role="button"], .octop-popover, .ant-popover, .octop-modal, .ant-modal',
      )
    ) {
      return;
    }
    onOpen(item.node_id, item.thread_id);
  };

  return (
    <article
      className={styles.requirementCard}
      data-selected={selected || undefined}
      data-clickable={onOpen ? "true" : undefined}
      data-attention={rejected || failedScore || undefined}
      onClick={handleCardClick}
    >
      <div className={styles.requirementHead}>
        <Link
          to={codexChatPath(item.node_id, item.thread_id)}
          className={styles.requirementTitleBlock}
          title={title}
          aria-current={selected ? "true" : undefined}
          onClick={(event) => {
            if (!onOpen) return;
            event.preventDefault();
            onOpen(item.node_id, item.thread_id);
          }}
        >
          <span className={styles.requirementTitle}>{title}</span>
        </Link>
        <Button
          size="small"
          type={panel === "details" ? "primary" : "text"}
          className={styles.requirementDetailToggle}
          aria-expanded={panel === "details"}
          aria-controls={panel === "details" ? detailId : undefined}
          onClick={() =>
            setPanel((current) => (current === "details" ? null : "details"))
          }
        >
          {t("codexHub.requirement.viewDetails")}
        </Button>
      </div>
      <dl className={styles.requirementInlineMeta}>
        <div className={styles.requirementMetaItem}>
          <dt className={styles.srOnly}>#</dt>
          <dd className={styles.taskMeta}>{item.number}</dd>
        </div>
        <Tag
          color={itemHandlingMode === "manual" ? "orange" : "blue"}
          className={styles.requirementModeTag}
        >
          {t(
            itemHandlingMode === "manual"
              ? "codexHub.requirement.manualHandling"
              : "codexHub.requirement.agentHandling",
          )}
        </Tag>
        <div className={styles.requirementMetaItem}>
          <dt>{t("codexHub.requirement.hospital")}</dt>
          <dd>{hospital ?? missingValue}</dd>
        </div>
        <div className={styles.requirementMetaItem}>
          <dt>{t("codexHub.requirement.createdBy")}</dt>
          <dd>{req?.created_by ?? missingValue}</dd>
        </div>
        <div className={styles.requirementMetaItem}>
          <dt>{t("codexHub.requirement.owner")}</dt>
          <dd>
            {req?.owner ??
              req?.developer ??
              t("codexHub.requirement.unassigned")}
          </dd>
        </div>
      </dl>
      <div className={styles.requirementFooterBar}>
        <div className={styles.requirementStatusGroup}>
          {actions.map(({ key, icon: Icon, label, summary, danger, tone }) => (
            <Button
              key={key}
              size="small"
              type={panel === key && !tone ? "primary" : "default"}
              danger={danger}
              data-tone={tone}
              className={styles.requirementStatusPill}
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
          <Button
            size="small"
            type={panel === "acceptance" ? "primary" : "default"}
            className={styles.requirementStatusPill}
            icon={<ClipboardCheck size={12} />}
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
        </div>
        {canOperate && (
          <div className={styles.requirementCommandGroup}>
            <Button
              size="small"
              type="text"
              className={styles.requirementEditBtn}
              icon={<Pencil size={13} />}
              disabled={!req || withdrawing}
              onClick={() => setEditing(req ?? null)}
            >
              {t("codexHub.requirement.update")}
            </Button>
            <Popover
              trigger="click"
              placement="bottomRight"
              content={
                <div className={styles.requirementMoreMenu}>
                  {req?.can_accept && status !== "withdrawn" && (
                    <>
                      {!req.handoff?.target_thread_id &&
                        ![
                          "accepted",
                          "pending",
                          "preparing",
                          "failed",
                        ].includes(req.handoff_request?.status ?? "") && (
                          <Button
                            size="small"
                            type="text"
                            block
                            onClick={() => {
                              setHandoffNode(undefined);
                              setHandoffError("");
                              setHandoffOpen(true);
                            }}
                          >
                            {t("codexHub.requirement.manualHandling")}
                          </Button>
                        )}
                      {itemHandlingMode === "manual" && (
                        <Popconfirm
                          title={t("codexHub.requirement.confirmAgentHandling")}
                          okText={t("common.confirm")}
                          cancelText={t("common.cancel")}
                          okButtonProps={{ loading: changingHandling }}
                          onConfirm={changeHandling}
                        >
                          <Button
                            size="small"
                            type="text"
                            block
                            loading={changingHandling}
                          >
                            {t("codexHub.requirement.returnToAgent")}
                          </Button>
                        </Popconfirm>
                      )}
                    </>
                  )}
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
                      type="text"
                      danger
                      block
                      icon={<Undo2 size={13} />}
                      loading={withdrawing}
                    >
                      {t("codexHub.requirement.withdraw")}
                    </Button>
                  </Popconfirm>
                </div>
              }
            >
              <Button
                size="small"
                type="text"
                className={styles.requirementMoreBtn}
                icon={<MoreHorizontal size={14} />}
                aria-label={t("common.more")}
              />
            </Popover>
          </div>
        )}
      </div>
      {req?.handoff?.target_thread_id && (
        <Alert
          type="info"
          className={styles.requirementHandoffBanner}
          message={t("codexHub.requirement.handoffTarget", {
            machine: req.handoff.target_node_name ?? req.handoff.target_node_id,
          })}
          action={
            <Button
              size="small"
              type="link"
              className={styles.requirementHandoffAction}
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
            className={styles.requirementHandoffBanner}
            message={t(
              `codexHub.requirement.transferStates.${req.handoff_request.status}`,
            )}
            description={req.handoff_request.target_node_name}
            action={
              req.can_accept &&
              ["pending", "failed"].includes(req.handoff_request.status) ? (
                <Button
                  size="small"
                  type="link"
                  className={styles.requirementHandoffAction}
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
        title={t("codexHub.requirement.manualHandlingMachineTitle")}
        okText={t("codexHub.requirement.manualHandlingConfirm")}
        cancelText={t("common.cancel")}
        confirmLoading={handoffLoading}
        okButtonProps={{ disabled: !handoffNode || handoffLoading }}
        cancelButtonProps={{ disabled: handoffLoading }}
        closable={!handoffLoading}
        maskClosable={!handoffLoading}
        keyboard={!handoffLoading}
        onOk={handoff}
        onCancel={() => setHandoffOpen(false)}
      >
        <p>{t("codexHub.requirement.confirmManualHandling")}</p>
        <p>{t("codexHub.requirement.transferRequestHint")}</p>
        {handoffError && <Alert type="error" message={handoffError} />}
        <Select
          style={{ width: "100%" }}
          placeholder={t("codexHub.requirement.handoffMachinePlaceholder")}
          value={handoffNode}
          disabled={handoffLoading}
          aria-label={t("codexHub.requirement.handoffMachinePlaceholder")}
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
                  <div className={styles.requirementScoreHeader}>
                    <div>
                      {score.score != null && (
                        <strong>
                          {t("codexHub.requirement.score", {
                            score: score.score,
                          })}{" "}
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
                    </div>
                    {!!score.score_suggestions?.length && (
                      <Button
                        size="small"
                        onClick={async () => {
                          const ok = await copyText(
                            score.score_suggestions!.join("\n"),
                          );
                          message[ok ? "success" : "error"](
                            t(ok ? "common.copied" : "common.copyFailed"),
                          );
                        }}
                      >
                        {t("codexHub.requirement.copyScoreSuggestions")}
                      </Button>
                    )}
                  </div>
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
              {canOperate &&
                req?.can_accept &&
                score?.kind === "scoreFailed" &&
                req.platform_status === "Scoring" && (
                  <Button
                    size="small"
                    loading={retryingScore}
                    onClick={() => void retryScore()}
                  >
                    {t("codexHub.requirement.retryScore")}
                  </Button>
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
                {(decision?.decision === "rejected" || rejected) && (
                  <div style={{ marginTop: 8 }}>
                    <Popover
                      open={wecomPickerOpen}
                      onOpenChange={setWecomPickerOpen}
                      trigger="click"
                      title={t(
                        "codexHub.requirement.notifyWecomSelectRecipient",
                      )}
                      content={
                        <div style={{ width: 260, display: "grid", gap: 8 }}>
                          <Select
                            mode="multiple"
                            style={{ width: "100%" }}
                            placeholder={t(
                              "codexHub.requirement.notifyWecomSelectRecipient",
                            )}
                            value={selectedWecomIds}
                            onChange={setSelectedWecomIds}
                            options={wecomContacts.map((c) => ({
                              value: c.im_user_id,
                              label: c.display_name
                                ? `${c.display_name} (${c.username})`
                                : c.username,
                            }))}
                            showSearch
                            optionFilterProp="label"
                          />
                          <Button
                            type="primary"
                            size="small"
                            loading={wecomSending}
                            disabled={selectedWecomIds.length === 0}
                            onClick={() =>
                              void sendRejectionToWecom(selectedWecomIds)
                            }
                          >
                            {t("codexHub.requirement.notifyWecomSend")}
                          </Button>
                        </div>
                      }
                    >
                      <Button
                        size="small"
                        icon={<Send size={13} />}
                        loading={wecomSending}
                        onClick={() => void sendRejectionToWecom()}
                      >
                        {t("codexHub.requirement.notifyWecomRejection")}
                      </Button>
                    </Popover>
                  </div>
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
          <AssignedRequirements
            selectedThreadId={selectedThreadId}
            onOpen={onOpen}
          />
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
