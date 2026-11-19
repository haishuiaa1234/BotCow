import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveBlobAsFile } from "../../utils/saveBlobAsFile";
import ToolResultView from "./ToolResultView";

vi.mock("../../utils/saveBlobAsFile", () => ({ saveBlobAsFile: vi.fn() }));

describe("ToolResultView", () => {
  beforeEach(() => vi.mocked(saveBlobAsFile).mockReset());

  it("shows text and structured results without assuming a spreadsheet", () => {
    const { rerender } = render(
      <ToolResultView result="Conversion complete" />,
    );
    expect(screen.getByText("Conversion complete")).toBeInTheDocument();
    rerender(<ToolResultView result={[1, 2, 3]} />);
    expect(screen.getByText("[ 1, 2, 3 ]")).toBeInTheDocument();
  });

  it("downloads the decoded file and displays its companion summary", () => {
    render(
      <ToolResultView
        result={{
          summary: "One row exported",
          files: [{ name: "result.csv", content_base64: "Y29sdW1uCjQyCg==" }],
        }}
      />,
    );
    expect(screen.getByText(/One row exported/)).toBeInTheDocument();
    expect(screen.queryByText(/Y29sdW1uCjQyCg/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /result\.csv/ }));

    const [file, filename] = vi.mocked(saveBlobAsFile).mock.calls[0];
    expect(filename).toBe("result.csv");
    expect(file.size).toBe(10);
  });
});
