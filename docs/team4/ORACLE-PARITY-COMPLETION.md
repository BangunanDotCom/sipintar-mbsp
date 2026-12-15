# STAYLink MBSP — Oracle Parity Completion (Team 4)

Status at RC `087fb10` (branch `team4/unified-release-candidate`, PR #91). Synthetic data only.
Independent verification remains mandatory. **Personal Demo: DEFERRED. Complete Release: NO-GO. Go Live: NO-GO.**

## 1. What changed

The K05–K22 business modules (`apps/api/src/synthetic-*.ts`, `training-*.ts`) now run **once**, on either
provider, through a provider-neutral, transaction-scoped store (`apps/api/src/synthetic-store/`):

| File | Content |
|---|---|
| `types.ts`, `postgres.ts`, `oracle.ts` | Core tx: database clock, K15 staff authority (MFA, current appointment, session/CSRF, active role, district scope, database time), portal-session lock, append-only audit, case lock |
| `finance.ts` | Journal entries, invoice versions (issue/void/reissue), adjustments, waivers, recollections, finance-officer authority |
| `completion.ts` | Decision journal (correction, re-endorsement, SKB/Tangguh), closure gate, Records register, ordinary/exceptional reopen links, notifications |
| `review.ts` | Review queue and SLA (algorithm unchanged), K10 pre-registration and registered transfers, BKT attachments |
| `portal.ts` | Drafts, submissions, evidence, outbox enqueue, notifications, dashboard/report analytics |
| `delegation.ts` | Company authority and delegation proof checks on Oracle |
| `registry.ts` | One provider per process; Oracle lab app installs `oracleSyntheticStore(pool)` + Oracle session repository |

PostgreSQL SQL was lifted unchanged; each operation has an equivalent Oracle implementation on the `STL_*` schema.
`buildOracleLabApp` now serves the **same** `syntheticPortalRoutes` as the PostgreSQL app. The pre-K05 lab modules
(`apps/api/src/oracle-lab/*`, `oracle/synthetic-portal.ts`, `oracle/synthetic-review.ts`, `oracle/synthetic-analytics.ts`)
remain in history but are no longer registered.

### Oracle migrations (additive; 000–014 checksums unchanged)
- `015-case-transfers.sql`: `STL_SYNTH_CASE_TRANSFERS` (phase, version, one-pending unique index); trigger
  `STL_TR_CT_HISTORY` allows a PENDING offer to be resolved once, rejects other updates and all deletes (ORA-20028).
- `016-case-transfer-notices.sql`: outbox KIND constraint replaced by a superset adding `STAFF_CASE_TRANSFER`;
  `STL_OUTBOX_SCOPE` package body extended so the definer-rights worker delivers K10 notices.
- Migration 014 review: compiles and is VALID on Oracle 23.26.4; runtime grants for 014/015/016 tables added in
  `scripts/oracle/lab.ts` (no DELETE on any history table; column-scoped UPDATE only for one-way void/supersede/resolve
  columns); restore ordering in `scripts/oracle/snapshot.ts`; inventory in `tests/oracle-contract.test.ts`.

## 2. Security controls on every new Oracle mutation
Database-time authority (`SYSTIMESTAMP`), MFA-verified session, CSRF hash, active role, current appointment,
district scope (K15 `globalOnly`/`allowGlobal`), checked before and after the write; segregation of duties
(requester ≠ reviewer ≠ approver; finance ≠ records); atomic rollback (one Oracle transaction per request);
append-only history enforced twice (no runtime UPDATE/DELETE privilege → ORA-41900; guard triggers → ORA-200xx);
least privilege (runtime user has CREATE SESSION + object grants only). FA-02, P0 A, P0 B, A-N03 and DEP-01
remediations unchanged; FA-02 and P0 suites re-executed on both providers (§4).

**Documented deviation:** where PostgreSQL uses REPEATABLE READ for multi-statement reads, Oracle runs READ COMMITTED
with the same `FOR UPDATE` row locks (SERIALIZABLE raised ORA-08177 on audit inserts; READ ONLY forbids the session
row lock). Report totals on Oracle are statement-consistent, not transaction-snapshot consistent. Flagged for review.

### Remaining provider-specific paths (by design)
PostgreSQL reminder delivery worker and scheduled enqueue (Oracle has its own definer-rights worker package
`STL_OUTBOX_SCOPE` and `oracle/training-reminders.ts`); `legacyFirstPayment` outbox-claim path (PG worker scope);
`requireUnclosedTrainingDraft` (PG draft routes; Oracle uses `requireOracleUnclosedDraft`).

## 3. Oracle Free lab (K23 / §4) — no cost
| Item | Value |
|---|---|
| Registry domains (exact) | `container-registry.oracle.com`, `objectstorage.us-phoenix-1.oraclecloud.com` (Oracle's layer blob storage) |
| Image | `container-registry.oracle.com/database/free:latest-lite`, digest `sha256:0d714311690f0481b49819ff6f35f756441ca165ad3d757c90a8e351fbf567da`, 886 MB compressed / 2.71 GB on disk |
| Server | Oracle AI Database 26ai Free 23.26.4.0.0, PDB `FREEPDB1` |
| Resources | host 4 vCPU / 15 GiB; container ≈2.5 GiB RSS under test |
| Network | only the two hosts above added (approved); listener bound to `127.0.0.1:15219`; registry CA scoped to `/etc/docker/certs.d/<registry>/` (no system-wide CA change) |
| Notes | `lite` image has no USERS tablespace → `STL_DATA` created; Docker daemon started manually in the sandbox |
| Schemas | `STL_LAB_OWNER` (+ RUNTIME, SCANNER, TRAIN_WORKER), `STL_LAB_FP_SKBT` (+ API, WORKER), `STL_LAB_P0_O1` (+ API, SCAN) |

## 4. Verification (executed; Oracle results are from Oracle Free, PostgreSQL from local PG 16)
| Suite | Provider | Result |
|---|---|---|
| typecheck, lint (`eslint apps packages scripts tests`) | — | clean |
| Unit (`vitest --exclude tests/api.test.ts`, no DB env) | — | 426 passed, 149 skipped, 0 failed |
| `npm audit` / `--omit=dev` | — | 0 vulnerabilities |
| API (`tests/api.test.ts`) | PG | 106 passed, 1 skipped |
| Completion journey (`synthetic-completion-api`) | PG | 1 passed |
| Browser, parity proxy (all specs) | PG | 27 passed, 15 skipped, 0 failed |
| HTTPS personal completion (browser) | PG | 2 passed, 8 skipped |
| Store contracts core/finance/completion/review/portal + `oracle-contract` + `oracle-integration` + `oracle-archive-retry` + **`oracle-rc-journey`** | PG + Oracle | 93 passed, 0 skipped (9 files) |
| `oracle-rc-journey` (HTTP, app.inject): submit → review → SPU→SPT→SPU transfer with notices and worker delivery → register → invoice + signed training callback → decision/signing → stage 2 → full refunds → waiver (SoD, senior finance) → recollection → closure → ordinary and exceptional reopen (separate reviewer, Director) | Oracle | passed (≈40 assertions, 15 negative 403/409 checks) |
| `oracle-skb-mailpit` (SKB schema; SMTP stand-in) | Oracle | 7 passed, 1 skipped (scanner env) |
| `delegation-provider-parity` (P0 A/B) + `staff-mutation-authority` (FA-02) | PG + Oracle (`STL_LAB_P0_O1`) | 36 passed + acting-assignment case 6/6 with staffing enabled |
| `draft-provider-parity` | PG + Oracle | 10 passed, 2 skipped (provider-specific) |
| `staffing-outbox-parity` | Oracle | 1 passed (PG half needs owner/outbox role pair; see below) |
| `oracle-financial-adjustment-journal`, `oracle-record-reopen-links` | Oracle | 1 + 1 passed (two synthetic cases seeded via owner) |
| `delegation-postgres-privileges` (least privilege) | PG restricted roles | 1 passed |
| `training-outbox-postgres-privileges` | PG restricted roles | **1 failed — see finding F-P1** |
| `completion-provider-parity` (old-lab long parity) | Oracle | **not executed — fixture predates six-appointment gate (F-P2)** |

### Skipped unit tests (82 at RC `0a2f85d`)
All 82 are explicit environment gates; none is disabled or quarantined. By file: delegation-provider-parity 32,
draft-provider-parity 12, oracle-integration 11, oracle-skb-mailpit 8, staff-mutation-authority 6,
completion-provider-parity 3, completion-journal-parity 2, staffing-outbox-parity 2, synthetic-completion-api 1,
oracle-financial-adjustment-journal 1, oracle-record-reopen-links 1, delegation-postgres-privileges 1,
training-outbox-postgres-privileges 1, training-outbox-role 1. Executed this directive with their environments:
everything except completion-provider-parity (F-P2), completion-journal-parity (long opt-in, not run) and
training-outbox-role (executed in earlier evidence). The 67 new skips at `087fb10` are the new contract/journey
tests, which run only with the Oracle lab environment (executed above).

### Flaky browser test — root cause and fix (`176b6d0`)
`portal.spec.ts` "keyboard pin, previous autosave, resume and premises login return" performs two UI logins.
The parity harness derived one synthetic client address per test title, so repeats/retries shared it and the
unchanged production login limit (10 / 15 min) answered "Rate limit exceeded" (page snapshot). Reproduced 3/8
failures with `--repeat-each 8`; after deriving the address per attempt (title path + repeat + retry): 8/8 passed;
full suite 27/15/0. On the plain harness all tests share one address, which explains the earlier one-off failure.
Because addresses are a hash into 192 buckets, some tests can still share an address (six pairs did under the previous title-only hash); a shared pair can only fail if its combined logins exceed 10 within 15 minutes.
**The rate limiter was not changed.**

### Performance (synthetic, measured — not an acceptance)
`scripts/perf/synthetic-mixed-workload.ts`: 60% read transactions, 30% K15-checked mutations (authority + case
lock + audit append, rolled back), 10% contended lock on one seeded case; 1,000 operations per level.
| Provider | c=1 ops/s (p95 ms) | c=4 | c=8 | c=16 |
|---|---|---|---|---|
| PostgreSQL 16 | 256.5 (6.28) | 605.1 (10.09) | 698.0 (18.91) | 673.2 (33.39), 0 errors |
| Oracle Free 23.26.4 | 301.3 (7.90) | 971.7 (5.76) | 1036 (5.49) | 985/1000 rejected: NJS-076 queue full (runtime pool poolMax 3, queueMax 12 by design) |
Evidence: `docs/team4/evidence/perf-synthetic-mixed-workload.json`. Single sandbox, store-level, no HTTP layer.

## 5. Findings for independent review
- **F-P1 (pre-existing since K16 integration):** `scripts/postgresql/grant-training-outbox.sql` grants the PG outbox
  worker `UPDATE ("notifiedAt")`, which the RC PG worker uses (`training-reminders.ts:285`), while the imported
  `training-outbox-postgres-privileges` test (written for the earlier worker) expects that update to be denied.
  Neither side was weakened; decide whether `notifiedAt` should move behind a definer function.
- **F-P2:** `completion-provider-parity` (old-lab parity harness) fails at app build because its fixture lacks the
  KEWANGAN/REKOD appointments required by the six-appointment gate; superseded in coverage by `oracle-rc-journey`.
- **F-P3:** Oracle READ COMMITTED for report reads (§2 deviation).
- Two synthetic test users and one synthetic case remain in the PG `_test` database from the first harness run;
  deletion was refused by the immutability trigger (expected).

## 6. Not done / genuine blockers
- Human-operated UI rehearsal of transfer, recollection, waiver and exceptional reopening was **not** performed in this
  session; those scenarios were rehearsed as automated HTTP journeys on both providers. Browser e2e on the Oracle lab app not run.
- No CI activation (quota unconfirmed), no visibility/admin changes, no main merge, no deployment, no real data, no paid scans.
