import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CodexRequirement,
  CodexRequirementBody,
} from "../../api/modules/codexHub";

const calls: Array<{ op: string; body?: CodexRequirementBody }> = [];
let stored: CodexRequirement | null = null;

vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));

const ticket = (body: CodexRequirementBody): CodexRequirement => ({
  requirement_id: "r1",
  number: "REQ-20261115-ABC123",
  node_id: "n1",
  thread_id: "t1",
  title: body.title,
  content: body.content,
  status: "submitted",
  progress: 0,
  result: null,
  events: [{ at: 1, kind: "submitted", by: "bob" }],
  created_by: "bob",
  created_at: 1,
  updated_at: 1,
});

vi.mock("../../api/modules/codexHub", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/modules/codexHub")>()),
  codexHubApi: {
    getRequirement: async () => stored,
    submitRequirement: async (
      _n: string,
      _t: string,
      body: CodexRequirementBody,
    ) => {
      calls.push({ op: "submit", body });
      stored = ticket(body);
      return stored;
    },
    updateRequirement: async (
      _n: string,
      _t: string,
      body: CodexRequirementBody,
    ) => {
      calls.push({ op: "update", body });
      stored = { ...ticket(body), status: "developing", progress: 40 };
      return stored;
    },
  },
}));

import ThreadRequirement from "./ThreadRequirement";

const button = (key: string) =>
  screen.getByText(key).closest("button") as HTMLButtonElement;

describe("ThreadRequirement", { timeout: 20_000 }, () => {
  beforeEach(() => {
    calls.length = 0;
    stored = null;
  });

  it("submits, shows the ticket number and opens its progress", async () => {
    // react-i18next is auto-mocked in src/test/setup.ts: t(key) -> key.
    render(
      <ThreadRequirement
        nodeId="n1"
        threadId="t1"
        canOperate
        defaultTitle="Fix the login bug"
      />,
    );
    expect(button("codexHub.requirement.update").disabled).toBe(true);
    fireEvent.click(button("codexHub.requirement.submit"));
    const details = await screen.findByPlaceholderText(
      "codexHub.requirement.contentPlaceholder",
    );
    expect(screen.getByDisplayValue("Fix the login bug")).toBeTruthy();
    fireEvent.change(details, { target: { value: "Users get logged out" } });
    fireEvent.click(
      screen
        .getAllByText("codexHub.requirement.submit")
        .at(-1)!
        .closest("button")!,
    );
    await waitFor(() =>
      expect(calls).toEqual([
        {
          op: "submit",
          body: { title: "Fix the login bug", content: "Users get logged out" },
        },
      ]),
    );
    const tag = await screen.findByText(/REQ-20261115-ABC123/);
    expect(button("codexHub.requirement.submit").disabled).toBe(true);
    expect(button("codexHub.requirement.update").disabled).toBe(false);

    fireEvent.click(tag);
    expect(
      await screen.findByText("codexHub.requirement.noResult"),
    ).toBeTruthy();
    expect(screen.getByText("Users get logged out")).toBeTruthy();
    // Event kinds fall back to the raw kind when untranslated.
    expect(screen.getByText(/submitted · bob/)).toBeTruthy();
  });

  it("updates an existing requirement and keeps viewers read-only", async () => {
    stored = ticket({ title: "Old", content: "Old details" });
    const { unmount } = render(
      <ThreadRequirement
        nodeId="n1"
        threadId="t1"
        canOperate
        defaultTitle="x"
      />,
    );
    await screen.findByText(/REQ-20261115-ABC123/);
    fireEvent.click(button("codexHub.requirement.update"));
    expect(await screen.findByDisplayValue("Old details")).toBeTruthy();
    fireEvent.change(screen.getByDisplayValue("Old details"), {
      target: { value: "New details" },
    });
    fireEvent.click(
      screen
        .getAllByText("codexHub.requirement.update")
        .at(-1)!
        .closest("button")!,
    );
    await waitFor(() =>
      expect(calls.at(-1)).toEqual({
        op: "update",
        body: { title: "Old", content: "New details" },
      }),
    );
    expect(
      await screen.findByText(/codexHub\.requirement\.statuses\.developing/),
    ).toBeTruthy();
    unmount();

    render(
      <ThreadRequirement
        nodeId="n1"
        threadId="t1"
        canOperate={false}
        defaultTitle="x"
      />,
    );
    // View-only members see the ticket (and its progress), not the buttons.
    await screen.findByText(/REQ-20261115-ABC123/);
    expect(screen.queryByText("codexHub.requirement.submit")).toBeNull();
    expect(screen.queryByText("codexHub.requirement.update")).toBeNull();
  });
});
