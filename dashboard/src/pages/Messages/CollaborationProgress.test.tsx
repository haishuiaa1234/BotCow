import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { codexHubApi } from "../../api/modules/codexHub";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import MyTools from "../Codex/MyTools";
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
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => vi.fn(),
}));
vi.mock("../../api/modules/codexHub", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../api/modules/codexHub")
  >();
  return {
    ...actual,
    codexHubApi: {
      ...actual.codexHubApi,
      listSubmittedRequirements: vi.fn(),
      getRequirement: vi.fn().mockResolvedValue(null),
      listBots: vi.fn().mockResolvedValue([]),
    },
  };
});

it("opens requirements before task progress and distinguishes unavailable assignments", async () => {
  vi.mocked(codexHubApi.listSubmittedRequirements).mockResolvedValue({
    items: [
      {
        requirement_id: "req-1",
        number: "REQ-001",
        node_id: "node-1",
        thread_id: "thread-1",
        title: "Export CSV",
        status: "submitted",
        score_passed: null,
      },
    ],
    platform_url: "https://requirements.example.test/",
  });
  render(
    <MemoryRouter>
      <CollaborationProgress mode="codex" threadId={null} experts={[]} />
    </MemoryRouter>,
  );
  const [requirements, tasks] = screen.getAllByRole("radio");
  expect(requirements).toHaveAccessibleName("centerTitle");
  expect(tasks).toHaveAccessibleName("title");
  const item = await screen.findByRole("link", { name: /Export CSV/ });
  expect(item).toHaveTextContent("REQ-001");
  expect(item).toHaveAttribute(
    "href",
    "/chat?codex_node=node-1&codex_thread=thread-1",
  );
  fireEvent.click(screen.getByRole("radio", { name: "myAssigned" }));
  expect(screen.queryByText("Export CSV")).not.toBeInTheDocument();
  expect(screen.getByText("assignmentsUnavailable")).toBeVisible();
  expect(screen.getByRole("link", { name: "openReqFlow" })).toHaveAttribute(
    "href",
    "https://requirements.example.test/",
  );
});

it("switches the My tools list with the development and publication tabs", () => {
  vi.mocked(codexHubApi.listSubmittedRequirements).mockResolvedValue({
    items: [],
    platform_url: null,
  });
  const draft = {
    development_id: "draft",
    node_id: "node-1",
    thread_id: "draft-thread",
    cwd: "D:\\reports\\draft",
    name: "Draft report tool",
    kind: "report" as const,
    data_sources: [],
    template_id: "template",
    sample_id: "sample",
    tool_id: null,
    fixture: {},
  };
  const published = {
    ...draft,
    development_id: "published",
    thread_id: "published-thread",
    name: "Published report tool",
    tool_id: "public-tool",
  };
  const onOpen = vi.fn();
  render(
    <MemoryRouter>
      <CollaborationProgress
        threadId={null}
        experts={[]}
        myTools={
          <MyTools
            tools={[draft, published]}
            error={undefined}
            onOpen={onOpen}
          />
        }
      />
    </MemoryRouter>,
  );

  fireEvent.click(screen.getByRole("radio", { name: "mine" }));
  const developingTab = screen.getByRole("radio", { name: "developing" });
  const publishedTab = screen.getByRole("radio", { name: "published" });
  expect(developingTab).toBeChecked();
  expect(screen.getByRole("button", { name: draft.name })).toBeVisible();
  expect(screen.queryByRole("button", { name: published.name })).toBeNull();

  fireEvent.click(publishedTab);
  expect(publishedTab).toBeChecked();
  expect(screen.queryByRole("button", { name: draft.name })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: published.name }));
  expect(onOpen).toHaveBeenCalledWith(published);

  fireEvent.click(developingTab);
  expect(screen.getByRole("button", { name: draft.name })).toBeVisible();
  expect(screen.queryByRole("button", { name: published.name })).toBeNull();
});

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
        asker_name: "Maria",
        instruction: "Check export",
        execution: { team: "team", node: "b", thread: "ct1" },
        status: "command",
        steps_done: 1,
        steps_total: 2,
      },
      {
        ...base,
        task_id: "2",
        recipient: "@QA",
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
    <MemoryRouter>
      <CollaborationProgress
        threadId="thread"
        nodeId="b"
        experts={[
          [
            {
              question_id: "q",
              agent_id: "a",
              name: "Editor",
              asker_name: "Dana",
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
      />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getAllByRole("radio", { name: "title" })[0]);
  const task = await screen.findByRole("button", {
    name: /@Codex B.*Check export/,
  });
  expect(task).toBeVisible();
  const actors = within(task).getByText("asker: Maria").parentElement;
  expect(actors?.firstElementChild).toBe(within(task).getByText("@Codex B"));
  expect(actors?.nextElementSibling).toHaveTextContent("command 1/2");
  expect(within(task).getByText("Check export")).toBeVisible();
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
  const details = within(task).getByText("askedAt").parentElement;
  expect(details).toHaveTextContent("askedAt 23:59:35");
  expect(details).toHaveTextContent("completedAt —");
  const completed = screen.getByRole("button", { name: /@QA.*Review cases/ });
  expect(within(completed).getByText("@QA")).toBeVisible();
  expect(within(completed).getByText("asker: unrecorded")).toBeVisible();
  expect(completed).toHaveTextContent("completedAt 00:00:40");
  expect(completed).toHaveTextContent("2025-11-23 → 2025-11-24");
  expect(screen.getByText("00:00:40")).toHaveAttribute(
    "title",
    formatServerDateTime(base.created_at + 65, "UTC"),
  );
  const privateTask = screen.getByRole("button", {
    name: /@Editor.*Old question/,
  });
  expect(
    within(privateTask).getByText("asker: Dana").parentElement,
  ).toHaveTextContent("@Editor");
  expect(privateTask).toHaveTextContent("completedAt unrecorded");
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
    <MemoryRouter>
      <CollaborationProgress
        threadId="thread"
        nodeId="node-1"
        experts={[]}
        onExpert={vi.fn()}
        onGroup={vi.fn()}
      />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getAllByRole("radio", { name: "title" })[0]);
  fireEvent.click(screen.getByText("node"));
  const machineTask = await screen.findByRole("button", {
    name: /@Reviewer.*Machine-wide question/,
  });
  expect(
    within(machineTask).getByText("asker: Alice").parentElement,
  ).toHaveTextContent("@Reviewer");
  const details = within(machineTask).getByText("askedAt").parentElement;
  expect(details).toHaveTextContent("askedAt 00:00:01");
  expect(details).toHaveTextContent("completedAt 00:00:02");
  expect(responsibleApi.nodeTasks).toHaveBeenCalledWith("node-1", 1, 10);
  fireEvent.click(screen.getByText("mine"));
  expect(
    await screen.findByRole("button", { name: /@Reviewer.*Mine question/ }),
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
    <MemoryRouter>
      <CollaborationProgress mode="chat" threadId="chat-thread" experts={[]} />
    </MemoryRouter>,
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
