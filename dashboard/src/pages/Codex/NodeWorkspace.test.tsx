import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CodexNode, CodexSessionFrame } from "../../api/modules/codexHub";

const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
const responds: Array<{ id: string; answer: unknown }> = [];
let emit: (frame: CodexSessionFrame) => void = () => {};
// jsdom has no layout; the conversation auto-scrolls on new items.
Element.prototype.scrollIntoView = vi.fn();

vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));

// Shapes follow a real `codex app-server` (codex-cli 0.169).
vi.mock("../../api/modules/codexHub", () => ({
  CodexNodeSession: class {
    constructor(
      _nodeId: string,
      onFrame: (frame: CodexSessionFrame) => void,
      onSocket: (open: boolean) => void,
    ) {
      emit = onFrame;
      setTimeout(() => {
        onSocket(true);
        onFrame({
          op: "hello",
          online: true,
          info: null,
          requests: [],
          access: "operate",
        });
      }, 0);
    }
    async call(method: string, params: Record<string, unknown> = {}) {
      calls.push({ method, params });
      if (method === "thread/list") {
        return {
          data: [
            {
              id: "t1",
              preview: "Fix the login bug",
              cwd: "D:\\code\\web",
              updatedAt: 2,
            },
            {
              id: "t3",
              preview: "Tune the importer",
              cwd: "/home/me/etl",
              updatedAt: 1,
            },
          ],
          nextCursor: null,
        };
      }
      if (method === "thread/read") {
        return {
          thread: {
            id: "t1",
            turns: [
              {
                items: [
                  {
                    id: "u1",
                    type: "userMessage",
                    content: [{ type: "text", text: "please fix" }],
                  },
                  {
                    id: "c1",
                    type: "commandExecution",
                    command: "pytest -q",
                    status: "completed",
                    aggregatedOutput: "3 passed",
                  },
                ],
              },
            ],
          },
        };
      }
      if (method === "thread/resume") {
        throw new Error("thread t1 already has an active writer");
      }
      if (method === "thread/fork") {
        return { thread: { id: "t2", cwd: "D:\\code\\web", turns: [] } };
      }
      return {};
    }
    async respond(id: string, answer: unknown) {
      responds.push({ id, answer });
      return {};
    }
    close() {}
  },
}));

import NodeWorkspace, { workspaceLabel } from "./NodeWorkspace";

const node: CodexNode = {
  node_id: "n1",
  team_id: "t",
  name: "box",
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

const pressEnter = () =>
  fireEvent.keyDown(
    screen.getByPlaceholderText("codexHub.thread.inputPlaceholder"),
    { key: "Enter", code: "Enter", keyCode: 13 },
  );

const button = (key: string) =>
  screen.getAllByRole("button").find((b) => b.textContent === key);

describe("NodeWorkspace", () => {
  beforeEach(() => {
    calls.length = 0;
    responds.length = 0;
  });

  it("opens history read-only, streams deltas and answers approvals", async () => {
    // react-i18next is auto-mocked in src/test/setup.ts: t(key) -> key.
    render(<NodeWorkspace node={node} />);
    fireEvent.click(await screen.findByText("Fix the login bug"));
    expect(await screen.findByText("please fix")).toBeTruthy();
    expect(screen.getByText("3 passed")).toBeTruthy();
    expect(calls.map((c) => c.method)).toEqual(["thread/list", "thread/read"]);
    expect(calls[1].params).toEqual({ threadId: "t1", includeTurns: true });

    act(() => {
      emit({
        op: "event",
        method: "item/agentMessage/delta",
        params: { threadId: "t1", itemId: "a1", delta: "Looking into it" },
        thread_id: "t1",
      });
      emit({
        op: "request",
        request_id: "r1",
        method: "item/commandExecution/requestApproval",
        params: { threadId: "t1", command: "rm -rf build" },
        thread_id: "t1",
        created_at: 0,
      });
    });
    await waitFor(() =>
      expect(screen.getByText(/Looking into it/)).toBeTruthy(),
    );
    expect(screen.getByText("rm -rf build")).toBeTruthy();
    fireEvent.click(button("codexHub.request.accept")!);
    await waitFor(() =>
      expect(responds).toEqual([
        { id: "r1", answer: { result: { decision: "accept" } } },
      ]),
    );
  });

  it("offers a copy when the local IDE holds the thread", async () => {
    render(<NodeWorkspace node={node} />);
    fireEvent.click(await screen.findByText("Fix the login bug"));
    await screen.findByText("please fix");
    fireEvent.change(
      screen.getByPlaceholderText("codexHub.thread.inputPlaceholder"),
      { target: { value: "go on" } },
    );
    pressEnter();
    expect(await screen.findByText("codexHub.thread.lockedTitle")).toBeTruthy();
    expect(calls.some((c) => c.method === "turn/start")).toBe(false);

    fireEvent.click(button("codexHub.thread.forkContinue")!);
    await waitFor(() =>
      expect(screen.queryByText("codexHub.thread.lockedTitle")).toBeNull(),
    );
    pressEnter();
    await waitFor(() =>
      expect(calls.at(-1)).toEqual({
        method: "turn/start",
        params: { threadId: "t2", input: [{ type: "text", text: "go on" }] },
      }),
    );
  });

  it("labels workspaces by their last path segment", () => {
    expect(workspaceLabel("D:\\code\\web")).toBe("web");
    expect(workspaceLabel("/home/me/etl/")).toBe("etl");
  });
});
