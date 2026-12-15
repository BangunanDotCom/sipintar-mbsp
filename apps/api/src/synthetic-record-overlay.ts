import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { fail } from "./auth.js";
import { completionData } from "./synthetic-store/completion.js";
import { asCore } from "./synthetic-store/pg-only.js";
import type { SyntheticCoreTx } from "./synthetic-store/types.js";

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
// K13: after the ordinary requests are used up, a written justification
// (at least 30 characters) is decided by a configured higher-level officer.
export const exceptionalReopenRequest = z.strictObject({
  version: recordAction.shape.version,
  action: z.literal("REQUEST_EXCEPTIONAL_REOPEN"),
  reason: z.string().trim().min(30).max(1000),
});
// K22: Records reviews an exceptional request before the higher-level
// decision, so requester (PPSK), reviewer (REKOD) and approver differ.
export const exceptionalReopenReview = z.strictObject({
  version: recordAction.shape.version,
  action: z.literal("REVIEW_EXCEPTIONAL_REOPEN"),
  recommendation: z.enum(["SUPPORT", "OPPOSE"]),
  reason: recordAction.shape.reason,
});
export const exceptionalReopenDecision = z.strictObject({
  version: recordAction.shape.version,
  action: z.enum(["APPROVE_EXCEPTIONAL_REOPEN", "REJECT_EXCEPTIONAL_REOPEN"]),
  reason: recordAction.shape.reason,
});

const positive = { version: z.number().int().positive() };
const archiveEvent = z.union([
  recordAction.extend(positive),
  reopenDecision.extend({ ...positive, action: z.literal("APPROVE_REOPEN"), successorDraftId: z.uuid() }),
  reopenDecision.extend({ ...positive, action: z.literal("REJECT_REOPEN") }),
  exceptionalReopenRequest.extend(positive),
  exceptionalReopenReview.extend(positive),
  exceptionalReopenDecision.extend({ ...positive, action: z.literal("APPROVE_EXCEPTIONAL_REOPEN"), successorDraftId: z.uuid() }),
  exceptionalReopenDecision.extend({ ...positive, action: z.literal("REJECT_EXCEPTIONAL_REOPEN") }),
]);

export const maxReopenRequests = 3;

/**
 * K12/K13 roles. Live writes enforce the current owners; replay also accepts
 * the roles that owned these actions before K12 (PPSK holds, PIC decisions),
 * so historical registers stay readable.
 */
export const recordsRoles = {
  hold: ["REKOD"],
  request: ["PPSK"],
  decide: ["REKOD"],
  replayDecide: ["REKOD", "PIC_KAWASAN"],
} as const;
/**
 * K22: roles that may be configured as the higher-level approver: the
 * Director of the Building Department (default) or, under a formal written
 * delegation, the signing officer. Synthetic assignments only; no legal
 * delegation is created or assumed.
 */
export const exceptionalReopenRoles = ["PENGARAH_BANGUNAN", "PEGAWAI_PENANDATANGAN"] as const;
export type ExceptionalReopenRole = (typeof exceptionalReopenRoles)[number];
/** Replay also accepts the K13 configuration (URUS_SETIA_JK). */
const replayExceptionalRoles: readonly string[] = [...exceptionalReopenRoles, "URUS_SETIA_JK"];

export function exceptionalReopenRole(env = process.env): ExceptionalReopenRole {
  const parsed = z.enum(exceptionalReopenRoles)
    .safeParse(env.STAYLINK_SYNTHETIC_REOPEN_EXCEPTION_ROLE ?? "PENGARAH_BANGUNAN");
  if (!parsed.success) throw Error("Peranan kelulusan buka semula luar biasa tidak sah.");
  return parsed.data;
}

export async function syntheticRecordOverlay(
  tx: SyntheticCoreTx | Prisma.TransactionClient,
  id: string,
) {
  const events = await completionData(asCore(tx)).records.archiveEvents(id, 101);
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
  let reopenKind: "ORDINARY" | "EXCEPTIONAL" | null = null;
  let requestedBy: string | null = null;
  let reviewedBy: string | null = null;
  let recommendation: "SUPPORT" | "OPPOSE" | null = null;
  let successorDraftId: string | null = null;
  let reopenRequests = 0;
  let exceptionalRequests = 0;
  let exceptionalDecisions = 0;
  const outstanding = () => reopenStatus === "PENDING" || reopenStatus === "APPROVED";
  for (const [index, event] of history.entries()) {
    if (event.version !== index + 1)
      fail(409, "Sejarah daftar rekod tidak konsisten.");
    if (event.action === "PLACE_HOLD") legalHold = true;
    if (event.action === "RELEASE_HOLD") legalHold = false;
    if (event.action === "REQUEST_REOPEN") {
      // F-17: a rejected request may be followed by a new one, up to a cap;
      // a pending or approved request still blocks another.
      if (outstanding() || reopenRequests >= maxReopenRequests)
        fail(409, "Permohonan buka semula berganda.");
      reopenRequests++;
      requestedBy = event.actorId;
      reopenStatus = "PENDING";
      reopenKind = "ORDINARY";
    }
    if (event.action === "REQUEST_EXCEPTIONAL_REOPEN") {
      if (outstanding() || reopenRequests < maxReopenRequests)
        fail(409, "Permohonan buka semula luar biasa tidak konsisten.");
      exceptionalRequests++;
      requestedBy = event.actorId;
      reviewedBy = null;
      recommendation = null;
      reopenStatus = "PENDING";
      reopenKind = "EXCEPTIONAL";
    }
    if (event.action === "REVIEW_EXCEPTIONAL_REOPEN") {
      if (reopenStatus !== "PENDING" || reopenKind !== "EXCEPTIONAL" || reviewedBy || !event.actorId ||
          event.actorId === requestedBy || event.role !== "REKOD")
        fail(409, "Semakan buka semula luar biasa tidak konsisten.");
      reviewedBy = event.actorId;
      recommendation = event.recommendation;
    }
    const exceptional = event.action === "APPROVE_EXCEPTIONAL_REOPEN" || event.action === "REJECT_EXCEPTIONAL_REOPEN";
    if (exceptional || event.action === "APPROVE_REOPEN" || event.action === "REJECT_REOPEN") {
      const roles: readonly string[] = exceptional ? replayExceptionalRoles : recordsRoles.replayDecide;
      if (reopenStatus !== "PENDING" || reopenKind !== (exceptional ? "EXCEPTIONAL" : "ORDINARY") ||
          !requestedBy || !event.actorId || !roles.includes(event.role ?? "") ||
          event.actorId === requestedBy || (exceptional && event.actorId === reviewedBy) ||
          ((event.action === "APPROVE_REOPEN" || event.action === "APPROVE_EXCEPTIONAL_REOPEN") && legalHold))
        fail(409, "Keputusan buka semula tidak konsisten.");
      const approved = event.action === "APPROVE_REOPEN" || event.action === "APPROVE_EXCEPTIONAL_REOPEN";
      reopenStatus = approved ? "APPROVED" : "REJECTED";
      if (exceptional) exceptionalDecisions++;
      if ("successorDraftId" in event) successorDraftId = event.successorDraftId;
    }
  }
  return {
    version: history.length,
    legalHold,
    reopenRequested: outstanding(),
    reopenRequests,
    reopenRequestsExhausted: reopenRequests >= maxReopenRequests,
    reopenKind,
    exceptionalRequests,
    exceptionalDecisions,
    reopenStatus,
    requestedBy,
    reviewedBy,
    exceptionalRecommendation: reopenKind === "EXCEPTIONAL" ? recommendation : null,
    successorDraftId,
    disposalEnabled: false,
    reopenEnabled: false,
    history: history.map(({ actorId: _actor, role, ...entry }) => ({ ...entry, role })),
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
