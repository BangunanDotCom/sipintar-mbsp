import { writeFile } from "node:fs/promises";

const output = process.argv[2];
if (!output)
  throw Error("Pass a private 0600 snapshot output path.");
const testUrl = process.env.TEST_DATABASE_URL ?? "";
const url = URL.parse(testUrl);
if (
  !url ||
  url.protocol !== "postgresql:" ||
  url.hostname !== "127.0.0.1" ||
  url.href !== testUrl ||
  url.href !== process.env.DATABASE_URL ||
  url.search ||
  url.hash ||
  !/^\/staylink_issue[a-z0-9_]+_test$/.test(url.pathname)
)
  throw Error("DATABASE_URL and TEST_DATABASE_URL must point to the same loopback synthetic WP-02 PostgreSQL test database.");

const { db } = await import("../../apps/api/src/core.js");

try {
  const rows = await db.$transaction(async (tx) => {
    const [database] = await tx.$queryRaw<{ name: string }[]>`SELECT current_database()::text AS name`;
    if (database?.name !== url.pathname.slice(1))
      throw Error("The connected audit capture database differs from the requested fixture.");

    return tx.auditLog.findMany({
      where: {
        action: { in: ["SYNTHETIC_K21_DENIED", "SYNTHETIC_K22_DENIED"] },
        outcome: "DENIED",
      },
    });
  });
  await writeFile(output, JSON.stringify(rows, null, 2), { mode: 0o600, flag: "wx" });
  console.log(JSON.stringify({ denials: rows.length, output }));
} finally {
  await db.$disconnect();
}
