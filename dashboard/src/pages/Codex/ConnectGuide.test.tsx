import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { codexWindowsLauncher } from "../../api/modules/codexHub";
import ConnectGuide from "./ConnectGuide";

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
});
