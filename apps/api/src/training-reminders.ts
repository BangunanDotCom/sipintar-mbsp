import { eligibleCaseTransferNotice } from "./training-case-transfer-reminders.js";
import { eligibleStaffAppointment } from "./training-staffing.js";
import { caseReminderCopy, eligibleCaseRecipient } from "./training-case-reminders.js";
import { eligibleTechnicalRecipient } from "./training-technical-reminders.js";
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authorize, fail } from "./auth.js";
import { db } from "./core.js";
import { withStaffAuthority, type StaffOperator } from "./staff-mutation-authority.js";
import { asCore, requirePg } from "./synthetic-store/pg-only.js";
import { eligibleDraft, portalData, type StaleDraft, type StaleDraftFilter } from "./synthetic-store/portal.js";
import type { StaffScope, SyntheticCoreTx } from "./synthetic-store/types.js";
import { loadSyntheticOwnerPolicy } from "./synthetic-owner-policy.js";
import { syntheticPortalDatabase } from "./synthetic-portal-gate.js";
import {
  syntheticReviewOfficer,
  type ReviewOfficer,
} from "./synthetic-portal-review.js";

const title = "Peringatan draf latihan STAYLink";
const message =
  "Draf latihan tiada aktiviti selama 60 hari. Log masuk untuk menyambung draf jika masih diperlukan.";
type Tx = Prisma.TransactionClient;
function readEligible(
  tx: Tx | SyntheticCoreTx,
  filter: StaleDraftFilter,
  limit: number,
) {
  return portalData(asCore(tx)).drafts.stale(filter, limit);
}

async function enqueue(
  tx: SyntheticCoreTx,
  draft: StaleDraft,
  source: "SUPERVISOR" | "SCHEDULE",
  actorId?: string,
) {
  const id = randomUUID();
  const data = portalData(tx);
  // The scheduled path runs in the definer-rights SQL function (Oracle:
  // STL_OUTBOX_SCOPE.QUEUE_DRAFT, held by the worker account only).
  const queued = source === "SCHEDULE"
    ? (await requirePg(tx, "penjadual peringatan draf").$queryRaw<{ queued: boolean }[]>`
      SELECT public.staylink_outbox_append_draft(${id}::text, ${draft.id}::text, ${draft.version}::integer) AS queued
    `)[0]?.queued === true
    : (await data.outbox.enqueue([
        {
          id,
          draftId: draft.id,
          draftVersion: draft.version,
          recipientId: draft.initiatedByUserId,
          dedupeKey: `draft:${draft.id}:${draft.version}`,
          source,
        },
      ])) === 1;
  if (!queued) return false;
  // K16: since 202612150030 the scheduled path's SQL function writes the
  // portal notification itself (Oracle-line definition); only the
  // supervisor path inserts it here.
  if (source === "SCHEDULE") return true;
  await data.notifications.create([
    {
      userId: draft.initiatedByUserId,
      type: "TRAINING_DRAFT_REMINDER",
      title,
      message,
    },
  ]);
  await tx.audit.append({
    actorId,
    activeRole: actorId ? "PPSK" : null,
    target: draft.id,
    action: "SYNTHETIC_DRAFT_REMINDER_QUEUED",
    metadata: { version: draft.version, source },
  });
  return true;
}

/** Drafts in the supervisor's district that are due a reminder, with their reminders. */
export async function listInactiveDrafts(tx: SyntheticCoreTx, officer: ReviewOfficer) {
  assertSupervisor(officer);
  await tx.lockPortalSession(officer.operator, officer.role, officer.district);
  const data = portalData(tx);
  const rows = await data.drafts.stale({ district: officer.district }, 50);
  const reminders = await data.outbox.forDrafts(
    "DRAFT_INACTIVE",
    rows.map(({ id }) => id),
    200,
  );
  return {
    district: officer.district,
    drafts: rows.map(({ id, version, updatedAt }) => ({
      id,
      version,
      updatedAt,
      reminders: reminders.filter((entry) => entry.draftId === id),
    })),
  };
}

function assertSupervisor(officer: ReviewOfficer) {
  if (officer.role !== "PPSK") fail(403, "Pemantauan memerlukan PPSK.");
  if (!officer.baselineAssignment) fail(404, "Pemantauan latihan tidak tersedia.");
}

// K15 staff gate around a mutation. PostgreSQL keeps withStaffAuthority (it
// also locks the officer, appointment and session rows); Oracle runs the same
// database-time authority check before and after the write.
async function staffMutation<T>(
  tx: SyntheticCoreTx,
  operator: StaffOperator,
  permission: string,
  scope: StaffScope,
  mutate: () => Promise<T>,
) {
  if (tx.provider === "postgres")
    return withStaffAuthority(requirePg(tx, "postgres"), operator, permission, mutate, {
      scope: "globalOnly" in scope ? undefined : scope,
    });
  await tx.assertStaffAuthority(operator, permission, scope);
  const result = await mutate();
  await tx.assertStaffAuthority(operator, permission, scope);
  return result;
}

/** Supervisor (PPSK) reminder for one inactive draft in their district. */
export async function remindInactiveDraft(
  tx: SyntheticCoreTx,
  officer: ReviewOfficer,
  id: string,
  version: number,
) {
  assertSupervisor(officer);
  // FA-02 (K15, reconciled with the Oracle line ef02e87/038e61c): the
  // strongest of both controls. The staff gate checks permission and
  // district at database time before and after; the portal session lock
  // keeps the PPSK role/district gate before and after the reminder write.
  return staffMutation(
    tx,
    officer.operator,
    "areas.read",
    { district: officer.district, allowGlobal: false },
    async () => {
      const data = portalData(tx);
      await tx.lockPortalSession(officer.operator, officer.role, officer.district);
      await data.drafts.lockVersion(id);
      const [draft] = await data.drafts.stale({ id, district: officer.district }, 1);
      if (!draft) fail(404, "Draf latihan tidak tersedia.");
      if (draft.version !== version) fail(409, "Versi draf telah berubah.");
      const queued = await enqueue(tx, draft, "SUPERVISOR", officer.operator.userId);
      await tx.lockPortalSession(officer.operator, officer.role, officer.district);
      return { queued };
    },
  );
}

export function trainingRemindersEnabled() {
  return Boolean(
    syntheticPortalDatabase() &&
    process.env.STAYLINK_SYNTHETIC_REMINDERS === "true" &&
    loadSyntheticOwnerPolicy()?.config.review.enabled === true,
  );
}

export async function scheduleTrainingReminders(client = db) {
  if (!trainingRemindersEnabled())
    throw Error("Gerbang peringatan latihan tertutup.");
  return client.$transaction(async (tx) => {
    const candidates = await tx.$queryRaw<{ id: string }[]>`
      SELECT d.id FROM application_drafts d
      JOIN application_premises p ON p."draftId" = d.id
      JOIN users u ON u.id = d."initiatedByUserId"
      WHERE ${eligibleDraft} AND NOT EXISTS (
        SELECT 1 FROM training_reminder_outbox o WHERE o."draftId" = d.id AND o."draftVersion" = d.version AND o.kind = 'DRAFT_INACTIVE'
      )
      ORDER BY d."updatedAt", d.id LIMIT 25
    `;
    if (!candidates.length) return 0;
    const results = await tx.$queryRaw<{ id: string }[]>`
      SELECT public.staylink_outbox_lock_drafts(${candidates.map(({ id }) => id)}::text[]) AS id
    `;
    const ids = results.map(({ id }) => id);
    if (!ids.length) return 0;
    const due = await readEligible(tx, { ids }, 25);
    let queued = 0;
    for (const draft of due) if (await enqueue(asCore(tx), draft, "SCHEDULE")) queued++;
    return queued;
  });
}

function reminderCopy(kind:string) {
  switch(kind) {
    case "TECH_PRE_DUE": return {subject:"Rujukan latihan menghampiri SLA",text:"Semak rujukan teknikal latihan yang masih terbuka dalam dashboard."};
    case "TECH_OVERDUE": return {subject:"Rujukan latihan melepasi SLA",text:"Rekod ulasan atau semak status tugasan dalam dashboard latihan."};
    case "TECH_ESCALATE": return {subject:"Eskalasi rujukan latihan",text:"Semak rujukan teknikal yang masih menunggu ulasan dalam dashboard latihan."};
    default: return {subject:title,text:message};
  }
}

export type TrainingMailSender = (email: {
  to: string;
  subject: string;
  text: string;
  messageId: string;
}) => Promise<void>;

export async function deliverTrainingReminders(send: TrainingMailSender, client = db) {
  if (!trainingRemindersEnabled())
    throw Error("Gerbang peringatan latihan tertutup.");
  const now = new Date();
  await client.trainingReminderOutbox.updateMany({
    where: { status: "SENDING", leaseUntil: { lte: now } },
    data: { status: "UNCERTAIN", leaseUntil: null, lastError: "LEASE_EXPIRED" },
  });
  const ready = await client.trainingReminderOutbox.findMany({
    where: {
      status: { in: ["PENDING", "FAILED"] },
      attempts: { lt: 5 },
      availableAt: { lte: now },
    },
    select: { id: true },
    orderBy: [{ availableAt: "asc" }, { id: "asc" }],
    take: 25,
  });
  for (const { id } of ready) {
    const leaseUntil = new Date(Date.now() + 60_000);
    const row = await client.$transaction(async (tx) => {
      const claimed = await tx.trainingReminderOutbox.updateMany({
        where: {
          id,
          status: { in: ["PENDING", "FAILED"] },
          attempts: { lt: 5 },
          availableAt: { lte: new Date() },
        },
        data: { status: "SENDING", leaseUntil, attempts: { increment: 1 } },
      });
      if (!claimed.count) return null;
      const row = await tx.trainingReminderOutbox.findUniqueOrThrow({
        where: { id },
      });
      const caseCopy = caseReminderCopy(row.kind);
      const staffNotice = row.kind === "STAFF_APPOINTMENT" || row.kind === "STAFF_CASE_TRANSFER";
      const staff = row.kind === "STAFF_APPOINTMENT"
        ? await eligibleStaffAppointment(tx, row)
        : row.kind === "STAFF_CASE_TRANSFER" ? await eligibleCaseTransferNotice(tx, row) : null;
      let email: string | null = null;
      if (staffNotice) {
        email = staff?.email ?? null;
      } else if (row.kind === "DRAFT_INACTIVE") {
        const [draft] = row.draftId !== null && row.draftVersion !== null
          ? await readEligible(tx, { id: row.draftId, version: row.draftVersion }, 1)
          : [];
        if (draft?.initiatedByUserId === row.recipientId) {
          const account = await tx.user.findUnique({where:{id:row.recipientId},select:{email:true}});
          email = account?.email ?? null;
        }
      } else if (caseCopy) {
        email = await eligibleCaseRecipient(tx, row);
      } else {
        email = await eligibleTechnicalRecipient(tx, row);
      }
      if (!email?.toLowerCase().endsWith("@example.test")) {
        await tx.trainingReminderOutbox.update({
          where: { id },
          data: {
            status: "CANCELLED",
            leaseUntil: null,
            lastError: "SCOPE_CHANGED",
          },
        });
        return null;
      }
      const copy = staff ? { subject:staff.subject, text:staff.text } : caseCopy ?? reminderCopy(row.kind);
      if (row.kind !== "DRAFT_INACTIVE" && !row.notifiedAt) {
        await tx.notification.createMany({data:{
          userId:row.recipientId,
          type: row.kind === "STAFF_CASE_TRANSFER" ? "TRAINING_CASE_TRANSFER"
            : staff ? "TRAINING_APPOINTMENT"
            : caseCopy ? "TRAINING_CASE_REMINDER" : "TRAINING_TECHNICAL_REMINDER",
          title:copy.subject,message:copy.text,
        }});
        await tx.trainingReminderOutbox.update({where:{id},data:{notifiedAt:new Date()}});
      }
      return { ...row, email, copy };
    });
    if (!row) continue;
    const claim = { id, status: "SENDING", leaseUntil };
    try {
      await send({
        to: row.email,
        ...row.copy,
        messageId: `<staylink-training-${id}@example.test>`,
      });
      await client.trainingReminderOutbox.updateMany({
        where: claim,
        data: {
          status: "SENT",
          leaseUntil: null,
          sentAt: new Date(),
          lastError: null,
        },
      });
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error
          ? error.code
          : null;
      // A broken connection after DATA can leave delivery uncertain. Only a
      // known connection refusal or explicit temporary SMTP rejection merits retry.
      const response =
        error && typeof error === "object" && "responseCode" in error
          ? error.responseCode
          : null;
      const retryable =
        code === "ECONNREFUSED" ||
        (typeof response === "number" && response >= 400 && response < 500);
      await client.trainingReminderOutbox.updateMany({
        where: claim,
        data: {
          status: retryable ? "FAILED" : "UNCERTAIN",
          leaseUntil: null,
          lastError: retryable ? "SMTP_TEMPORARY" : "SMTP_UNCERTAIN",
          availableAt: new Date(Date.now() + 60_000 * 2 ** (row.attempts - 1)),
        },
      });
    }
  }
}

async function supervisor(req: Parameters<typeof syntheticReviewOfficer>[0]) {
  if (!trainingRemindersEnabled())
    fail(404, "Pemantauan latihan tidak tersedia.");
  const officer = await syntheticReviewOfficer(req);
  if (officer.role !== "PPSK") fail(403, "Pemantauan memerlukan PPSK.");
  if (!officer.baselineAssignment) fail(404, "Pemantauan latihan tidak tersedia.");
  return officer;
}

export async function trainingReminderRoutes(portal: FastifyInstance) {
  portal.get("/inactive-drafts", async (req) => {
    const officer = await supervisor(req);
    return db.$transaction(
      (tx) => listInactiveDrafts(asCore(tx), officer),
      { isolationLevel: "RepeatableRead" },
    );
  });
  portal.post(
    "/inactive-drafts/:id/remind",
    { bodyLimit: 1024 },
    async (req) => {
      const officer = await supervisor(req);
      const { id } = z.object({ id: z.uuid() }).parse(req.params);
      const { version } = z
        .strictObject({ version: z.number().int().positive() })
        .parse(req.body);
      return db.$transaction((tx) =>
        remindInactiveDraft(asCore(tx), officer, id, version),
      );
    },
  );
  portal.get("/reminder-monitor", async (req) => {
    if (!trainingRemindersEnabled())
      fail(404, "Pemantauan latihan tidak tersedia.");
    await authorize(req, "config.technical");
    const rows = await db.trainingReminderOutbox.groupBy({
      by: ["status"],
      _count: { _all: true },
      orderBy: { status: "asc" },
    });
    const recent=await db.auditLog.findMany({
      where:{action:"SYNTHETIC_REMINDER_RUN"},
      select:{createdAt:true,outcome:true},orderBy:{createdAt:"desc"},take:10,
    });
    return {
      recent,
      counts: rows.map(({ status, _count }) => ({
        status,
        count: _count._all,
      })),
    };
  });
}
