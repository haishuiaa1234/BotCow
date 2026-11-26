import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { CodexNode } from "../../api/modules/codexHub";
import {
  sessionSharingApi,
  type SessionSharingState,
} from "../../api/modules/sessionSharing";
import { SessionShareControls } from "./SessionShareControls";

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ id: 1 }),
}));
vi.mock("../../api/modules/sessionSharing", () => ({
  sessionSharingApi: {
    requests: vi.fn(),
    approve: vi.fn(),
    createRequest: vi.fn(),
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

it("opens the requested session's top dialog with the requester already selected", async () => {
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
  render(
    <SessionShareControls
      node={node}
      thread="thread"
      state={base}
      requestId="req"
      refresh={async () => undefined}
    />,
  );
  const dialog = await screen.findByRole("dialog");
  await waitFor(() => expect(dialog).toHaveTextContent("Requester"));
  fireEvent.click(dialog.querySelector<HTMLButtonElement>(".ant-btn-primary")!);
  await waitFor(() =>
    expect(sessionSharingApi.approve).toHaveBeenCalledWith("req", "read"),
  );
});

it("allows a previous participant to request access from the revoked session header", async () => {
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
    screen.getByRole("button", { name: "sessionSharing.request" }),
  );
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(sessionSharingApi.createRequest).toHaveBeenCalledWith({
    session_kind: "codex",
    session_id: "thread",
    resource_id: "machine",
    permission: "read",
  });
});
