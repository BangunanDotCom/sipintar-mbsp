import type { Prisma, TrainingReminderOutbox } from "@prisma/client";
import { z } from "zod";
import { loadSyntheticOwnerPolicy } from "./synthetic-owner-policy.js";
import { syntheticPortalDatabase } from "./synthetic-portal-gate.js";
import { loadTrainingOutboxCase } from "./training-outbox-scope.js";
import { requireRecord } from "./oracle/query.js";
import { asCore, requirePg } from "./synthetic-store/pg-only.js";
import { portalData } from "./synthetic-store/portal.js";
import type { SyntheticCoreTx } from "./synthetic-store/types.js";

const context = z.strictObject({
  transferId: z.uuid(),
  event: z.enum(["OFFERED", "ACCEPTED"]),
});
type TransferNoticeEvent = z.infer<typeof context>["event"];
type Tx = Prisma.TransactionClient;

function transferNoticesEnabled() {
  return Boolean(
    syntheticPortalDatabase() &&
    process.env.STAYLINK_SYNTHETIC_CASE_TRANSFERS === "true" &&
    process.env.STAYLINK_SYNTHETIC_REMINDERS === "true" &&
    loadSyntheticOwnerPolicy()?.config.review.enabled === true,
  );
}

export async function queueCaseTransferNotice(
  prismaOrCore: Tx | SyntheticCoreTx,
  transfer: {
    id: string;
    submissionId: string;
    recipientId: string;
    event: TransferNoticeEvent;
  },
) {
  if (!transferNoticesEnabled()) return;
  const tx = asCore(prismaOrCore);
  // The Oracle outbox kind constraint (009) has no STAFF_CASE_TRANSFER yet.
  requirePg(tx, "notis serah tugas kes");
  const data = portalData(tx);
  const { draftId, draftVersion } = requireRecord(
    await data.submissions.read(transfer.submissionId),
  );
  await data.outbox.enqueue([
    {
      draftId,
      draftVersion,
      kind: "STAFF_CASE_TRANSFER",
      source: "SCHEDULE",
      recipientId: transfer.recipientId,
      context: { transferId: transfer.id, event: transfer.event },
      dedupeKey: `staff-case-transfer:${transfer.id}:${transfer.event}:${transfer.recipientId}`,
    },
  ]);
}

export async function eligibleCaseTransferNotice(
  tx: Tx,
  row: TrainingReminderOutbox,
) {
  if (!transferNoticesEnabled() || !row.draftId || row.draftVersion === null)
    return null;
  const parsed = context.safeParse(row.context);
  if (!parsed.success) return null;
  const scope = await loadTrainingOutboxCase(tx, row.id);
  if (!scope) return null;
  const { event } = parsed.data;
  const recipient = await tx.user.findFirst({
    where: {
      id: row.recipientId, kind: "OFFICER", status: "ACTIVE",
      emailVerified: true, email: { endsWith: "@example.test", mode: "insensitive" },
    },
    select: { email: true },
  });
  if (!recipient) return null;
  return {
    email: recipient.email,
    subject:
      event === "OFFERED"
        ? "Permohonan serah tugas latihan STAYLink"
        : "Serah tugas latihan STAYLink diterima",
    text: "Log masuk ke portal latihan STAYLink MBSP untuk menyemak status serah tugas.",
  };
}
