import { describe, expect, it } from "vitest";
import { isLocalHref, parseFileRef, previewKind, splitDiff } from "./chatUtils";

describe("parseFileRef", () => {
  it("parses absolute POSIX / Windows paths with line suffixes", () => {
    expect(parseFileRef("/repo/src/a.ts:12")).toEqual({
      path: "/repo/src/a.ts",
      line: 12,
    });
    expect(parseFileRef("D:\\repo\\a.ts#L7")).toEqual({
      path: "D:\\repo\\a.ts",
      line: 7,
    });
    expect(parseFileRef("file:///C:/repo/a.md")).toEqual({
      path: "C:/repo/a.md",
    });
    expect(parseFileRef("/repo/My%20Doc.md")).toEqual({
      path: "/repo/My Doc.md",
    });
  });

  it("resolves relative paths against the thread cwd", () => {
    expect(parseFileRef("src/a.ts:3:5", "/home/me/app")).toEqual({
      path: "/home/me/app/src/a.ts",
      line: 3,
    });
    expect(parseFileRef("./a.ts", "D:\\code\\web")).toEqual({
      path: "D:\\code\\web\\a.ts",
    });
    expect(parseFileRef("src/a.ts", null)).toBeNull();
  });

  it("ignores web links", () => {
    expect(isLocalHref("https://example.com/a.ts")).toBe(false);
    expect(isLocalHref("mailto:x@y.z")).toBe(false);
    expect(isLocalHref("#top")).toBe(false);
    expect(isLocalHref("javascript:alert(1)")).toBe(false);
    expect(parseFileRef("https://example.com", "/x")).toBeNull();
  });
});

describe("splitDiff", () => {
  it("splits a multi-file unified diff and counts lines", () => {
    const diff = [
      "diff --git a/a.py b/a.py",
      "index 1..2 100644",
      "--- a/a.py",
      "+++ b/a.py",
      "@@ -1,2 +1,2 @@",
      "-old",
      "+new",
      " same",
      "diff --git a/b.md b/b.md",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/b.md",
      "@@ -0,0 +1 @@",
      "+hello",
    ].join("\n");
    const files = splitDiff(diff);
    expect(files.map((f) => [f.path, f.added, f.removed])).toEqual([
      ["a.py", 1, 1],
      ["b.md", 1, 0],
    ]);
    expect(files[0].lines[0]).toBe("@@ -1,2 +1,2 @@");
  });
});

describe("previewKind", () => {
  it("picks a viewer by extension", () => {
    expect(previewKind("/x/shot.PNG")).toBe("image");
    expect(previewKind("C:\\x\\spec.pdf")).toBe("pdf");
    expect(previewKind("README.md")).toBe("markdown");
    expect(previewKind("a.ts")).toBe("text");
  });
});
