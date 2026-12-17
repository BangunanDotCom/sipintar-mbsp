// Independent F-P3 reproducer. Leaves one synthetic audit marker per trial.
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parse } from "dotenv";
import { oracleConfig } from "../../apps/api/src/oracle/config.js";
import { createOraclePool } from "../../apps/api/src/oracle/pool.js";
import { oracleSyntheticStore } from "../../apps/api/src/synthetic-store/oracle.js";
import { labActorId, labSessionHash } from "../oracle/lab.js";

const config = oracleConfig(
  parse(await readFile(process.env.ORACLE_LAB_RUNTIME_ENV ?? "")),
  "runtime",
);
if (
  config.owner !== "STL_LAB_OWNER" ||
  config.service !== "FREEPDB1" ||
  config.expectedVersion?.split(".")[0] !== "23" ||
  process.env.STAYLINK_TEST_SNAPSHOT !== "true"
)
  throw Error("Requires the disposable Oracle Free fixture");
const pool = await createOraclePool(config);
const store = oracleSyntheticStore(pool);
const operator = {
  id: labSessionHash,
  userId: labActorId,
  activeRole: "PIC_KAWASAN" as const,
  csrfHash: createHash("sha256").update("STL_LAB_CSRF_62").digest("hex"),
};
const action = "TEAM2_SNAPSHOT_PROBE";
try {
  for (const option of [
    { isolation: "RepeatableRead" } as const,
    { readOnly: true },
  ]) {
    const target = randomUUID();
    const counts = await store.transaction(async (reader) => {
      const authorize = () =>
        reader.assertStaffAuthority(operator, "areas.read", {
          district: "SPU",
          allowGlobal: false,
        });
      await authorize();
      const before = await reader.audit.list(target, [action], 10);
      await store.transaction(async (writer) => {
        await writer.assertStaffAuthority(operator, "areas.read", {
          district: "SPU",
          allowGlobal: false,
        });
        await writer.audit.append({
          actorId: operator.userId,
          activeRole: operator.activeRole,
          action,
          target,
          metadata: { synthetic: true },
        });
        await writer.assertStaffAuthority(operator, "areas.read", {
          district: "SPU",
          allowGlobal: false,
        });
      });
      const after = await reader.audit.list(target, [action], 10);
      await authorize();
      return [before.length, after.length];
    }, option);
    const committed = await store.transaction((tx) =>
      tx.audit.list(target, [action], 10),
    );
    console.log(
      JSON.stringify({ option, counts, committed: committed.length }),
    );
    if (counts[0] !== 0 || counts[1] !== 0 || committed.length !== 1)
      process.exitCode = 1;
  }
} finally {
  await pool.close();
}
