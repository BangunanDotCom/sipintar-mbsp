import type { Prisma } from "@prisma/client";
import { fail } from "./auth.js";
import { validDraftApplicantContext } from "./draft-applicant-context.js";
import { requireSyntheticSnapshotAuthority } from "./synthetic-submissions.js";

export async function createReopenedDraft(
  tx: Prisma.TransactionClient,
  submissionId: string,
) {
  const original = await tx.syntheticSubmission.findUniqueOrThrow({
    where: { id: submissionId },
    select: { draftId: true, actorId: true, snapshot: true },
  });
  const authority = await requireSyntheticSnapshotAuthority(tx, original);
  const draft = await tx.applicationDraft.findFirst({
    where: {
      id: original.draftId,
      initiatedByUserId: original.actorId,
      status: "DRAFT",
      initiatedBy: { kind: "APPLICANT", status: "ACTIVE", emailVerified: true },
    },
  });
  if (!draft || draft.capacity !== authority.capacity || draft.companyId !== authority.companyId ||
      !validDraftApplicantContext(draft.capacity, draft.companyId, draft.officialApplicantUserId, original.actorId) ||
      draft.initiatorSnapshot === null || draft.applicantSnapshot === null)
    fail(409, "Konteks pemohon asal belum boleh digunakan semula.");

  // Evidence, property data, decisions and acknowledgements belong to the original case.
  const successor = await tx.applicationDraft.create({
    data: {
      initiatedByUserId: original.actorId,
      capacity: draft.capacity,
      officialApplicantUserId: draft.officialApplicantUserId,
      companyId: draft.companyId,
      initiatorSnapshot: draft.initiatorSnapshot,
      applicantSnapshot: draft.applicantSnapshot,
      ...(draft.representativeSnapshot !== null && { representativeSnapshot: draft.representativeSnapshot }),
    },
    select: { id: true },
  });
  await tx.$executeRaw`INSERT INTO synthetic_reopen_links ("submissionId", "successorDraftId")
    VALUES (${submissionId}, ${successor.id})`;
  return successor;
}

export async function getReopenSuccessor(tx: Prisma.TransactionClient, submissionId: string) {
  const [link] = await tx.$queryRaw<{ successorDraftId: string }[]>`
    SELECT "successorDraftId" FROM synthetic_reopen_links WHERE "submissionId" = ${submissionId}`;
  return link?.successorDraftId ?? null;
}
