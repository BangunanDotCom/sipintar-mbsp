import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { completionEvent } from "../../../../packages/shared/src/synthetic-completion-contract.js";
import type { CompletionHistory } from "./synthetic-completion-journal.js";

const caseShape = z.object({
  id: z.uuid(),
  district: z.enum(["SPU", "SPT", "SPS"]),
  scopes: z.array(z.object({ id: z.uuid(), floorIds: z.array(z.uuid()).max(300) })).min(1).max(300),
  reviewStatus: z.enum(["REGISTERED", "COMPLETE", "CORRECTION_REQUESTED", "SUBMITTED"]).nullable(),
  now: z.date(),
});

export async function loadTrainingOutboxCase(tx: Prisma.TransactionClient, outboxId: string) {
  const [row] = await tx.$queryRaw<unknown[]>`
    SELECT id,district,scopes,review_status AS "reviewStatus",clock_timestamp() AS now
    FROM public.staylink_outbox_claimed_case(${outboxId}::text)
  `;
  const parsed = caseShape.safeParse(row);
  if (!parsed.success) return null;
  const scopes = parsed.data.scopes.flatMap(({ id, floorIds }) =>
    floorIds.map((floorId) => ({ unitId: id, floorId })),
  );
  return scopes.length <= 300 ? { ...parsed.data, scopes } : null;
}

type Event = {
  action: string;
  actorId: string | null;
  activeRole: string | null;
  metadata: Prisma.JsonValue;
  createdAt: Date;
};

export function postgresOutboxEvents(tx: Prisma.TransactionClient, outboxId: string, submissionId: string) {
  const events = () => tx.$queryRaw<Event[]>`SELECT action,"actorId","activeRole",metadata,"createdAt"
    FROM public.staylink_outbox_claimed_events(${outboxId}::text)`;
  return {
    async *history(id) {
      if (id !== submissionId) return;
      const journal = (await events()).filter(({ action }) => action === completionEvent);
      // The definer validates the event and byte ceilings before materializing.
      for (let offset = 0; offset < journal.length; offset += 250)
        yield journal.slice(offset, offset + 250);
    },
    async ledgerEvents(id: string, actions: readonly string[]) {
      return id === submissionId
        ? (await events()).filter(({ action }) => actions.includes(action))
        : [];
    },
  } satisfies CompletionHistory & { ledgerEvents: (id: string, actions: readonly string[]) => Promise<Event[]> };
}
