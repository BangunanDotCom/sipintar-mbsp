import type { Prisma, TrainingReminderOutbox } from "@prisma/client";
import { z } from "zod";
import { syntheticPortalDatabase } from "./synthetic-portal-gate.js";
import { lockTrainingOutboxAppointment } from "./training-outbox-scope.js";
import { asCore } from "./synthetic-store/pg-only.js";
import { portalData } from "./synthetic-store/portal.js";
import type { SyntheticCoreTx } from "./synthetic-store/types.js";

export const staffAppointmentKinds = [
  "STANDARD",
  "TEMPORARY",
  "ACTING",
] as const;
export const staffAppointmentReminder = "STAFF_APPOINTMENT";

export function trainingStaffingEnabled(
  provider: "postgres" | "oracle" = "postgres",
) {
  if (process.env.STAYLINK_SYNTHETIC_STAFFING !== "true") return false;
  return provider === "postgres"
    ? Boolean(syntheticPortalDatabase())
    : process.env.NODE_ENV === "test" &&
        process.env.STAYLINK_ORACLE_LAB_SYNTHETIC === "true" &&
        process.env.STAYLINK_DEMO_HOST !== "true";
}

export const staffReminderContext = z.strictObject({
  appointmentId: z.uuid(),
  action: z.enum(["START", "REVOKE"]),
});
export type StaffReminderAction = z.infer<
  typeof staffReminderContext
>["action"];
export type StaffReminderAppointment = {
  id: string;
  userId: string;
  startsAt: Date;
};

export function staffReminderCopy(action: StaffReminderAction) {
  return {
    subject:
      action === "START"
        ? "Pelantikan latihan STAYLink bermula"
        : "Pelantikan latihan STAYLink ditamatkan",
    text: "Log masuk ke portal latihan untuk menyemak pelantikan dan skop kuasa semasa.",
  };
}

export async function queueStaffAppointment(
  prismaOrCore: Prisma.TransactionClient | SyntheticCoreTx,
  appointment: StaffReminderAppointment,
  action: StaffReminderAction,
) {
  const tx = asCore(prismaOrCore);
  if (!trainingStaffingEnabled(tx.provider)) return;
  const now = await tx.now();
  await portalData(tx).outbox.enqueue([
    {
      draftId: null,
      draftVersion: null,
      recipientId: appointment.userId,
      source: "SCHEDULE",
      kind: staffAppointmentReminder,
      context: { appointmentId: appointment.id, action },
      dedupeKey: `staff-appointment:${appointment.id}:${action}`,
      availableAt: action === "START" ? appointment.startsAt : now,
    },
  ]);
}

export async function eligibleStaffAppointment(
  tx: Prisma.TransactionClient,
  row: Pick<
    TrainingReminderOutbox,
    "id" | "recipientId" | "context" | "draftId" | "draftVersion"
  >,
) {
  if (
    !trainingStaffingEnabled() ||
    row.draftId !== null ||
    row.draftVersion !== null
  )
    return null;
  const parsed = staffReminderContext.safeParse(row.context);
  if (!parsed.success) return null;
  const { appointmentId, action } = parsed.data;
  if (!(await lockTrainingOutboxAppointment(tx, row.id))) return null;
  const [recipient] = await tx.$queryRaw<{ email: string }[]>`
    WITH now AS MATERIALIZED (SELECT clock_timestamp() AT TIME ZONE 'UTC' AS instant)
    SELECT u.email FROM users u JOIN user_role_assignments a ON a."userId"=u.id
    CROSS JOIN now
    WHERE u.id=${row.recipientId} AND a.id=${appointmentId}
      AND u.kind='OFFICER' AND u.status='ACTIVE' AND u."emailVerified"
      AND lower(u.email) LIKE '%@example.test'
      AND ((${action}='START' AND a.status='ACTIVE' AND a."startsAt"<=now.instant
        AND (a."endsAt" IS NULL OR a."endsAt">now.instant))
        OR (${action}='REVOKE' AND a.status='REVOKED'))`;
  return recipient
    ? { email: recipient.email, ...staffReminderCopy(action) }
    : null;
}
