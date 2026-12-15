import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parse } from "dotenv";
import { expect, it, vi } from "vitest";
import { oracleConfig } from "../apps/api/src/oracle/config";
import { createOraclePool } from "../apps/api/src/oracle/pool";
import { queryRows, timestamp } from "../apps/api/src/oracle/query";
import { createOracleTrainingReminders } from "../apps/api/src/oracle/training-reminders";
import { queueOracleStaffAppointment } from "../apps/api/src/oracle/training-staffing";
import { deliverTrainingReminders } from "../apps/api/src/oracle-lab/training-reminders";
import { queueStaffAppointment } from "../apps/api/src/training-staffing";

const ownerUrl = process.env.STAYLINK_P0_PG_OWNER_URL;
const workerUrl = process.env.STAYLINK_P0_PG_OUTBOX_URL;
const ownerFile = process.env.ORACLE_LAB_OWNER_ENV;
const workerFile = process.env.ORACLE_CONSOL_WORKER_ENV;
const optIn = process.env.STAYLINK_TEST_STAFF_OUTBOX === "true";
const roleId = "PIC_KAWASAN";
const past = new Date("1900-01-01T00:00:00.000Z");
const future = () => new Date(Date.now() + 3600_000);

function pgLab(value: string | undefined, role: string) {
  const url = new URL(value ?? "");
  if (
    url.protocol !== "postgresql:" ||
    url.hostname !== "127.0.0.1" ||
    url.pathname !== "/staylink_issue58_p0privileges_test" ||
    url.username !== role ||
    url.search ||
    url.hash
  )
    throw Error("Dedicated PostgreSQL outbox privilege lab required.");
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: url.href }),
  });
}

const records = [
  {
    status: "ACTIVE",
    startsAt: past,
    endsAt: future(),
    action: "START",
    expected: "SENT",
  },
  {
    status: "REVOKED",
    startsAt: past,
    endsAt: new Date(2),
    action: "START",
    expected: "CANCELLED",
  },
  {
    status: "REVOKED",
    startsAt: past,
    endsAt: new Date(2),
    action: "REVOKE",
    expected: "SENT",
  },
  {
    status: "ACTIVE",
    startsAt: past,
    endsAt: new Date(2),
    action: "START",
    expected: "CANCELLED",
  },
  {
    status: "ACTIVE",
    startsAt: past,
    endsAt: future(),
    action: "START",
    expected: "CANCELLED",
    external: true,
  },
  {
    status: "ACTIVE",
    startsAt: future(),
    endsAt: new Date(Date.now() + 7200_000),
    action: "START",
    expected: "PENDING",
  },
] as const;
type Fixture = (typeof records)[number] & {
  id: string;
  userId: string;
  email: string;
  dedupeKey: string;
};
const fixtures = (): Fixture[] =>
  records.map((row) => {
    const id = randomUUID();
    return {
      ...row,
      id,
      userId: randomUUID(),
      email: `staff-${id}@${"external" in row ? "invalid.test" : "example.test"}`,
      dedupeKey: `staff-appointment:${id}:${row.action}`,
    };
  });

function enable() {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("STAYLINK_SYNTHETIC_PORTAL", "true");
  vi.stubEnv("STAYLINK_ORACLE_LAB_SYNTHETIC", "true");
  vi.stubEnv("STAYLINK_DEMO_HOST", "false");
  vi.stubEnv("STAYLINK_SYNTHETIC_STAFFING", "true");
  vi.stubEnv("STAYLINK_SYNTHETIC_REMINDERS", "true");
}

function observe(items: Fixture[]) {
  const sent: { to: string; messageId: string }[] = [];
  return {
    sender: async ({ to, messageId }: { to: string; messageId: string }) => {
      if (items.some((item) => item.email === to)) sent.push({ to, messageId });
    },
    verify() {
      expect(sent.map(({ to }) => to).sort()).toEqual(
        items
          .filter(({ expected }) => expected === "SENT")
          .map(({ email }) => email)
          .sort(),
      );
      expect(new Set(sent.map(({ messageId }) => messageId)).size).toBe(
        sent.length,
      );
    },
  };
}

it.runIf(optIn && !!ownerUrl && !!workerUrl)(
  "PostgreSQL restricted workers send eligible appointment mail once",
  async () => {
    const owner = pgLab(ownerUrl, "stl_p0_owner");
    const worker = pgLab(workerUrl, "stl_p0_outbox_worker");
    const items = fixtures();
    try {
      enable();
      vi.stubEnv("DATABASE_URL", ownerUrl);
      vi.stubEnv("TEST_DATABASE_URL", ownerUrl);
      await owner.role.upsert({
        where: { id: roleId },
        create: { id: roleId, label: roleId },
        update: {},
      });
      await owner.$transaction(async (tx) => {
        for (const item of items) {
          const {
            id,
            userId,
            email,
            startsAt,
            endsAt,
            status,
            action,
            dedupeKey,
          } = item;
          await tx.user.create({
            data: {
              id: userId,
              email,
              name: "Staff fixture",
              kind: "OFFICER",
              phone: "0000",
              emailVerified: true,
            },
          });
          await tx.userRoleAssignment.create({
            data: {
              id,
              userId,
              roleId,
              districtId: "SPU",
              startsAt,
              endsAt,
              status,
              appointmentKind: "ACTING",
              reference: "Staff fixture",
            },
          });
          await queueStaffAppointment(tx, item, action);
          await queueStaffAppointment(tx, item, action);
          if (action === "REVOKE")
            await tx.trainingReminderOutbox.update({
              where: { dedupeKey },
              data: { availableAt: past },
            });
        }
      });
      const { sender, verify } = observe(items);
      await Promise.all([
        deliverTrainingReminders(sender, worker),
        deliverTrainingReminders(sender, worker),
      ]);
      verify();
      for (const { dedupeKey, expected, userId } of items) {
        expect(
          await owner.trainingReminderOutbox.findUnique({
            where: { dedupeKey },
          }),
        ).toMatchObject({
          status: expected,
          draftId: null,
          draftVersion: null,
          attempts: expected === "PENDING" ? 0 : 1,
        });
        expect(
          await owner.notification.count({
            where: { userId, type: "TRAINING_STAFF_APPOINTMENT" },
          }),
        ).toBe(expected === "SENT" ? 1 : 0);
      }
    } finally {
      vi.unstubAllEnvs();
      await Promise.all([owner.$disconnect(), worker.$disconnect()]);
    }
  },
  30_000,
);

it.runIf(optIn && !!ownerFile && !!workerFile)(
  "Oracle Free restricted workers send eligible appointment mail once",
  async () => {
    const owner = await createOraclePool(
      oracleConfig(parse(await readFile(ownerFile!)), "install"),
    );
    const worker = await createOraclePool(
      oracleConfig(parse(await readFile(workerFile!)), "runtime"),
    );
    const items = fixtures();
    try {
      enable();
      await owner.transaction(async (connection) => {
        for (const item of items) {
          const {
            id,
            userId,
            email,
            startsAt,
            endsAt,
            status,
            action,
            dedupeKey,
          } = item;
          await connection.execute(
            `INSERT INTO STL_USERS (ID,NAME,EMAIL,PHONE,KIND,EMAIL_VERIFIED,UPDATED_AT)
             VALUES (:userId,'Staff fixture',:email,'0000','OFFICER',1,SYSTIMESTAMP)`,
            { userId, email },
          );
          await connection.execute(
            `INSERT INTO STL_USER_ROLE_ASSIGNMENTS (ID,USER_ID,ROLE_ID,DISTRICT_ID,STARTS_AT,ENDS_AT,STATUS,APPOINTMENT_KIND,REFERENCE)
             VALUES (:id,:userId,:roleId,'SPU',:startsAt,:endsAt,:status,'ACTING','Staff fixture')`,
            {
              id,
              userId,
              roleId,
              startsAt: timestamp(startsAt),
              endsAt: timestamp(endsAt),
              status,
            },
          );
          await queueOracleStaffAppointment(owner, connection, item, action);
          await queueOracleStaffAppointment(owner, connection, item, action);
          if (action === "REVOKE")
            await connection.execute(
              "UPDATE STL_TRAINING_REMINDER_OUTBOX SET AVAILABLE_AT=:past WHERE DEDUPE_KEY=:dedupeKey",
              { past: timestamp(past), dedupeKey },
            );
        }
      });
      const { sender, verify } = observe(items);
      const reminders = createOracleTrainingReminders(worker);
      await Promise.all([reminders.deliver(sender), reminders.deliver(sender)]);
      verify();
      await owner.use(async (connection) => {
        for (const { dedupeKey, expected, userId } of items) {
          const [row] = await queryRows(
            connection,
            "SELECT STATUS,DRAFT_ID,DRAFT_VERSION,ATTEMPTS FROM STL_TRAINING_REMINDER_OUTBOX WHERE DEDUPE_KEY=:dedupeKey",
            { dedupeKey },
          );
          expect(row).toMatchObject({
            STATUS: expected,
            DRAFT_ID: null,
            DRAFT_VERSION: null,
            ATTEMPTS: expected === "PENDING" ? 0 : 1,
          });
          const [result] = await queryRows<{ N: number }>(
            connection,
            "SELECT COUNT(*) N FROM STL_NOTIFICATIONS WHERE USER_ID=:userId AND TYPE='TRAINING_STAFF_APPOINTMENT'",
            { userId },
          );
          expect(result.N).toBe(expected === "SENT" ? 1 : 0);
        }
      });
    } finally {
      vi.unstubAllEnvs();
      await Promise.all([owner.close(), worker.close()]);
    }
  },
  30_000,
);
