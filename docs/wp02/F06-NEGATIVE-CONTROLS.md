# WP02-F06 K21 and K22 negative controls

The test-only candidate extends the independently verified seven-persona baseline `9b5f694806473e6f70d1b960853e9e7af6bc273e`. The nine previously accepted persona records remain reusable at `a96ee9132dbc7e7e55906a4d114aa69fc1e927be`. This rehearsal uses the same 16-account synthetic kit and the configured SPU appointments for PPSK, KEWANGAN, REKOD, PEGAWAI_KEWANGAN_KANAN and PENGARAH_BANGUNAN. [Team 3 acceptance criteria](https://github.com/BangunanDotCom/sipintar-mbsp/pull/95#issuecomment-8020359323) · [Persona evidence](F06-PERSONA-COVERAGE.md)

## Reproduce

Use a fresh, disposable, migrated and seeded PostgreSQL Completion database and loopback Mailpit. The verified lab uses PostgreSQL 16.16 and Node 24.22.3. Use the repository lockfile and the clean Completion shell profile in the rehearsal guide. Follow the persona evidence procedure through private kit generation, including the two private environment files and the listed exports. Keep the database, keys, private kit and SMTP configuration in the same shell. Do not start the browser tests on this database. [Rehearsal](REHEARSAL.md) · [Kit generation](F06-PERSONA-COVERAGE.md#reproduce-the-seven-outstanding-journeys)

```bash
STAYLINK_WP02_F06_STAGE=true STAYLINK_WP02_F06_NEGATIVE=true \
  STAYLINK_WP02_REQUIRE_DENIAL_AUDIT=true \
  node --env-file="$kit/portal.env" --env-file="$kit/demo.env" \
  node_modules/vitest/vitest.mjs run tests/synthetic-completion-api.test.ts
```

Strict mode asserts the denial audit after all requests and both positive controls. To observe the authorization and state assertions alone, unset `STAYLINK_WP02_REQUIRE_DENIAL_AUDIT` and start with another fresh database and kit. The harness writes `wp02-f06-negative.json` beside the private kit with an exclusive create and mode 0600. Keep this file private. It contains row counts and SHA-256 digests by table before and after each request, request timing and synthetic identities, and the IDs and timestamps of new denial rows. The test emits a redacted summary of actions, statuses, audit classification and changed tables. Compare each before-and-after pair within the same run. The following emits a redacted copy of the matrix from the private report.

```bash
jq '.negativeControls | map({
  control, scenario, action, status, linkedDenial,
  denialRows: [.denials[] | {action, actorMatches, role, target}],
  stateUnchanged: (.before == .after)
})' "$kit/wp02-f06-negative.json"
```

Three actor-pair fixtures per workflow are created in new cases with new append-only synthetic history. In each, one account took an earlier step under a different historical role. The subsequent request uses the required current MFA-verified role and appointment. The real application first creates the stage's distinct-actor workflow history. The original staged entries are preserved. The expiry and revocation probes use the genuine reviewed cases and already authenticated approvers. Expiry changes the end time while retaining ACTIVE status. Revocation changes the status with the original end time restored. The district probe keeps the appointment current and moves it to SPT. Each original grant is restored before a positive control.

The test snapshots all synthetic case and financial rows, including invoice versions, settlement and reversal journals, recollections and the audit events that determine waiver status. It also reads protected submission and draft history, premises, document metadata and bindings, BKT attachments, reopen links, notifications, reminder outbox and email delivery rows. A new or modified success audit event changes the history digest. New denial audit entries are evaluated separately. The positive controls verify approval reaches the real waiver state and that exceptional reopening creates a persisted successor link.

## Negative-control matrix

Approve and reject are separate requests where both are listed. All 17 responses contained only the expected error message. All before-and-after table digests and row counts matched. No denial created a success audit, a successor, an invoice or settlement change, a notification, a reminder outbox entry or an email delivery entry.

| Prohibited combination | Action | K21 result | K22 result | Persisted denial evidence |
| --- | --- | --- | --- | --- |
| Proposer/requester is the reviewer | Review | 403, self-approval guard | 403, independent-officer guard | No row for either request. |
| Proposer/requester is the approver | Approve and reject | 403 on both, self-approval guard | 403 on both, independent-officer guard | No row for any request. |
| Reviewer is the approver | Approve and reject | 403 on both, self-approval guard | 403 on both, independent-officer guard | No row for any request. |
| Active status with an expired end time | Approve | 403, permission guard | 403, permission guard | One `ACCESS_DENIED` row per request. Actor and configured role match. Target is `profile`. |
| Revoked status with original end time | Approve | 403, permission guard | 403, permission guard | One `ACCESS_DENIED` row per request. Actor and configured role match. Target is `profile`. |
| Current appointment in SPT | Approve on SPU case | 404, Finance scope guard | 404, Records scope guard | No row for either request. |
| Open recollection after review | Approve | 409, waiver no longer eligible | Applies to K21 only | No row. |

The four appointment records were correlated one-to-one by actor, role and new row ID immediately after each serial request. Their persisted target is `profile`, so the record alone cannot identify K21 or K22, the attempted decision or the affected case. Thirteen requests produced no denial row. No request produced a persisted denial identifying both the decision and case. The test requires that level of correlation in strict mode and preserves the more limited generic evidence separately.

The audit gap requires a runtime decision. Request governance approval for narrowly scoped, durable denial events that can identify actor, role, decision, affected object and reason when authorized for audit visibility. Persist those events independently of rolled-back business writes. Retain the existing error responses and district concealment. The candidate changes verification code and documentation only.

## Reconciliation against the full Team 3 handoff

| Criterion | Evidence |
| --- | --- |
| K21 distinct PPSK proposal, Finance review and senior approval | Accepted senior-Finance browser journey and the new positive API control. |
| K21 missing Finance review | The packaged API stage attempts approval as the configured senior officer and asserts 409. |
| K21 open recollection | Ordinary packaged Completion asserts 409 for a PPSK waiver proposal while recollection is open. The targeted rehearsal opens a real synthetic recollection on the reviewed waiver, proves approval is denied, and cancels the obligation as Finance before confirming approval is again available. |
| K21 generic Finance and Records boundaries | The accepted senior-Finance journey proves Finance waiver review and the direct Records endpoint return 403. Direct attempts at ordinary Completion settlement and closure each return 404 under the senior appointment. |
| K22 justification and independent Records review | Accepted Director browser checks the recorded justification, independent review and decision. The packaged API stage asserts 400 for a short justification and 409 for an approval before Records review. |
| K22 original records and successor | Accepted browser successor evidence and a positive API link assertion. The ordinary packaged test verifies the original snapshot and actor history. The new before/after snapshots cover every denied mutation. |
| K22 ordinary Records, Finance and representative boundaries | The accepted Director journey asserts 403 for direct Records review and K21 approval. Direct ordinary settlement and closure return 404. An ordinary reopen decision returns 403. The Director receives 403 on the same active company draft that returns 200 to its appointed representative. The extra role checks preserve all business-state snapshots. |
| Both workflows, actor collisions, expiry, revocation and wrong district | See the request-level matrix above. |

## Verification scope

The ordinary packaged Completion API regression passed on a separate fresh database. Records replay and Completion contract suites passed 28 tests. Lint and typecheck passed. The strict negative-control run remains red for the missing case/action audit correlations described above.

This run exercised the PostgreSQL Completion API with real password sign-in, TOTP and role selection. It reused the accepted browser evidence from the frozen baseline. Provider-specific Oracle K21/K22 denial behavior is outside the evidence of this PostgreSQL run. Previously accepted migration, restore and browser evidence is retained in PR #95. The run checked PostgreSQL notification and delivery records immediately around the denied operations. It made no independent SMTP delivery claim.

## Residual findings and governance

WP-02 remains blocked pending independent acceptance. The existing LEGACY document mismatch and intermittent Oracle SKB/Mailpit finding remain open and are retained in the rehearsal and historical PR records. Personal Demo remains deferred. Complete Release and Go Live remain NO-GO. [Draft PR #95](https://github.com/BangunanDotCom/sipintar-mbsp/pull/95)
