import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "antd";
import WebsiteManagement from "./WebsiteManagement";
import { websiteApi } from "../../api/modules/websites";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../api/modules/websites", () => ({
  WEBSITES_CHANGED: "octop:websites-changed",
  websiteApi: {
    manage: vi.fn(),
    users: vi.fn(),
    save: vi.fn(),
    remove: vi.fn(),
    rotateSsoSecret: vi.fn(),
  },
}));

const site = {
  website_id: "app-one",
  name: "Demo App",
  url: "http://localhost:5187/",
  enabled: true,
  visibility: "all" as const,
  user_ids: [],
  sort_order: 0,
  open_mode: "embed" as const,
  auth_mode: "octop" as const,
  sso_callback_url: "http://localhost:5187/auth/octop/callback",
};

const getComputedStyle = window.getComputedStyle.bind(window);
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(window, "getComputedStyle").mockImplementation((element) =>
    getComputedStyle(element),
  );
  vi.mocked(websiteApi.manage).mockResolvedValue([site]);
  vi.mocked(websiteApi.users).mockResolvedValue([]);
});

describe("website SSO administration", () => {
  it("defers intranet HTTP admission to the server when editing a registered app", async () => {
    const httpSite = {
      ...site,
      url: "http://172.16.18.6:8089/",
      sso_callback_url: "http://172.16.18.6:8089/auth/octop/callback",
    };
    vi.mocked(websiteApi.manage).mockResolvedValue([httpSite]);
    vi.mocked(websiteApi.save).mockResolvedValue(httpSite);
    render(
      <App>
        <WebsiteManagement />
      </App>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "websites.edit" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "websites.save" }));
    await waitFor(() =>
      expect(websiteApi.save).toHaveBeenCalledWith(
        expect.objectContaining({
          sso_callback_url: httpSite.sso_callback_url,
        }),
        "app-one",
      ),
    );
  });

  it("edits and preserves the opt-in authentication mode and callback", async () => {
    vi.mocked(websiteApi.save).mockResolvedValue({
      ...site,
      name: "Updated App",
    });
    render(
      <App>
        <WebsiteManagement />
      </App>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "websites.edit" }),
    );
    expect(await screen.findByLabelText("websites.ssoCallback")).toHaveValue(
      site.sso_callback_url,
    );
    expect(websiteApi.users).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "websites.save" }));
    await waitFor(() =>
      expect(websiteApi.save).toHaveBeenCalledWith(
        expect.objectContaining({
          auth_mode: "octop",
          sso_callback_url: site.sso_callback_url,
        }),
        "app-one",
      ),
    );
    expect(await screen.findByText("Updated App")).toBeInTheDocument();
    expect(websiteApi.manage).toHaveBeenCalledTimes(1);
  });

  it("loads audience candidates when editing a site with selected users", async () => {
    vi.mocked(websiteApi.manage).mockResolvedValue([
      { ...site, visibility: "selected", user_ids: [1] },
    ]);
    render(
      <App>
        <WebsiteManagement />
      </App>,
    );
    const edit = await screen.findByRole("button", { name: "websites.edit" });
    expect(websiteApi.users).not.toHaveBeenCalled();
    fireEvent.click(edit);
    await waitFor(() => expect(websiteApi.users).toHaveBeenCalled());
  });

  it("requires confirmation and removes the generated secret after closing", async () => {
    vi.mocked(websiteApi.rotateSsoSecret).mockResolvedValue({
      client_secret: "a-new-secret",
    });
    render(
      <App>
        <WebsiteManagement />
      </App>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "websites.ssoSecret" }),
    );
    expect(websiteApi.rotateSsoSecret).not.toHaveBeenCalled();
    fireEvent.click(
      await screen.findByRole("button", { name: "websites.generate" }),
    );
    const secret = await screen.findByLabelText("websites.clientSecret");
    expect(secret).toHaveValue("a-new-secret");
    expect(websiteApi.rotateSsoSecret).toHaveBeenCalledWith("app-one");
    fireEvent.click(screen.getByRole("button", { name: "websites.close" }));
    await waitFor(() =>
      expect(screen.queryByDisplayValue("a-new-secret")).toBeNull(),
    );
  });
});
