import type { CodexRequirementStatus } from "../../api/modules/codexHub";

/** Tag colour for each requirement status (thread header + session list). */
export const REQUIREMENT_STATUS_COLOR: Record<CodexRequirementStatus, string> =
  {
    submitted: "blue",
    accepted: "cyan",
    developing: "processing",
    testing: "purple",
    done: "success",
    rejected: "error",
    withdrawn: "default",
  };
