import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LayoutModeProvider } from "../context/LayoutModeContext";
import { clearAuthToken } from "../api/request";
import { LAYOUT_MODE_KEY } from "./layoutModeStorage";
import Sidebar, { NAV_GROUPS_EXPANDED_STORAGE_KEY } from "./Sidebar";
import type { OctopUser } from "../api/modules/auth";

const adminUser = {
  id: 1,
  username: "admin",
  role: "admin",
  permissions: ["*"],
} as OctopUser;

vi.mock("../components/AvatarDropdown", () => ({
  default: () => null,
}));
vi.mock("./MinimalRecordsHost", () => ({ default: () => null }));
vi.mock("../routes/prefetch", () => ({ prefetchRoute: vi.fn() }));
vi.mock("../hooks/useUpdateStatus", () => ({
  useUpdateStatus: () => ({ hasUpdate: false }),
}));
vi.mock("../hooks/useServerCapabilities", () => ({
  useServerCapabilities: () => ({ mobileEnabled: false, loading: false }),
}));
vi.mock("../hooks/useCurrentUser", () => ({
  useCurrentUser: () => adminUser,
  useSetCurrentUser: () => vi.fn(),
}));
vi.mock("../hooks/useUserRole", () => ({
  useUserRole: () => "admin",
}));
vi.mock("../pages/Websites/useWebsites", () => ({
  useWebsites: () => [
    {
      website_id: "site-lims",
      name: "LIMS 系统",
      url: "https://lims.example.com",
      open_mode: "embed",
      auth_mode: "none",
      visibility: "all",
      enabled: true,
      sort_order: 1,
    },
  ],
}));
vi.mock("../api/modules/preferences", () => ({
  preferencesApi: {
    get: vi.fn().mockResolvedValue({ sidebar_nav: null }),
  },
}));

function renderSidebar(selectedKey = "chat", path = "/chat") {
  return render(
    <LayoutModeProvider>
      <MemoryRouter initialEntries={[path]}>
        <Sidebar
          selectedKey={selectedKey}
          collapsed={false}
          onToggle={() => undefined}
          isMobile={false}
        />
      </MemoryRouter>
    </LayoutModeProvider>,
  );
}

describe("sidebar default group expansion on login", () => {
  beforeEach(() => {
    localStorage.removeItem(LAYOUT_MODE_KEY);
    localStorage.removeItem(NAV_GROUPS_EXPANDED_STORAGE_KEY);
    localStorage.removeItem("octop:sidebar-nav-groups");
  });

  it("expands top core items and business websites by default while collapsing other groups", () => {
    renderSidebar("chat", "/chat");

    // Top core items are visible
    expect(
      screen.getByRole("button", { name: "nav.chat" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "nav.experts" }),
    ).toBeInTheDocument();

    // Business websites group is expanded by default
    const websitesHeader = screen.getByRole("button", {
      name: "websites.title",
    });
    expect(websitesHeader).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("button", { name: "LIMS 系统" }),
    ).toBeInTheDocument();

    // Other groups are collapsed by default
    expect(
      screen.getByRole("button", { name: "nav.settings" }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "nav.control" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.getByRole("button", { name: "nav.admin" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryByRole("button", { name: "nav.workbench" })).toBeNull();
    expect(screen.queryByRole("button", { name: "nav.adminUsers" })).toBeNull();
  });

  it("toggles groups on click, auto-expands active route's group, and resets on logout", async () => {
    const user = userEvent.setup();
    const { unmount } = renderSidebar("chat", "/chat");

    const controlHeader = screen.getByRole("button", { name: "nav.control" });
    expect(controlHeader).toHaveAttribute("aria-expanded", "false");

    await user.click(controlHeader);
    expect(controlHeader).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("button", { name: "nav.workbench" }),
    ).toBeInTheDocument();

    // Clearing auth token resets saved expansion state for next login
    clearAuthToken();
    expect(localStorage.getItem(NAV_GROUPS_EXPANDED_STORAGE_KEY)).toBeNull();
    unmount();

    // Direct navigation into a collapsed group expands that group automatically
    renderSidebar("admin-users", "/admin/users");
    expect(screen.getByRole("button", { name: "nav.admin" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(
      screen.getByRole("button", { name: "nav.settings" }),
    ).toHaveAttribute("aria-expanded", "false");
  });
});
