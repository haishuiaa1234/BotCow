import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import ColleaguesPanel from "./ColleaguesPanel";
import { imView } from "./dockStore";

const api = vi.hoisted(() => ({
  contacts: vi.fn(),
  ensureUsers: vi.fn(),
  createGroup: vi.fn(),
}));
const sdk = vi.hoisted(() => ({ getOneConversation: vi.fn() }));
const snapshot = vi.hoisted(() => ({
  phase: "ready",
  selfID: "octop_1",
  unread: 0,
  conversations: [] as unknown[],
}));

const t = (k: string) => k;
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t }) }));
vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 1, username: "alice" }),
}));
vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "Asia/Shanghai",
}));
vi.mock("../../api/modules/im", () => ({ imApi: api }));
vi.mock("../../context/imStore", () => ({
  useImSnapshot: () => snapshot,
  imStore: {
    start: vi.fn(),
    sdk: () => sdk,
    upsertConversation: vi.fn(),
  },
}));

const group = {
  conversationID: "sg_g1",
  conversationType: 3,
  groupID: "g1",
  userID: "",
  showName: "Export CSV",
  unreadCount: 2,
  groupAtType: 1,
  latestMsg: "",
  latestMsgSendTime: 0,
};

function renderPanel(path = "/chat", query = "") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ColleaguesPanel query={query} />
    </MemoryRouter>,
  );
}

describe("ColleaguesPanel", () => {
  beforeEach(() => {
    imView.show(null);
    snapshot.conversations = [group];
    api.contacts.mockResolvedValue([
      {
        user_id: 1,
        im_user_id: "octop_1",
        username: "alice",
        display_name: "Alice",
      },
      {
        user_id: 2,
        im_user_id: "octop_2",
        username: "bob",
        display_name: "Bob",
      },
      {
        user_id: 3,
        im_user_id: "octop_3",
        username: "carol",
        display_name: "Carol",
      },
    ]);
    api.ensureUsers.mockResolvedValue({ im_user_ids: ["octop_2"] });
    sdk.getOneConversation.mockReset();
  });

  it("lists everyone else and opens a direct chat on click", async () => {
    const direct = { ...group, conversationID: "si_1_2", conversationType: 1 };
    sdk.getOneConversation.mockResolvedValue({ data: direct });
    renderPanel();
    expect(await screen.findByText("Bob")).toBeTruthy();
    expect(screen.getByText("Carol")).toBeTruthy();
    expect(screen.queryByText("Alice")).toBeNull();

    fireEvent.click(screen.getByText("Bob"));
    await waitFor(() => expect(imView.get()).toBe(direct));
    expect(api.ensureUsers).toHaveBeenCalledWith([2]);
    expect(sdk.getOneConversation).toHaveBeenCalledWith({
      sourceID: "octop_2",
      sessionType: 1,
    });
  });

  it("filters people with the nav search box", async () => {
    renderPanel("/chat", "car");
    expect(await screen.findByText("Carol")).toBeTruthy();
    expect(screen.queryByText("Bob")).toBeNull();
  });

  it("keeps group chats in their own list", async () => {
    renderPanel();
    await screen.findByText("Bob");
    expect(screen.queryByText("Export CSV")).toBeNull();
    fireEvent.click(screen.getByText("messages.groups"));
    expect(screen.getByText("Export CSV")).toBeTruthy();
    expect(screen.getByText("messages.atYou")).toBeTruthy();
    fireEvent.click(screen.getByText("Export CSV"));
    expect(imView.get()).toBe(group);
  });

  it("opens the group a link points at", async () => {
    sdk.getOneConversation.mockResolvedValue({ data: group });
    renderPanel("/chat?im=group:g1");
    await waitFor(() =>
      expect(sdk.getOneConversation).toHaveBeenCalledWith({
        sourceID: "g1",
        sessionType: 3,
      }),
    );
    await waitFor(() => expect(imView.get()).toBe(group));
    // The groups list is showing.
    expect(screen.getByText("Export CSV")).toBeTruthy();
  });

  it("gives the main area back when the tab closes", async () => {
    const { unmount } = renderPanel();
    await screen.findByText("Bob");
    imView.show(group as never);
    unmount();
    expect(imView.get()).toBeNull();
  });
});
