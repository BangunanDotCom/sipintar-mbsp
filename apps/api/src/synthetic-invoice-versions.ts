import type { Prisma } from "@prisma/client";
import { fail } from "./auth.js";
import { mockInvoiceSchema, mockVoidSchema } from "./synthetic-billing.js";

/**
 * K11: durable invoice versions. The append-only audit log stays the source
 * of record for stage-1 issue/void events and the journal for the stage-2
 * invoice; synthetic_invoice_versions is the structured projection, guarded
 * by database triggers (append-only, one-way void, one active per stage, no
 * receipt against a void version). Callers validate the stage-1 chain with
 * legacyFirstPayment before relying on this module.
 */
const issued = "SYNTHETIC_PORTAL_INVOICE_ISSUED";
const voided = "SYNTHETIC_PORTAL_INVOICE_VOIDED";
const maxVersions = 50;

type Expected = {
  invoiceId: string;
  stage: 1 | 2;
  version: number;
  amountSen: number;
  replacesInvoiceId: string | null;
  issuedAt: Date;
  expiresAt: Date | null;
  issuedBy: string | null;
  voidedAt: Date | null;
  voidedBy: string | null;
  voidReason: string | null;
};

async function expectedVersions(
  tx: Prisma.TransactionClient,
  submissionId: string,
) {
  const events = await tx.auditLog.findMany({
    where: {
      target: submissionId,
      outcome: "SUCCESS",
      action: { in: [issued, voided] },
    },
    select: { action: true, metadata: true, createdAt: true, actorId: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 2 * maxVersions + 1,
  });
  if (events.length > 2 * maxVersions)
    fail(409, "Sejarah versi invois melebihi had.");
  const voids = new Map<string, { at: Date; by: string | null; reason: string }>();
  for (const event of events.filter((row) => row.action === voided)) {
    const parsed = mockVoidSchema.safeParse(event.metadata);
    if (!parsed.success || voids.has(parsed.data.invoiceId))
      fail(409, "Rantaian pembatalan invois sintetik tidak konsisten.");
    voids.set(parsed.data.invoiceId, {
      at: event.createdAt,
      by: event.actorId,
      reason: parsed.data.reason,
    });
  }
  const expected: Expected[] = [];
  for (const event of events.filter((row) => row.action === issued)) {
    const parsed = mockInvoiceSchema.safeParse(event.metadata);
    if (!parsed.success || parsed.data.submissionId !== submissionId)
      fail(409, "Sejarah lejar sintetik tidak konsisten.");
    const previous = expected.at(-1);
    const cancelled = voids.get(parsed.data.id);
    expected.push({
      invoiceId: parsed.data.id,
      stage: 1,
      version: expected.length + 1,
      amountSen: parsed.data.amountSen,
      replacesInvoiceId: previous?.invoiceId ?? null,
      issuedAt: event.createdAt,
      expiresAt: new Date(parsed.data.expiresAt),
      issuedBy: event.actorId,
      voidedAt: cancelled?.at ?? null,
      voidedBy: cancelled?.by ?? null,
      voidReason: cancelled?.reason ?? null,
    });
  }
  if (voids.size > 0 && [...voids.keys()].some((id) => !expected.some((row) => row.invoiceId === id)))
    fail(409, "Rantaian pembatalan invois sintetik tidak konsisten.");
  const second = await tx.syntheticFinancialEntry.findUnique({
    where: {
      submissionId_stage_event: { submissionId, stage: 2, event: "INVOICE" },
    },
  });
  if (second)
    expected.push({
      invoiceId: second.invoiceId,
      stage: 2,
      version: 1,
      amountSen: second.amountSen,
      replacesInvoiceId: null,
      issuedAt: second.createdAt,
      expiresAt: null,
      issuedBy: null,
      voidedAt: null,
      voidedBy: null,
      voidReason: null,
    });
  return expected;
}

export type InvoiceVersionReport = {
  missing: { stage: number; version: number }[];
  voidsMissing: { stage: number; version: number }[];
  conflicts: { stage: number; version: number; reason: string }[];
  added: number;
  voided: number;
};

/**
 * Idempotent backfill and reconciliation of invoice versions for one case.
 * With apply, missing versions are inserted (source BACKFILL) and recorded
 * voids are applied; any conflict aborts before writing.
 */
export async function reconcileInvoiceVersions(
  tx: Prisma.TransactionClient,
  submissionId: string,
  apply: boolean,
): Promise<InvoiceVersionReport> {
  const expected = await expectedVersions(tx, submissionId);
  const actual = await tx.syntheticInvoiceVersion.findMany({
    where: { submissionId },
    orderBy: [{ stage: "asc" }, { version: "asc" }],
  });
  const report: InvoiceVersionReport = {
    missing: [],
    voidsMissing: [],
    conflicts: [],
    added: 0,
    voided: 0,
  };
  const pending: Expected[] = [];
  const voidable: Expected[] = [];
  for (const row of actual) {
    if (!expected.some((item) => item.invoiceId === row.invoiceId))
      report.conflicts.push({ stage: row.stage, version: row.version, reason: "NO_SOURCE" });
  }
  for (const item of expected) {
    const row = actual.find((candidate) => candidate.invoiceId === item.invoiceId);
    const slot = { stage: item.stage, version: item.version };
    if (!row) {
      report.missing.push(slot);
      pending.push(item);
      continue;
    }
    if (
      row.stage !== item.stage ||
      row.version !== item.version ||
      row.amountSen !== item.amountSen ||
      row.replacesInvoiceId !== item.replacesInvoiceId
    )
      report.conflicts.push({ ...slot, reason: "MISMATCH" });
    else if (row.voidedAt && !item.voidedAt)
      report.conflicts.push({ ...slot, reason: "VOID_WITHOUT_SOURCE" });
    else if (!row.voidedAt && item.voidedAt) {
      report.voidsMissing.push(slot);
      voidable.push(item);
    }
  }
  if (!apply || (!pending.length && !voidable.length)) return report;
  if (report.conflicts.length)
    fail(409, "Versi invois bercanggah. Tiada versi ditambah.");
  // Apply in version order: a void must precede the replacement's insert.
  const work = [...pending.map((item) => ({ item, insert: true })),
    ...voidable.map((item) => ({ item, insert: false }))]
    .sort((a, b) => a.item.stage - b.item.stage || a.item.version - b.item.version);
  for (const { item, insert } of work) {
    if (insert) {
      await tx.syntheticInvoiceVersion.create({
        data: { ...item, submissionId, source: "BACKFILL" },
      });
      report.added += 1;
    } else {
      await tx.syntheticInvoiceVersion.update({
        where: { invoiceId: item.invoiceId },
        data: {
          voidedAt: item.voidedAt,
          voidedBy: item.voidedBy,
          voidReason: item.voidReason,
        },
      });
      report.voided += 1;
    }
  }
  return report;
}

/** Brings a case's versions up to date before a live issue or void. */
async function current(tx: Prisma.TransactionClient, submissionId: string) {
  const report = await reconcileInvoiceVersions(tx, submissionId, true);
  if (report.conflicts.length)
    fail(409, "Versi invois bercanggah. Tindakan kewangan ditahan.");
}

export async function recordInvoiceVersion(
  tx: Prisma.TransactionClient,
  data: {
    submissionId: string;
    invoiceId: string;
    stage: 1 | 2;
    amountSen: number;
    expiresAt: Date | null;
    issuedBy: string | null;
    /** K10: the district that issued the invoice; kept across transfers. */
    issuingDistrict: string;
  },
) {
  await current(tx, data.submissionId);
  const latest = await tx.syntheticInvoiceVersion.findFirst({
    where: { submissionId: data.submissionId, stage: data.stage },
    orderBy: { version: "desc" },
  });
  await tx.syntheticInvoiceVersion.create({
    data: {
      ...data,
      version: (latest?.version ?? 0) + 1,
      replacesInvoiceId: latest?.invoiceId ?? null,
      issuedAt: new Date(),
      source: "LIVE",
    },
  });
}

export async function voidInvoiceVersion(
  tx: Prisma.TransactionClient,
  submissionId: string,
  data: { invoiceId: string; voidedBy: string; voidReason: string },
) {
  await current(tx, submissionId);
  await tx.syntheticInvoiceVersion.update({
    where: { invoiceId: data.invoiceId },
    data: { voidedAt: new Date(), voidedBy: data.voidedBy, voidReason: data.voidReason },
  });
}
