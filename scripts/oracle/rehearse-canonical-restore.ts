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
import { exportOracleSnapshot, restoreOracleSnapshot } from "./snapshot.js";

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
  const snapshot = journal?.[submissions.columns.indexOf("SNAPSHOT")];
  const scopes = snapshot
    ? z
        .object({
          units: z.array(
            z.object({ id: z.uuid(), floorIds: z.array(z.uuid()) }),
          ),
        })
        .parse(JSON.parse(snapshot))
        .units.flatMap(({ id, floorIds }) =>
          floorIds.map((floorId) => ({ unitId: id, floorId })),
        )
    : [];

  const restores = [];
  for (const pool of restoreTargets) {
    await restoreOracleSnapshot(pool, reference);
    const backup = await exportOracleSnapshot(pool);
    if (backup.checksum !== reference.checksum)
      throw Error("The exported digest differs after restoration.");
    const replayedEvents = journalId
      ? await pool.use(async (connection) => {
          const history =
            createOracleCompletionRepository(pool).onConnection(connection);
          return (await replayCompletion(history, journalId, scopes)).state
            .version;
        })
      : 0;
    restores.push({
      digest: backup.checksum,
      tables: backup.snapshot.tables.length,
      replayedEvents,
      assertions: assertRestoredHistory(backup.snapshot.tables),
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
