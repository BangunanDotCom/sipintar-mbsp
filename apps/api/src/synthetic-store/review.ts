// Review / case transfer / BKT attachment data access for the synthetic
// (training) modules. Business rules stay in synthetic-portal-review.ts,
// synthetic-review-routing.ts, synthetic-case-transfers.ts and
// synthetic-bkt-attachments.ts; each operation here has a PostgreSQL
// implementation (the SQL those modules used, unchanged) and an Oracle
// implementation against the STL_* tables (001, 014, 015).
import { randomUUID } from "node:crypto";
import { Prisma, type SyntheticSubmission } from "@prisma/client";
import oracledb, { type BindParameters, type Connection } from "oracledb";
import { fail } from "../auth.js";
import type { OraclePool } from "../oracle/pool.js";
import { clob, oracleInList, oracleTable, queryRows } from "../oracle/query.js";
import { oracleCore } from "./oracle.js";
import { requirePg } from "./pg-only.js";
import type { SyntheticCoreTx, SyntheticStore } from "./types.js";

export type TransferPhase = "PRE_REGISTRATION" | "REGISTERED";
export type TransferStatus = "PENDING" | "ACCEPTED" | "REJECTED";
export type TransferRow = {
  id: string;
  phase: TransferPhase;
  submission_id: string;
  version: number;
  source_district: string;
  target_district: string;
  source_officer_id: string | null;
  target_officer_id: string;
  requested_by: string;
  status: TransferStatus;
  requested_at: Date;
  resolved_at: Date | null;
  reason: string;
  decision_reason: string | null;
};
export type TransferListRow = TransferRow & { current_owner: boolean; stale: boolean };
export type ReviewEvent = {
  target: string | null;
  action: string;
  actorId: string | null;
  metadata: Prisma.JsonValue;
};
export type EvidenceRow = {
  id: string;
  draftId: string;
  category: string;
  version: number;
  verificationStatus: string;
  scope: { unitId: string | null; floorId: string | null } | null;
};
/** Who is asking, for the K10 assignment scope (see reviewAssignmentScope). */
export type AssignmentScope = {
  userId: string;
  district: string;
  role: "PIC_KAWASAN" | "PPSK";
  baselineAssignment: boolean;
  transfersEnabled: boolean;
};
export type ReviewPageQuery = {
  view: "all" | "action" | "submitted" | "correction" | "complete" | "registered";
  search?: string;
  cursor: [string, string] | null;
  limit: number;
};
export type ReviewPageRow = {
  id: string;
  draftId: string;
  actorId: string;
  snapshot: Prisma.JsonValue;
  cursorTime: string;
};
export const bktMetadata = {
  id: true,
  slot: true,
  version: true,
  fileName: true,
  mimeType: true,
  sha256: true,
  byteSize: true,
  supersededAt: true,
  scanStatus: true,
  scanSha256: true,
  scanEngine: true,
  scanValidUntil: true,
  scanLeaseToken: true,
  scanLeaseExpiresAt: true,
} satisfies Prisma.BktAttachmentSelect;
export type BktAttachmentMeta = Prisma.BktAttachmentGetPayload<{ select: typeof bktMetadata }>;

export const reviewActions = {
  correction: "SYNTHETIC_PORTAL_CORRECTION_REQUESTED",
  complete: "SYNTHETIC_PORTAL_COMPLETE",
  register: "SYNTHETIC_PORTAL_REGISTERED",
} as const;
const allReviewActions = Object.values(reviewActions);

export interface ReviewData {
  routing: {
    /** Lock the application draft of a submission (before the submission). */
    lockCaseDraft(submissionId: string): Promise<void>;
    /** Effective district (newest accepted transfer, else the snapshot) and whether it moved. */
    assignment(
      submissionId: string,
      excludeActorId: string,
      scope: AssignmentScope,
    ): Promise<{ district: string; moved: boolean } | undefined>;
    caseDistrict(submissionId: string): Promise<string | null>;
  };
  review: {
    /** The live (uncorrected) submission. */
    current(id: string): Promise<SyntheticSubmission | null>;
    /** A SYNTHETIC- policy submission, optionally only when it has no correction. */
    training(id: string, requireCurrent: boolean): Promise<SyntheticSubmission | null>;
    previous(
      id: string,
      draftId: string,
      excludeActorId: string,
      district: string | null,
    ): Promise<Pick<SyntheticSubmission, "actorId" | "draftVersion" | "policyVersion" | "snapshot"> | null>;
    events(ids: string[]): Promise<ReviewEvent[]>;
    evidence(ids: string[]): Promise<EvidenceRow[]>;
    lockEvidence(draftId: string): Promise<void>;
    page(scope: AssignmentScope, query: ReviewPageQuery): Promise<ReviewPageRow[]>;
    history(
      id: string,
      action: string,
      take: number,
    ): Promise<{ id: string; createdAt: Date; metadata: Prisma.JsonValue }[]>;
    notify(entry: { userId: string; type: string; title: string; message: string }): Promise<void>;
  };
  transfers: {
    find(id: string): Promise<TransferRow | undefined>;
    latest(submissionId: string, forUpdate: boolean): Promise<TransferRow | undefined>;
    latestAccepted(
      draftId: string,
    ): Promise<Pick<TransferRow, "target_district" | "target_officer_id"> | undefined>;
    list(area: string, ppsk: boolean, userId: string): Promise<TransferListRow[]>;
    recipients(input: {
      self: string;
      role: "PIC_KAWASAN" | "PPSK";
      target: string;
      now: Date;
    }): Promise<{ id: string; name: string }[]>;
    lockAssignments(userId: string, role: "PIC_KAWASAN" | "PPSK"): Promise<void>;
    /** withStaffAuthority lock order: actor and targets, active appointments, session. */
    lockActors(
      operator: { id: string; userId: string; activeRole: string | null },
      targets: string[],
    ): Promise<void>;
    /** K10 recipient: active appointment only in `area`, areas.read, MFA for PPSK, DB time. */
    eligible(userId: string, area: string, role: "PIC_KAWASAN" | "PPSK"): Promise<boolean>;
    insert(row: {
      phase: TransferPhase;
      submissionId: string;
      version: number;
      sourceDistrict: string;
      targetDistrict: string;
      sourceOfficerId: string | null;
      targetOfficerId: string;
      requestedBy: string;
      reason: string;
    }): Promise<TransferRow>;
    resolve(
      id: string,
      status: "ACCEPTED" | "REJECTED",
      reason: string,
    ): Promise<TransferRow | undefined>;
  };
  bkt: {
    lockCurrent(submissionId: string): Promise<void>;
    current(submissionId: string): Promise<BktAttachmentMeta[]>;
    currentInSlot(submissionId: string, slot: number): Promise<BktAttachmentMeta | null>;
    find(submissionId: string, attachmentId: string): Promise<BktAttachmentMeta | null>;
    history(submissionId: string): Promise<BktAttachmentMeta[]>;
    content(attachmentId: string): Promise<Uint8Array | null>;
    bindings(
      submissionId: string,
      limit: number,
    ): Promise<{ paperVersion: number; attachmentId: string }[]>;
    bind(submissionId: string, paperVersion: number, attachmentIds: string[]): Promise<void>;
    supersede(attachmentId: string, at: Date): Promise<void>;
    create(row: {
      submissionId: string;
      slot: number;
      version: number;
      fileName: string;
      content: Uint8Array;
      sha256: string;
      uploadedBy: string;
    }): Promise<{ id: string; version: number; scanStatus: string }>;
  };
}

// ---------------------------------------------------------------- PostgreSQL

// The newest accepted assignment follows revisions of the same application.
// A pending or rejected offer does not change review authority.
export const pgAssignmentJoin = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT t.target_officer_id, t.target_district, t.phase
    FROM synthetic_submissions lineage
    JOIN synthetic_case_transfers t ON t.submission_id=lineage.id
    WHERE lineage."draftId"=s."draftId" AND t.status='ACCEPTED'
    ORDER BY lineage."draftVersion" DESC, t.version DESC LIMIT 1
  ) assignment ON TRUE`;

export const pgEffectiveDistrict = Prisma.sql`COALESCE(
  assignment.target_district, s.snapshot->>'districtId')`;

export function pgAssignmentScope(scope: AssignmentScope) {
  return Prisma.sql`(
    (assignment.target_officer_id IS NULL AND ${scope.baselineAssignment}
      AND s.snapshot->>'districtId'=${scope.district})
    OR (${scope.transfersEnabled} AND assignment.target_district=${scope.district}
      AND (${scope.role === "PPSK"} OR assignment.target_officer_id=${scope.userId}
        -- K10: after a registered transfer the destination PIC continues the
        -- downstream stages (the accepting officer is the destination PPSK).
        OR assignment.phase='REGISTERED'))
  )`;
}

const pgTransferColumns = Prisma.sql`id,phase,submission_id,version,source_district,target_district,source_officer_id,
  target_officer_id,requested_by,status,requested_at,resolved_at,reason,decision_reason`;

function pgEvidence(tx: Prisma.TransactionClient, ids: string[]) {
  return tx.applicationDocument.findMany({
    where: {
      id: { in: ids },
      supersededAt: null,
      scanStatus: "CLEAN",
      storageKey: { startsWith: "issue31-fixture/" },
      verificationStatus: { in: ["UNVERIFIED", "VERIFIED"] },
    },
    select: {
      id: true,
      draftId: true,
      category: true,
      version: true,
      verificationStatus: true,
      scope: { select: { unitId: true, floorId: true } },
    },
  });
}

async function pgEligible(
  tx: Prisma.TransactionClient,
  id: string,
  area: string,
  role: "PIC_KAWASAN" | "PPSK",
) {
  const [value] =
    role === "PPSK"
      ? await tx.$queryRaw<{ eligible: boolean }[]>`
    WITH now AS MATERIALIZED (SELECT clock_timestamp() AT TIME ZONE 'UTC' AS instant)
    SELECT EXISTS (SELECT 1 FROM users u
      JOIN user_role_assignments a ON a."userId"=u.id
      JOIN permissions p ON p."roleId"=a."roleId" AND p.action='areas.read'
      JOIN mfa_factors f ON f."userId"=u.id AND f.verified
      CROSS JOIN now
      WHERE u.id=${id} AND u.kind='OFFICER' AND u.status='ACTIVE' AND u."emailVerified"
        AND lower(u.email) LIKE '%@example.test'
        AND a."roleId"='PPSK' AND a."districtId"=${area}
        AND a.status='ACTIVE' AND a."startsAt"<=now.instant
        AND (a."endsAt" IS NULL OR a."endsAt">now.instant)
        AND NOT EXISTS (SELECT 1 FROM user_role_assignments other
          WHERE other."userId"=u.id AND other."roleId"='PPSK'
            AND other."districtId" IS DISTINCT FROM a."districtId"
            AND other.status='ACTIVE' AND other."startsAt"<=now.instant
            AND (other."endsAt" IS NULL OR other."endsAt">now.instant))
    ) AS eligible`
      : await tx.$queryRaw<{ eligible: boolean }[]>`
    WITH now AS MATERIALIZED (SELECT clock_timestamp() AT TIME ZONE 'UTC' AS instant)
    SELECT EXISTS (SELECT 1 FROM users u
      JOIN user_role_assignments a ON a."userId"=u.id
      JOIN permissions p ON p."roleId"=a."roleId" AND p.action='areas.read'
      CROSS JOIN now
      WHERE u.id=${id} AND u.kind='OFFICER' AND u.status='ACTIVE' AND u."emailVerified"
        AND lower(u.email) LIKE '%@example.test'
        AND a."roleId"='PIC_KAWASAN' AND a."districtId"=${area}
        AND a.status='ACTIVE' AND a."startsAt"<=now.instant
        AND (a."endsAt" IS NULL OR a."endsAt">now.instant)
        AND NOT EXISTS (SELECT 1 FROM user_role_assignments other
          WHERE other."userId"=u.id AND other."roleId"='PIC_KAWASAN'
            AND other."districtId" IS DISTINCT FROM a."districtId"
            AND other.status='ACTIVE' AND other."startsAt"<=now.instant
            AND (other."endsAt" IS NULL OR other."endsAt">now.instant))
    ) AS eligible`;
  return Boolean(value?.eligible);
}

export function postgresReview(tx: Prisma.TransactionClient): ReviewData {
  return {
    routing: {
      // Lock the case before the submission so an acceptance cannot race a review
      // write or the filing of a correction under the same application draft.
      async lockCaseDraft(id) {
        await tx.$queryRaw`
    SELECT d.id FROM application_drafts d
    JOIN synthetic_submissions s ON s."draftId"=d.id
    WHERE s.id=${id} FOR UPDATE OF d`;
      },
      async assignment(id, excludeActorId, scope) {
        const [routing] = await tx.$queryRaw<{ district: string; moved: boolean }[]>`
    SELECT COALESCE(assignment.target_district,s.snapshot->>'districtId') AS district,
      assignment.target_officer_id IS NOT NULL AS moved
    FROM synthetic_submissions s ${pgAssignmentJoin}
    WHERE s.id=${id} AND s."actorId" <> ${excludeActorId}
      AND ${pgAssignmentScope(scope)}`;
        return routing;
      },
      async caseDistrict(id) {
        const [row] = await tx.$queryRaw<{ district: string | null }[]>`
    SELECT ${pgEffectiveDistrict} AS district
    FROM synthetic_submissions s ${pgAssignmentJoin}
    WHERE s.id=${id}`;
        return row?.district ?? null;
      },
    },
    review: {
      current: (id) => tx.syntheticSubmission.findFirst({ where: { id, correction: null } }),
      training: (id, requireCurrent) =>
        tx.syntheticSubmission.findFirst({
          where: {
            id,
            ...(requireCurrent && { correction: null }),
            policyVersion: { startsWith: "SYNTHETIC-" },
          },
        }),
      previous: (id, draftId, excludeActorId, district) =>
        tx.syntheticSubmission.findFirst({
          where: {
            id,
            draftId,
            actorId: { not: excludeActorId },
            ...(district !== null && { snapshot: { path: ["districtId"], equals: district } }),
          },
          select: { actorId: true, draftVersion: true, policyVersion: true, snapshot: true },
        }),
      events: (ids) =>
        tx.auditLog.findMany({
          where: { target: { in: ids }, action: { in: allReviewActions }, outcome: "SUCCESS" },
          select: { target: true, action: true, actorId: true, metadata: true },
        }),
      evidence: (ids) => pgEvidence(tx, ids),
      async lockEvidence(draftId) {
        await tx.$queryRaw`SELECT id FROM application_documents WHERE "draftId" = ${draftId} FOR SHARE`;
        await tx.$queryRaw`SELECT "documentId" FROM draft_document_scopes WHERE "draftId" = ${draftId} FOR SHARE`;
      },
      page(scope, input) {
        const { cursor } = input;
        const range = cursor
          ? Prisma.sql`AND (s."createdAt", s.id) < (${cursor[0]}::timestamptz, ${cursor[1]}::text)`
          : Prisma.empty;
        const event = (kinds: string[]) => Prisma.sql`EXISTS (
    SELECT 1 FROM audit_logs a
    WHERE a.target = s.id AND a.outcome = 'SUCCESS' AND a.action IN (${Prisma.join(kinds)})
  )`;
        const submitted = Prisma.sql`AND NOT ${event(allReviewActions)}`;
        const awaitingRegistration = Prisma.sql`AND ${event([reviewActions.complete])} AND NOT ${event([reviewActions.register, reviewActions.correction])}`;
        const filter = {
          all: Prisma.empty,
          action: scope.role === "PIC_KAWASAN" ? submitted : awaitingRegistration,
          submitted,
          correction: Prisma.sql`AND ${event([reviewActions.correction])}`,
          complete: awaitingRegistration,
          registered: Prisma.sql`AND ${event([reviewActions.register])}`,
        }[input.view];
        const search = input.search?.toLowerCase();
        const prefix = search?.replace(/^synthetic-/, "");
        const matches = !prefix
          ? Prisma.empty
          : search?.startsWith("synthetic-")
            ? Prisma.sql`AND s."draftId" LIKE ${prefix + "%"} AND ${event([reviewActions.register])}`
            : Prisma.sql`AND s.id LIKE ${prefix + "%"}`;
        // Apply district, assignment context and live company eligibility before
        // the page limit. A revoked case cannot fill the page or leak a cursor.
        return tx.$queryRaw<ReviewPageRow[]>`
    SELECT s.id, s."draftId", s."actorId", s.snapshot,
      to_char(s."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorTime"
    FROM synthetic_submissions s ${pgAssignmentJoin}
    WHERE ${pgAssignmentScope(scope)}
      AND s."actorId" <> ${scope.userId}
      AND NOT EXISTS (
        SELECT 1 FROM synthetic_submissions next
        WHERE next."draftId" = s."draftId" AND next."previousId" = s.id
      )
      AND (
        (s.snapshot->>'capacity' = 'INDIVIDUAL' AND s.snapshot->'companyId' = 'null'::jsonb)
        OR (s.snapshot->>'capacity' = 'COMPANY' AND EXISTS (
          SELECT 1 FROM company_representatives r
          JOIN companies company ON company.id = r."companyId"
          WHERE r."userId" = s."actorId" AND r."companyId" = s.snapshot->>'companyId'
            AND company.status = 'ACTIVE' AND r.status = 'VERIFIED'
            AND r."startsAt" <= now() AND (r."endsAt" IS NULL OR r."endsAt" > now())
        ))
      )
      ${range}
      ${filter}
      ${matches}
    ORDER BY s."createdAt" DESC, s.id DESC
    LIMIT ${input.limit}
  `;
      },
      history: (id, action, take) =>
        tx.auditLog.findMany({
          where: { target: id, action, outcome: "SUCCESS" },
          select: { id: true, createdAt: true, metadata: true },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take,
        }),
      async notify(entry) {
        await tx.notification.create({ data: entry });
      },
    },
    transfers: {
      async find(id) {
        const [row] = await tx.$queryRaw<TransferRow[]>`SELECT ${pgTransferColumns} FROM synthetic_case_transfers WHERE id=${id}`;
        return row;
      },
      async latest(submissionId, forUpdate) {
        const [row] = forUpdate
          ? await tx.$queryRaw<TransferRow[]>`SELECT ${pgTransferColumns} FROM synthetic_case_transfers
        WHERE submission_id=${submissionId} ORDER BY version DESC LIMIT 1 FOR UPDATE`
          : await tx.$queryRaw<TransferRow[]>`SELECT ${pgTransferColumns} FROM synthetic_case_transfers
        WHERE submission_id=${submissionId} ORDER BY version DESC LIMIT 1`;
        return row;
      },
      async latestAccepted(draftId) {
        const [row] = await tx.$queryRaw<Pick<TransferRow, "target_district" | "target_officer_id">[]>`
        SELECT t.target_district,t.target_officer_id FROM synthetic_case_transfers t
        JOIN synthetic_submissions lineage ON lineage.id=t.submission_id
        WHERE lineage."draftId"=${draftId} AND t.status='ACCEPTED'
        ORDER BY lineage."draftVersion" DESC,t.version DESC LIMIT 1`;
        return row;
      },
      list(area, ppsk, userId) {
        const filter = ppsk
          ? Prisma.sql`source_district=${area} OR target_district=${area}`
          : Prisma.sql`(target_district=${area} AND target_officer_id=${userId})
            OR (source_district=${area} AND source_officer_id=${userId})`;
        return tx.$queryRaw<TransferListRow[]>`
        SELECT ${pgTransferColumns}, status='ACCEPTED' AND NOT EXISTS (
          SELECT 1 FROM synthetic_case_transfers newer
          JOIN synthetic_submissions lineage ON lineage.id=newer.submission_id
          JOIN synthetic_submissions original ON original.id=t.submission_id
          WHERE lineage."draftId"=original."draftId" AND newer.status='ACCEPTED'
            AND (lineage."draftVersion",newer.version)>(original."draftVersion",t.version)
        ) AS current_owner,
        status='PENDING' AND (
          EXISTS (SELECT 1 FROM synthetic_submissions child WHERE child."previousId"=t.submission_id)
          OR (t.phase='PRE_REGISTRATION' AND EXISTS (SELECT 1 FROM audit_logs event WHERE event.target=t.submission_id
            AND event.action='SYNTHETIC_PORTAL_REGISTERED' AND event.outcome='SUCCESS'))
        ) AS stale
        FROM synthetic_case_transfers t
        WHERE ${filter} ORDER BY requested_at DESC,id DESC LIMIT 50`;
      },
      recipients: ({ self, role, target, now }) =>
        tx.user.findMany({
          where: {
            kind: "OFFICER",
            status: "ACTIVE",
            emailVerified: true,
            id: { not: self },
            email: { endsWith: "@example.test", mode: "insensitive" },
            ...(role === "PPSK" && { factors: { some: { verified: true } } }),
            roles: {
              some: {
                roleId: role,
                districtId: target,
                status: "ACTIVE",
                startsAt: { lte: now },
                OR: [{ endsAt: null }, { endsAt: { gt: now } }],
                role: { permissions: { some: { action: "areas.read" } } },
              },
              none: {
                roleId: role,
                status: "ACTIVE",
                startsAt: { lte: now },
                AND: [
                  { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
                  { OR: [{ districtId: null }, { districtId: { not: target } }] },
                ],
              },
            },
          },
          select: { id: true, name: true },
          orderBy: [{ name: "asc" }, { id: "asc" }],
          take: 50,
        }),
      async lockAssignments(userId, role) {
        await tx.$queryRaw`SELECT id FROM user_role_assignments WHERE "userId"=${userId}
        AND "roleId"=${role} ORDER BY id FOR SHARE`;
      },
      async lockActors(operator, targets) {
        const ids = [...new Set([operator.userId, ...targets])];
        await tx.$queryRaw`SELECT id FROM users WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR NO KEY UPDATE`;
        await tx.$queryRaw`SELECT id FROM user_role_assignments
    WHERE "userId"=${operator.userId} AND "roleId"=${operator.activeRole} ORDER BY id FOR SHARE`;
        await tx.$queryRaw`SELECT id FROM sessions WHERE id=${operator.id} FOR SHARE`;
      },
      eligible: (userId, area, role) => pgEligible(tx, userId, area, role),
      async insert(row) {
        const [created] = await tx.$queryRaw<TransferRow[]>`
        INSERT INTO synthetic_case_transfers
          (id,phase,submission_id,version,source_district,target_district,source_officer_id,
            target_officer_id,requested_by,reason)
        VALUES (${randomUUID()},${row.phase},${row.submissionId},${row.version},${row.sourceDistrict},
            ${row.targetDistrict},${row.sourceOfficerId},${row.targetOfficerId},${row.requestedBy},${row.reason})
        RETURNING ${pgTransferColumns}`;
        return created;
      },
      async resolve(id, status, reason) {
        const [result] = await tx.$queryRaw<TransferRow[]>`UPDATE synthetic_case_transfers
        SET status=${status},resolved_at=clock_timestamp() AT TIME ZONE 'UTC',decision_reason=${reason}
        WHERE id=${id} AND status='PENDING' RETURNING ${pgTransferColumns}`;
        return result;
      },
    },
    bkt: {
      async lockCurrent(id) {
        await tx.$queryRaw`SELECT id FROM bkt_attachments WHERE "submissionId" = ${id}
    AND "supersededAt" IS NULL ORDER BY slot FOR SHARE`;
      },
      current: (id) =>
        tx.bktAttachment.findMany({
          where: { submissionId: id, supersededAt: null },
          select: bktMetadata,
          orderBy: { slot: "asc" },
        }),
      currentInSlot: (id, slot) =>
        tx.bktAttachment.findFirst({
          where: { submissionId: id, slot, supersededAt: null },
          select: bktMetadata,
        }),
      find: (id, attachment) =>
        tx.bktAttachment.findFirst({
          where: { id: attachment, submissionId: id, supersededAt: null },
          select: bktMetadata,
        }),
      history: (id) =>
        tx.bktAttachment.findMany({
          where: { submissionId: id },
          select: bktMetadata,
          orderBy: [{ slot: "asc" }, { version: "desc" }],
        }),
      async content(attachmentId) {
        const row = await tx.bktAttachment.findUnique({
          where: { id: attachmentId },
          select: { content: true },
        });
        return row?.content ?? null;
      },
      async bindings(id, limit) {
        const papers = await tx.bktPaperAttachment.groupBy({
          by: ["paperVersion"],
          where: { submissionId: id },
          orderBy: { paperVersion: "desc" },
          take: limit,
        });
        return tx.bktPaperAttachment.findMany({
          where: {
            submissionId: id,
            paperVersion: { in: papers.map(({ paperVersion }) => paperVersion) },
          },
          select: { paperVersion: true, attachmentId: true },
          orderBy: { paperVersion: "desc" },
        });
      },
      async bind(id, paperVersion, attachmentIds) {
        await tx.bktPaperAttachment.createMany({
          data: attachmentIds.map((attachmentId) => ({
            submissionId: id,
            paperVersion,
            attachmentId,
          })),
        });
      },
      async supersede(attachmentId, at) {
        await tx.bktAttachment.update({
          where: { id: attachmentId },
          data: { supersededAt: at },
        });
      },
      create: (row) =>
        tx.bktAttachment.create({
          data: {
            submissionId: row.submissionId,
            slot: row.slot,
            version: row.version,
            fileName: row.fileName,
            mimeType: "application/pdf",
            content: Uint8Array.from(row.content),
            byteSize: row.content.byteLength,
            sha256: row.sha256,
            uploadedBy: row.uploadedBy,
          },
          select: { id: true, version: true, scanStatus: true },
        }),
    },
  };
}

// -------------------------------------------------------------------- Oracle

type OracleTables = ReturnType<typeof oracleReviewTables>;
export function oracleReviewTables(pool: OraclePool) {
  return {
    owner: pool.owner,
    submissions: oracleTable(pool, "STL_SYNTHETIC_SUBMISSIONS"),
    drafts: oracleTable(pool, "STL_APPLICATION_DRAFTS"),
    transfers: oracleTable(pool, "STL_SYNTH_CASE_TRANSFERS"),
    audit: oracleTable(pool, "STL_AUDIT_LOGS"),
    documents: oracleTable(pool, "STL_APPLICATION_DOCUMENTS"),
    scopes: oracleTable(pool, "STL_DRAFT_DOCUMENT_SCOPES"),
    representatives: oracleTable(pool, "STL_COMPANY_REPRESENTATIVES"),
    companies: oracleTable(pool, "STL_COMPANIES"),
    notifications: oracleTable(pool, "STL_NOTIFICATIONS"),
    users: oracleTable(pool, "STL_USERS"),
    sessions: oracleTable(pool, "STL_SESSIONS"),
    assignments: oracleTable(pool, "STL_USER_ROLE_ASSIGNMENTS"),
    permissions: oracleTable(pool, "STL_PERMISSIONS"),
    factors: oracleTable(pool, "STL_MFA_FACTORS"),
    attachments: oracleTable(pool, "STL_BKT_ATTACHMENTS"),
    papers: oracleTable(pool, "STL_BKT_PAPER_ATTACHMENTS"),
  };
}

/** Oracle counterpart of pgAssignmentJoin (alias S for the submission, ASSIGNMENT for the result). */
export function oracleAssignmentApply(t: Pick<OracleTables, "submissions" | "transfers">) {
  return `OUTER APPLY (
    SELECT T.TARGET_OFFICER_ID, T.TARGET_DISTRICT, T.PHASE
    FROM ${t.submissions} LINEAGE
    JOIN ${t.transfers} T ON T.SUBMISSION_ID=LINEAGE.ID
    WHERE LINEAGE.DRAFT_ID=S.DRAFT_ID AND T.STATUS='ACCEPTED'
    ORDER BY LINEAGE.DRAFT_VERSION DESC, T.VERSION DESC FETCH FIRST 1 ROW ONLY
  ) ASSIGNMENT`;
}

const oracleSnapshotDistrict =
  "JSON_VALUE(S.SNAPSHOT,'$.districtId' RETURNING VARCHAR2(3) NULL ON ERROR)";
/** Oracle counterpart of pgEffectiveDistrict. */
export const oracleEffectiveDistrict = `COALESCE(ASSIGNMENT.TARGET_DISTRICT, ${oracleSnapshotDistrict})`;

/** Oracle counterpart of pgAssignmentScope; binds are prefixed asg_. */
export function oracleAssignmentScope(scope: AssignmentScope) {
  const flag = (value: boolean) => (value ? "1=1" : "1=0");
  return {
    sql: `(
    (ASSIGNMENT.TARGET_OFFICER_ID IS NULL AND ${flag(scope.baselineAssignment)}
      AND ${oracleSnapshotDistrict}=:asg_district)
    OR (${flag(scope.transfersEnabled)} AND ASSIGNMENT.TARGET_DISTRICT=:asg_district
      AND (${flag(scope.role === "PPSK")} OR ASSIGNMENT.TARGET_OFFICER_ID=:asg_officer
        OR ASSIGNMENT.PHASE='REGISTERED'))
  )`,
    binds: { asg_district: scope.district, asg_officer: scope.userId },
  };
}

const json = (value: unknown): Prisma.JsonValue =>
  typeof value === "string" ? JSON.parse(value) : ((value ?? null) as Prisma.JsonValue);
const submissionFields = `S.ID AS "id", S.DRAFT_ID AS "draftId", S.DRAFT_VERSION AS "draftVersion",
    S.KEY AS "key", S.ACTOR_ID AS "actorId", S.DECLARATION_VERSION AS "declarationVersion",
    S.POLICY_VERSION AS "policyVersion", S.PREVIOUS_ID AS "previousId", S.SNAPSHOT AS "snapshot",
    S.CREATED_AT AS "createdAt"`;
const transferFields = `T.ID AS "id", T.PHASE AS "phase", T.SUBMISSION_ID AS "submission_id",
    T.VERSION AS "version", T.SOURCE_DISTRICT AS "source_district", T.TARGET_DISTRICT AS "target_district",
    T.SOURCE_OFFICER_ID AS "source_officer_id", T.TARGET_OFFICER_ID AS "target_officer_id",
    T.REQUESTED_BY AS "requested_by", T.STATUS AS "status", T.REQUESTED_AT AS "requested_at",
    T.RESOLVED_AT AS "resolved_at", T.REASON AS "reason", T.DECISION_REASON AS "decision_reason"`;
const attachmentFields = `A.ID AS "id", A.SLOT AS "slot", A.VERSION AS "version", A.FILE_NAME AS "fileName",
    A.MIME_TYPE AS "mimeType", A.SHA256 AS "sha256", A.BYTE_SIZE AS "byteSize",
    A.SUPERSEDED_AT AS "supersededAt", A.SCAN_STATUS AS "scanStatus", A.SCAN_SHA256 AS "scanSha256",
    A.SCAN_ENGINE AS "scanEngine", A.SCAN_VALID_UNTIL AS "scanValidUntil",
    A.SCAN_LEASE_TOKEN AS "scanLeaseToken", A.SCAN_LEASE_EXPIRES_AT AS "scanLeaseExpiresAt"`;
const decodeSubmission = (row: Record<string, unknown>) =>
  ({ ...row, snapshot: json(row.snapshot) }) as SyntheticSubmission;

/** Bounded IN lists (Oracle allows at most 1000 expressions per list). */
async function chunked<T>(ids: string[], read: (part: string[]) => Promise<T[]>) {
  const output: T[] = [];
  for (let index = 0; index < ids.length; index += 500)
    output.push(...(await read(ids.slice(index, index + 500))));
  return output;
}

function oracleReviewOps(t: OracleTables, connection: Connection): ReviewData {
  const rows = <T>(sql: string, binds: BindParameters = {}) => queryRows<T>(connection, sql, binds);
  const live = `NOT EXISTS (SELECT 1 FROM ${t.submissions} N WHERE N.DRAFT_ID=S.DRAFT_ID AND N.PREVIOUS_ID=S.ID)`;
  const firstSubmission = async (where: string, binds: BindParameters) => {
    const [row] = await rows<Record<string, unknown>>(
      `SELECT ${submissionFields} FROM ${t.submissions} S WHERE ${where} FETCH FIRST 1 ROW ONLY`,
      binds,
    );
    return row ? decodeSubmission(row) : null;
  };
  const transfer = async (where: string, binds: BindParameters, lock = false) => {
    const [row] = await rows<TransferRow>(
      `SELECT ${transferFields} FROM ${t.transfers} T WHERE ${where} ${lock ? "FOR UPDATE" : ""}`,
      binds,
    );
    return row;
  };
  const attachments = (where: string, binds: BindParameters, order = "") =>
    rows<BktAttachmentMeta>(`SELECT ${attachmentFields} FROM ${t.attachments} A WHERE ${where} ${order}`, binds);
  const event = (kinds: readonly string[]) =>
    `EXISTS (SELECT 1 FROM ${t.audit} E WHERE E.TARGET=S.ID AND E.OUTCOME='SUCCESS' AND E.ACTION IN (${kinds
      .map((kind) => `'${kind}'`)
      .join(",")}))`;
  const eligibility = (role: "PIC_KAWASAN" | "PPSK") => `
      FROM ${t.users} U
      JOIN ${t.assignments} A ON A.USER_ID=U.ID
      JOIN ${t.permissions} P ON P.ROLE_ID=A.ROLE_ID AND P.ACTION='areas.read'
      ${role === "PPSK" ? `JOIN ${t.factors} F ON F.USER_ID=U.ID AND F.VERIFIED=1` : ""}
      CROSS JOIN CLOCK C
      WHERE U.ID=:id AND U.KIND='OFFICER' AND U.STATUS='ACTIVE' AND U.EMAIL_VERIFIED=1
        AND LOWER(U.EMAIL) LIKE '%@example.test'
        AND A.ROLE_ID=:role AND A.DISTRICT_ID=:area
        AND A.STATUS='ACTIVE' AND A.STARTS_AT<=C.INSTANT
        AND (A.ENDS_AT IS NULL OR A.ENDS_AT>C.INSTANT)
        AND NOT EXISTS (SELECT 1 FROM ${t.assignments} O
          WHERE O.USER_ID=U.ID AND O.ROLE_ID=:role
            AND (O.DISTRICT_ID IS NULL OR O.DISTRICT_ID<>A.DISTRICT_ID)
            AND O.STATUS='ACTIVE' AND O.STARTS_AT<=C.INSTANT
            AND (O.ENDS_AT IS NULL OR O.ENDS_AT>C.INSTANT))`;
  const data: ReviewData = {
    routing: {
      async lockCaseDraft(id) {
        await connection.execute(
          `SELECT D.ID FROM ${t.drafts} D JOIN ${t.submissions} S ON S.DRAFT_ID=D.ID
            WHERE S.ID=:id FOR UPDATE OF D.ID`,
          { id },
        );
      },
      async assignment(id, excludeActorId, scope) {
        const assigned = oracleAssignmentScope(scope);
        const [row] = await rows<{ district: string; moved: number }>(
          `SELECT ${oracleEffectiveDistrict} AS "district",
             CASE WHEN ASSIGNMENT.TARGET_OFFICER_ID IS NOT NULL THEN 1 ELSE 0 END AS "moved"
           FROM ${t.submissions} S ${oracleAssignmentApply(t)}
           WHERE S.ID=:id AND S.ACTOR_ID<>:excludeActorId AND ${assigned.sql}`,
          { id, excludeActorId, ...assigned.binds },
        );
        return row && { district: row.district, moved: row.moved === 1 };
      },
      async caseDistrict(id) {
        const [row] = await rows<{ district: string | null }>(
          `SELECT ${oracleEffectiveDistrict} AS "district"
             FROM ${t.submissions} S ${oracleAssignmentApply(t)} WHERE S.ID=:id`,
          { id },
        );
        return row?.district ?? null;
      },
    },
    review: {
      current: (id) => firstSubmission(`S.ID=:id AND ${live}`, { id }),
      training: (id, requireCurrent) =>
        firstSubmission(
          `S.ID=:id AND S.POLICY_VERSION LIKE 'SYNTHETIC-%' ${requireCurrent ? "AND " + live : ""}`,
          { id },
        ),
      previous: (id, draftId, excludeActorId, district) =>
        firstSubmission(
          `S.ID=:id AND S.DRAFT_ID=:draftId AND S.ACTOR_ID<>:excludeActorId
           ${district !== null ? `AND ${oracleSnapshotDistrict}=:district` : ""}`,
          { id, draftId, excludeActorId, ...(district !== null && { district }) },
        ),
      events: (ids) =>
        chunked(ids, async (part) => {
          const targets = oracleInList("TARGET", part, "IN", "target_");
          const kinds = oracleInList("ACTION", allReviewActions, "IN", "action_");
          return (
            await rows<ReviewEvent>(
              `SELECT TARGET AS "target", ACTION AS "action", ACTOR_ID AS "actorId", METADATA AS "metadata"
                 FROM ${t.audit} WHERE OUTCOME='SUCCESS' AND ${targets.sql} AND ${kinds.sql}`,
              { ...targets.binds, ...kinds.binds },
            )
          ).map((row) => ({ ...row, metadata: json(row.metadata) }));
        }),
      evidence: (ids) =>
        chunked(ids, async (part) => {
          const match = oracleInList("D.ID", part, "IN");
          const found = await rows<
            Omit<EvidenceRow, "scope"> & { documentId: string | null; unitId: string | null; floorId: string | null }
          >(
            `SELECT D.ID AS "id", D.DRAFT_ID AS "draftId", D.CATEGORY AS "category",
               D.VERSION AS "version", D.VERIFICATION_STATUS AS "verificationStatus",
               X.DOCUMENT_ID AS "documentId", X.UNIT_ID AS "unitId", X.FLOOR_ID AS "floorId"
             FROM ${t.documents} D LEFT JOIN ${t.scopes} X ON X.DOCUMENT_ID=D.ID AND X.DRAFT_ID=D.DRAFT_ID
             WHERE ${match.sql} AND D.SUPERSEDED_AT IS NULL AND D.SCAN_STATUS='CLEAN'
               AND D.STORAGE_KEY LIKE 'issue31-fixture/%'
               AND D.VERIFICATION_STATUS IN ('VERIFIED','UNVERIFIED')`,
            match.binds,
          );
          return found.map(({ documentId, unitId, floorId, ...row }) => ({
            ...row,
            scope: documentId ? { unitId, floorId } : null,
          }));
        }),
      async lockEvidence(draftId) {
        // Oracle has no FOR SHARE; FOR UPDATE serialises with a concurrent supersede.
        await connection.execute(`SELECT ID FROM ${t.documents} WHERE DRAFT_ID=:draftId FOR UPDATE`, {
          draftId,
        });
        await connection.execute(
          `SELECT DOCUMENT_ID FROM ${t.scopes} WHERE DRAFT_ID=:draftId FOR UPDATE`,
          { draftId },
        );
      },
      async page(scope, input) {
        const { cursor } = input;
        const cursorTime =
          cursor &&
          cursor[0].replace(
            /(?:\.(\d+))?Z$/,
            (_match, fraction) => `.${String(fraction ?? "").padEnd(6, "0").slice(0, 6)} +00:00`,
          );
        const time = `TO_TIMESTAMP_TZ(:cursorTime,'YYYY-MM-DD"T"HH24:MI:SS.FF6 TZH:TZM')`;
        const range = cursor
          ? `AND (S.CREATED_AT<${time} OR (S.CREATED_AT=${time} AND S.ID<:cursorId))`
          : "";
        const submitted = `AND NOT ${event(allReviewActions)}`;
        const awaitingRegistration = `AND ${event([reviewActions.complete])} AND NOT ${event([reviewActions.register, reviewActions.correction])}`;
        const filter = {
          all: "",
          action: scope.role === "PIC_KAWASAN" ? submitted : awaitingRegistration,
          submitted,
          correction: `AND ${event([reviewActions.correction])}`,
          complete: awaitingRegistration,
          registered: `AND ${event([reviewActions.register])}`,
        }[input.view];
        const search = input.search?.toLowerCase();
        const prefix = search?.replace(/^synthetic-/, "");
        const matches = !prefix
          ? ""
          : search?.startsWith("synthetic-")
            ? `AND S.DRAFT_ID LIKE :search AND ${event([reviewActions.register])}`
            : "AND S.ID LIKE :search";
        const assigned = oracleAssignmentScope(scope);
        const found = await rows<Record<string, unknown> & ReviewPageRow>(
          `SELECT S.ID AS "id", S.DRAFT_ID AS "draftId", S.ACTOR_ID AS "actorId", S.SNAPSHOT AS "snapshot",
             TO_CHAR(SYS_EXTRACT_UTC(S.CREATED_AT),'YYYY-MM-DD"T"HH24:MI:SS.FF6"Z"') AS "cursorTime"
           FROM ${t.submissions} S ${oracleAssignmentApply(t)}
           WHERE ${assigned.sql} AND S.ACTOR_ID<>:officer AND ${live} AND (
             (JSON_VALUE(S.SNAPSHOT,'$.capacity')='INDIVIDUAL' AND JSON_EXISTS(S.SNAPSHOT,'$.companyId?(@ == null)'))
             OR (JSON_VALUE(S.SNAPSHOT,'$.capacity')='COMPANY' AND EXISTS (
               SELECT 1 FROM ${t.representatives} R JOIN ${t.companies} C ON C.ID=R.COMPANY_ID
               WHERE R.USER_ID=S.ACTOR_ID AND R.COMPANY_ID=JSON_VALUE(S.SNAPSHOT,'$.companyId')
                 AND C.STATUS='ACTIVE' AND R.STATUS='VERIFIED'
                 AND R.STARTS_AT<=SYSTIMESTAMP AND (R.ENDS_AT IS NULL OR R.ENDS_AT>SYSTIMESTAMP)
             ))) ${range} ${filter} ${matches}
           ORDER BY S.CREATED_AT DESC, S.ID DESC FETCH FIRST :pageLimit ROWS ONLY`,
          {
            ...assigned.binds,
            officer: scope.userId,
            pageLimit: input.limit,
            ...(cursor && { cursorTime, cursorId: cursor[1] }),
            ...(prefix && { search: prefix + "%" }),
          },
        );
        return found.map((row) => ({ ...row, snapshot: json(row.snapshot) }));
      },
      async history(id, action, take) {
        const found = await rows<{ id: string; createdAt: Date; metadata: unknown }>(
          `SELECT ID AS "id", CREATED_AT AS "createdAt", METADATA AS "metadata" FROM ${t.audit}
            WHERE TARGET=:id AND ACTION=:action AND OUTCOME='SUCCESS'
            ORDER BY CREATED_AT DESC, ID DESC FETCH FIRST :take ROWS ONLY`,
          { id, action, take },
        );
        return found.map((row) => ({ ...row, metadata: json(row.metadata) }));
      },
      async notify(entry) {
        await connection.execute(
          `INSERT INTO ${t.notifications} (ID,USER_ID,TYPE,TITLE,MESSAGE) VALUES (:id,:userId,:type,:title,:message)`,
          { ...entry, id: randomUUID(), message: clob(entry.message) },
        );
      },
    },
    transfers: {
      find: (id) => transfer("T.ID=:id", { id }),
      latest: (submissionId, forUpdate) =>
        // FETCH FIRST cannot be combined with FOR UPDATE; select the newest version.
        transfer(
          `T.SUBMISSION_ID=:submissionId AND T.VERSION=(SELECT MAX(VERSION) FROM ${t.transfers} WHERE SUBMISSION_ID=:submissionId)`,
          { submissionId },
          forUpdate,
        ),
      async latestAccepted(draftId) {
        const [row] = await rows<Pick<TransferRow, "target_district" | "target_officer_id">>(
          `SELECT T.TARGET_DISTRICT AS "target_district", T.TARGET_OFFICER_ID AS "target_officer_id"
             FROM ${t.transfers} T JOIN ${t.submissions} LINEAGE ON LINEAGE.ID=T.SUBMISSION_ID
            WHERE LINEAGE.DRAFT_ID=:draftId AND T.STATUS='ACCEPTED'
            ORDER BY LINEAGE.DRAFT_VERSION DESC, T.VERSION DESC FETCH FIRST 1 ROW ONLY`,
          { draftId },
        );
        return row;
      },
      async list(area, ppsk, userId) {
        const filter = ppsk
          ? "(T.SOURCE_DISTRICT=:area OR T.TARGET_DISTRICT=:area)"
          : `((T.TARGET_DISTRICT=:area AND T.TARGET_OFFICER_ID=:userId)
            OR (T.SOURCE_DISTRICT=:area AND T.SOURCE_OFFICER_ID=:userId))`;
        const found = await rows<TransferRow & { current_owner: number; stale: number }>(
          `SELECT ${transferFields},
             CASE WHEN T.STATUS='ACCEPTED' AND NOT EXISTS (
               SELECT 1 FROM ${t.transfers} NEWER
               JOIN ${t.submissions} LINEAGE ON LINEAGE.ID=NEWER.SUBMISSION_ID
               JOIN ${t.submissions} ORIGINAL ON ORIGINAL.ID=T.SUBMISSION_ID
               WHERE LINEAGE.DRAFT_ID=ORIGINAL.DRAFT_ID AND NEWER.STATUS='ACCEPTED'
                 AND (LINEAGE.DRAFT_VERSION>ORIGINAL.DRAFT_VERSION
                   OR (LINEAGE.DRAFT_VERSION=ORIGINAL.DRAFT_VERSION AND NEWER.VERSION>T.VERSION))
             ) THEN 1 ELSE 0 END AS "current_owner",
             CASE WHEN T.STATUS='PENDING' AND (
               EXISTS (SELECT 1 FROM ${t.submissions} CHILD WHERE CHILD.PREVIOUS_ID=T.SUBMISSION_ID)
               OR (T.PHASE='PRE_REGISTRATION' AND EXISTS (SELECT 1 FROM ${t.audit} EVENT
                 WHERE EVENT.TARGET=T.SUBMISSION_ID AND EVENT.ACTION='${reviewActions.register}'
                   AND EVENT.OUTCOME='SUCCESS'))
             ) THEN 1 ELSE 0 END AS "stale"
           FROM ${t.transfers} T WHERE ${filter}
           ORDER BY T.REQUESTED_AT DESC, T.ID DESC FETCH FIRST 50 ROWS ONLY`,
          { area, ...(!ppsk && { userId }) },
        );
        return found.map((row) => ({
          ...row,
          current_owner: row.current_owner === 1,
          stale: row.stale === 1,
        }));
      },
      recipients: ({ self, role, target, now }) =>
        rows<{ id: string; name: string }>(
          `SELECT U.ID AS "id", U.NAME AS "name" FROM ${t.users} U
            WHERE U.KIND='OFFICER' AND U.STATUS='ACTIVE' AND U.EMAIL_VERIFIED=1 AND U.ID<>:self
              AND LOWER(U.EMAIL) LIKE '%@example.test'
              ${role === "PPSK" ? `AND EXISTS (SELECT 1 FROM ${t.factors} F WHERE F.USER_ID=U.ID AND F.VERIFIED=1)` : ""}
              AND EXISTS (SELECT 1 FROM ${t.assignments} A
                WHERE A.USER_ID=U.ID AND A.ROLE_ID=:role AND A.DISTRICT_ID=:target AND A.STATUS='ACTIVE'
                  AND A.STARTS_AT<=:now AND (A.ENDS_AT IS NULL OR A.ENDS_AT>:now)
                  AND EXISTS (SELECT 1 FROM ${t.permissions} P WHERE P.ROLE_ID=A.ROLE_ID AND P.ACTION='areas.read'))
              AND NOT EXISTS (SELECT 1 FROM ${t.assignments} A
                WHERE A.USER_ID=U.ID AND A.ROLE_ID=:role AND A.STATUS='ACTIVE'
                  AND A.STARTS_AT<=:now AND (A.ENDS_AT IS NULL OR A.ENDS_AT>:now)
                  AND (A.DISTRICT_ID IS NULL OR A.DISTRICT_ID<>:target))
            ORDER BY U.NAME, U.ID FETCH FIRST 50 ROWS ONLY`,
          { self, role, target, now: { val: now, type: oracledb.DB_TYPE_TIMESTAMP_TZ } },
        ),
      async lockAssignments(userId, role) {
        // Oracle has no FOR SHARE; FOR UPDATE serialises with an appointment change.
        await connection.execute(
          `SELECT ID FROM ${t.assignments} WHERE USER_ID=:userId AND ROLE_ID=:role ORDER BY ID FOR UPDATE`,
          { userId, role },
        );
      },
      async lockActors(operator, targets) {
        // Same order as withStaffAuthority; Oracle has no FOR SHARE.
        const actors = oracleInList("ID", [...new Set([operator.userId, ...targets])], "IN");
        await connection.execute(
          `SELECT ID FROM ${t.users} WHERE ${actors.sql} ORDER BY ID FOR UPDATE WAIT 5`,
          actors.binds,
        );
        await connection.execute(
          `SELECT ID FROM ${t.assignments} WHERE USER_ID=:userId AND ROLE_ID=:activeRole ORDER BY ID FOR UPDATE WAIT 5`,
          { userId: operator.userId, activeRole: operator.activeRole },
        );
        await connection.execute(`SELECT ID FROM ${t.sessions} WHERE ID=:id FOR UPDATE WAIT 5`, {
          id: operator.id,
        });
      },
      async eligible(userId, area, role) {
        const [row] = await rows<{ OK: number }>(
          `WITH CLOCK AS (SELECT SYSTIMESTAMP AS INSTANT FROM DUAL)
           SELECT CASE WHEN EXISTS (SELECT 1 ${eligibility(role)}) THEN 1 ELSE 0 END AS OK FROM DUAL`,
          { id: userId, area, role },
        );
        return row?.OK === 1;
      },
      async insert(row) {
        const id = randomUUID();
        await connection.execute(
          `INSERT INTO ${t.transfers} (ID,PHASE,SUBMISSION_ID,VERSION,SOURCE_DISTRICT,TARGET_DISTRICT,
             SOURCE_OFFICER_ID,TARGET_OFFICER_ID,REQUESTED_BY,REASON)
           VALUES (:id,:phase,:submissionId,:version,:sourceDistrict,:targetDistrict,
             :sourceOfficerId,:targetOfficerId,:requestedBy,:reason)`,
          { id, ...row },
        );
        const created = await transfer("T.ID=:id", { id });
        if (!created) fail(500, "Serahan latihan tidak dapat dibaca semula.");
        return created;
      },
      async resolve(id, status, reason) {
        const result = await connection.execute(
          `UPDATE ${t.transfers} SET STATUS=:status, RESOLVED_AT=SYSTIMESTAMP, DECISION_REASON=:reason
            WHERE ID=:id AND STATUS='PENDING'`,
          { id, status, reason },
        );
        return result.rowsAffected ? transfer("T.ID=:id", { id }) : undefined;
      },
    },
    bkt: {
      async lockCurrent(id) {
        await connection.execute(
          `SELECT ID FROM ${t.attachments} WHERE SUBMISSION_ID=:id AND SUPERSEDED_AT IS NULL ORDER BY SLOT FOR UPDATE`,
          { id },
        );
      },
      current: (id) => attachments("A.SUBMISSION_ID=:id AND A.SUPERSEDED_AT IS NULL", { id }, "ORDER BY A.SLOT"),
      async currentInSlot(id, slot) {
        const [row] = await attachments(
          "A.SUBMISSION_ID=:id AND A.SLOT=:slot AND A.SUPERSEDED_AT IS NULL",
          { id, slot },
        );
        return row ?? null;
      },
      async find(id, attachment) {
        const [row] = await attachments(
          "A.ID=:attachment AND A.SUBMISSION_ID=:id AND A.SUPERSEDED_AT IS NULL",
          { id, attachment },
        );
        return row ?? null;
      },
      history: (id) => attachments("A.SUBMISSION_ID=:id", { id }, "ORDER BY A.SLOT, A.VERSION DESC"),
      async content(attachmentId) {
        const result = await connection.execute<{ CONTENT: Buffer }>(
          `SELECT CONTENT FROM ${t.attachments} WHERE ID=:attachmentId`,
          { attachmentId },
          {
            outFormat: oracledb.OUT_FORMAT_OBJECT,
            fetchTypeHandler: ({ dbType }) =>
              dbType === oracledb.DB_TYPE_BLOB ? { type: oracledb.BUFFER } : undefined,
          },
        );
        return result.rows?.[0]?.CONTENT ?? null;
      },
      async bindings(id, limit) {
        const papers = await rows<{ paperVersion: number }>(
          `SELECT DISTINCT PAPER_VERSION AS "paperVersion" FROM ${t.papers} WHERE SUBMISSION_ID=:id
            ORDER BY 1 DESC FETCH FIRST :limit ROWS ONLY`,
          { id, limit },
        );
        const versions = papers.map(({ paperVersion }) => String(paperVersion));
        const match = oracleInList("PAPER_VERSION", versions, "IN", "paper_");
        return rows<{ paperVersion: number; attachmentId: string }>(
          `SELECT PAPER_VERSION AS "paperVersion", ATTACHMENT_ID AS "attachmentId" FROM ${t.papers}
            WHERE SUBMISSION_ID=:id AND ${match.sql} ORDER BY PAPER_VERSION DESC, ATTACHMENT_ID`,
          { id, ...match.binds },
        );
      },
      async bind(id, paperVersion, attachmentIds) {
        for (const attachmentId of attachmentIds)
          await connection.execute(
            `INSERT INTO ${t.papers} (SUBMISSION_ID,PAPER_VERSION,ATTACHMENT_ID) VALUES (:id,:paperVersion,:attachmentId)`,
            { id, paperVersion, attachmentId },
          );
      },
      async supersede(attachmentId, at) {
        await connection.execute(
          `UPDATE ${t.attachments} SET SUPERSEDED_AT=:at WHERE ID=:attachmentId`,
          { attachmentId, at: { val: at, type: oracledb.DB_TYPE_TIMESTAMP_TZ } },
        );
      },
      async create(row) {
        const id = randomUUID();
        await connection.execute(
          `INSERT INTO ${t.attachments} (ID,SUBMISSION_ID,SLOT,VERSION,FILE_NAME,MIME_TYPE,CONTENT,BYTE_SIZE,SHA256,UPLOADED_BY)
           VALUES (:id,:submissionId,:slot,:version,:fileName,'application/pdf',:content,:byteSize,:sha256,:uploadedBy)`,
          {
            id,
            submissionId: row.submissionId,
            slot: row.slot,
            version: row.version,
            fileName: row.fileName,
            content: { val: Buffer.from(row.content), type: oracledb.BLOB },
            byteSize: row.content.byteLength,
            sha256: row.sha256,
            uploadedBy: row.uploadedBy,
          },
        );
        const [created] = await rows<{ id: string; version: number; scanStatus: string }>(
          `SELECT ID AS "id", VERSION AS "version", SCAN_STATUS AS "scanStatus" FROM ${t.attachments} WHERE ID=:id`,
          { id },
        );
        return created;
      },
    },
  };
  return data;
}

/** Oracle review data for one pool: `(connection) => ReviewData`. */
export function oracleReview(pool: OraclePool) {
  const tables = oracleReviewTables(pool);
  return (connection: Connection) => oracleReviewOps(tables, connection);
}

export type ReviewTx = SyntheticCoreTx & { readonly review: ReviewData };

/** Compose a core transaction factory with the review operations (Oracle). */
export function withOracleReview(pool: OraclePool, core: (connection: Connection) => SyntheticCoreTx) {
  const review = oracleReview(pool);
  return (connection: Connection): ReviewTx =>
    Object.assign(core(connection), { review: review(connection) });
}

export function oracleReviewStore(pool: OraclePool): SyntheticStore<ReviewTx> {
  const open = withOracleReview(pool, oracleCore(pool));
  return {
    provider: "oracle",
    transaction(operation, options) {
      return pool.transaction(async (connection) => {
        if (options?.readOnly) await connection.execute("SET TRANSACTION READ ONLY");
        return operation(open(connection));
      });
    },
  };
}

/**
 * Review data for a transaction: the composed operations when the provider
 * supplied them, the Prisma implementation on PostgreSQL, and a fail-closed
 * 501 on an Oracle transaction that was opened without them.
 */
export function reviewData(tx: SyntheticCoreTx): ReviewData {
  const composed = (tx as Partial<ReviewTx>).review;
  if (composed) return composed;
  if (tx.provider === "postgres") return postgresReview(requirePg(tx, "review"));
  fail(501, "Fungsi latihan belum tersedia pada pangkalan data ini: review.");
}
