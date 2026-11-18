import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CodexNodeSession } from "../../api/modules/codexHub";
import FilePreview from "./FilePreview";
import WorkspaceFiles from "./WorkspaceFiles";
import ThreadItemView from "./ThreadItemView";
import { parseFileRef } from "./chatUtils";

const save = vi.hoisted(() => vi.fn(async (_blob: Blob, _name: string) => {}));
vi.mock("../../utils/saveBlobAsFile", () => ({ saveBlobAsFile: save }));
vi.mock("./CodeEditor", () => ({ default: () => <div>editor</div> }));
URL.createObjectURL = vi.fn(() => "blob:download");
URL.revokeObjectURL = vi.fn();

beforeEach(() => save.mockClear());

describe("Codex file downloads", () => {
  it.each(["hello", "\0\xff\x01", "\0".repeat(1024 * 1024 + 1)])(
    "downloads workspace files independently of the preview format %#",
    async (content) => {
      const name = "验收报告.unknown";
      const call = vi.fn(async (method: string) =>
        method === "fs/readDirectory"
          ? { entries: [{ fileName: name, isDirectory: false, isFile: true }] }
          : { dataBase64: btoa(content) },
      );
      render(
        <WorkspaceFiles
          session={{ call } as unknown as CodexNodeSession}
          root="D:/验收GENESIS"
          canEdit={false}
        />,
      );
      fireEvent.click(await screen.findByText(name));
      const button = await screen.findByRole("button", {
        name: "codexHub.preview.download",
      });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      await waitFor(() => expect(save).toHaveBeenCalledOnce());
      expect(save.mock.calls[0][1]).toBe(name);
      expect(save.mock.calls[0][0].size).toBe(content.length);
      expect(call).toHaveBeenLastCalledWith("fs/readFile", {
        path: `D:/验收GENESIS/${name}`,
      });
    },
  );

  it("downloads binary answer files through the preview using the thread context", async () => {
    const path = "D:/验收GENESIS/报告.dat";
    const call = vi.fn(async () => ({ dataBase64: "AP8B" }));
    render(
      <FilePreview
        session={{ call } as unknown as CodexNodeSession}
        target={{ path }}
        threadId="t-genesis"
        onClose={() => {}}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "codexHub.preview.download" }),
    );
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0].size).toBe(3);
    expect(save.mock.calls[0][1]).toBe("报告.dat");
    expect(call).toHaveBeenCalledWith("fs/readFile", {
      path,
      octopThreadId: "t-genesis",
    });
  });

  it("offers download beside ordinary Markdown file links", async () => {
    const onOpenFile = vi.fn();
    const onDownloadFile = vi.fn();
    render(
      <ThreadItemView
        item={{
          id: "a1",
          type: "agentMessage",
          text: "[报告](D:/验收GENESIS/报告.pdf) and [网站](https://example.com)",
        }}
        onOpenFile={onOpenFile}
        onDownloadFile={onDownloadFile}
      />,
    );
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: "common.download" },
        { timeout: 15_000 },
      ),
    );
    expect(parseFileRef(onDownloadFile.mock.calls[0][0])).toEqual({
      path: "D:/验收GENESIS/报告.pdf",
    });
    expect(onOpenFile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("报告"));
    expect(parseFileRef(onOpenFile.mock.calls[0][0])).toEqual({
      path: "D:/验收GENESIS/报告.pdf",
    });
    expect(screen.getByText("网站").closest("a")).toHaveAttribute(
      "href",
      "https://example.com",
    );
  }, 20_000);
});
