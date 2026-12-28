import oracledb from "oracledb";
import { createHash } from "node:crypto";
import { oracleConfig } from "../../apps/api/src/oracle/config.js";
import { createOraclePool } from "../../apps/api/src/oracle/pool.js";
import { newOracleId } from "../../apps/api/src/oracle/codecs.js";
import { departments, districts } from "../../prisma/reference-data.js";
import {
  permissions,
  roles,
  templateCategories,
} from "../../packages/shared/src/index.js";
import { migrateOracle } from "./migrations.js";

export const labActorId = "00000000-0000-4000-8000-000000000062";
export const labSessionHash = createHash("sha256")
  .update("STL_LAB_SESSION_62")
  .digest("hex");

export async function prepareOracleLab(env: NodeJS.ProcessEnv, { grantsOnly = false } = {}) {
  const config = oracleConfig(env, "install");
  const runtime = oracleConfig(
    { ...env, ORACLE_USER: env.ORACLE_LAB_RUNTIME_USER },
    "runtime",
  );
  const pool = await createOraclePool(config);
  try {
    await pool.use(async (connection) => {
      if ((await migrateOracle(connection, false)) !== "APPLIED")
        throw Error("Skema makmal Oracle belum disediakan.");
      // GRANT commits implicitly. It is deliberately separate from seed DML.
      for (const object of [
        "STL_SESSIONS",
        "STL_USERS",
        "STL_USER_ROLE_ASSIGNMENTS",
        "STL_PERMISSIONS",
      ])
        await connection.execute(
          `GRANT SELECT ON ${object} TO ${runtime.user}`,
        );
      await connection.execute(
        `GRANT INSERT ON STL_AUDIT_LOGS TO ${runtime.user}`,
      );
      if (env.ORACLE_LAB_ENABLE_AUTH === "true") {
        const grants = [
          [
            "STL_USERS",
            "SELECT, INSERT, UPDATE (EMAIL_VERIFIED, PASSWORD_HASH, UPDATED_AT)",
          ],
          ["STL_ROLES", "SELECT"],
          ["STL_USER_ROLE_ASSIGNMENTS", "INSERT"],
          [
            "STL_SESSIONS",
            "INSERT, UPDATE (ACTIVE_ROLE, CSRF_HASH, MFA_VERIFIED), DELETE",
          ],
          [
            "STL_AUTHENTICATION_IDENTITIES",
            "SELECT, INSERT, UPDATE (CONSUMED_AT)",
          ],
          [
            "STL_MFA_FACTORS",
            "SELECT, INSERT, UPDATE (ENCRYPTED_SECRET, VERIFIED, LAST_STEP)",
          ],
          ["STL_RECOVERY_CODES", "SELECT, INSERT, UPDATE (USED_AT), DELETE"],
          ["STL_NOTIFICATIONS", "INSERT"],
          [
            "STL_EMAIL_DELIVERY_LOGS",
            "SELECT, INSERT, UPDATE (STATUS, ATTEMPTS, SENT_AT, LAST_ERROR, ENCRYPTED_PAYLOAD)",
          ],
        ];
        for (const [table, privileges] of grants)
          await connection.execute(
            `GRANT ${privileges} ON ${table} TO ${runtime.user}`,
          );
      }
      if (env.ORACLE_LAB_ENABLE_COMPANY_INVITATIONS === "true") {
        const grants = [
          ["STL_COMPANIES", "SELECT"],
          ["STL_COMPANY_REPRESENTATIVES", "SELECT, INSERT"],
          [
            "STL_COMPANY_REP_INVITATIONS",
            "SELECT, INSERT, UPDATE (ACCEPTED_AT)",
          ],
        ];
        for (const [table, privileges] of grants)
          await connection.execute(
            `GRANT ${privileges} ON ${table} TO ${runtime.user}`,
          );
      }
      if (env.ORACLE_LAB_ENABLE_ADMIN === "true") {
        const grants = [
          ["STL_USERS", "UPDATE (STATUS, UPDATED_AT)"],
          ["STL_MFA_FACTORS", "DELETE"],
          ["STL_USER_ROLE_ASSIGNMENTS", "UPDATE (STATUS, ENDS_AT)"],
          ["STL_DEPARTMENTS", "SELECT"],
          ["STL_DISTRICTS", "SELECT"],
          ["STL_AREAS", "SELECT, INSERT"],
          ["STL_AREA_ASSIGNMENTS", "SELECT, INSERT, UPDATE (ENDS_AT)"],
          ["STL_TEMPLATE_DEFINITIONS", "SELECT, INSERT"],
          [
            "STL_TEMPLATE_VERSIONS",
            "SELECT, INSERT, UPDATE (STATUS, ACTIVATED_BY)",
          ],
        ];
        for (const [table, privileges] of grants)
          await connection.execute(
            `GRANT ${privileges} ON ${table} TO ${runtime.user}`,
          );
      }
      if (env.ORACLE_LAB_ENABLE_DASHBOARD === "true") {
        for (const table of [
          "STL_NOTIFICATIONS",
          "STL_AREAS",
          "STL_AREA_ASSIGNMENTS",
          "STL_DISTRICTS",
        ])
          await connection.execute(
            `GRANT SELECT ON ${table} TO ${runtime.user}`,
          );
      }
      if (env.ORACLE_LAB_ENABLE_APPLICANTS === "true") {
        const existing = await connection.execute(
          "SELECT 1 FROM USER_TAB_PRIVS WHERE TABLE_NAME='STL_DELEGATION_DOCUMENTS' AND GRANTEE=:userName AND PRIVILEGE='INSERT'",
          { userName: runtime.user },
        );
        if (existing.rows?.length)
          await connection.execute(
            `REVOKE INSERT ON STL_DELEGATION_DOCUMENTS FROM ${runtime.user}`,
          );
        const grants = [
          [
            "STL_USERS",
            "UPDATE (NAME, PHONE, IDENTIFICATION_HASH, IDENTIFICATION_ENCRYPTED, IDENTIFICATION_MASKED, UPDATED_AT)",
          ],
          ["STL_DISTRICTS", "SELECT"],
          [
            "STL_COMPANIES",
            "SELECT, INSERT, UPDATE (NAME, ADDRESS, PHONE, EMAIL, INFORMATION_STATUS)",
          ],
          [
            "STL_COMPANY_REPRESENTATIVES",
            "SELECT, INSERT, UPDATE (STATUS, VERIFIED_BY, VERIFIED_DOCUMENT_ID, VERIFICATION_REVISION)",
          ],
          [
            "STL_DELEGATION_DOCUMENTS",
            "SELECT, INSERT (ID, COMPANY_ID, REPRESENTATIVE_ID, VERSION, AUTHORITY_TYPE, UPLOADED_BY, FILE_NAME, MIME_TYPE, CONTENT, SHA256, BYTE_SIZE, VALID_FROM, VALID_UNTIL), UPDATE (SUPERSEDED_AT, REVOKED_AT)",
          ],
          ["STL_NOTIFICATIONS", "INSERT"],
          ["STL_SYSTEM_CONFIGURATIONS", "SELECT"],
        ];
        for (const [table, privileges] of grants)
          await connection.execute(
            `GRANT ${privileges} ON ${table} TO ${runtime.user}`,
          );
      }
      const scanUser = env.ORACLE_LAB_DELEGATION_SCANNER_USER;
      if (scanUser) {
        if (
          !/^STL_LAB_[A-Z][A-Z0-9_]{0,19}$/.test(scanUser) ||
          [config.user, runtime.user].includes(scanUser)
        )
          throw Error("Akaun worker surat kuasa makmal mesti berasingan.");
        for (const [table, privileges] of [
          ["STL_COMPANIES", "SELECT"],
          ["STL_COMPANY_REPRESENTATIVES", "SELECT"],
          [
            "STL_DELEGATION_DOCUMENTS",
            "SELECT, UPDATE (SCAN_STATUS, SCAN_LEASE_TOKEN, SCAN_LEASE_EXPIRES_AT, SCAN_SHA256, SCAN_ENGINE, SCAN_VALID_UNTIL)",
          ],
        ])
          await connection.execute(
            `GRANT ${privileges} ON ${table} TO ${scanUser}`,
          );
      }
      if (env.ORACLE_LAB_ENABLE_DRAFTS === "true") {
        const grants = [
          ["STL_COMPANIES", "SELECT"],
          ["STL_COMPANY_REPRESENTATIVES", "SELECT"],
          ["STL_APPLICATION_DRAFTS", "SELECT, INSERT, UPDATE"],
          ["STL_SYNTHETIC_SUBMISSIONS", "SELECT"],
          ["STL_APPLICATION_PREMISES", "SELECT, INSERT, UPDATE"],
          ["STL_PREMISE_FLOORS", "SELECT, INSERT, UPDATE, DELETE"],
          ["STL_PREMISE_UNITS", "SELECT, INSERT, UPDATE, DELETE"],
          ["STL_PREMISE_UNIT_FLOORS", "SELECT, INSERT, DELETE"],
          ["STL_APPLICATION_DOCUMENTS", "SELECT"],
          ["STL_DRAFT_DOCUMENT_SCOPES", "SELECT"],
        ];
        for (const [table, privileges] of grants)
          await connection.execute(
            `GRANT ${privileges} ON ${table} TO ${runtime.user}`,
          );
      }
      if (
        env.ORACLE_LAB_ENABLE_COMPLETION === "true" ||
        env.ORACLE_LAB_ENABLE_SUBMISSIONS === "true"
      )
        await connection.execute(
          `GRANT SELECT ON STL_SCHEMA_MIGRATIONS TO ${runtime.user}`,
        );
      if (env.ORACLE_LAB_ENABLE_COMPLETION === "true")
        // K13/K22 reopen links: append-only (013 trigger); no UPDATE or DELETE.
        await connection.execute(
          `GRANT SELECT, INSERT ON STL_SYNTH_REOPEN_LINKS TO ${runtime.user}`,
        );
      const outboxInsert =
        "ID, DRAFT_ID, DRAFT_VERSION, RECIPIENT_ID, SOURCE, DEDUPE_KEY, KIND, CONTEXT, AVAILABLE_AT, NOTIFIED_AT";
      async function grantScopedInsert(
        table: string,
        columns: string,
        grantee: string,
      ) {
        const broad = await connection.execute(
          "SELECT 1 FROM USER_TAB_PRIVS WHERE TABLE_NAME=:tableName AND GRANTEE=:grantee AND PRIVILEGE='INSERT'",
          { tableName: table, grantee },
        );
        if (broad.rows?.length)
          await connection.execute(`REVOKE INSERT ON ${table} FROM ${grantee}`);
        await connection.execute(
          `GRANT SELECT, INSERT (${columns}) ON ${table} TO ${grantee}`,
        );
      }
      if (env.ORACLE_LAB_ENABLE_SUBMISSIONS === "true") {
        const grants = [
          ["STL_SYNTHETIC_SUBMISSIONS", "SELECT, INSERT"],
          ["STL_AUDIT_LOGS", "SELECT"],
          [
            "STL_APPLICATION_DOCUMENTS",
            "SELECT, INSERT, UPDATE (SUPERSEDED_AT)",
          ],
          ["STL_DRAFT_DOCUMENT_SCOPES", "SELECT, INSERT"],
          ["STL_NOTIFICATIONS", "INSERT"],
        ];
        for (const [table, privileges] of grants)
          await connection.execute(
            `GRANT ${privileges} ON ${table} TO ${runtime.user}`,
          );
        await grantScopedInsert(
          "STL_SYNTH_FINANCIAL_ENTRIES",
          "ID, SUBMISSION_ID, INVOICE_ID, STAGE, EVENT, AMOUNT_SEN, CREATED_AT",
          runtime.user,
        );
        await grantScopedInsert(
          "STL_TRAINING_REMINDER_OUTBOX",
          outboxInsert,
          runtime.user,
        );
        // 015 K10 district transfers: offers are inserted and resolved once;
        // STL_TR_CT_HISTORY keeps resolved rows immutable (no DELETE grant).
        await connection.execute(
          `GRANT SELECT, INSERT, UPDATE (STATUS, RESOLVED_AT, DECISION_REASON)
            ON STL_SYNTH_CASE_TRANSFERS TO ${runtime.user}`,
        );
        // K11 invoice versions: append, and only the one-way void columns
        // are updatable (STL_TR_IV_GUARD enforces the rest). No DELETE.
        await grantScopedInsert(
          "STL_SYNTHETIC_INVOICE_VERSIONS",
          "INVOICE_ID, SUBMISSION_ID, STAGE, VERSION, AMOUNT_SEN, REPLACES_INVOICE_ID, ISSUED_AT, EXPIRES_AT, ISSUED_BY, SOURCE, VOIDED_AT, VOIDED_BY, VOID_REASON, ISSUING_DISTRICT",
          runtime.user,
        );
        await connection.execute(
          `GRANT UPDATE (VOIDED_AT, VOIDED_BY, VOID_REASON) ON STL_SYNTHETIC_INVOICE_VERSIONS TO ${runtime.user}`,
        );
      }
      if (env.ORACLE_LAB_ENABLE_COMPLETION === "true") {
        // 014 BKT attachments: append a version, supersede the previous one,
        // bind immutable paper versions. Content and identity stay guarded.
        const grants = [
          ["STL_BKT_ATTACHMENTS", "SELECT, INSERT, UPDATE (SUPERSEDED_AT)"],
          ["STL_BKT_PAPER_ATTACHMENTS", "SELECT, INSERT"],
        ];
        for (const [table, privileges] of grants)
          await connection.execute(
            `GRANT ${privileges} ON ${table} TO ${runtime.user}`,
          );
      }
      if (env.ORACLE_LAB_ENABLE_FINANCIAL_ADJUSTMENTS === "true") {
        if (
          env.ORACLE_LAB_ENABLE_COMPLETION !== "true" ||
          env.ORACLE_LAB_ENABLE_SUBMISSIONS !== "true"
        )
          throw Error(
            "Pelarasan kewangan memerlukan Completion Oracle makmal.",
          );
        await grantScopedInsert(
          "STL_SYNTH_FIN_ADJUSTMENTS",
          "ID, RECEIPT_ID, SUBMISSION_ID, REQUEST_ID, STEP, ACTOR_ID, KIND, EVENT, AMOUNT_SEN, REASON",
          runtime.user,
        );
        // K21 recollections: append-only (STL_TR_RC_GUARD); no UPDATE/DELETE.
        await grantScopedInsert(
          "STL_SYNTH_RECOLLECTIONS",
          "ID, RECOLLECTION_ID, SUBMISSION_ID, STAGE, RECEIPT_ID, EVENT, AMOUNT_SEN, ACTOR_ID, ACTIVE_ROLE, REASON, ISSUING_DISTRICT, EXPIRES_AT",
          runtime.user,
        );
      }
      const worker = env.ORACLE_LAB_TRAINING_WORKER_USER;
      if (worker) {
        if (
          !/^STL_LAB_[A-Z][A-Z0-9_]{0,19}$/.test(worker) ||
          [
            config.user,
            runtime.user,
            env.ORACLE_LAB_DELEGATION_SCANNER_USER,
          ].includes(worker)
        )
          throw Error("Akaun worker peringatan makmal mesti berasingan.");
        const grants = await connection.execute<{ TABLE_NAME: string; PRIVILEGE: string }>(
          `SELECT TABLE_NAME,PRIVILEGE FROM USER_TAB_PRIVS_MADE WHERE GRANTEE=:worker
           UNION SELECT TABLE_NAME,PRIVILEGE FROM USER_COL_PRIVS_MADE WHERE GRANTEE=:worker`,
          { worker },
          { outFormat: oracledb.OUT_FORMAT_OBJECT },
        );
        const preserved = new Set(["STL_TRAINING_REMINDER_OUTBOX:SELECT",
          "STL_OUTBOX_DUE_DRAFTS:SELECT", "STL_OUTBOX_SCOPE:EXECUTE"]);
        for (const { TABLE_NAME, PRIVILEGE } of grants.rows ?? [])
          if (/^STL_[A-Z0-9_]+$/.test(TABLE_NAME) && /^(SELECT|READ|INSERT|UPDATE|DELETE|ALTER|INDEX|REFERENCES|EXECUTE)$/.test(PRIVILEGE)
              && !preserved.has(TABLE_NAME + ":" + PRIVILEGE))
            await connection.execute(`REVOKE ${PRIVILEGE} ON ${TABLE_NAME} FROM ${worker}`);
        await connection.execute(`GRANT SELECT ON STL_OUTBOX_DUE_DRAFTS TO ${worker}`);
        await connection.execute(`GRANT EXECUTE ON STL_OUTBOX_SCOPE TO ${worker}`);
        await connection.execute(`GRANT SELECT ON STL_TRAINING_REMINDER_OUTBOX TO ${worker}`);
        await connection.execute(`GRANT UPDATE (STATUS, ATTEMPTS, LEASE_UNTIL, LAST_ERROR, SENT_AT, AVAILABLE_AT)
          ON STL_TRAINING_REMINDER_OUTBOX TO ${worker}`);
      }
      if (env.ORACLE_LAB_ENABLE_DOCUMENT_SCAN === "true")
        await connection.execute(
          `GRANT SELECT, UPDATE (SCAN_STATUS, SCAN_LEASE_TOKEN, SCAN_LEASE_EXPIRES_AT)
            ON STL_APPLICATION_DOCUMENTS TO ${runtime.user}`,
        );
      if (env.ORACLE_LAB_ENABLE_MANAGEMENT === "true") {
        const grants = [
          ["STL_NOTIFICATIONS", "SELECT, UPDATE (READ_AT)"],
          [
            "STL_SYSTEM_CONFIGURATIONS",
            "SELECT, INSERT, UPDATE (VALUE, UPDATED_AT)",
          ],
          ["STL_CONFIGURATION_VERSIONS", "SELECT, INSERT"],
          ["STL_AUDIT_LOGS", "SELECT"],
          ["STL_AREAS", "SELECT"],
          ["STL_AREA_ASSIGNMENTS", "SELECT"],
          ["STL_EMAIL_DELIVERY_LOGS", "SELECT"],
        ];
        for (const [table, privileges] of grants)
          await connection.execute(
            `GRANT ${privileges} ON ${table} TO ${runtime.user}`,
          );
      }
    });
    if (grantsOnly) return;
    await pool.transaction(async (connection) => {
      await connection.execute("LOCK TABLE STL_ROLES IN EXCLUSIVE MODE");
      for (const [id, label] of Object.entries(roles)) {
        await connection.execute(
          `MERGE INTO STL_ROLES R USING (SELECT :id AS ID,:label AS LABEL FROM DUAL) S ON (S.ID=R.ID)
          WHEN MATCHED THEN UPDATE SET R.LABEL=S.LABEL
          WHEN NOT MATCHED THEN INSERT (ID,LABEL) VALUES (S.ID,S.LABEL)`,
          { id, label },
        );
        const actions = permissions[id as keyof typeof roles];
        const binds = Object.fromEntries(
          actions.map((action, i) => [`action${i}`, action]),
        );
        await connection.execute(
          `DELETE FROM STL_PERMISSIONS WHERE ROLE_ID=:role${
            actions.length
              ? ` AND ACTION NOT IN (${Object.keys(binds)
                  .map((key) => `:${key}`)
                  .join(",")})`
              : ""
          }`,
          { role: id, ...binds },
        );
        for (const action of actions)
          await connection.execute(
            `MERGE INTO STL_PERMISSIONS P USING (SELECT :role AS ROLE_ID,:action AS ACTION FROM DUAL) S
            ON (S.ROLE_ID=P.ROLE_ID AND S.ACTION=P.ACTION)
            WHEN NOT MATCHED THEN INSERT (ID,ROLE_ID,ACTION) VALUES (:id,S.ROLE_ID,S.ACTION)`,
            { id: newOracleId(), role: id, action },
          );
      }
      for (const [table, values] of [
        ["STL_DISTRICTS", districts],
        ["STL_DEPARTMENTS", departments],
      ] as const)
        for (const [id, name] of Object.entries(values))
          await connection.execute(
            `MERGE INTO ${table} R USING (SELECT :id AS ID,:name AS NAME FROM DUAL) S ON (S.ID=R.ID)
             WHEN MATCHED THEN UPDATE SET R.NAME=S.NAME
             WHEN NOT MATCHED THEN INSERT (ID,NAME) VALUES (S.ID,S.NAME)`,
            { id, name },
          );
      for (const category of templateCategories)
        await connection.execute(
          `INSERT INTO STL_TEMPLATE_DEFINITIONS (ID,NAME,CATEGORY)
            SELECT :id,:category,:category FROM DUAL WHERE NOT EXISTS (
              SELECT 1 FROM STL_TEMPLATE_DEFINITIONS WHERE CATEGORY=:category
            )`,
          { id: newOracleId(), category },
        );
      await connection.execute(
        `MERGE INTO STL_USERS U USING (SELECT :id AS ID FROM DUAL) S ON (S.ID=U.ID)
        WHEN NOT MATCHED THEN INSERT (ID,NAME,EMAIL,PHONE,KIND,EMAIL_VERIFIED,UPDATED_AT)
        VALUES (S.ID,:name,:email,:phone,'OFFICER',1,SYSTIMESTAMP)`,
        {
          id: labActorId,
          name: "Pegawai Oracle Sintetik",
          email: "stl-oracle-lab@example.test",
          phone: "0100000000",
        },
      );
      await connection.execute(
        `MERGE INTO STL_USER_ROLE_ASSIGNMENTS A USING (SELECT :id AS ID FROM DUAL) S ON (S.ID=A.ID)
        WHEN NOT MATCHED THEN INSERT (ID,USER_ID,ROLE_ID,DISTRICT_ID,REFERENCE) VALUES (S.ID,:actor,'PIC_KAWASAN','SPU',:reference)`,
        {
          id: "00000000-0000-4000-8000-000000000063",
          actor: labActorId,
          reference: "STL ORACLE LAB",
        },
      );
      await connection.execute(
        `MERGE INTO STL_SESSIONS S USING (SELECT :id AS ID FROM DUAL) X ON (X.ID=S.ID)
        WHEN NOT MATCHED THEN INSERT (ID,USER_ID,ACTIVE_ROLE,MFA_VERIFIED,CSRF_HASH,EXPIRES_AT)
        VALUES (X.ID,:actor,'PIC_KAWASAN',1,:csrf,SYSTIMESTAMP + INTERVAL '1' DAY)`,
        {
          id: labSessionHash,
          actor: labActorId,
          csrf: createHash("sha256").update("STL_LAB_CSRF_62").digest("hex"),
        },
      );
    });
  } finally {
    await pool.close();
  }
}
