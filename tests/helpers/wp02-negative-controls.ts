import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect } from "vitest";
import { db } from "../../apps/api/src/core";
import { authorityDenialActions } from "../../apps/api/src/synthetic-authority-denial";

type Actor = { id: string; role: string; headers: Record<string, string> };
type Control = "K21" | "K22";
type Target = { id: string; version: number; waiverId?: string };

const root = "/api/synthetic-portal";
const ordered = { orderBy: { id: "asc" as const } };
const historyActions = [
  "SYNTHETIC_PORTAL_COMPLETION",
  "SYNTHETIC_PORTAL_COMPLETE",
  "SYNTHETIC_PORTAL_REGISTERED",
  "SYNTHETIC_FINANCIAL_WAIVER",
  "SYNTHETIC_ARCHIVE_CONTROL",
];

function metadata(value: Prisma.JsonValue | null): Prisma.JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected staged event metadata");
  }
  return value;
}

async function readBusinessState() {
  return db.$transaction(async (tx) => ({
    cases: await tx.syntheticSubmission.findMany(ordered),
    financialJournal: await tx.syntheticFinancialEntry.findMany(ordered),
    invoiceVersions: await tx.syntheticInvoiceVersion.findMany({ orderBy: { invoiceId: "asc" } }),
    financialAdjustments: await tx.syntheticFinancialAdjustment.findMany(ordered),
    recollections: await tx.syntheticRecollectionEntry.findMany(ordered),
    drafts: await tx.applicationDraft.findMany(ordered),
    premises: await tx.applicationPremises.findMany(ordered),
    floors: await tx.premiseFloor.findMany(ordered),
    units: await tx.premiseUnit.findMany(ordered),
    unitFloors: await tx.premiseUnitFloor.findMany({ orderBy: [{ unitId: "asc" }, { floorId: "asc" }] }),
    documents: await tx.applicationDocument.findMany(ordered),
    documentScopes: await tx.draftDocumentScope.findMany({ orderBy: { documentId: "asc" } }),
    bktAttachments: await tx.bktAttachment.findMany(ordered),
    bktPaperBindings: await tx.bktPaperAttachment.findMany({
      orderBy: [{ submissionId: "asc" }, { paperVersion: "asc" }, { attachmentId: "asc" }],
    }),
    successorLinks: await tx.$queryRaw<object[]>`SELECT * FROM synthetic_reopen_links ORDER BY "submissionId"`,
    history: await tx.auditLog.findMany({ ...ordered, where: { outcome: { not: "DENIED" } } }),
    notifications: await tx.notification.findMany(ordered),
    reminderOutbox: await tx.trainingReminderOutbox.findMany(ordered),
    emailDelivery: await tx.emailDeliveryLog.findMany(ordered),
  }), { isolationLevel: "RepeatableRead" });
}

async function businessDigest() {
  const state = await readBusinessState();
  return Object.fromEntries(Object.entries(state).map(([name, rows]) => [
    name,
    { rows: rows.length, sha256: createHash("sha256").update(JSON.stringify(rows)).digest("hex") },
  ]));
}

export async function verifyWp02NegativeControls(
  app: FastifyInstance,
  staged: { waiver: string; reopen: string; companyDraft: string },
  actors: { supervisor: Actor; finance: Actor; records: Actor; senior: Actor; director: Actor; representative: Actor },
  reportPath: string,
) {
  function eventKey(control: Control, payload: Prisma.JsonValue | null) {
    return metadata(payload)[control === "K21" ? "event" : "action"];
  }
  const proposal = { K21: "PROPOSED", K22: "REQUEST_EXCEPTIONAL_REOPEN" };
  const review = { K21: "REVIEWED", K22: "REVIEW_EXCEPTIONAL_REOPEN" };
  const reviewer = { K21: actors.finance, K22: actors.records };
  const approver = { K21: actors.senior, K22: actors.director };
  const ids = { K21: staged.waiver, K22: staged.reopen };

  // Generate new synthetic history with one actor reflecting a previous role.
  // The genuine staged approval and its append-only events remain untouched.
  async function clone(control: Control, collision: "reviewer-proposer" | "approver-proposer" | "approver-reviewer"): Promise<Target> {
    const source = await db.syntheticSubmission.findUniqueOrThrow({ where: { id: ids[control] }, include: { draft: true } });
    const { draft, ...submission } = source;
    const id = randomUUID();
    const draftCopy = await db.applicationDraft.create({
      data: {
        initiatedByUserId: draft.initiatedByUserId,
        officialApplicantUserId: draft.officialApplicantUserId,
        capacity: draft.capacity,
        initiatorSnapshot: draft.initiatorSnapshot as Prisma.InputJsonValue,
        applicantSnapshot: draft.applicantSnapshot as Prisma.InputJsonValue,
        status: draft.status,
        version: draft.version,
      },
    });
    await db.syntheticSubmission.create({
      data: { ...submission, id, key: id, previousId: null, draftId: draftCopy.id, snapshot: submission.snapshot as Prisma.InputJsonValue },
    });

    const receipts = new Map<string, string>();
    const invoices = new Map<string, string>();
    if (control === "K21") {
      const entries = await db.syntheticFinancialEntry.findMany({ where: { submissionId: source.id }, orderBy: { createdAt: "asc" } });
      for (const entry of entries) {
        const entryId = randomUUID();
        const invoiceId = invoices.get(entry.invoiceId) ?? randomUUID();
        invoices.set(entry.invoiceId, invoiceId);
        receipts.set(entry.id, entryId);
        await db.syntheticFinancialEntry.create({ data: { ...entry, id: entryId, submissionId: id, invoiceId } });
      }
      const adjustments = await db.syntheticFinancialAdjustment.findMany({ where: { submissionId: source.id }, orderBy: { step: "asc" } });
      for (const entry of adjustments) {
        await db.syntheticFinancialAdjustment.create({
          data: { ...entry, id: randomUUID(), submissionId: id, receiptId: receipts.get(entry.receiptId)! },
        });
      }
    }

    const events = await db.auditLog.findMany({
      where: { target: source.id, outcome: "SUCCESS", action: { in: historyActions } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const workflow = control === "K21" ? "SYNTHETIC_FINANCIAL_WAIVER" : "SYNTHETIC_ARCHIVE_CONTROL";
    const reviewEvent = events.find(({ action, metadata: data }) => action === workflow && eventKey(control, data) === review[control])!;
    const reviewed = metadata(reviewEvent.metadata);
    const waiverId = typeof reviewed.waiverId === "string" ? reviewed.waiverId : undefined;
    let version = 0;
    const copied: Prisma.AuditLogCreateManyInput[] = [];
    for (const event of events) {
      const { action, activeRole, createdAt, outcome } = event;
      let actorId = event.actorId;
      let data = event.metadata as Prisma.InputJsonValue;
      if (action === workflow) {
        const original = metadata(event.metadata);
        const key = eventKey(control, event.metadata);
        const isReview = event.id === reviewEvent.id;
        const isProposal = key === proposal[control] && (control === "K22" || original.waiverId === waiverId);
        if (isReview && collision === "reviewer-proposer") continue;
        if (isProposal && collision === "reviewer-proposer") actorId = reviewer[control].id;
        if ((isProposal && collision === "approver-proposer") || (isReview && collision === "approver-reviewer")) {
          actorId = approver[control].id;
        }
        if (control === "K21") {
          const receiptId = receipts.get(String(original.receiptId));
          if (!receiptId) throw new Error("Missing staged receipt for waiver history");
          data = { ...original, receiptId } as Prisma.InputJsonValue;
        } else {
          version++;
        }
      }
      copied.push({ action, actorId, activeRole, metadata: data, createdAt, outcome, target: id });
    }
    await db.auditLog.createMany({ data: copied });
    return { id, version, waiverId };
  }

  function post(control: Control, target: Target, actor: Actor, action: string) {
    const url = control === "K21"
      ? `${root}/reviews/${target.id}/financial-waivers`
      : `${root}/completion/${target.id}/records`;
    const payload = control === "K21"
      ? { action, waiverId: target.waiverId, reason: "Pengesahan kawalan negatif latihan WP02." }
      : {
          action, version: target.version, reason: "Pengesahan kawalan negatif latihan WP02.",
          ...(action === review.K22 ? { recommendation: "SUPPORT" } : {}),
        };
    return app.inject({ method: "POST", url, payload, headers: actor.headers, remoteAddress: actor.headers["x-staylink-demo-client"] });
  }

  const results: Array<{
    control: Control; scenario: string; action: string; status: number; message: string;
    caseId: string; actorId: string; role: string; sentAt: Date; receivedAt: Date;
    denials: Array<{
      id: string; createdAt: Date; action: string; actorMatches: boolean; role: string | null; target: string;
    }>;
    linkedDenial: boolean; classification?: string; before: Awaited<ReturnType<typeof businessDigest>>;
    after: Awaited<ReturnType<typeof businessDigest>>;
  }> = [];
  async function denied(
    control: Control, scenario: string, target: Target, actor: Actor, action: string, status: number, message: string,
  ) {
    const denialsBefore = await db.auditLog.findMany({ ...ordered, where: { outcome: "DENIED" }, select: { id: true } });
    const auditIds = new Set(denialsBefore.map(({ id }) => id));
    const before = await businessDigest();
    const sentAt = new Date();
    const response = await post(control, target, actor, action);
    const receivedAt = new Date();
    const after = await businessDigest();
    const newDenials = (await db.auditLog.findMany({ ...ordered, where: { outcome: "DENIED" } })).filter(({ id }) => !auditIds.has(id));
    const denials = newDenials.map((entry) => ({
      id: entry.id,
      createdAt: entry.createdAt,
      action: entry.action,
      actorMatches: entry.actorId === actor.id,
      role: entry.activeRole,
      target: entry.target === target.id ? "case" : entry.target === "profile" ? "profile" : "other",
    }));
    const matches = newDenials.filter((entry) => entry.action === authorityDenialActions[control]);
    const entry = matches[0];
    const event = entry?.metadata ? metadata(entry.metadata) : undefined;
    const classification = typeof event?.classification === "string" ? event.classification : undefined;
    const expectedClassification = scenario.includes("appointment")
      ? { expired: "APPOINTMENT_EXPIRED", revoked: "APPOINTMENT_REVOKED", "wrong-district": "APPOINTMENT_OUTSIDE_DISTRICT" }[scenario.split(" ")[0]]
      : scenario === "open recollection after review" ? "OPEN_RECOLLECTION" : "SAME_ACTOR";
    const linkedDenial = matches.length === 1 && entry.actorId === actor.id && entry.activeRole === actor.role &&
      entry.target === target.id && event?.action === action;
    results.push({
      control, scenario, action, status: response.statusCode, message: response.json().message,
      caseId: target.id, actorId: actor.id, role: actor.role, sentAt, receivedAt,
      denials, linkedDenial, classification, before, after,
    });
    const label = `${control}: ${scenario} (${action})`;
    if (process.env.STAYLINK_WP02_REQUIRE_DENIAL_AUDIT === "true") {
      expect.soft(matches, label).toHaveLength(1);
      expect.soft(event, label).toEqual({
        action, status, requestId: entry?.id, classification: expectedClassification,
        appointment: {
          district: scenario === "wrong-district appointment" ? "SPT" : "SPU",
          status: scenario === "revoked appointment" ? "REVOKED" : "ACTIVE",
          startsAt: expect.any(String),
          endsAt: scenario === "expired appointment" ? expect.any(String) : null,
        },
      });
      expect.soft(entry?.id, label).toMatch(/^[0-9a-f-]{36}$/);
      if (entry) {
        expect.soft(entry.createdAt.getTime(), label).toBeGreaterThanOrEqual(sentAt.getTime() - 1_000);
        expect.soft(entry.createdAt.getTime(), label).toBeLessThanOrEqual(receivedAt.getTime() + 1_000);
      }
    }
    expect.soft(response.statusCode, label).toBe(status);
    expect.soft(response.json(), label).toEqual({ message });
    for (const [name, protectedState] of Object.entries(before)) {
      expect.soft(after[name], `${label}: ${name}`).toEqual(protectedState);
    }
  }

  const boundaryChecks: Array<{ control: Control; action: string; status: number }> = [];
  for (const control of ["K21", "K22"] as const) {
    const reviewAction = control === "K21" ? "REVIEW" : "REVIEW_EXCEPTIONAL_REOPEN";
    const approval = control === "K21" ? "APPROVE" : "APPROVE_EXCEPTIONAL_REOPEN";
    const rejection = control === "K21" ? "REJECT" : "REJECT_EXCEPTIONAL_REOPEN";
    const sameActor = control === "K21"
      ? "Pengesahan sendiri tidak dibenarkan." : "Keputusan buka semula memerlukan pegawai bebas.";
    for (const collision of ["reviewer-proposer", "approver-proposer", "approver-reviewer"] as const) {
      const target = await clone(control, collision);
      if (collision === "reviewer-proposer") {
        await denied(control, collision, target, reviewer[control], reviewAction, 403, sameActor);
      } else {
        await denied(control, collision, target, approver[control], approval, 403, sameActor);
        await denied(control, collision, target, approver[control], rejection, 403, sameActor);
      }
    }

    const id = ids[control];
    const events = await db.auditLog.findMany({ where: {
      target: id, action: control === "K21" ? "SYNTHETIC_FINANCIAL_WAIVER" : "SYNTHETIC_ARCHIVE_CONTROL",
    } });
    const reviewed = metadata(events.find((entry) => eventKey(control, entry.metadata) === review[control])!.metadata);
    const target = { id, version: events.length, waiverId: typeof reviewed.waiverId === "string" ? reviewed.waiverId : undefined };
    const actor = approver[control];
    const grant = await db.userRoleAssignment.findFirstOrThrow({ where: { userId: actor.id, roleId: actor.role, districtId: "SPU" } });
    expect(grant.status).toBe("ACTIVE");
    expect(grant.endsAt).toBeNull();
    const where = { id: grant.id };
    const noPermission = "Anda tidak mempunyai kebenaran untuk tindakan ini.";
    try {
      await db.userRoleAssignment.update({ where, data: { endsAt: new Date(Date.now() - 1_000) } });
      await denied(control, "expired appointment", target, actor, approval, 403, noPermission);
      await db.userRoleAssignment.update({ where, data: { status: "REVOKED", endsAt: grant.endsAt } });
      await denied(control, "revoked appointment", target, actor, approval, 403, noPermission);
      await db.userRoleAssignment.update({ where, data: { status: "ACTIVE", districtId: "SPT" } });
      const wrongDistrict = control === "K21"
        ? "Tugasan kewangan latihan tidak tersedia." : "Daftar rekod latihan tidak tersedia.";
      await denied(control, "wrong-district appointment", target, actor, approval, 404, wrongDistrict);
    } finally {
      await db.userRoleAssignment.update({ where, data: { status: grant.status, endsAt: grant.endsAt, districtId: grant.districtId } });
    }

    const beforeBoundary = await businessDigest();
    for (const action of ["SETTLE_SECOND", "CLOSE"]) {
      const boundary = await app.inject({
        method: "POST", url: `${root}/completion/${id}`, headers: actor.headers,
        payload: { version: 0, command: { action } },
      });
      expect.soft(boundary.statusCode, `${control}: ${action}`).toBe(404);
      expect.soft(boundary.json()).toEqual({ message: "Tiada pelantikan latihan dalam skop ini." });
      boundaryChecks.push({ control, action, status: boundary.statusCode });
    }
    if (control === "K22") {
      const ordinary = await post(control, target, actor, "APPROVE_REOPEN");
      expect.soft(ordinary.statusCode, "K22: ordinary Records decision").toBe(403);
      expect.soft(ordinary.json()).toEqual({ message: "Peranan rekod latihan tidak membenarkan tindakan ini." });
      boundaryChecks.push({ control, action: "APPROVE_REOPEN", status: ordinary.statusCode });

      const url = `${root}/drafts/${staged.companyDraft}`;
      const representative = await app.inject({ url, headers: actors.representative.headers });
      expect.soft(representative.statusCode, "K22: valid representative access on same company draft").toBe(200);
      const director = await app.inject({ url, headers: actor.headers });
      expect.soft(director.statusCode, "K22: Director lacks representative access").toBe(403);
      expect.soft(director.json()).toEqual({ message: "Anda tidak mempunyai kebenaran untuk tindakan ini." });
      boundaryChecks.push({ control, action: "REPRESENTATIVE_DRAFT", status: director.statusCode });
    }
    expect.soft(await businessDigest(), `${control}: role-boundary state`).toEqual(beforeBoundary);

    if (control === "K21") {
      const recollectionId = randomUUID();
      const url = `${root}/reviews/${id}/financial-recollections`;
      const issued = await app.inject({
        method: "POST", url, headers: actors.supervisor.headers,
        payload: { action: "ISSUE", stage: 2, amountSen: 1, recollectionId, reason: "Kutipan semula latihan WP02." },
      });
      expect(issued.statusCode, "K21: recollection issued after waiver review").toBe(200);
      expect(issued.json().recollections).toEqual(expect.arrayContaining([
        expect.objectContaining({ recollectionId, status: "ISSUED" }),
      ]));
      await denied(control, "open recollection after review", target, actor, approval, 409, "Cadangan pengecualian tidak lagi sah.");
      const cancelled = await app.inject({
        method: "POST", url, headers: actors.finance.headers,
        payload: { action: "CANCEL", recollectionId, reason: "Tamat semakan kawalan negatif latihan WP02." },
      });
      expect(cancelled.statusCode, "K21: Finance cancels synthetic recollection").toBe(200);
    }

    const positive = await post(control, target, actor, approval);
    expect(positive.statusCode, `${control}: independent control`).toBe(200);
    if (control === "K21") {
      expect(positive.json().waivers).toEqual(expect.arrayContaining([
        expect.objectContaining({ waiverId: target.waiverId, status: "APPROVED" }),
      ]));
    } else {
      expect(positive.json()).toMatchObject({ reopenStatus: "APPROVED", successorDraftId: expect.any(String) });
      const successor = positive.json().successorDraftId;
      expect(await db.$queryRaw`SELECT "successorDraftId" FROM synthetic_reopen_links WHERE "submissionId" = ${target.id}`)
        .toEqual([{ successorDraftId: successor }]);
    }
  }

  await writeFile(reportPath, JSON.stringify({ negativeControls: results, boundaryChecks }, null, 2), { mode: 0o600, flag: "wx" });
  for (const row of results) {
    const changed = Object.keys(row.before).filter((key) => row.before[key].sha256 !== row.after[key].sha256);
    console.info(JSON.stringify({
      control: row.control, scenario: row.scenario, action: row.action, status: row.status,
      message: row.message,
      denials: row.denials.map(({ action, actorMatches, role, target }) => ({ action, actorMatches, role, target })),
      linkedDenial: row.linkedDenial, classification: row.classification, changed,
    }));
    if (process.env.STAYLINK_WP02_REQUIRE_DENIAL_AUDIT === "true") {
      expect.soft(row.linkedDenial, `${row.control} ${row.scenario} ${row.action}: missing case/action denial audit`).toBe(true);
    }
  }
}
