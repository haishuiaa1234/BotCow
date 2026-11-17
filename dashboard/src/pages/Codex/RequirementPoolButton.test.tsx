import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import RequirementPoolButton from "./RequirementPoolButton";

const KEY = "octop.codex.requirementPool:n1:t1";

describe("RequirementPoolButton", { timeout: 20_000 }, () => {
  beforeEach(() => window.localStorage.clear());

  it("lists pooled files, opens one and removes the ones not needed", async () => {
    window.localStorage.setItem(
      KEY,
      JSON.stringify(["/repo/docs/spec.md", "/repo/report.xlsx"]),
    );
    const onOpen = vi.fn();
    // react-i18next is auto-mocked in src/test/setup.ts: t(key) -> key.
    render(<RequirementPoolButton nodeId="n1" threadId="t1" onOpen={onOpen} />);
    fireEvent.click(screen.getByText("codexHub.pool.button"));

    fireEvent.click(await screen.findByText("spec.md"));
    expect(onOpen).toHaveBeenCalledWith("/repo/docs/spec.md");
    expect(screen.getByText("report.xlsx")).toBeTruthy();

    fireEvent.click(screen.getAllByLabelText("codexHub.pool.remove")[0]);
    await waitFor(() => expect(screen.queryByText("spec.md")).toBeNull());
    expect(JSON.parse(window.localStorage.getItem(KEY) ?? "[]")).toEqual([
      "/repo/report.xlsx",
    ]);

    fireEvent.click(screen.getByLabelText("codexHub.pool.remove"));
    expect(await screen.findByText("codexHub.pool.empty")).toBeTruthy();
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });
});
