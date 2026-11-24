import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, it, expect, vi } from "vitest";
import { AnswerQuestions } from "./AnswerQuestions";
import AnswerText from "./AnswerText";
import {
  imApi,
  type AnswerReply,
  type ImDiscussion,
} from "../../api/modules/im";

vi.mock("../../api/modules/im", () => ({
  imApi: {
    findDiscussion: vi.fn(),
    startDiscussion: vi.fn(),
    answerReplies: vi.fn(),
    bots: vi.fn(),
    contacts: vi.fn(),
    branchTask: vi.fn(),
    dispatchCollaboration: vi.fn(),
  },
}));
vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 1 }),
}));
vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, i18n: { language: "en" } }) };
});
vi.mock("../../components/Markdown/LazyMarkdown", () => ({
  default: ({ content }: { content: string }) => <p>{content}</p>,
}));
const room = { discussion_id: "d", group_id: "g" } as ImDiscussion;
const surface = {
  kind: "codex_collaboration" as const,
  nodeId: "n",
  threadId: "source",
  origin: "thread" as const,
};
let rows: AnswerReply[];
function view() {
  return render(
    <AnswerQuestions surface={surface} ids={["a", "b"]}>
      <article aria-label="first">
        <AnswerText id="a">
          <p>Retry three times only.</p>
        </AnswerText>
      </article>
      <article aria-label="second">
        <AnswerText id="b">
          <p>Second independent answer.</p>
        </AnswerText>
      </article>
    </AnswerQuestions>,
  );
}
function select(p: HTMLElement, start: number, end: number) {
  const range = document.createRange();
  range.setStart(p.firstChild!, start);
  range.setEnd(p.firstChild!, end);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}
beforeEach(() => {
  vi.resetAllMocks();
  rows = [];
  vi.mocked(imApi.findDiscussion).mockResolvedValue(room);
  vi.mocked(imApi.startDiscussion).mockResolvedValue(room);
  vi.mocked(imApi.answerReplies).mockImplementation(async () =>
    rows.map((r) => ({ ...r })),
  );
  vi.mocked(imApi.bots).mockResolvedValue({
    agents: [
      {
        agent_id: "qa",
        im_user_id: "octop_agent_qa",
        kind: "expert",
        name: "QA",
      },
      {
        agent_id: "t",
        im_user_id: "octop_agent_t",
        kind: "team",
        name: "Team",
      },
    ],
    codex: [
      {
        node_id: "build",
        im_user_id: "octop_codex_build",
        online: true,
        name: "Build",
      },
      {
        node_id: "away",
        im_user_id: "octop_codex_away",
        online: false,
        name: "Away",
      },
    ],
  });
  vi.mocked(imApi.dispatchCollaboration).mockImplementation(
    async (_id, body) => {
      const q = body.answer_quote!;
      const row: AnswerReply = {
        ...q,
        task_id: body.message_id!,
        recipient: body.bot_user_ids[0],
        bot_user_id: body.bot_user_ids[0],
        status: "queued",
        result: "",
        instruction: body.text,
      };
      rows.push(row);
      return { accepted: true, task_id: row.task_id };
    },
  );
});
it("asks an expert or machine from the selected passage, then anchors concurrent replies across a reload", async () => {
  const page = view();
  for (const [body, start, end, who, question] of [
    ["Retry three times only.", 6, 17, "QA", "Why three?"],
    ["Second independent answer.", 7, 18, "Build", "Which job?"],
  ] as const) {
    const text = screen.getByText(body);
    select(text, start, end);
    fireEvent.contextMenu(text);
    expect(await screen.findByRole("button", { name: /^Away/ })).toBeDisabled();
    expect(screen.queryByText("Team")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: who }));
    expect(
      within(screen.getByRole("dialog")).getByText(body.slice(start, end)),
    ).toBeVisible();
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: question } });
    const before = vi.mocked(imApi.dispatchCollaboration).mock.calls.length;
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(imApi.dispatchCollaboration).toHaveBeenCalledTimes(before);
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }
  expect(imApi.dispatchCollaboration).toHaveBeenCalledWith(
    "d",
    expect.objectContaining({
      text: "Why three?",
      bot_user_ids: ["octop_agent_qa"],
      include_source_context: false,
      context: [],
      answer_quote: { origin: "thread", answer_id: "a", quote: "three times" },
    }),
  );
  expect(imApi.dispatchCollaboration).toHaveBeenCalledWith(
    "d",
    expect.objectContaining({
      bot_user_ids: ["octop_codex_build"],
      answer_quote: { origin: "thread", answer_id: "b", quote: "independent" },
    }),
  );
  rows[1].status = "completed";
  rows[1].result = "Job B";
  expect(
    await within(screen.getByRole("article", { name: "second" })).findByText(
      "Job B",
      {},
      { timeout: 4000 },
    ),
  ).toBeVisible();
  expect(
    within(screen.getByRole("article", { name: "first" })).queryByText("Job B"),
  ).toBeNull();
  rows[0].status = "completed";
  rows[0].result = "Answer A";
  page.unmount();
  view();
  expect(
    await within(screen.getByRole("article", { name: "first" })).findByText(
      "Answer A",
    ),
  ).toBeVisible();
  expect(
    await within(screen.getByRole("article", { name: "second" })).findByText(
      "Job B",
    ),
  ).toBeVisible();
}, 12000);
it("keeps the native context menu when the selection is empty or crosses answers", () => {
  view();
  const a = screen.getByText("Retry three times only.");
  const b = screen.getByText("Second independent answer.");
  window.getSelection()!.removeAllRanges();
  expect(fireEvent.contextMenu(a)).toBe(true);
  const range = document.createRange();
  range.setStart(a.firstChild!, 1);
  range.setEnd(b.firstChild!, 3);
  window.getSelection()!.addRange(range);
  expect(fireEvent.contextMenu(a)).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("continues a specific reply and confirms the audience and excerpt before creating a separate chat", async () => {
  rows = [
    {
      task_id: "q",
      answer_id: "a",
      bot_user_id: "octop_agent_qa",
      recipient: "QA",
      quote: "three times",
      instruction: "Why three?",
      result: "Old reply",
      status: "completed",
    },
  ];
  vi.mocked(imApi.contacts).mockResolvedValue([
    { user_id: 2, im_user_id: "octop_2", username: "sam", display_name: "Sam" },
  ]);
  vi.mocked(imApi.branchTask).mockResolvedValue({ group_id: "new-group" });
  view();
  await screen.findByText("Old reply");
  fireEvent.click(screen.getByRole("button", { name: "answerAsk.continue" }));
  const editor = screen.getByRole("textbox", { name: "answerAsk.continue" });
  fireEvent.change(editor, { target: { value: "And with timeouts?" } });
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() =>
    expect(imApi.dispatchCollaboration).toHaveBeenCalledWith(
      "d",
      expect.objectContaining({
        text: "And with timeouts?",
        bot_user_ids: ["octop_agent_qa"],
        answer_quote: expect.objectContaining({
          parent_task_id: "q",
          answer_id: "a",
        }),
      }),
    ),
  );
  expect(imApi.startDiscussion).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getAllByRole("button", { name: "answerAsk.split" })[0],
  );
  const dialog = within(await screen.findByRole("dialog"));
  const excerpt = dialog.getByLabelText("answerAsk.handoffContext");
  expect(excerpt).toHaveValue("three times");
  fireEvent.change(excerpt, { target: { value: "Approved excerpt" } });
  const ok = dialog.getByRole("button", { name: "OK" });
  expect(ok).toBeDisabled();
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Sam/ }));
  fireEvent.click(ok);
  expect(
    await screen.findByRole("link", { name: "answerAsk.openSession" }),
  ).toHaveAttribute("href", expect.stringContaining("group%3Anew-group"));
  expect(imApi.branchTask).toHaveBeenCalledWith("d", "q", {
    title: "Why three?",
    shared_context: "Approved excerpt",
    member_user_ids: [2],
    agent_ids: [],
    node_ids: [],
  });
}, 15000);
