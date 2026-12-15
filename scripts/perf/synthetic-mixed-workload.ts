// Synthetic mixed-workload harness for the provider-neutral store (no paid
// dependencies, synthetic data only). It measures the authority-checked
// critical path that every K05–K22 mutation shares — K15 authority (MFA,
// appointment, district, database time) + case lock + append-only audit —
// together with read transactions, at fixed concurrency levels.
//
// Mutations always end in a deliberate rollback, so the harness can run on a
// shared *_test database or the isolated Oracle lab without leaving rows.
// It reports only what it measured; it is not a production acceptance test.
//
//   PostgreSQL: source ci-env.sh api; STAYLINK_PERF=true tsx scripts/perf/synthetic-mixed-workload.ts postgres
//   Oracle:     STAYLINK_PERF=true ORACLE_LAB_OWNER_ENV=... ORACLE_LAB_RUNTIME_ENV=... \
//               tsx scripts/perf/synthetic-mixed-workload.ts oracle
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { parse } from "dotenv";
import type { SyntheticStore } from "../../apps/api/src/synthetic-store/types.js";

type Operator = { id: string; userId: string; activeRole: string; csrfHash: string };
const provider = process.argv[2];
if (process.env.STAYLINK_PERF !== "true" || !["postgres", "oracle"].includes(provider))
  throw Error("Usage: STAYLINK_PERF=true tsx scripts/perf/synthetic-mixed-workload.ts postgres|oracle");
const levels = (process.env.STAYLINK_PERF_CONCURRENCY ?? "1,4,8,16").split(",").map(Number);
const perLevel = Number(process.env.STAYLINK_PERF_OPERATIONS ?? 400);
if (!levels.every((n) => Number.isSafeInteger(n) && n >= 1 && n <= 64) || !(perLevel >= 20 && perLevel <= 20_000))
  throw Error("Invalid concurrency levels or operation count.");
const rollback = Symbol("perf-rollback");
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

async function postgresSetup() {
  const url = new URL(process.env.TEST_DATABASE_URL ?? "");
  if (url.hostname !== "127.0.0.1" || !/_test$/.test(url.pathname) || url.href !== process.env.DATABASE_URL)
    throw Error("A local *_test PostgreSQL database is required.");
  const { db } = await import("../../apps/api/src/core.js");
  const { postgresCoreStore } = await import("../../apps/api/src/synthetic-store/postgres.js");
  const userId = randomUUID();
  const operator: Operator = {
    id: sha(randomUUID()),
    userId,
    activeRole: "PIC_KAWASAN",
    csrfHash: sha(randomUUID()),
  };
  await db.user.create({
    data: { id: userId, name: "Pegawai Prestasi Sintetik", email: `perf-${userId}@example.test`,
      phone: "0100000000", kind: "OFFICER", emailVerified: true },
  });
  await db.userRoleAssignment.create({
    data: { userId, roleId: "PIC_KAWASAN", districtId: "SPU", reference: "PERF HARNESS" },
  });
  await db.session.create({
    data: { id: operator.id, userId, activeRole: "PIC_KAWASAN", mfaVerified: true,
      csrfHash: operator.csrfHash, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  // Synthetic submissions are immutable (database trigger), so reuse one.
  const [existing] = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM synthetic_submissions WHERE snapshot->>'districtId'='SPU' LIMIT 1`;
  const submissionId = existing?.id ?? null;
  return {
    store: postgresCoreStore as SyntheticStore,
    operator,
    submissionId,
    async cleanup() {
      await db.session.deleteMany({ where: { userId } });
      await db.userRoleAssignment.deleteMany({ where: { userId } });
      await db.user.deleteMany({ where: { id: userId } });
      await db.$disconnect();
    },
  };
}

async function oracleSetup() {
  const { oracleConfig } = await import("../../apps/api/src/oracle/config.js");
  const { createOraclePool } = await import("../../apps/api/src/oracle/pool.js");
  const { oracleSyntheticStore } = await import("../../apps/api/src/synthetic-store/oracle.js");
  const { labActorId, labSessionHash } = await import("../oracle/lab.js");
  const ownerConfig = oracleConfig(parse(await readFile(process.env.ORACLE_LAB_OWNER_ENV ?? "")), "install");
  if (!/^STL_LAB_/.test(ownerConfig.owner)) throw Error("The isolated Oracle lab schema is required.");
  const owner = await createOraclePool(ownerConfig);
  await owner.transaction((connection) =>
    connection.execute(
      `UPDATE STL_SESSIONS SET EXPIRES_AT=SYSTIMESTAMP + INTERVAL '60' MINUTE WHERE ID=:id AND USER_ID=:actor`,
      { id: labSessionHash, actor: labActorId },
    ),
  );
  const [row] = (
    await owner.transaction((connection) =>
      connection.execute<{ ID: string }>(
        `SELECT ID FROM STL_SYNTHETIC_SUBMISSIONS
          WHERE JSON_VALUE(SNAPSHOT,'$.districtId')='SPU' FETCH FIRST 1 ROWS ONLY`,
        {},
        { outFormat: 4002 },
      ),
    )
  ).rows ?? [];
  await owner.close();
  const runtime = await createOraclePool(
    oracleConfig(parse(await readFile(process.env.ORACLE_LAB_RUNTIME_ENV ?? "")), "runtime"),
  );
  return {
    store: oracleSyntheticStore(runtime),
    operator: { id: labSessionHash, userId: labActorId, activeRole: "PIC_KAWASAN", csrfHash: sha("STL_LAB_CSRF_62") },
    submissionId: row?.ID ?? null,
    cleanup: () => runtime.close(),
  };
}

const { store, operator, submissionId, cleanup } =
  provider === "postgres" ? await postgresSetup() : await oracleSetup();
const scope = { district: "SPU", allowGlobal: false };
const targets = Array.from({ length: 32 }, () => randomUUID());
type Kind = "read" | "mutation" | "contended";
const operations: Record<Kind, () => Promise<unknown>> = {
  read: () =>
    store.transaction(
      async (tx) => {
        await tx.assertStaffAuthority(operator, "areas.read", scope);
        return tx.audit.list(targets[Math.floor(Math.random() * targets.length)], ["SYNTHETIC_PERF"], 20);
      },
      { readOnly: true },
    ),
  mutation: () => mutate(randomUUID()),
  contended: () => mutate(submissionId ?? randomUUID()),
};
async function mutate(lockId: string) {
  try {
    await store.transaction(async (tx) => {
      await tx.assertStaffAuthority(operator, "areas.read", scope);
      await tx.submissions.lock(lockId, "SPU");
      await tx.audit.append({
        actorId: operator.userId,
        activeRole: "PIC_KAWASAN",
        action: "SYNTHETIC_PERF",
        target: targets[0],
        metadata: { harness: true },
      });
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}
const mix: Kind[] = [...Array(6).fill("read"), ...Array(3).fill("mutation"), "contended"];
const pct = (sorted: number[], p: number) =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : NaN;
const results: unknown[] = [];
try {
  for (let i = 0; i < 20; i++) await operations[mix[i % mix.length]]();
  for (const concurrency of levels) {
    const samples: Record<Kind, number[]> = { read: [], mutation: [], contended: [] };
    let errors = 0;
    let firstError: string | undefined;
    let next = 0;
    const started = performance.now();
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (next < perLevel) {
          const kind = mix[next++ % mix.length];
          const start = performance.now();
          try {
            await operations[kind]();
            samples[kind].push(performance.now() - start);
          } catch (error) {
            errors++;
            firstError ??= error instanceof Error ? error.message.slice(0, 120) : String(error);
          }
        }
      }),
    );
    const seconds = (performance.now() - started) / 1000;
    const all = Object.values(samples).flat().sort((a, b) => a - b);
    const summary = {
      provider,
      concurrency,
      operations: perLevel,
      errors,
      firstError,
      throughputPerSecond: Number((all.length / seconds).toFixed(1)),
      latencyMs: Object.fromEntries(
        (["all", "read", "mutation", "contended"] as const).map((kind) => {
          const sorted = kind === "all" ? all : [...samples[kind]].sort((a, b) => a - b);
          return [kind, { n: sorted.length, p50: +pct(sorted, 50).toFixed(2), p95: +pct(sorted, 95).toFixed(2), p99: +pct(sorted, 99).toFixed(2) }];
        }),
      ),
      contendedLockTarget: submissionId ? "seeded submission" : "absent id (no row contention)",
    };
    results.push(summary);
    console.log(JSON.stringify(summary));
  }
  if (process.env.STAYLINK_PERF_OUT)
    await writeFile(
      process.env.STAYLINK_PERF_OUT,
      JSON.stringify({ measuredAt: new Date().toISOString(), node: process.version, results }, null, 2) + "\n",
    );
} finally {
  await cleanup();
}
process.exit(0);
