#!/usr/bin/env bash
# K11 upgrade rehearsal (synthetic only). 1) populate a database with the
# pre-K11 code (worktree at $PRE) via the completion journey; 2) apply the
# current migrations with the checksum-verifying migrator; 3) run the
# idempotent invoice-version backfill twice; 4) verify constraints, indexes,
# triggers, privileges and data; 5) dump/restore and compare.
set -euo pipefail
S=${SCRATCH:?}; PRE=${PRE:?pre-K11 worktree}; REPO=$(cd "$(dirname "$0")/../../.." && pwd)
DB=staylink_issue62_personal_completionupg_test
source "$S/tools/ci-env.sh" completion
export DATABASE_URL=${DATABASE_URL%/*}/$DB TEST_DATABASE_URL=${DATABASE_URL%/*}/$DB
psql -q -h 127.0.0.1 -U postgres -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" -c "CREATE DATABASE $DB OWNER staylink_fixture"
cd "$PRE"
npm run --silent db:test:migrate >/dev/null && npm run --silent db:seed >/dev/null
export NODE_ENV=development
unset STAYLINK_SYNTHETIC_PIC_ID STAYLINK_SYNTHETIC_SUPERVISOR_ID STAYLINK_SYNTHETIC_CALLBACK_KEY
kit="$(npm run --silent db:uat-demo | sed -n 's/^Kit latihan ditulis ke //p')"
export STAYLINK_SKB_MAIL_FIXTURE=true STAYLINK_SYNTHETIC_FINANCIAL_ADJUSTMENTS=true STAYLINK_SYNTHETIC_BKT=true \
  STAYLINK_SYNTHETIC_BKT_ATTACHMENTS=true STAYLINK_SYNTHETIC_RECORDS=true STAYLINK_SYNTHETIC_REOPEN=true \
  STAYLINK_COMPLETION_KIT_FILE="$kit/accounts.json" STAYLINK_SYNTHETIC_SECOND_UNIT_FEE_SEN=1234
node --env-file="$kit/portal.env" node_modules/vitest/vitest.mjs run tests/synthetic-completion-api.test.ts 2>&1 | grep -E "Tests "
q() { psql -X -h 127.0.0.1 -U postgres -d $DB -Atc "$1"; }
echo "pre-K11: migrations=$(q 'SELECT count(*) FROM _staylink_migrations') table=$(q "SELECT to_regclass('synthetic_invoice_versions')")"
before=$(q "SELECT encode(sha256(convert_to(string_agg(name||checksum, ',' ORDER BY name),'UTF8')),'hex') FROM _staylink_migrations")
cd "$REPO"
npm run --silent db:test:migrate
after=$(q "SELECT encode(sha256(convert_to(string_agg(name||checksum, ',' ORDER BY name),'UTF8')),'hex') FROM _staylink_migrations WHERE name < '202612150010'")
[[ "$before" == "$after" ]] && echo "Existing migration checksums unchanged."
node --env-file="$kit/portal.env" node_modules/.bin/tsx docs/team4/local-rehearsal/k11-backfill.ts
node --env-file="$kit/portal.env" node_modules/.bin/tsx docs/team4/local-rehearsal/k11-backfill.ts
echo "constraints: $(q "SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint WHERE conrelid='synthetic_invoice_versions'::regclass")"
echo "indexes: $(q "SELECT string_agg(indexname, ',' ORDER BY indexname) FROM pg_indexes WHERE tablename='synthetic_invoice_versions'")"
echo "triggers: $(q "SELECT string_agg(tgname||':'||tgenabled::text, ',' ORDER BY tgname) FROM pg_trigger WHERE tgrelid IN ('synthetic_invoice_versions'::regclass,'synthetic_financial_entries'::regclass) AND NOT tgisinternal")"
echo "rows: $(q "SELECT string_agg(stage||'/'||version||'/'||source||'/'||(\"voidedAt\" IS NOT NULL), ' ' ORDER BY \"submissionId\",stage,version) FROM synthetic_invoice_versions")"
echo "orphan receipts (stage has versions, receipt names none): $(q "SELECT count(*) FROM synthetic_financial_entries e WHERE event='RECEIPT' AND EXISTS (SELECT 1 FROM synthetic_invoice_versions v WHERE v.\"submissionId\"=e.\"submissionId\" AND v.stage=e.stage) AND NOT EXISTS (SELECT 1 FROM synthetic_invoice_versions v WHERE v.\"invoiceId\"=e.\"invoiceId\" AND v.\"voidedAt\" IS NULL)")"
echo "active per stage > 1: $(q "SELECT count(*) FROM (SELECT 1 FROM synthetic_invoice_versions WHERE \"voidedAt\" IS NULL GROUP BY \"submissionId\",stage HAVING count(*)>1) x")"
# Privileges (least-privilege lab role): SELECT/INSERT and void-column UPDATE only.
q "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='stl_k11_api') THEN CREATE ROLE stl_k11_api NOLOGIN; END IF; END \$\$"
q "REVOKE ALL ON synthetic_invoice_versions FROM stl_k11_api; GRANT SELECT, INSERT, UPDATE (\"voidedAt\",\"voidedBy\",\"voidReason\") ON synthetic_invoice_versions TO stl_k11_api"
echo "privileges: insert=$(q "SELECT has_table_privilege('stl_k11_api','synthetic_invoice_versions','INSERT')") delete=$(q "SELECT has_table_privilege('stl_k11_api','synthetic_invoice_versions','DELETE')") truncate=$(q "SELECT has_table_privilege('stl_k11_api','synthetic_invoice_versions','TRUNCATE')") update_amount=$(q "SELECT has_column_privilege('stl_k11_api','synthetic_invoice_versions','amountSen','UPDATE')") update_void=$(q "SELECT has_column_privilege('stl_k11_api','synthetic_invoice_versions','voidedAt','UPDATE')")"
# Rollback: the migration is transactional; a failing statement leaves no partial objects.
psql -q -h 127.0.0.1 -U postgres -c "DROP DATABASE IF EXISTS staylink_issue62_restorek11_test WITH (FORCE)" -c "CREATE DATABASE staylink_issue62_restorek11_test OWNER staylink_fixture"
PATH="$S/tools/docker-shim:$PATH" bash scripts/rehearse-synthetic-restore.sh local-pg staylink_fixture $DB staylink_issue62_restorek11_test
