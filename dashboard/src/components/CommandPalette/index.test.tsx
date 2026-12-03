import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import CommandPalette, { openCommandPalette } from "./index";
import type { OctopUser } from "../../api/modules/auth";

const mockNavigate = vi.fn();
const mockToggle = vi.fn();
const mockSetDensity = vi.fn();
let mockUser: OctopUser | null = null;

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => mockUser,
}));

vi.mock("../../hooks/useServerCapabilities", () => ({
  useServerCapabilities: () => ({ mobileEnabled: false }),
}));

vi.mock("../../context/AgentContext", () => ({
  useAgent: () => ({
    agents: [
      { agent_id: "bio-expert", name: "Bio Expert" },
      { agent_id: "lims-helper", name: "LIMS Helper" },
    ],
  }),
}));

vi.mock("../../context/ThemeContext", () => ({
  useTheme: () => ({
    isDark: false,
    toggle: mockToggle,
    density: "comfortable",
    setDensity: mockSetDensity,
  }),
}));

vi.mock("../../pages/Websites/useWebsites", () => ({
  useWebsites: () => [
    {
      website_id: "site-lims",
      name: "LIMS Portal",
      url: "https://lims.example.com",
      open_mode: "embed",
      auth_mode: "none",
      visibility: "all",
      enabled: true,
      sort_order: 1,
    },
  ],
}));

describe("CommandPalette", () => {
  beforeEach(() => {
    mockNavigate.mockReset();
    mockToggle.mockReset();
    mockSetDensity.mockReset();
    mockUser = {
      id: 1,
      username: "admin",
      role: "admin",
      permissions: ["*"],
    } as OctopUser;
  });

  it("opens on Ctrl+K, filters pages/websites/agents, and navigates on Enter", () => {
    render(
      <MemoryRouter>
        <CommandPalette />
      </MemoryRouter>,
    );

    expect(
      screen.queryByPlaceholderText("commandPalette.placeholder"),
    ).toBeNull();

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = screen.getByPlaceholderText("commandPalette.placeholder");
    expect(input).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "LIMS Portal" } });
    expect(screen.getByText("LIMS Portal")).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(mockNavigate).toHaveBeenCalledWith("/websites/site-lims");
  });

  it("respects user permissions and hides admin pages for non-admin users", () => {
    mockUser = {
      id: 2,
      username: "alice",
      role: "user",
      permissions: ["experts"],
    } as OctopUser;

    render(
      <MemoryRouter>
        <CommandPalette />
      </MemoryRouter>,
    );

    fireEvent(window, new Event("octop:open-command-palette"));
    expect(screen.getByText("nav.experts")).toBeInTheDocument();
    expect(screen.queryByText("nav.adminUsers")).toBeNull();
    expect(screen.queryByText("websites.manage")).toBeNull();
  });

  it("executes quick actions like toggling density", () => {
    render(
      <MemoryRouter>
        <CommandPalette />
      </MemoryRouter>,
    );

    act(() => {
      openCommandPalette();
    });
    const input = screen.getByPlaceholderText("commandPalette.placeholder");
    fireEvent.change(input, { target: { value: "compact" } });
    fireEvent.click(screen.getByText("commandPalette.actionToggleDensity"));
    expect(mockSetDensity).toHaveBeenCalledWith("compact");
  });
});
