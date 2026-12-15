import type { Prisma } from "@prisma/client";
import oracledb, { type Connection, type ResultSet } from "oracledb";
import { z } from "zod";
import { fail } from "../auth.js";
import { type CompletionHistory } from "../oracle-lab/synthetic-completion-journal.js";
import { loadSyntheticReview, reviewActions } from "../oracle-lab/synthetic-portal-review.js";
import { completionEvent } from "../../../../packages/shared/src/synthetic-completion-contract.js";
import type { OraclePool } from "./pool.js";
import { oracleTable } from "./query.js";

type EventRow = {
  target: string;
  action: string;
  actorId: string | null;
  activeRole: string | null;
  metadata: string | null;
  createdAt: Date;
};
type ClaimRow = {
  email: string;
  id: string | null;
  draftId: string;
  actorId: string;
  snapshot: string | null;
  now: Date;
};

const inventory = z.object({
  units: z.array(z.object({ id: z.uuid(), floorIds: z.array(z.uuid()).max(300) })).min(1).max(300),
  districtId: z.enum(["SPU", "SPT", "SPS"]),
});

export function oracleTrainingOutboxScope(pool: OraclePool) {
  const scope = oracleTable(pool, "STL_OUTBOX_SCOPE");
  return {
    async queueDraft(connection: Connection, id: string, draft: string, version: number) {
      const result = await connection.execute(
        `BEGIN ${scope}.QUEUE_DRAFT(:id,:draft,:version,:queued); END;`,
        { id, draft, version, queued: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER } },
      );
      return (result.outBinds as { queued: number }).queued === 1;
    },
    async claim(connection: Connection, id: string) {
      const cursor = { dir: oracledb.BIND_OUT, type: oracledb.CURSOR };
      const result = await connection.execute(
        `BEGIN ${scope}.READ_CLAIM(:id,:claimed,:events); END;`,
        { id, claimed: cursor, events: cursor },
        {
          outFormat: oracledb.OUT_FORMAT_OBJECT,
          fetchArraySize: 250,
          fetchTypeHandler: ({ dbType }) =>
            dbType === oracledb.DB_TYPE_CLOB ? { type: oracledb.STRING } : undefined,
        },
      );
      const { claimed, events } = result.outBinds as {
        claimed: ResultSet<ClaimRow>;
        events: ResultSet<EventRow>;
      };
      try {
        const row = await claimed.getRow();
        if (!row) return null;
        const parsedSnapshot = row.snapshot === null ? null : JSON.parse(row.snapshot);
        if (row.id === null) return { email: row.email, now: row.now, case: null };
        const parsed = inventory.safeParse(parsedSnapshot);
        if (!parsed.success) return null;
        const scopes = parsed.data.units.flatMap(({ id, floorIds }) =>
          floorIds.map((floorId) => ({ unitId: id, floorId })),
        );
        if (scopes.length > 300) return null;

        const history: EventRow[] = [];
        for (;;) {
          const page = await events.getRows(250);
          history.push(...page);
          if (!page.length) break;
        }
        const journal = history.filter(({ action }) => action === completionEvent);
        if (journal.length > 5000) fail(409, "Sejarah latihan melebihi had persediaan.");
        const recorded = (event: EventRow) => ({
          ...event,
          metadata: event.metadata === null ? null : JSON.parse(event.metadata) as Prisma.JsonValue,
        });
        const tx: CompletionHistory & { ledgerEvents: (id: string, actions: readonly string[]) => Promise<ReturnType<typeof recorded>[]> } = {
          async *history(id) {
            if (id !== row.id) return;
            for (let offset = 0; offset < journal.length; offset += 250)
              yield journal.slice(offset, offset + 250).map(recorded);
          },
          async ledgerEvents(id, actions) {
            if (id !== row.id) return [];
            return history.filter((entry) => actions.includes(entry.action)).map(recorded);
          },
        };
        const reviewStatus = await loadSyntheticReview(
          { reviewEvents: async () => history.filter(({ action }) => reviewActions.includes(action)).map(recorded) },
          { id: row.id, actorId: row.actorId, draftId: row.draftId, snapshot: parsedSnapshot },
        ).then(({ state }) => state.status);
        return { email: row.email, now: row.now, case: { id: row.id, district: parsed.data.districtId, scopes, reviewStatus, tx } };
      } finally {
        await claimed.close();
        await events.close();
      }
    },
    async notify(connection: Connection, id: string, title: string, message: string) {
      await connection.execute(
        `BEGIN ${scope}.NOTIFY_CLAIM(:id,:title,:message); END;`,
        { id, title, message },
      );
    },
    async recordRun(connection: Connection, queued: number | null) {
      await connection.execute(
        `BEGIN ${scope}.RECORD_RUN(:queued); END;`,
        { queued: { type: oracledb.NUMBER, val: queued } },
      );
    },
  };
}
