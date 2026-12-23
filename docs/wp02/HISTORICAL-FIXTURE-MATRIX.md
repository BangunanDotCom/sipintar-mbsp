# WP-02 historical fixture matrix

Team 1 engineering coverage for H01–H15. The starting point is PR #94 at `4fb851eda59f9f1fd8045e49de907e629c6d51c1`. The matrix maps each scenario to the Oracle logical-snapshot inventory and cites the existing PostgreSQL or paired test that can produce or verify its history. Oracle names are shown with the common `STL_` prefix omitted.

A populated table demonstrates transport coverage. A historical scenario also needs an assertion on the restored business state or invariants. A denied or rolled-back action should leave the same durable state, except for an audit event where the existing policy calls for one. Security controls and migration history stay in force throughout the rehearsal.

| Fixture | Canonical tables | Fixture and assertions |
| --- | --- | --- |
| H01 Identity and security | `AUTHENTICATION_IDENTITIES`, `SESSIONS`, `MFA_FACTORS`, `RECOVERY_CODES` | `tests/api.test.ts` exercises one-use activation and reset, session revocation, MFA enrollment and recovery. Preserve the activation/reset relationships and expiry, factor bytes, and consumed recovery codes. Use the fixture key privately for any restored-factor check. Verify that expired or consumed evidence stays unusable. |
| H02 Users and appointments | `USERS`, `ROLES`, `PERMISSIONS`, `USER_ROLE_ASSIGNMENTS` | Use the API and paired `tests/staff-mutation-authority.test.ts` data for active, expired, revoked, acting and temporary appointments. Verify role and district bindings, no overlapping appointment on retry, and rollback when authority expires at the final gate. |
| H03 Areas and districts | `DEPARTMENTS`, `DISTRICTS`, `AREAS`, `AREA_ASSIGNMENTS` | Use SPU, SPT and SPS with the assignment and reassignment paths in the API and draft parity tests. Verify assignment history, district scoping, and rejection by the unassigned officer after restoration. |
| H04 Companies and representatives | `COMPANIES`, `COMPANY_REPRESENTATIVES`, `DELEGATION_DOCUMENTS`, `COMPANY_REP_INVITATIONS` | Use `tests/delegation-provider-parity.test.ts` and the API suite for valid mandates, replaced proof, revoked representatives, and acceptance races. Verify the proof-to-representative binding, PDF bytes and digest, and one-time acceptance with the current proof. |
| H05 Applications and corrections | `APPLICATION_DRAFTS`, `SYNTHETIC_SUBMISSIONS` | Use the Issue 24, integrated API and Completion paths for individual and company submissions. Build a chain with multiple corrections. Compare predecessor IDs, draft ownership, versions and frozen facts. Reject a missing predecessor or cross-draft chain. |
| H06 Premises and documents | `APPLICATION_PREMISES`, `PREMISE_FLOORS`, `PREMISE_UNITS`, `PREMISE_UNIT_FLOORS`, `APPLICATION_DOCUMENTS`, `DRAFT_DOCUMENT_SCOPES` | Reuse floor and unit API cases and Issue 24 evidence. Verify that one physical unit linked to multiple floors is still counted once, the unit and floor IDs persist, and scope, digest, version and scan status refer to the same evidence. |
| H07 Technical reviews | `AUDIT_LOGS`, `SYNTHETIC_SUBMISSIONS` | The Completion journey records Planning and Engineering acceptance, SLA timestamps and returned comments. Verify the replayed duty, timestamp ordering and returned-comment state. These events share the Completion audit journal. |
| H08 Decisions and letters | `AUDIT_LOGS`, `SYNTHETIC_SUBMISSIONS`, `TEMPLATE_VERSIONS` | Reuse Completion decision and supplement paths for SK, SKB, deferred, rejected and mixed outcomes. Verify effective decisions per unit/floor, signer separation, document version and reproducible letter contents from the pinned template. Record missing outcome variants individually. |
| H09 BKT and KP | `BKT_ATTACHMENTS`, `BKT_PAPER_ATTACHMENTS`, `AUDIT_LOGS` | The packaged Completion API replaces BKT evidence and seals paper bindings. Compare BLOB bytes, scan verdict, current/superseded versions and the exact paper-version binding. Verify that replaced bytes do not rewrite a historical paper. |
| H10 Finance | `SYNTH_FINANCIAL_ENTRIES`, `SYNTH_FIN_ADJUSTMENTS`, `SYNTHETIC_INVOICE_VERSIONS`, `SYNTH_RECOLLECTIONS` | The packaged Completion and finance contract cases cover void/reissue, refund, dispute, reversal and recollection. Verify cents, posting order, one active invoice per stage, receipt binding, accounting balances and audit/role separation. Scope is simulated finance. |
| H11 Records | `SYNTH_REOPEN_LINKS`, `AUDIT_LOGS`, `SYNTHETIC_SUBMISSIONS` | Reuse the packaged legal-hold, retention and reopening cases. Verify one immutable successor per original, hold and retention history, and independent request/review/approval. Compare archived coverage across the restored link. |
| H12 Transfers | `SYNTH_CASE_TRANSFERS`, `SYNTHETIC_SUBMISSIONS`, `TRAINING_REMINDER_OUTBOX` | Use review contracts and integrated API transfer cases for pending, accepted, rejected and cancelled offers as applicable. Add repeated accepted moves across districts. Verify monotone versions, current ownership and unchanged historical issuing district. |
| H13 Notifications | `NOTIFICATIONS`, `EMAIL_DELIVERY_LOGS`, `TRAINING_REMINDER_OUTBOX` | Reuse the restricted-worker rehearsal and Oracle SKB/Mailpit tests. Verify deduplication key, delivery and lease state, stale-claim rejection, retry after SMTP 421 and suppression of an ambiguous post-DATA retry. Send only to loopback Mailpit fixtures. |
| H14 Configuration | `TEMPLATE_DEFINITIONS`, `TEMPLATE_VERSIONS`, `SYSTEM_CONFIGURATIONS`, `CONFIGURATION_VERSIONS` | Use API template and configuration history cases. Compare scopes, template price/authority boundaries, active version, JSON value and older immutable versions after conversion. |
| H15 Audit | `AUDIT_LOGS` | Reuse API denial/rollback probes and `tests/completion-journal-parity.test.ts`. Verify ordered replay around 499, 500 and 501 and at 5,000, a retained long journal through import/restore, and the absence of writes on rollback. Record the per-target journal size separately from the total table count. |

## Import and restore verification

Use a disposable PostgreSQL database populated through existing tests and three empty, migrated Oracle lab schemas. Point `ORACLE_LAB_POSTGRES_URL` to the loopback synthetic PostgreSQL source and pass the private owner profile paths:

```bash
node --import tsx scripts/wp02/retain-long-history.ts
node --import tsx scripts/oracle/rehearse-canonical-restore.ts IMPORT.env RESTORE-A.env RESTORE-B.env
```

The first command expects a dedicated `staylink_issue58_wp02_*_test` PostgreSQL database with history from `tests/synthetic-completion-api.test.ts`, including a submitted and returned paper. It adds one new synthetic historical case and verifies its 501-event replay in a single transaction. Use a new source database for a new fixture generation run.

The second command uses the existing PostgreSQL import and Oracle restore paths. It checks the imported digest, the exported digest from two independent targets, coverage for the 40 canonical tables and H15 replay on both restored targets. An empty table or a short H15 journal fails the coverage check even when both restorations match. Keep snapshots, fixture accounts and encryption keys private.

### Lab result

The source combined the packaged Completion API fixture with rows produced by the general PostgreSQL API suite on a disposable copy. The standalone Completion API case passed. On the populated copy, the general API suite reported 105 passes, one failure and one skip. The Issue 31 review-list case expected HTTP 404 with a populated recipient district and received HTTP 200. A separate clean control reported 106 passes and one fixture-gated skip. The populated copy is useful for transport rehearsal, with the combined-fixture review assertion still open.

All 40 canonical tables contained rows after import and after each independent Oracle Free 23.26.4 restore. The digest matched across all three schemas.
`0ce8ddc9e7ec6bbfb7384fc744301ea0f2f3a4add0e095add5230e03ae33a0b9`.

The imported history included 22 financial adjustments, eight recollections, two reopening links, two BKT attachments with four paper bindings, nine transfers, 33 outbox rows, 15 MFA factors, eight recovery codes and 1,096 audit rows. The retained H15 journal replayed 501 events on PostgreSQL and on both restored Oracle schemas. These results establish populated-table and H15 replay coverage. Each other row in the matrix still needs its provider-specific restored-state assertions before WP-02 acceptance.

## Team 4 coordination

The registered-case browser test and its parity kit generator still hard-code 11 accounts. Align their account identities with `trainingPersonas` for a Completion fixture and keep the parity kit's `submissionId`. A general training kit only supplies draft paths.

The transfer case needs its own persisted prerequisite and valid source and recipient appointments. A local exploratory run confirmed that populating the case alone leaves the source-officer foreign key unsatisfied when the configured baseline PIC has no matching account. The isolation experiment ran one fresh API process per test on loopback. It preserved the login limiter, and the individual draft-resume case passed. Team 4 ownership and the agreed shared fixture changes remain pending. The experimental browser changes are excluded from this branch, and the three consecutive clean combined runs remain open. [Team 3 browser findings](https://github.com/BangunanDotCom/sipintar-mbsp/pull/94#issuecomment-7803221500)

Personal Demo remains deferred. Complete Release and Go Live remain **NO-GO**.

## WP-02 continuation

The sections above preserve the first PR #95 rehearsal. Team 1 subsequently assigned shared browser fixture ownership to Team 2. The review regression now checks the two authorization rules independently. PICs in the destination district share the queue for accepted registered transfers. A pre-registration offer remains private to its assigned recipient after acceptance. The fixture checks the unassigned officer's list and direct access, the recipient's search and revision lineage, and a rejected onward offer that leaves accepted ownership intact.

### Browser rehearsal

Use a fresh migrated and seeded PostgreSQL test database for each combined run. Set `DATABASE_URL` and `TEST_DATABASE_URL` to the same local synthetic URL and generate private fixture keys using `docs/team4/local-rehearsal/ci-env.sh browser` before overriding its database URL. Run Mailpit on loopback. The combined command is:

```bash
export NODE_ENV=development APP_ORIGIN=http://localhost:5362 API_PORT=3162
export STAYLINK_TEST_ISOLATED_API=true STAYLINK_SYNTHETIC_STAFFING=true
export STAYLINK_SYNTHETIC_CASE_TRANSFERS=true
npm run test:e2e -- --trace off --reporter=line,json
```

Playwright owns one loopback Vite server for the suite and starts a fresh loopback API process for each test. This isolates in-memory rate-limit budgets between tests. The application's normal per-process and per-route limits apply throughout each test. The handoff test creates a configured source PIC, a scoped PPSK, an appointed recipient PIC and a submission. It checks the persisted officer IDs before the recipient accepts the transfer.

The registered-case test uses a separate local HTTPS run. Generate a private 16-account kit from the PostgreSQL individual Completion parity fixture with `STAYLINK_COMPLETION_PARITY_KIT_DIR` and `STAYLINK_COMPLETION_PARITY_UI_FLOW=true`. Preserve the runtime database URL, private fixture keys and generated settings, including the exact JSON value of `STAYLINK_SYNTHETIC_COMPLETION_ASSIGNMENTS`. Run the built UI with a loopback TLS preview on 5444 that proxies `/api` to loopback port 3001. With `STAYLINK_HTTPS_REHEARSAL=true`, `STAYLINK_TEST_ISOLATED_API=true` and `STAYLINK_COMPLETION_KIT_FILE` pointing to the private kit, select the test titled “officers complete a registered case through the browser” in `tests/e2e/synthetic-completion.spec.ts`. Generate a new fixture before repeating the workflow. The registered scenario validates separate PPSK issue, KEWANGAN settlement and REKOD closure with real sign-in and MFA.

### Restored-state checks

Generate a private factor probe in the historical source with `node --import tsx scripts/wp02/seed-restore-mfa.ts`. Retain the fixture MFA key and capture the emitted synthetic identity and digest as environment variables. Supply both when running the three-profile restore command above. Every restore checks H01–H15 relationships and defined historical invariants from the restored Oracle snapshot. This includes decrypting the probe through the application helper, comparing stored BKT and supported delegation bytes to their hashes, checking correction lineage and transfer history, and replaying the long Completion journal.

The negative import command takes separate empty and populated Oracle owner profiles:

```bash
node --import tsx scripts/wp02/check-negative-import.ts NEGATIVE.env RESTORE-A.env
```

Use `WP02_INVALID_POSTGRES_URL` for a fresh synthetic clone with one extra column in `synthetic_reopen_links` and `ORACLE_LAB_POSTGRES_URL` for the canonical source. The command expects a mapping failure on the empty target and a populated-target refusal on the second profile. It compares each target's before and after digests.

## Targeted remediation

Use the [WP-02 targeted remediation rehearsal](REHEARSAL.md) for the current generation and verification procedure. It supersedes the commands in the preserved rehearsal notes above.
