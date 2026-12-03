import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import {
  codexHubApi,
  type CodexRequirementHandoff,
} from "../../api/modules/codexHub";
import RequirementHandoffs from "./RequirementHandoffs";

vi.mock("../../api/modules/codexHub", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/modules/codexHub")>()),
  codexHubApi: {
    listRequirementHandoffs: vi.fn(),
    handoffDirectories: vi.fn(),
    acceptRequirementHandoff: vi.fn(),
    rejectRequirementHandoff: vi.fn(),
  },
}));

const request: CodexRequirementHandoff = {
  request_id: "r1",
  requirement_id: "q1",
  number: "REQ-001",
  title: "Report change",
  source_node_id: "source",
  source_thread_id: "original",
  requested_by: 1,
  requested_by_name: "Alice",
  target_node_id: "target",
  target_node_name: "Gu Windows",
  target_user_id: 6,
  status: "pending",
  created_at: 1,
  updated_at: 1,
  cwd: null,
  target_thread_id: null,
  repository_ready: false,
  error: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(codexHubApi.listRequirementHandoffs).mockResolvedValue([request]);
  vi.mocked(codexHubApi.handoffDirectories).mockResolvedValue({
    roots: ["E:\\work"],
    entries: [],
  });
  vi.mocked(codexHubApi.acceptRequirementHandoff).mockResolvedValue({
    ...request,
    status: "accepted",
    cwd: "E:\\work\\REQ-001",
    target_thread_id: "received",
    repository_ready: true,
  });
});

it("requires an explicit target path before accepting and preparing code", async () => {
  render(<RequirementHandoffs />);
  expect(await screen.findByText(/REQ-001/)).toBeVisible();
  expect(codexHubApi.acceptRequirementHandoff).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", {
      name: "codexHub.requirement.confirmTransfer",
    }),
  );
  const dialog = within(await screen.findByRole("dialog"));
  const accept = dialog.getByRole("button", {
    name: "codexHub.requirement.acceptAndPrepare",
  });
  expect(accept).toBeDisabled();
  expect(dialog.getByRole("textbox")).toHaveValue("");
  fireEvent.click(await dialog.findByRole("button", { name: "E:\\work" }));
  expect(dialog.getByRole("textbox")).toHaveValue("E:\\work");
  await waitFor(() =>
    expect(dialog.getByText("E:\\work\\REQ-001")).toBeVisible(),
  );
  expect(codexHubApi.acceptRequirementHandoff).not.toHaveBeenCalled();
  fireEvent.click(accept);
  await waitFor(() =>
    expect(codexHubApi.acceptRequirementHandoff).toHaveBeenCalledWith(
      "r1",
      "E:\\work",
    ),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("keeps a failed preparation visible and allows retrying", async () => {
  vi.mocked(codexHubApi.acceptRequirementHandoff).mockResolvedValue({
    ...request,
    status: "failed",
    error: "clone",
  });
  render(<RequirementHandoffs />);
  fireEvent.click(
    await screen.findByRole("button", {
      name: "codexHub.requirement.confirmTransfer",
    }),
  );
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByRole("textbox"), {
    target: { value: "D:\\projects" },
  });
  fireEvent.click(
    dialog.getByRole("button", {
      name: "codexHub.requirement.acceptAndPrepare",
    }),
  );
  await waitFor(() =>
    expect(
      dialog.getByText("codexHub.requirement.transferFailedHint"),
    ).toBeVisible(),
  );
  expect(dialog.getByRole("textbox")).toHaveValue("D:\\projects");
  expect(
    dialog.getByRole("button", {
      name: "codexHub.requirement.acceptAndPrepare",
    }),
  ).toBeEnabled();
});
