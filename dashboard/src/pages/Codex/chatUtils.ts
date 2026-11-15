import { joinRemotePath } from "../../api/modules/codexHub";

/** A file Codex referenced in its answer: absolute path on that machine. */
export interface FileRef {
  path: string;
  line?: number;
}

const WEB_SCHEME = /^(https?|mailto|tel):/i;
const WINDOWS_ABS = /^[a-zA-Z]:[\\/]/;

/** Link that points at a file on the Codex machine rather than the web. */
export function isLocalHref(href: string | undefined): boolean {
  if (!href) return false;
  const s = href.trim();
  if (!s || s.startsWith("#") || WEB_SCHEME.test(s)) return false;
  if (/^file:/i.test(s) || WINDOWS_ABS.test(s)) return true;
  // Any other scheme (javascript:, data:, …) is not a file reference.
  return !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s);
}

/**
 * Parse Codex file links such as `/repo/a.ts:12`, `D:\repo\a.ts#L12` or
 * `file:///repo/a.ts`, resolving relative paths against the thread `cwd`.
 */
export function parseFileRef(
  href: string,
  cwd?: string | null,
): FileRef | null {
  if (!isLocalHref(href)) return null;
  let s = href.trim();
  if (/^file:/i.test(s)) {
    s = s.replace(/^file:\/\//i, "").replace(/^file:/i, "");
    // file:///C:/x → C:/x
    if (/^\/[a-zA-Z]:[\\/]/.test(s)) s = s.slice(1);
  }
  try {
    s = decodeURI(s);
  } catch {
    // keep the raw value
  }
  let line: number | undefined;
  const hash = /#L(\d+)(?:C\d+)?(?:-L?\d+)?$/.exec(s);
  if (hash) {
    line = Number(hash[1]);
    s = s.slice(0, hash.index);
  } else {
    const colon = /:(\d+)(?::\d+)?$/.exec(s);
    if (colon) {
      line = Number(colon[1]);
      s = s.slice(0, colon.index);
    }
  }
  s = s.replace(/[?#].*$/, "");
  if (!s) return null;
  const absolute =
    s.startsWith("/") || s.startsWith("\\") || WINDOWS_ABS.test(s);
  if (!absolute) {
    if (!cwd) return null;
    s = joinRemotePath(cwd, s.replace(/^\.[\\/]/, ""));
  }
  return line ? { path: s, line } : { path: s };
}

export function fileName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export type PreviewKind = "image" | "pdf" | "markdown" | "html" | "text";

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  ico: "image/x-icon",
};

function extension(path: string): string {
  const name = fileName(path).toLowerCase();
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1) : "";
}

export function previewKind(path: string): PreviewKind {
  const ext = extension(path);
  if (ext in IMAGE_MIME) return "image";
  if (ext === "pdf") return "pdf";
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "html" || ext === "htm") return "html";
  return "text";
}

export function mimeType(path: string): string {
  const ext = extension(path);
  if (ext in IMAGE_MIME) return IMAGE_MIME[ext];
  if (ext === "pdf") return "application/pdf";
  if (ext === "html" || ext === "htm") return "text/html";
  return "application/octet-stream";
}

export interface DiffFile {
  path: string;
  added: number;
  removed: number;
  lines: string[];
}

/** Split a unified diff (one or many files) into per-file sections. */
export function splitDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  let cur: DiffFile | null = null;
  for (const line of diff.split("\n")) {
    const git = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (git || !cur) {
      cur = { path: git ? git[2] : "", added: 0, removed: 0, lines: [] };
      files.push(cur);
      if (git) continue;
    }
    const plus = /^\+\+\+ (?:b\/)?(.+)$/.exec(line);
    if (plus) {
      if (plus[1] !== "/dev/null") cur.path = plus[1];
      continue;
    }
    const minus = /^--- (?:a\/)?(.+)$/.exec(line);
    if (minus) {
      if (!cur.path && minus[1] !== "/dev/null") cur.path = minus[1];
      continue;
    }
    if (
      /^(index |new file mode|deleted file mode|similarity |rename )/.test(line)
    ) {
      continue;
    }
    if (line.startsWith("+")) cur.added += 1;
    else if (line.startsWith("-")) cur.removed += 1;
    cur.lines.push(line);
  }
  return files.filter((f) => f.path || f.lines.some((l) => l.trim()));
}

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** Non-image attachments, written to the machine with one fs/writeFile each. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** Folder under the session directory that receives uploaded files. */
export const UPLOAD_DIR = ".codex-uploads";

/** Base64 payload of a `data:` URL. */
export function dataUrlBase64(dataUrl: string): string {
  const comma = dataUrl.indexOf(",");
  return comma < 0 ? "" : dataUrl.slice(comma + 1);
}

/** File name safe on Windows and POSIX, prefixed so uploads never overwrite. */
export function uploadFileName(
  name: string,
  stamp: number = Date.now(),
): string {
  const safe =
    Array.from(name, (ch) => (ch.charCodeAt(0) < 32 ? "_" : ch))
      .join("")
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/^\.+/, "")
      .trim() || "file";
  return `${stamp}-${safe}`;
}

/** Appended to the prompt so Codex knows where uploaded files landed. */
export function uploadedFilesNote(paths: string[]): string {
  if (paths.length === 0) return "";
  return [
    "Attached files (uploaded to this machine):",
    ...paths.map((p) => `- ${p}`),
  ].join("\n");
}

export function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsDataURL(file);
  });
}

/** `@query` being typed right before the caret (Codex-style file mention). */
export function mentionAt(
  text: string,
  caret: number,
): { start: number; query: string } | null {
  const m = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, caret));
  if (!m) return null;
  return { start: caret - m[2].length - 1, query: m[2] };
}

/** `/name rest` typed at the start of the box, like the Codex TUI. */
export function parseSlash(
  text: string,
): { name: string; arg: string; complete: boolean } | null {
  const m = /^\/([a-zA-Z-]*)(\s+([\s\S]*))?$/.exec(text);
  if (!m) return null;
  return {
    name: m[1].toLowerCase(),
    arg: (m[3] ?? "").trim(),
    complete: !!m[2],
  };
}

export interface TokenUsageInfo {
  /** Tokens of the latest request (what currently fills the context). */
  lastTotal: number;
  total: number;
  input: number;
  cachedInput: number;
  output: number;
  reasoning: number;
  contextWindow: number | null;
}

/** Codex reserves this many tokens for system prompt / tools. */
const CONTEXT_BASELINE = 12000;

/** Percent of the context window left, computed the way the Codex TUI does. */
export function contextLeftPercent(usage: TokenUsageInfo): number | null {
  const window = usage.contextWindow;
  if (!window || window <= CONTEXT_BASELINE) return null;
  const effective = window - CONTEXT_BASELINE;
  const used = Math.max(0, usage.lastTotal - CONTEXT_BASELINE);
  const left = Math.max(0, effective - used);
  return Math.round((left / effective) * 100);
}

/** Map `thread/tokenUsage/updated` params to the composer's usage summary. */
export function toTokenUsage(params: unknown): TokenUsageInfo | null {
  const usage = (params as { tokenUsage?: unknown } | null)?.tokenUsage as
    | {
        total?: Record<string, number>;
        last?: Record<string, number>;
        modelContextWindow?: number | null;
      }
    | undefined;
  if (!usage?.total) return null;
  const n = (v: unknown) => (typeof v === "number" ? v : 0);
  return {
    lastTotal: n(usage.last?.totalTokens),
    total: n(usage.total.totalTokens),
    input: n(usage.total.inputTokens),
    cachedInput: n(usage.total.cachedInputTokens),
    output: n(usage.total.outputTokens),
    reasoning: n(usage.total.reasoningOutputTokens),
    contextWindow:
      typeof usage.modelContextWindow === "number"
        ? usage.modelContextWindow
        : null,
  };
}

export type AnswerPart =
  | { kind: "text"; text: string }
  | { kind: "file"; path: string };

const CITATION = /:codex-file-citation\{([^}]*)\}/g;

/** Split an answer around Codex `:codex-file-citation{path="…"}` directives. */
export function splitFileCitations(text: string): AnswerPart[] {
  const parts: AnswerPart[] = [];
  let last = 0;
  for (const m of text.matchAll(CITATION)) {
    const attrs = Object.fromEntries(
      Array.from(m[1].matchAll(/([\w-]+)\s*=\s*"([^"]*)"/g), (a) => [
        a[1],
        a[2],
      ]),
    );
    if (!attrs.path) continue;
    const before = text.slice(last, m.index);
    if (before.trim()) parts.push({ kind: "text", text: before });
    parts.push({ kind: "file", path: attrs.path });
    last = m.index + m[0].length;
  }
  const rest = text.slice(last);
  if (rest.trim() || parts.length === 0)
    parts.push({ kind: "text", text: rest });
  return parts;
}
