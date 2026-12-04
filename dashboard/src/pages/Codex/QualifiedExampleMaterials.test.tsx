import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import QualifiedExampleMaterials from "./QualifiedExampleMaterials";

const api = vi.hoisted(() => ({
  list: vi.fn(),
  download: vi.fn(),
  save: vi.fn(),
}));
vi.mock("../../api/modules/codexHub", () => ({
  codexHubApi: {
    getQualifiedExampleFiles: api.list,
    downloadQualifiedExampleFile: api.download,
  },
}));
vi.mock("../../utils/saveBlobAsFile", () => ({ saveBlobAsFile: api.save }));

const files = [
  {
    fileId: "document.pptx",
    fileName: "需求文档.pptx",
    role: "RequirementDocument",
    size: 1200,
    image: false,
  },
  {
    fileId: "screenshot.png",
    fileName: "位置截图.png",
    role: "Screenshot",
    size: 2048,
    image: true,
  },
];
const blob = new Blob(["actual bytes"], { type: "image/png" });

beforeEach(() => {
  api.list.mockReset().mockResolvedValue(files);
  api.download.mockReset().mockResolvedValue(blob);
  api.save.mockReset().mockResolvedValue(undefined);
  URL.createObjectURL = vi.fn(() => "blob:qualified-example");
  URL.revokeObjectURL = vi.fn();
});

describe("Qualified requirement materials", () => {
  it("downloads document bytes only when requested", async () => {
    render(<QualifiedExampleMaterials />);
    await screen.findByText("需求文档.pptx");
    expect(api.download).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getAllByRole("button", { name: "common.download" })[0],
    );
    await waitFor(() =>
      expect(api.save).toHaveBeenCalledWith(blob, "需求文档.pptx"),
    );
    expect(api.download).toHaveBeenCalledWith(
      "document.pptx",
      expect.any(AbortSignal),
    );
  });

  it("previews image bytes and releases the object URL on unmount", async () => {
    const { unmount } = render(<QualifiedExampleMaterials />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "codexHub.requirement.exampleViewImage",
      }),
    );
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledWith(blob));
    expect(api.download).toHaveBeenCalledWith(
      "screenshot.png",
      expect.any(AbortSignal),
    );
    expect(api.save).not.toHaveBeenCalled();
    expect(
      screen
        .getAllByAltText("位置截图.png")
        .some((node) => node.getAttribute("src") === "blob:qualified-example"),
    ).toBe(true);
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:qualified-example");
  });

  it("retries a failed material listing", async () => {
    api.list.mockRejectedValueOnce(new Error("offline"));
    render(<QualifiedExampleMaterials />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "codexHub.requirement.exampleMaterialsFailed",
    );
    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    expect(await screen.findByText("需求文档.pptx")).toBeVisible();
  });

  it("cancels an image request when the example is closed", async () => {
    let finish: (value: Blob) => void = () => {};
    api.download.mockImplementation(
      () =>
        new Promise<Blob>((resolve) => {
          finish = resolve;
        }),
    );
    const { unmount } = render(<QualifiedExampleMaterials />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "codexHub.requirement.exampleViewImage",
      }),
    );
    const signal = api.download.mock.calls[0][1] as AbortSignal;
    unmount();
    expect(signal.aborted).toBe(true);
    finish(blob);
    await Promise.resolve();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});
