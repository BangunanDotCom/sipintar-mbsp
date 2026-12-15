import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { fail } from "./auth.js";

export const recordAction = z.strictObject({
  version: z.number().int().nonnegative(),
  action: z.enum(["PLACE_HOLD", "RELEASE_HOLD", "REQUEST_REOPEN"]),
  reason: z.string().trim().min(5).max(500),
});
export const reopenDecision = z.strictObject({
  version: recordAction.shape.version,
  action: z.enum(["APPROVE_REOPEN", "REJECT_REOPEN"]),
  reason: recordAction.shape.reason,
});

const archiveEvent = z.union([
  recordAction.extend({ version: z.number().int().positive() }),
  reopenDecision.extend({
    version: z.number().int().positive(),
    action: z.literal("APPROVE_REOPEN"),
    successorDraftId: z.uuid(),
  }),
  reopenDecision.extend({ version: z.number().int().positive(), action: z.literal("REJECT_REOPEN") }),
]);

export const maxReopenRequests = 3;

export async function syntheticRecordOverlay(
  tx: Prisma.TransactionClient,
  id: string,
) {
  const events = await tx.auditLog.findMany({
    where: {
      target: id,
      action: "SYNTHETIC_ARCHIVE_CONTROL",
      outcome: "SUCCESS",
    },
    select: { metadata: true, createdAt: true, actorId: true, activeRole: true },
    take: 101,
  });
  if (events.length > 100)
    fail(409, "Sejarah daftar rekod latihan melebihi had.");
  const history = events
    .map((item) => {
      const event = archiveEvent.safeParse(item.metadata);
      if (!event.success) fail(409, "Sejarah daftar rekod tidak sah.");
      return { ...event.data, createdAt: item.createdAt, actorId: item.actorId, role: item.activeRole };
    })
    .sort((a, b) => a.version - b.version);
  let legalHold = false;
  let reopenStatus: "NONE" | "PENDING" | "APPROVED" | "REJECTED" = "NONE";
  let requestedBy: string | null = null;
  let successorDraftId: string | null = null;
  let reopenRequests = 0;
  for (const [index, event] of history.entries()) {
    if (event.version !== index + 1)
      fail(409, "Sejarah daftar rekod tidak konsisten.");
    if (event.action === "PLACE_HOLD") legalHold = true;
    if (event.action === "RELEASE_HOLD") legalHold = false;
    if (event.action === "REQUEST_REOPEN") {
      // F-17: a rejected request may be followed by a new one, up to a cap;
      // a pending or approved request still blocks another.
      if (
        reopenStatus === "PENDING" ||
        reopenStatus === "APPROVED" ||
        reopenRequests >= maxReopenRequests
      )
        fail(409, "Permohonan buka semula berganda.");
      reopenRequests++;
      requestedBy = event.actorId;
      reopenStatus = "PENDING";
    }
    if (event.action === "APPROVE_REOPEN" || event.action === "REJECT_REOPEN") {
      if (reopenStatus !== "PENDING" || !requestedBy || !event.actorId ||
          event.role !== "PIC_KAWASAN" || event.actorId === requestedBy ||
          (event.action === "APPROVE_REOPEN" && legalHold))
        fail(409, "Keputusan buka semula tidak konsisten.");
      reopenStatus = event.action === "APPROVE_REOPEN" ? "APPROVED" : "REJECTED";
      if (event.action === "APPROVE_REOPEN") successorDraftId = event.successorDraftId;
    }
  }
  return {
    version: history.length,
    legalHold,
    reopenRequested: reopenStatus === "PENDING" || reopenStatus === "APPROVED",
    reopenRequests,
    reopenRequestsExhausted: reopenRequests >= maxReopenRequests,
    reopenStatus,
    requestedBy,
    successorDraftId,
    disposalEnabled: false,
    reopenEnabled: false,
    history: history.map(({ actorId: _actor, role: _role, ...entry }) => entry),
  };
}

export function syntheticRetentionDays(env = process.env) {
  if (env.STAYLINK_SYNTHETIC_RECORDS !== "true") return null;
  const raw = env.STAYLINK_SYNTHETIC_RETENTION_DAYS;
  if (raw === undefined) return null;
  if (!/^[1-9]\d{0,3}$/.test(raw) || Number(raw) > 3650)
    fail(503, "Tempoh retensi latihan mesti antara 1 hingga 3650 hari.");
  return Number(raw);
}

export function syntheticRetentionReview(
  closedAt: Date,
  days: number,
  overlay: { legalHold: boolean; reopenRequested: boolean },
  now: Date,
) {
  const eligibleAt = new Date(closedAt.getTime() + days * 86_400_000);
  return {
    eligibleAt,
    status: overlay.legalHold ? "LEGAL_HOLD"
      : overlay.reopenRequested ? "REOPEN_REQUESTED"
      : eligibleAt <= now ? "REVIEW_DUE"
      : "RETAIN",
  };
}
