import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CodexShare } from "../../api/modules/codexHub";

const forks: Array<{ shareId: string; body: unknown }> = [];

vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  const t = (key: string) => key;
  const value = { t, i18n: { language: "zh" } };
  return { ...actual, useTranslation: () => value };
});

vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 1, username: "alice", role: "user" }),
}));

const SHARE: CodexShare = {
  share_id: "s1",
  title: "Fix login bug",
  description: "Root cause found",
  owner_user_id: 2,
  owner_username: "bob",
  owner_display_name: "Bob",
  node_id: "bob-node",
  node_name: "Bob · Mac",
  thread_id: "t1",
  cwd: "/Users/bob/repo",
  model: "gpt-5",
  turn_count: 1,
  fork_count: 0,
  mine: false,
  can_manage: false,
  created_at: 0,
  updated_at: 0,
};

vi.mock("../../api/modules/codexHub", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/modules/codexHub")>()),
  codexHubApi: {
    listShares: async () => [SHARE],
    getShare: async () => ({
      ...SHARE,
      snapshot: {
        thread: { id: "t1" },
        turns: [
          {
            id: "turn1",
            items: [
              {
                id: "u1",
                type: "userMessage",
                content: [{ type: "text", text: "Why does login fail?" }],
              },
              {
                id: "a1",
                type: "agentMessage",
                text: "The token check is inverted.",
              },
            ],
          },
        ],
      },
    }),
    listNodes: async () => [
      {
        node_id: "my-node",
        team_id: "team1",
        name: "Alice · Windows",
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
      },
      {
        node_id: "bob-node",
        team_id: "team1",
        name: "Bob · Mac",
        shared: true,
        owner_user_id: 2,
        owner_username: "bob",
        hostname: null,
        platform: null,
        codex_version: null,
        last_seen_at: null,
        access: "operate",
        created_at: 0,
        online: true,
        viewers: [],
      },
    ],
    forkShare: async (shareId: string, body: unknown) => {
      forks.push({ shareId, body });
      return {
        node_id: "my-node",
        team_id: "team1",
        thread_id: "f1",
        name: "Fork · Fix login bug",
        cwd: "D:\\repo",
      };
    },
  },
}));

import SharedSessions from "./SharedSessions";

describe("SharedSessions", () => {
  it("shows a shared snapshot and forks it onto my own machine", async () => {
    const onForked = vi.fn();
    render(
      <SharedSessions
        teams={[
          {
            team_id: "team1",
            name: "Core",
            description: null,
            owner_user_id: 2,
            my_role: "member",
            created_at: 0,
            updated_at: 0,
          },
        ]}
        onForked={onForked}
      />,
    );

    expect(
      await screen.findByText("The token check is inverted."),
    ).toBeTruthy();
    expect(screen.getByText("Root cause found")).toBeTruthy();
    // Not mine: no rename / unshare.
    expect(screen.queryByLabelText("codexHub.share.delete")).toBeNull();

    fireEvent.click(screen.getByText("codexHub.share.fork"));
    // Only my machines are offered; the directory must be on that machine.
    const cwd = await screen.findByPlaceholderText("/Users/bob/repo");
    expect(screen.getByText("Alice · Windows")).toBeTruthy();
    fireEvent.change(cwd, { target: { value: "D:\\repo" } });
    fireEvent.click(screen.getByText("codexHub.share.forkOk"));

    await waitFor(() => expect(onForked).toHaveBeenCalled());
    expect(forks).toEqual([
      { shareId: "s1", body: { node_id: "my-node", cwd: "D:\\repo" } },
    ]);
    expect(onForked.mock.calls[0][0].thread_id).toBe("f1");
  });
});
