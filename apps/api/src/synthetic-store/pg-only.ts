import type { Prisma } from "@prisma/client";
import { fail } from "../auth.js";
import type { OraclePool } from "../oracle/pool.js";
import { postgresCore } from "./postgres.js";
import type { SyntheticCoreTx } from "./types.js";

/** Fail closed on providers where a code path has not been ported yet. */
export function requirePg(tx: SyntheticCoreTx, feature: string) {
  if (!tx.pg) fail(501, `Fungsi latihan belum tersedia pada pangkalan data ini: ${feature}.`);
  return tx.pg;
}

/** The open Oracle connection, or fail closed. */
export function requireOracle(tx: SyntheticCoreTx) {
  if (!tx.oracle) fail(500, "Sambungan Oracle tiada dalam transaksi.");
  return tx.oracle;
}

/**
 * The Oracle connection and owner-qualified pool of an Oracle core transaction,
 * or fail closed. Feature groups derive their table names from this only.
 */
export function oracleScope(tx: SyntheticCoreTx, feature: string) {
  if (tx.provider !== "oracle" || !tx.oracle || !tx.oracleOwner)
    fail(501, `Fungsi latihan belum tersedia pada pangkalan data ini: ${feature}.`);
  return { connection: tx.oracle, pool: { owner: tx.oracleOwner } as OraclePool };
}

/** Memoize per-transaction feature operations (one object per open transaction). */
export function perTransaction<T>(build: (tx: SyntheticCoreTx) => T) {
  const cache = new WeakMap<SyntheticCoreTx, T>();
  return (tx: SyntheticCoreTx): T => {
    let value = cache.get(tx);
    if (value === undefined) {
      value = build(tx);
      cache.set(tx, value);
    }
    return value;
  };
}

/**
 * Transitional bridge: exported module functions accept either a core
 * transaction or a raw Prisma transaction from a caller not yet ported.
 */
export function asCore(tx: SyntheticCoreTx | Prisma.TransactionClient): SyntheticCoreTx {
  return "provider" in tx && (tx.provider === "postgres" || tx.provider === "oracle")
    ? (tx as SyntheticCoreTx)
    : postgresCore(tx as Prisma.TransactionClient);
}

/** Choose the provider implementation of one data operation. */
export function byProvider<T>(
  tx: SyntheticCoreTx,
  impl: { postgres: (pg: Prisma.TransactionClient) => T; oracle: (connection: NonNullable<SyntheticCoreTx["oracle"]>) => T },
): T {
  return tx.provider === "oracle" ? impl.oracle(requireOracle(tx)) : impl.postgres(requirePg(tx, "postgres"));
}
