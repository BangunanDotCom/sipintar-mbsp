import type { Prisma } from "@prisma/client";
import { syntheticPortalDatabase } from "./synthetic-portal-gate.js";
import { asCore } from "./synthetic-store/pg-only.js";
import {
  pgAssignmentJoin,
  pgAssignmentScope,
  pgEffectiveDistrict,
  reviewData,
} from "./synthetic-store/review.js";
import type { SyntheticCoreTx } from "./synthetic-store/types.js";

type Tx = SyntheticCoreTx | Prisma.TransactionClient;

export function trainingCaseTransfersEnabled() {
  return Boolean(syntheticPortalDatabase() &&
    process.env.STAYLINK_SYNTHETIC_CASE_TRANSFERS === "true");
}

// Lock the case before the submission so an acceptance cannot race a review
// write or the filing of a correction under the same application draft.
export async function lockTrainingCaseDraft(tx: Tx, id: string) {
  await reviewData(asCore(tx)).routing.lockCaseDraft(id);
}

// The newest accepted assignment follows revisions of the same application.
// A pending or rejected offer does not change review authority.
// (PostgreSQL fragments for modules that still compose their own SQL; the
// Oracle counterparts are oracleAssignmentApply/oracleAssignmentScope.)
export const reviewAssignmentJoin = pgAssignmentJoin;

// Downstream stages (completion, finance, records) follow the district of the
// newest accepted transfer, or the submitted district when there is none.
export const effectiveCaseDistrict = pgEffectiveDistrict;

export async function caseDistrict(tx: Tx, id: string) {
  return reviewData(asCore(tx)).routing.caseDistrict(id);
}

export type ReviewAssignee = {
  operator: { userId: string };
  district: string;
  role: "PIC_KAWASAN" | "PPSK";
  baselineAssignment: boolean;
};

/** The K10 assignment scope of an officer, evaluated by the store. */
export function assignmentScope(officer: ReviewAssignee) {
  return {
    userId: officer.operator.userId,
    district: officer.district,
    role: officer.role,
    baselineAssignment: officer.baselineAssignment,
    transfersEnabled: trainingCaseTransfersEnabled(),
  };
}

export function reviewAssignmentScope(officer: ReviewAssignee) {
  return pgAssignmentScope(assignmentScope(officer));
}
