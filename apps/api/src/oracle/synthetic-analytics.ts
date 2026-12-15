import { setTimeout as delay } from "node:timers/promises";
import { fail } from "../auth.js";
import { createOracleCompletionRepository } from "./synthetic-completion.js";
import type { Prisma } from "@prisma/client";
import oracledb, { type Connection } from "oracledb";
import { completionEvent } from "../../../../packages/shared/src/synthetic-completion-contract.js";
import {
  countReportCases,
  retentionPage,
  type ReportEvent,
  type AnalyticsRepository,
  type Counts,
} from "../oracle-lab/synthetic-analytics.js";
import type { ReviewOfficer } from "../oracle-lab/synthetic-portal-review.js";
import type { OraclePool } from "./pool.js";
import { oracleInList, oracleTable, queryRows, timestamp } from "./query.js";
import { createOracleSyntheticReviewRepository } from "./synthetic-review.js";

const reportFetchSize = 750;

type Filters = Parameters<AnalyticsRepository["applications"]>[1];
type CaseRow = { id: string; actorId: string; snapshot: string };
type Event = Omit<ReportEvent, "departments"> & {
  id: string;
  target: string;
  departments: string | null;
  createdAt: Date;
  stamp: string;
};

export function createOracleSyntheticAnalytics(
  pool: OraclePool,
): AnalyticsRepository {
  const submissions = oracleTable(pool, "STL_SYNTHETIC_SUBMISSIONS");
  const audit = oracleTable(pool, "STL_AUDIT_LOGS");
  const review = createOracleSyntheticReviewRepository(pool);
  const journal = createOracleCompletionRepository(pool);

  async function* eligible(
    connection: Connection,
    officer: ReviewOfficer,
    filters: Filters,
    consistentRead = false,
  ) {
    const tx = review.onConnection(connection, consistentRead);
    let last = "";
    for (;;) {
      const page = await queryRows<CaseRow>(
        connection,
        `SELECT S.ID AS "id",S.ACTOR_ID AS "actorId",S.SNAPSHOT AS "snapshot" FROM ${submissions} S
         WHERE S.ID>:last AND JSON_VALUE(S.SNAPSHOT,'$.districtId')=:district
           AND S.ACTOR_ID<>:actor AND S.POLICY_VERSION LIKE 'SYNTHETIC-%'
           AND NOT EXISTS (SELECT 1 FROM ${submissions} C WHERE C.DRAFT_ID=S.DRAFT_ID AND C.PREVIOUS_ID=S.ID)
           ${filters.from ? "AND S.CREATED_AT>=:fromTime" : ""}
           ${filters.until ? "AND S.CREATED_AT<:untilTime" : ""}
           ${filters.category ? "AND LOWER(JSON_VALUE(S.SNAPSHOT,'$.buildingType'))=LOWER(:category)" : ""}
         ORDER BY S.ID FETCH FIRST 200 ROWS ONLY`,
        {
          last: last || " ",
          district: officer.district,
          actor: officer.operator.userId,
          ...(filters.from && { fromTime: timestamp(filters.from) }),
          ...(filters.until && { untilTime: timestamp(filters.until) }),
          ...(filters.category && { category: filters.category }),
        },
      );
      if (!page.length) break;
      const allowed: string[] = [];
      for (const { id, actorId, snapshot } of page) {
        try {
          await tx.requireSnapshotAuthority({
            actorId,
            snapshot: JSON.parse(snapshot) as Prisma.JsonValue,
          });
          allowed.push(id);
        } catch (err) {
          if (
            !(err instanceof Error) ||
            !("statusCode" in err) ||
            ![404, 409].includes(Number(err.statusCode))
          )
            throw err;
        }
      }
      if (allowed.length) yield allowed;
      last = page[page.length - 1].id;
      if (page.length < 200) break;
    }
  }

  async function events(
    connection: Connection,
    ids: string[],
    onlyClosed = false,
  ) {
    const targets = oracleInList("TARGET", ids, "IN", "report_");
    return queryRows<Event>(
      connection,
      `SELECT ID AS "id",TARGET AS "target",ACTION AS "action",ACTIVE_ROLE AS "role",CREATED_AT AS "createdAt",
        TO_CHAR(SYS_EXTRACT_UTC(CREATED_AT),'YYYY-MM-DD"T"HH24:MI:SS.FF6') AS "stamp",
        JSON_VALUE(METADATA,'$.command.action') AS "command",
        JSON_VALUE(METADATA,'$.version' RETURNING NUMBER NULL ON ERROR) AS "version",
        JSON_VALUE(METADATA,'$.command.department') AS "department",
        JSON_VALUE(METADATA,'$.timestamp' RETURNING NUMBER NULL ON ERROR) AS "timestamp",
        JSON_QUERY(METADATA,'$.command.departments') AS "departments"
       FROM ${audit} WHERE ${targets.sql} AND OUTCOME='SUCCESS'
         AND ${onlyClosed ? "ACTION=:completion AND JSON_VALUE(METADATA,'$.command.action')='CLOSE'" : "ACTION LIKE 'SYNTHETIC_PORTAL_%'"}`,
      { ...targets.binds, ...(onlyClosed && { completion: completionEvent }) },
    );
  }
  type ReportRow = Omit<CaseRow, "snapshot"> & {
    snapshot: string;
    action: string | null;
    role: string | null;
    command: string | null;
    version: number | null;
    departments: string | null;
    department: string | null;
    timestamp: number | null;
    createdAt: Date | null;
  };

  return {
    applications: (officer, filters) =>
      pool.transaction(async (connection) => {
        await connection.execute("SET TRANSACTION READ ONLY");
        const tx = review.onConnection(connection, true);
        await tx.lockOfficer(officer);
        const now = Date.now();
        const result = await connection.execute<ReportRow>(
          `WITH SCOPED_CASES AS (
             SELECT /*+ INDEX(S STL_IX_REPORT_SCOPE) */ S.ID,S.ACTOR_ID,S.SNAPSHOT
             FROM ${submissions} S
             WHERE JSON_VALUE(S.SNAPSHOT,'$.districtId' RETURNING VARCHAR2(8))=:district
               AND S.ACTOR_ID<>:actor AND S.POLICY_VERSION LIKE 'SYNTHETIC-%'
               AND NOT EXISTS (SELECT 1 FROM ${submissions} C WHERE C.DRAFT_ID=S.DRAFT_ID AND C.PREVIOUS_ID=S.ID)
               ${filters.from ? "AND SYS_EXTRACT_UTC(S.CREATED_AT)>=SYS_EXTRACT_UTC(:fromTime)" : ""}
               ${filters.until ? "AND SYS_EXTRACT_UTC(S.CREATED_AT)<SYS_EXTRACT_UTC(:untilTime)" : ""}
               ${filters.category ? "AND LOWER(JSON_VALUE(S.SNAPSHOT,'$.buildingType' RETURNING VARCHAR2(640)))=LOWER(:category)" : ""}
           )
           SELECT S.ID AS "id",S.ACTOR_ID AS "actorId",S.SNAPSHOT AS "snapshot",
             A.ACTION AS "action",A.ACTIVE_ROLE AS "role",A.CREATED_AT AS "createdAt",
             CASE WHEN A.ACTION=:completion THEN JSON_VALUE(A.METADATA,'$.command.action') END AS "command",
             CASE WHEN A.ACTION=:completion THEN JSON_VALUE(A.METADATA,'$.version' RETURNING NUMBER NULL ON ERROR) END AS "version",
             CASE WHEN A.ACTION=:completion THEN JSON_VALUE(A.METADATA,'$.command.department') END AS "department",
             CASE WHEN A.ACTION=:completion THEN JSON_VALUE(A.METADATA,'$.timestamp' RETURNING NUMBER NULL ON ERROR) END AS "timestamp",
             CASE WHEN A.ACTION=:completion THEN JSON_QUERY(A.METADATA,'$.command.departments') END AS "departments"
           FROM SCOPED_CASES S LEFT JOIN ${audit} A ON A.TARGET=S.ID AND A.OUTCOME='SUCCESS'
             AND A.ACTION IN (:completion,'SYNTHETIC_PORTAL_REGISTERED','SYNTHETIC_PORTAL_CORRECTION_REQUESTED',
                              'SYNTHETIC_PORTAL_COMPLETE','SYNTHETIC_PORTAL_INVOICE_SETTLED')
           ORDER BY S.ID`,
          {
            district: officer.district,
            actor: officer.operator.userId,
            completion: completionEvent,
            ...(filters.from && { fromTime: timestamp(filters.from) }),
            ...(filters.until && { untilTime: timestamp(filters.until) }),
            ...(filters.category && { category: filters.category }),
          },
          {
            outFormat: oracledb.OUT_FORMAT_OBJECT,
            resultSet: true,
            fetchArraySize: reportFetchSize,
            fetchTypeHandler: ({ dbType }) =>
              dbType === oracledb.DB_TYPE_CLOB ? { type: oracledb.STRING } : undefined,
          },
        );
        const cursor = result.resultSet!;
        const counts = new Map<Counts["status"], Counts>();
        let caseId: string | null = null;
        let caseEvents: ReportEvent[] = [];
        let reportable = false;
        try {
          for (;;) {
            const rows = await cursor.getRows(reportFetchSize);
            for (const row of rows) {
              if (row.id !== caseId) {
                if (reportable) countReportCases(counts, caseEvents, now);
                caseId = row.id;
                caseEvents = [];
                reportable = false;
                try {
                  await tx.requireSnapshotAuthority({
                    actorId: row.actorId,
                    snapshot: JSON.parse(row.snapshot) as Prisma.JsonValue,
                  });
                  reportable = true;
                } catch (err) {
                  if (
                    !(err instanceof Error) ||
                    !("statusCode" in err) ||
                    ![404, 409].includes(Number(err.statusCode))
                  )
                    throw err;
                }
              }
              if (reportable && row.action)
                caseEvents.push({
                  ...row,
                  action: row.action,
                  timestamp: row.timestamp ?? row.createdAt?.getTime() ?? null,
                  departments: row.departments ? JSON.parse(row.departments) : null,
                });
            }
            if (rows.length < reportFetchSize) break;
          }
          if (reportable) countReportCases(counts, caseEvents, now);
        } finally {
          await cursor.close();
        }
        return [...counts.values()].sort((a, b) =>
          a.status.localeCompare(b.status),
        );
      }),
    async archive(officer, page, retention) {
      const readOnly = retention === null;
      for (let attempt = 0; ; attempt++) {
        try {
          return await pool.transaction(async (connection) => {
            await connection.execute(
              readOnly
                ? "SET TRANSACTION READ ONLY"
                : "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE",
            );
            const tx = review.onConnection(connection, readOnly);
            await tx.lockOfficer(officer);
            const latest = new Map<string, Event>();
            for await (const ids of eligible(
              connection,
              officer,
              {
                from: null,
                until: null,
              },
              readOnly,
            )) {
              for (const event of await events(connection, ids, true)) {
                const prior = latest.get(event.target);
                if (!prior || prior.stamp < event.stamp)
                  latest.set(event.target, event);
              }
            }
            const start = (page - 1) * 20;
            const rows = [...latest.values()]
              .sort(
                (a, b) =>
                  b.stamp.localeCompare(a.stamp) ||
                  b.target.localeCompare(a.target),
              )
              .map((e) => ({ id: e.target, closedAt: e.createdAt }));
            if (retention === null) return rows.slice(start, start + 21);
            async function* candidates() {
              yield* rows;
            }
            return retentionPage(
              tx,
              journal.onConnection(connection),
              candidates(),
              officer,
              page,
              retention,
            );
          });
        } catch (error) {
          if (
            readOnly ||
            !(error instanceof Error) ||
            !("code" in error) ||
            error.code !== "ORA-08177"
          )
            throw error;
          // Oracle rolled back this serializable attempt before we retry the
          // reads and audit together. Connection/commit uncertainty is never retried.
          if (attempt >= 4)
            fail(409, "Semakan retensi bertindih. Sila cuba semula.");
          await delay(25 * 2 ** attempt);
        }
      }
    },
  };
}
