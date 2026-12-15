# STAYLink MBSP — Team 4 handover status (F-13, F-18, K01–K09 review)

**STAYLink MBSP · Digital Services, Practical Solutions** · Personal Demo **DEFERRED** · Complete Release **NO-GO** · Go Live **NO-GO**

Branch `claude/quirky-einstein-8ng0yy` (Draft PR #90), built on `101e68b`. This file is the current statement of what the Team 4 branch does. Where an older `docs/ict-handover/*` page disagrees with it, this file and the code win. Each such page now carries a dated banner pointing here. `STAYLINK-DEVELOPMENT-STATUS.md` and `STAYLINK-OWNER-DECISIONS-CORE.md` were **not** edited, because they are in the 51-file Oracle conflict set (Phase C §1); their corrections are listed in §2 for the integration team.

## 1. Current capability on the Team 4 branch (synthetic only)

| Area | State | Where |
| --- | --- | --- |
| Technical referral, department comments, KP, 7-day SLA ending 23:59 MYT (K07) | Built for training | `packages/shared/src/synthetic-completion.ts`, `synthetic-portal-completion.ts` |
| SK / SKB / Tangguh / Tolak per unit and floor; SKB ≤ 6 months from the original approval; Tangguh period set by the JK; expiry referral, never auto-closed (K03) | Built for training | same |
| Return, amend and re-endorse an unsigned decision (K04) | Built for training | same |
| LATIHAN decision letters, partial and supplemental | Built for training | `synthetic-portal-completion.ts` |
| Stage-1 mock invoice, void and reissue of an expired unsettled invoice, duplicate-payment guard (K05) | Built for training; mock only | `synthetic-billing.ts`, `synthetic-portal-billing.ts` |
| Finance (KEWANGAN) and Records (REKOD) roles (K06) | PPSK issues; Finance settles and voids stage 1, settles stage 2 and reviews adjustments; Records closes | `synthetic-finance-officer.ts` |
| Closure eligibility (F-10) | CLOSE refused while an adjustment is REQUESTED or REVIEWED. Approved and rejected adjustments do not block it. The effect of an approved reversal is a pending owner design (P2-5) | `synthetic-portal-completion.ts` |
| Post-closure refund (K08) | Allowed; the case stays closed and no reopen is created | `synthetic-financial-adjustments.ts` |
| Records register: hold, release, reopen request (PPSK); approve or reject (PIC); up to 3 requests (F-17) | Built for training. Ownership is an open design (P2-3) | `synthetic-record-overlay.ts` |
| Completion journal limit | **5,000 events and 8 MiB** (`completionHistoryLimit`, `completionHistoryByteLimit`). Older pages cite 500 | `packages/shared/src/synthetic-completion.ts` |
| District transfer | Before registration only. Later stages follow the accepted district (`caseDistrict`) | `synthetic-case-transfers.ts`, `synthetic-review-routing.ts` |

## 2. Statements in `docs/ict-handover` that are out of date

| Page | Statement | Correct statement |
| --- | --- | --- |
| `PERSONAL-DEMO-GUIDE.md` (Batasan penerimaan) | SK/SKB/Tangguh/Tolak, technical referral, letters and closure "are not yet available" | Available for training on the Team 4 branch (§1). Personal Demo remains DEFERRED |
| `PERSONAL-DEMO-COMPLETENESS.md` | Referral, SK/SKB/Tangguh/Tolak, letters, closure "not built" | As above. The page was written against PR #65 |
| `STAYLINK-SYSTEM-ACCEPTANCE-MATRIX.md` (closure row and "Had 500" row) | History limited to 500 events | 5,000 events and 8 MiB in code; segment replay is tested in `STAYLINK-FEATURE-COMPLETION.md` row F |
| `ISSUE68-FUNCTIONAL-DEVELOPMENT.md` (Completion history limit) | 499/500/501 | Superseded by 5,000 events and 8 MiB |
| `STAYLINK-DEVELOPMENT-STATUS.md` rows 19, 58, 64 (**not edited**, conflict set) | 499/500/501 limit; reopen approval blocked | 5,000 / 8 MiB; reopen approve/reject is built for training (P2-3/P2-4 cover policy) |
| `STAYLINK-OWNER-DECISIONS-CORE.md` (**not edited**, conflict set) | Pre-K01–K09 decision text | K01–K09 approved in Issue #68 comment 7720899362; see `REMEDIATION-MATRIX.md` |

## 3. F-18 review: dashboard maintainability

Measured on this branch:

- `apps/web/src/Dashboard.tsx` has 1,742 lines, 17 top-level components, about 20 `any` annotations (form handlers, `catch (e: any)`, query rows) and 925 tab-indented lines.
- Team 4 changed it by +20/−4 lines only (`trainingModuleHints`, the roles list).

**Decision: no refactor now.** `Dashboard.tsx` is one of the five conflicted web files between the PG and Oracle lines. Splitting it before integration would turn a hunk-level conflict into a file-level rewrite on both sides. It would also add risk without changing behaviour. Nothing found is a correctness or security defect: `any` covers typed API responses at runtime, and authorization is server-side.

Plan after the integration branch lands (Phase C step 5):

1. Move each panel (`Mfa`, notifications, companies, area assignments, staff tools) into its own file, with no logic change. Keep the existing e2e selectors.
2. Replace `any` with the response types already exported by `apps/web/src/api.ts` and `packages/shared`. Replace `catch (e: any)` with `ApiError` narrowing.
3. Run Prettier on the split files only, to remove the tab and space mix.
4. Gate: typecheck, lint, the `browser` e2e suite, and before-and-after screenshots.

## 4. K01–K09 review of the demo package (`DEMO-PACKAGE.md`)

| Decision | Requirement (summary) | Package and code | Finding |
| --- | --- | --- | --- |
| K01 | PR #87 is the functional baseline; Oracle is the controlled candidate | Branch built on `101e68b`; Oracle handover in `ORACLE-HANDOVER.md` | Met. The demo package runs the PG line only and says so |
| K02 | Owner controls merge and branch protection | Not changed by Team 4 | Owner action (F-15) |
| K03 | SKB ≤ 6 months; Tangguh period by JK; expiry referral, no auto-close | Script step 8–9; tests (lifecycle to closure, `5d63722`) | Met |
| K04 | Return, amend and re-endorse an unsigned decision | Script step 8; tests | Met |
| K05 | Void and reissue an expired invoice; no duplicate payment | Script step 4; tests | Met |
| K06 | Separate Finance and Records | Script steps 4, 10, 11; authz tests (`b8e026a`) | Met. **Added to step 10:** CLOSE is refused while an adjustment is pending |
| K07 | SLA ends 23:59 MYT on calendar day 7 | Script step 5; tests | Met |
| K08 | Refunds feed back; post-closure refund keeps the case closed | Script step 11 | Met for post-closure. Pre-closure feedback is now "pending blocks closure"; approved reversals are owner design P2-5 |
| K09 | ≥ 11 accounts, isolated demo host only, JTIK for the official host | 13 accounts, kit preflight `PREFLIGHT_OK` | Met |

**Gap found and documented (not a code change).** Step 13 (district transfer) is limited on a single-district demo host. The Completion sandbox is bound to one district (`STAYLINK_SYNTHETIC_DISTRICT=SPU`). So a case transferred to SPT can be reviewed by `pic-spt` and registered by the source PPSK, but its later stages (invoice, referral, closure) are reachable only from an SPT-configured host. The SPU host correctly refuses them; this is covered by the test in `1700470`/`2b76b6e`. `DEMO-PACKAGE.md` step 13 now says so.

## 5. Browser and e-mail evidence

See `local-rehearsal/README.md`. All six CI browser suites ran locally and passed. HTTPS runs used a **TLS stand-in** instead of the Nginx container, and e-mail steps used an **SMTP stand-in** instead of Mailpit. Neither is CI evidence. Real Mailpit delivery and the real Nginx config remain proven only by the CI jobs.

## 6. Master Development Directive update (2026-12-15)

- Accounts: 14 (`ppsk-spt` added for K10). Demo script extended for K10–K14: [`DEMO-PACKAGE.md`](DEMO-PACKAGE.md); Bahasa Melayu guide: [`PANDUAN-DEMO-TEAM4.md`](PANDUAN-DEMO-TEAM4.md).
- The §4 gap (single-district host) now has a two-instance rehearsal design (`DEMO-PACKAGE.md` §4), executed automatically by the journey test; not yet rehearsed manually.
- Browser suites executed at `97e8743` with TLS/SMTP stand-ins: `evidence/phase-d-browser-97e8743.txt`.
- Consolidated status: [`MASTER-DIRECTIVE-STATUS.md`](MASTER-DIRECTIVE-STATUS.md); governance: [`K17-GOVERNANCE-ASSESSMENT.md`](K17-GOVERNANCE-ASSESSMENT.md).

## 7. Final Development and Consolidation Directive update (2026-12-15)

See `MASTER-DIRECTIVE-STATUS.md` (K01–K23 matrix, evidence levels, blockers, owner decisions), `ci/K18-K20-CI-GOVERNANCE-PLAN.md`, `ORACLE-HANDOVER.md` §7 (K23) and `evidence/k21-upgrade-from-da092e8.txt`. The demo package and the Malay guide now describe 16 accounts and the K21/K22 scenarios.
