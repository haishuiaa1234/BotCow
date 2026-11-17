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
  files: [],
  ai: "ok",
};

const aiDraft: CodexRequirementDraft = {
  hospital_project_id: [{ value: "J147", source: "labeled" }],
  title: [
    { value: "AI 标题一", source: "ai" },
    { value: "AI 标题二", source: "ai" },
    { value: "AI 标题三", source: "ai" },
  ],
  description: [
    { value: "AI 说明一", source: "ai" },
    { value: "AI 说明二", source: "ai" },
  ],
  acceptance_criteria: [
    { value: "AI 验收一", source: "ai" },
    { value: "AI 验收二", source: "ai" },
  ],
  files: [
    {
      path: "d:/work/化疗报告模板.docx",
      name: "化疗报告模板.docx",
      hint: "reportTemplates",
    },
    { path: "d:/shots/位置.png", name: "位置.png", hint: "" },
  ],
  ai: "ok",
};
let currentDraft = draft;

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
    getRequirementDraft: async () => currentDraft,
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
    currentDraft = draft;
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
    // Acceptance criteria are required too; the conversation had none.
    fireEvent.change(
      screen.getByPlaceholderText("codexHub.requirement.criteriaPlaceholder"),
      { target: { value: "为空时隐藏标题" } },
    );
    fireEvent.click(button("codexHub.requirement.next"));

    // Review step: nothing is sent until the user confirms.
    expect(
      await screen.findByText("codexHub.requirement.confirmHint"),
    ).toBeTruthy();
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
            acceptance_criteria: "为空时隐藏标题",
            source_url: `${window.location.origin}/workbench/codex?node=n1&thread=t1`,
            images: [],
            document: null,
            report_templates: [],
            positive_examples: [],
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

  it("offers AI summaries, accepts typed text, and attaches conversation files and uploads", async () => {
    currentDraft = aiDraft;
    render(
      <ThreadRequirement
        teamId="tm1"
        nodeId="n1"
        threadId="t1"
        canOperate
        defaultTitle="x"
      />,
    );
    fireEvent.click(button("codexHub.requirement.submit"));

    // Pick the second AI title; ignore the AI descriptions and type one.
    fireEvent.click(await screen.findByText("AI 标题二"));
    expect(screen.getByDisplayValue("AI 标题二")).toBeTruthy();
    expect(screen.getByText("AI 说明一")).toBeTruthy();
    expect(screen.getByText("AI 验收二")).toBeTruthy();
    fireEvent.change(
      screen.getByPlaceholderText(
        "codexHub.requirement.descriptionPlaceholder",
      ),
      { target: { value: "我自己写的说明" } },
    );
    // A screenshot uploaded into the description is cited at the caret…
    fireEvent.change(screen.getByTestId("requirement-image-input"), {
      target: { files: [new File(["png"], "截图.png", { type: "image/png" })] },
    });
    expect(
      await screen.findByDisplayValue("我自己写的说明![截图]({{image:fig1}})"),
    ).toBeTruthy();
    // …and a conversation image goes into the acceptance criteria.
    fireEvent.change(
      screen.getByPlaceholderText("codexHub.requirement.criteriaPlaceholder"),
      { target: { value: "空值时隐藏" } },
    );
    fireEvent.click(
      screen.getAllByLabelText("codexHub.requirement.images.insert")[1],
    );
    fireEvent.click(
      await screen.findByText(
        "codexHub.requirement.images.fromThread · 位置.png",
      ),
    );
    expect(
      await screen.findByDisplayValue("空值时隐藏![位置]({{image:fig2}})"),
    ).toBeTruthy();

    // Every slot lists the conversation's files; tick the template under
    // report templates (document, templates, examples — in that order).
    const listed = screen.getAllByText("化疗报告模板.docx");
    expect(listed).toHaveLength(3);
    fireEvent.click(listed[1]);
    // Positive examples: upload from this computer (third drop box).
    const inputs = document.querySelectorAll(
      '.ant-upload-wrapper input[type="file"]',
    );
    fireEvent.change(inputs[2], {
      target: { files: [new File(["hello"], "阳性.xlsx")] },
    });
    expect(
      await screen.findByText(
        /codexHub\.requirement\.attachments\.uploaded · 阳性\.xlsx/,
      ),
    ).toBeTruthy();

    fireEvent.click(button("codexHub.requirement.next"));
    expect(
      await screen.findByText("codexHub.requirement.confirmHint"),
    ).toBeTruthy();
    fireEvent.click(button("codexHub.requirement.confirmSubmit"));
    await waitFor(() =>
      expect(calls).toEqual([
        {
          op: "submit",
          body: {
            hospital_project_id: "J147",
            title: "AI 标题二",
            description: "我自己写的说明![截图]({{image:fig1}})",
            acceptance_criteria: "空值时隐藏![位置]({{image:fig2}})",
            source_url: `${window.location.origin}/workbench/codex?team=tm1&node=n1&thread=t1`,
            images: [
              { ref: "fig1", name: "截图.png", content: "cG5n" },
              { ref: "fig2", path: "d:/shots/位置.png" },
            ],
            document: null,
            report_templates: [{ path: "d:/work/化疗报告模板.docx" }],
            positive_examples: [{ name: "阳性.xlsx", content: "aGVsbG8=" }],
          },
        },
      ]),
    );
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
