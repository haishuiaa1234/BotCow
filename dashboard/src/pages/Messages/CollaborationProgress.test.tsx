import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import CollaborationProgress from "./CollaborationProgress";
import { imApi } from "../../api/modules/im";

vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key.split(".").pop() }),
}));
vi.mock("../../api/modules/im", () => ({
  imApi: { findDiscussion: vi.fn(), collaborationTasks: vi.fn() },
}));

it("counts delivered assignments and opens the progress of each executor", async () => {
  const base = { created_at: 0, result: "", steps_total: 0, steps_done: 0 };
  vi.mocked(imApi.collaborationTasks).mockResolvedValue({
    total: 2,
    completed: 1,
    tasks: [
      {
        ...base,
        task_id: "1",
        recipient: "Codex B",
        instruction: "Check export",
        execution: { team: "team", node: "b", thread: "ct1" },
        status: "command",
        steps_done: 1,
        steps_total: 2,
      },
      {
        ...base,
        task_id: "2",
        recipient: "QA",
        instruction: "Review cases",
        status: "completed",
        result: "Reviewed",
      },
    ],
  });
  vi.mocked(imApi.findDiscussion).mockResolvedValue({
    discussion_id: "discussion",
  } as Awaited<ReturnType<typeof imApi.findDiscussion>>);
  const onGroup = vi.fn();
  render(
    <CollaborationProgress
      threadId="thread"
      nodeId="b"
      experts={[]}
      onExpert={vi.fn()}
      onGroup={onGroup}
    />,
  );
  const task = await screen.findByRole("button", {
    name: /Codex B · Check export/,
  });
  expect(task).toBeVisible();
  expect(imApi.findDiscussion).toHaveBeenCalledWith(
    "codex_collaboration",
    "thread",
  );
  expect(imApi.collaborationTasks).toHaveBeenCalledWith(
    "discussion",
    10,
    0,
    expect.any(AbortSignal),
  );
  expect(task).toHaveTextContent("command 1/2");
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByText("Reviewed")).toBeNull();
  fireEvent.click(task);
  expect(onGroup).toHaveBeenCalledWith(
    expect.objectContaining({
      task: expect.objectContaining({ task_id: "1" }),
    }),
  );
});
