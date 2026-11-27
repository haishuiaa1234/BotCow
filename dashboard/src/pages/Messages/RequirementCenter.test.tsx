import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { codexHubApi, type CodexRequirement } from "../../api/modules/codexHub";
import RequirementCenter from "./RequirementCenter";

vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string; score?: number }) =>
      options?.defaultValue ??
      (options?.score != null
        ? `score ${options.score}`
        : key.split(".").pop()),
  }),
}));
vi.mock("../../api/modules/codexHub", async () => {
  const actual = await vi.importActual<
    typeof import("../../api/modules/codexHub")
  >("../../api/modules/codexHub");
  return {
    ...actual,
    codexHubApi: {
      listSubmittedRequirements: vi.fn(),
      getRequirement: vi.fn(),
    },
  };
});
vi.mock("../Codex/RequirementSubmitModal", () => ({
  default: ({ open }: { open: boolean }) =>
    open ? <div role="dialog">edit requirement</div> : null,
}));

const summary = {
  requirement_id: "req-1",
  number: "REQ-001",
  node_id: "node-1",
  thread_id: "thread-1",
  title: "Export CSV",
  status: "developing" as const,
};

const detail: CodexRequirement = {
  ...summary,
  content: "Export data\n\n【验收条件】\nCSV includes all rows",
  progress: 60,
  result: null,
  created_by: "alice",
  created_at: 1_700_000_000,
  updated_at: 1_700_000_100,
  events: [
    {
      at: 1_700_000_000,
      kind: "submitted",
      by: "alice",
      hospital_project_id: "J147",
      attachments: ["report-template.xlsx"],
    },
    { at: 1_700_000_050, kind: "scorePassed", by: "reviewer", score: 92 },
    { at: 1_700_000_100, kind: "status:developing", by: "reviewer" },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(codexHubApi.listSubmittedRequirements).mockResolvedValue({
    items: [summary],
    platform_url: null,
  });
  vi.mocked(codexHubApi.getRequirement).mockResolvedValue(detail);
});

function renderCenter() {
  return render(
    <MemoryRouter>
      <RequirementCenter />
    </MemoryRouter>,
  );
}

it("shows requirement metadata and expands the latest progress", async () => {
  renderCenter();

  expect(await screen.findByRole("link", { name: /Export CSV/ })).toBeVisible();
  expect(await screen.findByText("J147")).toBeVisible();
  expect(screen.getByText("alice")).toBeVisible();
  expect(screen.getByText("unassigned")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: /progress · 60%/ }));
  expect(await screen.findByText("60%")).toBeVisible();
  expect(screen.getByText(/status:developing/)).toBeVisible();
  expect(codexHubApi.getRequirement).toHaveBeenCalledWith("node-1", "thread-1");
});

it("shows score qualification, acceptance data, and opens edit", async () => {
  renderCenter();

  await screen.findByRole("link", { name: /Export CSV/ });
  fireEvent.click(screen.getByRole("button", { name: /scoreButton/ }));
  expect(await screen.findByText("score 92")).toBeVisible();
  expect(screen.getByText("qualified")).toBeVisible();
  expect(screen.getByRole("button", { name: /92 · qualified/ })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "editButton" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("edit requirement");

  fireEvent.click(screen.getByRole("button", { name: /acceptanceButton/ }));
  expect(screen.getByText("CSV includes all rows")).toBeVisible();
  expect(screen.getByText("report-template.xlsx")).toBeVisible();
});

it("shows explicit empty states when a requirement has no score or attachments", async () => {
  vi.mocked(codexHubApi.getRequirement).mockResolvedValue({
    ...detail,
    events: [{ at: 1, kind: "submitted", by: "alice" }],
  });
  renderCenter();
  await screen.findByRole("link", { name: /Export CSV/ });
  fireEvent.click(screen.getByRole("button", { name: /scoreButton/ }));
  expect(await screen.findByText("noScore")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /acceptanceButton/ }));
  expect(screen.getByText("noReportSource")).toBeVisible();
  expect(screen.getByText("noAttachments")).toBeVisible();
});
