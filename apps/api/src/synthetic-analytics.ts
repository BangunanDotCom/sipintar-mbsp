import { technicalReferralOverdueBefore } from "../../../packages/shared/src/synthetic-completion.js";
import { completionSandbox } from "./synthetic-completion-gate.js";
import { syntheticRecordOverlay, syntheticRetentionDays, syntheticRetentionReview } from "./synthetic-record-overlay.js";
import { stateFor } from "./synthetic-completion-journal.js";
import { lockSyntheticReview, type ReviewOfficer } from "./synthetic-portal-review.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { fail } from "./auth.js";
import { db } from "./core.js";
import { syntheticReviewOfficer } from "./synthetic-portal-review.js";
import { asCore, requirePg } from "./synthetic-store/pg-only.js";
import { portalData, type ReportFilters } from "./synthetic-store/portal.js";
import type { SyntheticCoreTx } from "./synthetic-store/types.js";

const departmentFilter = z.enum(["SPU", "SPT", "SPS"]);
const criteria = z.strictObject({
  district: departmentFilter.optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  category: z.string().trim().min(1).max(160).optional(),
  format: z.enum(["json", "csv"]).default("json"),
});

/**
 * Dashboard and report counts for the officer's scope (F-07: totals are
 * computed over every eligible case, never over a page). The caller opens a
 * consistent-read transaction.
 */
export async function syntheticApplicationReport(
  tx: SyntheticCoreTx,
  officer: ReviewOfficer,
  filters: ReportFilters,
) {
  await tx.lockPortalSession(officer.operator, officer.role, officer.district);
  return portalData(tx).analytics.applications(officer, filters);
}

/** Closed-case archive page plus the district register totals (K13/K21). */
export async function syntheticArchiveReport(
  tx: SyntheticCoreTx,
  officer: ReviewOfficer,
  page: number,
  review: { retention: number; now: Date } | null,
) {
  await tx.lockPortalSession(officer.operator, officer.role, officer.district);
  const data = portalData(tx);
  const cutoff = review
    ? new Date(review.now.getTime() - review.retention * 86_400_000)
    : null;
  const rows = await data.analytics.archivePage(officer, page, cutoff ? { cutoff } : null);
  const items = rows.slice(0, 20);
  const nextPage = rows.length === 21 ? page + 1 : null;
  // K13: ordinary and exceptional reopen activity in this district, for
  // the dashboard. Counted from the audited register events.
  const { controls, finance } = await data.analytics.archiveRegister(officer);
  const count = (action: string) => controls.find((row) => row.action === action)?.count ?? 0;
  const register = {
    reopenRequests: count("REQUEST_REOPEN"),
    reopenApproved: count("APPROVE_REOPEN"),
    reopenRejected: count("REJECT_REOPEN"),
    exceptionalRequests: count("REQUEST_EXCEPTIONAL_REOPEN"),
    exceptionalApproved: count("APPROVE_EXCEPTIONAL_REOPEN"),
    exceptionalReviewed: count("REVIEW_EXCEPTIONAL_REOPEN"),
    exceptionalRejected: count("REJECT_EXCEPTIONAL_REOPEN"),
  };
  // K21: recollection and waiver activity in this district.
  const financeCount = (action: string, event: string) =>
    finance.find((row) => row.action === action && row.event === event)?.count ?? 0;
  Object.assign(register, {
    recollectionsIssued: financeCount("SYNTHETIC_FINANCIAL_RECOLLECTION", "ISSUED"),
    recollectionsSettled: financeCount("SYNTHETIC_FINANCIAL_RECOLLECTION", "SETTLED"),
    recollectionsCancelled: financeCount("SYNTHETIC_FINANCIAL_RECOLLECTION", "CANCELLED"),
    waiversProposed: financeCount("SYNTHETIC_FINANCIAL_WAIVER", "PROPOSED"),
    waiversApproved: financeCount("SYNTHETIC_FINANCIAL_WAIVER", "APPROVED"),
    waiversRejected: financeCount("SYNTHETIC_FINANCIAL_WAIVER", "REJECTED"),
  });
  if (!review) return { items, nextPage, register };

  // Retention review replays the completion journal and record overlay, which
  // are not ported yet (PostgreSQL only).
  const pg = requirePg(tx, "semakan retensi arkib");
  const candidates = [];
  for (const item of items) {
    const { snapshot } = await lockSyntheticReview(pg, item.id, officer, { forWrite: false });
    const scopes = snapshot.units.flatMap(({ id, floorIds }) =>
      floorIds.map((floorId) => ({ unitId: id, floorId })));
    if (!(await stateFor(pg, item.id, scopes)).closed)
      fail(409, "Penutupan arkib latihan tidak konsisten.");
    const overlay = await syntheticRecordOverlay(pg, item.id);
    const assessment = syntheticRetentionReview(item.closedAt, review.retention, overlay, review.now);
    if (assessment.status !== "REVIEW_DUE")
      fail(409, "Status retensi latihan tidak konsisten.");
    candidates.push({ ...item, eligibleAt: assessment.eligibleAt });
  }
  await tx.audit.append({
    actorId: officer.operator.userId, activeRole: officer.role,
    action: "SYNTHETIC_RETENTION_REVIEW_ACCESSED", target: officer.district,
    metadata: { page, count: candidates.length, retentionDays: review.retention },
  });
  return { items: candidates, nextPage };
}

export async function syntheticAnalyticsRoutes(portal: FastifyInstance) {
  portal.get("/reports/applications", async (req, reply) => {
    const officer = await syntheticReviewOfficer(req);
    const input = criteria.parse(req.query);
    if (input.district && input.district !== officer.district)
      fail(404, "Laporan latihan tidak tersedia dalam skop ini.");
    if (input.from && input.to && input.from > input.to)
      fail(400, "Julat tarikh tidak sah.");
    const from = input.from ? new Date(input.from + "T00:00:00+08:00") : null;
    const until = input.to
      ? new Date(Date.parse(input.to + "T00:00:00+08:00") + 86_400_000)
      : null;
    // K07: due at 23:59:59.999 Malaysia time on day seven after the referral date.
    const dueBefore = technicalReferralOverdueBefore(Date.now());
    const rows = await db.$transaction(
      (tx) =>
        syntheticApplicationReport(asCore(tx), officer, {
          from,
          until,
          category: input.category,
          dueBefore,
        }),
      { isolationLevel: "RepeatableRead" },
    );
    if (input.format === "json") return { district: officer.district, rows };
    return reply
      .header(
        "Content-Disposition",
        `attachment; filename="staylink-latihan-laporan-${officer.district}.csv"`,
      )
      .header("X-Content-Type-Options", "nosniff")
      .type("text/csv; charset=utf-8")
      .send(
        [
          "daerah,status,kes,bayaran_pertama,bayaran_kedua,dirujuk,lewat,ditutup",
          ...rows.map((row) =>
            [
              officer.district,
              row.status,
              row.cases,
              row.firstPaid,
              row.secondPaid,
              row.referred,
              row.overdue,
              row.closed,
            ].join(","),
          ),
          "",
        ].join("\r\n"),
      );
  });
  portal.get("/reports/archive", async (req) => {
    const officer = await syntheticReviewOfficer(req);
    const { page, review } = z
      .strictObject({
        page: z.coerce.number().int().min(1).max(100_000).default(1),
        review: z.enum(["retention"]).optional(),
      })
      .parse(req.query);
    const retention = completionSandbox() && officer.role === "PPSK"
      ? syntheticRetentionDays() : null;
    if (review && retention === null) fail(404, "Semakan retensi latihan tidak tersedia.");
    const now = new Date();
    const result = await db.$transaction(
      (tx) =>
        syntheticArchiveReport(
          asCore(tx),
          officer,
          page,
          review && retention !== null ? { retention, now } : null,
        ),
      { isolationLevel: "RepeatableRead" },
    );
    return {
      district: officer.district,
      ...result,
      ...(retention !== null && { retentionDays: retention }),
    };
  });
}
