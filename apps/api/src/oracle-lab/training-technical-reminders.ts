import { loadTrainingOutboxCase, postgresOutboxEvents } from "./training-outbox-scope.js";
import type { Prisma, TrainingReminderOutbox } from "@prisma/client";
import { z } from "zod";
import type { CompletionState } from "../../../../packages/shared/src/synthetic-completion.js";
import { completionSandbox } from "../synthetic-completion-gate.js";
import { stateFor } from "./synthetic-completion-journal.js";

const departments = z.enum(["PERANCANG_BANDAR", "KEJURUTERAAN"]);
export const technicalReminderContext = z.strictObject({
  submissionId: z.uuid(),
  referralVersion: z.number().int().positive(),
  district: z.enum(["SPU", "SPT", "SPS"]),
  role: z.enum([...departments.options, "PPSK"]),
});
export const technicalReminderInventory = z.object({
  districtId: technicalReminderContext.shape.district,
  units: z.array(z.object({ id: z.uuid(), floorIds: z.array(z.uuid()) })),
});

const hour = 3_600_000;
type Tx = Prisma.TransactionClient;

export function technicalReminderPlan(deadline: number, env = process.env) {
  const hours = (
    raw: string | undefined,
    fallback: number,
    min: number,
    max: number,
  ) => {
    if (raw === undefined) return fallback;
    if (!/^\d{1,3}$/.test(raw) || Number(raw) < min || Number(raw) > max)
      throw Error("Selang peringatan teknikal latihan tidak sah.");
    return Number(raw);
  };
  return {
    TECH_PRE_DUE: new Date(
      deadline -
        hours(env.STAYLINK_SYNTHETIC_TECH_PRE_HOURS, 24, 1, 168) * hour,
    ),
    TECH_OVERDUE: new Date(
      deadline +
        hours(env.STAYLINK_SYNTHETIC_TECH_LATE_HOURS, 0, 0, 168) * hour,
    ),
    TECH_ESCALATE: new Date(
      deadline +
        hours(env.STAYLINK_SYNTHETIC_TECH_ESCALATION_HOURS, 24, 0, 168) * hour,
    ),
  };
}

export async function enqueueTechnicalReminders(
  tx: Tx,
  submissionId: string,
  district: z.infer<typeof technicalReminderContext>["district"],
  referral: NonNullable<CompletionState["referral"]>,
  assignments: Record<z.infer<typeof departments>, string>,
  supervisorId: string | undefined,
) {
  const submission = await tx.syntheticSubmission.findUniqueOrThrow({
    where: { id: submissionId },
    select: { draftId: true, draftVersion: true },
  });
  await tx.trainingReminderOutbox.createMany({
    data: technicalReminderEntries(
      submission,
      submissionId,
      district,
      referral,
      assignments,
      supervisorId,
    ),
    skipDuplicates: true,
  });
}
export function technicalReminderEntries(
  submission: { draftId: string; draftVersion: number },
  submissionId: string,
  district: z.infer<typeof technicalReminderContext>["district"],
  referral: NonNullable<CompletionState["referral"]>,
  assignments: Record<z.infer<typeof departments>, string>,
  supervisorId: string | undefined,
) {
  const supervisor = z.uuid().parse(supervisorId);
  const times = technicalReminderPlan(referral.deadline);
  const entries = [
    ...referral.departments.flatMap((role) =>
      (["TECH_PRE_DUE", "TECH_OVERDUE"] as const).map((kind) => ({
        kind,
        role,
        recipientId: assignments[role],
      })),
    ),
    { kind: "TECH_ESCALATE" as const, role: "PPSK", recipientId: supervisor },
  ];
  return entries.map(({ kind, role, recipientId }) => ({
    draftId: submission.draftId,
    draftVersion: submission.draftVersion,
    kind,
    recipientId,
    source: "SCHEDULE" as const,
    dedupeKey: `${kind}:${submissionId}:${referral.version}:${role}`,
    context: {
      submissionId,
      district,
      role,
      referralVersion: referral.version,
    },
    availableAt: times[kind],
  }));
}

export async function eligibleTechnicalRecipient(
  tx: Tx,
  row: TrainingReminderOutbox,
) {
  if (!completionSandbox() || row.draftId === null || row.draftVersion === null)
    return null;
  const parsed = technicalReminderContext.safeParse(row.context);
  if (!parsed.success) return null;
  const { submissionId, referralVersion, district, role } = parsed.data;
  if (process.env.STAYLINK_SYNTHETIC_DISTRICT !== district) return null;
  let assignment: string | undefined;
  try {
    assignment =
      role === "PPSK"
        ? process.env.STAYLINK_SYNTHETIC_SUPERVISOR_ID
        : z
            .record(z.string(), z.uuid())
            .parse(
              JSON.parse(
                process.env.STAYLINK_SYNTHETIC_COMPLETION_ASSIGNMENTS ?? "{}",
              ),
            )[role];
  } catch {
    return null;
  }
  if (assignment !== row.recipientId) return null;
  if ((row.kind === "TECH_ESCALATE") !== (role === "PPSK")) return null;
  try {
    const claim = await loadTrainingOutboxCase(tx, row.id);
    if (claim?.id !== submissionId || claim.district !== district) return null;
    const user = await tx.user.findUnique({
      where: { id: row.recipientId },
      select: { email: true },
    });
    if (!user) return null;
    const state = await stateFor(
      postgresOutboxEvents(tx, row.id, claim.id), claim.id, claim.scopes,
    );
    const referral = state.referral;
    if (state.closed || referral?.version !== referralVersion) return null;
    const now = claim.now.getTime();
    if (
      row.kind === "TECH_PRE_DUE"
        ? now >= referral.deadline
        : now < referral.deadline
    )
      return null;

    const missing = referral.departments.filter(
      (department) => !referral.comments[department],
    );
    if (role === "PPSK" ? !missing.length : !missing.includes(role))
      return null;
    return user.email;
  } catch (error) {
    if (
      error instanceof Error &&
      "statusCode" in error &&
      [404, 409].includes(Number(error.statusCode))
    )
      return null;
    throw error;
  }
}
