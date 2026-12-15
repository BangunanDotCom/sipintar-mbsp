import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { applicant } from "./application-drafts.js";
import { fail } from "./auth.js";
import { db } from "./core.js";
import { authorizedDraft } from "./premise-floors.js";
import { completionSandbox } from "./synthetic-completion-gate.js";
import { session } from "./auth.js";
import {
  type FinanceRole,
  lockFinanceCase,
  syntheticFinanceOfficer,
} from "./synthetic-finance-officer.js";
import {
  loadSyntheticReview,
  lockSyntheticReview,
  syntheticReviewOfficer,
} from "./synthetic-portal-review.js";
import { lockSyntheticApplicantSession } from "./synthetic-portal-session.js";
import { requireSyntheticSnapshotAuthority } from "./synthetic-submissions.js";

type Tx = Prisma.TransactionClient;
const auditAction = "SYNTHETIC_FINANCIAL_ADJUSTMENT";
const caseParams = z.strictObject({ id: z.uuid() });
const reason = z.string().trim().min(5).max(500);
const request = z.strictObject({
  requestId: z.uuid(),
  stage: z.union([z.literal(1), z.literal(2)]),
  kind: z.enum(["REFUND", "DISPUTE", "ADJUSTMENT"]),
  amountSen: z.number().int().positive().max(2147483647),
  reason,
});
const decision = z.strictObject({
  requestId: z.uuid(),
  action: z.enum(["REVIEW", "APPROVE", "REJECT"]),
  reason,
});

const selectEvent = {
  requestId: true,
  receiptId: true,
  actorId: true,
  step: true,
  kind: true,
  event: true,
  amountSen: true,
  reason: true,
  createdAt: true,
} as const;

type Event = Prisma.SyntheticFinancialAdjustmentGetPayload<{
  select: typeof selectEvent;
}>;

async function readHistory(tx: Tx, submissionId: string) {
  const rows = await tx.syntheticFinancialAdjustment.findMany({
    where: { submissionId },
    select: selectEvent,
    orderBy: [{ createdAt: "asc" }, { requestId: "asc" }, { step: "asc" }],
    take: 151,
  });
  if (rows.length > 150) fail(409, "Sejarah pelarasan latihan melebihi had.");
  const grouped = new Map<string, Event[]>();
  for (const row of rows) {
    const items = grouped.get(row.requestId) ?? [];
    items.push(row);
    grouped.set(row.requestId, items);
  }
  for (const items of grouped.values()) {
    items.sort((left, right) => left.step - right.step);
    const original = items[0];
    if (
      items.some(
        (item, i) =>
          item.step !== i + 1 ||
          item.receiptId !== original.receiptId ||
          item.amountSen !== original.amountSen ||
          item.kind !== original.kind,
      )
    )
      fail(409, "Sejarah pelarasan latihan tidak konsisten.");
  }
  return grouped;
}

// K14/K21: a full-stage reversal is cleared only by a recollection or an
// approved financial waiver. Waivers are append-only audit events:
// PROPOSED (PPSK) -> REVIEWED (KEWANGAN) -> APPROVED/REJECTED (the configured
// authorised financial officer). KEWANGAN may also reject at review. Three
// different officers are required. Journals written under K14 (PROPOSED ->
// decision by KEWANGAN) remain readable on replay.
const waiverAction = "SYNTHETIC_FINANCIAL_WAIVER";
const waiverEvent = z.strictObject({
  waiverId: z.uuid(),
  stage: z.union([z.literal(1), z.literal(2)]),
  receiptId: z.string().min(1),
  amountSen: z.number().int().positive(),
  event: z.enum(["PROPOSED", "REVIEWED", "APPROVED", "REJECTED"]),
  reason,
});
type Waiver = z.infer<typeof waiverEvent> & { actorId: string | null; role: string | null; createdAt: Date };

/**
 * K21: roles that may be configured as the synthetic authorised financial
 * officer for waivers. The choice must follow a formal MBSP delegation; none
 * is assumed here. Default: PEGAWAI_KEWANGAN_KANAN.
 */
export const waiverApproverRoles = ["PEGAWAI_KEWANGAN_KANAN", "PENGARAH_BANGUNAN"] as const;
export function waiverApproverRole(env = process.env): (typeof waiverApproverRoles)[number] {
  const parsed = z.enum(waiverApproverRoles)
    .safeParse(env.STAYLINK_SYNTHETIC_WAIVER_APPROVER_ROLE ?? "PEGAWAI_KEWANGAN_KANAN");
  if (!parsed.success) throw Error("Peranan pelulus pengecualian kewangan latihan tidak sah.");
  return parsed.data;
}

async function readWaivers(tx: Tx, submissionId: string) {
  const rows = await tx.auditLog.findMany({
    where: { target: submissionId, action: waiverAction, outcome: "SUCCESS" },
    select: { metadata: true, actorId: true, activeRole: true, createdAt: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 101,
  });
  if (rows.length > 100) fail(409, "Sejarah pengecualian kewangan latihan melebihi had.");
  const waivers = new Map<string, Waiver[]>();
  for (const row of rows) {
    const parsed = waiverEvent.safeParse(row.metadata);
    if (!parsed.success) fail(409, "Sejarah pengecualian kewangan latihan tidak sah.");
    const items = waivers.get(parsed.data.waiverId) ?? [];
    items.push({ ...parsed.data, actorId: row.actorId, role: row.activeRole, createdAt: row.createdAt });
    waivers.set(parsed.data.waiverId, items);
  }
  const deciders: readonly string[] = [...waiverApproverRoles, "KEWANGAN"];
  for (const items of waivers.values()) {
    const [proposal, ...rest] = items;
    const actors = new Set(items.map(({ actorId }) => actorId));
    const reviewed = rest[0]?.event === "REVIEWED";
    const decision = reviewed ? rest[1] : rest[0];
    if (proposal.event !== "PROPOSED" || rest.length > (reviewed ? 2 : 1) ||
        actors.size !== items.length || items.some(({ actorId }) => !actorId) ||
        rest.some((item) => item.receiptId !== proposal.receiptId ||
          item.amountSen !== proposal.amountSen || item.stage !== proposal.stage) ||
        (reviewed && rest[0].role !== "KEWANGAN") ||
        (decision && (!["APPROVED", "REJECTED"].includes(decision.event) ||
          // Live K21: an approval needs the review and an authorised role;
          // K14 journals (no review) were decided by KEWANGAN.
          (reviewed ? !(waiverApproverRoles as readonly string[]).includes(decision.role ?? "")
            : !deciders.includes(decision.role ?? "")))))
      fail(409, "Sejarah pengecualian kewangan latihan tidak konsisten.");
  }
  return waivers;
}

// K21: recollection obligations (append-only table, trigger-guarded).
const recollectionValidity = 14 * 24 * 60 * 60 * 1000;
async function readRecollections(tx: Tx, submissionId: string) {
  const rows = await tx.syntheticRecollectionEntry.findMany({
    where: { submissionId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 151,
  });
  if (rows.length > 150) fail(409, "Sejarah kutipan semula latihan melebihi had.");
  const grouped = new Map<string, typeof rows>();
  for (const row of rows) {
    const items = grouped.get(row.recollectionId) ?? [];
    items.push(row);
    grouped.set(row.recollectionId, items);
  }
  for (const items of grouped.values()) {
    const [issued, terminal, extra] = items;
    if (issued.event !== "ISSUED" || extra || (terminal && (terminal.event === "ISSUED" ||
        terminal.amountSen !== issued.amountSen || terminal.receiptId !== issued.receiptId ||
        terminal.actorId === issued.actorId)))
      fail(409, "Sejarah kutipan semula latihan tidak konsisten.");
  }
  return grouped;
}

async function statement(tx: Tx, submissionId: string) {
  const receipts = await tx.syntheticFinancialEntry.findMany({
    where: { submissionId, event: "RECEIPT" },
    select: { id: true, stage: true, invoiceId: true, amountSen: true },
    orderBy: { stage: "asc" },
  });
  const grouped = await readHistory(tx, submissionId);
  const waivers = await readWaivers(tx, submissionId);
  const recollections = await readRecollections(tx, submissionId);
  const balances = receipts.map((receipt) => {
    if (!z.uuid().safeParse(receipt.invoiceId).success)
      fail(409, "Rujukan resit latihan tidak konsisten.");
    let reservedSen = 0;
    let reversedSen = 0;
    for (const history of grouped.values()) {
      const latest = history.at(-1)!;
      if (latest.receiptId !== receipt.id) continue;
      if (latest.event === "REVERSAL") reversedSen += latest.amountSen;
      if (latest.step < 3) reservedSen += latest.amountSen;
    }
    if (reservedSen + reversedSen > receipt.amountSen)
      fail(409, "Baki pelarasan latihan tidak konsisten.");
    let waivedSen = 0;
    let waiverPending = false;
    for (const items of waivers.values()) {
      if (items[0].receiptId !== receipt.id) continue;
      const latest = items.at(-1)!;
      if (latest.event === "APPROVED") waivedSen += latest.amountSen;
      if (latest.event === "PROPOSED") waiverPending = true;
    }
    let recollectedSen = 0;
    let recollectionOpen: { recollectionId: string; amountSen: number; expiresAt: Date | null } | null = null;
    for (const [recollectionId, items] of recollections) {
      if (items[0].receiptId !== receipt.id) continue;
      const latest = items.at(-1)!;
      if (latest.event === "SETTLED") recollectedSen += latest.amountSen;
      if (latest.event === "ISSUED")
        recollectionOpen = { recollectionId, amountSen: latest.amountSen, expiresAt: latest.expiresAt };
    }
    const netSettledSen = receipt.amountSen - reversedSen;
    // K21: what is still owed after a full reversal (recollected or waived).
    const outstandingSen = netSettledSen === 0
      ? Math.max(0, reversedSen - waivedSen - recollectedSen) : 0;
    if (waivedSen + recollectedSen > reversedSen)
      fail(409, "Baki kutipan semula latihan tidak konsisten.");
    return {
      ...receipt,
      reversedSen,
      reservedSen,
      netSettledSen,
      availableSen: receipt.amountSen - reversedSen - reservedSen,
      waivedSen,
      waiverPending,
      recollectedSen,
      recollectionOpen,
      outstandingSen,
      // A stage whose whole receipt was reversed and is not yet cleared by
      // recollection and/or an authorised waiver.
      fullyReversed: reversedSen > 0 && netSettledSen === 0 && outstandingSen > 0,
    };
  });
  return { balances, grouped, waivers, recollections };
}

/**
 * F-10 / K14 closure eligibility. Pending adjustments or waivers block
 * closure; a full-stage reversal blocks it until waived or recollected; a
 * partial reversal leaves a valid (positive) net settlement and does not.
 */
export async function syntheticPaymentStanding(tx: Tx, submissionId: string) {
  const { balances } = await statement(tx, submissionId);
  return {
    reversed: (stage: 1 | 2) =>
      balances.some((row) => row.stage === stage && row.reversedSen > 0),
    pending: balances.some((row) => row.reservedSen > 0 || row.waiverPending || row.recollectionOpen !== null),
    unresolvedFullReversal: balances.filter((row) => row.fullyReversed).map((row) => row.stage),
    closureRecord: balances.map(({ stage, amountSen, reversedSen, netSettledSen, waivedSen, recollectedSen }) =>
      ({ stage, receiptSen: amountSen, reversedSen, netSettledSen, waivedSen, recollectedSen })),
  };
}

/** K21: waivers of the case awaiting the authorised financial officer. */
export async function syntheticWaiversAwaitingDecision(tx: Tx, submissionId: string) {
  const waivers = await readWaivers(tx, submissionId);
  return Array.from(waivers.values()).filter((items) => items.at(-1)!.event === "REVIEWED").length;
}

function display({ balances, grouped, waivers, recollections }: Awaited<ReturnType<typeof statement>>) {
  return {
    waiverApproverRole: waiverApproverRole(),
    balances: balances.map(({ id: _id, ...balance }) => balance),
    recollections: Array.from(recollections, ([recollectionId, items]) => ({
      recollectionId,
      stage: items[0].stage,
      amountSen: items[0].amountSen,
      issuingDistrict: items[0].issuingDistrict,
      expiresAt: items[0].expiresAt,
      status: items.at(-1)!.event,
      history: items.map(({ event, reason, createdAt }) => ({ event, reason, createdAt })),
    })),
    waivers: Array.from(waivers, ([waiverId, items]) => ({
      waiverId,
      stage: items[0].stage,
      amountSen: items[0].amountSen,
      status: items.at(-1)!.event,
      history: items.map(({ event, reason, createdAt }) => ({ event, reason, createdAt })),
    })),
    requests: Array.from(grouped, ([requestId, history]) => {
      const latest = history.at(-1)!;
      return {
        requestId,
        stage: balances.find(({ id }) => id === latest.receiptId)?.stage,
        kind: latest.kind,
        amountSen: latest.amountSen,
        status: latest.event,
        history: history.map(({ event, reason, createdAt }) => ({
          event,
          reason,
          createdAt,
        })),
      };
    }),
  };
}

async function record(
  tx: Tx,
  submissionId: string,
  event: Pick<
    Event,
    | "receiptId"
    | "requestId"
    | "actorId"
    | "step"
    | "kind"
    | "event"
    | "amountSen"
    | "reason"
  >,
  activeRole: string,
) {
  await tx.syntheticFinancialAdjustment.create({
    data: { id: randomUUID(), ...event, submissionId },
  });
  await tx.auditLog.create({
    data: {
      actorId: event.actorId,
      activeRole,
      action: auditAction,
      target: submissionId,
      metadata: {
        requestId: event.requestId,
        kind: event.kind,
        event: event.event,
        amountSen: event.amountSen,
      },
    },
  });
}

function requireRegistered(status: string) {
  if (status !== "REGISTERED")
    fail(404, "Penyata kewangan latihan tidak tersedia.");
}

export async function syntheticFinancialAdjustmentRoutes(
  portal: FastifyInstance,
) {
  if (
    !completionSandbox() ||
    process.env.STAYLINK_SYNTHETIC_FINANCIAL_ADJUSTMENTS !== "true"
  )
    return;
  const applicantPath = "/drafts/:id/financial-adjustments";
  const officerPath = "/reviews/:id/financial-adjustments";
  async function applicantStatement(
    req: Parameters<typeof applicant>[0],
    input?: z.infer<typeof request>,
  ) {
    const { id } = caseParams.parse(req.params);
    const operator = await applicant(req);
    return db
      .$transaction(
        async (tx) => {
          await lockSyntheticApplicantSession(tx, operator);
          await authorizedDraft(tx, operator.userId, id);
          if (input)
            await tx.$queryRaw`
        SELECT id FROM synthetic_submissions WHERE "draftId" = ${id}
          AND "actorId" = ${operator.userId}
        ORDER BY "draftVersion" DESC LIMIT 1 FOR UPDATE
      `;
          const row = await tx.syntheticSubmission.findFirst({
            where: { draftId: id, actorId: operator.userId, correction: null },
          });
          if (!row) fail(404, "Penyata kewangan latihan tidak tersedia.");
          await requireSyntheticSnapshotAuthority(tx, row);
          requireRegistered((await loadSyntheticReview(tx, row)).state.status);
          const current = await statement(tx, row.id);
          if (!input) return display(current);
          const existing = current.grouped.get(input.requestId)?.[0];
          const receipt = current.balances.find(
            ({ stage }) => stage === input.stage,
          );
          if (existing) {
            if (
              existing.actorId !== operator.userId ||
              existing.receiptId !== receipt?.id ||
              existing.kind !== input.kind ||
              existing.amountSen !== input.amountSen ||
              existing.reason !== input.reason
            )
              fail(409, "Permintaan ulangan bercanggah dengan pelarasan asal.");
            return display(current);
          }
          if (!receipt || input.amountSen > receipt.availableSen)
            fail(409, "Amaun pelarasan melebihi baki resit yang layak.");
          if (receipt.reservedSen > 0 || current.grouped.size >= 50)
            fail(
              409,
              "Terdapat permintaan menunggu atau had rekod telah dicapai.",
            );
          await record(
            tx,
            row.id,
            {
              requestId: input.requestId,
              kind: input.kind,
              amountSen: input.amountSen,
              reason: input.reason,
              receiptId: receipt.id,
              actorId: operator.userId,
              step: 1,
              event: "REQUESTED",
            },
            operator.activeRole!,
          );
          const updated = display(await statement(tx, row.id));
          await lockSyntheticApplicantSession(tx, operator);
          await requireSyntheticSnapshotAuthority(tx, row);
          return updated;
        },
        { isolationLevel: input ? "ReadCommitted" : "RepeatableRead" },
      )
      .catch((error: unknown) => {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        )
          fail(409, "Pengenal permintaan tidak tersedia.");
        throw error;
      });
  }

  portal.get(applicantPath, (req) => applicantStatement(req));
  portal.post(applicantPath, { bodyLimit: 4096 }, (req) =>
    applicantStatement(req, request.parse(req.body)),
  );

  portal.get(officerPath, async (req, reply) => {
    const { id } = caseParams.parse(req.params);
    const query = z
      .strictObject({ format: z.literal("csv").optional() })
      .parse(req.query);
    const readerRole = (await session(req)).activeRole;
    const finance =
      readerRole === "KEWANGAN" || readerRole === waiverApproverRole()
        ? await syntheticFinanceOfficer(req, readerRole as FinanceRole)
        : null;
    const officer = finance ? null : await syntheticReviewOfficer(req);
    if (query.format && officer?.role !== "PPSK" && !finance)
      fail(403, "Eksport terhad kepada PPSK atau Pegawai Kewangan.");
    const summary = await db.$transaction(
      async (tx) => {
        requireRegistered(
          (finance
            ? await lockFinanceCase(tx, id, finance, { forWrite: false })
            : await lockSyntheticReview(tx, id, officer!, { forWrite: false })
          ).state.status,
        );
        return display(await statement(tx, id));
      },
      { isolationLevel: "RepeatableRead" },
    );
    if (!query.format) return summary;
    const csv = [
      "stage,invoiceId,receiptSen,reversedSen,netSettledSen,reservedSen,availableSen,waivedSen,recollectedSen,outstandingSen",
      ...summary.balances.map(
        ({
          stage,
          invoiceId,
          amountSen,
          reversedSen,
          netSettledSen,
          reservedSen,
          availableSen,
          waivedSen,
          recollectedSen,
          outstandingSen,
        }) =>
          [
            stage,
            invoiceId,
            amountSen,
            reversedSen,
            netSettledSen,
            reservedSen,
            availableSen,
            waivedSen,
            recollectedSen,
            outstandingSen,
          ].join(","),
      ),
      "",
    ].join("\r\n");
    return reply
      .header("Cache-Control", "private, no-store, max-age=0")
      .header(
        "Content-Disposition",
        "attachment; filename=penyata-pelarasan-latihan.csv",
      )
      .header("X-Content-Type-Options", "nosniff")
      .type("text/csv; charset=utf-8")
      .send(csv);
  });

  portal.post(officerPath, { bodyLimit: 4096 }, async (req) => {
    const { id } = caseParams.parse(req.params);
    const input = decision.parse(req.body);
    // K06 layered authorization: Finance verifies, PPSK approves or rejects.
    const activeRole = (await session(req)).activeRole;
    if (
      (input.action === "REVIEW" && activeRole !== "KEWANGAN") ||
      (input.action !== "REVIEW" && activeRole !== "PPSK")
    )
      fail(
        403,
        "Tindakan memerlukan peranan kewangan latihan yang berasingan.",
      );
    const finance =
      input.action === "REVIEW" ? await syntheticFinanceOfficer(req) : null;
    const reviewer = finance ? null : await syntheticReviewOfficer(req);
    if (reviewer && reviewer.role !== "PPSK")
      fail(403, "Tindakan memerlukan peranan kewangan latihan yang berasingan.");
    const officer = finance
      ? { operator: finance.operator, role: finance.role }
      : { operator: reviewer!.operator, role: reviewer!.role };
    const relock = (tx: Tx, forWrite: boolean) =>
      finance
        ? lockFinanceCase(tx, id, finance, { forWrite })
        : lockSyntheticReview(tx, id, reviewer!, { forWrite });
    return db.$transaction(async (tx) => {
      requireRegistered((await relock(tx, true)).state.status);
      const current = await statement(tx, id);
      const history = current.grouped.get(input.requestId);
      if (!history) fail(404, "Permintaan pelarasan tidak ditemui.");
      const latest = history.at(-1)!;
      const nextEvent =
        input.action === "REVIEW"
          ? "REVIEWED"
          : input.action === "APPROVE"
            ? "REVERSAL"
            : "REJECTED";
      if (
        latest.event === nextEvent &&
        latest.actorId === officer.operator.userId &&
        latest.reason === input.reason
      )
        return display(current);
      if (history.some(({ actorId }) => actorId === officer.operator.userId))
        fail(403, "Pengesahan sendiri tidak dibenarkan.");
      const step = input.action === "REVIEW" ? 2 : 3;
      if (latest.step !== step - 1)
        fail(409, "Peralihan pelarasan latihan tidak sah.");
      await record(
        tx,
        id,
        {
          requestId: latest.requestId,
          receiptId: latest.receiptId,
          kind: latest.kind,
          amountSen: latest.amountSen,
          reason: input.reason,
          actorId: officer.operator.userId,
          step,
          event: nextEvent,
        },
        officer.role,
      );
      const updated = display(await statement(tx, id));
      await relock(tx, false);
      return updated;
    });
  });

  // K14/K21 waiver of a fully reversed stage. PPSK proposes, KEWANGAN reviews
  // (or rejects), the configured authorised financial officer decides. No
  // statutory waiver authority is assumed: synthetic record only, pending a
  // formal MBSP delegation.
  const approverRole = waiverApproverRole();
  const stageInput = z.union([z.literal(1), z.literal(2)]);
  const waiverInput = z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("PROPOSE"), stage: stageInput, reason }),
    z.strictObject({ action: z.enum(["REVIEW", "APPROVE", "REJECT"]), waiverId: z.uuid(), reason }),
  ]);
  const separation = "Pengecualian kewangan memerlukan cadangan PPSK, semakan Pegawai Kewangan dan kelulusan pegawai kewangan berkuasa yang berasingan.";
  async function caseOfficer(req: Parameters<typeof session>[0], roles: readonly string[]) {
    const activeRole = (await session(req)).activeRole ?? "";
    if (!roles.includes(activeRole)) fail(403, separation);
    if (activeRole === "PPSK") {
      const reviewer = await syntheticReviewOfficer(req);
      if (reviewer.role !== "PPSK") fail(403, separation);
      return { operator: reviewer.operator, role: reviewer.role as string,
        relock: (tx: Tx, id: string, forWrite: boolean) => lockSyntheticReview(tx, id, reviewer, { forWrite }) };
    }
    const finance = await syntheticFinanceOfficer(req, activeRole as FinanceRole);
    return { operator: finance.operator, role: finance.role as string,
      relock: (tx: Tx, id: string, forWrite: boolean) => lockFinanceCase(tx, id, finance, { forWrite }) };
  }
  portal.post("/reviews/:id/financial-waivers", { bodyLimit: 2048 }, async (req) => {
    const { id } = caseParams.parse(req.params);
    const input = waiverInput.parse(req.body);
    const officer = await caseOfficer(req,
      input.action === "PROPOSE" ? ["PPSK"]
        : input.action === "REVIEW" ? ["KEWANGAN"]
          : input.action === "APPROVE" ? [approverRole] : ["KEWANGAN", approverRole]);
    const { operator, role } = officer;
    return db.$transaction(async (tx) => {
      requireRegistered((await officer.relock(tx, id, true)).state.status);
      const current = await statement(tx, id);
      let metadata: z.infer<typeof waiverEvent>;
      if (input.action === "PROPOSE") {
        const balance = current.balances.find(({ stage }) => stage === input.stage);
        if (!balance || !balance.fullyReversed || balance.waiverPending || balance.reservedSen > 0 ||
            balance.recollectionOpen)
          fail(409, "Pengecualian hanya untuk peringkat yang dibalikkan sepenuhnya tanpa permintaan atau kutipan semula menunggu.");
        metadata = { waiverId: randomUUID(), stage: input.stage, receiptId: balance.id,
          amountSen: balance.outstandingSen, event: "PROPOSED", reason: input.reason };
      } else {
        const items = current.waivers.get(input.waiverId);
        if (!items) fail(404, "Cadangan pengecualian tidak ditemui.");
        const latest = items.at(-1)!;
        if (items.some(({ actorId }) => actorId === operator.userId))
          fail(403, "Pengesahan sendiri tidak dibenarkan.");
        const expected = input.action === "REVIEW" || (input.action === "REJECT" && role === "KEWANGAN")
          ? "PROPOSED" : "REVIEWED";
        const proposal = items[0];
        const balance = current.balances.find(({ id: receiptId }) => receiptId === proposal.receiptId);
        if (latest.event !== expected || !balance || !balance.fullyReversed ||
            balance.outstandingSen !== proposal.amountSen || balance.recollectionOpen)
          fail(409, "Cadangan pengecualian tidak lagi sah.");
        metadata = { waiverId: proposal.waiverId, stage: proposal.stage, receiptId: proposal.receiptId,
          amountSen: proposal.amountSen, reason: input.reason,
          event: input.action === "REVIEW" ? "REVIEWED" : input.action === "APPROVE" ? "APPROVED" : "REJECTED" };
      }
      await tx.auditLog.create({ data: {
        actorId: operator.userId, activeRole: role, action: waiverAction, target: id, metadata,
      } });
      const updated = display(await statement(tx, id));
      // Database-time authority again before commit (rollback if revoked).
      await officer.relock(tx, id, false);
      return updated;
    });
  });

  // K21 recollection: PPSK issues a replacement payment obligation for the
  // outstanding amount of a fully reversed stage (full or partial, one open
  // at a time); a different KEWANGAN officer records the simulated settlement
  // or cancels an unpaid obligation. Idempotent on recollectionId.
  const recollectionInput = z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("ISSUE"), recollectionId: z.uuid(), stage: stageInput,
      amountSen: z.number().int().positive().max(2147483647), reason }),
    z.strictObject({ action: z.literal("SETTLE"), recollectionId: z.uuid() }),
    z.strictObject({ action: z.literal("CANCEL"), recollectionId: z.uuid(), reason }),
  ]);
  portal.post("/reviews/:id/financial-recollections", { bodyLimit: 2048 }, async (req) => {
    const { id } = caseParams.parse(req.params);
    const input = recollectionInput.parse(req.body);
    const officer = await caseOfficer(req, input.action === "ISSUE" ? ["PPSK"] : ["KEWANGAN"]);
    const { operator, role } = officer;
    return db.$transaction(async (tx) => {
      requireRegistered((await officer.relock(tx, id, true)).state.status);
      const current = await statement(tx, id);
      const items = current.recollections.get(input.recollectionId);
      const event = input.action === "ISSUE" ? "ISSUED" : input.action === "SETTLE" ? "SETTLED" : "CANCELLED";
      const repeat = items?.find((item) => item.event === event);
      if (repeat) {
        if (repeat.actorId !== operator.userId ||
            (input.action === "ISSUE" && (repeat.stage !== input.stage || repeat.amountSen !== input.amountSen ||
              repeat.reason !== input.reason)))
          fail(409, "Permintaan ulangan bercanggah dengan kutipan semula asal.");
        return display(current);
      }
      let data: Prisma.SyntheticRecollectionEntryUncheckedCreateInput;
      if (input.action === "ISSUE") {
        if (items) fail(409, "Pengenal kutipan semula tidak tersedia.");
        const balance = current.balances.find(({ stage }) => stage === input.stage);
        if (!balance || !balance.fullyReversed || balance.recollectionOpen || balance.waiverPending ||
            balance.reservedSen > 0)
          fail(409, "Kutipan semula hanya untuk peringkat yang dibalikkan sepenuhnya tanpa tindakan kewangan lain yang menunggu.");
        if (input.amountSen > balance.outstandingSen)
          fail(409, "Amaun kutipan semula melebihi baki tertunggak.");
        const issuer = await tx.userRoleAssignment.findFirst({
          where: { userId: operator.userId, roleId: "PPSK" }, select: { districtId: true },
        });
        data = { id: randomUUID(), recollectionId: input.recollectionId, submissionId: id, stage: input.stage,
          receiptId: balance.id, event, amountSen: input.amountSen, actorId: operator.userId, activeRole: role,
          reason: input.reason, issuingDistrict: issuer?.districtId ?? null,
          expiresAt: new Date(Date.now() + recollectionValidity) };
        if (!data.issuingDistrict) fail(409, "Daerah pengeluar kutipan semula tidak sah.");
      } else {
        const issued = items?.[0];
        if (!issued) fail(404, "Kutipan semula tidak ditemui.");
        if (items!.length > 1) fail(409, "Kutipan semula telah diselesaikan atau dibatalkan.");
        if (issued.actorId === operator.userId) fail(403, "Pengesahan sendiri tidak dibenarkan.");
        if (input.action === "SETTLE" && issued.expiresAt && issued.expiresAt.getTime() < Date.now())
          fail(409, "Kutipan semula telah tamat tempoh. Batalkan dan keluarkan semula.");
        data = { id: randomUUID(), recollectionId: input.recollectionId, submissionId: id, stage: issued.stage,
          receiptId: issued.receiptId, event, amountSen: issued.amountSen, actorId: operator.userId,
          activeRole: role, reason: input.action === "CANCEL" ? input.reason : null };
      }
      await tx.syntheticRecollectionEntry.create({ data });
      await tx.auditLog.create({ data: {
        actorId: operator.userId, activeRole: role, action: "SYNTHETIC_FINANCIAL_RECOLLECTION", target: id,
        metadata: { recollectionId: input.recollectionId, stage: data.stage, event, amountSen: data.amountSen },
      } });
      const updated = display(await statement(tx, id));
      await officer.relock(tx, id, false);
      return updated;
    }).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
        fail(409, "Kutipan semula berganda ditolak.");
      if (error instanceof Prisma.PrismaClientUnknownRequestError || error instanceof Prisma.PrismaClientKnownRequestError) {
        if (/recollection|append-only/.test(error.message)) fail(409, "Kutipan semula ditolak oleh kawalan pangkalan data.");
      }
      throw error;
    });
  });
}
