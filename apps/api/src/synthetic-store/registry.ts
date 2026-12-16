import { oracleLabSyntheticPortal, syntheticPortalDatabase } from "../synthetic-portal-gate.js";
import { postgresAuth, type AuthRepository } from "../auth-repository.js";
import { postgresCoreStore } from "./postgres.js";
import type { SyntheticCoreTx, SyntheticStore } from "./types.js";

// The process serves exactly one provider. PostgreSQL is the default; the Oracle
// lab app installs its store and its session/auth repository (oracle/auth.ts)
// before registering the synthetic portal routes.
let current: SyntheticStore = postgresCoreStore;
let auth: AuthRepository = postgresAuth;
export function syntheticStore() {
  return current;
}
export function useSyntheticStore(store: SyntheticStore, repository?: AuthRepository) {
  current = store;
  auth = repository ?? (store.provider === "postgres" ? postgresAuth : auth);
  if (store.provider === "oracle" && auth === postgresAuth)
    throw Error("Stor Oracle memerlukan repositori sesi Oracle.");
}
/** Session/auth repository of the serving provider, for authorize()/session()/applicant(). */
export function syntheticAuth() {
  return auth;
}

/**
 * Route-level transaction on the serving provider. `isolationLevel` keeps the
 * Prisma spelling the route handlers used with db.$transaction.
 */
export function syntheticTransaction<T>(
  operation: (tx: SyntheticCoreTx) => Promise<T>,
  options?: { reportActor?: string; isolationLevel?: "ReadCommitted" | "RepeatableRead" },
) {
  return current.transaction(
    operation,
    options?.isolationLevel ? { isolation: options.isolationLevel, reportActor: options.reportActor } : undefined,
  );
}

/** Whether the training portal is open for the provider serving this process. */
export function syntheticPortalOpen(env = process.env) {
  return current.provider === "oracle"
    ? oracleLabSyntheticPortal(env)
    : Boolean(syntheticPortalDatabase(env));
}
