import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import {
  codexHubApi,
  type CodexAssignedRequirementDetail,
} from "../../api/modules/codexHub";
import ManualAcceptanceAction from "./ManualAcceptanceAction";

vi.mock("../../api/modules/codexHub", () => ({
  codexHubApi: {
    getAssignedRequirement: vi.fn(),
    submitManualAcceptance: vi.fn(),
  },
}));
const detail: CodexAssignedRequirementDetail = {
  requirementNo: "REQ-MANUAL",
  title: "Manual report",
  description: "Details",
  responsibleName: "顾佳恒",
  hospitalProjectId: "J400",
  status: "developing",
  progress: 40,
  acceptanceCriteria: "All rows",
  files: [],
  revision: 3,
  handlingMode: "manual",
  canSubmitManualAcceptance: true,
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(codexHubApi.getAssignedRequirement).mockResolvedValue(detail);
  vi.mocked(codexHubApi.submitManualAcceptance).mockResolvedValue({
    ...detail,
    canSubmitManualAcceptance: false,
  });
});

it.each(["agent", "manual"] as const)(
  "hides manual upload when %s has no manual submission permission",
  async (mode) => {
    vi.mocked(codexHubApi.getAssignedRequirement).mockResolvedValue({
      ...detail,
      handlingMode: mode,
      canSubmitManualAcceptance: false,
    });
    render(<ManualAcceptanceAction number={detail.requirementNo} />);
    await waitFor(() =>
      expect(codexHubApi.getAssignedRequirement).toHaveBeenCalled(),
    );
    expect(
      screen.queryByRole("button", {
        name: "codexHub.requirement.submitManualAcceptance",
      }),
    ).toBeNull();
  },
);

it("requires a result and submits an optional file without any Git fields", async () => {
  const changed = vi.fn();
  render(
    <ManualAcceptanceAction
      number={detail.requirementNo}
      onSubmitted={changed}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: "codexHub.requirement.submitManualAcceptance",
    }),
  );
  const submit = screen.getByRole("button", {
    name: "codexHub.requirement.submitForAcceptance",
  });
  expect(submit).toBeDisabled();
  fireEvent.change(
    screen.getByRole("textbox", { name: "codexHub.requirement.manualResult" }),
    { target: { value: "处理结果符合要求" } },
  );
  fireEvent.change(
    screen.getByLabelText("codexHub.requirement.manualResultFile"),
    {
      target: {
        files: [new File(["report"], "验收.txt", { type: "text/plain" })],
      },
    },
  );
  fireEvent.click(submit);
  await waitFor(() =>
    expect(codexHubApi.submitManualAcceptance).toHaveBeenCalledWith(
      "REQ-MANUAL",
      {
        expectedRevision: 3,
        expectedDeliveryId: null,
        note: "处理结果符合要求",
        url: null,
        file: { name: "验收.txt", content: btoa("report") },
      },
    ),
  );
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
});

it("preserves the form when submission fails and allows a retry", async () => {
  vi.mocked(codexHubApi.submitManualAcceptance).mockRejectedValueOnce(
    new Error("platform unavailable"),
  );
  render(<ManualAcceptanceAction number={detail.requirementNo} />);
  fireEvent.click(
    await screen.findByRole("button", {
      name: "codexHub.requirement.submitManualAcceptance",
    }),
  );
  const note = screen.getByRole("textbox", {
    name: "codexHub.requirement.manualResult",
  });
  fireEvent.change(note, { target: { value: "人工结果" } });
  fireEvent.click(
    screen.getByRole("button", {
      name: "codexHub.requirement.submitForAcceptance",
    }),
  );
  await waitFor(() =>
    expect(screen.getByText("platform unavailable")).toBeVisible(),
  );
  expect(note).toHaveValue("人工结果");
  fireEvent.click(
    screen.getByRole("button", {
      name: "codexHub.requirement.submitForAcceptance",
    }),
  );
  await waitFor(() =>
    expect(codexHubApi.submitManualAcceptance).toHaveBeenCalledTimes(2),
  );
});
