import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { createRef } from "react";

vi.mock("../../../hooks/useIsMobile", () => ({
  useIsMobile: () => false,
}));

vi.mock("../../../hooks/useSlashCommands", () => ({
  useSlashCommands: () => ({
    commands: [],
    labelFor: (cmd: string) => cmd,
  }),
}));

vi.mock("../../../hooks/useVoiceInput", () => ({
  useVoiceInput: () => ({
    recording: false,
    transcribing: false,
    realtime: false,
    start: vi.fn(),
    stop: vi.fn(),
    toggle: vi.fn(),
  }),
}));

vi.mock("../../../hooks/useKeepInVisualViewport", () => ({
  useKeepInVisualViewport: () => undefined,
}));

vi.mock("../../../hooks/viewport", () => ({
  isPwaDisplay: () => false,
  needsComposerVisualViewportFix: () => false,
}));

vi.mock("../hooks/useChatAttachments", () => ({
  useChatAttachments: () => ({
    attachments: [],
    uploading: false,
    dragOver: false,
    fileInputRef: { current: null },
    folderInputRef: { current: null },
    handleFileSelect: vi.fn(),
    handleFolderSelect: vi.fn(),
    handleFileChange: vi.fn(),
    removeAttachment: vi.fn(),
    clearAttachments: vi.fn(),
    restoreAttachments: vi.fn(),
    handlePaste: vi.fn(),
    handleDragEnter: vi.fn(),
    handleDragLeave: vi.fn(),
    handleDragOver: vi.fn(),
    handleDrop: vi.fn(),
  }),
}));

vi.mock("../hooks/chatStore", () => ({
  consumePendingPrefillAttachments: () => [],
  onSteerRestore: () => () => {},
  readInputDraft: (agentId: string) =>
    agentId === "agent-2" ? "target expert draft" : "",
  writeInputDraft: vi.fn(),
}));

vi.mock("./ChatInputPreviewBar", () => ({
  default: () => null,
}));

vi.mock("./ChatInputActionsRow", () => ({
  default: ({
    onSubmit,
    canSend,
  }: {
    onSubmit: () => void;
    canSend: boolean;
  }) => (
    <button type="button" disabled={!canSend} onClick={onSubmit}>
      send
    </button>
  ),
}));

vi.mock("./ChatQueuedMessages", () => ({
  default: () => null,
}));

vi.mock("./SlashCommandMenu", () => ({
  default: () => null,
}));

vi.mock("./MentionPickerMenu", () => ({
  default: () => null,
  buildMentionItems: () => [],
}));

vi.mock("../hooks/useSlashMentionInput", () => ({
  useSlashMentionInput: ({
    text,
    setText,
    onSubmitRef,
  }: {
    text: string;
    setText: (v: string) => void;
    onSubmitRef: { current: () => void };
  }) => ({
    slashMenuOpen: false,
    slashMenuIndex: 0,
    setSlashMenuIndex: vi.fn(),
    mentionMenuOpen: false,
    mentionMenuIndex: 0,
    setMentionMenuIndex: vi.fn(),
    mentionQuery: "",
    mentionAgents: [],
    slashMenuFlat: [],
    slashMenuGroups: [],
    slashPickerGroups: [],
    slashMenuItems: [],
    mentionItems: [],
    filesLoading: false,
    filesError: null,
    runSlashCommand: vi.fn(),
    matchSlashCommand: () => null,
    handleMentionSelect: vi.fn(),
    handleSlashSelect: vi.fn(),
    handleTextChange: setText,
    handleKeyDown: (e: { key: string; preventDefault: () => void }) => {
      if (e.key === "Enter" && !e.preventDefault) return;
      void text;
      void onSubmitRef;
    },
  }),
}));

import ChatInput, { type ChatInputHandle } from "./ChatInput";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ChatInput prefill clear-on-send", () => {
  it("renders expert composer actions and prefills without sending", () => {
    const onSend = vi.fn();
    render(
      <ChatInput
        onSend={onSend}
        onCancel={vi.fn()}
        onNewChat={vi.fn()}
        isStreaming={false}
        agentId="agent-1"
        composerActions={[
          {
            title: "Summarize",
            prompt: "Summarize the following",
            icon_name: "file-text",
            behavior: "prefill",
          },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Summarize" }));

    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(
      "Summarize the following",
    );
    expect(onSend).not.toHaveBeenCalled();
  });

  it("sends the configured prompt immediately without replacing the draft", () => {
    const onSend = vi.fn();
    render(
      <ChatInput
        onSend={onSend}
        onCancel={vi.fn()}
        onNewChat={vi.fn()}
        isStreaming={false}
        agentId="agent-1"
        composerActions={[
          {
            title: "Send summary",
            prompt: "Summarize this report",
            behavior: "send",
          },
        ]}
      />,
    );

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "unfinished draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Send summary" }));

    expect(onSend).toHaveBeenCalledWith("Summarize this report", undefined);
    expect(textarea.value).toBe("unfinished draft");
  });

  it("routes @mentioned experts to onConsult inline cards instead of onSend", () => {
    const onSend = vi.fn();
    const onConsult = vi.fn(async () => true);
    render(
      <ChatInput
        onSend={onSend}
        onConsult={onConsult}
        onCancel={vi.fn()}
        onNewChat={vi.fn()}
        isStreaming={false}
        isTeam
        agentId="team-1"
        availableExperts={[{ agent_id: "member-1", name: "Researcher" }]}
      />,
    );

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: "@Researcher inspect this" },
    });
    fireEvent.click(screen.getByRole("button", { name: "send" }));

    expect(onConsult).toHaveBeenCalledWith(
      "inspect this",
      ["member-1"],
      false,
      false,
    );
    expect(onSend).not.toHaveBeenCalled();
  });

  it("does not render an action row when no actions are configured", () => {
    render(
      <ChatInput
        onSend={vi.fn()}
        onCancel={vi.fn()}
        onNewChat={vi.fn()}
        isStreaming={false}
        agentId="agent-1"
      />,
    );

    expect(screen.queryByRole("group")).not.toBeInTheDocument();
  });

  it("renders configured actions above the bordered input wrapper", () => {
    render(
      <ChatInput
        onSend={vi.fn()}
        onCancel={vi.fn()}
        onNewChat={vi.fn()}
        isStreaming={false}
        agentId="agent-1"
        composerActions={[
          { title: "Review", prompt: "Review this", behavior: "prefill" },
          { title: "Summarize", prompt: "Summarize this", behavior: "prefill" },
        ]}
      />,
    );

    const actionGroup = screen.getByRole("group");
    const composerColumn = screen.getByTestId("composer-column");
    const textarea = screen.getByRole("textbox");
    const inputWrapper = textarea.parentElement?.parentElement;

    expect(actionGroup.parentElement).toBe(composerColumn);
    expect(composerColumn.nextElementSibling).toBe(inputWrapper);
    expect(inputWrapper?.parentElement).toBe(composerColumn.parentElement);
    expect(actionGroup.querySelectorAll("button")).toHaveLength(2);
  });

  it.each([
    { isStreaming: true, holdSend: false, isTeam: false },
    { isStreaming: false, holdSend: true, isTeam: true },
  ])(
    "blocks immediate non-@ actions while current reply is still running: %j",
    (streamState) => {
      const onSend = vi.fn();
      const onQueue = vi.fn(() => "ok" as const);
      render(
        <ChatInput
          onSend={onSend}
          onQueue={onQueue}
          onCancel={vi.fn()}
          onNewChat={vi.fn()}
          {...streamState}
          agentId="agent-1"
          composerActions={[
            {
              title: "Queue summary",
              prompt: "Summarize the report",
              behavior: "send",
            },
          ]}
        />,
      );

      const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: "unfinished draft" } });
      fireEvent.click(screen.getByRole("button", { name: "Queue summary" }));

      expect(onQueue).not.toHaveBeenCalled();
      expect(onSend).not.toHaveBeenCalled();
      expect(textarea.value).toBe("unfinished draft");
    },
  );

  it("does not restore stale initialText after send (skill-card prefill path)", async () => {
    // Mirrors welcome skill/quick-card flow:
    // 1) setPrefillText fills the composer imperatively while parent initialText
    //    is still ""
    // 2) parent keeps the prefill in a ref and re-passes it as initialText on
    //    the next render (e.g. after send updates chat state)
    // 3) composer must stay empty after send — not re-filled from that prop
    const onSend = vi.fn();
    const onCancel = vi.fn();
    const onNewChat = vi.fn();
    const inputRef = createRef<ChatInputHandle>();

    const { rerender } = render(
      <ChatInput
        ref={inputRef}
        onSend={onSend}
        onCancel={onCancel}
        onNewChat={onNewChat}
        isStreaming={false}
        initialText=""
        agentId="agent-1"
        threadId="thread-1"
      />,
    );

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    const prefill = "请填写收件人：";

    act(() => {
      inputRef.current?.setPrefillText(prefill);
    });
    expect(textarea.value).toBe(prefill);

    fireEvent.click(screen.getByRole("button", { name: "send" }));
    expect(onSend).toHaveBeenCalledWith(prefill, undefined);
    expect(textarea.value).toBe("");

    // Parent re-render still holding the prefill string in initialText
    rerender(
      <ChatInput
        ref={inputRef}
        onSend={onSend}
        onCancel={onCancel}
        onNewChat={onNewChat}
        isStreaming={true}
        initialText={prefill}
        agentId="agent-1"
        threadId="thread-1"
      />,
    );

    expect(textarea.value).toBe("");
  });

  it("clears parent prefill via onComposerCleared so edited text cannot be overwritten", () => {
    const onSend = vi.fn();
    const onCancel = vi.fn();
    const onNewChat = vi.fn();
    const inputRef = createRef<ChatInputHandle>();
    let parentPrefill = "";

    const { rerender } = render(
      <ChatInput
        ref={inputRef}
        onSend={onSend}
        onCancel={onCancel}
        onNewChat={onNewChat}
        isStreaming={false}
        initialText=""
        onComposerCleared={() => {
          parentPrefill = "";
        }}
        agentId="agent-1"
        threadId="thread-1"
      />,
    );

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    const prefill = "请填写收件人：";
    parentPrefill = prefill;

    act(() => {
      inputRef.current?.setPrefillText(prefill);
    });
    fireEvent.change(textarea, {
      target: { value: `${prefill}\n张三` },
    });

    fireEvent.click(screen.getByRole("button", { name: "send" }));
    expect(onSend).toHaveBeenCalledWith(`${prefill}\n张三`, undefined);
    expect(textarea.value).toBe("");
    expect(parentPrefill).toBe("");

    rerender(
      <ChatInput
        ref={inputRef}
        onSend={onSend}
        onCancel={onCancel}
        onNewChat={onNewChat}
        isStreaming={true}
        initialText={parentPrefill}
        onComposerCleared={() => {
          parentPrefill = "";
        }}
        agentId="agent-1"
        threadId="thread-1"
      />,
    );

    expect(textarea.value).toBe("");
  });

  it("restores the target agent draft instead of carrying stale prefill", () => {
    const props = {
      onSend: vi.fn(),
      onCancel: vi.fn(),
      onNewChat: vi.fn(),
      isStreaming: false,
      initialText: "previous expert prompt",
      threadId: null,
    };
    const { rerender } = render(<ChatInput {...props} agentId="agent-1" />);

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(textarea.value).toBe("previous expert prompt");

    rerender(<ChatInput {...props} agentId="agent-2" />);

    expect(textarea.value).toBe("target expert draft");
  });

  it("waits for current turn completion before sending next non-@ question in a team room", () => {
    const onSend = vi.fn();
    const onQueue = vi.fn();
    render(
      <ChatInput
        onSend={onSend}
        onQueue={onQueue}
        onCancel={vi.fn()}
        onNewChat={vi.fn()}
        isStreaming
        isTeam
        agentId="team-1"
        threadId="thread-1"
      />,
    );
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "second question" } });
    fireEvent.click(screen.getByRole("button", { name: "send" }));
    expect(onSend).not.toHaveBeenCalled();
    expect(onQueue).not.toHaveBeenCalled();
  });
});
