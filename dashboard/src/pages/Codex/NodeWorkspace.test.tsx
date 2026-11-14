import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CodexNode, CodexSessionFrame } from "../../api/modules/codexHub";

const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
const responds: Array<{ id: string; answer: unknown }> = [];
let emit: (frame: CodexSessionFrame) => void = () => {};
// jsdom has no layout; the conversation auto-scrolls on new items.
Element.prototype.scrollIntoView = vi.fn();

vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));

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
        return { data: [{ id: "t1", preview: "Fix the login bug" }] };
      }
      if (method === "thread/resume") {
        return {
          thread: {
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
      return {};
    }
    async respond(id: string, answer: unknown) {
      responds.push({ id, answer });
      return {};
    }
    close() {}
  },
}));

import NodeWorkspace from "./NodeWorkspace";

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

describe("NodeWorkspace", () => {
  it("lists threads, replays history, streams deltas and answers approvals", async () => {
    // react-i18next is auto-mocked in src/test/setup.ts: t(key) -> key.
    render(<NodeWorkspace node={node} />);
    fireEvent.click(await screen.findByText("Fix the login bug"));
    expect(await screen.findByText("please fix")).toBeTruthy();
    expect(screen.getByText("3 passed")).toBeTruthy();
    expect(calls.map((c) => c.method)).toEqual([
      "thread/list",
      "thread/resume",
    ]);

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
    const approve = screen
      .getAllByRole("button")
      .find((b) => b.textContent === "codexHub.request.accept");
    expect(approve).toBeTruthy();
    fireEvent.click(approve!);
    await waitFor(() =>
      expect(responds).toEqual([
        { id: "r1", answer: { result: { decision: "accept" } } },
      ]),
    );
  });
});
