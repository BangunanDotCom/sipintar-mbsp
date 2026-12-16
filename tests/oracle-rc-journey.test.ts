// Oracle in-process HTTP journey for the RC synthetic (training) portal.
// The same route handlers as the PostgreSQL app (syntheticPortalRoutes) run on
// the Oracle synthetic store and Oracle session repository: applicant submit,
// officer review, K10 transfer out and back, registration, invoice, simulated
// settlement callback (training only), completion and decision, second-stage
// settlement, refunds, waiver with segregation of duties, recollection,
// closure and exceptional reopening with a separate reviewer.
// Synthetic @example.test accounts only; fixtures are written through the
// owner pool, every request goes through the runtime pool.
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parse } from "dotenv";
import { expect, it, vi } from "vitest";
import { emptyPremises } from "../packages/shared/src/premises";

const ownerFile = process.env.ORACLE_LAB_OWNER_ENV;
const runtimeFile = process.env.ORACLE_LAB_RUNTIME_ENV;
// Optional: the reminder worker account (K10 notice delivery through package 016).
const workerFile = process.env.ORACLE_LAB_WORKER_ENV;
const root = "/api/synthetic-portal";

it.runIf(Boolean(ownerFile && runtimeFile))(
  "serves the RC journey on Oracle through HTTP",
  { timeout: 240_000 },
  async () => {
    const { oracleConfig } = await import("../apps/api/src/oracle/config");
    const { createOraclePool } = await import("../apps/api/src/oracle/pool");
    const { queryRows } = await import("../apps/api/src/oracle/query");
    const { createOracleRepositories } = await import("../apps/api/src/oracle/provider");
    const { buildOracleLabApp } = await import("../apps/api/src/app");
    const { hash, origin } = await import("../apps/api/src/core");
    const { syntheticStore } = await import("../apps/api/src/synthetic-store/registry");

    const owner = await createOraclePool(oracleConfig(parse(await readFile(ownerFile!)), "install"));
    const runtime = await createOraclePool(oracleConfig(parse(await readFile(runtimeFile!)), "runtime"));
    const callbackKey = randomBytes(32).toString("hex");
    const env: Record<string, string> = {
      NODE_ENV: "test",
      STAYLINK_DEMO_HOST: "false",
      STAYLINK_ORACLE_LAB_SYNTHETIC: "true",
      STAYLINK_SYNTHETIC_COMPLETION: "true",
      STAYLINK_SYNTHETIC_FINANCIAL_ADJUSTMENTS: "true",
      STAYLINK_SYNTHETIC_LEDGER_BACKFILL: "false",
      STAYLINK_SYNTHETIC_BKT: "true",
      STAYLINK_SYNTHETIC_BKT_ATTACHMENTS: "false",
      STAYLINK_SYNTHETIC_RECORDS: "true",
      STAYLINK_SYNTHETIC_REOPEN: "true",
      STAYLINK_SYNTHETIC_REMINDERS: "true",
      STAYLINK_SYNTHETIC_CASE_TRANSFERS: "true",
      STAYLINK_SYNTHETIC_REGISTERED_TRANSFERS: "true",
      STAYLINK_SYNTHETIC_SECOND_UNIT_FEE_SEN: "1234",
      STAYLINK_SYNTHETIC_DISTRICT: "SPU",
      STAYLINK_SYNTHETIC_CALLBACK_KEY: callbackKey,
    };
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    const repositories = createOracleRepositories(runtime);
    const auth = repositories.auth;

    // Synthetic accounts: registered through the Oracle auth repository,
    // kind/verification/appointments set through the owner pool, and a live
    // MFA-verified session per account (no password or TOTP needed in-process).
    const actor = async (role: string, districtId: string | null = "SPU") => {
      const raw = randomUUID();
      const user = await auth.register({
        email: `${raw}@example.test`,
        name: "Akaun Sintetik Perjalanan Oracle",
        phone: "0100000000",
        identificationHash: hash(raw),
        identificationEncrypted: "fixture-encrypted",
        identificationMasked: "1234",
        passwordHash: "unused-fixture",
        consentAt: new Date(),
      });
      const officer = role !== "PEMOHON";
      await owner.transaction(async (connection) => {
        await connection.execute("UPDATE STL_USERS SET EMAIL_VERIFIED=1,KIND=:kind WHERE ID=:id", {
          id: user.id,
          kind: officer ? "OFFICER" : "APPLICANT",
        });
        if (officer)
          await connection.execute(
            `INSERT INTO STL_USER_ROLE_ASSIGNMENTS (ID,USER_ID,ROLE_ID,DISTRICT_ID,REFERENCE)
             VALUES (:id,:userId,:role,:districtId,'Perjalanan RC Oracle sintetik')`,
            { id: randomUUID(), userId: user.id, role, districtId },
          );
      });
      const csrf = randomUUID();
      await auth.createSession({
        id: hash(raw),
        userId: user.id,
        csrfHash: hash(csrf),
        expiresAt: new Date(Date.now() + 3_600_000),
        mfaVerified: true,
      });
      await auth.switchRole(hash(raw), role);
      return { userId: user.id, cookie: "staylink=" + raw, origin, "x-csrf-token": csrf };
    };
    type Actor = Awaited<ReturnType<typeof actor>>;
    const headers = ({ userId: _userId, ...rest }: Actor) => rest;

    const applicant = await actor("PEMOHON", null);
    const pic = await actor("PIC_KAWASAN", "SPU");
    const ppsk = await actor("PPSK", "SPU");
    const picSpt = await actor("PIC_KAWASAN", "SPT");
    const ppskSpt = await actor("PPSK", "SPT");
    const planning = await actor("PERANCANG_BANDAR");
    const engineering = await actor("KEJURUTERAAN");
    const council = await actor("URUS_SETIA_JK");
    const signer = await actor("PEGAWAI_PENANDATANGAN");
    const finance = await actor("KEWANGAN");
    const seniorFinance = await actor("PEGAWAI_KEWANGAN_KANAN");
    const director = await actor("PENGARAH_BANGUNAN");
    const records = await actor("REKOD");
    vi.stubEnv("STAYLINK_SYNTHETIC_PIC_ID", pic.userId);
    vi.stubEnv("STAYLINK_SYNTHETIC_SUPERVISOR_ID", ppsk.userId);
    vi.stubEnv(
      "STAYLINK_SYNTHETIC_COMPLETION_ASSIGNMENTS",
      JSON.stringify({
        PERANCANG_BANDAR: planning.userId,
        KEJURUTERAAN: engineering.userId,
        URUS_SETIA_JK: council.userId,
        PEGAWAI_PENANDATANGAN: signer.userId,
        KEWANGAN: finance.userId,
        REKOD: records.userId,
        PEGAWAI_KEWANGAN_KANAN: seniorFinance.userId,
        PENGARAH_BANGUNAN: director.userId,
      }),
    );

    const app = await buildOracleLabApp(repositories);
    try {
      expect(syntheticStore().provider).toBe("oracle");
      const send = (method: "GET" | "POST" | "PUT", url: string, who: Actor, payload?: object) =>
        app.inject({ method, url, headers: headers(who), ...(payload && { payload }) });
      const get = (url: string, who: Actor) => send("GET", url, who);
      const post = (url: string, who: Actor, payload: object) => send("POST", url, who, payload);
      const ok = async (response: Promise<{ statusCode: number; body: string; json(): any }>, status = 200) => {
        const result = await response;
        expect(result.statusCode, result.body).toBe(status);
        return result.json();
      };

      // ---------------------------------------------------- applicant submit
      const draft = (await ok(post("/api/application-drafts", applicant, {
        capacity: "INDIVIDUAL",
        notes: "Perjalanan RC Oracle sintetik",
      }), 201)).id as string;
      const draftPath = "/api/application-drafts/" + draft;
      await ok(send("PUT", draftPath + "/premises", applicant, {
        version: 1,
        action: "CONTINUE",
        premises: {
          ...emptyPremises,
          address: "Alamat latihan",
          postcode: "14000",
          lotNumber: "1",
          locality: "Latihan",
          districtId: "SPU",
          latitude: 5.4,
          longitude: 100.4,
          buildingType: "Kedai",
          currentUse: "Kedai",
          involvedFloors: 1,
          totalRooms: 2,
          accommodationUnits: 1,
          floorAreaSqm: 50,
          proposedWorkers: 4,
          certificateType: "NOT_APPLICABLE",
        },
      }));
      const floors = await ok(send("PUT", draftPath + "/floors", applicant, {
        version: 2,
        floors: [{
          floorLabel: "A", rooms: 2, beds: 4, workers: 4, areaSqm: 50,
          facilities: { toilets: 1, bathrooms: 1, sinks: 1, diningTables: 1, diningChairs: 4, fireExtinguishers: 1 },
        }],
      }));
      const floorIds = floors.floors.map(({ id }: { id: string }) => id);
      await ok(send("PUT", draftPath + "/units", applicant, { version: 3, units: [{ unitLabel: "Unit A", floorIds }] }));
      const appUrl = root + "/drafts/" + draft;
      const initial = await ok(get(appUrl, applicant));
      await ok(post(appUrl + "/evidence", applicant, { version: initial.draftVersion, verdict: "CLEAN" }));
      const ready = await ok(get(appUrl, applicant));
      const { id } = await ok(post(appUrl + "/submit", applicant, {
        version: ready.draftVersion,
        key: randomUUID(),
        accepted: true,
        declarationVersion: ready.declaration.version,
        policyFingerprint: ready.policyFingerprint,
        previousId: null,
      }));
      const review = root + "/reviews/" + id;
      const completion = root + "/completion/" + id;

      // ------------------------------------------------------ officer review
      await ok(post(review + "/precheck", pic, { version: 1, mode: "AUTO" }));
      expect((await post(review + "/precheck", ppsk, { version: 1, mode: "AUTO" })).statusCode).toBe(403);

      // ---------------------------------------- K10 transfer out and back
      const transfers = root + "/case-transfers";
      const out = {
        submissionId: id, expectedVersion: 0, sourceDistrict: "SPU", targetDistrict: "SPT",
        targetOfficerId: picSpt.userId, reason: "Serah tugas ke daerah lain untuk latihan",
      };
      expect((await post(transfers, pic, out)).statusCode).toBe(403); // PPSK proposes only
      const reportCount = async (actor: Actor) => {
        const report = await ok(get(root + "/reports/applications", actor));
        return report.rows.reduce((total: number, row: {cases:number}) => total + row.cases, 0);
      };
      const sourceCount = await reportCount(pic);
      const targetCount = await reportCount(picSpt);
      const offered = await ok(post(transfers, ppsk, out));
      expect(await reportCount(pic)).toBe(sourceCount);
      expect(await reportCount(picSpt)).toBe(targetCount);
      const accept = { version: 1, action: "ACCEPT", reason: "Terima serah tugas latihan" };
      expect((await post(`${transfers}/${offered.id}/decision`, ppskSpt, accept)).statusCode).toBe(404);
      await ok(post(`${transfers}/${offered.id}/decision`, picSpt, accept));
      expect((await get(review + "/precheck", pic)).statusCode).toBe(404);
      expect((await get(review + "/precheck", picSpt)).statusCode).toBe(200);
      expect(await reportCount(pic)).toBe(sourceCount - 1);
      expect(await reportCount(picSpt)).toBe(targetCount + 1);
      expect((await get(root + "/reports/applications?district=SPU", picSpt)).statusCode).toBe(404);
      expect((await get(root + "/reports/applications?format=csv", picSpt)).statusCode).toBe(200);
      expect((await get(root + "/reports/archive", picSpt)).statusCode).toBe(200);
      const back = await ok(post(transfers, ppskSpt, {
        ...out, expectedVersion: 1, sourceDistrict: "SPT", targetDistrict: "SPU",
        targetOfficerId: pic.userId, reason: "Pulangkan serah tugas latihan ke SPU",
      }));
      await ok(post(`${transfers}/${back.id}/decision`, pic, { ...accept, version: 2 }));
      expect((await get(review + "/precheck", picSpt)).statusCode).toBe(404);
      expect(await reportCount(pic)).toBe(sourceCount);
      expect(await reportCount(picSpt)).toBe(targetCount);
      // K10 notices are queued on Oracle (016) for the offered and accepted events.
      const notices = () =>
        owner.use((connection) =>
          queryRows<{ ID: string; RECIPIENT: string; EVENT: string; STATUS: string }>(
            connection,
            `SELECT ID, RECIPIENT_ID AS RECIPIENT, JSON_VALUE(CONTEXT,'$.event') AS EVENT, STATUS
               FROM STL_TRAINING_REMINDER_OUTBOX WHERE KIND='STAFF_CASE_TRANSFER' AND DRAFT_ID=:draft`,
            { draft },
          ),
        );
      const queued = await notices();
      expect(queued.map(({ RECIPIENT, EVENT }) => [RECIPIENT, EVENT]).sort()).toEqual(
        // OFFERED to the target PIC, ACCEPTED to the source PIC (both directions).
        [[picSpt.userId, "OFFERED"], [pic.userId, "ACCEPTED"], [pic.userId, "OFFERED"], [picSpt.userId, "ACCEPTED"]].sort(),
      );
      if (workerFile) {
        // The definer-rights worker package (016) delivers only what is still
        // current: the newest transfer's ACCEPTED notice to its source officer.
        const worker = await createOraclePool(oracleConfig(parse(await readFile(workerFile)), "runtime"));
        const sent: string[] = [];
        try {
          await owner.transaction((connection) =>
            connection.execute(
              `UPDATE STL_TRAINING_REMINDER_OUTBOX SET AVAILABLE_AT=SYSTIMESTAMP - INTERVAL '1' MINUTE
                WHERE KIND='STAFF_CASE_TRANSFER' AND DRAFT_ID=:draft`,
              { draft },
            ),
          );
          const { createOracleTrainingReminders } = await import("../apps/api/src/oracle/training-reminders");
          await createOracleTrainingReminders(worker).deliver(async (mail) => {
            if (queued.some(({ ID }) => mail.messageId === `<staylink-training-${ID}@example.test>`))
              sent.push(mail.messageId);
          });
        } finally {
          await worker.close();
        }
        const delivered = await notices();
        const current = delivered.find(({ RECIPIENT, EVENT }) => RECIPIENT === picSpt.userId && EVENT === "ACCEPTED")!;
        expect(sent).toEqual([`<staylink-training-${current.ID}@example.test>`]);
        expect(delivered.filter(({ STATUS }) => STATUS === "SENT").map(({ ID }) => ID)).toEqual([current.ID]);
        expect(delivered.filter(({ STATUS }) => STATUS === "CANCELLED")).toHaveLength(3);
      }

      // ------------------------------------------------------ decision
      await ok(post(review, pic, { action: "CONFIRM_COMPLETE", version: 1, reason: "Bukti latihan lengkap" }));
      expect((await post(review, pic, { action: "REGISTER", version: 2, reason: "Bukan peranan" })).statusCode).toBe(403);
      await ok(post(review, ppsk, { action: "REGISTER", version: 2, reason: "Pendaftaran latihan" }));

      // --------------------------------------- invoice and settlement callback
      expect((await post(review + "/billing", finance, { action: "ISSUE" })).statusCode).toBe(403);
      await ok(post(review + "/billing", ppsk, { action: "ISSUE" }));
      const { invoice } = await ok(get(review + "/billing", finance));
      const signed = (payload: string, key = callbackKey) =>
        createHmac("sha256", Buffer.from(key, "hex")).update(payload).digest("hex");
      const firstPayload = JSON.stringify({
        invoiceId: invoice.id, eventId: invoice.id, providerReference: `SYNTHETIC-${invoice.id}`,
        currency: invoice.currency, amountSen: invoice.amountSen, outcome: "SETTLED",
      });
      const firstCallback = (signature: string) =>
        app.inject({
          method: "POST", url: root + "/callbacks/payment/" + id,
          headers: { "x-staylink-synthetic-signature": signature }, payload: { payload: firstPayload },
        });
      expect((await firstCallback(signed(firstPayload, "aa".repeat(32)))).statusCode).toBe(401);
      await ok(firstCallback(signed(firstPayload)));
      expect((await get(review + "/billing", finance)).json().invoice.status).toBe("SETTLED");

      // ------------------------------------------- completion and decision
      const version = async () => (await ok(get(completion, pic))).version as number;
      const command = async (who: Actor, action: string, other: object = {}) =>
        post(completion, who, { version: await version(), command: { action, ...other } });
      await ok(command(council, "RECEIVE_BKT", { note: "Penerimaan BKT latihan." }));
      await ok(command(pic, "REFER"));
      await ok(command(planning, "ACK_REFERRAL"));
      await ok(command(engineering, "ACK_REFERRAL"));
      await ok(command(planning, "COMMENT", { general: "Semakan perancang latihan", details: [] }));
      await ok(command(engineering, "COMMENT", { general: "Semakan kejuruteraan latihan", details: [] }));
      await ok(command(pic, "SUBMIT_PAPER", { summary: "Kertas Pertimbangan latihan" }));
      const scopes = (await ok(get(completion, pic))).scopes as { unitId: string; floorId: string }[];
      const decisions = scopes.map(({ unitId, floorId }) => ({
        unitId, floorId, outcome: "SK", reason: "Keputusan mesyuarat latihan",
      }));
      expect((await command(signer, "DECIDE", { decisions })).statusCode).toBe(403);
      await ok(command(council, "DECIDE", { decisions }));
      await ok(command(signer, "SIGN"));
      const letter = await get(appUrl + "/completion/letters/1", applicant);
      expect(letter.statusCode, letter.body).toBe(200);

      // ------------------------------------------- second-stage settlement
      const second = (await ok(command(ppsk, "ISSUE_SECOND"))).invoice;
      expect(second.amountSen).toBe(1234);
      expect((await command(records, "CLOSE")).statusCode).toBe(409);
      const secondPayload = JSON.stringify({
        invoiceId: second.id, eventId: second.id, providerReference: "SYNTHETIC-" + second.id,
        currency: "MYR", amountSen: 1234, outcome: "SETTLED",
      });
      const settledSecond = await app.inject({
        method: "POST", url: root + "/callbacks/payment-second/" + id,
        headers: { "x-staylink-synthetic-signature": signed(secondPayload) },
        payload: { payload: secondPayload },
      });
      expect(settledSecond.statusCode, settledSecond.body).toBe(200);

      // --------------------------- refunds: both stages fully reversed (K14)
      const ownerAdjust = appUrl + "/financial-adjustments";
      const adjust = review + "/financial-adjustments";
      const statement = await ok(get(ownerAdjust, applicant));
      for (const stage of [1, 2]) {
        const balance = statement.balances.find((row: { stage: number }) => row.stage === stage);
        const requestId = randomUUID();
        await ok(post(ownerAdjust, applicant, {
          requestId, stage, kind: "REFUND", amountSen: balance.netSettledSen, reason: "Bayaran balik penuh latihan",
        }));
        expect((await post(adjust, ppsk, { requestId, action: "REVIEW", reason: "Bukan peranan semakan" })).statusCode).toBe(403);
        await ok(post(adjust, finance, { requestId, action: "REVIEW", reason: "Semakan jumlah latihan disahkan" }));
        expect((await post(adjust, finance, { requestId, action: "APPROVE", reason: "Kelulusan sendiri" })).statusCode).toBe(403);
        await ok(post(adjust, ppsk, { requestId, action: "APPROVE", reason: "Kelulusan latihan berasingan" }));
      }
      expect((await command(records, "CLOSE")).statusCode).toBe(409);

      // -------------------------------------- waiver with SoD (K21), stage 2
      const waivers = review + "/financial-waivers";
      const reasonText = "Pengecualian baki latihan selepas bayaran balik penuh.";
      expect((await post(waivers, finance, { action: "PROPOSE", stage: 2, reason: reasonText })).statusCode).toBe(403);
      const proposed = await ok(post(waivers, ppsk, { action: "PROPOSE", stage: 2, reason: reasonText }));
      const waiverId = proposed.waivers[0].waiverId;
      expect((await post(waivers, seniorFinance, { action: "APPROVE", waiverId, reason: reasonText })).statusCode).toBe(409);
      expect((await post(waivers, seniorFinance, { action: "REVIEW", waiverId, reason: "Cubaan semak." })).statusCode).toBe(403);
      await ok(post(waivers, finance, { action: "REVIEW", waiverId, reason: "Amaun dan bukti disemak." }));
      expect((await post(waivers, finance, { action: "APPROVE", waiverId, reason: "Cubaan lulus." })).statusCode).toBe(403);
      const queue = await ok(get(root + "/completion/authority/queue", seniorFinance));
      expect(queue.items).toContainEqual({ id, kind: "WAIVER" });
      await ok(post(waivers, seniorFinance, { action: "APPROVE", waiverId, reason: "Diluluskan oleh pegawai kewangan berkuasa." }));

      // ------------------------------------------- recollection, stage 1
      const recollections = review + "/financial-recollections";
      const stageOne = statement.balances.find((row: { stage: number }) => row.stage === 1).netSettledSen as number;
      const issue = { action: "ISSUE", recollectionId: randomUUID(), stage: 1, amountSen: stageOne, reason: "Kutipan semula penuh latihan." };
      expect((await post(recollections, finance, issue)).statusCode).toBe(403);
      await ok(post(recollections, ppsk, issue));
      expect((await command(records, "CLOSE")).statusCode).toBe(409);
      expect((await post(recollections, ppsk, { action: "SETTLE", recollectionId: issue.recollectionId })).statusCode).toBe(403);
      await ok(post(recollections, finance, { action: "SETTLE", recollectionId: issue.recollectionId }));

      // Preserve the API request budget before the multi-officer closure sequence.
      await new Promise((resolve) => setTimeout(resolve, 61_000));
      // -------------------------------------------------------- closure
      expect((await command(ppsk, "CLOSE")).statusCode).toBe(404);
      await ok(command(records, "CLOSE"));
      expect((await ok(get(appUrl + "/completion", applicant))).closed).toBe(true);

      // --------------------- exceptional reopen with a separate reviewer (K13/K22)
      const register = completion + "/records";
      const recordVersion = async () => (await ok(get(register, records))).version as number;
      for (let round = 0; round < 3; round++) {
        await ok(post(register, ppsk, { version: await recordVersion(), action: "REQUEST_REOPEN", reason: "Permohonan biasa latihan." }));
        await ok(post(register, records, { version: await recordVersion(), action: "REJECT_REOPEN", reason: "Ditolak oleh Pegawai Rekod." }));
      }
      const exceptional = {
        action: "REQUEST_EXCEPTIONAL_REOPEN",
        reason: "Bukti baharu daripada jabatan teknikal memerlukan pertimbangan semula luar biasa.",
      };
      expect((await post(register, records, { ...exceptional, version: await recordVersion() })).statusCode).toBe(403);
      await ok(post(register, ppsk, { ...exceptional, version: await recordVersion() }));
      const decision = { action: "APPROVE_EXCEPTIONAL_REOPEN", reason: "Diluluskan oleh Pengarah latihan." };
      expect((await post(register, director, { ...decision, version: await recordVersion() })).statusCode).toBe(409);
      const reviewed = { action: "REVIEW_EXCEPTIONAL_REOPEN", recommendation: "SUPPORT", reason: "Disemak oleh Pegawai Rekod: justifikasi lengkap." };
      expect((await post(register, ppsk, { ...reviewed, version: await recordVersion() })).statusCode).toBe(403);
      await ok(post(register, records, { ...reviewed, version: await recordVersion() }));
      expect((await post(register, records, { ...decision, version: await recordVersion() })).statusCode).toBe(403);
      const approved = await ok(post(register, director, { ...decision, version: await recordVersion() }));
      expect(approved).toMatchObject({ reopenStatus: "APPROVED", successorDraftId: expect.any(String) });
      expect(approved.history.slice(-3).map(({ action, role }: { action: string; role: string }) => [action, role])).toEqual([
        ["REQUEST_EXCEPTIONAL_REOPEN", "PPSK"],
        ["REVIEW_EXCEPTIONAL_REOPEN", "REKOD"],
        ["APPROVE_EXCEPTIONAL_REOPEN", "PENGARAH_BANGUNAN"],
      ]);
      expect((await ok(get(appUrl + "/completion", applicant))).closed).toBe(true);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
      await runtime.close();
      await owner.close();
    }
  },
);
