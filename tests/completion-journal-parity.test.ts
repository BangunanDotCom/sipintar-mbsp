import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { parse } from "dotenv";
import oracledb from "oracledb";
import { afterAll, expect, it } from "vitest";
import { db } from "../apps/api/src/core";
import { oracleConfig } from "../apps/api/src/oracle/config";
import { createOraclePool } from "../apps/api/src/oracle/pool";
import { createOracleCompletionRepository } from "../apps/api/src/oracle/synthetic-completion";
import { postgresCompletionHistory } from "../apps/api/src/oracle-lab/postgres-completion-history";
import {
  assertCompletionAppendBudget,
  completionMetadataBytes,
  replayCompletion,
  type CompletionHistory,
} from "../apps/api/src/oracle-lab/synthetic-completion-journal";
import {
  completionEvent,
  type CompletionCommand,
} from "../packages/shared/src/synthetic-completion-contract";
import { completionHistoryByteLimit } from "../packages/shared/src/synthetic-completion";
import { migrateOracle } from "../scripts/oracle/migrations";

type Event = {
  actorId: string;
  activeRole: string;
  metadata: {
    version: number;
    command: CompletionCommand;
    timestamp: number;
    firstPaid: boolean;
    feeSen: null;
  };
};
type Store = (target: string, events: Event[]) => Promise<void>;

const pic = randomUUID();
const clerk = randomUUID();
const reference = Date.UTC(2026, 10, 15);
const scopes = [{ unitId: randomUUID(), floorId: randomUUID() }];

function event(version: number, notes = "Semakan latihan"): Event {
  const returned = version > 2 && version % 2 === 1;
  const command: CompletionCommand =
    version === 1
      ? { action: "REFER" }
      : returned
        ? { action: "RETURN_PAPER", reason: notes }
        : { action: "SUBMIT_PAPER", summary: notes };
  return {
    actorId: returned ? clerk : pic,
    activeRole: returned ? "URUS_SETIA_JK" : "PIC_KAWASAN",
    metadata: {
      version,
      command,
      timestamp: reference + (version > 1 ? 8 * 86_400_000 : 0),
      firstPaid: version === 1,
      feeSen: null,
    },
  };
}

async function exercise(history: CompletionHistory, store: Store) {
  const target = randomUUID();
  let start = 0;
  for (const end of [499, 500, 501, 1000, 5000]) {
    for (; start < end;) {
      const count = Math.min(250, end - start);
      await store(
        target,
        Array.from({ length: count }, (_, index) => event(start + index + 1)),
      );
      start += count;
    }
    const replay = await replayCompletion(history, target, scopes);
    expect(replay.state.version).toBe(end);
    expect(replay.state.returnedPapers).toHaveLength(Math.floor((end - 1) / 2));
    expect(replay.state.papers).toHaveLength(end % 2 === 0 ? 1 : 0);
  }
  await store(target, [event(5001)]);
  await expect(replayCompletion(history, target, scopes)).rejects.toMatchObject(
    {
      statusCode: 409,
    },
  );
  const duplicate = randomUUID();
  await store(duplicate, [event(1), event(2), event(2)]);
  await expect(
    replayCompletion(history, duplicate, scopes),
  ).rejects.toMatchObject({
    statusCode: 409,
  });
  const badRole = randomUUID();
  await store(badRole, [event(1), { ...event(2), activeRole: "PPSK" }]);
  await expect(
    replayCompletion(history, badRole, scopes),
  ).rejects.toMatchObject({
    statusCode: 409,
  });
  const large = randomUUID();
  const note = "界".repeat(1000);
  const size = completionMetadataBytes(event(100, note).metadata);
  expect(() =>
    assertCompletionAppendBudget(
      completionHistoryByteLimit - size + 1,
      event(100, note).metadata,
    ),
  ).toThrow();
  for (let offset = 0; offset < 2800; offset += 250)
    await store(
      large,
      Array.from({ length: Math.min(250, 2800 - offset) }, (_, index) =>
        event(offset + index + 1, note),
      ),
    );
  await expect(replayCompletion(history, large, scopes)).rejects.toMatchObject({
    statusCode: 409,
  });
  return target;
}

const optIn = process.env.STAYLINK_TEST_LONG_JOURNAL === "true";
const ownerFile = process.env.ORACLE_LAB_COMPLETION_OWNER_ENV;

it.runIf(optIn)(
  "PostgreSQL replays ordered segments and rolls back the fixture",
  async () => {
    const url = new URL(process.env.TEST_DATABASE_URL!);
    if (
      url.protocol !== "postgresql:" ||
      url.hostname !== "127.0.0.1" ||
      url.port !== "5432" ||
      url.pathname !== "/staylink_issue62_personal_completionparity_test" ||
      url.href !== process.env.DATABASE_URL ||
      url.search ||
      url.hash
    )
      throw Error(
        "Use the dedicated synthetic PostgreSQL completion database.",
      );
    const rollback = new Error("fixture rollback");
    let target = "";
    await expect(
      db.$transaction(
        async (tx) => {
          const [actual] = await tx.$queryRaw<
            { name: string }[]
          >`SELECT current_database()::text AS name`;
          expect(actual.name).toBe(url.pathname.slice(1));
          // Check the weight of Unicode, nested fields and errors against
          // PostgreSQL's own JSONB representation.
          const metadata = {
            ...event(3, 'Jawi ا, \n "界"').metadata,
            nested: [true, 3, null],
          };
          const [size] = await tx.$queryRaw<
            { size: number }[]
          >`SELECT octet_length((${JSON.stringify(metadata)}::jsonb)::text) AS size`;
          expect(completionMetadataBytes(metadata)).toBe(size.size);
          target = await exercise(
            postgresCompletionHistory(tx),
            async (id, events) => {
              await tx.auditLog.createMany({
                data: events.map((entry) => ({
                  ...entry,
                  target: id,
                  action: completionEvent,
                  outcome: "SUCCESS",
                })),
              });
            },
          );
          throw rollback;
        },
        { timeout: 90_000 },
      ),
    ).rejects.toBe(rollback);
    expect(await db.auditLog.count({ where: { target } })).toBe(0);
  },
  100_000,
);

it.runIf(optIn && !!ownerFile)(
  "Oracle Free replays ordered CLOB segments and rolls back the fixture",
  async () => {
    const owner = await createOraclePool(
      oracleConfig(parse(await readFile(ownerFile!)), "install"),
    );
    const journal = createOracleCompletionRepository(owner);
    try {
      await owner.use((connection) => migrateOracle(connection, true));
      const rollback = new Error("fixture rollback");
      let target = "";
      await expect(
        owner.transaction(async (connection) => {
          target = await exercise(
            journal.onConnection(connection),
            async (id, events) => {
              await connection.executeMany(
                `INSERT INTO STL_AUDIT_LOGS
               (ID,TARGET,ACTION,OUTCOME,ACTOR_ID,ACTIVE_ROLE,METADATA)
             VALUES (:id,:target,:action,'SUCCESS',:actorId,:activeRole,:metadata)`,
                events.map((row) => ({
                  ...row,
                  id: randomUUID(),
                  target: id,
                  action: completionEvent,
                  metadata: JSON.stringify(row.metadata),
                })),
                {
                  bindDefs: {
                    id: { type: oracledb.STRING, maxSize: 36 },
                    target: { type: oracledb.STRING, maxSize: 36 },
                    action: { type: oracledb.STRING, maxSize: 64 },
                    actorId: { type: oracledb.STRING, maxSize: 36 },
                    activeRole: { type: oracledb.STRING, maxSize: 32 },
                    metadata: { type: oracledb.STRING, maxSize: 4000 },
                  },
                },
              );
            },
          );
          throw rollback;
        }),
      ).rejects.toBe(rollback);
      await owner.use(async (connection) => {
        const result = await connection.execute<{ N: number }>(
          "SELECT COUNT(*) N FROM STL_AUDIT_LOGS WHERE TARGET=:target",
          { target },
          { outFormat: oracledb.OUT_FORMAT_OBJECT },
        );
        expect(result.rows?.[0].N).toBe(0);
      });
    } finally {
      await owner.close();
    }
  },
  100_000,
);

afterAll(async () => {
  if (optIn) await db.$disconnect();
});
