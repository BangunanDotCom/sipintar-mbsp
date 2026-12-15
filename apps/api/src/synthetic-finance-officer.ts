import type { Prisma } from "@prisma/client";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { authorize, fail } from "./auth.js";
import { completionSandbox } from "./synthetic-completion-gate.js";
import type { ObservedPortalSession } from "./synthetic-portal-session.js";
import { asCore, requirePg } from "./synthetic-store/pg-only.js";
import type { SyntheticCoreTx } from "./synthetic-store/types.js";
import { caseDistrict, lockTrainingCaseDraft } from "./synthetic-review-routing.js";
import { loadSyntheticReview } from "./synthetic-portal-review.js";
import { requireSyntheticSnapshotAuthority } from "./synthetic-submissions.js";

const uuid = z.uuid();
const district = z.enum(["SPU", "SPT", "SPS"]);

/**
 * K06: the appointed Finance officer of the completion sandbox, or null when
 * the sandbox (and therefore role segregation) is not configured. Outside the
 * sandbox stage-1 billing keeps its existing PPSK-only behaviour.
 */
export type FinanceRole = "KEWANGAN" | "PEGAWAI_KEWANGAN_KANAN" | "PENGARAH_BANGUNAN";

export function syntheticFinanceAssignment(env = process.env, role: FinanceRole = "KEWANGAN") {
  if (!completionSandbox(env) || env.STAYLINK_SYNTHETIC_COMPLETION !== "true")
    return null;
  try {
    const raw = JSON.parse(env.STAYLINK_SYNTHETIC_COMPLETION_ASSIGNMENTS ?? "");
    const userId = uuid.parse(raw?.[role]);
    return { userId, district: district.parse(env.STAYLINK_SYNTHETIC_DISTRICT) };
  } catch {
    return null;
  }
}

/**
 * K21: PEGAWAI_KEWANGAN_KANAN is the synthetic authorised financial officer
 * (waiver approval), appointed separately from the KEWANGAN officer.
 */
export async function syntheticFinanceOfficer(req: FastifyRequest, role: FinanceRole = "KEWANGAN") {
  const assignment = syntheticFinanceAssignment(process.env, role);
  if (!assignment) fail(404, "Tugasan kewangan latihan tidak tersedia.");
  const operator = await authorize(req, "profile");
  if (
    operator.activeRole !== role ||
    operator.user.kind !== "OFFICER" ||
    !operator.mfaVerified ||
    operator.userId !== assignment.userId ||
    !operator.assignments.some(
      (item) =>
        item.roleId === role && item.districtId === assignment.district,
    )
  )
    fail(404, "Tugasan kewangan latihan tidak tersedia.");
  return { operator, role, district: assignment.district };
}

export type FinanceOfficer = Awaited<ReturnType<typeof syntheticFinanceOfficer>>;

/**
 * K15 database-time gate for a Finance officer (session, MFA, current
 * appointment, district scope), on either provider.
 */
export async function lockFinanceActor(
  tx: SyntheticCoreTx | Prisma.TransactionClient,
  officer: { operator: ObservedPortalSession; role: FinanceRole; district: string },
) {
  // The session's active role must be the Finance role being exercised
  // (syntheticFinanceOfficer checks the same before any transaction).
  if (officer.operator.activeRole !== officer.role)
    fail(403, "Tugasan atau sesi portal sudah berubah. Muat semula halaman.");
  await asCore(tx).lockPortalSession(officer.operator, officer.role, officer.district);
}

/** Locks the officer's session and the case, as lockSyntheticReview does. */
export async function lockFinanceCase(
  transaction: SyntheticCoreTx | Prisma.TransactionClient,
  id: string,
  officer: FinanceOfficer,
  options: { forWrite: boolean } = { forWrite: true },
) {
  const core = asCore(transaction);
  await lockFinanceActor(core, officer);
  // Case routing, the submission row, snapshot authority and review replay
  // belong to the review/submission ports (PostgreSQL until ported).
  const tx = requirePg(core, "kes kewangan latihan");
  if (options.forWrite) {
    await lockTrainingCaseDraft(tx, id);
    await core.submissions.lock(id);
  }
  const row = await tx.syntheticSubmission.findFirst({
    where: {
      id,
      correction: null,
    },
  });
  if (
    !row ||
    row.actorId === officer.operator.userId ||
    (await caseDistrict(tx, id)) !== officer.district
  )
    fail(404, "Tugasan sintetik tidak ditemui.");
  await requireSyntheticSnapshotAuthority(tx, row);
  return loadSyntheticReview(tx, row);
}
