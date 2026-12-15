# K16 — Unified release candidate (Team 4)

**Branch:** `team4/unified-release-candidate`, created from PR #90 head
`7b2d312`. It is not merged into `main`, `staylink-mbsp-phase1` or any Team 1–3
branch.

**Oracle line integrated from:** `fix/fa02-inactive-reminder-final-gate`
@`63d5498` (PR #89). This head contains PR #86 (`b3de768`), PR #88
(`3095579`) and `integration/oracle-business-modules-pr87` (`cac5a26`). The
common ancestor with PR #90 is `72b04f6`.

**Status:** *partially integrated.*

- **Stage 1 — migration lines and duplicate database functions:** integrated and locally tested on PostgreSQL.
- **Stage 2 — module-by-module code merge:** blocked. The exact blocker and the procedure to resume are recorded below.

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

## 2. Stage 2: module-by-module code integration (blocked)

**Why it is blocked.**

- The Oracle line rebuilt the API as a provider/repository architecture:
  - `database-provider.ts`, `*-repository.ts`;
  - `apps/api/src/oracle/*` (6,190 lines);
  - routes that return early into `repository.*`;
  - provider-neutral handles such as `FinancialJournal` and `tx.auditHistory()`.
- PR #87's business modules were hand-ported into that structure across about 40 commits, so the two lines share no merge base after `72b04f6`.
- A trial merge gives **52 conflicted files**.
  - 24 resolve automatically when each file is 3-way merged against the PR #87-line version closest to Oracle's port (list in section 4).
  - **28 files / 108 hunks** stay conflicted, and they are semantic rather than textual.
  - Resolving them means re-expressing about 2,000 lines of PR #87-later and Team 4 logic (K01–K15) against the repository abstractions.
  - It also means implementing K10–K14 storage and logic in the Oracle provider and Oracle DDL.
- None of that can be executed here: no Oracle Free or 19c SE2 is reachable. A merge done here would ship unverified Oracle behaviour, which the directive forbids presenting as integrated.

| # | Module (directive order) | Status | Conflicting files (hunks) and required work |
|---|---|---|---|
| 1 | Contracts and provider interfaces | Blocked | Shared contracts merge cleanly (`synthetic-completion-contract.ts` 0, `synthetic-completion.ts` 2). Provider interfaces are new Oracle-line files: adopt them unchanged, then route PG code through them |
| 2 | Authentication, MFA, staff authz | Blocked | `routes.ts` (13), `company-invitations.ts` (4), `delegation-routes.ts` (1, verdict timestamp: Oracle `finalizedAt`, stronger, keep), `delegation-evidence.ts` (1), `synthetic-portal-session.ts` (2); `services.ts` deleted by Oracle (logic moved to `admin-repository.ts`, `oracle/admin.ts`) |
| 3 | Submission and documents | Blocked | `synthetic-portal.ts` (3), `application-drafts.ts` (2); `synthetic-submissions.ts`, `premise*.ts` auto-merge |
| 4 | Technical review and SLA | Blocked, **policy conflict** | `synthetic-portal-review.ts` (7), `synthetic-technical-consolidation.ts` (1). Oracle `63d5498` keeps a rolling 7×24h SLA; Team 4 K07 uses 23:59 MYT on day 7 (owner-approved). Keep K07 |
| 5 | Decisions (SK/SKB/Tangguh) | Blocked | `synthetic-portal-completion.ts` (19), `synthetic-completion-journal.ts` (5). Team 4 K01–K04 and K13 rules live here |
| 6 | Transfers | Oracle parity gap | Oracle has no case-transfer DDL or provider. PG-only on the candidate (K10 included) |
| 7 | BKT attachments | Oracle parity gap | Oracle has no BKT attachment DDL or provider |
| 8 | Finance and invoice versions | Blocked | `synthetic-portal-billing.ts` (9), `synthetic-financial-adjustments.ts` (5), `synthetic-financial-journal.ts` (1, `FinancialJournal` abstraction), `synthetic-financial-reconciliation.ts` (1). K11 invoice versions and K14 waivers have no Oracle DDL yet |
| 9 | Records and reopening | Blocked | `synthetic-record-overlay.ts` (1, `tx.auditHistory`). K12/K13 need the Oracle provider |
| 10 | Outbox, notifications, letters | **Database part integrated (stage 1)**; code blocked | `training-reminders.ts` (12), `scripts/training-reminders.ts` (2). FA-02: keep the combined gate (K15) |
| 11 | Dashboard, reporting, Personal Demo | Blocked | `synthetic-analytics.ts` (4), `Dashboard.tsx` (2), `SyntheticOfficerPanel.tsx` (3); e2e specs (1 each) |

**Resume procedure (Team 1–3 or a later Team 4 pass, with an Oracle lab):**

1. Start from this branch and run `git merge --no-commit origin/fix/fa02-inactive-reminder-final-gate`.
2. For each conflicted file, run `git merge-file` with ours = `HEAD`, base = the commit listed in section 4, theirs = `MERGE_HEAD`. This leaves the 108 hunks in section 3.
3. Resolve each hunk in the module order above, keeping the Oracle structure and re-applying the PR #90 behaviour on top.
4. Add Oracle DDL for K10 (`phase`), K11 (`synthetic_invoice_versions` and receipt guard), K14 (waiver audit events), case transfers and BKT attachments.
5. Run both adapters' suites. Oracle Free results are lab evidence only, not 19c SE2 acceptance.

## 3. Remaining hunks per file (after per-file base selection)

| File | Hunks |
|---|---|
| `apps/api/src/synthetic-portal-completion.ts` | 19 |
| `apps/api/src/routes.ts` | 13 |
| `apps/api/src/training-reminders.ts` | 12 |
| `apps/api/src/synthetic-portal-billing.ts` | 9 |
| `apps/api/src/synthetic-portal-review.ts` | 7 |
| `apps/api/src/synthetic-financial-adjustments.ts` | 5 |
| `apps/api/src/synthetic-completion-journal.ts` | 5 |
| `apps/api/src/synthetic-analytics.ts` | 4 |
| `apps/api/src/company-invitations.ts` | 4 |
| `apps/web/src/SyntheticOfficerPanel.tsx` | 3 |
| `apps/api/src/synthetic-portal.ts` | 3 |
| `tests/synthetic-completion-api.test.ts` | 2 |
| `scripts/training-reminders.ts` | 2 |
| `packages/shared/src/synthetic-completion.ts` | 2 |
| `apps/web/src/Dashboard.tsx` | 2 |
| `apps/api/src/synthetic-portal-session.ts` | 2 |
| `apps/api/src/application-drafts.ts` | 2 |
| `tests/e2e/synthetic-completion.spec.ts` | 1 |
| `tests/e2e/portal.spec.ts` | 1 |
| `scripts/postgres/delegation-lab-grants.sql` | 1 |
| `prisma/schema.prisma` | 1 |
| `packages/shared/src/synthetic-technical-consolidation.ts` | 1 |
| `apps/api/src/synthetic-record-overlay.ts` | 1 |
| `apps/api/src/synthetic-financial-reconciliation.ts` | 1 |
| `apps/api/src/synthetic-financial-journal.ts` | 1 |
| `apps/api/src/delegation-routes.ts` | 1 |
| `apps/api/src/delegation-evidence.ts` | 1 |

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
