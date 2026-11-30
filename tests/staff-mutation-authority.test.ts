import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { type Prisma } from "@prisma/client";
import { parse } from "dotenv";
import cookie from "@fastify/cookie";
import Fastify from "fastify";
import type { BindParameters, Connection } from "oracledb";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { postgresAuth } from "../apps/api/src/auth-repository";
import { closeMailer, db, hash, origin } from "../apps/api/src/core";
import { createOracleAdmin } from "../apps/api/src/oracle/admin";
import { createOracleAuthRepository } from "../apps/api/src/oracle/auth";
import { oracleConfig } from "../apps/api/src/oracle/config";
import { createOraclePool, type OraclePool } from "../apps/api/src/oracle/pool";
import { queryRows } from "../apps/api/src/oracle/query";
import { routes } from "../apps/api/src/routes";

const enabled = process.env.STAYLINK_TEST_STAFF_AUTHORITY === "true";

for (const oracle of [false, true]) {
  describe.skipIf(!enabled)(
    `FA-02 administrative authority on ${oracle ? "Oracle" : "PostgreSQL"}`,
    () => {
      let owner: OraclePool | undefined;
      let runtime: OraclePool | undefined;

      beforeAll(async () => {
        if (oracle) {
          const ownerFile = process.env.ORACLE_P0_OWNER_ENV;
          const runtimeFile = process.env.ORACLE_P0_RUNTIME_ENV;
          if (!ownerFile || !runtimeFile)
            throw Error("Provide the isolated Oracle fixture.");
          owner = await createOraclePool(
            oracleConfig(parse(await readFile(ownerFile)), "install"),
          );
          runtime = await createOraclePool(
            oracleConfig(parse(await readFile(runtimeFile)), "runtime"),
          );
          if (owner.owner !== runtime.owner)
            throw Error("Expected one Oracle lab schema.");
        } else {
          const url = new URL(process.env.TEST_DATABASE_URL!);
          const [active] = await db.$queryRaw<
            { name: string }[]
          >`SELECT current_database()::text AS name`;
          if (
            url.hostname !== "127.0.0.1" ||
            url.pathname !== "/staylink_issue58_p0integration_test" ||
            url.href !== process.env.DATABASE_URL ||
            active.name !== url.pathname.slice(1)
          )
            throw Error("Use the isolated PostgreSQL fixture.");
        }
      });

      afterAll(async () => {
        closeMailer();
        await Promise.all([owner?.close(), runtime?.close()]);
        if (!oracle) await db.$disconnect();
      });

      const oracleWrite = (statement: string, binds: BindParameters) =>
        owner!.transaction((connection) =>
          connection.execute(statement, binds),
        );
      async function actor(roleId: string) {
        const userId = randomUUID();
        const appointmentId = randomUUID();
        const email = `staff-gate-${userId}@example.test`;
        const token = randomUUID();
        const csrf = randomUUID();
        const sessionId = hash(token);
        if (oracle) {
          await owner!.transaction(async (connection) => {
            await connection.execute(
              `INSERT INTO STL_USERS (ID,NAME,EMAIL,PHONE,KIND,EMAIL_VERIFIED,UPDATED_AT)
            VALUES (:userId,'Data sintetik FA-02',:email,'0100000000','OFFICER',1,SYSTIMESTAMP)`,
              { userId, email },
            );
            await connection.execute(
              `INSERT INTO STL_USER_ROLE_ASSIGNMENTS (ID,USER_ID,ROLE_ID,REFERENCE)
            VALUES (:appointmentId,:userId,:roleId,'Data sintetik FA-02')`,
              { appointmentId, userId, roleId },
            );
            await connection.execute(
              `INSERT INTO STL_SESSIONS (ID,USER_ID,ACTIVE_ROLE,CSRF_HASH,MFA_VERIFIED,EXPIRES_AT)
            VALUES (:sessionId,:userId,:roleId,:csrfHash,1,SYSTIMESTAMP + INTERVAL '1' HOUR)`,
              { sessionId, userId, roleId, csrfHash: hash(csrf) },
            );
          });
        } else {
          await db.user.create({
            data: {
              id: userId,
              name: "Data sintetik FA-02",
              email,
              phone: "0100000000",
              kind: "OFFICER",
              emailVerified: true,
              roles: {
                create: {
                  id: appointmentId,
                  roleId,
                  reference: "Data sintetik FA-02",
                },
              },
              sessions: {
                create: {
                  id: sessionId,
                  activeRole: roleId,
                  mfaVerified: true,
                  csrfHash: hash(csrf),
                  expiresAt: new Date(Date.now() + 3_600_000),
                },
              },
            },
          });
        }
        return {
          userId,
          appointmentId,
          sessionId,
          headers: {
            cookie: `staylink=${token}`,
            origin,
            "x-csrf-token": csrf,
          },
        };
      }

      async function effects(
        operator: Awaited<ReturnType<typeof actor>>,
        target: Awaited<ReturnType<typeof actor>>,
      ) {
        if (oracle) {
          const [row] = await owner!.use((connection) =>
            queryRows<{
              status: string;
              sessions: number;
              audit: number;
              notifications: number;
              mail: number;
            }>(
              connection,
              `
          SELECT U.STATUS AS "status",
            (SELECT COUNT(*) FROM STL_SESSIONS WHERE ID=:sessionId) AS "sessions",
            (SELECT COUNT(*) FROM STL_AUDIT_LOGS
              WHERE ACTOR_ID=:actorId AND TARGET=:userId AND ACTION='ACCOUNT_STATUS_CHANGED') AS "audit",
            (SELECT COUNT(*) FROM STL_NOTIFICATIONS WHERE USER_ID=:userId AND TYPE='SECURITY') AS "notifications",
            (SELECT COUNT(*) FROM STL_EMAIL_DELIVERY_LOGS WHERE USER_ID=:userId AND TYPE='SECURITY') AS "mail"
          FROM STL_USERS U WHERE U.ID=:userId`,
              {
                sessionId: target.sessionId,
                actorId: operator.userId,
                userId: target.userId,
              },
            ),
          );
          return row;
        }
        const [user, sessions, audit, notifications, mail] = await Promise.all([
          db.user.findUniqueOrThrow({
            where: { id: target.userId },
            select: { status: true },
          }),
          db.session.count({ where: { id: target.sessionId } }),
          db.auditLog.count({
            where: {
              actorId: operator.userId,
              target: target.userId,
              action: "ACCOUNT_STATUS_CHANGED",
            },
          }),
          db.notification.count({
            where: { userId: target.userId, type: "SECURITY" },
          }),
          db.emailDeliveryLog.count({
            where: { userId: target.userId, type: "SECURITY" },
          }),
        ]);
        return { status: user.status, sessions, audit, notifications, mail };
      }

      it("rechecks the DB clock after staging writes, rolls back all effects, then permits a fresh retry", async () => {
        const operator = await actor("PENTADBIR_ICT");
        const target = await actor("PIC_KAWASAN");
        let gateReads = 0;
        let staged = false;
        let expired = false;
        const suspend = () => {
          return {
            method: "PATCH" as const,
            url: `/api/admin/users/${target.userId}/status`,
            headers: operator.headers,
            payload: {
              status: "SUSPENDED",
              reason: "Data sintetik untuk gerbang akhir",
            },
          };
        };
        const app = Fastify();
        await app.register(cookie);
        const transaction = db.$transaction.bind(db);
        let restore = () => {};
        try {
          if (oracle) {
            const pool: OraclePool = {
              ...runtime!,
              transaction: <T>(
                callback: (connection: Connection) => Promise<T>,
              ) =>
                runtime!.transaction((connection) =>
                  callback(
                    new Proxy(connection, {
                      get(targetConnection, property, receiver) {
                        if (property !== "execute")
                          return Reflect.get(
                            targetConnection,
                            property,
                            receiver,
                          );
                        return async (
                          sql: string,
                          binds?: BindParameters,
                          options?: object,
                        ) => {
                          if (
                            sql.includes(
                              "WITH clock AS (SELECT SYSTIMESTAMP AS INSTANT",
                            ) &&
                            ++gateReads === 2
                          ) {
                            const [row] = await queryRows<{
                              status: string;
                              audit: number;
                              mail: number;
                            }>(
                              targetConnection,
                              `SELECT STATUS AS "status",
                         (SELECT COUNT(*) FROM ${owner!.owner}.STL_AUDIT_LOGS WHERE ACTOR_ID=:actorId AND TARGET=:userId) AS "audit",
                         (SELECT COUNT(*) FROM ${owner!.owner}.STL_EMAIL_DELIVERY_LOGS WHERE USER_ID=:userId AND TYPE='SECURITY') AS "mail"
                         FROM ${owner!.owner}.STL_USERS WHERE ID=:userId`,
                              {
                                actorId: operator.userId,
                                userId: target.userId,
                              },
                            );
                            expect(row).toEqual({
                              status: "SUSPENDED",
                              audit: 1,
                              mail: 1,
                            });
                            staged = true;
                            await expect
                              .poll(
                                async () => {
                                  const [clock] = await queryRows<{
                                    expired: number;
                                  }>(
                                    targetConnection,
                                    `SELECT CASE WHEN ENDS_AT<=SYSTIMESTAMP THEN 1 ELSE 0 END AS "expired"
                           FROM ${owner!.owner}.STL_USER_ROLE_ASSIGNMENTS WHERE ID=:id`,
                                    { id: operator.appointmentId },
                                  );
                                  return clock.expired;
                                },
                                { timeout: 5000, interval: 20 },
                              )
                              .toBe(1);
                            expired = true;
                          }
                          return targetConnection.execute(
                            sql,
                            binds ?? [],
                            options ?? {},
                          );
                        };
                      },
                    }),
                  ),
                ),
            };
            await routes(
              app,
              createOracleAdmin(pool),
              createOracleAuthRepository(runtime!),
            );
            await oracleWrite(
              `UPDATE STL_USER_ROLE_ASSIGNMENTS SET ENDS_AT=SYSTIMESTAMP + INTERVAL '2' SECOND WHERE ID=:id`,
              { id: operator.appointmentId },
            );
          } else {
            const spy = vi.spyOn(db, "$transaction").mockImplementation(((
              callback: (tx: Prisma.TransactionClient) => Promise<unknown>,
            ) =>
              transaction((connection) =>
                callback(
                  new Proxy(connection, {
                    get(tx, property, receiver) {
                      if (property !== "$queryRaw")
                        return Reflect.get(tx, property, receiver);
                      return async (
                        sql: TemplateStringsArray,
                        ...values: unknown[]
                      ) => {
                        if (
                          sql
                            .join("")
                            .includes(
                              'JOIN permissions p ON p."roleId"=a."roleId"',
                            ) &&
                          ++gateReads === 2
                        ) {
                          const [user, audit, mail] = await Promise.all([
                            tx.user.findUnique({
                              where: { id: target.userId },
                              select: { status: true },
                            }),
                            tx.auditLog.count({
                              where: {
                                actorId: operator.userId,
                                target: target.userId,
                              },
                            }),
                            tx.emailDeliveryLog.count({
                              where: {
                                userId: target.userId,
                                type: "SECURITY",
                              },
                            }),
                          ]);
                          expect({ status: user?.status, audit, mail }).toEqual(
                            { status: "SUSPENDED", audit: 1, mail: 1 },
                          );
                          staged = true;
                          await expect
                            .poll(
                              async () => {
                                const [clock] = await tx.$queryRaw<
                                  { expired: boolean }[]
                                >`
                        SELECT "endsAt"<=(clock_timestamp() AT TIME ZONE 'UTC') AS expired
                        FROM user_role_assignments WHERE id=${operator.appointmentId}`;
                                return clock.expired;
                              },
                              { timeout: 5000, interval: 20 },
                            )
                            .toBe(true);
                          expired = true;
                        }
                        return tx.$queryRaw(sql, ...values);
                      };
                    },
                  }),
                ),
              )) as typeof db.$transaction);
            restore = () => spy.mockRestore();
            await routes(app);
            await db.$executeRaw`UPDATE user_role_assignments SET "endsAt"=
            (clock_timestamp() AT TIME ZONE 'UTC') + INTERVAL '2 seconds' WHERE id=${operator.appointmentId}`;
          }
          const rejected = await app.inject(suspend());
          expect({
            body: rejected.json(),
            status: rejected.statusCode,
          }).toMatchObject({
            body: { message: expect.stringContaining("Kuasa atau sesi") },
            status: 403,
          });
          expect({ staged, expired, gateReads }).toEqual({
            staged: true,
            expired: true,
            gateReads: 2,
          });
          expect(await effects(operator, target)).toEqual({
            status: "ACTIVE",
            sessions: 1,
            audit: 0,
            notifications: 0,
            mail: 0,
          });
          restore();
          if (oracle) {
            await oracleWrite(
              "UPDATE STL_USER_ROLE_ASSIGNMENTS SET ENDS_AT=NULL WHERE ID=:id",
              { id: operator.appointmentId },
            );
          } else {
            await db.userRoleAssignment.update({
              where: { id: operator.appointmentId },
              data: { endsAt: null },
            });
          }
          const accepted = await app.inject(suspend());
          expect(accepted.statusCode, accepted.body).toBe(200);
          expect(await effects(operator, target)).toEqual({
            status: "SUSPENDED",
            sessions: 0,
            audit: 1,
            notifications: 1,
            mail: 1,
          });
        } finally {
          restore();
          await app.close();
        }
      }, 20_000);

      it("rejects a revocation committed after the route's authorization read", async () => {
        const operator = await actor("PENTADBIR_ICT");
        const target = await actor("PIC_KAWASAN");
        const auth = oracle
          ? createOracleAuthRepository(runtime!)
          : postgresAuth;
        let revoked = false;
        const app = Fastify();
        await app.register(cookie);
        try {
          await routes(app, oracle ? createOracleAdmin(runtime!) : undefined, {
            ...auth,
            async loadSession(id) {
              const snapshot = await auth.loadSession(id);
              if (!revoked && id === operator.sessionId) {
                if (oracle) {
                  await oracleWrite(
                    "UPDATE STL_USER_ROLE_ASSIGNMENTS SET STATUS='REVOKED' WHERE ID=:id",
                    { id: operator.appointmentId },
                  );
                } else {
                  await db.userRoleAssignment.update({
                    where: { id: operator.appointmentId },
                    data: { status: "REVOKED" },
                  });
                }
                revoked = true;
              }
              return snapshot;
            },
          });
          const result = await app.inject({
            method: "PATCH",
            url: `/api/admin/users/${target.userId}/status`,
            headers: operator.headers,
            payload: {
              status: "SUSPENDED",
              reason: "Data sintetik revokasi pentadbir",
            },
          });
          expect(result.statusCode, result.body).toBe(403);
          expect(result.json().message).toContain("Kuasa atau sesi");
          expect(revoked).toBe(true);
          expect(await effects(operator, target)).toEqual({
            status: "ACTIVE",
            sessions: 1,
            audit: 0,
            notifications: 0,
            mail: 0,
          });
        } finally {
          await app.close();
        }
      });
      it.runIf(process.env.STAYLINK_SYNTHETIC_STAFFING === "true")(
        "creates acting assignments atomically across districts, rejects overlap, and revokes one scope with deduplicated outbox",
        async () => {
          const operator = await actor("PENTADBIR_ICT");
          const operations = await actor("PENTADBIR_OPERASI");
          const target = await actor("PENTADBIR_TEMPLAT");
          const auth = oracle
            ? createOracleAuthRepository(runtime!)
            : postgresAuth;
          const app = Fastify();
          await app.register(cookie);
          try {
            await routes(
              app,
              oracle ? createOracleAdmin(runtime!) : undefined,
              auth,
            );
            const staffing = await app.inject({
              url: "/api/admin/staff-training",
              headers: operator.headers,
            });
            expect(staffing.json()).toEqual({ enabled: true });
            const areaIds: string[] = [];
            for (const districtId of ["SPU", "SPT", "SPS"]) {
              const area = await app.inject({
                method: "POST",
                url: "/api/areas",
                headers: operations.headers,
                payload: {
                  name: `Operasi sintetik ${randomUUID()}`,
                  districtId,
                },
              });
              expect(area.statusCode, area.body).toBe(200);
              areaIds.push(area.json().id);
            }
            const startsAt = new Date(Date.now() - 60_000).toISOString();
            const endsAt = new Date(Date.now() + 1_800_000).toISOString();
            const appoint = (districtIds: string[]) =>
              app.inject({
                method: "POST",
                url: `/api/admin/users/${target.userId}/roles`,
                headers: operator.headers,
                payload: {
                  roleId: "PIC_KAWASAN",
                  departmentId: "BANGUNAN",
                  appointmentKind: "ACTING",
                  districtIds,
                  reference: "Data sintetik pemangku berbilang daerah",
                  startsAt,
                  endsAt,
                },
              });
            const valid = await appoint(["SPU", "SPT"]);
            expect(valid.statusCode, valid.body).toBe(200);
            const created = valid.json().appointments as {
              id: string;
              districtId: string;
              appointmentKind: string;
            }[];
            expect(
              created.map(({ districtId, appointmentKind }) => [
                districtId,
                appointmentKind,
              ]),
            ).toEqual([
              ["SPU", "ACTING"],
              ["SPT", "ACTING"],
            ]);
            const conflict = await appoint(["SPS", "SPU"]);
            expect(conflict.statusCode, conflict.body).toBe(409);
            await auth.switchRole(target.sessionId, "PIC_KAWASAN");
            const areaScope = async () => {
              const result = await app.inject({
                url: "/api/areas",
                headers: target.headers,
              });
              expect(result.statusCode, result.body).toBe(200);
              return (result.json() as { id: string }[])
                .map(({ id }) => id)
                .filter((id) => areaIds.includes(id))
                .sort();
            };
            expect(await areaScope()).toEqual(areaIds.slice(0, 2).sort());
            const revoke = () =>
              app.inject({
                method: "DELETE",
                url: `/api/admin/appointments/${created[0].id}`,
                headers: operator.headers,
              });
            expect((await revoke()).statusCode).toBe(200);
            expect(await auth.loadSession(target.sessionId)).toBeNull();
            expect((await revoke()).statusCode).toBe(200);
            await auth.createSession({
              id: target.sessionId,
              userId: target.userId,
              csrfHash: hash(target.headers["x-csrf-token"]),
              mfaVerified: true,
              expiresAt: new Date(Date.now() + 60_000),
            });
            await auth.switchRole(target.sessionId, "PIC_KAWASAN");
            expect(await areaScope()).toEqual([areaIds[1]]);
            const keys = oracle
              ? (
                  await owner!.use((connection) =>
                    queryRows<{ key: string }>(
                      connection,
                      `SELECT DEDUPE_KEY AS "key" FROM STL_TRAINING_REMINDER_OUTBOX
                  WHERE RECIPIENT_ID=:id AND KIND='STAFF_APPOINTMENT' AND DRAFT_ID IS NULL AND DRAFT_VERSION IS NULL`,
                      { id: target.userId },
                    ),
                  )
                ).map(({ key }) => key)
              : (
                  await db.trainingReminderOutbox.findMany({
                    where: {
                      recipientId: target.userId,
                      kind: "STAFF_APPOINTMENT",
                      draftId: null,
                      draftVersion: null,
                    },
                    select: { dedupeKey: true },
                  })
                ).map(({ dedupeKey }) => dedupeKey);
            expect(keys.sort()).toEqual(
              [
                `staff-appointment:${created[0].id}:START`,
                `staff-appointment:${created[0].id}:REVOKE`,
                `staff-appointment:${created[1].id}:START`,
              ].sort(),
            );
          } finally {
            await app.close();
          }
        },
      );
    },
  );
}
