import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CodexNodeSession } from "../../api/modules/codexHub";

const saved: Array<{ name: string; size: number }> = [];
vi.mock("../../utils/saveBlobAsFile", () => ({
  saveBlobAsFile: async (blob: Blob, name: string) => {
    saved.push({ name, size: blob.size });
  },
}));

import { splitFileCitations } from "./chatUtils";
import ThreadItemView from "./ThreadItemView";

const DOCX = "D:/gaoyanshou/儿童/游戏介绍/时光小旅人游戏介绍.docx";
const XLSX = "D:/gaoyanshou/儿童/游戏介绍/时光小旅人内容介绍与目录.xlsx";
const ANSWER = [
  "已检查排版和时长计算。",
  "",
  "Word：3 页游戏介绍。",
  "",
  `:codex-file-citation{path="${DOCX}" purpose="output"}`,
  "",
  "Excel：游戏概览。",
  "",
  `:codex-file-citation{path="${XLSX}" purpose="output"}`,
].join("\n");

describe("splitFileCitations", () => {
  it("splits an answer around file citations", () => {
    expect(splitFileCitations(ANSWER).map((p) => p.kind)).toEqual([
      "text",
      "file",
      "text",
      "file",
    ]);
    expect(splitFileCitations("plain")).toEqual([
      { kind: "text", text: "plain" },
    ]);
    // Without a path the directive is left as text.
    expect(splitFileCitations(':codex-file-citation{x="1"}')).toEqual([
      { kind: "text", text: ':codex-file-citation{x="1"}' },
    ]);
  });
});

describe("FileCitation in an answer", { timeout: 20_000 }, () => {
  it("shows file cards that preview and download", async () => {
    const call = vi.fn(async () => ({ dataBase64: "aGk=" }));
    const session = { call } as unknown as CodexNodeSession;
    const onOpenFile = vi.fn();
    render(
      <ThreadItemView
        item={{ id: "a1", type: "agentMessage", text: ANSWER }}
        session={session}
        threadId="t1"
        onOpenFile={onOpenFile}
      />,
    );
    expect(await screen.findByText("时光小旅人游戏介绍.docx")).toBeTruthy();
    expect(screen.getByText("时光小旅人内容介绍与目录.xlsx")).toBeTruthy();
    expect(screen.queryByText(/codex-file-citation/)).toBeNull();
    expect(screen.getAllByTestId("codex-file-citation")).toHaveLength(2);

    fireEvent.click(screen.getByText("时光小旅人游戏介绍.docx"));
    expect(onOpenFile).toHaveBeenCalledWith(DOCX);

    fireEvent.click(screen.getAllByLabelText("codexHub.preview.download")[1]);
    await waitFor(() =>
      expect(saved).toEqual([
        { name: "时光小旅人内容介绍与目录.xlsx", size: 2 },
      ]),
    );
    expect(call).toHaveBeenCalledWith("fs/readFile", {
      path: XLSX,
      octopThreadId: "t1",
    });
  });
});
