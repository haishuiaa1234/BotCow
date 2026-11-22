import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { agentSharingApi } from "../../api/modules/agentSharing";
import {
  listRegisteredMachines,
  registerMachine,
} from "../../api/modules/publishedTools";
import ExecutorsPage from "./ExecutorsPage";

vi.mock("../../api/modules/agentSharing", () => ({
  agentSharingApi: { options: vi.fn() },
}));
vi.mock("../../api/modules/publishedTools", () => ({
  listRegisteredMachines: vi.fn(),
  registerMachine: vi.fn(),
  removeMachine: vi.fn(),
}));
vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});

it("registers a computer for the selected colleague and refreshes the inventory", async () => {
  vi.mocked(listRegisteredMachines)
    .mockResolvedValueOnce([])
    .mockResolvedValue([
      {
        kind: "manual",
        target_id: "pc1",
        name: "Lab laptop",
        owner_username: "lee",
        owner_display_name: "Lee",
      },
    ]);
  vi.mocked(agentSharingApi.options).mockResolvedValue({
    users: [{ id: 7, username: "lee", display_name: "Lee" }],
    roles: [],
  });
  vi.mocked(registerMachine).mockResolvedValue(undefined);
  render(<ExecutorsPage />);
  await screen.findByText("toolCenter.noMachines");
  fireEvent.click(
    screen.getByRole("button", { name: "toolCenter.registerMachine" }),
  );
  const form = within(await screen.findByRole("dialog"));
  await waitFor(() =>
    expect(form.getByRole("button", { name: "common.save" })).toBeEnabled(),
  );
  fireEvent.change(form.getByRole("textbox"), {
    target: { value: "Lab laptop" },
  });
  fireEvent.mouseDown(form.getByRole("combobox"));
  fireEvent.click(await screen.findByText("Lee (lee)"));
  fireEvent.click(form.getByRole("button", { name: "common.save" }));
  await waitFor(() =>
    expect(registerMachine).toHaveBeenCalledWith({
      name: "Lab laptop",
      owner_user_id: 7,
    }),
  );
  expect(
    await screen.findByRole("cell", { name: "Lab laptop" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "Lee (lee)" })).toBeInTheDocument();
}, 20000);
