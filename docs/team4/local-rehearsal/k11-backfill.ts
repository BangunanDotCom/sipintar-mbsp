// K11 backfill driver for the upgrade rehearsal (synthetic *_test databases only).
import { db } from "../../../apps/api/src/core.js";
import { reconcileInvoiceVersions } from "../../../apps/api/src/synthetic-invoice-versions.js";

if (!/_test$/.test(new URL(process.env.DATABASE_URL!).pathname)) throw Error("Synthetic *_test database only.");
const targets = await db.$queryRaw<{ id: string }[]>`
  SELECT DISTINCT s.id FROM synthetic_submissions s
  WHERE EXISTS (SELECT 1 FROM audit_logs a WHERE a.target = s.id AND a.action = 'SYNTHETIC_PORTAL_INVOICE_ISSUED')
     OR EXISTS (SELECT 1 FROM synthetic_financial_entries e WHERE e."submissionId" = s.id AND e.stage = 2)`;
let added = 0, voided = 0, conflicts = 0;
for (const { id } of targets) {
  try {
    const report = await db.$transaction((tx) => reconcileInvoiceVersions(tx, id, true));
    added += report.added; voided += report.voided; conflicts += report.conflicts.length;
  } catch (error) {
    conflicts += 1;
    console.log(`conflict on a synthetic case: ${(error as Error).message}`);
  }
}
console.log(`backfill: cases=${targets.length} added=${added} voided=${voided} conflicts=${conflicts}`);
await db.$disconnect();
