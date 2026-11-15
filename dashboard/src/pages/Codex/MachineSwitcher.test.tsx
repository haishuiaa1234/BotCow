import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CodexNode } from "../../api/modules/codexHub";
import MachineSwitcher from "./MachineSwitcher";

const base: CodexNode = {
  node_id: "n1",
  team_id: "t",
  name: "Alice MacBook",
  shared: true,
  owner_user_id: 1,
  owner_username: "alice",
  hostname: "mbp",
  platform: null,
  codex_version: null,
  last_seen_at: null,
  access: "operate",
  created_at: 0,
  online: true,
  viewers: ["bob"],
};

describe("MachineSwitcher", () => {
  it("switches machines and connects this computer", () => {
    const onSelect = vi.fn();
    const onConnect = vi.fn();
    render(
      <MachineSwitcher
        nodes={[
          base,
          { ...base, node_id: "n2", name: "Build box", online: false },
          { ...base, node_id: "n3", name: "Private", access: "none" },
        ]}
        nodeId="n1"
        onSelect={onSelect}
        menuFor={() => null}
        canConnect
        connecting={false}
        onConnect={onConnect}
      />,
    );
    // react-i18next is auto-mocked: t(key) -> key.
    fireEvent.click(screen.getByText("Build box"));
    expect(onSelect).toHaveBeenCalledWith("n2");
    fireEvent.click(screen.getByText("Private"));
    expect(onSelect).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("codexHub.connect.quickShort"));
    expect(onConnect).toHaveBeenCalled();
    expect(screen.getAllByText(/alice · mbp/)).toHaveLength(3);
  });

  it("marks shared and private machines", () => {
    render(
      <MachineSwitcher
        nodes={[base, { ...base, node_id: "n2", shared: false }]}
        nodeId="n1"
        onSelect={() => {}}
        menuFor={() => null}
        canConnect={false}
        connecting={false}
        onConnect={() => {}}
      />,
    );
    expect(screen.getAllByText("codexHub.node.shared")).toHaveLength(1);
    expect(screen.getAllByText("codexHub.node.private")).toHaveLength(1);
  });
});
