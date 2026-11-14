import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const added: Array<{ teamId: string; body: unknown }> = [];

// The page's loaders depend on `t`; real i18next keeps it stable, while the
// global test mock returns a new function per render (re-fetch loop).
vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  const t = (key: string) => key;
  const value = { t, i18n: { language: "zh" } };
  return { ...actual, useTranslation: () => value };
});

vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 1, username: "alice", role: "user" }),
}));

vi.mock("../../api/modules/codexHub", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/modules/codexHub")>()),
  codexHubApi: {
    listTeams: async () => [
      { team_id: "t1", name: "Core", description: null, my_role: "owner" },
    ],
    listNodes: async () => [],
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

import CodexHubPage from "./index";

describe("Codex team members", () => {
  beforeEach(() => {
    added.length = 0;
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
});
