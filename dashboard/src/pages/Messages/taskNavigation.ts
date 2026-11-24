import type {
  CollaborationTask,
  ExpertTurn,
  ImDiscussion,
} from "../../api/modules/im";

export type GroupAnswerTarget = { room: ImDiscussion; task: CollaborationTask };
export type ExpertAnswerTarget = Pick<
  ExpertTurn,
  "question_id" | "agent_id" | "turn_index"
>;

/** The enclosing chat scope is supplied by the caller, including for offscreen workbenches. */
export function revealAnswer(el: HTMLElement | null | undefined) {
  if (!el) return;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "center", inline: "nearest" });
}
