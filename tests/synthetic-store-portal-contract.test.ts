// Contract: the portal / submission / analytics / outbox store operations behave
// identically on PostgreSQL and Oracle. Every case runs inside one transaction
// that is rolled back, so the shared test databases keep no fixture rows.
// PostgreSQL runs when TEST_DATABASE_URL points at a migrated *_test database;
// Oracle runs only with ORACLE_LAB_OWNER_ENV/ORACLE_LAB_RUNTIME_ENV (isolated
// lab) and exercises the operations through the least-privilege runtime pool.
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parse } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SyntheticCoreTx, SyntheticStore } from "../apps/api/src/synthetic-store/types";
import type { ReviewOfficer } from "../apps/api/src/synthetic-portal-review";

type Operator = { id: string; userId: string; activeRole: string; csrfHash: string };
type Writer = {
  user(id: string, kind: "APPLICANT" | "OFFICER"): Promise<void>;
  staff(userId: string, role: string, district: string): Promise<Operator>;
  draft(id: string, userId: string, updatedAt?: Date): Promise<void>;
  premises(draftId: string, district: string): Promise<{ floorId: string; unitId: string }>;
  audit(target: string, action: string, metadata: unknown, activeRole: string | null, createdAt: Date): Promise<void>;
  notificationCount(userId: string): Promise<number>;
  auditCount(target: string, action: string): Promise<number>;
  tamperSubmission(id: string, mode: "UPDATE" | "DELETE"): Promise<void>;
};
type Fixture = {
  officer: Operator;
  district: string;
  writer(tx: SyntheticCoreTx): Writer;
  cleanup(): Promise<void>;
};

const rollback = Error("contract rollback");
async function rolledBack<T>(store: SyntheticStore, run: (tx: SyntheticCoreTx) => Promise<T>) {
  let result: T | undefined;
  await expect(
    store.transaction(async (tx) => {
      result = await run(tx);
      throw rollback;
    }),
  ).rejects.toBe(rollback);
  return result as T;
}

const individual = (district: string, extra: Record<string, unknown> = {}) => ({
  capacity: "INDIVIDUAL",
  companyId: null,
  districtId: district,
  buildingType: "Asrama",
  units: [],
  floors: [],
  evidence: [],
  ...extra,
});

function contract(name: string, enabled: boolean, setup: () => Promise<{ store: SyntheticStore; fixture: Fixture }>) {
  describe.skipIf(!enabled)(`synthetic store portal contract — ${name}`, () => {
    let store: SyntheticStore;
    let fixture: Fixture;
    let portal: typeof import("../apps/api/src/synthetic-store/portal");
    beforeAll(async () => {
      ({ store, fixture } = await setup());
      portal = await import("../apps/api/src/synthetic-store/portal");
    }, 120_000);
    afterAll(async () => {
      await fixture?.cleanup();
    });
    const officer = (overrides: Partial<ReviewOfficer> = {}) =>
      ({
        operator: fixture.officer,
        district: fixture.district,
        role: "PIC_KAWASAN",
        baselineAssignment: true,
        ...overrides,
      }) as unknown as ReviewOfficer;

    async function applicantDraft(tx: SyntheticCoreTx, w: Writer, applicant?: string) {
      const userId = applicant ?? randomUUID();
      if (!applicant) await w.user(userId, "APPLICANT");
      const draftId = randomUUID();
      await w.draft(draftId, userId);
      return { userId, draftId };
    }

    it("creates, reads and locks a submission within its district and manages draft evidence", async () => {
      await rolledBack(store, async (tx) => {
        const w = fixture.writer(tx);
        const data = portal.portalData(tx);
        const { userId, draftId } = await applicantDraft(tx, w);
        const { floorId, unitId } = await w.premises(draftId, "SPU");

        expect(await data.drafts.owned(userId, draftId)).toMatchObject({ id: draftId, version: 1, capacity: "INDIVIDUAL" });
        expect(await data.drafts.owned(randomUUID(), draftId)).toBeNull();
        expect(await data.drafts.lockVersion(draftId)).toBe(1);

        const inventory = await data.inventory.load(draftId);
        expect(inventory.premises).toMatchObject({ draftId, districtId: "SPU", buildingType: "Asrama", accommodationUnits: 1 });
        expect(inventory.premises!.units).toHaveLength(1);
        expect(inventory.premises!.units[0]).toMatchObject({ id: unitId, unitLabel: "U1" });
        expect(inventory.premises!.units[0].floorLinks.map((link) => link.floorId)).toEqual([floorId]);
        expect(inventory.floors.map((floor) => [floor.id, floor.floorLabel, floor.areaSqm.toString(), floor.facilities]))
          .toEqual([[floorId, "Tingkat 1", "12.5", ["tandas"]]]);
        expect(await data.inventory.floorIds(draftId)).toEqual([{ id: floorId }]);
        expect(await data.inventory.premisesSummary(draftId)).toEqual({
          buildingType: "Asrama", certificateType: null, units: [{ id: unitId }],
        });

        // Evidence fixtures: versioning, scope and supersession.
        const fixtureDoc = (category: string, version: number, scope: { floorId: string | null; unitId: string | null }) => {
          const id = randomUUID();
          const storageKey = `issue31-fixture/${draftId}/${id}`;
          return {
            document: {
              id, draftId, category, version, fileName: "simulasi-metadata.pdf", mimeType: "application/pdf",
              byteSize: Buffer.byteLength(storageKey), sha256: createHash("sha256").update(storageKey).digest("hex"),
              uploadedBy: userId, storageKey, scanStatus: "CLEAN", verificationStatus: "UNVERIFIED",
            },
            scope: { documentId: id, draftId, ...scope },
          };
        };
        expect(await data.inventory.fixtureVersions(draftId, ["floor_plan"])).toEqual(new Map());
        const docs = [fixtureDoc("floor_plan", 1, { floorId, unitId: null }), fixtureDoc("site_photo", 1, { floorId: null, unitId: null })];
        await data.inventory.createFixtures(docs);
        await data.inventory.lockDocuments(draftId);
        const evidence = await data.inventory.evidence(draftId, true);
        expect(evidence).toHaveLength(2);
        expect(evidence.find((row) => row.category === "floor_plan")?.scope).toEqual({ unitId: null, floorId });
        expect(evidence.find((row) => row.category === "site_photo")?.scope).toEqual({ unitId: null, floorId: null });
        expect(await data.inventory.fixtureVersions(draftId, ["floor_plan", "site_photo", "none"]))
          .toEqual(new Map([["floor_plan", 1], ["site_photo", 1]]));
        await data.inventory.supersedeFixtures(draftId);
        expect(await data.inventory.evidence(draftId, true)).toEqual([]);

        // Optimistic draft version claim.
        expect(await data.drafts.claimVersion(draftId, 1)).toBe(true);
        expect(await data.drafts.claimVersion(draftId, 1)).toBe(false);
        expect(await data.drafts.lockVersion(draftId)).toBe(2);

        // Submission create/read/lock with district scope.
        const key = randomUUID();
        const created = await data.submissions.create({
          draftId, draftVersion: 2, key, actorId: userId, declarationVersion: "SYNTHETIC-DECL-1",
          policyVersion: "SYNTHETIC-POLICY-1", previousId: null, snapshot: individual("SPU"),
        });
        expect(created).toMatchObject({ draftId, draftVersion: 2, key, actorId: userId, previousId: null });
        expect(created.snapshot).toEqual(individual("SPU"));
        expect(created.createdAt).toBeInstanceOf(Date);
        expect((await data.submissions.byKey(draftId, key))?.id).toBe(created.id);
        expect(await data.submissions.byKey(draftId, randomUUID())).toBeNull();
        expect((await data.submissions.latest(draftId))?.id).toBe(created.id);
        expect((await data.submissions.read(created.id, "SPU"))?.id).toBe(created.id);
        expect(await data.submissions.read(created.id, "SPT")).toBeNull();
        expect((await data.submissions.read(created.id))?.snapshot).toEqual(individual("SPU"));
        expect(await tx.submissions.lock(created.id, "SPU")).toBe(true);
        expect(await tx.submissions.lock(created.id, "SPT")).toBe(false);

        // A correction is linked to its predecessor and becomes the latest.
        const correction = await data.submissions.create({
          draftId, draftVersion: 3, key: randomUUID(), actorId: userId, declarationVersion: "SYNTHETIC-DECL-1",
          policyVersion: "SYNTHETIC-POLICY-1", previousId: created.id, snapshot: individual("SPU"),
        });
        expect((await data.submissions.latest(draftId))?.id).toBe(correction.id);
        expect(await data.submissions.correctionRequested(created.id)).toBe(false);
        await tx.audit.append({ action: "SYNTHETIC_PORTAL_CORRECTION_REQUESTED", target: created.id, actorId: fixture.officer.userId });
        expect(await data.submissions.correctionRequested(created.id)).toBe(true);
        expect(await data.submissions.correctionRequested(null)).toBe(false);
      });
    });

    it("rejects updates and deletes of captured submissions", async () => {
      for (const mode of ["UPDATE", "DELETE"] as const)
        await rolledBack(store, async (tx) => {
          const w = fixture.writer(tx);
          const { userId, draftId } = await applicantDraft(tx, w);
          const row = await portal.portalData(tx).submissions.create({
            draftId, draftVersion: 1, key: randomUUID(), actorId: userId, declarationVersion: "SYNTHETIC-DECL-1",
            policyVersion: "SYNTHETIC-POLICY-1", previousId: null, snapshot: individual("SPU"),
          });
          await expect(w.tamperSubmission(row.id, mode)).rejects.toThrow();
        });
    });

    it("counts applications by status and archives closed cases independently of the page (F-07)", async () => {
      const { syntheticApplicationReport, syntheticArchiveReport } = await import("../apps/api/src/synthetic-analytics");
      await rolledBack(store, async (tx) => {
        const w = fixture.writer(tx);
        const data = portal.portalData(tx);
        const dueBefore = Date.now();
        const filters = { from: null, until: null, dueBefore };
        const past = { from: null, until: new Date("2000-01-01T00:00:00Z"), dueBefore };
        const baseline = await syntheticApplicationReport(tx, officer(), filters);
        const baselinePast = await syntheticApplicationReport(tx, officer(), past);
        const baselineArchive = await syntheticArchiveReport(tx, officer(), 1, null);
        const applicant = randomUUID();
        await w.user(applicant, "APPLICANT");
        let stamp = Date.parse("2099-01-01T00:00:00Z");
        const at = () => new Date((stamp += 1000));
        async function submit(district = "SPU", extra: { actorId?: string; policyVersion?: string; snapshot?: object } = {}) {
          const { draftId } = await applicantDraft(tx, w, applicant);
          return data.submissions.create({
            draftId, draftVersion: 1, key: randomUUID(), actorId: extra.actorId ?? applicant,
            declarationVersion: "SYNTHETIC-DECL-1", policyVersion: extra.policyVersion ?? "SYNTHETIC-POLICY-1",
            previousId: null, snapshot: extra.snapshot ?? individual(district),
          });
        }
        const completion = (target: string, version: number, command: Record<string, unknown>, role = "PIC_KAWASAN", timestamp = 1000) =>
          w.audit(target, "SYNTHETIC_PORTAL_COMPLETION", { version, timestamp, command }, role, at());

        const submitted = await submit();
        const overdue = await submit();
        await w.audit(overdue.id, "SYNTHETIC_PORTAL_REGISTERED", null, "PIC_KAWASAN", at());
        await w.audit(overdue.id, "SYNTHETIC_PORTAL_INVOICE_SETTLED", { amount: 1 }, "PIC_KAWASAN", at());
        await completion(overdue.id, 1, { action: "REFER" });
        const commented = await submit();
        await w.audit(commented.id, "SYNTHETIC_PORTAL_REGISTERED", null, "PIC_KAWASAN", at());
        await completion(commented.id, 1, { action: "REFER" });
        await completion(commented.id, 2, { action: "COMMENT" }, "PERANCANG_BANDAR");
        await completion(commented.id, 3, { action: "COMMENT" }, "KEJURUTERAAN");
        await completion(commented.id, 4, { action: "SETTLE_SECOND" });
        await completion(commented.id, 5, { action: "CLOSE" });
        const papered = await submit();
        await w.audit(papered.id, "SYNTHETIC_PORTAL_REGISTERED", null, "PIC_KAWASAN", at());
        await completion(papered.id, 1, { action: "REREFER", departments: ["KEJURUTERAAN"] });
        await completion(papered.id, 2, { action: "SUBMIT_PAPER" });
        const corrected = await submit();
        await w.audit(corrected.id, "SYNTHETIC_PORTAL_CORRECTION_REQUESTED", null, "PIC_KAWASAN", at());
        // Excluded: another district, the officer's own case, a non-synthetic
        // policy and a company case whose authority proof is not live.
        await submit("SPT");
        await submit("SPU", { actorId: fixture.officer.userId });
        await submit("SPU", { policyVersion: "LIVE-POLICY-1" });
        await submit("SPU", {
          snapshot: individual("SPU", { capacity: "COMPANY", companyId: randomUUID(), representativeId: randomUUID(),
            authorityProof: { id: randomUUID(), version: 1, sha256: "0".repeat(64) } }),
        });
        // Superseded by a correction: only the newest version is reported.
        const parent = await submit();
        const child = await data.submissions.create({
          draftId: parent.draftId, draftVersion: 2, key: randomUUID(), actorId: applicant,
          declarationVersion: "SYNTHETIC-DECL-1", policyVersion: "SYNTHETIC-POLICY-1", previousId: parent.id,
          snapshot: individual("SPU"),
        });
        expect([submitted.id, child.id]).toHaveLength(2);
        // 22 more closed cases so the archive spans more than one page of 20.
        const closed = [commented.id];
        for (let index = 0; index < 22; index++) {
          const row = await submit();
          await completion(row.id, 1, { action: "CLOSE" });
          closed.push(row.id);
        }
        await w.audit(closed[0], "SYNTHETIC_ARCHIVE_CONTROL", { version: 1, action: "REQUEST_REOPEN", reason: "Semakan latihan" }, "PIC_KAWASAN", at());
        await w.audit(closed[1], "SYNTHETIC_ARCHIVE_CONTROL", { version: 1, action: "REQUEST_REOPEN", reason: "Semakan latihan" }, "PIC_KAWASAN", at());
        await w.audit(closed[2], "SYNTHETIC_FINANCIAL_WAIVER", { event: "PROPOSED" }, "PIC_KAWASAN", at());

        const reg = (report: { register?: unknown }) => report.register as Record<string, number>;
        const delta = (before: Awaited<ReturnType<typeof syntheticApplicationReport>>,
          after: Awaited<ReturnType<typeof syntheticApplicationReport>>) =>
          after.map((row) => {
            const prior = before.find((entry) => entry.status === row.status);
            return {
              status: row.status,
              cases: row.cases - (prior?.cases ?? 0),
              firstPaid: row.firstPaid - (prior?.firstPaid ?? 0),
              secondPaid: row.secondPaid - (prior?.secondPaid ?? 0),
              referred: row.referred - (prior?.referred ?? 0),
              overdue: row.overdue - (prior?.overdue ?? 0),
              closed: row.closed - (prior?.closed ?? 0),
            };
          }).filter((row) => Object.entries(row).some(([key, value]) => key !== "status" && value !== 0));
        const report = await syntheticApplicationReport(tx, officer(), filters);
        expect(report.map(({ status }) => status)).toEqual([...report.map(({ status }) => status)].sort());
        expect(delta(baseline, report)).toEqual([
          { status: "CORRECTION_REQUESTED", cases: 1, firstPaid: 0, secondPaid: 0, referred: 0, overdue: 0, closed: 0 },
          { status: "REGISTERED", cases: 3, firstPaid: 1, secondPaid: 1, referred: 2, overdue: 1, closed: 1 },
          { status: "SUBMITTED", cases: 24, firstPaid: 0, secondPaid: 0, referred: 0, overdue: 0, closed: 22 },
        ]);
        expect(delta(baselinePast, await syntheticApplicationReport(tx, officer(), past))).toEqual([]);

        // Archive: newest closures first; every closed fixture case appears on
        // exactly one page; register totals do not depend on the page.
        const first = await syntheticArchiveReport(tx, officer(), 1, null);
        const second = await syntheticArchiveReport(tx, officer(), 2, null);
        expect(first.items).toHaveLength(20);
        expect(first.nextPage).toBe(2);
        const expected = [...closed].reverse();
        expect(first.items.map(({ id }) => id)).toEqual(expected.slice(0, 20));
        expect(second.items.slice(0, 3).map(({ id }) => id)).toEqual(expected.slice(20));
        expect(first.items[0].closedAt).toBeInstanceOf(Date);
        expect(second.register).toEqual(first.register);
        expect(first.register).toMatchObject({
          reopenRequests: reg(baselineArchive).reopenRequests + 2,
          waiversProposed: reg(baselineArchive).waiversProposed + 1,
        });
        const control = await data.analytics.archiveRegister(officer());
        expect(control.controls.find((row) => row.action === "REQUEST_REOPEN")?.count)
          .toBe(reg(baselineArchive).reopenRequests + 2);
      });
    });

    it("enqueues outbox reminders idempotently and creates portal notifications", async () => {
      const { enqueueCaseReminder } = await import("../apps/api/src/training-case-reminders");
      const { enqueueTechnicalReminders } = await import("../apps/api/src/training-technical-reminders");
      await rolledBack(store, async (tx) => {
        const w = fixture.writer(tx);
        const data = portal.portalData(tx);
        const { userId, draftId } = await applicantDraft(tx, w);
        const row = await data.submissions.create({
          draftId, draftVersion: 1, key: randomUUID(), actorId: userId, declarationVersion: "SYNTHETIC-DECL-1",
          policyVersion: "SYNTHETIC-POLICY-1", previousId: null, snapshot: individual("SPU"),
        });
        for (let attempt = 0; attempt < 2; attempt++) {
          await enqueueCaseReminder(tx, row.id, "CASE_CLOSED", { portalAlreadyNotified: true });
          await enqueueTechnicalReminders(
            tx, row.id, "SPU",
            { version: 1, deadline: Date.now() + 86_400_000, departments: ["PERANCANG_BANDAR"], comments: {} } as never,
            { PERANCANG_BANDAR: fixture.officer.userId, KEJURUTERAAN: fixture.officer.userId },
            fixture.officer.userId,
          );
        }
        for (const kind of ["CASE_CLOSED", "TECH_PRE_DUE", "TECH_OVERDUE", "TECH_ESCALATE"]) {
          const rows = await data.outbox.forDrafts(kind, [draftId], 10);
          expect(rows).toEqual([
            expect.objectContaining({ draftId, draftVersion: 1, source: "SCHEDULE", status: "PENDING", attempts: 0 }),
          ]);
        }
        const key = `contract:${randomUUID()}`;
        const entry = {
          draftId, draftVersion: 1, recipientId: userId, source: "SCHEDULE" as const,
          kind: "CASE_CORRECTION", context: { submissionId: row.id }, dedupeKey: key,
        };
        expect(await data.outbox.enqueue([entry])).toBe(1);
        expect(await data.outbox.enqueue([entry, { ...entry, dedupeKey: key + ":2" }])).toBe(1);
        expect(await data.outbox.forDrafts("CASE_CORRECTION", [draftId], 10)).toHaveLength(2);
        expect(await data.outbox.forDrafts("CASE_CORRECTION", [], 10)).toEqual([]);
        const counts = await data.outbox.statusCounts();
        expect(counts.find(({ status }) => status === "PENDING")?.count).toBeGreaterThanOrEqual(6);

        expect(await w.notificationCount(userId)).toBe(0);
        await data.notifications.create([
          { userId, type: "TRAINING_CASE_REMINDER", title: "Ujian", message: "Mesej latihan ".repeat(400) },
        ]);
        expect(await w.notificationCount(userId)).toBe(1);
      });
    });

    it("queues a supervisor reminder once for an inactive draft in the PPSK district", async () => {
      const { listInactiveDrafts, remindInactiveDraft } = await import("../apps/api/src/training-reminders");
      await rolledBack(store, async (tx) => {
        const w = fixture.writer(tx);
        const userId = randomUUID();
        await w.user(userId, "APPLICANT");
        const draftId = randomUUID();
        await w.draft(draftId, userId, new Date(Date.now() - 90 * 86_400_000));
        await w.premises(draftId, "SPU");
        const ppskId = randomUUID();
        await w.user(ppskId, "OFFICER");
        const ppsk = officer({
          operator: await w.staff(ppskId, "PPSK", "SPU"),
          role: "PPSK",
        } as Partial<ReviewOfficer>);

        const before = await listInactiveDrafts(tx, ppsk);
        expect(before.drafts.find(({ id }) => id === draftId)).toMatchObject({ version: 1, reminders: [] });
        expect(await remindInactiveDraft(tx, ppsk, draftId, 1)).toEqual({ queued: true });
        expect(await remindInactiveDraft(tx, ppsk, draftId, 1)).toEqual({ queued: false });
        await expect(remindInactiveDraft(tx, ppsk, draftId, 2)).rejects.toMatchObject({ statusCode: 409 });
        await expect(remindInactiveDraft(tx, ppsk, randomUUID(), 1)).rejects.toMatchObject({ statusCode: 404 });
        expect(await w.notificationCount(userId)).toBe(1);
        expect(await w.auditCount(draftId, "SYNTHETIC_DRAFT_REMINDER_QUEUED")).toBe(1);
        const after = await listInactiveDrafts(tx, ppsk);
        expect(after.drafts.find(({ id }) => id === draftId)?.reminders).toEqual([
          expect.objectContaining({ draftId, draftVersion: 1, source: "SUPERVISOR", status: "PENDING" }),
        ]);
      });
    });

    it("rejects a missing permission, another district and a non-supervisor", async () => {
      const { syntheticApplicationReport, syntheticArchiveReport } = await import("../apps/api/src/synthetic-analytics");
      const { listInactiveDrafts, remindInactiveDraft } = await import("../apps/api/src/training-reminders");
      const filters = { from: null, until: null, dueBefore: Date.now() };
      const other = fixture.district === "SPU" ? "SPT" : "SPU";
      const attempts: ((tx: SyntheticCoreTx) => Promise<unknown>)[] = [
        (tx: SyntheticCoreTx) => syntheticApplicationReport(tx, officer({ district: other }), filters),
        (tx: SyntheticCoreTx) => syntheticArchiveReport(tx, officer({ district: other }), 1, null),
        (tx: SyntheticCoreTx) => syntheticApplicationReport(tx, officer({ operator: { ...fixture.officer, csrfHash: "0".repeat(64) } } as Partial<ReviewOfficer>), filters),
        (tx: SyntheticCoreTx) => listInactiveDrafts(tx, officer()),
        (tx: SyntheticCoreTx) => remindInactiveDraft(tx, officer(), randomUUID(), 1),
        // A PPSK label does not grant authority the session's appointment lacks.
        (tx: SyntheticCoreTx) => remindInactiveDraft(tx, officer({ role: "PPSK", district: other } as Partial<ReviewOfficer>), randomUUID(), 1),
      ];
      for (const attempt of attempts)
        await expect(store.transaction(attempt)).rejects.toMatchObject({ statusCode: 403 });
    });

    it("rolls back submissions, outbox rows, notifications and audit together", async () => {
      const ids = await rolledBack(store, async (tx) => {
        const w = fixture.writer(tx);
        const data = portal.portalData(tx);
        const { userId, draftId } = await applicantDraft(tx, w);
        const row = await data.submissions.create({
          draftId, draftVersion: 1, key: randomUUID(), actorId: userId, declarationVersion: "SYNTHETIC-DECL-1",
          policyVersion: "SYNTHETIC-POLICY-1", previousId: null, snapshot: individual("SPU"),
        });
        await data.outbox.enqueue([{
          draftId, draftVersion: 1, recipientId: userId, source: "SCHEDULE", kind: "CASE_CLOSED",
          context: { submissionId: row.id }, dedupeKey: `CASE_CLOSED:${row.id}:once`,
        }]);
        await data.notifications.create([{ userId, type: "TRAINING_CASE_REMINDER", title: "Ujian", message: "Ujian" }]);
        await tx.audit.append({ action: "SYNTHETIC_SUBMISSION_CAPTURED", target: row.id, actorId: userId });
        return { userId, draftId, submissionId: row.id };
      });
      await store.transaction(async (tx) => {
        const data = portal.portalData(tx);
        const w = fixture.writer(tx);
        expect(await data.submissions.read(ids.submissionId)).toBeNull();
        expect(await data.submissions.latest(ids.draftId)).toBeNull();
        expect(await data.outbox.forDrafts("CASE_CLOSED", [ids.draftId], 10)).toEqual([]);
        expect(await w.notificationCount(ids.userId)).toBe(0);
        expect(await tx.audit.list(ids.submissionId, ["SYNTHETIC_SUBMISSION_CAPTURED"], 5)).toEqual([]);
      });
    });
  });
}

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

const pgUrl = process.env.TEST_DATABASE_URL ?? "";
const pgEnabled = pgUrl !== "" && /_test$/.test(new URL(pgUrl).pathname);
contract("postgres", pgEnabled, async () => {
  const { db } = await import("../apps/api/src/core");
  const { postgresCoreStore } = await import("../apps/api/src/synthetic-store/postgres");
  const userId = randomUUID();
  const sessionId = sha(randomUUID());
  const csrfHash = sha(randomUUID());
  await db.user.create({
    data: { id: userId, name: "Pegawai Kontrak Portal", email: `portal-contract-${userId}@example.test`,
      phone: "0100000000", kind: "OFFICER", emailVerified: true },
  });
  await db.userRoleAssignment.create({
    data: { userId, roleId: "PIC_KAWASAN", districtId: "SPU", reference: "PORTAL CONTRACT" },
  });
  await db.session.create({
    data: { id: sessionId, userId, activeRole: "PIC_KAWASAN", mfaVerified: true, csrfHash,
      expiresAt: new Date(Date.now() + 3_600_000) },
  });
  return {
    store: postgresCoreStore,
    fixture: {
      officer: { id: sessionId, userId, activeRole: "PIC_KAWASAN", csrfHash },
      district: "SPU",
      writer(tx) {
        const pg = tx.pg!;
        return {
          async user(id, kind) {
            await pg.user.create({
              data: { id, name: "Pengguna Kontrak", email: `portal-contract-${id}@example.test`, phone: "0100000000",
                kind, emailVerified: true },
            });
          },
          async staff(user, role, district) {
            const id = sha(randomUUID());
            const csrf = sha(randomUUID());
            await pg.userRoleAssignment.create({
              data: { userId: user, roleId: role, districtId: district, reference: "PORTAL CONTRACT",
                startsAt: new Date(Date.now() - 86_400_000) },
            });
            await pg.session.create({
              data: { id, userId: user, activeRole: role, mfaVerified: true, csrfHash: csrf,
                expiresAt: new Date(Date.now() + 3_600_000) },
            });
            return { id, userId: user, activeRole: role, csrfHash: csrf };
          },
          async draft(id, user, updatedAt) {
            await pg.applicationDraft.create({
              data: { id, initiatedByUserId: user, capacity: "INDIVIDUAL", officialApplicantUserId: user,
                initiatorSnapshot: {}, applicantSnapshot: {}, ...(updatedAt && { updatedAt }) },
            });
          },
          async premises(draftId, district) {
            const premise = await pg.applicationPremises.create({
              data: { draftId, districtId: district, buildingType: "Asrama", accommodationUnits: 1 },
            });
            const floor = await pg.premiseFloor.create({
              data: { draftId, floorLabel: "Tingkat 1", position: 1, rooms: 1, beds: 2, workers: 2,
                areaSqm: "12.50", facilities: ["tandas"] },
            });
            const unit = await pg.premiseUnit.create({
              data: { premiseId: premise.id, draftId, unitLabel: "U1", normalizedLabel: "u1" },
            });
            await pg.premiseUnitFloor.create({ data: { unitId: unit.id, floorId: floor.id, draftId } });
            return { floorId: floor.id, unitId: unit.id };
          },
          async audit(target, action, metadata, activeRole, createdAt) {
            await pg.auditLog.create({
              data: { action, target, activeRole, createdAt, outcome: "SUCCESS",
                metadata: metadata === null ? undefined : (metadata as object) },
            });
          },
          notificationCount: (user) => pg.notification.count({ where: { userId: user } }),
          auditCount: (target, action) => pg.auditLog.count({ where: { target, action } }),
          async tamperSubmission(id, mode) {
            if (mode === "UPDATE")
              await pg.$executeRaw`UPDATE synthetic_submissions SET "policyVersion" = 'SYNTHETIC-X' WHERE id = ${id}`;
            else await pg.$executeRaw`DELETE FROM synthetic_submissions WHERE id = ${id}`;
          },
        };
      },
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
  const oracledb = (await import("oracledb")).default;
  const { oracleConfig } = await import("../apps/api/src/oracle/config");
  const { createOraclePool } = await import("../apps/api/src/oracle/pool");
  const { timestamp } = await import("../apps/api/src/oracle/query");
  const { oracleSyntheticStore } = await import("../apps/api/src/synthetic-store/oracle");
  const { labActorId, labSessionHash } = await import("../scripts/oracle/lab");
  const runtimeEnv = parse(await readFile(runtimeFile!));
  const owner = await createOraclePool(oracleConfig(parse(await readFile(ownerFile!)), "install"));
  // Fixture setup only: keep the lab officer session current.
  await owner.transaction((connection) =>
    connection.execute(
      `UPDATE STL_SESSIONS SET EXPIRES_AT=SYSTIMESTAMP + INTERVAL '15' MINUTE WHERE ID=:id AND USER_ID=:actor`,
      { id: labSessionHash, actor: labActorId },
    ),
  );
  await owner.close();
  const runtime = await createOraclePool(oracleConfig(runtimeEnv, "runtime"));
  const schema = runtimeEnv.ORACLE_SCHEMA;
  if (!/^STL_LAB_[A-Z][A-Z0-9_]{0,19}$/.test(schema ?? "")) throw Error("Lab schema required.");
  const t = (name: string) => `${schema}.${name}`;
  return {
    store: oracleSyntheticStore(runtime),
    fixture: {
      officer: { id: labSessionHash, userId: labActorId, activeRole: "PIC_KAWASAN", csrfHash: sha("STL_LAB_CSRF_62") },
      district: "SPU",
      writer(tx) {
        const c = tx.oracle!;
        const count = async (sql: string, binds: Record<string, string>) =>
          Number(((await c.execute<[number]>(sql, binds)).rows ?? [[0]])[0][0]);
        return {
          async user(id, kind) {
            await c.execute(
              `INSERT INTO ${t("STL_USERS")} (ID,NAME,EMAIL,PHONE,KIND,EMAIL_VERIFIED,UPDATED_AT)
               VALUES (:id,'Pengguna Kontrak',:email,'0100000000',:kind,1,SYSTIMESTAMP)`,
              { id, email: `portal-contract-${id}@example.test`, kind },
            );
          },
          async staff(user, role, district) {
            const id = sha(randomUUID());
            const csrf = sha(randomUUID());
            await c.execute(
              `INSERT INTO ${t("STL_USER_ROLE_ASSIGNMENTS")} (ID,USER_ID,ROLE_ID,DISTRICT_ID,REFERENCE,STARTS_AT)
               VALUES (:id,:userRef,:role,:district,'PORTAL CONTRACT',SYSTIMESTAMP - INTERVAL '1' DAY)`,
              { id: randomUUID(), userRef: user, role, district },
            );
            await c.execute(
              `INSERT INTO ${t("STL_SESSIONS")} (ID,USER_ID,ACTIVE_ROLE,MFA_VERIFIED,CSRF_HASH,EXPIRES_AT)
               VALUES (:id,:userRef,:role,1,:csrf,SYSTIMESTAMP + INTERVAL '1' HOUR)`,
              { id, userRef: user, role, csrf },
            );
            return { id, userId: user, activeRole: role, csrfHash: csrf };
          },
          async draft(id, user, updatedAt) {
            await c.execute(
              `INSERT INTO ${t("STL_APPLICATION_DRAFTS")}
                 (ID,INITIATED_BY_USER_ID,CAPACITY,OFFICIAL_APPLICANT_USER_ID,INITIATOR_SNAPSHOT,APPLICANT_SNAPSHOT,UPDATED_AT)
               VALUES (:id,:userRef,'INDIVIDUAL',:userRef,'{}','{}',NVL(:updatedAt,SYSTIMESTAMP))`,
              { id, userRef: user, updatedAt: timestamp(updatedAt ?? null) },
            );
          },
          async premises(draftId, district) {
            const premiseId = randomUUID();
            const floorId = randomUUID();
            const unitId = randomUUID();
            await c.execute(
              `INSERT INTO ${t("STL_APPLICATION_PREMISES")} (ID,DRAFT_ID,DISTRICT_ID,BUILDING_TYPE,ACCOMMODATION_UNITS,UPDATED_AT)
               VALUES (:premiseId,:draftId,:district,'Asrama',1,SYSTIMESTAMP)`,
              { premiseId, draftId, district },
            );
            await c.execute(
              `INSERT INTO ${t("STL_PREMISE_FLOORS")} (ID,DRAFT_ID,FLOOR_LABEL,POSITION,ROOMS,BEDS,WORKERS,AREA_SQM,FACILITIES)
               VALUES (:floorId,:draftId,'Tingkat 1',1,1,2,2,12.5,'["tandas"]')`,
              { floorId, draftId },
            );
            await c.execute(
              `INSERT INTO ${t("STL_PREMISE_UNITS")} (ID,PREMISE_ID,DRAFT_ID,UNIT_LABEL,NORMALIZED_LABEL)
               VALUES (:unitId,:premiseId,:draftId,'U1','u1')`,
              { unitId, premiseId, draftId },
            );
            await c.execute(
              `INSERT INTO ${t("STL_PREMISE_UNIT_FLOORS")} (UNIT_ID,FLOOR_ID,DRAFT_ID) VALUES (:unitId,:floorId,:draftId)`,
              { unitId, floorId, draftId },
            );
            return { floorId, unitId };
          },
          async audit(target, action, metadata, activeRole, createdAt) {
            await c.execute(
              `INSERT INTO ${t("STL_AUDIT_LOGS")} (ID,ACTIVE_ROLE,ACTION,TARGET,METADATA,CREATED_AT)
               VALUES (:id,:activeRole,:action,:target,:metadata,:createdAt)`,
              {
                id: randomUUID(), activeRole, action, target,
                metadata: { val: metadata === null ? null : JSON.stringify(metadata), type: oracledb.CLOB },
                createdAt: timestamp(createdAt),
              },
            );
          },
          notificationCount: (user) =>
            count(`SELECT COUNT(*) FROM ${t("STL_NOTIFICATIONS")} WHERE USER_ID=:userRef`, { userRef: user }),
          auditCount: (target, action) =>
            count(`SELECT COUNT(*) FROM ${t("STL_AUDIT_LOGS")} WHERE TARGET=:target AND ACTION=:action`, { target, action }),
          async tamperSubmission(id, mode) {
            await c.execute(
              mode === "UPDATE"
                ? `UPDATE ${t("STL_SYNTHETIC_SUBMISSIONS")} SET POLICY_VERSION='SYNTHETIC-X' WHERE ID=:id`
                : `DELETE FROM ${t("STL_SYNTHETIC_SUBMISSIONS")} WHERE ID=:id`,
              { id },
            );
          },
        };
      },
      cleanup: () => runtime.close(),
    },
  };
});
