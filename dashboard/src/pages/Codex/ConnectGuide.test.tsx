import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { codexHubApi, codexWindowsLauncher } from "../../api/modules/codexHub";
import ConnectGuide, { EnrollmentGuide } from "./ConnectGuide";

// Vite `define` global; same-origin in tests.
vi.stubGlobal("BASE_URL", "");

describe("ConnectGuide", () => {
  it("offers a per-OS one-liner carrying the machine token", () => {
    // react-i18next is auto-mocked in src/test/setup.ts: t(key) -> key.
    render(<ConnectGuide token="cxn_abc" />);
    fireEvent.click(screen.getByText("Linux"));
    expect(
      screen.getByText(
        /curl -fsSL .*\/api\/codex\/connect\.sh \| OCTOP_CODEX_SERVER=.* OCTOP_CODEX_TOKEN=cxn_abc sh/,
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByText("Windows"));
    expect(screen.getByText("codexHub.connect.download")).toBeTruthy();
    expect(
      screen.getByText(
        /OCTOP_CODEX_TOKEN='cxn_abc'; irm .*connect\.ps1 \| iex/,
      ),
    ).toBeTruthy();
  });

  it("builds a CRLF Windows launcher", () => {
    const text = codexWindowsLauncher("cxn_abc");
    expect(text.startsWith("@echo off\r\n")).toBe(true);
    expect(text).toContain('set "OCTOP_CODEX_TOKEN=cxn_abc"');
    expect(text).toContain("/api/codex/connect.ps1");
    // Download then -File: no `irm | iex` cradle on the command line.
    expect(text).not.toContain("| iex");
    expect(text).toContain("-File");
  });

  it("puts only the short-lived code into the Workspace launcher", () => {
    const text = codexWindowsLauncher("cxe_test", true);
    expect(text).toContain('set "OCTOP_CODEX_ENROLLMENT=cxe_test"');
    expect(text).toContain('set "OCTOP_CODEX_TOKEN="');
  });

  it("offers a refresh when the code expires and cancels polling on unmount", async () => {
    const status = vi.spyOn(codexHubApi, "enrollmentStatus").mockResolvedValue({
      state: "expired",
      node_id: "node",
    });
    const onRefresh = vi.fn();
    const onOnline = vi.fn();
    const { unmount } = render(
      <EnrollmentGuide
        enrollment={{
          node_id: "node",
          enrollment_id: "attempt",
          code: "cxe_test",
          expires_at: 1,
        }}
        onRefresh={onRefresh}
        onOnline={onOnline}
        refreshing={false}
      />,
    );
    await screen.findByText("codexHub.connect.status.expired");
    fireEvent.click(
      screen.getByRole("button", {
        name: "codexHub.connect.refreshEnrollment",
      }),
    );
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(onOnline).not.toHaveBeenCalled();
    unmount();
    expect(status.mock.calls[0][1].aborted).toBe(true);
    status.mockRestore();
  });
});
