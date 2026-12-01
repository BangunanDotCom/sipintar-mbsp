import type { Prisma } from "@prisma/client";
import { z } from "zod";

const safeScope = z.object({
  id: z.uuid(),
  district: z.enum(["SPU", "SPT", "SPS"]),
  scopes: z
    .array(z.object({ id: z.uuid(), floorIds: z.array(z.uuid()).max(300) }))
    .min(1)
    .max(300),
  reviewStatus: z
    .enum(["REGISTERED", "COMPLETE", "CORRECTION_REQUESTED", "SUBMITTED"])
    .nullable(),
});

export async function loadTrainingOutboxCase(
  tx: Prisma.TransactionClient,
  outboxId: string,
) {
  const [row] = await tx.$queryRaw<unknown[]>`
    SELECT id, district, scopes, review_status AS "reviewStatus"
    FROM public.staylink_outbox_claimed_case(${outboxId}::text)
  `;
  const parsed = safeScope.safeParse(row);
  if (!parsed.success) return null;
  const { scopes: units, ...rest } = parsed.data;
  const scopes = units.flatMap(({ id, floorIds }) =>
    floorIds.map((floorId) => ({ unitId: id, floorId })),
  );
  return scopes.length <= 300 ? { ...rest, scopes } : null;
}

export async function lockTrainingOutboxAppointment(
  tx: Prisma.TransactionClient,
  outboxId: string,
) {
  const [row] = await tx.$queryRaw<{ locked: boolean }[]>`
    SELECT public.staylink_outbox_lock_appointment(${outboxId}::text) AS locked
  `;
  return row?.locked === true;
}
