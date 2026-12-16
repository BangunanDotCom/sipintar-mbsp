import { oracleAssignmentApply, oracleAssignmentScope } from "./review.js";
// Portal, submission, analytics and outbox data operations for the synthetic
// (training) modules. Business rules stay in the modules; each provider below
// supplies the same transaction-scoped reads and writes. PostgreSQL keeps the
// queries the modules used before; Oracle runs the equivalent SQL against the
// STL_* tables (database/oracle/*.sql) through the least-privilege runtime user.
import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { ApplicationDraft, ApplicationPremises } from "@prisma/client";
import oracledb from "oracledb";
import { fail } from "../auth.js";
import { draftInactivityDays } from "../../../../packages/shared/src/draft-inactivity.js";
import { oracleJson } from "../oracle/codecs.js";
import { oracleInList, oracleTable, queryRows, requireRecord, timestamp } from "../oracle/query.js";
import {
  reviewAssignmentJoin,
  reviewAssignmentScope,
  trainingCaseTransfersEnabled,
} from "../synthetic-review-routing.js";
import { oracleScope as oracleTxScope, perTransaction, requirePg } from "./pg-only.js";
import type { SyntheticCoreTx } from "./types.js";

type Tx = Prisma.TransactionClient;

export type SubmissionRecord = {
  id: string;
  draftId: string;
  draftVersion: number;
  key: string;
  actorId: string;
  declarationVersion: string;
  policyVersion: string;
  previousId: string | null;
  snapshot: Prisma.JsonValue;
  createdAt: Date;
};
export type SubmissionInsert = Omit<SubmissionRecord, "id" | "createdAt">;

export type InventoryUnit = {
  id: string;
  unitLabel: string;
  floorLinks: { floorId: string }[];
};
export type Inventory = {
  premises: (ApplicationPremises & { units: InventoryUnit[] }) | null;
  floors: {
    id: string;
    draftId: string;
    floorLabel: string;
    position: number;
    rooms: number;
    beds: number;
    workers: number;
    areaSqm: Prisma.Decimal;
    facilities: Prisma.JsonValue;
  }[];
};
export type EvidenceRow = {
  id: string;
  category: string;
  version: number;
  scanStatus: string;
  verificationStatus: string;
  scope: { unitId: string | null; floorId: string | null } | null;
};
export type FixtureDocument = {
  document: {
    id: string;
    draftId: string;
    category: string;
    version: number;
    fileName: string;
    mimeType: string;
    byteSize: number;
    sha256: string;
    uploadedBy: string;
    storageKey: string;
    scanStatus: string;
    verificationStatus: string;
  };
  scope: { documentId: string; draftId: string; floorId: string | null; unitId: string | null };
};
export type StaleDraft = {
  id: string;
  version: number;
  initiatedByUserId: string;
  updatedAt: Date;
};
export type StaleDraftFilter = { district?: string; ids?: string[]; id?: string; version?: number };
export type OutboxInsert = {
  id?: string;
  draftId: string | null;
  draftVersion: number | null;
  recipientId: string;
  source: "SUPERVISOR" | "SCHEDULE";
  kind?: string;
  context?: Prisma.InputJsonValue | null;
  dedupeKey: string;
  availableAt?: Date;
  notifiedAt?: Date | null;
};
export type OutboxSummary = {
  draftId: string | null;
  draftVersion: number | null;
  source: string;
  status: string;
  createdAt: Date;
  attempts: number;
};
export type NotificationInsert = { userId: string; type: string; title: string; message: string };

export type ReportOfficer = {
  operator: { userId: string };
  district: string;
  role: "PIC_KAWASAN" | "PPSK";
  baselineAssignment: boolean;
};
export type ReportFilters = {
  from: Date | null;
  until: Date | null;
  category?: string;
  /** K07 SLA boundary (epoch ms): referrals stamped before it are due. */
  dueBefore: number;
};
export type ReportCounts = {
  status: "SUBMITTED" | "CORRECTION_REQUESTED" | "COMPLETE" | "REGISTERED";
  cases: number;
  firstPaid: number;
  secondPaid: number;
  referred: number;
  overdue: number;
  closed: number;
};
export type ArchiveRegisterRows = {
  controls: { action: string; count: number }[];
  finance: { action: string; event: string; count: number }[];
};

export interface PortalData {
  drafts: {
    /** The applicant's open draft (authorizedDraft without the company check). */
    owned(userId: string, id: string): Promise<ApplicationDraft | null>;
    /** Row lock on the draft; returns the current version (null if absent). */
    lockVersion(id: string): Promise<number | null>;
    /** Optimistic version claim (version + 1); false if the version moved. */
    claimVersion(id: string, version: number): Promise<boolean>;
    /** Drafts inactive for the K-reminder period, eligible for a reminder. */
    stale(filter: StaleDraftFilter, limit: number): Promise<StaleDraft[]>;
  };
  submissions: {
    byKey(draftId: string, key: string): Promise<SubmissionRecord | null>;
    latest(draftId: string): Promise<SubmissionRecord | null>;
    /** District-scoped read (snapshot districtId) when a district is given. */
    read(id: string, district?: string): Promise<SubmissionRecord | null>;
    create(data: SubmissionInsert): Promise<SubmissionRecord>;
    correctionRequested(id: string | null): Promise<boolean>;
  };
  inventory: {
    load(draftId: string): Promise<Inventory>;
    evidence(draftId: string, fixtureOnly: boolean): Promise<EvidenceRow[]>;
    /** Shared lock on the draft's documents so a scan change waits for the capture. */
    lockDocuments(draftId: string): Promise<void>;
    fixtureVersions(draftId: string, categories: string[]): Promise<Map<string, number>>;
    supersedeFixtures(draftId: string): Promise<void>;
    createFixtures(rows: FixtureDocument[]): Promise<void>;
    floorIds(draftId: string): Promise<{ id: string }[]>;
    premisesSummary(draftId: string): Promise<{
      buildingType: string | null;
      certificateType: string | null;
      units: { id: string }[];
    } | null>;
  };
  outbox: {
    /** Insert reminders; duplicate dedupe keys are skipped. Returns rows inserted. */
    enqueue(rows: OutboxInsert[]): Promise<number>;
    forDrafts(kind: string, draftIds: string[], take: number): Promise<OutboxSummary[]>;
    statusCounts(): Promise<{ status: string; count: number }[]>;
    /** The ten most recent reminder worker runs (time and outcome only). */
    recentRuns(): Promise<{ createdAt: Date; outcome: string }[]>;
  };
  notifications: {
    create(rows: NotificationInsert[]): Promise<void>;
  };
  analytics: {
    /** Case counts by status for the officer's scope. Not paginated (F-07). */
    applications(officer: ReportOfficer, filters: ReportFilters): Promise<ReportCounts[]>;
    /** Closed cases, newest first, 21 rows from (page-1)*20. */
    archivePage(
      officer: ReportOfficer,
      page: number,
      retention: { cutoff: Date } | null,
    ): Promise<{ id: string; closedAt: Date }[]>;
    /** District register totals (K13/K21), independent of the archive page. */
    archiveRegister(officer: ReportOfficer): Promise<ArchiveRegisterRows>;
  };
}

export function portalData(tx: SyntheticCoreTx): PortalData {
  return tx.provider === "oracle" ? oraclePortalOps(tx) : postgresPortal(requirePg(tx, "postgres"));
}

// ---------------------------------------------------------------- PostgreSQL

// A case is counted only while the version captured in its snapshot is still
// authorized. The query needs no company names, document paths or staff IDs.
const liveAuthority = Prisma.sql`
  ((s.snapshot->>'capacity' = 'INDIVIDUAL' AND s.snapshot->'companyId' = 'null'::jsonb)
   OR (s.snapshot->>'capacity' = 'COMPANY' AND EXISTS (
     SELECT 1
     FROM company_representatives r
     JOIN companies c ON c.id = r."companyId" AND c.status = 'ACTIVE'
     JOIN delegation_documents d ON d.id = r."verifiedDocumentId"
       AND d."representativeId" = r.id AND d."companyId" = c.id
     WHERE r."userId" = s."actorId" AND r.status = 'VERIFIED'
       AND r.id = s.snapshot->>'representativeId'
       AND c.id = s.snapshot->>'companyId'
       AND r."startsAt" <= CURRENT_TIMESTAMP AND (r."endsAt" IS NULL OR r."endsAt" > CURRENT_TIMESTAMP)
       AND d.id = s.snapshot->'authorityProof'->>'id'
       AND d.version::text = s.snapshot->'authorityProof'->>'version'
       AND d.sha256 = s.snapshot->'authorityProof'->>'sha256'
       AND d."authorityType" = r."authorityType"
       AND d."supersededAt" IS NULL AND d."revokedAt" IS NULL
       AND d."validFrom" <= CURRENT_TIMESTAMP AND (d."validUntil" IS NULL OR d."validUntil" > CURRENT_TIMESTAMP)
       AND d."mimeType" = 'application/pdf' AND d."byteSize" > 0
       AND d."scanStatus" = 'CLEAN' AND d."scanSha256" = d.sha256
       AND btrim(d."scanEngine") <> '' AND d."scanValidUntil" > CURRENT_TIMESTAMP
       AND d."scanLeaseToken" IS NULL AND d."scanLeaseExpiresAt" IS NULL
       AND octet_length(d.content) = d."byteSize" AND encode(sha256(d.content), 'hex') = d.sha256
   )))
`;

/** PostgreSQL predicate (d, p, u aliases) for drafts due an inactivity reminder. */
export const eligibleDraft = Prisma.sql`
  d.status = 'DRAFT'
  AND d."updatedAt" <= CURRENT_TIMESTAMP - (${draftInactivityDays} * interval '1 day')
  AND p."districtId" IN ('SPU', 'SPT', 'SPS')
  AND u.kind = 'APPLICANT' AND u.status = 'ACTIVE' AND u."emailVerified"
  AND lower(u.email) LIKE '%@example.test'
  AND NOT EXISTS (SELECT 1 FROM synthetic_submissions s WHERE s."draftId" = d.id)
  AND (
    d.capacity = 'INDIVIDUAL' OR
    (d.capacity = 'COMPANY' AND EXISTS (
      SELECT 1 FROM company_representatives r JOIN companies c ON c.id = r."companyId"
      WHERE r."userId" = d."initiatedByUserId" AND c.id = d."companyId"
        AND c.status = 'ACTIVE' AND r.status <> 'REVOKED'
        AND r."startsAt" <= CURRENT_TIMESTAMP AND (r."endsAt" IS NULL OR r."endsAt" > CURRENT_TIMESTAMP)
    ))
  )
`;

function staleScope(filter: StaleDraftFilter) {
  const parts: Prisma.Sql[] = [];
  if (filter.ids) parts.push(filter.ids.length ? Prisma.sql`d.id IN (${Prisma.join(filter.ids)})` : Prisma.sql`FALSE`);
  if (filter.id !== undefined) parts.push(Prisma.sql`d.id = ${filter.id}`);
  if (filter.version !== undefined) parts.push(Prisma.sql`d.version = ${filter.version}`);
  if (filter.district !== undefined) parts.push(Prisma.sql`p."districtId" = ${filter.district}`);
  return parts.length ? Prisma.join(parts, " AND ") : Prisma.sql`TRUE`;
}

function postgresPortal(tx: Tx): PortalData {
  return {
    drafts: {
      owned: (userId, id) =>
        tx.applicationDraft.findFirst({
          where: { id, initiatedByUserId: userId, status: "DRAFT" },
        }),
      async lockVersion(id) {
        const [current] = await tx.$queryRaw<{ version: number }[]>`
          SELECT version FROM application_drafts WHERE id = ${id} FOR UPDATE`;
        return current?.version ?? null;
      },
      async claimVersion(id, version) {
        const claim = await tx.applicationDraft.updateMany({
          where: { id, version },
          data: { version: { increment: 1 } },
        });
        return claim.count === 1;
      },
      stale: (filter, limit) => tx.$queryRaw<StaleDraft[]>`
        SELECT d.id, d.version, d."initiatedByUserId", d."updatedAt"
        FROM application_drafts d
        JOIN application_premises p ON p."draftId" = d.id
        JOIN users u ON u.id = d."initiatedByUserId"
        WHERE ${eligibleDraft} AND ${staleScope(filter)}
        ORDER BY d."updatedAt", d.id LIMIT ${limit}
      `,
    },
    submissions: {
      byKey: (draftId, key) =>
        tx.syntheticSubmission.findUnique({ where: { draftId_key: { draftId, key } } }),
      latest: (draftId) =>
        tx.syntheticSubmission.findFirst({
          where: { draftId },
          orderBy: { draftVersion: "desc" },
        }),
      async read(id, district) {
        if (!district) return tx.syntheticSubmission.findUnique({ where: { id } });
        const [row] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM synthetic_submissions
          WHERE id = ${id} AND snapshot->>'districtId' = ${district}`;
        return row ? tx.syntheticSubmission.findUnique({ where: { id } }) : null;
      },
      create: (data) =>
        tx.syntheticSubmission.create({
          data: { ...data, snapshot: data.snapshot as Prisma.InputJsonValue },
        }),
      async correctionRequested(id) {
        return (
          id !== null &&
          Boolean(
            await tx.auditLog.findFirst({
              where: { target: id, action: "SYNTHETIC_PORTAL_CORRECTION_REQUESTED", outcome: "SUCCESS" },
              select: { id: true },
            }),
          )
        );
      },
    },
    inventory: {
      async load(draftId) {
        const premises = await tx.applicationPremises.findUnique({
          where: { draftId },
          include: {
            units: {
              orderBy: { id: "asc" },
              include: { floorLinks: { orderBy: { floorId: "asc" } } },
            },
          },
        });
        const floors = await tx.premiseFloor.findMany({
          where: { draftId },
          orderBy: { position: "asc" },
        });
        return { premises, floors };
      },
      evidence: (draftId, fixtureOnly) =>
        tx.applicationDocument.findMany({
          where: {
            draftId,
            supersededAt: null,
            ...(fixtureOnly ? { storageKey: { startsWith: "issue31-fixture/" } } : {}),
          },
          select: {
            id: true,
            category: true,
            version: true,
            scanStatus: true,
            verificationStatus: true,
            scope: { select: { unitId: true, floorId: true } },
          },
          orderBy: { id: "asc" },
        }),
      async lockDocuments(draftId) {
        await tx.$queryRaw`SELECT id FROM application_documents WHERE "draftId" = ${draftId} FOR SHARE`;
      },
      async fixtureVersions(draftId, categories) {
        const prior = await tx.applicationDocument.groupBy({
          by: ["category"],
          where: { draftId, category: { in: categories } },
          _max: { version: true },
        });
        return new Map(prior.map((row) => [row.category, row._max.version ?? 0]));
      },
      async supersedeFixtures(draftId) {
        await tx.applicationDocument.updateMany({
          where: {
            draftId,
            supersededAt: null,
            storageKey: { startsWith: "issue31-fixture/" },
          },
          data: { supersededAt: new Date() },
        });
      },
      async createFixtures(rows) {
        await tx.applicationDocument.createMany({ data: rows.map(({ document }) => document) });
        await tx.draftDocumentScope.createMany({ data: rows.map(({ scope }) => scope) });
      },
      floorIds: (draftId) =>
        tx.premiseFloor.findMany({ where: { draftId }, select: { id: true } }),
      premisesSummary: (draftId) =>
        tx.applicationPremises.findUnique({
          where: { draftId },
          select: { buildingType: true, certificateType: true, units: { select: { id: true } } },
        }),
    },
    outbox: {
      async enqueue(rows) {
        if (!rows.length) return 0;
        const result = await tx.trainingReminderOutbox.createMany({
          data: rows.map((row) => ({
            ...row,
            context: row.context === null ? Prisma.DbNull : row.context,
          })),
          skipDuplicates: true,
        });
        return result.count;
      },
      forDrafts: (kind, draftIds, take) =>
        tx.trainingReminderOutbox.findMany({
          where: { kind, draftId: { in: draftIds } },
          take,
          orderBy: { createdAt: "desc" },
          select: {
            draftId: true,
            draftVersion: true,
            source: true,
            status: true,
            createdAt: true,
            attempts: true,
          },
        }),
      async statusCounts() {
        const rows = await tx.trainingReminderOutbox.groupBy({
          by: ["status"],
          _count: { _all: true },
          orderBy: { status: "asc" },
        });
        return rows.map(({ status, _count }) => ({ status, count: _count._all }));
      },
      recentRuns: () =>
        tx.auditLog.findMany({
          where: { action: "SYNTHETIC_REMINDER_RUN" },
          select: { createdAt: true, outcome: true },
          orderBy: { createdAt: "desc" },
          take: 10,
        }),
    },
    notifications: {
      async create(rows) {
        if (rows.length) await tx.notification.createMany({ data: rows });
      },
    },
    analytics: {
      async applications(officer, input) {
        // PostgreSQL can compile this scoped aggregate afresh on each request.
        // Keep this tuning local to the reporting transaction.
        await tx.$executeRaw`SET LOCAL jit = off`;
        return tx.$queryRaw<ReportCounts[]>`
        WITH corrected AS MATERIALIZED (
          SELECT "previousId", "draftId" FROM synthetic_submissions
          WHERE "previousId" IS NOT NULL
        ),
        eligible AS (
          SELECT s.id FROM synthetic_submissions s ${reviewAssignmentJoin}
          WHERE ${reviewAssignmentScope(officer)}
            AND s."policyVersion" LIKE 'SYNTHETIC-%'
            AND s."actorId" <> ${officer.operator.userId}
            AND NOT EXISTS (
              SELECT 1 FROM corrected child
              WHERE child."previousId" = s.id AND child."draftId" = s."draftId"
            )
            ${input.from ? Prisma.sql`AND s."createdAt" >= ${input.from}` : Prisma.empty}
            ${input.until ? Prisma.sql`AND s."createdAt" < ${input.until}` : Prisma.empty}
            ${input.category ? Prisma.sql`AND lower(s.snapshot->>'buildingType') = lower(${input.category})` : Prisma.empty}
            AND ${liveAuthority}
        ),
        -- Each case has one active referral epoch. Only the last department
        -- action after that epoch can satisfy it. ACK does not satisfy the SLA.
        workflow AS (
          SELECT a.target, a."activeRole", a.metadata->'command' AS command,
            CASE WHEN a.metadata->>'version' ~ '^[1-9][0-9]{0,3}$'
              THEN (a.metadata->>'version')::int END AS version,
            CASE WHEN a.metadata->>'timestamp' ~ '^[0-9]{1,15}$'
              THEN (a.metadata->>'timestamp')::bigint END AS timestamp
          FROM eligible JOIN audit_logs a ON a.target = eligible.id
          WHERE a.outcome = 'SUCCESS' AND a.action = 'SYNTHETIC_PORTAL_COMPLETION'
        ),
        latest_referrals AS (
          SELECT DISTINCT ON (target) target, version, timestamp, command
          FROM workflow
          WHERE command->>'action' IN ('REFER','REREFER') AND version IS NOT NULL
          ORDER BY target, version DESC
        ),
        due_departments AS (
          SELECT r.target, r.version, d.role
          FROM latest_referrals r
          CROSS JOIN (VALUES ('PERANCANG_BANDAR'), ('KEJURUTERAAN')) AS d(role)
          WHERE r.timestamp < ${input.dueBefore}::bigint
            AND (r.command->>'action' = 'REFER' OR (r.command->'departments') ? d.role)
        ),
        latest_comments AS (
          SELECT DISTINCT ON (c.target, department) c.target,
            CASE WHEN c.command->>'action' = 'COMMENT' THEN c."activeRole"
              ELSE c.command->>'department' END AS department,
            c.command->>'action' AS action, c.version
          FROM workflow c
          JOIN latest_referrals r ON r.target = c.target AND c.version > r.version
          WHERE c.command->>'action' IN ('COMMENT','RETURN_COMMENT')
          ORDER BY c.target, department, c.version DESC
        ),
        -- F-16: a referral whose latest paper action is SUBMIT_PAPER is no longer overdue.
        latest_papers AS (
          SELECT DISTINCT ON (p.target) p.target, p.command->>'action' AS action
          FROM workflow p
          JOIN latest_referrals r ON r.target = p.target AND p.version > r.version
          WHERE p.command->>'action' IN ('SUBMIT_PAPER','RETURN_PAPER')
          ORDER BY p.target, p.version DESC
        ),
        overdue_referrals AS (
          SELECT DISTINCT d.target FROM due_departments d
          LEFT JOIN latest_comments c ON c.target = d.target AND c.department = d.role
          LEFT JOIN latest_papers p ON p.target = d.target
          WHERE c.action IS DISTINCT FROM 'COMMENT'
            AND p.action IS DISTINCT FROM 'SUBMIT_PAPER'
        ),
        journal AS (
          SELECT eligible.id,
            CASE
              WHEN bool_or(a.action = 'SYNTHETIC_PORTAL_REGISTERED') THEN 'REGISTERED'
              WHEN bool_or(a.action = 'SYNTHETIC_PORTAL_CORRECTION_REQUESTED') THEN 'CORRECTION_REQUESTED'
              WHEN bool_or(a.action = 'SYNTHETIC_PORTAL_COMPLETE') THEN 'COMPLETE'
              ELSE 'SUBMITTED'
            END AS status,
            bool_or(a.action = 'SYNTHETIC_PORTAL_INVOICE_SETTLED') AS first_paid,
            bool_or(a.action = 'SYNTHETIC_PORTAL_COMPLETION' AND a.metadata->'command'->>'action' = 'SETTLE_SECOND') AS second_paid,
            bool_or(a.action = 'SYNTHETIC_PORTAL_COMPLETION' AND a.metadata->'command'->>'action' = 'REFER') AS referred,
            bool_or(a.action = 'SYNTHETIC_PORTAL_COMPLETION' AND a.metadata->'command'->>'action' = 'CLOSE') AS closed,
            bool_or(o.target IS NOT NULL) AS overdue
          FROM eligible
          LEFT JOIN audit_logs a ON a.target = eligible.id AND a.outcome = 'SUCCESS'
            AND a.action LIKE 'SYNTHETIC_PORTAL_%'
          LEFT JOIN overdue_referrals o ON o.target = eligible.id
          GROUP BY eligible.id
        )
        SELECT status, count(*)::int AS cases,
          count(*) FILTER (WHERE first_paid)::int AS "firstPaid",
          count(*) FILTER (WHERE second_paid)::int AS "secondPaid",
          count(*) FILTER (WHERE referred)::int AS referred,
          count(*) FILTER (WHERE overdue AND NOT closed)::int AS overdue,
          count(*) FILTER (WHERE closed)::int AS closed
        FROM journal GROUP BY status ORDER BY status
      `;
      },
      archivePage(officer, page, retention) {
        const cutoff = retention?.cutoff ?? null;
        // Project the validated overlay before pagination. A corrupt or over-limit
        // stream is ineligible and cannot consume a slot on a retention page.
        const retentionFilter = cutoff ? Prisma.sql`
      AND (SELECT
        count(*) <= 100
        AND count(*) = count(DISTINCT control.version)
        AND COALESCE(max(control.version), 0) = count(*)
        AND COALESCE(bool_and(control.valid), true)
        AND NOT COALESCE(bool_or(control.action = 'REQUEST_REOPEN'), false)
        AND COALESCE((array_agg(control.action ORDER BY control.version DESC)
          FILTER (WHERE control.action IN ('PLACE_HOLD','RELEASE_HOLD')))[1], 'RELEASE_HOLD') = 'RELEASE_HOLD'
      FROM (
        SELECT
          CASE WHEN jsonb_typeof(log.metadata->'version') = 'number'
            AND log.metadata->>'version' ~ '^[1-9][0-9]{0,2}$'
            THEN (log.metadata->>'version')::int END AS version,
          log.metadata->>'action' AS action,
          CASE WHEN jsonb_typeof(log.metadata) = 'object' THEN
            log.metadata - ARRAY['version','action','reason'] = '{}'::jsonb
            AND COALESCE(log.metadata->>'action' IN ('PLACE_HOLD','RELEASE_HOLD','REQUEST_REOPEN'), false)
            AND COALESCE(jsonb_typeof(log.metadata->'reason') = 'string'
              AND length(btrim(log.metadata->>'reason')) BETWEEN 5 AND 500, false)
          ELSE false END AS valid
        FROM audit_logs log
        WHERE log.target = s.id AND log.action = 'SYNTHETIC_ARCHIVE_CONTROL'
          AND log.outcome = 'SUCCESS'
        LIMIT 101
      ) control)` : Prisma.empty;
        return tx.$queryRaw<{ id: string; closedAt: Date }[]>`
        SELECT s.id, max(a."createdAt") AS "closedAt"
        FROM synthetic_submissions s
        ${reviewAssignmentJoin}
        JOIN audit_logs a ON a.target = s.id AND a.outcome = 'SUCCESS'
          AND a.action = 'SYNTHETIC_PORTAL_COMPLETION' AND a.metadata->'command'->>'action' = 'CLOSE'
        WHERE ${reviewAssignmentScope(officer)}
          AND s."actorId" <> ${officer.operator.userId}
          AND s."policyVersion" LIKE 'SYNTHETIC-%'
          AND NOT EXISTS (SELECT 1 FROM synthetic_submissions child
            WHERE child."previousId" = s.id AND child."draftId" = s."draftId")
          AND ${liveAuthority}
          ${retentionFilter}
        GROUP BY s.id
        ${cutoff ? Prisma.sql`HAVING max(a."createdAt") <= ${cutoff}` : Prisma.empty}
        ORDER BY max(a."createdAt") DESC, s.id DESC
        LIMIT 21 OFFSET ${(page - 1) * 20}
      `;
      },
      async archiveRegister(officer) {
        // K13: ordinary and exceptional reopen activity in this district.
        const controls = await tx.$queryRaw<{ action: string; count: number }[]>`
          SELECT log.metadata->>'action' AS action, count(*)::int AS count
          FROM synthetic_submissions s
          ${reviewAssignmentJoin}
          JOIN audit_logs log ON log.target = s.id AND log.action = 'SYNTHETIC_ARCHIVE_CONTROL'
            AND log.outcome = 'SUCCESS'
          WHERE ${reviewAssignmentScope(officer)} AND s."policyVersion" LIKE 'SYNTHETIC-%'
          GROUP BY 1`;
        // K21: recollection and waiver activity in this district.
        const finance = await tx.$queryRaw<{ action: string; event: string; count: number }[]>`
          SELECT log.action, log.metadata->>'event' AS event, count(*)::int AS count
          FROM synthetic_submissions s
          ${reviewAssignmentJoin}
          JOIN audit_logs log ON log.target = s.id AND log.outcome = 'SUCCESS'
            AND log.action IN ('SYNTHETIC_FINANCIAL_RECOLLECTION', 'SYNTHETIC_FINANCIAL_WAIVER')
          WHERE ${reviewAssignmentScope(officer)} AND s."policyVersion" LIKE 'SYNTHETIC-%'
          GROUP BY 1, 2`;
        return { controls, finance };
      },
    },
  };
}

// -------------------------------------------------------------------- Oracle

const submissionColumns = `S.ID AS "id", S.DRAFT_ID AS "draftId", S.DRAFT_VERSION AS "draftVersion",
  S.KEY AS "key", S.ACTOR_ID AS "actorId", S.DECLARATION_VERSION AS "declarationVersion",
  S.POLICY_VERSION AS "policyVersion", S.PREVIOUS_ID AS "previousId", S.SNAPSHOT AS "snapshot",
  S.CREATED_AT AS "createdAt"`;
const premiseColumns = [
  "id", "draftId", "address", "postcode", "lotNumber", "locality", "districtId",
  "latitude", "longitude", "locationSource", "boundaryStatus", "buildingType",
  "currentUse", "involvedFloors", "accommodationUnits", "totalRooms", "floorAreaSqm",
  "proposedWorkers", "certificateType", "certificateNumber", "createdAt", "updatedAt",
]
  .map((name) => `P.${name.replace(/[A-Z]/g, (c) => "_" + c).toUpperCase()} AS "${name}"`)
  .join(", ");

/** PostgreSQL `->>` text of a JSON value. */
function jsonText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : JSON.stringify(value);
}
/** PostgreSQL jsonb `?` (string element, object key or equal string scalar). */
function jsonHas(value: unknown, key: string) {
  if (Array.isArray(value)) return value.some((item) => item === key);
  if (value && typeof value === "object") return Object.hasOwn(value, key);
  return value === key;
}
function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

type CaseEvent = { target: string; action: string; activeRole: string | null; metadata: unknown };

/** Oracle twin of the PostgreSQL `journal`/`overdue_referrals` aggregate for one case. */
export function reportCase(events: CaseEvent[], dueBefore: number) {
  const workflow = events
    .filter((event) => event.action === "SYNTHETIC_PORTAL_COMPLETION")
    .map((event) => {
      const meta = (event.metadata && typeof event.metadata === "object" ? event.metadata : {}) as Record<string, unknown>;
      const command = meta.command as Record<string, unknown> | undefined;
      const versionText = jsonText(meta.version);
      const stampText = jsonText(meta.timestamp);
      return {
        activeRole: event.activeRole,
        command,
        action: command && typeof command === "object" && !Array.isArray(command) ? jsonText(command.action) : null,
        version: versionText !== null && /^[1-9][0-9]{0,3}$/.test(versionText) ? Number(versionText) : null,
        timestamp: stampText !== null && /^[0-9]{1,15}$/.test(stampText) ? Number(stampText) : null,
      };
    });
  const field = (command: Record<string, unknown> | undefined, key: string) =>
    command && typeof command === "object" && !Array.isArray(command) ? command[key] : undefined;
  let referral: (typeof workflow)[number] | null = null;
  for (const row of workflow)
    if ((row.action === "REFER" || row.action === "REREFER") && row.version !== null &&
        (!referral || row.version > referral.version!))
      referral = row;
  let overdue = false;
  if (referral && referral.timestamp !== null && referral.timestamp < dueBefore) {
    const after = workflow.filter((row) => row.version !== null && row.version > referral!.version!);
    const latestBy = <T extends { version: number | null }>(rows: T[]) =>
      rows.reduce<T | null>((best, row) => (!best || row.version! > best.version! ? row : best), null);
    const paper = latestBy(after.filter((row) => row.action === "SUBMIT_PAPER" || row.action === "RETURN_PAPER"));
    for (const role of ["PERANCANG_BANDAR", "KEJURUTERAAN"]) {
      if (referral.action !== "REFER" && !jsonHas(field(referral.command, "departments"), role)) continue;
      const comment = latestBy(
        after.filter(
          (row) =>
            (row.action === "COMMENT" && row.activeRole === role) ||
            (row.action === "RETURN_COMMENT" && jsonText(field(row.command, "department")) === role),
        ),
      );
      if (comment?.action !== "COMMENT" && paper?.action !== "SUBMIT_PAPER") overdue = true;
    }
  }
  const has = (action: string) => events.some((event) => event.action === action);
  const did = (command: string) => workflow.some((row) => row.action === command);
  const status: ReportCounts["status"] = has("SYNTHETIC_PORTAL_REGISTERED")
    ? "REGISTERED"
    : has("SYNTHETIC_PORTAL_CORRECTION_REQUESTED")
      ? "CORRECTION_REQUESTED"
      : has("SYNTHETIC_PORTAL_COMPLETE")
        ? "COMPLETE"
        : "SUBMITTED";
  const closed = did("CLOSE");
  return {
    status,
    firstPaid: has("SYNTHETIC_PORTAL_INVOICE_SETTLED"),
    secondPaid: did("SETTLE_SECOND"),
    referred: did("REFER"),
    closed,
    overdue: overdue && !closed,
  };
}

const oraclePortalOps = perTransaction((tx) => oraclePortal(tx));

function oraclePortal(tx: SyntheticCoreTx): PortalData {
  const { connection, pool } = oracleTxScope(tx, "portal");
  // Owner-qualified names come from the pool configuration on the core tx.
  const table = async (name: `STL_${string}`) => oracleTable(pool, name);
  const rows = <T>(sql: string, binds: oracledb.BindParameters = {}) => queryRows<T>(connection, sql, binds);

  async function readSubmission(where: string, binds: Record<string, unknown>, order = "") {
    const submissions = await table("STL_SYNTHETIC_SUBMISSIONS");
    const [row] = await rows<Omit<SubmissionRecord, "snapshot"> & { snapshot: string }>(
      `SELECT ${submissionColumns} FROM ${submissions} S WHERE ${where} ${order} FETCH FIRST 1 ROW ONLY`,
      binds as oracledb.BindParameters,
    );
    return row ? { ...row, snapshot: JSON.parse(row.snapshot) as Prisma.JsonValue } : null;
  }

  // Oracle cannot hash a BLOB for the runtime account, so the delegation proof
  // content is verified here (length + SHA-256), the same as liveAuthority.
  async function liveCases(
    cases: { id: string; actorId: string; snapshot: string }[],
  ): Promise<Set<string>> {
    const live = new Set<string>();
    const reps = await table("STL_COMPANY_REPRESENTATIVES");
    const companies = await table("STL_COMPANIES");
    const documents = await table("STL_DELEGATION_DOCUMENTS");
    const proofs = new Map<string, boolean>();
    for (const item of cases) {
      const snapshot = parseJson(item.snapshot);
      if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) continue;
      const s = snapshot as Record<string, unknown>;
      if (jsonText(s.capacity) === "INDIVIDUAL" && Object.hasOwn(s, "companyId") && s.companyId === null) {
        live.add(item.id);
        continue;
      }
      if (jsonText(s.capacity) !== "COMPANY") continue;
      const proof = (s.authorityProof && typeof s.authorityProof === "object" ? s.authorityProof : {}) as Record<string, unknown>;
      const binds = {
        actor: item.actorId,
        rep: jsonText(s.representativeId),
        company: jsonText(s.companyId),
        doc: jsonText(proof.id),
        sha: jsonText(proof.sha256),
      };
      if (Object.values(binds).some((value) => value === null)) continue;
      const [doc] = await rows<{ ID: string; VERSION: number; SHA256: string; BYTE_SIZE: number }>(
        `SELECT D.ID, D.VERSION, D.SHA256, D.BYTE_SIZE
           FROM ${reps} R
           JOIN ${companies} C ON C.ID=R.COMPANY_ID AND C.STATUS='ACTIVE'
           JOIN ${documents} D ON D.ID=R.VERIFIED_DOCUMENT_ID AND D.REPRESENTATIVE_ID=R.ID AND D.COMPANY_ID=C.ID
          WHERE R.USER_ID=:actor AND R.STATUS='VERIFIED' AND R.ID=:rep AND C.ID=:company
            AND R.STARTS_AT<=SYSTIMESTAMP AND (R.ENDS_AT IS NULL OR R.ENDS_AT>SYSTIMESTAMP)
            AND D.ID=:doc AND D.SHA256=:sha AND D.AUTHORITY_TYPE=R.AUTHORITY_TYPE
            AND D.SUPERSEDED_AT IS NULL AND D.REVOKED_AT IS NULL
            AND D.VALID_FROM<=SYSTIMESTAMP AND (D.VALID_UNTIL IS NULL OR D.VALID_UNTIL>SYSTIMESTAMP)
            AND D.MIME_TYPE='application/pdf' AND D.BYTE_SIZE>0
            AND D.SCAN_STATUS='CLEAN' AND D.SCAN_SHA256=D.SHA256
            AND TRIM(D.SCAN_ENGINE) IS NOT NULL AND D.SCAN_VALID_UNTIL>SYSTIMESTAMP
            AND D.SCAN_LEASE_TOKEN IS NULL AND D.SCAN_LEASE_EXPIRES_AT IS NULL
            AND DBMS_LOB.GETLENGTH(D.CONTENT)=D.BYTE_SIZE`,
        binds as oracledb.BindParameters,
      );
      if (!doc || String(doc.VERSION) !== jsonText(proof.version)) continue;
      let clean = proofs.get(doc.ID);
      if (clean === undefined) {
        const { rows: content } = await connection.execute<{ CONTENT: Buffer }>(
          `SELECT CONTENT FROM ${documents} WHERE ID=:id`,
          { id: doc.ID },
          {
            outFormat: oracledb.OUT_FORMAT_OBJECT,
            fetchTypeHandler: ({ dbType }) =>
              dbType === oracledb.DB_TYPE_BLOB ? { type: oracledb.BUFFER } : undefined,
          },
        );
        const bytes = content?.[0]?.CONTENT;
        clean =
          Buffer.isBuffer(bytes) &&
          bytes.length === doc.BYTE_SIZE &&
          createHash("sha256").update(bytes).digest("hex") === doc.SHA256;
        proofs.set(doc.ID, clean);
      }
      if (clean) live.add(item.id);
    }
    return live;
  }

  const assignment = oracleAssignmentApply({
    submissions: oracleTable(pool, "STL_SYNTHETIC_SUBMISSIONS"),
    transfers: oracleTable(pool, "STL_SYNTH_CASE_TRANSFERS"),
  });
  function oracleScope(officer: ReportOfficer) {
    return oracleAssignmentScope({
      ...officer, userId: officer.operator.userId, transfersEnabled: trainingCaseTransfersEnabled(),
    });
  }

  async function scopedCases(officer: ReportOfficer, extra = "", extraBinds: Record<string, unknown> = {}) {
    const submissions = await table("STL_SYNTHETIC_SUBMISSIONS");
    const scope = oracleScope(officer);
    return rows<{ id: string; actorId: string; snapshot: string }>(
      `SELECT S.ID AS "id", S.ACTOR_ID AS "actorId", S.SNAPSHOT AS "snapshot"
         FROM ${submissions} S ${assignment}
        WHERE ${scope.sql} AND S.POLICY_VERSION LIKE 'SYNTHETIC-%' AND S.ACTOR_ID<>:actor
          AND NOT EXISTS (SELECT 1 FROM ${submissions} C WHERE C.PREVIOUS_ID=S.ID AND C.DRAFT_ID=S.DRAFT_ID)
          ${extra}
        ORDER BY S.ID`,
      { ...scope.binds, actor: officer.operator.userId, ...extraBinds } as oracledb.BindParameters,
    );
  }

  async function eventsFor(ids: string[], where: string) {
    const audit = await table("STL_AUDIT_LOGS");
    const out: (CaseEvent & { createdAt: Date })[] = [];
    for (let offset = 0; offset < ids.length; offset += 500) {
      const list = oracleInList("TARGET", ids.slice(offset, offset + 500), "IN", "t_");
      const page = await rows<{ target: string; action: string; activeRole: string | null; metadata: string | null; createdAt: Date }>(
        `SELECT TARGET AS "target", ACTION AS "action", ACTIVE_ROLE AS "activeRole",
                METADATA AS "metadata", CREATED_AT AS "createdAt"
           FROM ${audit} WHERE ${list.sql} AND OUTCOME='SUCCESS' AND ${where}`,
        list.binds,
      );
      for (const row of page) out.push({ ...row, metadata: parseJson(row.metadata) });
    }
    return out;
  }

  return {
    drafts: {
      async owned(userId, id) {
        const drafts = await table("STL_APPLICATION_DRAFTS");
        const [row] = await rows<Record<string, unknown>>(
          `SELECT ID AS "id", INITIATED_BY_USER_ID AS "initiatedByUserId", CAPACITY AS "capacity",
                  OFFICIAL_APPLICANT_USER_ID AS "officialApplicantUserId", COMPANY_ID AS "companyId",
                  INITIATOR_SNAPSHOT AS "initiatorSnapshot", APPLICANT_SNAPSHOT AS "applicantSnapshot",
                  REPRESENTATIVE_SNAPSHOT AS "representativeSnapshot", NOTES AS "notes", STATUS AS "status",
                  VERSION AS "version", CREATED_AT AS "createdAt", UPDATED_AT AS "updatedAt"
             FROM ${drafts} WHERE ID=:id AND INITIATED_BY_USER_ID=:userId AND STATUS='DRAFT'`,
          { id, userId },
        );
        if (!row) return null;
        return {
          ...row,
          notes: (row.notes as string | null) ?? "",
          initiatorSnapshot: parseJson(row.initiatorSnapshot),
          applicantSnapshot: parseJson(row.applicantSnapshot),
          representativeSnapshot: parseJson(row.representativeSnapshot),
        } as ApplicationDraft;
      },
      async lockVersion(id) {
        const drafts = await table("STL_APPLICATION_DRAFTS");
        const [row] = await rows<{ VERSION: number }>(
          `SELECT VERSION FROM ${drafts} WHERE ID=:id FOR UPDATE`,
          { id },
        );
        return row?.VERSION ?? null;
      },
      async claimVersion(id, version) {
        const drafts = await table("STL_APPLICATION_DRAFTS");
        const result = await connection.execute(
          `UPDATE ${drafts} SET VERSION=VERSION+1, UPDATED_AT=SYSTIMESTAMP WHERE ID=:id AND VERSION=:version`,
          { id, version },
        );
        return result.rowsAffected === 1;
      },
      async stale(filter, limit) {
        const [drafts, premises, users, submissions, reps, companies] = await Promise.all(
          (["STL_APPLICATION_DRAFTS", "STL_APPLICATION_PREMISES", "STL_USERS", "STL_SYNTHETIC_SUBMISSIONS",
            "STL_COMPANY_REPRESENTATIVES", "STL_COMPANIES"] as const).map((name) => table(name)),
        );
        const where: string[] = [];
        const binds: Record<string, unknown> = { days: draftInactivityDays, limit };
        if (filter.ids) {
          const list = oracleInList("D.ID", filter.ids, "IN", "d_");
          where.push(list.sql);
          Object.assign(binds, list.binds);
        }
        if (filter.id !== undefined) {
          where.push("D.ID=:id");
          binds.id = filter.id;
        }
        if (filter.version !== undefined) {
          where.push("D.VERSION=:version");
          binds.version = filter.version;
        }
        if (filter.district !== undefined) {
          where.push("P.DISTRICT_ID=:district");
          binds.district = filter.district;
        }
        return rows<StaleDraft>(
          `SELECT D.ID AS "id", D.VERSION AS "version", D.INITIATED_BY_USER_ID AS "initiatedByUserId",
                  D.UPDATED_AT AS "updatedAt"
             FROM ${drafts} D JOIN ${premises} P ON P.DRAFT_ID=D.ID
             JOIN ${users} U ON U.ID=D.INITIATED_BY_USER_ID
            WHERE D.STATUS='DRAFT' AND D.UPDATED_AT<=SYSTIMESTAMP-NUMTODSINTERVAL(:days,'DAY')
              AND P.DISTRICT_ID IN ('SPU','SPT','SPS')
              AND U.KIND='APPLICANT' AND U.STATUS='ACTIVE' AND U.EMAIL_VERIFIED=1
              AND LOWER(U.EMAIL) LIKE '%@example.test'
              AND NOT EXISTS (SELECT 1 FROM ${submissions} S WHERE S.DRAFT_ID=D.ID)
              AND (D.CAPACITY='INDIVIDUAL' OR (D.CAPACITY='COMPANY' AND EXISTS (
                SELECT 1 FROM ${reps} R JOIN ${companies} C ON C.ID=R.COMPANY_ID
                 WHERE R.USER_ID=D.INITIATED_BY_USER_ID AND C.ID=D.COMPANY_ID
                   AND C.STATUS='ACTIVE' AND R.STATUS<>'REVOKED'
                   AND R.STARTS_AT<=SYSTIMESTAMP AND (R.ENDS_AT IS NULL OR R.ENDS_AT>SYSTIMESTAMP))))
              ${where.length ? "AND " + where.join(" AND ") : ""}
            ORDER BY D.UPDATED_AT, D.ID FETCH FIRST :limit ROWS ONLY`,
          binds as oracledb.BindParameters,
        );
      },
    },
    submissions: {
      byKey: (draftId, key) =>
        readSubmission("S.DRAFT_ID=:draftId AND S.KEY=:idempotencyKey", { draftId, idempotencyKey: key }),
      latest: (draftId) =>
        readSubmission("S.DRAFT_ID=:draftId", { draftId }, "ORDER BY S.DRAFT_VERSION DESC"),
      read: (id, district) =>
        district
          ? readSubmission(
              "S.ID=:id AND JSON_VALUE(S.SNAPSHOT,'$.districtId' RETURNING VARCHAR2(8) NULL ON ERROR)=:district",
              { id, district },
            )
          : readSubmission("S.ID=:id", { id }),
      async create(data) {
        const submissions = await table("STL_SYNTHETIC_SUBMISSIONS");
        const id = randomUUID();
        await connection.execute(
          `INSERT INTO ${submissions} (ID,DRAFT_ID,DRAFT_VERSION,KEY,ACTOR_ID,DECLARATION_VERSION,POLICY_VERSION,PREVIOUS_ID,SNAPSHOT)
           VALUES (:id,:draftId,:draftVersion,:key,:actorId,:declarationVersion,:policyVersion,:previousId,:snapshot)`,
          { ...data, id, snapshot: oracleJson(data.snapshot) },
        );
        return requireRecord(await readSubmission("S.ID=:id", { id }));
      },
      async correctionRequested(id) {
        if (id === null) return false;
        const audit = await table("STL_AUDIT_LOGS");
        const [row] = await rows(
          `SELECT ID FROM ${audit} WHERE TARGET=:id AND OUTCOME='SUCCESS'
             AND ACTION='SYNTHETIC_PORTAL_CORRECTION_REQUESTED' AND ROWNUM=1`,
          { id },
        );
        return Boolean(row);
      },
    },
    inventory: {
      async load(draftId) {
        const [premisesTable, floorsTable, unitsTable, linksTable] = await Promise.all(
          (["STL_APPLICATION_PREMISES", "STL_PREMISE_FLOORS", "STL_PREMISE_UNITS", "STL_PREMISE_UNIT_FLOORS"] as const).map(
            (name) => table(name),
          ),
        );
        const [premise] = await rows<Record<string, unknown>>(
          `SELECT ${premiseColumns}, TO_CHAR(P.CERTIFICATE_DATE,'YYYY-MM-DD') AS "certificateDate"
             FROM ${premisesTable} P WHERE P.DRAFT_ID=:draftId`,
          { draftId },
        );
        const floors = (
          await rows<Record<string, unknown> & { areaSqm: number; facilities: string }>(
            `SELECT ID AS "id", DRAFT_ID AS "draftId", FLOOR_LABEL AS "floorLabel", POSITION AS "position",
                    ROOMS AS "rooms", BEDS AS "beds", WORKERS AS "workers", AREA_SQM AS "areaSqm",
                    FACILITIES AS "facilities", CREATED_AT AS "createdAt", UPDATED_AT AS "updatedAt"
               FROM ${floorsTable} WHERE DRAFT_ID=:draftId ORDER BY POSITION`,
            { draftId },
          )
        ).map((row) => ({
          ...row,
          areaSqm: new Prisma.Decimal(row.areaSqm),
          facilities: JSON.parse(row.facilities) as Prisma.JsonValue,
        })) as Inventory["floors"];
        if (!premise) return { premises: null, floors };
        const unitRows = await rows<{ id: string; unitLabel: string; floorId: string | null }>(
          `SELECT U.ID AS "id", U.UNIT_LABEL AS "unitLabel", L.FLOOR_ID AS "floorId"
             FROM ${unitsTable} U LEFT JOIN ${linksTable} L ON L.UNIT_ID=U.ID AND L.DRAFT_ID=U.DRAFT_ID
            WHERE U.PREMISE_ID=:premiseId ORDER BY U.ID, L.FLOOR_ID`,
          { premiseId: premise.id as string },
        );
        const units = new Map<string, InventoryUnit>();
        for (const { floorId, ...unit } of unitRows) {
          const entry = units.get(unit.id) ?? { ...unit, floorLinks: [] };
          if (floorId !== null) entry.floorLinks.push({ floorId });
          units.set(unit.id, entry);
        }
        return {
          premises: {
            ...premise,
            floorAreaSqm: premise.floorAreaSqm === null ? null : new Prisma.Decimal(premise.floorAreaSqm as number),
            certificateDate: premise.certificateDate === null ? null : new Date(`${premise.certificateDate as string}T00:00:00Z`),
            units: [...units.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
          } as Inventory["premises"],
          floors,
        };
      },
      async evidence(draftId, fixtureOnly) {
        const documents = await table("STL_APPLICATION_DOCUMENTS");
        const scopes = await table("STL_DRAFT_DOCUMENT_SCOPES");
        const found = await rows<Omit<EvidenceRow, "scope"> & { documentId: string | null; unitId: string | null; floorId: string | null }>(
          `SELECT D.ID AS "id", D.CATEGORY AS "category", D.VERSION AS "version",
                  D.SCAN_STATUS AS "scanStatus", D.VERIFICATION_STATUS AS "verificationStatus",
                  S.DOCUMENT_ID AS "documentId", S.UNIT_ID AS "unitId", S.FLOOR_ID AS "floorId"
             FROM ${documents} D LEFT JOIN ${scopes} S ON S.DOCUMENT_ID=D.ID AND S.DRAFT_ID=D.DRAFT_ID
            WHERE D.DRAFT_ID=:draftId AND D.SUPERSEDED_AT IS NULL
              ${fixtureOnly ? "AND D.STORAGE_KEY LIKE 'issue31-fixture/%'" : ""}
            ORDER BY D.ID`,
          { draftId },
        );
        return found.map(({ documentId, unitId, floorId, ...row }) => ({
          ...row,
          scope: documentId ? { unitId, floorId } : null,
        }));
      },
      async lockDocuments(draftId) {
        // Oracle has no shared row lock; the exclusive lock is stricter.
        const documents = await table("STL_APPLICATION_DOCUMENTS");
        await connection.execute(`SELECT ID FROM ${documents} WHERE DRAFT_ID=:draftId FOR UPDATE`, { draftId });
      },
      async fixtureVersions(draftId, categories) {
        if (!categories.length) return new Map();
        const documents = await table("STL_APPLICATION_DOCUMENTS");
        const list = oracleInList("CATEGORY", categories, "IN", "c_");
        const found = await rows<{ CATEGORY: string; VERSION: number | null }>(
          `SELECT CATEGORY, MAX(VERSION) AS VERSION FROM ${documents}
            WHERE DRAFT_ID=:draftId AND ${list.sql} GROUP BY CATEGORY`,
          { draftId, ...list.binds },
        );
        return new Map(found.map((row) => [row.CATEGORY, row.VERSION ?? 0]));
      },
      async supersedeFixtures(draftId) {
        const documents = await table("STL_APPLICATION_DOCUMENTS");
        await connection.execute(
          `UPDATE ${documents} SET SUPERSEDED_AT=SYSTIMESTAMP
            WHERE DRAFT_ID=:draftId AND SUPERSEDED_AT IS NULL AND STORAGE_KEY LIKE 'issue31-fixture/%'`,
          { draftId },
        );
      },
      async createFixtures(fixtures) {
        if (!fixtures.length) return;
        const documents = await table("STL_APPLICATION_DOCUMENTS");
        const scopes = await table("STL_DRAFT_DOCUMENT_SCOPES");
        await connection.executeMany(
          `INSERT INTO ${documents} (ID,DRAFT_ID,CATEGORY,VERSION,FILE_NAME,MIME_TYPE,BYTE_SIZE,SHA256,
             UPLOADED_BY,STORAGE_KEY,SCAN_STATUS,VERIFICATION_STATUS)
           VALUES (:id,:draftId,:category,:version,:fileName,:mimeType,:byteSize,:sha256,
             :uploadedBy,:storageKey,:scanStatus,:verificationStatus)`,
          fixtures.map(({ document }) => document),
        );
        await connection.executeMany(
          `INSERT INTO ${scopes} (DOCUMENT_ID,DRAFT_ID,UNIT_ID,FLOOR_ID) VALUES (:documentId,:draftId,:unitId,:floorId)`,
          fixtures.map(({ scope }) => scope),
          { bindDefs: { documentId: { type: oracledb.STRING, maxSize: 128 }, draftId: { type: oracledb.STRING, maxSize: 128 },
            unitId: { type: oracledb.STRING, maxSize: 128 }, floorId: { type: oracledb.STRING, maxSize: 128 } } },
        );
      },
      async floorIds(draftId) {
        const floors = await table("STL_PREMISE_FLOORS");
        return rows<{ id: string }>(`SELECT ID AS "id" FROM ${floors} WHERE DRAFT_ID=:draftId`, { draftId });
      },
      async premisesSummary(draftId) {
        const premises = await table("STL_APPLICATION_PREMISES");
        const units = await table("STL_PREMISE_UNITS");
        const [row] = await rows<{ id: string; buildingType: string | null; certificateType: string | null }>(
          `SELECT ID AS "id", BUILDING_TYPE AS "buildingType", CERTIFICATE_TYPE AS "certificateType"
             FROM ${premises} WHERE DRAFT_ID=:draftId`,
          { draftId },
        );
        if (!row) return null;
        const list = await rows<{ id: string }>(`SELECT ID AS "id" FROM ${units} WHERE PREMISE_ID=:id`, { id: row.id });
        return { buildingType: row.buildingType, certificateType: row.certificateType, units: list };
      },
    },
    outbox: {
      async enqueue(entries) {
        const outbox = await table("STL_TRAINING_REMINDER_OUTBOX");
        let inserted = 0;
        for (const entry of entries) {
          try {
            await connection.execute(
              `INSERT INTO ${outbox} (ID,DRAFT_ID,DRAFT_VERSION,RECIPIENT_ID,SOURCE,DEDUPE_KEY,KIND,CONTEXT,AVAILABLE_AT,NOTIFIED_AT)
               VALUES (:id,:draftId,:draftVersion,:recipientId,:source,:dedupeKey,:kind,:context,
                 NVL(:availableAt,SYSTIMESTAMP),:notifiedAt)`,
              {
                id: entry.id ?? randomUUID(),
                draftId: entry.draftId,
                draftVersion: entry.draftVersion,
                recipientId: entry.recipientId,
                source: entry.source,
                dedupeKey: entry.dedupeKey,
                kind: entry.kind ?? "DRAFT_INACTIVE",
                context: entry.context === undefined || entry.context === null
                  ? { val: null, type: oracledb.CLOB }
                  : oracleJson(entry.context),
                availableAt: timestamp(entry.availableAt ?? null),
                notifiedAt: timestamp(entry.notifiedAt ?? null),
              },
            );
            inserted++;
          } catch (error) {
            // skipDuplicates: an existing dedupe key (or id) leaves the row as it was.
            // Oracle rolls back only the failed statement, not the transaction.
            if (!(error instanceof Error && "errorNum" in error && error.errorNum === 1)) throw error;
          }
        }
        return inserted;
      },
      async forDrafts(kind, draftIds, take) {
        const outbox = await table("STL_TRAINING_REMINDER_OUTBOX");
        const list = oracleInList("DRAFT_ID", draftIds, "IN", "d_");
        return rows<OutboxSummary>(
          `SELECT DRAFT_ID AS "draftId", DRAFT_VERSION AS "draftVersion", SOURCE AS "source",
                  STATUS AS "status", CREATED_AT AS "createdAt", ATTEMPTS AS "attempts"
             FROM ${outbox} WHERE KIND=:kind AND ${list.sql}
            ORDER BY CREATED_AT DESC FETCH FIRST :take ROWS ONLY`,
          { kind, take, ...list.binds },
        );
      },
      async statusCounts() {
        const outbox = await table("STL_TRAINING_REMINDER_OUTBOX");
        return rows<{ status: string; count: number }>(
          `SELECT STATUS AS "status", COUNT(*) AS "count" FROM ${outbox} GROUP BY STATUS ORDER BY STATUS`,
        );
      },
      async recentRuns() {
        const audit = await table("STL_AUDIT_LOGS");
        return rows<{ createdAt: Date; outcome: string }>(
          `SELECT CREATED_AT AS "createdAt", OUTCOME AS "outcome" FROM ${audit}
            WHERE ACTION='SYNTHETIC_REMINDER_RUN' ORDER BY CREATED_AT DESC, ID FETCH FIRST 10 ROWS ONLY`,
        );
      },
    },
    notifications: {
      async create(entries) {
        if (!entries.length) return;
        const notifications = await table("STL_NOTIFICATIONS");
        for (const entry of entries)
          await connection.execute(
            `INSERT INTO ${notifications} (ID,USER_ID,TYPE,TITLE,MESSAGE) VALUES (:id,:userId,:type,:title,:message)`,
            { id: randomUUID(), ...entry, message: { val: entry.message, type: oracledb.CLOB } },
          );
      },
    },
    analytics: {
      async applications(officer, input) {
        const extra: string[] = [];
        const binds: Record<string, unknown> = {};
        if (input.from) {
          extra.push("AND S.CREATED_AT>=:fromTime");
          binds.fromTime = timestamp(input.from);
        }
        if (input.until) {
          extra.push("AND S.CREATED_AT<:untilTime");
          binds.untilTime = timestamp(input.until);
        }
        if (input.category) {
          extra.push("AND LOWER(JSON_VALUE(S.SNAPSHOT,'$.buildingType' RETURNING VARCHAR2(640) NULL ON ERROR))=LOWER(:category)");
          binds.category = input.category;
        }
        const cases = await scopedCases(officer, extra.join(" "), binds);
        const live = await liveCases(cases);
        const ids = cases.map(({ id }) => id).filter((id) => live.has(id));
        const events = await eventsFor(ids, "ACTION LIKE 'SYNTHETIC_PORTAL_%'");
        const grouped = new Map<string, CaseEvent[]>(ids.map((id) => [id, []]));
        for (const event of events) grouped.get(event.target)?.push(event);
        const counts = new Map<ReportCounts["status"], ReportCounts>();
        for (const caseEvents of grouped.values()) {
          const result = reportCase(caseEvents, input.dueBefore);
          const row = counts.get(result.status) ?? {
            status: result.status, cases: 0, firstPaid: 0, secondPaid: 0, referred: 0, overdue: 0, closed: 0,
          };
          row.cases++;
          if (result.firstPaid) row.firstPaid++;
          if (result.secondPaid) row.secondPaid++;
          if (result.referred) row.referred++;
          if (result.overdue) row.overdue++;
          if (result.closed) row.closed++;
          counts.set(result.status, row);
        }
        return [...counts.values()].sort((a, b) => (a.status < b.status ? -1 : a.status > b.status ? 1 : 0));
      },
      async archivePage(officer, page, retention) {
        const cases = await scopedCases(officer);
        const live = await liveCases(cases);
        const ids = cases.map(({ id }) => id).filter((id) => live.has(id));
        const closed = new Map<string, Date>();
        for (const event of await eventsFor(ids, "ACTION='SYNTHETIC_PORTAL_COMPLETION'")) {
          const command = (event.metadata as { command?: { action?: unknown } } | null)?.command;
          if (!command || typeof command !== "object" || jsonText(command.action) !== "CLOSE") continue;
          const prior = closed.get(event.target);
          if (!prior || prior < event.createdAt) closed.set(event.target, event.createdAt);
        }
        if (retention) {
          // Filter before pagination. Exclude malformed, gapped, held and reopened histories.
          for (const [id, at] of closed) if (at > retention.cutoff) closed.delete(id);
          const controls = new Map<string, unknown[]>();
          for (const event of await eventsFor([...closed.keys()], "ACTION='SYNTHETIC_ARCHIVE_CONTROL'")) {
            const history = controls.get(event.target) ?? [];
            history.push(event.metadata);
            controls.set(event.target, history);
          }
          for (const [id, history] of controls) {
            const versions = new Set<number>();
            let last = 0, held = false;
            for (const raw of history) {
              const entry = raw as {version:number;action:string;reason:string};
              if (!entry || Object.keys(entry).length !== 3 || !Number.isInteger(entry.version)
                || entry.version < 1 || entry.version > history.length || history.length > 100
                || versions.has(entry.version) || typeof entry.reason !== "string"
                || !/^.{5,500}$/su.test(entry.reason.trim())
                || !["PLACE_HOLD","RELEASE_HOLD"].includes(entry.action)) {
                closed.delete(id);
                break;
              }
              versions.add(entry.version);
              if (entry.version > last) {
                last = entry.version;
                held = entry.action === "PLACE_HOLD";
              }
            }
            if (held) closed.delete(id);
          }
        }
        return [...closed.entries()]
          .map(([id, closedAt]) => ({ id, closedAt }))
          .sort((a, b) => b.closedAt.getTime() - a.closedAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
          .slice((page - 1) * 20, (page - 1) * 20 + 21);
      },
      async archiveRegister(officer) {
        const submissions = await table("STL_SYNTHETIC_SUBMISSIONS");
        const audit = await table("STL_AUDIT_LOGS");
        const scope = oracleScope(officer);
        const controls = await rows<{ action: string; count: number }>(
          `SELECT JSON_VALUE(L.METADATA,'$.action' RETURNING VARCHAR2(64) NULL ON ERROR) AS "action", COUNT(*) AS "count"
             FROM ${submissions} S ${assignment} JOIN ${audit} L ON L.TARGET=S.ID AND L.ACTION='SYNTHETIC_ARCHIVE_CONTROL'
               AND L.OUTCOME='SUCCESS'
            WHERE ${scope.sql} AND S.POLICY_VERSION LIKE 'SYNTHETIC-%'
            GROUP BY JSON_VALUE(L.METADATA,'$.action' RETURNING VARCHAR2(64) NULL ON ERROR)`,
          scope.binds,
        );
        const finance = await rows<{ action: string; event: string; count: number }>(
          `SELECT L.ACTION AS "action", JSON_VALUE(L.METADATA,'$.event' RETURNING VARCHAR2(64) NULL ON ERROR) AS "event",
                  COUNT(*) AS "count"
             FROM ${submissions} S ${assignment} JOIN ${audit} L ON L.TARGET=S.ID AND L.OUTCOME='SUCCESS'
               AND L.ACTION IN ('SYNTHETIC_FINANCIAL_RECOLLECTION','SYNTHETIC_FINANCIAL_WAIVER')
            WHERE ${scope.sql} AND S.POLICY_VERSION LIKE 'SYNTHETIC-%'
            GROUP BY L.ACTION, JSON_VALUE(L.METADATA,'$.event' RETURNING VARCHAR2(64) NULL ON ERROR)`,
          scope.binds,
        );
        return { controls, finance };
      },
    },
  };
}
