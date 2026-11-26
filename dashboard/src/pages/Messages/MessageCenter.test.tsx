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
}));
const navigate = vi.hoisted(() => vi.fn());
const discussionDock = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn() }));
const imApi = vi.hoisted(() => ({ discussionByGroup: vi.fn() }));
const incoming = vi.hoisted(() => vi.fn());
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
    onMessages: (listener: typeof onMessages) => {
      onMessages = listener;
      return () => {
        onMessages = undefined;
      };
    },
  },
}));
vi.mock("../../api/modules/im", () => ({
  imApi,
}));
vi.mock("../../api/modules/sessionSharing", () => ({
  sessionSharingApi: {
    incoming,
    state: async () => ({ permission: "read" }),
  },
}));
vi.mock("./dockStore", () => ({
  discussionDock,
}));
vi.mock("../Codex/codexChat", () => ({
  codexChatPath: (node: string, thread: string) =>
    `/chat?codex_node=${node}&codex_thread=${thread}`,
}));
vi.mock("react-router-dom", () => ({
  useNavigate: () => navigate,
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

beforeEach(() => {
  localStorage.clear();
  incoming.mockResolvedValue([]);
});

it("recognises mentions of me or everyone from someone else", () => {
  expect(mentionsMe(mention("a", ["me"]), "me")).toBe(true);
  expect(mentionsMe(mention("b", ["AtAllTag"]), "me")).toBe(true);
  expect(mentionsMe(mention("c", ["bob"]), "me")).toBe(false);
  expect(mentionsMe(mention("d", ["me"], { sendID: "me" }), "me")).toBe(false);
});

it("shows the question in a shared session row", async () => {
  incoming.mockResolvedValue([
    {
      node_id: "node-1",
      node_name: "Review Bot",
      session_id: "thread-1",
      updated_at: 1795593600,
      revoked: false,
      question: "How was the report checked?",
    },
  ]);
  sdk.searchLocalMessages.mockResolvedValue({
    data: { searchResultItems: [] },
  });
  render(
    <ImMentionsProvider>
      <Harness />
    </ImMentionsProvider>,
  );
  const row = await screen.findByRole("button", {
    name: /Review Bot.*How was the report checked\?/,
  });
  expect(row).toHaveTextContent("active");
  expect(row).toHaveAttribute("title", "How was the report checked?");
  fireEvent.click(row);
  expect(navigate).toHaveBeenCalledWith(
    "/chat?codex_node=node-1&codex_thread=thread-1",
  );
});

it("lists unread mentions and navigates to the colleague conversation", async () => {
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
  await waitFor(() =>
    expect(navigate).toHaveBeenCalledWith("/chat?im=group%3Ag1&im_msg=m1"),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(unread).not.toHaveAttribute("data-unread"));
});

it("opens a Codex collaboration message in its discussion dock", async () => {
  sdk.searchLocalMessages.mockResolvedValue({
    data: { searchResultItems: [{ messageList: [mention("m1", ["me"])] }] },
  });
  imApi.discussionByGroup.mockResolvedValue({
    kind: "codex_collaboration",
    node_id: "node-1",
    thread_id: "thread-1",
    group_id: "g1",
    title: "Review",
  });
  render(
    <ImMentionsProvider>
      <Harness />
    </ImMentionsProvider>,
  );
  const row = await screen.findByRole("button", { name: /hi @me m1/ });
  fireEvent.click(row);
  await waitFor(() =>
    expect(discussionDock.open).toHaveBeenCalledWith(
      expect.objectContaining({
        focusMessageId: "m1",
        discussion: expect.objectContaining({ group_id: "g1" }),
        target: expect.objectContaining({
          kind: "codex_collaboration",
          nodeId: "node-1",
          threadId: "thread-1",
        }),
      }),
    ),
  );
  expect(navigate).toHaveBeenCalledWith(
    "/chat?codex_node=node-1&codex_thread=thread-1",
  );
});

it("opens an expert collaboration message in its discussion dock", async () => {
  sdk.searchLocalMessages.mockResolvedValue({
    data: { searchResultItems: [{ messageList: [mention("m1", ["me"])] }] },
  });
  imApi.discussionByGroup.mockResolvedValue({
    kind: "chat_collaboration",
    agent_id: "expert-1",
    thread_id: "thread-1",
    group_id: "g1",
    title: "Expert chat",
  });
  render(
    <ImMentionsProvider>
      <Harness />
    </ImMentionsProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: /hi @me m1/ }));
  await waitFor(() =>
    expect(discussionDock.open).toHaveBeenCalledWith(
      expect.objectContaining({
        discussion: expect.objectContaining({ kind: "chat_collaboration" }),
        target: expect.objectContaining({
          kind: "chat_collaboration",
          agentId: "expert-1",
          threadId: "thread-1",
        }),
      }),
    ),
  );
  expect(navigate).toHaveBeenCalledWith("/chat/expert-1/thread-1");
});

it("focuses the quoted source message when an @ message replies to context", async () => {
  sdk.searchLocalMessages.mockResolvedValue({
    data: {
      searchResultItems: [
        {
          messageList: [
            mention("mention-1", ["me"], {
              atTextElem: {
                text: "@me please check this",
                atUserList: ["me"],
                quoteMessage: {
                  clientMsgID: "source-1",
                  contentType: 101,
                  textElem: { content: "How was the report checked?" },
                },
              },
            }),
          ],
        },
      ],
    },
  });
  imApi.discussionByGroup.mockResolvedValue({
    kind: "codex_collaboration",
    node_id: "node-1",
    thread_id: "thread-1",
    group_id: "g1",
    title: "Review",
  });
  render(
    <ImMentionsProvider>
      <Harness />
    </ImMentionsProvider>,
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: /please check this.*How was the report checked\?/,
    }),
  );
  await waitFor(() =>
    expect(discussionDock.open).toHaveBeenCalledWith(
      expect.objectContaining({ focusMessageId: "source-1" }),
    ),
  );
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
