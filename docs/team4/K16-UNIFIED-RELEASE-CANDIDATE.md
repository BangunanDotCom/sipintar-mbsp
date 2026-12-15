# K16 — Unified release candidate (Team 4)

**Branch:** `team4/unified-release-candidate`, created from PR #90 head
`7b2d312`. It is not merged into `main`, `staylink-mbsp-phase1` or any Team 1–3
branch.

**Oracle line integrated from:** `fix/fa02-inactive-reminder-final-gate`
@`63d5498` (PR #89). This head contains PR #86 (`b3de768`), PR #88
(`3095579`) and `integration/oracle-business-modules-pr87` (`cac5a26`). The
common ancestor with PR #90 is `72b04f6`.

**Status:** *application code integrated on PostgreSQL; Oracle runtime verification PENDING.*

- **Stage 1 — migration lines and duplicate database functions:** integrated and locally tested on PostgreSQL.
- **Stage 2 — module-by-module code merge:** integrated. Conflicting synthetic modules are isolated for the Oracle lab, and Oracle runtime verification is PENDING (section 2).

Nothing here is independently verified or operationally accepted.

## 1. Stage 1: migration reconciliation (integrated)

**The problem.**

- PR #90 `202611300070_training_outbox_scope` and Oracle-line `202611300005_training_outbox_security` each run plain `CREATE FUNCTION` for the same six outbox functions.
- Oracle's version also adds `staylink_outbox_notify`. Oracle's `202611270002_training_outbox_locks` adds `staylink_lock_outbox_*`.
- A database from either line already has one of the two migrations applied. Applying the other would fail.
- Rewriting either file would break the recorded checksums.

**The resolution** is additive. No migration is rewritten, renamed or deleted.

1. **Oracle-line PostgreSQL migrations added unchanged:** `202611270002_training_outbox_locks` and `202611300005_training_outbox_security`.
2. **`scripts/migrate.ts` declares the two as equivalents.**
   - When one is already applied, the other is recorded in `_staylink_migrations` with its real checksum and `equivalent_of` set (an additive column). It is never executed.
   - Checksum verification of applied migrations is unchanged.
3. **`202612150030_outbox_function_reconciliation`** runs `CREATE OR REPLACE` on all seven functions, giving one unified definition:
   - the Oracle body (eligibility in SQL, payload caps, scoped notification insert, `clock_timestamp()` throughout);
   - PR #90's case-transfer notices;
   - K10 registered-transfer offers, which go to a PPSK.
   - Signatures and `REVOKE ... FROM PUBLIC` are unchanged.
4. **PR #90 worker code:** the scheduled path no longer inserts a second portal notification, because the unified SQL function now writes it.

**Evidence** (local PostgreSQL 16; restore through a labelled docker stand-in shim):

| Check | Result |
|---|---|
| Clean install | 270002 and 300005 applied; 300070 recorded as equivalent; 202612150030 applied; 9 outbox functions; 0 functions with PUBLIC EXECUTE |
| Clean install: unit / PG API / completion journey | 396 passed, 3 skipped / 106 passed, 1 skipped / 1 passed |
| Clean install: outbox worker role proof | 1 passed |
| Upgrade from a **populated** PR #90 database (`7b2d312`, completion journey data) | 270002 applied; 300005 recorded as equivalent of 300070; reconciliation applied. Rows unchanged (10 submissions, 252 audit events). Dump/restore match for every journal table. `docs/team4/evidence/k16-upgrade-from-pr90-7b2d312.txt` |
| Upgrade from an **Oracle-line PostgreSQL** database (`63d5498`, migrations and seed) | 300009/10/11/40, K11, K10 and reconciliation applied; 300070 recorded as equivalent of 300005. The candidate's completion journey **passed on the upgraded database**. Dump/restore match. `docs/team4/evidence/k16-upgrade-from-oracle-line-63d5498.txt` |

**Limits.**

- The Oracle-line baseline was not populated with that line's own business data, because its journey needs that line's Prisma client.
- **Oracle DDL (`database/oracle/*.sql`) is not part of stage 1.**

**Known divergence to settle during stage 2:** the notification type for staff appointments.

- PR #90 TypeScript writes `TRAINING_APPOINTMENT`.
- The unified SQL function, if called, writes `TRAINING_STAFF_APPOINTMENT`.
- PR #90 code does not call `staylink_outbox_notify`, so nothing changes today.

## 2. Stage 2: module-by-module code integration (application code integrated; Oracle runtime PENDING)

The Oracle line (`63d5498`) application code is now on this branch (commits
`4291896`, `e7343d1`, `a1c5a55`). It was not merged blindly:

- Every file was 3-way merged against the per-file base in section 4.
- All 108 conflicted hunks were resolved by hand in the directive's module order.
- Where the Oracle port of a synthetic module conflicted with K05–K15 business logic, the module was **isolated**:
  - the PostgreSQL path keeps the PR #90 (K01–K15) implementation at its original path;
  - the pure Oracle-line version is kept under `apps/api/src/oracle-lab/`, and only the Oracle lab provider uses it.

Isolated modules (PG = RC, Oracle lab = `oracle-lab/`):

- `synthetic-portal`, `synthetic-portal-review`, `synthetic-portal-completion`, `synthetic-portal-billing`
- `synthetic-completion-journal`, `synthetic-record-overlay`
- `synthetic-financial-journal`, `synthetic-financial-adjustments`, `synthetic-financial-reconciliation`
- `synthetic-analytics`, `synthetic-submissions`
- `training-reminders`, `training-case-reminders`, `training-technical-reminders`, `training-outbox-scope`
- Oracle-only interfaces: `completion-repository`, `postgres-completion-history`, `synthetic-submit-route`

Isolating these modules means the Oracle lab path **does not include K05–K15 behaviour**:

- invoice versions, waivers, finance and records roles;
- transfers, exceptional reopening;
- the K07 day-boundary SLA in the lab's review module.

**Oracle verification status.** Oracle code paths are statically validated only (`tsc --noEmit`, ESLint). **Oracle runtime verification: PENDING.** No Oracle Free or 19c SE2 instance was available. Nothing here is claimed as functional parity.

| # | Module | Files (hunks) | Approach | Static validation | PG tests | Oracle runtime | Remaining blockers |
|---|---|---|---|---|---|---|---|
| 1 | Contracts and provider interfaces | `database-provider.ts`, `*-repository.ts` (new); `packages/shared/src/synthetic-completion.ts` (2), `synthetic-technical-consolidation.ts` (1); `prisma/schema.prisma` (1) | Oracle provider/repository architecture adopted. Shared contracts keep the K04 decision fields, F-06 and F-16. **K07 SLA kept**: the Oracle rolling-deadline duplicate was removed and `technicalSla` uses the inclusive day-7 23:59:59.999 MYT deadline. Schema keeps `SyntheticInvoiceVersion`, `BktAttachment` and `BktPaperAttachment` | typecheck, lint pass | pass (unit, API, completion) | PENDING | Oracle DDL has no `synthetic_invoice_versions`, `bkt_attachments` or `bkt_paper_attachments` (`tests/oracle-contract.test.ts` fails on this, see section 3) |
| 2 | Auth, MFA, staff authority | `routes.ts` (13, Oracle); `services.ts` deleted (logic in `admin-repository.ts`); `staff-mutation-authority.ts`; `company-invitations.ts` (4); `delegation-routes.ts` (1); `delegation-evidence.ts` (1); `synthetic-portal-session.ts` (2) | See the two notes after this table | typecheck, lint pass | pass | PENDING | — |
| 3 | Application and documents | `application-drafts.ts` (2), `draft-repository.ts`, `premise*.ts` | Oracle repository version; inactivity is in `draft-repository.list` | pass | pass | PENDING | — |
| 4 | Referrals and SLA | `synthetic-portal-review.ts` (7) | Isolated: PG = RC (K07, review routing, transfers); Oracle lab = `oracle-lab/` | pass | pass | PENDING | Port K07 day-boundary SLA and routing to the Oracle lab module |
| 5 | Decisions | `synthetic-portal-completion.ts` (19), `synthetic-completion-journal.ts` (5) | Isolated. The Oracle lab restricts completion roles to its four lab assignments; KEWANGAN and REKOD get 404 there | pass | pass (completion journey) | PENDING | K01–K04 and K13 not in the Oracle lab |
| 6 | Transfers | `synthetic-case-transfers.ts` (RC only) | PG only. The dashboard flag `caseTransfers` is reported only by the PG provider | pass | pass | N/A (no Oracle DDL) | Oracle transfer DDL and provider |
| 7 | BKT | BKT attachment modules (RC only) | PG only | pass | pass | N/A | Oracle BKT DDL and provider |
| 8 | Finance | `synthetic-portal-billing.ts` (9), `synthetic-financial-*.ts` (5, 1, 1) | Isolated: PG = RC K05, K11, K14 and finance officer; Oracle lab = `FinancialJournal` variant | pass | pass | PENDING | K11 and K14 Oracle DDL and logic. PR #90 K21/K22 finance changes are merged by the parent pass, not here |
| 9 | Records | `synthetic-record-overlay.ts` (1) | Isolated: PG = RC K12 and K13; Oracle lab = `auditHistory` variant | pass | pass | PENDING | K12 and K13 in Oracle |
| 10 | Outbox, notifications, letters | `training-reminders.ts` (12), `scripts/training-reminders.ts` (2), `training-staffing.ts` | Reminders isolated (PG = RC with the K15 combined gate). `scripts/training-reminders.ts` keeps the K15 worker preflight. `training-staffing.ts` is **unified** (see notes) | pass | pass | PENDING | — |
| 11 | Dashboard and reporting | `synthetic-analytics.ts` (4) isolated; `dashboard-routes.ts` | RC analytics on PG. Dashboard routes come from the Oracle repository version, with the K10/U14 `caseTransfers` flag re-applied | pass | pass | PENDING | — |
| 12 | Web and demo | `Dashboard.tsx` (2), `SyntheticOfficerPanel.tsx` (3), e2e specs (1 each) | RC UI kept (KEWANGAN and REKOD, K12, K13, transfers); the Oracle hunks were formatting only. The e2e completion spec keeps the RC journey scoping (`3f549fc`) and appends the env-gated Oracle parity-browser, MFA-matrix and UI-flow tests | pass | Playwright not run in this pass | PENDING | Browser suites to be run in the full verification pass |

**Module 2 notes.**

- **`routes.ts`:** every RC endpoint is still present.
- **Staff authority:** the **K15 `scope` (`globalOnly`/`allowGlobal`) is kept**. The Oracle `district` option is accepted as an alias for `{district, allowGlobal:true}`.
- **Company invitations:** the RC bound-token logic lives in Oracle's `delegation-company-invitations.ts`.
- **Delegation:**
  - delegation uses database time: `principalAtUse` returns `clock_timestamp()`, and the PIC path requires MFA and a global appointment;
  - the PIC finalisation verdict uses the database `finalizedAt`, which is the stronger control.
- **Synthetic session:** staff authority comes from the K15 `assertStaffAuthority`; applicant checks use database time.

**Module 10 note.** `training-staffing.ts` is unified: it takes the Oracle version (provider flag, database-time START, gated queueing) and keeps the RC `lockTrainingOutboxAppointment` helper.

**PostgreSQL validation of this candidate (fresh `rcfork` databases; Playwright and HTTPS suites not run):**

- `npm run typecheck`: 0 errors. `npm run lint`: 0 problems. `npm run build`: success.
- Unit tests (`npx vitest run --exclude tests/api.test.ts`, DB `staylink_issue58_rcfork_unit_test`): **420 passed, 1 failed, 82 skipped** (75 files: 60 passed, 1 failed, 14 skipped).
  - The failure is `tests/oracle-contract.test.ts`: the Oracle DDL inventory lacks `STL_BKT_ATTACHMENTS`, `STL_BKT_PAPER_ATTACHMENTS` and `STL_SYNTHETIC_INVOICE_VERSIONS`. This is a genuine Oracle parity gap, not a PG regression.
  - The skipped tests are env-gated Oracle and lab suites.
- PG API suite (`tests/api.test.ts`, fresh DB `staylink_issue58_rcfork_api_test`):
  - run 1: 105 passed, 1 failed, 1 skipped. The failure was the Mailpit verification delivery recorded `FAILED`, from the shared local SMTP stand-in.
  - run 2 on a fresh DB: **106 passed, 1 skipped**.
- Completion journey (`tests/synthetic-completion-api.test.ts`, DB `staylink_issue62_personal_completionrcfork_test`): kit preflight OK, **1/1 passed**.

## 3. Remaining conflict inventory and blockers

- **Unresolved conflict markers:** none. All 108 hunks in 27 files are resolved, and the `services.ts` deletion is accepted.
- **Oracle DDL gaps:**
  - K10 transfers;
  - K11 `synthetic_invoice_versions` and the receipt guard;
  - K14 waiver events;
  - BKT attachments (`bkt_attachments`, `bkt_paper_attachments`).

  `tests/oracle-contract.test.ts` stays red until Oracle DDL `014+` is added. That requires migration approval and an Oracle lab.
- **Oracle-lab synthetic modules lack K05–K15.** Porting them into the provider-neutral form means re-expressing the following against the `SyntheticReviewTransaction` and `FinancialJournal` interfaces:
  - `lockFinanceCase`;
  - K14 waivers read from `auditLog`;
  - `reviewAssignmentJoin` and transfer routing;
  - K12/K13 overlay.

  That port should follow the PR #90 K21/K22 merge, and it needs Oracle runtime tests.
- **Runtime:** Oracle runtime verification is **PENDING** for all modules. Playwright and HTTPS suites were not run in this pass.


## 3a. Update under the Final Development and Consolidation Directive (K21–K23)

Heads: RC `c161b7d` (merges PR #90 `2c54985`). Evidence: `evidence/rc-verification-0a2f85d.txt`.

- **PR #90 merges.** `72480e9` (K21/K22, staged CI) and `0a2f85d` (F-18 Dashboard split, K21 upgrade evidence, demo docs) merged **without conflicts**. K21 recollection and K22 exceptional review run on the PostgreSQL provider. They are **not** in the isolated `oracle-lab/` modules, which still lack K05–K22.
- **Oracle DDL 014** (`fb461dd`, `database/oracle/014-billing-evidence-recollections.sql` + inventory). It covers:
  - BKT attachments and paper bindings;
  - `STL_SYNTHETIC_INVOICE_VERSIONS` with `ISSUING_DISTRICT`, a one-active-per-stage index and a compound guard;
  - a receipt guard on `STL_SYNTH_FINANCIAL_ENTRIES`;
  - `STL_SYNTH_RECOLLECTIONS` (K21), with an append-only compound trigger, a submission `FOR UPDATE` lock, and over-collection, duplicate-open, matching and distinct-settler checks.

  It was registered in `scripts/oracle/migrations.ts`, `snapshot.ts` and the contract test. `tests/oracle-contract.test.ts` now passes (12/12), and RC unit runs **426 passed, 0 failed**. **Statically validated only. Never executed on Oracle.**
- **PG→Oracle differences in 014** (to verify on Oracle Free / 19c):
  - no TRUNCATE trigger (owner separation instead);
  - self-reading checks run AFTER STATEMENT (mutating-table rule);
  - `FOR UPDATE` replaces `FOR SHARE`;
  - BLOB length and sha256 are checked in the trigger (needs `SYS.DBMS_CRYPTO`);
  - `UPDATING('CONTENT')` rejects naming the column;
  - `''` becomes NULL;
  - finite VARCHAR2 widths.
- **Still open for Oracle:**
  - runtime adapters for BKT attachments, invoice versions, recollections and case transfers;
  - lab grants (`scripts/oracle/lab.ts`) and a migration gate (`completion-gate.ts`);
  - restore ordering for self-referencing or event tables (snapshot restore inserts in key order with triggers active);
  - `import-postgres.ts` name mapping for `STL_SYNTH_RECOLLECTIONS`, `STL_SYNTH_FIN_ADJUSTMENTS`, `STL_SYNTH_REOPEN_LINKS`;
  - no Oracle table yet for `synthetic_case_transfers`;
  - live Oracle tests for 014.
- **Browser suites on the RC.**
  - The Oracle-line `portal.spec.ts` logs in more often than the 10 logins / 15 min auth limiter allows from one source. On the plain single-source harness, 6 tests fail with "Rate limit exceeded"; each passes alone.
  - Through the Oracle-line parity proxy (`scripts/serve-provider-parity-proxy.mjs`, one loopback source per test, limiter unchanged), the result is **27 passed, 15 skipped, 0 failed** (`local-rehearsal/run-browser-parity.sh`).
  - The RC CI browser job must use the parity proxy before activation. The limiter must not be relaxed.
- **Other RC results at `0a2f85d`:**
  - PG API: 106 passed, 1 skipped.
  - Completion journey (16-account kit): passed.
  - HTTPS completion (TLS stand-in): 2 passed.
  - Not run on the RC: HTTPS demo/personal, kit scope.

## 4. Per-file 3-way base (PR #87-line commit closest to the Oracle port)

| File | Base commit | Lines differing from Oracle version |
|---|---|---|
| `apps/api/src/application-drafts.ts` | `739b930d6e` | 294 |
| `apps/api/src/company-invitations.ts` | `2b6ee2268c` | 254 |
| `apps/api/src/core.ts` | `40f03fb2e7` | 103 |
| `apps/api/src/delegation-evidence.ts` | `40f03fb2e7` | 77 |
| `apps/api/src/delegation-routes.ts` | `ca0633006d` | 24 |
| `apps/api/src/premise-floors.ts` | `739b930d6e` | 206 |
| `apps/api/src/premise-units.ts` | `739b930d6e` | 164 |
| `apps/api/src/premises.ts` | `739b930d6e` | 156 |
| `apps/api/src/routes.ts` | `ca0633006d` | 639 |
| `apps/api/src/staff-mutation-authority.ts` | `40f03fb2e7` | 83 |
| `apps/api/src/synthetic-analytics.ts` | `8fdced3800` | 370 |
| `apps/api/src/synthetic-completion-gate.ts` | `91a0e40685` | 4 |
| `apps/api/src/synthetic-completion-journal.ts` | `6aeef890cd` | 130 |
| `apps/api/src/synthetic-financial-adjustments.ts` | `776ad6e018` | 269 |
| `apps/api/src/synthetic-financial-journal.ts` | `6aeef890cd` | 48 |
| `apps/api/src/synthetic-financial-reconciliation.ts` | `4af4851428` | 51 |
| `apps/api/src/synthetic-portal-billing.ts` | `ccbb25d2ac` | 153 |
| `apps/api/src/synthetic-portal-completion.ts` | `40f03fb2e7` | 708 |
| `apps/api/src/synthetic-portal-review.ts` | `e9aa471b4b` | 700 |
| `apps/api/src/synthetic-portal-session.ts` | `739b930d6e` | 6 |
| `apps/api/src/synthetic-portal.ts` | `2b6ee2268c` | 567 |
| `apps/api/src/synthetic-record-overlay.ts` | `ccbb25d2ac` | 29 |
| `apps/api/src/synthetic-submissions.ts` | `d44dd7c11a` | 495 |
| `apps/api/src/training-case-reminders.ts` | `2b30a8222e` | 241 |
| `apps/api/src/training-outbox-scope.ts` | `776ad6e018` | 61 |
| `apps/api/src/training-reminders.ts` | `ccbb25d2ac` | 245 |
| `apps/api/src/training-staffing.ts` | `776ad6e018` | 92 |
| `apps/api/src/training-technical-reminders.ts` | `776ad6e018` | 121 |
| `apps/web/src/ApplicationDraft.tsx` | `3999d9522f` | 44 |
| `apps/web/src/Dashboard.tsx` | `40f03fb2e7` | 259 |
| `apps/web/src/SyntheticCompletion.tsx` | `4af4851428` | 2 |
| `apps/web/src/SyntheticCompletionTools.tsx` | `4af4851428` | 0 |
| `apps/web/src/SyntheticOfficerPanel.tsx` | `3999d9522f` | 360 |
| `docs/ict-handover/ISSUE68-FUNCTIONAL-DEVELOPMENT.md` | `bb4bf66a73` | 0 |
| `docs/ict-handover/STAYLINK-DEVELOPMENT-STATUS.md` | `91269ffd52` | 0 |
| `docs/ict-handover/STAYLINK-OWNER-DECISIONS-CORE.md` | `20cf889af3` | 0 |
| `package.json` | `d44dd7c11a` | 21 |
| `packages/shared/src/synthetic-completion-contract.ts` | `6aeef890cd` | 11 |
| `packages/shared/src/synthetic-completion.ts` | `40f03fb2e7` | 108 |
| `packages/shared/src/synthetic-technical-consolidation.ts` | `4af4851428` | 7 |
| `prisma/schema.prisma` | `40f03fb2e7` | 22 |
| `scripts/postgres/delegation-lab-grants.sql` | `1a5300318d` | 2 |
| `scripts/rehearse-synthetic-restore.sh` | `da6e285ca6` | 0 |
| `scripts/training-reminders.ts` | `8fdced3800` | 83 |
| `tests/api.test.ts` | `da6e285ca6` | 22 |
| `tests/e2e/portal.spec.ts` | `40f03fb2e7` | 483 |
| `tests/e2e/staffing.spec.ts` | `40f03fb2e7` | 256 |
| `tests/e2e/synthetic-completion.spec.ts` | `78710c1634` | 399 |
| `tests/e2e/synthetic-portal.spec.ts` | `945645449a` | 156 |
| `tests/synthetic-completion-api.test.ts` | `96c27aafbd` | 56 |
| `tests/synthetic-completion.test.ts` | `91a0e40685` | 0 |
