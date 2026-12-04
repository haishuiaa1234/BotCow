import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CodexAiField,
  CodexHospital,
  CodexRequirement,
  CodexRequirementEdit,
  CodexRequirementDraft,
  CodexRequirementSubmitBody,
  CodexRequirementSuggestionsBatch,
  CodexRequirementSuggestions,
  CodexRequirementUpdateBody,
} from "../../api/modules/codexHub";

const calls: Array<{
  op: string;
  body?: CodexRequirementSubmitBody | CodexRequirementUpdateBody;
}> = [];
let stored: CodexRequirement | null = null;
let currentEdit: CodexRequirementEdit;
let editError: Error | null = null;
let updateError: Error | null = null;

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
};

/** Conversation-only draft; the AI candidates come from `aiAnswers`. */
const aiDraft: CodexRequirementDraft = {
  hospital_project_id: [{ value: "J147", source: "labeled" }],
  title: [],
  description: [],
  acceptance_criteria: [],
  files: [
    {
      path: "d:/work/化疗报告模板.docx",
      name: "化疗报告模板.docx",
    },
    { path: "d:/shots/位置.png", name: "位置.png" },
  ],
};
let currentDraft = draft;

const aiAnswers: Record<CodexAiField, string[]> = {
  title: ["AI 标题一", "AI 标题二", "AI 标题三"],
  description: ["AI 说明一", "AI 说明二"],
  acceptance_criteria: ["AI 验收一", "AI 验收二"],
};
/** Each AI request waits until the test releases it (they are slow for real). */
let releaseAi: Array<() => void> = [];
let holdAi = false;
let aiBatchCalls = 0;
const suggestions = (field: CodexAiField) =>
  new Promise<CodexRequirementSuggestions>((resolve) => {
    const answer = () =>
      resolve({
        field,
        candidates: currentDraft === aiDraft ? aiAnswers[field] : [],
        available: true,
        error: "",
      });
    if (holdAi) releaseAi.push(answer);
    else answer();
  });
const batchSuggestions = () =>
  new Promise<CodexRequirementSuggestionsBatch>((resolve) => {
    aiBatchCalls += 1;
    const answer = () =>
      resolve({
        title: {
          field: "title",
          candidates: currentDraft === aiDraft ? aiAnswers.title : [],
          available: true,
          error: "",
        },
        description: {
          field: "description",
          candidates: currentDraft === aiDraft ? aiAnswers.description : [],
          available: true,
          error: "",
        },
        acceptance_criteria: {
          field: "acceptance_criteria",
          candidates:
            currentDraft === aiDraft ? aiAnswers.acceptance_criteria : [],
          available: true,
          error: "",
        },
      });
    if (holdAi) releaseAi.push(answer);
    else answer();
  });

const ticket = (body: {
  title: string;
  content: string;
}): CodexRequirement => ({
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
    getQualifiedExampleFiles: async () => [],
    getRequirement: async () => stored,
    getRequirementHospitals: () => getHospitals(),
    getRequirementResponsibles: () => getResponsibles(),
    getRequirementEdit: async () => {
      if (editError) throw editError;
      return currentEdit;
    },
    getRequirementDraft: async () => currentDraft,
    getRequirementSuggestions: (_n: string, _t: string, field: CodexAiField) =>
      suggestions(field),
    getRequirementSuggestionsBatch: () => batchSuggestions(),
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
      body: CodexRequirementUpdateBody,
    ) => {
      calls.push({ op: "update", body });
      if (updateError) throw updateError;
      stored = {
        ...ticket({ title: body.title, content: body.description }),
        status: "developing",
        progress: 40,
      };
      return stored;
    },
    withdrawRequirement: async () => {
      calls.push({ op: "withdraw" });
      stored = null;
    },
  },
}));

import ThreadRequirement from "./ThreadRequirement";

const getHospitals = vi.fn<() => Promise<{ items: CodexHospital[] } | null>>();
const getResponsibles = vi.fn<
  () => Promise<{
    items: { id: string; name: string; department: string }[];
  } | null>
>();

const button = (key: string) =>
  screen.getByText(key).closest("button") as HTMLButtonElement;

const openReportForm = () => {
  fireEvent.click(button("codexHub.requirement.submit"));
  fireEvent.click(button("codexHub.requirement.category.report"));
};

describe("ThreadRequirement", { timeout: 20_000 }, () => {
  beforeEach(() => {
    calls.length = 0;
    stored = null;
    currentDraft = draft;
    getHospitals.mockReset().mockResolvedValue(null);
    getResponsibles.mockReset().mockResolvedValue(null);
    holdAi = false;
    releaseAi = [];
    aiBatchCalls = 0;
    currentEdit = {
      expected_revision: 3,
      editable: true,
      hospital_project_id: "J147",
      title: "Platform title",
      description: "Platform details",
      acceptance_criteria: "Platform criteria",
      existing_attachments: ["Original.docx"],
    };
    editError = null;
    updateError = null;
    window.localStorage.clear();
  });

  it("shows responsible names without login sources and forwards the selected person", async () => {
    getResponsibles.mockResolvedValue({
      items: [
        { id: "wecom:MengFanlan", name: "孟凡榄", department: "企业微信" },
        { id: "octop:other", name: "顾佳恒", department: "智能工作台" },
      ],
    });
    render(
      <ThreadRequirement
        nodeId="n1"
        threadId="t1"
        canOperate
        defaultTitle="x"
      />,
    );
    openReportForm();
    await screen.findByDisplayValue("J147 小结填充");
    const responsible = await screen.findByRole("combobox", {
      name: "codexHub.requirement.responsible",
    });
    await waitFor(() =>
      expect(responsible.closest(".ant-select")).toHaveTextContent("孟凡榄"),
    );
    const hospital = screen.getByPlaceholderText(
      "codexHub.requirement.projectIdPlaceholder",
    );
    expect(responsible.closest(".ant-form-item")?.parentElement).toBe(
      hospital.closest(".ant-form-item")?.parentElement,
    );
    fireEvent.mouseDown(responsible);
    const sso = await screen.findByText("顾佳恒", {
      selector: ".ant-select-item-option-content",
    });
    fireEvent.click(sso);
    fireEvent.change(hospital, { target: { value: "J147" } });
    fireEvent.change(
      screen.getByPlaceholderText("codexHub.requirement.criteriaPlaceholder"),
      { target: { value: "报告正确" } },
    );
    fireEvent.click(button("codexHub.requirement.next"));
    fireEvent.click(
      (await screen.findByText("codexHub.requirement.confirmSubmit")).closest(
        "button",
      )!,
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body?.responsible_id).toBe("octop:other");
    expect(calls[0].body).not.toHaveProperty("responsibleLabel");
  });

  it("opens the report form only after choosing the report category", async () => {
    render(
      <ThreadRequirement
        nodeId="n1"
        threadId="t1"
        canOperate
        defaultTitle="x"
      />,
    );
    fireEvent.click(button("codexHub.requirement.submit"));
    await waitFor(() =>
      expect(
        screen.getByText("codexHub.requirement.category.title"),
      ).toBeVisible(),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    for (const category of ["labTroubleshooting", "genesis", "medicalDevice"]) {
      fireEvent.click(button(`codexHub.requirement.category.${category}`));
      expect(screen.getByRole("alert")).toHaveTextContent(
        "codexHub.requirement.category.unavailable",
      );
      expect(screen.queryByText("codexHub.requirement.submitTitle")).toBeNull();
      expect(getHospitals).not.toHaveBeenCalled();
      expect(aiBatchCalls).toBe(0);
    }
    fireEvent.click(button("codexHub.requirement.category.report"));
    expect(
      await screen.findByDisplayValue("J147 小结填充"),
    ).toBeInTheDocument();
    expect(getHospitals).toHaveBeenCalledTimes(1);
  });

  it("shows the qualified requirement example without changing the form", async () => {
    render(
      <ThreadRequirement
        nodeId="n1"
        threadId="t1"
        canOperate
        defaultTitle="x"
      />,
    );
    openReportForm();
    const description = await screen.findByDisplayValue("把小结填进报告");
    fireEvent.change(description, { target: { value: "我的需求内容" } });

    fireEvent.click(
      await screen.findByText("codexHub.requirement.viewQualifiedExample"),
    );

    expect(
      await screen.findByText("codexHub.requirement.exampleTitle"),
    ).toBeVisible();
    expect(
      screen.getByText("codexHub.requirement.exampleTitleText"),
    ).toBeVisible();
    expect(
      screen.getByText("codexHub.requirement.exampleAcceptance"),
    ).toBeVisible();
    const drawer = screen
      .getByText("codexHub.requirement.exampleTitle")
      .closest(".ant-drawer-content")!;
    fireEvent.click(
      drawer.querySelector<HTMLButtonElement>(".ant-drawer-close")!,
    );
    await waitFor(() =>
      expect(
        screen.queryByText("codexHub.requirement.exampleTitle"),
      ).toBeNull(),
    );
    expect(description).toHaveValue("我的需求内容");
    expect(calls).toHaveLength(0);
  });

  it("offers files added to the requirement pool and reads them from the machine", async () => {
    currentDraft = aiDraft;
    window.localStorage.setItem(
      "octop.codex.requirementPool:n1:t1",
      JSON.stringify(["d:/out/汇报.pptx", "d:/work/化疗报告模板.docx"]),
    );
    const readFile = vi.fn(async () => "UEs=");
    render(
      <ThreadRequirement
        nodeId="n1"
        threadId="t1"
        canOperate
        defaultTitle="x"
        readFile={readFile}
      />,
    );
    openReportForm();
    // Every slot lists only the pool; files the conversation names stay out.
    const pooled = await screen.findAllByText("汇报.pptx");
    expect(pooled).toHaveLength(3);
    expect(screen.queryByText("位置.png")).toBeNull();
    fireEvent.click(pooled[2]);
    fireEvent.click(screen.getAllByText("化疗报告模板.docx")[1]);
    for (const [placeholder, value] of [
      ["codexHub.requirement.descriptionPlaceholder", "说明"],
      ["codexHub.requirement.criteriaPlaceholder", "验收"],
    ]) {
      fireEvent.change(screen.getByPlaceholderText(placeholder), {
        target: { value },
      });
    }
    const titleBox = screen
      .getByText("codexHub.requirement.fields.title")
      .closest(".ant-form-item")!
      .querySelector("input")!;
    fireEvent.change(titleBox, { target: { value: "标题" } });
    fireEvent.click(button("codexHub.requirement.next"));
    fireEvent.click(
      (await screen.findByText("codexHub.requirement.confirmSubmit")).closest(
        "button",
      )!,
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    const body = calls[0].body as CodexRequirementSubmitBody;
    // Files the conversation names go by path; the others are read here.
    expect(body.report_templates).toEqual([
      { path: "d:/work/化疗报告模板.docx" },
    ]);
    expect(body.positive_examples).toEqual([
      { name: "汇报.pptx", content: "UEs=" },
    ]);
    expect(readFile).toHaveBeenCalledWith("d:/out/汇报.pptx");
    // A submitted requirement empties the pool.
    expect(
      window.localStorage.getItem("octop.codex.requirementPool:n1:t1"),
    ).toBeNull();
  });

  it("prefills from the conversation, makes the user pick, confirms, then submits", async () => {
    const changed = vi.fn();
    window.addEventListener("codex-requirement-changed", changed, {
      once: true,
    });
    getHospitals.mockResolvedValue({
      items: [
        { id: 8, name: "市医院", projectId: "J200" },
        { id: 9, name: "市医院分院", projectId: null },
      ],
    });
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
    openReportForm();

    // Draft text prefills, but the platform hospital must be selected.
    expect(await screen.findByDisplayValue("J147 小结填充")).toBeTruthy();
    expect(screen.getByDisplayValue("把小结填进报告")).toBeTruthy();
    await waitFor(() =>
      expect(button("codexHub.requirement.next")).toBeEnabled(),
    );
    fireEvent.click(button("codexHub.requirement.next"));
    expect(
      await screen.findAllByText("codexHub.requirement.required", undefined, {
        timeout: 4_000,
      }),
    ).not.toHaveLength(0);
    const hospitalInput = screen.getByRole("combobox");
    fireEvent.mouseDown(hospitalInput);
    fireEvent.change(hospitalInput, { target: { value: "医院" } });
    const missing = await screen.findByText(
      /市医院分院 · codexHub.requirement.missingProject/,
    );
    expect(missing.closest(".ant-select-item-option-disabled")).toBeTruthy();
    fireEvent.change(hospitalInput, { target: { value: "J20" } });
    expect(
      await screen.findByText("codexHub.requirement.noHospitals"),
    ).toBeTruthy();
    fireEvent.change(hospitalInput, { target: { value: "J200" } });
    fireEvent.click(await screen.findByText("市医院 · J200"));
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
    expect(
      screen
        .getAllByText("市医院 · J200")
        .some((el) => el.closest(".ant-descriptions")),
    ).toBe(true);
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
            source_url: `${window.location.origin}/chat?codex_node=n1&codex_thread=t1`,
            images: [],
            document: null,
            report_templates: [],
            positive_examples: [],
          },
        },
      ]),
    );
    const tag = await screen.findByText(/REQ-20261115-ABC123/);
    expect(changed).toHaveBeenCalledTimes(1);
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

  it("retries a failed hospital lookup and distinguishes an empty directory", async () => {
    getHospitals
      .mockRejectedValueOnce(
        new Error(
          JSON.stringify({
            error: {
              details: {
                platform_status: 503,
                platform_code: "HOSPITAL_UNAVAILABLE",
              },
            },
          }),
        ),
      )
      .mockResolvedValue({ items: [] });
    render(
      <ThreadRequirement
        nodeId="n1"
        threadId="t1"
        canOperate
        defaultTitle="x"
      />,
    );
    openReportForm();
    expect(
      await screen.findByText("codexHub.requirement.hospitalsUnavailable"),
    ).toBeTruthy();
    expect(button("codexHub.requirement.next").disabled).toBe(true);
    fireEvent.click(button("common.retry"));
    await waitFor(() => expect(screen.getByRole("combobox")).toBeEnabled());
    fireEvent.mouseDown(screen.getByRole("combobox"));
    expect(
      await screen.findByText("codexHub.requirement.noHospitals"),
    ).toBeTruthy();
    expect(getHospitals).toHaveBeenCalledTimes(2);
    expect(calls).toEqual([]);
  });

  it("offers AI summaries, accepts typed text, and attaches uploads", async () => {
    currentDraft = aiDraft;
    render(
      <ThreadRequirement
        nodeId="n1"
        threadId="t1"
        canOperate
        defaultTitle="x"
      />,
    );
    holdAi = true;
    openReportForm();

    // AI is still summarizing: the form is usable and the user types first.
    expect(
      (await screen.findAllByText("codexHub.requirement.aiLoading")).length,
    ).toBe(3);
    const titleBox = screen
      .getByText("codexHub.requirement.fields.title")
      .closest(".ant-form-item")!
      .querySelector("input")!;
    fireEvent.change(titleBox, { target: { value: "我先填的标题" } });
    expect(releaseAi).toHaveLength(1);
    expect(aiBatchCalls).toBe(1);
    releaseAi.forEach((answer) => answer());
    // The AI candidates appear without touching what was typed.
    expect(await screen.findByText("AI 标题二")).toBeTruthy();
    expect(screen.getByDisplayValue("我先填的标题")).toBeTruthy();
    expect(screen.queryByText("codexHub.requirement.aiLoading")).toBeNull();

    // Pick the second AI title; ignore the AI descriptions and type one.
    fireEvent.click(screen.getByText("AI 标题二"));
    expect(titleBox.value).toBe("AI 标题二");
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

    // The pool is empty: the conversation's files are not offered to tick.
    expect(screen.queryByText("化疗报告模板.docx")).toBeNull();
    expect(
      screen.getAllByText("codexHub.requirement.attachments.noFiles"),
    ).toHaveLength(3);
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
            source_url: `${window.location.origin}/chat?codex_node=n1&codex_thread=t1`,
            images: [
              { ref: "fig1", name: "截图.png", content: "cG5n" },
              { ref: "fig2", path: "d:/shots/位置.png" },
            ],
            document: null,
            report_templates: [],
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
    expect(await screen.findByDisplayValue("Platform details")).toBeTruthy();
    expect(screen.getByDisplayValue("Platform title")).toBeTruthy();
    expect(screen.getByDisplayValue("Platform criteria")).toBeTruthy();
    expect(screen.getByDisplayValue("J147")).toBeDisabled();
    expect(screen.getByText("Original.docx")).toBeTruthy();
    expect(
      screen.getByText(
        "codexHub.requirement.attachments.documentcodexHub.requirement.attachments.optional",
      ),
    ).toBeTruthy();
    fireEvent.change(screen.getByDisplayValue("Platform details"), {
      target: { value: "New details" },
    });
    fireEvent.click(button("codexHub.requirement.next"));
    expect(
      await screen.findByText("codexHub.requirement.confirmUpdateHint"),
    ).toBeTruthy();
    expect(calls).toEqual([]);
    fireEvent.click(button("codexHub.requirement.confirmUpdate"));
    await waitFor(() =>
      expect(calls.at(-1)).toEqual({
        op: "update",
        body: {
          expected_revision: 3,
          hospital_project_id: "J147",
          title: "Platform title",
          description: "New details",
          acceptance_criteria: "Platform criteria",
          source_url: `${window.location.origin}/chat?codex_node=n1&codex_thread=t1`,
          images: [],
          document: null,
          report_templates: [],
          positive_examples: [],
        },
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

  it("blocks updates when the platform ticket cannot be loaded or edited", async () => {
    stored = ticket({ title: "Old", content: "Old details" });
    editError = new Error("platform unavailable");
    const { unmount } = render(
      <ThreadRequirement
        nodeId="n1"
        threadId="t1"
        canOperate
        defaultTitle="x"
      />,
    );
    fireEvent.click(await screen.findByText(/REQ-20261115-ABC123/));
    fireEvent.click(button("codexHub.requirement.update"));
    expect(
      await screen.findByText("codexHub.requirement.editFailed"),
    ).toBeTruthy();
    expect(button("codexHub.requirement.next")).toBeDisabled();
    expect(calls).toEqual([]);
    unmount();

    editError = null;
    currentEdit.editable = false;
    render(
      <ThreadRequirement
        nodeId="n1"
        threadId="t1"
        canOperate
        defaultTitle="x"
      />,
    );
    fireEvent.click(await screen.findByText(/REQ-20261115-ABC123/));
    fireEvent.click(button("codexHub.requirement.update"));
    expect(
      await screen.findByText("codexHub.requirement.notEditable"),
    ).toBeTruthy();
    expect(button("codexHub.requirement.next")).toBeDisabled();
    expect(calls).toEqual([]);
  });

  it("sends new attachments on update and keeps the edited form after a conflict", async () => {
    stored = ticket({ title: "Old", content: "Old details" });
    updateError = new Error("HTTP 409: revision conflict");
    render(
      <ThreadRequirement
        nodeId="n1"
        threadId="t1"
        canOperate
        defaultTitle="x"
      />,
    );
    fireEvent.click(await screen.findByText(/REQ-20261115-ABC123/));
    fireEvent.click(button("codexHub.requirement.update"));
    await screen.findByDisplayValue("Platform details");
    const input =
      document.querySelectorAll<HTMLInputElement>('input[type="file"]')[1];
    fireEvent.change(input, {
      target: { files: [new File(["replacement"], "New.docx")] },
    });
    await screen.findByText(/New.docx/);
    fireEvent.click(button("codexHub.requirement.next"));
    fireEvent.click(
      (await screen.findByText("codexHub.requirement.confirmUpdate")).closest(
        "button",
      )!,
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].op).toBe("update");
    expect(calls[0].body?.document).toMatchObject({
      name: "New.docx",
      content: "cmVwbGFjZW1lbnQ=",
    });
    expect(stored?.title).toBe("Old");
    await waitFor(() =>
      expect(button("codexHub.requirement.back")).not.toBeDisabled(),
    );
    fireEvent.click(button("codexHub.requirement.back"));
    expect(screen.getByDisplayValue("Platform details")).toBeTruthy();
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
