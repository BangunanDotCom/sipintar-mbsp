import type { Prisma } from "@prisma/client";
import type { Connection } from "oracledb";
import { describe, expect, it, vi } from "vitest";
import { withStaffAuthority } from "../apps/api/src/staff-mutation-authority";
import { oracleStaffAuthority } from "../apps/api/src/oracle/staff-mutation-authority";
import type { OraclePool } from "../apps/api/src/oracle/pool";

const operator = {
  id: "synthetic-session",
  userId: "synthetic-officer",
  activeRole: "PPSK",
  csrfHash: "synthetic-hash",
};

for (const provider of ["PostgreSQL", "Oracle"] as const) {
  describe(`${provider} final staff authority contract (mocked database)`, () => {
    for (const allowed of [[false], [true, false], [true, true]]) {
      it(`checks authority in order: ${allowed.join(", ")}`, async () => {
        const events: string[] = [];
        let reads = 0;
        const check = () => {
          events.push("authority");
          return allowed[reads++] ?? false;
        };
        const mutate = vi.fn(async () => {
          events.push("mutation");
          return { queued: true };
        });
        const tx = {
          $queryRaw: async (sql: TemplateStringsArray) =>
            sql.join("").includes("WITH now AS MATERIALIZED")
              ? [{ allowed: check() }]
              : [],
        } as unknown as Prisma.TransactionClient;
        const connection = {
          execute: async (sql: string) => ({
            rows: sql.includes("WITH clock AS")
              ? check() ? [{ allowed: 1 }] : []
              : [],
          }),
        } as unknown as Connection;
        const run = () =>
          provider === "PostgreSQL"
            ? withStaffAuthority(tx, operator, "areas.read", mutate, {
                district: "SPT",
              })
            : oracleStaffAuthority({ owner: "STL_LAB_TEST" } as OraclePool)(
                connection,
                operator,
                "areas.read",
                mutate,
                { district: "SPT" },
              );
        if (allowed.every(Boolean)) {
          await expect(run()).resolves.toEqual({ queued: true });
        } else {
          await expect(run()).rejects.toMatchObject({ statusCode: 403 });
        }
        expect(events).toEqual(
          allowed[0] ? ["authority", "mutation", "authority"] : ["authority"],
        );
        expect(mutate).toHaveBeenCalledTimes(allowed[0] ? 1 : 0);
      });
    }
  });
}
