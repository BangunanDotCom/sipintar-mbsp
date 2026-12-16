import { randomUUID } from "node:crypto";
import { db } from "../../apps/api/src/core.js";
import { postgresCoreStore as store } from "../../apps/api/src/synthetic-store/postgres.js";
const url = new URL(process.env.TEST_DATABASE_URL ?? "");
if (
  process.env.STAYLINK_TEST_SNAPSHOT !== "true" ||
  process.env.DATABASE_URL !== url.href ||
  url.hostname !== "127.0.0.1" ||
  url.pathname !== "/staylink_issue58_api_test" ||
  url.search ||
  url.hash
)
  throw Error("Dedicated PostgreSQL fixture required");
try {
  const target = randomUUID(),
    action = "TEAM2_SNAPSHOT_PROBE";
  const counts = await store.transaction(
    async (reader) => {
      const before = await reader.audit.list(target, [action], 10);
      await store.transaction((writer) =>
        writer.audit.append({ action, target, metadata: { synthetic: true } }),
      );
      const after = await reader.audit.list(target, [action], 10);
      return [before.length, after.length];
    },
    { isolation: "RepeatableRead" },
  );
  const committed = await store.transaction((tx) =>
    tx.audit.list(target, [action], 10),
  );
  console.log(JSON.stringify({ counts, committed: committed.length }));
  if (counts.some(Boolean) || committed.length !== 1) process.exitCode = 1;
} finally {
  await db.$disconnect();
}
