import { useEffect, useMemo, useState } from "react";
import { Alert, Empty, Pagination, Spin, Typography } from "antd";
import { ListChecks } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  imApi,
  type ExpertTurn,
  type ImDiscussion,
} from "../../api/modules/im";
import type { GroupAnswerTarget } from "./taskNavigation";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import {
  formatServerDateTime,
  formatServerYmd,
} from "../../utils/formatMessageTime";
import styles from "./index.module.less";

const PAGE_SIZE = 10;

export default function CollaborationProgress({
  nodeId,
  threadId,
  discussion,
  experts,
  onExpert,
  onGroup,
}: {
  nodeId: string;
  threadId: string | null;
  discussion?: ImDiscussion;
  experts: ExpertTurn[][];
  onExpert: (turn: ExpertTurn) => void;
  onGroup: (target: GroupAnswerTarget) => void;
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
  const key = JSON.stringify([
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
        room ??= await imApi.findDiscussion("codex_collaboration", thread);
        if (room?.node_id && room.node_id !== nodeId) room = null;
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
        if (!controller.signal.aborted)
          timer = setTimeout(refresh, room ? 2500 : 10000);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [nodeId, threadId, discussion, key, limit, skip]);
  const current = snapshot?.key === key ? snapshot : undefined;
  const total = privateTurns.length + (current?.data.total ?? 0);
  const title = t("codexHub.collaboration.progress.title");
  function timestamp(seconds: number) {
    const date = new Date(seconds * 1000);
    const full = formatServerDateTime(seconds, timeZone);
    return (
      <time dateTime={date.toISOString()} title={full} aria-label={full}>
        {clock.format(date)}
      </time>
    );
  }
  function row(
    id: string,
    recipient: string,
    question: string,
    status: string,
    times: { created_at?: number | null; completed_at?: number | null },
    open: () => void,
    steps?: string,
  ) {
    const label = `${recipient} · ${question}`;
    const dates = new Set(
      [times.created_at, times.completed_at]
        .filter((value): value is number => value != null)
        .map((value) => formatServerYmd(value * 1000, timeZone)),
    );
    return (
      <button
        key={id}
        type="button"
        className={styles.taskRow}
        onClick={open}
        title={label}
      >
        <span className={styles.taskTitle}>{label}</span>
        <span className={styles.taskStatus} data-status={status}>
          {t("codexHub.collaboration.progress." + status)}
          {steps && " " + steps}
        </span>
        <span className={styles.taskTimes}>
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
          {dates.size > 0 && <span>{Array.from(dates).join(" → ")}</span>}
        </span>
      </button>
    );
  }
  return (
    <aside className={styles.taskPanel} aria-label={title}>
      <div className={styles.dockHead}>
        <ListChecks size={15} />
        <Typography.Text strong>{title}</Typography.Text>
      </div>
      <div className={styles.taskList}>
        {visible.map((turn) =>
          row(
            JSON.stringify([turn.question_id, turn.agent_id, turn.turn_index]),
            turn.name,
            turn.question,
            turn.status,
            turn,
            () => onExpert(turn),
          ),
        )}
        {current?.data.tasks.map((task) =>
          row(
            task.task_id,
            task.recipient,
            task.instruction,
            task.status,
            task,
            () => current.room && onGroup({ task, room: current.room }),
            task.steps_total
              ? `${task.steps_done}/${task.steps_total}`
              : undefined,
          ),
        )}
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
      </div>
    </aside>
  );
}
