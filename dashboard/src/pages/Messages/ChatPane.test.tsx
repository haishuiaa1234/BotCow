import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ConversationItem } from "@openim/wasm-client-sdk";
import ChatPane from "./ChatPane";

const api = vi.hoisted(() => ({
  discussionByGroup: vi.fn(),
  transcript: vi.fn(),
  ask: vi.fn(),
}));
const sdk = vi.hoisted(() => ({
  getAdvancedHistoryMessageList: vi.fn(),
  getGroupMemberList: vi.fn(),
  createTextAtMessage: vi.fn(),
  createTextMessage: vi.fn(),
  sendMessage: vi.fn(),
}));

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
  },
}));
vi.mock("./TranscriptPanel", () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <aside aria-label="transcript">
      <button onClick={onClose}>close</button>
    </aside>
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
      title: "Export CSV",
    });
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
});

describe("ChatPane group members", () => {
  it("lists who is in the group, owner first", async () => {
    sdk.getAdvancedHistoryMessageList.mockResolvedValue({
      data: { messageList: [], isEnd: true },
    });
    api.discussionByGroup.mockResolvedValue(null);
    sdk.getGroupMemberList.mockResolvedValue({
      data: [
        { userID: "octop_2", nickname: "Bob", roleLevel: 20 },
        { userID: "octop_3", nickname: "Carol", roleLevel: 20 },
        { userID: "octop_1", nickname: "Alice", roleLevel: 100 },
      ],
    });
    render(<ChatPane conversation={conversation} selfID="octop_2" />);

    fireEvent.click(
      await screen.findByRole("button", { name: "messages.groupMembers" }),
    );
    const items = await screen.findAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual([
      "Alicemessages.groupOwner",
      "Bobmessages.me",
      "Carol",
    ]);
  });
});

describe("ChatPane bots", () => {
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
