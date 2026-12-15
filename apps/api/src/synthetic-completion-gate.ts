import { completionDatabaseName } from "../../../packages/shared/src/synthetic-completion.js";
import type { Prisma } from "@prisma/client";
import { fail } from "./auth.js";
import { syntheticPortalDatabase } from "./synthetic-portal-gate.js";
import { completionData } from "./synthetic-store/completion.js";
import { asCore } from "./synthetic-store/pg-only.js";
import type { SyntheticCoreTx } from "./synthetic-store/types.js";

export function completionSandbox(env = process.env) {
  return (
    env.STAYLINK_SYNTHETIC_COMPLETION === "true" &&
    env.STAYLINK_DEMO_HOST === "true" &&
    completionDatabaseName.test(syntheticPortalDatabase(env) ?? "")
  );
}

export async function requireUnclosedTrainingDraft(
  tx: SyntheticCoreTx | Prisma.TransactionClient,
  draftId: string,
) {
  if (!completionSandbox()) return;
  const data = completionData(asCore(tx));
  // Completion CLOSE and every edit take the same parent lock.
  await data.drafts.lock(draftId);
  const latest = await data.submissions.latestForDraft(draftId);
  if (!latest) return;
  if (await data.journal.closed(latest.id)) fail(409, "Permohonan latihan telah ditutup.");
}
