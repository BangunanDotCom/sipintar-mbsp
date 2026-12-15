import {
  completionEvent as eventKind,
  completionEventRole,
  completionStoredMetadata as metadataSchema,
} from "../../../../packages/shared/src/synthetic-completion-contract.js";
import {
  completionHistoryLimit,
  completionHistorySegmentSize,
} from "../../../../packages/shared/src/synthetic-completion.js";
import {
  assertCompletionAppendBudget,
  assertCompletionJournalHead,
  completionMetadataBytes,
  type CompletionEvent,
  type CompletionHistory,
} from "../oracle-lab/synthetic-completion-journal.js";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { fail } from "../auth.js";
import type { AuditEntry } from "./audit.js";
import type { Connection } from "oracledb";
import { createOracleAuditRepository } from "./audit.js";
import type { OraclePool } from "./pool.js";
import { oracleTable, queryRows } from "./query.js";

const caseScope = z.strictObject({
  id: z.uuid(),
  district: z.enum(["SPU", "SPT", "SPS"]),
  excludedActorId: z.uuid(),
});
type Scope = z.infer<typeof caseScope>;
type Metadata = z.infer<typeof metadataSchema>;
type History = {
  actorId: string;
  activeRole: string | null;
  metadata: Metadata;
};

// This repository relies on callers to validate current session and role in the
// same transaction before approving a domain transition. The server remains closed to Oracle.
export function createOracleCompletionRepository(pool: OraclePool) {
  const submissions = oracleTable(pool, "STL_SYNTHETIC_SUBMISSIONS");
  const auditLog = oracleTable(pool, "STL_AUDIT_LOGS");
  const audit = createOracleAuditRepository(pool);

  const version =
    "JSON_VALUE(METADATA, '$.version' RETURNING NUMBER NULL ON ERROR)";
  const eventFilter =
    "TARGET = :id AND ACTION = :action AND OUTCOME = 'SUCCESS'";

  function onConnection(connection: Connection): CompletionHistory {
    return {
      async *history(id) {
        // The CLOB length guards the read allocation. Replay accounts for
        // exact UTF-8 JSONB-equivalent bytes after decoding and validating.
        const [head] = await queryRows<{
          EVENT_COUNT: number;
          DISTINCT_COUNT: number;
          MAXIMUM: number;
          CHARACTERS: number;
        }>(
          connection,
          `SELECT COUNT(*) AS EVENT_COUNT, COUNT(DISTINCT ${version}) AS DISTINCT_COUNT,
             COALESCE(MAX(${version}),0) AS MAXIMUM,
             COALESCE(SUM(LENGTH(METADATA)),0) AS CHARACTERS
             FROM ${auditLog} WHERE ${eventFilter}`,
          { id, action: eventKind },
        );
        assertCompletionJournalHead(
          head.EVENT_COUNT,
          head.DISTINCT_COUNT,
          head.MAXIMUM,
          head.CHARACTERS,
        );
        for (
          let start = 0;
          start < head.EVENT_COUNT;
          start += completionHistorySegmentSize
        ) {
          const end = Math.min(
            start + completionHistorySegmentSize,
            head.EVENT_COUNT,
          );
          const rows = await queryRows<{
            ACTOR_ID: string | null;
            ACTIVE_ROLE: string | null;
            METADATA: string | null;
          }>(
            connection,
            `SELECT ACTOR_ID, ACTIVE_ROLE, METADATA FROM ${auditLog}
             WHERE ${eventFilter} AND ${version} > :startVersion AND ${version} <= :endVersion
             ORDER BY ${version}, ID FETCH FIRST ${completionHistorySegmentSize + 1} ROWS ONLY`,
            { id, action: eventKind, startVersion: start, endVersion: end },
          );
          if (rows.length !== end - start)
            fail(409, "Segmen sejarah latihan tidak konsisten.");
          const segment = rows.map(
            ({ ACTOR_ID, ACTIVE_ROLE, METADATA }): CompletionEvent => {
              let metadata: Prisma.JsonValue;
              try {
                metadata = METADATA === null ? null : JSON.parse(METADATA);
              } catch {
                fail(409, "Sejarah latihan tidak sah.");
              }
              return { actorId: ACTOR_ID, activeRole: ACTIVE_ROLE, metadata };
            },
          );
          yield segment;
        }
      },
    };
  }

  async function appendEvent(connection: Connection, entry: AuditEntry) {
    const input = metadataSchema.safeParse(entry.metadata);
    if (
      !entry.actorId ||
      entry.action !== eventKind ||
      !input.success ||
      !completionEventRole(
        entry.actorId,
        entry.activeRole ?? null,
        input.data.command.action,
      )
    )
      fail(409, "Peristiwa latihan tidak sah.");
    await audit.append(connection, { ...entry, metadata: input.data });
  }

  async function lockedHistory(connection: Connection, rawScope: Scope) {
    const scope = caseScope.parse(rawScope);
    const [row] = await queryRows<{ SNAPSHOT: string }>(
      connection,
      `SELECT s.SNAPSHOT FROM ${submissions} s
       WHERE s.ID = :id AND s.ACTOR_ID <> :excludedActorId
         AND JSON_VALUE(s.SNAPSHOT, '$.districtId' RETURNING VARCHAR2(3) NULL ON ERROR) = :district
         AND NOT EXISTS (SELECT 1 FROM ${submissions} child
                          WHERE child.PREVIOUS_ID = s.ID AND child.DRAFT_ID = s.DRAFT_ID)
       FOR UPDATE OF s.ID WAIT 5`,
      scope,
    );
    if (!row) return null;
    const events: History[] = [];
    let bytes = 0;
    for await (const page of onConnection(connection).history(scope.id)) {
      for (const event of page) {
        const metadata = metadataSchema.parse(event.metadata);
        if (
          !event.actorId ||
          !completionEventRole(
            event.actorId,
            event.activeRole,
            metadata.command.action,
          )
        )
          throw Error("Pelaku sejarah Oracle tidak sah.");
        if (metadata.version !== events.length + 1)
          throw Error("Versi sejarah Oracle tidak konsisten.");
        assertCompletionAppendBudget(bytes, event.metadata);
        bytes += completionMetadataBytes(event.metadata);
        events.push({
          actorId: event.actorId,
          activeRole: event.activeRole,
          metadata,
        });
      }
    }
    return { snapshot: JSON.parse(row.SNAPSHOT) as unknown, events };
  }

  return {
    lockedHistory,
    appendEvent,
    onConnection,
    async append(
      connection: Connection,
      scope: Scope,
      actor: { id: string; role: string | null },
      expectedVersion: number,
      input: Omit<Metadata, "version">,
    ) {
      const record = await lockedHistory(connection, scope);
      if (!record) return null;
      if (record.events.length !== expectedVersion)
        throw Error("Versi sejarah Oracle sudah berubah.");
      if (expectedVersion >= completionHistoryLimit)
        throw Error("Had sejarah Oracle makmal dicapai.");
      const metadata = metadataSchema.parse({
        ...input,
        version: expectedVersion + 1,
      });
      if (!completionEventRole(actor.id, actor.role, metadata.command.action))
        throw Error("Pelaku sejarah Oracle tidak sah.");
      assertCompletionAppendBudget(
        record.events.reduce(
          (sum, event) => sum + completionMetadataBytes(event.metadata),
          0,
        ),
        metadata,
      );
      await appendEvent(connection, {
        actorId: z.string().min(1).parse(actor.id),
        activeRole: actor.role,
        target: scope.id,
        action: eventKind,
        metadata,
      });
      return metadata.version;
    },
  };
}
