import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import DiscussionButton from "./DiscussionButton";

const api = vi.hoisted(() => ({
  findDiscussion: vi.fn(),
  startDiscussion: vi.fn(),
  contacts: vi.fn(),
}));
const state = vi.hoisted(() => ({ enabled: true }));

const t = (k: string) => k;
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t }) }));
vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 1, username: "alice" }),
}));
vi.mock("../../api/modules/im", () => ({ imApi: api }));
vi.mock("../../context/imStore", () => ({
  useImEnabled: () => state.enabled,
  useImSnapshot: () => ({ phase: "loading", selfID: "", conversations: [] }),
  imStore: { start: vi.fn(), sdk: vi.fn(), upsertConversation: vi.fn() },
}));
vi.mock("./ChatPane", () => ({ default: () => null }));

const discussion = {
  discussion_id: "d1",
  kind: "chat",
  agent_id: "a1",
  node_id: null,
  thread_id: "t1",
  group_id: "g1",
  conversation_id: "sg_g1",
  title: "Export CSV",
  owner_user_id: 1,
  is_owner: true,
};

describe("DiscussionButton", () => {
  beforeEach(() => {
    state.enabled = true;
    api.findDiscussion.mockReset();
    api.startDiscussion.mockReset();
    api.contacts.mockResolvedValue([
      {
        user_id: 1,
        im_user_id: "octop_1",
        username: "alice",
        display_name: "alice",
      },
      {
        user_id: 2,
        im_user_id: "octop_2",
        username: "bob",
        display_name: "Bob",
      },
    ]);
  });

  it("is hidden while messaging is not configured", () => {
    state.enabled = false;
    const { container } = render(
      <DiscussionButton
        kind="chat"
        agentId="a1"
        threadId="t1"
        title="x"
        canStart
      />,
    );
    expect(container.textContent).toBe("");
    expect(api.findDiscussion).not.toHaveBeenCalled();
  });

  it("lets the owner pull people into a new discussion", async () => {
    api.findDiscussion.mockResolvedValue(null);
    api.startDiscussion.mockResolvedValue(discussion);
    render(
      <DiscussionButton
        kind="chat"
        agentId="a1"
        threadId="t1"
        title="Export CSV"
        canStart
      />,
    );
    fireEvent.click(await screen.findByText("messages.discuss"));
    expect(await screen.findByText("messages.discussShareHint")).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole("combobox"));
    fireEvent.click(await screen.findByText("Bob (bob)"));
    fireEvent.click(screen.getByText("messages.confirmAdd"));
    await waitFor(() =>
      expect(api.startDiscussion).toHaveBeenCalledWith({
        kind: "chat",
        thread_id: "t1",
        agent_id: "a1",
        node_id: undefined,
        title: "Export CSV",
        member_user_ids: [2],
      }),
    );
    // Opens the group chat drawer, which offers adding more people.
    expect(await screen.findByText("messages.addPeople")).toBeTruthy();
  });

  it("stays hidden for viewers of a conversation without a discussion", async () => {
    api.findDiscussion.mockResolvedValue(null);
    const { container } = render(
      <DiscussionButton
        kind="codex"
        nodeId="n1"
        threadId="t1"
        title="x"
        canStart={false}
      />,
    );
    await waitFor(() => expect(api.findDiscussion).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("opens an existing discussion for its members", async () => {
    api.findDiscussion.mockResolvedValue({ ...discussion, is_owner: false });
    render(
      <DiscussionButton
        kind="codex"
        nodeId="n1"
        threadId="t1"
        title="x"
        canStart={false}
      />,
    );
    fireEvent.click(await screen.findByText("messages.discussion"));
    expect(await screen.findByText("Export CSV")).toBeTruthy();
  });
});
