import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parse } from "dotenv";
import type { Connection } from "oracledb";
import { expect, it } from "vitest";
import { oracleConfig } from "../apps/api/src/oracle/config";
import { createOraclePool } from "../apps/api/src/oracle/pool";
import { queryRows } from "../apps/api/src/oracle/query";

const ownerFile = process.env.ORACLE_LAB_ADJUSTMENT_OWNER_ENV;

it.skipIf(!ownerFile)(
  "binds adjustment events to the original case receipt and rolls back the whole journal",
  async () => {
    const pool = await createOraclePool(
      oracleConfig(parse(await readFile(ownerFile!)), "install"),
    );
    const requestId = randomUUID();
    const receiptId = randomUUID();
    const invoiceId = randomUUID();
    const firstActor = randomUUID();
    const secondActor = randomUUID();
    const thirdActor = randomUUID();
    const rollback = Error("Intentional adjustment fixture rollback");
    try {
      await expect(
        pool.transaction(async (connection) => {
          const [caseA, caseB] = await queryRows<{ ID: string }>(
            connection,
            `SELECT S.ID FROM STL_SYNTHETIC_SUBMISSIONS S
             WHERE NOT EXISTS (
               SELECT 1 FROM STL_SYNTH_FINANCIAL_ENTRIES F
               WHERE F.SUBMISSION_ID = S.ID
             ) ORDER BY S.ID FETCH FIRST 2 ROWS ONLY`,
            {},
          );
          expect(
            caseA && caseB,
            "Two seeded cases without ledger entries",
          ).toBeTruthy();

          for (const [id, event] of [
            [invoiceId, "INVOICE"],
            [receiptId, "RECEIPT"],
          ]) {
            await connection.execute(
              `INSERT INTO STL_SYNTH_FINANCIAL_ENTRIES
               (ID,SUBMISSION_ID,INVOICE_ID,STAGE,EVENT,AMOUNT_SEN)
               VALUES (:id,:caseId,:invoiceId,1,:event,3000)`,
              { id, caseId: caseA.ID, invoiceId, event },
            );
          }
          const append = (
            step: number,
            event: string,
            actorId: string,
            caseId = caseA.ID,
            evidenceId = receiptId,
          ) =>
            connection.execute(
              `INSERT INTO STL_SYNTH_FIN_ADJUSTMENTS
               (ID,RECEIPT_ID,SUBMISSION_ID,REQUEST_ID,STEP,ACTOR_ID,KIND,EVENT,AMOUNT_SEN,REASON)
               VALUES (:id,:evidenceId,:caseId,:requestId,:step,:actorId,'REFUND',:event,1000,'Synthetic refund fixture')`,
              {
                id: randomUUID(),
                evidenceId,
                caseId,
                requestId,
                step,
                actorId,
                event,
              },
            );

          await expect(
            append(1, "REQUESTED", firstActor, caseB.ID),
          ).rejects.toThrow("ORA-02291");
          await expect(
            append(1, "REQUESTED", firstActor, caseA.ID, invoiceId),
          ).rejects.toThrow("ORA-02291");
          await expect(append(1, "REVERSAL", firstActor)).rejects.toThrow(
            "ORA-02290",
          );
          await append(1, "REQUESTED", firstActor);
          await expect(append(1, "REQUESTED", thirdActor)).rejects.toThrow(
            "ORA-00001",
          );
          await expect(append(2, "REVIEWED", firstActor)).rejects.toThrow(
            "ORA-00001",
          );
          await append(2, "REVIEWED", secondActor);
          await append(3, "REVERSAL", thirdActor);

          for (const sql of [
            "UPDATE STL_SYNTH_FIN_ADJUSTMENTS SET REASON='Changed fixture' WHERE REQUEST_ID=:requestId",
            "DELETE FROM STL_SYNTH_FIN_ADJUSTMENTS WHERE REQUEST_ID=:requestId",
          ]) {
            await expect(
              connection.execute(sql, { requestId }),
            ).rejects.toThrow("ORA-20009");
          }
          expect(await adjustmentCount(connection, requestId)).toBe(3);
          throw rollback;
        }),
      ).rejects.toBe(rollback);

      await pool.use(async (connection) => {
        expect(await adjustmentCount(connection, requestId)).toBe(0);
        const [receipt] = await queryRows<{ N: number }>(
          connection,
          "SELECT COUNT(*) AS N FROM STL_SYNTH_FINANCIAL_ENTRIES WHERE ID=:receiptId",
          { receiptId },
        );
        expect(receipt.N).toBe(0);
      });
    } finally {
      await pool.close();
    }
  },
);

async function adjustmentCount(connection: Connection, requestId: string) {
  const [row] = await queryRows<{ N: number }>(
    connection,
    "SELECT COUNT(*) AS N FROM STL_SYNTH_FIN_ADJUSTMENTS WHERE REQUEST_ID=:requestId",
    { requestId },
  );
  return row.N;
}
