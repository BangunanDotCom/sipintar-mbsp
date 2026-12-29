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

### Historical rehearsal — 1,096 audit rows

The source combined the packaged Completion API fixture with rows produced by the general PostgreSQL API suite on a disposable copy. The standalone Completion API case passed. On the populated copy, the general API suite reported 105 passes, one failure and one skip. The Issue 31 review-list case expected HTTP 404 with a populated recipient district and received HTTP 200. A separate clean control reported 106 passes and one fixture-gated skip. That run established transport coverage and recorded the enriched-fixture review-list discrepancy. The later targeted rehearsal covers the corrected assertion.

The historical import contained 22 financial adjustments, eight recollections, two reopening links, two BKT attachments with four paper bindings, nine transfers, 33 outbox rows, 15 MFA factors, eight recovery codes and **1,096 audit rows**. All 40 canonical tables were populated in the Oracle Free 23.26.4 import and both restores. The retained H15 journal replayed 501 events on PostgreSQL and both Oracle restores. The historical digest for those three Oracle snapshots was `0ce8ddc9e7ec6bbfb7384fc744301ea0f2f3a4add0e095add5230e03ae33a0b9`.

### PR #96 verification — 1,170 audit rows

Team 3 independently verified the separate **1,170-row corpus** at `719db767e4d6668ecad6d2b46da2b65902ce14f5`. The canonical count is 1,149 baseline rows plus 10 K21 and 11 K22 denial rows. The H15 journal's 501 events are included in the baseline count.

For closure, Team 2 compared all 1,170 audit IDs and normalized row fingerprints across Prisma, PostgreSQL text and the retained Oracle Free import and two restores. All three Team 2 Oracle snapshots still had 40 populated tables and the prior checksum `0faf94b69cf4ee935cab3cd09925a40ec347aac1e0affba59d9e4bd267adc221`. The closure changes affect the capture guard and timestamp representation in row fingerprints. The canonical import, restore and replay code and historical inventories are preserved. This read-only comparison carries forward the verified import, restore and 501-event replay results. The independent review at the final candidate is limited to the tooling corrections and this evidence linkage.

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

## Final stabilisation evidence

The scenario checks below ran against both restored copies in the preserved targeted rehearsal at commit `a96ee9132dbc7e7e55906a4d114aa69fc1e927be`. The imported snapshot and both restores populated all 40 tables and shared digest `5c19715ecbf76fcd477b054216de7e382f6d3ab96b3096e7591f5275b55eb530`. These are retained results. The final stabilisation adds targeted verification around H04, H06, H12 and H13. [Rehearsal and exact assertions](REHEARSAL.md#2-validate-positive-and-negative-restores) · [Executable restored-state checks](../../scripts/wp02/assert-restored-history.ts)

| Fixture | Evidence retained on both restores | Final stabilisation check |
| --- | --- | --- |
| H01 | Eight identity records, 163 sessions, 16 factors and eight recovery codes were restored. Consumed activation, reset and recovery records preserve user links. A retained MFA factor decrypts to its synthetic probe digest. | Oracle browser kit uses the same synthetic key for creation and verification. |
| H02 | The 192 assignment rows retain acting, temporary, expired and revoked history and user/role relationships. | The existing K21/K22 authority evidence at `7659ad1c0bdc063f6a57005cdb8208930957d42c` includes expiry, revocation and district denial. |
| H03 | SPU, SPT and SPS exist with three time-bounded area assignments and retained district bindings. | Enriched queue regression preserves the distinction between accepted registered ownership and a private pre-registration offer. |
| H04 | Thirty delegation documents and 14 invitations were restored. Direct and delegated mandate evidence, version binding and accepted invitation survive. Twenty-nine payload hashes match and the targeted corpus retains one mismatched LEGACY row. | Both archived LEGACY records from the earlier continuation corpus were copied into a disposable test as-is. Applicant, unrelated user and reviewer downloads stayed concealed and the source rows and copied hashes and bytes matched their original values. |
| H05 | Two marked PIC correction decisions link an original, intermediate and final submission. Both capacities and repeated corrections are asserted. | The enriched-source regression also executes the correction chain. |
| H06 | Fifteen units, 24 unit/floor links, 19 document metadata rows and 19 document scopes were restored. Cross-floor identity and scope survive. | A separate local quarantine recovery restores synthetic bytes from an independent backup. Missing, substituted and other-draft objects fail integrity or scope checks. The historical external payloads remain outside the database evidence. |
| H07 | Planning and Engineering referral and returned comments are reconstructed from audit history. | Oracle registered Completion browser acceptance exercises referral and Planning's returned comment. |
| H08 | SK, SKB, TANGGUH and TOLAK are present. The marked TOLAK journal replays with its next-version signature by a different officer. | Oracle registered browser signs a mixed decision and downloads the applicant letter. |
| H09 | Both BKT byte digests match and all four attachment-to-paper bindings are retained. | Oracle browser checks received BKT before referral. |
| H10 | Twelve invoice versions, 19 ledger entries, 22 adjustment rows and eight recollection rows were restored. Assertions cover void/replacement and original receipt binding. | See the final Oracle and PostgreSQL results in the stabilisation report. |
| H11 | Two persisted reopen links were restored. Legal hold, archive controls and the distinct immutable succession remain recoverable. | See the final Oracle and PostgreSQL results in the stabilisation report. |
| H12 | Eleven transfer rows include repeated transfers and accepted, pending and rejected states, with district, source, recipient and lineage. | A separate Oracle registered transfer check covers the pending and accepted billing boundaries. |
| H13 | Forty-three reminder entries and 34 email delivery rows were restored. Deduplication and durable outcomes survive. | The controlled SKB/Mailpit comparison retains its transport failures separately from the preserved snapshot evidence. |
| H14 | Sixteen template definitions, four template versions and one versioned configuration record were restored. Latest JSON configuration replays correctly. | Both historical restore results are retained. |
| H15 | Denied outcomes and the 501-event retained journal are recovered and replayable. | Existing K21/K22 strict tests verified that denial audit commits separately from the denied mutation. |

[Final stabilisation report](FINAL-STABILISATION.md)
