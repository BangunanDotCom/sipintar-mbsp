import type { Prisma } from "@prisma/client";
import { fail } from "./auth.js";
import { validDraftApplicantContext } from "./draft-applicant-context.js";
import { requireSyntheticSnapshotAuthority } from "./synthetic-submissions.js";
import { completionData } from "./synthetic-store/completion.js";
import { asCore, requirePg } from "./synthetic-store/pg-only.js";
import type { SyntheticCoreTx } from "./synthetic-store/types.js";

export async function createReopenedDraft(
  raw: SyntheticCoreTx | Prisma.TransactionClient,
  submissionId: string,
) {
  const tx = asCore(raw);
  const data = completionData(tx);
  const original = await data.submissions.reopenSource(submissionId);
  // Snapshot authority is owned by the submissions module (not yet provider-neutral).
  const authority = await requireSyntheticSnapshotAuthority(requirePg(tx, "snapshot authority"), original);
  const draft = await data.drafts.reopenable(original.draftId, original.actorId);
  if (!draft || draft.capacity !== authority.capacity || draft.companyId !== authority.companyId ||
      !validDraftApplicantContext(draft.capacity, draft.companyId, draft.officialApplicantUserId, original.actorId) ||
      draft.initiatorSnapshot === null || draft.applicantSnapshot === null)
    fail(409, "Konteks pemohon asal belum boleh digunakan semula.");

  // Evidence, property data, decisions and acknowledgements belong to the original case.
  const successor = await data.drafts.createSuccessor({
    initiatedByUserId: original.actorId,
    capacity: draft.capacity,
    officialApplicantUserId: draft.officialApplicantUserId,
    companyId: draft.companyId,
    initiatorSnapshot: draft.initiatorSnapshot,
    applicantSnapshot: draft.applicantSnapshot,
    representativeSnapshot: draft.representativeSnapshot,
  });
  await data.reopenLinks.create(submissionId, successor.id);
  return successor;
}

export async function getReopenSuccessor(tx: SyntheticCoreTx | Prisma.TransactionClient, submissionId: string) {
  return completionData(asCore(tx)).reopenLinks.successor(submissionId);
}
