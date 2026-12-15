import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parse } from "dotenv";
import { expect, it } from "vitest";
import { oracleConfig } from "../apps/api/src/oracle/config";
import { createOraclePool } from "../apps/api/src/oracle/pool";
import { queryRows } from "../apps/api/src/oracle/query";

const ownerFile = process.env.ORACLE_LAB_REOPEN_OWNER_ENV;

it.skipIf(!ownerFile)(
  "keeps one immutable successor per original submission and rolls back the link",
  async () => {
    const pool = await createOraclePool(
      oracleConfig(parse(await readFile(ownerFile!)), "install"),
    );
    const rollback = Error("Intentional reopen fixture rollback");
    let originalId: string | undefined;
    try {
      await expect(
        pool.transaction(async (connection) => {
          const [original, other] = await queryRows<{
            ID: string;
            DRAFT_ID: string;
          }>(
            connection,
            `SELECT ID,DRAFT_ID FROM STL_SYNTHETIC_SUBMISSIONS S
              WHERE NOT EXISTS (SELECT 1 FROM STL_SYNTH_REOPEN_LINKS L WHERE L.SUBMISSION_ID=S.ID)
              ORDER BY DRAFT_ID,ID FETCH FIRST 2 ROWS ONLY`,
            {},
          );
          expect(
            original && other,
            "Two seeded unlinked submissions",
          ).toBeTruthy();
          originalId = original.ID;
          const add = (submissionId: string, draftId: string) =>
            connection.execute(
              "INSERT INTO STL_SYNTH_REOPEN_LINKS (SUBMISSION_ID,SUCCESSOR_DRAFT_ID) VALUES (:submissionId,:draftId)",
              { submissionId, draftId },
            );
          await expect(add(original.ID, randomUUID())).rejects.toThrow(
            "ORA-02291",
          );
          await expect(add(randomUUID(), other.DRAFT_ID)).rejects.toThrow(
            "ORA-02291",
          );
          await add(original.ID, other.DRAFT_ID);
          await expect(add(original.ID, original.DRAFT_ID)).rejects.toThrow(
            "ORA-00001",
          );
          await expect(add(other.ID, other.DRAFT_ID)).rejects.toThrow(
            "ORA-00001",
          );
          for (const statement of [
            "UPDATE STL_SYNTH_REOPEN_LINKS SET APPROVED_AT=SYSTIMESTAMP WHERE SUBMISSION_ID=:id",
            "DELETE FROM STL_SYNTH_REOPEN_LINKS WHERE SUBMISSION_ID=:id",
          ]) {
            await expect(
              connection.execute(statement, { id: original.ID }),
            ).rejects.toThrow("ORA-20010");
          }
          throw rollback;
        }),
      ).rejects.toBe(rollback);
      expect(originalId).toBeDefined();
      await pool.use(async (connection) => {
        const [row] = await queryRows<{ N: number }>(
          connection,
          "SELECT COUNT(*) AS N FROM STL_SYNTH_REOPEN_LINKS WHERE SUBMISSION_ID=:id",
          { id: originalId! },
        );
        expect(row.N).toBe(0);
      });
    } finally {
      await pool.close();
    }
  },
);
