import { verifyOfficeDatabase, officeConnection } from "../apps/api/src/office-demo-database.mjs";
import "dotenv/config";
import pg from "pg";
import { readFile, readdir } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
const testMode = process.argv.includes("--test");
if (testMode) {
  const value = process.env.TEST_DATABASE_URL;
  if (!value) throw Error("TEST_DATABASE_URL diperlukan untuk migrasi ujian.");
  const url = new URL(value);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.pathname.endsWith("_test"))
    throw Error("Migrasi ujian hanya dibenarkan pada pangkalan data PostgreSQL berakhir _test.");
}
officeConnection();
const client = new pg.Client({
  connectionString: testMode ? process.env.TEST_DATABASE_URL : process.env.DATABASE_URL,
});
await client.connect();
let locked = false;
try {
  await verifyOfficeDatabase(process.env, client);
  await client.query("SELECT pg_advisory_lock(17345002)");
  locked = true;
  await client.query(
    "CREATE TABLE IF NOT EXISTS _staylink_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now(), id uuid NOT NULL)",
  );
  // K16: additive column recording a migration that was not executed because
  // its declared equivalent from the other development line was applied.
  await client.query(
    "ALTER TABLE _staylink_migrations ADD COLUMN IF NOT EXISTS equivalent_of text",
  );
  // K16: PR #90 and the Oracle line created the same outbox functions in two
  // different migrations. A database from either line has exactly one of
  // them. The other is recorded (checksum kept, equivalent_of set) and never
  // executed; 202612150030_outbox_function_reconciliation then installs one
  // unified definition. No migration file is rewritten or removed.
  const equivalents: Record<string, string> = {
    "202611300070_training_outbox_scope": "202611300005_training_outbox_security",
    "202611300005_training_outbox_security": "202611300070_training_outbox_scope",
  };
  for (const name of (await readdir("prisma/migrations"))
    .filter((n) => /^\d/.test(n))
    .sort()) {
    const sql = await readFile(
      `prisma/migrations/${name}/migration.sql`,
      "utf8",
    );
    if (!sql.trim()) throw Error("Empty migration rejected.");
    const checksum = createHash("sha256").update(sql).digest("hex");
    const applied = await client.query(
      "SELECT checksum FROM _staylink_migrations WHERE name=$1",
      [name],
    );
    if (applied.rowCount) {
      if (applied.rows[0].checksum !== checksum)
        throw Error(`Migration changed after application: ${name}`);
      continue;
    }
    const twin = equivalents[name];
    if (twin) {
      const other = await client.query(
        "SELECT 1 FROM _staylink_migrations WHERE name=$1 AND equivalent_of IS NULL",
        [twin],
      );
      if (other.rowCount) {
        await client.query(
          "INSERT INTO _staylink_migrations(name,checksum,id,equivalent_of) VALUES ($1,$2,$3,$4)",
          [name, checksum, randomUUID(), twin],
        );
        console.log(`Recorded ${name} as equivalent of ${twin} (not executed)`);
        continue;
      }
    }
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query(
        "INSERT INTO _staylink_migrations(name,checksum,id) VALUES ($1,$2,$3)",
        [name, checksum, randomUUID()],
      );
      await client.query("COMMIT");
      console.log(`Applied ${name}`);
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    }
  }
} finally {
  if (locked) await client.query("SELECT pg_advisory_unlock(17345002)");
  await client.end();
}
