import { readFile } from "node:fs/promises";
import { parse } from "dotenv";
import { z } from "zod";
import { oracleConfig } from "../../apps/api/src/oracle/config.js";
import {
  createOraclePool,
  type OraclePool,
} from "../../apps/api/src/oracle/pool.js";
import { createOracleCompletionRepository } from "../../apps/api/src/oracle/synthetic-completion.js";
import { replayCompletion } from "../../apps/api/src/oracle-lab/synthetic-completion-journal.js";
import { assertRestoredHistory } from "../wp02/assert-restored-history.js";
import { importPostgresLab } from "./import-postgres.js";
import {
  exportOracleSnapshot,
  restoreOracleSnapshot,
  type TableData,
} from "./snapshot.js";

async function replayCase(
  pool: OraclePool,
  submissions: TableData,
  id: string,
) {
  const row = submissions.rows.find(
    (item) => item[submissions.columns.indexOf("ID")] === id,
  );
  const snapshot = row?.[submissions.columns.indexOf("SNAPSHOT")];
  if (!snapshot) throw Error("The historical case snapshot is missing.");
  const scopes = z
    .object({
      units: z.array(z.object({ id: z.uuid(), floorIds: z.array(z.uuid()) })),
    })
    .parse(JSON.parse(snapshot))
    .units.flatMap(({ id, floorIds }) =>
      floorIds.map((floorId) => ({ unitId: id, floorId })),
    );
  return pool.use(async (connection) => {
    const history =
      createOracleCompletionRepository(pool).onConnection(connection);
    return (await replayCompletion(history, id, scopes)).state;
  });
}

const profiles = process.argv.slice(2);
if (profiles.length !== 3)
  throw Error(
    "Pass three private Oracle owner profiles: import, first restore, second restore.",
  );

const configs = await Promise.all(
  profiles.map(async (path) =>
    oracleConfig(parse(await readFile(path)), "install"),
  ),
);
const identities = configs.map(({ owner }) => owner);
if (new Set(identities).size !== 3)
  throw Error(
    "The import and both restores require distinct synthetic Oracle schemas.",
  );

const pools: OraclePool[] = [];
try {
  for (const config of configs) pools.push(await createOraclePool(config));
  for (const pool of pools) {
    const { snapshot } = await exportOracleSnapshot(pool);
    if (
      snapshot.tables.length !== 40 ||
      snapshot.tables.some(({ rows }) => rows.length)
    )
      throw Error(
        "Prepare three empty Oracle lab schemas with all 40 canonical tables.",
      );
  }

  const [importTarget, ...restoreTargets] = pools;
  const imported = await importPostgresLab(
    importTarget,
    process.env.ORACLE_LAB_POSTGRES_URL,
    assertRestoredHistory,
  );
  const reference = await exportOracleSnapshot(importTarget);
  if (reference.checksum !== imported)
    throw Error("The imported digest changed on export.");

  const submissions = reference.snapshot.tables.find(
    ({ name }) => name === "STL_SYNTHETIC_SUBMISSIONS",
  )!;
  const journal = submissions.rows.find(
    (row) =>
      row[submissions.columns.indexOf("POLICY_VERSION")] ===
      "SYNTHETIC-WP02-H15",
  );
  const journalId = journal?.[submissions.columns.indexOf("ID")];
  if (!journalId) throw Error("The marked H15 case is missing.");

  const restores = [];
  for (const pool of restoreTargets) {
    await restoreOracleSnapshot(pool, reference);
    const backup = await exportOracleSnapshot(pool);
    if (backup.checksum !== reference.checksum)
      throw Error("The exported digest differs after restoration.");
    const restoredSubmissions = backup.snapshot.tables.find(
      ({ name }) => name === "STL_SYNTHETIC_SUBMISSIONS",
    )!;
    const replayedEvents = (
      await replayCase(pool, restoredSubmissions, journalId)
    ).version;
    const { h08CaseId, ...assertions } = assertRestoredHistory(
      backup.snapshot.tables,
    );
    const decision = await replayCase(pool, restoredSubmissions, h08CaseId);
    const signedRejectionReplayed = decision.letters.some(({ decisions }) =>
      decisions.some(
        ({ outcome, reason }) =>
          outcome === "TOLAK" && reason.startsWith("WP02-H08 "),
      ),
    );
    if (!signedRejectionReplayed)
      throw Error("H08 signed TOLAK is absent from the replayed letters.");
    restores.push({
      digest: backup.checksum,
      tables: backup.snapshot.tables.length,
      replayedEvents,
      assertions: { ...assertions, signedRejectionReplayed },
    });
  }
  const tables = reference.snapshot.tables.map(({ name, rows }) => ({
    name,
    rows: rows.length,
  }));
  const empty = tables.filter(({ rows }) => rows === 0).map(({ name }) => name);
  console.log(JSON.stringify({ imported, restores, tables, empty }, null, 2));
  if (
    empty.length ||
    restores.some(({ replayedEvents }) => replayedEvents < 501)
  ) {
    console.error(
      "Restore matched, but coverage is incomplete. See the empty tables and H15 replay counts.",
    );
    process.exitCode = 1;
  }
} finally {
  await Promise.all(pools.map((pool) => pool.close()));
}
