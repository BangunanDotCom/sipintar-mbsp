import type { Connection } from "oracledb";
import { fail } from "../auth.js";
import { staffAuthorityChanged } from "../staff-mutation-authority.js";
import { oracleSyntheticSession } from "../oracle/synthetic-session.js";
import { createOracleAuditRepository } from "../oracle/audit.js";
import type { OraclePool } from "../oracle/pool.js";
import { oracleTable, queryRows } from "../oracle/query.js";
import type { AuditRow, SyntheticCoreTx, SyntheticStore } from "./types.js";

function parseMetadata(value: unknown) {
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** Core operations on an open Oracle connection (one transaction). */
export function oracleCore(pool: OraclePool) {
  const lockSession = oracleSyntheticSession(pool);
  const audit = createOracleAuditRepository(pool);
  const t = {
    users: oracleTable(pool, "STL_USERS"),
    sessions: oracleTable(pool, "STL_SESSIONS"),
    assignments: oracleTable(pool, "STL_USER_ROLE_ASSIGNMENTS"),
    permissions: oracleTable(pool, "STL_PERMISSIONS"),
    auditLogs: oracleTable(pool, "STL_AUDIT_LOGS"),
    submissions: oracleTable(pool, "STL_SYNTHETIC_SUBMISSIONS"),
  };
  return (connection: Connection): SyntheticCoreTx => {
    const tx: SyntheticCoreTx = {
      oracle: connection,
      oracleOwner: pool.owner,
    provider: "oracle",
    async now() {
      const [row] = await queryRows<{ NOW: Date }>(
        connection,
        "SELECT SYSTIMESTAMP AS NOW FROM DUAL",
        {},
      );
      return row.NOW;
    },
    async lockPortalSession(operator, role, district) {
      const applicant = role === "PEMOHON" || role === "WAKIL_SYARIKAT";
      // Applicants keep the Oracle-line session check; staff additionally pass the
      // K15 scope gate below (district only, no global fallback when a district is given).
      await lockSession(connection, operator, role);
      if (!applicant) {
        const permission = role === "PIC_KAWASAN" || role === "PPSK" ? "areas.read" : "profile";
        await tx.assertStaffAuthority(
          { id: operator.id, userId: operator.userId, activeRole: operator.activeRole, csrfHash: operator.csrfHash },
          permission,
          district ? { district, allowGlobal: false } : undefined,
        );
      }
    },
    async assertStaffAuthority(operator, permission, scope) {
      const scopeSql = !scope
        ? ""
        : "globalOnly" in scope
          ? "AND A.DISTRICT_ID IS NULL"
          : scope.allowGlobal
            ? "AND (A.DISTRICT_ID=:district OR A.DISTRICT_ID IS NULL)"
            : "AND A.DISTRICT_ID=:district";
      const [row] = await queryRows(
        connection,
        `WITH clock AS (SELECT SYSTIMESTAMP AS INSTANT FROM DUAL)
         SELECT 1 AS OK FROM ${t.sessions} S JOIN ${t.users} U ON U.ID=S.USER_ID
         JOIN ${t.assignments} A ON A.USER_ID=U.ID AND A.ROLE_ID=S.ACTIVE_ROLE
         JOIN ${t.permissions} P ON P.ROLE_ID=A.ROLE_ID AND P.ACTION=:permission
         CROSS JOIN clock C
         WHERE S.ID=:id AND S.USER_ID=:userId AND S.ACTIVE_ROLE=:activeRole AND S.CSRF_HASH=:csrfHash
           AND S.MFA_VERIFIED=1 AND S.EXPIRES_AT>C.INSTANT
           AND U.KIND='OFFICER' AND U.STATUS='ACTIVE' AND U.EMAIL_VERIFIED=1
           AND A.STATUS='ACTIVE' AND A.STARTS_AT<=C.INSTANT
           AND (A.ENDS_AT IS NULL OR A.ENDS_AT>C.INSTANT) ${scopeSql}
           AND ROWNUM=1`,
        {
          id: operator.id,
          userId: operator.userId,
          activeRole: operator.activeRole,
          csrfHash: operator.csrfHash,
          permission,
          ...(scope && !("globalOnly" in scope) && { district: scope.district }),
        },
      );
      if (!row) fail(403, staffAuthorityChanged);
    },
    audit: {
      async append(entry) {
        await audit.append(connection, {
          ...entry,
          metadata: entry.metadata as Record<string, unknown> | undefined,
        });
      },
      async list(target, actions, limit) {
        if (!actions.length) return [];
        const names = Object.fromEntries(actions.map((a, i) => [`a${i}`, a]));
        const rows = await queryRows<Record<string, unknown>>(
          connection,
          `SELECT ID AS "id", ACTOR_ID AS "actorId", ACTIVE_ROLE AS "activeRole", ACTION AS "action",
                  TARGET AS "target", OUTCOME AS "outcome", METADATA AS "metadata", CREATED_AT AS "createdAt"
             FROM ${t.auditLogs}
            WHERE TARGET=:target AND OUTCOME='SUCCESS'
              AND ACTION IN (${Object.keys(names).map((k) => ":" + k).join(",")})
            ORDER BY CREATED_AT, ID FETCH FIRST :limit ROWS ONLY`,
          { target, limit, ...names },
        );
        return rows.map((row) => ({ ...row, metadata: parseMetadata(row.metadata) })) as AuditRow[];
      },
    },
    submissions: {
      async lock(id, district) {
        const rows = await queryRows(
          connection,
          `SELECT ID FROM ${t.submissions} WHERE ID=:id
           ${district ? "AND JSON_VALUE(SNAPSHOT,'$.districtId' RETURNING VARCHAR2(3) NULL ON ERROR)=:district" : ""}
           FOR UPDATE`,
          { id, ...(district && { district }) },
        );
        return rows.length > 0;
      },
    },
    };
    return tx;
  };
}

/**
 * The one Oracle synthetic store: every transaction is an Oracle core tx that
 * carries the connection and schema owner, so the finance, completion, review
 * and portal groups (financeData/completionData/reviewData/portalData) all work
 * on it without any further composition or module state.
 */
export function oracleSyntheticStore(pool: OraclePool): SyntheticStore {
  const core = oracleCore(pool);
  // Queue only admitted connections. Adjacent reports for the same officer
  // otherwise start stale snapshots before acquiring the same user row.
  const reports = new Map<string, Promise<void>>();
  return {
    provider: "oracle",
    async transaction(operation, options) {
      const snapshot = options?.isolation === "RepeatableRead" && !options.readOnly;
      for (let attempt = 0; ; attempt++) {
        let conflict: unknown;
        let finish: (() => void) | undefined;
        try {
          return await pool.transaction(async (connection) => {
            const actor = options?.reportActor;
            if (snapshot && actor) {
              const previous = reports.get(actor);
              let release!: () => void;
              const current = new Promise<void>((resolve) => { release = resolve; });
              reports.set(actor, current);
              finish = () => {
                if (reports.get(actor) === current) reports.delete(actor);
                release();
              };
              await previous;
            }
            // Report reads lock sessions and may audit access. READ ONLY forbids both.
            if (options?.readOnly) await connection.execute("SET TRANSACTION READ ONLY");
            else if (snapshot) await connection.execute("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
            try {
              return await operation(core(connection));
            } catch (error) {
              if (snapshot && error instanceof Error && "code" in error && error.code === "ORA-08177")
                conflict = error;
              throw error;
            }
          });
        } catch (error) {
          // Retry the entire DB-only operation after rollback, including authorization.
          // Never retry commit errors, other failures or ordinary mutations.
          if (!conflict || conflict !== error) throw error;
          if (attempt >= 3) fail(409, "Sesi laporan berubah. Cuba lagi.");
        } finally {
          finish?.();
        }
        await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** attempt));
      }
    },
  };
}
