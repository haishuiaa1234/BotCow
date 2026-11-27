import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CodexNode } from "../../../api/modules/codexHub";
import { codexChat } from "../../Codex/codexChat";
import { discussionDock } from "../../Messages/dockStore";
import CodexNavPanel from "./CodexNavPanel";

const api = vi.hoisted(() => ({
  listTeams: vi.fn(),
  listNodes: vi.fn(),
  getResponsible: vi.fn(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string }) =>
      options?.name ? `${key}:${options.name}` : key,
  }),
}));
vi.mock("../../../api/modules/codexHub", () => ({ codexHubApi: api }));
vi.mock("../../../api/modules/taskCenter", () => ({
  responsibleApi: { get: api.getResponsible },
}));
vi.mock("../../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 1 }),
}));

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
    api.listTeams.mockResolvedValue([
      { team_id: "team", name: "Team", owner_user_id: 1, my_role: "owner" },
    ]);
    api.listNodes.mockResolvedValue([
      node,
      { ...node, node_id: "n2", name: "Second machine", online: true },
      { ...node, node_id: "n3", name: "Hidden machine", access: "none" },
    ]);
    api.getResponsible.mockReset();
    api.getResponsible
      .mockResolvedValueOnce({ user_id: 2, name: "Bob", assigned: true })
      .mockResolvedValueOnce({ user_id: 1, name: "Alice", assigned: false });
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
    expect(screen.queryByText("Hidden machine")).toBeNull();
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
    expect(api.getResponsible).not.toHaveBeenCalledWith("codex", "n3");
  });

  it("groups machines by responsibility", async () => {
    render(
      <MemoryRouter>
        <CodexNavPanel />
      </MemoryRouter>,
    );

    expect(await screen.findByText("chat.myMachines · 1")).toBeInTheDocument();
    expect(screen.getByText("chat.otherMachines · 1")).toBeInTheDocument();
    expect(screen.getByText("Second machine")).toBeInTheDocument();
    expect(screen.getByText("First machine")).toBeInTheDocument();
  });
});
