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
    expect(screen.queryByText(/cxn_abc/)).not.toBeInTheDocument();
  });

  it.each(["cxe_", "cxn_"])(
    "hands off the site and %s credential through the downloaded installer",
    async (prefix) => {
      const template = new Blob(["MZ"]);
      const request = vi
        .spyOn(apiRequest, "requestBlob")
        .mockResolvedValue(template);
      const copy = vi.spyOn(clipboard, "copyText").mockResolvedValue(true);
      const save = vi
        .spyOn(fileDownload, "saveLocalBlobAsFile")
        .mockImplementation(() => undefined);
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
        await waitFor(() => expect(save).toHaveBeenCalledOnce());
        const [[blob, filename]] = save.mock.calls;
        expect(filename).toBe("workspace-codex-setup.exe");
        expect(blob.size).toBe(template.size + 1024);
        const footer = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsText(blob.slice(-1024));
        });
        expect(request.mock.calls).toEqual([["/codex/windows-setup.exe"]]);
        expect(copy).not.toHaveBeenCalled();
        expect(
          screen.queryByText(new RegExp(credential)),
        ).not.toBeInTheDocument();
        const [header, payload] = footer.trimEnd().split("\n");
        expect(header).toBe("OCTOP-CODEX-SETUP-3");
        expect(JSON.parse(payload)).toEqual({
          server: window.location.origin,
          credential,
          ...(prefix === "cxe_" ? { enrollment_id: "attempt" } : {}),
        });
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
    fireEvent.click(screen.getByText("Linux"));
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

  it("defaults Antigravity & Claude installer download full-access switch to ON and allows turning it OFF", async () => {
    const request = vi
      .spyOn(apiRequest, "requestBlob")
      .mockResolvedValue(new Blob(["PK"]));
    const save = vi
      .spyOn(fileDownload, "saveLocalBlobAsFile")
      .mockImplementation(() => undefined);
    const credential = "cxn_" + "B".repeat(43);

    render(<ConnectGuide token={credential} />);
    fireEvent.click(screen.getByText("Antigravity Bot"));
    fireEvent.click(screen.getByText("Windows"));

    const toggle = screen.getByRole("switch", {
      name: "codexHub.connect.fullAccessLabel",
    });
    expect(toggle).toHaveAttribute("aria-checked", "true");

    fireEvent.click(
      screen.getByRole("button", {
        name: "codexHub.connect.downloadAntigravity",
      }),
    );
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({
      credential,
      full_access: true,
    });

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(
      screen.getByRole("button", {
        name: "codexHub.connect.downloadAntigravity",
      }),
    );
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toMatchObject({
      credential,
      full_access: false,
    });

    fireEvent.click(screen.getByText("Linux"));
    expect(screen.getByText(/OCTOP_BOT_FULL_ACCESS=0/)).toBeTruthy();

    vi.restoreAllMocks();
  });
});
