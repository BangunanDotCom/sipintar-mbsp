import { fail } from "../auth.js";
import type { SyntheticCoreTx } from "./types.js";

/** Fail closed on providers where a code path has not been ported yet. */
export function requirePg(tx: SyntheticCoreTx, feature: string) {
  if (!tx.pg) fail(501, `Fungsi latihan belum tersedia pada pangkalan data ini: ${feature}.`);
  return tx.pg;
}
