import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { MessageItem } from "@openim/wasm-client-sdk";
import { beforeEach, expect, it, vi } from "vitest";
import MessageCenter, { mentionsMe, useMentions } from "./MessageCenter";

const sdk = vi.hoisted(() => ({
  searchLocalMessages: vi.fn(),
  getOneConversation: vi.fn(),
}));
vi.mock("../../context/imStore", () => ({
  useImSnapshot: () => ({
    phase: "ready",
    selfID: "me",
    conversations: [],
  }),
  imStore: {
    sdk: () => sdk,
    onMessages: () => () => undefined,
    upsertConversation: vi.fn(),
  },
}));
vi.mock("./ChatPane", () => ({
  default: ({ conversation }: { conversation: { showName: string } }) => (
    <div>chat with {conversation.showName}</div>
  ),
}));
vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key.split(".").pop() }),
}));

function mention(id: string, atUserList: string[], extra = {}): MessageItem {
  return {
    clientMsgID: id,
    contentType: 106,
    sessionType: 3,
    groupID: "g1",
    sendID: "alice",
    senderNickname: "Alice",
    sendTime: Date.parse("2026-11-25T08:00:00Z"),
    isRead: false,
    atTextElem: { text: `hi @me ${id}`, atUserList },
    ...extra,
  } as unknown as MessageItem;
}

function Harness() {
  return <MessageCenter mentions={useMentions()} />;
}

beforeEach(() => localStorage.clear());

it("recognises mentions of me or everyone from someone else", () => {
  expect(mentionsMe(mention("a", ["me"]), "me")).toBe(true);
  expect(mentionsMe(mention("b", ["AtAllTag"]), "me")).toBe(true);
  expect(mentionsMe(mention("c", ["bob"]), "me")).toBe(false);
  expect(mentionsMe(mention("d", ["me"], { sendID: "me" }), "me")).toBe(false);
});

it("lists unread mentions and opens the conversation in a dialog", async () => {
  sdk.searchLocalMessages.mockResolvedValue({
    data: {
      totalCount: 3,
      searchResultItems: [
        {
          messageList: [
            mention("m1", ["me"]),
            mention("m2", ["bob"]),
            mention("m3", ["me"], { isRead: true }),
          ],
        },
      ],
    },
  });
  sdk.getOneConversation.mockResolvedValue({
    data: { conversationID: "sg_g1", showName: "Ops group" },
  });
  render(<Harness />);
  const unread = await screen.findByRole("button", { name: /hi @me m1/ });
  expect(unread).toHaveAttribute("data-unread", "true");
  expect(screen.getByRole("button", { name: /hi @me m3/ })).not.toHaveAttribute(
    "data-unread",
  );
  expect(screen.queryByText(/hi @me m2/)).toBeNull();
  fireEvent.click(unread);
  expect(await screen.findByText("chat with Ops group")).toBeInTheDocument();
  expect(sdk.getOneConversation).toHaveBeenCalledWith({
    sourceID: "g1",
    sessionType: 3,
  });
  await waitFor(() => expect(unread).not.toHaveAttribute("data-unread"));
});
