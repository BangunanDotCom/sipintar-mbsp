// Identity-only test fixture for the 16-account browser kit. No case import.
import { URL } from "node:url";
import { readFile } from "node:fs/promises";
import { oracleConfig } from "../../apps/api/src/oracle/config.js";
import { createOraclePool } from "../../apps/api/src/oracle/pool.js";
import pg from "pg";
const url = new URL(process.env.TEST_DATABASE_URL);
const cfg = oracleConfig(process.env, "install");
if (
  cfg.owner !== "STL_LAB_KIT" ||
  cfg.expectedVersion !== "23.26.4.0.0" ||
  cfg.service !== "FREEPDB1" ||
  url.hostname !== "127.0.0.1" ||
  url.pathname !== "/staylink_issue62_personal_completionora_test" ||
  url.search ||
  url.hash ||
  url.href !== process.env.DATABASE_URL ||
  process.env.STAYLINK_TEST_KIT !== "true"
)
  throw Error("Local synthetic kit only");
const { accounts } = JSON.parse(
  await readFile(process.env.STAYLINK_COMPLETION_KIT_FILE, "utf8"),
);
if (
  accounts.length !== 16 ||
  !accounts.every((a) => a.email.endsWith("@example.test"))
)
  throw Error("Synthetic 16-account kit required");
const client = new pg.Client({ connectionString: url.href });
const pool = await createOraclePool(cfg);
try {
  await client.connect();
  await pool.transaction(async (c) => {
    for (const a of accounts) {
      const result = await client.query(
        'SELECT u.id,u.email,u.name,u.kind,u."passwordHash" AS pwd,r.id AS rid,r."roleId" AS role,r."districtId" AS district,r."departmentId" AS dept,m."encryptedSecret" AS secret,m.id AS mid FROM users u JOIN user_role_assignments r ON u.id=r."userId" LEFT JOIN mfa_factors m ON m."userId"=u.id WHERE u.id=$1 AND u.email=$2 AND r."roleId"=$3',
        [a.id, a.email, a.role],
      );
      if (result.rowCount !== 1) throw Error("Kit assignment mismatch");
      const {
        id,
        email,
        name,
        kind,
        pwd,
        rid,
        role,
        district,
        dept,
        secret,
        mid,
      } = result.rows[0];
      await c.execute(
        "INSERT INTO STL_USERS(ID,EMAIL,NAME,KIND,PASSWORD_HASH,PHONE,EMAIL_VERIFIED,UPDATED_AT) VALUES(:id,:email,:name,:kind,:pwd,'0100000000',1,SYSTIMESTAMP)",
        { id, email, name, kind, pwd },
      );
      await c.execute(
        "INSERT INTO STL_USER_ROLE_ASSIGNMENTS(ID,USER_ID,ROLE_ID,DISTRICT_ID,DEPARTMENT_ID,REFERENCE) VALUES(:rid,:id,:role,:district,:dept,'TEAM2 LAB')",
        { rid, id, role, district, dept },
      );
      if (secret)
        await c.execute(
          "INSERT INTO STL_MFA_FACTORS(ID,USER_ID,ENCRYPTED_SECRET,VERIFIED) VALUES(:mid,:id,:secret,1)",
          { mid, id, secret },
        );
    }
  });
} finally {
  await client.end();
  await pool.close();
}
