import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import MarkdownActions from "./MarkdownActions";
import { imApi } from "../../api/modules/im";

vi.mock("../../api/modules/im", () => ({
  imApi: {
    openDocument: vi.fn(),
    document: vi.fn(),
    proposal: vi.fn(),
    acceptProposal: vi.fn(),
  },
}));

const doc = {
  id: "f".repeat(32),
  version: 1,
  title: "Plan.md",
  text: "📄计划\n原文\n结尾",
};
const selection = { id: doc.id, version: 1, start: 4, end: 6 };
const proposal = {
  id: "b".repeat(32),
  selection,
  original: "原文",
  replacement: "新文",
  accepted: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(imApi.openDocument).mockResolvedValue(doc);
  vi.mocked(imApi.document).mockResolvedValue(doc);
  vi.mocked(imApi.proposal).mockResolvedValue(proposal);
});

it("passes Unicode offsets and a pinned version from the selected Markdown to the composer", async () => {
  const selected = vi.fn();
  render(
    <MarkdownActions
      group="g"
      source={{ kind: "message", id: "m", title: doc.title, text: doc.text }}
      onSelect={selected}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "markdown.useAnswer" }));
  const editor = (await screen.findByLabelText(
    "markdown.current",
  )) as HTMLTextAreaElement;
  editor.focus();
  editor.setSelectionRange(5, 7);
  fireEvent.select(editor);
  fireEvent.click(
    await screen.findByRole("button", { name: "markdown.mentionSelection" }),
  );
  expect(selected).toHaveBeenCalledWith({ group: "g", doc, range: selection });
});

it("sends the whole latest version directly from a document card", async () => {
  const selected = vi.fn();
  render(
    <MarkdownActions
      group="g"
      source={{ kind: "document", id: doc.id }}
      onSelect={selected}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "markdown.collaborate" }));
  await waitFor(() =>
    expect(selected).toHaveBeenCalledWith({
      group: "g",
      doc,
      range: { ...selection, start: 0, end: Array.from(doc.text).length },
    }),
  );
});

it("displays the actual replacement before accepting and reloads on a race", async () => {
  vi.mocked(imApi.acceptProposal).mockRejectedValue(
    new Error("Request failed: 409 Conflict"),
  );
  render(
    <MarkdownActions
      group="g"
      source={{ kind: "document", id: doc.id, proposal: proposal.id }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "markdown.review" }));
  expect(await screen.findByText("+ 新文")).toBeVisible();
  expect(imApi.acceptProposal).not.toHaveBeenCalled();
  vi.mocked(imApi.document).mockResolvedValue({
    ...doc,
    version: 2,
    text: "another editor",
  });
  fireEvent.click(screen.getByRole("button", { name: "markdown.accept" }));
  expect(await screen.findByDisplayValue("another editor")).toBeVisible();
  expect(screen.queryByRole("button", { name: "markdown.accept" })).toBeNull();
});
