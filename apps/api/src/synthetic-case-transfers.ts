import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { authorize, fail } from "./auth.js";
import { db } from "./core.js";
import { withStaffAuthority } from "./staff-mutation-authority.js";
import { loadSyntheticReview } from "./synthetic-portal-review.js";
import { lockTrainingCaseDraft, trainingCaseTransfersEnabled } from "./synthetic-review-routing.js";
import { requireSyntheticSnapshotAuthority } from "./synthetic-submissions.js";
import { queueCaseTransferNotice } from "./training-case-transfer-reminders.js";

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
type Transfer = {
  id: string;
  submission_id: string;
  version: number;
  source_district: string;
  target_district: string;
  source_officer_id: string | null;
  target_officer_id: string;
  requested_by: string;
  status: "PENDING" | "ACCEPTED" | "REJECTED";
  requested_at: Date;
  resolved_at: Date | null;
  reason: string;
  decision_reason: string | null;
};
type Tx = Prisma.TransactionClient;
const columns = Prisma.sql`id,submission_id,version,source_district,target_district,source_officer_id,
  target_officer_id,requested_by,status,requested_at,resolved_at,reason,decision_reason`;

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
  await tx.$queryRaw`SELECT id FROM synthetic_submissions WHERE id=${id} FOR UPDATE`;
  const row = await tx.syntheticSubmission.findFirst({
    where: {
      id,
      ...(requireCurrent && { correction: null }),
      policyVersion: { startsWith: "SYNTHETIC-" },
    },
  });
  if (!row) fail(404, "Serahan latihan tidak tersedia.");
  return row;
}

async function requireMovableCase(
  tx: Tx,
  row: Awaited<ReturnType<typeof lockTrainingCase>>,
) {
  await requireSyntheticSnapshotAuthority(tx, row);
  const review = await loadSyntheticReview(tx, row);
  if (review.state.status === "REGISTERED")
    fail(409, "Serahan berdaftar kekal di bawah proses rasmi latihan.");
  return review;
}

async function availablePic(tx: Tx, id: string, area: string) {
  const [value] = await tx.$queryRaw<{ eligible: boolean }[]>`
    WITH now AS MATERIALIZED (SELECT clock_timestamp() AT TIME ZONE 'UTC' AS instant)
    SELECT EXISTS (SELECT 1 FROM users u
      JOIN user_role_assignments a ON a."userId"=u.id
      JOIN permissions p ON p."roleId"=a."roleId" AND p.action='areas.read'
      CROSS JOIN now
      WHERE u.id=${id} AND u.kind='OFFICER' AND u.status='ACTIVE' AND u."emailVerified"
        AND lower(u.email) LIKE '%@example.test'
        AND a."roleId"='PIC_KAWASAN' AND a."districtId"=${area}
        AND a.status='ACTIVE' AND a."startsAt"<=now.instant
        AND (a."endsAt" IS NULL OR a."endsAt">now.instant)
        AND NOT EXISTS (SELECT 1 FROM user_role_assignments other
          WHERE other."userId"=u.id AND other."roleId"='PIC_KAWASAN'
            AND other."districtId" IS DISTINCT FROM a."districtId"
            AND other.status='ACTIVE' AND other."startsAt"<=now.instant
            AND (other."endsAt" IS NULL OR other."endsAt">now.instant))
    ) AS eligible`;
  if (!value?.eligible)
    fail(409, "Pegawai penerima tiada pelantikan aktif dalam daerah sasaran.");
}

export async function syntheticCaseTransferRoutes(portal: FastifyInstance) {
  portal.get("/case-transfers", async (req) => {
    const operator = await trainingOfficer(req);
    const { area } = z.strictObject({ area: district }).parse(req.query);
    return db.$transaction((tx) =>
      withStaffAuthority(
        tx,
        operator,
        "areas.read",
        async () => {
          const filter =
            operator.activeRole === "PPSK"
              ? Prisma.sql`source_district=${area} OR target_district=${area}`
              : Prisma.sql`(target_district=${area} AND target_officer_id=${operator.userId})
            OR (source_district=${area} AND source_officer_id=${operator.userId})`;
          const rows = await tx.$queryRaw<
            (Transfer & { current_owner: boolean; stale: boolean })[]
          >`
        SELECT ${columns}, status='ACCEPTED' AND NOT EXISTS (
          SELECT 1 FROM synthetic_case_transfers newer
          JOIN synthetic_submissions lineage ON lineage.id=newer.submission_id
          JOIN synthetic_submissions original ON original.id=t.submission_id
          WHERE lineage."draftId"=original."draftId" AND newer.status='ACCEPTED'
            AND (lineage."draftVersion",newer.version)>(original."draftVersion",t.version)
        ) AS current_owner,
        status='PENDING' AND (
          EXISTS (SELECT 1 FROM synthetic_submissions child WHERE child."previousId"=t.submission_id)
          OR EXISTS (SELECT 1 FROM audit_logs event WHERE event.target=t.submission_id
            AND event.action='SYNTHETIC_PORTAL_REGISTERED' AND event.outcome='SUCCESS')
        ) AS stale
        FROM synthetic_case_transfers t
        WHERE ${filter} ORDER BY requested_at DESC,id DESC LIMIT 50`;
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
      ),
    );
  });
  portal.get("/case-transfers/officers", async (req) => {
    const operator = await trainingOfficer(req);
    if (operator.activeRole !== "PPSK")
      fail(403, "Senarai penerima memerlukan PPSK.");
    const { source, target } = z
      .strictObject({ source: district, target: district })
      .parse(req.query);
    return db.$transaction((tx) =>
      withStaffAuthority(
        tx,
        operator,
        "areas.read",
        async () => {
          const now = new Date();
          return tx.user.findMany({
            where: {
              kind: "OFFICER",
              status: "ACTIVE",
              emailVerified: true,
              id: { not: operator.userId },
              email: { endsWith: "@example.test", mode: "insensitive" },
              roles: {
                some: {
                  roleId: "PIC_KAWASAN",
                  districtId: target,
                  status: "ACTIVE",
                  startsAt: { lte: now },
                  OR: [{ endsAt: null }, { endsAt: { gt: now } }],
                  role: { permissions: { some: { action: "areas.read" } } },
                },
                none: {
                  roleId: "PIC_KAWASAN",
                  status: "ACTIVE",
                  startsAt: { lte: now },
                  AND: [
                    { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
                    { OR: [{ districtId: null }, { districtId: { not: target } }] },
                  ],
                },
              },
            },
            select: { id: true, name: true },
            orderBy: [{ name: "asc" }, { id: "asc" }],
            take: 50,
          });
        },
        { scope: { district: source, allowGlobal: false } },
      ),
    );
  });
  portal.post("/case-transfers", { bodyLimit: 4096 }, async (req) => {
    const operator = await trainingOfficer(req);
    if (operator.activeRole !== "PPSK")
      fail(403, "Permintaan serah tugas memerlukan PPSK.");
    const input = propose.parse(req.body);
    if (operator.userId === input.targetOfficerId)
      fail(403, "Penerima bebas diperlukan.");
    return db.$transaction((tx) =>
      withStaffAuthority(
        tx,
        operator,
        "areas.read",
        async () => {
          const row = await lockTrainingCase(tx, input.submissionId);
          const [previous] = await tx.$queryRaw<
            Transfer[]
          >`SELECT ${columns} FROM synthetic_case_transfers
        WHERE submission_id=${row.id} ORDER BY version DESC LIMIT 1`;
          const [accepted] = await tx.$queryRaw<
            Pick<Transfer, "target_district" | "target_officer_id">[]
          >`SELECT t.target_district,t.target_officer_id FROM synthetic_case_transfers t
        JOIN synthetic_submissions lineage ON lineage.id=t.submission_id
        WHERE lineage."draftId"=${row.draftId} AND t.status='ACCEPTED'
        ORDER BY lineage."draftVersion" DESC,t.version DESC LIMIT 1`;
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
          await requireMovableCase(tx, row);
          if (
            (previous?.version ?? 0) !== input.expectedVersion ||
            previous?.status === "PENDING"
          )
            fail(409, "Versi serah tugas sudah berubah atau masih menunggu.");
          const priorOwner =
            accepted?.target_officer_id ??
            (process.env.STAYLINK_SYNTHETIC_DISTRICT === input.sourceDistrict &&
            z.uuid().safeParse(process.env.STAYLINK_SYNTHETIC_PIC_ID).success
              ? process.env.STAYLINK_SYNTHETIC_PIC_ID!
              : null);
          if (priorOwner === input.targetOfficerId)
            fail(409, "Pegawai ini sudah mempunyai tugasan.");
          await tx.$queryRaw`SELECT id FROM user_role_assignments WHERE "userId"=${input.targetOfficerId}
        AND "roleId"='PIC_KAWASAN' ORDER BY id FOR SHARE`;
          await availablePic(tx, input.targetOfficerId, input.targetDistrict);
          const [created] = await tx.$queryRaw<Transfer[]>`
        INSERT INTO synthetic_case_transfers
          (id,submission_id,version,source_district,target_district,source_officer_id,
            target_officer_id,requested_by,reason)
        VALUES (${randomUUID()},${row.id},${input.expectedVersion + 1},${input.sourceDistrict},
            ${input.targetDistrict},${priorOwner},${input.targetOfficerId},${operator.userId},${input.reason})
        RETURNING ${columns}`;
          await tx.auditLog.create({
            data: {
              actorId: operator.userId,
              activeRole: operator.activeRole,
              action: "SYNTHETIC_CASE_TRANSFER_OFFERED",
              target: created.id,
              metadata: { submissionId: row.id, version: created.version },
            },
          });
          await queueCaseTransferNotice(tx, {
            id: created.id,
            submissionId: row.id,
            recipientId: input.targetOfficerId,
            event: "OFFERED",
          });
          await availablePic(tx, input.targetOfficerId, input.targetDistrict);
          return created;
        },
        {
          targets: [input.targetOfficerId],
          scope: { district: input.sourceDistrict, allowGlobal: false },
        },
      ),
    );
  });
  portal.post(
    "/case-transfers/:id/decision",
    { bodyLimit: 4096 },
    async (req) => {
      const operator = await trainingOfficer(req);
      const { id } = byId.parse(req.params);
      const input = decide.parse(req.body);
      const [reference] = await db.$queryRaw<
        Transfer[]
      >`SELECT ${columns} FROM synthetic_case_transfers WHERE id=${id}`;
      const cancel = input.action === "CANCEL";
      if (
        !reference ||
        (cancel
          ? operator.activeRole !== "PPSK"
          : operator.activeRole !== "PIC_KAWASAN" ||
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
      return db.$transaction((tx) =>
        withStaffAuthority(
          tx,
          operator,
          "areas.read",
          async () => {
            const row = await lockTrainingCase(tx, reference.submission_id, input.action === "ACCEPT");
            const [current] = await tx.$queryRaw<
              Transfer[]
            >`SELECT ${columns} FROM synthetic_case_transfers
        WHERE submission_id=${row.id} ORDER BY version DESC LIMIT 1 FOR UPDATE`;
            if (
              !current ||
              current.id !== id ||
              current.version !== input.version ||
              current.status !== "PENDING"
            )
              fail(409, "Versi serah tugas sudah berubah.");
            if (input.action === "ACCEPT") {
              await requireMovableCase(tx, row);
              await availablePic(tx, operator.userId, current.target_district);
            }
            const status = input.action === "ACCEPT" ? "ACCEPTED" : "REJECTED";
            const [result] = await tx.$queryRaw<
              Transfer[]
            >`UPDATE synthetic_case_transfers
        SET status=${status},resolved_at=clock_timestamp() AT TIME ZONE 'UTC',decision_reason=${input.reason}
        WHERE id=${id} AND status='PENDING' RETURNING ${columns}`;
            if (!result) fail(409, "Versi serah tugas sudah berubah.");
            await tx.auditLog.create({
              data: {
                actorId: operator.userId,
                activeRole: operator.activeRole,
                action: `SYNTHETIC_CASE_TRANSFER_${status}`,
                target: id,
                metadata: {
                  submissionId: row.id,
                  version: current.version,
                  action: input.action,
                },
              },
            });
            if (status === "ACCEPTED" && current.source_officer_id)
              await queueCaseTransferNotice(tx, {
                id,
                submissionId: row.id,
                recipientId: current.source_officer_id,
                event: "ACCEPTED",
              });
            if (status === "ACCEPTED")
              await availablePic(tx, operator.userId, current.target_district);
            return result;
          },
          { scope },
        ),
      );
    },
  );
}
