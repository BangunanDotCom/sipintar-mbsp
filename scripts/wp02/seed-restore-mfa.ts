import { randomUUID } from "node:crypto";
import { Secret } from "otpauth";
import { db, encrypt, hash } from "../../apps/api/src/core.js";

const source = new URL(process.env.TEST_DATABASE_URL ?? "");
if (
  source.protocol !== "postgresql:" ||
  source.hostname !== "127.0.0.1" ||
  source.href !== process.env.DATABASE_URL ||
  source.search ||
  source.hash ||
  !/^\/staylink_issue58_wp02_[a-z0-9_]+_test$/.test(source.pathname)
) {
  throw Error("Use an isolated WP-02 PostgreSQL fixture database.");
}

const email = `wp02-mfa-${randomUUID()}@example.test`;
const secret = new Secret({ size: 20 }).base32;
try {
  await db.$transaction(async (tx) => {
    const [active] = await tx.$queryRaw<
      { name: string }[]
    >`SELECT current_database()::text AS name`;
    if (active?.name !== source.pathname.slice(1))
      throw Error("Wrong fixture database.");
    const user = await tx.user.create({
      data: {
        email,
        name: "Synthetic WP-02 restore MFA",
        phone: "0100000000",
        kind: "OFFICER",
        emailVerified: true,
      },
    });
    await tx.mfaFactor.create({
      data: {
        userId: user.id,
        encryptedSecret: encrypt(secret),
        verified: true,
      },
    });
  });
  console.log(`STAYLINK_VERIFY_SYNTHETIC_MFA_EMAIL=${email}`);
  console.log(`STAYLINK_WP02_MFA_DIGEST=${hash(secret)}`);
} finally {
  await db.$disconnect();
}
