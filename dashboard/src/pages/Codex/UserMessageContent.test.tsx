import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ThreadItemView, { userMessageText, TURN_ID } from "./ThreadItemView";
import { questionReplies } from "./UserMessageContent";

// Load the real renderer before the tests, without the lazy-loading fallback.
vi.mock(
  "../../components/Markdown/LazyMarkdown",
  async () => import("../../components/Markdown"),
);

const replyText = `<send_user_message_question_reply>
${JSON.stringify([
  { questionItemId: "q1", question: "在哪个分支修改？", answer: "main_gys" },
  { questionItemId: "q2", question: "是否保留附件？", answer: "保留" },
])}
</send_user_message_question_reply>`;

describe("Codex user messages", () => {
  it("renders question formatting and preserves the original text for editing", async () => {
    const text =
      "## 修改要求\n\n第一行\n第二行\n\n- **保留** `config.py`\n- [查看文件](/repo/config.py)\n\n```python\nprint('ok')\n```";
    const item = {
      id: "u1",
      type: "userMessage",
      content: [{ type: "text", text }],
      [TURN_ID]: "turn-1",
    };
    const onOpenFile = vi.fn();
    const onUserAction = vi.fn();
    render(
      <ThreadItemView
        item={item}
        onOpenFile={onOpenFile}
        onUserAction={onUserAction}
      />,
    );

    expect(
      await screen.findByRole("heading", { name: "修改要求" }),
    ).toBeTruthy();
    expect(screen.getByText("保留").tagName).toBe("STRONG");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText(/第一行/).textContent).toBe("第一行\n第二行");
    fireEvent.click(screen.getByText("查看文件"));
    expect(onOpenFile).toHaveBeenCalledWith("/repo/config.py");
    fireEvent.click(
      screen.getByRole("button", { name: "codexHub.message.edit" }),
    );
    expect(onUserAction).toHaveBeenCalledWith("edit", item);
    expect(userMessageText(item)).toBe(text);
    expect(
      screen.queryByRole("button", { name: "codexHub.message.showMore" }),
    ).toBeNull();
  });

  it("shows desktop question-picker replies as questions and answers, without protocol JSON", async () => {
    render(
      <ThreadItemView
        item={{
          id: "u2",
          type: "userMessage",
          content: [{ type: "text", text: replyText }],
        }}
      />,
    );
    expect(await screen.findByText("在哪个分支修改？")).toBeTruthy();
    expect(screen.getByText("main_gys").closest("dd")).toBeTruthy();
    expect(screen.getByText("是否保留附件？")).toBeTruthy();
    expect(screen.getByText("保留").closest("dd")).toBeTruthy();
    expect(document.body.textContent).not.toContain("questionItemId");
    expect(document.body.textContent).not.toContain(
      "send_user_message_question_reply",
    );
  });

  it("does not discard malformed or quoted reply payloads", () => {
    expect(
      questionReplies(
        "<send_user_message_question_reply>bad JSON</send_user_message_question_reply>",
      ),
    ).toBeNull();
    expect(
      questionReplies(
        '<send_user_message_question_reply>[{"answer":"yes"}]</send_user_message_question_reply>',
      ),
    ).toBeNull();
    expect(questionReplies(`Example:\n${replyText}`)).toBeNull();
  });

  it("expands an overflowing prompt without changing its saved content", async () => {
    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockImplementation(function () {
        return this.hasAttribute("data-codex-user-content") ? 500 : 0;
      });
    const clientHeight = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockImplementation(function () {
        return this.hasAttribute("data-codex-user-content") ? 240 : 0;
      });
    render(
      <ThreadItemView
        item={{ id: "u3", type: "userMessage", text: "完整的长提问" }}
      />,
    );
    const button = await screen.findByRole("button", {
      name: "codexHub.message.showMore",
    });
    expect(button).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(button);
    expect(
      screen.getByRole("button", { name: "codexHub.message.showLess" }),
    ).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(
      screen.getByRole("button", { name: "codexHub.message.showLess" }),
    );
    await waitFor(() =>
      expect(button).toHaveAttribute("aria-expanded", "false"),
    );
    expect(await screen.findByText("完整的长提问")).toBeTruthy();
    scrollHeight.mockRestore();
    clientHeight.mockRestore();
  });
});
