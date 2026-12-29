import { createHash } from "node:crypto";

export type AuditReconciliationRow = {
  ID?: string | null;
  ACTION?: string | null;
  OUTCOME?: string | null;
  id?: string | null;
  action?: string | null;
  outcome?: string | null;
  ACTOR_ID?: string | null;
  actorId?: string | null;
  ACTIVE_ROLE?: string | null;
  activeRole?: string | null;
  TARGET?: string | null;
  target?: string | null;
  METADATA?: string | Record<string, unknown> | null;
  metadata?: string | Record<string, unknown> | null;
  CREATED_AT?: string | null;
  createdAt?: Date | string | null;
};

import reconciliation from "./audit-reconciliation.json" with { type: "json" };

export type AuditReconciliation = typeof reconciliation;

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value))
    return value.map(canonicalJson);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalJson(item)]),
    );
  return value;
}

function canonicalMetadata(value: unknown) {
  if (typeof value !== "string")
    return JSON.stringify(canonicalJson(value ?? null));
  try {
    return JSON.stringify(canonicalJson(JSON.parse(value)));
  } catch {
    return value;
  }
}

function canonicalTimestamp(value: Date | string | null | undefined) {
  if (value == null) return null;
  const input = value instanceof Date ? value.toISOString() : value;
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(?:Z|([+-])([01]\d|2[0-3])(?::?([0-5]\d))?)?$/.exec(input);
  if (!match) throw Error("Invalid audit timestamp.");

  // The PostgreSQL import and Oracle snapshot formats emit UTC without a
  // suffix. Preserve sub-millisecond digits separately from the Date value.
  const [, date, time, fraction = "", sign, hours, minutes = "00"] = match;
  const clock = `${date}T${time}`;
  const local = new Date(clock + "Z");
  if (!Number.isFinite(local.getTime()) || local.toISOString().slice(0, 19) !== clock)
    throw Error("Invalid audit timestamp.");

  const utc = sign ? new Date(`${clock}${sign}${hours}:${minutes}`) : local;
  return `${utc.toISOString().slice(0, -5)}.${fraction.padEnd(6, "0")}Z`;
}

export function canonicalAuditRow(row: AuditReconciliationRow) {
  const first = (upper: unknown, lower: unknown) =>
    upper === undefined ? lower : upper;
  const metadata = first(row.METADATA, row.metadata);
  return {
    id: first(row.ID, row.id) as string | null | undefined,
    actorId: first(row.ACTOR_ID, row.actorId) as string | null | undefined,
    activeRole: first(row.ACTIVE_ROLE, row.activeRole) as string | null | undefined,
    action: first(row.ACTION, row.action) as string | null | undefined,
    target: first(row.TARGET, row.target) as string | null | undefined,
    outcome: first(row.OUTCOME, row.outcome) as string | null | undefined,
    metadata: canonicalMetadata(metadata),
    createdAt: canonicalTimestamp(
      row.CREATED_AT === undefined ? row.createdAt : row.CREATED_AT,
    ),
  };
}

export function auditRowDigest(row: AuditReconciliationRow) {
  return createHash("sha256")
    .update(JSON.stringify(canonicalAuditRow(row)))
    .digest("hex");
}

export function reconcileAuditStages(
  packed: readonly AuditReconciliationRow[],
  api: readonly AuditReconciliationRow[],
  h08: readonly AuditReconciliationRow[],
  final: readonly AuditReconciliationRow[],
) {
  const stageRows = (name: "packed" | "api" | "h08" | "final", rows: readonly AuditReconciliationRow[]) => {
    const denials = rows.filter(({ ACTION, action }) =>
      ACTION === reconciliation.k21Action ||
      action === reconciliation.k21Action ||
      ACTION === reconciliation.k22Action ||
      action === reconciliation.k22Action,
    );
    if (denials.length !== reconciliation.k21DeniedRecords + reconciliation.k22DeniedRecords)
      throw new Error(`${name} expected 21 packed K21/K22 denial records, got ${denials.length}`);
    const map = new Map<string, string>();
    for (const row of denials) {
      const canonical = canonicalAuditRow(row);
      if (
        !canonical.id ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(canonical.id)
      )
        throw new Error(`${name} contains a missing or invalid denial audit ID`);
      if (map.has(canonical.id))
        throw new Error(`${name} contains duplicate denial audit ID ${canonical.id}`);
      map.set(canonical.id, auditRowDigest(row));
    }
    return map;
  };
  const baseline = stageRows("packed", packed);
  for (const [name, rows] of [
    ["api", api],
    ["h08", h08],
    ["final", final],
  ] as const) {
    const current = stageRows(name, rows);
    if (baseline.size !== current.size)
      throw new Error(`${name} denial record count differs from packed`);
    for (const [id, digest] of baseline) {
      if (current.get(id) !== digest)
        throw new Error(`${name} altered K21/K22 denial record ${id}`);
    }
  }
  return {
    packedDigest: createHash("sha256")
      .update([...baseline.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([id, digest]) => `${id}:${digest}`).join("\n"))
      .digest("hex"),
    recordCount: baseline.size,
  };
}

export function reconcileAuditInventory(
  rows: readonly AuditReconciliationRow[],
  manifest: AuditReconciliation = reconciliation,
) {
  const actionOf = (row: AuditReconciliationRow) =>
    row.ACTION ?? row.action;
  const outcomeOf = (row: AuditReconciliationRow) =>
    row.OUTCOME ?? row.outcome;
  const idOf = (row: AuditReconciliationRow) =>
    row.ID ?? row.id;
  const k21 = rows.filter(
    (row) =>
      actionOf(row) === manifest.k21Action &&
      outcomeOf(row) === manifest.deniedOutcome,
  );
  const k22 = rows.filter(
    (row) =>
      actionOf(row) === manifest.k22Action &&
      outcomeOf(row) === manifest.deniedOutcome,
  );
  const k21WrongOutcome = rows.filter(
    (row) =>
      actionOf(row) === manifest.k21Action &&
      outcomeOf(row) !== manifest.deniedOutcome,
  );
  const k22WrongOutcome = rows.filter(
    (row) =>
      actionOf(row) === manifest.k22Action &&
      outcomeOf(row) !== manifest.deniedOutcome,
  );
  const ids = rows
    .map(idOf)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  const duplicateIds = [...new Set(
    ids.filter((id, index) => ids.indexOf(id) !== index),
  )];
  const invalidIds = rows
    .filter((row) => {
      const id = idOf(row);
      return typeof id !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
    })
    .map((row) => idOf(row) ?? "<missing>");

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
  if (invalidIds.length)
    failures.push(`missing, empty or invalid audit IDs: ${invalidIds.join(", ")}`);

  if (failures.length)
    throw new Error(`Canonical audit reconciliation failed: ${failures.join("; ")}`);

  return {
    baseline: manifest.baselineAuditRecords,
    k21Denied: k21.length,
    k22Denied: k22.length,
    total: rows.length,
  };
}
