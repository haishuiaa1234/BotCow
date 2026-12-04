import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ConfigProvider } from "antd";
import { beforeEach, expect, it, vi } from "vitest";
import {
  codexHubApi,
  type CodexRequirement,
  type CodexRequirementHandoff,
} from "../../api/modules/codexHub";
import RequirementCenter from "./RequirementCenter";
import { saveBlobAsFile } from "../../utils/saveBlobAsFile";
import { copyText } from "../../utils/copyText";

vi.mock("../../utils/saveBlobAsFile", () => ({ saveBlobAsFile: vi.fn() }));
vi.mock("../../utils/copyText", () => ({ copyText: vi.fn() }));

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
      listAssignedRequirements: vi.fn(),
      getAssignedRequirement: vi.fn().mockResolvedValue(undefined),
      submitManualAcceptance: vi.fn(),
      downloadAssignedRequirementDocument: vi.fn(),
      getRequirement: vi.fn(),
      listBots: vi.fn(),
      withdrawRequirement: vi.fn(),
      downloadAcceptancePackage: vi.fn(),
      downloadRequirementFile: vi.fn(),
      acceptRequirementDelivery: vi.fn(),
      setRequirementHandlingMode: vi.fn(),
      handoffRequirement: vi.fn(),
      retryRequirementScore: vi.fn(),
      cancelRequirementHandoff: vi.fn(),
    },
  };
});
vi.mock("../Codex/RequirementSubmitModal", () => ({
  default: ({ open }: { open: boolean }) =>
    open ? <div role="dialog">edit requirement</div> : null,
}));
vi.mock("../Codex/FilePreview", () => ({
  default: ({
    target,
    loadFile,
  }: {
    target: { path: string };
    loadFile: (signal: AbortSignal) => Promise<Uint8Array>;
  }) => (
    <button onClick={() => void loadFile(new AbortController().signal)}>
      preview {target.path}
    </button>
  ),
}));

const summary = {
  requirement_id: "req-1",
  number: "REQ-001",
  node_id: "node-1",
  thread_id: "thread-1",
  title: "Export CSV",
  status: "developing" as const,
  score_passed: true,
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
    {
      at: 1_700_000_050,
      kind: "scorePassed",
      by: "reviewer",
      score: 92,
      score_summary: "Acceptance criteria are clear",
      score_suggestions: ["Add an empty-data example"],
    },
    { at: 1_700_000_100, kind: "status:developing", by: "reviewer" },
  ],
};

const machine = {
  node_id: "node-1",
  team_id: "team-1",
  name: "Machine",
  shared: false,
  owner_user_id: 1,
  owner_username: "alice",
  hostname: null,
  platform: null,
  codex_version: null,
  last_seen_at: null,
  access: "operate" as const,
  created_at: 0,
  online: true,
  viewers: [],
};

it("refreshes the mounted submitted list after a successful submission without reloading the page", async () => {
  vi.mocked(codexHubApi.listSubmittedRequirements).mockResolvedValueOnce({
    items: [],
    platform_url: null,
  });
  renderCenter();
  await screen.findByText("noSubmissions");
  act(() => window.dispatchEvent(new Event("codex-requirement-changed")));
  expect(await screen.findByText("REQ-001")).toBeVisible();
});

it("shows submitted details and supports authenticated file preview and download", async () => {
  vi.mocked(codexHubApi.getRequirement).mockResolvedValue({
    ...detail,
    files: [
      {
        fileId: "doc-1",
        fileName: "report.docx",
        role: "RequirementDocument",
        size: 5,
      },
    ],
  });
  const blob = Object.assign(new Blob(["bytes"]), {
    arrayBuffer: async () => new TextEncoder().encode("bytes").buffer,
  });
  vi.mocked(codexHubApi.downloadRequirementFile).mockResolvedValue(blob);
  renderCenter();
  fireEvent.click(await screen.findByRole("button", { name: "viewDetails" }));
  expect(await screen.findByText("Export data")).toBeVisible();
  expect(screen.getByText("CSV includes all rows")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "download" }));
  await waitFor(() =>
    expect(saveBlobAsFile).toHaveBeenCalledWith(blob, "report.docx"),
  );
  expect(codexHubApi.downloadRequirementFile).toHaveBeenCalledWith(
    "node-1",
    "thread-1",
    "doc-1",
  );
  fireEvent.click(screen.getByRole("button", { name: "report.docx" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "preview report.docx" }),
  );
  await waitFor(() =>
    expect(codexHubApi.downloadRequirementFile).toHaveBeenLastCalledWith(
      "node-1",
      "thread-1",
      "doc-1",
      expect.any(AbortSignal),
    ),
  );
});

it("copies score suggestions from the score details", async () => {
  vi.mocked(codexHubApi.getRequirement).mockResolvedValue(detail);
  vi.mocked(copyText).mockResolvedValue(true);
  renderCenter();
  fireEvent.click(await screen.findByRole("button", { name: /scoreButton/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: "copyScoreSuggestions" }),
  );
  await waitFor(() =>
    expect(copyText).toHaveBeenCalledWith("Add an empty-data example"),
  );
});

it("shows the empty attachment state in submitted details", async () => {
  renderCenter();
  fireEvent.click(await screen.findByRole("button", { name: "viewDetails" }));
  expect(await screen.findByText("noAttachments")).toBeVisible();
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(codexHubApi.listSubmittedRequirements).mockResolvedValue({
    items: [summary],
    platform_url: null,
  });
  vi.mocked(codexHubApi.listAssignedRequirements).mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 10,
    platform_url: null,
  });
  vi.mocked(codexHubApi.getRequirement).mockResolvedValue(detail);
  vi.mocked(codexHubApi.listBots).mockResolvedValue([machine]);
  vi.mocked(codexHubApi.withdrawRequirement).mockResolvedValue({ ok: true });
});

const handoffRequest: CodexRequirementHandoff = {
  request_id: "handoff-1",
  requirement_id: "req-1",
  number: "REQ-001",
  title: "Export CSV",
  source_node_id: "node-1",
  source_thread_id: "thread-1",
  requested_by: 1,
  requested_by_name: "alice",
  target_node_id: "target",
  target_node_name: "Gu Windows",
  target_user_id: 6,
  status: "pending",
  created_at: 1,
  updated_at: 1,
  cwd: null,
  repository_ready: false,
  target_thread_id: null,
  error: null,
};

it.each(["legacy", "approved"])(
  "hides repeat handoff for an already transferred requirement (%s)",
  async (kind) => {
    vi.mocked(codexHubApi.getRequirement).mockResolvedValue({
      ...detail,
      handling_mode: "manual",
      can_accept: true,
      handoff:
        kind === "legacy"
          ? { target_node_id: "target", target_thread_id: "received" }
          : null,
      handoff_request:
        kind === "approved"
          ? {
              ...handoffRequest,
              status: "accepted",
              target_thread_id: "received",
            }
          : null,
    });
    renderCenter();
    fireEvent.click(await screen.findByRole("button", { name: "more" }));
    await screen.findByRole("button", { name: "returnToAgent" });
    expect(screen.queryByRole("button", { name: "handoff" })).toBeNull();
  },
);

it("hides the cancelled handoff notice immediately after cancellation", async () => {
  vi.mocked(codexHubApi.getRequirement).mockResolvedValue({
    ...detail,
    can_accept: true,
    handoff_request: handoffRequest,
  });
  vi.mocked(codexHubApi.cancelRequirementHandoff).mockResolvedValue({
    ...handoffRequest,
    status: "cancelled",
  });
  renderCenter();
  fireEvent.click(
    await screen.findByRole("button", { name: "cancelTransfer" }),
  );
  await waitFor(() => expect(screen.queryByText("Gu Windows")).toBeNull());
  expect(screen.queryByText("cancelled")).toBeNull();
  expect(codexHubApi.cancelRequirementHandoff).toHaveBeenCalledWith(
    "handoff-1",
  );
});

it("loads platform assignments when opening my assigned requirements", async () => {
  vi.mocked(codexHubApi.listAssignedRequirements).mockResolvedValue({
    items: [
      {
        requirementNo: "REQ-ASSIGNED",
        title: "平台中分配的需求",
        description: "报告内容",
        responsibleName: "顾佳恒",
        hospitalProjectId: "J400",
        status: "developing",
        progress: 40,
      },
    ],
    total: 1,
    page: 1,
    pageSize: 10,
    platform_url: "https://req.example",
  });
  renderCenter();
  fireEvent.click(await screen.findByText("myAssigned"));
  expect(await screen.findByText("REQ-ASSIGNED")).toBeVisible();
  expect(codexHubApi.listAssignedRequirements).toHaveBeenCalledWith(1);
  expect(screen.queryByText("assignmentsUnavailable")).toBeNull();
});

it("downloads the authenticated delivery package and submits feedback for the current version", async () => {
  const ready: CodexRequirement = {
    ...detail,
    status: "testing",
    platform_status: "ReadyForAcceptance",
    can_accept: true,
    delivery: {
      deliveryId: "delivery-1",
      acceptance: {
        note: "Check sample A",
        package: { fileId: "file-1", fileName: "acceptance.zip", size: 12 },
      },
      decisions: {},
    },
  };
  vi.mocked(codexHubApi.getRequirement).mockResolvedValue(ready);
  const blob = new Blob(["package"]);
  vi.mocked(codexHubApi.downloadAcceptancePackage).mockResolvedValue(blob);
  vi.mocked(codexHubApi.acceptRequirementDelivery).mockResolvedValue({
    ...ready,
    platform_status: "Claimed",
    status: "developing",
    delivery: {
      ...ready.delivery!,
      decisions: {
        "REQ-001": { decision: "rejected", note: "Sample A differs" },
      },
    },
  });
  render(
    <MemoryRouter>
      <RequirementCenter />
    </MemoryRouter>,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "acceptanceButton" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "acceptance.zip" }),
  );
  await waitFor(() =>
    expect(codexHubApi.downloadAcceptancePackage).toHaveBeenCalledWith(
      "node-1",
      "thread-1",
      "file-1",
    ),
  );
  expect(saveBlobAsFile).toHaveBeenCalledWith(blob, "acceptance.zip");
  fireEvent.change(screen.getByRole("textbox", { name: "acceptanceNote" }), {
    target: { value: "Sample A differs" },
  });
  fireEvent.click(screen.getByRole("button", { name: "acceptRejected" }));
  await waitFor(() =>
    expect(codexHubApi.acceptRequirementDelivery).toHaveBeenCalledWith(
      "node-1",
      "thread-1",
      {
        delivery_id: "delivery-1",
        decision: "rejected",
        note: "Sample A differs",
      },
    ),
  );
  expect(await screen.findByText("Sample A differs")).toBeVisible();
});

function renderCenter() {
  return render(
    <ConfigProvider prefixCls="octop" theme={{ token: { motion: false } }}>
      <MemoryRouter>
        <RequirementCenter />
      </MemoryRouter>
    </ConfigProvider>,
  );
}

it("combines hospital and rejection filters across pages without treating unscored items as failed", async () => {
  const example = {
    ...summary,
    requirement_id: "example",
    title: "Example hospital",
    status: "rejected" as const,
    score_passed: false,
  };
  const unscored = {
    ...example,
    requirement_id: "unscored",
    title: "Unscored rejection",
    score_passed: null,
  };
  const queued = {
    ...example,
    requirement_id: "queued",
    title: "Failed score, still developing",
    status: "developing" as const,
  };
  vi.mocked(codexHubApi.getRequirement).mockResolvedValue(null);
  vi.mocked(codexHubApi.listSubmittedRequirements).mockImplementation(
    async (hospital) => ({
      items: hospital
        ? [example, unscored, queued]
        : [
            ...Array.from({ length: 10 }, (_, index) => ({
              ...summary,
              requirement_id: String(index),
              title: `Other requirement ${index}`,
            })),
            example,
            unscored,
            queued,
          ],
      platform_url: null,
    }),
  );
  renderCenter();

  await screen.findByText("Other requirement 0");
  expect(screen.queryByText("Example hospital")).toBeNull();
  const quickFilter = screen.getByRole("combobox", { name: "status" });
  const progressFilter = screen.getByRole("combobox", { name: "progress" });
  const hospital = screen.getByRole("textbox", { name: "hospital" });
  expect(hospital.closest(".octop-input-affix-wrapper")?.parentElement).toBe(
    quickFilter.closest(".octop-select")?.parentElement,
  );
  expect(progressFilter.closest(".octop-select")?.parentElement).toBe(
    quickFilter.closest(".octop-select")?.parentElement,
  );
  const pickOption = async (select: HTMLElement, option: string) => {
    fireEvent.mouseDown(select);
    fireEvent.click(
      await screen.findByText(option, {
        selector: ".octop-select-item-option-content",
      }),
    );
  };

  await pickOption(quickFilter, "rejected");
  expect(await screen.findByText("Example hospital")).toBeVisible();
  expect(screen.getByText("Unscored rejection")).toBeVisible();
  expect(screen.queryByText("Failed score, still developing")).toBeNull();
  await pickOption(quickFilter, "notQualified");
  expect(screen.queryByText("Unscored rejection")).toBeNull();
  expect(screen.getByText("Failed score, still developing")).toBeVisible();
  fireEvent.change(hospital, {
    target: { value: "Example" },
  });
  await waitFor(() =>
    expect(codexHubApi.listSubmittedRequirements).toHaveBeenLastCalledWith(
      "Example",
    ),
  );
  expect(await screen.findByText("Example hospital")).toBeVisible();
  await pickOption(progressFilter, "developing");
  expect(screen.getByText("Failed score, still developing")).toBeVisible();
  expect(screen.queryByText("Example hospital")).toBeNull();
  expect(screen.queryByText("Unscored rejection")).toBeNull();

  await pickOption(quickFilter, "rejected");
  expect(screen.getByText("Unscored rejection")).toBeVisible();
  expect(screen.queryByText("Failed score, still developing")).toBeNull();
});

it("shows requirement metadata and expands the latest progress", async () => {
  renderCenter();

  expect(await screen.findByRole("link", { name: /Export CSV/ })).toBeVisible();
  expect(await screen.findByText("J147")).toBeVisible();
  expect(screen.getByText("alice")).toBeVisible();
  expect(screen.getByText("unassigned")).toBeVisible();

  const progress = screen.getByRole("button", { name: /progress · 60%/ });
  expect(progress).toHaveAttribute("data-tone", "warning");
  fireEvent.click(progress);
  expect(await screen.findByText("60%")).toBeVisible();
  expect(screen.getByText(/status:developing/)).toBeVisible();
  expect(codexHubApi.getRequirement).toHaveBeenCalledWith("node-1", "thread-1");
});

it("does not show submitted attachments in acceptance while keeping delivery downloads", async () => {
  renderCenter();
  fireEvent.click(
    await screen.findByRole("button", { name: "acceptanceButton" }),
  );
  expect(await screen.findByText("noAcceptanceResult")).toBeVisible();
  expect(screen.queryByText("submittedAttachments")).toBeNull();
  expect(screen.queryByText("report-template.xlsx")).toBeNull();
});

it("shows score qualification and acceptance data without a duplicate edit button", async () => {
  renderCenter();

  await screen.findByRole("link", { name: /Export CSV/ });
  fireEvent.click(screen.getByRole("button", { name: /scoreButton/ }));
  expect(await screen.findByText("score 92")).toBeVisible();
  expect(screen.getByText("Acceptance criteria are clear")).toBeVisible();
  expect(screen.getByText("Add an empty-data example")).toBeVisible();
  expect(screen.queryByText("noScoreAdvice")).not.toBeInTheDocument();
  expect(screen.getByText("qualified")).toBeVisible();
  expect(
    screen.getByRole("button", { name: /92 · qualified/ }),
  ).toHaveAttribute("data-tone", "success");
  expect(
    screen.queryByRole("button", { name: "editButton" }),
  ).not.toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "update" })).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: /acceptanceButton/ }));
  expect(screen.getByText("CSV includes all rows")).toBeVisible();
  expect(screen.queryByText("report-template.xlsx")).toBeNull();
});

it("shows the completed requirement's result in the acceptance panel", async () => {
  const result = "CSV export verified.\nAll rows match the source data.";
  vi.mocked(codexHubApi.getRequirement).mockResolvedValue({
    ...detail,
    status: "done",
    progress: 100,
    result,
  });
  renderCenter();

  expect(
    await screen.findByRole("button", { name: /100%.*done/ }),
  ).toHaveAttribute("data-tone", "success");
  fireEvent.click(
    await screen.findByRole("button", { name: "acceptanceButton" }),
  );
  expect(await screen.findByText("acceptanceResult")).toBeVisible();
  expect(
    screen.getByText("CSV export verified. All rows match the source data.")
      .textContent,
  ).toBe(result);
  expect(screen.queryByText("noAcceptanceResult")).not.toBeInTheDocument();
});

it("does not show the previous revision's score while a new revision is being scored", async () => {
  vi.mocked(codexHubApi.getRequirement).mockResolvedValue({
    ...detail,
    events: [
      ...detail.events,
      { at: 1_700_000_101, kind: "updated", by: "alice" },
      {
        at: 1_700_000_102,
        kind: "scorePending",
        by: null,
        score_summary: "Waiting for review",
      },
    ],
  });
  renderCenter();
  fireEvent.click(
    await screen.findByRole("button", { name: /scoreButton.*scorePending/ }),
  );
  expect(await screen.findByText("Waiting for review")).toBeVisible();
  expect(screen.queryByText("score 92")).not.toBeInTheDocument();
  expect(
    screen.queryByText("Acceptance criteria are clear"),
  ).not.toBeInTheDocument();
});

it("shows explicit empty states when a requirement has no score, result or attachments", async () => {
  vi.mocked(codexHubApi.getRequirement).mockResolvedValue({
    ...detail,
    events: [{ at: 1, kind: "submitted", by: "alice" }],
  });
  renderCenter();
  await screen.findByRole("link", { name: /Export CSV/ });
  fireEvent.click(screen.getByRole("button", { name: /scoreButton/ }));
  expect(await screen.findByText("noScore")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /acceptanceButton/ }));
  expect(screen.getByText("noAcceptanceResult")).toBeVisible();
  expect(screen.getByText("noReportSource")).toBeVisible();
  expect(screen.getByText("noAttachments")).toBeVisible();
});

it("emphasizes rejection alongside progress and keeps failure in the score summary", async () => {
  vi.mocked(codexHubApi.getRequirement).mockResolvedValue({
    ...detail,
    status: "rejected",
    events: [{ at: 1, kind: "scoreRejected", by: null, score: 48 }],
  });
  renderCenter();

  const progress = await screen.findByRole("button", {
    name: /progress.*rejected/,
  });
  expect(progress).toHaveClass("octop-btn-dangerous");
  expect(progress).toHaveAttribute("data-tone", "danger");
  expect(
    screen.getByRole("button", { name: /scoreButton.*48.*notQualified/ }),
  ).toHaveClass("octop-btn-dangerous");
});

it("groups card actions into status pills and command controls and opens the editor without expanding a panel", async () => {
  renderCenter();

  const update = await screen.findByRole("button", { name: "update" });
  const progress = screen.getByRole("button", { name: /^progress/ });
  const score = screen.getByRole("button", { name: /^scoreButton/ });
  const acceptance = screen.getByRole("button", { name: "acceptanceButton" });
  const more = screen.getByRole("button", { name: "more" });
  expect(progress.parentElement).toBe(score.parentElement);
  expect(progress.parentElement).toBe(acceptance.parentElement);
  expect(progress.parentElement?.nextElementSibling).toBe(update.parentElement);
  expect(update.parentElement).toBe(more.parentElement);

  fireEvent.click(more);
  const withdraw = await screen.findByRole("button", { name: "withdraw" });
  expect(withdraw).toHaveClass("octop-btn-dangerous");

  fireEvent.click(update);
  expect(screen.getByRole("dialog")).toHaveTextContent("edit requirement");
});

it("withdraws only after confirmation and removes the ticket from the list", async () => {
  renderCenter();

  fireEvent.click(await screen.findByRole("button", { name: "more" }));
  fireEvent.click(await screen.findByRole("button", { name: "withdraw" }));
  await waitFor(() => expect(screen.getByText("withdrawHint")).toBeVisible(), {
    timeout: 3000,
  });
  expect(codexHubApi.withdrawRequirement).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByRole("button", { name: "withdraw" })[1]);
  await waitFor(() =>
    expect(codexHubApi.withdrawRequirement).toHaveBeenCalledWith(
      "node-1",
      "thread-1",
    ),
  );
  expect(await screen.findByText("noSubmissions")).toBeVisible();
});

it("leaves read-only requirements visible without update or withdrawal actions", async () => {
  vi.mocked(codexHubApi.listBots).mockResolvedValue([
    { ...machine, access: "view" },
  ]);
  renderCenter();

  fireEvent.click(
    await screen.findByRole("button", { name: /92 · qualified/ }),
  );
  expect(await screen.findByText("score 92")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: /^(withdraw|update|editButton)$/ }),
  ).not.toBeInTheDocument();
});

it("confirms manual handling with a machine and retries a failed handoff without switching mode again", async () => {
  const manual = {
    ...detail,
    can_accept: true,
    handling_mode: "manual" as const,
  };
  vi.mocked(codexHubApi.getRequirement).mockResolvedValue({
    ...detail,
    can_accept: true,
  });
  vi.mocked(codexHubApi.listBots).mockResolvedValue([
    machine,
    { ...machine, node_id: "target", name: "Gu Windows" },
  ]);
  vi.mocked(codexHubApi.setRequirementHandlingMode).mockImplementation(
    async () => {
      vi.mocked(codexHubApi.getRequirement).mockResolvedValue(manual);
      return manual;
    },
  );
  vi.mocked(codexHubApi.handoffRequirement)
    .mockRejectedValueOnce(new Error("transfer unavailable"))
    .mockResolvedValueOnce(handoffRequest);
  renderCenter();
  fireEvent.click(await screen.findByRole("button", { name: "more" }));
  const manualButton = await screen.findByRole(
    "button",
    { name: "manualHandling" },
    { timeout: 5000 },
  );
  expect(screen.queryByRole("button", { name: "handoff" })).toBeNull();
  fireEvent.click(manualButton);
  let dialog = within(await screen.findByRole("dialog"));
  expect(
    dialog.getByRole("button", { name: "manualHandlingConfirm" }),
  ).toBeDisabled();
  fireEvent.click(dialog.getByRole("button", { name: "cancel" }));
  expect(codexHubApi.setRequirementHandlingMode).not.toHaveBeenCalled();
  expect(codexHubApi.handoffRequirement).not.toHaveBeenCalled();
  fireEvent.click(manualButton);
  dialog = within(await screen.findByRole("dialog"));
  fireEvent.mouseDown(dialog.getByRole("combobox"));
  fireEvent.click(
    await screen.findByText("Gu Windows", {
      selector: ".octop-select-item-option-content",
    }),
  );
  fireEvent.click(
    dialog.getByRole("button", { name: "manualHandlingConfirm" }),
  );
  await waitFor(() => expect(dialog.getByRole("alert")).toBeVisible());
  expect(codexHubApi.setRequirementHandlingMode).toHaveBeenCalledWith(
    "node-1",
    "thread-1",
    "manual",
  );
  expect(codexHubApi.handoffRequirement).toHaveBeenCalledWith(
    "node-1",
    "thread-1",
    { target_node_id: "target" },
  );
  expect(
    vi.mocked(codexHubApi.setRequirementHandlingMode).mock
      .invocationCallOrder[0],
  ).toBeLessThan(
    vi.mocked(codexHubApi.handoffRequirement).mock.invocationCallOrder[0],
  );
  fireEvent.click(
    dialog.getByRole("button", { name: "manualHandlingConfirm" }),
  );
  await waitFor(() =>
    expect(codexHubApi.handoffRequirement).toHaveBeenCalledTimes(2),
  );
  expect(codexHubApi.setRequirementHandlingMode).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("keeps the current handling mode when the platform rejects the change", async () => {
  vi.mocked(codexHubApi.getRequirement).mockResolvedValue({
    ...detail,
    can_accept: true,
    handling_mode: "manual",
  });
  vi.mocked(codexHubApi.setRequirementHandlingMode).mockRejectedValue(
    new Error("Platform unavailable"),
  );
  renderCenter();
  fireEvent.click(await screen.findByRole("button", { name: "more" }));
  fireEvent.click(await screen.findByRole("button", { name: "returnToAgent" }));
  await waitFor(
    () => expect(screen.getByText("confirmAgentHandling")).toBeVisible(),
    { timeout: 3000 },
  );
  fireEvent.click(screen.getByRole("button", { name: "confirm" }));
  await waitFor(() =>
    expect(codexHubApi.setRequirementHandlingMode).toHaveBeenCalledWith(
      "node-1",
      "thread-1",
      "agent",
    ),
  );
  expect(screen.getByRole("button", { name: "returnToAgent" })).toBeVisible();
  expect(screen.queryByText("agentHandling")).toBeNull();
});

it("shows scoring retry only inside the failed score details and refreshes pending state", async () => {
  const failed: CodexRequirement = {
    ...detail,
    can_accept: true,
    platform_status: "Scoring",
    events: [detail.events[0], { at: 2, by: null, kind: "scoreFailed" }],
  };
  const pending: CodexRequirement = {
    ...failed,
    events: [detail.events[0], { at: 3, by: null, kind: "scorePending" }],
  };
  vi.mocked(codexHubApi.getRequirement).mockResolvedValue(failed);
  vi.mocked(codexHubApi.retryRequirementScore).mockImplementation(async () => {
    vi.mocked(codexHubApi.getRequirement).mockResolvedValue(pending);
    return pending;
  });
  renderCenter();
  const scoreButton = await screen.findByRole(
    "button",
    { name: /scoreButton.*scoreFailed/ },
    { timeout: 5000 },
  );
  expect(screen.queryByRole("button", { name: "retryScore" })).toBeNull();
  fireEvent.click(scoreButton);
  fireEvent.click(await screen.findByRole("button", { name: "retryScore" }));
  await waitFor(() =>
    expect(codexHubApi.retryRequirementScore).toHaveBeenCalledWith(
      "node-1",
      "thread-1",
    ),
  );
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "retryScore" })).toBeNull(),
  );
  expect(
    await screen.findByRole("button", { name: /scoreButton.*scorePending/ }),
  ).toBeVisible();
});
