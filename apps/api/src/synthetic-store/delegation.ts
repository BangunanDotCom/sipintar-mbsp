// Company authority, delegation proof and owned-draft checks for the synthetic
// (training) modules on either provider. PostgreSQL keeps the shared helpers
// unchanged (application-drafts / delegation-evidence / premise-floors);
// Oracle reuses the existing Oracle draft and delegation repositories
// (oracle/drafts.ts, oracle/delegation-evidence.ts), which apply the same
// representative validity, active-company, clean-scan and byte-integrity rules
// against the database clock.
import type { CompanyRepresentative } from "@prisma/client";
import { fail } from "../auth.js";
import { companyAuthority } from "../application-drafts.js";
import { verifiedDelegation } from "../delegation-evidence.js";
import { authorizedDraft } from "../premise-floors.js";
import { createOracleDraftRepository } from "../oracle/drafts.js";
import { oracleDelegationEvidence } from "../oracle/delegation-evidence.js";
import { oracleScope, perTransaction, requirePg } from "./pg-only.js";
import type { SyntheticCoreTx } from "./types.js";

const oracleDrafts = perTransaction((tx) => {
  const { connection, pool } = oracleScope(tx, "kuasa syarikat");
  return createOracleDraftRepository(pool).onConnection(connection);
});
const oracleEvidence = perTransaction((tx) => {
  const { connection, pool } = oracleScope(tx, "bukti kuasa syarikat");
  return { connection, evidence: oracleDelegationEvidence(pool) };
});

/** Live company representative (locked) for a user, else 404. */
export async function syntheticCompanyRepresentative(
  tx: SyntheticCoreTx,
  userId: string,
  companyId: string,
) {
  return tx.provider === "oracle"
    ? oracleDrafts(tx).companyAuthority(userId, companyId)
    : companyAuthority(requirePg(tx, "kuasa syarikat"), userId, companyId);
}

/** The representative's current verified, clean delegation proof (id, version, sha256), else 409. */
export async function syntheticVerifiedDelegation(
  tx: SyntheticCoreTx,
  rep: Pick<CompanyRepresentative, "id" | "companyId" | "status" | "authorityType" | "verifiedDocumentId">,
  lock = true,
) {
  if (tx.provider !== "oracle")
    return verifiedDelegation(requirePg(tx, "bukti kuasa syarikat"), rep as CompanyRepresentative, lock);
  const { connection, evidence } = oracleEvidence(tx);
  return evidence.verified(connection, rep, lock);
}

/** The applicant's own open draft (locked) with its company authority, else 404. */
export async function syntheticAuthorizedDraft(
  tx: SyntheticCoreTx,
  userId: string,
  draftId: string,
) {
  if (tx.provider !== "oracle") return authorizedDraft(requirePg(tx, "draf"), userId, draftId);
  const drafts = oracleDrafts(tx);
  const draft = await drafts.findDraft(userId, draftId);
  if (!draft) fail(404, "Draf permohonan tidak ditemui.");
  if (draft.companyId) await drafts.companyAuthority(userId, draft.companyId);
  return draft;
}
