# STAYLink MBSP: Team 4 remediation matrix (F-01 to F-18)

- Baseline: PR #87 at `101e68b` (owner decision K01).
- Branch: `claude/quirky-einstein-8ng0yy`. This is the dedicated Team 4 branch. The suggested name `team4/functional-readiness-remediation` could not be used, because this session may push only to its assigned branch.
- Decisions: K01–K09, as approved in Issue #68 comment 7720899362.
- Data: synthetic only.
- Not done: no merge, no deployment, and no change to schema or migrations.

Status legend:

- **Done**: implemented, with automated tests that Team 4 executed and that passed.
- **Done (no auto test)**: implemented, but no automated test exercises it.
- **Partial**: some of the gap remains (see notes).
- **Open**: not implemented.
- **Analysis**: documented in `PHASE-C-INTEGRATION.md`.

| ID | Sev | Finding | Decision | Change (commit) | Tests | Status |
| --- | --- | --- | --- | --- | --- | --- |
| F-01 | High | An unsigned JK decision cannot be returned or corrected | K04 | `RETURN_DECISION` (signatory) and `AMEND_DECISION` (JK). A substantive change (outcome, SKB date or Tangguh date) requires `ENDORSE_DECISION` before `SIGN`. A wording-only fix keeps the endorsement. SKB clock is kept from the original approval (`d765600`) | `team4-completion-remediation.test.ts` (K04 block); HTTP steps in `synthetic-completion-api.test.ts` (403/200/409 sequence) | Done |
| F-02 | High | No single release candidate (PG and Oracle lines) | K01 | Integration strategy and parity matrix | — | Analysis |
| F-03 | High | Six duplicate `CREATE FUNCTION`s across migrations | K01 | Forward `CREATE OR REPLACE` reconcile plan. No history rewrite | — | Analysis |
| F-04 | Med | An expired first invoice is a dead end | K05 | `VOID` (reason required, expired and unsettled only) followed by reissue. Late callbacks for a voided invoice are refused. A second stage-1 payment is refused (`DUPLICATE_PAYMENT`). History is append-only in the audit log. The journal keeps the original INVOICE row and accepts the receipt of a verified reissue (`2b30a82`) | `team4-invoice-reissue.test.ts` (6); `api.test.ts` billing journey (void, reissue, late callback, journal rows) | Done |
| F-05 | Med | SKB and Tangguh have no exit path | K03 | The JK must set the Tangguh period. An expired SKB or Tangguh is listed and referred to an officer (`REFER_EXPIRED`) and never closed automatically. The JK then makes a fresh decision. SKB stays capped at six months from the original approval (`d765600`) | `team4-completion-remediation.test.ts` (K03 block) | Done |
| F-06 | Med | A returned technical comment shows as "no comment received" | — | KP comment status is RECEIVED, RETURNED or NOT_RECEIVED. A returned comment is recorded as returned (`d765600`) | `team4-completion-remediation.test.ts` | Done |
| F-07 | Med | Dashboard totals cover only the 50 newest cases | — | Totals replay every eligible case up to 2,000 and flag `complete=false` beyond that. The list stays at 50 (`3bc9562`) | Completion journey (`summary`, CSV `lengkap`) | Done. There is no volume test with more than 50 cases; UAT U17 covers it |
| F-08 | Med | The REREFER guard could never fire | — | Guard is `papers !== letters` on live commands; replay keeps the legacy rule (`d765600`) | `team4-completion-remediation.test.ts` | Done |
| F-09 | Med | No Finance or Records role, so PPSK bills, collects and closes | K06 | New roles KEWANGAN and REKOD. PPSK issues. Finance settles and voids stage 1 and settles stage 2. Records closes. For adjustments, Finance reviews and PPSK approves. Pre-K06 journals still replay (`7e51841`) | Completion journey (PPSK 403/404 then Finance/Records 200); unit suites | Done. The records register (hold, reopen request) remains with PPSK, and reopen approval with PIC |
| F-10 | Med | Reversals do not feed back into the workflow | K08 | An unresolved (REQUESTED or REVIEWED) adjustment blocks CLOSE until KEWANGAN reviews and PPSK decides. Rejected and approved adjustments no longer block it: the earlier rule that an approved reversal blocked REFER, RECEIVE_BKT and CLOSE left a permanent dead end, because a settled stage cannot be collected again (narrowed in `b8e026a`). A post-closure refund leaves the case closed (`7e51841`) | Completion journey: pending and reviewed adjustment → CLOSE 409; Records REJECT 403, Finance APPROVE 403, PPSK REJECT resolves; approved partial REFUND → balance `reversedSen` 100; final-gate rollback (`b8e026a`) | Done for pending-blocks-closure. The effect of an approved full reversal is owner design P2-5 (`POLICY-DESIGNS.md`) |
| F-11 | Med | The UI contradicts working features | — | Tiles and notices describe the training flows when training is enabled, and the landing notice says the flows are simulations (`f6aeaed`) | Build only. Browser suites were **not run** (no Docker or Mailpit here) | Done (no auto test). The disabled "Hantar Permohonan (belum tersedia)" button is kept deliberately, because official submission is NO-GO |
| F-12 | Med | Panels vanish on 401, 403 and 404; requestId is dropped | — | 401 shows "sign in again". 403 explains the role. A 5xx shows the server requestId. A 404 still hides the panel (feature off or not assigned) (`f6aeaed`) | Build only | Done (no auto test) |
| F-13 | Med | Docs contradict the code | — | `HANDOVER-STATUS.md` states the current capability and lists each stale statement. Dated banners were added to four `docs/ict-handover` pages outside the Oracle conflict set. The two pages in the conflict set are listed for the integration team, not edited | — | Done (two conflict-set pages deferred to integration) |
| F-14 | Med | Oracle CI runs no database | K01 | CI parity step in the Phase C plan | — | Analysis |
| F-15 | Med | Unprotected branches; weekly audit failing | K02 | Owner action required. Not changed by Team 4 | — | Open (owner) |
| F-16 | Low | "Overdue" never clears after the KP | K07 | Overdue clears once the KP is submitted, in the shared consolidation and the analytics SQL (`d765600`) | `team4-completion-remediation.test.ts` | Done |
| F-17 | Low | One reopen per case lifetime | — | After a rejection a new request is allowed, up to three. Pending or approved requests still block. Retention no longer treats a rejected request as pending (`f6aeaed`) | `synthetic-record-reopen.test.ts` | Done |
| F-18 | Low | Maintainability (`Dashboard.tsx` size, `any`, tabs) | — | Reviewed: 1,742 lines, about 20 `any`, 925 tab-indented lines; no correctness or security defect. Not refactored, because the file is in the Oracle conflict set. A four-step post-integration plan is in `HANDOVER-STATUS.md` §3 | — | Reviewed; refactor deferred until after integration |

## Other Phase B items

| Item | Decision | Change | Status |
| --- | --- | --- | --- |
| Downstream of a cross-district transfer | — | The completion queue, case locks and the Finance lock follow the newest **accepted** transfer district (`effectiveCaseDistrict`). Previously they used the submitted district (`f6aeaed`) | Done. Assertion added in the `api.test.ts` transfer test. Transfer of already-registered cases is still refused and needs an owner rule |
| Seven-day SLA ending 23:59 MYT | K07 | See the convention below (`d765600`) | Done |

## K07: SLA start-date convention (explicit)

- **Clock.** Malaysia time (UTC+8, no daylight saving).
- **Day 0** is the calendar day on which the referral (`REFER` or `REREFER`) is recorded, whatever the time of day.
- **Day 1** is the next calendar day. Weekends and public holidays count, because these are calendar days.
- **Deadline.** 23:59:59.999 MYT at the end of day 7. In code: `technicalReferralDeadline(t) = startOfMalaysiaDay(t) + 8 days − 1 ms`.
- **Example.** A referral at 16:30 MYT on Monday 7 Dec 2026 is due by 23:59:59.999 MYT on Monday 14 Dec 2026. A comment at 23:59:59 on the 14th is on time. From 00:00 on Tuesday 15 Dec the referral is overdue.
- **Overdue test**, as used in reports: the referral was recorded before `startOfMalaysiaDay(now) − 7 days`.
- **Re-referral** starts a new clock from its own day 0.
- **Clearing.** Overdue clears when the KP is submitted (F-16) or the case is closed.

## Verification executed by Team 4

All of the following were run locally against PostgreSQL 16. The final commit of this branch was checked with:

| Check | Result |
| --- | --- |
| `npm run typecheck` | pass |
| `npm run lint` | pass |
| `npm run build` | pass |
| `npx vitest run --exclude tests/api.test.ts` | 389 passed, 3 skipped |
| `tests/api.test.ts` (PG API, fresh DB) | 106 passed, 1 skipped |
| Completion journey (`tests/synthetic-completion-api.test.ts`, 13-account kit) | 1 passed |
| Playwright browser, demo and personal suites | **not run** (Docker and Mailpit unavailable in this environment) |

No CI ran on this branch. The workflow push triggers list only named branches.

## Risks and assumptions

- **K06 enforcement.** Segregation is enforced where the Completion sandbox is configured (six appointments). On hosts without it, stage-1 settlement stays with PPSK, as before.
- **Reissue in the journal.** A reissued invoice is recorded only in the audit log. The financial journal keeps one INVOICE row per stage because of the existing unique constraint. A per-invoice journal row would need a migration, which requires owner approval.
- **Transfer district.** A case transferred out of the configured Completion district leaves that district's Completion queue. Only one Completion district exists per sandbox.
