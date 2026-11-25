import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { MessageItem } from "@openim/wasm-client-sdk";
import { beforeEach, expect, it, vi } from "vitest";
import {
  ImMentionsProvider,
  mentionsMe,
  useMentions,
} from "../../context/ImMentionsContext";
import { buildNavSections } from "../../layouts/sidebarNav";
import MessageCenter from "./MessageCenter";

const sdk = vi.hoisted(() => ({
  searchLocalMessages: vi.fn(),
  getOneConversation: vi.fn(),
}));
const conversations: [] = [];
let onMessages: ((messages: MessageItem[]) => void) | undefined;
vi.mock("../../context/imStore", () => ({
  useImSnapshot: () => ({
    phase: "ready",
    selfID: "me",
    conversations,
    unread: 12,
  }),
  imStore: {
    sdk: () => sdk,
    upsertConversation: vi.fn(),
    onMessages: (listener: typeof onMessages) => {
      onMessages = listener;
      return () => {
        onMessages = undefined;
      };
    },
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
  render(
    <ImMentionsProvider>
      <Harness />
    </ImMentionsProvider>,
  );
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

function ChatBadge() {
  const { unread } = useMentions();
  const chat = buildNavSections(null, { imUnread: unread })[0].items[0];
  return <output aria-label="Chat badge">{chat.badge ?? "none"}</output>;
}

it("keeps the chat badge in sync before and after opening the message center", async () => {
  sdk.searchLocalMessages.mockClear().mockResolvedValue({
    data: {
      searchResultItems: [
        {
          messageList: [
            mention("unread", ["me"]),
            mention("other", ["bob"]),
            mention("read", ["me"], { isRead: true }),
          ],
        },
      ],
    },
  });
  const view = (open: boolean) => (
    <ImMentionsProvider>
      <ChatBadge />
      {open && <Harness />}
    </ImMentionsProvider>
  );
  const { rerender } = render(view(false));
  const badge = screen.getByLabelText("Chat badge");
  await waitFor(() => expect(badge).toHaveTextContent(/^1$/));
  act(() => onMessages?.([mention("live", ["AtAllTag"])]));
  expect(badge).toHaveTextContent(/^2$/);

  rerender(view(true));
  expect(screen.getAllByLabelText("unread")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "markAllRead" }));
  expect(badge).toHaveTextContent("none");
  expect(screen.queryByLabelText("unread")).not.toBeInTheDocument();
  expect(sdk.searchLocalMessages).toHaveBeenCalledTimes(1);
});
