# STAYLink MBSP — Team 4 policy designs (Priority 2)

Status: **design only. Nothing in this document is active.** Each item needs an
owner decision before implementation. Current behaviour is described so the
designs can be checked against the code on branch `claude/quirky-einstein-8ng0yy`.

Constraints common to every item:

- No schema migration is proposed without task-specific owner approval. Where a
  design needs a table, it is written as a migration *proposal*, not a migration.
- Audit logging, database-time authority checks (`assertStaffAuthority` with
  `clock_timestamp()`), MFA, segregation of duties and atomic rollback stay
  mandatory for every new mutation.
- Event journals already written (`audit_logs`, `synthetic_financial_entries`,
  `synthetic_case_transfers`) must remain replayable. New rules are gated with
  `!replay`, as the K03/K04/K06 rules are today.
- Fees and MBSPPay remain mock-only (stage-1 mock ledger). No design here
  creates a real transaction.

---

## P2-1 Registered-case district transfers

**Current behaviour (unchanged).** `apps/api/src/synthetic-case-transfers.ts`
refuses a transfer once the case is `REGISTERED` (409 "Serahan berdaftar kekal
di bawah proses rasmi latihan."). A transfer accepted *before* registration is
followed by every downstream stage through `caseDistrict()` /
`effectiveCaseDistrict` (the newest ACCEPTED transfer on the draft lineage).
A moved case is registered by the source district's baseline PPSK.
Downstream acceptance is tested in `tests/synthetic-completion-api.test.ts`
(commit 1700470) and `tests/api.test.ts`.

**Design.**

1. New command `REQUEST_REGISTERED_TRANSFER` (source PPSK) and
   `ACCEPT_REGISTERED_TRANSFER` (target PPSK). It needs a *different* person
   from the requester and an active MFA session.
2. Preconditions, checked at database time inside the same transaction:
   - no PENDING financial adjustment;
   - no unsigned decision in `RETURNED` or `AMENDED` state;
   - no open SLA referral (technical referral not answered);
   - the case is not closed. A closed case uses the records reopen flow instead.
3. Effects:
   - a row in `synthetic_case_transfers` with a new `phase='REGISTERED'` column (migration proposal);
   - the SLA clock is not reset;
   - pending technical referrals stay with the original departments;
   - invoice ownership moves with the case, but already-issued invoices keep the issuing district in their journal row.
4. Replay: transfers recorded before the change have no `phase` column value. Treat NULL as `PRE_REGISTRATION`.

**Acceptance criteria.**

- AC1-1: Before owner approval, a registered transfer request still returns 409. There is an existing test.
- AC1-2: After approval, a pending adjustment blocks the request (409), and nothing is written.
- AC1-3: Requester = acceptor gives 403. An expired or revoked target assignment gives 403/404 at acceptance, with full rollback.
- AC1-4: After acceptance, the source PPSK, Finance and Records get 404 and the target ones proceed. This mirrors the 1700470 test.
- AC1-5: The SLA deadline is identical before and after the transfer.
- AC1-6: Replay of pre-change journals gives an identical `caseDistrict()`.

## P2-2 Durable append-only invoice reissuance records

**Current behaviour (K05, active).**

- Void and reissue are audit events: `SYNTHETIC_PORTAL_INVOICE_VOIDED` and a new `_ISSUED` carrying `reissueOf`.
- `synthetic_financial_entries` keeps `UNIQUE(submissionId, stage, event)`, so only the *original* INVOICE row is journalled.
- A receipt for a reissued invoice references it through `reissueOf`.
- The chain is limited to `maxMockReissues = 5` and validated by `legacyFirstPayment`.

**Design.**

- Migration proposal for an append-only `synthetic_invoice_versions` table. Columns:
  - `submission_id`, `stage`, `sequence` (1..6), `invoice_no`, `amount_sen`;
  - `issued_at`, `voided_at`, `void_reason`, `issued_by`, `voided_by`;
  - `reissue_of` (FK to the same table).
- Constraints:
  - `UNIQUE(submission_id, stage, sequence)`;
  - a partial unique index permitting one un-voided row per stage;
  - BEFORE UPDATE/DELETE/TRUNCATE guards that allow only the single `voided_at`/`voided_by`/`void_reason` transition from NULL (same pattern as `202611300011_case_transfer_history_guard`).
- Backfill from the audit journal. The audit events remain the source of truth for replay. The table is a projection checked by the reconciliation job (`reconcileSyntheticLedger`).

**Acceptance criteria.**

- AC2-1: Every VOIDED/ISSUED audit pair has exactly one row. Reconciliation reports zero drift on the demo journey.
- AC2-2: An UPDATE of amount, or a DELETE, is refused by the trigger.
- AC2-3: A second un-voided invoice for the same stage is refused by the index, even under concurrent requests (one 200, one 409).
- AC2-4: A settlement against a voided sequence gives 409, and no receipt row is written.
- AC2-5: Backfill is idempotent, and journals without reissues produce one row per stage.

## P2-3 Records register ownership

**Current behaviour.**

- K06 gives REKOD the CLOSE command only.
- The closed-case register (`/completion/:id/records`) is operated by PPSK (PLACE_HOLD, RELEASE_HOLD, REQUEST_REOPEN).
- PIC_KAWASAN approves or rejects reopen requests (`recordsOfficer()` in `synthetic-portal-completion.ts`).

**Design (owner choice needed: A or B).**

- Option A — REKOD owns the register: PLACE_HOLD, RELEASE_HOLD and the reopen *decision*. PPSK keeps REQUEST_REOPEN. PIC loses the approval right.
- Option B — keep PPSK holds; REKOD replaces PIC as the reopen approver.

In both options:

- the requester can never approve their own reopen request (already enforced: `requestedBy !== officer`);
- a legal hold blocks APPROVE_REOPEN (already enforced);
- register events written by PPSK/PIC before the change stay valid on replay, using a legacy role map like `completionEventRole`.

**Acceptance criteria.**

- AC3-1: Under the chosen option, each non-owner role gets 403/404 for each register action.
- AC3-2: Pre-change journals replay with the same `reopenStatus`, `legalHold` and `successorDraftId`.
- AC3-3: Final-gate revocation of the owner during a register write gives 403 and no event, mirroring the `team4_records_revoke` test.

## P2-4 Reopen request limits and exceptional approval

**Current behaviour (F-17, active).**

- `maxReopenRequests = 3` per closed case.
- A request is outstanding while PENDING or APPROVED.
- `reopenRequestsExhausted` hides REQUEST_REOPEN.

**Design.**

- A fourth and later request needs `EXCEPTIONAL_REOPEN`. It is requested by PPSK with a reason of at least 30 characters and approved by a *second-line* officer, for example the PEGAWAI_PENANDATANGAN (owner to confirm).
- Every exceptional approval is counted on the dashboard.
- Optional cool-down: no new request within 7 calendar days of the last REJECT. The same 23:59 MYT day-end convention as K07 applies.

**Acceptance criteria.**

- AC4-1: Requests 1–3 behave as today. The 4th ordinary request gives 409. There is an existing test (F-17).
- AC4-2: An exceptional request without a second-line approver role gives 403. A self-approval gives 403.
- AC4-3: The cool-down boundary is tested at 23:59:59 and 00:00:00 MYT.
- AC4-4: Exceptional events replay, and the count shown equals the count of audit events.

## P2-5 Financial adjustment resolution and closure eligibility

**Current behaviour (active since b8e026a).**

- CLOSE is refused (409) while any adjustment is REQUESTED or REVIEWED (`syntheticPaymentStanding(...).pending`).
- A REJECTED or APPROVED adjustment no longer blocks closure. Earlier, an approved reversal blocked CLOSE permanently, because a settled stage cannot be collected again.
- KEWANGAN reviews; PPSK approves or rejects; Records/Finance cannot approve or reject. Tests cover this in `tests/synthetic-completion-api.test.ts`.

**Design for approved reversals.** Owner decision needed.

- Approved REFUND/REVERSAL of part of a stage: the case may close. The closure record carries `netSettledSen` and `reversedSen` (already exposed by the balance view).
- Approved reversal of an *entire* stage: CLOSE is refused until either
  - a new mock invoice for the reversed amount is issued and settled (this reuses P2-2 sequences), or
  - the PPSK records a `WAIVE_REVERSED_BALANCE` decision with a reason, counter-signed by KEWANGAN.
- Post-closure refunds (K08) remain allowed and do not reopen the case.

**Acceptance criteria.**

- AC5-1: Pending blocks, rejected does not, and a partial approved reversal does not. Implemented and tested at b8e026a.
- AC5-2: After approval, a full-stage reversal blocks CLOSE until re-collection or a counter-signed waiver.
- AC5-3: A waiver needs two different people (PPSK + KEWANGAN). A self-countersign gives 403.
- AC5-4: Closure metadata records net and reversed amounts that equal the ledger reconciliation.
- AC5-5: Journals closed before the change replay as closed.
