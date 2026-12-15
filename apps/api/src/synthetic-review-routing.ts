import { Prisma } from "@prisma/client";
import { syntheticPortalDatabase } from "./synthetic-portal-gate.js";

type Tx = Prisma.TransactionClient;

export function trainingCaseTransfersEnabled() {
  return Boolean(syntheticPortalDatabase() &&
    process.env.STAYLINK_SYNTHETIC_CASE_TRANSFERS === "true");
}

// Lock the case before the submission so an acceptance cannot race a review
// write or the filing of a correction under the same application draft.
export async function lockTrainingCaseDraft(tx: Tx, id: string) {
  await tx.$queryRaw`
    SELECT d.id FROM application_drafts d
    JOIN synthetic_submissions s ON s."draftId"=d.id
    WHERE s.id=${id} FOR UPDATE OF d`;
}

// The newest accepted assignment follows revisions of the same application.
// A pending or rejected offer does not change review authority.
export const reviewAssignmentJoin = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT t.target_officer_id, t.target_district, t.phase
    FROM synthetic_submissions lineage
    JOIN synthetic_case_transfers t ON t.submission_id=lineage.id
    WHERE lineage."draftId"=s."draftId" AND t.status='ACCEPTED'
    ORDER BY lineage."draftVersion" DESC, t.version DESC LIMIT 1
  ) assignment ON TRUE`;

// Downstream stages (completion, finance, records) follow the district of the
// newest accepted transfer, or the submitted district when there is none.
export const effectiveCaseDistrict = Prisma.sql`COALESCE(
  assignment.target_district, s.snapshot->>'districtId')`;

export async function caseDistrict(tx: Tx, id: string) {
  const [row] = await tx.$queryRaw<{ district: string | null }[]>`
    SELECT ${effectiveCaseDistrict} AS district
    FROM synthetic_submissions s ${reviewAssignmentJoin}
    WHERE s.id=${id}`;
  return row?.district ?? null;
}

export function reviewAssignmentScope(officer: {
  operator: { userId: string };
  district: string;
  role: "PIC_KAWASAN" | "PPSK";
  baselineAssignment: boolean;
}) {
  return Prisma.sql`(
    (assignment.target_officer_id IS NULL AND ${officer.baselineAssignment}
      AND s.snapshot->>'districtId'=${officer.district})
    OR (${trainingCaseTransfersEnabled()} AND assignment.target_district=${officer.district}
      AND (${officer.role === "PPSK"} OR assignment.target_officer_id=${officer.operator.userId}
        -- K10: after a registered transfer the destination PIC continues the
        -- downstream stages (the accepting officer is the destination PPSK).
        OR assignment.phase='REGISTERED'))
  )`;
}
