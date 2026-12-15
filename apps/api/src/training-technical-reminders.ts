import { syntheticCompletionOpen } from "./synthetic-store/gates.js";
import type { Prisma, TrainingReminderOutbox } from "@prisma/client";
import { z } from "zod";
import type { CompletionState } from "../../../packages/shared/src/synthetic-completion.js";
import { isCurrent } from "../../../packages/shared/src/index.js";
import { stateFor } from "./synthetic-completion-journal.js";
import { loadTrainingOutboxCase } from "./training-outbox-scope.js";
import { requireRecord } from "./oracle/query.js";
import { asCore } from "./synthetic-store/pg-only.js";
import { portalData } from "./synthetic-store/portal.js";
import type { SyntheticCoreTx } from "./synthetic-store/types.js";

const departments = z.enum(["PERANCANG_BANDAR", "KEJURUTERAAN"]);
const contextShape = z.strictObject({
  submissionId: z.uuid(),
  referralVersion: z.number().int().positive(),
  district: z.enum(["SPU", "SPT", "SPS"]),
  role: z.enum([...departments.options, "PPSK"]),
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
  prismaOrCore: Tx | SyntheticCoreTx,
  submissionId: string,
  district: z.infer<typeof contextShape>["district"],
  referral: NonNullable<CompletionState["referral"]>,
  assignments: Record<z.infer<typeof departments>, string>,
  supervisorId: string | undefined,
) {
  const supervisor = z.uuid().parse(supervisorId);
  const data = portalData(asCore(prismaOrCore));
  const { draftId, draftVersion } = requireRecord(
    await data.submissions.read(submissionId),
  );
  const submission = { draftId, draftVersion };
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
  await data.outbox.enqueue(
    entries.map(({ kind, role, recipientId }) => ({
      ...submission,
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
    })),
  );
}

export async function eligibleTechnicalRecipient(
  tx: Tx,
  row: TrainingReminderOutbox,
) {
  if (!row.draftId || row.draftVersion === null) return null;
  if (!syntheticCompletionOpen()) return null;
  const parsed = contextShape.safeParse(row.context);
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
  const submission = await loadTrainingOutboxCase(tx, row.id);
  if (submission?.id !== submissionId || submission.district !== district) return null;
  const user = await tx.user.findFirst({
    where: {
      id: row.recipientId,
      kind: "OFFICER",
      status: "ACTIVE",
      emailVerified: true,
    },
    select: {
      email: true,
      roles: {
        where: {
          districtId: district,
          roleId: role,
          role: {
            permissions: {
              some: { action: role === "PPSK" ? "areas.read" : "profile" },
            },
          },
        },
        select: { status: true, startsAt: true, endsAt: true },
      },
    },
  });
  if (
    !user?.email.toLowerCase().endsWith("@example.test") ||
    !user.roles.some((grant) => isCurrent(grant))
  )
    return null;
  try {
    const state = await stateFor(tx, submissionId, submission.scopes, row.id);
    const referral = state.referral;
    if (state.closed || referral?.version !== referralVersion) return null;
    const now = Date.now();
    if (row.kind === "TECH_PRE_DUE" ? now >= referral.deadline : now < referral.deadline)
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
