import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parse } from "dotenv";
import { oracleConfig } from "../../apps/api/src/oracle/config.js";
import {
  createOraclePool,
  type OraclePool,
} from "../../apps/api/src/oracle/pool.js";
import { exportOracleSnapshot } from "../oracle/snapshot.js";
import { importPostgresLab } from "../oracle/import-postgres.js";
import { assertRestoredHistory } from "./assert-restored-history.js";

const [emptyProfile, populatedProfile] = process.argv.slice(2);
const invalidSource = process.env.WP02_INVALID_POSTGRES_URL;
const validSource = process.env.ORACLE_LAB_POSTGRES_URL;
const accumulatedSource = process.env.WP02_ACCUMULATED_POSTGRES_URL;
if (
  process.argv.length !== 4 ||
  !invalidSource ||
  !validSource ||
  invalidSource === validSource ||
  accumulatedSource === validSource ||
  accumulatedSource === invalidSource
)
  throw Error(
    "Provide two Oracle owner profiles, a valid source and a separate malformed synthetic source.",
  );

const profiles = await Promise.all(
  [emptyProfile, populatedProfile].map(async (profile) =>
    oracleConfig(parse(await readFile(profile)), "install"),
  ),
);
if (profiles[0].owner === profiles[1].owner)
  throw Error("Use distinct empty and populated Oracle lab schemas.");

async function rejectsWithoutWrites(
  pool: OraclePool,
  source: string,
  message: RegExp,
  populated: boolean,
  verifySource?: Parameters<typeof importPostgresLab>[2],
) {
  const before = await exportOracleSnapshot(pool);
  assert.equal(
    before.snapshot.tables.some(({ rows }) => rows.length > 0),
    populated,
  );
  await assert.rejects(importPostgresLab(pool, source, verifySource), message);
  const after = await exportOracleSnapshot(pool);
  assert.equal(
    after.checksum,
    before.checksum,
    "Rejected import changed its Oracle destination",
  );
}

const pools: OraclePool[] = [];
try {
  for (const profile of profiles) pools.push(await createOraclePool(profile));
  await rejectsWithoutWrites(
    pools[0],
    invalidSource,
    /Bilangan kolum PostgreSQL tidak sepadan untuk STL_SYNTH_REOPEN_LINKS/,
    false,
  );
  await rejectsWithoutWrites(
    pools[1],
    validSource,
    /Semua jadual destinasi Oracle mesti kosong/,
    true,
  );
  if (accumulatedSource) {
    await rejectsWithoutWrites(
      pools[0],
      accumulatedSource,
      /Canonical history inventory differs/,
      false,
      assertRestoredHistory,
    );
  }
  console.log(
    JSON.stringify({
      schemaDriftRejected: true,
      populatedTargetRejected: true,
      ...(accumulatedSource && { accumulatedHistoryRejected: true }),
      destinationsUnchanged: true,
    }),
  );
} finally {
  await Promise.all(pools.map((pool) => pool.close()));
}
