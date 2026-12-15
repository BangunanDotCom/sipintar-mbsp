import { Prisma } from "@prisma/client";
import { completionHistorySegmentSize } from "../../../../packages/shared/src/synthetic-completion.js";
import { fail } from "../auth.js";
import {
  assertCompletionJournalHead,
  type CompletionEvent,
  type CompletionHistory,
} from "./synthetic-completion-journal.js";

const version = Prisma.sql`CASE WHEN metadata->>'version' ~ '^[1-9][0-9]{0,3}$'
  THEN (metadata->>'version')::integer ELSE NULL END`;

export function postgresCompletionHistory(
  tx: Prisma.TransactionClient,
): CompletionHistory {
  return {
    async *history(id) {
      const [head] = await tx.$queryRaw<
        {
          count: number;
          distinctCount: number;
          maximum: number;
          bytes: bigint;
        }[]
      >`SELECT count(*)::int AS count,
         count(DISTINCT ${version})::int AS "distinctCount",
         COALESCE(max(${version}),0)::int AS maximum,
         COALESCE(sum(octet_length(metadata::text)),0)::bigint AS bytes
         FROM audit_logs WHERE target=${id} AND action='SYNTHETIC_PORTAL_COMPLETION'
           AND outcome='SUCCESS'`;
      assertCompletionJournalHead(
        head.count,
        head.distinctCount,
        head.maximum,
        head.bytes,
      );
      for (
        let start = 0;
        start < head.count;
        start += completionHistorySegmentSize
      ) {
        const end = Math.min(start + completionHistorySegmentSize, head.count);
        const page = await tx.$queryRaw<
          CompletionEvent[]
        >`SELECT "actorId","activeRole",metadata
          FROM audit_logs WHERE target=${id} AND action='SYNTHETIC_PORTAL_COMPLETION'
            AND outcome='SUCCESS' AND ${version} > ${start} AND ${version} <= ${end}
          ORDER BY ${version}, id LIMIT ${completionHistorySegmentSize + 1}`;
        if (page.length !== end - start)
          fail(409, "Segmen sejarah latihan tidak konsisten.");
        yield page;
      }
    },
  };
}
