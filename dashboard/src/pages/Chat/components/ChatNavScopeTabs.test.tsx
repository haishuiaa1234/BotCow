import { useState } from "react";
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { ChatNavScope } from "../utils/chatNavScope";
import { useCodexDefaultScope } from "./ChatNavScopeTabs";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

let go: (path: string) => void = () => undefined;

function Probe({ codex }: { codex: boolean }) {
  const [scope, setScope] = useState<ChatNavScope>("experts");
  useCodexDefaultScope(codex, setScope);
  go = useNavigate();
  return <div data-testid="scope">{scope}</div>;
}

describe("useCodexDefaultScope", () => {
  it("shows Claude & Codex whenever 对话 is opened", () => {
    const { rerender } = render(
      <MemoryRouter initialEntries={["/chat/a1"]}>
        <Probe codex={false} />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("scope")).toHaveTextContent("experts");
    act(() => go("/chat"));
    // The permission is unknown until the user loads.
    expect(screen.getByTestId("scope")).toHaveTextContent("experts");
    rerender(
      <MemoryRouter initialEntries={["/chat/a1"]}>
        <Probe codex />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("scope")).toHaveTextContent("codex");
    act(() => go("/chat/a1"));
    expect(screen.getByTestId("scope")).toHaveTextContent("codex");
  });
});
