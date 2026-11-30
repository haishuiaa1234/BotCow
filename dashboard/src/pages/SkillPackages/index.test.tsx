import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";

import { authApi } from "../../api/modules/auth";
import { skillPackagesApi } from "../../api/modules/skillPackages";
import type { SkillPackageDetail } from "../../api/types/skillPackage";
import { message } from "@/utils/antdMessage";
import SkillPackagesPage from "./index";

vi.mock("../../api/modules/auth", () => ({ authApi: { me: vi.fn() } }));
vi.mock("../../api/modules/skillPackages", () => ({
  skillPackagesApi: { list: vi.fn(), get: vi.fn() },
}));
vi.mock("@/utils/antdMessage", () => ({ message: { error: vi.fn() } }));
vi.mock("../../context/AgentContext", () => ({ useAgent: () => ({}) }));
vi.mock("../Agent/Skills/components/SkillDrawer", () => ({
  SkillDrawer: () => null,
}));
vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  const t = (key: string) => key;
  const i18n = { language: "zh" };
  return { ...actual, useTranslation: () => ({ t, i18n }) };
});

const skillPackage: SkillPackageDetail = {
  id: "writing",
  name: "Writing",
  description: "Writing package",
  created_by: "system",
  skill_count: 0,
  created_at: "2026-11-18T00:00:00Z",
  updated_at: "2026-11-18T00:00:00Z",
  skills: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(authApi.me).mockRejectedValue(new Error("No user"));
});

it("shows the setup guide when there are no skill packages", async () => {
  vi.mocked(skillPackagesApi.list).mockResolvedValue([]);

  render(
    <MemoryRouter>
      <SkillPackagesPage />
    </MemoryRouter>,
  );

  expect(
    await screen.findByText("skillPackages.emptyGuideTitle"),
  ).toBeVisible();
  expect(skillPackagesApi.get).not.toHaveBeenCalled();
});

it("waits for the user to retry after the first package fails to load", async () => {
  vi.mocked(skillPackagesApi.list).mockResolvedValue([skillPackage]);
  vi.mocked(skillPackagesApi.get)
    .mockRejectedValueOnce(new Error("Unable to load package detail"))
    .mockResolvedValue(skillPackage);

  await act(async () => {
    render(
      <MemoryRouter>
        <SkillPackagesPage />
      </MemoryRouter>,
    );
  });

  expect(skillPackagesApi.get).toHaveBeenCalledExactlyOnceWith(skillPackage.id);
  expect(message.error).toHaveBeenCalledExactlyOnceWith(
    "Unable to load package detail",
  );

  await userEvent.click(screen.getByText(skillPackage.name));

  expect(
    await screen.findByText("skillPackages.emptySkillsTitle"),
  ).toBeVisible();
  expect(skillPackagesApi.get).toHaveBeenCalledTimes(2);
});

it("opens the package creation drawer from the chat publish entry", async () => {
  vi.mocked(skillPackagesApi.list).mockResolvedValue([]);
  render(
    <MemoryRouter initialEntries={["/skill-packages?publish=1"]}>
      <SkillPackagesPage />
    </MemoryRouter>,
  );
  expect(
    await screen.findByText("skillPackages.createPackageHint"),
  ).toBeInTheDocument();
});
