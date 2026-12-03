import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  supportsCodexEnrollment,
  type CodexNode,
} from "../../../api/modules/codexHub";
import { codexChat } from "../../Codex/codexChat";
import { discussionDock } from "../../Messages/dockStore";
import CodexNavPanel from "./CodexNavPanel";

const api = vi.hoisted(() => ({
  listBots: vi.fn(),
  listTeams: vi.fn(),
  listNodes: vi.fn(),
  createEnrollment: vi.fn(),
  createNode: vi.fn(),
  enrollmentStatus: vi.fn(),
}));
const showError = vi.hoisted(() => vi.fn());
vi.mock("../../../utils/antdMessage", () => ({
  message: { error: showError },
}));
vi.stubGlobal("BASE_URL", "");
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string }) =>
      options?.name ? `${key}:${options.name}` : key,
  }),
}));
vi.mock("../../../api/modules/codexHub", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../api/modules/codexHub")>()),
  codexHubApi: api,
  detectCodexOs: () => "windows",
  supportsCodexEnrollment: vi.fn(() => true),
  codexWindowsInstaller: async (prepare: () => Promise<unknown>) => {
    await prepare();
    return new Blob(["MZ"]);
  },
}));
vi.mock("../../../utils/saveBlobAsFile", () => ({
  saveLocalBlobAsFile: vi.fn(),
}));
vi.mock("../../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 1, username: "alice" }),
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
    vi.clearAllMocks();
    vi.mocked(supportsCodexEnrollment).mockReturnValue(true);
    localStorage.clear();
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

  it("opens the download dialog and requests the grant only when downloading", async () => {
    api.listBots
      .mockResolvedValueOnce([])
      .mockResolvedValue([{ ...node, mine: true }]);
    api.listTeams.mockResolvedValue([
      { team_id: "read-only", my_role: "viewer" },
      { team_id: node.team_id, my_role: "member" },
    ]);
    api.listNodes.mockResolvedValue([]);
    api.createEnrollment.mockResolvedValue({
      enrollment_id: "enroll",
      node_id: node.node_id,
      code: "test-code",
      expires_at: 9999999999,
    });
    api.enrollmentStatus.mockResolvedValue({
      node_id: node.node_id,
      state: "online",
    });
    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <CodexNavPanel />
      </MemoryRouter>,
    );

    const myMachines = await screen.findByRole("region", {
      name: "chat.myMachines",
    });
    fireEvent.click(
      within(myMachines).getByRole("button", {
        name: "chat.codexQuickConnect",
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "codexHub.connect.workspaceTitle",
    });
    expect(api.createEnrollment).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "codexHub.connect.downloadWorkspace",
      }),
    );
    await waitFor(() =>
      expect(api.createEnrollment).toHaveBeenCalledWith(node.team_id, {
        name: "alice · Windows",
        shared: false,
      }),
    );
    expect(within(dialog).queryByText("test-code")).not.toBeInTheDocument();
    expect(api.enrollmentStatus).not.toHaveBeenCalled();
  });

  it("offers quick connect inside the empty responsibility group even when other machines exist", async () => {
    api.listBots.mockResolvedValue([{ ...node, mine: false }]);
    render(
      <MemoryRouter>
        <CodexNavPanel />
      </MemoryRouter>,
    );

    const myMachines = await screen.findByRole("region", {
      name: "chat.myMachines",
    });
    expect(within(myMachines).getByText("chat.myMachines · 0")).toBeVisible();
    expect(
      within(myMachines).getByRole("button", {
        name: "chat.codexQuickConnect",
      }),
    ).toBeVisible();
    const otherMachines = screen.getByRole("region", {
      name: "chat.otherMachines",
    });
    expect(
      within(otherMachines).getByRole("button", { name: /First machine/ }),
    ).toBeVisible();
    expect(
      within(otherMachines).queryByRole("button", {
        name: "chat.codexQuickConnect",
      }),
    ).not.toBeInTheDocument();
  });

  it("uses the selected team for the Windows installer on a site's legacy HTTP setup", async () => {
    vi.mocked(supportsCodexEnrollment).mockReturnValue(false);
    localStorage.setItem("octop.codexHub.team", "preferred");
    api.listBots.mockResolvedValue([]);
    api.listTeams.mockResolvedValue([
      { team_id: "another", my_role: "owner" },
      { team_id: "preferred", my_role: "admin" },
    ]);
    api.listNodes.mockResolvedValue([
      { ...node, team_id: "preferred", name: "alice · Windows" },
    ]);
    api.createEnrollment.mockResolvedValue({
      code: "test-code",
      node_id: "new",
    });
    render(
      <MemoryRouter>
        <CodexNavPanel />
      </MemoryRouter>,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "chat.codexQuickConnect" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "codexHub.connect.workspaceTitle",
    });
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "codexHub.connect.downloadWorkspace",
      }),
    );
    await waitFor(() =>
      expect(api.createEnrollment).toHaveBeenCalledWith("preferred", {
        name: "alice · Windows 2",
        shared: false,
      }),
    );
    expect(api.createNode).not.toHaveBeenCalled();
  });

  it("does not create a bot when the user has no eligible team", async () => {
    api.listBots.mockResolvedValue([]);
    api.listTeams.mockResolvedValue([
      { team_id: "read-only", my_role: "viewer" },
    ]);
    render(
      <MemoryRouter>
        <CodexNavPanel />
      </MemoryRouter>,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "chat.codexQuickConnect" }),
    );
    await waitFor(() =>
      expect(showError).toHaveBeenCalledWith("codexHub.connect.noEligibleTeam"),
    );
    expect(api.listNodes).not.toHaveBeenCalled();
    expect(api.createEnrollment).not.toHaveBeenCalled();
    expect(api.createNode).not.toHaveBeenCalled();
  });

  it("offers a retry instead of enrollment when loading machines fails", async () => {
    api.listBots
      .mockRejectedValueOnce(new Error("Network unavailable"))
      .mockResolvedValue([node]);
    render(
      <MemoryRouter>
        <CodexNavPanel />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "chat.codexLoadFailed",
    );
    expect(
      screen.queryByRole("button", { name: "chat.codexQuickConnect" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    expect(
      await screen.findByRole("button", { name: /First machine/ }),
    ).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not offer enrollment when search hides existing bots", async () => {
    render(
      <MemoryRouter>
        <CodexNavPanel query="unmatched" />
      </MemoryRouter>,
    );
    await waitFor(() => expect(codexChat.get().selection).not.toBeNull());
    expect(
      screen.queryByRole("button", { name: "chat.codexQuickConnect" }),
    ).toBeNull();
    expect(api.listTeams).not.toHaveBeenCalled();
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
    const first = screen.getByRole("button", { name: /First machine/ });
    const second = screen.getByRole("button", { name: /Second machine/ });
    expect(second).toHaveAttribute("aria-expanded", "false");
    expect(codexChat.get().sidebarTarget).toBeNull();
    fireEvent.click(second);
    expect(second).toHaveAttribute("aria-expanded", "true");
    expect(second.nextElementSibling).toBe(codexChat.get().sidebarTarget);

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
    const selection = codexChat.get().selection;
    fireEvent.click(second);
    expect(second).toHaveAttribute("aria-expanded", "false");
    expect(codexChat.get().sidebarTarget).toBeNull();
    expect(codexChat.get().selection).toBe(selection);
    expect(discussionDock.get()).not.toBeNull();

    fireEvent.keyDown(second, { key: "Enter" });
    expect(second).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(first);
    expect(first).toHaveAttribute("aria-expanded", "true");
    expect(first.nextElementSibling).toBe(codexChat.get().sidebarTarget);
    expect(second).toHaveAttribute("aria-expanded", "false");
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
    expect(
      await screen.findByRole("button", { name: /First machine/ }),
    ).toHaveAttribute("aria-expanded", "true");
  });

  it("reveals a conversation's machine when selected from another panel", async () => {
    api.listBots.mockResolvedValue([
      node,
      { ...node, node_id: "n2", name: "Second machine" },
    ]);
    render(
      <MemoryRouter>
        <CodexNavPanel />
      </MemoryRouter>,
    );
    const second = await screen.findByRole("button", {
      name: /Second machine/,
    });
    expect(second).toHaveAttribute("aria-expanded", "false");

    const selection = {
      kind: "node" as const,
      nodeId: "n2",
      thread: { id: "t2", name: null, cwd: null, existing: true as const },
    };
    act(() => codexChat.select(selection));
    expect(second).toHaveAttribute("aria-expanded", "true");
    expect(second.nextElementSibling).toBe(codexChat.get().sidebarTarget);

    fireEvent.click(second);
    expect(second).toHaveAttribute("aria-expanded", "false");
    act(() => codexChat.select({ ...selection }));
    expect(second).toHaveAttribute("aria-expanded", "true");
  });

  it("shows bot type icons and labeled responsible people in both groups", async () => {
    api.listBots.mockResolvedValue([
      { ...node, responsible_name: "Bob" },
      {
        ...node,
        node_id: "n2",
        name: "Second machine",
        kind: "claude",
        mine: true,
        responsible_name: "Alice",
      },
      { ...node, node_id: "n3", name: "Hidden machine", access: "none" },
    ]);
    render(
      <MemoryRouter>
        <CodexNavPanel />
      </MemoryRouter>,
    );

    const first = within(
      await screen.findByRole("button", { name: /First machine/ }),
    );
    const second = within(
      screen.getByRole("button", { name: /Second machine/ }),
    );
    expect(
      first.getByRole("img", { name: "acp.runner_codex" }),
    ).toHaveAttribute("src", expect.stringContaining("openai.png"));
    expect(
      second.getByRole("img", { name: "acp.runner_claude_code" }),
    ).toHaveAttribute("src", expect.stringContaining("anthropic.png"));
    expect(first.getByText("chat.botOwner:Bob")).toBeVisible();
    expect(second.getByText("chat.botOwner:Alice")).toBeVisible();
    expect(screen.getByText("chat.botOwner:chat.botOwnerUnset")).toBeVisible();
    expect(screen.queryByText(/chat\.bot(?:Codex|Claude)/)).toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.getByText("chat.myMachines · 1")).toBeVisible();
    expect(screen.getByText("chat.otherMachines · 2")).toBeVisible();
  });

  it("displays full responsible names for Codex and Claude machines", async () => {
    api.listBots.mockResolvedValue([
      { ...node, responsible_name: "负责人超过四个字" },
      {
        ...node,
        node_id: "n2",
        name: "Claude machine",
        kind: "claude",
        responsible_name: "负责人超过四个字",
      },
    ]);

    render(
      <MemoryRouter>
        <CodexNavPanel />
      </MemoryRouter>,
    );

    const names = await screen.findAllByText("chat.botOwner:负责人超过四个字");
    expect(names).toHaveLength(2);
    fireEvent.mouseEnter(names[0]);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "chat.botOwner:负责人超过四个字",
    );
  });
});
