# STAYLink MBSP — Team 4 final development and consolidation: status and evidence (K01–K23)

**STAYLink MBSP · Digital Services, Practical Solutions** — 2026-12-15. Synthetic data only.

| Gate | Status |
| --- | --- |
| Personal Demo | **DEFERRED** |
| Complete Release | **NO-GO** |
| Go Live | **NO-GO** |

Authority (Issue #68):
- K01–K09: comment 7720899362.
- K10–K17: comment 7727052593.
- K18–K23: comment 7729310288 (BangunanDotCom, 2026-12-15T08:58:48Z).

All were approved without amendment.

## 0. Evidence levels

| Level | Meaning |
| --- | --- |
| **Implemented** | Committed and pushed |
| **Statically validated** | Type-checked, linted, parsed or inventory-tested; never executed against its real runtime (e.g. Oracle DDL, staged CI YAML) |
| **Locally tested** | Automated tests executed by Team 4 in its development container and passed. Not GitHub CI. Stand-ins (TLS for Nginx, SMTP for Mailpit) are labelled |
| **Independently verified** | Verified by someone other than Team 4 (Team 3, owner, JTIK). **No K10–K23 item has reached this level** |
| **Operationally accepted** | Accepted for operation by MBSP. **Nothing has reached this level** |

## 1. Branches and SHAs

| Item | Branch | SHA | PR |
| --- | --- | --- | --- |
| Functional baseline (K01) | `issue-68-business-module-completion` | `101e68b` | #87 (draft) |
| Oracle / security line | `fix/fa02-inactive-reminder-final-gate` | `63d5498` | #89 (draft) |
| Team 4 functional line | `claude/quirky-einstein-8ng0yy` | code/evidence `2c54985`; see the PR for the docs head | #90 (draft) |
| Unified release candidate | `team4/unified-release-candidate` | `9ba1faf` (verified tree `0a2f85d` + docs/evidence) | #91 (draft, base = PR #90 branch) |

Commits under this directive:

- **PR #90:**
  - `916fabb` K21/K22;
  - `ca61a25` staged K18–K20 CI;
  - `d547158` F-18 Dashboard split;
  - `eedd796` demo docs;
  - `2c54985` K21 upgrade evidence.
- **RC:**
  - `ea6d484` and earlier: K16 module integration;
  - `72480e9` merge of PR #90;
  - `fb461dd` Oracle DDL 014;
  - `0a2f85d` merge of PR #90;
  - `c161b7d` RC evidence;
  - `9ba1faf` K16 doc.

Team 4 has not merged anything into `main` or `staylink-mbsp-phase1`, has not modified any Team 1–3 branch, and has not deployed, published or changed repository settings.

## 2. K01–K23 matrix

| K | Requirement (summary) | Where | Implemented | Statically validated | Locally tested | Notes / limits |
| --- | --- | --- | --- | --- | --- | --- |
| K01 | PR #87 baseline; Oracle controlled candidate | PR #90; RC #91 | Yes | Yes | Yes | — |
| K02 | Owner controls merge/protection | — | Owner | — | — | Payloads staged (K18) |
| K03 | SKB ≤ 6 months; Tangguh by JK; expiry referral | `d765600`, `5d63722` | Yes | Yes | Yes | — |
| K04 | Return/amend/re-endorse unsigned decision | `d765600` | Yes | Yes | Yes | — |
| K05 | Void/reissue; no duplicate payment | `2b30a82` + K11 | Yes | Yes | Yes | — |
| K06 | Separate Finance and Records | `7e51841`, `b8e026a` | Yes | Yes | Yes | — |
| K07 | SLA ends 23:59 MYT day 7 | `d765600`; kept in RC | Yes (PG, RC) | Yes | Yes (PG) | Oracle-lab review module still uses the rolling rule |
| K08 | Post-closure refund keeps case closed | `7e51841` | Yes | Yes | Yes | — |
| K09 | ≥ 11 accounts; isolated host | **16 accounts** at `916fabb` | Yes | Yes | Yes (preflight, journey, browser) | Manual walkthrough not executed |
| K10 | Registered-case transfer | `41a2777` | Yes (PG) | Yes | Yes | No Oracle transfer table |
| K11 | Durable invoice versions | `718b395` | Yes (PG); Oracle DDL 014 | Yes (incl. 014 inventory) | Yes (PG) | Oracle runtime adapter missing |
| K12 | REKOD owns register/holds/reopen decisions | `01ff13e` | Yes | Yes | Yes | — |
| K13 | ≤ 3 ordinary reopens; exceptional path | `01ff13e`, extended by K22 | Yes | Yes | Yes | — |
| K14 | Closure rules; full reversal; waiver | `b7e1c2b`, extended by K21 | Yes | Yes | Yes | K14 waivers replay unchanged |
| K15 | Security consolidation | `7b2d312` | Yes (PG) | Yes | Yes (re-run below) | Oracle-side controls not executed |
| K16 | Unified release candidate | RC #91 | **Application code integrated** (108 hunks); Oracle-lab modules isolated | Yes (typecheck, lint, build, Oracle contract) | Yes on PG (unit 426/0 failed, API 106/1, journey, browser via parity proxy 27/15/0, HTTPS completion 2) | **Oracle runtime PENDING**; Oracle-lab modules lack K05–K22 |
| K17 | Governance assessment | `K17-GOVERNANCE-ASSESSMENT.md` | Yes | n/a | n/a | — |
| K18 | Protect `main`/`phase1` | `ci/branch-protection-*.json` | **Prepared** (owner applies) | JSON parsed | n/a | Not applied: admin action. Owner must decide the single-maintainer review count |
| K19 | Stacked-PR CI, concurrency, quota/cost review | `ci/staylink-stacked-pr.yml`, `ci/K18-K20-CI-GOVERNANCE-PLAN.md` | **Prepared, not active** | YAML parsed (3 jobs); no `pull_request_target`, no secrets, read-only token | Job commands executed locally | Quota **unverifiable** from this session (billing endpoints refused); no run started |
| K20 | Private repo after impact review | Plan §5 | Impact review written | n/a | n/a | Visibility unchanged. Private on a free plan may lose branch protection and push protection |
| K21 | Recollection mandatory before Complete Release; waiver only by authorised financial officer (synthetic role) | `916fabb`; migration `202612160010` | Yes (PG); Oracle DDL 014 | Yes | Yes (API journey, DB guards, concurrency race, revocation rollback, upgrade from `da092e8`, replay, restore) | Waiver approver `PEGAWAI_KEWANGAN_KANAN` (synthetic, configurable); formal delegation pending. No real payment |
| K22 | 4th+ reopen approved by Director/delegate; requester ≠ reviewer ≠ approver | `916fabb` | Yes (PG) | Yes | Yes (reopen tests 12, journey incl. Director revocation rollback) | `PENGARAH_BANGUNAN` synthetic role; no legal delegation |
| K23 | Oracle Free first; 19c SE2 via JTIK; CI cost approval | `ORACLE-HANDOVER.md` §7 | Investigation + handover | Oracle DDL 014 static | **Oracle not executed** | No Oracle daemon or registry access in this environment; nothing paid |

## 3. K21 and K22 controls (implemented)

**K21 recollection and waiver**

- Original receipts and reversals are preserved. Recollection is an append-only event table:
  - ISSUED by PPSK;
  - SETTLED or CANCELLED by a different KEWANGAN officer;
  - CANCELLED requires a reason.
- Amounts are integer sen, partial or full, never above the outstanding amount (reversed − settled). The DB trigger blocks over-collection, a second open obligation per stage, a settler equal to the issuer, a mismatch with the ISSUED row, UPDATE, DELETE and TRUNCATE.
- Requests are idempotent by recollection ID. A conflicting retry returns 409. A concurrent issue race gives one 200 and one 409.
- An obligation expires after 14 days; settling after expiry returns 409. There is no new invoice and no duplicate settlement.
- Closure is blocked while a recollection is open or a full reversal is unresolved. It is allowed after a full recollection or an approved waiver. The closure record keeps `recollectedSen`.
- Waiver: PROPOSED (PPSK) → REVIEWED (KEWANGAN, who may also reject) → APPROVED/REJECTED by the configured approver (`STAYLINK_SYNTHETIC_WAIVER_APPROVER_ROLE`: `PEGAWAI_KEWANGAN_KANAN` by default, or `PENGARAH_BANGUNAN`). Three distinct officers are required. No waiver can be proposed while a recollection is open.
- Authority is rechecked at database time after each write (MFA, appointment, district). A revocation during the request rolls the request back (403).
- A post-closure refund still does not reopen the case.
- Reporting: the CSV adds `waivedSen,recollectedSen,outstandingSen`. The register counts recollections and waivers. The authority queue lists waivers awaiting a decision.

**K22 exceptional reopen**

- The 4th and later requests need a written justification.
- REKOD makes an independent review (support or oppose; advisory). The approver role then decides (`STAYLINK_SYNTHETIC_REOPEN_EXCEPTION_ROLE`: `PENGARAH_BANGUNAN` by default, or `PEGAWAI_PENANDATANGAN`).
- Requester, reviewer and approver must be three different officers. Self-approval returns 403, and so does a repeat review.
- MFA, appointment and district scope are checked at database time. A Director revoked mid-request → 403 with rollback.
- History is immutable and records each role. Pre-K22 decisions replay unchanged.
- The dashboard has an authority queue, and the register counts `exceptionalReviewed`.

## 4. F-01–F-18 (status at the PR #90 head)

| F | Status | Change under this directive |
| --- | --- | --- |
| F-01, F-04–F-09, F-11, F-13, F-16, F-17 | Done | F-10 and F-17 extended by K21/K22 |
| F-02 | **Done on RC (PG); Oracle runtime pending** | 108 hunks resolved; RC verified on PG |
| F-03 | Done on RC | — |
| F-10 | Done | K21 recollection added |
| F-12 | Done (no automated test) | — |
| F-14 | **Open (owner)** | The staged workflow has no Oracle job; an Oracle Free job needs a separate cost estimate (K23) |
| F-15 | **Open (owner)** | Protection payloads staged (K18) |
| F-18 | **Partially refactored** | `Dashboard.tsx` 1,746 → 1,250 lines: `AdminUsersAreas.tsx` and `DashboardCommon.tsx` extracted from regions the RC does not touch. Merged into the RC without conflicts |

## 5. PostgreSQL / Oracle parity

| Module | PG (PR #90 / RC) | Oracle DDL | Oracle runtime |
| --- | --- | --- | --- |
| Auth / MFA / staff authority | K15 | 001–013 | PENDING |
| Drafts, documents, premises | Yes | Yes | PENDING |
| Review / SLA (K07) | Yes | n/a | Oracle-lab uses the rolling rule |
| Decisions (K03/K04) | Yes | Audit journal | Oracle-lab lacks them |
| Transfers (U14/K10) | Yes | **None** | — |
| BKT attachments | Yes | **014** (static) | Adapter missing |
| Invoice versions (K11) | Yes | **014** (static) | Adapter missing |
| Waivers (K14/K21) | Yes | Audit journal (no DDL) | Oracle-lab lacks them |
| Recollections (K21) | Yes | **014** (static) | Adapter missing |
| Records / reopen (K12/K13/K22) | Yes | 013 links | Oracle-lab lacks them |
| Outbox / reminders | Unified | Yes | PENDING |

## 6. Test evidence (executed 2026-12-15, local container)

| Suite | PR #90 (`ca61a25`–`2c54985`) | RC (`0a2f85d`) |
| --- | --- | --- |
| typecheck / lint / build | Pass | Pass |
| Unit (`--exclude tests/api.test.ts`) | 401 passed, 3 skipped | 426 passed, 82 skipped, 0 failed |
| PG API (fresh DB) | 106 passed, 1 skipped | 106 passed, 1 skipped |
| Completion journey (16-account kit) | Passed | Passed |
| Reopen tests (K13/K22) | 12 passed | (in unit) |
| Browser (all specs) | 27 passed, 6 skipped (first run: 1 failure in `portal.spec.ts:929`, not reproduced on rerun; recorded as flaky) | Parity proxy: 27 passed, 15 skipped. Plain harness: 6 rate-limit failures (see K16 §3a) |
| HTTPS demo / personal (TLS stand-in) | 5 / 1 passed (first attempt collided on ports from an aborted run; rerun clean) | Not run |
| HTTPS completion | 2 passed | 2 passed |
| P0 delegation privilege lab (incl. K21 grants) | 1 passed; API role INSERT yes / UPDATE no / DELETE no on recollections | — |
| Outbox role lab | 1 passed | earlier pass |
| K21 upgrade from populated `da092e8` | Checksums unchanged; data counts unchanged; replay of 10 cases 0 failures; guard exercise as designed; restore matches (`evidence/k21-upgrade-from-da092e8.txt`) | — |
| `npm audit` | 0 vulnerabilities | — |
| GitHub CI | **0 checks** (stacked PR) | **0 checks** |
| Oracle | **Not executed** | **Not executed** (014 static only) |
| Real Nginx / Mailpit | **Not executed** (stand-ins) | Not executed |
| Mixed-workload performance | **Not executed** beyond concurrency tests (no load harness; none added) | Not executed |

## 7. Remaining blockers before Complete Release

1. **Oracle runtime**: no Oracle execution. Oracle-lab modules lack K05–K22. 014 needs live tests, adapters, grants and restore ordering.
2. **GitHub CI**: stacked PRs have no checks. The staged workflow awaits the owner's quota and cost decision.
3. **Branch protection** is not applied (owner).
4. **Formal delegations**: the financial waiver authority (K21) and the Building Director exceptional-reopen authority (K22) are synthetic roles until MBSP issues formal instruments.
5. **Independent verification** by Team 3 / JTIK and a manual UAT walkthrough are not done.
6. **Real Nginx/Mailpit and load testing** are not executed.

## 8. Owner decisions

1. Apply branch protection (K18). Choose the review count for a single-maintainer repository.
2. Activate the stacked-PR workflow after confirming Actions quota (K19). Browser jobs on the RC need the parity proxy.
3. Repository visibility (K20): plan and cost consequences in the CI plan §5.
4. Issue formal financial and Director delegations (K21/K22) and map them to the configurable roles.
5. Oracle Free CI job budget and the JTIK 19c SE2 acceptance schedule (K23).

## 9. Handover

- **Team 1/2:**
  - continue from RC #91;
  - port K05–K22 into the Oracle-lab modules;
  - write the 014 adapters, grants, restore ordering and live tests;
  - add an Oracle transfer table;
  - follow `ORACLE-HANDOVER.md` §7 and RC `K16-UNIFIED-RELEASE-CANDIDATE.md` §3a.
- **Team 3:** independently verify:
  - the K21 DB guards and the rollback on revocation;
  - K22 separation of duties;
  - K15;
  - the staged CI security properties.

  Team 4 does not self-certify.
- **JTIK:**
  - Oracle 19c SE2 acceptance environment;
  - real Nginx/Mailpit host;
  - network access for Oracle Free images in CI, if approved.

## Oracle Parity Completion Directive (PR #91 at `1322e82`)

Full record: `docs/team4/ORACLE-PARITY-COMPLETION.md` on PR #91.

| Item | Status |
|---|---|
| §2 K05–K22 on Oracle (SLA, correction/re-endorsement, SKB/Tangguh, K10 transfers, BKT, invoice versions, waivers, recollection, Records register, ordinary/exceptional reopen, Finance/Records separation, Director/senior-finance queues, dashboard/reports, outbox/notifications) | Implemented once in provider-neutral modules; Oracle lab app serves the RC routes; Oracle migrations 015/016 (additive) |
| §3 Security on Oracle mutations | DB-time K15 authority, MFA, district, session, SoD, atomic rollback, append-only history (privileges + triggers), least privilege; FA-02 and P0 suites pass on both providers |
| §4 Oracle Free | Executed: 23.26.4 `latest-lite`, two registry hosts, loopback only, no cost |
| §5 Verification | PG unchanged green (unit 426/0, API 106/1, journey 1, browser 27/15/0); PG+Oracle contracts and Oracle HTTP journey 93/0; audit 0; 82 skips classified; flaky test root-caused and fixed (limiter unchanged); performance measured (lab only) |
| §6 CI | Staged workflow and protection payloads unchanged and not activated |
| §7 Personal Demo | 16-account package maintained; scenarios rehearsed as automated journeys on both providers; human UI rehearsal not performed |
| Findings for review | F-P1 PG outbox `notifiedAt` grant vs test; F-P2 old completion-parity fixture; F-P3 Oracle READ COMMITTED for reports |

Personal Demo: DEFERRED. Complete Release: NO-GO. Go Live: NO-GO. Independent verification remains mandatory.
