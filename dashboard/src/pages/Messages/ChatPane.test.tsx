import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ConversationItem } from "@openim/wasm-client-sdk";
import ChatPane from "./ChatPane";

const api = vi.hoisted(() => ({
  discussionByGroup: vi.fn(),
  startDiscussion: vi.fn(),
  answerReplies: vi.fn(),
  directReplies: vi.fn(),
  transcript: vi.fn(),
  ask: vi.fn(),
  groupArtifact: vi.fn(),
  taskAnswer: vi.fn(),
  document: vi.fn(),
  dispatchCollaboration: vi.fn(),
  bots: vi.fn(),
  directories: vi.fn(),
}));
const sdk = vi.hoisted(() => ({
  getAdvancedHistoryMessageList: vi.fn(),
  getGroupMemberList: vi.fn(),
  createTextAtMessage: vi.fn(),
  createTextMessage: vi.fn(),
  sendMessage: vi.fn(),
}));
const onGroupMembersChanged = vi.hoisted(() =>
  vi.fn<(listener: (groupID: string) => void) => () => void>(
    () => () => undefined,
  ),
);

const t = (k: string) => (k === "messages.viewConversation" ? "查看原对话" : k);
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t }) }));
vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "Asia/Shanghai",
}));
vi.mock("../../api/modules/im", () => ({ imApi: api }));
vi.mock("../../context/imStore", () => ({
  imStore: {
    sdk: () => sdk,
    markRead: vi.fn(),
    onMessages: () => () => undefined,
    onGroupMembersChanged,
  },
}));
vi.mock("./TranscriptPanel", () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <aside aria-label="transcript">
      <button onClick={onClose}>close</button>
    </aside>
  ),
}));
vi.mock("../Codex/FilePreview", () => ({
  default: ({
    target,
    loadFile,
  }: {
    target: { path: string };
    loadFile: (signal: AbortSignal) => Promise<Uint8Array>;
  }) => (
    <button onClick={() => void loadFile(new AbortController().signal)}>
      Preview {target.path}
    </button>
  ),
}));

const conversation = {
  conversationID: "sg_g1",
  conversationType: 3,
  groupID: "g1",
  userID: "",
  showName: "Export CSV",
} as unknown as ConversationItem;

const kickoff = {
  clientMsgID: "m1",
  sendID: "octop_1",
  senderNickname: "alice",
  sessionType: 3,
  groupID: "g1",
  contentType: 101,
  sendTime: 1,
  textElem: {
    content: "讨论：Export CSV\n\n在本群点「查看原对话」可只读查看完整对话。",
  },
};

describe("ChatPane transcript link", () => {
  beforeEach(() => {
    sdk.getAdvancedHistoryMessageList.mockResolvedValue({
      data: { messageList: [kickoff], isEnd: true },
    });
    sdk.getGroupMemberList.mockResolvedValue({ data: [] });
    api.discussionByGroup.mockResolvedValue({
      discussion_id: "d1",
      kind: "chat",
      title: "Export CSV",
    });
  });

  it("anchors a contact follow-up in the private chat", async () => {
    sdk.getAdvancedHistoryMessageList.mockResolvedValue({
      data: {
        messageList: [
          {
            ...kickoff,
            sendID: "octop_8",
            clientMsgID: "dm1",
            textElem: { content: "Login fails on Wi-Fi" },
          },
        ],
        isEnd: true,
      },
    });
    api.directReplies.mockResolvedValue([
      {
        task_id: "q",
        discussion_id: "private-room",
        answer_id: "dm1",
        quote: "Wi-Fi",
        instruction: "Why?",
        result: "Check DNS",
        recipient: "QA",
        status: "completed",
      },
    ]);
    render(
      <ChatPane
        conversation={{
          ...conversation,
          conversationID: "si_2_8",
          conversationType: 1,
          userID: "octop_8",
          groupID: "",
        }}
        selfID="octop_2"
      />,
    );
    expect(await screen.findByText("Check DNS")).toBeVisible();
    expect(api.directReplies).toHaveBeenCalledWith(
      "8",
      ["dm1"],
      expect.any(AbortSignal),
    );
    expect(api.ask).not.toHaveBeenCalled();
  });
  it("opens the conversation beside the chat from the kickoff link", async () => {
    render(<ChatPane conversation={conversation} selfID="octop_2" />);

    const link = await screen.findByRole("button", { name: "查看原对话" });
    expect(screen.queryByLabelText("transcript")).toBeNull();

    fireEvent.click(link);
    expect(await screen.findByLabelText("transcript")).toBeTruthy();

    fireEvent.click(screen.getByText("close"));
    expect(screen.queryByLabelText("transcript")).toBeNull();
  });

  it("keeps the text plain when docked beside the conversation", async () => {
    render(<ChatPane conversation={conversation} selfID="octop_2" docked />);

    expect(await screen.findByText(/查看原对话/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "查看原对话" })).toBeNull();
  });

  it("does not expose the private transcript from a Codex collaboration", async () => {
    api.discussionByGroup.mockResolvedValue({
      discussion_id: "d1",
      kind: "codex_collaboration",
    });
    render(<ChatPane conversation={conversation} selfID="octop_2" />);
    expect(await screen.findByText(/查看原对话/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "查看原对话" })).toBeNull();
  });

  it(
    "sends a group Markdown reference to the chosen machine and directory from Messages",
    { timeout: 30000 },
    async () => {
      const id = "f".repeat(32);
      const bot = "octop_codex_n2";
      api.discussionByGroup.mockResolvedValue({
        discussion_id: "d1",
        kind: "codex_collaboration",
      });
      api.document.mockResolvedValue({
        id,
        title: "Plan.md",
        version: 3,
        text: "计划😀",
      });
      api.bots.mockResolvedValue({
        agents: [],
        codex: [{ im_user_id: bot, online: true }],
      });
      api.directories.mockResolvedValue(["D:/one", "D:/two"]);
      api.dispatchCollaboration.mockResolvedValue({});
      sdk.getGroupMemberList.mockResolvedValue({
        data: [{ userID: bot, nickname: "Builder", roleLevel: 20 }],
      });
      sdk.getAdvancedHistoryMessageList.mockResolvedValue({
        data: {
          messageList: [
            {
              ...kickoff,
              sendID: bot,
              ex: JSON.stringify({ markdown_document: id }),
            },
          ],
          isEnd: true,
        },
      });
      sdk.createTextAtMessage.mockResolvedValue({
        data: { ...kickoff, clientMsgID: "out" },
      });
      sdk.sendMessage.mockImplementation(async ({ message }) => ({
        data: message,
      }));
      render(<ChatPane conversation={conversation} selfID="octop_2" />);
      fireEvent.click(
        await screen.findByRole("button", { name: "markdown.collaborate" }),
      );
      fireEvent.mouseDown(
        await screen.findByRole("combobox", { name: "markdown.recipient" }),
      );
      fireEvent.click(await screen.findByText("@Builder"));
      const input = screen.getByRole("textbox");
      fireEvent.change(input, { target: { value: "请改写" } });
      const send = screen.getByRole("button", { name: "messages.send" });
      expect(send).toBeDisabled();
      fireEvent.mouseDown(
        await screen.findByRole("combobox", { name: "markdown.project" }),
      );
      fireEvent.click(await screen.findByTitle("D:/two"));
      fireEvent.click(send);
      await waitFor(() =>
        expect(api.dispatchCollaboration).toHaveBeenCalledWith(
          "d1",
          expect.objectContaining({
            bot_user_ids: [bot],
            selection: { id, version: 3, start: 0, end: 3, cwd: "D:/two" },
          }),
        ),
      );
    },
  );

  it("asks about part of the displayed bot reply without opening a document or the group composer", async () => {
    const group = {
      discussion_id: "d1",
      group_id: "g1",
      thread_id: "original",
      node_id: "n1",
      kind: "codex_collaboration",
    };
    api.discussionByGroup.mockResolvedValue(group);
    api.startDiscussion.mockResolvedValue(group);
    api.answerReplies.mockResolvedValue([]);
    api.dispatchCollaboration
      .mockClear()
      .mockResolvedValue({ accepted: true, task_id: "ask-1" });
    api.bots.mockResolvedValue({
      agents: [{ agent_id: "qa", name: "QA", im_user_id: "octop_agent_qa" }],
      codex: [],
    });
    sdk.getAdvancedHistoryMessageList.mockResolvedValue({
      data: {
        messageList: [
          {
            ...kickoff,
            sendID: "octop_agent_x",
            textElem: { content: "Check the retry count." },
          },
        ],
        isEnd: true,
      },
    });
    render(<ChatPane conversation={conversation} selfID="octop_2" />);
    const text = await screen.findByText("Check the retry count.");
    await screen.findByRole("button", { name: "markdown.useAnswer" });
    const range = document.createRange();
    range.selectNodeContents(text);
    range.setStart(text.firstChild!, 10);
    range.setEnd(text.firstChild!, 15);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    fireEvent.contextMenu(text);
    fireEvent.click(await screen.findByRole("button", { name: "QA" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), {
      target: { value: "Why?" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "messages.send" }),
    );
    await waitFor(() =>
      expect(api.dispatchCollaboration).toHaveBeenCalledWith(
        "d1",
        expect.objectContaining({
          answer_quote: { origin: "group", answer_id: "m1", quote: "retry" },
          text: "Why?",
        }),
      ),
    );
    expect(text).toBeVisible();
  });
  it("loads the older group page and focuses the exact task reply", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const room = {
      discussion_id: "d1",
      kind: "codex_collaboration" as const,
      agent_id: null,
      node_id: "n1",
      thread_id: "t1",
      group_id: "g1",
      conversation_id: "sg_g1",
      title: "",
      owner_user_id: 1,
      is_owner: true,
    };
    const task = {
      task_id: "assignment",
      recipient: "QA",
      instruction: "Review",
      status: "completed" as const,
      result: "saved result",
      created_at: 1,
      steps_done: 0,
      steps_total: 0,
    };
    api.discussionByGroup.mockResolvedValue(room);
    api.answerReplies.mockResolvedValue([]);
    api.taskAnswer.mockResolvedValue(task);
    sdk.getAdvancedHistoryMessageList.mockImplementation(
      async ({ startClientMsgID }) => ({
        data: startClientMsgID
          ? {
              isEnd: true,
              messageList: [
                {
                  ...kickoff,
                  clientMsgID: "older",
                  sendID: "octop_agent_qa",
                  textElem: { content: "original group reply" },
                  ex: JSON.stringify({ collaboration_task: "assignment" }),
                },
              ],
            }
          : { isEnd: false, messageList: [kickoff] },
      }),
    );
    render(
      <ChatPane
        conversation={conversation}
        selfID="octop_2"
        taskAnswer={{ room, task }}
        docked
      />,
    );
    const reply = await screen.findByText("original group reply");
    await waitFor(() => expect(reply.closest('[tabindex="-1"]')).toHaveFocus());
    expect(sdk.getAdvancedHistoryMessageList).toHaveBeenCalledWith(
      expect.objectContaining({ startClientMsgID: "m1" }),
    );
    expect(screen.queryByText("saved result")).toBeNull();
  });

  it("locates an older mention and opens its source conversation", async () => {
    HTMLElement.prototype.scrollIntoView = vi.fn();
    sdk.getAdvancedHistoryMessageList.mockImplementation(
      async ({ startClientMsgID }) => ({
        data: startClientMsgID
          ? {
              isEnd: true,
              messageList: [
                {
                  ...kickoff,
                  clientMsgID: "mention",
                  contentType: 106,
                  atTextElem: {
                    text: "Please review @octop_2",
                    atUserList: ["octop_2"],
                  },
                },
              ],
            }
          : { isEnd: false, messageList: [kickoff] },
      }),
    );
    render(
      <ChatPane
        conversation={conversation}
        selfID="octop_2"
        docked
        focusMessageId="mention"
      />,
    );
    const mention = await screen.findByText(/Please review/);
    expect(mention.closest('[tabindex="-1"]')).toHaveFocus();
  });

  it("opens a bot result with the group-scoped preview reader", async () => {
    const id = "a".repeat(32);
    api.groupArtifact.mockResolvedValue({
      arrayBuffer: async () => new Uint8Array([1]).buffer,
    });
    sdk.getAdvancedHistoryMessageList.mockResolvedValue({
      data: {
        messageList: [
          {
            ...kickoff,
            sendID: "octop_agent_t1",
            senderNickname: "Review team",
            textElem: { content: "Review complete" },
            ex: JSON.stringify({
              group_artifacts: [{ id, name: "Review.pdf" }],
            }),
          },
        ],
        isEnd: true,
      },
    });
    render(<ChatPane conversation={conversation} selfID="octop_2" docked />);
    fireEvent.click(await screen.findByRole("button", { name: "Review.pdf" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Preview Review.pdf" }),
    );
    expect(api.groupArtifact).toHaveBeenCalledWith("g1", id, expect.anything());
  });

  it("opens machine execution and quotes the reply without adding a mention", async () => {
    sdk.getAdvancedHistoryMessageList.mockResolvedValue({
      data: {
        messageList: [
          {
            ...kickoff,
            sendID: "octop_codex_n1",
            senderNickname: "Machine",
            textElem: { content: "@Machine Results" },
            ex: JSON.stringify({
              codex_execution: { team: "team-1", node: "n1", thread: "job-1" },
            }),
          },
        ],
        isEnd: true,
      },
    });
    render(
      <ChatPane
        conversation={conversation}
        selfID="octop_2"
        docked
        collaboration
      />,
    );
    expect(
      (
        await screen.findByRole("link", {
          name: "codexHub.collaboration.execution",
        })
      ).getAttribute("href"),
    ).toBe("/chat?codex_node=n1&codex_thread=job-1");
    fireEvent.click(
      screen.getByRole("button", { name: "codexHub.collaboration.quote" }),
    );
    expect(
      (screen.getByRole("textbox") as HTMLTextAreaElement).value,
    ).toContain("> ＠Machine Results");
  });
});

describe("ChatPane group members", () => {
  beforeEach(() => {
    sdk.getAdvancedHistoryMessageList.mockResolvedValue({
      data: { messageList: [], isEnd: true },
    });
    api.discussionByGroup.mockResolvedValue(null);
    sdk.getGroupMemberList.mockReset();
    onGroupMembersChanged.mockClear();
  });

  it("previews five names and opens the full list with people and machines", async () => {
    sdk.getGroupMemberList.mockResolvedValue({
      data: [
        { userID: "octop_5", nickname: "Eve", roleLevel: 20 },
        { userID: "octop_2", nickname: "Bob", roleLevel: 20 },
        { userID: "octop_3", nickname: "Carol", roleLevel: 20 },
        { userID: "octop_codex_n1", nickname: "Build PC", roleLevel: 20 },
        { userID: "octop_1", nickname: "Alice", roleLevel: 100 },
        { userID: "octop_agent_a9", nickname: "Helper", roleLevel: 20 },
      ],
    });
    render(<ChatPane conversation={conversation} selfID="octop_2" docked />);

    const preview = await screen.findByRole("button", {
      name: /^messages\.groupMembers /,
    });
    for (const name of ["Alice", "Bob", "Build PC", "Carol", "Eve"]) {
      expect(within(preview).getByText(name)).toBeVisible();
    }
    expect(within(preview).getByText("+1")).toBeVisible();
    expect(within(preview).queryByText("Helper")).toBeNull();

    fireEvent.click(preview);
    const items = await screen.findAllByRole("listitem");
    const names = ["Alice", "Bob", "Build PC", "Carol", "Eve", "Helper"];
    expect(items).toHaveLength(names.length);
    names.forEach((name, index) => {
      expect(within(items[index]).getByText(name)).toBeInTheDocument();
    });
    expect(
      within(items[0]).getByText("messages.groupOwner"),
    ).toBeInTheDocument();
    expect(within(items[1]).getByText("messages.me")).toBeInTheDocument();
    expect(within(items[2]).getByText("messages.botCodex")).toBeInTheDocument();
    expect(within(items[5]).getByText("messages.botAgent")).toBeInTheDocument();
  });

  it("distinguishes same-name senders in group messages and the member list", async () => {
    const sameName = [
      { userID: "octop_1", nickname: "Sam", roleLevel: 100 },
      { userID: "octop_2", nickname: "Sam", roleLevel: 20 },
    ];
    sdk.getGroupMemberList.mockResolvedValue({ data: sameName });
    sdk.getAdvancedHistoryMessageList.mockResolvedValue({
      data: {
        messageList: sameName.map((member) => ({
          ...kickoff,
          clientMsgID: member.userID,
          sendID: member.userID,
          senderNickname: "Sam",
        })),
        isEnd: true,
      },
    });
    render(<ChatPane conversation={conversation} selfID="octop_2" docked />);

    const preview = await screen.findByRole("button", {
      name: /Sam \(octop_1\).*Sam \(octop_2\)/,
    });
    const ownMessage = (await screen.findByText("messages.me")).parentElement!;
    expect(within(ownMessage).getByText("Sam")).toBeVisible();
    expect(within(ownMessage).getByText("octop_2")).toBeVisible();
    expect(screen.getAllByText("octop_1")).toHaveLength(2);

    fireEvent.click(preview);
    const items = await screen.findAllByRole("listitem");
    expect(within(items[0]).getByText("octop_1")).toBeInTheDocument();
    expect(within(items[1]).getByText("octop_2")).toBeInTheDocument();
  });

  it("updates the preview when members join the open group", async () => {
    const alice = { userID: "octop_1", nickname: "Alice", roleLevel: 100 };
    const bob = { userID: "octop_2", nickname: "Bob", roleLevel: 20 };
    const machine = {
      userID: "octop_codex_n1",
      nickname: "Build PC",
      roleLevel: 20,
    };
    sdk.getGroupMemberList.mockResolvedValue({ data: [alice] });
    render(<ChatPane conversation={conversation} selfID="octop_1" />);
    const preview = await screen.findByRole("button", {
      name: /^messages\.groupMembers /,
    });
    expect(within(preview).getByText("Alice")).toBeVisible();

    sdk.getGroupMemberList.mockResolvedValue({ data: [alice, bob, machine] });
    const [onChange] = onGroupMembersChanged.mock.calls[0];
    act(() => onChange("g2"));
    expect(sdk.getGroupMemberList).toHaveBeenCalledTimes(1);
    act(() => onChange("g1"));
    expect(await within(preview).findByText("Bob")).toBeVisible();
    expect(within(preview).getByText("Build PC")).toBeVisible();
  });

  it("loads members beyond the first page", async () => {
    sdk.getGroupMemberList
      .mockResolvedValueOnce({
        data: Array.from({ length: 1000 }, (_, index) => ({
          userID: `octop_${index + 2}`,
          nickname: `Member ${index + 2}`,
          roleLevel: 20,
        })),
      })
      .mockResolvedValueOnce({
        data: [{ userID: "octop_1", nickname: "Alice", roleLevel: 100 }],
      });
    render(<ChatPane conversation={conversation} selfID="octop_1" />);

    const preview = await screen.findByRole("button", {
      name: /^messages\.groupMembers Alice /,
    });
    expect(preview).toHaveTextContent("+996");
    expect(sdk.getGroupMemberList).toHaveBeenLastCalledWith({
      groupID: "g1",
      filter: 0,
      offset: 1000,
      count: 1000,
    });
  });
});

describe("ChatPane bots", () => {
  beforeEach(() => {
    api.ask.mockClear();
    sdk.createTextAtMessage.mockClear();
    sdk.getGroupMemberList.mockReset();
  });

  it("dispatches only the machine explicitly selected in the collaboration draft", async () => {
    api.ask.mockClear().mockResolvedValue({ accepted: true });
    sdk.createTextAtMessage
      .mockClear()
      .mockImplementation(async (m: object) => ({
        data: { clientMsgID: "first-collaboration", contentType: 106, ...m },
      }));
    sdk.sendMessage.mockImplementation(async ({ message }) => ({
      data: message,
    }));
    sdk.getAdvancedHistoryMessageList.mockResolvedValue({
      data: { messageList: [], isEnd: true },
    });
    sdk.getGroupMemberList.mockResolvedValue({
      data: [
        { userID: "octop_7", nickname: "Xiaolin", roleLevel: 20 },
        { userID: "octop_codex_n2", nickname: "Builder", roleLevel: 20 },
        { userID: "octop_codex_n3", nickname: "Other", roleLevel: 20 },
      ],
    });
    const text = "@Xiaolin @Builder Check the tests; do not ask @Other.";
    render(
      <ChatPane
        conversation={conversation}
        selfID="octop_1"
        docked
        collaboration
        initialDraft={{
          text,
          mentions: new Map([
            ["Xiaolin", "octop_7"],
            ["Builder", "octop_codex_n2"],
          ]),
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "messages.send" }));
    await waitFor(() => expect(api.ask).toHaveBeenCalledTimes(1));
    expect(sdk.createTextAtMessage.mock.calls[0][0].atUserIDList).toEqual([
      "octop_7",
      "octop_codex_n2",
    ]);
    expect(api.ask).toHaveBeenCalledWith("g1", {
      bot_user_id: "octop_codex_n2",
      text,
      context: [],
    });
  });

  it("asks an expert typed as @Name, even one that joined after loading", async () => {
    sdk.getAdvancedHistoryMessageList.mockResolvedValue({
      data: {
        messageList: [
          {
            clientMsgID: "m0",
            sendID: "octop_1",
            senderNickname: "Alice",
            sessionType: 3,
            groupID: "g1",
            contentType: 101,
            sendTime: 1,
            textElem: { content: "export broke" },
          },
        ],
        isEnd: true,
      },
    });
    api.discussionByGroup.mockResolvedValue(null);
    api.ask.mockResolvedValue({ accepted: true });
    const alice = { userID: "octop_1", nickname: "Alice", roleLevel: 100 };
    const helper = {
      userID: "octop_agent_a9",
      nickname: "Helper",
      roleLevel: 20,
    };
    // Loaded before the expert was added; it is there when sending.
    sdk.getGroupMemberList
      .mockResolvedValueOnce({ data: [alice] })
      .mockResolvedValue({ data: [alice, helper] });
    sdk.createTextAtMessage.mockImplementation(async (m: object) => ({
      data: { clientMsgID: "m1", contentType: 106, ...m },
    }));
    sdk.sendMessage.mockImplementation(async ({ message }) => ({
      data: message,
    }));
    render(<ChatPane conversation={conversation} selfID="octop_1" />);
    await screen.findByText("export broke");

    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "@Helper fix it" } });
    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() => expect(api.ask).toHaveBeenCalled());
    expect(sdk.createTextAtMessage.mock.calls[0][0].atUserIDList).toEqual([
      "octop_agent_a9",
    ]);
    expect(api.ask).toHaveBeenCalledWith("g1", {
      bot_user_id: "octop_agent_a9",
      text: "@Helper fix it",
      context: ["Alice: export broke"],
    });
  });
});
