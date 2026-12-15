import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { authorize, fail } from "./auth.js";
import { db } from "./core.js";
import { withStaffAuthority, type StaffOperator } from "./staff-mutation-authority.js";
import { loadSyntheticReview } from "./synthetic-portal-review.js";
import { lockTrainingCaseDraft, trainingCaseTransfersEnabled } from "./synthetic-review-routing.js";
import { requireSyntheticSnapshotAuthority } from "./synthetic-submissions.js";
import { queueCaseTransferNotice } from "./training-case-transfer-reminders.js";
import { replayCompletion } from "./synthetic-completion-journal.js";
import { syntheticPaymentStanding } from "./synthetic-financial-adjustments.js";
import { asCore, requirePg } from "./synthetic-store/pg-only.js";
import { reviewData, type TransferPhase, type TransferRow } from "./synthetic-store/review.js";
import type { StaffScope, SyntheticCoreTx } from "./synthetic-store/types.js";

const district = z.enum(["SPU", "SPT", "SPS"]);
const reason = z.string().trim().min(5).max(400);
const byId = z.strictObject({ id: z.uuid() });
const propose = z.strictObject({
  submissionId: z.uuid(),
  expectedVersion: z.number().int().min(0).max(99),
  sourceDistrict: district,
  targetDistrict: district,
  targetOfficerId: z.uuid(),
  reason,
});
const decide = z.strictObject({
  version: z.number().int().min(1).max(100),
  action: z.enum(["ACCEPT", "REJECT", "CANCEL"]),
  reason,
});
type Phase = TransferPhase;
type Transfer = TransferRow;
type Tx = SyntheticCoreTx;

/**
 * withStaffAuthority on either provider: PostgreSQL keeps the shared helper
 * unchanged; Oracle takes the same actor, appointment and session locks and
 * runs the K15 gate (session, MFA, appointment, permission, district scope,
 * DB time) before and after the operation.
 */
async function withAuthority<T>(
  tx: Tx,
  operator: StaffOperator,
  permission: string,
  operation: () => Promise<T>,
  options: { targets?: string[]; scope?: StaffScope } = {},
) {
  if (tx.provider === "postgres")
    return withStaffAuthority(requirePg(tx, "staff authority"), operator, permission, operation, options);
  await reviewData(tx).transfers.lockActors(operator, options.targets ?? []);
  await tx.assertStaffAuthority(operator, permission, options.scope);
  const result = await operation();
  await tx.assertStaffAuthority(operator, permission, options.scope);
  return result;
}

export { trainingCaseTransfersEnabled } from "./synthetic-review-routing.js";
async function trainingOfficer(req: FastifyRequest) {
  if (!trainingCaseTransfersEnabled())
    fail(404, "Serah tugas latihan tidak tersedia.");
  const operator = await authorize(req, "areas.read");
  if (
    !operator.user.email.toLowerCase().endsWith("@example.test") ||
    !["PPSK", "PIC_KAWASAN"].includes(operator.activeRole ?? "")
  )
    fail(404, "Serah tugas latihan tidak tersedia.");
  return operator;
}

async function lockTrainingCase(tx: Tx, id: string, requireCurrent = true) {
  await lockTrainingCaseDraft(tx, id);
  await tx.submissions.lock(id);
  const row = await reviewData(tx).review.training(id, requireCurrent);
  if (!row) fail(404, "Serahan latihan tidak tersedia.");
  return row;
}

/** K10: registered cases may move between districts only where enabled. */
export function registeredTransfersEnabled() {
  return trainingCaseTransfersEnabled() &&
    process.env.STAYLINK_SYNTHETIC_REGISTERED_TRANSFERS === "true";
}

/**
 * Returns the transfer phase of a case. K10: a registered case keeps its
 * reference number, journal and SLA clocks (nothing is reset or rewritten);
 * it may not move while closed (reopen instead), while a technical referral
 * awaits comments, while a decision is unsigned or returned, or while a
 * financial adjustment or waiver is pending.
 */
async function requireMovableCase(
  tx: Tx,
  row: Awaited<ReturnType<typeof lockTrainingCase>>,
): Promise<Phase> {
  // Parity gaps: snapshot authority, completion replay and payment standing
  // belong to other modules and still run on PostgreSQL only.
  await requireSyntheticSnapshotAuthority(requirePg(tx, "snapshot authority"), row);
  const review = await loadSyntheticReview(tx, row);
  if (review.state.status !== "REGISTERED") return "PRE_REGISTRATION";
  if (!registeredTransfersEnabled())
    fail(409, "Serahan berdaftar kekal di bawah proses rasmi latihan.");
  const scopes = review.snapshot.units.flatMap((unit) =>
    unit.floorIds.map((floorId) => ({ unitId: unit.id, floorId })));
  const { state } = await replayCompletion(requirePg(tx, "completion replay"), row.id, scopes);
  if (state.closed)
    fail(409, "Kes telah ditutup. Gunakan proses buka semula, bukan serah tugas.");
  const referral = state.referral;
  if (referral && referral.departments.some((department) => !referral.comments[department]))
    fail(409, "Rujukan teknikal masih menunggu ulasan jabatan.");
  if ((state.decisions.length > 0 && !state.decisionSigned) || state.decisionReturn)
    fail(409, "Keputusan belum ditandatangani atau dipulangkan untuk pembetulan.");
  if ((await syntheticPaymentStanding(requirePg(tx, "payment standing"), row.id)).pending)
    fail(409, "Pelarasan atau pengecualian kewangan masih menunggu keputusan.");
  return "REGISTERED";
}

// K10: the destination of a registered case is a PPSK appointed only in the
// target district, with a verified MFA factor, at database time.
async function availablePpsk(tx: Tx, id: string, area: string) {
  if (!(await reviewData(tx).transfers.eligible(id, area, "PPSK")))
    fail(409, "PPSK penerima tiada pelantikan aktif dan MFA dalam daerah sasaran.");
}

const recipientFor = (phase: Phase) =>
  phase === "REGISTERED" ? availablePpsk : availablePic;

async function availablePic(tx: Tx, id: string, area: string) {
  if (!(await reviewData(tx).transfers.eligible(id, area, "PIC_KAWASAN")))
    fail(409, "Pegawai penerima tiada pelantikan aktif dalam daerah sasaran.");
}

type TransferOperator = StaffOperator & { activeRole: string | null };

/** K10 transfer list for the officer's district (PPSK: all; PIC: own offers). */
export async function listCaseTransfers(tx: Tx, operator: TransferOperator, area: string) {
  return withAuthority(
    tx,
    operator,
    "areas.read",
    async () => {
      const rows = await reviewData(tx).transfers.list(
        area,
        operator.activeRole === "PPSK",
        operator.userId,
      );
      const now = Date.now();
      return {
        rows: rows.map((row) => ({
          ...row,
          overdue:
            row.status === "PENDING" && !row.stale &&
            now >= row.requested_at.getTime() + 7 * 86_400_000,
        })),
      };
    },
    { scope: { district: area, allowGlobal: false } },
  );
}

export async function listTransferRecipients(
  tx: Tx,
  operator: TransferOperator,
  query: { source: string; target: string; role: "PIC_KAWASAN" | "PPSK" },
) {
  return withAuthority(
    tx,
    operator,
    "areas.read",
    async () => {
      const now = new Date();
      return reviewData(tx).transfers.recipients({
        self: operator.userId,
        role: query.role,
        target: query.target,
        now,
      });
    },
    { scope: { district: query.source, allowGlobal: false } },
  );
}

export async function proposeCaseTransfer(
  tx: Tx,
  operator: TransferOperator,
  input: z.infer<typeof propose>,
) {
  return withAuthority(
    tx,
    operator,
    "areas.read",
    async () => {
      const transfers = reviewData(tx).transfers;
      const row = await lockTrainingCase(tx, input.submissionId);
      const previous = await transfers.latest(row.id, false);
      const accepted = await transfers.latestAccepted(row.draftId);
      // Preserve the location recorded in the immutable applicant snapshot.
      const stored = z
        .object({ districtId: district })
        .safeParse(row.snapshot);
      if (
        row.actorId === operator.userId ||
        row.actorId === input.targetOfficerId ||
        !stored.success ||
        input.sourceDistrict !==
          (accepted?.target_district ?? stored.data.districtId)
      )
        fail(404, "Serahan latihan tidak tersedia.");
      const phase = await requireMovableCase(tx, row);
      if (
        (previous?.version ?? 0) !== input.expectedVersion ||
        previous?.status === "PENDING"
      )
        fail(409, "Versi serah tugas sudah berubah atau masih menunggu.");
      // A registered case is handed over by the PPSK who holds it now.
      const priorOwner = phase === "REGISTERED" ? operator.userId :
        accepted?.target_officer_id ??
        (process.env.STAYLINK_SYNTHETIC_DISTRICT === input.sourceDistrict &&
        z.uuid().safeParse(process.env.STAYLINK_SYNTHETIC_PIC_ID).success
          ? process.env.STAYLINK_SYNTHETIC_PIC_ID!
          : null);
      if (priorOwner === input.targetOfficerId)
        fail(409, "Pegawai ini sudah mempunyai tugasan.");
      if (input.sourceDistrict === input.targetDistrict)
        fail(409, "Daerah sasaran mesti berbeza.");
      await transfers.lockAssignments(
        input.targetOfficerId,
        phase === "REGISTERED" ? "PPSK" : "PIC_KAWASAN",
      );
      await recipientFor(phase)(tx, input.targetOfficerId, input.targetDistrict);
      const created = await transfers.insert({
        phase,
        submissionId: row.id,
        version: input.expectedVersion + 1,
        sourceDistrict: input.sourceDistrict,
        targetDistrict: input.targetDistrict,
        sourceOfficerId: priorOwner,
        targetOfficerId: input.targetOfficerId,
        requestedBy: operator.userId,
        reason: input.reason,
      });
      await tx.audit.append({
        actorId: operator.userId,
        activeRole: operator.activeRole,
        action: "SYNTHETIC_CASE_TRANSFER_OFFERED",
        target: created.id,
        metadata: { submissionId: row.id, version: created.version, phase },
      });
      // Parity gap: the transfer notice outbox belongs to training reminders.
      await queueCaseTransferNotice(requirePg(tx, "transfer notices"), {
        id: created.id,
        submissionId: row.id,
        recipientId: input.targetOfficerId,
        event: "OFFERED",
      });
      await recipientFor(phase)(tx, input.targetOfficerId, input.targetDistrict);
      return created;
    },
    {
      targets: [input.targetOfficerId],
      scope: { district: input.sourceDistrict, allowGlobal: false },
    },
  );
}

/** Pre-transaction visibility check of a decision (404 before any lock). */
export function transferDecisionScope(
  operator: TransferOperator & { assignments: { districtId: string | null }[] },
  reference: Transfer | undefined,
  action: z.infer<typeof decide>["action"],
) {
  const cancel = action === "CANCEL";
  if (
    !reference ||
    (cancel
      ? operator.activeRole !== "PPSK"
      : operator.activeRole !==
          (reference.phase === "REGISTERED" ? "PPSK" : "PIC_KAWASAN") ||
        reference.target_officer_id !== operator.userId ||
        reference.requested_by === operator.userId)
  )
    fail(404, "Serah tugas latihan tidak tersedia.");
  const scope = {
    district: cancel
      ? reference.source_district
      : reference.target_district,
    allowGlobal: false,
  };
  if (
    !operator.assignments.some(
      ({ districtId }) => districtId === scope.district,
    )
  )
    fail(404, "Serah tugas latihan tidak tersedia.");
  return { reference, scope };
}

export async function decideCaseTransfer(
  tx: Tx,
  operator: TransferOperator,
  id: string,
  input: z.infer<typeof decide>,
  decision: ReturnType<typeof transferDecisionScope>,
) {
  return withAuthority(
    tx,
    operator,
    "areas.read",
    async () => {
      const transfers = reviewData(tx).transfers;
      const row = await lockTrainingCase(tx, decision.reference.submission_id, input.action === "ACCEPT");
      const current = await transfers.latest(row.id, true);
      if (
        !current ||
        current.id !== id ||
        current.version !== input.version ||
        current.status !== "PENDING"
      )
        fail(409, "Versi serah tugas sudah berubah.");
      if (input.action === "ACCEPT") {
        // The case must still be in the phase the offer was made for.
        if ((await requireMovableCase(tx, row)) !== current.phase)
          fail(409, "Fasa serahan sudah berubah. Buat permintaan baharu.");
        await recipientFor(current.phase)(tx, operator.userId, current.target_district);
      }
      const status = input.action === "ACCEPT" ? "ACCEPTED" : "REJECTED";
      const result = await transfers.resolve(id, status, input.reason);
      if (!result) fail(409, "Versi serah tugas sudah berubah.");
      await tx.audit.append({
        actorId: operator.userId,
        activeRole: operator.activeRole,
        action: `SYNTHETIC_CASE_TRANSFER_${status}`,
        target: id,
        metadata: {
          submissionId: row.id,
          version: current.version,
          action: input.action,
          phase: current.phase,
        },
      });
      if (status === "ACCEPTED" && current.source_officer_id)
        await queueCaseTransferNotice(requirePg(tx, "transfer notices"), {
          id,
          submissionId: row.id,
          recipientId: current.source_officer_id,
          event: "ACCEPTED",
        });
      if (status === "ACCEPTED")
        await recipientFor(current.phase)(tx, operator.userId, current.target_district);
      return result;
    },
    { scope: decision.scope },
  );
}

export async function syntheticCaseTransferRoutes(portal: FastifyInstance) {
  portal.get("/case-transfers", async (req) => {
    const operator = await trainingOfficer(req);
    const { area } = z.strictObject({ area: district }).parse(req.query);
    return db.$transaction((tx) => listCaseTransfers(asCore(tx), operator, area));
  });
  portal.get("/case-transfers/officers", async (req) => {
    const operator = await trainingOfficer(req);
    if (operator.activeRole !== "PPSK")
      fail(403, "Senarai penerima memerlukan PPSK.");
    const query = z
      .strictObject({
        source: district,
        target: district,
        role: z.enum(["PIC_KAWASAN", "PPSK"]).default("PIC_KAWASAN"),
      })
      .parse(req.query);
    if (query.role === "PPSK" && !registeredTransfersEnabled())
      fail(404, "Serah tugas latihan tidak tersedia.");
    return db.$transaction((tx) => listTransferRecipients(asCore(tx), operator, query));
  });
  portal.post("/case-transfers", { bodyLimit: 4096 }, async (req) => {
    const operator = await trainingOfficer(req);
    if (operator.activeRole !== "PPSK")
      fail(403, "Permintaan serah tugas memerlukan PPSK.");
    const input = propose.parse(req.body);
    if (operator.userId === input.targetOfficerId)
      fail(403, "Penerima bebas diperlukan.");
    return db.$transaction((tx) => proposeCaseTransfer(asCore(tx), operator, input));
  });
  portal.post(
    "/case-transfers/:id/decision",
    { bodyLimit: 4096 },
    async (req) => {
      const operator = await trainingOfficer(req);
      const { id } = byId.parse(req.params);
      const input = decide.parse(req.body);
      const reference = await db.$transaction((tx) =>
        reviewData(asCore(tx)).transfers.find(id),
      );
      const decision = transferDecisionScope(operator, reference, input.action);
      return db.$transaction((tx) =>
        decideCaseTransfer(asCore(tx), operator, id, input, decision),
      );
    },
  );
}
