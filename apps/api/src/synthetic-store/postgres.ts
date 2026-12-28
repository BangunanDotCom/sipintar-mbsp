import type { Prisma } from "@prisma/client";
import { db } from "../core.js";
import { lockSyntheticPortalSession } from "../synthetic-portal-session.js";
import { assertStaffAuthority } from "../staff-mutation-authority.js";
import type { AuditRow, SyntheticCoreTx, SyntheticStore } from "./types.js";

/** Core operations on an open Prisma transaction. Same SQL the PG modules used before. */
export function postgresCore(tx: Prisma.TransactionClient): SyntheticCoreTx {
  return {
    provider: "postgres",
    pg: tx,
    async now() {
      const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
      return now;
    },
    lockPortalSession: (operator, role, district) =>
      lockSyntheticPortalSession(tx, operator, role, district),
    assertStaffAuthority: (operator, permission, scope) =>
      assertStaffAuthority(tx, operator, permission, scope),
    audit: {
      async append(entry) {
        const data = {
          ...(entry.id ? { id: entry.id } : {}),
          actorId: entry.actorId ?? null,
          activeRole: entry.activeRole ?? null,
          action: entry.action,
          target: entry.target ?? null,
          outcome: entry.outcome ?? "SUCCESS",
          metadata: (entry.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
        };
        if (entry.id) await tx.auditLog.createMany({ data, skipDuplicates: true });
        else await tx.auditLog.create({ data });
      },
      async list(target, actions, limit) {
        return (await tx.auditLog.findMany({
          where: { target, action: { in: [...actions] }, outcome: "SUCCESS" },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: limit,
        })) as AuditRow[];
      },
    },
    submissions: {
      async lock(id, district) {
        const rows = district
          ? await tx.$queryRaw<{ id: string }[]>`SELECT id FROM synthetic_submissions
              WHERE id = ${id} AND snapshot->>'districtId' = ${district} FOR UPDATE`
          : await tx.$queryRaw<{ id: string }[]>`SELECT id FROM synthetic_submissions
              WHERE id = ${id} FOR UPDATE`;
        return rows.length > 0;
      },
    },
  };
}

export const postgresCoreStore: SyntheticStore = {
  provider: "postgres",
  transaction(operation, options) {
    return db.$transaction(
      (tx) => operation(postgresCore(tx)),
      options?.isolation
        ? { isolationLevel: options.isolation }
        : options?.readOnly
          ? { isolationLevel: "RepeatableRead" }
          : undefined,
    );
  },
};
