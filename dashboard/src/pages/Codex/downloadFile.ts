import {
  base64ToBytes,
  type CodexNodeSession,
} from "../../api/modules/codexHub";
import { saveBlobAsFile } from "../../utils/saveBlobAsFile";
import { fileName, mimeType } from "./chatUtils";

/** Download original bytes, regardless of whether the file can be previewed. */
export async function downloadCodexFile(
  session: CodexNodeSession,
  path: string,
  threadId?: string | null,
): Promise<void> {
  const res = await session.call<{ dataBase64: string }>(
    "fs/readFile",
    threadId ? { path, octopThreadId: threadId } : { path },
  );
  const bytes = new Uint8Array(base64ToBytes(res.dataBase64));
  await saveBlobAsFile(
    new Blob([bytes], { type: mimeType(path) }),
    fileName(path),
  );
}
