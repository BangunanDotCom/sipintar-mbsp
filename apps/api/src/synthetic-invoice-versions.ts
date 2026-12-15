import type { Prisma } from "@prisma/client";
import { fail } from "./auth.js";
import { mockInvoiceSchema, mockVoidSchema } from "./synthetic-billing.js";
import { financeData } from "./synthetic-store/finance.js";
import { asCore } from "./synthetic-store/pg-only.js";
import type { SyntheticCoreTx } from "./synthetic-store/types.js";

type Tx = SyntheticCoreTx | Prisma.TransactionClient;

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
  tx: SyntheticCoreTx,
  submissionId: string,
) {
  const events = await tx.audit.list(submissionId, [issued, voided], 2 * maxVersions + 1);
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
  const second = await financeData(tx).entries.slot(submissionId, 2, "INVOICE");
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
  transaction: Tx,
  submissionId: string,
  apply: boolean,
): Promise<InvoiceVersionReport> {
  const tx = asCore(transaction);
  const versions = financeData(tx).invoiceVersions;
  const expected = await expectedVersions(tx, submissionId);
  const actual = await versions.list(submissionId);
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
      await versions.insert({ ...item, submissionId, source: "BACKFILL" });
      report.added += 1;
    } else {
      await versions.void(item.invoiceId, {
        voidedAt: item.voidedAt,
        voidedBy: item.voidedBy,
        voidReason: item.voidReason,
      });
      report.voided += 1;
    }
  }
  return report;
}

/** Brings a case's versions up to date before a live issue or void. */
async function current(tx: SyntheticCoreTx, submissionId: string) {
  const report = await reconcileInvoiceVersions(tx, submissionId, true);
  if (report.conflicts.length)
    fail(409, "Versi invois bercanggah. Tindakan kewangan ditahan.");
}

export async function recordInvoiceVersion(
  transaction: Tx,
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
  const tx = asCore(transaction);
  const versions = financeData(tx).invoiceVersions;
  await current(tx, data.submissionId);
  const latest = await versions.latest(data.submissionId, data.stage);
  await versions.insert({
    ...data,
    version: (latest?.version ?? 0) + 1,
    replacesInvoiceId: latest?.invoiceId ?? null,
    issuedAt: new Date(),
    source: "LIVE",
  });
}

export async function voidInvoiceVersion(
  transaction: Tx,
  submissionId: string,
  data: { invoiceId: string; voidedBy: string; voidReason: string },
) {
  const tx = asCore(transaction);
  await current(tx, submissionId);
  await financeData(tx).invoiceVersions.void(data.invoiceId, {
    voidedAt: new Date(),
    voidedBy: data.voidedBy,
    voidReason: data.voidReason,
  });
}
