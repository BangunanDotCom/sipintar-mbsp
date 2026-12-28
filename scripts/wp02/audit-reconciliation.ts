export type AuditReconciliationRow = {
  ID?: string | null;
  ACTION?: string | null;
  OUTCOME?: string | null;
};

import reconciliation from "./audit-reconciliation.json" with { type: "json" };

export type AuditReconciliation = typeof reconciliation;

export function reconcileAuditInventory(
  rows: readonly AuditReconciliationRow[],
  manifest: AuditReconciliation = reconciliation,
) {
  const k21 = rows.filter(
    ({ ACTION, OUTCOME }) =>
      ACTION === manifest.k21Action && OUTCOME === manifest.deniedOutcome,
  );
  const k22 = rows.filter(
    ({ ACTION, OUTCOME }) =>
      ACTION === manifest.k22Action && OUTCOME === manifest.deniedOutcome,
  );
  const k21WrongOutcome = rows.filter(
    ({ ACTION, OUTCOME }) =>
      ACTION === manifest.k21Action && OUTCOME !== manifest.deniedOutcome,
  );
  const k22WrongOutcome = rows.filter(
    ({ ACTION, OUTCOME }) =>
      ACTION === manifest.k22Action && OUTCOME !== manifest.deniedOutcome,
  );
  const ids = rows
    .map(({ ID }) => ID)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  const duplicateIds = [...new Set(
    ids.filter((id, index) => ids.indexOf(id) !== index),
  )];

  const failures: string[] = [];
  if (rows.length !== manifest.finalAuditRecords)
    failures.push(
      `STL_AUDIT_LOGS expected ${manifest.finalAuditRecords}, got ${rows.length}`,
    );
  if (k21.length !== manifest.k21DeniedRecords)
    failures.push(
      `${manifest.k21Action} expected ${manifest.k21DeniedRecords}, got ${k21.length}`,
    );
  if (k22.length !== manifest.k22DeniedRecords)
    failures.push(
      `${manifest.k22Action} expected ${manifest.k22DeniedRecords}, got ${k22.length}`,
    );
  if (k21WrongOutcome.length)
    failures.push(`${manifest.k21Action} has altered outcomes`);
  if (k22WrongOutcome.length)
    failures.push(`${manifest.k22Action} has altered outcomes`);
  if (rows.length - k21.length - k22.length !== manifest.baselineAuditRecords)
    failures.push(
      `baseline audit records expected ${manifest.baselineAuditRecords}, got ${rows.length - k21.length - k22.length}`,
    );
  if (duplicateIds.length)
    failures.push(`duplicate audit IDs: ${duplicateIds.join(", ")}`);

  if (failures.length)
    throw new Error(`Canonical audit reconciliation failed: ${failures.join("; ")}`);

  return {
    baseline: manifest.baselineAuditRecords,
    k21Denied: k21.length,
    k22Denied: k22.length,
    total: rows.length,
  };
}
