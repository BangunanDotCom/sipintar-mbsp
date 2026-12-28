import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parse } from "dotenv";
import { oracleConfig } from "../../apps/api/src/oracle/config.js";
import {
  createOraclePool,
  type OraclePool,
} from "../../apps/api/src/oracle/pool.js";
import { oracleTable, queryRows } from "../../apps/api/src/oracle/query.js";

const paths = process.argv.slice(2);
if (paths.length !== 3)
  throw Error(
    "Pass the restored schema API, scanner and outbox worker profiles in that order.",
  );

const profiles = await Promise.all(
  paths.map(async (path) => {
    const env = parse(await readFile(path));
    return { env, config: oracleConfig(env, "runtime") };
  }),
);
const [api, scanner, worker] = profiles;
const schema = api.config.owner;
assert.match(schema, /^STL_LAB_WP02[A-Z0-9_]+$/);
assert.equal(new Set(profiles.map(({ config }) => config.user)).size, 3);
for (const { config } of profiles) {
  assert.equal(config.owner, schema);
  assert.equal(config.service, api.config.service);
  assert.equal(config.port, api.config.port);
  assert.notEqual(config.user, schema);
}
assert.equal(api.config.user, api.env.ORACLE_LAB_RUNTIME_USER);
assert.equal(
  scanner.config.user,
  scanner.env.ORACLE_LAB_DELEGATION_SCANNER_USER,
);
assert.equal(worker.config.user, worker.env.ORACLE_LAB_TRAINING_WORKER_USER);

const pools: OraclePool[] = [];
try {
  for (const { config } of profiles) pools.push(await createOraclePool(config));
  for (const pool of pools) {
    await pool.use(async (connection) => {
      const [privileges] = await queryRows<{ EXTRA: number }>(
        connection,
        `SELECT (SELECT COUNT(*) FROM SESSION_PRIVS WHERE PRIVILEGE <> 'CREATE SESSION')
            + (SELECT COUNT(*) FROM SESSION_ROLES) AS EXTRA FROM DUAL`,
        {},
      );
      assert.equal(
        privileges.EXTRA,
        0,
        "A restored principal has broad privileges",
      );
    });
  }

  const [runtimePool, scannerPool, workerPool] = pools;
  const table = (name: `STL_${string}`) => oracleTable(runtimePool, name);
  const verdict = `UPDATE ${table("STL_DELEGATION_DOCUMENTS")} SET SCAN_STATUS='PENDING' WHERE 1=0`;
  const review = `UPDATE ${table("STL_COMPANY_REPRESENTATIVES")} SET STATUS='VERIFIED' WHERE 1=0`;
  const outbox = table("STL_TRAINING_REMINDER_OUTBOX");
  const sensitiveReads = [
    `SELECT CONTENT FROM ${table("STL_DELEGATION_DOCUMENTS")} WHERE 1=0`,
    `SELECT PASSWORD_HASH FROM ${table("STL_USERS")} WHERE 1=0`,
    `SELECT METADATA FROM ${table("STL_AUDIT_LOGS")} WHERE 1=0`,
  ];

  // Read actual restored rows as the API principal, exercise the scanner's
  // column grant on zero rows, and read the worker's constrained outbox view.
  await runtimePool.use(async (connection) => {
    const [result] = await queryRows<{ TOTAL: number }>(
      connection,
      `SELECT COUNT(*) AS TOTAL FROM ${table("STL_SYNTHETIC_SUBMISSIONS")}`,
      {},
    );
    assert.ok(result.TOTAL > 0);
    await assert.rejects(
      connection.execute(verdict),
      /ORA-(00942|01031|41900)/,
    );
  });
  await scannerPool.transaction(async (connection) => {
    assert.equal((await connection.execute(verdict)).rowsAffected, 0);
    await assert.rejects(connection.execute(review), /ORA-(00942|01031|41900)/);
    await assert.rejects(
      connection.execute(`SELECT CONTEXT FROM ${outbox} WHERE 1=0`),
      /ORA-(00942|01031|41900)/,
    );
  });
  await workerPool.transaction(async (connection) => {
    await connection.execute(
      `SELECT ID FROM ${table("STL_OUTBOX_DUE_DRAFTS")} WHERE 1=0`,
    );
    await connection.execute(`SELECT STATUS FROM ${outbox} WHERE 1=0`);
    for (const statement of [
      ...sensitiveReads,
      verdict,
      review,
      `UPDATE ${outbox} SET RECIPIENT_ID='forbidden' WHERE 1=0`,
    ]) {
      await assert.rejects(
        connection.execute(statement),
        /ORA-(00942|01031|41900)/,
      );
    }
  });
  console.log(
    JSON.stringify({ runtime: true, scanner: true, outboxWorker: true }),
  );
} finally {
  await Promise.all(pools.map((pool) => pool.close()));
}
