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

it("shows the queue, run, and downloadable result directly in the example card", async () => {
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

  const sample = await screen.findByRole("button", {
    name: "toolCenter.limsExample.name",
  });
  expect(sample).toHaveAttribute("aria-expanded", "false");
  expect(
    screen.getByRole("heading", { name: "toolCenter.limsExample.name" }),
  ).toBeVisible();
  expect(screen.getByText("toolCenter.limsExample.description")).toBeVisible();
  expect(
    screen.getByText("toolCenter.limsExample.previewAvailable"),
  ).toBeVisible();
  expect(screen.queryByText("lims.sample-manifest-check")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "toolCenter.limsExample.queue" }),
  );
  expect(screen.getByText("lims.sample-manifest-check")).toBeInTheDocument();
  fireEvent.click(sample);
  expect(screen.queryByText("lims.sample-manifest-check")).toBeNull();
  const run = within(
    screen.getByRole("region", { name: "toolCenter.limsExample.name" }),
  );
  expect(run.getByText("LIMS-DEMO-001")).toBeVisible();
  expect(run.getByText("toolCenter.limsExample.completed")).toBeVisible();
  expect(run.queryByRole("link")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "toolCenter.connections.result" }),
  );
  const result = within(
    screen.getByRole("region", { name: "toolCenter.connections.result" }),
  );
  expect(publishedToolsApi.list).toHaveBeenCalledTimes(1);
  expect(result.getByText(/发现 2 项问题/)).toBeVisible();
  expect(result.queryByRole("link")).toBeNull();
  fireEvent.click(result.getByRole("button", { name: "manifest-check.csv" }));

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

it("shows the tool summary by default and expands only the selected node", async () => {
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
  const diagram = report.getByRole("group", {
    name: "toolCenter.connections.label",
  });
  const nodes = within(diagram);
  const sources = nodes.getByRole("button", {
    name: "toolDevelopment.steps.data",
  });
  const runtime = nodes.getByRole("button", {
    name: "toolCenter.runtimeMachine",
  });
  const systems = nodes.getByRole("button", {
    name: "toolDevelopment.systems",
  });
  const toolNode = nodes.getByRole("button", { name: tool.name });
  expect(
    within(toolNode).getByText("toolCenter.connections.tool"),
  ).toBeVisible();
  for (const node of [sources, runtime, systems, toolNode]) {
    expect(node).toHaveAttribute("aria-expanded", "false");
  }
  expect(diagram.querySelectorAll("svg path[d^='M176 70 C']")).toHaveLength(2);
  expect(report.queryByRole("region")).toBeNull();
  const heading = report.getByRole("heading", { name: tool.name });
  expect(heading).toBeVisible();
  expect(
    within(heading).getByRole("link", { name: tool.name }),
  ).toHaveAttribute("href", "/tool-center/report");
  expect(report.getByText(tool.description)).toBeVisible();
  expect(report.queryByText("Routine reports")).toBeNull();
  expect(report.getByText("toolCenter.online")).toBeVisible();

  fireEvent.click(sources);
  expect(sources).toHaveAttribute("aria-expanded", "true");
  const sourceDetails = within(
    report.getByRole("region", { name: "toolDevelopment.steps.data" }),
  );
  expect(
    sourceDetails.getByText("toolDevelopment.sources.quality"),
  ).toBeVisible();
  expect(
    sourceDetails.getByText("toolDevelopment.sources.order"),
  ).toBeVisible();

  fireEvent.click(runtime);
  expect(sources).toHaveAttribute("aria-expanded", "false");
  expect(report.queryByText("toolDevelopment.sources.quality")).toBeNull();
  const machineDetails = within(
    report.getByRole("region", { name: "toolCenter.runtimeMachine" }),
  );
  expect(machineDetails.getByText("toolCenter.host")).toBeVisible();
  expect(report.getByText("toolCenter.online")).toBeVisible();

  const offline = within(screen.getByRole("article", { name: "Offline tool" }));
  expect(offline.getByText("toolCenter.offline")).toBeVisible();
  expect(offline.queryByRole("region")).toBeNull();
  expect(runtime).toHaveAttribute("aria-expanded", "true");

  fireEvent.click(systems);
  expect(
    report.getByRole("region", { name: "toolDevelopment.systems" }),
  ).toHaveTextContent("LIMS");
  fireEvent.click(toolNode);
  const toolDetails = within(report.getByRole("region", { name: tool.name }));
  expect(toolDetails.getByText("Routine reports")).toBeVisible();
  expect(report.getByText(tool.description)).toBeVisible();
  expect(toolDetails.queryByRole("link")).toBeNull();
  fireEvent.click(toolNode);
  expect(toolNode).toHaveAttribute("aria-expanded", "false");
  expect(report.queryByRole("region")).toBeNull();
  expect(report.getByText("toolCenter.online")).toBeVisible();

  const paused = within(
    screen.getByRole("article", { name: "Paused sandbox tool" }),
  );
  expect(paused.getByText("toolCenter.disabled")).toBeVisible();
  expect(paused.queryByRole("region")).toBeNull();
  fireEvent.click(
    paused.getByRole("button", { name: "toolCenter.runtimeMachine" }),
  );
  expect(paused.getByText("toolCenter.defaultExecutor")).toBeVisible();
  const pausedDiagram = within(
    paused.getByRole("group", { name: "toolCenter.connections.label" }),
  );
  expect(pausedDiagram.queryByText("toolDevelopment.steps.data")).toBeNull();
  expect(pausedDiagram.queryByText("toolDevelopment.systems")).toBeNull();
  expect(
    screen.getByRole("article", { name: "toolCenter.limsExample.name" }),
  ).toBeVisible();
});
