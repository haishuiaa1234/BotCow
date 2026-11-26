import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CodexNode } from "../../../api/modules/codexHub";
import { codexChat } from "../../Codex/codexChat";
import { discussionDock } from "../../Messages/dockStore";
import CodexNavPanel from "./CodexNavPanel";

const api = vi.hoisted(() => ({
  listBots: vi.fn(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string }) =>
      options?.name ? `${key}:${options.name}` : key,
  }),
}));
vi.mock("../../../api/modules/codexHub", () => ({ codexHubApi: api }));

const node: CodexNode = {
  node_id: "n1",
  team_id: "team",
  name: "First machine",
  shared: true,
  owner_user_id: 1,
  owner_username: "alice",
  hostname: null,
  platform: null,
  codex_version: null,
  last_seen_at: null,
  access: "operate",
  created_at: 0,
  online: false,
  viewers: [],
};

describe("CodexNavPanel", () => {
  beforeEach(() => {
    codexChat.select(null);
    discussionDock.close();
    api.listBots.mockResolvedValue([
      { ...node, responsible_name: "Bob" },
      {
        ...node,
        node_id: "n2",
        name: "Second machine",
        online: true,
        mine: true,
        responsible_name: "Alice",
      },
      { ...node, node_id: "n3", name: "Hidden machine", access: "none" },
    ]);
  });

  it("opens the first online machine and switches machines", async () => {
    render(
      <MemoryRouter>
        <CodexNavPanel />
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(codexChat.get().selection).toEqual({
        kind: "node",
        nodeId: "n2",
      }),
    );
    expect(
      screen.getByRole("button", { name: /Hidden machine/ }),
    ).toHaveAttribute("aria-disabled", "true");
    discussionDock.open({
      discussion: {
        discussion_id: "discussion",
        kind: "codex",
        agent_id: null,
        node_id: "n2",
        thread_id: "thread",
        group_id: "group",
        conversation_id: "conversation",
        title: "Existing discussion",
        owner_user_id: 1,
        is_owner: true,
      },
      target: {
        kind: "codex",
        nodeId: "n2",
        threadId: "thread",
        title: "Existing discussion",
      },
    });
    fireEvent.click(screen.getByRole("button", { name: /First machine/ }));
    expect(discussionDock.get()).toBeNull();
    expect(codexChat.get().selection).toEqual({ kind: "node", nodeId: "n1" });
    expect(screen.queryByText("codexHub.view.shared")).toBeNull();
  });

  it("opens a linked conversation", async () => {
    render(
      <MemoryRouter initialEntries={["/chat?codex_node=n1&codex_thread=t1"]}>
        <CodexNavPanel />
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(codexChat.get().selection).toEqual({
        kind: "node",
        nodeId: "n1",
        shareRequestId: null,
        thread: { id: "t1", name: null, cwd: null, existing: true },
      }),
    );
  });

  it("lists Codex machines with their owners without a bot switcher", async () => {
    render(
      <MemoryRouter>
        <CodexNavPanel />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("button", {
        name: /First machine.*chat.botCodex.*chat.botOwner:Bob/,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: /Second machine.*chat.botCodex.*chat.botOwner:Alice/,
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.getByText(/sessionSharing.mine/)).toBeVisible();
    expect(screen.getByText(/sessionSharing.others/)).toBeVisible();
  });
});
