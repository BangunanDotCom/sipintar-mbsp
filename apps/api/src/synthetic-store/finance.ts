// Finance group data access for the synthetic (training) billing, invoice
// versions, journal, adjustments, waivers and recollections. Business rules
// (K05/K06/K11/K14/K21/K22) stay in the synthetic-*.ts modules; this file only
// supplies the same transaction-scoped reads and append-only writes on
// PostgreSQL (the Prisma calls the modules used before, unchanged) and Oracle
// (STL_* tables, owner-qualified, runtime least-privilege grants). Database
// guard triggers (append-only journals, one-way void, one active invoice per
// stage, recollection guard) remain the last line of defence on both.
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { Connection } from "oracledb";
import { fail } from "../auth.js";
import type { OraclePool } from "../oracle/pool.js";
import { oracleTable, queryRows, timestamp } from "../oracle/query.js";
import { byProvider } from "./pg-only.js";
import type { SyntheticCoreTx } from "./types.js";

export type FinancialEntryRow = {
  id: string;
  submissionId: string;
  invoiceId: string;
  stage: number;
  event: string;
  amountSen: number;
  createdAt: Date;
};
export type FinancialEntryWrite = {
  submissionId: string;
  invoiceId: string;
  stage: number;
  event: string;
  amountSen: number;
  createdAt?: Date;
};
export type InvoiceVersionRow = {
  invoiceId: string;
  submissionId: string;
  stage: number;
  version: number;
  amountSen: number;
  currency: string;
  replacesInvoiceId: string | null;
  issuedAt: Date;
  expiresAt: Date | null;
  issuedBy: string | null;
  source: string;
  voidedAt: Date | null;
  voidedBy: string | null;
  voidReason: string | null;
  issuingDistrict: string | null;
  createdAt: Date;
};
export type InvoiceVersionWrite = {
  invoiceId: string;
  submissionId: string;
  stage: number;
  version: number;
  amountSen: number;
  replacesInvoiceId: string | null;
  issuedAt: Date;
  expiresAt: Date | null;
  issuedBy: string | null;
  source: "LIVE" | "BACKFILL";
  voidedAt?: Date | null;
  voidedBy?: string | null;
  voidReason?: string | null;
  issuingDistrict?: string | null;
};
export type AdjustmentRow = {
  requestId: string;
  receiptId: string;
  actorId: string;
  step: number;
  kind: string;
  event: string;
  amountSen: number;
  reason: string;
  createdAt: Date;
};
export type AdjustmentWrite = Omit<AdjustmentRow, "createdAt"> & {
  id: string;
  submissionId: string;
};
export type RecollectionRow = {
  id: string;
  recollectionId: string;
  submissionId: string;
  stage: number;
  receiptId: string;
  receiptEvent: string;
  event: string;
  amountSen: number;
  actorId: string;
  activeRole: string;
  reason: string | null;
  issuingDistrict: string | null;
  expiresAt: Date | null;
  createdAt: Date;
};
export type RecollectionWrite = {
  id: string;
  recollectionId: string;
  submissionId: string;
  stage: number;
  receiptId: string;
  event: string;
  amountSen: number;
  actorId: string;
  activeRole: string;
  reason?: string | null;
  issuingDistrict?: string | null;
  expiresAt?: Date | null;
};

export interface FinanceData {
  entries: {
    /** The immutable entry of one (stage, event) slot, if any. */
    slot(submissionId: string, stage: number, event: "INVOICE" | "RECEIPT"): Promise<FinancialEntryRow | null>;
    /** All entries of a case, ordered by stage then event. */
    list(submissionId: string): Promise<FinancialEntryRow[]>;
    /** RECEIPT entries of a case, ordered by stage. */
    receipts(submissionId: string): Promise<Pick<FinancialEntryRow, "id" | "stage" | "invoiceId" | "amountSen">[]>;
    /** (invoiceId, event) references already journalled under another case. */
    referencedElsewhere(
      submissionId: string,
      references: { invoiceId: string; event: string }[],
    ): Promise<{ invoiceId: string; event: string }[]>;
    append(entry: FinancialEntryWrite): Promise<void>;
    appendMany(entries: FinancialEntryWrite[]): Promise<void>;
  };
  invoiceVersions: {
    /** Versions of a case, ordered by stage then version. */
    list(submissionId: string): Promise<InvoiceVersionRow[]>;
    latest(submissionId: string, stage: number): Promise<InvoiceVersionRow | null>;
    insert(row: InvoiceVersionWrite): Promise<void>;
    /** One-way void (database trigger rejects a second void or any other change). */
    void(invoiceId: string, data: { voidedAt: Date | null; voidedBy: string | null; voidReason: string | null }): Promise<void>;
  };
  adjustments: {
    /** Oldest first (createdAt, requestId, step), at most `limit` rows. */
    list(submissionId: string, limit: number): Promise<AdjustmentRow[]>;
    append(row: AdjustmentWrite): Promise<void>;
  };
  recollections: {
    /** Oldest first (createdAt, id), at most `limit` rows. */
    list(submissionId: string, limit: number): Promise<RecollectionRow[]>;
    append(row: RecollectionWrite): Promise<void>;
  };
  staff: {
    /** District of one of the user's appointments to a role, if any. */
    roleDistrict(userId: string, roleId: string): Promise<string | null>;
  };
}

function postgresFinance(tx: Prisma.TransactionClient): FinanceData {
  return {
    entries: {
      slot: (submissionId, stage, event) =>
        tx.syntheticFinancialEntry.findUnique({
          where: { submissionId_stage_event: { submissionId, stage, event } },
        }),
      list: (submissionId) =>
        tx.syntheticFinancialEntry.findMany({
          where: { submissionId },
          orderBy: [{ stage: "asc" }, { event: "asc" }],
        }),
      receipts: (submissionId) =>
        tx.syntheticFinancialEntry.findMany({
          where: { submissionId, event: "RECEIPT" },
          select: { id: true, stage: true, invoiceId: true, amountSen: true },
          orderBy: { stage: "asc" },
        }),
      async referencedElsewhere(submissionId, references) {
        if (!references.length) return [];
        return tx.syntheticFinancialEntry.findMany({
          where: {
            submissionId: { not: submissionId },
            OR: references.map(({ invoiceId, event }) => ({ invoiceId, event })),
          },
          select: { invoiceId: true, event: true },
        });
      },
      async append(entry) {
        await tx.syntheticFinancialEntry.create({ data: entry });
      },
      async appendMany(entries) {
        if (entries.length) await tx.syntheticFinancialEntry.createMany({ data: entries });
      },
    },
    invoiceVersions: {
      list: (submissionId) =>
        tx.syntheticInvoiceVersion.findMany({
          where: { submissionId },
          orderBy: [{ stage: "asc" }, { version: "asc" }],
        }),
      latest: (submissionId, stage) =>
        tx.syntheticInvoiceVersion.findFirst({
          where: { submissionId, stage },
          orderBy: { version: "desc" },
        }),
      async insert(row) {
        await tx.syntheticInvoiceVersion.create({ data: row });
      },
      async void(invoiceId, data) {
        await tx.syntheticInvoiceVersion.update({ where: { invoiceId }, data });
      },
    },
    adjustments: {
      list: (submissionId, limit) =>
        tx.syntheticFinancialAdjustment.findMany({
          where: { submissionId },
          select: {
            requestId: true,
            receiptId: true,
            actorId: true,
            step: true,
            kind: true,
            event: true,
            amountSen: true,
            reason: true,
            createdAt: true,
          },
          orderBy: [{ createdAt: "asc" }, { requestId: "asc" }, { step: "asc" }],
          take: limit,
        }),
      async append(row) {
        await tx.syntheticFinancialAdjustment.create({ data: row });
      },
    },
    recollections: {
      list: (submissionId, limit) =>
        tx.syntheticRecollectionEntry.findMany({
          where: { submissionId },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: limit,
        }),
      async append(row) {
        await tx.syntheticRecollectionEntry.create({ data: row });
      },
    },
    staff: {
      async roleDistrict(userId, roleId) {
        const row = await tx.userRoleAssignment.findFirst({
          where: { userId, roleId },
          select: { districtId: true },
        });
        return row?.districtId ?? null;
      },
    },
  };
}

// The Oracle schema owner of the lab install. Set by the Oracle provider when
// it installs its store; without it every Oracle finance call fails closed.
let oracleOwner: OraclePool["owner"] | undefined;
export function useOracleFinanceStore(pool: Pick<OraclePool, "owner">) {
  oracleTable(pool as OraclePool, "STL_SYNTH_FINANCIAL_ENTRIES");
  oracleOwner = pool.owner;
}

const entryColumns = `ID AS "id", SUBMISSION_ID AS "submissionId", INVOICE_ID AS "invoiceId",
  STAGE AS "stage", EVENT AS "event", AMOUNT_SEN AS "amountSen", CREATED_AT AS "createdAt"`;
const versionColumns = `INVOICE_ID AS "invoiceId", SUBMISSION_ID AS "submissionId", STAGE AS "stage",
  VERSION AS "version", AMOUNT_SEN AS "amountSen", CURRENCY AS "currency",
  REPLACES_INVOICE_ID AS "replacesInvoiceId", ISSUED_AT AS "issuedAt", EXPIRES_AT AS "expiresAt",
  ISSUED_BY AS "issuedBy", SOURCE AS "source", VOIDED_AT AS "voidedAt", VOIDED_BY AS "voidedBy",
  VOID_REASON AS "voidReason", ISSUING_DISTRICT AS "issuingDistrict", CREATED_AT AS "createdAt"`;
const recollectionColumns = `ID AS "id", RECOLLECTION_ID AS "recollectionId", SUBMISSION_ID AS "submissionId",
  STAGE AS "stage", RECEIPT_ID AS "receiptId", RECEIPT_EVENT AS "receiptEvent", EVENT AS "event",
  AMOUNT_SEN AS "amountSen", ACTOR_ID AS "actorId", ACTIVE_ROLE AS "activeRole", REASON AS "reason",
  ISSUING_DISTRICT AS "issuingDistrict", EXPIRES_AT AS "expiresAt", CREATED_AT AS "createdAt"`;

function oracleFinance(connection: Connection): FinanceData {
  if (!oracleOwner) fail(501, "Fungsi latihan belum tersedia pada pangkalan data ini: kewangan.");
  const pool = { owner: oracleOwner } as OraclePool;
  const t = {
    entries: oracleTable(pool, "STL_SYNTH_FINANCIAL_ENTRIES"),
    versions: oracleTable(pool, "STL_SYNTHETIC_INVOICE_VERSIONS"),
    adjustments: oracleTable(pool, "STL_SYNTH_FIN_ADJUSTMENTS"),
    recollections: oracleTable(pool, "STL_SYNTH_RECOLLECTIONS"),
    assignments: oracleTable(pool, "STL_USER_ROLE_ASSIGNMENTS"),
  };
  const insertEntry = (entry: FinancialEntryWrite) =>
    connection.execute(
      `INSERT INTO ${t.entries} (ID, SUBMISSION_ID, INVOICE_ID, STAGE, EVENT, AMOUNT_SEN, CREATED_AT)
       VALUES (:id, :submissionId, :invoiceId, :stage, :event, :amountSen, COALESCE(:createdAt, SYSTIMESTAMP))`,
      {
        id: randomUUID(),
        submissionId: entry.submissionId,
        invoiceId: entry.invoiceId,
        stage: entry.stage,
        event: entry.event,
        amountSen: entry.amountSen,
        createdAt: timestamp(entry.createdAt ?? null),
      },
    );
  return {
    entries: {
      async slot(submissionId, stage, event) {
        const [row] = await queryRows<FinancialEntryRow>(
          connection,
          `SELECT ${entryColumns} FROM ${t.entries}
            WHERE SUBMISSION_ID=:submissionId AND STAGE=:stage AND EVENT=:event`,
          { submissionId, stage, event },
        );
        return row ?? null;
      },
      list: (submissionId) =>
        queryRows<FinancialEntryRow>(
          connection,
          `SELECT ${entryColumns} FROM ${t.entries} WHERE SUBMISSION_ID=:submissionId ORDER BY STAGE, EVENT`,
          { submissionId },
        ),
      receipts: (submissionId) =>
        queryRows<Pick<FinancialEntryRow, "id" | "stage" | "invoiceId" | "amountSen">>(
          connection,
          `SELECT ID AS "id", STAGE AS "stage", INVOICE_ID AS "invoiceId", AMOUNT_SEN AS "amountSen"
             FROM ${t.entries} WHERE SUBMISSION_ID=:submissionId AND EVENT='RECEIPT' ORDER BY STAGE`,
          { submissionId },
        ),
      async referencedElsewhere(submissionId, references) {
        if (!references.length) return [];
        const binds: Record<string, string> = { submissionId };
        const clauses = references.map(({ invoiceId, event }, i) => {
          binds[`invoice${i}`] = invoiceId;
          binds[`event${i}`] = event;
          return `(INVOICE_ID=:invoice${i} AND EVENT=:event${i})`;
        });
        return queryRows<{ invoiceId: string; event: string }>(
          connection,
          `SELECT INVOICE_ID AS "invoiceId", EVENT AS "event" FROM ${t.entries}
            WHERE SUBMISSION_ID<>:submissionId AND (${clauses.join(" OR ")})`,
          binds,
        );
      },
      async append(entry) {
        await insertEntry(entry);
      },
      async appendMany(entries) {
        for (const entry of entries) await insertEntry(entry);
      },
    },
    invoiceVersions: {
      list: (submissionId) =>
        queryRows<InvoiceVersionRow>(
          connection,
          `SELECT ${versionColumns} FROM ${t.versions} WHERE SUBMISSION_ID=:submissionId ORDER BY STAGE, VERSION`,
          { submissionId },
        ),
      async latest(submissionId, stage) {
        const [row] = await queryRows<InvoiceVersionRow>(
          connection,
          `SELECT ${versionColumns} FROM ${t.versions}
            WHERE SUBMISSION_ID=:submissionId AND STAGE=:stage ORDER BY VERSION DESC FETCH FIRST 1 ROWS ONLY`,
          { submissionId, stage },
        );
        return row ?? null;
      },
      async insert(row) {
        await connection.execute(
          `INSERT INTO ${t.versions} (INVOICE_ID, SUBMISSION_ID, STAGE, VERSION, AMOUNT_SEN, REPLACES_INVOICE_ID,
             ISSUED_AT, EXPIRES_AT, ISSUED_BY, SOURCE, VOIDED_AT, VOIDED_BY, VOID_REASON, ISSUING_DISTRICT)
           VALUES (:invoiceId, :submissionId, :stage, :version, :amountSen, :replacesInvoiceId,
             :issuedAt, :expiresAt, :issuedBy, :source, :voidedAt, :voidedBy, :voidReason, :issuingDistrict)`,
          {
            invoiceId: row.invoiceId,
            submissionId: row.submissionId,
            stage: row.stage,
            version: row.version,
            amountSen: row.amountSen,
            replacesInvoiceId: row.replacesInvoiceId,
            issuedAt: timestamp(row.issuedAt),
            expiresAt: timestamp(row.expiresAt),
            issuedBy: row.issuedBy,
            source: row.source,
            voidedAt: timestamp(row.voidedAt ?? null),
            voidedBy: row.voidedBy ?? null,
            voidReason: row.voidReason ?? null,
            issuingDistrict: row.issuingDistrict ?? null,
          },
        );
      },
      async void(invoiceId, data) {
        const result = await connection.execute(
          `UPDATE ${t.versions} SET VOIDED_AT=:voidedAt, VOIDED_BY=:voidedBy, VOID_REASON=:voidReason
            WHERE INVOICE_ID=:invoiceId`,
          { invoiceId, voidedAt: timestamp(data.voidedAt), voidedBy: data.voidedBy, voidReason: data.voidReason },
        );
        // Same outcome as Prisma update() on a missing row.
        if (!result.rowsAffected)
          throw Object.assign(Error("Rekod tidak ditemui."), { code: "P2025" });
      },
    },
    adjustments: {
      list: (submissionId, limit) =>
        queryRows<AdjustmentRow>(
          connection,
          `SELECT REQUEST_ID AS "requestId", RECEIPT_ID AS "receiptId", ACTOR_ID AS "actorId", STEP AS "step",
                  KIND AS "kind", EVENT AS "event", AMOUNT_SEN AS "amountSen", REASON AS "reason",
                  CREATED_AT AS "createdAt"
             FROM ${t.adjustments} WHERE SUBMISSION_ID=:submissionId
            ORDER BY CREATED_AT, REQUEST_ID, STEP FETCH FIRST :limit ROWS ONLY`,
          { submissionId, limit },
        ),
      async append(row) {
        await connection.execute(
          `INSERT INTO ${t.adjustments} (ID, RECEIPT_ID, SUBMISSION_ID, REQUEST_ID, STEP, ACTOR_ID, KIND, EVENT,
             AMOUNT_SEN, REASON)
           VALUES (:id, :receiptId, :submissionId, :requestId, :step, :actorId, :kind, :event, :amountSen, :reason)`,
          {
            id: row.id,
            receiptId: row.receiptId,
            submissionId: row.submissionId,
            requestId: row.requestId,
            step: row.step,
            actorId: row.actorId,
            kind: row.kind,
            event: row.event,
            amountSen: row.amountSen,
            reason: row.reason,
          },
        );
      },
    },
    recollections: {
      list: (submissionId, limit) =>
        queryRows<RecollectionRow>(
          connection,
          `SELECT ${recollectionColumns} FROM ${t.recollections} WHERE SUBMISSION_ID=:submissionId
            ORDER BY CREATED_AT, ID FETCH FIRST :limit ROWS ONLY`,
          { submissionId, limit },
        ),
      async append(row) {
        await connection.execute(
          `INSERT INTO ${t.recollections} (ID, RECOLLECTION_ID, SUBMISSION_ID, STAGE, RECEIPT_ID, EVENT, AMOUNT_SEN,
             ACTOR_ID, ACTIVE_ROLE, REASON, ISSUING_DISTRICT, EXPIRES_AT)
           VALUES (:id, :recollectionId, :submissionId, :stage, :receiptId, :event, :amountSen,
             :actorId, :activeRole, :reason, :issuingDistrict, :expiresAt)`,
          {
            id: row.id,
            recollectionId: row.recollectionId,
            submissionId: row.submissionId,
            stage: row.stage,
            receiptId: row.receiptId,
            event: row.event,
            amountSen: row.amountSen,
            actorId: row.actorId,
            activeRole: row.activeRole,
            reason: row.reason ?? null,
            issuingDistrict: row.issuingDistrict ?? null,
            expiresAt: timestamp(row.expiresAt ?? null),
          },
        );
      },
    },
    staff: {
      async roleDistrict(userId, roleId) {
        const [row] = await queryRows<{ DISTRICT_ID: string | null }>(
          connection,
          `SELECT DISTRICT_ID FROM ${t.assignments} WHERE USER_ID=:userId AND ROLE_ID=:roleId FETCH FIRST 1 ROWS ONLY`,
          { userId, roleId },
        );
        return row?.DISTRICT_ID ?? null;
      },
    },
  };
}

/** Finance data operations on the open transaction of either provider. */
export function financeData(tx: SyntheticCoreTx): FinanceData {
  return byProvider(tx, { postgres: postgresFinance, oracle: oracleFinance });
}

/**
 * Classifies a database rejection of a finance write: a duplicate key, or a
 * finance guard trigger (append-only, recollection, invoice version rules).
 */
export function financeWriteRejection(error: unknown): "DUPLICATE" | "GUARD" | null {
  const record = error as { code?: unknown; errorNum?: unknown; message?: unknown } | null;
  const message = typeof record?.message === "string" ? record.message : "";
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return "DUPLICATE";
  if (record?.errorNum === 1 || /^ORA-00001/.test(message)) return "DUPLICATE";
  if (
    (error instanceof Prisma.PrismaClientUnknownRequestError ||
      error instanceof Prisma.PrismaClientKnownRequestError ||
      (typeof record?.errorNum === "number" && record.errorNum >= 20000 && record.errorNum <= 20999)) &&
    /recollection|append-only|invoice version|voided|superse/i.test(message)
  )
    return "GUARD";
  return null;
}
