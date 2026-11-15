import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import CodexProcessSummary, { processIsStreaming } from "./CodexProcessSummary";

describe("CodexProcessSummary", () => {
  it("combines one turn's reasoning items into one collapsed process fold", () => {
    render(
      <CodexProcessSummary
        items={[
          { id: "r1", type: "reasoning", summary: "first thought" },
          { id: "r2", type: "reasoning", summaryText: "second thought" },
          {
            id: "c1",
            type: "commandExecution",
            command: "pytest -q",
            status: "completed",
            aggregatedOutput: "passed",
          },
        ]}
      />,
    );

    expect(
      document.querySelectorAll("[data-codex-process-summary]").length,
    ).toBe(1);
    expect(screen.queryByText("first thought")).toBeNull();

    fireEvent.click(screen.getByRole("button"));

    expect(screen.getByText("first thought")).toBeTruthy();
    expect(screen.getByText("second thought")).toBeTruthy();
    expect(screen.getByText("passed")).toBeTruthy();
  });

  it("starts collapsed while a turn is streaming", () => {
    render(
      <CodexProcessSummary
        isStreaming
        items={[{ id: "r1", type: "reasoning", summary: "live thought" }]}
      />,
    );

    expect(screen.getByRole("button")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryByText("live thought")).toBeNull();
  });

  it("does not mark an untagged history group as the active turn", () => {
    expect(processIsStreaming("live", "turn-2")).toBe(false);
    expect(processIsStreaming("turn:turn-2", "turn-2")).toBe(true);
  });
});
