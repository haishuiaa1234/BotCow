import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import MemberPicker from "./MemberPicker";

const t = (k: string, o?: { count?: number }) =>
  o?.count === undefined ? k : `${k}:${o.count}`;
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t }) }));

const contacts = [
  { user_id: 2, im_user_id: "octop_2", username: "bob", display_name: "Bob" },
  { user_id: 3, im_user_id: "octop_3", username: "bea", display_name: "bea" },
  { user_id: 4, im_user_id: "octop_4", username: "carl", display_name: "Carl" },
];

let latest: number[] = [];
function Harness() {
  const [value, setValue] = useState<number[]>([]);
  latest = value;
  return <MemberPicker contacts={contacts} value={value} onChange={setValue} />;
}

const box = (name: string) => screen.getByRole("checkbox", { name });

describe("MemberPicker", () => {
  it("lists everyone, adds a search's matches at once and removes by tag", () => {
    render(<Harness />);
    expect(box("Bob (bob)")).toBeTruthy();
    expect(box("bea")).toBeTruthy();
    expect(box("Carl (carl)")).toBeTruthy();

    // Search narrows the list; "select all" takes every match.
    fireEvent.change(screen.getByPlaceholderText("messages.searchMembers"), {
      target: { value: "b" },
    });
    expect(screen.queryByRole("checkbox", { name: "Carl (carl)" })).toBeNull();
    fireEvent.click(box("messages.selectAllMatches:2"));
    expect(latest).toEqual([2, 3]);
    expect(screen.getByText("messages.selectedCount:2")).toBeTruthy();

    // Picks survive a new search; another person is added on top.
    fireEvent.change(screen.getByPlaceholderText("messages.searchMembers"), {
      target: { value: "carl" },
    });
    fireEvent.click(box("Carl (carl)"));
    expect(latest).toEqual([2, 3, 4]);

    // A tag's close button drops that person.
    const tag = screen.getByText("bea").closest(".ant-tag") as HTMLElement;
    fireEvent.click(within(tag).getByRole("img", { hidden: true }));
    expect(latest).toEqual([2, 4]);

    // Unticking "select all" over everyone drops them all.
    fireEvent.change(screen.getByPlaceholderText("messages.searchMembers"), {
      target: { value: "" },
    });
    fireEvent.click(box("messages.selectEveryone:3"));
    expect(latest).toEqual([2, 4, 3]);
    fireEvent.click(box("messages.selectEveryone:3"));
    expect(latest).toEqual([]);
  });

  it("clears every pick at once", () => {
    render(<Harness />);
    fireEvent.click(box("messages.selectEveryone:3"));
    fireEvent.click(screen.getByText("messages.clearSelected"));
    expect(latest).toEqual([]);
  });
});
