import type { Readable } from "node:stream";
import { matchesDeclaredFileSignature } from "./document-file-signatures.js";
import { fail } from "./auth.js";

// Binary transport: count actual bytes, never trust Content-Length or base64 JSON.
export async function readDocumentUpload(
  stream: Readable,
  maxBytes: number,
  mime: string,
): Promise<Buffer> {
  if (!stream || typeof stream[Symbol.asyncIterator] !== "function")
    fail(400, "Fail diperlukan.");
  const chunks: Buffer[] = [];
  let size = 0;
  const deadline = setTimeout(
    () =>
      stream.destroy(
        Object.assign(new Error("Muat naik tamat masa."), { statusCode: 408 }),
      ),
    120000,
  );
  try {
    for await (const part of stream) {
      const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
      size += chunk.length;
      if (size > maxBytes) fail(413, "Fail melebihi had saiz kategori.");
      chunks.push(chunk);
    }
  } finally {
    clearTimeout(deadline);
  }
  if (!size) fail(400, "Fail kosong tidak dibenarkan.");
  const bytes = Buffer.concat(chunks, size);
  if (!matchesDeclaredFileSignature(bytes, mime))
    fail(400, "Format kandungan fail tidak sepadan.");
  return bytes;
}

export function documentFileName(value: unknown): string {
  if (typeof value !== "string") fail(400, "Nama fail diperlukan.");
  let name: string;
  try {
    name = decodeURIComponent(value);
  } catch {
    fail(400, "Nama fail tidak sah.");
  }
  if (
    !name.trim() ||
    name.length > 200 ||
    /[/\\]/.test(name) ||
    [...name].some(
      (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
    )
  )
    fail(400, "Nama fail tidak sah.");
  return name;
}
