# STAYLink MBSP: Team 4 Phase C integration preparation

Status: analysis only. No merge was performed, and no migration history was changed.
Prepared on 2026-12-15 against the following remote heads. Team 4 re-checked them on that date.

| Line | Branch | Head | Role (owner decision K01) |
| --- | --- | --- | --- |
| PG functional | `issue-68-business-module-completion` (PR #87) | `101e68b` | Functional baseline |
| Oracle / security | `fix/fa02-inactive-reminder-final-gate` (PR #89) | `63d5498` | Controlled integration candidate |
| Fork point | — | `72b04f6` | Common ancestor |
| Team 4 remediation | `claude/quirky-einstein-8ng0yy` | see `git log` | Built on `101e68b` and kept separate from integration |

The PG line has 35 commits since the fork and the Oracle line has 46. None of them is patch-equivalent (`git cherry`). The Oracle line re-implemented PG features instead of cherry-picking them.

The step-by-step handover checklist is in [`ORACLE-HANDOVER.md`](ORACLE-HANDOVER.md).

## 1. Conflict inventory (verified)

`git merge-tree --write-tree --name-only 101e68b 63d5498` reports **51 conflicted files**. That matches the Team 4 assessment.

| Area | Files | Notes |
| --- | --- | --- |
| `apps/api/src` | 29 | Completion, billing, review, outbox, delegation, staffing, analytics |
| `apps/web/src` | 5 | `ApplicationDraft`, `Dashboard`, `SyntheticCompletion`, `SyntheticCompletionTools`, `SyntheticOfficerPanel` |
| `tests/e2e` | 4 | portal, staffing, completion, synthetic-portal |
| `packages/shared/src` | 3 | completion contract, completion fold, technical consolidation |
| `tests` (unit/API) | 3 | `api.test.ts`, `synthetic-completion*.test.ts` |
| `docs/ict-handover` | 2 | status, owner decisions |
| `scripts` | 3 | `training-reminders.ts`, `rehearse-synthetic-restore.sh`, `postgres/delegation-lab-grants.sql` |
| other | 2 | `package.json`, `prisma/schema.prisma` |

The full file list is in Appendix A.

**Team 4 impact.** 16 of the 51 conflicted files were also changed by the Team 4 remediation branch. They are marked † in Appendix A. The remediation is deliberately kept off both lines, so integration must replay it after the PG and Oracle reconciliation, not before (section 5, step 6).

## 2. Duplicate database functions (verified)

PG `202611300070_training_outbox_scope` and Oracle-line `202611300005_training_outbox_security` both use plain `CREATE FUNCTION` (not `OR REPLACE`) for the same six functions. A database that applies both migrations fails on the second one.

| Function | Signature | Body |
| --- | --- | --- |
| `staylink_outbox_append_draft(text,text,integer)` | same | **differs**. The Oracle version adds the eligibility CTE (premises district, `@example.test` applicant, no submission, company representation window), `FOR UPDATE SKIP LOCKED`, an in-portal notification and `clock_timestamp()` |
| `staylink_outbox_claimed_case(text)` | same | **differs**. PG adds the `STAFF_CASE_TRANSFER` branch. Oracle adds a `FOR SHARE` lock on an active, verified recipient |
| `staylink_outbox_claimed_events(text)` | same | **differs** (event filter) |
| `staylink_outbox_lock_appointment(text)` | same | same |
| `staylink_outbox_lock_drafts(text[])` | same | same |
| `staylink_outbox_record_run(integer)` | same | same |
| `staylink_outbox_notify(text,text,text)` | Oracle line only | — |

The Oracle line also adds `202611270002_training_outbox_locks`, which creates `staylink_lock_outbox_case` and `staylink_lock_outbox_drafts`. PG has no equivalent migration.

## 3. Migration dependencies and incompatibilities

The shared migrations are byte-identical on both lines (SHA-256 compared):

- `202611250001`
- `202611260001`–`0004`
- `202611270001`
- `202611270010`
- `202611270050`
- `202611300020`
- `202611300030`

| Migration | Line | Depends on | Conflict |
| --- | --- | --- | --- |
| `202611270002_training_outbox_locks` | Oracle | `202611270001` | No name clash. It must run before the Oracle `0005` grants |
| `202611300005_training_outbox_security` | Oracle | `0002`, the reminder tables | **Clashes** with PG `0070` (six functions) |
| `202611300009_transfer_notices` | PG | reminders outbox | Not on the Oracle line |
| `202611300010_case_transfers` / `0011_case_transfer_history_guard` | PG | submissions | Not on the Oracle line. PG `0070` `claimed_case` reads `synthetic_case_transfers` |
| `202611300040_training_bkt_attachments` | PG | submissions | Not on the Oracle line |
| `202611300070_training_outbox_scope` | PG | `0010` (transfers) | **Clashes** with Oracle `0005` |
| `database/oracle/000–013` | Oracle | Oracle DDL | Oracle only. It has no transfers, BKT attachments or transfer notices |

Ordering hazard: by timestamp, Oracle `0005` sorts **before** PG `0009`–`0070`. A database that already applied the Oracle line would then receive PG `0009`–`0040` and fail at `0070`.

Recommended reconciliation (for an owner-approved integration PR; Team 4 has not applied it):

1. Keep every applied migration as written. Do not edit or delete either file.
2. Add one forward migration, for example `202612010001_outbox_functions_reconcile`, that uses `CREATE OR REPLACE` for all seven `staylink_outbox_*` functions. Its bodies combine:
   - PG's `STAFF_CASE_TRANSFER` branch;
   - Oracle's recipient `FOR SHARE` gate, eligibility CTE and `staylink_outbox_notify`;
   - Oracle's `REVOKE ... FROM PUBLIC` grants.
3. For databases built from the PG line, apply `0002` before the reconcile migration. It is additive.
4. On the integration branch, make `0070` and `0005` no-ops for databases that already have the functions. Use `CREATE OR REPLACE` in a new migration rather than editing the old ones, and record a `prisma migrate resolve --applied` step only with owner approval. If neither approach is acceptable, start the integration line from a fresh fixture database. That is allowed for synthetic-only data and needs no change to migration history.
5. Port PG `0009`, `0010`, `0011` and `0040` to `database/oracle/014+`, with `NNN-inventory.json` entries.

## 4. Security fixes that must be preserved

| Fix | Where | PG tip | Action at integration |
| --- | --- | --- | --- |
| FA-02 final authority gate (reminder writes) | Oracle `ef02e87`, `038e61c`, `63d5498` | **Equivalent present.** `lockSyntheticOfficer` → `assertStaffAuthority` runs before and after enqueue (since `40f03fb`) | Keep **one** mechanism: Oracle's `withStaffAuthority` wrapper, or PG's lock-and-recheck. Do not keep both. Keep both test sets |
| Outbox least privilege (worker cannot TEMP/CREATE or switch role) | Oracle `3095579`, `scripts/postgres/outbox-lab-grants.sql`, `tests/training-outbox-postgres-privileges.test.ts` | **Missing** | Carry over unchanged |
| Scoped outbox reads/writes | Oracle `36482b8` | Partial (`training-outbox-scope.ts` exists, different shape) | Use the Oracle claims plus the PG transfer kind |
| Delegation scanner privilege split | Oracle `77b4839` | Equivalent present (`delegation-lab-grants.sql`, privileges test) | Conflict in `delegation-lab-grants.sql`. Keep the narrower grant set |
| Invitation authority final gate; invitation bound to the original verdict | Oracle `4679fe9`, `5f7303a` | PG `ca06330`, `2b6ee22` (different implementation) | Reconcile behind `tests/delegation-provider-parity.test.ts` (Oracle only). Add it to PG CI |
| Revalidate sensitive admin writes | Oracle `9cff960` (`admin-repository.ts`) | Missing as a repository layer | Port with the repository split. Keep PG route checks until parity tests pass |
| Reviewer authority at the final verification gate | Oracle `4c28946` | PG `d44dd7c`, `2b6ee22` | Keep the stricter recheck |
| Audited record access in a write transaction | Oracle `448e5c2` | Not present | Small. Port it |
| DEP-01 `cross-spawn` | Both | **7.1.2 in both lockfiles (verified)** | No action. Re-verify after `npm ci` on the integration branch |

## 5. Module-by-module integration strategy

Use a new integration branch from `101e68b` (K01). Never merge it directly into the PG or Oracle branches. Each step has its own PR with green CI before the next step starts.

1. **Database layer.** Apply the forward reconcile migration (section 3). Add Oracle `0002`, the outbox grants and the privilege tests. Gate: the PG API, privilege and outbox-role suites pass.
2. **Oracle infrastructure, additive.** Add:
   - `database/oracle/**`
   - `scripts/oracle/**`
   - `apps/api/src/oracle/**`
   - `database-provider.ts`
   - the repository files (`*-repository.ts`)

   PG behaviour does not change while `DATABASE_PROVIDER=postgres`.
3. **Security parity.** Apply section 4 in this order:
   1. outbox claims;
   2. one FA-02 mechanism;
   3. invitation and evidence gates;
   4. admin revalidation;
   5. audited record access.
4. **Business modules.** Work in the order completion → billing → reminders → staffing → analytics. Take the PG implementation and route data access through the repository interfaces. Resolve hunks with both PG and Oracle tests present.
5. **Web and e2e.** Resolve the five web files and four e2e specs last, against the reconciled API.
6. **Team 4 remediation.** Replay the Team 4 commits on top. They add no schema. The Oracle repository must then learn:
   - the KEWANGAN and REKOD role rows (seeded);
   - the `SYNTHETIC_PORTAL_INVOICE_VOIDED` audit action;
   - the new completion commands (stored as JSON; no DDL).
7. **CI parity.**
   - Restore the `personal`, `completion` and outbox-role jobs on the merged line.
   - Add an Oracle Free service job so the parity tests stop skipping.
   - Track Oracle 19c SE2 separately.

## 6. Oracle parity matrix

The legend below applies to the Oracle column.

| Capability | PG (`101e68b` + Team 4) | Oracle (`63d5498`) | Gap to close |
| --- | --- | --- | --- |
| Core registration, MFA, delegation evidence | ✔ | ✔ (lab) | Invitation gate implementations differ |
| Synthetic review, precheck, registration | ✔ | ✔ (lab) | — |
| Stage-1 mock billing | ✔ | ✔ | — |
| **K05** void and reissue of expired invoices; duplicate-payment guard | ✔ Team 4 | ✘ | Port `synthetic-billing.ts` and the void event |
| Referral, KP, decision, letter, SKB 6-month cap | ✔ | ✔ (lab) | — |
| **K04** return unsigned decision, amend, JK re-endorsement | ✔ Team 4 | ✘ | Shared fold. Oracle runtime must accept the new commands |
| **K03** Tangguh period set by JK; expiry referral | ✔ Team 4 | ✘ | Shared fold |
| **K07** SLA ending 23:59 MYT on day 7 | ✔ Team 4 | ✘ (rolling 7 × 24 h) | Oracle `synthetic-analytics.ts` overdue predicate |
| Stage-2 billing, closure | ✔ | ✔ (lab) | **K06** role move (settlement to Finance, closure to Records) |
| **K06** Finance and Records roles | ✔ Team 4 | ✘ | Role seed and finance-officer lock on Oracle |
| Financial adjustments (four-eyes) | ✔ (Finance reviews, PPSK approves) | ✔ (PIC reviews) | Align with K06 |
| **F-10** a pending (requested or reviewed) adjustment blocks closure | ✔ Team 4 (`b8e026a`) | ✘ | Port `syntheticPaymentStanding` |
| Case transfers and notices | ✔ (+ downstream follows the accepted district; acceptance test `1700470`/`2b76b6e`) | ✘ | Oracle `014+` DDL and routes |
| BKT attachments and scan worker | ✔ | ✘ | Oracle DDL and storage |
| Records and reopen (**F-17** repeat request) | ✔ | Partial (links only) | Approve/reject workflow |
| Reminders and outbox | ✔ | ✔ (+ least privilege) | Reconcile per section 3 |
| Reports (scoped, F-07 totals) | ✔ | ✔ (indexed scope) | Remove the 50-row cap on Oracle totals |
| Oracle 19c SE2 | n/a | ✘ (Free 23 only) | Separate evidence run |

Legend:

- ✔ implemented and tested on that line.
- ✔ (lab) implemented and tested only in the Oracle laboratory.
- ✘ absent.

## 7. Items needing owner approval before integration

- Who may merge into `staylink-mbsp-phase1`, and the branch protection (K02).
- Whether `prisma migrate resolve` may be used on any shared database, or whether the integration line uses a fresh fixture database (section 3, step 4).
- Which FA-02 mechanism to keep.
- Whether registered cases may be transferred between districts. Today transfers are allowed only before registration. Team 4 did not change this; it made the stages after an accepted transfer follow the new district.

## Appendix A — conflicted files (51)

† = also changed by the Team 4 remediation branch.

```
apps/api/src/application-drafts.ts
apps/api/src/company-invitations.ts
apps/api/src/core.ts
apps/api/src/delegation-evidence.ts
apps/api/src/delegation-routes.ts
apps/api/src/premise-floors.ts
apps/api/src/premise-units.ts
apps/api/src/premises.ts
apps/api/src/routes.ts
apps/api/src/services.ts
apps/api/src/staff-mutation-authority.ts
apps/api/src/synthetic-analytics.ts †
apps/api/src/synthetic-completion-gate.ts
apps/api/src/synthetic-completion-journal.ts
apps/api/src/synthetic-financial-adjustments.ts †
apps/api/src/synthetic-financial-journal.ts †
apps/api/src/synthetic-financial-reconciliation.ts †
apps/api/src/synthetic-portal-billing.ts †
apps/api/src/synthetic-portal-completion.ts †
apps/api/src/synthetic-portal-review.ts
apps/api/src/synthetic-portal-session.ts
apps/api/src/synthetic-portal.ts
apps/api/src/synthetic-record-overlay.ts †
apps/api/src/synthetic-submissions.ts
apps/api/src/training-case-reminders.ts †
apps/api/src/training-outbox-scope.ts
apps/api/src/training-reminders.ts
apps/api/src/training-staffing.ts
apps/api/src/training-technical-reminders.ts
apps/web/src/ApplicationDraft.tsx
apps/web/src/Dashboard.tsx †
apps/web/src/SyntheticCompletion.tsx †
apps/web/src/SyntheticCompletionTools.tsx
apps/web/src/SyntheticOfficerPanel.tsx
docs/ict-handover/STAYLINK-DEVELOPMENT-STATUS.md
docs/ict-handover/STAYLINK-OWNER-DECISIONS-CORE.md
package.json
packages/shared/src/synthetic-completion-contract.ts †
packages/shared/src/synthetic-completion.ts †
packages/shared/src/synthetic-technical-consolidation.ts †
prisma/schema.prisma
scripts/postgres/delegation-lab-grants.sql
scripts/rehearse-synthetic-restore.sh
scripts/training-reminders.ts
tests/api.test.ts †
tests/e2e/portal.spec.ts
tests/e2e/staffing.spec.ts
tests/e2e/synthetic-completion.spec.ts
tests/e2e/synthetic-portal.spec.ts
tests/synthetic-completion-api.test.ts †
tests/synthetic-completion.test.ts †
```
