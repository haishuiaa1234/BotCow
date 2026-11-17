import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import CreateImGroupModal from "./CreateImGroupModal";

const createGroup = vi.fn();

// A stable `t`, like react-i18next's (the modal reloads contacts when it changes).
const t = (k: string) => k;
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t }) }));

vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 1, username: "alice", display_name: "Alice" }),
}));

vi.mock("../../api/modules/im", () => ({
  imApi: {
    contacts: () =>
      Promise.resolve([
        {
          user_id: 1,
          im_user_id: "o1",
          username: "alice",
          display_name: "Alice",
        },
        { user_id: 2, im_user_id: "o2", username: "bob", display_name: "Bob" },
        {
          user_id: 3,
          im_user_id: "o3",
          username: "carol",
          display_name: "Carol",
        },
      ]),
    createGroup: (body: unknown) => createGroup(body),
    bots: () =>
      Promise.resolve({
        agents: [
          { agent_id: "a9", name: "Helper", im_user_id: "octop_agent_a9" },
        ],
        codex: [],
      }),
  },
}));

const group = {
  group_id: "g1",
  conversation_id: "sg_g1",
  name: "x",
  member_count: 3,
};

describe("CreateImGroupModal", () => {
  it("creates a group named after the picked people", async () => {
    createGroup.mockResolvedValue(group);
    const onCreated = vi.fn();
    render(<CreateImGroupModal open onClose={vi.fn()} onCreated={onCreated} />);

    // Everyone but you is listed straight away.
    fireEvent.click(await screen.findByRole("checkbox", { name: "Bob (bob)" }));
    expect(
      screen.queryByRole("checkbox", { name: "Alice (alice)" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Carol (carol)" }));
    fireEvent.click(screen.getByRole("tab", { name: /messages.pickAgents/ }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Helper" }));

    fireEvent.click(screen.getByText("messages.createGroup"));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(createGroup).toHaveBeenCalledWith({
      member_user_ids: [2, 3],
      agent_ids: ["a9"],
      node_ids: [],
      name: "Alice、Bob、Carol、Helper",
    });
  }, 20_000);

  it("uses the typed group name", async () => {
    createGroup.mockResolvedValue(group);
    render(<CreateImGroupModal open onClose={vi.fn()} onCreated={vi.fn()} />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Bob (bob)" }));
    fireEvent.change(screen.getByPlaceholderText("Alice、Bob"), {
      target: { value: " Export CSV " },
    });
    fireEvent.click(screen.getByText("messages.createGroup"));
    await waitFor(() =>
      expect(createGroup).toHaveBeenLastCalledWith({
        member_user_ids: [2],
        agent_ids: [],
        node_ids: [],
        name: "Export CSV",
      }),
    );
  });
});
