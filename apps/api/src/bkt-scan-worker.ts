import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type {
  DocumentMalwareScanner,
  MalwareScanResult,
} from "./document-malware-scanner.js";
import { matchesPrivatePdfBytes } from "./private-pdf-verdict.js";
import { matchesDeclaredFileSignature } from "./document-file-signatures.js";

export async function dueBktScans(db: PrismaClient, now = new Date()) {
  return db.bktAttachment.findMany({
    where: {
      supersededAt: null,
      OR: [
        { scanStatus: "PENDING" },
        { scanStatus: "SCANNING", scanLeaseExpiresAt: { lte: now } },
        { scanStatus: "CLEAN", scanValidUntil: { lte: now } },
      ],
    },
    select: { id: true },
    take: 10,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

export async function scanBktAttachment(
  db: PrismaClient,
  scanner: DocumentMalwareScanner,
  id: string,
  clock = () => new Date(),
) {
  const now = clock();
  const token = randomUUID();
  const lease = {
    id,
    supersededAt: null,
    scanStatus: "SCANNING",
    scanLeaseToken: token,
  };
  const claim = await db.bktAttachment.updateMany({
    where: {
      id,
      supersededAt: null,
      OR: [
        { scanStatus: "PENDING" },
        { scanStatus: "SCANNING", scanLeaseExpiresAt: { lte: now } },
        { scanStatus: "CLEAN", scanValidUntil: { lte: now } },
      ],
    },
    data: {
      scanStatus: "SCANNING",
      scanLeaseToken: token,
      scanLeaseExpiresAt: new Date(now.getTime() + 60_000),
      scanEngine: null,
      scanSha256: null,
      scanValidUntil: null,
    },
  });
  if (claim.count !== 1) return false;
  const row = await db.bktAttachment.findFirst({
    where: { ...lease, scanLeaseExpiresAt: { gt: clock() } },
    select: {
      content: true,
      sha256: true,
      byteSize: true,
      mimeType: true,
      submissionId: true,
    },
  });
  if (!row) return false;

  let result: MalwareScanResult = { status: "FAILED", engine: "scan-failed" };
  try {
    const bytes = Buffer.from(row.content);
    if (
      matchesPrivatePdfBytes(row, bytes) &&
      matchesDeclaredFileSignature(bytes, row.mimeType)
    ) {
      const out = await scanner.scan(bytes);
      if (
        out &&
        ["CLEAN", "INFECTED", "FAILED"].includes(out.status) &&
        typeof out.engine === "string" &&
        /^[\x20-\x7e]{1,128}$/.test(out.engine) &&
        out.engine.trim()
      )
        result = { status: out.status, engine: out.engine.trim() };
    }
  } catch {
    // Keep only a generic failure. Scanner details and document contents remain private.
  }

  return db.$transaction(async (tx) => {
    const finished = clock();
    const recorded = await tx.bktAttachment.updateMany({
      where: {
        ...lease,
        sha256: row.sha256,
        scanLeaseExpiresAt: { gt: finished },
      },
      data: {
        scanStatus: result.status,
        scanEngine: result.engine,
        scanSha256: result.status === "CLEAN" ? row.sha256 : null,
        scanValidUntil:
          result.status === "CLEAN"
            ? new Date(finished.getTime() + 86_400_000)
            : null,
        scanLeaseToken: null,
        scanLeaseExpiresAt: null,
      },
    });
    if (recorded.count !== 1) return false;
    await tx.auditLog.create({
      data: {
        action: "SYNTHETIC_BKT_ATTACHMENT_SCANNED",
        target: row.submissionId,
        metadata: { attachmentId: id, status: result.status },
      },
    });
    return true;
  });
}
