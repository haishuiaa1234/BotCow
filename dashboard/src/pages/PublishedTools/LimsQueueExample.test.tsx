import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, it, vi } from "vitest";
import {
  publishedToolsApi,
  type PublishedTool,
} from "../../api/modules/publishedTools";
import { saveBlobAsFile } from "../../utils/saveBlobAsFile";
import PublishedToolsPage from "./index";

vi.mock("../../api/modules/publishedTools", () => ({
  publishedToolsApi: { list: vi.fn().mockResolvedValue([]) },
}));
vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => null,
}));
vi.mock("../../layouts/PageShell", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("../../utils/saveBlobAsFile", () => ({ saveBlobAsFile: vi.fn() }));

it("shows a queue example even with no published tools and downloads its actual report", async () => {
  render(
    <MemoryRouter initialEntries={["/tool-center"]}>
      <Routes>
        <Route path="/tool-center" element={<PublishedToolsPage />} />
        <Route
          path="/tool-center/examples/lims-manifest-check"
          element={<PublishedToolsPage example />}
        />
      </Routes>
    </MemoryRouter>,
  );

  const sample = await screen.findByRole("link", {
    name: "toolCenter.limsExample.name",
  });
  expect(screen.getByText("lims.sample-manifest-check")).toBeInTheDocument();
  expect(
    screen.getByText("toolCenter.limsExample.example"),
  ).toBeInTheDocument();
  fireEvent.click(sample);

  expect(publishedToolsApi.list).toHaveBeenCalledTimes(1);
  expect(screen.getByText("LIMS-DEMO-001")).toBeInTheDocument();
  expect(
    screen.getByText("toolCenter.limsExample.completed"),
  ).toBeInTheDocument();
  expect(screen.getByText(/发现 2 项问题/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "manifest-check.csv" }));

  const [report, filename] = vi.mocked(saveBlobAsFile).mock.calls[0];
  expect(filename).toBe("manifest-check.csv");
  const csv = await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsText(report);
  });
  expect(csv).toBe(
    "row,field,issue\r\n2,location,required\r\n3,sample_id,duplicate\r\n",
  );
});

it("shows the published tools with their availability, runtime, and business metadata", async () => {
  const tool: PublishedTool = {
    tool_id: "report",
    name: "Report builder",
    description: "Build a report draft",
    owner_user_id: 1,
    owner_name: "Publisher",
    enabled: true,
    available: true,
    local_service: true,
    host_name: "LAB-PC-01",
    version: 3,
    can_manage: false,
    api_enabled: false,
    shared_user_ids: [],
    applicable_scope: "Routine reports",
    data_sources: ["quality", "order"],
    systems: "LIMS",
  };
  vi.mocked(publishedToolsApi.list).mockResolvedValueOnce([
    tool,
    { ...tool, tool_id: "offline", name: "Offline tool", available: false },
    {
      ...tool,
      tool_id: "sandbox",
      name: "Paused sandbox tool",
      local_service: false,
      host_name: null,
      enabled: false,
      available: false,
      applicable_scope: undefined,
      data_sources: undefined,
      systems: undefined,
    },
  ]);

  render(
    <MemoryRouter initialEntries={["/tool-center"]}>
      <Routes>
        <Route path="/tool-center" element={<PublishedToolsPage />} />
      </Routes>
    </MemoryRouter>,
  );

  const report = within(
    await screen.findByRole("article", { name: tool.name }),
  );
  expect(report.getByRole("link", { name: tool.name })).toHaveAttribute(
    "href",
    "/tool-center/report",
  );
  expect(report.getByText("toolCenter.online")).toBeVisible();
  expect(report.getByText("toolDevelopment.scope")).toBeVisible();
  expect(report.getByText("Routine reports")).toBeVisible();
  const diagram = report.getByRole("img", {
    name: /toolCenter.connections.label/,
  });
  expect(within(diagram).getByText("toolCenter.runtimeMachine")).toBeVisible();
  expect(within(diagram).getByText("toolDevelopment.steps.data")).toBeVisible();
  expect(within(diagram).getByText("toolDevelopment.systems")).toBeVisible();
  expect(diagram.querySelectorAll("svg path[d^='M150 62 C']")).toHaveLength(2);
  expect(report.getByText("toolCenter.host")).toBeVisible();
  expect(report.getByText("toolDevelopment.sources.quality")).toBeVisible();
  expect(report.getByText("toolDevelopment.sources.order")).toBeVisible();
  expect(report.getByText("LIMS")).toBeVisible();

  expect(
    within(screen.getByRole("article", { name: "Offline tool" })).getByText(
      "toolCenter.offline",
    ),
  ).toBeVisible();
  const paused = within(
    screen.getByRole("article", { name: "Paused sandbox tool" }),
  );
  expect(paused.getByText("toolCenter.disabled")).toBeVisible();
  expect(paused.getByText("toolCenter.defaultExecutor")).toBeVisible();
  expect(paused.getAllByText("toolDevelopment.unspecified")).toHaveLength(3);
  const pausedDiagram = within(
    paused.getByRole("img", { name: /toolCenter.connections.label/ }),
  );
  expect(pausedDiagram.queryByText("toolDevelopment.steps.data")).toBeNull();
  expect(pausedDiagram.queryByText("toolDevelopment.systems")).toBeNull();
  expect(
    screen.getByRole("article", { name: "toolCenter.limsExample.name" }),
  ).toBeVisible();
});
