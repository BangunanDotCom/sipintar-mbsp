import { createHash, timingSafeEqual } from "node:crypto";

type PdfDigest = { byteSize: number | null; sha256: string };
type PdfVerdict = {
  mimeType: string;
  scanStatus: string;
  scanSha256: string | null;
  scanEngine: string | null;
  scanValidUntil: Date | null;
  scanLeaseToken: string | null;
  scanLeaseExpiresAt: Date | null;
} & PdfDigest;

export const privatePdfDigest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

export function matchesPrivatePdfBytes(doc: PdfDigest, bytes: Uint8Array) {
  return (
    doc.byteSize === bytes.byteLength &&
    /^[a-f0-9]{64}$/.test(doc.sha256) &&
    timingSafeEqual(
      Buffer.from(doc.sha256, "hex"),
      Buffer.from(privatePdfDigest(bytes), "hex"),
    )
  );
}

export function hasCleanPrivatePdfVerdict(doc: PdfVerdict, now: Date) {
  return (
    doc.mimeType === "application/pdf" &&
    doc.scanStatus === "CLEAN" &&
    doc.scanSha256 === doc.sha256 &&
    Boolean(doc.scanEngine?.trim()) &&
    Boolean(doc.scanValidUntil && doc.scanValidUntil > now) &&
    doc.scanLeaseToken === null &&
    doc.scanLeaseExpiresAt === null
  );
}
