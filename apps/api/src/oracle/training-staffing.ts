import { randomUUID } from "node:crypto";
import type { Connection } from "oracledb";
import {
  staffAppointmentReminder,
  staffReminderContext,
  staffReminderCopy,
  trainingStaffingEnabled,
  type StaffReminderAction,
  type StaffReminderAppointment,
} from "../training-staffing.js";
import type { OraclePool } from "./pool.js";
import { clob, oracleTable, queryRows, timestamp } from "./query.js";

export async function queueOracleStaffAppointment(
  pool: OraclePool,
  connection: Connection,
  appointment: StaffReminderAppointment,
  action: StaffReminderAction,
) {
  if (!trainingStaffingEnabled("oracle")) return;
  const outbox = oracleTable(pool, "STL_TRAINING_REMINDER_OUTBOX");
  await connection.execute(
    `INSERT /*+ IGNORE_ROW_ON_DUPKEY_INDEX(STL_TRAINING_REMINDER_OUTBOX(DEDUPE_KEY)) */ INTO ${outbox}
       (ID,RECIPIENT_ID,SOURCE,KIND,CONTEXT,DEDUPE_KEY,AVAILABLE_AT)
     VALUES (:id,:recipientId,'SCHEDULE',:kind,:context,:dedupe,
       CASE WHEN :action='START' THEN :startsAt ELSE SYSTIMESTAMP END)`,
    {
      id: randomUUID(),
      recipientId: appointment.userId,
      kind: staffAppointmentReminder,
      context: clob(JSON.stringify({ appointmentId: appointment.id, action })),
      dedupe: `staff-appointment:${appointment.id}:${action}`,
      action,
      startsAt: timestamp(appointment.startsAt),
    },
  );
}

export async function eligibleOracleStaffAppointment(
  pool: OraclePool,
  connection: Connection,
  row: {
    recipientId: string;
    context: string | null;
    draftId: string | null;
    draftVersion: number | null;
  },
) {
  if (
    !trainingStaffingEnabled("oracle") ||
    row.draftId !== null ||
    row.draftVersion !== null
  )
    return null;
  let context: unknown;
  try {
    context = JSON.parse(row.context ?? "null");
  } catch {
    return null;
  }
  const parsed = staffReminderContext.safeParse(context);
  if (!parsed.success) return null;
  const { appointmentId, action } = parsed.data;
  const users = oracleTable(pool, "STL_USERS");
  const assignments = oracleTable(pool, "STL_USER_ROLE_ASSIGNMENTS");
  await connection.execute(
    `SELECT ID FROM ${users} WHERE ID=:id FOR UPDATE WAIT 5`,
    { id: row.recipientId },
  );
  await connection.execute(
    `SELECT ID FROM ${assignments} WHERE ID=:id AND USER_ID=:userId FOR UPDATE WAIT 5`,
    { id: appointmentId, userId: row.recipientId },
  );
  const [recipient] = await queryRows<{ EMAIL: string }>(
    connection,
    `WITH N AS (SELECT SYSTIMESTAMP INSTANT FROM DUAL)
     SELECT U.EMAIL FROM ${users} U JOIN ${assignments} A ON A.USER_ID=U.ID CROSS JOIN N
     WHERE U.ID=:userId AND A.ID=:appointmentId AND U.KIND='OFFICER'
       AND U.STATUS='ACTIVE' AND U.EMAIL_VERIFIED=1 AND LOWER(U.EMAIL) LIKE '%@example.test'
       AND ((:action='START' AND A.STATUS='ACTIVE' AND A.STARTS_AT<=N.INSTANT
             AND (A.ENDS_AT IS NULL OR A.ENDS_AT>N.INSTANT))
         OR (:action='REVOKE' AND A.STATUS='REVOKED'))`,
    { userId: row.recipientId, appointmentId, action },
  );
  return recipient
    ? { email: recipient.EMAIL, ...staffReminderCopy(action) }
    : null;
}
