import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import CreateImGroupModal from "./CreateImGroupModal";

const createGroup = vi.fn();

// A stable `t`, like react-i18next's (the modal reloads contacts when it changes).
const t = (k: string, o?: Record<string, string>) =>
  o?.label ? `${k}:${o.label}` : k;
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t }) }));

vi.mock("../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 1, username: "alice" }),
}));

vi.mock("../api/modules/im", () => ({
  imApi: {
    contacts: () =>
      Promise.resolve([
        {
          user_id: 1,
          im_user_id: "octop_1",
          username: "alice",
          display_name: "alice",
        },
        {
          user_id: 2,
          im_user_id: "octop_2",
          username: "bob",
          display_name: "Bob",
        },
      ]),
    createGroup: (body: unknown) => createGroup(body),
  },
}));

async function pickBob() {
  fireEvent.mouseDown(screen.getByRole("combobox"));
  fireEvent.click(await screen.findByText("Bob (bob)"));
}

describe("CreateImGroupModal", () => {
  it("starts a topic group with the picked members", async () => {
    createGroup.mockResolvedValue({
      group_id: "g1",
      conversation_id: "sg_g1",
      name: "Export CSV",
      member_count: 2,
    });
    const onCreated = vi.fn();
    render(<CreateImGroupModal open onClose={vi.fn()} onCreated={onCreated} />);
    // You cannot pick yourself.
    fireEvent.mouseDown(screen.getByRole("combobox"));
    await screen.findByText("Bob (bob)");
    expect(screen.queryByText("alice")).toBeNull();
    fireEvent.click(screen.getByText("Bob (bob)"));

    fireEvent.change(screen.getByPlaceholderText("messages.topicPlaceholder"), {
      target: { value: "Export CSV" },
    });
    fireEvent.click(screen.getByText("messages.createGroup"));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(createGroup).toHaveBeenCalledWith({
      member_user_ids: [2],
      name: undefined,
      topic: "Export CSV",
      description: undefined,
      requirement: undefined,
    });
  });

  it("starts a group for a Codex requirement without asking for a topic", async () => {
    createGroup.mockResolvedValue({
      group_id: "g2",
      conversation_id: "sg_g2",
      name: "REQ-1 Export",
      member_count: 2,
    });
    const onCreated = vi.fn();
    render(
      <CreateImGroupModal
        open
        onClose={vi.fn()}
        onCreated={onCreated}
        requirement={{ nodeId: "n1", threadId: "t1", label: "REQ-1 Export" }}
      />,
    );
    expect(
      screen.getByText("messages.requirementGroupHint:REQ-1 Export"),
    ).toBeTruthy();
    expect(
      screen.queryByPlaceholderText("messages.topicPlaceholder"),
    ).toBeNull();
    await pickBob();
    fireEvent.click(screen.getByText("messages.createGroup"));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(createGroup).toHaveBeenLastCalledWith(
      expect.objectContaining({
        member_user_ids: [2],
        requirement: { node_id: "n1", thread_id: "t1" },
      }),
    );
  });
});
