import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import {
  codexHubApi,
  CodexNodeSession,
  type CodexNode,
  type CodexSessionFrame,
  type CodexShareLookup,
} from "../../api/modules/codexHub";
import type { MessageItem } from "@openim/wasm-client-sdk";
import {
  sessionSharingApi,
  type SessionSharingState,
} from "../../api/modules/sessionSharing";
import { discussionDock } from "../Messages/dockStore";
import type { ToolDevelopment } from "../../api/modules/publishedTools";
import styles from "./index.module.less";

const im = vi.hoisted(() => ({
  enabled: false,
  receive: undefined as ((incoming: MessageItem[]) => void) | undefined,
  getOneConversation: vi.fn(async () => ({
    data: {
      conversationID: "sg_g1",
      conversationType: 3,
      groupID: "g1",
      showName: "Import review",
    },
  })),
  getGroupMemberList: vi.fn(async () => ({ data: [] })),
  discussionByGroup: vi.fn(async () => null),
  answerReplies: vi.fn(),
  expertTurns: vi.fn(),
  askExperts: vi.fn(),
  contacts: vi.fn(),
  bots: vi.fn(),
  findDiscussion: vi.fn(),
  startDiscussion: vi.fn(),
  dispatchCollaboration: vi.fn(),
  sendMessage: vi.fn(),
  createTextMessage: vi.fn(async () => ({ data: { clientMsgID: "plain" } })),
  collaborationTasks: vi.fn(),
  createTextAtMessage: vi.fn(),
  getAdvancedHistoryMessageList: vi.fn(async () => ({
    data: { messageList: [] },
  })),
}));
const user = vi.hoisted(() => ({
  id: 1,
  username: "alice",
  role: "user",
  permissions: ["codex_requirement", "codex_discussion", "codex_file_pool"],
}));
const toolProjects = vi.hoisted(() => ({
  list: vi.fn(),
  catalog: vi.fn(),
  create: vi.fn(),
  bind: vi.fn(),
  verify: vi.fn(),
}));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}));
vi.mock("../../api/modules/publishedTools", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../api/modules/publishedTools")
  >();
  return {
    ...actual,
    toolDevelopmentsApi: toolProjects,
    publishedToolsApi: {
      ...actual.publishedToolsApi,
      verify: toolProjects.verify,
    },
  };
});
vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  const t = (
    key: string,
    options?: { defaultValue?: string; name?: string },
  ) =>
    key === "chat.botOwner"
      ? `${key}:${options?.name}`
      : options?.defaultValue ?? key;
  return { ...actual, useTranslation: () => ({ t, i18n: { language: "zh" } }) };
});
vi.mock("../../hooks/useCurrentUser", () => ({ useCurrentUser: () => user }));
vi.mock("../../api/modules/im", () => ({ imApi: im }));
vi.mock("../../context/imStore", () => ({
  useImEnabled: () => im.enabled,
  useImSnapshot: () => ({ phase: "ready", selfID: "octop_1" }),
  imStore: {
    start: vi.fn(),
    sdk: () => im,
    publishMessages: vi.fn(),
    upsertConversation: vi.fn(),
    markRead: vi.fn(),
    onMessages: (receive: (incoming: MessageItem[]) => void) => {
      im.receive = receive;
      return () => {
        im.receive = undefined;
      };
    },
    onGroupMembersChanged: () => () => undefined,
  },
}));

const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
const saveDownload = vi.hoisted(() =>
  vi.fn(async (_blob: Blob, _name: string) => {}),
);
vi.mock("../../utils/saveBlobAsFile", () => ({ saveBlobAsFile: saveDownload }));
const responds: Array<{ id: string; answer: unknown }> = [];
const gits: Array<{ action: string; cwd: string }> = [];
let emit: (frame: CodexSessionFrame) => void = () => {};
// Newer Codex rejects full-history reads of paginated threads.
let paginatedRead = false;
let waitForFirstThread: Promise<void> | undefined;
let oldConnector = false;
let projectSyncError: Error | null = null;
let registeredProjects: { id: string; name: string; roots: string[] }[] = [];
// The Codex app wrote to t1 and started t9 (seen only by polling).
let desktopChanged = false;
let paginatedSidebar = false;
let scopedListingUnavailable = false;
let waitForProjectPage: Promise<void> | undefined;
let waitForRecentPage: Promise<void> | undefined;
const sidebarProjects = Array.from({ length: 12 }, (_, i) => ({
  id: "p" + (i + 1),
  recencyAt: i === 10 ? null : i + 1,
  name: `Project ${i + 1}`,
  roots: [`/code/project-${i + 1}`],
}));
const projectThread = (project: number, number: number, updatedAt: number) => ({
  id: `p${project}-t${number}`,
  name: `P${project} session ${number}`,
  cwd: `/code/project-${project}`,
  projectId: "p" + project,
  createdAt: number,
  updatedAt,
});

let isOwner = false;
let shareState:
  | Pick<SessionSharingState, "status" | "permission" | "can_request_again">
  | undefined;
let workspaceRoots: string[] = [];
let shareLookup: CodexShareLookup = { share: null, fork_origin: null };
// Focused answers can scroll into view, which jsdom does not implement.
Element.prototype.scrollIntoView = vi.fn();
// jsdom has no blob URLs; the file preview offers a download link.
URL.createObjectURL = vi.fn(() => "blob:preview");
URL.revokeObjectURL = vi.fn();

vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));
vi.mock("../../api/modules/sessionSharing", () => ({
  sessionSharingApi: {
    state: async () => ({
      permission: isOwner ? "owner" : "chat",
      shares: [],
      status: "private",
      can_request_again: false,
      ...shareState,
    }),
    incoming: async () => [],
    requests: vi.fn(),
    subjects: vi.fn(),
  },
}));

// Shapes follow a real `codex app-server` (codex-cli 0.169).
vi.mock("../../api/modules/codexHub", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../api/modules/codexHub")
  >();
  return {
    ...actual,
    codexHubApi: {
      ...actual.codexHubApi,
      lookupShare: async () => shareLookup,
      // t1 has a requirement in development; the session list shows it.
      listRequirements: async () => [
        {
          requirement_id: "r1",
          number: "REQ-20261115-ABC123",
          node_id: "n1",
          thread_id: "t1",
          title: "Fix login",
          content: "details",
          status: "developing",
          progress: 40,
          result: null,
          events: [],
          created_by: "alice",
          created_at: 1,
          updated_at: 1,
        },
      ],
      getRequirement: async () => null,
      publishAgent: vi.fn(async () => ({ agent_id: "new-agent" })),
    },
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
            info: { workspace_roots: workspaceRoots, connector: "7" },
            requests: [],
            access: "operate",
            is_node_owner: isOwner,
          });
        }, 0);
      }
      async call(method: string, params: Record<string, unknown> = {}) {
        calls.push({ method, params });
        if (method === "octop/ensureProject") {
          if (projectSyncError) throw projectSyncError;
          const cwd = String(params.cwd);
          const project = registeredProjects.find(
            (item) => item.roots[0] === cwd,
          ) ?? {
            id: "registered-project",
            name: cwd.split(/[\\/]/).at(-1)!,
            roots: [cwd],
          };
          if (!registeredProjects.includes(project))
            registeredProjects.push(project);
          return { project };
        }
        if (method === "thread/list") {
          if (params.projectId && scopedListingUnavailable)
            throw new Error(
              "thread/list.projectId requires experimentalApi capability",
            );
          if (paginatedSidebar) {
            if (params.searchTerm)
              return { data: [projectThread(2, 1, 10)], nextCursor: null };
            if (params.projectId === "p12") {
              if (!params.cursor) await waitForProjectPage;
              return params.cursor
                ? {
                    data: [
                      projectThread(12, 2, 902),
                      projectThread(12, 1, 901),
                    ],
                    nextCursor: null,
                  }
                : {
                    data: Array.from({ length: 5 }, (_, i) =>
                      projectThread(12, i + 3, 903 + i),
                    ),
                    nextCursor: "older-for-p12",
                  };
            }
            if (params.cwd === "/code/project-11") {
              return {
                data: [{ ...projectThread(11, 1, 801), projectId: null }],
                nextCursor: null,
              };
            }
            if (params.projectId)
              return { data: [projectThread(11, 1, 801)], nextCursor: null };
            if (!params.cursor) await waitForRecentPage;
            return params.cursor
              ? {
                  data: [
                    {
                      id: "legacy",
                      preview: "Unassigned in a subdirectory",
                      cwd: "/code/project-12/nested",
                    },
                  ],
                  nextCursor: null,
                }
              : { data: [], nextCursor: "older-recent" };
          }
          if (params.projectId) return { data: [] };
          return {
            data: [
              ...(desktopChanged
                ? [{ id: "t9", preview: "Started in the app", updatedAt: 9 }]
                : []),
              {
                id: "t1",
                preview: "Fix the login bug",
                cwd: scopedListingUnavailable
                  ? "\\\\?\\d:\\code\\web"
                  : "D:\\code\\web",
                updatedAt: desktopChanged ? 8 : 2,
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
          if (String(params.threadId).startsWith("handoff-"))
            return { thread: { id: params.threadId, turns: [] } };
          if (!params.includeTurns)
            return {
              thread: {
                id: params.threadId,
                name: "Linked thread",
                cwd: "D:\\unlisted",
              },
            };
          if (paginatedRead) {
            throw new Error("paginated_threads is not supported yet");
          }
          return {
            thread: {
              id: "t1",
              turns: [
                {
                  id: "turn1",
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
                    ...(desktopChanged
                      ? [
                          {
                            id: "a9",
                            type: "agentMessage",
                            text: "Fixed in the app",
                          },
                        ]
                      : []),
                  ],
                },
              ],
            },
          };
        }
        if (method === "thread/turns/list") {
          if (waitForFirstThread) {
            if (params.threadId !== "t1") {
              return {
                data: [
                  {
                    id: "other",
                    items: [
                      {
                        id: "a2",
                        type: "userMessage",
                        content: [{ type: "text", text: "Importer history" }],
                      },
                    ],
                  },
                ],
              };
            }
            await waitForFirstThread;
          }
          if (!paginatedRead) throw new Error("Method not found");
          return params.cursor
            ? {
                data: [
                  {
                    id: "turn2",
                    items: [
                      {
                        id: "u2",
                        type: "userMessage",
                        content: [{ type: "text", text: "second page" }],
                      },
                    ],
                  },
                ],
                nextCursor: null,
              }
            : {
                data: [
                  {
                    id: "turn1",
                    items: [
                      {
                        id: "u1",
                        type: "userMessage",
                        content: [{ type: "text", text: "first page" }],
                      },
                      ...(params.itemsView === "full"
                        ? [
                            {
                              id: "a1",
                              type: "agentMessage",
                              text: "execution detail",
                            },
                          ]
                        : []),
                    ],
                    itemsView: params.itemsView,
                  },
                ],
                nextCursor: "c2",
              };
        }
        if (method === "project/list") {
          if (oldConnector) {
            throw new Error("project/list requires experimentalApi capability");
          }
          return {
            data: paginatedSidebar
              ? params.cursor
                ? sidebarProjects.slice(0, 2).reverse()
                : sidebarProjects.slice(2).reverse()
              : [
                  { id: "p1", name: "Web app", roots: ["D:\\code\\web"] },
                  ...registeredProjects,
                ],
            nextCursor:
              paginatedSidebar && !params.cursor ? "more-projects" : null,
          };
        }
        if (method === "fs/readDirectory") {
          const created = calls.filter(
            (call) =>
              call.method === "fs/createDirectory" &&
              call.params.path === `${params.path}\\New project`,
          ).length;
          const removed = calls.filter(
            (call) =>
              call.method === "octop/removeDirectory" &&
              call.params.path === `${params.path}\\New project`,
          ).length;
          return {
            entries: [
              { fileName: ".git", isDirectory: true, isFile: false },
              { fileName: "src", isDirectory: true, isFile: false },
              { fileName: "README.md", isDirectory: false, isFile: true },
              ...(created > removed
                ? [
                    {
                      fileName: "New project",
                      isDirectory: true,
                      isFile: false,
                    },
                  ]
                : []),
            ],
          };
        }
        if (method === "thread/resume") {
          if (params.threadId === "t3") {
            return {
              thread: { id: "t3" },
              model: "gpt-5.5",
              reasoningEffort: "high",
            };
          }
          throw new Error("thread t1 already has an active writer");
        }
        if (method === "thread/start") {
          return { thread: { id: "new-thread", cwd: params.cwd } };
        }
        if (method === "model/list") {
          return {
            data: [
              {
                id: "gpt-5.5",
                model: "gpt-5.5",
                displayName: "GPT-5.5",
                isDefault: true,
                defaultReasoningEffort: "medium",
                supportedReasoningEfforts: [
                  { reasoningEffort: "medium", description: "" },
                  { reasoningEffort: "high", description: "" },
                ],
              },
            ],
          };
        }
        if (method === "turn/start") return { turn: { id: "turn9" } };
        if (method === "review/start") return { turn: { id: "rv1" } };
        if (method === "fuzzyFileSearch") {
          return {
            files: [
              {
                root: "/home/me/etl",
                path: "src/app.ts",
                file_name: "app.ts",
                score: 1,
              },
            ],
          };
        }
        if (method === "fs/readFile") {
          return { dataBase64: btoa("hello notes") };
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
      async git(action: string, cwd: string) {
        gits.push({ action, cwd });
        if (action === "status") {
          return {
            branch: "main",
            upstream: null,
            ahead: 0,
            behind: 0,
            files: [{ index: " ", worktree: "M", path: "src/a.py" }],
            truncated: false,
            root: cwd,
          };
        }
        if (action === "branches") return { branches: [{ name: "main" }] };
        return { commits: [] };
      }
      close() {}
    },
  };
});

import NodeWorkspace, {
  AUTO_REFRESH_MS,
  workspaceLabel,
} from "./NodeWorkspace";
import WorkingDirectoryPicker from "./WorkingDirectoryPicker";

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

const expandProcessSummary = () => {
  const toggles = document.querySelectorAll<HTMLButtonElement>(
    "[data-codex-process-summary] button",
  );
  const toggle = toggles[toggles.length - 1];
  if (!toggle) throw new Error("Codex process summary is not rendered");
  fireEvent.click(toggle);
};

// Full-workbench renders (antd + lazy markdown) are slow under a loaded suite.
describe("NodeWorkspace", { timeout: 20_000 }, () => {
  beforeEach(() => {
    navigate.mockClear();
    toolProjects.list.mockReset().mockResolvedValue([]);
    toolProjects.catalog
      .mockReset()
      .mockResolvedValue({ templates: [], samples: [] });
    toolProjects.bind.mockReset();
    toolProjects.create.mockReset();
    toolProjects.verify.mockReset().mockResolvedValue({ passed: true });
    user.permissions = [
      "codex_requirement",
      "codex_discussion",
      "codex_file_pool",
    ];
    im.expertTurns.mockResolvedValue([]);
    im.answerReplies.mockResolvedValue([]);
    saveDownload.mockClear();
    calls.length = 0;
    responds.length = 0;
    gits.length = 0;
    paginatedRead = false;
    waitForFirstThread = undefined;
    paginatedSidebar = false;
    scopedListingUnavailable = false;
    waitForProjectPage = undefined;
    waitForRecentPage = undefined;
    oldConnector = false;
    projectSyncError = null;
    registeredProjects = [];
    desktopChanged = false;
    isOwner = false;
    shareState = undefined;
    workspaceRoots = [];
    shareLookup = { share: null, fork_origin: null };
  });

  afterEach(() => vi.unstubAllGlobals());

  it("shows only granted business actions and prepares an editable agent", async () => {
    user.permissions = ["codex_publish_agent", "codex_submit_result"];
    render(<NodeWorkspace node={node} />);
    fireEvent.click(await screen.findByText("Web app"));
    fireEvent.click(await screen.findByText("Fix the login bug"));
    expect(
      await screen.findByRole("button", {
        name: "codexHub.actions.submitResult",
      }),
    ).toBeDisabled();
    expect(screen.queryByText("codexHub.actions.checkResult")).toBeNull();
    expect(screen.queryByText("codexHub.requirement.submit")).toBeNull();
    expect(screen.queryByText("codexHub.pool.button")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "codexHub.actions.publish" }),
    );
    expect(
      screen.queryByRole("menuitem", {
        name: "codexHub.actions.publishKind.tool",
      }),
    ).toBeNull();
    fireEvent.click(
      await screen.findByRole("menuitem", {
        name: "codexHub.actions.publishKind.agent",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByLabelText("experts.published.fieldName"),
    ).toHaveValue("Fix the login bug");
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "codexHub.actions.loadWorkspace",
      }),
    );
    await waitFor(() =>
      expect(
        within(dialog).getByLabelText("codexHub.actions.instructions"),
      ).toHaveValue("hello notes"),
    );
    fireEvent.change(
      within(dialog).getByLabelText("codexHub.actions.instructions"),
      { target: { value: "Reviewed instructions" } },
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "codexHub.actions.publish" }),
    );
    await waitFor(() =>
      expect(codexHubApi.publishAgent).toHaveBeenCalledWith("n1", "t1", {
        name: "Fix the login bug",
        instructions: "Reviewed instructions",
      }),
    );
  });

  it("publishes from the chat menu and tests tools from their selected card", async () => {
    isOwner = true;
    user.permissions = [
      "codex_hub",
      "codex_publish_agent",
      "knowledge_bases",
      "skill_packages",
      "tool_publish",
    ];
    const tool: ToolDevelopment = {
      development_id: "tool-t1",
      node_id: node.node_id,
      thread_id: "t1",
      cwd: "D:\\code\\web",
      name: "Report helper",
      kind: "report",
      data_sources: ["quality"],
      template_id: "report",
      sample_id: "routine",
      tool_id: null,
      fixture: {},
    };
    toolProjects.list.mockResolvedValue([tool]);
    render(<NodeWorkspace node={node} />);
    expect(
      screen.queryByRole("button", { name: "toolDevelopment.mine" }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("radio", { name: "codexHub.project.recent" }),
    );
    fireEvent.click(await screen.findByText("Fix the login bug"));

    const publish = await screen.findByRole("button", {
      name: "codexHub.actions.publish",
    });
    expect(
      screen.queryByRole("button", { name: "toolDevelopment.test" }),
    ).toBeNull();
    fireEvent.click(publish);
    const entries = await screen.findAllByRole("menuitem");
    expect(entries.map((entry) => entry.textContent)).toEqual(
      ["agent", "knowledge", "skill", "tool"].map(
        (kind) => "codexHub.actions.publishKind." + kind,
      ),
    );
    fireEvent.click(
      screen.getByRole("menuitem", {
        name: "codexHub.actions.publishKind.knowledge",
      }),
    );
    expect(navigate).toHaveBeenLastCalledWith("/knowledge-bases?publish=1");
    fireEvent.click(publish);
    fireEvent.click(
      await screen.findByRole("menuitem", {
        name: "codexHub.actions.publishKind.skill",
      }),
    );
    expect(navigate).toHaveBeenLastCalledWith("/skill-packages?publish=1");

    fireEvent.click(
      await screen.findByRole("radio", { name: "toolDevelopment.mine" }),
    );
    fireEvent.click(await screen.findByText("Tune the importer"));
    await screen.findByRole("button", { name: tool.name, pressed: false });
    fireEvent.click(await screen.findByText("Fix the login bug"));
    const card = (
      await screen.findByRole("button", { name: tool.name, pressed: true })
    ).closest("li")!;
    expect(
      within(card).getByRole("button", { name: "codexHub.actions.publish" }),
    ).toBeInTheDocument();
    fireEvent.click(
      within(card).getByRole("button", { name: "toolDevelopment.test" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "toolDevelopment.test",
    });
    expect(
      within(dialog).getByRole("button", { name: "toolCenter.verify" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: "toolCenter.publish" }),
    ).toBeNull();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "toolCenter.verify" }),
    );
    expect(
      await within(dialog).findByText("toolCenter.verified"),
    ).toBeInTheDocument();
    expect(toolProjects.verify).toHaveBeenCalledWith(
      expect.any(File),
      tool.development_id,
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "common.close" }),
    );

    fireEvent.click(
      within(card).getByRole("button", { name: "codexHub.actions.publish" }),
    );
    const publication = await screen.findByRole("dialog", {
      name: "toolDevelopment.testAndPublish",
    });
    expect(
      within(publication).getByText("toolCenter.verified"),
    ).toBeInTheDocument();
  }, 45_000);

  it("uses labeled icon-only buttons to create sessions", async () => {
    render(<NodeWorkspace node={node} />);

    await screen.findByText("Web app");
    const buttons = screen.getAllByRole("button", {
      name: "codexHub.thread.new",
    });
    expect(buttons).toHaveLength(2);
    for (const button of buttons) expect(button).toHaveTextContent(/^$/);
  });

  it("uses the native folder picker for the local desktop Codex", async () => {
    isOwner = true;
    const openDirectoryPicker = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("D:\\source\\my project");
    vi.stubGlobal("octopDesktop", {
      getPlatformInfo: async () => ({
        platform: "win32",
        hostname: "DEV-PC",
      }),
      openDirectoryPicker,
    });
    render(
      <NodeWorkspace
        node={{ ...node, hostname: "dev-pc", platform: "Windows AMD64" }}
      />,
    );
    const choose = screen.getByRole("button", {
      name: "codexHub.project.create",
    });
    await waitFor(() => expect(choose).toBeEnabled());

    const cwd = screen.getByRole("textbox", {
      name: "codexHub.directory.label",
    });
    fireEvent.change(cwd, { target: { value: "D:\\previous" } });
    await act(async () => fireEvent.click(choose));
    expect(openDirectoryPicker).toHaveBeenCalledTimes(1);
    expect(cwd).toHaveValue("D:\\previous");
    expect(screen.queryByRole("dialog")).toBeNull();

    await act(async () => fireEvent.click(choose));
    expect(openDirectoryPicker).toHaveBeenCalledTimes(2);
    expect(cwd).toHaveValue("D:\\source\\my project");
    expect(calls).toContainEqual({
      method: "octop/ensureProject",
      params: { cwd: "D:\\source\\my project" },
    });
    expect(calls.some(({ method }) => method === "thread/start")).toBe(false);
    expect(await screen.findByTitle("D:\\source\\my project")).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.change(
      screen.getByPlaceholderText("codexHub.thread.inputPlaceholder"),
      {
        target: { value: "Summarize the project" },
      },
    );
    pressEnter();
    await waitFor(() =>
      expect(
        calls.find(({ method }) => method === "thread/start")?.params,
      ).toEqual({
        cwd: "D:\\source\\my project",
      }),
    );
  });

  it("starts a tool conversation in the new project and opens it in the project tree", async () => {
    isOwner = true;
    user.permissions = ["codex_hub", "tool_publish"];
    const record = {
      order: "DEMO-100",
      name: "Demo",
      product: "Lab",
      project: "Checks",
    };
    toolProjects.catalog.mockResolvedValue({
      templates: [{ ...record, id: "lab" }],
      samples: [{ ...record, id: "review" }],
    });
    const tool = {
      development_id: "new-tool",
      node_id: node.node_id,
      thread_id: "new-tool-session",
      thread_started: true,
      cwd: "E:\\Lab\\QC Helper",
      name: "QC Helper",
      kind: "lab",
      data_sources: ["quality"],
      template_id: "lab",
      sample_id: "review",
      tool_id: null,
      fixture: {},
    };
    toolProjects.create.mockResolvedValue(tool);
    render(<NodeWorkspace node={{ ...node, platform: "Windows AMD64" }} />);
    const create = screen.getByRole("button", {
      name: "toolDevelopment.create",
    });
    await waitFor(() => expect(create).toBeEnabled(), { timeout: 5000 });
    expect(create.parentElement?.parentElement).toContainElement(
      screen.getByRole("button", { name: "codexHub.project.create" }),
    );
    fireEvent.click(create);
    const dialog = await screen.findByRole("dialog");
    const directory = within(dialog).getByRole("textbox", {
      name: "toolDevelopment.directory",
    });
    expect(directory).toHaveValue("D:\\alice");
    fireEvent.change(directory, { target: { value: "E:\\Lab" } });
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "toolCenter.name" }),
      { target: { value: tool.name } },
    );
    const next = () =>
      fireEvent.click(
        within(dialog).getByRole("button", { name: "toolDevelopment.next" }),
      );
    const select = async (name: string, choice: string | RegExp) => {
      const input = within(dialog).getByRole("combobox", { name });
      fireEvent.mouseDown(input);
      fireEvent.click(
        await screen.findByText(choice, {
          selector: ".ant-select-item-option-content",
        }),
      );
    };
    await select("toolDevelopment.kind", "toolDevelopment.kinds.lab");
    next();
    expect(
      within(dialog).getByText("toolDevelopment.limsQueryHint"),
    ).toBeInTheDocument();
    const limsQueries = within(dialog).getByRole("group", {
      name: "toolDevelopment.steps.limsQueries",
    });
    fireEvent.click(
      within(limsQueries).getByRole("checkbox", {
        name: "toolDevelopment.sources.quality",
      }),
    );
    next();
    await select("toolDevelopment.steps.template", /DEMO-100/);
    next();
    await select("toolDevelopment.steps.sample", /DEMO-100/);
    next();
    expect(within(dialog).getByText(tool.cwd)).toBeVisible();
    expect(
      within(dialog).getByText("toolDevelopment.sources.quality"),
    ).toBeVisible();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "toolDevelopment.start" }),
    );
    await waitFor(() =>
      expect(
        screen.getByPlaceholderText("codexHub.thread.inputPlaceholder"),
      ).toHaveValue("toolDevelopment.prompt"),
    );
    expect(toolProjects.create).toHaveBeenCalledWith(
      expect.objectContaining({
        directory: "E:\\Lab",
        name: tool.name,
        data_sources: ["quality"],
      }),
    );
    const folder = screen.getByTitle(tool.cwd);
    expect(folder).toHaveAttribute("aria-expanded", "true");
    expect(
      within(folder.parentElement!)
        .getAllByRole("button", { name: /QC Helper/ })
        .find((row) => row !== folder),
    ).toBeVisible();
    expect(calls.some(({ method }) => method === "turn/start")).toBe(false);
    pressEnter();
    await waitFor(() =>
      expect(
        calls.find(({ method }) => method === "turn/start")?.params.threadId,
      ).toBe(tool.thread_id),
    );
    expect(calls.some(({ method }) => method === "thread/start")).toBe(false);
  }, 40_000);

  it("opens a tool draft in the normal composer and links the thread on send", async () => {
    isOwner = true;
    user.permissions = ["codex_hub", "tool_publish"];
    const draft: ToolDevelopment = {
      development_id: "report-tool",
      node_id: node.node_id,
      cwd: "D:\\alice\\report",
      name: "Report automation",
      kind: "report",
      data_sources: ["order"],
      template_id: "report",
      sample_id: "routine",
      tool_id: null,
      thread_id: null,
      fixture: { order: { id: "DEMO-S001" } },
    };
    toolProjects.list.mockResolvedValue([draft]);
    toolProjects.bind.mockResolvedValue({ ...draft, thread_id: "new-thread" });
    render(<NodeWorkspace node={node} initialDevelopment={draft} />);
    const input = screen.getByPlaceholderText(
      "codexHub.thread.inputPlaceholder",
    );
    await waitFor(() => {
      expect(input).toBeEnabled();
      expect(input).toHaveValue("toolDevelopment.prompt");
    });
    expect(calls.some(({ method }) => method === "thread/start")).toBe(false);
    pressEnter();
    await waitFor(() =>
      expect(calls.some(({ method }) => method === "turn/start")).toBe(true),
    );
    expect(
      calls.find(({ method }) => method === "thread/start")?.params,
    ).toEqual({ cwd: draft.cwd });
    expect(toolProjects.bind).toHaveBeenCalledWith(
      draft.development_id,
      "new-thread",
    );
  });

  it("uses the machine folder browser for a different desktop host", async () => {
    isOwner = true;
    workspaceRoots = ["D:\\shared"];
    const openDirectoryPicker = vi.fn();
    vi.stubGlobal("octopDesktop", {
      getPlatformInfo: async () => ({ platform: "win32", hostname: "LOCAL" }),
      openDirectoryPicker,
    });
    render(
      <NodeWorkspace
        node={{ ...node, hostname: "remote", platform: "Windows AMD64" }}
      />,
    );
    const choose = screen.getByRole("button", {
      name: "codexHub.project.create",
    });
    await waitFor(() => expect(choose).toBeEnabled());
    fireEvent.click(choose);
    const picker = within(await screen.findByRole("dialog"));
    fireEvent.click(picker.getByRole("button", { name: "D:\\shared" }));
    fireEvent.click(
      picker.getByRole("button", { name: "codexHub.directory.use" }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("textbox", { name: "codexHub.directory.label" }),
      ).toHaveValue("D:\\shared"),
    );
    expect(openDirectoryPicker).not.toHaveBeenCalled();
  });

  it("starts a new project conversation in the selected machine folder", async () => {
    workspaceRoots = ["D:\\shared"];
    render(<NodeWorkspace node={node} />);
    const choose = await screen.findByRole("button", {
      name: "codexHub.project.create",
    });
    await waitFor(() => expect(choose).toBeEnabled());
    fireEvent.click(choose);
    const picker = within(await screen.findByRole("dialog"));
    fireEvent.doubleClick(picker.getByRole("button", { name: "D:\\shared" }));
    const src = await picker.findByRole("button", { name: "src" });
    expect(picker.queryByText("README.md")).toBeNull();
    expect(
      picker.queryByRole("button", { name: "codexHub.directory.create" }),
    ).toBeNull();
    expect(picker.queryByRole("button", { name: "common.delete" })).toBeNull();
    fireEvent.click(src);
    expect(src).toHaveAttribute("aria-pressed", "true");
    expect(
      calls.filter(({ method }) => method === "fs/readDirectory"),
    ).toHaveLength(1);
    fireEvent.doubleClick(src);
    const useFolder = picker.getByRole("button", {
      name: "codexHub.directory.use",
    });
    await waitFor(() => expect(useFolder).toBeEnabled());
    fireEvent.click(useFolder);
    await waitFor(() =>
      expect(
        screen.getByRole("textbox", { name: "codexHub.directory.label" }),
      ).toHaveValue("D:\\shared\\src"),
    );
    expect(calls).toContainEqual({
      method: "octop/ensureProject",
      params: { cwd: "D:\\shared\\src" },
    });
    expect(await screen.findByTitle("D:\\shared\\src")).toBeVisible();
    expect(
      calls
        .filter(({ method }) => method === "fs/readDirectory")
        .map(({ params }) => params.path),
    ).toEqual(["D:\\shared", "D:\\shared\\src"]);
    expect(calls.some(({ method }) => method === "thread/start")).toBe(false);

    fireEvent.click(screen.getByText("codexHub.tab.files"));
    await waitFor(() =>
      expect(
        calls.filter(({ method }) => method === "fs/readDirectory").at(2)
          ?.params,
      ).toEqual({ path: "D:\\shared\\src" }),
    );
    fireEvent.click(screen.getByText("codexHub.tab.chat"));

    fireEvent.change(
      screen.getByPlaceholderText("codexHub.thread.inputPlaceholder"),
      {
        target: { value: "Summarize this project" },
      },
    );
    pressEnter();
    await waitFor(() =>
      expect(
        calls.find(({ method }) => method === "turn/start")?.params.threadId,
      ).toBe("new-thread"),
    );
    expect(
      calls.find(({ method }) => method === "thread/start")?.params,
    ).toEqual({ cwd: "D:\\shared\\src" });
    expect(choose).not.toBeInTheDocument();
  });

  it("keeps the directory picker open when native project registration fails", async () => {
    workspaceRoots = ["D:\\shared"];
    projectSyncError = new Error("Codex project/create unavailable");
    render(<NodeWorkspace node={node} />);
    const choose = screen.getByRole("button", {
      name: "codexHub.project.create",
    });
    await waitFor(() => expect(choose).toBeEnabled());
    fireEvent.click(choose);
    const picker = within(await screen.findByRole("dialog"));
    fireEvent.click(picker.getByRole("button", { name: "D:\\shared" }));
    fireEvent.click(
      picker.getByRole("button", { name: "codexHub.directory.use" }),
    );
    expect(
      await picker.findByText("codexHub.project.syncFailed"),
    ).toBeVisible();
    expect(
      screen.getByRole("textbox", { name: "codexHub.directory.label" }),
    ).toHaveValue("");
    expect(calls.some(({ method }) => method === "thread/start")).toBe(false);
    projectSyncError = null;
    fireEvent.click(
      picker.getByRole("button", { name: "codexHub.directory.use" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.getByRole("textbox", { name: "codexHub.directory.label" }),
    ).toHaveValue("D:\\shared");
  });

  it("lets the machine owner create, select and confirm removal of a project folder", async () => {
    const session = new CodexNodeSession(node.node_id, vi.fn(), vi.fn());
    render(
      <WorkingDirectoryPicker
        session={session}
        roots={["D:\\shared"]}
        ownerHost={node}
        canDeleteDirectories
        value={"D:\\shared"}
        onChange={vi.fn()}
        disabled={false}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "codexHub.project.create" }),
    );
    const picker = within(await screen.findByRole("dialog"));
    await picker.findByRole("button", { name: "src" });
    fireEvent.click(
      picker.getByRole("button", { name: "codexHub.directory.create" }),
    );
    const name = picker.getByRole("textbox", {
      name: "codexHub.directory.name",
    });
    fireEvent.change(name, { target: { value: "../elsewhere" } });
    expect(
      picker.getByRole("button", { name: "common.create" }),
    ).toBeDisabled();
    fireEvent.change(name, { target: { value: "New project" } });
    fireEvent.click(picker.getByRole("button", { name: "common.create" }));
    expect(
      await picker.findByRole("button", { name: "New project" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      calls.find(({ method }) => method === "fs/createDirectory")?.params,
    ).toEqual({
      path: "D:\\shared\\New project",
      recursive: false,
    });

    fireEvent.click(picker.getByRole("button", { name: "common.delete" }));
    await screen.findByText("codexHub.directory.confirmDelete");
    const cancel = screen
      .getAllByRole("button", { name: "common.cancel" })
      .at(-1)!;
    fireEvent.click(cancel);
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "common.cancel" }),
      ).toHaveLength(1),
    );
    expect(calls.some(({ method }) => method === "octop/removeDirectory")).toBe(
      false,
    );
    fireEvent.click(picker.getByRole("button", { name: "common.delete" }));
    await screen.findByText("codexHub.directory.confirmDelete");
    const confirm = screen
      .getAllByRole("button", { name: "common.delete" })
      .at(-1)!;
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(picker.queryByRole("button", { name: "New project" })).toBeNull();
      expect(picker.getByRole("button", { name: "src" })).toBeInTheDocument();
    });
    expect(
      calls.find(({ method }) => method === "octop/removeDirectory")?.params,
    ).toEqual({ path: "D:\\shared\\New project" });
  }, 40_000);

  it("opens a thread just forked from a shared session without reading it", async () => {
    isOwner = true;
    shareLookup = {
      share: null,
      fork_origin: {
        share_id: "s1",
        title: "Fix login bug",
        description: null,
        owner_user_id: 2,
        owner_username: "bob",
        owner_display_name: "Bob",
        node_id: "n2",
        node_name: "Bob · Mac",
        thread_id: "t1",
        cwd: "/repo",
        model: null,
        turn_count: 1,
        fork_count: 1,
        mine: false,
        can_manage: false,
        created_at: 0,
        updated_at: 0,
      },
    };
    const onViewShare = vi.fn();
    render(
      <NodeWorkspace
        node={node}
        initialThread={{
          id: "f1",
          name: "Fork · Fix login bug",
          cwd: "D:\repo",
        }}
        onViewShare={onViewShare}
      />,
    );
    expect(
      (await screen.findAllByText("Fork · Fix login bug")).length,
    ).toBeGreaterThan(0);
    expect(await screen.findByText("codexHub.share.forkedFrom")).toBeTruthy();
    fireEvent.click(button("codexHub.share.viewOriginal")!);
    expect(onViewShare).toHaveBeenCalledWith("s1");

    // No turns yet: Codex cannot read or resume it, but it is already loaded.
    fireEvent.change(
      screen.getByPlaceholderText("codexHub.thread.inputPlaceholder"),
      { target: { value: "carry on" } },
    );
    pressEnter();
    await waitFor(() =>
      expect(calls.some((c) => c.method === "turn/start")).toBe(true),
    );
    const methods = calls.map((c) => c.method);
    expect(methods).not.toContain("thread/read");
    expect(methods).not.toContain("thread/resume");
    expect(calls.find((c) => c.method === "turn/start")!.params.threadId).toBe(
      "f1",
    );
    // The owner can share the open thread.
    expect(
      await screen.findByRole("button", { name: "sessionSharing.private" }),
    ).toBeVisible();
  });

  it("uploads files to the session folder for the machine owner", async () => {
    isOwner = true;
    render(<NodeWorkspace node={node} />);
    fireEvent.click(await screen.findByText("codexHub.project.recent"));
    fireEvent.click(await screen.findByText("Tune the importer"));
    const notes = new File(["hi"], "notes.txt", { type: "text/plain" });
    fireEvent.change(await screen.findByTestId("codex-file-input"), {
      target: { files: [notes] },
    });
    expect(await screen.findByText("notes.txt")).toBeTruthy();
    fireEvent.change(
      screen.getByPlaceholderText("codexHub.thread.inputPlaceholder"),
      { target: { value: "summarize it" } },
    );
    pressEnter();
    await waitFor(() =>
      expect(calls.some((c) => c.method === "turn/start")).toBe(true),
    );
    expect(
      calls.find((c) => c.method === "fs/createDirectory")?.params,
    ).toEqual({ path: "/home/me/etl/.codex-uploads", recursive: true });
    const write = calls.find((c) => c.method === "fs/writeFile")!.params;
    expect(write.dataBase64).toBe("aGk=");
    expect(String(write.path)).toMatch(
      /^\/home\/me\/etl\/\.codex-uploads\/\d+-notes\.txt$/,
    );
    const start = calls.find((c) => c.method === "turn/start")!;
    expect(start.params.input).toEqual([
      {
        type: "text",
        text: `summarize it\n\nAttached files (uploaded to this machine):\n- ${String(
          write.path,
        )}`,
      },
    ]);
    await waitFor(() => expect(screen.queryByText("notes.txt")).toBeNull());
  });

  it("keeps file upload away from teammates", async () => {
    render(<NodeWorkspace node={node} />);
    fireEvent.click(await screen.findByText("codexHub.project.recent"));
    fireEvent.click(await screen.findByText("Tune the importer"));
    await screen.findByTestId("codex-image-input");
    expect(screen.queryByTestId("codex-file-input")).toBeNull();
    // Dropping a non-image file is refused rather than uploaded.
    const box = screen
      .getByPlaceholderText("codexHub.thread.inputPlaceholder")
      .closest("div")!;
    fireEvent.drop(box, {
      dataTransfer: {
        files: [new File(["hi"], "notes.txt", { type: "text/plain" })],
        types: ["Files"],
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("notes.txt")).toBeNull();
    expect(calls.some((c) => c.method.startsWith("fs/write"))).toBe(false);
  });

  it("loads the newest turns and fetches earlier turns on request", async () => {
    paginatedRead = true;
    render(<NodeWorkspace node={node} />);
    fireEvent.click(await screen.findByText("Web app"));
    fireEvent.click(await screen.findByText("Fix the login bug"));
    expect(await screen.findByText("first page")).toBeTruthy();
    expect(screen.queryByText("second page")).toBeNull();
    expect(
      calls.filter(
        (c) => c.method.startsWith("thread/") && c.method !== "thread/list",
      ),
    ).toEqual([
      {
        method: "thread/turns/list",
        params: {
          threadId: "t1",
          cursor: null,
          limit: 20,
          sortDirection: "desc",
          itemsView: "summary",
        },
      },
    ]);

    fireEvent.click(screen.getByText("messages.loadMore"));
    expect(await screen.findByText("second page")).toBeTruthy();
    expect(
      screen.getAllByText(/first page|second page/).map((el) => el.textContent),
    ).toEqual(["second page", "first page"]);
    expect(
      calls
        .filter((c) => c.method === "thread/turns/list")
        .map((c) => c.params.cursor),
    ).toEqual([null, "c2"]);

    expect(screen.queryByText("execution detail")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", {
        name: "codexHub.thread.loadExecutionDetails",
      }),
    );
    expect(await screen.findByText("execution detail")).toBeTruthy();
    expect(screen.getAllByText("first page")).toHaveLength(1);
    expect(screen.getByText("second page")).toBeTruthy();
    expect(
      calls.filter((c) => c.method === "thread/turns/list").at(-1)?.params,
    ).toMatchObject({ cursor: null, itemsView: "full" });
  });

  it("opens a direct link without loading any session-list pages", async () => {
    paginatedRead = true;
    render(
      <NodeWorkspace
        node={node}
        initialThread={{
          id: "unlisted",
          name: null,
          cwd: null,
          existing: true,
        }}
      />,
    );
    const sidebar = within(screen.getByRole("complementary", { name: "" }));
    expect(
      await sidebar.findByRole(
        "button",
        { name: /Linked thread/ },
        { timeout: 6000 },
      ),
    ).toHaveAttribute("aria-current", "true");
    expect(await screen.findByText("first page")).toBeTruthy();
    expect(calls.some((c) => c.method === "thread/list")).toBe(false);
  });

  it("hides a revoked conversation and reloads it after approval in the same workspace", async () => {
    paginatedRead = true;
    shareState = {
      status: "active",
      permission: "read",
      can_request_again: false,
    };
    const initialThread = {
      id: "unlisted",
      name: null,
      cwd: null,
      existing: true,
    };
    const open = (access: CodexNode["access"], visible: string[]) => (
      <NodeWorkspace
        node={{ ...node, access, visible_thread_ids: visible }}
        useCatalogAccess
        initialThread={initialThread}
      />
    );
    const view = render(open("view", ["unlisted"]));
    expect(await screen.findByText("first page")).toBeVisible();
    const reads = () =>
      calls.filter((c) => c.method === "thread/turns/list").length;
    const before = reads();

    shareState = {
      status: "revoked",
      permission: null,
      can_request_again: true,
    };
    view.rerender(open("none", []));
    expect(
      await screen.findByRole(
        "button",
        { name: "sessionSharing.revoked" },
        { timeout: 6000 },
      ),
    ).toBeVisible();
    expect(screen.queryByText("first page")).toBeNull();

    shareState = {
      status: "active",
      permission: "read",
      can_request_again: false,
    };
    view.rerender(open("view", ["unlisted"]));
    expect(
      await screen.findByText("first page", {}, { timeout: 6000 }),
    ).toBeVisible();
    expect(reads()).toBeGreaterThan(before);
    expect(
      screen.queryByPlaceholderText("codexHub.thread.inputPlaceholder"),
    ).toBeNull();
  });

  it("lets a session-only participant send a message in the shared thread", async () => {
    shareState = {
      status: "active",
      permission: "chat",
      can_request_again: false,
    };
    render(
      <NodeWorkspace
        node={{ ...node, access: "view", visible_thread_ids: ["t3"] }}
        useCatalogAccess
        initialThread={{ id: "t3", name: null, cwd: null, existing: true }}
      />,
    );

    const composer = await screen.findByPlaceholderText(
      "codexHub.thread.inputPlaceholder",
    );
    expect(
      screen.queryByRole("button", { name: "codexHub.thread.new" }),
    ).toBeNull();
    fireEvent.change(composer, { target: { value: "Thanks for sharing" } });
    pressEnter();
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "turn/start",
        params: {
          threadId: "t3",
          input: [{ type: "text", text: "Thanks for sharing" }],
        },
      }),
    );
  });

  it("opens the requested session's sharing dialog while its Bot is offline", async () => {
    isOwner = true;
    paginatedRead = true;
    const initial = { id: "t1", name: null, cwd: null, existing: true };
    const requested = { ...initial, id: "unlisted" };
    const subject = { type: "user", id: "2", label: "Requester" } as const;
    vi.mocked(sessionSharingApi.subjects).mockResolvedValue([subject]);
    vi.mocked(sessionSharingApi.requests).mockResolvedValue([
      {
        request_id: "request-1",
        session_kind: "codex",
        session_id: requested.id,
        resource_id: node.node_id,
        subject,
        requested_permission: "read",
        status: "pending",
      },
    ]);
    const view = render(<NodeWorkspace node={node} initialThread={initial} />);
    expect(await screen.findByText("first page")).toBeVisible();
    act(() => emit({ op: "node", online: false, info: null, requests: [] }));
    view.rerender(
      <NodeWorkspace
        node={node}
        initialThread={requested}
        shareRequestId="request-1"
      />,
    );
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog).toHaveTextContent("Requester"));
    const reads = () =>
      calls.filter(
        (c) =>
          c.method === "thread/turns/list" &&
          c.params.threadId === requested.id,
      );
    expect(reads()).toHaveLength(0);

    act(() => emit({ op: "node", online: true, info: null, requests: [] }));
    await waitFor(() => expect(reads()).toHaveLength(1));
  });

  it("keeps the selected conversation when an earlier request finishes late", async () => {
    paginatedRead = true;
    let finishFirstThread!: () => void;
    waitForFirstThread = new Promise((resolve) => {
      finishFirstThread = resolve;
    });
    render(<NodeWorkspace node={node} />);
    fireEvent.click(await screen.findByText("codexHub.project.recent"));
    fireEvent.click(await screen.findByText("Fix the login bug"));
    fireEvent.click(screen.getByText("Tune the importer"));
    expect(await screen.findByText("Importer history")).toBeTruthy();
    await act(async () => finishFirstThread());
    expect(screen.queryByText("first page")).toBeNull();
    expect(screen.getByText("Importer history")).toBeTruthy();
  });

  it("opens history read-only, streams deltas and answers approvals", async () => {
    // react-i18next is auto-mocked in src/test/setup.ts: t(key) -> key.
    render(<NodeWorkspace node={node} />);
    fireEvent.click(await screen.findByText("Web app"));
    fireEvent.click(await screen.findByText("Fix the login bug"));
    expect(await screen.findByText("please fix")).toBeTruthy();
    expandProcessSummary();
    expect(screen.getByText("3 passed")).toBeTruthy();
    // The session list tracks each thread's requirement progress.
    const badge = screen.getByTestId("thread-requirement");
    expect(badge.textContent).toContain(
      "codexHub.requirement.statuses.developing",
    );
    expect(badge.textContent).toContain("40%");
    // Submit sits in the composer, after the model picker; Update and
    // Withdraw live in the requirement's detail drawer.
    expect(screen.getByText("codexHub.requirement.submit")).toBeTruthy();
    expect(screen.queryByText("codexHub.requirement.update")).toBeNull();
    expect(
      calls
        .map((c) => c.method)
        .filter((m) => m !== "project/list" && m !== "model/list"),
    ).toEqual([
      "thread/list",
      "thread/list",
      "thread/turns/list",
      "thread/read",
    ]);
    expect(calls.find((c) => c.method === "thread/read")?.params).toEqual({
      threadId: "t1",
      includeTurns: true,
    });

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

  it("follows growing replies at the bottom without interrupting someone reading above it", async () => {
    const { container } = render(<NodeWorkspace node={node} />);
    fireEvent.click(await screen.findByText("Web app"));
    fireEvent.click(await screen.findByText("Fix the login bug"));
    await screen.findByText("please fix");

    const messages = container.querySelector<HTMLDivElement>(
      `.${styles.messages}`,
    )!;
    const viewport = 300;
    let height = 800;
    let top = height - viewport;
    Object.defineProperties(messages, {
      clientHeight: { value: viewport },
      scrollHeight: { get: () => height },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = Math.min(value, height - viewport);
        },
      },
    });
    const append = (delta: string) => {
      act(() => {
        emit({
          op: "event",
          method: "item/agentMessage/delta",
          params: { threadId: "t1", itemId: "a1", delta },
          thread_id: "t1",
        });
      });
    };

    append("First paragraph.");
    height += 80;
    append(" More text in the same reply.");
    expect(messages.scrollTop).toBe(height - viewport);

    messages.scrollTop -= 40;
    fireEvent.scroll(messages);
    const readingPosition = messages.scrollTop;
    height += 80;
    append(" Another paragraph.");
    expect(messages.scrollTop).toBe(readingPosition);

    messages.scrollTop = height - viewport;
    fireEvent.scroll(messages);
    height += 80;
    append(" Final paragraph.");
    expect(messages.scrollTop).toBe(height - viewport);
  });

  it("offers a copy when the local IDE holds the thread", async () => {
    render(<NodeWorkspace node={node} />);
    fireEvent.click(await screen.findByText("Web app"));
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

  it("opens files and git for the session's workspace", async () => {
    render(<NodeWorkspace node={node} />);
    fireEvent.click(await screen.findByText("Web app"));
    const session = await screen.findByRole("button", {
      name: /Fix the login bug/,
    });
    fireEvent.keyDown(session, { key: "Enter" });
    await screen.findByText("please fix");

    fireEvent.click(screen.getByText("codexHub.tab.files"));
    expect(await screen.findByText("README.md")).toBeTruthy();
    expect(screen.getByText("src")).toBeTruthy();
    expect(screen.queryByText(".git")).toBeNull();
    expect(calls.find((c) => c.method === "fs/readDirectory")?.params).toEqual({
      path: "D:\\code\\web",
    });

    fireEvent.click(screen.getByText("codexHub.tab.git"));
    expect(await screen.findByText("src/a.py")).toBeTruthy();
    expect(gits.map((g) => g.action)).toContain("status");
    expect(gits.every((g) => g.cwd === "D:\\code\\web")).toBe(true);
    // Not the machine owner: no terminal tab, no commit box.
    expect(screen.queryByText("codexHub.tab.terminal")).toBeNull();
    expect(
      screen.queryByPlaceholderText("codexHub.git.commitPlaceholder"),
    ).toBeNull();
  });

  it("shows projects and sessions in the machine sidebar without remounting the chat", async () => {
    const { getByTestId } = render(<div data-testid="machine-sidebar" />);
    const rail = getByTestId("machine-sidebar");
    const onSidebarChatSelect = vi.fn();
    const workspace = (sidebarTarget: HTMLElement | null) => (
      <NodeWorkspace
        node={node}
        sidebarTarget={sidebarTarget}
        onSidebarChatSelect={onSidebarChatSelect}
      />
    );
    const view = render(workspace(null));
    expect(screen.queryByText("codexHub.project.recent")).toBeNull();

    view.rerender(workspace(rail));
    fireEvent.click(await within(rail).findByText("Web app"));
    expect(onSidebarChatSelect).not.toHaveBeenCalled();
    fireEvent.click(await within(rail).findByText("Fix the login bug"));
    expect(onSidebarChatSelect).toHaveBeenCalledTimes(1);
    expect(await within(view.container).findByText("please fix")).toBeVisible();

    view.rerender(workspace(null));
    expect(rail).toBeEmptyDOMElement();
    expect(screen.getByText("please fix")).toBeVisible();

    view.rerender(workspace(rail));
    expect(within(rail).getByText("Fix the login bug")).toBeVisible();
    fireEvent.click(within(rail).getByText("codexHub.project.recent"));
    expect(await within(rail).findByText("Tune the importer")).toBeVisible();
  });

  it("lists created projects and recent sessions like the Codex app", async () => {
    render(<NodeWorkspace node={node} sidebarTop={<div>machines-rail</div>} />);
    expect(screen.getByText("machines-rail")).toBeTruthy();
    // "Projects" (default): only projects the user created, named as in Codex;
    // a session outside them is not turned into an "etl" folder.
    const project = await screen.findByText("Web app");
    expect(screen.queryByText("Fix the login bug")).toBeNull();
    fireEvent.click(project);
    expect(await screen.findByText("Fix the login bug")).toBeTruthy();
    expect(screen.queryByText("etl")).toBeNull();
    expect(screen.queryByText("Tune the importer")).toBeNull();
    // "Recent sessions": every session, newest first.
    fireEvent.click(screen.getByText("codexHub.project.recent"));
    expect(await screen.findByText("Tune the importer")).toBeTruthy();
    expect(screen.queryByText("Web app")).toBeNull();
    const names = screen
      .getAllByText(/Fix the login bug|Tune the importer/)
      .map((el) => el.textContent);
    expect(names).toEqual(["Fix the login bug", "Tune the importer"]);

    fireEvent.change(screen.getByPlaceholderText("codexHub.project.search"), {
      target: { value: "importer" },
    });
    await waitFor(() =>
      expect(calls.some(({ params }) => params.searchTerm === "importer")).toBe(
        true,
      ),
    );
    expect(screen.queryByText("Fix the login bug")).toBeNull();
    expect(screen.getByText("Tune the importer")).toBeTruthy();
  });

  it("opens existing received requirements as separate workspaces before their chats are listed", async () => {
    const original = (await codexHubApi.listRequirements(node.node_id))[0];
    const received = ["one", "two"].map((suffix, index) => ({
      ...original,
      requirement_id: `received-${suffix}`,
      number: `REQ-RECEIVED-${index + 1}`,
      thread_id: `handoff-${suffix}`,
      title: `Received change ${suffix}`,
      incoming_handoff: true,
      handoff: { cwd: "D:\\received", target_thread_id: `handoff-${suffix}` },
    }));
    const list = vi
      .spyOn(codexHubApi, "listRequirements")
      .mockResolvedValue([original, ...received]);
    const onSidebarChatSelect = vi.fn();
    try {
      // Receiving a development chat does not require permission to submit one.
      user.permissions = [];
      render(
        <NodeWorkspace node={node} onSidebarChatSelect={onSidebarChatSelect} />,
      );
      const sidebar = within(screen.getByRole("complementary", { name: "" }));
      const first = await sidebar.findByRole("button", {
        name: "REQ-RECEIVED-1 · Received change one",
      });
      const second = sidebar.getByRole("button", {
        name: "REQ-RECEIVED-2 · Received change two",
      });
      expect(first).toHaveAttribute("aria-expanded", "false");
      expect(second).toHaveAttribute("aria-expanded", "false");
      expect(await sidebar.findByText("Web app")).toBeVisible();
      expect(calls.some(({ method }) => method === "thread/list")).toBe(false);
      fireEvent.click(first);
      const firstChat = await within(first.parentElement!).findByRole(
        "button",
        {
          name: /REQ-RECEIVED-1.*codexHub.requirement/,
        },
      );
      expect(firstChat).toHaveAttribute("aria-current", "true");
      await waitFor(() =>
        expect(calls).toContainEqual({
          method: "thread/read",
          params: { threadId: "handoff-one", includeTurns: true },
        }),
      );
      expect(onSidebarChatSelect).toHaveBeenCalledTimes(1);
      fireEvent.click(second);
      const secondChat = await within(second.parentElement!).findByRole(
        "button",
        {
          name: /REQ-RECEIVED-2.*codexHub.requirement/,
        },
      );
      expect(secondChat).toHaveAttribute("aria-current", "true");
      expect(
        within(first.parentElement!).queryByText(/Received change two/),
      ).toBeNull();
      expect(
        within(second.parentElement!).queryByText(/Received change one/),
      ).toBeNull();
      expect(
        calls.some(
          ({ method }) => method === "thread/start" || method === "turn/start",
        ),
      ).toBe(false);
      fireEvent.click(screen.getByText("codexHub.tab.files"));
      await waitFor(() =>
        expect(calls).toContainEqual({
          method: "fs/readDirectory",
          params: { path: "D:\\received" },
        }),
      );
    } finally {
      list.mockRestore();
    }
  });

  it("reveals and marks the conversation when a requirement is opened", async () => {
    const submissions = vi
      .spyOn(codexHubApi, "listSubmittedRequirements")
      .mockResolvedValue({
        platform_url: null,
        items: [
          {
            node_id: "n1",
            thread_id: "t1",
            requirement_id: "r1",
            number: "REQ-1",
            title: "Review the login fix",
            status: "developing",
            score_passed: true,
          },
        ],
      });
    try {
      render(
        <MemoryRouter>
          <NodeWorkspace node={node} />
        </MemoryRouter>,
      );
      const sidebar = within(screen.getByRole("complementary", { name: "" }));
      const project = await sidebar.findByRole(
        "button",
        { name: /Web app/ },
        { timeout: 6000 },
      );
      // Load this project's list, then close it before navigating from the card.
      fireEvent.click(project);
      await sidebar.findByText("Fix the login bug", {}, { timeout: 6000 });
      fireEvent.click(project);
      expect(project).toHaveAttribute("aria-expanded", "false");

      fireEvent.click(
        await screen.findByRole("link", { name: /Review the login fix/ }),
      );
      expect(project).toHaveAttribute("aria-expanded", "true");
      const conversation = await sidebar.findByRole("button", {
        name: /Fix the login bug/,
      });
      expect(conversation).toHaveAttribute("aria-current", "true");
      expect(conversation).toHaveClass(styles.sessionActive);
      expect(await screen.findByText("please fix")).toBeVisible();
    } finally {
      submissions.mockRestore();
    }
  });

  it("pages projects and expanded sessions independently", async () => {
    paginatedSidebar = true;
    let finishProjectPage!: () => void;
    waitForProjectPage = new Promise((resolve) => {
      finishProjectPage = resolve;
    });
    let finishRecentPage!: () => void;
    waitForRecentPage = new Promise((resolve) => {
      finishRecentPage = resolve;
    });
    render(<NodeWorkspace node={node} />);

    const sidebar = within(
      screen.getByPlaceholderText("codexHub.project.search").closest("aside")!,
    );
    const projectPaths = () =>
      sidebar.getAllByTitle(/^\/code\/project-/).map((row) => row.title);
    const sessionNames = (project: number) =>
      sidebar
        .getAllByText(new RegExp(`^P${project} session `))
        .map((el) => el.textContent);
    const listingCalls = () =>
      calls.filter(
        (c) => c.method === "thread/list" || c.method === "project/list",
      );
    const latest = await sidebar.findByTitle("/code/project-12");
    expect(projectPaths()).toHaveLength(10);
    expect(latest.getAttribute("aria-expanded")).toBe("false");
    expect(listingCalls()).toEqual([
      { method: "project/list", params: { limit: 10, sortKey: "recencyAt" } },
    ]);

    fireEvent.click(latest);
    expect(listingCalls().slice(1)).toEqual([
      {
        method: "thread/list",
        params: {
          projectId: "p12",
          limit: 5,
          sortKey: "updated_at",
          useStateDbOnly: true,
        },
      },
    ]);
    await act(async () => finishProjectPage());
    await sidebar.findByText("P12 session 7");
    expect(sessionNames(12)).toEqual([
      "P12 session 7",
      "P12 session 6",
      "P12 session 5",
      "P12 session 4",
      "P12 session 3",
    ]);
    expect(
      listingCalls()
        .slice(1)
        .map((c) => [c.params.projectId, c.params.cursor]),
    ).toEqual([
      ["p12", undefined],
      [undefined, undefined],
    ]);
    expect(
      calls.some(
        (c) => c.method.startsWith("thread/") && c.method !== "thread/list",
      ),
    ).toBe(false);

    const latestProject = within(latest.parentElement!);
    const more = latestProject.getByRole("button", {
      name: "codexHub.thread.more",
    });
    expect(more).toBeEnabled();
    fireEvent.click(more);
    expect(await latestProject.findByText("P12 session 1")).toBeTruthy();
    expect(listingCalls().at(-1)?.params).toMatchObject({
      projectId: "p12",
      cursor: "older-for-p12",
    });

    await act(async () => finishRecentPage());
    fireEvent.click(latestProject.getByText("codexHub.thread.more"));
    expect(
      await latestProject.findByText("Unassigned in a subdirectory"),
    ).toBeTruthy();
    expect(listingCalls().at(-1)?.params.cursor).toBe("older-recent");
    expect(latestProject.queryByText("codexHub.thread.more")).toBeNull();

    const count = listingCalls().length;
    fireEvent.click(latest);
    fireEvent.click(latest);
    expect(listingCalls()).toHaveLength(count);

    fireEvent.click(sidebar.getByTitle("/code/project-11"));
    expect(await sidebar.findByText("P11 session 1")).toBeTruthy();
    expect(listingCalls().at(-1)?.params).toMatchObject({
      cwd: "/code/project-11",
    });

    fireEvent.click(sidebar.getByText("codexHub.project.more"));
    await sidebar.findByTitle("/code/project-2");
    expect(projectPaths()).toHaveLength(12);
    expect(listingCalls().at(-1)).toMatchObject({
      method: "project/list",
      params: { cursor: "more-projects" },
    });
    expect(listingCalls().some((c) => c.params.projectId === "p2")).toBe(false);

    fireEvent.change(screen.getByPlaceholderText("codexHub.project.search"), {
      target: { value: "P2 session 1" },
    });
    expect(await sidebar.findByText("P2 session 1")).toBeTruthy();
    expect(listingCalls().at(-1)?.params).toMatchObject({
      searchTerm: "P2 session 1",
    });
  });

  it("lists legacy Windows sessions whose paths use the verbatim prefix", async () => {
    scopedListingUnavailable = true;
    render(<NodeWorkspace node={node} />);
    fireEvent.click(await screen.findByText("Web app"));
    expect(await screen.findByText("Fix the login bug")).toBeTruthy();
    expect(screen.queryByText("Tune the importer")).toBeNull();
  });

  it("picks up newly received workspaces without expanding a project", async () => {
    const original = (await codexHubApi.listRequirements(node.node_id))[0];
    const list = vi
      .spyOn(codexHubApi, "listRequirements")
      .mockResolvedValue([]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const view = render(<NodeWorkspace node={node} />);
      await screen.findByText("Web app");
      list.mockResolvedValue([
        {
          ...original,
          thread_id: "handoff-later",
          incoming_handoff: true,
          handoff: { cwd: "D:\\received" },
        },
      ]);
      await act(() => vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS));
      const received = screen.getByRole("button", {
        name: `${original.number} · ${original.title}`,
      });
      expect(received).toBeVisible();
      expect(calls.some(({ method }) => method === "thread/list")).toBe(false);
      list.mockRejectedValue(new Error("temporarily unavailable"));
      await act(() => vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS));
      expect(received).toBeVisible();
      list.mockResolvedValue([]);
      view.rerender(
        <NodeWorkspace node={{ ...node, node_id: "other-node" }} />,
      );
      await waitFor(() => expect(received).not.toBeInTheDocument());
    } finally {
      list.mockRestore();
      vi.useRealTimers();
    }
  });

  it("quietly picks up changes made in the Codex app", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<NodeWorkspace node={node} />);
      const project = await screen.findByText("Web app");
      await act(() => vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS));
      expect(calls.some((c) => c.method === "thread/list")).toBe(false);
      fireEvent.click(project);
      fireEvent.click(await screen.findByText("Fix the login bug"));
      expect(await screen.findByText("please fix")).toBeTruthy();
      const reads = () =>
        calls.filter((c) => c.method === "thread/read").length;
      // Nothing changed: the open session is not re-read.
      await act(() => vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS));
      expect(reads()).toBe(1);

      desktopChanged = true;
      await act(() => vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS));
      expect(await screen.findByText("Fixed in the app")).toBeTruthy();
      expect(reads()).toBe(2);
      // No spinner or reset: the earlier messages stay in place.
      expect(screen.getByText("please fix")).toBeTruthy();
      fireEvent.click(screen.getByText("codexHub.project.recent"));
      expect(await screen.findByText("Started in the app")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("explains that an old connector cannot list projects", async () => {
    oldConnector = true;
    render(<NodeWorkspace node={node} />);
    expect(
      await screen.findByText("codexHub.project.unavailable"),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("codexHub.project.recent"));
    expect(await screen.findByText("Tune the importer")).toBeTruthy();
  });

  it("sends images, steers the running turn, shows progress and previews files", async () => {
    render(<NodeWorkspace node={node} />);
    fireEvent.click(await screen.findByText("codexHub.project.recent"));
    fireEvent.click(await screen.findByText("Tune the importer"));
    // Model echoed by thread/resume is shown once the first message is sent.
    const file = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", {
      type: "image/png",
    });
    fireEvent.change(screen.getByTestId("codex-image-input"), {
      target: { files: [file] },
    });
    await waitFor(() =>
      expect(document.querySelectorAll("img").length).toBeGreaterThan(0),
    );
    fireEvent.change(
      screen.getByPlaceholderText("codexHub.thread.inputPlaceholder"),
      { target: { value: "match this design" } },
    );
    pressEnter();
    await waitFor(() =>
      expect(calls.some((c) => c.method === "turn/start")).toBe(true),
    );
    const start = calls.find((c) => c.method === "turn/start")!;
    const input = start.params.input as Array<Record<string, string>>;
    expect(input[0]).toEqual({ type: "text", text: "match this design" });
    expect(input[1].type).toBe("image");
    expect(input[1].url).toMatch(/^data:image\/png;base64,/);
    expect(start.params.model).toBeUndefined();
    await waitFor(() => expect(screen.getByText("GPT-5.5")).toBeTruthy());

    act(() => {
      emit({
        op: "event",
        method: "turn/plan/updated",
        params: {
          threadId: "t3",
          turnId: "turn9",
          explanation: null,
          plan: [
            { step: "Read the importer", status: "completed" },
            { step: "Write the fix", status: "inProgress" },
          ],
        },
        thread_id: "t3",
      });
      emit({
        op: "event",
        method: "turn/diff/updated",
        params: {
          threadId: "t3",
          turnId: "turn9",
          diff: [
            "diff --git a/src/a.py b/src/a.py",
            "--- a/src/a.py",
            "+++ b/src/a.py",
            "@@ -1 +1 @@",
            "-old",
            "+new",
          ].join("\n"),
        },
        thread_id: "t3",
      });
      emit({
        op: "event",
        method: "item/completed",
        params: {
          threadId: "t3",
          item: {
            id: "a9",
            type: "agentMessage",
            text: "Notes are in [notes](docs/notes.md).",
          },
        },
        thread_id: "t3",
      });
    });
    expect(await screen.findByText("Write the fix")).toBeTruthy();
    expect(screen.getByText("1/2")).toBeTruthy();
    expect(screen.getByText("codexHub.progress.changes")).toBeTruthy();

    // Steer: a message while the turn runs joins that turn.
    fireEvent.change(
      screen.getByPlaceholderText("codexHub.composer.steerPlaceholder"),
      { target: { value: "also add tests" } },
    );
    fireEvent.keyDown(
      screen.getByPlaceholderText("codexHub.composer.steerPlaceholder"),
      { key: "Enter", code: "Enter", keyCode: 13 },
    );
    await waitFor(() =>
      expect(calls.at(-1)).toEqual({
        method: "turn/steer",
        params: {
          threadId: "t3",
          input: [{ type: "text", text: "also add tests" }],
          expectedTurnId: "turn9",
        },
      }),
    );

    const notesLink = { name: "notes" };
    await screen.findByRole("link", notesLink, { timeout: 15_000 });
    const readNotes = {
      method: "fs/readFile",
      params: { path: "/home/me/etl/docs/notes.md", octopThreadId: "t3" },
    };
    const fileReads = () =>
      calls.filter(({ method }) => method === "fs/readFile");
    await act(async () => {
      // Markdown can replace the link between the async query and the click.
      const notes = screen.getByRole("link", notesLink);
      fireEvent.click(
        within(notes.parentElement!).getByRole("button", {
          name: "common.download",
        }),
      );
    });
    expect(fileReads()).toEqual([readNotes]);
    expect(saveDownload).toHaveBeenCalledOnce();
    expect(saveDownload.mock.calls[0][1]).toBe("notes.md");

    fireEvent.click(screen.getByRole("link", notesLink));
    expect(
      await screen.findByText("hello notes", {}, { timeout: 15_000 }),
    ).toBeVisible();
    expect(fileReads()).toEqual([readNotes, readNotes]);
  });

  const openImporter = async () => {
    render(<NodeWorkspace node={node} />);
    fireEvent.click(await screen.findByText("codexHub.project.recent"));
    fireEvent.click(await screen.findByText("Tune the importer"));
    await screen.findByText("please fix");
  };

  const openSessionTasks = () => {
    const name = "codexHub.collaboration.progress.title";
    const panel = within(screen.getByRole("complementary", { name }));
    fireEvent.click(panel.getByRole("radio", { name }));
    return panel;
  };

  const typeInBox = (value: string) => {
    const box = screen.getByPlaceholderText(
      /(?:thread|collaboration)\.inputPlaceholder$|experts\.placeholder$/,
    ) as HTMLTextAreaElement;
    fireEvent.change(box, {
      target: { value, selectionStart: value.length },
    });
    return box;
  };

  const key = (el: HTMLElement, k: string) =>
    fireEvent.keyDown(el, { key: k, code: k });

  it("resumes the original thread again after a mirror turn completes", async () => {
    await openImporter();
    key(typeInBox("first"), "Enter");
    await screen.findByPlaceholderText("codexHub.composer.steerPlaceholder");
    act(() =>
      emit({
        op: "event",
        method: "turn/completed",
        thread_id: "t3",
        params: { threadId: "t3", turn: { id: "turn9", status: "completed" } },
      }),
    );
    key(typeInBox("second"), "Enter");
    await waitFor(() =>
      expect(
        calls
          .filter((c) => ["turn/start", "thread/resume"].includes(c.method))
          .map((c) => [c.method, c.params.threadId]),
      ).toEqual([
        ["thread/resume", "t3"],
        ["turn/start", "t3"],
        ["thread/resume", "t3"],
        ["turn/start", "t3"],
      ]),
    );
  });

  it("runs slash commands like the Codex client", async () => {
    await openImporter();
    const box = typeInBox("/re");
    expect(await screen.findByText("/review")).toBeTruthy();
    expect(screen.queryByText("/new")).toBeNull();
    key(box, "Enter");
    await waitFor(() => expect(box.value).toBe("/review "));

    typeInBox("/review check the auth flow");
    key(box, "Enter");
    await waitFor(() =>
      expect(calls.find((c) => c.method === "review/start")?.params).toEqual({
        threadId: "t3",
        target: { type: "custom", instructions: "check the auth flow" },
      }),
    );
    expect(calls.some((c) => c.method === "turn/start")).toBe(false);
  });

  it("completes @ file mentions from the session directory", async () => {
    await openImporter();
    const box = typeInBox("look at @app");
    expect(await screen.findByText("src/app.ts")).toBeTruthy();
    expect(calls.find((c) => c.method === "fuzzyFileSearch")?.params).toEqual({
      query: "app",
      roots: ["/home/me/etl"],
      cancellationToken: null,
    });
    key(box, "Enter");
    await waitFor(() => expect(box.value).toBe("look at src/app.ts "));
    expect(calls.some((c) => c.method === "turn/start")).toBe(false);
  });

  it.each(["agent", "codex"])(
    "keeps a single %s reply in a card without opening collaboration",
    async (kind) => {
      im.enabled = true;
      im.startDiscussion.mockClear();
      im.contacts.mockResolvedValue([]);
      im.findDiscussion.mockResolvedValue(null);
      const recipient = "Build reviewer";
      const id = kind === "agent" ? "reviewer" : "octop_codex_reviewer";
      im.bots.mockResolvedValue({
        agents:
          kind === "agent"
            ? [
                {
                  agent_id: id,
                  name: recipient,
                  im_user_id: "octop_agent_reviewer",
                },
              ]
            : [],
        codex:
          kind === "codex"
            ? [
                {
                  node_id: "reviewer",
                  name: recipient,
                  im_user_id: id,
                  online: true,
                },
              ]
            : [],
      });
      const status = kind === "agent" ? "failed" : "completed";
      const answer =
        kind === "agent"
          ? "This expert is unavailable."
          : "Reviewed the build.";
      im.askExperts.mockImplementation(async (_node, _thread, body) => {
        im.expertTurns.mockResolvedValue([
          {
            question_id: body.question_id,
            anchor: body.anchor,
            question: body.question,
            name: recipient,
            agent_id: id,
            position: 0,
            turn_index: 0,
            status,
            answer,
          },
        ]);
        return { accepted: true };
      });
      try {
        await openImporter();
        const box = typeInBox("Check this @reviewer");
        fireEvent.mouseDown(
          await screen.findByRole("option", { name: /Build reviewer/ }),
        );
        key(box, "Enter");
        const card = await screen.findByRole("button", {
          name: new RegExp(`Build reviewer.*progress\\.${status}`),
          expanded: true,
        });
        expect(
          await within(card.closest("article")!).findByText(answer),
        ).toBeVisible();
        expect(im.askExperts).toHaveBeenCalledWith(
          "n1",
          "t3",
          expect.objectContaining({ agent_ids: [id] }),
        );
        expect(im.startDiscussion).not.toHaveBeenCalled();
        expect(discussionDock.get()).toBeNull();
      } finally {
        im.enabled = false;
      }
    },
    60_000,
  );

  it.each([0, 2, 3])(
    "keeps multiple replies inline with %i Codex recipients and quotes into the native draft",
    async (machineCount) => {
      im.enabled = true;
      im.startDiscussion.mockClear();
      im.contacts.mockResolvedValue([]);
      const names = ["Alpha", "Beta", "Gamma"];
      const expertCount = names.length - machineCount;
      const betaReply =
        "## Beta reply\n\n- **Next step**: [review](https://example.com)";
      const recipientIds = names.map((name, i) =>
        i < expertCount ? name : "octop_codex_" + name,
      );
      im.bots.mockResolvedValue({
        agents: names.slice(0, expertCount).map((name) => ({
          agent_id: name,
          name,
          im_user_id: name,
        })),
        codex: names.slice(expertCount).map((name) => ({
          node_id: name,
          name,
          im_user_id: "octop_codex_" + name,
          online: true,
        })),
      });
      im.collaborationTasks.mockResolvedValue({
        total: 0,
        completed: 0,
        tasks: [],
      });
      im.findDiscussion.mockResolvedValue(null);
      im.askExperts.mockImplementation(async (_node, _thread, body) => {
        if (!body.turn_index)
          im.expertTurns.mockResolvedValue(
            names.map((name, position) => ({
              question_id: body.question_id,
              question: body.question,
              name,
              position,
              agent_id: body.agent_ids[position],
              anchor: body.anchor,
              status: position === 0 ? "running" : "completed",
              answer:
                position === 0
                  ? ""
                  : name === "Beta"
                  ? betaReply
                  : name + " reply",
              turn_index: 0,
            })),
          );
        return { accepted: true };
      });
      try {
        await openImporter();
        for (const name of names) {
          typeInBox("review @" + name);
          fireEvent.mouseDown(
            await screen.findByRole("option", { name: new RegExp(name) }),
          );
        }
        key(
          screen.getByPlaceholderText("codexHub.experts.placeholder"),
          "Enter",
        );
        const beta = await screen.findByRole("button", {
          name: /Beta.*completed/,
          expanded: false,
        });
        expect(beta).toHaveTextContent("Beta reply Next step: review");
        expect(beta).not.toHaveTextContent(/##|\*\*|https:\/\//);
        expect(within(beta).queryByRole("heading")).not.toBeInTheDocument();
        expect(within(beta).queryByRole("link")).not.toBeInTheDocument();
        expect(im.askExperts).toHaveBeenCalledWith(
          "n1",
          "t3",
          expect.objectContaining({ agent_ids: recipientIds }),
        );
        const headers = screen.getAllByRole("button", {
          name: /^(?:▸ )?(?:Alpha|Beta|Gamma).*progress/,
          expanded: false,
        });
        expect(headers.map((h) => h.textContent)).toEqual(
          names.map((name) => expect.stringContaining(name)),
        );
        expect(
          headers.every((h) => h.getAttribute("aria-expanded") === "false"),
        ).toBe(true);
        expect(im.startDiscussion).not.toHaveBeenCalled();
        expect(calls.some((c) => c.method === "turn/start")).toBe(false);
        const input = typeInBox("my draft");
        const panel = openSessionTasks();
        expect(panel.queryByText("Beta reply")).toBeNull();
        fireEvent.click(panel.getByRole("button", { name: /@Beta.*review/ }));
        await waitFor(() =>
          expect(beta).toHaveAttribute("aria-expanded", "true"),
        );
        expect(
          await within(beta.closest("article")!).findByRole("heading", {
            name: "Beta reply",
          }),
        ).toBeVisible();
        await waitFor(() =>
          expect(beta.closest("article")).toContainElement(
            document.activeElement as HTMLElement,
          ),
        );
        expect(screen.getByText("codexHub.experts.nativeTarget")).toBeVisible();
        fireEvent.click(
          screen.getByRole("button", { name: "codexHub.experts.follow" }),
        );
        fireEvent.change(screen.getByLabelText("codexHub.experts.follow"), {
          target: { value: "why?" },
        });
        fireEvent.click(
          within(beta.closest("article")!).getByRole("button", {
            name: "codexHub.composer.send",
          }),
        );
        await waitFor(() =>
          expect(im.askExperts).toHaveBeenLastCalledWith(
            "n1",
            "t3",
            expect.objectContaining({
              agent_ids: [recipientIds[1]],
              question: "why?",
              turn_index: 1,
            }),
          ),
        );
        fireEvent.click(
          screen.getByRole("button", { name: "codexHub.experts.quote" }),
        );
        expect(input.value).toBe("my draft\n\n@Beta\n" + betaReply);
        expect(calls.some((c) => c.method === "turn/start")).toBe(false);
        key(input, "Enter");
        await waitFor(() =>
          expect(calls.some((c) => c.method === "turn/start")).toBe(true),
        );
      } finally {
        im.enabled = false;
      }
    },
    60_000,
  );

  it(
    "opens a quoted task under its original Codex answer even from summary history",
    { timeout: 60000 },
    async () => {
      im.enabled = true;
      paginatedRead = true;
      im.findDiscussion.mockResolvedValue({
        discussion_id: "d1",
        node_id: "n1",
        thread_id: "t3",
        group_id: "g1",
        kind: "codex_collaboration",
      });
      const task = {
        task_id: "q1",
        source_answer_id: "a1",
        instruction: "check passage",
        status: "completed",
        recipient: "QA",
        result: "specific reply",
        steps_done: 0,
        steps_total: 0,
      };
      im.collaborationTasks.mockResolvedValue({
        total: 1,
        completed: 1,
        tasks: [task],
      });
      im.answerReplies.mockResolvedValue([
        { ...task, answer_id: "a1", quote: "detail" },
      ]);
      try {
        render(<NodeWorkspace node={node} />);
        fireEvent.click(await screen.findByText("codexHub.project.recent"));
        fireEvent.click(await screen.findByText("Tune the importer"));
        await screen.findByText("first page");
        fireEvent.click(
          await openSessionTasks().findByRole("button", {
            name: /@QA.*check passage/,
          }),
        );
        const reply = await screen.findByText("specific reply");
        await waitFor(() =>
          expect(reply.closest('[tabindex="-1"]')).toHaveFocus(),
        );
        expect(screen.getByText("execution detail")).toBeVisible();
        expect(discussionDock.get()).toBeNull();
      } finally {
        im.enabled = false;
        act(() => discussionDock.close());
      }
    },
  );

  it("continues @ in the main pane", { timeout: 60_000 }, async () => {
    im.enabled = true;
    im.contacts.mockResolvedValue([
      { user_id: 7, im_user_id: "octop_7", display_name: "Xiaolin" },
      ...Array.from({ length: 12 }, (_, i) => ({
        user_id: 20 + i,
        im_user_id: `octop_${20 + i}`,
        display_name: `Colleague ${i}`,
      })),
    ]);
    im.bots.mockResolvedValue({
      agents: [
        {
          agent_id: "a2",
          name: "Review agent",
          im_user_id: "octop_agent_a2",
        },
        ...Array.from({ length: 12 }, (_, i) => ({
          agent_id: `expert${i}`,
          im_user_id: `octop_agent_expert${i}`,
          name: `Visible specialist ${i}`,
        })),
        {
          agent_id: "t2",
          name: "QA squad",
          kind: "team",
          im_user_id: "octop_agent_t2",
        },
      ],
      codex: [
        ...Array.from({ length: 4 }, (_, i) => ({
          node_id: `pool-${i}`,
          name: `Pool machine ${i}`,
          im_user_id: `octop_codex_pool-${i}`,
          online: true,
        })),
        {
          node_id: "n2",
          name: "Build server",
          online: true,
          im_user_id: "octop_codex_n2",
          responsible_name: "Remote owner",
        },
        {
          node_id: "offline-node",
          name: "Offline machine",
          online: false,
          im_user_id: "octop_codex_offline-node",
        },
      ],
    });
    const discussion = {
      discussion_id: "d1",
      group_id: "g1",
      kind: "codex_collaboration",
    };
    im.findDiscussion.mockImplementation(async (kind) =>
      kind === "codex_collaboration" ? discussion : null,
    );
    im.collaborationTasks.mockResolvedValue({
      total: 0,
      completed: 0,
      tasks: [],
    });
    im.createTextAtMessage.mockResolvedValue({ data: { clientMsgID: "m1" } });
    im.sendMessage.mockResolvedValue({ data: { clientMsgID: "m1" } });
    im.dispatchCollaboration.mockResolvedValue({ accepted: true });
    im.startDiscussion.mockResolvedValue(discussion);
    im.askExperts.mockReset().mockResolvedValue({ accepted: true });
    try {
      await openImporter();
      expect(
        screen.queryByRole("button", { name: "messages.discuss" }),
      ).not.toBeInTheDocument();
      const collaboration = screen.getByRole("button", {
        name: "codexHub.collaboration.title",
      });
      expect(collaboration).toHaveAttribute("aria-pressed", "false");
      const progress = screen.getByRole("complementary", {
        name: "codexHub.collaboration.progress.title",
      });
      expect(
        await openSessionTasks().findByText(
          "codexHub.collaboration.progress.empty",
        ),
      ).toBeVisible();
      typeInBox("check the tests @");
      expect(
        await screen.findByRole("option", { name: /Review agent/ }),
      ).toBeVisible();
      expect(im.bots).toHaveBeenCalledWith(true);
      expect(screen.getByText("Visible specialist 11")).toBeVisible();
      expect(
        await screen.findByRole("option", {
          name: /Build server.*chat\.botOwner:Remote owner/,
        }),
      ).toBeVisible();
      expect(
        screen.queryByRole("option", { name: /Offline machine/ }),
      ).toBeNull();
      expect(
        await screen.findByRole("option", {
          name: /QA squad.*messages.pickTeams/,
        }),
      ).toBeVisible();
      fireEvent.mouseDown(
        await screen.findByRole("option", { name: /Xiaolin/ }),
      );
      typeInBox("check the tests @11");
      fireEvent.mouseDown(
        await screen.findByRole("option", { name: /Visible specialist 11/ }),
      );
      typeInBox("check the tests @teams");
      fireEvent.mouseDown(
        await screen.findByRole("option", { name: /QA squad/ }),
      );
      const box = typeInBox("check the tests @build");
      fireEvent.mouseDown(
        await screen.findByRole("option", { name: /Build server/ }),
      );
      expect(im.startDiscussion).not.toHaveBeenCalled();
      const summary = screen.getByRole("checkbox", {
        name: "codexHub.collaboration.summarizeContext",
      });
      expect(summary).not.toBeChecked();
      fireEvent.click(summary);
      key(box, "Enter");
      await waitFor(() =>
        expect(im.dispatchCollaboration).toHaveBeenCalledWith(
          "d1",
          expect.objectContaining({
            user_ids: [7],
            bot_user_ids: ["octop_agent_t2"],
            include_source_context: true,
            summarize_source_context: true,
          }),
        ),
      );
      expect(im.askExperts).toHaveBeenCalledWith(
        "n1",
        "t3",
        expect.objectContaining({
          agent_ids: ["expert11", "octop_codex_n2"],
          summarize: true,
        }),
      );
      expect(discussionDock.get()).toBeNull();
      expect(collaboration).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(collaboration);
      const dock = await screen.findByRole("region", {
        name: "codexHub.collaboration.title",
      });
      expect(await within(dock).findByText("Import review")).toBeVisible();
      act(
        () =>
          im.receive?.([
            {
              clientMsgID: "reply",
              groupID: "g1",
              sessionType: 3,
              contentType: 101,
              sendID: "octop_agent_expert11",
              senderNickname: "Review agent",
              sendTime: 1,
              textElem: { content: "The importer checks passed" },
            } as MessageItem,
          ]),
      );
      expect(
        await within(dock).findByText("The importer checks passed"),
      ).toBeVisible();
      expect(progress).toBeVisible();
      expect(progress).not.toContainElement(dock);
      expect(screen.getByText("please fix")).toBeVisible();
      expect(collaboration).toHaveAttribute("aria-pressed", "true");
      expect(im.startDiscussion).toHaveBeenCalledWith({
        kind: "codex_collaboration",
        thread_id: "t3",
        node_id: "n1",
        member_user_ids: [7],
        node_ids: [],
        agent_ids: ["t2"],
      });
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      const follow = typeInBox("Any updates?");
      key(follow, "Enter");
      await waitFor(() =>
        expect(im.createTextMessage).toHaveBeenCalledWith("Any updates?"),
      );
      await waitFor(() => expect(follow.value).toBe(""));
      typeInBox("group draft");
      fireEvent.click(screen.getByText("codexHub.collaboration.source"));
      expect(dock).not.toBeInTheDocument();
      expect(screen.queryByText("The importer checks passed")).toBeNull();
      expect(screen.getByText("please fix")).toBeVisible();
      expect(progress).toBeVisible();
      const source = typeInBox("private draft");
      fireEvent.click(collaboration);
      expect(collaboration).toHaveAttribute("aria-pressed", "true");
      expect(source.value).toBe("group draft");
      expect(im.startDiscussion).toHaveBeenCalledTimes(1);
      expect(calls.some((c) => c.method === "turn/start")).toBe(false);
      im.startDiscussion.mockResolvedValue({
        discussion_id: "d1",
        group_id: "g1",
        kind: "codex_collaboration",
        continuing_agent_ids: ["expert11"],
      });
      await within(
        screen.getByRole("region", { name: "codexHub.collaboration.title" }),
      ).findByText("Import review");
      const historyReads = im.getAdvancedHistoryMessageList.mock.calls.length;
      const followup = typeInBox("follow up @11");
      fireEvent.mouseDown(
        await screen.findByRole("option", { name: /Visible specialist 11/ }),
      );
      key(followup, "Enter");
      await waitFor(() =>
        expect(im.dispatchCollaboration).toHaveBeenLastCalledWith(
          "d1",
          expect.objectContaining({
            bot_user_ids: ["octop_agent_expert11"],
            context: [],
          }),
        ),
      );
      expect(im.getAdvancedHistoryMessageList).toHaveBeenCalledTimes(
        historyReads,
      );
      await waitFor(() => expect(source.value).toBe(""));
      fireEvent.click(collaboration);
      expect(source.value).toBe("private draft");
      key(source, "Enter");
      await waitFor(() =>
        expect(
          calls.find((c) => c.method === "turn/start")?.params.threadId,
        ).toBe("t3"),
      );
    } finally {
      im.enabled = false;
      act(() => discussionDock.close());
    }
  });

  it("answers Codex questions and shows tool results and context left", async () => {
    await openImporter();
    act(() => {
      emit({
        op: "request",
        request_id: "q1",
        method: "item/tool/requestUserInput",
        params: {
          threadId: "t3",
          questions: [
            {
              id: "env",
              header: "Target",
              question: "Which environment?",
              isOther: false,
              isSecret: false,
              options: [
                { label: "staging", description: "" },
                { label: "prod", description: "" },
              ],
            },
          ],
        },
        thread_id: "t3",
        created_at: 0,
      });
      emit({
        op: "event",
        method: "item/completed",
        params: {
          threadId: "t3",
          item: {
            id: "m1",
            type: "mcpToolCall",
            server: "crm",
            tool: "lookup",
            status: "completed",
            arguments: { id: 7 },
            result: { content: [{ type: "text", text: "customer found" }] },
          },
        },
        thread_id: "t3",
      });
      emit({
        op: "event",
        method: "thread/tokenUsage/updated",
        params: {
          threadId: "t3",
          turnId: "x",
          tokenUsage: {
            total: { totalTokens: 50000 },
            last: { totalTokens: 62000 },
            modelContextWindow: 112000,
          },
        },
        thread_id: "t3",
      });
    });
    expect(await screen.findByText("Which environment?")).toBeTruthy();
    fireEvent.click(screen.getByText("staging"));
    fireEvent.click(button("codexHub.request.submit")!);
    await waitFor(() =>
      expect(responds).toEqual([
        {
          id: "q1",
          answer: { result: { answers: { env: { answers: ["staging"] } } } },
        },
      ]),
    );

    expandProcessSummary();
    fireEvent.click(screen.getByText(/crm\.\s*lookup/));
    expect(await screen.findByText("customer found")).toBeTruthy();
    expect(screen.getByTestId("codex-usage").textContent).toBe(
      "codexHub.composer.contextLeft",
    );
  });

  it("forks from a message and goes back to edit it", async () => {
    await openImporter();
    fireEvent.click(screen.getByLabelText("codexHub.message.fork"));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "thread/fork")?.params).toEqual({
        threadId: "t3",
        lastTurnId: "turn1",
      }),
    );

    // The fork (t2) is open now; go back to its first message.
    fireEvent.click(await screen.findByLabelText("codexHub.message.edit"));
    fireEvent.click(await screen.findByText("codexHub.message.editOk"));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "thread/revert")?.params).toEqual({
        threadId: "t2",
        beforeTurnId: "turn1",
      }),
    );
    await waitFor(() =>
      expect(
        (
          screen.getByPlaceholderText(
            "codexHub.thread.inputPlaceholder",
          ) as HTMLTextAreaElement
        ).value,
      ).toBe("please fix"),
    );
  });

  it("labels workspaces by their last path segment", () => {
    expect(workspaceLabel("D:\\code\\web")).toBe("web");
    expect(workspaceLabel("/home/me/etl/")).toBe("etl");
  });
});
