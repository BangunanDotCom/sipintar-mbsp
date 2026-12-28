import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { parse } from "dotenv";
import nodemailer from "nodemailer";
import type { BindParameters, Connection, ExecuteOptions } from "oracledb";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { oracleConfig } from "../apps/api/src/oracle/config.js";
import {
  createOraclePool,
  type OraclePool,
} from "../apps/api/src/oracle/pool.js";
import { queryRows } from "../apps/api/src/oracle/query.js";
import { createOracleSyntheticReviewRepository } from "../apps/api/src/oracle/synthetic-review.js";
import { createOracleTrainingReminders } from "../apps/api/src/oracle/training-reminders.js";
import { enqueueCompletionReminders } from "../apps/api/src/oracle-lab/training-case-reminders.js";
import type { TrainingMailSender } from "../apps/api/src/oracle-lab/training-reminders.js";
import {
  completionEvent,
  type CompletionCommand,
  type CompletionRole,
} from "../packages/shared/src/synthetic-completion-contract.js";
import {
  completionState,
  replayCompletionCommand,
} from "../packages/shared/src/synthetic-completion.js";

const expiry = Date.parse("2027-01-15T16:00:00.000Z");
const labOwner = "STL_LAB_FP_SKBT";
const labApi = "STL_LAB_FP_SKBT_API";
const labWorker = "STL_LAB_FP_SKBT_WORKER";
const subject = "Tempoh SKB latihan telah tamat";

// Keep the real Oracle claim, read, journal replay and update SQL. Substitute
// timestamp binds only in this test connection, allowing deterministic checks
// at the Malaysia midnight boundary. SMTP and Mailpit use their real clocks.
function clocked(pool: OraclePool, now: () => number): OraclePool {
  return {
    ...pool,
    transaction(callback) {
      return pool.transaction((connection) => {
        const testConnection = new Proxy(connection, {
          get(target, property) {
            if (property !== "execute") return Reflect.get(target, property);
            return (
              sql: string,
              binds: BindParameters = {},
              options: ExecuteOptions = {},
            ) => {
              if (sql.includes(".READ_CLAIM("))
                return target.execute(sql, binds, options).then((result) => {
                  // Only the test adapter substitutes the case comparison time.
                  // PL/SQL principal/proof checks and notification writes retain
                  // the actual DB clock.
                  const outputs = result.outBinds as {
                    claimed: { getRow: () => Promise<Record<string, unknown> | undefined> };
                  };
                  const getRow = outputs.claimed.getRow.bind(outputs.claimed);
                  outputs.claimed.getRow = async () => {
                    const row = await getRow();
                    return row && { ...row, now: new Date(now()) };
                  };
                  return result;
                });
              if (!/\bSYSTIMESTAMP\b/.test(sql))
                return target.execute(sql, binds, options);
              if (Array.isArray(binds))
                throw Error("Expected named binds in SKB test SQL.");
              const timestamp = new Date(now())
                .toISOString()
                .replace("T", " ")
                .replace("Z", " +00:00");
              return target.execute(
                sql.replace(
                  /\bSYSTIMESTAMP\b/g,
                  "TO_TIMESTAMP_TZ(:stlSkbClock,'YYYY-MM-DD HH24:MI:SS.FF3 TZH:TZM')",
                ),
                { ...binds, stlSkbClock: timestamp },
                options,
              );
            };
          },
        });
        return callback(testConnection);
      });
    },
  };
}

function smtp(port: number) {
  return nodemailer.createTransport({
    host: "127.0.0.1",
    port,
    secure: false,
    ignoreTLS: true,
    connectionTimeout: 8_000,
    greetingTimeout: 8_000,
    socketTimeout: 8_000,
  });
}

function sender(transport: ReturnType<typeof smtp>): TrainingMailSender {
  return async (email) => {
    await transport.sendMail({
      from: "STAYLink LATIHAN <noreply@example.test>",
      ...email,
    });
  };
}

async function failSmtp(mode: "temporary" | "after-data") {
  let receivedData = false;
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    socket.setEncoding("ascii");
    if (mode === "temporary") {
      socket.end("421 4.3.0 Temporary test failure\r\n");
      return;
    }
    let data = false;
    let pending = "";
    socket.write("220 localhost test transport\r\n");
    socket.on("data", (chunk: string) => {
      pending += chunk;
      const lines = pending.split("\r\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (data) {
          if (line === ".") {
            receivedData = true;
            socket.destroy();
          }
        } else if (line === "DATA") {
          data = true;
          socket.write("354 End data with a single period\r\n");
        } else if (/^(EHLO|HELO|MAIL FROM:|RCPT TO:)/.test(line)) {
          socket.write("250 OK\r\n");
        } else {
          socket.write("500 Unexpected test SMTP command\r\n");
        }
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("Test SMTP bind failed.");
  const transport = smtp(address.port);
  return {
    send: sender(transport),
    receivedData: () => receivedData,
    async close() {
      transport.close();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

type Case = {
  applicant: string;
  due: number;
  email: string;
  draft: string;
  submission: string;
  unitId: string;
  floorId: string;
  state: ReturnType<typeof completionState>;
};
type Outbox = {
  id: string;
  status: string;
  availableAt: Date;
  sentAt: Date | null;
  notifiedAt: Date | null;
  attempts: number;
  lastError: string | null;
};

describe.skipIf(process.env.STAYLINK_TEST_ORACLE_SKB_MAILPIT !== "true")(
  "Oracle Free SKB expiry at Malaysia midnight with real Mailpit SMTP",
  () => {
    let owner: OraclePool | undefined;
    let api: OraclePool | undefined;
    let workers: OraclePool[] = [];
    let transport: ReturnType<typeof smtp> | undefined;
    let testCase: Case | undefined;
    let now = expiry - 1;
    const fsConfig = async (file: string | undefined) =>
      parse(await readFile(file ?? "", "utf8"));

    beforeAll(async () => {
      const [ownerConfig, apiConfig, workerConfig] = await Promise.all([
        fsConfig(process.env.ORACLE_SKB_OWNER_ENV),
        fsConfig(process.env.ORACLE_SKB_API_ENV),
        fsConfig(process.env.ORACLE_SKB_WORKER_ENV),
      ]);
      const ownerLogin = oracleConfig(ownerConfig, "install");
      const apiLogin = oracleConfig(apiConfig, "runtime");
      const workerLogin = oracleConfig(workerConfig, "runtime");
      if (
        ownerLogin.owner !== labOwner ||
        apiLogin.user !== labApi ||
        workerLogin.user !== labWorker ||
        ![ownerLogin, apiLogin, workerLogin].every(
          (config) =>
            config.owner === labOwner &&
            config.service === "FREEPDB1" &&
            config.port === ownerLogin.port &&
            config.database === ownerLogin.database &&
            config.expectedVersion?.startsWith("23."),
        )
      )
        throw Error(
          "Use the dedicated Oracle Free SKB SMTP verification schema.",
        );

      vi.stubEnv("NODE_ENV", "test");
      vi.stubEnv("STAYLINK_DEMO_HOST", "false");
      vi.stubEnv("STAYLINK_ORACLE_LAB_SYNTHETIC", "true");
      vi.stubEnv("STAYLINK_SYNTHETIC_COMPLETION", "true");
      vi.stubEnv("STAYLINK_SYNTHETIC_REMINDERS", "true");
      vi.stubEnv("STAYLINK_SYNTHETIC_POLICY_JSON", undefined);
      transport = smtp(1025);
      await transport.verify();
      owner = await createOraclePool(ownerLogin);
      api = await createOraclePool(apiLogin);
      workers = [
        await createOraclePool(workerLogin),
        await createOraclePool(workerLogin),
      ];
    }, 20_000);

    afterAll(async () => {
      try {
        transport?.close();
        await Promise.all([
          owner?.close(),
          api?.close(),
          ...workers.map((pool) => pool.close()),
        ]);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    async function append(
      connection: Connection,
      fixture: Case,
      entries: [CompletionRole, CompletionCommand][],
    ) {
      const firstPaid = true;
      const feeSen = 1234;
      const scopes = [{ unitId: fixture.unitId, floorId: fixture.floorId }];
      for (const [role, command] of entries) {
        const actorId = role === "PEMOHON" ? fixture.applicant : randomUUID();
        const version = fixture.state.version + 1;
        const timestamp = fixture.due - 23 * 60 * 60 * 1000;
        replayCompletionCommand(fixture.state, command, {
          now: timestamp,
          actorId,
          role,
          firstPaid,
          feeSen,
          scopes,
        });
        await connection.execute(
          `INSERT INTO STL_AUDIT_LOGS (ID,ACTOR_ID,ACTIVE_ROLE,ACTION,TARGET,METADATA)
           VALUES (:id,:actorId,:role,:event,:target,:metadata)`,
          {
            id: randomUUID(),
            actorId,
            role,
            event: completionEvent,
            target: fixture.submission,
            metadata: JSON.stringify({
              version,
              timestamp,
              firstPaid,
              feeSen,
              command,
            }),
          },
        );
      }
    }

    async function fixture(due = expiry) {
      const conditionUntil = new Date(due).toISOString().slice(0, 10);
      const applicant = randomUUID();
      const entry: Case = {
        applicant,
        due,
        email: `skb-${applicant}@example.test`,
        draft: randomUUID(),
        submission: randomUUID(),
        unitId: randomUUID(),
        floorId: randomUUID(),
        state: completionState(),
      };
      testCase = entry;
      now = due - 1;
      await owner!.transaction(async (connection) => {
        await connection.execute(
          `INSERT INTO STL_USERS
           (ID,NAME,EMAIL,PHONE,EMAIL_VERIFIED,UPDATED_AT,IDENTIFICATION_HASH,
            IDENTIFICATION_ENCRYPTED,IDENTIFICATION_MASKED)
           VALUES (:id,'Data sintetik SKB',:email,'0000000000',1,SYSTIMESTAMP,:id,'synthetic','0000')`,
          { id: applicant, email: entry.email },
        );
        await connection.execute(
          `INSERT INTO STL_APPLICATION_DRAFTS
           (ID,INITIATED_BY_USER_ID,OFFICIAL_APPLICANT_USER_ID,CAPACITY,
            INITIATOR_SNAPSHOT,APPLICANT_SNAPSHOT,UPDATED_AT)
           VALUES (:id,:userId,:userId,'INDIVIDUAL','{}','{}',SYSTIMESTAMP)`,
          { id: entry.draft, userId: applicant },
        );
        await connection.execute(
          `INSERT INTO STL_SYNTHETIC_SUBMISSIONS
           (ID,DRAFT_ID,DRAFT_VERSION,KEY,ACTOR_ID,DECLARATION_VERSION,POLICY_VERSION,SNAPSHOT)
           VALUES (:id,:draft,1,:id,:actor,'SYNTHETIC-TEST','SYNTHETIC-TEST',:snapshot)`,
          {
            id: entry.submission,
            draft: entry.draft,
            actor: applicant,
            snapshot: JSON.stringify({
              capacity: "INDIVIDUAL",
              companyId: null,
              districtId: "SPU",
              units: [
                {
                  id: entry.unitId,
                  unitLabel: "UNIT LATIHAN",
                  floorIds: [entry.floorId],
                },
              ],
              floors: [{ id: entry.floorId, floorLabel: "TINGKAT LATIHAN" }],
              evidence: [
                {
                  id: randomUUID(),
                  version: 1,
                  category: "synthetic",
                  scope: "DRAFT",
                  targetId: entry.draft,
                  scanStatus: "CLEAN",
                  verificationStatus: "VERIFIED",
                },
              ],
            }),
          },
        );
        for (const [action, role] of [
          ["SYNTHETIC_PORTAL_COMPLETE", "PIC_KAWASAN"],
          ["SYNTHETIC_PORTAL_REGISTERED", "PPSK"],
        ]) {
          await connection.execute(
            `INSERT INTO STL_AUDIT_LOGS (ID,ACTOR_ID,ACTIVE_ROLE,ACTION,TARGET)
             VALUES (:id,:actor,:role,:action,:target)`,
            {
              id: randomUUID(),
              actor: randomUUID(),
              role,
              action,
              target: entry.submission,
            },
          );
        }
        await append(connection, entry, [
          ["PIC_KAWASAN", { action: "REFER" }],
          [
            "PERANCANG_BANDAR",
            { action: "COMMENT", general: "Latihan", details: [] },
          ],
          [
            "KEJURUTERAAN",
            { action: "COMMENT", general: "Latihan", details: [] },
          ],
          [
            "PIC_KAWASAN",
            { action: "SUBMIT_PAPER", summary: "Pertimbangan latihan" },
          ],
          [
            "URUS_SETIA_JK",
            {
              action: "DECIDE",
              decisions: [
                {
                  unitId: entry.unitId,
                  floorId: entry.floorId,
                  outcome: "SKB",
                  reason: "Keputusan latihan",
                  conditionUntil,
                },
              ],
            },
          ],
          ["PEGAWAI_PENANDATANGAN", { action: "SIGN" }],
        ]);
      });

      const review = createOracleSyntheticReviewRepository(api!);
      // The same enqueue function and real API grants used by SIGN.
      for (let attempt = 0; attempt < 2; attempt++) {
        await api!.transaction((connection) =>
          enqueueCompletionReminders(
            review.onConnection(connection),
            entry.submission,
            "SIGN",
            entry.state,
            due - 1,
          ),
        );
      }
      return entry;
    }

    function rows(entry: Case) {
      return owner!.use((connection) =>
        queryRows<Outbox>(
          connection,
          `SELECT ID AS "id",STATUS AS "status",AVAILABLE_AT AS "availableAt",SENT_AT AS "sentAt",
            NOTIFIED_AT AS "notifiedAt",ATTEMPTS AS "attempts",LAST_ERROR AS "lastError"
            FROM STL_TRAINING_REMINDER_OUTBOX WHERE DRAFT_ID=:id AND KIND='CASE_SKB_EXPIRY'`,
          { id: entry.draft },
        ),
      );
    }

    async function mailbox(entry: Case) {
      const response = await fetch(
        "http://127.0.0.1:8025/api/v1/search?query=" +
          encodeURIComponent("to:" + entry.email),
        { signal: AbortSignal.timeout(5000) },
      );
      expect(response.ok).toBe(true);
      const { messages } = (await response.json()) as {
        messages: { ID: string; MessageID: string; Subject: string }[];
      };
      return messages.filter((message) => message.Subject === subject);
    }

    async function notificationCount(entry: Case) {
      const [result] = await owner!.use((connection) =>
        queryRows<{ TOTAL: number }>(
          connection,
          "SELECT COUNT(*) AS TOTAL FROM STL_NOTIFICATIONS WHERE USER_ID=:id AND TITLE=:subject",
          { id: entry.applicant, subject },
        ),
      );
      return result.TOTAL;
    }

    async function deliver(send = sender(transport!), both = false) {
      const time = vi.spyOn(Date, "now").mockImplementation(() => now);
      try {
        await Promise.all(
          workers
            .slice(0, both ? 2 : 1)
            .map((pool) =>
              createOracleTrainingReminders(clocked(pool, () => now)).deliver(
                send,
              ),
            ),
        );
      } finally {
        time.mockRestore();
      }
    }

    async function expectOneMail(entry: Case, id: string) {
      await expect
        .poll(() => mailbox(entry), { timeout: 5_000 })
        .toEqual([
          expect.objectContaining({
            MessageID: `staylink-training-${id}@example.test`,
          }),
        ]);
      const [mail] = await mailbox(entry);
      const response = await fetch(
        "http://127.0.0.1:8025/api/v1/message/" + encodeURIComponent(mail.ID),
        { signal: AbortSignal.timeout(5000) },
      );
      expect(response.ok).toBe(true);
      const { Text } = (await response.json()) as { Text: string };
      expect(Text).toContain("STAYLink MBSP latihan");
      expect(Text).not.toContain(entry.submission);
      expect(Text).not.toContain(entry.draft);
    }

    afterEach(async () => {
      if (!testCase) return;
      const { applicant, draft } = testCase;
      // Keep the immutable submission and its journal in this disposable
      // schema. Clear delivery state so another run does not pick it up.
      await owner!.transaction(async (connection) => {
        await connection.execute(
          "DELETE FROM STL_TRAINING_REMINDER_OUTBOX WHERE DRAFT_ID=:id",
          { id: draft },
        );
        await connection.execute(
          "DELETE FROM STL_NOTIFICATIONS WHERE USER_ID=:id",
          { id: applicant },
        );
      });
      testCase = undefined;
    });

    it("allows scoped outbox reads and denies raw data, cross-principal writes and DDL", async () => {
      const expected = /^ORA-(?:00942|01031|41900)$/;
      const denied = (pool: OraclePool, statements: string[]) =>
        pool.use(async (connection) => {
          for (const sql of statements)
            await expect(connection.execute(sql)).rejects.toMatchObject({ code: expect.stringMatching(expected) });
        });
      const worker = workers[0];
      const schema = worker.owner;
      await worker.use(async (connection) => {
        expect(await queryRows(connection, `SELECT STATUS FROM ${schema}.STL_TRAINING_REMINDER_OUTBOX WHERE 1=0`, {})).toEqual([]);
        expect(await queryRows(connection, `SELECT ID FROM ${schema}.STL_OUTBOX_DUE_DRAFTS WHERE 1=0`, {})).toEqual([]);
      });
      await denied(worker, [
        `SELECT CONTENT FROM ${schema}.STL_DELEGATION_DOCUMENTS WHERE 1=0`,
        `SELECT STORAGE_KEY FROM ${schema}.STL_APPLICATION_DOCUMENTS WHERE 1=0`,
        `SELECT PASSWORD_HASH FROM ${schema}.STL_USERS WHERE 1=0`,
        `SELECT SNAPSHOT FROM ${schema}.STL_SYNTHETIC_SUBMISSIONS WHERE 1=0`,
        `SELECT METADATA FROM ${schema}.STL_AUDIT_LOGS WHERE 1=0`,
        `UPDATE ${schema}.STL_DELEGATION_DOCUMENTS SET SCAN_STATUS='CLEAN' WHERE 1=0`,
        `UPDATE ${schema}.STL_COMPANY_REPRESENTATIVES SET STATUS='VERIFIED' WHERE 1=0`,
        `UPDATE ${schema}.STL_SYNTHETIC_SUBMISSIONS SET SNAPSHOT='{}' WHERE 1=0`,
        `UPDATE ${schema}.STL_TRAINING_REMINDER_OUTBOX SET RECIPIENT_ID='forbidden' WHERE 1=0`,
        `INSERT INTO ${schema}.STL_AUDIT_LOGS(ID,ACTION)
          SELECT 'forbidden','SYNTHETIC_PORTAL_COMPLETION' FROM DUAL WHERE 1=0`,
        "CREATE TABLE STL_WORKER_FORBIDDEN (ID NUMBER)",
      ]);
      await denied(api!, [
        `UPDATE ${schema}.STL_DELEGATION_DOCUMENTS SET SCAN_STATUS='CLEAN' WHERE 1=0`,
      ]);
    });

    it.runIf(Boolean(process.env.ORACLE_SKB_SCANNER_ENV))(
      "keeps the Oracle scanner separate from the owner, API and worker",
      async () => {
        const config = oracleConfig(await fsConfig(process.env.ORACLE_SKB_SCANNER_ENV), "runtime");
        expect(config.owner).toBe(labOwner);
        expect(config.user).not.toBe(labApi);
        expect(config.user).not.toBe(labWorker);
        const scanner = await createOraclePool(config);
        try {
          await scanner.transaction(async (connection) => {
            const schema = scanner.owner;
            await connection.execute(`UPDATE ${schema}.STL_DELEGATION_DOCUMENTS
              SET SCAN_STATUS='PENDING' WHERE 1=0`);
            for (const sql of [
              `UPDATE ${schema}.STL_COMPANY_REPRESENTATIVES SET STATUS='VERIFIED' WHERE 1=0`,
              `SELECT CONTEXT FROM ${schema}.STL_TRAINING_REMINDER_OUTBOX WHERE 1=0`,
              "CREATE TABLE STL_SCANNER_FORBIDDEN (ID NUMBER)",
            ])
              await expect(connection.execute(sql)).rejects.toMatchObject({
                code: expect.stringMatching(/^ORA-(?:00942|01031|41900)$/),
              });
          });
        } finally {
          await scanner.close();
        }
      },
    );

    it("schedules once, sends at the exact UTC+08:00 boundary with two workers and never replays", async () => {
      const entry = await fixture();
      const scheduled = await rows(entry);
      expect(scheduled).toHaveLength(1);
      const [{ id }] = scheduled;
      expect(scheduled[0]).toMatchObject({
        status: "PENDING",
        availableAt: new Date(expiry),
        attempts: 0,
        sentAt: null,
      });
      await deliver();
      expect(await mailbox(entry)).toHaveLength(0);
      expect(await notificationCount(entry)).toBe(0);
      expect((await rows(entry))[0]).toMatchObject({
        status: "PENDING",
        attempts: 0,
      });

      now = expiry;
      await deliver(sender(transport!), true);
      expect((await rows(entry))[0]).toMatchObject({
        status: "SENT",
        attempts: 1,
        sentAt: new Date(expiry),
        notifiedAt: expect.any(Date),
      });
      await expectOneMail(entry, id);
      now = expiry + 1;
      await deliver(sender(transport!), true);
      await expectOneMail(entry, id);
      expect(await notificationCount(entry)).toBe(1);
    }, 20_000);

    it("sends with unchanged Oracle SYSTIMESTAMP once a historical MYT expiry has elapsed", async () => {
      async function actualTime() {
        const [row] = await owner!.use((connection) =>
          queryRows<{ NOW: Date }>(
            connection,
            "SELECT SYSTIMESTAMP AS NOW FROM DUAL",
            {},
          ),
        );
        return row.NOW.getTime();
      }
      const observed = await actualTime();
      const currentMalaysiaDay = Math.floor(
        (observed + 8 * 3_600_000) / 86_400_000,
      );
      const pastExpiry = (currentMalaysiaDay - 1) * 86_400_000 - 8 * 3_600_000;
      const entry = await fixture(pastExpiry);
      const [{ id, availableAt }] = await rows(entry);
      expect(availableAt).toEqual(new Date(pastExpiry));
      const deliveryErrors: { code?: string; command?: string; responseCode?: number }[] = [];
      const send = sender(transport!);
      await Promise.all(workers.map((pool) =>
        createOracleTrainingReminders(pool).deliver(async (mail) => {
          try {
            await send(mail);
          } catch (error) {
            const failure = error as (typeof deliveryErrors)[number];
            deliveryErrors.push({ code: failure.code, command: failure.command, responseCode: failure.responseCode });
            throw error;
          }
        }),
      ));
      const [handled] = await rows(entry);
      expect(handled, JSON.stringify(deliveryErrors)).toMatchObject({ status: "SENT", attempts: 1, lastError: null });
      await expectOneMail(entry, id);
      expect(handled.sentAt!.getTime()).toBeGreaterThanOrEqual(observed);
      expect(handled.sentAt!.getTime()).toBeLessThanOrEqual(await actualTime());
      expect(await notificationCount(entry)).toBe(1);
    }, 20_000);

    it("cancels when the applicant loses verified recipient status", async () => {
      const entry = await fixture();
      await owner!.transaction((connection) =>
        connection.execute(
          "UPDATE STL_USERS SET EMAIL_VERIFIED=0 WHERE ID=:id",
          { id: entry.applicant },
        ),
      );
      now = expiry;
      await deliver(sender(transport!), true);
      expect((await rows(entry))[0]).toMatchObject({
        status: "CANCELLED",
        attempts: 1,
        sentAt: null,
        lastError: "SCOPE_CHANGED",
      });
      expect(await mailbox(entry)).toHaveLength(0);
      expect(await notificationCount(entry)).toBe(0);
    }, 20_000);

    it("cancels when a signed supplemental decision supersedes the SKB", async () => {
      const entry = await fixture();
      await owner!.transaction((connection) =>
        append(connection, entry, [
          ["PEMOHON", { action: "RESPOND", note: "Pindaan latihan" }],
          ["PIC_KAWASAN", { action: "CHECK_RESPONSE" }],
          ["PPSK", { action: "ALLOW_RECONSIDERATION" }],
          [
            "PIC_KAWASAN",
            { action: "REREFER", departments: ["PERANCANG_BANDAR"] },
          ],
          [
            "PERANCANG_BANDAR",
            { action: "COMMENT", general: "Pindaan latihan", details: [] },
          ],
          [
            "PIC_KAWASAN",
            { action: "SUBMIT_PAPER", summary: "Pindaan keputusan" },
          ],
          [
            "URUS_SETIA_JK",
            {
              action: "DECIDE",
              decisions: [
                {
                  unitId: entry.unitId,
                  floorId: entry.floorId,
                  outcome: "TOLAK",
                  reason: "Keputusan susulan latihan",
                },
              ],
            },
          ],
          ["PEGAWAI_PENANDATANGAN", { action: "SIGN" }],
        ]),
      );
      now = expiry;
      await deliver(sender(transport!), true);
      expect((await rows(entry))[0]).toMatchObject({
        status: "CANCELLED",
        attempts: 1,
        sentAt: null,
        lastError: "SCOPE_CHANGED",
      });
      expect(await mailbox(entry)).toHaveLength(0);
      expect(await notificationCount(entry)).toBe(0);
    }, 20_000);

    it("backoffs on a real SMTP 421 and delivers exactly once after retry", async () => {
      const entry = await fixture();
      const [{ id }] = await rows(entry);
      await deliver();
      const unavailable = await failSmtp("temporary");
      try {
        now = expiry;
        await deliver(unavailable.send, true);
      } finally {
        await unavailable.close();
      }
      expect((await rows(entry))[0]).toMatchObject({
        status: "FAILED",
        attempts: 1,
        sentAt: null,
        lastError: "SMTP_TEMPORARY",
        availableAt: new Date(expiry + 60_000),
      });
      expect(await mailbox(entry)).toHaveLength(0);
      now = expiry + 59_999;
      await deliver(sender(transport!), true);
      expect(await mailbox(entry)).toHaveLength(0);
      now++;
      await deliver(sender(transport!), true);
      await expectOneMail(entry, id);
      expect((await rows(entry))[0]).toMatchObject({
        status: "SENT",
        attempts: 2,
        lastError: null,
        notifiedAt: expect.any(Date),
      });
      expect(await notificationCount(entry)).toBe(1);
    }, 20_000);

    it("does not retry when SMTP loses the connection after DATA", async () => {
      const entry = await fixture();
      await deliver();
      const uncertain = await failSmtp("after-data");
      try {
        now = expiry;
        await deliver(uncertain.send, true);
        expect(uncertain.receivedData()).toBe(true);
      } finally {
        await uncertain.close();
      }
      expect((await rows(entry))[0]).toMatchObject({
        status: "UNCERTAIN",
        attempts: 1,
        sentAt: null,
        lastError: "SMTP_UNCERTAIN",
      });
      now = expiry + 5 * 60_000;
      await deliver(sender(transport!), true);
      expect((await rows(entry))[0]).toMatchObject({
        status: "UNCERTAIN",
        attempts: 1,
      });
      expect(await mailbox(entry)).toHaveLength(0);
      expect(await notificationCount(entry)).toBe(1);
    }, 20_000);
  },
);
