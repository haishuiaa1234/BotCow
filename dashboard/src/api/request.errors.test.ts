import { afterEach, describe, expect, it, vi } from "vitest";
import { request } from "./request";

vi.mock("./config", () => ({
  getApiUrl: (path: string) => `/api${path}`,
}));

vi.mock("../i18n", () => ({
  default: { language: "en" },
}));

describe("HTTP errors", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the status without exposing an HTML gateway error page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("<html><h1>502 Bad Gateway</h1><hr>nginx</html>", {
          status: 502,
          statusText: "Bad Gateway",
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
      ),
    );

    await expect(
      request("/codex/nodes/n1/threads/t1/requirement/suggestions"),
    ).rejects.toHaveProperty("message", "Request failed: 502 Bad Gateway");
  });

  it("preserves structured API error details", async () => {
    const body = JSON.stringify({
      error: { message: "Upstream rejected request" },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(body, {
          status: 502,
          statusText: "Bad Gateway",
          headers: { "content-type": "application/json" },
        }),
      ),
    );

    await expect(request("/example")).rejects.toHaveProperty(
      "message",
      `Request failed: 502 Bad Gateway - ${body}`,
    );
  });
});
