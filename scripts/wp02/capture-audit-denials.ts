import { writeFile } from "node:fs/promises";
import { db } from "../../apps/api/src/core.js";

const output = process.argv[2];
if (!output)
  throw Error("Pass a private 0600 snapshot output path.");
const url = new URL(process.env.TEST_DATABASE_URL ?? "");
if (
  url.protocol !== "postgresql:" ||
  url.hostname !== "127.0.0.1" ||
  url.search ||
  url.hash ||
  !/^\/staylink_issue.*_test$/.test(url.pathname)
)
  throw Error("Use a dedicated loopback synthetic WP-02 PostgreSQL test database.");

try {
  const rows = await db.auditLog.findMany({
    where: {
      action: { in: ["SYNTHETIC_K21_DENIED", "SYNTHETIC_K22_DENIED"] },
      outcome: "DENIED",
    },
  });
  await writeFile(output, JSON.stringify(rows, null, 2), { mode: 0o600, flag: "wx" });
  console.log(JSON.stringify({ denials: rows.length, output }));
} finally {
  await db.$disconnect();
}
