# WP02-F06 registered-kit persona coverage

Team 1 confirmed the seven outstanding rows against Team 3’s acceptance matrix. The account labels and districts come from the canonical [16-account Completion kit](../../scripts/uat-preflight-kit.ts). District assignments and company mandates in this record are synthetic.

- **Registered workflow** refers to the previously accepted [registered-case browser test at a96ee91](https://github.com/BangunanDotCom/sipintar-mbsp/blob/a96ee9132dbc7e7e55906a4d114aa69fc1e927be/tests/e2e/synthetic-completion.spec.ts) and its [WP-02 verification record](https://github.com/BangunanDotCom/sipintar-mbsp/pull/95#issuecomment-7984447466).
- **F06** refers to the named case in [wp02-personas.spec.ts](../../tests/e2e/wp02-personas.spec.ts). The seven cases run in separate authenticated browser sessions, each on a fresh loopback API process. The table distinguishes observed browser evidence from other business boundaries.

| Account and role | Appointment and jurisdiction | Permitted functions exercised | Prohibited or restricted functions | Browser reference | Expected result | Actual result |
| --- | --- | --- | --- | --- | --- | --- |
| `pemohon` · PEMOHON | Individual applicant. Own draft only, without a district appointment. | Download own signed decision PDF. | Other applicants’ drafts and officer decisions are outside this role. | Registered workflow · applicant download | Own PDF available after closure. | Accepted at a96ee91, `staylink-latihan-v1.pdf`. |
| `pic-spu` · PIC_KAWASAN | Appointed SPU PIC. | Refer after BKT, return Planning comments, submit consideration paper. | Formal decision, signature, payment and closure belong to other roles. | Registered workflow · referral and consideration paper | Assigned case opens and the referral and paper writes succeed. | Accepted at a96ee91, HTTP 200 on exercised writes. |
| `ppsk` · PPSK | Appointed SPU supervisor. | Issue second-stage invoice. | Settlement and closure are separated. | Registered workflow · supervisor invoice | Invoice issued. Settlement and closure controls absent. | Accepted at a96ee91, HTTP 200 and both restricted controls absent. |
| `perancang` · PERANCANG_BANDAR | SPU technical appointment for Planning. | Acknowledge referral, comment, resubmit returned Planning comment. | Engineering's comments, committee decisions and signing are outside this appointment. | Registered workflow · Planning comments | Acknowledge, submit and revise own comments. | Accepted at a96ee91, HTTP 200 on exercised writes. |
| `kejuruteraan` · KEJURUTERAAN | SPU technical appointment for Engineering. | Acknowledge referral and submit Engineering comments. | Planning's comments, committee decisions and signing are outside this appointment. | Registered workflow · Engineering comments | Acknowledge and submit own comments. | Accepted at a96ee91, HTTP 200 on exercised writes. |
| `urus-setia` · URUS_SETIA_JK | SPU committee-secretariat appointment. | Record BKT receipt and committee outcomes. | Independent signing and financial settlement belong to other roles. | Registered workflow · BKT and committee decision | Intake and mixed decisions recorded. | Accepted at a96ee91, HTTP 200. |
| `penandatangan` · PEGAWAI_PENANDATANGAN | SPU signing appointment. | Sign the committee's decision. | Committee decision entry and the configured Director's K22 approval are outside this appointment. | Registered workflow · signature | Decision signed separately. | Accepted at a96ee91, HTTP 200. |
| `kewangan` · KEWANGAN | SPU finance appointment. | Settle the second-stage invoice. | Issuance, Records closure and K21 senior approval belong to other actors. | Registered workflow · settlement and closure boundary | Settlement succeeds. Closure control absent. | Accepted at a96ee91, HTTP 200 and closure control absent. |
| `rekod` · REKOD | SPU Records appointment. | Close the case after settlement. | Issuance, settlement and the Director's exceptional decision belong to other roles. | Registered workflow · closure | Case moves to closed. | Accepted at a96ee91, HTTP 200 and closed confirmation. |
| `wakil` · WAKIL_SYARIKAT | Applicant account with an active company mandate and a separate expired mandate. | Open and record synthetic evidence on the active company's draft. | Expired mandate, unrelated draft and restricted document or admin access. | F06 · `wakil` | Active draft and evidence write succeed. Expired/unrelated draft and unrelated documents return 404. Admin returns 403. | Passed. Active draft and evidence returned 200, all three out-of-scope draft/document reads returned 404, and admin access returned 403. |
| `pentadbir` · PENTADBIR_ICT | Technical administration without a district appointment. | Open users and appointments, view technical configuration. | Case review, waiver proposal and Records decisions. | F06 · `pentadbir` | Admin reads return 200 after MFA. Business queue, waiver and Records access return 403. | Passed. Admin users and technical configuration returned 200 after MFA. Review, waiver proposal and Records access returned 403. |
| `pic-spt` · PIC_KAWASAN | Appointed SPT PIC and named pre-registration transfer recipient. | Record manual precheck, accept transfer and compare the current revision. | Pending case, superseded revision and unrelated SPS case. | F06 · `pic-spt` | Own precheck, acceptance and current comparison return 200. Denied case/revision routes return 404. | Passed. SPT precheck, transfer acceptance and comparison returned 200. The revision advanced. Pending, superseded and SPS reads were 404. |
| `pic-sps` · PIC_KAWASAN | Appointed SPS PIC. | List and manually precheck the SPS case. | SPU and SPT cases and restricted application documents. | F06 · `pic-sps` | SPS precheck returns 200. SPU/SPT case reads return 404, SPT write returns 404 and applicant-document routes return 403. | Passed. SPS queue and precheck succeeded. SPU and SPT reads and the SPT precheck write were 404. Both outside document routes were 403. |
| `ppsk-spt` · PPSK | Appointed SPT supervising officer and named recipient of two registered offers. | Accept one offer, reject another and read billing for the accepted case. | Pending/rejected ownership and billing outside the holding district. | F06 · `ppsk-spt` | Acceptance and rejection return 200. Only accepted offer becomes current ownership. Billing reads return 200 for accepted case, 404 for rejected and retained SPU cases. | Passed. Both browser decisions returned 200. The inbox identified only the accepted offer as current. Its settled invoice was readable. The rejected and retained SPU billing routes returned 404. |
| `kewangan-kanan` · PEGAWAI_KEWANGAN_KANAN | SPU senior finance appointment, configured K21 approver. | Approve waiver independently after PPSK proposal and KEWANGAN review. | Finance review and K22 Records access. | F06 · `kewangan-kanan` | Reviewed waiver approved, with proposal/review/approval history. Finance review and Records access return 403. | Passed. The audit fixture identifies separate PPSK and Finance actors. The approver received 200 and the waiver history shows proposal, review and approval. Finance review and K22 Records access returned 403. |
| `pengarah` · PENGARAH_BANGUNAN | SPU Building Director appointment, configured K22 approver. | Approve exceptional reopen after justified PPSK request and independent REKOD review. | Records review and K21 finance access under the default appointment. | F06 · `pengarah` | Reviewed request approved with successor draft. Records review and finance access return 403. | Passed. The fixture identifies separate requester and reviewer. The Director saw the justification and review, approved with HTTP 200 and received a successor draft. Review and K21 finance access returned 403. |

For the nine reused rows, the prohibited column documents the contract. Actual results identify the browser assertions that were reused.

## Candidate run evidence

The final fresh-kit run began at `2026-12-24T04:29:31.105Z` and reported **7 passed, 0 failed, 0 skipped, 0 flaky** in 35.4 seconds. The opt-in fixture stage passed. The ordinary packaged Completion API regression passed on a separate fresh fixture with F06 staging unset. Typecheck and lint passed. This check reused the nine accepted browser rows without rerunning the migration or security audit suites.

## Reproduce the seven outstanding journeys

Use the loopback PostgreSQL, Mailpit and private-kit shell profile described in the [WP-02 rehearsal](REHEARSAL.md). Create a fresh migrated and seeded `staylink_issue62_personal_completion*_test` database. Keep ports 3001 and 5444 free and use a built checkout. Clear unrelated inherited feature flags. In the same shell, keep the fixture MFA and identity keys through staging and browser execution.

```bash
# The completion profile must already point to the new synthetic database.
umask 077
export NODE_ENV=development
unset STAYLINK_SYNTHETIC_PIC_ID STAYLINK_SYNTHETIC_SUPERVISOR_ID STAYLINK_SYNTHETIC_CALLBACK_KEY
node scripts/demo-host-readiness.mjs --prepare
kit="$(npm run --silent db:uat-demo | sed -n 's/^Kit latihan ditulis ke //p')"
export STAYLINK_COMPLETION_KIT_FILE="$kit/accounts.json"
export STAYLINK_SYNTHETIC_SECOND_UNIT_FEE_SEN=1234
export STAYLINK_SKB_MAIL_FIXTURE=true STAYLINK_SYNTHETIC_BKT_ATTACHMENTS=true
STAYLINK_WP02_F06_STAGE=true node --env-file="$kit/portal.env" --env-file="$kit/demo.env" \
  node_modules/vitest/vitest.mjs run tests/synthetic-completion-api.test.ts

export STAYLINK_WP02_F06_KIT_FILE="$kit/accounts.json"
export STAYLINK_HTTPS_REHEARSAL=true STAYLINK_TEST_ISOLATED_API=true
# Use a private loopback TLS certificate and key as in REHEARSAL.md.
export STAYLINK_WP02_TLS_CERT="$private_tls_cert" STAYLINK_WP02_TLS_KEY="$private_tls_key"
# Staging uses real TOTP. Wait for the next step so the replay guard remains effective.
node -e 'setTimeout(() => {}, 30_200 - Date.now() % 30_000)'
node --env-file="$kit/portal.env" --env-file="$kit/demo.env" node_modules/@playwright/test/cli.js test \
  tests/e2e/wp02-personas.spec.ts --trace off --reporter=line,json --output "$private_artifacts"
```

The opt-in staging writes a private checkpoint file alongside the canonical kit and leaves independent actions pending for the browser. It has no effect on the ordinary packaged Completion API regression. Run that regression on a second new fixture with `STAYLINK_WP02_F06_STAGE` unset. Keep kit credentials, MFA secrets, checkpoints and raw artifacts private. Regenerate the kit after any workflow write before repeating the full seven-case run.

The existing LEGACY mismatch and intermittent SKB/Mailpit finding remain recorded in [Draft PR #95](https://github.com/BangunanDotCom/sipintar-mbsp/pull/95). Personal Demo is deferred. Complete Release and Go Live remain **NO-GO**. WP-02 closure requires independent acceptance.
