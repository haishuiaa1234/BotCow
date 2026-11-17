import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CodexNodeSession } from "../../api/modules/codexHub";

const docs: Array<{ kind: string; filename: string; size: number }> = [];

// The real viewer pulls in react-pdf / docx-preview; record what it gets.
vi.mock("../../components/DocumentPreviewCore", () => ({
  default: ({
    kind,
    filename,
    fetchBlob,
  }: {
    kind: string;
    filename: string;
    fetchBlob: () => Promise<Blob>;
  }) => {
    void fetchBlob().then((b) => docs.push({ kind, filename, size: b.size }));
    return <div>doc viewer</div>;
  },
}));

import FilePreview from "./FilePreview";

URL.createObjectURL = vi.fn(() => "blob:preview");
URL.revokeObjectURL = vi.fn();

const session = (base64: string) =>
  ({
    call: vi.fn(async () => ({ dataBase64: base64 })),
  }) as unknown as CodexNodeSession;

describe("FilePreview", { timeout: 20_000 }, () => {
  it.each([
    ["D:/docs/报告.docx", "word"],
    ["D:/docs/data.xlsx", "excel"],
    ["/home/me/spec.pdf", "pdf"],
  ])("renders %s with the document viewer", async (path, kind) => {
    docs.length = 0;
    // A zip header followed by NULs: shown as "binary" before this change.
    render(
      <FilePreview
        session={session("UEsDBAAA")}
        target={{ path }}
        onClose={() => {}}
      />,
    );
    expect(await screen.findByText("doc viewer")).toBeTruthy();
    expect(screen.queryByText("codexHub.preview.binary")).toBeNull();
    await waitFor(() =>
      expect(docs).toEqual([
        { kind, filename: path.split("/").at(-1), size: 6 },
      ]),
    );
  });
  it("adds the previewed file to the thread's requirement pool and back out", async () => {
    window.localStorage.clear();
    const key = "octop.codex.requirementPool:n1:t1";
    render(
      <FilePreview
        session={session("aGk=")}
        target={{ path: "D:/out/notes.md" }}
        nodeId="n1"
        threadId="t1"
        onClose={() => {}}
      />,
    );
    fireEvent.click(await screen.findByText("codexHub.preview.poolAdd"));
    expect(JSON.parse(window.localStorage.getItem(key)!)).toEqual([
      "D:/out/notes.md",
    ]);
    fireEvent.click(await screen.findByText("codexHub.preview.pooled"));
    expect(window.localStorage.getItem(key)).toBeNull();
    expect(screen.getByText("codexHub.preview.poolAdd")).toBeTruthy();
  });

  it("offers no pool button without a thread", async () => {
    render(
      <FilePreview
        session={session("aGk=")}
        target={{ path: "D:/out/notes.md" }}
        nodeId="n1"
        onClose={() => {}}
      />,
    );
    expect(await screen.findByText("codexHub.preview.download")).toBeTruthy();
    expect(screen.queryByText("codexHub.preview.poolAdd")).toBeNull();
  });
});
