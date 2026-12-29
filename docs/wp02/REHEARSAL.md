# WP-02 targeted remediation rehearsal

Run from the candidate checkout. Use disposable PostgreSQL and Mailpit on loopback ports 5432, 1025 and 8025, and Oracle Free 23.26.4 in its local `FREEPDB1` PDB. The Oracle listener must be published only to loopback. Use the existing lab images, Node 24, the lockfile and a local Chromium installation. Reserve ports 3001 and 5444 for the registered browser run, and 3162 and 5362 for the combined browser run. Use a fresh shell without unrelated app, database or Oracle settings. The APIs bind to loopback.

## Findings and acceptance matrix

| Finding | Expected behavior and evidence |
| --- | --- |
| WP02-F01 list access | An officer without a district has no queue. An active destination PIC may list an accepted **registered** transfer in the appointed district. A pending pre-registration case remains hidden from both destination PICs. After acceptance, the named PIC can read that case and its active revision. Another PIC in the district cannot read that case directly or see it in the queue. Rejection of a later offer preserves the previous accepted ownership. |
| WP02-F01 billing | A PPSK with current case authority reaches the registration rule and receives 409 when issuing against a submitted case. An out-of-scope PPSK receives 404 before billing evaluates the status. With transfers false or unset, an accepted moved case stays hidden from both PPSKs and creates no invoice. An unmoved case still returns 409 for the baseline PPSK. |
| WP02-F02 H05 | The integrated API journey issues two marked PIC correction requests and resubmits each time as the same applicant. Both restores must contain the approved audit actions and the linked original, intermediate and final revisions. |
| WP02-F02 H08 | The marked individual Completion fixture creates and signs a mixed decision through the API. It verifies the applicant's signed letter contains TOLAK and another applicant gets 404. The source must contain the marked decision and the next-version signature by a different actor. Each Oracle restore replays the actual Completion journal and must recover the signed TOLAK letter. |
| WP02-F03 inventory | The source must match the [40-table manifest](../../scripts/wp02/expected-history.json) before import. Both restores must match it again and pass the same [H01–H15 matrix](HISTORICAL-FIXTURE-MATRIX.md). A populated destination, malformed PostgreSQL mapping and schema-correct source with extra fixture rows each fail with unchanged destination digests. |
| WP02-F03 browser and provider | A fresh 16-account registered kit must open as the configured SPU PIC. The first invoice is settled, Completion is at version zero, and BKT and referral are absent. Secretariat receives BKT. The PIC sees version one and the received BKT before referring, then Finance and Records perform their own actions. Separately, the restored API, scanner and outbox worker must have distinct limited grants. The Oracle RC journey proves the worker delivers only the current transfer notice. |

### Original failure reproduction

To reproduce the list failure at old PR #95 SHA `71ef0f54b1422efb965e1e7e7375b1455c563319`, use that checkout and a fresh PostgreSQL clone of the completed **packed** stage below. Keep both transfer flags true and run `npm test -- tests/api.test.ts -t 'isolates roles and drafts'`. The packed fixture retains an accepted registered transfer into SPT. A newly appointed SPT PIC gets HTTP 200 on the shared queue even though the specific new pre-registration case remains private.

For the billing report, use a separate empty migrated and seeded `staylink_issue58_*_test` database for each run. Run the same focused test first with both flags unset and then with both set to `false`. The original assertion returned 409 in both clean unmoved controls. The candidate also explicitly checks the moved-case 404 under both settings and the recipient PPSK's 409 with transfers enabled. The original report alone does not establish that the mismatched request used an unmoved case with baseline PPSK authority.

## 1. Generate the canonical history

Use a private run directory outside the checkout and a new six-character hexadecimal suffix for every rehearsal. Provide `WP02_PG_CONTAINER` and `WP02_PG_ADMIN` for the disposable local PostgreSQL container. `WP02_PG_URL` is the fixture role's private `postgresql://…@127.0.0.1:5432/postgres` URL. The admin needs permission to create fresh databases owned by that fixture role. Use `WP02_ORACLE_CONTAINER` for the existing disposable Oracle Free container. The helpers require loopback port mappings and create new objects. A name collision fails the run.

```bash
npm ci
npm run db:generate
npm run build
umask 077
run=$(mktemp -d)
suffix=$(openssl rand -hex 3)
bash scripts/wp02/generate-history.sh "$suffix" "$run/history"
bash scripts/wp02/provision-oracle.sh "$suffix" "$run/oracle"
```

The generator uses the repository CI fixture settings and overrides both database URLs for each fresh stage. It removes inherited `STAYLINK_*`, `ORACLE_*` and SMTP identity settings. It retains the synthetic MFA and identity keys across the packed, API and H08 stages. The stages are:

1. Seed the packaged Completion fixture. Run the packaged API journey with SKB, financial adjustments, BKT attachments, Records and reopen enabled. The kit settings come from its private `portal.env`.
2. Clone the finished packed stage once. Use the integrated API profile with both transfer flags true. Require 106 passes and one fixture-gated Issue 24 skip. The H05 requests persist through the normal correction and resubmission endpoints.
3. Clone the finished API stage once. Run only PostgreSQL individual Completion parity with `STAYLINK_WP02_H08=true` and the new parity database suffix. The fixture stops after checking the signed rejection letter and its access boundary. The normal Completion parity suite keeps its full later stages.
4. Clone to the canonical source. Add one H15 journal containing 501 events and one synthetic MFA probe. The generator also creates separate malformed-mapping and accumulated-history sources for negative checks. Keys, kits and logs stay private.

The PR #96 canonical audit inventory comprises the following rows. The 501-event H15 journal is included in the baseline count and replayed separately:

- 1,149 baseline audit records.
- 10 `SYNTHETIC_K21_DENIED` records with outcome `DENIED`.
- 11 `SYNTHETIC_K22_DENIED` records with outcome `DENIED`.
- 1,170 records in the final canonical `STL_AUDIT_LOGS` inventory.

The reconciliation utility at `scripts/wp02/audit-reconciliation.ts` requires exact category counts, exact total count, unique valid UUID IDs, the `DENIED` outcome and a baseline count of 1,149. It rejects missing, null, empty and malformed IDs. It also canonicalizes and fingerprints the 21 K21/K22 records so same-count substitutions or content changes are detectable. `scripts/wp02/capture-audit-denials.ts` preserves private packed-stage denial snapshots; `scripts/wp02/compare-audit-stages.ts` compares their exact IDs and canonical row contents with API, H08 and final-history stages. The staged check compares row identity and content. For a standalone capture, set `DATABASE_URL` and `TEST_DATABASE_URL` to the same loopback synthetic database URL. The capture verifies the connected database name before reading audit rows and writes a private snapshot. Row fingerprints express timestamps in UTC with six fractional digits. An offset-free timestamp from the PostgreSQL importer or Oracle snapshot is already in UTC. Timestamp normalization changes the fingerprint format, while retained captures and whole-snapshot checksums preserve the original evidence.

The file `scripts/wp02/expected-history.json` fixes every table count. The H01–H15 business assertions run in addition to exact row counts. The reproducible inventory contains 30 delegation rows. Twenty-nine match the bytes. The one `LEGACY` row has no version, stored SHA-256 `c49fea7425fa7f8699897a97c159c6690267d9003bb78c53fafa8fc15c325d84` and byte SHA-256 `1434643e4cacf49f9844b52074abdb282c4ed6751061e127660a25e324efe25d`. Both BKT byte hashes match. Earlier PR #95 rehearsals used a different corpus and retain their original legacy counts and evidence. Application document metadata is checked in the logical snapshot. External object payloads are outside that snapshot.

## 2. Validate positive and negative restores

```bash
source "$run/history/restore-env.sh"
set -a
source "$run/history/mfa-probe.env"
set +a
ora="$run/oracle"

node --import tsx scripts/oracle/rehearse-canonical-restore.ts \
  "$ora/import-owner.env" "$ora/first-owner.env" "$ora/second-owner.env" \
  >"$run/restore.json"
node --import tsx scripts/wp02/check-negative-import.ts \
  "$ora/negative-owner.env" "$ora/first-owner.env" >"$run/negative.json"
```

Expect one import digest and two matching restore digests, all 40 tables populated, 501 replayed events, three marked H05 revisions and one replayed signed H08 rejection on each restore. Each fresh generation has random identifiers, keys and timestamps, so compare digests **within** a rehearsal. The fixed inventory and scenario assertions must match **across** rehearsals. Expect all three negative checks to leave both target digests unchanged.

## 3. Verify restricted Oracle principals

Apply the existing lab grants using grant-only mode. It leaves the restored rows intact. Verify both restored copies before running any writer. The API can see restored cases and cannot set delegation verdicts. The scanner has the verdict column grant and cannot approve representatives or inspect outbox context. The worker can read its due view and outbox state and cannot read hashes, audit metadata or raw delegation bytes, or change recipient ownership. The probe checks that none inherits system privileges or roles beyond session creation.

```bash
for copy in first second; do
  node --env-file="$ora/$copy-owner.env" --import tsx scripts/oracle/seed.ts --grants-only
  node --import tsx scripts/wp02/check-restored-principals.ts \
    "$ora/$copy-api.env" "$ora/$copy-scanner.env" "$ora/$copy-worker.env"
done
(
  source docs/team4/local-rehearsal/ci-env.sh api
  export ORACLE_LAB_OWNER_ENV="$ora/first-owner.env"
  export ORACLE_LAB_RUNTIME_ENV="$ora/first-api.env"
  export ORACLE_LAB_WORKER_ENV="$ora/first-worker.env"
  npm test -- tests/oracle-rc-journey.test.ts
)
```

The RC journey intentionally writes fresh training cases on the first copy. Preserve the second copy as restore evidence. The delivery assertion uses the restricted worker package and a recording sender. It expects the newest acceptance to send once and the three stale notices to cancel. For actual SMTP 421, post-DATA ambiguity and Malaysia midnight timing, run `tests/oracle-skb-mailpit.test.ts` separately using its dedicated `STL_LAB_FP_SKBT` Oracle Free owner, API, scanner and worker profiles via `ORACLE_SKB_OWNER_ENV`, `ORACLE_SKB_API_ENV`, `ORACLE_SKB_SCANNER_ENV`, `ORACLE_SKB_WORKER_ENV` and `STAYLINK_TEST_ORACLE_SKB_MAILPIT=true`. Use only loopback Mailpit. Preserve the previously reproduced intermittent delivery finding even when a repeat is green.

For Governance closure, Team 2 recommends retaining SKB/Mailpit as a documented residual risk. Keep the existing bounded lab waits and the Malaysia-midnight, two-worker deduplication, temporary SMTP 421 and post-DATA ambiguity controls. When an SMTP outcome is uncertain, reconcile the stable Message-ID and sanitized transport trace before any operator-assisted retry. Collect connection, greeting and DATA/acknowledgement timing in the next dedicated rehearsal. The three bounded-wait PR #95 runs support lab containment. The underlying transport cause and Oracle 19.30 SE2 operational acceptance remain with JTIK. Governance can accept the documented residual for WP-02 closure after limited Team 3 confirmation, with Complete Release and Go Live remaining NO-GO.

To exercise real scanner repository actions and both capacities, use fresh PostgreSQL and Oracle provider fixtures. Set `STAYLINK_TEST_COMPLETION_PARITY=true`, `STAYLINK_SYNTHETIC_BKT_ATTACHMENTS=true` and the six-hex `STAYLINK_COMPLETION_PARITY_DB_SUFFIX`. Bind `ORACLE_LAB_COMPLETION_OWNER_ENV`, `ORACLE_LAB_COMPLETION_RUNTIME_ENV`, `ORACLE_P0_SCANNER_ENV` and `ORACLE_CONSOL_WORKER_ENV` to the corresponding new schema profiles and run `npm test -- tests/completion-provider-parity.test.ts`. Expect four parity cases. The scanner is given only the fixture PDF and uses a synthetic verdict provider.

## 4. Rehearse the registered workflow over loopback HTTPS

Use a separate new parity database `staylink_issue62_personal_completionparity<suffix>_test`, migrated with `npm run db:test:migrate`. The following runs in one private shell to retain the same MFA, identity and callback keys. `registered_db` is the new database name and `registered_suffix` its six-hex suffix. When using the local Docker lab, create it with `docker exec "$WP02_PG_CONTAINER" createdb -U "$WP02_PG_ADMIN" -O "$fixture_role" "$registered_db"`. Set `fixture_role` to the user in `WP02_PG_URL`.

```bash
source docs/team4/local-rehearsal/ci-env.sh completion
export DATABASE_URL="${WP02_PG_URL%/*}/$registered_db" TEST_DATABASE_URL="${WP02_PG_URL%/*}/$registered_db"
npm run db:test:migrate
private="$run/registered"
mkdir -m 700 "$private"
STAYLINK_TEST_COMPLETION_PARITY=true STAYLINK_COMPLETION_PARITY_DB_SUFFIX="$registered_suffix" \
  STAYLINK_COMPLETION_PARITY_KIT_DIR="$private" STAYLINK_COMPLETION_PARITY_UI_FLOW=true \
  npm test -- tests/completion-provider-parity.test.ts -t 'PostgreSQL.*INDIVIDUAL'

unset STAYLINK_SYNTHETIC_PIC_ID STAYLINK_SYNTHETIC_SUPERVISOR_ID \
  STAYLINK_PERSONAL_PIC_SPT_ID STAYLINK_PERSONAL_PIC_SPS_ID STAYLINK_SYNTHETIC_COMPLETION_ASSIGNMENTS
export NODE_ENV=development STAYLINK_HTTPS_REHEARSAL=true STAYLINK_TEST_ISOLATED_API=true
export STAYLINK_COMPLETION_PARITY_UI_FLOW=true STAYLINK_COMPLETION_KIT_FILE="$private/postgresql.json"
export STAYLINK_WP02_TLS_CERT="$private/tls.crt" STAYLINK_WP02_TLS_KEY="$private/tls.key"
openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 1 -subj /CN=localhost \
  -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' \
  -keyout "$STAYLINK_WP02_TLS_KEY" -out "$STAYLINK_WP02_TLS_CERT"
node --env-file="$private/postgresql.env" node_modules/@playwright/test/cli.js test \
  tests/e2e/synthetic-completion.spec.ts -g 'officers complete a registered case' \
  --trace off --output "$private/artifacts"
```

The kit must be generated in UI-flow mode. A completed parity or packaged archive fixture starts at a different state. Keep the CI profile's `API_PORT=3001`, `APP_ORIGIN=https://localhost:5444`, `STAYLINK_DEMO_HOST=true` and loopback SMTP settings. The kit file supplies the JSON Completion appointments and explicit BKT and Records switches. Node's inherited environment wins over `--env-file`, so unset the placeholder allocations and clear any inherited overrides of the kit's feature flags before running. Never shell-source the kit's dotenv JSON assignment. The test checks the PIC and PPSK IDs, all three district PIC allocations and all six Completion appointments against the kit, then verifies case access and state before referral. A deliberately stale SPU PIC setting is rejected before using the fixture. This reproduces a configuration failure mode. It does not establish the precise cause in an unrecorded Team 3 environment.

Playwright owns the local HTTPS preview and a fresh local API process. MFA, its replay guard and both API and authentication limits stay enabled. The workflow checks the ordinary API request budget before opening the final Finance, Records and applicant sessions. Use a new kit for any repeat after a workflow write.

For the combined HTTP regression, use the CI `browser` profile with a separate freshly migrated and seeded `staylink_issue58_*_test` database and the following overrides. The HTTPS and kit-dependent specs are intentionally selected separately.

```bash
export NODE_ENV=development APP_ORIGIN=http://localhost:5362 API_PORT=3162
export STAYLINK_TEST_ISOLATED_API=true STAYLINK_SYNTHETIC_STAFFING=true STAYLINK_SYNTHETIC_CASE_TRANSFERS=true
npm run test:e2e -- --trace off --reporter=line,json
```

Personal Demo remains deferred. Complete Release and Go Live remain **NO-GO**. Oracle 19.30 SE2 operational acceptance remains with JTIK.
