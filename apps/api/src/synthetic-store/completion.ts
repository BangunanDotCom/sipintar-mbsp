// Completion / Records data access (K03, K04, K12, K13, K22) for the synthetic
// training portal. Business rules stay in synthetic-portal-completion.ts,
// synthetic-completion-journal.ts, synthetic-completion-gate.ts,
// synthetic-record-overlay.ts and synthetic-record-reopen.ts; this file only
// supplies the same transaction-scoped reads and append-only writes on
// PostgreSQL (the SQL those modules used before, unchanged) and Oracle.
// History is append-only: there is no update or delete operation here.
import { randomUUID } from "node:crypto";
import { Prisma, type SyntheticSubmission } from "@prisma/client";
import oracledb, { type Connection } from "oracledb";
import { completionEvent as eventName } from "../../../../packages/shared/src/synthetic-completion-contract.js";
import {
  completionHistoryByteLimit,
  completionHistoryLimit,
} from "../../../../packages/shared/src/synthetic-completion.js";
import { fail } from "../auth.js";
import { completionMetadataBytes } from "../oracle-lab/synthetic-completion-journal.js";
import { oracleJson } from "../oracle/codecs.js";
import type { OraclePool } from "../oracle/pool.js";
import { clob, oracleTable, queryRows, requireRecord } from "../oracle/query.js";
import { oracleCoreStore } from "./oracle.js";
import {
  effectiveCaseDistrict,
  reviewAssignmentJoin,
  reviewAssignmentScope,
  trainingCaseTransfersEnabled,
} from "../synthetic-review-routing.js";
import { requirePg } from "./pg-only.js";
import type { SyntheticCoreTx, SyntheticStore } from "./types.js";

export type JournalEvent = {
  actorId: string | null;
  activeRole: string | null;
  metadata: Prisma.JsonValue;
};
export type JournalHead = {
  count: number;
  distinctCount: number;
  maximum: number;
  bytes: bigint;
};
export type ArchiveEvent = {
  metadata: Prisma.JsonValue;
  createdAt: Date;
  actorId: string | null;
  activeRole: string | null;
};
export type ReopenDraft = {
  id: string;
  capacity: string;
  companyId: string | null;
  officialApplicantUserId: string | null;
  initiatorSnapshot: Prisma.JsonValue;
  applicantSnapshot: Prisma.JsonValue;
  representativeSnapshot: Prisma.JsonValue | null;
};
export type NotificationWrite = {
  userId: string;
  type: string;
  title: string;
  message: string;
};
export type LedgerEntry = {
  stage: number;
  event: string;
  invoiceId: string;
  amountSen: number;
  createdAt: Date;
};
/** Completion queue candidate filter (district scope is mandatory). */
export type QueueFilter = {
  /** Effective case district (submitted district or accepted transfer). */
  district: string;
  /** PIC/PPSK review scope; when absent, the case must be in `district`. */
  manager?: {
    operator: { userId: string };
    district: string;
    role: "PIC_KAWASAN" | "PPSK";
    baselineAssignment: boolean;
  } | null;
  /** The officer's own submissions are never listed (segregation of duties). */
  excludedActorId: string;
  includeSettledFirstPayment: boolean;
  limit: number;
};
/** JSON metadata keys a register query may filter on (whitelisted, never caller text). */
export type TargetFilter =
  | { action: "SYNTHETIC_ARCHIVE_CONTROL"; key: "action"; value: string }
  | { action: "SYNTHETIC_FINANCIAL_WAIVER"; key: "event"; value: string };

export interface CompletionData {
  journal: {
    /** Count, distinct and maximum valid versions and JSONB-equivalent bytes of the case journal. */
    head(id: string, outboxId?: string): Promise<JournalHead>;
    /** Events with offset < version <= end, ordered by version (at most `limit`). */
    segment(id: string, offset: number, end: number, limit: number, outboxId?: string): Promise<JournalEvent[]>;
    /** Journal bytes after appending `metadata`. */
    bytesWith(id: string, metadata: Prisma.InputJsonValue): Promise<bigint>;
    /** True when the case journal has a successful CLOSE event. */
    closed(id: string): Promise<boolean>;
  };
  submissions: {
    /** Row lock (no district filter; district is checked by the caller). */
    lock(id: string): Promise<void>;
    /** The live (uncorrected) submission row. */
    active(id: string): Promise<SyntheticSubmission | null>;
    /** A live submission of the draft (first match, as before). */
    activeForDraft(draftId: string): Promise<{ id: string } | null>;
    /** The newest submission of the draft by draft version. */
    latestForDraft(draftId: string): Promise<{ id: string } | null>;
    /** The submitting applicant; throws (P2025) when absent. */
    actorOf(id: string): Promise<string>;
    /** Original submission fields for a reopen; throws (P2025) when absent. */
    reopenSource(id: string): Promise<{ draftId: string; actorId: string; snapshot: Prisma.JsonValue }>;
    /** Completion queue candidates, newest first. */
    queue(filter: QueueFilter): Promise<{ id: string }[]>;
  };
  drafts: {
    /** Parent lock shared by completion CLOSE and every draft edit. */
    lock(draftId: string): Promise<void>;
    /** The original draft if it is still a DRAFT of an active verified applicant. */
    reopenable(draftId: string, initiatedByUserId: string): Promise<ReopenDraft | null>;
    /** New successor draft carrying only the applicant context. */
    createSuccessor(input: Omit<ReopenDraft, "id"> & { initiatedByUserId: string }): Promise<{ id: string }>;
  };
  reopenLinks: {
    /** Append-only link; a second link for the submission or draft is rejected by the database. */
    create(submissionId: string, successorDraftId: string): Promise<void>;
    successor(submissionId: string): Promise<string | null>;
  };
  records: {
    /** SUCCESS SYNTHETIC_ARCHIVE_CONTROL events of a case (unordered, bounded). */
    archiveEvents(id: string, take: number): Promise<ArchiveEvent[]>;
    /** Targets whose latest matching event is newest first (bounded). */
    recentTargets(filter: TargetFilter, limit: number): Promise<string[]>;
  };
  notifications: {
    create(rows: NotificationWrite[]): Promise<void>;
  };
  ledger: {
    entries(submissionId: string): Promise<LedgerEntry[]>;
  };
}

/** A core transaction that also carries the completion operations (Oracle composition). */
export type CompletionTx = SyntheticCoreTx & { readonly completion: CompletionData };

function hasCompletion(tx: SyntheticCoreTx): tx is CompletionTx {
  return "completion" in tx && Boolean((tx as Partial<CompletionTx>).completion);
}

/** Completion operations for an open transaction; fails closed when Oracle is not composed. */
export function completionData(tx: SyntheticCoreTx): CompletionData {
  if (hasCompletion(tx)) return tx.completion;
  if (tx.provider === "postgres") return postgresCompletion(requirePg(tx, "completion"));
  fail(500, "Stor penyiapan latihan Oracle belum dipasang.");
}

// ---------------------------------------------------------------- PostgreSQL

const versionSql = Prisma.sql`CASE WHEN metadata->>'version' ~ '^[1-9][0-9]{0,3}$'
  THEN (metadata->>'version')::integer ELSE NULL END`;

const pgJournal = (id: string, outboxId?: string) =>
  outboxId
    ? Prisma.sql`public.staylink_outbox_claimed_events(${outboxId}::text) WHERE action=${eventName}`
    : Prisma.sql`audit_logs WHERE target=${id} AND action=${eventName} AND outcome='SUCCESS'`;

// Lifted from reviewAssignmentJoin/effectiveCaseDistrict/reviewAssignmentScope
// usage in the completion queue; the fragments themselves stay in the routing module.
function pgQueue(tx: Prisma.TransactionClient, filter: QueueFilter) {
  return tx.$queryRaw<{ id: string }[]>`SELECT s.id FROM synthetic_submissions s
    ${reviewAssignmentJoin}
    WHERE ${filter.manager ? reviewAssignmentScope(filter.manager) : Prisma.sql`${effectiveCaseDistrict} = ${filter.district}`}
      AND s."actorId" <> ${filter.excludedActorId}
      AND NOT EXISTS (SELECT 1 FROM synthetic_submissions child WHERE child."previousId" = s.id)
      AND (
        EXISTS (SELECT 1 FROM audit_logs a WHERE a.target = s.id AND a.action = ${eventName} AND a.outcome = 'SUCCESS')
        OR (${filter.includeSettledFirstPayment} AND EXISTS (
          SELECT 1 FROM audit_logs a WHERE a.target = s.id AND a.outcome = 'SUCCESS'
            AND a.action = 'SYNTHETIC_PORTAL_INVOICE_SETTLED'
        ))
      )
    ORDER BY s."createdAt" DESC, s.id LIMIT ${filter.limit}`;
}

export function postgresCompletion(tx: Prisma.TransactionClient): CompletionData {
  return {
    journal: {
      async head(id, outboxId) {
        const [head] = await tx.$queryRaw<JournalHead[]>`SELECT count(*)::int AS count,
          count(DISTINCT ${versionSql})::int AS "distinctCount",
          COALESCE(max(${versionSql}),0)::int AS maximum,
          COALESCE(sum(octet_length(metadata::text)),0)::bigint AS bytes
          FROM ${pgJournal(id, outboxId)}`;
        return head;
      },
      segment(id, offset, end, limit, outboxId) {
        return tx.$queryRaw<JournalEvent[]>`SELECT "actorId","activeRole",metadata FROM ${pgJournal(id, outboxId)}
            AND ${versionSql}>${offset} AND ${versionSql}<=${end}
          ORDER BY ${versionSql}, id LIMIT ${limit}`;
      },
      async bytesWith(id, metadata) {
        const [result] = await tx.$queryRaw<{ bytes: bigint }[]>`
          SELECT (COALESCE(sum(octet_length(metadata::text)),0) +
            octet_length((${JSON.stringify(metadata)}::jsonb)::text))::bigint AS bytes
          FROM audit_logs WHERE target=${id} AND action=${eventName} AND outcome='SUCCESS'`;
        return result.bytes;
      },
      async closed(id) {
        const closure = await tx.auditLog.findFirst({
          where: {
            target: id,
            action: eventName,
            outcome: "SUCCESS",
            metadata: { path: ["command", "action"], equals: "CLOSE" },
          },
          select: { id: true },
        });
        return Boolean(closure);
      },
    },
    submissions: {
      async lock(id) {
        await tx.$queryRaw`SELECT id FROM synthetic_submissions WHERE id = ${id} FOR UPDATE`;
      },
      active: (id) => tx.syntheticSubmission.findFirst({ where: { id, correction: null } }),
      activeForDraft: (draftId) =>
        tx.syntheticSubmission.findFirst({ where: { draftId, correction: null }, select: { id: true } }),
      async latestForDraft(draftId) {
        const [latest] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM synthetic_submissions WHERE "draftId" = ${draftId}
          ORDER BY "draftVersion" DESC LIMIT 1`;
        return latest ?? null;
      },
      async actorOf(id) {
        return (await tx.syntheticSubmission.findUniqueOrThrow({ where: { id }, select: { actorId: true } })).actorId;
      },
      reopenSource: (id) =>
        tx.syntheticSubmission.findUniqueOrThrow({
          where: { id },
          select: { draftId: true, actorId: true, snapshot: true },
        }),
      queue: (filter) => pgQueue(tx, filter),
    },
    drafts: {
      async lock(draftId) {
        await tx.$queryRaw`SELECT id FROM application_drafts WHERE id = ${draftId} FOR UPDATE`;
      },
      reopenable: (draftId, initiatedByUserId) =>
        tx.applicationDraft.findFirst({
          where: {
            id: draftId,
            initiatedByUserId,
            status: "DRAFT",
            initiatedBy: { kind: "APPLICANT", status: "ACTIVE", emailVerified: true },
          },
          select: {
            id: true,
            capacity: true,
            companyId: true,
            officialApplicantUserId: true,
            initiatorSnapshot: true,
            applicantSnapshot: true,
            representativeSnapshot: true,
          },
        }),
      createSuccessor: (input) =>
        tx.applicationDraft.create({
          data: {
            initiatedByUserId: input.initiatedByUserId,
            capacity: input.capacity,
            officialApplicantUserId: input.officialApplicantUserId,
            companyId: input.companyId,
            initiatorSnapshot: input.initiatorSnapshot as Prisma.InputJsonValue,
            applicantSnapshot: input.applicantSnapshot as Prisma.InputJsonValue,
            ...(input.representativeSnapshot !== null && {
              representativeSnapshot: input.representativeSnapshot as Prisma.InputJsonValue,
            }),
          },
          select: { id: true },
        }),
    },
    reopenLinks: {
      async create(submissionId, successorDraftId) {
        await tx.$executeRaw`INSERT INTO synthetic_reopen_links ("submissionId", "successorDraftId")
          VALUES (${submissionId}, ${successorDraftId})`;
      },
      async successor(submissionId) {
        const [link] = await tx.$queryRaw<{ successorDraftId: string }[]>`
          SELECT "successorDraftId" FROM synthetic_reopen_links WHERE "submissionId" = ${submissionId}`;
        return link?.successorDraftId ?? null;
      },
    },
    records: {
      archiveEvents: (id, take) =>
        tx.auditLog.findMany({
          where: { target: id, action: "SYNTHETIC_ARCHIVE_CONTROL", outcome: "SUCCESS" },
          select: { metadata: true, createdAt: true, actorId: true, activeRole: true },
          take,
        }),
      async recentTargets(filter, limit) {
        const rows =
          filter.key === "action"
            ? await tx.$queryRaw<{ target: string }[]>`
                SELECT target FROM audit_logs WHERE action = ${filter.action} AND outcome = 'SUCCESS'
                  AND metadata->>'action' = ${filter.value}
                GROUP BY target ORDER BY max("createdAt") DESC LIMIT ${limit}`
            : await tx.$queryRaw<{ target: string }[]>`
                SELECT target FROM audit_logs WHERE action = ${filter.action} AND outcome = 'SUCCESS'
                  AND metadata->>'event' = ${filter.value}
                GROUP BY target ORDER BY max("createdAt") DESC LIMIT ${limit}`;
        return rows.map(({ target }) => target);
      },
    },
    notifications: {
      async create(rows) {
        if (rows.length === 1) await tx.notification.create({ data: rows[0] });
        else await tx.notification.createMany({ data: rows });
      },
    },
    ledger: {
      entries: (submissionId) =>
        tx.syntheticFinancialEntry.findMany({
          where: { submissionId },
          orderBy: [{ stage: "asc" }, { createdAt: "asc" }, { id: "asc" }],
          select: { stage: true, event: true, invoiceId: true, amountSen: true, createdAt: true },
        }),
    },
  };
}

// -------------------------------------------------------------------- Oracle

function parseJson(value: string | null, message: string): Prisma.JsonValue {
  if (value === null) return null;
  try {
    return JSON.parse(value) as Prisma.JsonValue;
  } catch {
    fail(409, message);
  }
}

/** Completion operations on an open Oracle connection (one transaction). */
export function oracleCompletion(pool: OraclePool) {
  const t = {
    audit: oracleTable(pool, "STL_AUDIT_LOGS"),
    submissions: oracleTable(pool, "STL_SYNTHETIC_SUBMISSIONS"),
    drafts: oracleTable(pool, "STL_APPLICATION_DRAFTS"),
    users: oracleTable(pool, "STL_USERS"),
    links: oracleTable(pool, "STL_SYNTH_REOPEN_LINKS"),
    notifications: oracleTable(pool, "STL_NOTIFICATIONS"),
    ledger: oracleTable(pool, "STL_SYNTH_FINANCIAL_ENTRIES"),
  };
  // Same validity rule as the PostgreSQL CASE expression: 1..9999, else NULL.
  const version = `CASE WHEN REGEXP_LIKE(JSON_VALUE(METADATA,'$.version' RETURNING VARCHAR2(64) NULL ON ERROR),'^[1-9][0-9]{0,3}$')
    THEN TO_NUMBER(JSON_VALUE(METADATA,'$.version' RETURNING VARCHAR2(64) NULL ON ERROR)) ELSE NULL END`;
  const journal = "TARGET=:id AND ACTION=:event AND OUTCOME='SUCCESS'";
  const live = `NOT EXISTS (SELECT 1 FROM ${t.submissions} N WHERE N.DRAFT_ID=S.DRAFT_ID AND N.PREVIOUS_ID=S.ID)`;
  const fields = `S.ID AS "id", S.DRAFT_ID AS "draftId", S.DRAFT_VERSION AS "draftVersion",
    S.KEY AS "key", S.ACTOR_ID AS "actorId", S.DECLARATION_VERSION AS "declarationVersion",
    S.POLICY_VERSION AS "policyVersion", S.PREVIOUS_ID AS "previousId", S.SNAPSHOT AS "snapshot",
    S.CREATED_AT AS "createdAt"`;
  const district = "JSON_VALUE(S.SNAPSHOT,'$.districtId' RETURNING VARCHAR2(3) NULL ON ERROR)";

  return (connection: Connection): CompletionData => {
    // Exact JSONB-equivalent bytes of the stored journal. The CLOB character
    // count is a lower bound and guards the read before any CLOB is fetched.
    async function journalBytes(id: string, characters: number) {
      if (characters > completionHistoryByteLimit) return BigInt(characters);
      const rows = await queryRows<{ METADATA: string | null }>(
        connection,
        `SELECT METADATA FROM ${t.audit} WHERE ${journal} FETCH FIRST ${completionHistoryLimit + 1} ROWS ONLY`,
        { id, event: eventName },
      );
      let bytes = 0;
      for (const { METADATA } of rows)
        bytes += METADATA === null ? 0 : completionMetadataBytes(parseJson(METADATA, "Sejarah latihan tidak sah."));
      return BigInt(bytes);
    }
    const noOutbox = (outboxId?: string) => {
      // The reminder worker reads claimed events through its own Oracle package.
      if (outboxId) fail(501, "Fungsi latihan belum tersedia pada pangkalan data ini: completion outbox replay.");
    };
    return {
      journal: {
        async head(id, outboxId) {
          noOutbox(outboxId);
          const [head] = await queryRows<{ N: number; D: number; M: number; C: number }>(
            connection,
            `SELECT COUNT(*) AS N, COUNT(DISTINCT ${version}) AS D, COALESCE(MAX(${version}),0) AS M,
                    COALESCE(SUM(LENGTH(METADATA)),0) AS C
               FROM ${t.audit} WHERE ${journal}`,
            { id, event: eventName },
          );
          return {
            count: head.N,
            distinctCount: head.D,
            maximum: head.M,
            bytes: head.N > completionHistoryLimit ? BigInt(head.C) : await journalBytes(id, head.C),
          };
        },
        async segment(id, offset, end, limit, outboxId) {
          noOutbox(outboxId);
          const rows = await queryRows<{ ACTOR_ID: string | null; ACTIVE_ROLE: string | null; METADATA: string | null }>(
            connection,
            `SELECT ACTOR_ID, ACTIVE_ROLE, METADATA FROM ${t.audit}
              WHERE ${journal} AND ${version}>:startVersion AND ${version}<=:endVersion
              ORDER BY ${version}, ID FETCH FIRST :limit ROWS ONLY`,
            { id, event: eventName, startVersion: offset, endVersion: end, limit },
          );
          return rows.map((row) => ({
            actorId: row.ACTOR_ID,
            activeRole: row.ACTIVE_ROLE,
            metadata: parseJson(row.METADATA, "Sejarah latihan tidak sah."),
          }));
        },
        async bytesWith(id, metadata) {
          const [head] = await queryRows<{ C: number }>(
            connection,
            `SELECT COALESCE(SUM(LENGTH(METADATA)),0) AS C FROM ${t.audit} WHERE ${journal}`,
            { id, event: eventName },
          );
          return (await journalBytes(id, head.C)) + BigInt(completionMetadataBytes(metadata));
        },
        async closed(id) {
          const rows = await queryRows(
            connection,
            `SELECT 1 AS OK FROM ${t.audit} WHERE ${journal}
               AND JSON_VALUE(METADATA,'$.command.action' RETURNING VARCHAR2(32) NULL ON ERROR)='CLOSE'
               FETCH FIRST 1 ROW ONLY`,
            { id, event: eventName },
          );
          return rows.length > 0;
        },
      },
      submissions: {
        async lock(id) {
          await queryRows(connection, `SELECT ID FROM ${t.submissions} WHERE ID=:id FOR UPDATE`, { id });
        },
        async active(id) {
          const [row] = await queryRows<Omit<SyntheticSubmission, "snapshot"> & { snapshot: string }>(
            connection,
            `SELECT ${fields} FROM ${t.submissions} S WHERE S.ID=:id AND ${live}`,
            { id },
          );
          return row ? { ...row, snapshot: parseJson(row.snapshot, "Serahan latihan tidak sah.") as Prisma.JsonValue } : null;
        },
        async activeForDraft(draftId) {
          const [row] = await queryRows<{ id: string }>(
            connection,
            `SELECT S.ID AS "id" FROM ${t.submissions} S WHERE S.DRAFT_ID=:draftId AND ${live} FETCH FIRST 1 ROW ONLY`,
            { draftId },
          );
          return row ?? null;
        },
        async latestForDraft(draftId) {
          const [row] = await queryRows<{ id: string }>(
            connection,
            `SELECT ID AS "id" FROM ${t.submissions} WHERE DRAFT_ID=:draftId
              ORDER BY DRAFT_VERSION DESC FETCH FIRST 1 ROW ONLY`,
            { draftId },
          );
          return row ?? null;
        },
        async actorOf(id) {
          const [row] = await queryRows<{ ACTOR_ID: string }>(
            connection,
            `SELECT ACTOR_ID FROM ${t.submissions} WHERE ID=:id`,
            { id },
          );
          return requireRecord(row).ACTOR_ID;
        },
        async reopenSource(id) {
          const [row] = await queryRows<{ draftId: string; actorId: string; snapshot: string }>(
            connection,
            `SELECT DRAFT_ID AS "draftId", ACTOR_ID AS "actorId", SNAPSHOT AS "snapshot"
               FROM ${t.submissions} WHERE ID=:id`,
            { id },
          );
          const found = requireRecord(row);
          return { ...found, snapshot: parseJson(found.snapshot, "Serahan latihan tidak sah.") };
        },
        async queue(filter) {
          // Oracle has no case-transfer table: the effective district is the
          // submitted district and only the baseline assignment applies.
          if (trainingCaseTransfersEnabled())
            fail(501, "Fungsi latihan belum tersedia pada pangkalan data ini: case transfers.");
          if (filter.manager && !filter.manager.baselineAssignment) return [];
          return queryRows<{ id: string }>(
            connection,
            `SELECT S.ID AS "id" FROM ${t.submissions} S
              WHERE ${district}=:district AND S.ACTOR_ID<>:excludedActorId
                AND NOT EXISTS (SELECT 1 FROM ${t.submissions} C WHERE C.PREVIOUS_ID=S.ID)
                AND (EXISTS (SELECT 1 FROM ${t.audit} A WHERE A.TARGET=S.ID AND A.ACTION=:event AND A.OUTCOME='SUCCESS')
                  OR (:settled=1 AND EXISTS (SELECT 1 FROM ${t.audit} A WHERE A.TARGET=S.ID AND A.OUTCOME='SUCCESS'
                    AND A.ACTION='SYNTHETIC_PORTAL_INVOICE_SETTLED')))
              ORDER BY S.CREATED_AT DESC, S.ID FETCH FIRST :limit ROWS ONLY`,
            {
              district: filter.manager ? filter.manager.district : filter.district,
              excludedActorId: filter.excludedActorId,
              event: eventName,
              settled: filter.includeSettledFirstPayment ? 1 : 0,
              limit: filter.limit,
            },
          );
        },
      },
      drafts: {
        async lock(draftId) {
          await queryRows(connection, `SELECT ID FROM ${t.drafts} WHERE ID=:draftId FOR UPDATE`, { draftId });
        },
        async reopenable(draftId, initiatedByUserId) {
          const [row] = await queryRows<Record<string, string | null>>(
            connection,
            `SELECT D.ID AS "id", D.CAPACITY AS "capacity", D.COMPANY_ID AS "companyId",
                    D.OFFICIAL_APPLICANT_USER_ID AS "officialApplicantUserId",
                    D.INITIATOR_SNAPSHOT AS "initiatorSnapshot", D.APPLICANT_SNAPSHOT AS "applicantSnapshot",
                    D.REPRESENTATIVE_SNAPSHOT AS "representativeSnapshot"
               FROM ${t.drafts} D JOIN ${t.users} U ON U.ID=D.INITIATED_BY_USER_ID
              WHERE D.ID=:draftId AND D.INITIATED_BY_USER_ID=:initiatedByUserId AND D.STATUS='DRAFT'
                AND U.KIND='APPLICANT' AND U.STATUS='ACTIVE' AND U.EMAIL_VERIFIED=1`,
            { draftId, initiatedByUserId },
          );
          if (!row) return null;
          const json = (value: string | null) => parseJson(value, "Draf permohonan tidak sah.");
          return {
            id: row.id!,
            capacity: row.capacity!,
            companyId: row.companyId,
            officialApplicantUserId: row.officialApplicantUserId,
            initiatorSnapshot: json(row.initiatorSnapshot),
            applicantSnapshot: json(row.applicantSnapshot),
            representativeSnapshot: json(row.representativeSnapshot),
          };
        },
        async createSuccessor(input) {
          const id = randomUUID();
          await connection.execute(
            `INSERT INTO ${t.drafts}
              (ID, INITIATED_BY_USER_ID, CAPACITY, OFFICIAL_APPLICANT_USER_ID, COMPANY_ID,
               INITIATOR_SNAPSHOT, APPLICANT_SNAPSHOT, REPRESENTATIVE_SNAPSHOT, UPDATED_AT)
             VALUES (:id, :initiatedByUserId, :capacity, :officialApplicantUserId, :companyId,
               :initiatorSnapshot, :applicantSnapshot, :representativeSnapshot, SYSTIMESTAMP)`,
            {
              id,
              initiatedByUserId: input.initiatedByUserId,
              capacity: input.capacity,
              officialApplicantUserId: input.officialApplicantUserId,
              companyId: input.companyId,
              initiatorSnapshot: oracleJson(input.initiatorSnapshot),
              applicantSnapshot: oracleJson(input.applicantSnapshot),
              representativeSnapshot:
                input.representativeSnapshot === null
                  ? { val: null, type: oracledb.CLOB }
                  : oracleJson(input.representativeSnapshot),
            },
          );
          return { id };
        },
      },
      reopenLinks: {
        async create(submissionId, successorDraftId) {
          await connection.execute(
            `INSERT INTO ${t.links} (SUBMISSION_ID, SUCCESSOR_DRAFT_ID) VALUES (:submissionId, :successorDraftId)`,
            { submissionId, successorDraftId },
          );
        },
        async successor(submissionId) {
          const [row] = await queryRows<{ SUCCESSOR_DRAFT_ID: string }>(
            connection,
            `SELECT SUCCESSOR_DRAFT_ID FROM ${t.links} WHERE SUBMISSION_ID=:submissionId`,
            { submissionId },
          );
          return row?.SUCCESSOR_DRAFT_ID ?? null;
        },
      },
      records: {
        async archiveEvents(id, take) {
          const rows = await queryRows<{ metadata: string | null; createdAt: Date; actorId: string | null; activeRole: string | null }>(
            connection,
            `SELECT METADATA AS "metadata", CREATED_AT AS "createdAt", ACTOR_ID AS "actorId", ACTIVE_ROLE AS "activeRole"
               FROM ${t.audit} WHERE TARGET=:id AND ACTION='SYNTHETIC_ARCHIVE_CONTROL' AND OUTCOME='SUCCESS'
              ORDER BY CREATED_AT, ID FETCH FIRST :take ROWS ONLY`,
            { id, take },
          );
          return rows.map((row) => ({ ...row, metadata: parseJson(row.metadata, "Sejarah daftar rekod tidak sah.") }));
        },
        async recentTargets(filter, limit) {
          const path = filter.key === "action" ? "$.action" : "$.event";
          const rows = await queryRows<{ TARGET: string }>(
            connection,
            `SELECT TARGET FROM ${t.audit} WHERE ACTION=:action AND OUTCOME='SUCCESS'
                AND JSON_VALUE(METADATA,'${path}' RETURNING VARCHAR2(64) NULL ON ERROR)=:value
              GROUP BY TARGET ORDER BY MAX(CREATED_AT) DESC FETCH FIRST :limit ROWS ONLY`,
            { action: filter.action, value: filter.value, limit },
          );
          return rows.map(({ TARGET }) => TARGET);
        },
      },
      notifications: {
        async create(rows) {
          for (const row of rows)
            await connection.execute(
              `INSERT INTO ${t.notifications} (ID, USER_ID, TYPE, TITLE, MESSAGE)
               VALUES (:id, :userId, :type, :title, :message)`,
              { id: randomUUID(), userId: row.userId, type: row.type, title: row.title, message: clob(row.message) },
            );
        },
      },
      ledger: {
        entries: (submissionId) =>
          queryRows<LedgerEntry>(
            connection,
            `SELECT STAGE AS "stage", EVENT AS "event", INVOICE_ID AS "invoiceId", AMOUNT_SEN AS "amountSen",
                    CREATED_AT AS "createdAt"
               FROM ${t.ledger} WHERE SUBMISSION_ID=:submissionId ORDER BY STAGE, CREATED_AT, ID`,
            { submissionId },
          ),
      },
    };
  };
}

/** Compose the completion operations onto an Oracle core transaction. */
export function withOracleCompletion(pool: OraclePool) {
  const completion = oracleCompletion(pool);
  return <Tx extends SyntheticCoreTx>(tx: Tx): Tx & CompletionTx => {
    if (tx.provider !== "oracle" || !tx.oracle) fail(500, "Sambungan Oracle tiada dalam transaksi.");
    return Object.assign(tx, { completion: completion(tx.oracle) });
  };
}

/** Oracle store with core + completion operations. */
export function oracleCompletionStore(pool: OraclePool): SyntheticStore<CompletionTx> {
  const core = oracleCoreStore(pool);
  const compose = withOracleCompletion(pool);
  return {
    provider: "oracle",
    transaction: (operation, options) => core.transaction((tx) => operation(compose(tx)), options),
  };
}
