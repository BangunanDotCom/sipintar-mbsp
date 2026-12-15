// Contract: the finance group (invoice versions, journal, adjustments, waivers,
// recollections, simulated settlement) behaves identically on PostgreSQL and
// Oracle. Every case runs inside ONE store transaction that is rolled back:
// fixtures (officers, sessions, draft, submission) are created inside it, so
// nothing is committed and append-only/immutable rows never need cleanup.
// Fees are training-only; the settlement is an HMAC-signed synthetic event,
// never a real MBSPPay transaction.
// PostgreSQL runs when TEST_DATABASE_URL points at a migrated *_test database;
// Oracle runs only with ORACLE_LAB_OWNER_ENV/ORACLE_LAB_RUNTIME_ENV (isolated
// lab) and exercises the RUNTIME (least-privilege) account.
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parse } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SyntheticCoreTx, SyntheticStore } from "../apps/api/src/synthetic-store/types";
import { financeData } from "../apps/api/src/synthetic-store/finance";
import { recordSyntheticFinancialEntry } from "../apps/api/src/synthetic-financial-journal";
import {
  reconcileInvoiceVersions,
  recordInvoiceVersion,
  voidInvoiceVersion,
} from "../apps/api/src/synthetic-invoice-versions";
import { legacyFirstPayment, storeReconciliation } from "../apps/api/src/synthetic-portal-billing";
import { voidMockInvoice } from "../apps/api/src/synthetic-billing";
import {
  decideFinancialAdjustment,
  recordFinancialRecollection,
  recordFinancialWaiver,
  recollectionRejection,
  requestFinancialAdjustment,
  syntheticFinancialStatement,
  syntheticPaymentStanding,
} from "../apps/api/src/synthetic-financial-adjustments";
import { lockFinanceActor } from "../apps/api/src/synthetic-finance-officer";
import { MOCK_UNIT_FEE_SEN } from "../apps/api/src/synthetic-owner-policy";

type Role = "PPSK" | "KEWANGAN" | "PEGAWAI_KEWANGAN_KANAN" | "PEMOHON";
type Officer = { id: string; userId: string; activeRole: Role; csrfHash: string };
type Case = { submissionId: string; officers: Record<Role, Officer> };
type Raw = {
  /** Fixture insert of user + appointment + MFA session, and draft + submission. */
  officer(tx: SyntheticCoreTx, role: Role, district: string | null): Promise<Officer>;
  submission(tx: SyntheticCoreTx, actorId: string): Promise<string>;
  /** Direct attempts against append-only/immutable rows (must be rejected). */
  tamper: Record<string, (tx: SyntheticCoreTx, key: string) => Promise<unknown>>;
};

const rollback = Error("finance contract rollback");
const issued = "SYNTHETIC_PORTAL_INVOICE_ISSUED";
const voided = "SYNTHETIC_PORTAL_INVOICE_VOIDED";
const settledAction = "SYNTHETIC_PORTAL_INVOICE_SETTLED";

/** Runs one attempt behind a savepoint (a failed PG statement aborts the tx). */
async function attempt(tx: SyntheticCoreTx, operation: () => Promise<unknown>) {
  const exec = (sql: string) =>
    tx.pg ? tx.pg.$executeRawUnsafe(sql) : tx.oracle!.execute(sql);
  await exec("SAVEPOINT finance_contract");
  try {
    await operation();
  } catch (error) {
    await exec("ROLLBACK TO SAVEPOINT finance_contract");
    return error as { statusCode?: number; message?: string };
  }
  return undefined;
}

function contract(name: string, enabled: boolean, setup: () => Promise<{ store: SyntheticStore; raw: Raw; close(): Promise<void> }>) {
  describe.skipIf(!enabled)(`synthetic store finance contract — ${name}`, () => {
    let store: SyntheticStore;
    let raw: Raw;
    let close: () => Promise<void>;
    const touched: string[] = [];
    beforeAll(async () => {
      ({ store, raw, close } = await setup());
    }, 120_000);
    afterAll(async () => {
      await close?.();
    });

    /** Creates the case inside the store transaction, runs body, rolls back. */
    async function withCase(body: (tx: SyntheticCoreTx, c: Case) => Promise<void>) {
      await expect(
        store.transaction(async (tx) => {
          const officers = {
            PEMOHON: await raw.officer(tx, "PEMOHON", null),
            PPSK: await raw.officer(tx, "PPSK", "SPU"),
            KEWANGAN: await raw.officer(tx, "KEWANGAN", "SPU"),
            PEGAWAI_KEWANGAN_KANAN: await raw.officer(tx, "PEGAWAI_KEWANGAN_KANAN", "SPU"),
          };
          const submissionId = await raw.submission(tx, officers.PEMOHON.userId);
          touched.push(submissionId);
          await body(tx, { submissionId, officers });
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    }

    const invoice = (submissionId: string, unitId: string, expiresAt: number, id = randomUUID()) => ({
      id,
      caseId: "SYNTHETIC-CONTRACT-CASE",
      submissionId,
      officialReference: "SYNTHETIC-SYNTHETIC-CONTRACT-CASE",
      unitIds: [unitId],
      amountSen: MOCK_UNIT_FEE_SEN,
      currency: "MYR" as const,
      expiresAt,
    });

    it("issues, voids and reissues invoice versions immutably, then settles the replacement", async () => {
      await withCase(async (tx, { submissionId, officers }) => {
        const unitId = randomUUID();
        const ppsk = officers.PPSK;
        // Version 1 (already expired so it may be voided).
        const first = invoice(submissionId, unitId, Date.now() - 60_000);
        await recordSyntheticFinancialEntry(tx, { submissionId, invoiceId: first.id, stage: 1, event: "INVOICE", amountSen: first.amountSen });
        await recordInvoiceVersion(tx, { submissionId, invoiceId: first.id, stage: 1, amountSen: first.amountSen,
          expiresAt: new Date(first.expiresAt), issuedBy: ppsk.userId, issuingDistrict: "SPU" });
        await tx.audit.append({ actorId: ppsk.userId, activeRole: "PPSK", action: issued, target: submissionId, metadata: first });
        const ledger = await legacyFirstPayment(tx, submissionId);
        expect(ledger.invoices.map(({ id }) => id)).toEqual([first.id]);
        // Void (one-way), then the reissue supersedes it.
        const cancelled = voidMockInvoice(true, ledger, "Invois tamat tempoh latihan", Date.now());
        if (cancelled.status !== "VOIDED") throw Error(cancelled.status);
        await voidInvoiceVersion(tx, submissionId, { invoiceId: first.id, voidedBy: officers.KEWANGAN.userId, voidReason: cancelled.void.reason });
        await tx.audit.append({ actorId: officers.KEWANGAN.userId, activeRole: "KEWANGAN", action: voided, target: submissionId, metadata: cancelled.void });
        const second = invoice(submissionId, unitId, Date.now() + 3_600_000);
        await recordInvoiceVersion(tx, { submissionId, invoiceId: second.id, stage: 1, amountSen: second.amountSen,
          expiresAt: new Date(second.expiresAt), issuedBy: ppsk.userId, issuingDistrict: "SPU" });
        await tx.audit.append({ actorId: ppsk.userId, activeRole: "PPSK", action: issued, target: submissionId, metadata: second });

        const versions = await financeData(tx).invoiceVersions.list(submissionId);
        expect(versions).toMatchObject([
          { invoiceId: first.id, version: 1, replacesInvoiceId: null, voidReason: "Invois tamat tempoh latihan",
            voidedBy: officers.KEWANGAN.userId, source: "LIVE", issuingDistrict: "SPU", currency: "MYR" },
          { invoiceId: second.id, version: 2, replacesInvoiceId: first.id, voidedAt: null, source: "LIVE" },
        ]);
        expect(versions[0].voidedAt).toBeInstanceOf(Date);
        expect(await reconcileInvoiceVersions(tx, submissionId, false)).toEqual({
          missing: [], voidsMissing: [], conflicts: [], added: 0, voided: 0,
        });
        expect(await legacyFirstPayment(tx, submissionId)).toMatchObject({ invoices: [first, second], voids: [cancelled.void] });

        // Immutable history: no second void, no edit, no delete, no second active version.
        const versionsApi = financeData(tx).invoiceVersions;
        expect(await attempt(tx, () => versionsApi.void(first.id, { voidedAt: new Date(), voidedBy: ppsk.userId, voidReason: "Batal kali kedua" })))
          .toMatchObject({ message: expect.stringMatching(/append-only/) });
        expect(await attempt(tx, () => raw.tamper.versionAmount(tx, first.id))).toBeDefined();
        expect(await attempt(tx, () => raw.tamper.versionDelete(tx, first.id))).toBeDefined();
        expect(await attempt(tx, () => versionsApi.insert({ invoiceId: randomUUID(), submissionId, stage: 1, version: 3,
          amountSen: second.amountSen, replacesInvoiceId: second.id, issuedAt: new Date(), expiresAt: null,
          issuedBy: ppsk.userId, source: "LIVE" }))).toBeDefined();

        // Simulated (training) settlement of the replacement; the INVOICE slot keeps the original.
        const secret = randomBytes(32);
        const payload = JSON.stringify({ invoiceId: second.id, eventId: second.id, providerReference: `SYNTHETIC-${second.id}`,
          currency: "MYR", amountSen: second.amountSen, outcome: "SETTLED" });
        const signature = createHmac("sha256", secret).update(payload).digest("hex");
        const settled = await storeReconciliation(tx, submissionId, await legacyFirstPayment(tx, submissionId),
          payload, signature, secret, officers.KEWANGAN.userId, "KEWANGAN");
        expect(settled).toMatchObject({ result: "SETTLED", invoice: { id: second.id, status: "SETTLED" } });
        expect((await financeData(tx).entries.list(submissionId)).map(({ stage, event, invoiceId }) => ({ stage, event, invoiceId })))
          .toEqual([{ stage: 1, event: "INVOICE", invoiceId: first.id }, { stage: 1, event: "RECEIPT", invoiceId: second.id }]);
        expect(await tx.audit.list(submissionId, [settledAction], 5)).toHaveLength(1);
        // A settled version cannot be voided (database guard).
        expect(await attempt(tx, () => versionsApi.void(second.id, { voidedAt: new Date(), voidedBy: ppsk.userId, voidReason: "Batal selepas bayar" })))
          .toMatchObject({ message: expect.stringMatching(/settled invoice cannot be voided/) });
        // A forged callback is rejected before any write.
        expect(await attempt(tx, () => storeReconciliation(tx, submissionId, { invoices: [], settlements: [] }, payload, "0".repeat(64), secret, null)))
          .toMatchObject({ statusCode: 401 });
      });
    }, 60_000);

    it("appends journal entries once and rejects mismatched receipts and edits", async () => {
      await withCase(async (tx, { submissionId }) => {
        const invoiceId = randomUUID();
        await recordSyntheticFinancialEntry(tx, { submissionId, invoiceId, stage: 2, event: "INVOICE", amountSen: 12_345 });
        expect(await attempt(tx, () => recordSyntheticFinancialEntry(tx, { submissionId, invoiceId, stage: 2, event: "RECEIPT", amountSen: 12_344 })))
          .toMatchObject({ message: "Padanan lejar latihan tidak sepadan." });
        expect(await attempt(tx, () => recordSyntheticFinancialEntry(tx, { submissionId, invoiceId: randomUUID(), stage: 2, event: "INVOICE", amountSen: 12_345 })))
          .toBeDefined();
        await recordSyntheticFinancialEntry(tx, { submissionId, invoiceId, stage: 2, event: "RECEIPT", amountSen: 12_345 });
        const entries = await financeData(tx).entries.list(submissionId);
        expect(entries.map(({ event, amountSen }) => [event, amountSen])).toEqual([["INVOICE", 12_345], ["RECEIPT", 12_345]]);
        expect(entries[0].createdAt).toBeInstanceOf(Date);
        expect(await financeData(tx).entries.referencedElsewhere(randomUUID(), [{ invoiceId, event: "INVOICE" }]))
          .toEqual([{ invoiceId, event: "INVOICE" }]);
        expect(await attempt(tx, () => raw.tamper.entryAmount(tx, entries[0].id))).toBeDefined();
      });
    }, 60_000);

    it("enforces adjustment, recollection and waiver segregation of duties and authority", async () => {
      await withCase(async (tx, { submissionId, officers }) => {
        const as = (role: Role, actor: Role = role) => ({ userId: officers[actor].userId, role });
        const amountSen = 10_000;
        const invoiceId = randomUUID();
        await recordSyntheticFinancialEntry(tx, { submissionId, invoiceId, stage: 1, event: "INVOICE", amountSen });
        await recordSyntheticFinancialEntry(tx, { submissionId, invoiceId, stage: 1, event: "RECEIPT", amountSen });

        // K15 authority: appointment, district and permission are checked at database time.
        await lockFinanceActor(tx, { operator: officers.KEWANGAN, role: "KEWANGAN", district: "SPU" });
        for (const denied of [
          () => lockFinanceActor(tx, { operator: officers.KEWANGAN, role: "KEWANGAN", district: "SPT" }),
          () => lockFinanceActor(tx, { operator: officers.KEWANGAN, role: "PEGAWAI_KEWANGAN_KANAN", district: "SPU" }),
          () => lockFinanceActor(tx, { operator: { ...officers.KEWANGAN, csrfHash: "0".repeat(64) }, role: "KEWANGAN", district: "SPU" }),
          () => tx.assertStaffAuthority(officers.KEWANGAN, "finance.waiver.approve"),
        ])
          expect(await attempt(tx, denied)).toMatchObject({ statusCode: 403 });

        // Adjustment: applicant requests, KEWANGAN reviews, PPSK reverses.
        const requestId = randomUUID();
        await requestFinancialAdjustment(tx, submissionId, { userId: officers.PEMOHON.userId, activeRole: "PEMOHON" },
          { requestId, stage: 1, kind: "REFUND", amountSen, reason: "Bayaran latihan berganda" });
        expect(await attempt(tx, () => decideFinancialAdjustment(tx, submissionId, as("PPSK"), { requestId, action: "REVIEW", reason: "Semakan peranan salah" })))
          .toMatchObject({ statusCode: 403 });
        await decideFinancialAdjustment(tx, submissionId, as("KEWANGAN"), { requestId, action: "REVIEW", reason: "Resit disemak" });
        expect(await attempt(tx, () => decideFinancialAdjustment(tx, submissionId, as("PPSK", "KEWANGAN"), { requestId, action: "APPROVE", reason: "Lulus sendiri" })))
          .toMatchObject({ statusCode: 403 });
        const reversed = await decideFinancialAdjustment(tx, submissionId, as("PPSK"), { requestId, action: "APPROVE", reason: "Pembalikan diluluskan" });
        expect(reversed.balances).toMatchObject([{ stage: 1, reversedSen: amountSen, netSettledSen: 0, outstandingSen: amountSen, fullyReversed: true }]);
        expect((await syntheticPaymentStanding(tx, submissionId)).unresolvedFullReversal).toEqual([1]);

        // K21 recollection: PPSK issues, a different KEWANGAN officer settles.
        const recollectionId = randomUUID();
        const issue = { action: "ISSUE" as const, recollectionId, stage: 1 as const, amountSen: 4_000, reason: "Kutipan semula sebahagian" };
        expect(await attempt(tx, () => recordFinancialRecollection(tx, submissionId, as("KEWANGAN"), issue))).toMatchObject({ statusCode: 403 });
        await recordFinancialRecollection(tx, submissionId, as("PPSK"), issue);
        expect(await attempt(tx, () => recordFinancialRecollection(tx, submissionId, as("KEWANGAN", "PPSK"), { action: "SETTLE", recollectionId })))
          .toMatchObject({ statusCode: 403 });
        const recollected = await recordFinancialRecollection(tx, submissionId, as("KEWANGAN"), { action: "SETTLE", recollectionId });
        expect(recollected.recollections).toMatchObject([{ recollectionId, status: "SETTLED", amountSen: 4_000, issuingDistrict: "SPU" }]);
        expect(recollected.balances[0]).toMatchObject({ recollectedSen: 4_000, outstandingSen: 6_000 });

        // K14/K21 waiver of the remainder: PPSK proposes, KEWANGAN reviews, the authorised officer approves.
        const proposed = await recordFinancialWaiver(tx, submissionId, as("PPSK"), { action: "PROPOSE", stage: 1, reason: "Pengecualian baki latihan" });
        const waiverId = proposed.waivers[0].waiverId;
        expect(proposed.waivers[0]).toMatchObject({ amountSen: 6_000, status: "PROPOSED" });
        expect(await attempt(tx, () => recordFinancialWaiver(tx, submissionId, as("KEWANGAN"), { action: "APPROVE", waiverId, reason: "Kelulusan tanpa kuasa" })))
          .toMatchObject({ statusCode: 403 });
        await recordFinancialWaiver(tx, submissionId, as("KEWANGAN"), { action: "REVIEW", waiverId, reason: "Disemak kewangan" });
        expect(await attempt(tx, () => recordFinancialWaiver(tx, submissionId, as("PEGAWAI_KEWANGAN_KANAN", "KEWANGAN"), { action: "APPROVE", waiverId, reason: "Lulus sendiri" })))
          .toMatchObject({ statusCode: 403 });
        const approved = await recordFinancialWaiver(tx, submissionId, as("PEGAWAI_KEWANGAN_KANAN"), { action: "APPROVE", waiverId, reason: "Diluluskan pegawai berkuasa" });
        expect(approved.waivers[0]).toMatchObject({ status: "APPROVED", amountSen: 6_000 });
        expect(approved.balances[0]).toMatchObject({ waivedSen: 6_000, recollectedSen: 4_000, outstandingSen: 0, fullyReversed: false });
        expect(await syntheticPaymentStanding(tx, submissionId)).toMatchObject({ pending: false, unresolvedFullReversal: [] });
        expect((await syntheticFinancialStatement(tx, submissionId)).requests).toMatchObject([{ requestId, status: "REVERSAL" }]);

        // Append-only journals reject edits and deletes.
        expect(await attempt(tx, () => raw.tamper.adjustmentReason(tx, requestId))).toBeDefined();
        expect(await attempt(tx, () => raw.tamper.recollectionDelete(tx, recollectionId))).toBeDefined();
        // A settled recollection cannot also be cancelled (database guard).
        const [receipt] = await financeData(tx).entries.receipts(submissionId);
        const doubleClose = await attempt(tx, () => financeData(tx).recollections.append({ id: randomUUID(), recollectionId, submissionId, stage: 1,
          receiptId: receipt.id, event: "CANCELLED",
          amountSen: 4_000, actorId: officers.KEWANGAN.userId, activeRole: "KEWANGAN", reason: "Batal selepas selesai" }));
        expect(doubleClose).toBeDefined();
        // The route maps the database rejection to 409 on both providers.
        expect(() => recollectionRejection(doubleClose)).toThrow(expect.objectContaining({ statusCode: 409 }));
      });
    }, 60_000);

    it("leaves no rows behind after rollback", async () => {
      expect(touched.length).toBeGreaterThan(0);
      await store.transaction(async (tx) => {
        for (const id of touched) {
          expect(await tx.submissions.lock(id)).toBe(false);
          expect(await financeData(tx).entries.list(id)).toEqual([]);
          expect(await financeData(tx).invoiceVersions.list(id)).toEqual([]);
          expect(await financeData(tx).adjustments.list(id, 5)).toEqual([]);
          expect(await financeData(tx).recollections.list(id, 5)).toEqual([]);
          expect(await tx.audit.list(id, [issued, voided, settledAction, "SYNTHETIC_FINANCIAL_ADJUSTMENT",
            "SYNTHETIC_FINANCIAL_WAIVER", "SYNTHETIC_FINANCIAL_RECOLLECTION"], 5)).toEqual([]);
        }
      });
    });
  });
}

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

const pgUrl = process.env.TEST_DATABASE_URL ?? "";
const pgEnabled = pgUrl !== "" && /_test$/.test(new URL(pgUrl).pathname);
contract("postgres", pgEnabled, async () => {
  const { db } = await import("../apps/api/src/core");
  const { postgresCoreStore } = await import("../apps/api/src/synthetic-store/postgres");
  const pg = (tx: SyntheticCoreTx) => tx.pg!;
  return {
    store: postgresCoreStore,
    close: () => db.$disconnect(),
    raw: {
      async officer(tx, role, district) {
        const userId = randomUUID();
        const csrf = randomUUID();
        const id = sha(randomUUID());
        const applicant = role === "PEMOHON";
        await pg(tx).user.create({ data: { id: userId, name: `Kontrak Kewangan ${role}`, email: `fin-${userId}@example.test`,
          phone: "0100000000", kind: applicant ? "APPLICANT" : "OFFICER", emailVerified: true } });
        await pg(tx).userRoleAssignment.create({ data: { userId, roleId: role, districtId: district, reference: "FINANCE CONTRACT" } });
        await pg(tx).session.create({ data: { id, userId, activeRole: role, mfaVerified: true, csrfHash: sha(csrf),
          expiresAt: new Date(Date.now() + 3_600_000) } });
        return { id, userId, activeRole: role, csrfHash: sha(csrf) };
      },
      async submission(tx, actorId) {
        const draft = await pg(tx).applicationDraft.create({ data: { initiatedByUserId: actorId, capacity: "INDIVIDUAL",
          officialApplicantUserId: actorId, initiatorSnapshot: {}, applicantSnapshot: {} } });
        const row = await pg(tx).syntheticSubmission.create({ data: { draftId: draft.id, draftVersion: 1, key: randomUUID(),
          actorId, declarationVersion: "contract", policyVersion: "contract", snapshot: { districtId: "SPU" } } });
        return row.id;
      },
      tamper: {
        versionAmount: (tx, key) => pg(tx).$executeRaw`UPDATE synthetic_invoice_versions SET "amountSen" = 1 WHERE "invoiceId" = ${key}`,
        versionDelete: (tx, key) => pg(tx).$executeRaw`DELETE FROM synthetic_invoice_versions WHERE "invoiceId" = ${key}`,
        entryAmount: (tx, key) => pg(tx).$executeRaw`UPDATE synthetic_financial_entries SET "amountSen" = 1 WHERE id = ${key}`,
        adjustmentReason: (tx, key) => pg(tx).$executeRaw`UPDATE synthetic_financial_adjustments SET reason = 'Diubah suai' WHERE "requestId" = ${key}`,
        recollectionDelete: (tx, key) => pg(tx).$executeRaw`DELETE FROM synthetic_recollection_entries WHERE "recollectionId" = ${key}`,
      },
    },
  };
});

const ownerFile = process.env.ORACLE_LAB_OWNER_ENV;
const runtimeFile = process.env.ORACLE_LAB_RUNTIME_ENV;
contract("oracle", Boolean(ownerFile && runtimeFile), async () => {
  const { oracleConfig } = await import("../apps/api/src/oracle/config");
  const { createOraclePool } = await import("../apps/api/src/oracle/pool");
  const { oracleTable, timestamp } = await import("../apps/api/src/oracle/query");
  const { oracleCoreStore } = await import("../apps/api/src/synthetic-store/oracle");
  const { useOracleFinanceStore } = await import("../apps/api/src/synthetic-store/finance");
  const runtime = await createOraclePool(oracleConfig(parse(await readFile(runtimeFile!)), "runtime"));
  useOracleFinanceStore(runtime);
  const t = (name: `STL_${string}`) => oracleTable(runtime, name);
  const exec = (tx: SyntheticCoreTx, sql: string, binds: Record<string, unknown>) =>
    tx.oracle!.execute(sql, binds as never);
  return {
    store: oracleCoreStore(runtime),
    close: () => runtime.close(),
    raw: {
      async officer(tx, role, district) {
        const userId = randomUUID();
        const csrf = randomUUID();
        const id = sha(randomUUID());
        const applicant = role === "PEMOHON";
        await exec(tx, `INSERT INTO ${t("STL_USERS")} (ID, NAME, EMAIL, PHONE, KIND, STATUS, EMAIL_VERIFIED, UPDATED_AT)
          VALUES (:userId, :name, :email, '0100000000', :kind, 'ACTIVE', 1, SYSTIMESTAMP)`,
        { userId, name: `Kontrak Kewangan ${role}`, email: `fin-${userId}@example.test`, kind: applicant ? "APPLICANT" : "OFFICER" });
        await exec(tx, `INSERT INTO ${t("STL_USER_ROLE_ASSIGNMENTS")} (ID, USER_ID, ROLE_ID, DISTRICT_ID, REFERENCE)
          VALUES (:id, :userId, :role, :district, 'FINANCE CONTRACT')`, { id: randomUUID(), userId, role, district });
        await exec(tx, `INSERT INTO ${t("STL_SESSIONS")} (ID, USER_ID, ACTIVE_ROLE, MFA_VERIFIED, CSRF_HASH, EXPIRES_AT)
          VALUES (:id, :userId, :role, 1, :csrfHash, :expiresAt)`,
        { id, userId, role, csrfHash: sha(csrf), expiresAt: timestamp(new Date(Date.now() + 3_600_000)) });
        return { id, userId, activeRole: role, csrfHash: sha(csrf) };
      },
      async submission(tx, actorId) {
        const draftId = randomUUID();
        const submissionId = randomUUID();
        await exec(tx, `INSERT INTO ${t("STL_APPLICATION_DRAFTS")} (ID, INITIATED_BY_USER_ID, CAPACITY, OFFICIAL_APPLICANT_USER_ID,
          INITIATOR_SNAPSHOT, APPLICANT_SNAPSHOT, UPDATED_AT) VALUES (:draftId, :actorId, 'INDIVIDUAL', :actorId, '{}', '{}', SYSTIMESTAMP)`,
        { draftId, actorId });
        await exec(tx, `INSERT INTO ${t("STL_SYNTHETIC_SUBMISSIONS")} (ID, DRAFT_ID, DRAFT_VERSION, KEY, ACTOR_ID, DECLARATION_VERSION,
          POLICY_VERSION, SNAPSHOT) VALUES (:submissionId, :draftId, 1, :key, :actorId, 'contract', 'contract', '{"districtId":"SPU"}')`,
        { submissionId, draftId, key: randomUUID(), actorId });
        return submissionId;
      },
      tamper: {
        versionAmount: (tx, key) => exec(tx, `UPDATE ${t("STL_SYNTHETIC_INVOICE_VERSIONS")} SET AMOUNT_SEN=1 WHERE INVOICE_ID=:key`, { key }),
        versionDelete: (tx, key) => exec(tx, `DELETE FROM ${t("STL_SYNTHETIC_INVOICE_VERSIONS")} WHERE INVOICE_ID=:key`, { key }),
        entryAmount: (tx, key) => exec(tx, `UPDATE ${t("STL_SYNTH_FINANCIAL_ENTRIES")} SET AMOUNT_SEN=1 WHERE ID=:key`, { key }),
        adjustmentReason: (tx, key) => exec(tx, `UPDATE ${t("STL_SYNTH_FIN_ADJUSTMENTS")} SET REASON='Diubah suai' WHERE REQUEST_ID=:key`, { key }),
        recollectionDelete: (tx, key) => exec(tx, `DELETE FROM ${t("STL_SYNTH_RECOLLECTIONS")} WHERE RECOLLECTION_ID=:key`, { key }),
      },
    },
  };
});
