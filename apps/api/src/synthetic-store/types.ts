// Provider-neutral data access for the synthetic (training) business modules.
// Business rules (K05–K22) live once in the module code; each provider supplies
// the same transaction-scoped operations with its own locking and SQL. Every
// mutation path must keep: database-time authority checks, MFA, district scope,
// current appointment/session, segregation of duties, atomic rollback,
// append-only history and least-privilege access (see docs/team4 K15).
import type { Prisma } from "@prisma/client";
import type { Connection } from "oracledb";
import type { CompletionRole } from "../../../../packages/shared/src/synthetic-completion-contract.js";
import type { ObservedPortalSession } from "../synthetic-portal-session.js";
import type { StaffOperator } from "../staff-mutation-authority.js";

export type StaffScope =
  | { district: string; allowGlobal: boolean }
  | { globalOnly: true };

export type AuditWrite = {
  id?: string;
  actorId?: string | null;
  activeRole?: string | null;
  action: string;
  target?: string | null;
  outcome?: string;
  metadata?: unknown;
};

export type AuditRow = {
  id: string;
  actorId: string | null;
  activeRole: string | null;
  action: string;
  target: string | null;
  outcome: string;
  metadata: unknown;
  createdAt: Date;
};

export interface SyntheticCoreTx {
  readonly provider: "postgres" | "oracle";
  /**
   * Transitional: the raw Prisma transaction on PostgreSQL, undefined on Oracle.
   * Only code that has not yet been ported may use it, via requirePg(); every
   * such call is an Oracle parity gap and fails closed (501) on Oracle.
   */
  readonly pg?: Prisma.TransactionClient;
  /** The open Oracle connection (one transaction); undefined on PostgreSQL. */
  readonly oracle?: Connection;
  /**
   * The Oracle schema owner the runtime account reads through grants (from the
   * pool configuration); undefined on PostgreSQL. Every feature group builds its
   * owner-qualified STL_* table names from this, never from session state.
   */
  readonly oracleOwner?: string;
  /** Database clock (PG clock_timestamp(), Oracle SYSTIMESTAMP). Never process time. */
  now(): Promise<Date>;
  /** Lock and verify a staff or applicant portal session for `role` (and district). */
  lockPortalSession(
    operator: ObservedPortalSession,
    role: CompletionRole,
    district?: string,
  ): Promise<void>;
  /** K15 combined staff gate: session, MFA, active appointment, permission, scope, DB time. */
  assertStaffAuthority(
    operator: StaffOperator,
    permission: string,
    scope?: StaffScope,
  ): Promise<void>;
  audit: {
    append(entry: AuditWrite): Promise<void>;
    /** SUCCESS rows for a target and action set, oldest first (bounded). */
    list(target: string, actions: readonly string[], limit: number): Promise<AuditRow[]>;
  };
  submissions: {
    /** Row lock on the synthetic submission, optionally district-scoped. Returns false if absent. */
    lock(id: string, district?: string): Promise<boolean>;
  };
}

/**
 * readOnly: a consistent read-only snapshot (PostgreSQL REPEATABLE READ,
 * Oracle READ ONLY). isolation "RepeatableRead": PostgreSQL REPEATABLE READ;
 * Oracle SERIALIZABLE for a transaction snapshot with session locks.
 */
export type SyntheticTransactionOptions = {
  readOnly?: boolean;
  isolation?: "ReadCommitted" | "RepeatableRead";
  /** Scheduling hint only. Authorization always runs under database locks. */
  reportActor?: string;
};

/** Provider stores grow by composition: feature groups add their own sub-interfaces. */
export interface SyntheticStore<Tx extends SyntheticCoreTx = SyntheticCoreTx> {
  readonly provider: "postgres" | "oracle";
  transaction<T>(
    operation: (tx: Tx) => Promise<T>,
    options?: SyntheticTransactionOptions,
  ): Promise<T>;
}
