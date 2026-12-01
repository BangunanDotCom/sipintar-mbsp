import "dotenv/config";
import {
  dueBktScans,
  scanBktAttachment,
} from "../apps/api/src/bkt-scan-worker.js";
import { configuredMalwareScanner } from "../apps/api/src/malware-scanner-config.js";
import { bktAttachmentsEnabled } from "../apps/api/src/synthetic-bkt-attachments.js";
import { db } from "../apps/api/src/core.js";

try {
  if (
    !bktAttachmentsEnabled() ||
    process.env.STAYLINK_SYNTHETIC_BKT_SCAN_ENABLED !== "true"
  )
    throw Error("Pengimbas BKT latihan memerlukan ClamAV loopback.");
  const scanner = configuredMalwareScanner({
    STAYLINK_CLAMAV_ENABLED: "true",
    STAYLINK_CLAMAV_HOST: "127.0.0.1",
    STAYLINK_CLAMAV_PORT: process.env.STAYLINK_SYNTHETIC_BKT_CLAMAV_PORT,
  });
  for (const { id } of await dueBktScans(db))
    await scanBktAttachment(db, scanner, id);
} catch {
  console.error("Pengimbasan lampiran BKT latihan gagal.");
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
