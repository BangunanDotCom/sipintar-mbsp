import type { Connection } from "oracledb";
import { fail } from "../auth.js";
import {
  staffAuthorityChanged,
  type StaffMutationOptions,
  type StaffOperator,
} from "../staff-mutation-authority.js";
import type { OraclePool } from "./pool.js";
import { oracleInList, oracleTable, queryRows } from "./query.js";

export function oracleStaffAuthority(pool: OraclePool) {
  const users = oracleTable(pool, "STL_USERS");
  const sessions = oracleTable(pool, "STL_SESSIONS");
  const appointments = oracleTable(pool, "STL_USER_ROLE_ASSIGNMENTS");
  const permissions = oracleTable(pool, "STL_PERMISSIONS");
  return async function withStaffAuthority<T>(
    connection: Connection,
    operator: StaffOperator,
    permission: string,
    mutate: () => Promise<T>,
    options: StaffMutationOptions = {},
  ) {
    const { id, userId, activeRole, csrfHash } = operator;
    const ids = [...new Set([userId, ...(options.targets ?? [])])];
    const actors = oracleInList("ID", ids, "IN");
    await connection.execute(
      `SELECT ID FROM ${users} WHERE ${actors.sql} ORDER BY ID FOR UPDATE WAIT 5`,
      actors.binds,
    );
    await connection.execute(
      `SELECT ID FROM ${appointments} WHERE USER_ID=:userId AND ROLE_ID=:activeRole
        ORDER BY ID FOR UPDATE WAIT 5`,
      { userId, activeRole },
    );
    await connection.execute(
      `SELECT ID FROM ${sessions} WHERE ID=:id FOR UPDATE WAIT 5`,
      { id },
    );

    const requireAuthority = async () => {
      const district = options.district;
      const [result] = await queryRows(
        connection,
        `WITH clock AS (SELECT SYSTIMESTAMP AS INSTANT FROM DUAL)
        SELECT 1 FROM ${sessions} S JOIN ${users} U ON U.ID=S.USER_ID
        JOIN ${appointments} A ON A.USER_ID=U.ID AND A.ROLE_ID=S.ACTIVE_ROLE
        JOIN ${permissions} P ON P.ROLE_ID=A.ROLE_ID AND P.ACTION=:permission
        CROSS JOIN clock C
        WHERE S.ID=:id AND S.USER_ID=:userId
          AND S.ACTIVE_ROLE=:activeRole AND S.CSRF_HASH=:csrfHash
          AND S.MFA_VERIFIED=1 AND S.EXPIRES_AT>C.INSTANT
          AND U.KIND='OFFICER' AND U.STATUS='ACTIVE' AND U.EMAIL_VERIFIED=1
          AND A.STATUS='ACTIVE' AND A.STARTS_AT<=C.INSTANT
          AND (A.ENDS_AT IS NULL OR A.ENDS_AT>C.INSTANT)
          ${district ? "AND (A.DISTRICT_ID IS NULL OR A.DISTRICT_ID=:district)" : ""}
          AND ROWNUM=1`,
        {
          id,
          userId,
          activeRole,
          csrfHash,
          permission,
          ...(district && { district }),
        },
      );
      if (!result) fail(403, staffAuthorityChanged);
    };
    await requireAuthority();
    const result = await mutate();
    await requireAuthority();
    return result;
  };
}
