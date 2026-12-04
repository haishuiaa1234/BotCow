import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { codexHubApi } from "../../api/modules/codexHub";
import AssignedRequirements from "./AssignedRequirements";

vi.mock("../../api/modules/codexHub", () => ({
  codexHubApi: {
    listAssignedRequirements: vi.fn(),
    getAssignedRequirement: vi.fn(),
    downloadAssignedRequirementDocument: vi.fn(),
    handoffDirectories: vi.fn(),
    acceptRequirementHandoff: vi.fn(),
  },
}));
const item = {
  requirementNo: "REQ-WECOM",
  title: "企微账号负责的需求",
  description: "报告内容",
  responsibleName: "顾佳恒",
  hospitalProjectId: "J400",
  status: "submitted",
  progress: 10,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(codexHubApi.listAssignedRequirements).mockImplementation(
    async (page = 1) => ({
      items: [{ ...item, requirementNo: page === 1 ? "REQ-WECOM" : "REQ-SSO" }],
      total: 11,
      page,
      pageSize: 10,
      platform_url: "https://req.example",
    }),
  );
});

it("shows platform assignments without needing source-session access and pages through results", async () => {
  render(<AssignedRequirements />);
  const link = await screen.findByRole("link", { name: /企微账号负责的需求/ });
  expect(link).toHaveAttribute(
    "href",
    "https://req.example/?requirement=REQ-WECOM",
  );
  expect(screen.getByText("顾佳恒")).toBeVisible();
  expect(screen.getByText("J400")).toBeVisible();
  expect(screen.queryByText("报告内容")).toBeNull();
  fireEvent.click(screen.getByTitle("Next Page"));
  await screen.findByText("REQ-SSO");
  expect(codexHubApi.listAssignedRequirements).toHaveBeenLastCalledWith(2);
});

it("shows errors and allows a retry", async () => {
  vi.mocked(codexHubApi.listAssignedRequirements).mockRejectedValueOnce(
    new Error("offline"),
  );
  render(<AssignedRequirements />);
  fireEvent.click(await screen.findByRole("button", { name: "common.retry" }));
  await screen.findByText("REQ-WECOM");
  await waitFor(() =>
    expect(codexHubApi.listAssignedRequirements).toHaveBeenCalledTimes(2),
  );
});

it("shows an empty state when no accounts have matching assignments", async () => {
  vi.mocked(codexHubApi.listAssignedRequirements).mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 10,
    platform_url: null,
  });
  render(<AssignedRequirements />);
  expect(
    await screen.findByText("codexHub.requirement.noAssignments"),
  ).toBeVisible();
});

it.each([
  "[查看 Codex 会话](https://workspace.geneseeq.com/chat?codex_node=GM9NQ1&codex_thread=01a21ffd-90a4-7e80-8f2e-719903caec95)",
  String.raw`[查看 Codex 会话]\(https\://workspace.geneseeq.com/chat?codex_node=GM9NQ1&codex_thread=01a21ffd-90a4-7e80-8f2e-719903caec95)`,
  String.raw`[查看 Codex 会话]\(https\://workspace.geneseeq.com/chat?codex_node=GM9NQ1\&codex_thread=01a21ffd-90a4-7e80-8f2e-719903caec95\)`,
])(
  "makes normal and escaped requirement source links clickable: %s",
  async (source) => {
    vi.mocked(codexHubApi.getAssignedRequirement).mockResolvedValue({
      ...item,
      description: `报告说明\n需求原文：${source}\n验收条件`,
      acceptanceCriteria: "",
      files: [],
    });
    render(<AssignedRequirements />);
    expect(screen.queryByRole("link", { name: "查看 Codex 会话" })).toBeNull();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "codexHub.requirement.viewDetails",
      }),
    );
    const link = await screen.findByRole("link", { name: "查看 Codex 会话" });
    expect(link).toHaveAttribute(
      "href",
      "https://workspace.geneseeq.com/chat?codex_node=GM9NQ1&codex_thread=01a21ffd-90a4-7e80-8f2e-719903caec95",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.parentElement).toHaveTextContent("报告说明");
    expect(link.parentElement).toHaveTextContent("验收条件");
  },
);

it("keeps unsafe links and HTML as plain text", async () => {
  vi.mocked(codexHubApi.getAssignedRequirement).mockResolvedValue({
    ...item,
    description: "[危险链接](javascript:alert(1)) <img src=x onerror=alert(1)>",
    acceptanceCriteria: "",
    files: [],
  });
  render(<AssignedRequirements />);
  fireEvent.click(
    await screen.findByRole("button", {
      name: "codexHub.requirement.viewDetails",
    }),
  );
  await screen.findByText(/危险链接/);
  expect(screen.queryByRole("link", { name: "危险链接" })).toBeNull();
  expect(document.querySelector("img[src='x']")).toBeNull();
});

it("shows full details and opens the linked target workspace", async () => {
  vi.mocked(codexHubApi.getAssignedRequirement).mockResolvedValue({
    ...item,
    acceptanceCriteria: "验收通过",
    workspace: {
      node_id: "2JQPEQ",
      thread_id: "handoff-1",
      node_name: "顾佳恒",
    },
    files: [
      {
        fileId: "doc-1",
        fileName: "需求说明.md",
        role: "RequirementDocument",
        size: 12,
      },
    ],
  });
  const open = vi.fn();
  render(<AssignedRequirements onOpen={open} />);
  await screen.findByText("REQ-WECOM");
  expect(screen.queryByText("报告内容")).toBeNull();
  fireEvent.click(
    await screen.findByRole("button", {
      name: "codexHub.requirement.viewDetails",
    }),
  );
  expect(await screen.findByText("验收通过")).toBeVisible();
  expect(screen.getByText("报告内容")).toBeVisible();
  expect(screen.getByText("需求说明.md")).toBeVisible();
  fireEvent.click(
    screen.getByRole("link", { name: "codexHub.requirement.openWorkspace" }),
  );
  expect(open).toHaveBeenCalledWith("2JQPEQ", "handoff-1");
});

it("shows manual acceptance directly on the responsible requirement card", async () => {
  vi.mocked(codexHubApi.getAssignedRequirement).mockResolvedValue({
    ...item,
    acceptanceCriteria: "All rows",
    files: [],
    revision: 1,
    handlingMode: "manual",
    canSubmitManualAcceptance: true,
  });
  render(<AssignedRequirements />);
  const button = await screen.findByRole("button", {
    name: "codexHub.requirement.submitManualAcceptance",
  });
  expect(button.closest("article")).toHaveTextContent("REQ-WECOM");
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(button);
  await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
});

it("shows a delegated requirement once as a normal card with workspace selection and no approval", async () => {
  const handoff = {
    request_id: "handoff-1",
    requirement_id: "req-1",
    number: item.requirementNo,
    title: item.title,
    source_node_id: "source",
    source_thread_id: "original",
    requested_by: 1,
    requested_by_name: "Alice",
    target_node_id: "target",
    target_node_name: "Gu Windows",
    target_user_id: 6,
    status: "pending" as const,
    created_at: 1,
    updated_at: 1,
    cwd: null,
    repository_ready: false,
    target_thread_id: null,
    error: null,
  };
  vi.mocked(codexHubApi.listAssignedRequirements).mockResolvedValue({
    items: [{ ...item, handoff }],
    total: 1,
    page: 1,
    pageSize: 10,
    platform_url: "https://req.example",
  });
  vi.mocked(codexHubApi.handoffDirectories).mockResolvedValue({
    roots: [],
    entries: [],
  });
  vi.mocked(codexHubApi.acceptRequirementHandoff).mockResolvedValue({
    ...handoff,
    status: "accepted",
    target_thread_id: "received",
  });
  render(<AssignedRequirements />);
  const select = await screen.findByRole("button", {
    name: "codexHub.requirement.selectWorkspace",
  });
  expect(select.closest("article")).toHaveTextContent(item.requirementNo);
  expect(document.querySelectorAll("article")).toHaveLength(1);
  expect(
    screen.queryByRole("button", {
      name: "codexHub.requirement.rejectTransfer",
    }),
  ).toBeNull();
  fireEvent.click(select);
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByRole("textbox"), {
    target: { value: "E:\\reports" },
  });
  fireEvent.click(
    dialog.getByRole("button", {
      name: "codexHub.requirement.prepareWorkspace",
    }),
  );
  await waitFor(() =>
    expect(codexHubApi.acceptRequirementHandoff).toHaveBeenCalledWith(
      "handoff-1",
      "E:\\reports",
    ),
  );
  await waitFor(() =>
    expect(codexHubApi.listAssignedRequirements).toHaveBeenCalledTimes(2),
  );
});
