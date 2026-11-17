import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import TranscriptPanel from "./TranscriptPanel";

const api = vi.hoisted(() => ({ transcript: vi.fn() }));

const t = (k: string) => k;
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t }) }));
vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "Asia/Shanghai",
}));
vi.mock("../../api/modules/im", () => ({ imApi: api }));
vi.mock("../../components/Markdown/LazyMarkdown", () => ({
  default: ({ content }: { content: string }) => <div>{content}</div>,
}));
vi.mock("../Codex/ThreadItemView", () => ({
  default: ({ item }: { item: { text?: string } }) => <div>{item.text}</div>,
}));
vi.mock("../Codex/NodeWorkspace", () => ({
  turnItems: (turns: { items?: unknown[] }[]) =>
    turns.flatMap((x) => x.items ?? []),
}));

const discussion = {
  discussion_id: "d1",
  kind: "chat" as const,
  agent_id: "a1",
  node_id: null,
  thread_id: "t1",
  group_id: "g1",
  conversation_id: "sg_g1",
  title: "Export CSV",
  owner_user_id: 1,
  is_owner: false,
};

// 2026-01-02 03:04 and 05:06 in Asia/Shanghai: older than today, so the
// date is shown too.
const ASKED = Date.UTC(2026, 0, 1, 19, 4);
const ANSWERED = Date.UTC(2026, 0, 1, 21, 6);

describe("TranscriptPanel", () => {
  it("shows when each chat message was sent", async () => {
    api.transcript.mockResolvedValue({
      kind: "chat",
      title: "Export CSV",
      loading: false,
      has_more: false,
      snapshot: null,
      messages: [
        { role: "user", content: "How do we export CSV?", timestamp: ASKED },
        {
          role: "assistant",
          content: "Add an export button.",
          timestamp: ANSWERED,
        },
      ],
    });
    render(<TranscriptPanel discussion={discussion} onClose={() => {}} />);

    expect(await screen.findByText("How do we export CSV?")).toBeTruthy();
    expect(screen.getByText(/03:04/)).toBeTruthy();
    expect(screen.getByText(/05:06/)).toBeTruthy();
  });

  it("shows when each Codex turn started", async () => {
    api.transcript.mockResolvedValue({
      kind: "codex",
      title: "Export CSV",
      loading: false,
      has_more: false,
      messages: [],
      snapshot: {
        turns: [
          {
            id: "turn1",
            startedAt: ASKED / 1000,
            items: [{ id: "i1", type: "userMessage", text: "Add CSV" }],
          },
        ],
      },
    });
    render(
      <TranscriptPanel
        discussion={{ ...discussion, kind: "codex" }}
        onClose={() => {}}
      />,
    );

    expect(await screen.findByText("Add CSV")).toBeTruthy();
    expect(screen.getByText(/03:04/)).toBeTruthy();
  });
});
