import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CodexNode } from "../../api/modules/codexHub";
import { discussionDock } from "../Messages/dockStore";
import CodexHubPage from "./index";

const api = vi.hoisted(() => ({ listTeams: vi.fn(), listNodes: vi.fn() }));
const t = (key: string) => key;
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t }) }));
vi.mock("../../api/modules/codexHub", () => ({ codexHubApi: api }));
vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 1, username: "alice" }),
}));
vi.mock("../../layouts/PageShell", () => ({ default: () => null }));
vi.mock("./ConnectGuide", () => ({ default: () => null }));
vi.mock("./SharedSessions", () => ({ default: () => null }));
vi.mock("./NodeWorkspace", () => ({
  default: ({
    node,
    sidebarTop,
  }: {
    node: CodexNode;
    sidebarTop: ReactNode;
  }) => (
    <>
      {sidebarTop}
      <div data-testid="workspace">{node.node_id}</div>
    </>
  ),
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
  online: true,
  viewers: [],
};

describe("CodexHubPage machine selection", () => {
  beforeEach(() => {
    localStorage.clear();
    discussionDock.close();
    api.listTeams.mockResolvedValue([
      { team_id: "team", name: "Team", owner_user_id: 1, my_role: "owner" },
    ]);
    api.listNodes.mockResolvedValue([
      node,
      { ...node, node_id: "n2", name: "Second machine" },
    ]);
  });

  it.each([
    ["First machine", "n1", "click"],
    ["Second machine", "n2", "click"],
    ["Second machine", "n2", "Enter"],
    ["Second machine", "n2", " "],
  ])(
    "closes the discussion when selecting %s (%s) via %s",
    async (name, id, input) => {
      render(<CodexHubPage embedded />);
      await waitFor(() =>
        expect(screen.getByTestId("workspace")).toHaveTextContent("n1"),
      );
      discussionDock.open({
        discussion: {
          discussion_id: "discussion",
          kind: "codex",
          agent_id: null,
          node_id: "n1",
          thread_id: "thread",
          group_id: "group",
          conversation_id: "conversation",
          title: "Existing discussion",
          owner_user_id: 1,
          is_owner: true,
        },
        target: {
          kind: "codex",
          nodeId: "n1",
          threadId: "thread",
          title: "Existing discussion",
        },
      });
      const machine = screen.getByRole("button", { name: new RegExp(name) });
      if (input === "click") fireEvent.click(machine);
      else fireEvent.keyDown(machine, { key: input });
      expect(discussionDock.get()).toBeNull();
      expect(screen.getByTestId("workspace")).toHaveTextContent(id);
    },
  );
});
