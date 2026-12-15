import { reviewData } from "./synthetic-store/review.js";
import { syntheticAuthorizedDraft } from "./synthetic-store/delegation.js";
import { portalData } from "./synthetic-store/portal.js";
import { syntheticTransaction, syntheticAuth } from "./synthetic-store/registry.js";
import { enqueueCaseReminder } from "./training-case-reminders.js";
import { trainingRemindersEnabled } from "./training-reminders.js";
import { recordSyntheticFinancialEntry } from "./synthetic-financial-journal.js";
import { recordInvoiceVersion, voidInvoiceVersion } from "./synthetic-invoice-versions.js";
import { createHmac, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { asCore, requirePg } from "./synthetic-store/pg-only.js";
import type { SyntheticCoreTx } from "./synthetic-store/types.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { applicant } from "./application-drafts.js";
import { requireSyntheticSnapshotAuthority } from "./synthetic-submissions.js";
import { fail, session } from "./auth.js";
import {
  lockFinanceCase,
  syntheticFinanceAssignment,
  syntheticFinanceOfficer,
} from "./synthetic-finance-officer.js";
import {
  activeMockInvoice,
  callbackSchema,
  issueMockInvoice,
  maxMockReissues,
  mockInvoiceSchema,
  mockVoidSchema,
  reconcileMockCallback,
  verifyMockCallback,
  voidMockInvoice,
  type MockLedger,
} from "./synthetic-billing.js";
import {
  loadSyntheticReview,
  lockSyntheticOfficer,
  lockSyntheticReview,
  requireCurrentSyntheticEvidence,
  syntheticReviewOfficer,
} from "./synthetic-portal-review.js";

const issued = "SYNTHETIC_PORTAL_INVOICE_ISSUED";
const settled = "SYNTHETIC_PORTAL_INVOICE_SETTLED";
const voided = "SYNTHETIC_PORTAL_INVOICE_VOIDED";
const params = z.strictObject({ id: z.uuid() });
const billingBody = z.discriminatedUnion("action", [
  z.strictObject({ action: z.enum(["ISSUE", "SIMULATE_SETTLEMENT"]) }),
  z.strictObject({
    action: z.literal("VOID"),
    reason: z.string().trim().min(5).max(500),
  }),
]);
const callbackBody = z.strictObject({ payload: z.string().max(4096) });
const minute = 60_000;
// Original + reissues, one void per superseded invoice, one receipt.
const maxEvents = 2 * (maxMockReissues + 1) + 1;

/**
 * Rebuilds the stage-1 ledger from the immutable audit log, oldest first.
 * K05: every invoice except the latest must have been voided after expiry,
 * and at most one receipt may exist, for the latest (non-voided) invoice.
 * The reminder worker's scoped view (outboxId) cannot read void events, so
 * there the chain is only checked for receipt placement.
 */
export async function legacyFirstPayment(
  transaction: SyntheticCoreTx | Prisma.TransactionClient,
  id: string,
  outboxId?: string,
) {
  const tx = asCore(transaction);
  // The reminder worker's scoped view is a PostgreSQL function (outbox scope);
  // its Oracle counterpart belongs to the reminders port.
  const events = outboxId
    ? await requirePg(tx, "lejar peringatan latihan").$queryRaw<
        { action: string; metadata: Prisma.JsonValue; createdAt: Date }[]
      >`
        SELECT action, metadata, "createdAt"
        FROM public.staylink_outbox_claimed_events(${outboxId}::text)
        WHERE action IN (${issued}, ${settled})
        ORDER BY "createdAt", id LIMIT ${maxEvents + 1}`
    : await tx.audit.list(id, [issued, settled, voided], maxEvents + 1);
  const invoices = events
    .filter((row) => row.action === issued)
    .map((row) => mockInvoiceSchema.safeParse(row.metadata));
  const receipts = events
    .filter((row) => row.action === settled)
    .map((row) => callbackSchema.safeParse(row.metadata));
  const voids = events
    .filter((row) => row.action === voided)
    .map((row) => mockVoidSchema.safeParse(row.metadata));
  if (
    events.length > maxEvents ||
    invoices.length > maxMockReissues + 1 ||
    receipts.length > 1 ||
    invoices.some((item) => !item.success || item.data.submissionId !== id) ||
    receipts.some((item) => !item.success) ||
    voids.some((item) => !item.success)
  )
    fail(409, "Sejarah lejar sintetik tidak konsisten.");
  const issuedRows = invoices.map((item) => item.data!);
  const voidRows = voids.map((item) => item.data!);
  const ids = issuedRows.map((row) => row.id);
  const last = issuedRows.at(-1);
  if (
    new Set(ids).size !== ids.length ||
    issuedRows.some(
      (row) =>
        row.caseId !== issuedRows[0].caseId ||
        row.unitIds.join() !== issuedRows[0].unitIds.join() ||
        row.amountSen !== issuedRows[0].amountSen,
    ) ||
    new Set(voidRows.map((row) => row.invoiceId)).size !== voidRows.length ||
    voidRows.some((row) => {
      const invoice = issuedRows.find((item) => item.id === row.invoiceId);
      return !invoice || row.voidedAt < invoice.expiresAt;
    }) ||
    (!outboxId &&
      issuedRows
        .slice(0, -1)
        .some((row) => !voidRows.some((item) => item.invoiceId === row.id)))
  )
    fail(409, "Rantaian pembatalan invois sintetik tidak konsisten.");
  const receipt = receipts[0]?.data;
  if (
    receipt &&
    (!last ||
      receipt.invoiceId !== last.id ||
      receipt.eventId !== last.id ||
      receipt.amountSen !== last.amountSen ||
      receipt.providerReference !== `SYNTHETIC-${last.id}` ||
      voidRows.some((row) => row.invoiceId === last.id))
  )
    fail(409, "Padanan lejar sintetik tidak konsisten.");
  return {
    invoices: issuedRows,
    settlements: receipt ? [receipt] : [],
    voids: voidRows,
    issuedAt: events.find((event) => event.action === issued)?.createdAt,
    settledAt: events.find((event) => event.action === settled)?.createdAt,
  };
}

export async function firstPaymentSettled(
  tx: SyntheticCoreTx | Prisma.TransactionClient,
  id: string,
) {
  return (await legacyFirstPayment(tx, id)).settlements.length === 1;
}

function invoiceStatus(
  ledger: MockLedger,
  invoice: MockLedger["invoices"][number],
  now: number,
) {
  return ledger.settlements.some((row) => row.invoiceId === invoice.id)
    ? ("SETTLED" as const)
    : (ledger.voids ?? []).some((row) => row.invoiceId === invoice.id)
      ? ("VOIDED" as const)
      : now >= invoice.expiresAt
        ? ("EXPIRED" as const)
        : ("ISSUED" as const);
}

function invoiceView(ledger: MockLedger) {
  const invoice = ledger.invoices.at(-1);
  if (!invoice) return { invoice: null, history: [] };
  const now = Date.now();
  const receipt = ledger.settlements.find((row) => row.invoiceId === invoice.id);
  return {
    invoice: {
      id: invoice.id,
      unitCount: invoice.unitIds.length,
      amountSen: invoice.amountSen,
      currency: invoice.currency,
      expiresAt: invoice.expiresAt,
      status: invoiceStatus(ledger, invoice, now),
      providerReference: receipt?.providerReference ?? null,
    },
    history: ledger.invoices.map((row) => ({
      id: row.id,
      amountSen: row.amountSen,
      expiresAt: row.expiresAt,
      status: invoiceStatus(ledger, row, now),
      voidReason:
        (ledger.voids ?? []).find((item) => item.invoiceId === row.id)
          ?.reason ?? null,
    })),
  };
}

/**
 * Verifies and records a simulated (training) settlement callback. No real
 * MBSPPay transaction is made: the payload is an HMAC-signed synthetic event.
 */
export async function storeReconciliation(
  transaction: SyntheticCoreTx | Prisma.TransactionClient,
  id: string,
  ledger: MockLedger,
  payload: string,
  signature: string,
  secret: Buffer,
  actorId: string | null,
  activeRole: string | null = actorId ? "PPSK" : null,
) {
  const tx = asCore(transaction);
  const verified = verifyMockCallback(payload, signature, secret);
  if (verified.status !== "VERIFIED") fail(401, "Callback sintetik tidak sah.");
  const invoice = ledger.invoices.find(
    (row) => row.id === verified.event.invoiceId,
  );
  if (
    !invoice ||
    verified.event.eventId !== invoice.id ||
    verified.event.providerReference !== `SYNTHETIC-${invoice.id}`
  )
    fail(409, "Rujukan callback sintetik tidak sepadan.");
  const result = reconcileMockCallback(
    true,
    ledger,
    payload,
    signature,
    secret,
    Date.now(),
  );
  if (result.status === "VOIDED")
    fail(409, "Invois sintetik telah dibatalkan. Gunakan invois ganti.");
  if (result.status === "DUPLICATE_PAYMENT")
    fail(409, "Bayaran peringkat pertama telah direkodkan. Bayaran berganda ditolak.");
  if (result.status !== "REPLAY" && result.status !== "SETTLED")
    fail(409, "Padanan atau tempoh invois sintetik tidak sah.");
  if (result.status === "SETTLED") {
    const receipt = result.ledger.settlements.at(-1)!;
    const original = ledger.invoices[0].id;
    await recordSyntheticFinancialEntry(
      tx,
      {
        submissionId: id,
        invoiceId: receipt.invoiceId,
        stage: 1,
        event: "RECEIPT",
        amountSen: receipt.amountSen,
      },
      receipt.invoiceId === original ? undefined : original,
    );
    await tx.audit.append({
      actorId,
      activeRole,
      action: settled,
      target: id,
      metadata: receipt,
    });
  }
  return { ...invoiceView(result.ledger), result: result.status };
}

export async function syntheticBillingRoutes(
  portal: FastifyInstance,
  options: { ttlMinutes: number; policyVersion: string },
) {
  const configured = process.env.STAYLINK_SYNTHETIC_CALLBACK_KEY;
  if (!configured || !/^[a-f0-9]{64}$/.test(configured)) return;
  const secret = Buffer.from(configured, "hex");


  async function collect(
    tx: SyntheticCoreTx,
    id: string,
    ledger: MockLedger,
    body: z.infer<typeof billingBody>,
    actor: { userId: string; role: string },
  ) {
    if (body.action === "VOID") {
      const output = voidMockInvoice(true, ledger, body.reason, Date.now());
      if (output.status === "NOT_EXPIRED")
        fail(409, "Hanya invois yang telah tamat tempoh boleh dibatalkan.");
      if (output.status === "ALREADY_SETTLED")
        fail(409, "Invois yang telah dijelaskan tidak boleh dibatalkan.");
      if (output.status !== "VOIDED")
        fail(409, "Tiada invois aktif untuk dibatalkan.");
      // K11: the structured version is voided (one-way) before the audit event.
      await voidInvoiceVersion(tx, id, {
        invoiceId: output.void.invoiceId,
        voidedBy: actor.userId,
        voidReason: output.void.reason,
      });
      await asCore(tx).audit.append({
        actorId: actor.userId,
        activeRole: actor.role,
        action: voided,
        target: id,
        metadata: output.void,
      });
      return { ...invoiceView(output.ledger), result: output.status };
    }
    const invoice = activeMockInvoice(ledger);
    if (!invoice) fail(409, "Jana invois sintetik dahulu.");
    const payload = JSON.stringify({
      invoiceId: invoice.id,
      eventId: invoice.id,
      providerReference: `SYNTHETIC-${invoice.id}`,
      currency: invoice.currency,
      amountSen: invoice.amountSen,
      outcome: "SETTLED",
    });
    const signature = createHmac("sha256", secret)
      .update(payload)
      .digest("hex");
    const reconciled = await storeReconciliation(
      tx,
      id,
      ledger,
      payload,
      signature,
      secret,
      actor.userId,
      actor.role,
    );
    return reconciled;
  }

  portal.get("/drafts/:id/billing", async (req) => {
    const { userId } = await applicant(req, syntheticAuth());
    const { id } = params.parse(req.params);
    return syntheticTransaction(
      async (tx) => {
        await syntheticAuthorizedDraft(tx, userId, id);
        // The live (uncorrected) submission of the draft.
        const latest = await portalData(tx).submissions.latest(id);
        const row = latest && (await reviewData(tx).review.current(latest.id));
        if (row) await requireSyntheticSnapshotAuthority(tx, row);
        return row
          ? invoiceView(await legacyFirstPayment(tx, row.id))
          : { invoice: null };
      },
      { isolationLevel: "RepeatableRead" },
    );
  });

  portal.get("/reviews/:id/billing", async (req) => {
    const { id } = params.parse(req.params);
    if ((await session(req, true, syntheticAuth())).activeRole === "KEWANGAN") {
      const finance = await syntheticFinanceOfficer(req);
      return syntheticTransaction(async (tx) => {
        const { state } = await lockFinanceCase(tx, id, finance, {
          forWrite: false,
        });
        if (state.status !== "REGISTERED")
          fail(404, "Tugasan sintetik tidak ditemui.");
        return {
          ...invoiceView(await legacyFirstPayment(tx, id)),
          collector: "KEWANGAN",
        };
      });
    }
    const officer = await syntheticReviewOfficer(req);
    return syntheticTransaction(async (tx) => {
      await lockSyntheticReview(tx, id, officer);
      return {
        ...invoiceView(await legacyFirstPayment(tx, id)),
        collector: syntheticFinanceAssignment() ? "KEWANGAN" : "PPSK",
      };
    });
  });

  portal.post("/reviews/:id/billing", { bodyLimit: 1024 }, async (req) => {
    const { id } = params.parse(req.params);
    const body = billingBody.parse(req.body);
    const { action } = body;
    // K06: with a Finance appointment, PPSK only issues; Finance collects
    // and voids. Without one (non-sandbox hosts) PPSK keeps every action.
    const segregated = syntheticFinanceAssignment() !== null;
    if (segregated && action !== "ISSUE") {
      if ((await session(req, true, syntheticAuth())).activeRole !== "KEWANGAN")
        fail(403, "Tindakan kutipan latihan memerlukan Pegawai Kewangan.");
      const finance = await syntheticFinanceOfficer(req);
      return syntheticTransaction(async (tx) => {
        const { state } = await lockFinanceCase(tx, id, finance);
        if (state.status !== "REGISTERED")
          fail(409, "Daftar keputusan sintetik dahulu.");
        const ledger = await legacyFirstPayment(tx, id);
        const result = await collect(tx, id, ledger, body, {
          userId: finance.operator.userId,
          role: finance.role,
        });
        await lockFinanceCase(tx, id, finance, { forWrite: false });
        return result;
      });
    }
    const officer = await syntheticReviewOfficer(req);
    if (officer.role !== "PPSK")
      fail(403, "Tindakan kewangan latihan memerlukan PPSK.");
    return syntheticTransaction(async (tx) => {
      const { state, snapshot } = await lockSyntheticReview(tx, id, officer);
      const ledger = await legacyFirstPayment(tx, id);
      if (state.status !== "REGISTERED")
        fail(409, "Daftar keputusan sintetik dahulu.");
      if (action === "ISSUE") {
        if (!ledger.invoices.length)
          await requireCurrentSyntheticEvidence(
            tx,
            state.caseId,
            snapshot.evidence,
          );
        const now = Date.now();
        const output = issueMockInvoice(
          true,
          ledger,
          state,
          { submissionId: id, unitIds: snapshot.units.map((unit) => unit.id) },
          randomUUID(),
          now + options.ttlMinutes * minute,
          now,
        );
        if (output.status === "EXPIRED_NOT_VOIDED")
          fail(409, "Invois sintetik telah tamat tempoh. Batalkan dengan sebab sebelum invois ganti dijana.");
        if (output.status === "ALREADY_SETTLED")
          fail(409, "Bayaran peringkat pertama telah direkodkan. Invois baharu tidak dijana.");
        if (output.status === "REISSUE_LIMIT")
          fail(409, "Had penjanaan semula invois sintetik telah dicapai.");
        if (output.status !== "ISSUED" && output.status !== "REPLAY")
          fail(409, "Invois sintetik tidak dapat dijana.");
        const reissue = ledger.invoices.length > 0;
        if (output.status === "ISSUED" && !reissue) {
          // The journal keeps one immutable INVOICE row per stage; a reissue
          // is recorded only in the append-only audit log (K05).
          await recordSyntheticFinancialEntry(tx, {
            submissionId:id, invoiceId:output.invoice.id, stage:1, event:"INVOICE", amountSen:output.invoice.amountSen,
          });
        }
        if (output.status === "ISSUED") {
          // K11: durable version row (original or replacement of the voided
          // version) before the audit event it is projected from.
          await recordInvoiceVersion(tx, {
            submissionId: id,
            invoiceId: output.invoice.id,
            stage: 1,
            amountSen: output.invoice.amountSen,
            expiresAt: new Date(output.invoice.expiresAt),
            issuedBy: officer.operator.userId,
            issuingDistrict: officer.district,
          });
          await asCore(tx).audit.append({
            actorId: officer.operator.userId,
            activeRole: officer.role,
            action: issued,
            target: id,
            metadata: {
              ...output.invoice,
              policyVersion: options.policyVersion,
              unitIds: [...output.invoice.unitIds],
            },
          });
        }
        if (output.status === "ISSUED" && trainingRemindersEnabled()) {
          await enqueueCaseReminder(tx, id, "CASE_FIRST_PAYMENT", {
            ...(reissue ? { key: output.invoice.id } : {}),
            context: { reference: output.invoice.id },
            availableAt: new Date(output.invoice.expiresAt),
          });
        }
        await lockSyntheticOfficer(tx, officer);
        return { ...invoiceView(output.ledger), result: output.status };
      }
      const reconciled = await collect(tx, id, ledger, body, {
        userId: officer.operator.userId,
        role: officer.role,
      });
      await lockSyntheticOfficer(tx, officer);
      return reconciled;
    });
  });

  portal.post("/callbacks/payment/:id", { bodyLimit: 8192 }, async (req) => {
    const { id } = params.parse(req.params);
    const { payload } = callbackBody.parse(req.body);
    const signature = req.headers["x-staylink-synthetic-signature"];
    if (
      typeof signature !== "string" ||
      verifyMockCallback(payload, signature, secret).status !== "VERIFIED"
    )
      fail(401, "Callback sintetik tidak sah.");
    return syntheticTransaction(async (tx) => {
      await asCore(tx).submissions.lock(id);
      const row = await reviewData(asCore(tx)).review.current(id);
      if (!row) fail(404, "Serahan sintetik tidak ditemui.");
      await requireSyntheticSnapshotAuthority(tx, row);
      const { state } = await loadSyntheticReview(tx, row);
      if (state.status !== "REGISTERED")
        fail(409, "Keputusan sintetik belum didaftarkan.");
      return storeReconciliation(
        tx,
        id,
        await legacyFirstPayment(tx, id),
        payload,
        signature,
        secret,
        null,
      );
    });
  });
}
