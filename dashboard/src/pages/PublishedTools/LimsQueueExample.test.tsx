import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { publishedToolsApi } from "../../api/modules/publishedTools";
import { saveBlobAsFile } from "../../utils/saveBlobAsFile";
import PublishedToolsPage from "./index";

vi.mock("../../api/modules/publishedTools", () => ({
  publishedToolsApi: { list: vi.fn().mockResolvedValue([]) },
}));
vi.mock("../../hooks/useCurrentUser", () => ({
  useCurrentUser: () => null,
}));
vi.mock("../../layouts/PageShell", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("../../utils/saveBlobAsFile", () => ({ saveBlobAsFile: vi.fn() }));

it("shows a queue example even with no published tools and downloads its actual report", async () => {
  render(
    <MemoryRouter initialEntries={["/tool-center"]}>
      <Routes>
        <Route path="/tool-center" element={<PublishedToolsPage />} />
        <Route
          path="/tool-center/examples/lims-manifest-check"
          element={<PublishedToolsPage example />}
        />
      </Routes>
    </MemoryRouter>,
  );

  const sample = await screen.findByRole("link", {
    name: "toolCenter.limsExample.name",
  });
  expect(screen.getByText("lims.sample-manifest-check")).toBeInTheDocument();
  expect(
    screen.getByText("toolCenter.limsExample.example"),
  ).toBeInTheDocument();
  fireEvent.click(sample);

  expect(publishedToolsApi.list).toHaveBeenCalledTimes(1);
  expect(screen.getByText("LIMS-DEMO-001")).toBeInTheDocument();
  expect(
    screen.getByText("toolCenter.limsExample.completed"),
  ).toBeInTheDocument();
  expect(screen.getByText(/发现 2 项问题/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "manifest-check.csv" }));

  const [report, filename] = vi.mocked(saveBlobAsFile).mock.calls[0];
  expect(filename).toBe("manifest-check.csv");
  const csv = await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsText(report);
  });
  expect(csv).toBe(
    "row,field,issue\r\n2,location,required\r\n3,sample_id,duplicate\r\n",
  );
});
