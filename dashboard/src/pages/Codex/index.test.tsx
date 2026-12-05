import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CodexNode } from "../../api/modules/codexHub";
import CodexHubPage from "./index";

const api = vi.hoisted(() => ({
  listTeams: vi.fn(),
  listNodes: vi.fn(),
  createEnrollment: vi.fn(),
}));
const t = (key: string, options?: { name?: string }) =>
  options?.name ? `${key}:${options.name}` : key;
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t }) }));
vi.mock("../../api/modules/codexHub", () => ({
  codexHubApi: api,
  detectCodexOs: () => "linux",
  supportsCodexEnrollment: () => true,
}));
vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 1, username: "alice" }),
}));
vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));
vi.mock("./ConnectGuide", () => ({
  default: () => null,
  EnrollmentGuide: () => <div>setup wizard</div>,
}));

const node: CodexNode = {
  node_id: "n1",
  team_id: "team",
  name: "First machine",
  shared: true,
  owner_user_id: 1,
  owner_username: "alice",
  responsible_name: "Bob Assignee",
  hostname: "build-01",
  platform: "linux",
  codex_version: "0.50",
  last_seen_at: null,
  access: "operate",
  created_at: 0,
  online: true,
  viewers: [],
};

function Location() {
  const location = useLocation();
  return (
    <div data-testid="location">{location.pathname + location.search}</div>
  );
}

describe("CodexHubPage machine status", () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, "", "/codex");
    api.listTeams.mockResolvedValue([
      { team_id: "team", name: "Team", owner_user_id: 1, my_role: "owner" },
      { team_id: "other", name: "Other", owner_user_id: 2, my_role: "member" },
    ]);
    api.listNodes.mockImplementation(async (team: string) =>
      team === "team"
        ? [node]
        : [
            {
              ...node,
              node_id: "n2",
              team_id: "other",
              name: "Second machine",
              responsible_name: null,
              online: false,
            },
          ],
    );
  });

  it("lists every machine across teams as cards with its status", async () => {
    localStorage.setItem("octop.codexHub.team", "team");
    render(
      <MemoryRouter>
        <CodexHubPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Second machine")).toBeInTheDocument();
    expect(screen.getByText("First machine")).toBeInTheDocument();
    expect(
      screen.getByText("codexHub.machineStatus.online"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("codexHub.machineStatus.offline"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("First machine").closest("[data-bot-card='n1']"),
    ).toHaveTextContent("chat.botOwner:Bob Assignee");
    expect(
      screen.getByText("Second machine").closest("[data-bot-card='n2']"),
    ).toHaveTextContent("chat.botOwner:chat.botOwnerUnset");
    expect(screen.getByText("codexHub.node.add")).toBeInTheDocument();
    // Conversations moved to the 对话 page.
    expect(screen.queryByText("codexHub.view.shared")).toBeNull();
  });

  it("navigates to chat to start a new conversation for a bot card", async () => {
    localStorage.setItem("octop.codexHub.team", "team");
    render(
      <MemoryRouter initialEntries={["/codex"]}>
        <Routes>
          <Route path="/codex" element={<CodexHubPage />} />
          <Route path="/chat" element={<Location />} />
        </Routes>
      </MemoryRouter>,
    );
    const firstCard = (await screen.findByText("First machine")).closest(
      "[data-bot-card='n1']",
    ) as HTMLElement;
    const chatBtn = firstCard.querySelector("button:last-child") as HTMLElement;
    expect(chatBtn).toHaveTextContent("codexHub.machineStatus.newChat");
    fireEvent.click(chatBtn);
    await waitFor(() =>
      expect(screen.getByTestId("location")).toHaveTextContent(
        "/chat?codex_node=n1&codex_new=1",
      ),
    );
  });

  it("opens the setup wizard for a private local-machine enrollment", async () => {
    localStorage.setItem("octop.codexHub.team", "team");
    api.createEnrollment.mockResolvedValue({
      enrollment_id: "setup",
      node_id: "new",
      code: "cxe_test",
      expires_at: 100,
    });
    render(
      <MemoryRouter>
        <CodexHubPage />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByText("codexHub.connect.quick"));
    expect(await screen.findByText("setup wizard")).toBeInTheDocument();
    expect(api.createEnrollment).toHaveBeenCalledWith("team", {
      name: "alice · Linux",
      shared: false,
    });
  });

  it("sends old conversation links to the 对话 page", async () => {
    window.history.replaceState(null, "", "/codex?team=team&node=n1&thread=t1");
    render(
      <MemoryRouter initialEntries={["/codex"]}>
        <Routes>
          <Route path="/codex" element={<CodexHubPage />} />
          <Route path="/chat" element={<Location />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("location")).toHaveTextContent(
        "/chat?codex_node=n1&codex_thread=t1",
      ),
    );
  });
});
