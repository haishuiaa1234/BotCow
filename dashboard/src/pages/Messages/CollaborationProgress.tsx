import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Alert, Badge, Empty, Pagination, Segmented, Spin } from "antd";
import { useRequest } from "ahooks";
import { Bell, ClipboardList, ListChecks, Share2, Wrench } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { openBotTask } from "../Codex/codexChat";
import type { AssignedTask } from "../../api/modules/taskCenter";
import {
  imApi,
  type ExpertTurn,
  type ImDiscussion,
} from "../../api/modules/im";
import { responsibleApi } from "../../api/modules/taskCenter";
import { sessionSharingApi } from "../../api/modules/sessionSharing";
import { AssignedConversation } from "../TaskCenter/Assigned";
import { useMentions } from "../../context/ImMentionsContext";
import MessageCenter from "./MessageCenter";
import RequirementCenter from "./RequirementCenter";
import ShareRequestPanel from "./ShareRequestPanel";
import type { GroupAnswerTarget } from "./taskNavigation";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import {
  formatServerDateTime,
  formatServerYmd,
} from "../../utils/formatMessageTime";
import styles from "./index.module.less";

const PAGE_SIZE = 10;

type Props = {
  myTools?: ReactNode;
  mode?: "codex" | "chat";
  nodeId?: string;
  threadId: string | null;
  discussion?: ImDiscussion;
  experts: ExpertTurn[][];
  onExpert?: (turn: ExpertTurn) => void;
  onGroup?: (target: GroupAnswerTarget) => void;
  onOpenThread?: (
    nodeId: string,
    threadId: string,
    focusMessageId?: string,
  ) => void;
  selectedCard?: string | null;
  onSelectCard?: (key: string) => void;
};

type Scope = "mine" | "node" | "session";
type View = "requirements" | "tasks" | "messages" | "tools" | "requests";
type TaskQuickFilter = "all" | "running" | "failed";

function isRunningTaskStatus(status: string): boolean {
  return ["running", "command", "thinking", "queued", "pending"].includes(
    status,
  );
}

function isFailedTaskStatus(status: string): boolean {
  return ["failed", "error"].includes(status);
}

function formatDuration(
  start?: number | null,
  end?: number | null,
): string | null {
  if (start == null || end == null || end < start) return null;
  const totalSec = Math.round(end - start);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

/** Task progress and the message center beside a conversation. */
export default function CollaborationProgress(props: Props) {
  const { t } = useTranslation();
  const mode = props.mode ?? "codex";
  const [view, setView] = useState<View>(
    mode === "codex" ? "requirements" : "tasks",
  );
  const [scope, setScope] = useState<Scope>("session");
  const [selectedCard, setSelectedCard] = useState<string | null>(null);
  useEffect(() => {
    setSelectedCard(null);
  }, [props.nodeId]);
  const mentions = useMentions();
  const { data: shareRequests, refresh: refreshShareRequests } = useRequest(
    async () => {
      if (
        mode !== "codex" ||
        typeof sessionSharingApi?.requests !== "function"
      ) {
        return [];
      }
      return sessionSharingApi.requests().catch(() => []);
    },
    {
      refreshDeps: [mode],
      pollingInterval: 10_000,
      pollingWhenHidden: false,
    },
  );
  const pendingShareCount = (shareRequests ?? []).filter(
    (r) => r.resource_id && r.session_kind !== "agent",
  ).length;
  const title = t("codexHub.collaboration.progress.title");
  return (
    <aside
      className={`${styles.taskPanel} ${
        mode === "codex" ? styles.codexTaskPanel : ""
      }`}
      aria-label={title}
    >
      <div className={styles.dockHead}>
        <Segmented<View>
          size="small"
          block
          className={styles.panelTabs}
          value={view}
          onChange={setView}
          options={[
            {
              value: "requirements",
              label: (
                <span className={styles.panelTab}>
                  <ClipboardList size={14} />
                  {t("codexHub.requirement.centerTitle")}
                </span>
              ),
            },
            {
              value: "tasks",
              label: (
                <span className={styles.panelTab}>
                  <ListChecks size={14} />
                  {title}
                </span>
              ),
            },
            {
              value: "messages",
              label: (
                <span className={styles.panelTab}>
                  <Bell size={14} />
                  {t("messageCenter.title")}
                  {mentions.unread > 0 && (
                    <Badge
                      size="small"
                      count={mentions.unread}
                      title={t("messageCenter.unreadCount", {
                        count: mentions.unread,
                      })}
                    />
                  )}
                </span>
              ),
            },
            ...(mode === "codex" && props.myTools
              ? [
                  {
                    value: "tools" as const,
                    label: (
                      <span className={styles.panelTab}>
                        <Wrench size={14} />
                        {t("toolDevelopment.mine")}
                      </span>
                    ),
                  },
                ]
              : []),
            ...(mode === "codex"
              ? [
                  {
                    value: "requests" as const,
                    label: (
                      <span className={styles.panelTab}>
                        <Share2 size={14} />
                        {t("sessionSharing.requests")}
                        {pendingShareCount > 0 && (
                          <Badge size="small" count={pendingShareCount} />
                        )}
                      </span>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </div>
      {view === "requirements" ? (
        <RequirementCenter
          selectedThreadId={
            selectedCard?.startsWith("requirement:")
              ? selectedCard.slice(12)
              : props.threadId
          }
          onOpen={(_nodeId, selectedThreadId) => {
            setSelectedCard(`requirement:${selectedThreadId}`);
            props.onOpenThread?.(_nodeId, selectedThreadId);
          }}
        />
      ) : view === "tasks" ? (
        <>
          {mode === "codex" && (
            <div className={styles.taskScopes}>
              <Segmented<Scope>
                className={styles.panelTabs}
                size="small"
                block
                value={scope}
                onChange={setScope}
                options={(["mine", "node", "session"] as const).map(
                  (value) => ({
                    value,
                    label: t("codexHub.collaboration.progress.scope." + value),
                  }),
                )}
              />
            </div>
          )}
          <div className={styles.taskList}>
            {scope !== "session" && mode === "codex" && props.nodeId ? (
              <ScopedTasks
                scope={scope}
                nodeId={props.nodeId}
                onOpenThread={props.onOpenThread}
                selectedCard={selectedCard}
                onSelectCard={setSelectedCard}
              />
            ) : (
              <SessionTasks
                {...props}
                selectedCard={selectedCard}
                onSelectCard={setSelectedCard}
              />
            )}
          </div>
        </>
      ) : view === "requests" ? (
        <ShareRequestPanel onChanged={refreshShareRequests} />
      ) : view === "tools" ? (
        props.myTools
      ) : (
        <div className={styles.taskList}>
          <MessageCenter
            mentions={mentions}
            selectedMessageId={
              selectedCard?.startsWith("message:")
                ? selectedCard.slice(8)
                : selectedCard?.startsWith("shared:")
                ? selectedCard
                : null
            }
            onSelectMessage={(id) =>
              setSelectedCard(id.startsWith("shared:") ? id : `message:${id}`)
            }
            onOpenThread={props.onOpenThread}
          />
        </div>
      )}
    </aside>
  );
}

/** A task row with its recipient, request, status, and timestamps. */
function TaskRow({
  recipient,
  question,
  status,
  times,
  open,
  steps,
  asker,
  selected = false,
}: {
  recipient: string;
  question: string;
  status: string;
  times: { created_at?: number | null; completed_at?: number | null };
  open: () => void;
  steps?: string;
  asker?: string | null;
  selected?: boolean;
}) {
  const { t } = useTranslation();
  const timeZone = useServerTimezone();
  const clock = useMemo(
    () =>
      new Intl.DateTimeFormat(undefined, {
        timeZone,
        hourCycle: "h23",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
    [timeZone],
  );
  function timestamp(seconds: number) {
    const date = new Date(seconds * 1000);
    const full = formatServerDateTime(seconds, timeZone);
    return (
      <time dateTime={date.toISOString()} title={full} aria-label={full}>
        {clock.format(date)}
      </time>
    );
  }
  const mention = recipient.startsWith("@") ? recipient : `@${recipient}`;
  const askerLabel = `${t("taskCenter.asker")}: ${
    asker || t("codexHub.collaboration.progress.unrecorded")
  }`;
  const dates = new Set(
    [times.created_at, times.completed_at]
      .filter((value): value is number => value != null)
      .map((value) => formatServerYmd(value * 1000, timeZone)),
  );
  const duration = formatDuration(times.created_at, times.completed_at);
  return (
    <button
      type="button"
      className={`${styles.taskRow} ${selected ? styles.taskRowSelected : ""}`}
      data-status={status}
      onClick={open}
      title={`${mention} · ${question}`}
    >
      <span className={styles.taskActors}>
        <span className={styles.taskRecipient}>{mention}</span>
        <span className={styles.taskAsker} title={askerLabel}>
          {askerLabel}
        </span>
      </span>
      <span className={styles.taskStatus} data-status={status}>
        {t("codexHub.collaboration.progress." + status)}
        {steps && " " + steps}
      </span>
      <span className={`${styles.taskTitle} ${styles.taskQuestion}`}>
        {question}
      </span>
      <span className={styles.taskDetails}>
        <span>
          {t("codexHub.collaboration.progress.askedAt")}{" "}
          {times.created_at == null
            ? t("codexHub.collaboration.progress.unrecorded")
            : timestamp(times.created_at)}
        </span>
        <span>
          {t("codexHub.collaboration.progress.completedAt")}{" "}
          {times.completed_at != null
            ? timestamp(times.completed_at)
            : status === "completed"
            ? t("codexHub.collaboration.progress.unrecorded")
            : "—"}
        </span>
        {duration && <span className={styles.taskDuration}>{duration}</span>}
        {dates.size > 0 && <span>{Array.from(dates).join(" → ")}</span>}
      </span>
    </button>
  );
}

function TaskQuickFilterBar({
  value,
  onChange,
  runningCount,
  failedCount,
}: {
  value: TaskQuickFilter;
  onChange: (next: TaskQuickFilter) => void;
  runningCount: number;
  failedCount: number;
}) {
  const { t } = useTranslation();
  if (runningCount === 0 && failedCount === 0 && value === "all") return null;
  return (
    <div className={styles.dockFilterChips}>
      <button
        type="button"
        className={styles.dockFilterChip}
        data-active={value === "all" || undefined}
        onClick={() => onChange("all")}
      >
        {t("messageCenter.filterAll")}
      </button>
      {(runningCount > 0 || value === "running") && (
        <button
          type="button"
          className={styles.dockFilterChip}
          data-active={value === "running" || undefined}
          onClick={() => onChange("running")}
        >
          {t("messageCenter.filterRunning")} ({runningCount})
        </button>
      )}
      {(failedCount > 0 || value === "failed") && (
        <button
          type="button"
          className={styles.dockFilterChip}
          data-active={value === "failed" || undefined}
          onClick={() => onChange("failed")}
        >
          {t("messageCenter.filterFailed")} ({failedCount})
        </button>
      )}
    </div>
  );
}

/** Assigned and machine tasks open the task's conversation in a dialog. */
function ScopedTasks({
  scope,
  nodeId,
  onOpenThread,
  selectedCard,
  onSelectCard,
}: {
  scope: Exclude<Scope, "session">;
  nodeId: string;
  onOpenThread?: (
    nodeId: string,
    threadId: string,
    focusMessageId?: string,
  ) => void;
  selectedCard?: string | null;
  onSelectCard?: (key: string) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<TaskQuickFilter>("all");
  const [open, setOpen] = useState<string>();
  const { data, error, refresh } = useRequest(
    () =>
      scope === "mine"
        ? responsibleApi.tasks(page, PAGE_SIZE)
        : responsibleApi.nodeTasks(nodeId, page, PAGE_SIZE),
    {
      refreshDeps: [scope, nodeId, page],
      pollingInterval: 5000,
      pollingWhenHidden: false,
    },
  );
  function openTask(task: AssignedTask) {
    onSelectCard?.(`task:${task.task_id}`);
    if (task.node_id && task.thread_id) {
      if (onOpenThread) {
        onOpenThread(task.node_id, task.thread_id);
        return;
      }
      void openBotTask(task.node_id, task.thread_id, task.source, navigate);
    } else {
      setOpen(task.task_id);
    }
  }
  const items = data?.items ?? [];
  const runningCount = items.filter((item) =>
    isRunningTaskStatus(item.status),
  ).length;
  const failedCount = items.filter((item) =>
    isFailedTaskStatus(item.status),
  ).length;
  const filteredItems = items.filter((item) =>
    statusFilter === "running"
      ? isRunningTaskStatus(item.status)
      : statusFilter === "failed"
      ? isFailedTaskStatus(item.status)
      : true,
  );
  return (
    <>
      <TaskQuickFilterBar
        value={statusFilter}
        onChange={setStatusFilter}
        runningCount={runningCount}
        failedCount={failedCount}
      />
      {filteredItems.map((task) => (
        <TaskRow
          key={task.task_id}
          recipient={task.target_name}
          question={
            task.source_restricted
              ? t("sessionSharing.noAccess")
              : task.question
          }
          status={task.status}
          times={task}
          open={() => openTask(task)}
          selected={selectedCard === `task:${task.task_id}`}
          asker={task.asker_name}
        />
      ))}
      {error ? (
        <Alert
          type="warning"
          message={t("codexHub.collaboration.progress.loadFailed")}
        />
      ) : !data ? (
        <Spin size="small" />
      ) : (
        data.total === 0 && (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t(
              scope === "mine"
                ? "taskCenter.noAssigned"
                : "codexHub.collaboration.progress.empty",
            )}
          />
        )
      )}
      {(data?.total ?? 0) > PAGE_SIZE && (
        <Pagination
          size="small"
          current={page}
          pageSize={PAGE_SIZE}
          total={data?.total}
          showSizeChanger={false}
          onChange={setPage}
        />
      )}
      {open && (
        <AssignedConversation
          key={open}
          id={open}
          nodeId={scope === "node" ? nodeId : undefined}
          close={() => {
            setOpen(undefined);
            refresh();
          }}
        />
      )}
    </>
  );
}

/** The private @ cards and group requests of the current chat. */
function SessionTasks({
  nodeId,
  threadId,
  discussion,
  mode,
  experts,
  onExpert,
  onGroup,
  selectedCard,
  onSelectCard,
}: Props) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const privateTurns = [...experts]
    .reverse()
    .flatMap((group) =>
      [...group].sort(
        (a, b) => b.turn_index - a.turn_index || a.position - b.position,
      ),
    );
  const offset = (page - 1) * PAGE_SIZE;
  const visible = privateTurns.slice(offset, offset + PAGE_SIZE);
  const limit = PAGE_SIZE - visible.length;
  const skip = Math.max(0, offset - privateTurns.length);
  const [snapshot, setSnapshot] = useState<{
    key: string;
    room: ImDiscussion | null;
    data: Awaited<ReturnType<typeof imApi.collaborationTasks>>;
  }>();
  const [failed, setFailed] = useState("");
  const discussionKind =
    mode === "chat" ? "chat_collaboration" : "codex_collaboration";
  const key = JSON.stringify([
    discussionKind,
    nodeId,
    threadId,
    discussion?.discussion_id,
    limit,
    skip,
  ]);
  useEffect(() => {
    if (!threadId) return;
    const thread = threadId;
    const controller = new AbortController();
    let room = discussion ?? null;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        room ??= await imApi.findDiscussion(discussionKind, thread);
        if (nodeId && room?.node_id && room.node_id !== nodeId) room = null;
        if (controller.signal.aborted) return;
        const data = room
          ? await imApi.collaborationTasks(
              room.discussion_id,
              limit,
              skip,
              controller.signal,
            )
          : { total: 0, completed: 0, tasks: [] };
        if (!controller.signal.aborted) {
          setSnapshot({ key, room, data });
          setFailed("");
        }
      } catch {
        if (!controller.signal.aborted) {
          setSnapshot(undefined);
          setFailed(key);
        }
      } finally {
        if (!controller.signal.aborted) {
          timer = setTimeout(refresh, room ? 2500 : 10000);
        }
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [nodeId, threadId, discussion, discussionKind, key, limit, skip]);
  const current = snapshot?.key === key ? snapshot : undefined;
  const total = privateTurns.length + (current?.data.total ?? 0);
  const [statusFilter, setStatusFilter] = useState<TaskQuickFilter>("all");
  const groupTasks = current?.data.tasks ?? [];
  const runningCount =
    visible.filter((turn) => isRunningTaskStatus(turn.status)).length +
    groupTasks.filter((task) => isRunningTaskStatus(task.status)).length;
  const failedCount =
    visible.filter((turn) => isFailedTaskStatus(turn.status)).length +
    groupTasks.filter((task) => isFailedTaskStatus(task.status)).length;
  const matchesFilter = (st: string) =>
    statusFilter === "running"
      ? isRunningTaskStatus(st)
      : statusFilter === "failed"
      ? isFailedTaskStatus(st)
      : true;
  return (
    <>
      <TaskQuickFilterBar
        value={statusFilter}
        onChange={setStatusFilter}
        runningCount={runningCount}
        failedCount={failedCount}
      />
      {visible
        .filter((turn) => matchesFilter(turn.status))
        .map((turn) => (
          <TaskRow
            key={JSON.stringify([
              turn.question_id,
              turn.agent_id,
              turn.turn_index,
            ])}
            recipient={turn.name}
            asker={turn.author_name ?? turn.asker_name}
            question={turn.question}
            status={turn.status}
            times={turn}
            open={() => {
              onSelectCard?.(
                `expert:${turn.question_id}:${turn.agent_id}:${turn.turn_index}`,
              );
              onExpert?.(turn);
            }}
            selected={
              selectedCard ===
              `expert:${turn.question_id}:${turn.agent_id}:${turn.turn_index}`
            }
          />
        ))}
      {groupTasks
        .filter((task) => matchesFilter(task.status))
        .map((task) => (
          <TaskRow
            key={task.task_id}
            recipient={task.recipient}
            asker={task.asker_name}
            question={task.instruction}
            status={task.status}
            times={task}
            open={() => {
              onSelectCard?.(`task:${task.task_id}`);
              if (current?.room) onGroup?.({ task, room: current.room });
            }}
            selected={selectedCard === `task:${task.task_id}`}
            steps={
              task.steps_total
                ? `${task.steps_done}/${task.steps_total}`
                : undefined
            }
          />
        ))}
      {failed === key ? (
        <Alert
          type="warning"
          message={t("codexHub.collaboration.progress.loadFailed")}
        />
      ) : !current && threadId ? (
        <Spin size="small" />
      ) : (
        total === 0 && (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t("codexHub.collaboration.progress.empty")}
          />
        )
      )}
      {total > PAGE_SIZE && (
        <Pagination
          size="small"
          current={page}
          pageSize={PAGE_SIZE}
          total={total}
          showSizeChanger={false}
          onChange={setPage}
        />
      )}
    </>
  );
}
