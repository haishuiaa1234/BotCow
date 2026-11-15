import { Progress, Tag, Tooltip } from "antd";
import { useTranslation } from "react-i18next";
import type { CodexRequirement } from "../../api/modules/codexHub";
import { REQUIREMENT_STATUS_COLOR } from "./requirementStatus";
import styles from "./index.module.less";

/** Compact status + progress of a thread's requirement, for the session list. */
export default function RequirementBadge({ req }: { req: CodexRequirement }) {
  const { t } = useTranslation();
  return (
    <Tooltip title={`${req.number} · ${req.title}`} placement="right">
      <span className={styles.threadReq} data-testid="thread-requirement">
        <Tag
          bordered={false}
          color={REQUIREMENT_STATUS_COLOR[req.status]}
          className={styles.threadReqTag}
        >
          {t(`codexHub.requirement.statuses.${req.status}`)}
        </Tag>
        <Progress
          className={styles.threadReqBar}
          percent={req.progress}
          size="small"
          status={req.status === "rejected" ? "exception" : "normal"}
        />
      </span>
    </Tooltip>
  );
}
