import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { codexHubApi } from "../../api/modules/codexHub";
import AssignedRequirements from "./AssignedRequirements";

vi.mock("../../api/modules/codexHub", () => ({
  codexHubApi: { listAssignedRequirements: vi.fn() },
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
