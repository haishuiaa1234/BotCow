import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { CodexNode } from "../../api/modules/codexHub";
import {
  sessionSharingApi,
  type SessionSharingState,
} from "../../api/modules/sessionSharing";
import { SessionShareControls } from "./SessionShareControls";
import { codexChat, useCodexChat } from "./codexChat";

vi.mock("react-i18next", () => {
  const t = (key: string, options?: { name?: string }) =>
    key === "chat.botOwner" ? `${key}:${options?.name}` : key;
  return { useTranslation: () => ({ t }) };
});
vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 1 }),
}));
vi.mock("../../api/modules/sessionSharing", () => ({
  sessionSharingApi: {
    requests: vi.fn(),
    approve: vi.fn(),
    close: vi.fn(),
    createRequest: vi.fn(),
    grant: vi.fn(),
    subjects: vi.fn(),
  },
}));

const node = { node_id: "machine", name: "Laptop", kind: "codex" } as CodexNode;
const base: SessionSharingState = {
  session_id: "thread",
  session_kind: "codex",
  status: "private",
  permission: "owner",
  shares: [],
  can_request_again: false,
};

it("can reopen a pending request after cancelling and approve the preselected requester", async () => {
  const subject = { type: "user", id: "2", label: "Requester" } as const;
  vi.mocked(sessionSharingApi.subjects).mockResolvedValue([subject]);
  vi.mocked(sessionSharingApi.requests).mockResolvedValue([
    {
      request_id: "req",
      session_kind: "codex",
      session_id: "thread",
      resource_id: "machine",
      subject,
      requested_permission: "read",
      status: "pending",
    },
  ]);
  function Header() {
    const { selection } = useCodexChat();
    return (
      <SessionShareControls
        node={node}
        thread="thread"
        state={base}
        requestId={selection?.shareRequestId}
        refresh={async () => undefined}
      />
    );
  }
  const openRequest = () =>
    codexChat.select({
      kind: "node",
      nodeId: node.node_id,
      shareRequestId: "req",
    });
  openRequest();
  const view = render(<Header />);
  try {
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog).toHaveTextContent("Requester"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(codexChat.get().selection?.shareRequestId).toBeNull();

    act(openRequest);
    const reopened = await screen.findByRole("dialog");
    await waitFor(() => expect(reopened).toHaveTextContent("Requester"));
    fireEvent.click(
      within(reopened).getByRole("button", { name: "sessionSharing.share" }),
    );
    await waitFor(() =>
      expect(sessionSharingApi.approve).toHaveBeenCalledWith("req", "read"),
    );
  } finally {
    view.unmount();
    codexChat.select(null);
  }
});

it("lists shared objects and their responsible people inside the status dialog", async () => {
  const refresh = vi.fn();
  const machine = {
    type: "codex_node",
    id: "remote",
    label: "Remote Codex",
    responsible_name: "Machine maintainer",
  } as const;
  vi.mocked(sessionSharingApi.subjects).mockResolvedValue([machine]);
  render(
    <SessionShareControls
      node={node}
      thread="thread"
      state={{
        ...base,
        status: "active",
        shares: [
          {
            session_id: "thread",
            session_kind: "codex",
            share_id: "grant",
            subject: machine,
            permission: "read",
            status: "active",
          },
        ],
      }}
      refresh={refresh}
    />,
  );
  expect(screen.queryByText("Remote Codex")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "sessionSharing.close" }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: /sessionSharing.active/ }),
  );
  const dialog = within(await screen.findByRole("dialog"));
  await waitFor(() => {
    expect(
      dialog.getByRole("columnheader", { name: "sessionSharing.responsible" }),
    ).toBeVisible();
    expect(
      dialog.getByRole("row", {
        name: /Remote Codex.*chat\.botOwner:Machine maintainer/,
      }),
    ).toBeVisible();
  });
  expect(
    dialog.getByRole("button", { name: "sessionSharing.add" }),
  ).toBeDisabled();
  fireEvent.click(dialog.getByRole("button", { name: "sessionSharing.close" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(sessionSharingApi.close).toHaveBeenCalledWith(
    "codex",
    "thread",
    "machine",
  );
});

it("enables sharing for the selected recipient from the private status dialog", async () => {
  const refresh = vi.fn();
  vi.mocked(sessionSharingApi.subjects).mockResolvedValue([
    {
      type: "agent",
      id: "expert",
      label: "Review agent",
      responsible_name: "Agent owner",
    },
  ]);
  render(
    <SessionShareControls
      node={node}
      thread="thread"
      state={base}
      refresh={refresh}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "sessionSharing.private" }),
  );
  const dialog = within(await screen.findByRole("dialog"));
  const enable = dialog.getByRole("button", { name: "sessionSharing.enable" });
  expect(enable).toBeDisabled();
  fireEvent.mouseDown(dialog.getByRole("combobox"));
  fireEvent.click(
    await screen.findByText(
      "Review agent · sessionSharing.type.agent · Agent owner",
    ),
  );
  fireEvent.click(enable);
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(sessionSharingApi.grant).toHaveBeenCalledWith(
    "codex",
    "thread",
    "machine",
    {
      subjects: [{ type: "agent", id: "expert" }],
      permission: "read",
    },
  );
});

it("allows a previous participant to request access from the sharing dialog", async () => {
  const refresh = vi.fn();
  render(
    <SessionShareControls
      node={node}
      thread="thread"
      state={{
        ...base,
        status: "revoked",
        permission: null,
        can_request_again: true,
      }}
      refresh={refresh}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "sessionSharing.revoked" }),
  );
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(
    dialog.getByRole("button", { name: "sessionSharing.request" }),
  );
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(sessionSharingApi.createRequest).toHaveBeenCalledWith({
    session_kind: "codex",
    session_id: "thread",
    resource_id: "machine",
    permission: "read",
  });
});
