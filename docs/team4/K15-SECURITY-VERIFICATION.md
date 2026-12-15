# K15 — Security consolidation verification (Team 4)

Status: **development evidence, not certification.** Team 3 keeps the
independent audit. Branch `claude/quirky-einstein-8ng0yy`. Synthetic data
only. PostgreSQL 16 on loopback in the Team 4 sandbox; no Oracle database is
reachable from it (network allows only the npm registry and Prisma binaries),
so every Oracle item below is **not executed here**.

## 1. FA-02: final authority gate on manual inactive-draft reminders

| Line | Before | Now |
|---|---|---|
| PostgreSQL (this branch) | `lockSyntheticOfficer` before and after the reminder write | **Both controls**: `withStaffAuthority` (row locks on officer, appointment and session; permission and district checked at database time before and after) wrapping `lockSyntheticOfficer` before and after the write |
| Oracle (`fix/fa02-inactive-reminder-final-gate` @63d5498, PR #89) | `withStaffAuthority` wrapper (ef02e87, 038e61c) | Unchanged here; adopt the same combined shape when the adapters merge (K16) |

Regression (PG API suite): an `AFTER INSERT` trigger on
`training_reminder_outbox` ends the PPSK appointment. The request returns
403. No outbox row and no notification remain, and the appointment change is
rolled back. Oracle's guard-ordering tests (63d5498) must be kept on the
unified candidate.

## 2. Mutation endpoints: database-time authority before and after writes

This is a static inventory of every POST/PUT/PATCH/DELETE route in
`apps/api/src`, checked against the authority helper each handler uses.

- **Staff routes.** Every one uses one of:
  - `withStaffAuthority`;
  - `lockSyntheticPortalSession` / `lockSyntheticOfficer`, which call `assertStaffAuthority`, before and after the write;
  - a role-specific lock that calls it: `lockSyntheticReview`, `lockFinanceCase`, `assignedCase`, `recordsOfficer`.
- **Admin routes** (`/api/admin/*`, `/api/areas*`, `/api/templates*`, `/api/config/*`) use `withStaffAuthority`, directly or through `inviteOfficer` / `assignArea`.
- **Applicant routes** use applicant session checks (`session`, `applicant`, `authorize`). Officer MFA does not apply to them.
- **Unauthenticated callbacks** are `/callbacks/payment/:id` and `/callbacks/payment-second/:id`. Each is a synthetic HMAC-verified endpoint, enabled only with a 64-hex key, and never a real payment.

Rollback on mid-transaction revocation is proven by trigger-based tests for:

| Area | Test |
|---|---|
| Finance settlement | journey |
| Records register / K13 exceptional reopening | journey |
| K10 registered transfer acceptance | journey |
| FA-02 reminders | API |
| Invitation acceptance (P0 B) | API, "rolls back an invitation if its verdict expires after acceptance writes" |

## 3. P0 A, P0 B, A-N03, DEP-01

| Item | Evidence on this branch | Result |
|---|---|---|
| P0 A (delegation evidence, scan, quarantine) | PG API suite: A-N01/A-P01/A-N05, A-N04, quarantine isolation. Privilege lab `tests/delegation-postgres-privileges.test.ts` (owner, API and scanner roles) | API suite 106 passed / 1 skipped; privilege lab **1 passed** (run locally with dedicated roles) |
| P0 B (invitations) | B-N01/B-N04/B-N05/B-P01, expired verdict rollback, concurrent acceptance | passed in PG API suite |
| A-N03 (document isolation, district, MFA) | PG API suite + existing Playwright isolation spec | API passed. Browser: see the Phase D matrix |
| DEP-01 `cross-spawn` | `package-lock.json` pins 7.1.2 | verified |

## 4. Least privilege

- **API role (lab grants).**
  - `synthetic_invoice_versions`: SELECT and INSERT, plus UPDATE of the void columns only. No DELETE or TRUNCATE (verified with `has_*_privilege`).
  - `synthetic_financial_entries` and `audit_logs`: SELECT and INSERT only.
  - Append-only triggers additionally refuse UPDATE, DELETE and TRUNCATE.
- **Outbox worker (ported from PR #88).**
  - The worker refuses to start if its login holds database CREATE or TEMPORARY, schema CREATE, any role membership, or SUPERUSER, CREATEROLE, CREATEDB or BYPASSRLS.
  - The role rehearsal revokes TEMPORARY/CREATE from PUBLIC on its dedicated fixture database.
  - The role test proves:
    - temporary tables, schema DDL and `SET ROLE` are refused;
    - document bytes, BKT bytes, submission snapshots, audit metadata and password hashes are unreadable;
    - only claimed events are visible.
  - Result: **1 passed** (docker exec replaced by a local stand-in shim).
  - **Operator action:** a production DBA must revoke TEMPORARY from PUBLIC on the STAYLink database, or the worker will refuse to start.

## 5. Dependency audit (no paid scanner)

| Check | Result |
|---|---|
| `npm audit` (registry advisories) before | 1 low: `minimatch` 11.0.9 via `@fastify/static` → `glob` (GHSA-3924-r96c-gp9w) |
| Fix | `npm audit fix --package-lock-only`: minimatch 11.0.9 → 11.0.13 (lockfile only, no manifest change) |
| After | **0 vulnerabilities**. `npm ci`, typecheck, lint, build and unit suite re-run and passed |

## 6. Not verified here (blockers)

- **Oracle adapter.** None of the above was executed against Oracle (no Oracle Free or 19c SE2 reachable). The Oracle line's own tests (PR #86/#88/#89) remain the Oracle evidence. Oracle Free lab evidence is not 19c SE2 acceptance.
- **Infrastructure.** Real ClamAV, Mailpit and Nginx were not available; stand-ins are labelled in `local-rehearsal/README.md`.
- **Independent review.** Team 3 has not reviewed these changes.

## Appendix: mutation route inventory (static scan)

| File | Method | Path | Authority helpers found |
|---|---|---|---|
| application-drafts.ts | POST | `/api/application-drafts` | applicant |
| application-drafts.ts | PATCH | `/api/application-drafts/:id` | applicant |
| application-drafts.ts | POST | `/api/application-drafts/:id/submit` | applicant |
| auth.ts | POST | `/api/auth/register` | (see note) |
| auth.ts | POST | `/api/auth/login` | (see note) |
| auth.ts | POST | `/api/auth/logout` | session |
| auth.ts | POST | `/api/auth/role` | session |
| auth.ts | POST | `/api/auth/activate` | (see note) |
| auth.ts | POST | `/api/auth/recover` | (see note) |
| auth.ts | POST | `/api/auth/password` | session |
| auth.ts | POST | `/api/auth/mfa/setup` | session |
| auth.ts | POST | `/api/auth/mfa/verify` | session |
| auth.ts | POST | `/api/auth/mfa/recovery` | session |
| company-invitations.ts | POST | `/api/company-invitations/preview` | authorize |
| company-invitations.ts | POST | `/api/companies/:id/invitations` | authorize |
| company-invitations.ts | POST | `/api/company-invitations/accept` | authorize |
| delegation-routes.ts | POST | `/api/companies/:id/documents` | authorize |
| delegation-routes.ts | POST | `/api/companies/:id/documents/:documentId/revoke` | authorize |
| delegation-routes.ts | POST | `/api/representations/:id/verify` | authorize |
| premise-floors.ts | PUT | `/api/application-drafts/:id/floors` | applicant |
| premise-units.ts | PUT | `/api/application-drafts/:id/units` | applicant |
| premises.ts | PUT | `/api/application-drafts/:id/premises` | applicant |
| routes.ts | POST | `/api/profile/identification` | session |
| routes.ts | PATCH | `/api/profile` | session |
| routes.ts | POST | `/api/notifications/:id/read` | session |
| routes.ts | POST | `/api/companies` | authorize |
| routes.ts | PATCH | `/api/companies/:id` | (see note) |
| routes.ts | POST | `/api/companies/:id/representatives` | (see note) |
| routes.ts | POST | `/api/admin/officers` | authorize |
| routes.ts | PATCH | `/api/admin/users/:id/status` | withStaffAuthority,authorize |
| routes.ts | POST | `/api/admin/users/:id/mfa-reset` | withStaffAuthority,authorize |
| routes.ts | POST | `/api/admin/users/:id/roles` | withStaffAuthority,authorize |
| routes.ts | DELETE | `/api/admin/appointments/:id` | withStaffAuthority,authorize |
| routes.ts | POST | `/api/areas` | withStaffAuthority,authorize |
| routes.ts | POST | `/api/areas/assign` | authorize |
| routes.ts | POST | `/api/templates` | withStaffAuthority,authorize |
| routes.ts | POST | `/api/templates/:id/versions` | withStaffAuthority,authorize |
| routes.ts | POST | `/api/template-versions/:id/activate` | withStaffAuthority,authorize |
| routes.ts | POST | `/api/config/:scope` | withStaffAuthority,authorize |
| synthetic-bkt-attachments.ts | POST | `/completion/:id/bkt-attachments` | (see note) |
| synthetic-case-transfers.ts | POST | `/case-transfers` | withStaffAuthority |
| synthetic-case-transfers.ts | POST | `/case-transfers/:id/decision` | withStaffAuthority |
| synthetic-financial-adjustments.ts | POST | `/reviews/:id/financial-waivers` | lockFinanceCase,lockSyntheticReview,session |
| synthetic-portal-billing.ts | POST | `/reviews/:id/billing` | lockSyntheticOfficer,lockFinanceCase,lockSyntheticReview,session |
| synthetic-portal-billing.ts | POST | `/callbacks/payment/:id` | (see note) |
| synthetic-portal-completion.ts | POST | `/completion/:id/financial-ledger/reconciliation` | lockSyntheticPortalSession,lockSyntheticReview,recordsOfficer,session |
| synthetic-portal-completion.ts | POST | `/completion/:id/records` | lockSyntheticPortalSession,recordsOfficer |
| synthetic-portal-completion.ts | POST | `/completion/:id` | lockSyntheticPortalSession,lockSyntheticReview,assignedCase |
| synthetic-portal-completion.ts | POST | `/drafts/:id/completion` | recordsOfficer,applicant |
| synthetic-portal-completion.ts | POST | `/callbacks/payment-second/:id` | (see note) |
| synthetic-portal-review.ts | POST | `/reviews/:id/precheck` | lockSyntheticOfficer,lockSyntheticReview |
| synthetic-portal-review.ts | POST | `/reviews/:id` | lockSyntheticOfficer,lockSyntheticReview,assignedCase |
| synthetic-portal.ts | POST | `/drafts/:id/evidence` | applicant |
| synthetic-portal.ts | POST | `/drafts/:id/submit` | applicant |
| training-reminders.ts | POST | `/inactive-drafts/:id/remind` | withStaffAuthority,lockSyntheticOfficer |

Note: the scan is textual. Routes with no helper in the window are applicant self-service (`/api/companies/:id`, representatives), registered through a callback (`bkt-attachments`, which rechecks via `recheck`), or the HMAC callbacks. The officer adjustment route (`officerPath`) uses `lockFinanceCase`/`lockSyntheticReview` before and after the write.
