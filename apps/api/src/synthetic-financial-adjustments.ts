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

// K14: a full-stage reversal is cleared only by an approved financial waiver
// (proposed by PPSK, approved by a different KEWANGAN officer) or by a
// recollection. Waivers are append-only audit events.
const waiverAction = "SYNTHETIC_FINANCIAL_WAIVER";
const waiverEvent = z.strictObject({
  waiverId: z.uuid(),
  stage: z.union([z.literal(1), z.literal(2)]),
  receiptId: z.string().min(1),
  amountSen: z.number().int().positive(),
  event: z.enum(["PROPOSED", "APPROVED", "REJECTED"]),
  reason,
});
type Waiver = z.infer<typeof waiverEvent> & { actorId: string | null; createdAt: Date };

async function readWaivers(tx: Tx, submissionId: string) {
  const rows = await tx.auditLog.findMany({
    where: { target: submissionId, action: waiverAction, outcome: "SUCCESS" },
    select: { metadata: true, actorId: true, createdAt: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 101,
  });
  if (rows.length > 100) fail(409, "Sejarah pengecualian kewangan latihan melebihi had.");
  const waivers = new Map<string, Waiver[]>();
  for (const row of rows) {
    const parsed = waiverEvent.safeParse(row.metadata);
    if (!parsed.success) fail(409, "Sejarah pengecualian kewangan latihan tidak sah.");
    const items = waivers.get(parsed.data.waiverId) ?? [];
    items.push({ ...parsed.data, actorId: row.actorId, createdAt: row.createdAt });
    waivers.set(parsed.data.waiverId, items);
  }
  for (const items of waivers.values()) {
    const [proposal, decision, extra] = items;
    if (proposal.event !== "PROPOSED" || extra ||
        (decision && (decision.event === "PROPOSED" || decision.receiptId !== proposal.receiptId ||
          decision.amountSen !== proposal.amountSen || decision.stage !== proposal.stage ||
          !decision.actorId || decision.actorId === proposal.actorId)))
      fail(409, "Sejarah pengecualian kewangan latihan tidak konsisten.");
  }
  return waivers;
}

async function statement(tx: Tx, submissionId: string) {
  const receipts = await tx.syntheticFinancialEntry.findMany({
    where: { submissionId, event: "RECEIPT" },
    select: { id: true, stage: true, invoiceId: true, amountSen: true },
    orderBy: { stage: "asc" },
  });
  const grouped = await readHistory(tx, submissionId);
  const waivers = await readWaivers(tx, submissionId);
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
    const netSettledSen = receipt.amountSen - reversedSen;
    return {
      ...receipt,
      reversedSen,
      reservedSen,
      netSettledSen,
      availableSen: receipt.amountSen - reversedSen - reservedSen,
      waivedSen,
      waiverPending,
      // A stage whose whole receipt was reversed and is not yet cleared.
      fullyReversed: reversedSen > 0 && netSettledSen === 0 && waivedSen < reversedSen,
    };
  });
  return { balances, grouped, waivers };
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
    pending: balances.some((row) => row.reservedSen > 0 || row.waiverPending),
    unresolvedFullReversal: balances.filter((row) => row.fullyReversed).map((row) => row.stage),
    closureRecord: balances.map(({ stage, amountSen, reversedSen, netSettledSen, waivedSen }) =>
      ({ stage, receiptSen: amountSen, reversedSen, netSettledSen, waivedSen })),
  };
}

function display({ balances, grouped, waivers }: Awaited<ReturnType<typeof statement>>) {
  return {
    balances: balances.map(({ id: _id, ...balance }) => balance),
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
    const finance =
      (await session(req)).activeRole === "KEWANGAN"
        ? await syntheticFinanceOfficer(req)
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
      "stage,invoiceId,receiptSen,reversedSen,netSettledSen,reservedSen,availableSen",
      ...summary.balances.map(
        ({
          stage,
          invoiceId,
          amountSen,
          reversedSen,
          netSettledSen,
          reservedSen,
          availableSen,
        }) =>
          [
            stage,
            invoiceId,
            amountSen,
            reversedSen,
            netSettledSen,
            reservedSen,
            availableSen,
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

  // K14 waiver of a fully reversed stage. PPSK proposes; a different KEWANGAN
  // officer approves or rejects. Statutory waiver authority is not assumed:
  // this is a synthetic record only, pending official financial approval.
  const waiverInput = z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("PROPOSE"), stage: z.union([z.literal(1), z.literal(2)]), reason }),
    z.strictObject({ action: z.enum(["APPROVE", "REJECT"]), waiverId: z.uuid(), reason }),
  ]);
  portal.post("/reviews/:id/financial-waivers", { bodyLimit: 2048 }, async (req) => {
    const { id } = caseParams.parse(req.params);
    const input = waiverInput.parse(req.body);
    const activeRole = (await session(req)).activeRole;
    if ((input.action === "PROPOSE" && activeRole !== "PPSK") || (input.action !== "PROPOSE" && activeRole !== "KEWANGAN"))
      fail(403, "Pengecualian kewangan memerlukan cadangan PPSK dan kelulusan Pegawai Kewangan yang berasingan.");
    const finance = input.action === "PROPOSE" ? null : await syntheticFinanceOfficer(req);
    const reviewer = finance ? null : await syntheticReviewOfficer(req);
    if (reviewer && reviewer.role !== "PPSK")
      fail(403, "Pengecualian kewangan memerlukan cadangan PPSK dan kelulusan Pegawai Kewangan yang berasingan.");
    const operator = finance ? finance.operator : reviewer!.operator;
    const role = finance ? finance.role : reviewer!.role;
    const relock = (tx: Tx, forWrite: boolean) =>
      finance ? lockFinanceCase(tx, id, finance, { forWrite }) : lockSyntheticReview(tx, id, reviewer!, { forWrite });
    return db.$transaction(async (tx) => {
      requireRegistered((await relock(tx, true)).state.status);
      const current = await statement(tx, id);
      let metadata: z.infer<typeof waiverEvent>;
      if (input.action === "PROPOSE") {
        const balance = current.balances.find(({ stage }) => stage === input.stage);
        if (!balance || !balance.fullyReversed || balance.waiverPending || balance.reservedSen > 0)
          fail(409, "Pengecualian hanya untuk peringkat yang dibalikkan sepenuhnya tanpa permintaan menunggu.");
        metadata = { waiverId: randomUUID(), stage: input.stage, receiptId: balance.id,
          amountSen: balance.reversedSen - balance.waivedSen, event: "PROPOSED", reason: input.reason };
      } else {
        const items = current.waivers.get(input.waiverId);
        if (!items) fail(404, "Cadangan pengecualian tidak ditemui.");
        const proposal = items[0];
        if (proposal.actorId === operator.userId)
          fail(403, "Pengesahan sendiri tidak dibenarkan.");
        const balance = current.balances.find(({ id: receiptId }) => receiptId === proposal.receiptId);
        if (items.length !== 1 || !balance || !balance.fullyReversed ||
            balance.reversedSen - balance.waivedSen !== proposal.amountSen)
          fail(409, "Cadangan pengecualian tidak lagi sah.");
        metadata = { ...proposal, event: input.action === "APPROVE" ? "APPROVED" : "REJECTED", reason: input.reason };
        delete (metadata as Partial<Waiver>).actorId;
        delete (metadata as Partial<Waiver>).createdAt;
      }
      await tx.auditLog.create({ data: {
        actorId: operator.userId, activeRole: role, action: waiverAction, target: id, metadata,
      } });
      const updated = display(await statement(tx, id));
      await relock(tx, false);
      return updated;
    });
  });
}
