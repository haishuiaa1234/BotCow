import { Collapse, Typography } from "antd";
import { CheckCircle2, Circle, LoaderCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import DiffView, { DiffStat } from "./DiffView";
import { splitDiff } from "./chatUtils";
import styles from "./index.module.less";

const { Text } = Typography;

export interface PlanStep {
  step: string;
  status: string;
}

export interface TurnPlan {
  explanation: string | null;
  steps: PlanStep[];
}

function StepIcon({ status }: { status: string }) {
  if (status === "completed") {
    return <CheckCircle2 size={14} className={styles.stepDone} />;
  }
  if (status === "inProgress") {
    return <LoaderCircle size={14} className={styles.stepActive} />;
  }
  return <Circle size={14} className={styles.stepPending} />;
}

/** Live to-do list from `turn/plan/updated`. */
export function PlanCard({ plan }: { plan: TurnPlan }) {
  const { t } = useTranslation();
  const done = plan.steps.filter((s) => s.status === "completed").length;
  return (
    <div className={styles.planCard}>
      <div className={styles.planHead}>
        <Text strong>{t("codexHub.progress.plan")}</Text>
        <Text type="secondary">
          {done}/{plan.steps.length}
        </Text>
      </div>
      {plan.explanation && (
        <Text type="secondary" className={styles.planNote}>
          {plan.explanation}
        </Text>
      )}
      <ul className={styles.planSteps}>
        {plan.steps.map((s, idx) => (
          <li
            key={idx}
            className={
              s.status === "completed" ? styles.stepTextDone : undefined
            }
          >
            <StepIcon status={s.status} />
            <span>{s.step}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Aggregated diff of the latest turn (`turn/diff/updated`). */
export function TurnDiffCard({
  diff,
  onOpenFile,
}: {
  diff: string;
  onOpenFile?: (path: string) => void;
}) {
  const { t } = useTranslation();
  const files = splitDiff(diff);
  if (files.length === 0) return null;
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  return (
    <Collapse
      size="small"
      className={styles.turnDiff}
      items={[
        {
          key: "diff",
          label: (
            <span className={styles.diffFileHead}>
              <Text strong>
                {t("codexHub.progress.changes", { count: files.length })}
              </Text>
              <DiffStat added={added} removed={removed} />
            </span>
          ),
          children: <DiffView diff={diff} onOpenFile={onOpenFile} />,
        },
      ]}
    />
  );
}
