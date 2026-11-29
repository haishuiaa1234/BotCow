import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { codexHubApi } from "../../api/modules/codexHub";
import * as apiRequest from "../../api/request";
import * as clipboard from "../../utils/copyText";
import * as fileDownload from "../../utils/saveBlobAsFile";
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
    "copies the site and %s credential separately from the installer",
    async (prefix) => {
      const template = new Blob(["MZ"]);
      const request = vi
        .spyOn(apiRequest, "requestBlob")
        .mockResolvedValue(template);
      const copy = vi.spyOn(clipboard, "copyText").mockResolvedValue(true);
      const save = vi
        .spyOn(fileDownload, "saveBlobAsFile")
        .mockResolvedValue(undefined);
      vi.spyOn(codexHubApi, "enrollmentStatus").mockResolvedValue({
        state: "pending",
        node_id: "node",
      });
      const credential = prefix + "A".repeat(43);
      const { unmount } = render(
        prefix === "cxe_" ? (
          <EnrollmentGuide
            enrollment={{
              node_id: "node",
              enrollment_id: "attempt",
              code: credential,
              expires_at: Date.now() / 1000 + 600,
            }}
            onOnline={vi.fn()}
            onRefresh={vi.fn()}
            refreshing={false}
          />
        ) : (
          <ConnectGuide token={credential} />
        ),
      );
      try {
        fireEvent.click(screen.getByText("Windows"));
        fireEvent.click(
          screen.getByRole("button", {
            name: "codexHub.connect.downloadWorkspace",
          }),
        );
        await waitFor(() =>
          expect(save).toHaveBeenCalledWith(
            template,
            "workspace-codex-setup.exe",
          ),
        );
        expect(request.mock.calls).toEqual([["/codex/windows-setup.exe"]]);
        expect(copy).toHaveBeenCalledWith(
          ["OCTOP-CODEX-SETUP-2", window.location.origin, credential].join(
            "\n",
          ),
        );
      } finally {
        unmount();
        vi.restoreAllMocks();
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
