# STAYLink MBSP — Team 4 Master Development Directive: status and evidence

**STAYLink MBSP · Digital Services, Practical Solutions** — date 2026-12-15. Synthetic data only.

| Gate | Status |
| --- | --- |
| Personal Demo | **DEFERRED** |
| Complete Release | **NO-GO** |
| Go Live | **NO-GO** |

Authority: K10–K17 approved by the owner in Issue #68 comment 7727052593. K01–K09 approved in comment 7720899362.

## 0. Evidence levels used in this document

| Level | Meaning |
| --- | --- |
| **Implemented** | Code or document committed and pushed |
| **Locally tested** | Automated tests executed by Team 4 in its development container and passed. Not GitHub CI. Stand-ins are labelled |
| **Independently verified** | Verified by someone other than Team 4 (e.g. Team 3 audit, owner, JTIK). **None of the K10–K17 work has reached this level** |
| **Operationally accepted** | Accepted for operation by MBSP. **Nothing has reached this level** |

## 1. Branches and SHAs

| Item | Branch | SHA | PR |
| --- | --- | --- | --- |
| Functional baseline (K01) | `issue-68-business-module-completion` | `101e68b18a2078f898772258205a59fa5c481473` | #87 (draft) |
| Oracle / security line | `fix/fa02-inactive-reminder-final-gate` | `63d5498fb6c9ea6099e3cdc047bee374edd5aa35` | #89 (draft) |
| Team 4 functional line | `claude/quirky-einstein-8ng0yy` | `97e87434f42ad2d96a250bf4a639aee476b9903c` | #90 (draft) |
| Unified release candidate (K16, stage 1) | `team4/unified-release-candidate` | `3f549fced4c77b0dd73f62f0c5b05164cfebec7f` | #91 (draft, base = PR #90 branch) |

Team 4 has not merged anything, has not pushed to `main`, `staylink-mbsp-phase1` or any Team 1–3 branch, and has not deployed.

Commits under this directive (PR #90): `01ff13e` K12/K13 · `b7e1c2b` K14 · `718b395` K11 · `35636e4` K11 evidence · `41a2777` K10 · `7b2d312` K15 · `97e8743` e2e fixture isolation. RC: `cd596d7` K16 stage 1 · `3f549fc` (cherry-pick of `97e8743`).

## 2. K01–K17 matrix

| K | Requirement (summary) | Where | Implemented | Locally tested | Notes / limits |
| --- | --- | --- | --- | --- | --- |
| K01 | PR #87 functional baseline; Oracle controlled candidate | PR #90 on `101e68b`; RC #91 | Yes | Yes | — |
| K02 | Owner controls merge and protection | — | Owner | — | Branches still unprotected (K17 G-1) |
| K03 | SKB ≤ 6 months; Tangguh by JK; expiry referral | `d765600`, `5d63722` | Yes | Yes | — |
| K04 | Return/amend/re-endorse unsigned decision | `d765600` | Yes | Yes | — |
| K05 | Void/reissue expired invoice; no duplicate payment | `2b30a82` | Yes | Yes | Now also DB-enforced by K11 |
| K06 | Separate Finance and Records | `7e51841`, `b8e026a` | Yes | Yes | — |
| K07 | SLA ends 23:59 MYT day 7 | `d765600` | Yes (PG) | Yes (PG) | Oracle line uses rolling 7×24 h — must adopt K07 on integration |
| K08 | Refund feedback; post-closure refund keeps case closed | `7e51841` | Yes | Yes | — |
| K09 | ≥ 11 accounts; isolated host | `5531401`; 14 accounts at `41a2777` | Yes | Yes (preflight, journey, browser) | Manual walkthrough not executed |
| K10 | Registered-case transfer PPSK → different destination PPSK, MFA, keep reference/history/SLA, blockers, authz follows, issuing district kept, rollback on revocation | `41a2777` (migration `202612150020`) | Yes (PG) | Yes (journey: two district instances; revocation trigger → 409 + rollback) | Feature flag `STAYLINK_SYNTHETIC_REGISTERED_TRANSFERS`; manual two-instance rehearsal not executed; Oracle not implemented |
| K11 | Durable invoice versions; one active per stage; no settlement on void; no duplicate under concurrency; idempotent backfill; immutable; integer sen | `718b395`, `35636e4` (migration `202612150010`) | Yes (PG) | Yes (concurrency, void/receipt race both orders, backfill ×2, upgrade from `101e68b` and `b7e1c2b`, restore) | Oracle not implemented |
| K12 | REKOD owns register, holds, reopen decisions; PPSK requests; PIC no longer approves; no self-approval; replay compatible | `01ff13e` | Yes | Yes | — |
| K13 | ≤ 3 ordinary reopens; 4th+ exceptional with justification; different higher officer; configurable role; audit/dashboard | `01ff13e` | Yes | Yes | Formal delegation for a changed approver role must be documented by MBSP (`STAYLINK_SYNTHETIC_REOPEN_EXCEPTION_ROLE`) |
| K14 | Pending blocks closure; rejected doesn't; partial refund OK; full reversal blocks until recollection or waiver; waiver SoD; closure metadata; post-closure refund no reopen | `b7e1c2b` | Yes (waiver path) | Yes | **Recollection not implemented** (waiver path only). PPSK only proposes; KEWANGAN (different officer) decides — owner to confirm real waiver authority |
| K15 | Security consolidation (FA-02 PG/Oracle, DB-time checks, P0 A/B, A-N03, DEP-01, least privilege, dependency audit) | `7b2d312`; `K15-SECURITY-VERIFICATION.md` | Yes (PG) | Yes (PG API 106 passed; privilege labs; `npm audit` 0) | Oracle-side controls not executable here; development evidence, not certification |
| K16 | Unified release candidate, module order, additive migrations, install/upgrade/restore | RC `cd596d7`, `3f549fc`; `K16-UNIFIED-RELEASE-CANDIDATE.md` (RC branch) | **Partial**: database/outbox layer (stage 1) only | Yes for stage 1 (clean install, upgrade from PR #90 DB and from Oracle-line PG DB, restore) | **Blocker:** 28 files / 108 semantic hunks of Oracle application code remain; Oracle code cannot be executed in this environment |
| K17 | Governance assessment only | `K17-GOVERNANCE-ASSESSMENT.md` | Yes (assessment) | n/a | No setting changed. Owner decisions listed there |

## 3. F-01–F-18 matrix (status at `97e8743`)

| F | Status | Change since the continuation report |
| --- | --- | --- |
| F-01 | Done | — |
| F-02 | **Partial** | RC stage 1 unifies the DB/outbox layer; application code merge blocked (K16) |
| F-03 | **Done on RC** | `202612150030_outbox_function_reconciliation` `CREATE OR REPLACE`s all 7 outbox functions; Oracle twin migration recorded as equivalent, no history rewrite |
| F-04 | Done | Strengthened by K11 DB constraints and triggers |
| F-05 | Done | — |
| F-06 | Done | — |
| F-07 | Done | — |
| F-08 | Done | — |
| F-09 | Done | Records ownership extended by K12 |
| F-10 | Done | Extended by K14 (full reversal, waiver) |
| F-11 | Done | Browser suites now executed (stand-ins) |
| F-12 | Done (no auto test) | — |
| F-13 | Done | Team 4 docs updated (this file, demo package, BM guide) |
| F-14 | Open | Oracle CI still runs no database; Oracle Free job needs an owner CI decision |
| F-15 | Open (owner) | Re-confirmed by K17: no branch protection, no rulesets |
| F-16 | Done | — |
| F-17 | Done | Superseded by K12/K13 (REKOD decides; exceptional path after 3) |
| F-18 | Reviewed | Not refactored (conflict set) |

## 4. PostgreSQL / Oracle parity

| Module | PG (PR #90) | Oracle line (PR #89) | RC #91 |
| --- | --- | --- | --- |
| Contracts / shared | K01–K14 | Pre-K06 | PR #90 version |
| Auth / MFA | Yes | Yes (provider) | PR #90; Oracle provider not merged |
| Submission and documents | Yes | Yes | PR #90 |
| Review and SLA | K07 calendar rule | Rolling 7×24 h | PR #90 (K07 kept) |
| Decisions (K03/K04) | Yes | No | PR #90 |
| Transfers (U14, K10) | Yes | **No transfer tables** | PR #90 |
| BKT | Yes | Partial | PR #90 |
| Finance (K05, K06, K11, K14) | Yes | Pre-K05 | PR #90 |
| Records (K12, K13) | Yes | No | PR #90 |
| Outbox / notifications / letters | 300070 functions | 300005 + 270002 (FOR SHARE gate, REVOKE) | **Unified** (`202612150030`); Oracle-only notification type names still differ (`TRAINING_APPOINTMENT` vs `TRAINING_STAFF_APPOINTMENT`) |
| FA-02 authority gate | Lock-and-recheck + `withStaffAuthority` on reminders (K15) | `withStaffAuthority` | PR #90 |
| Oracle DDL / repositories | n/a | 6,190 lines | **Not merged** (blocker) |

No Oracle test was executed. Oracle Free would not be Oracle 19c SE2 acceptance in any case.

## 5. Migration evidence

| Scenario | Result | Evidence |
| --- | --- | --- |
| K11 upgrade from `101e68b` (populated) | Checksums unchanged; backfill added rows, second run 0; constraints/triggers present; privileges as designed; restore matches | `evidence/k11-upgrade-from-pr87-101e68b.txt` |
| K11 upgrade from `b7e1c2b` | Same | `evidence/k11-upgrade-from-b7e1c2b.txt` |
| K10 migration `202612150020` | Clean install in every suite run; additive columns with defaults | Suites below |
| RC clean install | Unit 396 passed / 3 skipped; PG API 106 / 1 skipped; journey passed; outbox role passed | RC branch `evidence/` |
| RC upgrade from populated PR #90 DB | `270002` applied, `300005` recorded as equivalent, reconciliation applied; data unchanged; restore matches | RC `evidence/k16-upgrade-from-pr90-7b2d312.txt` |
| RC upgrade from Oracle-line PG DB | OK; candidate journey passed on the upgraded DB; restore matches | RC `evidence/k16-upgrade-from-oracle-line-63d5498.txt` |

Applied migrations were never edited. The migrator rejects changed checksums.

## 6. Test results (executed 2026-12-15)

| Suite | PR #90 | RC #91 | Notes |
| --- | --- | --- | --- |
| typecheck / lint / build | Pass (`7b2d312`, re-run typecheck+lint on changed tests at `97e8743`) | Pass (`cd596d7`) | — |
| Unit (`vitest --exclude tests/api.test.ts`) | 396 passed, 3 skipped (`7b2d312`) | 396 / 3 | Skips: Oracle-only and env-gated |
| PG API (`tests/api.test.ts`, fresh DB) | 106 passed, 1 skipped | 106 / 1 | — |
| Completion journey (14-account kit) | Passed (`97e8743`) | Passed (`3f549fc`) | — |
| Privilege labs (P0 delegation, outbox role) | 1 + 1 passed | Outbox role passed | Local PostgreSQL roles |
| Browser (`playwright`, all specs) | 27 passed, 6 skipped | 27 passed, 6 skipped | Skipped specs need HTTPS/kit env; run separately below |
| Kit (CI scope: `synthetic-portal.spec.ts`) | 1 passed | not run | Running **all** specs in kit mode hits the auth limiter (10 logins / 15 min / route) — environmental, not CI scope |
| HTTPS demo | 5 passed | not run | **TLS stand-in** for Nginx; **SMTP stand-in** for Mailpit |
| HTTPS personal | 1 passed | not run | Stand-ins as above |
| HTTPS completion | 2 passed (after `97e8743`) | 2 passed | Initially 2 failed: K13/K14 fixtures shared the journey draft (test defect, fixed) |
| `npm audit` | 0 vulnerabilities | — | Free tooling only |
| GitHub CI | **0 checks** on both heads | **0 checks** | Stacked PR bases trigger no workflow (K17 §2) |
| Oracle API / parity | **Not executed** | **Not executed** | No Oracle database or network access |
| Real Nginx / real Mailpit | **Not executed** | **Not executed** | No Docker; stand-ins used and labelled |
| Performance / load | **Not executed** | **Not executed** | No load harness in the repository; none added (no paid tooling) |

## 7. Unresolved blockers

1. **K16 application-code merge**: 28 files / 108 semantic hunks between PR #90 and the Oracle line need module-by-module resolution with Oracle execution. Not safe to resolve blind here.
2. **No Oracle execution** (no image, no network) — Oracle parity, Oracle K07, Oracle K10–K14 untested.
3. **No GitHub CI on stacked PRs** — all evidence is local (K17 §2).
4. **K14 recollection** not implemented; waiver authority in MBSP must be confirmed by the owner.
5. **Branch protection** absent on `main` and `staylink-mbsp-phase1` (F-15, K17 G-1).

## 8. Decisions genuinely requiring the owner

1. Branch protection and CI trigger changes (K17 §7).
2. Repository visibility (public today) and its plan/cost consequences.
3. Who holds financial waiver authority in MBSP (K14) and whether recollection must be built before release.
4. Formal delegation instrument for the exceptional-reopen approver role (K13).
5. CI budget for an Oracle Free job; schedule for Oracle 19c SE2 acceptance outside this environment.

## 9. Handover to Teams 1–3

- **Team 1/2 (functional / Oracle)**: take RC #91 as the PG base for the remaining K16 stages; follow `K16-UNIFIED-RELEASE-CANDIDATE.md` (RC branch) and `ORACLE-HANDOVER.md`. Port K10 (transfer tables + `phase`), K11 (`synthetic_invoice_versions` + guards), K12–K14 (audit-journal commands, no DDL beyond K10/K11) to Oracle DDL `014+`. Adopt K07 in Oracle analytics.
- **Team 3 (security)**: independently verify `K15-SECURITY-VERIFICATION.md`, the K11 database guards, the K10 revocation rollback and the outbox reconciliation. Team 4 has not duplicated Team 3's audit and does not self-certify.
- **All**: no Team 1–3 branch was modified.
