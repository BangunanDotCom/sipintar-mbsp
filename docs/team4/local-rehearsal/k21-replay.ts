// K21/K22 replay check (synthetic only): run the current readers over every
// case created by pre-K21 code and report failures. Read-only.
import { db } from "../../../apps/api/src/core.js";
import { syntheticPaymentStanding, syntheticWaiversAwaitingDecision } from "../../../apps/api/src/synthetic-financial-adjustments.js";
import { syntheticRecordOverlay } from "../../../apps/api/src/synthetic-record-overlay.js";

const cases = await db.syntheticSubmission.findMany({ select: { id: true } });
let ok = 0, closedRecords = 0, waived = 0, exceptional = 0;
const failures: string[] = [];
for (const { id } of cases) {
  try {
    await db.$transaction(async (tx) => {
      const standing = await syntheticPaymentStanding(tx, id);
      await syntheticWaiversAwaitingDecision(tx, id);
      const overlay = await syntheticRecordOverlay(tx, id);
      if (standing.closureRecord.some((row) => row.waivedSen > 0)) waived++;
      if (overlay.exceptionalDecisions > 0) exceptional++;
      closedRecords += standing.closureRecord.length;
    });
    ok++;
  } catch (error) {
    failures.push(`${id}: ${(error as Error).message}`);
  }
}
console.log(`replay: cases=${cases.length} ok=${ok} failures=${failures.length} stageRows=${closedRecords} withWaiver=${waived} withExceptionalReopen=${exceptional}`);
for (const f of failures) console.log("  FAIL " + f);
await db.$disconnect();
process.exit(failures.length ? 1 : 0);
