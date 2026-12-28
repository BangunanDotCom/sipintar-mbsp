# WP-02 final stabilisation

PR #94 stays at `4fb851eda59f9f1fd8045e49de907e629c6d51c1`. The directive's PR #95 SHA `71ef0f54b1422efb965e1e7e7375b1455c563319` is a historical comparison point. Engineering continued from PR #95's later head `7659ad1c0bdc063f6a57005cdb8208930957d42c`, which contains the H05 and H08 fixes, seven-persona evidence and K21/K22 denial auditing. The stabilisation changes only verification code and documentation. [Draft PR #95](https://github.com/BangunanDotCom/sipintar-mbsp/pull/95)

The lab used Node 24.22.3, npm 11.19.1, Chromium 156.0.8078.79, PostgreSQL 16.16, Oracle Free 23.26.4 and Mailpit 1.27. Services bound to loopback.

## Enriched review queue and recovery

- The same completed packed fixture was cloned twice to fresh PostgreSQL databases. Both transfer flags were true and both checkouts ran `npm test -- tests/api.test.ts -t 'isolates roles and drafts'`. The historical checkout reproduced expected 404 versus actual 200. The current checkout passed the selected case, including the accepted registered SPT list rule, private preregistration direct/list boundaries, revision lineage and transfer billing concealment. The other 106 tests were outside this selection. The fix already landed at `a96ee9132dbc7e7e55906a4d114aa69fc1e927be`.
- Both Oracle continuation restores contain two mismatched LEGACY rows each. The targeted test reads that restore, copies the original bytes and stored hashes to authorized test actors in a disposable Oracle schema, and checks both download routes. Applicant, unrelated applicant and reviewer attempts all return concealed 404 responses with no attachment header. Verification requests for both documents return 404 and leave the representative binding and successful verification audit count unchanged. The source and copied bytes and hashes compare exactly after the checks. The later canonical corpus contains one LEGACY mismatch. The original counts describe separate synthetic corpora. [Historical fixture matrix](HISTORICAL-FIXTURE-MATRIX.md)
- The external payload test uses independent local quarantine source, backup and restore directories. Metadata-only recovery fails for a missing object. A separate verified backup restores the exact synthetic bytes. A same-length mutation and a different-draft lookup fail closed. This test covers the local adapter. It does not recover historical payloads stored outside the canonical snapshot or demonstrate a production object-store backup.

For the archived payload check, use the private owner profile of the earlier continuation restore with exactly two LEGACY rows. Set `STAYLINK_WP02_LEGACY_SOURCE_ENV` to that profile and provide separate disposable P0 owner, runtime and scanner profiles through `ORACLE_P0_OWNER_ENV`, `ORACLE_P0_RUNTIME_ENV` and `ORACLE_P0_SCANNER_ENV`. The first archive probe received Oracle BLOB locators. The final probe materializes the bytes while the archive connection is open and only reads the original payloads. The disposable P0 schema receives the copies used for authenticated requests.

```bash
npm test -- tests/delegation-provider-parity.test.ts -t 'both historical LEGACY'
npm test -- tests/document-quarantine-integration.test.ts tests/private-document-store.test.ts \
  tests/local-quarantine-document-store.test.ts tests/synthetic-authority-denial.test.ts
```

## Oracle SKB and Mailpit

The comparison used the frozen PR #94 test and current PR #95 test with the same dedicated Oracle Free schema, API/scanner/worker principals and loopback Mailpit. It alternated checkouts for three full runs of eight tests each. PR #94 passed zero full runs and the current checkout passed one. The actual-clock test passed in isolation. Full runs failed in the exact-midnight, actual-clock and 421 recovery cases. In a failing actual-clock run, one delivery attempt ended as `UNCERTAIN` with `SMTP_UNCERTAIN`, followed by no Mailpit match. The Oracle worker, reminder rules and migrations were identical in both revisions. This locates the observed failure in SMTP delivery after the worker's eligibility and claim checks. It does not establish a specific Mailpit server or network root cause.

The stabilisation gives the test SMTP transport eight seconds for connection, greeting and socket waits and the Mailpit search five seconds to observe a result. The test reports sanitized SMTP error codes where available and asserts the outbox verdict before searching Mailpit. Worker retry policy, temporary 421 injection, the post-DATA ambiguity check and duplicate delivery checks remain in force. All three full runs passed eight checks after the fixture timing change. This contains the observed lab failure. The historical intermittency remains open.

## Oracle browser rehearsal

Use a fresh loopback Oracle Free owner/runtime pair and generate the canonical 16-account kit with the UI-flow checkpoint. Run kit generation and both browser passes in the same shell. The Completion CI profile generates fresh synthetic MFA, identity and callback keys whenever it is sourced. Regenerating those keys after kit generation prevents the browser API from decrypting the stored MFA factor. The corrected single-shell rehearsal passed the base Oracle registered flow with real password sign-in and TOTP.

```bash
source docs/team4/local-rehearsal/ci-env.sh completion
export ORACLE_LAB_COMPLETION_OWNER_ENV="$owner_profile"
export ORACLE_LAB_COMPLETION_RUNTIME_ENV="$runtime_profile"
export STAYLINK_COMPLETION_PARITY_KIT_DIR="$private"
export STAYLINK_COMPLETION_PARITY_UI_FLOW=true
npm test -- tests/completion-provider-parity.test.ts -t 'Oracle.*INDIVIDUAL'

unset STAYLINK_SYNTHETIC_PIC_ID STAYLINK_SYNTHETIC_SUPERVISOR_ID \
  STAYLINK_PERSONAL_PIC_SPT_ID STAYLINK_PERSONAL_PIC_SPS_ID STAYLINK_SYNTHETIC_COMPLETION_ASSIGNMENTS
export NODE_ENV=test STAYLINK_DEMO_HOST=false STAYLINK_ORACLE_LAB_HTTP=true
export STAYLINK_ORACLE_LAB_HTTPS=true STAYLINK_ORACLE_LAB_SYNTHETIC=true
export STAYLINK_TEST_ISOLATED_API=true STAYLINK_HTTPS_REHEARSAL=true
export APP_ORIGIN=https://localhost:5447 API_PORT=3307 ORACLE_LAB_API_PORT=3307
export STAYLINK_SYNTHETIC_CASE_TRANSFERS=true STAYLINK_SYNTHETIC_REGISTERED_TRANSFERS=true
export STAYLINK_SYNTHETIC_FINANCIAL_ADJUSTMENTS=true STAYLINK_SYNTHETIC_REOPEN=true
export STAYLINK_COMPLETION_KIT_FILE="$private/oracle.json"
export STAYLINK_WP02_TLS_CERT="$private/tls.crt" STAYLINK_WP02_TLS_KEY="$private/tls.key"
# Use the private loopback certificate procedure from REHEARSAL.md.
browser() {
  node --env-file="$runtime_profile" --env-file="$private/oracle.env" \
    node_modules/@playwright/test/cli.js test tests/e2e/synthetic-completion.spec.ts \
    -g 'officers complete a registered case' --trace off --output "$private/$1"
}
STAYLINK_WP02_ORACLE_TRANSFER_ONLY=true browser transfer
node -e 'setTimeout(() => {}, 30_200 - Date.now() % 30_000)'
STAYLINK_WP02_ORACLE_EXTENDED_BROWSER=true browser completion
```

Both the transfer pass and the extended browser pass completed on Oracle Free. The transfer pass moves the registered case to SPT and back to SPU before Completion, checking pending access and issuer preservation. The extended pass uses distinct PPSK, Finance, senior Finance and Records actors for settlement, refund and recollection, waiver, closure and reopening. Financial setup and selected boundaries use the authenticated Playwright page request context. The senior waiver approval, Completion workflow and transfer acceptance use browser controls.

## Regression results

| Check | Observed result |
| --- | --- |
| Historical/current enriched queue A/B | Historical failed with 404 expected and 200 returned. Current passed the focused contract. The other 106 API cases were outside this selection. |
| Oracle historical LEGACY | One focused case passed. The other 33 provider cases were outside the filter or provider configuration. |
| Local recovery and denial audit | 37 focused tests passed. |
| Oracle registered kit | The individual browser fixture passed. The company and PostgreSQL parity variants were outside the filter or provider configuration. |
| Oracle registered browser | The SPU–SPT–SPU transfer and extended Completion passes both passed. The first attempt with independently generated MFA keys reproduced a 500 during MFA and is retained as a setup failure. |
| SKB/Mailpit | The three bounded-wait candidate runs passed all 24 executed checks. The earlier baseline and candidate failures and the intermittent SMTP risk remain recorded. |
| Combined Chromium, first attempt | 29 passed, one map draft-readiness timeout, and 19 fixture-gated skips. This attempt overlapped Oracle browser and build work. The exact map test passed in a separate serial run on a fresh database. |
| Combined Chromium, final candidate | Three consecutive serial runs on fresh PostgreSQL databases passed 30 tests each, with 19 fixture-gated skips, zero failures and zero flaky results. Runtime was 418.4, 417.3 and 429.0 seconds. |
| Dependencies | Full and production-only npm audits each reported zero vulnerabilities. |
| Static checks | Lint, typecheck and build passed. The package manifest duplicate-key and Vite bundle warnings were present. |

The 19 combined browser skips comprised two private/hosted demos, ten Completion kit checks, and seven independently accepted F06 personas. This HTTP profile supplies no HTTPS or private kit. The separately selected Oracle tests provide the registered-case coverage in this report.

A serial run with the previous dashboard fixture returned HTTP 500 immediately after the invitation redirected to the representative dashboard. PostgreSQL recorded a serialization conflict while acquiring a shared lock on the session. The fixture had started an additional manual dashboard GET while the application populated the same page. It now verifies the actual navigation response, including HTTP 200, private cache headers and the excluded document ID. The combined run still exercises the normal browser request. Application behavior for other concurrent requests retains its existing isolation and authority enforcement.

## Governance

The accepted browser and restore evidence is preserved. Team 4 remains inactive. Oracle 19.30 SE2 operational acceptance remains with JTIK. WP-02 remains blocked pending Team 3. Personal Demo is deferred. Complete Release and Go Live remain NO-GO.
