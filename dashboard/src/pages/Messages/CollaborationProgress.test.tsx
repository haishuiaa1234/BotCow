import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import CollaborationProgress from "./CollaborationProgress";
import { imApi } from "../../api/modules/im";
import { responsibleApi } from "../../api/modules/taskCenter";

vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key.split(".").pop() }),
}));
vi.mock("../../api/modules/im", () => ({
  imApi: { findDiscussion: vi.fn(), collaborationTasks: vi.fn() },
}));
vi.mock("../../api/modules/taskCenter", () => ({
  responsibleApi: { tasks: vi.fn(), nodeTasks: vi.fn(), nodeTask: vi.fn() },
}));
vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));

it("counts delivered assignments and opens the progress of each executor", async () => {
  const base = {
    created_at: Date.parse("2025-11-23T23:59:35Z") / 1000,
    result: "",
    steps_total: 0,
    steps_done: 0,
  };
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
        completed_at: base.created_at + 65,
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
      experts={[
        [
          {
            question_id: "q",
            agent_id: "a",
            name: "Editor",
            anchor: "",
            position: 0,
            turn_index: 0,
            question: "Old question",
            status: "completed",
            answer: "",
          },
        ],
      ]}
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
    9,
    0,
    expect.any(AbortSignal),
  );
  expect(task).toHaveTextContent("command 1/2");
  expect(task).toHaveTextContent("askedAt 23:59:35");
  expect(task).toHaveTextContent("completedAt —");
  const completed = screen.getByRole("button", { name: /QA · Review cases/ });
  expect(completed).toHaveTextContent("completedAt 00:00:40");
  expect(completed).toHaveTextContent("2025-11-23 → 2025-11-24");
  expect(screen.getByText("00:00:40")).toHaveAttribute(
    "title",
    formatServerDateTime(base.created_at + 65, "UTC"),
  );
  expect(
    screen.getByRole("button", { name: /Editor · Old question/ }),
  ).toHaveTextContent("completedAt unrecorded");
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByText("Reviewed")).toBeNull();
  fireEvent.click(task);
  expect(onGroup).toHaveBeenCalledWith(
    expect.objectContaining({
      task: expect.objectContaining({ task_id: "1" }),
    }),
  );
});

it("switches between my, machine and session tasks", async () => {
  vi.mocked(imApi.findDiscussion).mockResolvedValue(null);
  const task = {
    task_id: "w1",
    source: "workbench" as const,
    target_kind: "agent" as const,
    target_id: "a",
    target_name: "Reviewer",
    status: "completed",
    turns: 1,
    asker_name: "Alice",
    created_at: 1,
    updated_at: 1,
    completed_at: 2,
  };
  vi.mocked(responsibleApi.nodeTasks).mockResolvedValue({
    total: 1,
    items: [{ ...task, question: "Machine-wide question" }],
  });
  vi.mocked(responsibleApi.tasks).mockResolvedValue({
    total: 1,
    items: [{ ...task, task_id: "w2", question: "Mine question" }],
  });
  render(
    <CollaborationProgress
      threadId="thread"
      nodeId="node-1"
      experts={[]}
      onExpert={vi.fn()}
      onGroup={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByText("node"));
  expect(
    await screen.findByRole("button", {
      name: /Reviewer · Machine-wide question/,
    }),
  ).toHaveTextContent("asker: Alice");
  expect(responsibleApi.nodeTasks).toHaveBeenCalledWith("node-1", 1, 10);
  fireEvent.click(screen.getByText("mine"));
  expect(
    await screen.findByRole("button", { name: /Reviewer · Mine question/ }),
  ).toBeVisible();
  expect(responsibleApi.tasks).toHaveBeenCalledWith(1, 10);
});

it("uses only the chat session scope for expert conversations", async () => {
  vi.mocked(imApi.findDiscussion).mockResolvedValue({
    discussion_id: "chat-room",
    kind: "chat_collaboration",
  } as Awaited<ReturnType<typeof imApi.findDiscussion>>);
  vi.mocked(imApi.collaborationTasks).mockResolvedValue({
    total: 0,
    completed: 0,
    tasks: [],
  });
  render(
    <CollaborationProgress mode="chat" threadId="chat-thread" experts={[]} />,
  );
  expect(screen.queryByText("node")).toBeNull();
  expect(screen.queryByText("mine")).toBeNull();
  expect(await screen.findByText("empty")).toBeVisible();
  expect(imApi.findDiscussion).toHaveBeenCalledWith(
    "chat_collaboration",
    "chat-thread",
  );
  expect(imApi.collaborationTasks).toHaveBeenCalledWith(
    "chat-room",
    10,
    0,
    expect.any(AbortSignal),
  );
});
