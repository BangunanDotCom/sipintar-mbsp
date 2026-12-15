// Contract: review, K10 case transfer and BKT attachment data operations
// behave identically on PostgreSQL and Oracle. Every test seeds its own
// synthetic officers, draft and submission INSIDE one transaction and rolls
// it back, so nothing is committed to the shared test databases.
// PostgreSQL runs when TEST_DATABASE_URL points at a migrated *_test database;
// Oracle runs only with ORACLE_LAB_OWNER_ENV/ORACLE_LAB_RUNTIME_ENV (isolated
// lab, 015 applied, runtime grants from scripts/oracle/lab.ts). Operations run
// through the least-privilege RUNTIME account; the owner account is used only
// to prove the guard trigger rejects a DELETE the runtime is not granted.
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parse } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SyntheticCoreTx, SyntheticStore } from "../apps/api/src/synthetic-store/types";

type Operator = { id: string; userId: string; activeRole: string; csrfHash: string };
type Seeded = {
  submissionId: string;
  draftId: string;
  applicant: string;
  ppsk: Operator;
  pic: Operator;
  ppskTarget: Operator;
};
type Harness = {
  store: SyntheticStore;
  /** PG: the same store; Oracle: the owner account (DELETE is not granted to runtime). */
  privileged: SyntheticStore;
  seed(tx: SyntheticCoreTx): Promise<Seeded>;
  /** Run one statement that must fail; the transaction stays usable. */
  failing(tx: SyntheticCoreTx, sql: string, binds: Record<string, string>): Promise<Error>;
  sql: {
    updateDecisionReason: string;
    reopenTransfer: string;
    deleteTransfer: string;
  };
  close(): Promise<void>;
};

const pdf = Buffer.from("%PDF-1.4\n% synthetic BKT contract\n%%EOF\n");
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const rollback = Error("contract rollback");

function contract(name: string, enabled: boolean, setup: () => Promise<Harness>) {
  describe.skipIf(!enabled)(`synthetic store review contract — ${name}`, () => {
    let h: Harness;
    let review: typeof import("../apps/api/src/synthetic-store/review");
    let transfers: typeof import("../apps/api/src/synthetic-case-transfers");
    beforeAll(async () => {
      review = await import("../apps/api/src/synthetic-store/review");
      transfers = await import("../apps/api/src/synthetic-case-transfers");
      h = await setup();
    }, 120_000);
    afterAll(async () => {
      await h?.close();
    });
    async function inRollback(fn: (tx: SyntheticCoreTx) => Promise<void>, store = h.store) {
      await expect(
        store.transaction(async (tx) => {
          await fn(tx);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    }
    const offer = (s: Seeded, version: number, phase: "PRE_REGISTRATION" | "REGISTERED" = "PRE_REGISTRATION") => ({
      phase,
      submissionId: s.submissionId,
      version,
      sourceDistrict: "SPU",
      targetDistrict: "SPT",
      sourceOfficerId: null,
      targetOfficerId: phase === "REGISTERED" ? s.ppskTarget.userId : s.pic.userId,
      requestedBy: s.ppsk.userId,
      reason: "Serahan latihan kontrak.",
    });
    const scope = (s: Seeded, who: "ppsk" | "pic") =>
      who === "ppsk"
        ? { userId: s.ppsk.userId, district: "SPU", role: "PPSK" as const, baselineAssignment: true, transfersEnabled: true }
        : { userId: s.pic.userId, district: "SPT", role: "PIC_KAWASAN" as const, baselineAssignment: false, transfersEnabled: true };

    it("reads the live submission, review events, history and the assignment-scoped review page", async () => {
      await inRollback(async (tx) => {
        const s = await h.seed(tx);
        const data = review.reviewData(tx);
        const row = await data.review.current(s.submissionId);
        expect(row).toMatchObject({
          id: s.submissionId,
          draftId: s.draftId,
          actorId: s.applicant,
          policyVersion: "SYNTHETIC-CONTRACT",
          snapshot: { districtId: "SPU", capacity: "INDIVIDUAL" },
        });
        expect(await data.review.training(s.submissionId, true)).toMatchObject({ id: s.submissionId });
        expect(await data.review.current(randomUUID())).toBeNull();
        expect(await data.routing.caseDistrict(s.submissionId)).toBe("SPU");
        expect(await tx.submissions.lock(s.submissionId, "SPU")).toBe(true);
        expect(await tx.submissions.lock(s.submissionId, "SPT")).toBe(false);
        await data.routing.lockCaseDraft(s.submissionId);
        const search = s.submissionId.slice(0, 8);
        const page = (view: "all" | "submitted" | "complete", who: "ppsk" | "pic" = "ppsk") =>
          data.review.page(scope(s, who), { view, search, cursor: null, limit: 21 });
        expect((await page("submitted")).map(({ id }) => id)).toContain(s.submissionId);
        expect((await page("complete")).map(({ id }) => id)).not.toContain(s.submissionId);
        expect((await page("all", "pic")).map(({ id }) => id)).not.toContain(s.submissionId);
        expect(await data.routing.assignment(s.submissionId, s.ppsk.userId, scope(s, "ppsk"))).toEqual({
          district: "SPU",
          moved: false,
        });
        // The applicant never reviews their own case.
        expect(await data.routing.assignment(s.submissionId, s.applicant, scope(s, "ppsk"))).toBeUndefined();
        await tx.audit.append({
          actorId: s.pic.userId,
          activeRole: "PIC_KAWASAN",
          action: review.reviewActions.complete,
          target: s.submissionId,
          metadata: { version: 1 },
        });
        await tx.audit.append({
          actorId: s.pic.userId,
          activeRole: "PIC_KAWASAN",
          action: "SYNTHETIC_PRECHECK_RECORDED",
          target: s.submissionId,
          metadata: { version: 1, result: { source: "MANUAL" } },
        });
        expect(await data.review.events([s.submissionId])).toEqual([
          { target: s.submissionId, action: review.reviewActions.complete, actorId: s.pic.userId, metadata: { version: 1 } },
        ]);
        expect(await data.review.history(s.submissionId, "SYNTHETIC_PRECHECK_RECORDED", 20)).toEqual([
          expect.objectContaining({ metadata: { version: 1, result: { source: "MANUAL" } }, createdAt: expect.any(Date) }),
        ]);
        expect((await page("complete")).map(({ id }) => id)).toContain(s.submissionId);
        expect((await page("submitted")).map(({ id }) => id)).not.toContain(s.submissionId);
        expect(await data.review.evidence([randomUUID()])).toEqual([]);
        await data.review.lockEvidence(s.draftId);
        await data.review.notify({ userId: s.applicant, type: "SYNTHETIC_REVIEW", title: "Kontrak", message: "Mesej kontrak." });
      });
    });

    it("proposes, rejects and accepts transfers with versions and one pending offer", async () => {
      await inRollback(async (tx) => {
        const s = await h.seed(tx);
        const t = review.reviewData(tx).transfers;
        expect(await t.latest(s.submissionId, false)).toBeUndefined();
        const first = await t.insert(offer(s, 1));
        expect(first).toMatchObject({
          phase: "PRE_REGISTRATION",
          submission_id: s.submissionId,
          version: 1,
          status: "PENDING",
          source_officer_id: null,
          resolved_at: null,
          decision_reason: null,
        });
        expect(first.requested_at).toBeInstanceOf(Date);
        // One PENDING offer per submission; versions are unique.
        const pending = await h.failing(tx, "INSERT_SECOND_PENDING", { submissionId: s.submissionId, ...ids(s) });
        expect(pending.message).toMatch(/one_pending/i);
        expect(await t.latest(s.submissionId, true)).toMatchObject({ id: first.id, version: 1, status: "PENDING" });
        const rejected = await t.resolve(first.id, "REJECTED", "Penerima tidak sesuai.");
        expect(rejected).toMatchObject({ status: "REJECTED", decision_reason: "Penerima tidak sesuai." });
        expect(rejected!.resolved_at).toBeInstanceOf(Date);
        // A resolved offer cannot be decided again.
        expect(await t.resolve(first.id, "ACCEPTED", "Cuba semula keputusan.")).toBeUndefined();
        const second = await t.insert(offer(s, 2));
        expect(second.version).toBe(2);
        expect(await t.latestAccepted(s.draftId)).toBeUndefined();
        const accepted = await t.resolve(second.id, "ACCEPTED", "Diterima oleh PIC sasaran.");
        expect(accepted).toMatchObject({ id: second.id, status: "ACCEPTED", target_district: "SPT" });
        expect(await t.latest(s.submissionId, true)).toMatchObject({ id: second.id, version: 2, status: "ACCEPTED" });
        expect(await t.latestAccepted(s.draftId)).toEqual({ target_district: "SPT", target_officer_id: s.pic.userId });
        expect(await t.find(first.id)).toMatchObject({ status: "REJECTED", version: 1 });
        expect(await t.find(randomUUID())).toBeUndefined();
      });
    });

    it("moves review authority to the target district and enforces target appointment and K15 scope", async () => {
      await inRollback(async (tx) => {
        const s = await h.seed(tx);
        const data = review.reviewData(tx);
        const t = data.transfers;
        // K10 recipients: appointed only in the target district; PPSK also needs MFA.
        expect(await t.eligible(s.pic.userId, "SPT", "PIC_KAWASAN")).toBe(true);
        expect(await t.eligible(s.pic.userId, "SPU", "PIC_KAWASAN")).toBe(false);
        expect(await t.eligible(s.pic.userId, "SPT", "PPSK")).toBe(false);
        expect(await t.eligible(s.ppskTarget.userId, "SPT", "PPSK")).toBe(true);
        expect(await t.eligible(s.ppsk.userId, "SPT", "PPSK")).toBe(false);
        const now = await tx.now();
        const recipients = await t.recipients({ self: s.ppsk.userId, role: "PIC_KAWASAN", target: "SPT", now });
        expect(recipients.map(({ id }) => id)).toContain(s.pic.userId);
        expect(recipients.map(({ id }) => id)).not.toContain(s.ppsk.userId);
        const ppskRecipients = await t.recipients({ self: s.ppsk.userId, role: "PPSK", target: "SPT", now });
        expect(ppskRecipients.map(({ id }) => id)).toContain(s.ppskTarget.userId);
        expect(ppskRecipients.map(({ id }) => id)).not.toContain(s.pic.userId);
        await t.lockAssignments(s.pic.userId, "PIC_KAWASAN");
        const created = await t.insert(offer(s, 1));
        // The accepting PIC acts only within the target district (K15 scope).
        await tx.assertStaffAuthority(s.pic, "areas.read", { district: "SPT", allowGlobal: false });
        await expect(
          tx.assertStaffAuthority(s.pic, "areas.read", { district: "SPU", allowGlobal: false }),
        ).rejects.toMatchObject({ statusCode: 403 });
        const offered = await transfers.listCaseTransfers(tx, s.pic, "SPT");
        expect(offered.rows.find(({ id }) => id === created.id)).toMatchObject({
          status: "PENDING",
          current_owner: false,
          stale: false,
          overdue: false,
        });
        await expect(transfers.listCaseTransfers(tx, s.pic, "SPU")).rejects.toMatchObject({ statusCode: 403 });
        await t.resolve(created.id, "ACCEPTED", "Diterima oleh PIC sasaran.");
        expect(await data.routing.caseDistrict(s.submissionId)).toBe("SPT");
        expect(await data.routing.assignment(s.submissionId, s.pic.userId, scope(s, "pic"))).toEqual({
          district: "SPT",
          moved: true,
        });
        // The source district loses the case once the transfer is accepted.
        expect(await data.routing.assignment(s.submissionId, s.ppsk.userId, scope(s, "ppsk"))).toBeUndefined();
        expect(await data.routing.assignment(s.submissionId, s.pic.userId, { ...scope(s, "pic"), transfersEnabled: false })).toBeUndefined();
        const search = s.submissionId.slice(0, 8);
        expect(
          (await data.review.page(scope(s, "pic"), { view: "all", search, cursor: null, limit: 21 })).map(({ id }) => id),
        ).toContain(s.submissionId);
        const mine = await transfers.listCaseTransfers(tx, s.pic, "SPT");
        expect(mine.rows.find(({ id }) => id === created.id)).toMatchObject({ status: "ACCEPTED", current_owner: true });
        const source = await transfers.listCaseTransfers(tx, s.ppsk, "SPU");
        expect(source.rows.map(({ id }) => id)).toContain(created.id);
        expect((await transfers.listCaseTransfers(tx, s.ppsk, "SPU")).rows.length).toBeGreaterThan(0);
        await expect(transfers.listCaseTransfers(tx, s.ppsk, "SPS")).rejects.toMatchObject({ statusCode: 403 });
        const officers = await transfers.listTransferRecipients(tx, s.ppsk, { source: "SPU", target: "SPT", role: "PIC_KAWASAN" });
        expect(officers.map(({ id }) => id)).toContain(s.pic.userId);
        await expect(
          transfers.listTransferRecipients(tx, s.ppsk, { source: "SPT", target: "SPU", role: "PIC_KAWASAN" }),
        ).rejects.toMatchObject({ statusCode: 403 });
      });
    });

    it("rejects a missing permission, a wrong CSRF hash and the wrong district", async () => {
      await inRollback(async (tx) => {
        const s = await h.seed(tx);
        await expect(tx.assertStaffAuthority(s.ppsk, "finance.waiver.approve")).rejects.toMatchObject({ statusCode: 403 });
        await expect(
          tx.assertStaffAuthority({ ...s.ppsk, csrfHash: "0".repeat(64) }, "areas.read", { district: "SPU", allowGlobal: false }),
        ).rejects.toMatchObject({ statusCode: 403 });
        await expect(
          tx.assertStaffAuthority(s.ppsk, "areas.read", { district: "SPT", allowGlobal: false }),
        ).rejects.toMatchObject({ statusCode: 403 });
        await tx.assertStaffAuthority(s.ppsk, "areas.read", { district: "SPU", allowGlobal: false });
      });
    });

    it("keeps resolved transfers immutable (guard trigger) and refuses deletes", async () => {
      await inRollback(async (tx) => {
        const s = await h.seed(tx);
        const t = review.reviewData(tx).transfers;
        const created = await t.insert(offer(s, 1));
        await t.resolve(created.id, "ACCEPTED", "Diterima oleh PIC sasaran.");
        const changed = await h.failing(tx, h.sql.updateDecisionReason, { id: created.id });
        expect(changed.message).toMatch(/immutable|ORA-20028/i);
        const reopened = await h.failing(tx, h.sql.reopenTransfer, { id: created.id });
        expect(reopened.message).toMatch(/immutable|ORA-20028/i);
        // The application account cannot delete history (PG trigger; Oracle: no DELETE grant, ORA-41900/01031).
        const removed = await h.failing(tx, h.sql.deleteTransfer, { id: created.id });
        expect(removed.message).toMatch(/immutable|ORA-01031|ORA-41900/i);
        expect(await t.find(created.id)).toMatchObject({ status: "ACCEPTED", decision_reason: "Diterima oleh PIC sasaran." });
      });
      // DELETE: refused by the trigger even for the owner (runtime has no DELETE grant).
      await inRollback(async (tx) => {
        const s = await h.seed(tx);
        const created = await review.reviewData(tx).transfers.insert(offer(s, 1));
        const deleted = await h.failing(tx, h.sql.deleteTransfer, { id: created.id });
        expect(deleted.message).toMatch(/immutable|ORA-20028/i);
        expect(await review.reviewData(tx).transfers.find(created.id)).toMatchObject({ id: created.id });
      }, h.privileged);
    });

    it("adds, supersedes, lists and binds BKT attachments within the submission scope", async () => {
      await inRollback(async (tx) => {
        const s = await h.seed(tx);
        const other = await h.seed(tx);
        const bkt = review.reviewData(tx).bkt;
        // District scope of the case (the BKT routes reach it via the completion lock).
        expect(await tx.submissions.lock(s.submissionId, "SPU")).toBe(true);
        expect(await tx.submissions.lock(s.submissionId, "SPS")).toBe(false);
        await bkt.lockCurrent(s.submissionId);
        expect(await bkt.currentInSlot(s.submissionId, 1)).toBeNull();
        const first = await bkt.create({
          submissionId: s.submissionId, slot: 1, version: 1, fileName: "lampiran-1.pdf",
          content: pdf, sha256: sha(pdf), uploadedBy: s.ppsk.userId,
        });
        expect(first).toMatchObject({ version: 1, scanStatus: "PENDING" });
        const v1 = await bkt.currentInSlot(s.submissionId, 1);
        expect(v1).toMatchObject({ id: first.id, slot: 1, version: 1, byteSize: pdf.length, sha256: sha(pdf), supersededAt: null, mimeType: "application/pdf" });
        expect(Buffer.from((await bkt.content(first.id))!)).toEqual(pdf);
        const at = await tx.now();
        await bkt.supersede(first.id, at);
        const second = await bkt.create({
          submissionId: s.submissionId, slot: 1, version: 2, fileName: "lampiran-2.pdf",
          content: pdf, sha256: sha(pdf), uploadedBy: s.ppsk.userId,
        });
        expect((await bkt.current(s.submissionId)).map(({ id }) => id)).toEqual([second.id]);
        expect((await bkt.history(s.submissionId)).map(({ id, version }) => [id, version])).toEqual([
          [second.id, 2],
          [first.id, 1],
        ]);
        expect(await bkt.find(s.submissionId, first.id)).toBeNull();
        expect(await bkt.find(s.submissionId, second.id)).toMatchObject({ id: second.id });
        // Another case never sees this attachment.
        expect(await bkt.find(other.submissionId, second.id)).toBeNull();
        expect(await bkt.history(other.submissionId)).toEqual([]);
        await bkt.bind(s.submissionId, 1, [second.id]);
        expect(await bkt.bindings(s.submissionId, 100)).toEqual([{ paperVersion: 1, attachmentId: second.id }]);
        expect(await bkt.bindings(other.submissionId, 100)).toEqual([]);
        // A superseded version is history: it cannot be superseded again.
        const resupersede = await h.failing(tx, "RESUPERSEDE_ATTACHMENT", { id: first.id });
        expect(resupersede.message).toMatch(/immutable evidence identity|ORA-20012/i);
      });
    });

    it("rolls back transfers, attachments and audit rows together", async () => {
      let submissionId = "";
      let draftId = "";
      await inRollback(async (tx) => {
        const s = await h.seed(tx);
        ({ submissionId, draftId } = s);
        const data = review.reviewData(tx);
        await data.transfers.insert(offer(s, 1));
        await data.bkt.create({
          submissionId, slot: 2, version: 1, fileName: "lampiran-rb.pdf",
          content: pdf, sha256: sha(pdf), uploadedBy: s.ppsk.userId,
        });
        await tx.audit.append({ actorId: s.ppsk.userId, activeRole: "PPSK", action: "SYNTHETIC_CASE_TRANSFER_OFFERED", target: submissionId });
      });
      await h.store.transaction(async (tx) => {
        const data = review.reviewData(tx);
        expect(await data.review.current(submissionId)).toBeNull();
        expect(await data.transfers.latest(submissionId, false)).toBeUndefined();
        expect(await data.transfers.latestAccepted(draftId)).toBeUndefined();
        expect(await data.bkt.history(submissionId)).toEqual([]);
        expect(await tx.audit.list(submissionId, ["SYNTHETIC_CASE_TRANSFER_OFFERED"], 5)).toEqual([]);
      });
    });
  });
}

function ids(s: Seeded) {
  return { target: s.pic.userId, requester: s.ppsk.userId, transferId: randomUUID() };
}

const snapshot = JSON.stringify({ districtId: "SPU", capacity: "INDIVIDUAL", companyId: null, units: [], floors: [], evidence: [] });
const newOperator = (userId: string, activeRole: string): Operator => ({
  id: createHash("sha256").update(randomUUID()).digest("hex"),
  userId,
  activeRole,
  csrfHash: createHash("sha256").update(randomUUID()).digest("hex"),
});

// ------------------------------------------------------------- PostgreSQL
const pgUrl = process.env.TEST_DATABASE_URL ?? "";
const pgEnabled = pgUrl !== "" && /_test$/.test(new URL(pgUrl).pathname);
contract("postgres", pgEnabled, async () => {
  const { postgresCoreStore } = await import("../apps/api/src/synthetic-store/postgres");
  const { requirePg } = await import("../apps/api/src/synthetic-store/pg-only");
  const statements: Record<string, string> = {
    INSERT_SECOND_PENDING: `INSERT INTO synthetic_case_transfers
      (id,submission_id,version,source_district,target_district,target_officer_id,requested_by,reason)
      VALUES ($transferId,$submissionId,2,'SPU','SPT',$target,$requester,'Tawaran kedua kontrak.')`,
    UPDATE_DECISION_REASON: `UPDATE synthetic_case_transfers SET decision_reason='Ubah sejarah kontrak.' WHERE id=$id`,
    REOPEN_TRANSFER: `UPDATE synthetic_case_transfers SET status='PENDING',resolved_at=NULL,decision_reason=NULL WHERE id=$id`,
    DELETE_TRANSFER: `DELETE FROM synthetic_case_transfers WHERE id=$id`,
    RESUPERSEDE_ATTACHMENT: `UPDATE bkt_attachments SET "supersededAt"=clock_timestamp() WHERE id=$id`,
  };
  async function seed(tx: SyntheticCoreTx): Promise<Seeded> {
    const pg = requirePg(tx, "contract");
    const user = async (kind: "OFFICER" | "APPLICANT") => {
      const id = randomUUID();
      await pg.user.create({
        data: { id, name: "Kontrak Semakan Sintetik", email: `review-contract-${id}@example.test`, phone: "0100000000", kind, emailVerified: true },
      });
      return id;
    };
    const officer = async (roleId: string, districtId: string, mfa: boolean) => {
      const userId = await user("OFFICER");
      await pg.userRoleAssignment.create({ data: { userId, roleId, districtId, reference: "REVIEW CONTRACT" } });
      const operator = newOperator(userId, roleId);
      await pg.session.create({
        data: { id: operator.id, userId, activeRole: roleId, mfaVerified: true, csrfHash: operator.csrfHash, expiresAt: new Date(Date.now() + 3_600_000) },
      });
      if (mfa) await pg.mfaFactor.create({ data: { userId, encryptedSecret: "synthetic-contract", verified: true } });
      return operator;
    };
    const applicant = await user("APPLICANT");
    const draftId = randomUUID();
    await pg.applicationDraft.create({
      data: { id: draftId, initiatedByUserId: applicant, capacity: "INDIVIDUAL", officialApplicantUserId: applicant, initiatorSnapshot: {}, applicantSnapshot: {} },
    });
    const submissionId = randomUUID();
    await pg.syntheticSubmission.create({
      data: {
        id: submissionId, draftId, draftVersion: 1, key: randomUUID(), actorId: applicant,
        declarationVersion: "CONTRACT", policyVersion: "SYNTHETIC-CONTRACT", snapshot: JSON.parse(snapshot),
      },
    });
    return {
      submissionId,
      draftId,
      applicant,
      ppsk: await officer("PPSK", "SPU", true),
      pic: await officer("PIC_KAWASAN", "SPT", false),
      ppskTarget: await officer("PPSK", "SPT", true),
    };
  }
  return {
    store: postgresCoreStore,
    privileged: postgresCoreStore,
    seed,
    async failing(tx, key, binds) {
      const pg = requirePg(tx, "contract");
      const names: string[] = [];
      const sql = (statements[key] ?? key).replace(/\$([a-zA-Z]+)/g, (_, name: string) => {
        if (!(name in binds)) throw Error(`Missing bind ${name}`);
        if (!names.includes(name)) names.push(name);
        return `$${names.indexOf(name) + 1}`;
      });
      await pg.$executeRawUnsafe("SAVEPOINT review_contract");
      try {
        await pg.$executeRawUnsafe(sql, ...names.map((name) => binds[name]));
      } catch (error) {
        await pg.$executeRawUnsafe("ROLLBACK TO SAVEPOINT review_contract");
        return error as Error;
      }
      throw Error(`Statement unexpectedly succeeded: ${key}`);
    },
    sql: {
      updateDecisionReason: "UPDATE_DECISION_REASON",
      reopenTransfer: "REOPEN_TRANSFER",
      deleteTransfer: "DELETE_TRANSFER",
    },
    close: async () => {},
  };
});

// ----------------------------------------------------------------- Oracle
const ownerFile = process.env.ORACLE_LAB_OWNER_ENV;
const runtimeFile = process.env.ORACLE_LAB_RUNTIME_ENV;
contract("oracle", Boolean(ownerFile && runtimeFile), async () => {
  const { oracleConfig } = await import("../apps/api/src/oracle/config");
  const { createOraclePool } = await import("../apps/api/src/oracle/pool");
  const { oracleReviewStore } = await import("../apps/api/src/synthetic-store/review");
  const { requireOracle } = await import("../apps/api/src/synthetic-store/pg-only");
  const oracledb = (await import("oracledb")).default;
  const owner = await createOraclePool(oracleConfig(parse(await readFile(ownerFile!)), "install"));
  const runtime = await createOraclePool(oracleConfig(parse(await readFile(runtimeFile!)), "runtime"));
  const o = runtime.owner;
  const statements: Record<string, string> = {
    INSERT_SECOND_PENDING: `INSERT INTO ${o}.STL_SYNTH_CASE_TRANSFERS
      (ID,SUBMISSION_ID,VERSION,SOURCE_DISTRICT,TARGET_DISTRICT,TARGET_OFFICER_ID,REQUESTED_BY,REASON)
      VALUES (:transferId,:submissionId,2,'SPU','SPT',:target,:requester,'Tawaran kedua kontrak.')`,
    UPDATE_DECISION_REASON: `UPDATE ${o}.STL_SYNTH_CASE_TRANSFERS SET DECISION_REASON='Ubah sejarah kontrak.' WHERE ID=:id`,
    REOPEN_TRANSFER: `UPDATE ${o}.STL_SYNTH_CASE_TRANSFERS SET STATUS='PENDING',RESOLVED_AT=NULL,DECISION_REASON=NULL WHERE ID=:id`,
    DELETE_TRANSFER: `DELETE FROM ${o}.STL_SYNTH_CASE_TRANSFERS WHERE ID=:id`,
    RESUPERSEDE_ATTACHMENT: `UPDATE ${o}.STL_BKT_ATTACHMENTS SET SUPERSEDED_AT=SYSTIMESTAMP WHERE ID=:id`,
  };
  async function seed(tx: SyntheticCoreTx): Promise<Seeded> {
    const connection = requireOracle(tx);
    const run = (sql: string, binds: Record<string, unknown>) =>
      connection.execute(sql, binds as never);
    const user = async (kind: "OFFICER" | "APPLICANT") => {
      const id = randomUUID();
      await run(
        `INSERT INTO ${o}.STL_USERS (ID,NAME,EMAIL,PHONE,KIND,EMAIL_VERIFIED,UPDATED_AT)
         VALUES (:id,'Kontrak Semakan Sintetik',:email,'0100000000',:kind,1,SYSTIMESTAMP)`,
        { id, email: `review-contract-${id}@example.test`, kind },
      );
      return id;
    };
    const officer = async (roleId: string, districtId: string, mfa: boolean) => {
      const userId = await user("OFFICER");
      await run(
        `INSERT INTO ${o}.STL_USER_ROLE_ASSIGNMENTS (ID,USER_ID,ROLE_ID,DISTRICT_ID,REFERENCE)
         VALUES (:id,:userId,:roleId,:districtId,'REVIEW CONTRACT')`,
        { id: randomUUID(), userId, roleId, districtId },
      );
      const operator = newOperator(userId, roleId);
      await run(
        `INSERT INTO ${o}.STL_SESSIONS (ID,USER_ID,ACTIVE_ROLE,MFA_VERIFIED,CSRF_HASH,EXPIRES_AT)
         VALUES (:id,:userId,:roleId,1,:csrf,SYSTIMESTAMP + INTERVAL '1' HOUR)`,
        { id: operator.id, userId, roleId, csrf: operator.csrfHash },
      );
      if (mfa)
        await run(
          `INSERT INTO ${o}.STL_MFA_FACTORS (ID,USER_ID,ENCRYPTED_SECRET,VERIFIED) VALUES (:id,:userId,'synthetic-contract',1)`,
          { id: randomUUID(), userId },
        );
      return operator;
    };
    const applicant = await user("APPLICANT");
    const draftId = randomUUID();
    await run(
      `INSERT INTO ${o}.STL_APPLICATION_DRAFTS
         (ID,INITIATED_BY_USER_ID,CAPACITY,OFFICIAL_APPLICANT_USER_ID,INITIATOR_SNAPSHOT,APPLICANT_SNAPSHOT,UPDATED_AT)
       VALUES (:id,:applicant,'INDIVIDUAL',:applicant,'{}','{}',SYSTIMESTAMP)`,
      { id: draftId, applicant },
    );
    const submissionId = randomUUID();
    await run(
      `INSERT INTO ${o}.STL_SYNTHETIC_SUBMISSIONS
         (ID,DRAFT_ID,DRAFT_VERSION,KEY,ACTOR_ID,DECLARATION_VERSION,POLICY_VERSION,SNAPSHOT)
       VALUES (:id,:draftId,1,:key,:applicant,'CONTRACT','SYNTHETIC-CONTRACT',:snapshot)`,
      { id: submissionId, draftId, key: randomUUID(), applicant, snapshot: { val: snapshot, type: oracledb.CLOB } },
    );
    return {
      submissionId,
      draftId,
      applicant,
      ppsk: await officer("PPSK", "SPU", true),
      pic: await officer("PIC_KAWASAN", "SPT", false),
      ppskTarget: await officer("PPSK", "SPT", true),
    };
  }
  return {
    store: oracleReviewStore(runtime) as SyntheticStore,
    privileged: oracleReviewStore(owner) as SyntheticStore,
    seed,
    async failing(tx, key, binds) {
      const connection = requireOracle(tx);
      const sql = statements[key] ?? key;
      const used = Object.fromEntries(Object.entries(binds).filter(([name]) => sql.includes(":" + name)));
      await connection.execute("SAVEPOINT REVIEW_CONTRACT");
      try {
        await connection.execute(sql, used);
      } catch (error) {
        await connection.execute("ROLLBACK TO SAVEPOINT REVIEW_CONTRACT");
        return error as Error;
      }
      throw Error(`Statement unexpectedly succeeded: ${key}`);
    },
    sql: {
      updateDecisionReason: "UPDATE_DECISION_REASON",
      reopenTransfer: "REOPEN_TRANSFER",
      deleteTransfer: "DELETE_TRANSFER",
    },
    async close() {
      await runtime.close();
      await owner.close();
    },
  };
});
