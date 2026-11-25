import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import {
  responsibleApi,
  taskCenterApi as api,
  type AssignedTaskDetail,
  type Workflow,
} from "../../api/modules/taskCenter";
import PageShell from "../../layouts/PageShell";
import TaskCenterPage from "./index";

vi.mock("../../api/modules/taskCenter", () => ({
  taskCenterApi: {
    runs: vi.fn(),
    workflows: vi.fn(),
    targets: vi.fn(),
    save: vi.fn(),
    dispatch: vi.fn(),
    run: vi.fn(),
  },
  responsibleApi: { tasks: vi.fn(), task: vi.fn(), reply: vi.fn() },
}));
vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));
vi.mock("../../layouts/PageShell", () => ({
  default: ({ pathTabs, children }: React.ComponentProps<typeof PageShell>) => (
    <>
      {pathTabs?.options.map((o) => (
        <button key={o.value} onClick={() => pathTabs.onChange(o.value)}>
          {o.label}
        </button>
      ))}
      {children}
    </>
  ),
}));

describe("task center", () => {
  it("edits the business step order and opens the dispatched run", async () => {
    const workflow: Workflow = {
      workflow_id: "flow",
      name: "Order check",
      steps: [
        {
          name: "Review",
          kind: "agent",
          target_id: "a",
          template: "{{input}}",
        },
        {
          name: "Validate",
          kind: "tool",
          target_id: "t",
          template: "{{previous}}",
        },
      ],
    };
    vi.mocked(api.runs).mockResolvedValue({ items: [], total: 0 });
    vi.mocked(api.workflows).mockResolvedValue([workflow]);
    const targets = workflow.steps.map((s) => ({
      kind: s.kind,
      target_id: s.target_id,
      name: s.name,
    }));
    vi.mocked(api.targets).mockResolvedValue(targets);
    vi.mocked(api.save).mockResolvedValue(workflow);
    vi.mocked(api.dispatch).mockResolvedValue({ run_id: "r1" });
    vi.mocked(api.run).mockResolvedValue({
      run_id: "r1",
      workflow_id: "flow",
      business_id: "order-1",
      name: "Order check",
      status: "completed",
      input: "source",
      created_at: 1,
      completed_steps: 1,
      targets,
      steps: [
        {
          ...workflow.steps[0],
          target_name: "Agent A",
          status: "completed",
          result: "verified result",
          error: "",
        },
      ],
    });
    render(
      <MemoryRouter>
        <TaskCenterPage />
      </MemoryRouter>,
    );
    await screen.findByText("taskCenter.noRuns");
    fireEvent.click(screen.getByText("taskCenter.workflows"));
    fireEvent.click(
      await screen.findByRole("button", { name: "taskCenter.edit" }),
    );
    const editor = within(await screen.findByRole("dialog"));
    fireEvent.click(
      editor.getAllByRole("button", { name: "taskCenter.up" })[1],
    );
    fireEvent.click(editor.getByRole("button", { name: "taskCenter.save" }));
    await waitFor(() =>
      expect(api.save).toHaveBeenCalledWith(
        { name: workflow.name, steps: [workflow.steps[1], workflow.steps[0]] },
        "flow",
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(
      screen.getByRole("button", { name: "taskCenter.dispatch" }),
    );
    const form = within(await screen.findByRole("dialog"));
    fireEvent.change(form.getByLabelText("taskCenter.businessId"), {
      target: { value: "order-1" },
    });
    fireEvent.click(form.getByRole("button", { name: "taskCenter.dispatch" }));
    await screen.findByText("verified result");
    expect(api.dispatch).toHaveBeenCalledWith("flow", "", "order-1");
  }, 30000);

  it("continues an assigned workbench task in the workbench card", async () => {
    const task: AssignedTaskDetail = {
      task_id: "w1",
      source: "workbench",
      target_kind: "agent",
      target_id: "a1",
      target_name: "Reviewer",
      question: "Check the order",
      status: "completed",
      turns: 1,
      asker_name: "Alice",
      created_at: 1,
      updated_at: 1,
      completed_at: 2,
      history: [
        {
          question_id: "q",
          anchor: "",
          agent_id: "a1",
          name: "Reviewer",
          position: 0,
          turn_index: 0,
          question: "Check the order",
          answer: "Looks fine",
          status: "completed",
          author_name: "Alice",
        },
      ],
    };
    vi.mocked(api.runs).mockResolvedValue({ items: [], total: 0 });
    vi.mocked(responsibleApi.tasks).mockResolvedValue({
      items: [task],
      total: 1,
    });
    vi.mocked(responsibleApi.task).mockResolvedValue(task);
    vi.mocked(responsibleApi.reply).mockResolvedValue({ accepted: true });
    render(
      <MemoryRouter initialEntries={["/task-center?tab=assigned"]}>
        <TaskCenterPage />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByText("Check the order"));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Looks fine")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByText("codexHub.experts.follow"));
    fireEvent.change(within(dialog).getByLabelText("codexHub.experts.follow"), {
      target: { value: "Also check stock" },
    });
    fireEvent.click(within(dialog).getByText("codexHub.composer.send"));
    await waitFor(() =>
      expect(responsibleApi.reply).toHaveBeenCalledWith(
        "w1",
        "Also check stock",
      ),
    );
  });
});
