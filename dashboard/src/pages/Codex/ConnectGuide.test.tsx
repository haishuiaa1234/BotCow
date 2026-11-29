import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { codexHubApi, codexWindowsInstaller } from "../../api/modules/codexHub";
import * as apiRequest from "../../api/request";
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
    expect(screen.getByText("codexHub.connect.downloadWorkspace")).toBeTruthy();
    expect(
      screen.getByText(
        /OCTOP_CODEX_TOKEN='cxn_abc'; irm .*connect\.ps1 \| iex/,
      ),
    ).toBeTruthy();
  });

  it.each(["cxe_", "cxn_"])(
    "embeds %s credentials locally in the installer",
    async (prefix) => {
      const request = vi
        .spyOn(apiRequest, "requestBlob")
        .mockResolvedValue(new Blob(["MZ"]));
      const credential = prefix + "A".repeat(43);
      try {
        const installer = await codexWindowsInstaller(credential);
        const text = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsText(installer);
        });
        expect(request.mock.calls).toEqual([["/codex/windows-setup.exe"]]);
        expect(installer.size).toBe(514);
        expect(text.trimEnd().split("\n")).toEqual([
          "MZOCTOP-CODEX-SETUP-1",
          window.location.origin,
          credential,
        ]);
      } finally {
        request.mockRestore();
      }
    },
  );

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
