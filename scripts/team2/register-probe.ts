// Only on a disposable restored copy. Adds paired audit markers, never business events.
import { createHash } from "node:crypto";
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
  config.owner !== "STL_LAB_RESTORE" ||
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
import { portalData } from "../../apps/api/src/synthetic-store/portal.js";
import { queryRows } from "../../apps/api/src/oracle/query.js";

const officer = {
  operator,
  district: "SPU",
  role: "PIC_KAWASAN" as const,
  baselineAssignment: true,
};
const action = "TEAM2_REGISTER_PROBE";
const scope = { district: "SPU", allowGlobal: false };
try {
  const [row] = await pool.use((c) =>
    queryRows<{ ID: string }>(
      c,
      "SELECT ID FROM STL_LAB_RESTORE.STL_SYNTHETIC_SUBMISSIONS WHERE POLICY_VERSION LIKE 'SYNTHETIC-%' AND JSON_VALUE(SNAPSHOT,'$.districtId')='SPU' FETCH FIRST 1 ROW ONLY",
      {},
    ),
  );
  if (!row) throw Error("Restore an SPU fixture first");
  for (const option of [
    { isolation: "RepeatableRead" } as const,
    { readOnly: true },
  ]) {
    let writes = 0;
    const writePair = () =>
      store.transaction(async (writer) => {
        await writer.assertStaffAuthority(operator, "areas.read", scope);
        for (const kind of [
          "SYNTHETIC_ARCHIVE_CONTROL",
          "SYNTHETIC_FINANCIAL_WAIVER",
        ]) {
          await writer.audit.append({
            actorId: operator.userId,
            activeRole: operator.activeRole,
            action: kind,
            target: row.ID,
            metadata: { action, event: action },
          });
        }
        await writer.assertStaffAuthority(operator, "areas.read", scope);
        writes++;
      });
    const read = (interleave: boolean) =>
      store.transaction(async (reader) => {
        if ("isolation" in option)
          await reader.lockPortalSession(operator, "PIC_KAWASAN", "SPU");
        await reader.assertStaffAuthority(operator, "areas.read", scope);
        const connection = reader.oracle!;
        // Run the adapter's real SQL. Pause once after the first aggregate returns.
        const oracle = new Proxy(connection, {
          get(target, key) {
            if (key !== "execute") return Reflect.get(target, key);
            return async (...args: Parameters<typeof connection.execute>) => {
              const result = await connection.execute(...args);
              if (
                interleave &&
                !writes &&
                String(args[0]).includes("L.ACTION='SYNTHETIC_ARCHIVE_CONTROL'")
              )
                await writePair();
              return result;
            };
          },
        });
        const { controls, finance } = await portalData({
          ...reader,
          oracle,
        }).analytics.archiveRegister(officer);
        await reader.assertStaffAuthority(operator, "areas.read", scope);
        return [
          controls.find((x) => x.action === action)?.count ?? 0,
          finance.find((x) => x.event === action)?.count ?? 0,
        ];
      }, option);
    const before = await read(false),
      during = await read(true),
      after = await read(false);
    console.log(JSON.stringify({ option, before, during, after, writes }));
    if (
      writes !== 1 ||
      during[0] !== during[1] ||
      after.some((n, i) => n !== before[i] + 1)
    )
      process.exitCode = 1;
  }
} finally {
  await pool.close();
}
