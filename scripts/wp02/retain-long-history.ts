import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "../../apps/api/src/core.js";
import { postgresCompletionHistory } from "../../apps/api/src/oracle-lab/postgres-completion-history.js";
import { replayCompletion } from "../../apps/api/src/oracle-lab/synthetic-completion-journal.js";
import { completionEvent } from "../../packages/shared/src/synthetic-completion-contract.js";

const url = new URL(process.env.TEST_DATABASE_URL ?? "");
if (
  url.protocol !== "postgresql:" ||
  url.hostname !== "127.0.0.1" ||
  url.href !== process.env.DATABASE_URL ||
  url.search ||
  url.hash ||
  !/^\/staylink_issue58_wp02_[a-z0-9_]+_test$/.test(url.pathname)
)
  throw Error("Use a dedicated synthetic WP-02 PostgreSQL history database.");

const eventFields = z.object({
  version: z.number().int().positive(),
  timestamp: z.number(),
  command: z.object({ action: z.string() }),
});
const snapshotScopes = z.object({
  units: z.array(
    z.object({ id: z.string().uuid(), floorIds: z.array(z.string().uuid()) }),
  ),
});

try {
  const result = await db.$transaction(
    async (tx) => {
      const [database] = await tx.$queryRaw<
        { name: string }[]
      >`SELECT current_database()::text AS name`;
      if (database?.name !== url.pathname.slice(1))
        throw Error("Unexpected fixture database.");
      if (
        await tx.syntheticSubmission.count({
          where: { policyVersion: "SYNTHETIC-WP02-H15" },
        })
      )
        throw Error(
          "This fixture database already has a retained H15 journal.",
        );
      const [fixture] = await tx.$queryRaw<{ target: string }[]>`
      SELECT a.target
      FROM audit_logs a JOIN synthetic_submissions s ON s.id = a.target
      WHERE a.action = ${completionEvent} AND a.outcome = 'SUCCESS'
        AND s."policyVersion" LIKE 'SYNTHETIC-%'
      GROUP BY a.target
      HAVING count(*) FILTER (WHERE a.metadata->'command'->>'action' = 'RETURN_PAPER') > 0
        AND count(*) FILTER (WHERE a.metadata->'command'->>'action' = 'SUBMIT_PAPER') > 0
      ORDER BY a.target LIMIT 1`;
      if (!fixture)
        throw Error("Run the packaged Completion API fixture first.");
      const source = await tx.syntheticSubmission.findUniqueOrThrow({
        where: { id: fixture.target },
        include: { draft: true },
      });
      const journal = await tx.auditLog.findMany({
        where: {
          target: source.id,
          action: completionEvent,
          outcome: "SUCCESS",
        },
      });
      const ordered = journal
        .map((row) => ({ row, event: eventFields.parse(row.metadata) }))
        .sort((left, right) => left.event.version - right.event.version);
      const firstPaper = ordered.findIndex(
        ({ event }) => event.command.action === "SUBMIT_PAPER",
      );
      const returned = ordered
        .slice(firstPaper + 1)
        .find(({ event }) => event.command.action === "RETURN_PAPER");
      if (firstPaper < 0 || !returned)
        throw Error("The source journal has no submitted and returned paper.");
      const prefix = ordered.slice(0, firstPaper + 1);
      const submitted = prefix[prefix.length - 1];
      const draft = await tx.applicationDraft.create({
        data: {
          initiatedByUserId: source.draft.initiatedByUserId,
          officialApplicantUserId: source.draft.officialApplicantUserId,
          capacity: source.draft.capacity,
          initiatorSnapshot: source.draft
            .initiatorSnapshot as Prisma.InputJsonObject,
          applicantSnapshot: source.draft
            .applicantSnapshot as Prisma.InputJsonObject,
        },
      });
      const copy = await tx.syntheticSubmission.create({
        data: {
          draftId: draft.id,
          draftVersion: 1,
          key: randomUUID(),
          actorId: source.actorId,
          declarationVersion: source.declarationVersion,
          policyVersion: "SYNTHETIC-WP02-H15",
          snapshot: source.snapshot as Prisma.InputJsonObject,
        },
      });
      const timestamp = Math.max(
        submitted.event.timestamp,
        returned.event.timestamp,
      );
      const events = Array.from({ length: 501 }, (_, index) => {
        const existing = prefix[index];
        const { row } =
          existing ??
          ((index - prefix.length) % 2 === 0 ? returned : submitted);
        const metadata = row.metadata as Prisma.InputJsonObject;
        return {
          target: copy.id,
          action: completionEvent,
          actorId: row.actorId,
          activeRole: row.activeRole,
          metadata: existing
            ? metadata
            : { ...metadata, version: index + 1, timestamp },
        };
      });
      await tx.auditLog.createMany({ data: events });
      const scopes = snapshotScopes
        .parse(copy.snapshot)
        .units.flatMap(({ id, floorIds }) =>
          floorIds.map((floorId) => ({ unitId: id, floorId })),
        );
      const { state } = await replayCompletion(
        postgresCompletionHistory(tx),
        copy.id,
        scopes,
      );
      if (state.version !== events.length)
        throw Error("The retained historical journal did not replay.");
      return state.version;
    },
    { timeout: 45_000 },
  );
  console.log(JSON.stringify({ fixture: "H15", replayedEvents: result }));
} finally {
  await db.$disconnect();
}
