import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import DiscussionButton from "./DiscussionButton";
import DiscussionDock from "./DiscussionDock";
import { discussionDock } from "./dockStore";

const api = vi.hoisted(() => ({
  findDiscussion: vi.fn(),
  startDiscussion: vi.fn(),
  contacts: vi.fn(),
  bots: vi.fn(),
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
    discussionDock.close();
    api.findDiscussion.mockReset();
    api.startDiscussion.mockReset();
    api.bots.mockResolvedValue({
      agents: [
        { agent_id: "a9", name: "Helper", im_user_id: "octop_agent_a9" },
      ],
      codex: [
        {
          node_id: "n1",
          name: "laptop",
          online: false,
          im_user_id: "octop_codex_n1",
        },
      ],
    });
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
    // Everyone but the caller is listed straight away.
    fireEvent.click(await screen.findByRole("checkbox", { name: "Bob (bob)" }));
    expect(screen.queryByRole("checkbox", { name: "alice" })).toBeNull();
    // Experts and Codex machines sit on their own tabs.
    expect(screen.queryByRole("checkbox", { name: "Helper" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /messages.pickAgents/ }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Helper" }));
    fireEvent.click(screen.getByRole("tab", { name: /messages.pickCodex/ }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /laptop/ }));
    expect(screen.getByText("messages.offline")).toBeTruthy();
    fireEvent.click(screen.getByText("messages.confirmAdd"));
    await waitFor(() =>
      expect(api.startDiscussion).toHaveBeenCalledWith({
        kind: "chat",
        thread_id: "t1",
        agent_id: "a1",
        node_id: undefined,
        title: "Export CSV",
        member_user_ids: [2],
        agent_ids: ["a9"],
        node_ids: ["n1"],
      }),
    );
    // The new discussion is docked right away.
    expect(discussionDock.get()?.discussion.discussion_id).toBe("d1");
    expect(discussionDock.get()?.target).toEqual({
      kind: "chat",
      threadId: "t1",
      agentId: "a1",
      nodeId: undefined,
      title: "Export CSV",
    });
  }, 20_000);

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

  it("docks an existing discussion beside the conversation and hides it again", async () => {
    api.findDiscussion.mockResolvedValue({ ...discussion, is_owner: false });
    render(
      <>
        <DiscussionButton
          kind="codex"
          nodeId="n1"
          threadId="t1"
          title="x"
          canStart={false}
        />
        <DiscussionDock kind="codex" />
        <DiscussionDock kind="chat" />
      </>,
    );
    const button = await screen.findByRole("button", {
      name: "messages.discussion",
    });
    expect(screen.queryByRole("complementary")).toBeNull();
    fireEvent.click(button);
    // Only the Codex page's column shows it.
    expect(screen.getAllByRole("complementary")).toHaveLength(1);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByLabelText("messages.closeDiscussion"));
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("does not keep another conversation's discussion docked", async () => {
    api.findDiscussion.mockResolvedValue(discussion);
    discussionDock.open({
      discussion: { ...discussion, discussion_id: "d0", thread_id: "t0" },
      target: { kind: "chat", threadId: "t0", agentId: "a1", title: "old" },
    });
    render(
      <DiscussionButton
        kind="chat"
        agentId="a1"
        threadId="t1"
        title="x"
        canStart
      />,
    );
    await waitFor(() => expect(api.findDiscussion).toHaveBeenCalled());
    expect(discussionDock.get()).toBeNull();
  });
});
