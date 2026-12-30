import { verifyOfficeDatabase } from "../apps/api/src/office-demo-database.mjs";
import { scanBktAttachment } from "../apps/api/src/bkt-scan-worker";
import type { Prisma } from "@prisma/client";
import { deliverTrainingReminders } from "../apps/api/src/training-reminders";
import { afterAll, expect, it, vi } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { reconcileSyntheticLedger } from "../apps/api/src/synthetic-financial-reconciliation";
import { reconcileInvoiceVersions } from "../apps/api/src/synthetic-invoice-versions";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { buildApp } from "../apps/api/src/app";
import { totp } from "../apps/api/src/auth";
import { db } from "../apps/api/src/core";
import { legacyFirstPayment } from "../apps/api/src/synthetic-portal-billing";
import { caseDistrict } from "../apps/api/src/synthetic-review-routing";
import { technicalReferralDeadline } from "../packages/shared/src/synthetic-completion";
import { inspectDemoHost } from "../apps/api/src/demo-host-config.mjs";
import { authorityDenialActions } from "../apps/api/src/synthetic-authority-denial";
import { verifyWp02NegativeControls } from "./helpers/wp02-negative-controls";

const kitFile = process.env.STAYLINK_COMPLETION_KIT_FILE;
const f06 = process.env.STAYLINK_WP02_F06_STAGE === "true";
const negativeControls = process.env.STAYLINK_WP02_F06_NEGATIVE === "true";
if (negativeControls && (!f06 || !kitFile)) {
  throw new Error("WP02 negative controls require F06 staging and a private Completion kit.");
}
const root = "/api/synthetic-portal";
type Credentials = {
  id: string;
  label: string;
  role: string;
  email: string;
  password: string;
  mfaSecretBase32: string | null;
};

it.runIf(Boolean(kitFile))(
  "reconciles, refers, publishes partial and supplemental letters, and closes only after second settlement",
  async () => {
    await verifyOfficeDatabase();
    const { database, origin, failures } = inspectDemoHost();
    if (
      failures.length ||
      !/^staylink_issue62_personal_completion[a-z0-9]{0,14}_test$/.test(
        database ?? "",
      ) ||
      origin !== "https://localhost:5444" ||
      process.env.STAYLINK_SYNTHETIC_SECOND_UNIT_FEE_SEN !== "1234"
    )
      throw Error("Gunakan fixture integrasi latihan terasing.");
    const kit = JSON.parse(await readFile(kitFile!, "utf8")) as {
      accounts: Credentials[];
      scenarios: { id: string; draftPath: string }[];
    };
    const checkpoints: Record<string, string> = {};
    const personaId = (label: string) => kit.accounts.find((account) => account.label === label)!.id;
    const flags = ["STAYLINK_SYNTHETIC_REOPEN","STAYLINK_SYNTHETIC_BKT","STAYLINK_SYNTHETIC_BKT_ATTACHMENTS","STAYLINK_SYNTHETIC_RECORDS","STAYLINK_SYNTHETIC_REMINDERS","STAYLINK_SYNTHETIC_LEDGER_BACKFILL","STAYLINK_SYNTHETIC_FINANCIAL_ADJUSTMENTS"] as const;
    const originalFlags = flags.map((key)=>process.env[key]);
    for (const key of flags) process.env[key]="true";
    const app = await buildApp();
    try {
      expect(kit.accounts).toHaveLength(16);
      let sequence = 0;
      const signIn = async (label: string) => {
        const account = kit.accounts.find((item) => item.label === label)!;
        const remoteAddress = "192.0.2." + ++sequence;
        const login = await app.inject({
          method: "POST",
          url: "/api/auth/login",
          payload: { email: account.email, password: account.password },
          remoteAddress,
        });
        expect(login.statusCode, label).toBe(200);
        const headers = {
          origin: origin!,
          cookie:
            "staylink=" +
            login.cookies.find((item) => item.name === "staylink")!.value,
          "x-csrf-token": login.json().csrf,
          "x-staylink-demo-client": remoteAddress,
        };
        if (account.mfaSecretBase32) {
          expect(
            (
              await app.inject({
                url: root + "/completion/queue",
                headers,
                remoteAddress,
              })
            ).statusCode,
          ).toBe(403);
          const mfa = await app.inject({
            method: "POST",
            url: "/api/auth/mfa/verify",
            headers,
            remoteAddress,
            payload: { code: totp(account.mfaSecretBase32).generate() },
          });
          expect(mfa.statusCode, label).toBe(200);
        }
        expect(
          (
            await app.inject({
              method: "POST",
              url: "/api/auth/role",
              headers,
              remoteAddress,
              payload: { roleId: account.role },
            })
          ).statusCode,
        ).toBe(200);
        return headers;
      };
      const [
        owner,
        other,
        pic,
        spt,
        ppsk,
        planning,
        engineering,
        council,
        signer,
        finance,
        recordsOfficer,
      ] = await Promise.all(
        [
          "pemohon",
          "wakil",
          "pic-spu",
          "pic-spt",
          "ppsk",
          "perancang",
          "kejuruteraan",
          "urus-setia",
          "penandatangan",
          "kewangan",
          "rekod",
        ].map(signIn),
      );
      // K21/K22 synthetic authority officers.
      const [director, seniorFinance] = await Promise.all(["pengarah", "kewangan-kanan"].map(signIn));
      const draft = kit.scenarios
        .find(({ id }) => id === "single-unit")!
        .draftPath.split("/")[3];
      const appUrl = root + "/drafts/" + draft;
      const current = await app.inject({ url: appUrl, headers: owner });
      expect(current.statusCode).toBe(200);
      const initial = current.json();
      const evidence = await app.inject({
        method: "POST",
        url: appUrl + "/evidence",
        headers: owner,
        payload: { version: initial.draftVersion, verdict: "CLEAN" },
      });
      expect(evidence.statusCode).toBe(200);
      const ready = await app
        .inject({ url: appUrl, headers: owner })
        .then((r) => r.json());
      const submitted = await app.inject({
        method: "POST",
        url: appUrl + "/submit",
        headers: owner,
        payload: {
          version: ready.draftVersion,
          key: randomUUID(),
          accepted: true,
          declarationVersion: ready.declaration.version,
          policyFingerprint: ready.policyFingerprint,
          previousId: null,
        },
      });
      expect(submitted.statusCode).toBe(200);
      const { id } = submitted.json();
      const review = root + "/reviews/" + id;
      const completion = root + "/completion/" + id;
      const post = (url: string, headers: typeof owner, payload: object) =>
        app.inject({ method: "POST", url, headers, payload });
      let phaseOffset=0;
      const command = (
        headers: typeof owner,
        version: number,
        action: string,
        other = {},
      ) =>
        post(completion, headers, { version:version+phaseOffset, command: { action, ...other } });
      expect(
        (
          await post(review, pic, {
            action: "CONFIRM_COMPLETE",
            version: 1,
            reason: "Bukti latihan lengkap",
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await post(review, ppsk, {
            action: "REGISTER",
            version: 2,
            reason: "Pendaftaran latihan",
          })
        ).statusCode,
      ).toBe(200);
      expect((await command(pic, 0, "REFER")).statusCode).toBe(409);
      expect(
        (await post(review + "/billing", ppsk, { action: "ISSUE" })).statusCode,
      ).toBe(200);
      await db.$executeRaw`CREATE FUNCTION finance_fixture_abort() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.event = 'RECEIPT' THEN RAISE EXCEPTION 'synthetic receipt failure'; END IF;
        RETURN NEW; END $$`;
      try {
        await db.$executeRaw`CREATE TRIGGER finance_fixture_abort BEFORE INSERT ON synthetic_financial_entries
          FOR EACH ROW EXECUTE FUNCTION finance_fixture_abort()`;
        try {
          // K06: PPSK issues the invoice; only Finance may collect it.
          expect((await post(review+"/billing",ppsk,{action:"SIMULATE_SETTLEMENT"})).statusCode).toBe(403);
          const failed=await post(review+"/billing",finance,{action:"SIMULATE_SETTLEMENT"});
          expect(failed.statusCode).toBe(500);
          expect(await db.syntheticFinancialEntry.count({where:{submissionId:id}})).toBe(1);
          expect(await db.auditLog.count({where:{target:id,action:"SYNTHETIC_PORTAL_INVOICE_SETTLED"}})).toBe(0);
        } finally {
          await db.$executeRaw`DROP TRIGGER finance_fixture_abort ON synthetic_financial_entries`;
        }
      } finally {
        await db.$executeRaw`DROP FUNCTION finance_fixture_abort()`;
      }
      {
        // K06 authorization matrix for Finance and Records (synthetic accounts only).
        const label = (l: string) => kit.accounts.find((a) => a.label === l)!.id;
        const financeId = label("kewangan"), recordsId = label("rekod");
        const grant = (userId: string, roleId: string) =>
          db.userRoleAssignment.findFirstOrThrow({ where: { userId, roleId, districtId: "SPU" } });
        const financeGrant = await grant(financeId, "KEWANGAN");
        const recordsGrant = await grant(recordsId, "REKOD");
        const billingRead = (headers: typeof owner) => app.inject({ url: review + "/billing", headers, remoteAddress: "192.0.2.245" });
        expect((await billingRead(finance)).json()).toMatchObject({ collector: "KEWANGAN", invoice: { status: "ISSUED" } });
        // Separation of duties.
        expect((await post(review + "/billing", finance, { action: "ISSUE" })).statusCode).toBe(403);
        expect((await post(review + "/billing", recordsOfficer, { action: "SIMULATE_SETTLEMENT" })).statusCode).toBe(403);
        expect((await command(finance, 0, "CLOSE")).statusCode).toBe(403);
        expect((await command(recordsOfficer, 0, "SETTLE_SECOND")).statusCode).toBe(403);
        expect((await command(recordsOfficer, 0, "CLOSE")).statusCode).toBe(409);
        expect((await command(ppsk, 0, "SETTLE_SECOND")).statusCode).toBe(404);
        // Cross-district appointment: the same officer appointed to SPT only has no SPU authority.
        for (const [g, check] of [
          [financeGrant, async () => (await billingRead(finance)).statusCode],
          [recordsGrant, async () => (await command(recordsOfficer, 0, "CLOSE")).statusCode],
        ] as const) {
          await db.userRoleAssignment.update({ where: { id: g.id }, data: { districtId: "SPT" } });
          try { expect(await check()).toBe(404); }
          finally { await db.userRoleAssignment.update({ where: { id: g.id }, data: { districtId: "SPU" } }); }
          // Expired appointment.
          await db.userRoleAssignment.update({ where: { id: g.id }, data: { endsAt: new Date(Date.now() - 60_000) } });
          try { expect([403, 404]).toContain(await check()); }
          finally { await db.userRoleAssignment.update({ where: { id: g.id }, data: { endsAt: g.endsAt } }); }
        }
        expect((await billingRead(finance)).statusCode).toBe(200);
        // Revoked session: a second Finance session is revoked; the original keeps working.
        const before = new Set((await db.session.findMany({ where: { userId: financeId }, select: { id: true } })).map((r) => r.id));
        // TOTP codes are single-use per 30 s step; wait for the next step.
        await new Promise((done) => setTimeout(done, 30_000 - (Date.now() % 30_000) + 250));
        const second = await signIn("kewangan");
        const added = (await db.session.findMany({ where: { userId: financeId }, select: { id: true } })).filter((r) => !before.has(r.id));
        expect(added).toHaveLength(1);
        expect((await billingRead(second)).statusCode).toBe(200);
        await db.session.update({ where: { id: added[0].id }, data: { expiresAt: new Date(Date.now() - 1000) } });
        expect((await billingRead(second)).statusCode).toBe(401);
        expect((await post(review + "/billing", second, { action: "SIMULATE_SETTLEMENT" })).statusCode).toBe(401);
        expect((await billingRead(finance)).statusCode).toBe(200);
        // Final database-time authority gate: the appointment ends during the write,
        // so the closing recheck refuses and the whole settlement rolls back.
        await db.$executeRawUnsafe(`CREATE FUNCTION team4_finance_revoke() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN IF NEW.event = 'RECEIPT' THEN
            UPDATE user_role_assignments SET "endsAt" = clock_timestamp() AT TIME ZONE 'UTC' WHERE id = '${financeGrant.id}';
          END IF; RETURN NEW; END $$`);
        try {
          await db.$executeRaw`CREATE TRIGGER team4_finance_revoke AFTER INSERT ON synthetic_financial_entries
            FOR EACH ROW EXECUTE FUNCTION team4_finance_revoke()`;
          const revoked = await post(review + "/billing", finance, { action: "SIMULATE_SETTLEMENT" });
          expect(revoked.statusCode).toBe(403);
        } finally {
          await db.$executeRaw`DROP TRIGGER IF EXISTS team4_finance_revoke ON synthetic_financial_entries`;
          await db.$executeRaw`DROP FUNCTION team4_finance_revoke()`;
        }
        expect(await db.syntheticFinancialEntry.count({ where: { submissionId: id } })).toBe(1);
        expect(await db.auditLog.count({ where: { target: id, action: "SYNTHETIC_PORTAL_INVOICE_SETTLED" } })).toBe(0);
        expect((await db.userRoleAssignment.findUniqueOrThrow({ where: { id: financeGrant.id } })).endsAt).toEqual(financeGrant.endsAt);
      }
      expect(
        (
          await post(review + "/billing", finance, {
            action: "SIMULATE_SETTLEMENT",
          })
        ).statusCode,
      ).toBe(200);
      expect((await command(spt, 0, "REFER")).statusCode).toBe(404);
      expect((await command(pic,0,"REFER")).statusCode).toBe(409);
      const intake=await app.inject({url:root+"/completion/queue",headers:council});
      expect(intake.statusCode, JSON.stringify(intake.json().message ?? intake.json().error ?? "")).toBe(200);
      expect(intake.json().cases).toContainEqual(expect.objectContaining({id,version:0,bkt:null}));

      const councilId = kit.accounts.find(({ label }) => label === "urus-setia")!.id;
      const intakeGrant = await db.userRoleAssignment.findFirstOrThrow({
        where: { userId: councilId, roleId: "URUS_SETIA_JK", districtId: "SPU" },
      });
      await db.$executeRaw`CREATE FUNCTION training_expiring_intake() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.action = 'SYNTHETIC_PORTAL_COMPLETION' AND NEW.metadata->'command'->>'action' = 'RECEIVE_BKT'
          THEN PERFORM pg_sleep(3.5); END IF;
          RETURN NEW;
        END $$`;
      try {
        await db.$executeRaw`CREATE TRIGGER training_expiring_intake BEFORE INSERT ON audit_logs
          FOR EACH ROW EXECUTE FUNCTION training_expiring_intake()`;
        await db.userRoleAssignment.update({
          where: { id: intakeGrant.id }, data: { endsAt: new Date(Date.now() + 3_000) },
        });
        const expired = await command(council, 0, "RECEIVE_BKT", { note: "Penerimaan tidak boleh dikomit." });
        expect(expired.statusCode, expired.body).toBe(403);
        expect(await db.auditLog.count({
          where: { target: id, action: "SYNTHETIC_PORTAL_COMPLETION",
            metadata: { path: ["command", "action"], equals: "RECEIVE_BKT" } },
        })).toBe(0);
      } finally {
        await db.$executeRaw`DROP TRIGGER IF EXISTS training_expiring_intake ON audit_logs`;
        await db.$executeRaw`DROP FUNCTION training_expiring_intake()`;
        await db.userRoleAssignment.update({where:{id:intakeGrant.id},data:{endsAt:intakeGrant.endsAt}});
      }

      expect((await command(council,0,"RECEIVE_BKT",{note:"Penerimaan BKT latihan."})).statusCode).toBe(200);
      const bktPath=completion+"/bkt-attachments";
      const bktBytes=Buffer.from("%PDF-1.4\nSTAYLink synthetic fixture\n%%EOF\n");
      const bktPost=(headers:typeof council,payload:object)=>app.inject({
        method:"POST",url:bktPath,headers,payload,remoteAddress:"192.0.2.200",
      });
      const bktList=(headers:typeof council)=>app.inject({url:bktPath,headers,remoteAddress:"192.0.2.200"});
      const firstBkt=await bktPost(council,{
        slot:1,expectedId:null,fileName:"Latihan.pdf",content:bktBytes.toString("base64"),
      });
      expect(firstBkt.statusCode,firstBkt.body).toBe(201);
      const bktId=firstBkt.json().id as string;
      const bktDownload=(attachment:string, headers=pic)=>app.inject({url:bktPath+"/"+attachment,headers,remoteAddress:"192.0.2.200"});
      expect((await bktDownload(bktId)).statusCode).toBe(404);
      expect((await bktDownload(bktId,spt)).statusCode).toBe(404);
      expect((await bktDownload(bktId,owner)).statusCode).toBe(404);
      expect((await bktDownload(bktId,planning)).statusCode).toBe(404);
      expect((await bktPost(pic,{slot:2,expectedId:null,fileName:"Latihan.pdf",content:bktBytes.toString("base64")})).statusCode).toBe(404);
      expect((await bktPost(council,{slot:2,expectedId:null,fileName:"Latihan.pdf",content:Buffer.from("Bukan PDF").toString("base64")})).statusCode).toBe(400);
      phaseOffset++;
      expect((await command(pic, 0, "REFER")).statusCode).toBe(200);
      const waiting = await app.inject({ url: completion, headers: pic });
      expect(waiting.json().consolidation.departments.map(({ status }: { status: string }) => status))
        .toEqual(["PENDING", "PENDING"]);
      const reminders = await db.trainingReminderOutbox.findMany({where:{draftId:draft,kind:{startsWith:"TECH_"}}});
      expect(reminders).toHaveLength(5);
      const pre = reminders.find((entry)=>entry.kind==="TECH_PRE_DUE")!;
      await db.trainingReminderOutbox.update({where:{id:pre.id},data:{availableAt:new Date(0)}});
      const deliveries:string[]=[];
      await Promise.all([deliverTrainingReminders(async (mail)=>{deliveries.push(mail.messageId);}),
        deliverTrainingReminders(async (mail)=>{deliveries.push(mail.messageId);})]);
      expect(deliveries).toHaveLength(1);
      const queue = await app.inject({
        url: root + "/completion/queue",
        headers: planning,
      });
      expect(queue.statusCode, queue.body).toBe(200);
      const { scopes } = queue
        .json()
        .cases.find((row: { id: string }) => row.id === id);
      expect(scopes).toHaveLength(2);
      expect(
        (
          await command(pic, 1, "SUBMIT_PAPER", {
            summary: "Ulasan belum lengkap",
          })
        ).statusCode,
      ).toBe(409);
      expect(
        (
          await command(planning, 0, "COMMENT", {
            general: "Semakan perancang latihan",
            details: [],
          })
        ).statusCode,
      ).toBe(409);
      const invalidScope = {
        unitId: scopes[0].unitId,
        floorId: "a78c8455-e65f-4c0b-afff-21f25d270bf1",
        comment: "Di luar skop",
      };
      expect(
        (
          await command(planning, 1, "COMMENT", {
            general: "Semakan perancang latihan",
            details: [invalidScope],
          })
        ).statusCode,
      ).toBe(409);
      expect((await command(planning,1,"ACK_REFERRAL")).statusCode).toBe(200);
      phaseOffset++;
      expect((await command(engineering,1,"ACK_REFERRAL")).statusCode).toBe(200);
      phaseOffset++;
      expect(
        (
          await command(planning, 1, "COMMENT", {
            general: "Semakan perancang latihan",
            details: [],
          })
        ).statusCode,
      ).toBe(200);
      expect((await command(pic,2,"RETURN_COMMENT",{
        department:"PERANCANG_BANDAR",reason:"Ulasan latihan dipulangkan.",
      })).statusCode).toBe(200);
      phaseOffset++;
      expect((await command(planning,2,"COMMENT",{
        general:"Semakan perancang dipinda",details:[],
      })).statusCode).toBe(200);
      phaseOffset++;
      expect(
        (
          await command(engineering, 2, "COMMENT", {
            general: "Semakan kejuruteraan latihan",
            details: [],
          })
        ).statusCode,
      ).toBe(200);
      const reportPath = root + "/reports/applications";
      const referral = await db.auditLog.findFirstOrThrow({
        where:{target:id,action:"SYNTHETIC_PORTAL_COMPLETION",metadata:{path:["command","action"],equals:"REFER"}},
      });
      const openedAt = Date.now() - 7 * 86_400_000 - 60_000;
      await db.auditLog.update({where:{id:referral.id},data:{
        createdAt:new Date(openedAt),
        metadata:{...(referral.metadata as object),timestamp:openedAt},
      }});
      expect((await command(pic,3,"RETURN_COMMENT",{
        department:"PERANCANG_BANDAR",reason:"Ulasan selepas tempoh dikembalikan.",
      })).statusCode).toBe(200);
      phaseOffset++;
      try {
        // K07: due at 23:59:59.999 Malaysia time on day seven after the referral date.
        const deadline = technicalReferralDeadline(openedAt);
        for (const [timestamp, expected] of [[deadline-1,0],[deadline,0],[deadline+1,1]]) {
          const clock = vi.spyOn(Date,"now").mockReturnValue(timestamp);
          try {
            const detail = await app.inject({url:completion,headers:pic});
            expect(detail.json().consolidation.departments.filter(
              ({status}: {status:string})=>status==="OVERDUE",
            )).toHaveLength(expected);
            const report = await app.inject({url:reportPath,headers:ppsk});
            expect(report.statusCode,report.body).toBe(200);
            expect(report.json().rows.find(({status}: {status:string})=>status==="REGISTERED").overdue).toBe(expected);
            expect((await app.inject({url:reportPath+"?format=csv",headers:ppsk})).body)
              .toContain(`SPU,REGISTERED,1,1,0,1,${expected},0`);
          } finally {
            clock.mockRestore();
          }
        }
      } finally {
        await db.auditLog.update({where:{id:referral.id},data:{
          createdAt:referral.createdAt,metadata:referral.metadata as object,
        }});
      }
      expect((await command(planning,3,"COMMENT",{
        general:"Semakan perancang muktamad latihan",details:[],
      })).statusCode).toBe(200);
      phaseOffset++;
      const pendingPaper = await app.inject({
        method:"POST",url:completion,headers:pic,remoteAddress:"192.0.2.200",
        payload:{version:3+phaseOffset,command:{action:"SUBMIT_PAPER",summary:"Lampiran masih dikuarantin"}},
      });
      expect(pendingPaper.statusCode,pendingPaper.body).toBe(409);
      expect(await db.bktPaperAttachment.count({where:{submissionId:id}})).toBe(0);
      const bktClock=Date.now();
      const cleanBkt={scan:async()=>({status:"CLEAN" as const,engine:"synthetic-test"})};
      const claims=await Promise.all([
        scanBktAttachment(db,cleanBkt,bktId),
        scanBktAttachment(db,cleanBkt,bktId),
      ]);
      expect(claims.sort()).toEqual([false,true]);
      const cleanDownload=await bktDownload(bktId);
      expect(cleanDownload.statusCode,cleanDownload.body).toBe(200);
      expect(cleanDownload.rawPayload).toEqual(bktBytes);
      expect(cleanDownload.headers["cache-control"]).toContain("no-store");
      expect((await bktDownload(bktId,planning)).statusCode).toBe(200);
      await db.bktAttachment.update({where:{id:bktId},data:{scanValidUntil:new Date(bktClock-1)}});
      expect((await bktDownload(bktId)).statusCode).toBe(404);
      expect(await scanBktAttachment(db,cleanBkt,bktId)).toBe(true);
      expect(
        (
          await command(pic, 3, "SUBMIT_PAPER", {
            summary: "Kertas Pertimbangan latihan",
          })
        ).statusCode,
      ).toBe(200);
      expect((await bktList(pic)).json().bindings)
        .toContainEqual({attachmentId:bktId,paperVersion:4+phaseOffset});
      const consolidated = await app.inject({ url: completion, headers: pic });
      expect(consolidated.json().consolidation).toMatchObject({
        submittedPaperVersion: 4 + phaseOffset,
        departments: [
          { department: "PERANCANG_BANDAR", status: "RECEIVED",
            current: { general: "Semakan perancang muktamad latihan" },
            previous: { comment: { general: "Semakan perancang dipinda" } },
            returnReason: "Ulasan selepas tempoh dikembalikan." },
          { department: "KEJURUTERAAN", status: "RECEIVED" },
        ],
      });
      expect((await app.inject({ url: appUrl + "/completion", headers: owner })).json()).not.toHaveProperty("consolidation");
      expect((await app.inject({ url: root + "/completion/queue", headers: planning })).json().cases[0]).not.toHaveProperty("consolidation");
      expect((await app.inject({ url: completion, headers: spt })).statusCode).toBe(404);
      const eventWhere = { target:id, action:"SYNTHETIC_PORTAL_COMPLETION" };
      const originalEvents = await db.auditLog.findMany({where:eventWhere,select:{id:true}});
      const keep = originalEvents.map(({id})=>id);
      const baseVersion=4+phaseOffset;
      expect(keep).toHaveLength(baseVersion);
      const timestamp = Date.now();
      const extraEvent = (version: number) => {
        const returned = (version-baseVersion) % 2 === 1;
        const subject = kit.accounts.find(({label}) => label === (returned ? "urus-setia" : "pic-spu"))!;
        return {
          ...eventWhere, actorId:subject.id, activeRole:subject.role,
          metadata: {
            version, timestamp, firstPaid:false, feeSen:1234,
            command: returned
              ? {action:"RETURN_PAPER",reason:"Pembetulan sejarah sintetik"}
              : {action:"SUBMIT_PAPER",summary:"Pindaan sejarah sintetik"},
          },
        };
      };
      try {
        await db.auditLog.createMany({data:Array.from({length:499-baseVersion},(_,i)=>extraEvent(i+baseVersion+1))});
        const read = () => app.inject({url:completion,headers:pic});
        expect((await read()).json().version).toBe(499);
        expect((await command(council,499-phaseOffset,"RETURN_PAPER",{reason:"Versi ke-500"})).statusCode).toBe(200);
        expect((await read()).json().version).toBe(500);
        expect((await command(pic,500-phaseOffset,"SUBMIT_PAPER",{summary:"Versi ke-501"})).statusCode).toBe(200);
        expect((await read()).json().version).toBe(501);
        const duplicate = await db.auditLog.create({data:extraEvent(501)});
        expect((await read()).statusCode).toBe(409);
        await db.auditLog.delete({where:{id:duplicate.id}});
        const append = async (first:number,last:number)=>{
          for(let start=first;start<=last;start+=250)
            await db.auditLog.createMany({data:Array.from({length:Math.min(250,last-start+1)},(_,offset)=>extraEvent(start+offset))});
        };
        await append(502,1000);
        expect((await read()).json().version).toBe(1000);
        await append(1001,5000);
        const last = await read();
        expect(last.statusCode,last.body.slice(0,200)).toBe(200);
        expect(last.json().version).toBe(5000);
        expect(await db.auditLog.count({where:eventWhere})).toBe(5000);
        expect((await command(pic,5000-phaseOffset,"SUBMIT_PAPER",{summary:"Luar kuota latihan"})).statusCode).toBe(409);
        const invalid = await db.auditLog.create({data:extraEvent(5001)});
        expect((await read()).statusCode).toBe(409);
        await db.auditLog.delete({where:{id:invalid.id}});
        expect(await db.auditLog.count({where:eventWhere})).toBe(5000);
      } finally {
        await db.auditLog.deleteMany({where:{...eventWhere,id:{notIn:keep}}});
      }
      expect((await command(pic,4,"RETURN_PAPER",{reason:"Pinda ringkasan latihan."})).statusCode).toBe(404);
      expect((await command(council,4,"RETURN_PAPER",{reason:"Pinda ringkasan latihan."})).statusCode).toBe(200);
      expect((await command(council,4,"RETURN_PAPER",{reason:"Revisi lapuk."})).statusCode).toBe(409);
      const replacements=await Promise.all([1,2].map(()=>bktPost(council,{
        slot:1,expectedId:bktId,fileName:"Versi-ganti.pdf",content:bktBytes.toString("base64"),
      })));
      expect(replacements.map((item)=>item.statusCode).sort()).toEqual([201,409]);
      const replacementId=replacements.find((item)=>item.statusCode===201)!.json().id as string;
      expect((await bktDownload(bktId)).statusCode).toBe(404);
      expect(await scanBktAttachment(db,cleanBkt,replacementId)).toBe(true);
      expect((await command(pic,5,"SUBMIT_PAPER",{summary:"Kertas Pertimbangan dipinda"})).statusCode).toBe(200);
      expect((await bktList(pic)).json().bindings)
        .toEqual(expect.arrayContaining([
          {attachmentId:bktId,paperVersion:4+phaseOffset},
          {attachmentId:replacementId,paperVersion:6+phaseOffset},
        ]));
      const papers = (await app.inject({url:completion,headers:pic})).json();
      expect(papers.technicalHistory.filter((event:{department:string}) => event.department==="PERANCANG_BANDAR")
        .map((event:{action:string})=>event.action)).toEqual(["SUBMITTED","RETURNED","SUBMITTED","RETURNED","SUBMITTED"]);
      expect(papers.papers[0].summary).toBe("Kertas Pertimbangan dipinda");
      expect(papers.returnedPapers[0]).toMatchObject({
        reason:"Pinda ringkasan latihan.",
        paper:{summary:"Kertas Pertimbangan latihan",submittedVersion:4+phaseOffset},
      });
      const exerciseSkb = process.env.STAYLINK_SKB_MAIL_FIXTURE === "true";
      const skbDate = new Date(Date.now() + 24 * 3_600_000).toISOString().slice(0,10);
      // K03: the committee sets the Tangguh period.
      const tangguhUntil = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0,10);
      const outcomes = scopes.map(
        (
          { unitId, floorId }: { unitId: string; floorId: string },
          i: number,
        ) => ({
          unitId,
          floorId,
          outcome: i ? "TANGGUH" : exerciseSkb ? "SKB" : "SK",
          ...(!i && exerciseSkb ? { conditionUntil: skbDate } : {}),
          ...(i ? { followUpBy: tangguhUntil } : {}),
          reason: "Keputusan mesyuarat latihan",
        }),
      );
      expect(
        (await command(signer, 6, "DECIDE", { decisions: outcomes }))
          .statusCode,
      ).toBe(403);
      expect(
        (await command(council, 6, "DECIDE", { decisions: outcomes }))
          .statusCode,
      ).toBe(200);
      // K04 (F-01): the signatory returns the unsigned decision, JK corrects it and a
      // substantive correction needs a recorded committee re-endorsement before signing.
      expect((await command(council, 7, "RETURN_DECISION", { reason: "Bukan peranan" })).statusCode).toBe(403);
      expect((await command(signer, 7, "RETURN_DECISION", { reason: "Semak tempoh Tangguh unit kedua." })).statusCode).toBe(200);
      expect((await command(signer, 8, "SIGN")).statusCode).toBe(409);
      const correctedUntil = new Date(Date.now() + 21 * 86_400_000).toISOString().slice(0,10);
      const amendedOutcomes = outcomes.map((item: { followUpBy?: string }) =>
        item.followUpBy ? { ...item, followUpBy: correctedUntil } : item);
      expect((await command(signer, 8, "AMEND_DECISION", { reason: "Bukan peranan", decisions: amendedOutcomes })).statusCode).toBe(403);
      const amendedDetail = await command(council, 8, "AMEND_DECISION", {
        reason: "Tempoh Tangguh dibetulkan mengikut minit.", decisions: amendedOutcomes,
      });
      expect(amendedDetail.statusCode, amendedDetail.body).toBe(200);
      expect(amendedDetail.json()).toMatchObject({
        decisionReturn: null,
        endorsement: { required: true, minute: null },
        decisionAmendments: [{ substantive: true, returnReason: "Semak tempoh Tangguh unit kedua." }],
      });
      expect((await command(signer, 9, "SIGN")).statusCode).toBe(409);
      expect((await command(council, 9, "ENDORSE_DECISION", { minute: "Minit JK latihan 2/2026 perkara 4." })).statusCode).toBe(200);
      phaseOffset += 3;
      expect(await db.notification.count({
        where: { message: { contains: "dikembalikan oleh Pegawai Penandatangan" } },
      })).toBeGreaterThan(0);
      expect((await command(signer, 7, "SIGN")).statusCode).toBe(200);
      if (exerciseSkb) {
        const outbox = await db.trainingReminderOutbox.findFirstOrThrow({
          where:{draftId:draft,kind:"CASE_SKB_EXPIRY"},
        });
        const midnightMyt = Date.parse(skbDate+"T16:00:00.000Z");
        expect(outbox.availableAt.getTime()).toBe(midnightMyt);
        const { default: nodemailer } = await import("nodemailer");
        const transport = nodemailer.createTransport({
          host:"127.0.0.1",port:1025,secure:false,ignoreTLS:true,
        });
        const messageId = `<staylink-training-${outbox.id}@example.test>`;
        const sent: string[] = [];
        const send: Parameters<typeof deliverTrainingReminders>[0] = async (mail) => {
          if (mail.messageId !== messageId) return;
          await transport.sendMail({from:"STAYLink LATIHAN <noreply@example.test>",...mail});
          sent.push(mail.messageId);
        };
        vi.useFakeTimers({toFake:["Date"]});
        try {
          vi.setSystemTime(midnightMyt-1);
          await deliverTrainingReminders(send);
          expect(await db.trainingReminderOutbox.findUnique({where:{id:outbox.id}}))
            .toMatchObject({status:"PENDING",attempts:0});
          vi.setSystemTime(midnightMyt);
          await Promise.all([deliverTrainingReminders(send),deliverTrainingReminders(send)]);
          vi.setSystemTime(midnightMyt+1);
          await deliverTrainingReminders(send);
          expect(sent).toEqual([messageId]);
          const messages = await fetch("http://127.0.0.1:8025/api/v1/messages");
          expect(messages.status).toBe(200);
          expect((await messages.json() as { messages: { MessageID?:string }[] }).messages
            .filter(({MessageID})=>MessageID?.includes(outbox.id))).toHaveLength(1);
          expect(await db.trainingReminderOutbox.findUnique({where:{id:outbox.id}}))
            .toMatchObject({status:"SENT",attempts:1});
        } finally {
          vi.useRealTimers();
          transport.close();
        }
      }
      const first = await app.inject({
        url: appUrl + "/completion/letters/1",
        headers: owner,
      });
      expect(first.statusCode).toBe(200);
      expect(first.headers["cache-control"]).toContain("no-store");
      expect(first.body).toMatch(/LATIHAN[\s\S]+TANGGUH/);
      const pdfUrl = appUrl + "/completion/letters/1?format=pdf";
      const firstPdf = await app.inject({url:pdfUrl, headers:owner});
      expect(firstPdf.statusCode).toBe(200);
      expect(firstPdf.headers["content-type"]).toContain("application/pdf");
      expect(firstPdf.headers["x-staylink-letter-template"]).toBe("SYNTHETIC-DECISION-LETTER-v2");
      expect(firstPdf.headers["content-digest"]).toBe(
        `sha-256=:${createHash("sha256").update(firstPdf.rawPayload).digest("base64")}:`,
      );
      expect(firstPdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
      expect((await app.inject({url:pdfUrl, headers:other})).statusCode).toBe(404);

      expect(
        (
          await app.inject({
            url: appUrl + "/completion/letters/1",
            headers: other,
          })
        ).statusCode,
      ).toBe(404);
      expect((await command(ppsk, 8, "CLOSE")).statusCode).toBe(404);
      expect((await command(recordsOfficer, 8, "CLOSE")).statusCode).toBe(409);
      expect(
        (
          await post(appUrl + "/completion", owner, {
            version: 8 + phaseOffset,
            command: {
              action: "RESPOND",
              note: "Bukti pindaan latihan tersedia",
            },
          })
        ).statusCode,
      ).toBe(200);
      expect((await command(pic, 9, "CHECK_RESPONSE")).statusCode).toBe(200);
      expect((await command(ppsk, 10, "ALLOW_RECONSIDERATION")).statusCode).toBe(
        200,
      );
      expect(
        (await command(pic, 11, "REREFER", { departments: ["KEJURUTERAAN"] }))
          .statusCode,
      ).toBe(200);
      expect(
        (
          await command(planning, 12, "COMMENT", {
            general: "Tidak dirujuk semula",
            details: [],
          })
        ).statusCode,
      ).toBe(409);
      expect((await command(engineering,12,"ACK_REFERRAL")).statusCode).toBe(200);
      phaseOffset++;
      expect(
        (
          await command(engineering, 12, "COMMENT", {
            general: "Semakan susulan selesai",
            details: [],
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await command(pic, 13, "SUBMIT_PAPER", {
            summary: "Kertas susulan latihan",
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await command(council, 14, "DECIDE", {
            decisions: (exerciseSkb ? outcomes : [outcomes[1]])
              .map(({unitId,floorId,reason}: {unitId:string;floorId:string;reason:string})=>({unitId,floorId,reason,outcome:"SK"})),
          })
        ).statusCode,
      ).toBe(200);
      expect((await command(signer, 15, "SIGN")).statusCode).toBe(200);
      expect((await app.inject({url:pdfUrl,headers:owner})).rawPayload).toEqual(firstPdf.rawPayload);
      expect(
        (
          await app.inject({
            url: appUrl + "/completion/letters/1",
            headers: owner,
          })
        ).body,
      ).toBe(first.body);
      expect(
        (
          await app.inject({
            url: appUrl + "/completion/letters/2",
            headers: owner,
          })
        ).body,
      ).toContain("Surat susulan");
      const invoice = await command(ppsk, 16, "ISSUE_SECOND").then(
        (r) => r.json().invoice,
      );
      expect(invoice.amountSen).toBe(1234);
      expect((await command(recordsOfficer, 17, "CLOSE")).statusCode).toBe(409);
      const callback = (
        amountSen: number,
        key = process.env.STAYLINK_SYNTHETIC_CALLBACK_KEY!,
      ) => {
        const payload = JSON.stringify({
          invoiceId: invoice.id,
          eventId: invoice.id,
          providerReference: "SYNTHETIC-" + invoice.id,
          currency: "MYR",
          amountSen,
          outcome: "SETTLED",
        });
        return app.inject({
          method: "POST",
          url: root + "/callbacks/payment-second/" + id,
          headers: {
            "x-staylink-synthetic-signature": createHmac(
              "sha256",
              Buffer.from(key, "hex"),
            )
              .update(payload)
              .digest("hex"),
          },
          payload: { payload },
        });
      };
      expect((await callback(1234, "aa".repeat(32))).statusCode).toBe(401);
      expect((await callback(1235)).statusCode).toBe(409);
      const callbacks = await Promise.all([callback(1234), callback(1234)]);
      expect(callbacks.map((r) => r.json().result).sort()).toEqual([
        "REPLAY",
        "SETTLED",
      ]);
      expect((await command(ppsk, 18, "CLOSE")).statusCode).toBe(404);
      {
        // F-10 / K06: an unresolved adjustment blocks closure; a resolved one
        // (rejected, or an approved reversal) does not block it permanently.
        const preAddress = "192.0.2.244";
        const prePost = (url: string, headers: typeof owner, payload: object) =>
          app.inject({ method: "POST", url, headers, payload, remoteAddress: preAddress });
        const preAdjust = root + "/reviews/" + id + "/financial-adjustments";
        const preOwner = appUrl + "/financial-adjustments";
        const pending = { requestId: randomUUID(), stage: 2, kind: "ADJUSTMENT", amountSen: 100,
          reason: "Pelarasan sebelum penutupan latihan" };
        expect((await prePost(preOwner, owner, pending)).statusCode).toBe(200);
        expect((await command(recordsOfficer, 18, "CLOSE")).statusCode).toBe(409);
        const review = { requestId: pending.requestId, action: "REVIEW", reason: "Semakan Kewangan latihan" };
        expect((await prePost(preAdjust, finance, review)).statusCode).toBe(200);
        expect((await command(recordsOfficer, 18, "CLOSE")).statusCode).toBe(409);
        // Separation of duties: Records cannot resolve, Finance cannot approve its own review.
        expect((await prePost(preAdjust, recordsOfficer, {...review, action: "REJECT"})).statusCode).toBe(403);
        expect((await prePost(preAdjust, finance, {...review, action: "APPROVE"})).statusCode).toBe(403);
        expect((await prePost(preAdjust, ppsk, {...review, action: "REJECT", reason: "Tiada asas pelarasan"})).statusCode).toBe(200);
        const refund = { requestId: randomUUID(), stage: 2, kind: "REFUND", amountSen: 100,
          reason: "Bayaran balik sebahagian latihan" };
        expect((await prePost(preOwner, owner, refund)).statusCode).toBe(200);
        expect((await command(recordsOfficer, 18, "CLOSE")).statusCode).toBe(409);
        expect((await prePost(preAdjust, finance, {...review, requestId: refund.requestId})).statusCode).toBe(200);
        const approved = await prePost(preAdjust, ppsk, {...review, requestId: refund.requestId, action: "APPROVE", reason: "Lulus bayaran balik latihan"});
        expect(approved.statusCode).toBe(200);
        expect(approved.json().balances.find((row: {stage:number}) => row.stage === 2))
          .toMatchObject({ reversedSen: 100, reservedSen: 0, netSettledSen: 1134 });
        expect(await db.syntheticFinancialAdjustment.count({ where: { submissionId: id } })).toBe(6);
      }
      {
        // Final database-time gate for Records: the appointment ends during CLOSE,
        // the closing recheck refuses and the closure rolls back.
        const recordsGrant = await db.userRoleAssignment.findFirstOrThrow({ where: {
          userId: kit.accounts.find((a) => a.label === "rekod")!.id, roleId: "REKOD", districtId: "SPU" } });
        await db.$executeRawUnsafe(`CREATE FUNCTION team4_records_revoke() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN IF NEW.action = 'SYNTHETIC_PORTAL_COMPLETION' AND NEW.metadata->'command'->>'action' = 'CLOSE' THEN
            UPDATE user_role_assignments SET "endsAt" = clock_timestamp() AT TIME ZONE 'UTC' WHERE id = '${recordsGrant.id}';
          END IF; RETURN NEW; END $$`);
        try {
          await db.$executeRaw`CREATE TRIGGER team4_records_revoke AFTER INSERT ON audit_logs
            FOR EACH ROW EXECUTE FUNCTION team4_records_revoke()`;
          expect((await command(recordsOfficer, 18, "CLOSE")).statusCode).toBe(403);
        } finally {
          await db.$executeRaw`DROP TRIGGER IF EXISTS team4_records_revoke ON audit_logs`;
          await db.$executeRaw`DROP FUNCTION team4_records_revoke()`;
        }
        expect(await db.auditLog.count({ where: { target: id, action: "SYNTHETIC_PORTAL_COMPLETION",
          metadata: { path: ["command", "action"], equals: "CLOSE" } } })).toBe(0);
        expect((await app.inject({ url: appUrl + "/completion", headers: owner })).json().closed).toBe(false);
      }
      expect((await command(recordsOfficer, 18, "CLOSE")).statusCode).toBe(200);
      expect(
        (
          await app.inject({ url: appUrl + "/completion", headers: owner })
        ).json().closed,
      ).toBe(true);
      await db.trainingReminderOutbox.updateMany({where:{draftId:draft,status:"PENDING",kind:{startsWith:"TECH_"}},data:{availableAt:new Date(0)}});
      const caseMail: string[] = [];
      await deliverTrainingReminders(async (mail)=>{ caseMail.push(mail.subject); });
      expect(caseMail.sort()).toEqual([
        "Keputusan dan surat latihan tersedia",
        ...(!exerciseSkb ? ["Keputusan dan surat latihan tersedia"] : []),
        "Permohonan latihan ditutup",
      ]);
      const outbox = await db.trainingReminderOutbox.findMany({
        where:{ draftId:draft, kind:{startsWith:"CASE_"} },
        select:{ kind:true, status:true, notifiedAt:true },
      });
      expect(outbox.filter(({status})=>status==="SENT").map(({kind})=>kind).sort())
        .toEqual(["CASE_CLOSED","CASE_LETTER","CASE_LETTER",...(exerciseSkb ? ["CASE_SKB_EXPIRY"] : [])]);
      await db.trainingReminderOutbox.updateMany({
        where:{draftId:draft,status:"PENDING",kind:{startsWith:"CASE_"}},
        data:{availableAt:new Date(0)},
      });
      await deliverTrainingReminders(async ()=>{ throw Error("Reminder is stale after closure or settlement."); });
      expect(await db.trainingReminderOutbox.count({
        where:{draftId:draft,status:"CANCELLED",kind:{in:["CASE_FIRST_PAYMENT","CASE_SECOND_PAYMENT","CASE_SKB_EXPIRY"]}},
      })).toBe(2);
      expect(await db.trainingReminderOutbox.count({where:{draftId:draft,status:"CANCELLED",kind:{startsWith:"TECH_"}}})).toBe(7);

      const ledgerPath=completion+"/financial-ledger";
      const financial=await app.inject({url:ledgerPath,headers:ppsk});
      expect(financial.statusCode).toBe(200);
      expect(financial.json().entries.map(({stage,event,amountSen}:{stage:number;event:string;amountSen:number})=>
        [stage,event,amountSen].join(":")).sort()).toEqual([
          "1:INVOICE:5000","1:RECEIPT:5000","2:INVOICE:1234","2:RECEIPT:1234",
      ]);
      expect((await app.inject({url:ledgerPath,headers:pic})).statusCode).toBe(404);
      expect((await app.inject({url:ledgerPath+"?format=csv",headers:ppsk})).body).toContain("2,RECEIPT,1234,");
      await expect(db.syntheticFinancialEntry.updateMany({where:{submissionId:id},data:{amountSen:9}})).rejects.toThrow();
      await expect(db.syntheticFinancialEntry.deleteMany({where:{submissionId:id}})).rejects.toThrow();

      {
        const financeRemoteAddress = "192.0.2.243";
        const financePost = (url: string, headers: typeof owner, payload: object) =>
          app.inject({ method: "POST", url, headers, payload, remoteAddress: financeRemoteAddress });
        const financeRead = (url: string, headers: typeof owner) =>
          app.inject({ url, headers, remoteAddress: financeRemoteAddress });
        const adjust = root + "/reviews/" + id + "/financial-adjustments";
        const ownerAdjust = appUrl + "/financial-adjustments";
        const refund = {
          requestId: randomUUID(), stage: 1, kind: "REFUND", amountSen: 4000,
          reason: "Permintaan bayaran balik latihan",
        };
        expect((await financePost(ownerAdjust, other, refund)).statusCode).toBe(404);
        expect((await financePost(ownerAdjust, owner, {...refund, amountSen:5001})).statusCode).toBe(409);
        expect((await financePost(ownerAdjust, owner, {...refund, amountSen:1.5})).statusCode).toBe(400);
        const created = await Promise.all([
          financePost(ownerAdjust, owner, refund),
          financePost(ownerAdjust, owner, {...refund,requestId:randomUUID()}),
        ]);
        expect(created.map((r)=>r.statusCode).sort()).toEqual([200,409]);
        const accepted = created.find((response)=>response.statusCode === 200)!.json();
        const requestId = (accepted.requests as {requestId:string;status:string;amountSen:number}[])
          .find((row) => row.status === "REQUESTED" && row.amountSen === 4000)!.requestId;
        expect(accepted.balances[0]).toMatchObject({reservedSen:4000,availableSen:1000,netSettledSen:5000});
        expect((await financePost(ownerAdjust, owner, {...refund,requestId})).json()).toEqual(accepted);
        expect((await financePost(ownerAdjust, owner, {...refund,requestId,amountSen:1})).statusCode).toBe(409);
        expect((await financeRead(adjust,spt)).statusCode).toBe(404);
        const adjustmentReview = {requestId, action:"REVIEW", reason:"Semakan jumlah latihan disahkan"};
        const approval = {requestId, action:"APPROVE", reason:"Kelulusan latihan berasingan"};
        expect((await financePost(adjust, ppsk, approval)).statusCode).toBe(409);
        expect((await financePost(adjust, owner, adjustmentReview)).statusCode).toBe(403);
        expect((await financePost(adjust, pic, adjustmentReview)).statusCode).toBe(403);
        expect((await financePost(adjust, ppsk, adjustmentReview)).statusCode).toBe(403);
        expect((await financePost(adjust, finance, adjustmentReview)).statusCode).toBe(200);
        expect((await financePost(adjust, finance, approval)).statusCode).toBe(403);
        expect((await financePost(adjust, pic, approval)).statusCode).toBe(403);

        await db.$executeRaw`CREATE FUNCTION training_fixture_finance_abort() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF NEW.action = 'SYNTHETIC_FINANCIAL_ADJUSTMENT' AND NEW.metadata->>'event' = 'REVERSAL'
            THEN RAISE EXCEPTION 'fixture rollback'; END IF;
            RETURN NEW;
          END $$`;
        try {
          await db.$executeRaw`CREATE TRIGGER training_fixture_finance_abort BEFORE INSERT ON audit_logs
            FOR EACH ROW EXECUTE FUNCTION training_fixture_finance_abort()`;
          expect((await financePost(adjust, ppsk, approval)).statusCode).toBe(500);
          expect(await db.syntheticFinancialAdjustment.count({where:{requestId}})).toBe(2);
        } finally {
          await db.$executeRaw`DROP TRIGGER IF EXISTS training_fixture_finance_abort ON audit_logs`;
          await db.$executeRaw`DROP FUNCTION training_fixture_finance_abort()`;
        }
        const approvals = await Promise.all([financePost(adjust, ppsk, approval), financePost(adjust, ppsk, approval)]);
        expect(approvals.map((r)=>r.statusCode)).toEqual([200,200]);
        expect(approvals[0].json().balances[0]).toMatchObject({netSettledSen:1000,reversedSen:4000,reservedSen:0});
        // K08: a post-closure refund does not reopen the case.
        const afterRefund = (await app.inject({ url: appUrl + "/completion", headers: owner })).json();
        expect(afterRefund.closed).toBe(true);
        expect(await db.auditLog.count({where:{target:id,action:{in:["SYNTHETIC_ARCHIVE_CONTROL","SYNTHETIC_REOPEN_SUCCESSOR_CREATED"]}}})).toBe(0);
        expect(await db.syntheticFinancialAdjustment.count({where:{requestId}})).toBe(3);
        await expect(db.syntheticFinancialAdjustment.deleteMany({where:{requestId}})).rejects.toThrow();
        expect(await db.syntheticFinancialEntry.count({where:{submissionId:id}})).toBe(4);
        expect((await financePost(ownerAdjust, owner, {...refund,requestId:randomUUID(),amountSen:1001})).statusCode).toBe(409);
        const disputes = { ...refund, requestId: randomUUID(), kind: "DISPUTE", amountSen: 1000 };
        expect((await financePost(ownerAdjust, owner, disputes)).statusCode).toBe(200);
        expect((await financePost(adjust, finance, {...adjustmentReview, requestId: disputes.requestId})).statusCode).toBe(200);
        const rejected = await financePost(adjust, ppsk, {...approval,requestId:disputes.requestId,action:"REJECT"});
        expect(rejected.json().balances[0]).toMatchObject({availableSen:1000,reversedSen:4000,reservedSen:0});
        expect((await financePost(ownerAdjust, owner, {...disputes,requestId:randomUUID(),kind:"ADJUSTMENT"})).statusCode).toBe(200);
        expect((await financeRead(adjust+"?format=csv",pic)).statusCode).toBe(403);
        const adjustmentCsv = await financeRead(adjust+"?format=csv",ppsk);
        expect(adjustmentCsv.headers["cache-control"]).toContain("no-store");
        expect(adjustmentCsv.body).toContain("5000,4000,1000,1000,0");
      }

      const reconciliation = ledgerPath + "/reconciliation";
      const report = await app.inject({ url: reconciliation, headers: ppsk });
      expect(report.statusCode, report.body).toBe(200);
      expect(report.headers["cache-control"]).toContain("no-store");
      expect(report.json()).toEqual({
        source: { invoicedSen: 6234, settledSen: 6234, outstandingSen: 0 },
        ledger: { invoicedSen: 6234, settledSen: 6234, outstandingSen: 0 },
        missing: [], conflicts: [], added: 0,
        versions: { missing: [], voidsMissing: [], conflicts: [], added: 0, voided: 0 },
      });
      expect((await app.inject({ url: reconciliation, headers: pic })).statusCode).toBe(404);
      expect((await app.inject({ url: reconciliation, headers: spt })).statusCode).toBe(404);
      const invalidHeaders = { ...ppsk, "x-csrf-token": "invalid" };
      expect((await post(reconciliation, invalidHeaders, { confirm: true })).statusCode).toBe(403);
      expect((await post(reconciliation, ppsk, { confirm: true })).json()).toMatchObject({ added: 0 });

      // Replay the exact historical event shapes on a synthetic fixture inside a transaction.
      // Rolling back must remove fixture rows and appended entries together.
      const legacyId = randomUUID();
      const legacyInvoice = randomUUID();
      const legacySecondInvoice = randomUUID();
      const invoiceEvents = await db.auditLog.findMany({
        where: { target: id, action: { in: [
          "SYNTHETIC_PORTAL_INVOICE_ISSUED", "SYNTHETIC_PORTAL_INVOICE_SETTLED",
          "SYNTHETIC_PORTAL_COMPLETION",
        ] } },
        select: { actorId: true, activeRole: true, action: true, metadata: true, createdAt: true },
      });
      const original = await db.syntheticSubmission.findUniqueOrThrow({ where: { id } });
      const rollback = Error("Rollback fixture ledger");
      await expect(db.$transaction(async (tx) => {
        await tx.syntheticSubmission.create({ data: {
          ...original, id: legacyId, key: legacyId, draftVersion: original.draftVersion + 100,
          previousId: null, snapshot: original.snapshot!,
        } });
        const oldRef = financial.json().entries.find((entry: { stage: number }) => entry.stage === 1).invoiceId;
        const appendHistory = async (reference: string) => {
          await tx.auditLog.createMany({ data: invoiceEvents.map((item) => {
            const stored = item.metadata as Record<string, string | number>;
            const metadata = item.action === "SYNTHETIC_PORTAL_INVOICE_ISSUED"
              ? { ...stored, id: reference, submissionId: legacyId }
              : item.action === "SYNTHETIC_PORTAL_INVOICE_SETTLED"
                ? { ...stored, invoiceId: reference, eventId: reference, providerReference: "SYNTHETIC-" + reference }
                : stored.invoiceId
                  ? { ...stored, invoiceId: legacySecondInvoice }
                  : stored;
            return { ...item, target: legacyId, metadata };
          }) });
        };
        const run = (apply: boolean) => reconcileSyntheticLedger(
          tx, legacyId, draft, [...new Set<string>(scopes.map((scope: { unitId: string }) => scope.unitId))], scopes, apply,
        );
        await appendHistory(oldRef);
        expect((await run(false)).conflicts).toEqual([
          { stage: 1, event: "INVOICE", reason: "REFERENCE_CONFLICT" },
          { stage: 1, event: "RECEIPT", reason: "REFERENCE_CONFLICT" },
        ]);
        await expect(run(true)).rejects.toThrow("Padanan bercanggah");
        expect(await tx.syntheticFinancialEntry.count({ where: { submissionId: legacyId } })).toBe(0);
        await tx.auditLog.deleteMany({ where: { target: legacyId } });
        await appendHistory(legacyInvoice);
        expect(await run(false)).toMatchObject({
          source: { settledSen: 6234 }, ledger: { settledSen: 0 },
          missing: [
            { stage: 1, event: "INVOICE" }, { stage: 1, event: "RECEIPT" },
            { stage: 2, event: "INVOICE" }, { stage: 2, event: "RECEIPT" },
          ],
          conflicts: [], added: 0,
        });
        expect(await run(true)).toMatchObject({ added: 4, ledger: { settledSen: 6234 } });
        expect(await run(true)).toMatchObject({ added: 0, missing: [] });
        throw rollback;
      })).rejects.toBe(rollback);
      expect(await db.syntheticFinancialEntry.count({ where: { submissionId: legacyId } })).toBe(0);
      expect(await db.auditLog.count({ where: { target: legacyId } })).toBe(0);

      const recordsPost = (url: string, headers: typeof owner, payload: object) =>
        app.inject({ method: "POST", remoteAddress: "192.0.2.85", url, headers, payload });
      const retentionPath = root + "/reports/archive?review=retention";
      const oldRetention = process.env.STAYLINK_SYNTHETIC_RETENTION_DAYS;
      expect((await app.inject({remoteAddress:"192.0.2.85",url:retentionPath,headers:ppsk})).statusCode).toBe(404);
      const closure = await db.auditLog.findFirstOrThrow({
        where:{target:id,action:"SYNTHETIC_PORTAL_COMPLETION",metadata:{path:["command","action"],equals:"CLOSE"}},
      });
      const archivedAt = new Date(Date.now() - 2 * 86_400_000);
      await db.auditLog.update({where:{id:closure.id},data:{createdAt:archivedAt}});
      process.env.STAYLINK_SYNTHETIC_RETENTION_DAYS = "1";
      try {
        const candidate = await app.inject({remoteAddress:"192.0.2.85",url:retentionPath,headers:ppsk});
        expect(candidate.statusCode,candidate.body).toBe(200);
        expect(candidate.json()).toMatchObject({retentionDays:1,items:[{
          id,eligibleAt:new Date(archivedAt.getTime()+86_400_000).toISOString(),
        }]});
        expect((await app.inject({remoteAddress:"192.0.2.85",url:retentionPath,headers:pic})).statusCode).toBe(404);
        expect((await app.inject({remoteAddress:"192.0.2.85",url:retentionPath,headers:spt})).statusCode).toBe(404);
        expect(await db.auditLog.count({where:{target:"SPU",action:"SYNTHETIC_RETENTION_REVIEW_ACCESSED"}})).toBe(1);
        // K12: Records owns legal holds; PPSK may no longer place them.
        expect((await recordsPost(completion+"/records",ppsk,{version:0,action:"PLACE_HOLD",reason:"Semak fail untuk retensi"})).statusCode).toBe(403);
        const held = await recordsPost(completion+"/records",recordsOfficer,{version:0,action:"PLACE_HOLD",reason:"Semak fail untuk retensi"});
        expect(held.statusCode,held.body).toBe(200);
        expect((await app.inject({remoteAddress:"192.0.2.85",url:retentionPath,headers:ppsk})).json().items).toEqual([]);
        const released = await recordsPost(completion+"/records",recordsOfficer,{version:1,action:"RELEASE_HOLD",reason:"Selesai semakan fail"});
        expect(released.statusCode,released.body).toBe(200);
        expect((await app.inject({remoteAddress:"192.0.2.85",url:retentionPath,headers:ppsk})).json().items).toHaveLength(1);
      } finally {
        if (oldRetention === undefined) delete process.env.STAYLINK_SYNTHETIC_RETENTION_DAYS;
        else process.env.STAYLINK_SYNTHETIC_RETENTION_DAYS = oldRetention;
        await db.auditLog.update({where:{id:closure.id},data:{createdAt:closure.createdAt}});
      }

      const records=completion+"/records";
      expect((await recordsPost(records, spt, {version:0,action:"PLACE_HOLD",reason:"Semak fail latihan"})).statusCode).toBe(404);
      const hold=await recordsPost(records,recordsOfficer,{version:2,action:"PLACE_HOLD",reason:"Semak fail latihan"});
      expect(hold.json()).toMatchObject({legalHold:true,disposalEnabled:false});
      expect((await recordsPost(records,ppsk,{version:0,action:"REQUEST_REOPEN",reason:"Permintaan lapuk"})).statusCode).toBe(409);
      const reopen=await recordsPost(records,ppsk,{version:3,action:"REQUEST_REOPEN",reason:"Rujukan permohonan latihan"});
      expect(reopen.json()).toMatchObject({legalHold:true,reopenRequested:true,reopenEnabled:true,reopenStatus:"PENDING"});
      const reopenApproval = { version: 4, action: "APPROVE_REOPEN", reason: "Persetujuan pegawai rekod latihan." };
      expect((await recordsPost(records, ppsk, reopenApproval)).statusCode).toBe(403);
      expect((await recordsPost(records, spt, reopenApproval)).statusCode).toBe(404);
      // K12: PIC no longer decides; Records may not approve while the hold stands.
      expect((await recordsPost(records, pic, reopenApproval)).statusCode).toBe(403);
      expect((await recordsPost(records, recordsOfficer, reopenApproval)).statusCode).toBe(409);
      expect((await recordsPost(records, recordsOfficer, {...reopenApproval, action:"REQUEST_REOPEN"})).statusCode).toBe(403);
      const released = await recordsPost(records, recordsOfficer, {version:4,action:"RELEASE_HOLD",reason:"Tahanan selesai untuk semakan latihan."});
      expect(released.statusCode,released.body).toBe(200);
      const originalSnapshot = await db.syntheticSubmission.findUniqueOrThrow({ where: { id } });
      const countBefore = await db.applicationDraft.count({ where: { initiatedByUserId: originalSnapshot.actorId } });
      await db.$executeRaw`CREATE FUNCTION training_reopen_abort() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.action = 'SYNTHETIC_ARCHIVE_CONTROL' AND NEW.metadata->>'action' = 'APPROVE_REOPEN' THEN
            RAISE EXCEPTION 'rollback fixture reopen';
          END IF;
          RETURN NEW;
        END $$`;
      try {
        await db.$executeRaw`CREATE TRIGGER training_reopen_abort BEFORE INSERT ON audit_logs
          FOR EACH ROW EXECUTE FUNCTION training_reopen_abort()`;
        expect((await recordsPost(records, recordsOfficer, { ...reopenApproval, version: 5 })).statusCode).toBe(500);
        expect(await db.applicationDraft.count({ where: { initiatedByUserId: originalSnapshot.actorId } })).toBe(countBefore);
      } finally {
        await db.$executeRaw`DROP TRIGGER IF EXISTS training_reopen_abort ON audit_logs`;
        await db.$executeRaw`DROP FUNCTION training_reopen_abort()`;
      }
      const decisions = await Promise.all([
        recordsPost(records, recordsOfficer, { ...reopenApproval, version: 5 }),
        recordsPost(records, recordsOfficer, { ...reopenApproval, version: 5 }),
      ]);
      expect(decisions.map(({ statusCode }) => statusCode).sort()).toEqual([200,409]);
      const approved = decisions.find(({ statusCode }) => statusCode === 200)!.json();
      expect(approved).toMatchObject({reopenStatus:"APPROVED",successorDraftId:expect.any(String),reopenRequested:true});
      expect(await db.applicationDraft.count({ where: { initiatedByUserId: originalSnapshot.actorId } })).toBe(countBefore + 1);
      expect(await db.syntheticSubmission.findUniqueOrThrow({ where: { id } })).toEqual(originalSnapshot);
      expect(await db.applicationDocument.count({ where: { draftId: approved.successorDraftId } })).toBe(0);
      expect(await db.syntheticSubmission.count({ where: { draftId: approved.successorDraftId } })).toBe(0);
      const archived = await app.inject({remoteAddress:"192.0.2.85", url: records+"/letters/1?format=pdf", headers: pic });
      expect(archived.statusCode,archived.body).toBe(200);
      expect(archived.rawPayload).toEqual(firstPdf.rawPayload);
      expect((await app.inject({remoteAddress:"192.0.2.85", url: records+"/letters/1?format=pdf", headers: spt })).statusCode).toBe(404);
      expect((await app.inject({remoteAddress:"192.0.2.85", url: appUrl+"/completion", headers: owner })).json()).toMatchObject({
        closed:true,successorDraftId:approved.successorDraftId,
      });
      const successorPath = `/api/application-drafts/${approved.successorDraftId}`;
      expect((await app.inject({remoteAddress:"192.0.2.85", url: successorPath, headers: owner })).statusCode).toBe(200);
      expect((await app.inject({remoteAddress:"192.0.2.85", url: successorPath, headers: other })).statusCode).toBe(404);
      expect((await recordsPost(records, recordsOfficer, {version:6,action:"PLACE_HOLD",reason:"Tahanan arkib latihan selepas keputusan."})).statusCode).toBe(200);
      expect((await app.inject({remoteAddress:"192.0.2.85",url:appUrl+"/completion",headers:owner})).json().closed).toBe(true);
      const archivePath = root + "/reports/archive";
      const archive = await app.inject({remoteAddress:"192.0.2.85",url:archivePath,headers:ppsk});
      expect(archive.statusCode,archive.body).toBe(200);
      expect(archive.json()).toMatchObject({district:"SPU",items:[{id}],nextPage:null});
      expect((await app.inject({remoteAddress:"192.0.2.85",url:archivePath,headers:owner})).statusCode).toBe(403);
      expect((await app.inject({remoteAddress:"192.0.2.85",url:archivePath+"?page=2",headers:ppsk})).json().items).toEqual([]);
      const aggregate = await app.inject({remoteAddress:"192.0.2.85",
        url: root + "/completion/queue",
        headers: ppsk,
      });
      const csvPath = root + "/completion/queue?format=csv&view=closed";
      const csv = await app.inject({remoteAddress:"192.0.2.85",url:csvPath,headers:ppsk});
      expect(csv.statusCode).toBe(200);
      expect(csv.headers["cache-control"]).toContain("no-store");
      expect(csv.headers["content-type"]).toContain("text/csv");
      expect(csv.body).toContain("SPU,closed,1,0,1,0,ya");
      expect(csv.body).not.toContain(id);
      expect((await app.inject({remoteAddress:"192.0.2.85",url:csvPath,headers:spt})).statusCode).toBe(404);
      expect((await app.inject({remoteAddress:"192.0.2.85",url:csvPath,headers:planning})).statusCode).toBe(403);
      expect(aggregate.statusCode).toBe(200);
      expect(aggregate.json()).toEqual({
        cases: [],
        summary: { sampled: 1, overdue: 0, closed: 1, paymentPending: 0, listed: 0, complete: true },
      });
      expect(
        (await app.inject({remoteAddress:"192.0.2.85", url: root + "/completion/queue", headers: spt }))
          .statusCode,
      ).toBe(404);
      const existing = await app.inject({remoteAddress:"192.0.2.85",
        url: "/api/application-drafts/" + draft,
        headers: owner,
      });
      expect(existing.statusCode).toBe(200);
      expect(
        (
          await app.inject({remoteAddress:"192.0.2.85",
            method: "PATCH",
            url: "/api/application-drafts/" + draft,
            headers: owner,
            payload: {
              version: existing.json().version,
              capacity: "INDIVIDUAL",
              notes: "Percubaan selepas tutup",
            },
          })
        ).statusCode,
      ).toBe(409);
      expect(
        await db.auditLog.findFirst({
          where: { target: id, actorId: "SYNTHETIC_PROVIDER" },
          select: { activeRole: true },
        }),
      ).toEqual({ activeRole: null });
      expect(
        await db.auditLog.count({
          where: { target: id, action: "SYNTHETIC_PORTAL_COMPLETION" },
        }),
      ).toBe(19+phaseOffset);
      if (process.env.STAYLINK_RETENTION_VOLUME_FIXTURE === "true") {
        const original = await db.syntheticSubmission.findUniqueOrThrow({where:{id}});
        const snapshot = original.snapshot as Prisma.InputJsonObject;
        const history = await db.auditLog.findMany({
          where:{target:id,action:{in:["SYNTHETIC_PORTAL_COMPLETION",
            "SYNTHETIC_PORTAL_COMPLETE","SYNTHETIC_PORTAL_REGISTERED"]}},
          select:{action:true,actorId:true,activeRole:true,metadata:true,createdAt:true},
        });
        const now = Date.now();
        const fixtures = Array.from({length:120},(_,index)=>({
          key:randomUUID(), index, districtId:index>=100 ? "SPT" : "SPU",
          closedAt:new Date(now - (index>=90 && index<100 ? 1 : 2*86_400_000) - index*100),
        }));
        await db.syntheticSubmission.createMany({data:fixtures.map(({key,index,districtId})=>({
          ...original, id:key, key, previousId:null,draftVersion:original.draftVersion+100+index,
          snapshot:{...snapshot,districtId},
        }))});
        await db.auditLog.createMany({data:fixtures.flatMap(({key,index,closedAt})=>[
          ...history.map((event)=>({...event,target:key,
            createdAt:(event.metadata as {command?:{action:string}})?.command?.action==="CLOSE"
              ? closedAt : event.createdAt,
            metadata:event.metadata===null ? undefined : event.metadata as Prisma.InputJsonValue,
          })),
          ...((index<25 || (index>=30 && index<45)) ? [{
            target:key,action:"SYNTHETIC_ARCHIVE_CONTROL",
            metadata:{version:1,action:index<25 ? "PLACE_HOLD" : "REQUEST_REOPEN",reason:"Latihan retensi pukal"},
          }] : []),
        ])});
        const previousRetention = process.env.STAYLINK_SYNTHETIC_RETENTION_DAYS;
        process.env.STAYLINK_SYNTHETIC_RETENTION_DAYS="1";
        try {
          const expected = fixtures.filter(({index})=>(index>=25 && index<30)||(index>=45 && index<90)).map(({key})=>key);
          const found: string[] = [];
          let page: number | null = 1;
          while(page!==null) {
            expect(page).toBeLessThanOrEqual(3);
            const response = await app.inject({url:retentionPath+"&page="+page,headers:ppsk,remoteAddress:"192.0.2.244"});
            expect(response.statusCode,response.body).toBe(200);
            const data: {items:{id:string}[];nextPage:number|null} = response.json();
            expect(data.items).toHaveLength(page===3 ? 10 : 20);
            found.push(...data.items.map(({id})=>id));
            page=data.nextPage;
          }
          expect(found).toEqual(expected);
          expect(new Set(found).size).toBe(50);
        } finally {
          if(previousRetention===undefined) delete process.env.STAYLINK_SYNTHETIC_RETENTION_DAYS;
          else process.env.STAYLINK_SYNTHETIC_RETENTION_DAYS=previousRetention;
        }
      }
      {
        // Priority 1 item 8: downstream acceptance of a cross-district transfer.
        // Transfers stay limited to cases that are not yet registered, so the
        // fixture records an ACCEPTED SPU->SPT transfer resolved before the
        // registration event. The same case is checked before and after the
        // transfer row exists, in the SPU sandbox and in a separately built SPT
        // sandbox, so it is its own control and no extra SPU case is left for
        // the browser suite that follows. It has its own application draft
        // (transfers follow the draft lineage); evidence is bound to the
        // journey's draft, so scope is proven by 404 (out of scope) versus
        // 200/409 (in scope; refused only for case state), not by new writes.
        const accountId = (l: string) => kit.accounts.find((a) => a.label === l)!.id;
        const original = await db.syntheticSubmission.findUniqueOrThrow({where:{id}});
        const movedId = randomUUID();
        const ownDraft = await db.applicationDraft.create({data:{
          initiatedByUserId:accountId("pemohon"), capacity:"INDIVIDUAL",
          officialApplicantUserId:accountId("pemohon"), initiatorSnapshot:{}, applicantSnapshot:{},
        }});
        await db.syntheticSubmission.create({data:{
          ...original, id:movedId, key:movedId, previousId:null, draftId:ownDraft.id,
          snapshot:original.snapshot as Prisma.InputJsonValue,
        }});
        const intake = await db.auditLog.findMany({
          where:{target:id,action:{in:["SYNTHETIC_PORTAL_COMPLETE","SYNTHETIC_PORTAL_REGISTERED"]}},
          select:{action:true,actorId:true,activeRole:true,metadata:true,createdAt:true},
          orderBy:{createdAt:"asc"},
        });
        expect(intake.map(({action})=>action)).toEqual(["SYNTHETIC_PORTAL_COMPLETE","SYNTHETIC_PORTAL_REGISTERED"]);
        await db.auditLog.createMany({data:intake.map((event)=>({
          ...event, target:movedId,
          metadata:event.metadata===null ? undefined : event.metadata as Prisma.InputJsonValue,
        }))});
        const movedReview = root + "/reviews/" + movedId;
        const movedCompletion = root + "/completion/" + movedId;
        const close = {version:0,command:{action:"CLOSE"}}, settle = {version:0,command:{action:"SETTLE_SECOND"}};
        const call = (server: typeof app, url: string, headers: typeof owner, payload?: object) =>
          server.inject(payload ? {method:"POST",url,headers,payload} : {url,headers}).then((r)=>r.statusCode);
        const scope = async (server: typeof app) => [
          await call(server,movedCompletion,ppsk),
          await call(server,movedReview+"/billing",ppsk),
          await call(server,movedReview+"/billing",finance),
          await call(server,movedCompletion,recordsOfficer,close),
          await call(server,movedCompletion,finance,settle),
        ];
        const inScope = [200,200,200,409,409], outOfScope = [404,404,404,404,404];
        // The synthetic PPSK, Finance and Records appointments move with the sandbox district.
        const moves = [["ppsk","PPSK"],["kewangan","KEWANGAN"],["rekod","REKOD"]] as const;
        const assignments = await Promise.all(moves.map(([l,roleId])=>
          db.userRoleAssignment.findFirstOrThrow({where:{userId:accountId(l),roleId,districtId:"SPU"}})));
        const previous = {district:process.env.STAYLINK_SYNTHETIC_DISTRICT,
          transfers:process.env.STAYLINK_SYNTHETIC_CASE_TRANSFERS};
        const sandbox = async (districtId: "SPU" | "SPT") => {
          process.env.STAYLINK_SYNTHETIC_DISTRICT = districtId;
          await db.userRoleAssignment.updateMany({where:{id:{in:assignments.map((a)=>a.id)}},data:{districtId}});
        };
        process.env.STAYLINK_SYNTHETIC_CASE_TRANSFERS="true"; // as in the kit's demo.env
        process.env.STAYLINK_SYNTHETIC_DISTRICT="SPT";
        const target = await buildApp();
        try {
          // Before the transfer: in scope for SPU, out of scope for SPT.
          await sandbox("SPU");
          expect(await db.$transaction((tx)=>caseDistrict(tx,movedId))).toBe("SPU");
          expect(await scope(app)).toEqual(inScope);
          await sandbox("SPT");
          expect(await scope(target)).toEqual(outOfScope);
          const registeredAt = intake[1].createdAt;
          await db.$executeRaw`INSERT INTO synthetic_case_transfers
            (id,submission_id,version,source_district,target_district,source_officer_id,target_officer_id,
             requested_by,status,requested_at,resolved_at,reason,decision_reason)
            VALUES (${randomUUID()},${movedId},1,'SPU','SPT',${accountId("pic-spu")},${accountId("pic-spt")},
             ${accountId("ppsk")},'ACCEPTED',${new Date(registeredAt.getTime()-120_000)},
             ${new Date(registeredAt.getTime()-60_000)},'Serah tugas latihan sebelum pendaftaran','Diterima oleh daerah sasaran')`;
          expect(await db.$transaction((tx)=>caseDistrict(tx,movedId))).toBe("SPT");
          // The closed journey case is not affected by another case's transfer.
          expect(await db.$transaction((tx)=>caseDistrict(tx,id))).toBe("SPU");
          // After the transfer: the target district proceeds, the source is refused.
          expect(await scope(target)).toEqual(inScope);
          const bill = await target.inject({url:movedReview+"/billing",headers:finance});
          expect(bill.json()).toMatchObject({collector:"KEWANGAN"});
          // Segregation of duties still applies in the target district.
          expect(await call(target,movedReview+"/billing",ppsk,{action:"SIMULATE_SETTLEMENT"})).toBe(403);
          await sandbox("SPU");
          expect(await scope(app)).toEqual(outOfScope);
          expect(await call(app,movedReview+"/billing",ppsk,{action:"ISSUE"})).toBe(404);
          expect(await call(app,movedCompletion,ppsk,{version:0,command:{action:"REFER"}})).toBe(404);
          expect(await db.auditLog.count({where:{target:movedId,action:{startsWith:"SYNTHETIC_PORTAL_INVOICE"}}})).toBe(0);
          expect(await db.auditLog.count({where:{target:movedId,action:"SYNTHETIC_PORTAL_COMPLETION"}})).toBe(0);
        } finally {
          await db.userRoleAssignment.updateMany({where:{id:{in:assignments.map((a)=>a.id)}},data:{districtId:"SPU"}});
          await target.close();
          for (const [key, value] of [["STAYLINK_SYNTHETIC_DISTRICT",previous.district],
            ["STAYLINK_SYNTHETIC_CASE_TRANSFERS",previous.transfers]] as const)
            if (value===undefined) delete process.env[key]; else process.env[key]=value;
        }
      }
      // Clones get their own draft so the applicant's journey draft keeps
      // pointing at the closed case (the HTTPS completion suite opens it).
      const applicantId = kit.accounts.find((a) => a.label === "pemohon")!.id;
      const ownDraft = async () => (await db.applicationDraft.create({data:{
        initiatedByUserId:applicantId, capacity:"INDIVIDUAL",
        officialApplicantUserId:applicantId, initiatorSnapshot:{}, applicantSnapshot:{},
      }})).id;
      const reversedClone = async (offset: number) => {
        const accountId = (l: string) => kit.accounts.find((a) => a.label === l)!.id;
        const original = await db.syntheticSubmission.findUniqueOrThrow({where:{id}});
        const cloneId = randomUUID();
        await db.syntheticSubmission.create({data:{
          ...original, id:cloneId, key:cloneId, previousId:null, draftId:await ownDraft(), draftVersion:original.draftVersion+offset,
          snapshot:original.snapshot as Prisma.InputJsonValue,
        }});
        const events = await db.auditLog.findMany({
          where:{target:id,action:{in:["SYNTHETIC_PORTAL_COMPLETION","SYNTHETIC_PORTAL_COMPLETE","SYNTHETIC_PORTAL_REGISTERED"]}},
          select:{action:true,actorId:true,activeRole:true,metadata:true,createdAt:true},
        });
        const isClose = (metadata: unknown) => (metadata as {command?:{action?:string}})?.command?.action === "CLOSE";
        const closeVersion = (events.find(({metadata})=>isClose(metadata))!.metadata as {version:number}).version;
        await db.auditLog.createMany({data:events.filter(({metadata})=>!isClose(metadata)).map((event)=>({
          ...event,target:cloneId,metadata:event.metadata===null ? undefined : event.metadata as Prisma.InputJsonValue}))});
        const entries = await db.syntheticFinancialEntry.findMany({where:{submissionId:id},orderBy:{createdAt:"asc"}});
        const invoiceIds = new Map<string,string>();
        for (const entry of entries) {
          if (!invoiceIds.has(entry.invoiceId)) invoiceIds.set(entry.invoiceId, randomUUID());
          await db.syntheticFinancialEntry.create({data:{...entry,id:randomUUID(),submissionId:cloneId,invoiceId:invoiceIds.get(entry.invoiceId)!}});
        }
        const receipt = await db.syntheticFinancialEntry.findFirstOrThrow({where:{submissionId:cloneId,stage:2,event:"RECEIPT"}});
        const requestId = randomUUID();
        for (const [step, actor, event] of [[1,"pemohon","REQUESTED"],[2,"kewangan","REVIEWED"],[3,"ppsk","REVERSAL"]] as const)
          await db.syntheticFinancialAdjustment.create({data:{receiptId:receipt.id,submissionId:cloneId,requestId,step,
            actorId:accountId(actor),kind:"REFUND",event,amountSen:receipt.amountSen,reason:"Bayaran balik penuh latihan"}});
        const close = () => app.inject({method:"POST",url:root+"/completion/"+cloneId,headers:recordsOfficer,
          payload:{version:closeVersion-1,command:{action:"CLOSE"}}});
        return { cloneId, receipt, close };
      };
      exceptionalReopen: {
        // K13: exceptional reopening on a clone of the closed journey case.
        // Three ordinary requests are used up through the live endpoints, then
        // an exceptional request needs a written justification and the
        // configured higher-level officer (default: PEGAWAI_PENANDATANGAN).
        const original = await db.syntheticSubmission.findUniqueOrThrow({where:{id}});
        const cloneId = randomUUID();
        await db.syntheticSubmission.create({data:{
          ...original, id:cloneId, key:cloneId, previousId:null, draftId:await ownDraft(), draftVersion:original.draftVersion+1000,
          snapshot:original.snapshot as Prisma.InputJsonValue,
        }});
        const history = await db.auditLog.findMany({
          where:{target:id,action:{in:["SYNTHETIC_PORTAL_COMPLETION","SYNTHETIC_PORTAL_COMPLETE","SYNTHETIC_PORTAL_REGISTERED"]}},
          select:{action:true,actorId:true,activeRole:true,metadata:true,createdAt:true},
        });
        await db.auditLog.createMany({data:history.map((event)=>({...event,target:cloneId,
          metadata:event.metadata===null ? undefined : event.metadata as Prisma.InputJsonValue}))});
        const register = root + "/completion/" + cloneId + "/records";
        const post = (headers: typeof owner, payload: object) =>
          app.inject({ method:"POST", remoteAddress:"192.0.2.86", url:register, headers, payload });
        let version = 0;
        for (let round = 0; round < 3; round++) {
          expect((await post(ppsk,{version:version++,action:"REQUEST_REOPEN",reason:"Permohonan biasa latihan."})).statusCode).toBe(200);
          expect((await post(recordsOfficer,{version:version++,action:"REJECT_REOPEN",reason:"Ditolak oleh Pegawai Rekod."})).statusCode).toBe(200);
        }
        const viewPpsk = await app.inject({remoteAddress:"192.0.2.86",url:register,headers:ppsk});
        expect(viewPpsk.json()).toMatchObject({reopenRequests:3,reopenRequestsExhausted:true,
          allowedActions:["REQUEST_EXCEPTIONAL_REOPEN"],exceptionApproverRole:"PENGARAH_BANGUNAN"});
        // A fourth ordinary request is refused; a short justification is invalid.
        expect((await post(ppsk,{version,action:"REQUEST_REOPEN",reason:"Permohonan keempat."})).statusCode).toBe(409);
        expect((await post(ppsk,{version,action:"REQUEST_EXCEPTIONAL_REOPEN",reason:"Terlalu ringkas."})).statusCode).toBe(400);
        // Only PPSK requests.
        const justification = {version,action:"REQUEST_EXCEPTIONAL_REOPEN",
          reason:"Bukti baharu daripada jabatan teknikal memerlukan pertimbangan semula luar biasa."};
        expect((await post(recordsOfficer,justification)).statusCode).toBe(403);
        const asked = await post(ppsk,justification);
        expect(asked.statusCode,asked.body).toBe(200);
        expect(asked.json()).toMatchObject({reopenStatus:"PENDING",reopenKind:"EXCEPTIONAL",exceptionalRequests:1,allowedActions:[]});
        version++;
        // K22: the Director cannot decide before the Records review; the
        // requester cannot review; the signing officer is not the configured
        // approver.
        const early = {version,action:"APPROVE_EXCEPTIONAL_REOPEN",reason:"Diluluskan oleh pegawai kanan latihan."};
        expect((await post(director,early)).statusCode).toBe(409);
        expect((await post(signer,early)).statusCode).toBe(403);
        const review = {version,action:"REVIEW_EXCEPTIONAL_REOPEN",recommendation:"SUPPORT",
          reason:"Disemak oleh Pegawai Rekod: justifikasi lengkap."};
        expect((await post(ppsk,review)).statusCode).toBe(403);
        expect((await post(director,review)).statusCode).toBe(403);
        const reviewed = await post(recordsOfficer,review);
        expect(reviewed.statusCode,reviewed.body).toBe(200);
        expect(reviewed.json()).toMatchObject({exceptionalReviewed:true,exceptionalRecommendation:"SUPPORT",allowedActions:["PLACE_HOLD"]});
        expect((await post(recordsOfficer,{...review,version:version+1})).statusCode).toBe(403);
        version++;
        const queue = await app.inject({remoteAddress:"192.0.2.86",url:root+"/completion/authority/queue",headers:director});
        expect(queue.statusCode,queue.body).toBe(200);
        expect(queue.json().items).toContainEqual({id:cloneId,kind:"EXCEPTIONAL_REOPEN"});
        expect((await app.inject({remoteAddress:"192.0.2.86",url:root+"/completion/authority/queue",headers:ppsk})).statusCode).toBe(404);
        if (f06) {
          const controls = await db.auditLog.findMany({
            where: { action: "SYNTHETIC_ARCHIVE_CONTROL", target: cloneId },
            orderBy: { createdAt: "asc" },
          });
          expect(controls.slice(-2).map(({ actorId, activeRole }) => [actorId, activeRole])).toEqual([
            [personaId("ppsk"), "PPSK"], [personaId("rekod"), "REKOD"],
          ]);
          checkpoints.reopen = cloneId;
          break exceptionalReopen;
        }
        const decision = {version,action:"APPROVE_EXCEPTIONAL_REOPEN",reason:"Diluluskan oleh Pengarah latihan."};
        // Records cannot decide an exceptional request, nor use an ordinary decision for it.
        expect((await post(recordsOfficer,decision)).statusCode).toBe(403);
        expect((await post(recordsOfficer,{...decision,action:"APPROVE_REOPEN"})).statusCode).toBe(403); // the reviewer is not independent
        // Other completion officers have no register access.
        expect((await post(council,decision)).statusCode).toBe(403);
        expect((await post(signer,decision)).statusCode).toBe(403);
        // Final database-time authority: revoking the approver during the write rolls everything back.
        const signerGrant = await db.userRoleAssignment.findFirstOrThrow({ where: {
          userId: kit.accounts.find((a) => a.label === "pengarah")!.id, roleId: "PENGARAH_BANGUNAN", districtId: "SPU" } });
        const draftsBefore = await db.applicationDraft.count();
        await db.$executeRawUnsafe(`CREATE FUNCTION team4_exception_revoke() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN IF NEW.action = 'SYNTHETIC_ARCHIVE_CONTROL' AND NEW.metadata->>'action' = 'APPROVE_EXCEPTIONAL_REOPEN' THEN
            UPDATE user_role_assignments SET "endsAt" = clock_timestamp() AT TIME ZONE 'UTC' WHERE id = '${signerGrant.id}';
          END IF; RETURN NEW; END $$`);
        try {
          await db.$executeRaw`CREATE TRIGGER team4_exception_revoke AFTER INSERT ON audit_logs
            FOR EACH ROW EXECUTE FUNCTION team4_exception_revoke()`;
          expect((await post(director,decision)).statusCode).toBe(403);
        } finally {
          await db.$executeRaw`DROP TRIGGER IF EXISTS team4_exception_revoke ON audit_logs`;
          await db.$executeRaw`DROP FUNCTION team4_exception_revoke()`;
        }
        expect(await db.applicationDraft.count()).toBe(draftsBefore);
        expect((await db.userRoleAssignment.findUniqueOrThrow({where:{id:signerGrant.id}})).endsAt).toBeNull();
        const approved = await post(director,decision);
        expect(approved.statusCode,approved.body).toBe(200);
        expect(approved.json()).toMatchObject({reopenStatus:"APPROVED",exceptionalDecisions:1,successorDraftId:expect.any(String)});
        // Immutable history: requester, reviewer and approver are recorded with their roles.
        expect(approved.json().history.slice(-3).map(({action,role}:{action:string;role:string})=>[action,role])).toEqual([
          ["REQUEST_EXCEPTIONAL_REOPEN","PPSK"],["REVIEW_EXCEPTIONAL_REOPEN","REKOD"],["APPROVE_EXCEPTIONAL_REOPEN","PENGARAH_BANGUNAN"]]);
        expect(await db.applicationDraft.count()).toBe(draftsBefore+1);
        // The closed record itself is unchanged and stays closed.
        expect(await db.syntheticSubmission.findUniqueOrThrow({where:{id:cloneId}}))
          .toMatchObject({snapshot:original.snapshot});
        const summary = await app.inject({remoteAddress:"192.0.2.86",url:root+"/reports/archive",headers:ppsk});
        expect(summary.json().register).toMatchObject({exceptionalRequests:1,exceptionalReviewed:1,exceptionalApproved:1,exceptionalRejected:0});
        expect(summary.json().register.reopenRejected).toBeGreaterThanOrEqual(3);
      }
      financialWaiver: {
        // K14/K21: a fully reversed stage blocks closure until it is cleared by
        // recollection and/or an approved waiver (PPSK proposes, KEWANGAN
        // reviews, the authorised financial officer decides); the closure
        // event keeps the net, reversed, waived and recollected amounts.
        // Fixture: a clone of the journey case just before CLOSE, with its own
        // journal rows and an approved full refund of stage 2.
        const { cloneId, receipt, close } = await reversedClone(2000);
        const blocked = await close();
        expect(blocked.statusCode).toBe(409);
        expect(blocked.body).toContain("dibalikkan sepenuhnya");
        const waivers = root + "/reviews/" + cloneId + "/financial-waivers";
        const waive = (headers: typeof owner, payload: object) => app.inject({method:"POST",url:waivers,headers,payload});
        const reasonText = "Pengecualian baki latihan selepas bayaran balik penuh.";
        // PPSK proposes only; stage 1 is not fully reversed.
        expect((await waive(finance,{action:"PROPOSE",stage:2,reason:reasonText})).statusCode).toBe(403);
        expect((await waive(seniorFinance,{action:"PROPOSE",stage:2,reason:reasonText})).statusCode).toBe(403);
        expect((await waive(ppsk,{action:"PROPOSE",stage:1,reason:reasonText})).statusCode).toBe(409);
        const proposed = await waive(ppsk,{action:"PROPOSE",stage:2,reason:reasonText});
        expect(proposed.statusCode,proposed.body).toBe(200);
        const first = proposed.json().waivers[0];
        expect(first).toMatchObject({stage:2,amountSen:receipt.amountSen,status:"PROPOSED"});
        expect((await close()).statusCode).toBe(409); // a pending waiver also blocks closure
        expect((await waive(ppsk,{action:"APPROVE",waiverId:first.waiverId,reason:reasonText})).statusCode).toBe(403);
        expect((await waive(ppsk,{action:"PROPOSE",stage:2,reason:reasonText})).statusCode).toBe(409);
        // The authorised officer cannot decide before the KEWANGAN review.
        expect((await waive(seniorFinance,{action:"APPROVE",waiverId:first.waiverId,reason:reasonText})).statusCode).toBe(409);
        expect((await waive(finance,{action:"REJECT",waiverId:first.waiverId,reason:"Perlu kutipan semula dahulu."})).statusCode).toBe(200);
        expect((await close()).statusCode).toBe(409); // rejected waiver: still fully reversed
        const again = await waive(ppsk,{action:"PROPOSE",stage:2,reason:reasonText});
        const second = again.json().waivers.find(({status}:{status:string})=>status==="PROPOSED");
        // KEWANGAN reviews but may not approve (K21: authorised financial officer only).
        expect((await waive(finance,{action:"APPROVE",waiverId:second.waiverId,reason:"Cubaan lulus."})).statusCode).toBe(403);
        expect((await waive(seniorFinance,{action:"REVIEW",waiverId:second.waiverId,reason:"Cubaan semak."})).statusCode).toBe(403);
        const checked = await waive(finance,{action:"REVIEW",waiverId:second.waiverId,reason:"Amaun dan bukti disemak."});
        expect(checked.statusCode,checked.body).toBe(200);
        expect(checked.json().waivers.find(({waiverId}:{waiverId:string})=>waiverId===second.waiverId).status).toBe("REVIEWED");
        const pendingQueue = await app.inject({url:root+"/completion/authority/queue",headers:seniorFinance});
        expect(pendingQueue.statusCode,pendingQueue.body).toBe(200);
        expect(pendingQueue.json().items).toContainEqual({id:cloneId,kind:"WAIVER"});
        if (f06) {
          const waiverHistory = await db.auditLog.findMany({
            where: { action: "SYNTHETIC_FINANCIAL_WAIVER", target: cloneId },
            orderBy: { createdAt: "asc" },
          });
          expect(waiverHistory.slice(-2).map(({ actorId, activeRole }) => [actorId, activeRole])).toEqual([
            [personaId("ppsk"), "PPSK"], [personaId("kewangan"), "KEWANGAN"],
          ]);
          checkpoints.waiver = cloneId;
          break financialWaiver;
        }
        const approved = await waive(seniorFinance,{action:"APPROVE",waiverId:second.waiverId,reason:"Diluluskan oleh pegawai kewangan berkuasa."});
        expect(approved.statusCode,approved.body).toBe(200);
        expect(approved.json().balances.find(({stage}:{stage:number})=>stage===2))
          .toMatchObject({reversedSen:receipt.amountSen,netSettledSen:0,waivedSen:receipt.amountSen,fullyReversed:false});
        // A decided waiver cannot be decided again.
        expect((await waive(seniorFinance,{action:"APPROVE",waiverId:second.waiverId,reason:"Ulangan keputusan."})).statusCode).toBe(403); // already decided by this officer
        const closed = await close();
        expect(closed.statusCode,closed.body).toBe(200);
        const closure = await db.auditLog.findFirstOrThrow({where:{target:cloneId,action:"SYNTHETIC_PORTAL_COMPLETION",
          metadata:{path:["command","action"],equals:"CLOSE"}}});
        expect((closure.metadata as {financialStanding:unknown}).financialStanding).toEqual(expect.arrayContaining([
          {stage:2,receiptSen:receipt.amountSen,reversedSen:receipt.amountSen,netSettledSen:0,waivedSen:receipt.amountSen,recollectedSen:0},
        ]));
      }
      {
        // K21: recollection after a full-stage reversal. PPSK issues a
        // replacement obligation (partial or full); a different KEWANGAN
        // officer records the simulated settlement or cancels it. Original
        // invoice, receipt and adjustment rows are untouched.
        const { cloneId, receipt, close } = await reversedClone(3000);
        const amount = receipt.amountSen;
        const half = Math.floor(amount / 2);
        const before = {
          entries: await db.syntheticFinancialEntry.count({where:{submissionId:cloneId}}),
          adjustments: await db.syntheticFinancialAdjustment.count({where:{submissionId:cloneId}}),
        };
        const recollect = (headers: typeof owner, payload: object) =>
          app.inject({method:"POST",url:root+"/reviews/"+cloneId+"/financial-recollections",headers,payload});
        const statementOf = async () => (await app.inject({url:root+"/reviews/"+cloneId+"/financial-adjustments",headers:ppsk})).json();
        expect((await close()).statusCode).toBe(409);
        const first = {action:"ISSUE",recollectionId:randomUUID(),stage:2,amountSen:half,reason:"Kutipan semula sebahagian latihan."};
        expect((await recollect(finance,first)).statusCode).toBe(403);
        expect((await recollect(seniorFinance,first)).statusCode).toBe(403);
        expect((await recollect(ppsk,{...first,amountSen:amount+1})).statusCode).toBe(409);
        expect((await recollect(ppsk,{...first,stage:1})).statusCode).toBe(409);
        const issued = await recollect(ppsk,first);
        expect(issued.statusCode,issued.body).toBe(200);
        expect(issued.json().recollections).toEqual([expect.objectContaining({stage:2,amountSen:half,status:"ISSUED",issuingDistrict:"SPU"})]);
        // Idempotent repeat; a conflicting repeat is refused; one open obligation per stage.
        expect((await recollect(ppsk,first)).json().recollections).toHaveLength(1);
        expect((await recollect(ppsk,{...first,amountSen:half-1})).statusCode).toBe(409);
        expect((await recollect(ppsk,{...first,recollectionId:randomUUID()})).statusCode).toBe(409);
        // An open recollection blocks closure and a waiver proposal.
        expect((await close()).statusCode).toBe(409);
        expect((await app.inject({method:"POST",url:root+"/reviews/"+cloneId+"/financial-waivers",headers:ppsk,
          payload:{action:"PROPOSE",stage:2,reason:"Cubaan semasa kutipan dibuka."}})).statusCode).toBe(409);
        // Settlement: KEWANGAN only, idempotent, no duplicate settlement.
        expect((await recollect(ppsk,{action:"SETTLE",recollectionId:first.recollectionId})).statusCode).toBe(403);
        const settled = await recollect(finance,{action:"SETTLE",recollectionId:first.recollectionId});
        expect(settled.statusCode,settled.body).toBe(200);
        expect((await recollect(finance,{action:"SETTLE",recollectionId:first.recollectionId})).statusCode).toBe(200);
        expect(await db.syntheticRecollectionEntry.count({where:{recollectionId:first.recollectionId,event:"SETTLED"}})).toBe(1);
        expect(settled.json().balances.find(({stage}:{stage:number})=>stage===2))
          .toMatchObject({recollectedSen:half,outstandingSen:amount-half,fullyReversed:true});
        expect((await close()).statusCode).toBe(409); // partial recollection: still owed
        // Database guards: append-only, no duplicate settlement, bounded by the reversed amount.
        const settledRow = await db.syntheticRecollectionEntry.findFirstOrThrow({where:{recollectionId:first.recollectionId,event:"SETTLED"}});
        await expect(db.$executeRaw`UPDATE synthetic_recollection_entries SET "amountSen" = 1 WHERE id = ${settledRow.id}`).rejects.toThrow(/append-only/);
        await expect(db.$executeRaw`DELETE FROM synthetic_recollection_entries WHERE id = ${settledRow.id}`).rejects.toThrow(/append-only/);
        await expect(db.$executeRaw`TRUNCATE synthetic_recollection_entries`).rejects.toThrow();
        await expect(db.syntheticRecollectionEntry.create({data:{...settledRow,id:randomUUID(),actorId:kit.accounts.find((a)=>a.label==="rekod")!.id}}))
          .rejects.toThrow();
        await expect(db.syntheticRecollectionEntry.create({data:{id:randomUUID(),recollectionId:randomUUID(),submissionId:cloneId,stage:2,
          receiptId:receipt.id,event:"ISSUED",amountSen:amount,actorId:kit.accounts.find((a)=>a.label==="ppsk")!.id,activeRole:"PPSK",
          reason:"Melebihi baki",issuingDistrict:"SPU",expiresAt:new Date(Date.now()+60_000)}})).rejects.toThrow(/exceeds/);
        // Concurrent issuance of the remainder: exactly one obligation is created.
        const race = await Promise.all([0,1].map(()=>recollect(ppsk,{action:"ISSUE",recollectionId:randomUUID(),stage:2,
          amountSen:amount-half,reason:"Kutipan semula baki latihan."})));
        expect(race.map(({statusCode})=>statusCode).sort()).toEqual([200,409]);
        const open = (await statementOf()).recollections.find(({status}:{status:string})=>status==="ISSUED");
        // Cancellation needs a reason and frees the stage for a new obligation.
        expect((await recollect(finance,{action:"CANCEL",recollectionId:open.recollectionId,reason:"Pemohon minta kaedah lain."})).statusCode).toBe(200);
        // An expired obligation cannot be settled; it must be cancelled and reissued.
        const expiredId = randomUUID();
        await db.syntheticRecollectionEntry.create({data:{id:randomUUID(),recollectionId:expiredId,submissionId:cloneId,stage:2,
          receiptId:receipt.id,event:"ISSUED",amountSen:amount-half,actorId:kit.accounts.find((a)=>a.label==="ppsk")!.id,
          activeRole:"PPSK",reason:"Obligasi tamat tempoh latihan.",issuingDistrict:"SPU",expiresAt:new Date(Date.now()-60_000)}});
        const late = await recollect(finance,{action:"SETTLE",recollectionId:expiredId});
        expect(late.statusCode).toBe(409);
        expect(late.body).toContain("tamat tempoh");
        expect((await recollect(finance,{action:"CANCEL",recollectionId:expiredId,reason:"Tamat tempoh; keluarkan semula."})).statusCode).toBe(200);
        const finalId = randomUUID();
        expect((await recollect(ppsk,{action:"ISSUE",recollectionId:finalId,stage:2,amountSen:amount-half,
          reason:"Kutipan semula baki akhir latihan."})).statusCode).toBe(200);
        // Final database-time authority: revoking KEWANGAN during settlement rolls it back.
        const financeGrant = await db.userRoleAssignment.findFirstOrThrow({ where: {
          userId: kit.accounts.find((a) => a.label === "kewangan")!.id, roleId: "KEWANGAN", districtId: "SPU" } });
        await db.$executeRawUnsafe(`CREATE FUNCTION team4_k21_revoke() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN IF NEW.event = 'SETTLED' THEN
            UPDATE user_role_assignments SET "endsAt" = clock_timestamp() AT TIME ZONE 'UTC' WHERE id = '${financeGrant.id}';
          END IF; RETURN NEW; END $$`);
        try {
          await db.$executeRaw`CREATE TRIGGER team4_k21_revoke AFTER INSERT ON synthetic_recollection_entries
            FOR EACH ROW EXECUTE FUNCTION team4_k21_revoke()`;
          expect((await recollect(finance,{action:"SETTLE",recollectionId:finalId})).statusCode).toBe(403);
        } finally {
          await db.$executeRaw`DROP TRIGGER IF EXISTS team4_k21_revoke ON synthetic_recollection_entries`;
          await db.$executeRaw`DROP FUNCTION team4_k21_revoke()`;
        }
        expect(await db.syntheticRecollectionEntry.count({where:{recollectionId:finalId,event:"SETTLED"}})).toBe(0);
        expect((await db.userRoleAssignment.findUniqueOrThrow({where:{id:financeGrant.id}})).endsAt).toBeNull();
        const cleared = await recollect(finance,{action:"SETTLE",recollectionId:finalId});
        expect(cleared.statusCode,cleared.body).toBe(200);
        expect(cleared.json().balances.find(({stage}:{stage:number})=>stage===2))
          .toMatchObject({recollectedSen:amount,outstandingSen:0,fullyReversed:false});
        const closed = await close();
        expect(closed.statusCode,closed.body).toBe(200);
        const closure = await db.auditLog.findFirstOrThrow({where:{target:cloneId,action:"SYNTHETIC_PORTAL_COMPLETION",
          metadata:{path:["command","action"],equals:"CLOSE"}}});
        expect((closure.metadata as {financialStanding:unknown}).financialStanding).toEqual(expect.arrayContaining([
          {stage:2,receiptSen:amount,reversedSen:amount,netSettledSen:0,waivedSen:0,recollectedSen:amount},
        ]));
        // Original journal rows are preserved; the CSV statement carries the new columns.
        expect(await db.syntheticFinancialEntry.count({where:{submissionId:cloneId}})).toBe(before.entries);
        expect(await db.syntheticFinancialAdjustment.count({where:{submissionId:cloneId}})).toBe(before.adjustments);
        const csv = await app.inject({url:root+"/reviews/"+cloneId+"/financial-adjustments?format=csv",headers:finance});
        expect(csv.body.split("\r\n")[0]).toBe("stage,invoiceId,receiptSen,reversedSen,netSettledSen,reservedSen,availableSen,waivedSen,recollectedSen,outstandingSen");
        const archive = await app.inject({url:root+"/reports/archive",headers:ppsk});
        expect(archive.json().register).toMatchObject({recollectionsIssued:expect.any(Number),recollectionsSettled:expect.any(Number)});
        expect(archive.json().register.recollectionsSettled).toBeGreaterThanOrEqual(2);
      }

      {
        const accountIdOf = (l: string) => kit.accounts.find((a) => a.label === l)!.id;
        // K11: durable invoice versions. The journey case has LIVE versions for
        // both stages, guarded against modification, deletion and settled voids.
        const versions = await db.syntheticInvoiceVersion.findMany({where:{submissionId:id},orderBy:[{stage:"asc"},{version:"asc"}]});
        expect(versions.map(({stage,version,source,voidedAt})=>({stage,version,source,voided:Boolean(voidedAt)})))
          .toEqual([{stage:1,version:1,source:"LIVE",voided:false},{stage:2,version:1,source:"LIVE",voided:false}]);
        const reconciliation = await app.inject({method:"GET",url:root+"/completion/"+id+"/financial-ledger/reconciliation",headers:ppsk});
        expect(reconciliation.statusCode,reconciliation.body).toBe(200);
        expect(reconciliation.json().versions).toMatchObject({missing:[],voidsMissing:[],conflicts:[]});
        const [stageOne] = versions;
        await expect(db.$executeRaw`UPDATE synthetic_invoice_versions SET "amountSen" = 1 WHERE "invoiceId" = ${stageOne.invoiceId}`).rejects.toThrow(/append-only/);
        await expect(db.$executeRaw`DELETE FROM synthetic_invoice_versions WHERE "invoiceId" = ${stageOne.invoiceId}`).rejects.toThrow(/append-only/);
        await expect(db.$executeRaw`UPDATE synthetic_invoice_versions SET "voidedAt" = now(), "voidReason" = 'Cubaan batal selepas bayaran' WHERE "invoiceId" = ${stageOne.invoiceId}`).rejects.toThrow(/settled/);

        // Guards and concurrency on an isolated clone without events.
        const original = await db.syntheticSubmission.findUniqueOrThrow({where:{id}});
        const clone = async (offset: number) => {
          const cloneId = randomUUID();
          await db.syntheticSubmission.create({data:{...original,id:cloneId,key:cloneId,previousId:null,draftId:await ownDraft(),
            draftVersion:original.draftVersion+offset,snapshot:original.snapshot as Prisma.InputJsonValue}});
          return cloneId;
        };
        const sub = await clone(3000);
        const amount = stageOne.amountSen;
        const version = (invoiceId: string, n: number, replaces: string | null, extra: Partial<Prisma.SyntheticInvoiceVersionUncheckedCreateInput> = {}) =>
          db.syntheticInvoiceVersion.create({data:{invoiceId,submissionId:sub,stage:1,version:n,amountSen:amount,
            replacesInvoiceId:replaces,issuedAt:new Date(),source:"LIVE",...extra}});
        const receiptFor = (invoiceId: string, tx: Prisma.TransactionClient = db) =>
          tx.syntheticFinancialEntry.create({data:{submissionId:sub,invoiceId,stage:1,event:"RECEIPT",amountSen:amount}});
        const outcomes = (results: PromiseSettledResult<unknown>[]) => results.map(({status})=>status).sort();
        // Concurrent duplicate issuance: one original only.
        const [a, b] = [randomUUID(), randomUUID()];
        expect(outcomes(await Promise.allSettled([version(a,1,null), version(b,1,null)]))).toEqual(["fulfilled","rejected"]);
        const v1 = (await db.syntheticInvoiceVersion.findFirstOrThrow({where:{submissionId:sub,stage:1,version:1}})).invoiceId;
        // A replacement needs a voided predecessor with the same amount.
        await expect(version(randomUUID(),2,v1)).rejects.toThrow(/supersede/);
        await expect(version(randomUUID(),1,null,{stage:2,voidedAt:new Date(),voidReason:"Batal semasa dijana"})).rejects.toThrow(/void/);
        await expect(receiptFor(randomUUID())).rejects.toThrow(/unknown invoice version/);
        await db.syntheticInvoiceVersion.update({where:{invoiceId:v1},data:{voidedAt:new Date(),voidedBy:"fixture",voidReason:"Tamat tempoh latihan"}});
        await expect(db.syntheticInvoiceVersion.update({where:{invoiceId:v1},data:{voidReason:"Sebab dipinda kemudian"}})).rejects.toThrow(/append-only/);
        await expect(db.syntheticInvoiceVersion.update({where:{invoiceId:v1},data:{voidedAt:null,voidReason:null}})).rejects.toThrow(/append-only/);
        await expect(receiptFor(v1)).rejects.toThrow(/active invoice version/);
        await expect(version(randomUUID(),2,v1,{amountSen:amount+1})).rejects.toThrow(/supersede/);
        expect(outcomes(await Promise.allSettled([version(randomUUID(),2,v1), version(randomUUID(),2,v1)]))).toEqual(["fulfilled","rejected"]);
        const v2 = (await db.syntheticInvoiceVersion.findFirstOrThrow({where:{submissionId:sub,version:2}})).invoiceId;
        // Void wins the race: the waiting receipt sees the void and fails.
        const pause = () => new Promise((resolve)=>setTimeout(resolve,300));
        const voidFirst = db.$transaction(async (tx)=>{
          await tx.syntheticInvoiceVersion.update({where:{invoiceId:v2},data:{voidedAt:new Date(),voidedBy:"fixture",voidReason:"Tamat tempoh latihan"}});
          await pause();
        });
        await pause();
        const lateReceipt = receiptFor(v2);
        await voidFirst;
        await expect(lateReceipt).rejects.toThrow(/active invoice version/);
        const v3 = randomUUID();
        await version(v3,3,v2);
        // Receipt wins the race: the waiting void sees the settlement and fails.
        const receiptFirst = db.$transaction(async (tx)=>{ await receiptFor(v3,tx); await pause(); });
        await pause();
        const lateVoid = db.syntheticInvoiceVersion.update({where:{invoiceId:v3},data:{voidedAt:new Date(),voidReason:"Batal lewat latihan"}});
        await receiptFirst;
        await expect(lateVoid).rejects.toThrow(/settled/);
        await expect(receiptFor(v3)).rejects.toThrow(); // one receipt per stage
        expect(await db.syntheticInvoiceVersion.count({where:{submissionId:sub,voidedAt:null}})).toBe(1);

        // Idempotent backfill from the audit chain: original voided, then reissued.
        const legacy = await clone(4000);
        const issuedMeta = (await db.auditLog.findFirstOrThrow({where:{target:id,action:"SYNTHETIC_PORTAL_INVOICE_ISSUED"}})).metadata as Record<string,unknown>;
        const [old, next] = [randomUUID(), randomUUID()];
        const at = (ms: number) => new Date(Date.UTC(2026,10,1) + ms);
        await db.auditLog.createMany({data:[
          {target:legacy,action:"SYNTHETIC_PORTAL_INVOICE_ISSUED",actorId:accountIdOf("ppsk"),activeRole:"PPSK",createdAt:at(0),
            metadata:{...issuedMeta,id:old,submissionId:legacy,expiresAt:at(60_000).getTime()}},
          {target:legacy,action:"SYNTHETIC_PORTAL_INVOICE_VOIDED",actorId:accountIdOf("ppsk"),activeRole:"PPSK",createdAt:at(120_000),
            metadata:{invoiceId:old,reason:"Tamat tempoh latihan",voidedAt:at(120_000).getTime()}},
          {target:legacy,action:"SYNTHETIC_PORTAL_INVOICE_ISSUED",actorId:accountIdOf("ppsk"),activeRole:"PPSK",createdAt:at(180_000),
            metadata:{...issuedMeta,id:next,submissionId:legacy,expiresAt:at(240_000).getTime()}},
        ]});
        const dry = await db.$transaction((tx)=>reconcileInvoiceVersions(tx,legacy,false));
        expect(dry).toMatchObject({missing:[{stage:1,version:1},{stage:1,version:2}],conflicts:[],added:0});
        const applied = await db.$transaction((tx)=>reconcileInvoiceVersions(tx,legacy,true));
        expect(applied.added).toBe(2);
        const rerun = await db.$transaction((tx)=>reconcileInvoiceVersions(tx,legacy,true));
        expect(rerun).toMatchObject({missing:[],voidsMissing:[],conflicts:[],added:0,voided:0});
        const rows = await db.syntheticInvoiceVersion.findMany({where:{submissionId:legacy},orderBy:{version:"asc"}});
        expect(rows.map(({invoiceId,replacesInvoiceId,source,voidReason})=>({invoiceId,replacesInvoiceId,source,voidReason}))).toEqual([
          {invoiceId:old,replacesInvoiceId:null,source:"BACKFILL",voidReason:"Tamat tempoh latihan"},
          {invoiceId:next,replacesInvoiceId:old,source:"BACKFILL",voidReason:null},
        ]);
        // A later void in the audit chain is reconciled; a row without source is reported.
        await db.auditLog.create({data:{target:legacy,action:"SYNTHETIC_PORTAL_INVOICE_VOIDED",actorId:accountIdOf("ppsk"),activeRole:"PPSK",
          metadata:{invoiceId:next,reason:"Tamat tempoh latihan kedua",voidedAt:Date.now()}}});
        expect((await db.$transaction((tx)=>reconcileInvoiceVersions(tx,legacy,true))).voided).toBe(1);
        await db.syntheticInvoiceVersion.create({data:{invoiceId:randomUUID(),submissionId:legacy,stage:2,version:1,amountSen:amount,issuedAt:new Date(),source:"LIVE"}});
        expect((await db.$transaction((tx)=>reconcileInvoiceVersions(tx,legacy,false))).conflicts).toEqual([{stage:2,version:1,reason:"NO_SOURCE"}]);
      }

      registeredTransfer: {
        // K10: transfer of a registered case. The source PPSK requests; a
        // different PPSK appointed in the destination district (with MFA)
        // accepts. The reference number, journal and SLA clocks are kept; the
        // invoice keeps its issuing district; blocked states are refused.
        const accountOf = (l: string) => kit.accounts.find((a) => a.label === l)!.id;
        const ppskSpt = await signIn("ppsk-spt");
        const original = await db.syntheticSubmission.findUniqueOrThrow({where:{id}});
        const completionEvents = await db.auditLog.findMany({where:{target:id,action:"SYNTHETIC_PORTAL_COMPLETION"},
          select:{action:true,actorId:true,activeRole:true,metadata:true,createdAt:true},orderBy:{createdAt:"asc"}});
        const intake = await db.auditLog.findMany({where:{target:id,action:{in:["SYNTHETIC_PORTAL_COMPLETE","SYNTHETIC_PORTAL_REGISTERED"]}},
          select:{action:true,actorId:true,activeRole:true,metadata:true,createdAt:true},orderBy:{createdAt:"asc"}});
        const versionOf = (action: string) => (completionEvents.find(({metadata})=>
          (metadata as {command:{action:string}}).command.action===action)!.metadata as {version:number}).version;
        // Each fixture case has its own draft: transfers follow the draft lineage.
        const fixture = async (upTo: number) => {
          const draftRow = await db.applicationDraft.create({data:{initiatedByUserId:accountOf("pemohon"),capacity:"INDIVIDUAL",
            officialApplicantUserId:accountOf("pemohon"),initiatorSnapshot:{},applicantSnapshot:{}}});
          const caseId = randomUUID();
          await db.syntheticSubmission.create({data:{...original,id:caseId,key:caseId,previousId:null,draftId:draftRow.id,
            snapshot:original.snapshot as Prisma.InputJsonValue}});
          await db.auditLog.createMany({data:[...intake,...completionEvents.filter(({metadata})=>
            (metadata as {version:number}).version<=upTo)].map((event)=>({...event,target:caseId,
            metadata:event.metadata===null ? undefined : event.metadata as Prisma.InputJsonValue}))});
          return caseId;
        };
        const offer = (caseId: string, headers: typeof owner, targetOfficerId = accountOf("ppsk-spt"), expectedVersion = 0) =>
          app.inject({method:"POST",url:root+"/case-transfers",headers,payload:{submissionId:caseId,expectedVersion,
            sourceDistrict:"SPU",targetDistrict:"SPT",targetOfficerId,reason:"Serah tugas kes berdaftar latihan"}});
        const moving = await fixture(0);
        // Stage-1 invoice issued and settled in SPU before the transfer.
        const invoiceId = randomUUID();
        await db.syntheticInvoiceVersion.create({data:{invoiceId,submissionId:moving,stage:1,version:1,amountSen:5000,
          issuedAt:new Date(),source:"LIVE",issuingDistrict:"SPU",issuedBy:accountOf("ppsk")}});
        await db.syntheticFinancialEntry.createMany({data:[
          {submissionId:moving,invoiceId,stage:1,event:"INVOICE",amountSen:5000},
          {submissionId:moving,invoiceId,stage:1,event:"RECEIPT",amountSen:5000}]});
        if (f06) {
          // The billing view replays audit events; the transfer fixture also
          // needs that trail alongside its version and financial entry rows.
          const source = await db.$transaction((tx) => legacyFirstPayment(tx, id));
          const paidInvoice = source.invoices.at(-1)!;
          const settlement = source.settlements[0];
          const mover = await db.syntheticSubmission.findUniqueOrThrow({ where: { id: moving } });
          expect(paidInvoice.amountSen).toBe(5000);
          expect(settlement.invoiceId).toBe(paidInvoice.id);
          await db.auditLog.createMany({ data: [
            { target: moving, action: "SYNTHETIC_PORTAL_INVOICE_ISSUED",
              actorId: accountOf("ppsk"), activeRole: "PPSK",
              metadata: { ...paidInvoice, id: invoiceId, submissionId: moving, caseId: mover.draftId } },
            { target: moving, action: "SYNTHETIC_PORTAL_INVOICE_SETTLED",
              actorId: accountOf("kewangan"), activeRole: "KEWANGAN",
              metadata: { ...settlement, invoiceId, eventId: invoiceId, providerReference: `SYNTHETIC-${invoiceId}` } },
          ] });
        }
        const flag = process.env.STAYLINK_SYNTHETIC_REGISTERED_TRANSFERS;
        process.env.STAYLINK_SYNTHETIC_CASE_TRANSFERS = "true";
        delete process.env.STAYLINK_SYNTHETIC_REGISTERED_TRANSFERS;
        try {
          const disabled = await offer(moving, ppsk);
          expect(disabled.statusCode).toBe(409);
          expect(disabled.body).toContain("berdaftar kekal");
          process.env.STAYLINK_SYNTHETIC_REGISTERED_TRANSFERS = "true";
          const recipients = await app.inject({url:root+"/case-transfers/officers?source=SPU&target=SPT&role=PPSK",headers:ppsk});
          expect(recipients.json().map(({id}:{id:string})=>id)).toEqual([accountOf("ppsk-spt")]);
          // Blocked states: closed, technical referral awaiting comments,
          // unsigned decision, pending financial adjustment.
          const blocked = async (caseId: string, text: string) => {
            const response = await offer(caseId, ppsk);
            expect(response.statusCode, response.body).toBe(409);
            expect(response.body).toContain(text);
          };
          await blocked(await fixture(Number.MAX_SAFE_INTEGER), "Gunakan proses buka semula");
          await blocked(await fixture(versionOf("REFER")), "Rujukan teknikal");
          await blocked(await fixture(versionOf("DECIDE")), "Keputusan belum");
          const receipt = await db.syntheticFinancialEntry.findFirstOrThrow({where:{submissionId:moving,event:"RECEIPT"}});
          const requestId = randomUUID();
          const adjustment = (step: 1 | 2 | 3, actor: string, event: string) => db.syntheticFinancialAdjustment.create({data:{
            receiptId:receipt.id,submissionId:moving,requestId,step,actorId:accountOf(actor),kind:"REFUND",event,amountSen:1000,reason:"Bayaran balik latihan"}});
          await adjustment(1,"pemohon","REQUESTED");
          await blocked(moving, "Pelarasan atau pengecualian");
          await adjustment(2,"kewangan","REVIEWED");
          await adjustment(3,"ppsk","REJECTED");
          // Recipient rules: a PIC, the requester, or a PPSK without verified MFA is refused.
          expect((await offer(moving, ppsk, accountOf("pic-spt"))).statusCode).toBe(409);
          expect((await offer(moving, ppsk, accountOf("ppsk"))).statusCode).toBe(403);
          await db.mfaFactor.update({where:{userId:accountOf("ppsk-spt")},data:{verified:false}});
          try { expect((await offer(moving, ppsk)).statusCode).toBe(409); }
          finally { await db.mfaFactor.update({where:{userId:accountOf("ppsk-spt")},data:{verified:true}}); }
          expect((await offer(moving, ppskSpt)).statusCode).toBe(403); // not appointed in the holding district
          const offered = await offer(moving, ppsk);
          expect(offered.statusCode, offered.body).toBe(200);
          expect(offered.json()).toMatchObject({phase:"REGISTERED",status:"PENDING",source_officer_id:accountOf("ppsk"),
            target_officer_id:accountOf("ppsk-spt"),requested_by:accountOf("ppsk")});
          const transferId = offered.json().id;
          if (f06) {
            checkpoints.transfer = transferId;
            checkpoints.moving = moving;
            const rejectedCase = await fixture(0);
            const rejectedOffer = await offer(rejectedCase, ppsk);
            expect(rejectedOffer.statusCode, rejectedOffer.body).toBe(200);
            checkpoints.rejectTransfer = rejectedOffer.json().id;
            checkpoints.rejectCase = rejectedCase;
            break registeredTransfer;
          }
          const decision = root + "/case-transfers/" + transferId + "/decision";
          const accept = (headers: typeof owner) => app.inject({method:"POST",url:decision,headers,
            payload:{version:1,action:"ACCEPT",reason:"Diterima oleh PPSK daerah sasaran"}});
          expect((await accept(spt)).statusCode).toBe(404);   // destination PIC cannot accept
          expect((await accept(ppsk)).statusCode).toBe(404);  // requester cannot accept
          // Authority revoked mid-transaction: the acceptance rolls back.
          const assignment = await db.userRoleAssignment.findFirstOrThrow({where:{userId:accountOf("ppsk-spt"),roleId:"PPSK",districtId:"SPT"}});
          expect(assignment.id).toMatch(/^[0-9a-f-]{36}$/);
          await db.$executeRawUnsafe(`CREATE FUNCTION team4_k10_revoke() RETURNS trigger LANGUAGE plpgsql AS $fn$
            BEGIN IF NEW.action = 'SYNTHETIC_CASE_TRANSFER_ACCEPTED' THEN
              UPDATE user_role_assignments SET "endsAt" = now() - interval '1 second' WHERE id = '${assignment.id}';
            END IF; RETURN NEW; END $fn$`);
          try {
            await db.$executeRaw`CREATE TRIGGER team4_k10_revoke AFTER INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION team4_k10_revoke()`;
            // The database-time recheck after the write refuses and rolls back.
            const revoked = await accept(ppskSpt);
            expect(revoked.statusCode).toBe(409);
            expect(revoked.body).toContain("PPSK penerima tiada pelantikan");
          } finally {
            await db.$executeRaw`DROP TRIGGER IF EXISTS team4_k10_revoke ON audit_logs`;
            await db.$executeRaw`DROP FUNCTION IF EXISTS team4_k10_revoke()`;
          }
          expect(await db.$queryRaw`SELECT status FROM synthetic_case_transfers WHERE id=${transferId}`).toEqual([{status:"PENDING"}]);
          expect((await db.userRoleAssignment.findUniqueOrThrow({where:{id:assignment.id}})).endsAt).toBeNull();
          const before = await db.$transaction(async (tx)=>({
            reference: (await tx.auditLog.findFirstOrThrow({where:{target:moving,action:"SYNTHETIC_PORTAL_REGISTERED"}})).metadata,
            journal: await tx.auditLog.count({where:{target:moving,action:"SYNTHETIC_PORTAL_COMPLETION"}}),
          }));
          const accepted = await accept(ppskSpt);
          expect(accepted.statusCode, accepted.body).toBe(200);
          expect(accepted.json()).toMatchObject({status:"ACCEPTED",phase:"REGISTERED"});
          expect(await db.$transaction((tx)=>caseDistrict(tx,moving))).toBe("SPT");
          expect(await db.$transaction((tx)=>caseDistrict(tx,id))).toBe("SPU");
          // Reference, journal (and so the SLA clocks it carries) are unchanged.
          expect((await db.auditLog.findFirstOrThrow({where:{target:moving,action:"SYNTHETIC_PORTAL_REGISTERED"}})).metadata).toEqual(before.reference);
          expect(await db.auditLog.count({where:{target:moving,action:"SYNTHETIC_PORTAL_COMPLETION"}})).toBe(before.journal);
          // The invoice keeps its issuing district.
          expect((await db.syntheticInvoiceVersion.findUniqueOrThrow({where:{invoiceId}})).issuingDistrict).toBe("SPU");
          await expect(db.$executeRaw`UPDATE synthetic_case_transfers SET phase='PRE_REGISTRATION' WHERE id=${transferId}`).rejects.toThrow();
          const inbox = await app.inject({url:root+"/case-transfers?area=SPT",headers:ppskSpt});
          expect(inbox.json().rows.find(({id:row}:{id:string})=>row===transferId)).toMatchObject({phase:"REGISTERED",current_owner:true});
          // Downstream: the SPU sandbox loses the case; the SPT sandbox serves it.
          const movingCompletion = root + "/completion/" + moving;
          expect((await app.inject({url:movingCompletion,headers:ppsk})).statusCode).toBe(404);
          expect((await app.inject({url:root+"/reviews/"+moving+"/billing",headers:ppsk})).statusCode).toBe(404);
          const previousDistrict = process.env.STAYLINK_SYNTHETIC_DISTRICT;
          process.env.STAYLINK_SYNTHETIC_DISTRICT = "SPT";
          const target = await buildApp();
          try {
            expect((await target.inject({url:movingCompletion,headers:ppskSpt})).statusCode).toBe(200);
            expect((await target.inject({url:movingCompletion,headers:spt})).statusCode).toBe(200);
            const bill = await target.inject({url:root+"/reviews/"+moving+"/billing",headers:ppskSpt});
            expect(bill.statusCode, bill.body).toBe(200);
            expect((await target.inject({url:movingCompletion,headers:ppsk})).statusCode).toBe(404);
            // A second registered transfer needs the current holder (SPT PPSK).
            const back = await target.inject({method:"POST",url:root+"/case-transfers",headers:ppsk,payload:{submissionId:moving,
              expectedVersion:1,sourceDistrict:"SPT",targetDistrict:"SPU",targetOfficerId:accountOf("ppsk-spt"),reason:"Cubaan tanpa kuasa"}});
            expect(back.statusCode).toBe(403);
          } finally {
            await target.close();
            if (previousDistrict === undefined) delete process.env.STAYLINK_SYNTHETIC_DISTRICT;
            else process.env.STAYLINK_SYNTHETIC_DISTRICT = previousDistrict;
          }
        } finally {
          if (flag === undefined) delete process.env.STAYLINK_SYNTHETIC_REGISTERED_TRANSFERS;
          else process.env.STAYLINK_SYNTHETIC_REGISTERED_TRANSFERS = flag;
        }
      }
      if (f06) {
        expect(Object.keys(checkpoints).sort()).toEqual([
          "moving", "rejectCase", "rejectTransfer", "reopen", "transfer", "waiver",
        ]);
        async function submitScenario(label: string, withRevision = false) {
          const scenario = kit.scenarios.find(({ id }) => id === label)!;
          const draftId = scenario.draftPath.split("/")[3];
          const url = root + "/drafts/" + draftId;
          const draftState = await app.inject({ url, headers: owner });
          expect(draftState.statusCode).toBe(200);
          const clean = await app.inject({
            method: "POST", url: url + "/evidence", headers: owner,
            payload: { version: draftState.json().draftVersion, verdict: "CLEAN" },
          });
          expect(clean.statusCode, clean.body).toBe(200);
          async function submit(previousId: string | null) {
            const { draftVersion, declaration, policyFingerprint } =
              (await app.inject({ url, headers: owner })).json();
            const submitted = await app.inject({
              method: "POST", url: url + "/submit", headers: owner,
              payload: { version: draftVersion, declarationVersion: declaration.version,
                policyFingerprint, accepted: true, key: randomUUID(), previousId },
            });
            expect(submitted.statusCode, submitted.body).toBe(200);
            return { id: submitted.json<{ id: string }>().id, draftVersion };
          }
          const original = await submit(null);
          if (!withRevision) return original.id;
          const returned = await app.inject({
            method: "POST", url: root + "/reviews/" + original.id, headers: pic,
            payload: { action: "REQUEST_CORRECTION", version: 1, reason: "Pembetulan sintetik WP02-F06." },
          });
          expect(returned.statusCode, returned.body).toBe(200);
          const edited = await app.inject({
            method: "PATCH", url: "/api/application-drafts/" + draftId, headers: owner,
            payload: { capacity: "INDIVIDUAL", version: original.draftVersion, notes: "Versi sintetik disemak." },
          });
          expect(edited.statusCode, edited.body).toBe(200);
          checkpoints.predecessor = original.id;
          return (await submit(original.id)).id;
        }
        checkpoints["district-spt"] = await submitScenario("district-spt");
        checkpoints["district-sps"] = await submitScenario("district-sps");
        checkpoints.revised = await submitScenario("multiple-units", true);
        const offered = await app.inject({
          method: "POST", url: root + "/case-transfers", headers: ppsk,
          payload: { submissionId: checkpoints.revised, expectedVersion: 0,
            sourceDistrict: "SPU", targetDistrict: "SPT",
            targetOfficerId: kit.accounts.find(({label}) => label === "pic-spt")!.id,
            reason: "Pindah serahan yang dibetulkan untuk latihan WP02-F06" },
        });
        expect(offered.statusCode, offered.body).toBe(200);
        expect(offered.json()).toMatchObject({ phase: "PRE_REGISTRATION", status: "PENDING" });
        checkpoints.picTransfer = offered.json().id;
        if (negativeControls) {
          const actor = (label: string, headers: typeof owner) => {
            const account = kit.accounts.find((item) => item.label === label)!;
            return { id: account.id, role: account.role, headers };
          };
          await verifyWp02NegativeControls(app, {
            waiver: checkpoints.waiver, reopen: checkpoints.reopen,
            companyDraft: kit.scenarios.find(({ id }) => id === "company-active")!.draftPath.split("/")[3],
          }, {
            supervisor: actor("ppsk", ppsk), finance: actor("kewangan", finance), records: actor("rekod", recordsOfficer),
            senior: actor("kewangan-kanan", seniorFinance), director: actor("pengarah", director),
            representative: actor("wakil", other),
          }, join(dirname(kitFile!), "wp02-f06-negative.json"));
          const protectedEvents = Object.values(authorityDenialActions);
          const mandatory = await db.auditLog.findMany({
            where: { action: { in: protectedEvents }, target: { in: [checkpoints.waiver, checkpoints.reopen] }, outcome: "DENIED" },
          });
          expect(mandatory).toEqual(expect.arrayContaining([
            expect.objectContaining({
              actorId: personaId("ppsk"), action: authorityDenialActions.K22, target: checkpoints.reopen,
              metadata: expect.objectContaining({ classification: "JUSTIFICATION_REQUIRED" }),
            }),
            ...protectedEvents.map((action) => expect.objectContaining({
              action, metadata: expect.objectContaining({ classification: "REVIEW_REQUIRED" }),
            })),
          ]));
          const shortJustification = await app.inject({
            method: "POST", url: root + "/completion/" + checkpoints.reopen + "/records", headers: ppsk,
            payload: { action: "REQUEST_EXCEPTIONAL_REOPEN", version: 0, reason: "Pendek" },
          });
          expect(shortJustification.statusCode).toBe(400);
          const auditAdmin = await signIn("pentadbir");
          const personalHistory = await app.inject({ url: "/api/audit", headers: ppsk });
          const restrictedHistory = await app.inject({ url: "/api/audit", headers: auditAdmin });
          expect(personalHistory.statusCode).toBe(200);
          expect(restrictedHistory.statusCode).toBe(200);
          expect(personalHistory.json().some(({ action }: { action: string }) =>
            protectedEvents.some((event) => event === action))).toBe(false);
          expect(restrictedHistory.json()).toEqual(expect.arrayContaining([
            expect.objectContaining({
              actorId: personaId("ppsk"), action: authorityDenialActions.K22, target: checkpoints.reopen,
              outcome: "DENIED", metadata: expect.objectContaining({ classification: "JUSTIFICATION_REQUIRED" }),
            }),
          ]));
        }
        await writeFile(join(dirname(kitFile!), "wp02-f06.json"),
          JSON.stringify({ ...checkpoints, registeredSpu: id }), { mode: 0o600, flag: "wx" });
      }
    } finally {
      await app.close();
      flags.forEach((key,index)=>{
        if (originalFlags[index]===undefined) delete process.env[key];
        else process.env[key]=originalFlags[index];
      });
    }
  },
  negativeControls ? 240_000 : 150_000,
);

afterAll(async () => {
  if (kitFile) await db.$disconnect();
});
