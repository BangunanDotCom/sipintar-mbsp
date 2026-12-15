import { z } from "zod";

export const departments = ["PERANCANG_BANDAR", "KEJURUTERAAN"] as const;
export type TechnicalDepartment = (typeof departments)[number];
export const completionRoles = [
  ...departments,
  "URUS_SETIA_JK",
  "PEGAWAI_PENANDATANGAN",
  // K06: collection and closure are separated from PPSK supervision.
  "KEWANGAN",
  "REKOD",
] as const;
export type CompletionRole =
  | "PIC_KAWASAN"
  | "PPSK"
  | "PEMOHON"
  | "WAKIL_SYARIKAT"
  // K21/K22 synthetic authority roles (not completion command roles).
  | "PEGAWAI_KEWANGAN_KANAN"
  | "PENGARAH_BANGUNAN"
  | (typeof completionRoles)[number];

const notes = z.string().trim().min(3).max(1000);
const scope = { unitId: z.uuid(), floorId: z.uuid() };
const outcome = z.enum(["SK", "SKB", "TANGGUH", "TOLAK"]);
export const determination = z.strictObject({
  ...scope,
  outcome,
  reason: notes,
  conditionUntil: z.iso.date().optional(),
  followUpBy: z.iso.date().optional(),
});
export const completionCommand = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("REFER") }),
  z.strictObject({ action: z.literal("RECEIVE_BKT"), note: notes }),
  z.strictObject({ action: z.literal("ACK_REFERRAL") }),
  z.strictObject({
    action: z.literal("RETURN_COMMENT"),
    department: z.enum(departments),
    reason: notes,
  }),

  z.strictObject({
    action: z.literal("REREFER"),
    departments: z.array(z.enum(departments)).min(1).max(2),
  }),
  z.strictObject({
    action: z.literal("COMMENT"),
    general: notes,
    details: z.array(z.strictObject({ ...scope, comment: notes })).max(300),
  }),
  z.strictObject({ action: z.literal("SUBMIT_PAPER"), summary: notes }),
  z.strictObject({ action: z.literal("RETURN_PAPER"), reason: notes }),
  z.strictObject({
    action: z.literal("DECIDE"),
    decisions: z.array(determination).min(1).max(300),
  }),
  z.strictObject({ action: z.literal("SIGN") }),
  // K04: the signatory returns an unsigned decision; JK corrects it and a
  // substantive correction needs a recorded committee re-endorsement.
  z.strictObject({ action: z.literal("RETURN_DECISION"), reason: notes }),
  z.strictObject({
    action: z.literal("AMEND_DECISION"),
    reason: notes,
    decisions: z.array(determination).min(1).max(300),
  }),
  z.strictObject({ action: z.literal("ENDORSE_DECISION"), minute: notes }),
  // K03: an expired SKB condition or Tangguh period is referred to an officer.
  z.strictObject({ action: z.literal("REFER_EXPIRED"), note: notes }),
  z.strictObject({ action: z.literal("RESPOND"), note: notes }),
  z.strictObject({ action: z.literal("CHECK_RESPONSE") }),
  z.strictObject({ action: z.literal("ALLOW_RECONSIDERATION") }),
  z.strictObject({ action: z.literal("ISSUE_SECOND") }),
  z.strictObject({ action: z.literal("SETTLE_SECOND") }),
  z.strictObject({ action: z.literal("CLOSE") }),
]);
export type CompletionCommand = z.infer<typeof completionCommand>;
const commandRoles: Record<CompletionCommand["action"], CompletionRole[]> = {
  REFER: ["PIC_KAWASAN"],
  RECEIVE_BKT: ["URUS_SETIA_JK"],
  ACK_REFERRAL: [...departments],
  RETURN_COMMENT: ["PIC_KAWASAN"],
  REREFER: ["PIC_KAWASAN"],
  COMMENT: [...departments],
  SUBMIT_PAPER: ["PIC_KAWASAN"],
  RETURN_PAPER: ["URUS_SETIA_JK"],
  DECIDE: ["URUS_SETIA_JK"],
  SIGN: ["PEGAWAI_PENANDATANGAN"],
  RETURN_DECISION: ["PEGAWAI_PENANDATANGAN"],
  AMEND_DECISION: ["URUS_SETIA_JK"],
  ENDORSE_DECISION: ["URUS_SETIA_JK"],
  REFER_EXPIRED: ["PIC_KAWASAN"],
  RESPOND: ["PEMOHON", "WAKIL_SYARIKAT"],
  CHECK_RESPONSE: ["PIC_KAWASAN"],
  ALLOW_RECONSIDERATION: ["PPSK"],
  ISSUE_SECOND: ["PPSK"],
  SETTLE_SECOND: ["KEWANGAN"],
  CLOSE: ["REKOD"],
};
// Journals written before K06 recorded these actions under PPSK. They stay
// valid on replay (and for the unattended provider callback) only.
const legacyCommandRoles: Partial<
  Record<CompletionCommand["action"], CompletionRole[]>
> = { SETTLE_SECOND: ["PPSK"], CLOSE: ["PPSK"] };

export function canActOnCompletion(
  role: CompletionRole,
  action: CompletionCommand["action"],
  legacy = false,
) {
  return (
    commandRoles[action].includes(role) ||
    (legacy && (legacyCommandRoles[action] ?? []).includes(role))
  );
}

export const completionEvent = "SYNTHETIC_PORTAL_COMPLETION";
export const completionProvider = "SYNTHETIC_PROVIDER";
export const trainingLetterTemplate = "SYNTHETIC-DECISION-LETTER-v1";
export const unicodeLetterTemplate = "SYNTHETIC-DECISION-LETTER-v2";
export const trainingLetterVersion = z.enum([
  trainingLetterTemplate,
  unicodeLetterTemplate,
]);
export type TrainingLetterVersion = z.infer<typeof trainingLetterVersion>;
export const completionStoredMetadata = z.strictObject({
  version: z.number().int().positive(),
  timestamp: z.number().int().nonnegative(),
  firstPaid: z.boolean(),
  feeSen: z.number().int().nonnegative().nullable(),
  invoiceId: z.uuid().optional(),
  letterTemplate: trainingLetterVersion.optional(),
  // K14: net and reversed amounts recorded on the CLOSE event (absent on older journals).
  financialStanding: z.array(z.strictObject({
    stage: z.union([z.literal(1), z.literal(2)]),
    receiptSen: z.number().int().nonnegative(),
    reversedSen: z.number().int().nonnegative(),
    netSettledSen: z.number().int().nonnegative(),
    waivedSen: z.number().int().nonnegative(),
    // K21: absent in closures recorded before recollection existed.
    recollectedSen: z.number().int().nonnegative().optional(),
  })).max(2).optional(),
  command: completionCommand,
});

const completionJournalRole = z.enum([
  ...completionRoles,
  "PIC_KAWASAN",
  "PPSK",
  "PEMOHON",
  "WAKIL_SYARIKAT",
]);
const completionActorId = z.uuid();
export function completionEventRole(
  actorId: string | null,
  activeRole: string | null,
  action: CompletionCommand["action"],
): CompletionRole | null {
  if (actorId === completionProvider)
    return activeRole === null && action === "SETTLE_SECOND" ? "PPSK" : null;
  if (!completionActorId.safeParse(actorId).success) return null;
  const parsed = completionJournalRole.safeParse(activeRole);
  return parsed.success && canActOnCompletion(parsed.data, action, true)
    ? parsed.data
    : null;
}
