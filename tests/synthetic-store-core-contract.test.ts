// Contract: the provider-neutral synthetic store core behaves identically on
// PostgreSQL and Oracle (database time, staff authority + MFA + district scope,
// portal session lock, audit append/list with rollback, submission lock).
// PostgreSQL runs when TEST_DATABASE_URL points at a migrated *_test database;
// Oracle runs only with ORACLE_LAB_OWNER_ENV/ORACLE_LAB_RUNTIME_ENV (isolated lab).
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parse } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SyntheticStore } from "../apps/api/src/synthetic-store/types";

type Fixture = {
  operator: { id: string; userId: string; activeRole: string; csrfHash: string };
  district: string;
  otherDistrict: string;
  cleanup(): Promise<void>;
};

function contract(name: string, enabled: boolean, setup: () => Promise<{ store: SyntheticStore; fixture: Fixture }>) {
  describe.skipIf(!enabled)(`synthetic store core contract — ${name}`, () => {
    let store: SyntheticStore;
    let fixture: Fixture;
    beforeAll(async () => {
      ({ store, fixture } = await setup());
    }, 120_000);
    afterAll(async () => {
      await fixture?.cleanup();
    });

    it("reads database time", async () => {
      const before = Date.now();
      const now = await store.transaction((tx) => tx.now());
      expect(Math.abs(now.getTime() - before)).toBeLessThan(60_000);
    });

    it("admits the officer with MFA, current appointment and matching district", async () => {
      await store.transaction(async (tx) => {
        await tx.assertStaffAuthority(fixture.operator, "areas.read", {
          district: fixture.district,
          allowGlobal: false,
        });
        await tx.lockPortalSession(
          { ...fixture.operator, activeRole: fixture.operator.activeRole },
          "PIC_KAWASAN",
          fixture.district,
        );
      });
    });

    it("rejects another district, a global-only scope, a wrong CSRF hash and a missing permission", async () => {
      for (const attempt of [
        (tx: Parameters<Parameters<SyntheticStore["transaction"]>[0]>[0]) =>
          tx.assertStaffAuthority(fixture.operator, "areas.read", {
            district: fixture.otherDistrict,
            allowGlobal: false,
          }),
        (tx: Parameters<Parameters<SyntheticStore["transaction"]>[0]>[0]) =>
          tx.assertStaffAuthority(fixture.operator, "areas.read", { globalOnly: true }),
        (tx: Parameters<Parameters<SyntheticStore["transaction"]>[0]>[0]) =>
          tx.assertStaffAuthority({ ...fixture.operator, csrfHash: "0".repeat(64) }, "areas.read"),
        (tx: Parameters<Parameters<SyntheticStore["transaction"]>[0]>[0]) =>
          tx.assertStaffAuthority(fixture.operator, "finance.waiver.approve"),
        (tx: Parameters<Parameters<SyntheticStore["transaction"]>[0]>[0]) =>
          tx.lockPortalSession(fixture.operator, "PIC_KAWASAN", fixture.otherDistrict),
      ])
        await expect(store.transaction(attempt)).rejects.toMatchObject({ statusCode: 403 });
    });

    it("appends and lists audit rows atomically and rolls them back", async () => {
      const target = randomUUID();
      const rollback = Error("contract rollback");
      await expect(
        store.transaction(async (tx) => {
          await tx.audit.append({
            actorId: fixture.operator.userId,
            activeRole: "PIC_KAWASAN",
            action: "SYNTHETIC_STORE_CONTRACT",
            target,
            metadata: { version: 1, note: "x".repeat(5000) },
          });
          const rows = await tx.audit.list(target, ["SYNTHETIC_STORE_CONTRACT"], 5);
          expect(rows).toHaveLength(1);
          expect(rows[0]).toMatchObject({
            action: "SYNTHETIC_STORE_CONTRACT",
            outcome: "SUCCESS",
            metadata: { version: 1 },
          });
          throw rollback;
        }),
      ).rejects.toBe(rollback);
      expect(
        await store.transaction((tx) => tx.audit.list(target, ["SYNTHETIC_STORE_CONTRACT"], 5)),
      ).toHaveLength(0);
    });

    it("reports a missing submission when locking", async () => {
      expect(await store.transaction((tx) => tx.submissions.lock(randomUUID()))).toBe(false);
    });
  });
}

const pgUrl = process.env.TEST_DATABASE_URL ?? "";
const pgEnabled = pgUrl !== "" && /_test$/.test(new URL(pgUrl).pathname);
contract("postgres", pgEnabled, async () => {
  const { db } = await import("../apps/api/src/core");
  const { postgresCoreStore } = await import("../apps/api/src/synthetic-store/postgres");
  const userId = randomUUID();
  const sessionId = createHash("sha256").update(randomUUID()).digest("hex");
  const csrfHash = createHash("sha256").update(randomUUID()).digest("hex");
  await db.user.create({
    data: {
      id: userId,
      name: "Pegawai Kontrak Sintetik",
      email: `store-contract-${userId}@example.test`,
      phone: "0100000000",
      kind: "OFFICER",
      emailVerified: true,
    },
  });
  await db.userRoleAssignment.create({
    data: { userId, roleId: "PIC_KAWASAN", districtId: "SPU", reference: "STORE CONTRACT" },
  });
  await db.session.create({
    data: {
      id: sessionId,
      userId,
      activeRole: "PIC_KAWASAN",
      mfaVerified: true,
      csrfHash,
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  return {
    store: postgresCoreStore,
    fixture: {
      operator: { id: sessionId, userId, activeRole: "PIC_KAWASAN", csrfHash },
      district: "SPU",
      otherDistrict: "SPT",
      async cleanup() {
        await db.session.deleteMany({ where: { userId } });
        await db.userRoleAssignment.deleteMany({ where: { userId } });
        await db.user.deleteMany({ where: { id: userId } });
      },
    },
  };
});

const ownerFile = process.env.ORACLE_LAB_OWNER_ENV;
const runtimeFile = process.env.ORACLE_LAB_RUNTIME_ENV;
contract("oracle", Boolean(ownerFile && runtimeFile), async () => {
  const { oracleConfig } = await import("../apps/api/src/oracle/config");
  const { createOraclePool } = await import("../apps/api/src/oracle/pool");
  const { oracleSyntheticStore } = await import("../apps/api/src/synthetic-store/oracle");
  const { labActorId, labSessionHash } = await import("../scripts/oracle/lab");
  const owner = await createOraclePool(
    oracleConfig(parse(await readFile(ownerFile!)), "install"),
  );
  await owner.transaction((connection) =>
    connection.execute(
      `UPDATE STL_SESSIONS SET EXPIRES_AT=SYSTIMESTAMP + INTERVAL '15' MINUTE
        WHERE ID=:id AND USER_ID=:actor`,
      { id: labSessionHash, actor: labActorId },
    ),
  );
  await owner.close();
  const runtime = await createOraclePool(
    oracleConfig(parse(await readFile(runtimeFile!)), "runtime"),
  );
  return {
    store: oracleSyntheticStore(runtime),
    fixture: {
      operator: {
        id: labSessionHash,
        userId: labActorId,
        activeRole: "PIC_KAWASAN",
        csrfHash: createHash("sha256").update("STL_LAB_CSRF_62").digest("hex"),
      },
      district: "SPU",
      otherDistrict: "SPT",
      cleanup: () => runtime.close(),
    },
  };
});
