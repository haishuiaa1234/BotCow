import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const added: Array<{ teamId: string; body: unknown }> = [];
const updated: Array<{ nodeId: string; body: unknown }> = [];

// The page's loaders depend on `t`; real i18next keeps it stable, while the
// global test mock returns a new function per render (re-fetch loop).
vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  const t = (key: string) => key;
  const value = { t, i18n: { language: "zh" } };
  return { ...actual, useTranslation: () => value };
});

// The selected machine's chat opens a WebSocket; not under test here.
vi.mock("./NodeWorkspace", () => ({
  default: ({ sidebarTop }: { sidebarTop: React.ReactNode }) => (
    <aside>{sidebarTop}</aside>
  ),
}));

vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 1, username: "alice", role: "user" }),
}));

vi.mock("../../api/modules/codexHub", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/modules/codexHub")>()),
  codexHubApi: {
    listTeams: async () => [
      { team_id: "t1", name: "Core", description: null, my_role: "owner" },
    ],
    listNodes: async () => [
      {
        node_id: "n1",
        team_id: "t1",
        name: "Alice · Windows",
        shared: true,
        owner_user_id: 1,
        owner_username: "alice",
        hostname: "pc-01",
        platform: null,
        codex_version: null,
        last_seen_at: null,
        access: "operate",
        created_at: 0,
        online: false,
        viewers: [],
      },
    ],
    updateNode: async (nodeId: string, body: unknown) => {
      updated.push({ nodeId, body });
      return {};
    },
    listMembers: async () => [
      {
        user_id: 1,
        username: "alice",
        display_name: "Alice",
        role: "owner",
        created_at: 0,
      },
    ],
    listMemberCandidates: async () => [
      { user_id: 2, username: "bob", display_name: "Bob", has_access: true },
      {
        user_id: 3,
        username: "carol",
        display_name: null,
        has_access: false,
      },
    ],
    addMember: async (teamId: string, body: unknown) => {
      added.push({ teamId, body });
      return {};
    },
  },
}));

import CodexHubPage, { uniqueNodeName } from "./index";

describe("Codex team members", () => {
  beforeEach(() => {
    added.length = 0;
    updated.length = 0;
  });

  it("adds several users picked from the user directory", async () => {
    // react-i18next is auto-mocked in src/test/setup.ts: t(key) -> key.
    render(<CodexHubPage embedded />);
    fireEvent.click(await screen.findByText("codexHub.team.members"));
    expect(await screen.findByText("Alice")).toBeTruthy();

    const picker = document.querySelector(
      ".ant-select-multiple .ant-select-selector",
    ) as HTMLElement;
    fireEvent.mouseDown(picker);
    // Users without the module permission are flagged.
    expect(await screen.findByText("codexHub.team.noAccess")).toBeTruthy();
    // antd also renders hidden a11y options carrying the raw value.
    const option = (text: string) =>
      [...document.querySelectorAll(".ant-select-item-option-content")].find(
        (el) => el.textContent?.startsWith(text),
      ) as HTMLElement;
    fireEvent.click(option("Bob"));
    fireEvent.click(option("carol"));

    fireEvent.click(screen.getByText("codexHub.team.addPicked"));
    await waitFor(() =>
      expect(added).toEqual([
        { teamId: "t1", body: { username: "bob", role: "member" } },
        { teamId: "t1", body: { username: "carol", role: "member" } },
      ]),
    );
  });

  it("renames a machine from its menu", async () => {
    render(<CodexHubPage embedded />);
    expect(await screen.findByText("Alice · Windows")).toBeTruthy();
    const more = document.querySelector(
      '[class*="machineItem"] button',
    ) as HTMLElement;
    fireEvent.click(more);
    fireEvent.click(await screen.findByText("codexHub.node.rename"));
    const input = (await screen.findByDisplayValue(
      "Alice · Windows",
    )) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "  Build box  " } });
    fireEvent.click(screen.getByRole("button", { name: /ok/i }));
    await waitFor(() =>
      expect(updated).toEqual([
        { nodeId: "n1", body: { name: "Build box", shared: true } },
      ]),
    );
  });
});

describe("uniqueNodeName", () => {
  it("numbers duplicates", () => {
    expect(uniqueNodeName("A · Mac", [])).toBe("A · Mac");
    expect(uniqueNodeName("A · Mac", ["A · Mac", "A · Mac 2"])).toBe(
      "A · Mac 3",
    );
  });
});
