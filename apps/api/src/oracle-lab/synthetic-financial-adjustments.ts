import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { applicant } from "../application-drafts.js";
import { fail } from "../auth.js";
import type { AuthRepository } from "../auth-repository.js";
import type {
  CompletionRepository,
  CompletionTransaction,
} from "./completion-repository.js";
import {
  loadSyntheticReview,
  lockSyntheticReview,
  syntheticReviewOfficer,
} from "./synthetic-portal-review.js";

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

export type AdjustmentEvent = {
  receiptId: string;
  requestId: string;
  actorId: string;
  step: number;
  kind: string;
  event: string;
  amountSen: number;
  reason: string;
  createdAt: Date;
};

export type AdjustmentAppend = Omit<AdjustmentEvent, "createdAt"> & {
  id: string;
  submissionId: string;
};

export type AdjustmentJournal = {
  history(submissionId: string): Promise<AdjustmentEvent[]>;
  receipts(submissionId: string): Promise<
    {
      id: string;
      stage: number;
      invoiceId: string;
      amountSen: number;
    }[]
  >;
  append(event: AdjustmentAppend): Promise<void>;
};

async function readHistory(tx: CompletionTransaction, submissionId: string) {
  const rows = await tx.adjustments.history(submissionId);
  if (rows.length > 150) fail(409, "Sejarah pelarasan latihan melebihi had.");
  const grouped = new Map<string, AdjustmentEvent[]>();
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

async function statement(tx: CompletionTransaction, submissionId: string) {
  const receipts = await tx.adjustments.receipts(submissionId);
  const grouped = await readHistory(tx, submissionId);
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
    return {
      ...receipt,
      reversedSen,
      reservedSen,
      netSettledSen: receipt.amountSen - reversedSen,
      availableSen: receipt.amountSen - reversedSen - reservedSen,
    };
  });
  return { balances, grouped };
}

function display({ balances, grouped }: Awaited<ReturnType<typeof statement>>) {
  return {
    balances: balances.map(({ id: _id, ...balance }) => balance),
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
  tx: CompletionTransaction,
  submissionId: string,
  event: Omit<AdjustmentAppend, "id" | "submissionId">,
  activeRole: string,
) {
  await tx.adjustments.append({ id: randomUUID(), ...event, submissionId });
  await tx.audit({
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
  });
}

function requireRegistered(status: string) {
  if (status !== "REGISTERED")
    fail(404, "Penyata kewangan latihan tidak tersedia.");
}

export async function syntheticFinancialAdjustmentRoutes(
  portal: FastifyInstance,
  auth: AuthRepository,
  repository: CompletionRepository,
) {
  if (process.env.STAYLINK_SYNTHETIC_FINANCIAL_ADJUSTMENTS !== "true") return;
  const applicantPath = "/drafts/:id/financial-adjustments";
  const officerPath = "/reviews/:id/financial-adjustments";
  async function applicantStatement(
    req: Parameters<typeof applicant>[0],
    input?: z.infer<typeof request>,
  ) {
    const { id } = caseParams.parse(req.params);
    const operator = await applicant(req, auth);
    return repository.transaction(async (tx) => {
      await tx.lockApplicant(operator);
      const active = await tx.applicantSubmission(id, operator.userId);
      if (!active || active.actorId !== operator.userId)
        fail(404, "Penyata kewangan latihan tidak tersedia.");
      if (input) await tx.lockSubmission(active.id);
      const row = await tx.activeSubmission(active.id);
      if (!row || row.actorId !== operator.userId)
        fail(404, "Penyata kewangan latihan tidak tersedia.");
      await tx.requireSnapshotAuthority(row);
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
        fail(409, "Terdapat permintaan menunggu atau had rekod telah dicapai.");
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
      await tx.lockApplicant(operator);
      await tx.requireSnapshotAuthority(row);
      return updated;
    }, !input);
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
    const officer = await syntheticReviewOfficer(req, auth);
    if (query.format && officer.role !== "PPSK")
      fail(403, "Eksport terhad kepada PPSK.");
    const summary = await repository.transaction(async (tx) => {
      requireRegistered(
        (await lockSyntheticReview(tx, id, officer, { forWrite: false })).state
          .status,
      );
      return display(await statement(tx, id));
    }, true);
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
    const officer = await syntheticReviewOfficer(req, auth);
    if (
      (input.action === "REVIEW" && officer.role !== "PIC_KAWASAN") ||
      (input.action !== "REVIEW" && officer.role !== "PPSK")
    )
      fail(
        403,
        "Tindakan memerlukan peranan kewangan latihan yang berasingan.",
      );
    return repository.transaction(async (tx) => {
      requireRegistered(
        (await lockSyntheticReview(tx, id, officer)).state.status,
      );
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
      await lockSyntheticReview(tx, id, officer, { forWrite: false });
      return updated;
    });
  });
}
