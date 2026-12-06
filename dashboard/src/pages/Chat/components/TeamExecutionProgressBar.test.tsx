import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import TeamExecutionProgressBar, {
  deriveTeamExecutionProgress,
} from "./TeamExecutionProgressBar";
import type { BotDispatchProgressItem, ChatMessage } from "../hooks/sseHelpers";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: string | Record<string, unknown>) => {
      if (typeof opts === "string") return opts;
      const def =
        typeof opts?.defaultValue === "string" ? opts.defaultValue : key;
      if (opts && typeof opts === "object") {
        return def.replace(/\{\{(\w+)\}\}/g, (_, k) => String(opts[k] ?? ""));
      }
      return def;
    },
  }),
}));

describe("TeamExecutionProgressBar", () => {
  it("shows immediately at second 0 when host starts streaming", () => {
    render(
      <TeamExecutionProgressBar
        hostAgentId="team-host"
        hostName="我的Bot团队"
        isStreaming={true}
        messages={[{ id: "u-1", role: "user", content: "hello", timestamp: 1 }]}
        liveSpeakers={[]}
        botProgress={[]}
        agents={[]}
      />,
    );

    expect(screen.getByTestId("team-execution-progress-bar")).toBeTruthy();
    expect(screen.getByText("我的Bot团队")).toBeTruthy();
    expect(screen.getByText("正在分析任务并调度成员…")).toBeTruthy();
  });

  it("shows expert member immediately when ask_agent tool call is in flight", () => {
    const messages: ChatMessage[] = [
      { id: "u-1", role: "user", content: "review PR", timestamp: 1 },
      {
        id: "t-ask",
        role: "assistant",
        content: "",
        timestamp: 2,
        speakerAgentId: "team-host",
        toolData: {
          name: "ask_agent",
          arguments: JSON.stringify({ agent_id: "expert-rev" }),
        },
      },
    ];

    const derived = deriveTeamExecutionProgress({
      hostAgentId: "team-host",
      isStreaming: true,
      messages,
      liveSpeakers: [],
      botProgress: [],
      agents: [{ agent_id: "expert-rev", name: "代码审查专家" }],
    });

    expect(derived).toHaveLength(1);
    expect(derived[0].name).toBe("代码审查专家");
    expect(derived[0].status).toBe("running");
    expect(derived[0].detail).toBe("已派发，等待响应…");
  });

  it("renders live remote Bots and Expert Agents with worktree & status badges", () => {
    const botProgress: BotDispatchProgressItem[] = [
      {
        key: "node-1:thr-1",
        nodeId: "node-1",
        nodeName: "Linux GPU Bot",
        kind: "claude",
        threadId: "thr-1",
        phase: "progress",
        summary: "exec: pytest -q",
        worktreeBranch: "octop/task-ab12",
        changedFiles: ["src/app.py", "tests/test_app.py"],
        updatedAt: Date.now(),
      },
      {
        key: "node-2:thr-2",
        nodeId: "node-2",
        nodeName: "Win Antigravity",
        kind: "antigravity",
        threadId: "thr-2",
        phase: "completed",
        elapsedMs: 2450,
        updatedAt: Date.now(),
      },
    ];

    const messages: ChatMessage[] = [
      {
        id: "u-1",
        role: "user",
        content: "parallel check",
        timestamp: 1,
      },
      {
        id: "m-1",
        role: "assistant",
        content: "",
        status: "streaming",
        timestamp: 2,
        speakerAgentId: "expert-qa",
        toolData: {
          name: "web_search",
          arguments: "{}",
        },
      },
    ];

    render(
      <TeamExecutionProgressBar
        hostAgentId="team-host"
        isStreaming={true}
        messages={messages}
        liveSpeakers={["expert-qa"]}
        botProgress={botProgress}
        agents={[{ agent_id: "expert-qa", name: "QA 专家" }]}
      />,
    );

    expect(screen.getByTestId("team-execution-progress-bar")).toBeTruthy();
    expect(screen.getByText("Linux GPU Bot")).toBeTruthy();
    expect(screen.getByText("Claude")).toBeTruthy();
    expect(screen.getByText("exec: pytest -q")).toBeTruthy();
    expect(screen.getByText("octop/task-ab12")).toBeTruthy();
    expect(screen.getByText("Win Antigravity")).toBeTruthy();
    expect(screen.getByText("Antigravity")).toBeTruthy();
    expect(screen.getByText("2.5s")).toBeTruthy();
    expect(screen.getByText("QA 专家")).toBeTruthy();
    expect(screen.getByText("正在调用 web_search…")).toBeTruthy();

    // Collapsing hides the rows
    const toggle = screen.getByRole("button");
    fireEvent.click(toggle);
    expect(screen.queryByText("Linux GPU Bot")).toBeNull();
  });

  it("falls back to dispatch_bot tool calls when live botProgress is empty", () => {
    const messages: ChatMessage[] = [
      { id: "u-1", role: "user", content: "run bot", timestamp: 1 },
      {
        id: "t-1",
        role: "assistant",
        content: "",
        timestamp: 2,
        speakerAgentId: "team-host",
        toolData: {
          name: "dispatch_bot",
          arguments: JSON.stringify({ node_id: "node-x", kind: "codex" }),
          output: JSON.stringify({
            node_id: "node-x",
            node_name: "Codex Build Box",
            status: "completed",
            worktree_branch: "octop/task-99",
            changed_files: ["a.ts"],
            elapsed_ms: 1200,
          }),
        },
      },
    ];

    const derived = deriveTeamExecutionProgress({
      hostAgentId: "team-host",
      isStreaming: false,
      messages,
      liveSpeakers: [],
      botProgress: [],
      agents: [],
    });

    expect(derived).toHaveLength(1);
    expect(derived[0].name).toBe("Codex Build Box");
    expect(derived[0].status).toBe("completed");
    expect(derived[0].worktreeBranch).toBe("octop/task-99");
    expect(derived[0].changedFilesCount).toBe(1);
  });

  it("renders structured Orca DAG run tasks with dependencies, worktrees, and blocked/circuit_broken badges", () => {
    render(
      <TeamExecutionProgressBar
        hostAgentId="team-host"
        isStreaming={true}
        messages={[]}
        liveSpeakers={[]}
        botProgress={[]}
        orcaDagRun={{
          runId: "dag_1",
          goal: "Ship feature",
          status: "partial",
          tasks: [
            {
              id: "t1",
              title: "Frontend",
              targetType: "bot",
              dependsOn: [],
              status: "completed",
              attempts: 1,
              maxRetries: 1,
              assignedName: "Bot FE",
              assignedKind: "claude",
              responsibleName: "张三",
              worktreeBranch: "octop/task-fe",
              changedFiles: ["App.tsx"],
              elapsedMs: 1800,
            },
            {
              id: "t2",
              title: "Backend",
              targetType: "bot",
              dependsOn: [],
              status: "circuit_broken",
              attempts: 2,
              maxRetries: 1,
              assignedName: "Bot BE",
              responsibleName: "李四",
              error: "compile failed",
            },
            {
              id: "t3",
              title: "QA Review",
              targetType: "agent",
              dependsOn: ["t1", "t2"],
              status: "blocked",
              attempts: 0,
              maxRetries: 1,
            },
          ],
        }}
        agents={[]}
      />,
    );

    expect(screen.getByText("Orca DAG")).toBeTruthy();
    expect(screen.getByText("t1")).toBeTruthy();
    expect(screen.getByText("octop/task-fe")).toBeTruthy();
    expect(screen.getByText("已熔断")).toBeTruthy();
    expect(screen.getByText("已阻塞")).toBeTruthy();
    expect(screen.getByText("← t1, t2")).toBeTruthy();
    expect(screen.getByText("负责人: 张三")).toBeTruthy();
    expect(screen.getByText("负责人: 李四")).toBeTruthy();
  });
});
