import { describe, expect, it } from "vitest";
import {
  SIDEBAR_GROUPED_NAV_KEYS,
  SIDEBAR_NAV_KEYS,
  buildNavSections,
  isGroupedNavKey,
} from "./sidebarNav";
import type { OctopUser } from "../api/modules/auth";

const adminUser = {
  id: 1,
  username: "admin",
  role: "admin",
  permissions: ["*"],
} as OctopUser;

describe("sidebarNav", () => {
  it("replaces the standalone feedback menu with one evaluation center", () => {
    const items = buildNavSections(adminUser).flatMap(
      (section) => section.items,
    );
    expect(items.filter((item) => item.path === "/benchmarks")).toEqual([
      expect.objectContaining({
        key: "admin-feedback",
        labelKey: "benchmark.centerTitle",
      }),
    ]);
    expect(items.some((item) => item.path === "/admin/feedback")).toBe(false);
    const owner = { ...adminUser, role: "user", permissions: ["experts"] };
    expect(
      buildNavSections(owner)
        .flatMap((section) => section.items)
        .some((item) => item.path === "/benchmarks"),
    ).toBe(false);
  });
  it("preserves main_gys navigation without the removed launcher", () => {
    const items = buildNavSections(adminUser)[0].items;
    expect(items.map((item) => item.key)).toEqual([
      "chat",
      "experts",
      "tasks",
      "token-usage",
    ]);
    expect(items.some((item) => item.key === "open-chatgpt")).toBe(false);
    expect(items.some((item) => item.key === "codex-hub")).toBe(false);
  });

  it("preserves upstream permission gates", () => {
    const user = { ...adminUser, role: "user", permissions: [] };
    expect(buildNavSections(user)[0].items.map((item) => item.key)).toEqual([
      "chat",
    ]);
    expect(
      buildNavSections({ ...user, permissions: ["tasks"] })[0].items.map(
        (item) => item.key,
      ),
    ).toEqual(["chat", "tasks"]);
  });

  it("marks catalog keys as grouped", () => {
    for (const key of SIDEBAR_GROUPED_NAV_KEYS) {
      expect(isGroupedNavKey(key)).toBe(true);
    }
    expect(isGroupedNavKey("chat")).toBe(false);
    expect(isGroupedNavKey("experts")).toBe(false);
  });

  it("places grouped keys only under sections with groupKey", () => {
    const sections = buildNavSections(adminUser, { mobileEnabled: true });
    const flatKeys = new Set(
      sections
        .filter((s) => !s.groupKey)
        .flatMap((s) => s.items.map((i) => i.key)),
    );
    const groupedKeys = new Set(
      sections
        .filter((s) => s.groupKey)
        .flatMap((s) => s.items.map((i) => i.key)),
    );
    for (const key of groupedKeys) {
      expect(isGroupedNavKey(key)).toBe(true);
      expect(flatKeys.has(key)).toBe(false);
    }
    for (const key of flatKeys) {
      expect(isGroupedNavKey(key)).toBe(false);
    }
  });

  it("covers every catalog key from the admin nav", () => {
    const keys = buildNavSections(adminUser, { mobileEnabled: true }).flatMap(
      (section) => section.items.map((item) => item.key),
    );
    expect(new Set(keys)).toEqual(new Set(SIDEBAR_NAV_KEYS));
    const grouped = buildNavSections(adminUser, { mobileEnabled: true }).filter(
      (section) => section.id,
    );
    expect(grouped.map((section) => section.id)).toEqual([
      "settings",
      "control",
      "admin",
    ]);
    expect(grouped[0].items.map((item) => item.key)).toEqual([
      "personalization",
      "knowledge-bases",
      "skill-packages",
      "connectors",
      "channels",
      "bridge",
    ]);
    expect(grouped[1].items.map((item) => item.key)).toEqual([
      "workbench",
      "tool-center",
      "mcp-toolbox",
      "tool-executors",
      "remote-desktop",
      "acp",
    ]);
    expect(grouped[2].items.map((item) => item.key)).toEqual([
      "admin-users",
      "models",
      "admin-feedback",
      "admin-security",
      "admin-storage",
      "admin-plugins",
      "admin-websites",
      "admin-advanced",
    ]);
  });
});
