import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CodexRequirement,
  CodexRequirementBody,
  CodexRequirementDraft,
  CodexRequirementSubmitBody,
} from "../../api/modules/codexHub";

const calls: Array<{
  op: string;
  body?: CodexRequirementBody | CodexRequirementSubmitBody;
}> = [];
let stored: CodexRequirement | null = null;

vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));

const draft: CodexRequirementDraft = {
  hospital_project_id: [
    { value: "J147", source: "labeled" },
    { value: "J200", source: "mentioned" },
  ],
  title: [{ value: "J147 小结填充", source: "thread" }],
  description: [{ value: "把小结填进报告", source: "userMessage" }],
  acceptance_criteria: [],
};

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
    getRequirementDraft: async () => draft,
    submitRequirement: async (
      _n: string,
      _t: string,
      body: CodexRequirementSubmitBody,
    ) => {
      calls.push({ op: "submit", body });
      stored = ticket({ title: body.title, content: body.description });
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
    withdrawRequirement: async () => {
      calls.push({ op: "withdraw" });
      stored = null;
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

  it("prefills from the conversation, makes the user pick, confirms, then submits", async () => {
    // react-i18next is auto-mocked in src/test/setup.ts: t(key) -> key.
    render(
      <ThreadRequirement
        nodeId="n1"
        threadId="t1"
        canOperate
        defaultTitle="Fix the login bug"
      />,
    );
    // Update / Withdraw live in the detail drawer, not the toolbar.
    expect(screen.queryByText("codexHub.requirement.update")).toBeNull();
    fireEvent.click(button("codexHub.requirement.submit"));

    // One match prefills; two project IDs wait for a choice.
    expect(await screen.findByDisplayValue("J147 小结填充")).toBeTruthy();
    expect(screen.getByDisplayValue("把小结填进报告")).toBeTruthy();
    fireEvent.click(button("codexHub.requirement.next"));
    expect(
      await screen.findByText("codexHub.requirement.required"),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("J200"));
    fireEvent.click(button("codexHub.requirement.next"));

    // Review step: nothing is sent until the user confirms.
    expect(
      await screen.findByText("codexHub.requirement.confirmHint"),
    ).toBeTruthy();
    expect(screen.getByText("codexHub.requirement.emptyValue")).toBeTruthy();
    expect(calls).toEqual([]);
    fireEvent.click(button("codexHub.requirement.confirmSubmit"));
    await waitFor(() =>
      expect(calls).toEqual([
        {
          op: "submit",
          body: {
            hospital_project_id: "J200",
            title: "J147 小结填充",
            description: "把小结填进报告",
            acceptance_criteria: "",
          },
        },
      ]),
    );
    const tag = await screen.findByText(/REQ-20261115-ABC123/);
    expect(button("codexHub.requirement.submit").disabled).toBe(true);
    expect(screen.queryByText("codexHub.requirement.update")).toBeNull();

    fireEvent.click(tag);
    expect(
      await screen.findByText("codexHub.requirement.noResult"),
    ).toBeTruthy();
    expect(screen.getByText("把小结填进报告")).toBeTruthy();
    // Event kinds fall back to the raw kind when untranslated.
    expect(screen.getByText(/submitted · bob/)).toBeTruthy();
    expect(button("codexHub.requirement.update").disabled).toBe(false);
    expect(button("codexHub.requirement.withdraw").disabled).toBe(false);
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
    fireEvent.click(await screen.findByText(/REQ-20261115-ABC123/));
    fireEvent.click(await screen.findByText("codexHub.requirement.update"));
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
      (
        await screen.findAllByText(
          /codexHub\.requirement\.statuses\.developing/,
        )
      ).length,
    ).toBeGreaterThan(0);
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
    fireEvent.click(await screen.findByText(/REQ-20261115-ABC123/));
    expect(
      await screen.findByText("codexHub.requirement.history"),
    ).toBeTruthy();
    expect(screen.queryByText("codexHub.requirement.submit")).toBeNull();
    expect(screen.queryByText("codexHub.requirement.update")).toBeNull();
    expect(screen.queryByText("codexHub.requirement.withdraw")).toBeNull();
  });

  it("withdraws from the detail drawer after confirming", async () => {
    stored = ticket({ title: "Old", content: "Old details" });
    const onWithdraw = vi.fn();
    render(
      <ThreadRequirement
        nodeId="n1"
        threadId="t1"
        canOperate
        defaultTitle="x"
        onWithdraw={onWithdraw}
      />,
    );
    fireEvent.click(await screen.findByText(/REQ-20261115-ABC123/));
    fireEvent.click(await screen.findByText("codexHub.requirement.withdraw"));
    // Nothing is sent until the confirm popover is accepted.
    expect(
      await screen.findByText("codexHub.requirement.withdrawHint"),
    ).toBeTruthy();
    expect(calls).toEqual([]);
    fireEvent.click(
      screen
        .getAllByText("codexHub.requirement.withdraw")
        .at(-1)!
        .closest("button")!,
    );
    await waitFor(() => expect(calls).toEqual([{ op: "withdraw" }]));
    expect(onWithdraw).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.queryByText(/REQ-20261115-ABC123/)).toBeNull(),
    );
    expect(button("codexHub.requirement.submit").disabled).toBe(false);
  });
});
