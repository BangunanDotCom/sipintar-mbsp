// Contract: completion / records data access (K03, K04, K12, K13, K22) behaves
// identically on PostgreSQL and Oracle. Every case runs inside a store
// transaction that is rolled back, so the shared test databases keep no rows.
// PostgreSQL runs when TEST_DATABASE_URL points at a migrated *_test database;
// Oracle runs only with ORACLE_LAB_OWNER_ENV/ORACLE_LAB_RUNTIME_ENV (isolated
// lab) and exercises the operations through the least-privilege RUNTIME user.
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parse } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyCompletion,
  completionState,
  technicalReferralDeadline,
  type CompletionCommand,
  type CompletionRole,
} from "../packages/shared/src/synthetic-completion";
import { completionEvent } from "../packages/shared/src/synthetic-completion-contract";
import { completionMetadataBytes } from "../apps/api/src/oracle-lab/synthetic-completion-journal";
import {
  assertCompletionAppendBudget,
  replayCompletion,
} from "../apps/api/src/synthetic-completion-journal";
import { syntheticRecordOverlay } from "../apps/api/src/synthetic-record-overlay";
import { createReopenedDraft, getReopenSuccessor } from "../apps/api/src/synthetic-record-reopen";
import { completionData } from "../apps/api/src/synthetic-store/completion";
import type { SyntheticCoreTx, SyntheticStore } from "../apps/api/src/synthetic-store/types";

type Tx = SyntheticCoreTx;
type Seeded = { submissionId: string; draftId: string; applicantId: string };
type Fixture = {
  operator: { id: string; userId: string; activeRole: string; csrfHash: string };
  district: string;
  otherDistrict: string;
  /** Insert an INDIVIDUAL draft and its synthetic submission in `district`, inside tx. */
  seed(tx: Tx, district: string): Promise<Seeded>;
  notificationCount(tx: Tx, userId: string): Promise<number>;
  /** A raw UPDATE or DELETE attempt on an append-only reopen link. */
  tamperLink(tx: Tx, submissionId: string, kind: "update" | "delete"): Promise<unknown>;
  cleanup(): Promise<void>;
};

const rollback = () => Object.assign(Error("contract rollback"), { contractRollback: true });
async function rolledBack<T>(store: SyntheticStore, run: (tx: Tx) => Promise<T>) {
  const marker = rollback();
  let result: T | undefined;
  await expect(
    store.transaction(async (tx) => {
      result = await run(tx);
      throw marker;
    }),
  ).rejects.toBe(marker);
  return result as T;
}

const unitId = "9a9bf093-e801-4135-a615-cc6ee6f89f02";
const floorId = "a78c8455-e65f-4c0b-afff-21f25d270bf1";
const scopes = [{ unitId, floorId }];
const actors: Partial<Record<CompletionRole, string>> = {
  PIC_KAWASAN: randomUUID(),
  URUS_SETIA_JK: randomUUID(),
  PEGAWAI_PENANDATANGAN: randomUUID(),
};

/** K04 decision, return, substantive correction, re-endorsement and signature. */
function decisionJournal() {
  const now = Date.UTC(2026, 7, 31, 4);
  const after = technicalReferralDeadline(now) + 1;
  const decision = (outcome: "SK" | "SKB", extra = {}) => ({ unitId, floorId, outcome, reason: "Keputusan latihan", ...extra });
  const steps: [CompletionCommand, CompletionRole, number][] = [
    [{ action: "REFER" }, "PIC_KAWASAN", now],
    [{ action: "SUBMIT_PAPER", summary: "KP latihan" }, "PIC_KAWASAN", after],
    [{ action: "DECIDE", decisions: [decision("SK")] }, "URUS_SETIA_JK", after],
    [{ action: "RETURN_DECISION", reason: "Pembetulan diperlukan" }, "PEGAWAI_PENANDATANGAN", after + 1],
    [
      { action: "AMEND_DECISION", reason: "Pindaan substantif", decisions: [decision("SKB", { conditionUntil: "2026-12-31" })] },
      "URUS_SETIA_JK",
      after + 2,
    ],
    [{ action: "ENDORSE_DECISION", minute: "Minit JK latihan" }, "URUS_SETIA_JK", after + 3],
    [{ action: "SIGN" }, "PEGAWAI_PENANDATANGAN", after + 4],
  ];
  let state = completionState();
  const events = steps.map(([command, role, timestamp]) => {
    state = applyCompletion(state, command, {
      scopes, role, actorId: actors[role]!, now: timestamp, feeSen: null, firstPaid: true,
    }).state;
    return {
      actorId: actors[role]!,
      activeRole: role,
      metadata: { version: state.version, timestamp, firstPaid: true, feeSen: null, command },
    };
  });
  return { events, state };
}

function contract(name: string, enabled: boolean, setup: () => Promise<{ store: SyntheticStore; fixture: Fixture }>) {
  describe.skipIf(!enabled)(`synthetic store completion contract — ${name}`, () => {
    let store: SyntheticStore;
    let fixture: Fixture;
    beforeAll(async () => {
      ({ store, fixture } = await setup());
    }, 120_000);
    afterAll(async () => {
      await fixture?.cleanup();
    });

    it("appends the decision, return, correction and re-endorsement history and replays it in order", async () => {
      await rolledBack(store, async (tx) => {
        const { submissionId } = await fixture.seed(tx, fixture.district);
        expect(await tx.submissions.lock(submissionId, fixture.district)).toBe(true);
        const { events, state } = decisionJournal();
        // Stored out of order: replay orders by journal version, not insertion.
        for (const event of [...events].reverse()) {
          await assertCompletionAppendBudget(tx, submissionId, event.metadata);
          await tx.audit.append({ target: submissionId, action: completionEvent, ...event });
        }
        const head = await completionData(tx).journal.head(submissionId);
        expect(head).toMatchObject({ count: 7, distinctCount: 7, maximum: 7 });
        // JSONB-equivalent byte budget agrees on both providers.
        expect(head.bytes).toBe(BigInt(events.reduce((sum, e) => sum + completionMetadataBytes(e.metadata), 0)));
        const replayed = await replayCompletion(tx, submissionId, scopes);
        expect(replayed.state).toEqual(state);
        expect(replayed.state.decisionAmendments).toHaveLength(1);
        expect(replayed.state.endorsement).toMatchObject({ required: true, minute: "Minit JK latihan" });
        expect(replayed.state.letters).toHaveLength(1);
        expect(replayed.state.letters[0].decisions[0]).toMatchObject({ outcome: "SKB" });
        // Segments are bounded and ordered.
        const segment = await completionData(tx).journal.segment(submissionId, 2, 5, 10);
        expect(segment.map((e) => (e.metadata as { version: number }).version)).toEqual([3, 4, 5]);
        expect(await completionData(tx).journal.closed(submissionId)).toBe(false);
      });
    });

    it("rejects a duplicated or gapped journal version on replay (history is append-only)", async () => {
      await rolledBack(store, async (tx) => {
        const { submissionId } = await fixture.seed(tx, fixture.district);
        const { events } = decisionJournal();
        for (const event of events.slice(0, 3))
          await tx.audit.append({ target: submissionId, action: completionEvent, ...event });
        // A second version-3 event (an attempted overwrite) poisons replay.
        await tx.audit.append({ target: submissionId, action: completionEvent, ...events[2] });
        await expect(replayCompletion(tx, submissionId, scopes)).rejects.toMatchObject({ statusCode: 409 });
      });
      await rolledBack(store, async (tx) => {
        const { submissionId } = await fixture.seed(tx, fixture.district);
        const { events } = decisionJournal();
        await tx.audit.append({ target: submissionId, action: completionEvent, ...events[0] });
        await tx.audit.append({ target: submissionId, action: completionEvent, ...events[2] });
        await expect(replayCompletion(tx, submissionId, scopes)).rejects.toMatchObject({ statusCode: 409 });
      });
    });

    it("detects closure for the draft gate and reads the parent draft lock", async () => {
      await rolledBack(store, async (tx) => {
        const { submissionId, draftId } = await fixture.seed(tx, fixture.district);
        const data = completionData(tx);
        await data.drafts.lock(draftId);
        expect(await data.submissions.latestForDraft(draftId)).toEqual({ id: submissionId });
        expect(await data.submissions.activeForDraft(draftId)).toEqual({ id: submissionId });
        expect(await data.journal.closed(submissionId)).toBe(false);
        await tx.audit.append({
          target: submissionId, action: completionEvent, actorId: randomUUID(), activeRole: "REKOD",
          metadata: { version: 1, timestamp: 1, firstPaid: true, feeSen: null, command: { action: "CLOSE" } },
        });
        expect(await data.journal.closed(submissionId)).toBe(true);
        const row = await data.submissions.active(submissionId);
        expect(row).toMatchObject({ id: submissionId, draftId, draftVersion: 1, previousId: null });
        expect(row?.snapshot).toMatchObject({ districtId: fixture.district, capacity: "INDIVIDUAL" });
        expect(row?.createdAt).toBeInstanceOf(Date);
        expect(await data.ledger.entries(submissionId)).toEqual([]);
      });
    });

    it("replays the K12 Records register: PPSK requests, REKOD decides, and an approved reopen links one successor draft", async () => {
      await rolledBack(store, async (tx) => {
        const { submissionId, draftId, applicantId } = await fixture.seed(tx, fixture.district);
        const data = completionData(tx);
        const draft = await data.drafts.reopenable(draftId, applicantId);
        expect(draft).toMatchObject({ id: draftId, capacity: "INDIVIDUAL", companyId: null, officialApplicantUserId: applicantId });
        // Another applicant does not own the draft.
        expect(await data.drafts.reopenable(draftId, randomUUID())).toBeNull();
        const successor = await data.drafts.createSuccessor({ ...draft!, initiatedByUserId: applicantId });
        await data.reopenLinks.create(submissionId, successor.id);
        const requester = randomUUID();
        const records = randomUUID();
        for (const [version, actorId, activeRole, metadata] of [
          [1, requester, "PPSK", { action: "REQUEST_REOPEN" }],
          [2, records, "REKOD", { action: "APPROVE_REOPEN", successorDraftId: successor.id }],
        ] as const)
          await tx.audit.append({
            target: submissionId, action: "SYNTHETIC_ARCHIVE_CONTROL", actorId, activeRole,
            metadata: { version, reason: "Sebab latihan.", ...metadata },
          });
        const overlay = await syntheticRecordOverlay(tx, submissionId);
        expect(overlay).toMatchObject({
          version: 2, reopenKind: "ORDINARY", reopenStatus: "APPROVED", successorDraftId: successor.id, requestedBy: requester,
        });
        expect(await getReopenSuccessor(tx, submissionId)).toBe(successor.id);
        expect(await data.submissions.reopenSource(submissionId)).toMatchObject({ draftId, actorId: applicantId });
        expect((await data.drafts.reopenable(successor.id, applicantId))?.applicantSnapshot).toEqual(draft!.applicantSnapshot);
      });
    });

    it("keeps reopen links append-only: no second link, no update, no delete", async () => {
      // One rejected statement per transaction: PostgreSQL aborts the rest of it.
      for (const attempt of ["second", "update", "delete"] as const)
        await rolledBack(store, async (tx) => {
          const { submissionId, draftId, applicantId } = await fixture.seed(tx, fixture.district);
          const data = completionData(tx);
          const draft = await data.drafts.reopenable(draftId, applicantId);
          const first = await data.drafts.createSuccessor({ ...draft!, initiatedByUserId: applicantId });
          await data.reopenLinks.create(submissionId, first.id);
          if (attempt === "second") {
            const second = await data.drafts.createSuccessor({ ...draft!, initiatedByUserId: applicantId });
            await expect(data.reopenLinks.create(submissionId, second.id)).rejects.toThrow(
              /unique|ORA-00001|P2002|23505/i,
            );
          } else {
            // PostgreSQL: the append-only trigger. Oracle: the runtime user has no
            // UPDATE/DELETE grant at all (the 013 trigger is the owner-level guard).
            await expect(fixture.tamperLink(tx, submissionId, attempt)).rejects.toThrow(
              /append-only|ORA-20010|ORA-41900|ORA-01031/,
            );
          }
        });
    });

    it("decides K13/K22 exceptional reopening with three independent officers and rejects self-review", async () => {
      await rolledBack(store, async (tx) => {
        const { submissionId } = await fixture.seed(tx, fixture.district);
        const requester = randomUUID();
        const records = randomUUID();
        const control = async (version: number, actorId: string, activeRole: string, metadata: object) =>
          tx.audit.append({
            target: submissionId, action: "SYNTHETIC_ARCHIVE_CONTROL", actorId, activeRole,
            metadata: { version, reason: "Sebab latihan.", ...metadata },
          });
        let version = 0;
        for (let i = 0; i < 3; i++) {
          await control(++version, requester, "PPSK", { action: "REQUEST_REOPEN" });
          await control(++version, records, "REKOD", { action: "REJECT_REOPEN" });
        }
        await control(++version, requester, "PPSK", {
          action: "REQUEST_EXCEPTIONAL_REOPEN",
          reason: "Justifikasi bertulis untuk buka semula luar biasa latihan.",
        });
        await control(++version, records, "REKOD", { action: "REVIEW_EXCEPTIONAL_REOPEN", recommendation: "SUPPORT" });
        const pending = await syntheticRecordOverlay(tx, submissionId);
        expect(pending).toMatchObject({
          reopenKind: "EXCEPTIONAL", reopenStatus: "PENDING", reviewedBy: records, reopenRequestsExhausted: true,
        });
        expect(
          await completionData(tx).records.recentTargets(
            { action: "SYNTHETIC_ARCHIVE_CONTROL", key: "action", value: "REVIEW_EXCEPTIONAL_REOPEN" }, 100),
        ).toContain(submissionId);
        // The reviewer may not also decide (segregation of duties).
        await control(++version, records, "PENGARAH_BANGUNAN", { action: "REJECT_EXCEPTIONAL_REOPEN" });
        await expect(syntheticRecordOverlay(tx, submissionId)).rejects.toMatchObject({ statusCode: 409 });
      });
      await rolledBack(store, async (tx) => {
        const { submissionId } = await fixture.seed(tx, fixture.district);
        const [requester, records, director] = [randomUUID(), randomUUID(), randomUUID()];
        const rows: [string, string, object][] = [];
        for (let i = 0; i < 3; i++)
          rows.push([requester, "PPSK", { action: "REQUEST_REOPEN" }], [records, "REKOD", { action: "REJECT_REOPEN" }]);
        rows.push(
          [requester, "PPSK", { action: "REQUEST_EXCEPTIONAL_REOPEN", reason: "Justifikasi bertulis untuk buka semula luar biasa latihan." }],
          [records, "REKOD", { action: "REVIEW_EXCEPTIONAL_REOPEN", recommendation: "SUPPORT" }],
          [director, "PENGARAH_BANGUNAN", { action: "APPROVE_EXCEPTIONAL_REOPEN", successorDraftId: randomUUID() }],
        );
        for (const [index, [actorId, activeRole, metadata]] of rows.entries())
          await tx.audit.append({
            target: submissionId, action: "SYNTHETIC_ARCHIVE_CONTROL", actorId, activeRole,
            metadata: { version: index + 1, reason: "Sebab latihan.", ...metadata },
          });
        expect(await syntheticRecordOverlay(tx, submissionId)).toMatchObject({
          reopenKind: "EXCEPTIONAL", reopenStatus: "APPROVED", exceptionalDecisions: 1,
        });
      });
    });

    it("enqueues officer and applicant notifications in the transaction", async () => {
      await rolledBack(store, async (tx) => {
        const { applicantId } = await fixture.seed(tx, fixture.district);
        const before = await fixture.notificationCount(tx, applicantId);
        await completionData(tx).notifications.create([
          { userId: applicantId, type: "SYNTHETIC_REVIEW", title: "Makluman LATIHAN STAYLink", message: "Surat keputusan latihan tersedia dalam portal." },
          { userId: applicantId, type: "SYNTHETIC_REVIEW", title: "Makluman LATIHAN STAYLink", message: "Permohonan latihan ditutup." },
        ]);
        expect(await fixture.notificationCount(tx, applicantId)).toBe(before + 2);
      });
    });

    it("scopes the completion queue and staff authority by district, permission and segregation of duties", async () => {
      await rolledBack(store, async (tx) => {
        await tx.assertStaffAuthority(fixture.operator, "areas.read", { district: fixture.district, allowGlobal: false });
        const { submissionId, applicantId } = await fixture.seed(tx, fixture.district);
        const { events } = decisionJournal();
        await tx.audit.append({ target: submissionId, action: completionEvent, ...events[0] });
        const queue = (district: string, excludedActorId: string) =>
          completionData(tx).submissions.queue({
            district, excludedActorId, includeSettledFirstPayment: false, limit: 2001,
          }).then((rows) => rows.map(({ id }) => id));
        expect(await queue(fixture.district, fixture.operator.userId)).toContain(submissionId);
        expect(await queue(fixture.otherDistrict, fixture.operator.userId)).not.toContain(submissionId);
        // The submitting applicant's own case is never listed to them.
        expect(await queue(fixture.district, applicantId)).not.toContain(submissionId);
        expect(await tx.submissions.lock(submissionId, fixture.otherDistrict)).toBe(false);
      });
      for (const attempt of [
        (tx: Tx) => tx.assertStaffAuthority(fixture.operator, "areas.read", { district: fixture.otherDistrict, allowGlobal: false }),
        (tx: Tx) => tx.assertStaffAuthority(fixture.operator, "finance.waiver.approve", { district: fixture.district, allowGlobal: false }),
        (tx: Tx) => tx.lockPortalSession(fixture.operator, "PIC_KAWASAN", fixture.otherDistrict),
      ])
        await expect(store.transaction(attempt)).rejects.toMatchObject({ statusCode: 403 });
    });

    it("rolls back the submission, journal, register, reopen link, successor draft and notifications together", async () => {
      const seeded = await rolledBack(store, async (tx) => {
        const seed = await fixture.seed(tx, fixture.district);
        const data = completionData(tx);
        const { events } = decisionJournal();
        await tx.audit.append({ target: seed.submissionId, action: completionEvent, ...events[0] });
        await tx.audit.append({
          target: seed.submissionId, action: "SYNTHETIC_ARCHIVE_CONTROL", actorId: randomUUID(), activeRole: "PPSK",
          metadata: { version: 1, action: "REQUEST_REOPEN", reason: "Sebab latihan." },
        });
        const draft = await data.drafts.reopenable(seed.draftId, seed.applicantId);
        const successor = await data.drafts.createSuccessor({ ...draft!, initiatedByUserId: seed.applicantId });
        await data.reopenLinks.create(seed.submissionId, successor.id);
        const notificationsBefore = await fixture.notificationCount(tx, seed.applicantId);
        await data.notifications.create([
          { userId: seed.applicantId, type: "SYNTHETIC_REVIEW", title: "Makluman LATIHAN STAYLink", message: "Permohonan latihan ditutup." },
        ]);
        return { ...seed, successorId: successor.id, notificationsBefore };
      });
      await store.transaction(async (tx) => {
        const data = completionData(tx);
        expect(await data.submissions.active(seeded.submissionId)).toBeNull();
        expect(await data.reopenLinks.successor(seeded.submissionId)).toBeNull();
        expect(await data.drafts.reopenable(seeded.successorId, seeded.applicantId)).toBeNull();
        expect(await tx.audit.list(seeded.submissionId, [completionEvent, "SYNTHETIC_ARCHIVE_CONTROL"], 10)).toHaveLength(0);
        expect(await data.records.archiveEvents(seeded.submissionId, 101)).toHaveLength(0);
        expect(await fixture.notificationCount(tx, seeded.applicantId)).toBe(seeded.notificationsBefore);
      });
    });

    it.runIf(name === "postgres")("creates a reopened successor draft through the Records module", async () => {
      await rolledBack(store, async (tx) => {
        const { submissionId } = await fixture.seed(tx, fixture.district);
        const successor = await createReopenedDraft(tx, submissionId);
        expect(await getReopenSuccessor(tx, submissionId)).toBe(successor.id);
      });
    });

    it.runIf(name === "oracle")("fails closed (501) where Records still depends on an unported module", async () => {
      await rolledBack(store, async (tx) => {
        const { submissionId } = await fixture.seed(tx, fixture.district);
        await expect(createReopenedDraft(tx, submissionId)).rejects.toMatchObject({ statusCode: 501 });
      });
    });
  });
}

const snapshot = (district: string, applicantId: string) => ({
  districtId: district,
  capacity: "INDIVIDUAL",
  companyId: null,
  applicantId,
  units: [{ id: unitId, unitLabel: "Unit L1", floorIds: [floorId] }],
  floors: [{ id: floorId, floorLabel: "Tingkat 1" }],
});
const person = (id: string) => ({ id, name: "Pemohon Kontrak Sintetik" });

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
      id: userId, name: "Pegawai Kontrak Sintetik", email: `store-completion-${userId}@example.test`,
      phone: "0100000000", kind: "OFFICER", emailVerified: true,
    },
  });
  await db.userRoleAssignment.create({
    data: { userId, roleId: "PIC_KAWASAN", districtId: "SPU", reference: "STORE COMPLETION CONTRACT" },
  });
  await db.session.create({
    data: { id: sessionId, userId, activeRole: "PIC_KAWASAN", mfaVerified: true, csrfHash, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  return {
    store: postgresCoreStore,
    fixture: {
      operator: { id: sessionId, userId, activeRole: "PIC_KAWASAN", csrfHash },
      district: "SPU",
      otherDistrict: "SPT",
      async seed(tx, district) {
        const pg = tx.pg!;
        const applicantId = randomUUID();
        await pg.user.create({
          data: {
            id: applicantId, name: "Pemohon Kontrak Sintetik", email: `store-completion-${applicantId}@example.test`,
            phone: "0100000000", kind: "APPLICANT", emailVerified: true,
          },
        });
        const draft = await pg.applicationDraft.create({
          data: {
            initiatedByUserId: applicantId, capacity: "INDIVIDUAL", officialApplicantUserId: applicantId,
            initiatorSnapshot: person(applicantId), applicantSnapshot: person(applicantId),
          },
        });
        const submission = await pg.syntheticSubmission.create({
          data: {
            draftId: draft.id, draftVersion: 1, key: randomUUID(), actorId: applicantId,
            declarationVersion: "SYNTHETIC-1", policyVersion: "SYNTHETIC-1", snapshot: snapshot(district, applicantId),
          },
        });
        return { submissionId: submission.id, draftId: draft.id, applicantId };
      },
      notificationCount: (tx, id) => tx.pg!.notification.count({ where: { userId: id } }),
      tamperLink: (tx, id, kind) =>
        kind === "update"
          ? tx.pg!.$executeRaw`UPDATE synthetic_reopen_links SET "approvedAt"=now() WHERE "submissionId"=${id}`
          : tx.pg!.$executeRaw`DELETE FROM synthetic_reopen_links WHERE "submissionId"=${id}`,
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
  const { queryRows } = await import("../apps/api/src/oracle/query");
  const { oracleJson } = await import("../apps/api/src/oracle/codecs");
  const { oracleCompletionStore } = await import("../apps/api/src/synthetic-store/completion");
  const { labActorId, labSessionHash } = await import("../scripts/oracle/lab");
  const ownerConfig = oracleConfig(parse(await readFile(ownerFile!)), "install");
  const owner = await createOraclePool(ownerConfig);
  await owner.transaction((connection) =>
    connection.execute(
      `UPDATE STL_SESSIONS SET EXPIRES_AT=SYSTIMESTAMP + INTERVAL '15' MINUTE WHERE ID=:id AND USER_ID=:actor`,
      { id: labSessionHash, actor: labActorId },
    ),
  );
  await owner.close();
  const runtime = await createOraclePool(oracleConfig(parse(await readFile(runtimeFile!)), "runtime"));
  const schema = ownerConfig.owner;
  return {
    store: oracleCompletionStore(runtime),
    fixture: {
      operator: {
        id: labSessionHash,
        userId: labActorId,
        activeRole: "PIC_KAWASAN",
        csrfHash: createHash("sha256").update("STL_LAB_CSRF_62").digest("hex"),
      },
      district: "SPU",
      otherDistrict: "SPT",
      async seed(tx, district) {
        const connection = tx.oracle!;
        const [applicant] = await queryRows<{ ID: string }>(
          connection,
          `SELECT ID FROM ${schema}.STL_USERS WHERE KIND='APPLICANT' AND STATUS='ACTIVE' AND EMAIL_VERIFIED=1
            ORDER BY ID FETCH FIRST 1 ROW ONLY`,
          {},
        );
        const applicantId = applicant.ID;
        const draftId = randomUUID();
        const submissionId = randomUUID();
        await connection.execute(
          `INSERT INTO ${schema}.STL_APPLICATION_DRAFTS
            (ID, INITIATED_BY_USER_ID, CAPACITY, OFFICIAL_APPLICANT_USER_ID, INITIATOR_SNAPSHOT, APPLICANT_SNAPSHOT, UPDATED_AT)
           VALUES (:id, :applicantId, 'INDIVIDUAL', :applicantId, :initiator, :applicant, SYSTIMESTAMP)`,
          { id: draftId, applicantId, initiator: oracleJson(person(applicantId)), applicant: oracleJson(person(applicantId)) },
        );
        await connection.execute(
          `INSERT INTO ${schema}.STL_SYNTHETIC_SUBMISSIONS
            (ID, DRAFT_ID, DRAFT_VERSION, KEY, ACTOR_ID, DECLARATION_VERSION, POLICY_VERSION, SNAPSHOT)
           VALUES (:id, :draftId, 1, :key, :applicantId, 'SYNTHETIC-1', 'SYNTHETIC-1', :snapshot)`,
          { id: submissionId, draftId, key: randomUUID(), applicantId, snapshot: oracleJson(snapshot(district, applicantId)) },
        );
        return { submissionId, draftId, applicantId };
      },
      async notificationCount(tx, id) {
        const [row] = await queryRows<{ N: number }>(
          tx.oracle!,
          `SELECT COUNT(*) AS N FROM ${schema}.STL_NOTIFICATIONS WHERE USER_ID=:id`,
          { id },
        );
        return row.N;
      },
      tamperLink: (tx, id, kind) =>
        tx.oracle!.execute(
          kind === "update"
            ? `UPDATE ${schema}.STL_SYNTH_REOPEN_LINKS SET APPROVED_AT=SYSTIMESTAMP WHERE SUBMISSION_ID=:id`
            : `DELETE FROM ${schema}.STL_SYNTH_REOPEN_LINKS WHERE SUBMISSION_ID=:id`,
          { id },
        ),
      cleanup: () => runtime.close(),
    },
  };
});
