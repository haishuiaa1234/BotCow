import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import {
  sessionSharingApi,
  type ShareRequest,
} from "../../api/modules/sessionSharing";
import ShareRequestPanel from "./ShareRequestPanel";

const mockNavigate = vi.fn();

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => mockNavigate,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key.split(".").pop() }),
}));

vi.mock("../../hooks/useServerTimezone", () => ({
  useServerTimezone: () => "UTC",
}));

vi.mock("../../api/modules/sessionSharing", () => ({
  sessionSharingApi: {
    requests: vi.fn(),
    approve: vi.fn(),
    reject: vi.fn(),
  },
}));

const reqItem: ShareRequest = {
  request_id: "sr-1",
  session_kind: "codex",
  session_id: "thread-9",
  resource_id: "node-9",
  requester: { type: "user", id: "u2", label: "Bob" },
  subject: { type: "codex_node", id: "node-9", label: "LIMS Builder" },
  requested_permission: "chat",
  status: "pending",
  reason: "Need to inspect failure logs",
  created_at: 1_700_000_000,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(sessionSharingApi.requests).mockResolvedValue([reqItem]);
  vi.mocked(sessionSharingApi.approve).mockResolvedValue({
    share_id: "sh-1",
    session_kind: "codex",
    session_id: "thread-9",
    subject: reqItem.subject,
    permission: "chat",
    status: "active",
  });
  vi.mocked(sessionSharingApi.reject).mockResolvedValue(undefined);
});

it("displays request permission, requester, reason and approves inline without navigating", async () => {
  const onChanged = vi.fn();
  render(
    <MemoryRouter>
      <ShareRequestPanel onChanged={onChanged} />
    </MemoryRouter>,
  );

  expect(await screen.findByText("LIMS Builder")).toBeVisible();
  expect(screen.getByText("Bob")).toBeVisible();
  expect(screen.getByText("permChat")).toBeVisible();
  expect(screen.getByText("Need to inspect failure logs")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "shareApprove" }));
  await waitFor(() =>
    expect(sessionSharingApi.approve).toHaveBeenCalledWith("sr-1", "chat"),
  );
  expect(onChanged).toHaveBeenCalledTimes(1);
  expect(mockNavigate).not.toHaveBeenCalled();
});
