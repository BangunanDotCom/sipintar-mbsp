#!/usr/bin/env bash
# K16 upgrade rehearsal (synthetic only). Usage: k16-upgrade.sh <baseline-worktree> <label> [populate]
# 1) create a database with the baseline line's migrator (and seed; with
#    "populate", also that line's completion journey); 2) apply the unified
#    candidate's migrations; 3) show equivalence records and the unified
#    outbox functions; 4) run the candidate's completion journey against the
#    upgraded database; 5) dump/restore and compare.
set -euo pipefail
S=${SCRATCH:?}; BASE=$1; LABEL=$2; POPULATE=${3:-}
RC=$(cd "$(dirname "$0")/../../.." && pwd)
DB=staylink_issue62_personal_completion${LABEL}_test
source "$S/tools/ci-env.sh" completion
export DATABASE_URL=${DATABASE_URL%/*}/$DB TEST_DATABASE_URL=${DATABASE_URL%/*}/$DB
q() { psql -X -h 127.0.0.1 -U postgres -d $DB -Atc "$1"; }
psql -q -h 127.0.0.1 -U postgres -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" -c "CREATE DATABASE $DB OWNER staylink_fixture" 2>/dev/null
cd "$BASE"
npm run --silent db:test:migrate >/dev/null
npm run --silent db:seed >/dev/null 2>&1 && echo "baseline seed: ok" || echo "baseline seed: not run (baseline client differs)"
if [[ -n $POPULATE ]]; then
  ( export NODE_ENV=development; unset STAYLINK_SYNTHETIC_PIC_ID STAYLINK_SYNTHETIC_SUPERVISOR_ID STAYLINK_SYNTHETIC_CALLBACK_KEY
    kit="$(npm run --silent db:uat-demo | sed -n 's/^Kit latihan ditulis ke //p')"
    export STAYLINK_SKB_MAIL_FIXTURE=true STAYLINK_SYNTHETIC_FINANCIAL_ADJUSTMENTS=true STAYLINK_SYNTHETIC_BKT=true \
      STAYLINK_SYNTHETIC_BKT_ATTACHMENTS=true STAYLINK_SYNTHETIC_RECORDS=true STAYLINK_SYNTHETIC_REOPEN=true \
      STAYLINK_COMPLETION_KIT_FILE="$kit/accounts.json" STAYLINK_SYNTHETIC_SECOND_UNIT_FEE_SEN=1234
    node --env-file="$kit/portal.env" node_modules/vitest/vitest.mjs run tests/synthetic-completion-api.test.ts 2>&1 | grep -E "Tests " | sed 's/^/baseline journey: /' )
fi
echo "baseline: migrations=$(q 'SELECT count(*) FROM _staylink_migrations') submissions=$(q 'SELECT count(*) FROM synthetic_submissions') audit=$(q 'SELECT count(*) FROM audit_logs')"
before=$(q "SELECT encode(sha256(convert_to(string_agg(name||checksum, ',' ORDER BY name),'UTF8')),'hex') FROM _staylink_migrations")
cd "$RC"
npm run --silent db:test:migrate
npm run --silent db:seed >/dev/null && echo "candidate seed (roles/permissions, idempotent): ok"
after=$(q "SELECT encode(sha256(convert_to(string_agg(name||checksum, ',' ORDER BY name),'UTF8')),'hex') FROM _staylink_migrations WHERE name IN (SELECT name FROM _staylink_migrations ORDER BY applied_at LIMIT (SELECT count(*) FROM _staylink_migrations WHERE applied_at < (SELECT min(applied_at) FROM _staylink_migrations WHERE name='202612150030_outbox_function_reconciliation')) )")
echo "equivalence records: $(q "SELECT string_agg(name||' -> '||equivalent_of, '; ') FROM _staylink_migrations WHERE equivalent_of IS NOT NULL")"
echo "outbox functions: $(q "SELECT string_agg(proname, ',' ORDER BY proname) FROM pg_proc WHERE proname LIKE 'staylink_%outbox%'")"
echo "case-transfer branch present: $(q "SELECT position('STAFF_CASE_TRANSFER' in prosrc) > 0 FROM pg_proc WHERE proname='staylink_outbox_claimed_case'") ; notify maps transfers: $(q "SELECT position('TRAINING_CASE_TRANSFER' in prosrc) > 0 FROM pg_proc WHERE proname='staylink_outbox_notify'")"
echo "public EXECUTE on outbox functions: $(q "SELECT count(*) FROM pg_proc WHERE proname LIKE 'staylink_%outbox%' AND has_function_privilege('public', oid, 'EXECUTE')")"
echo "post-upgrade: migrations=$(q 'SELECT count(*) FROM _staylink_migrations') submissions=$(q 'SELECT count(*) FROM synthetic_submissions') audit=$(q 'SELECT count(*) FROM audit_logs')"
# The candidate's own journey on the upgraded database (the demo kit needs a
# database without accounts, so only for an unpopulated baseline).
[[ -z $POPULATE ]] && ( export NODE_ENV=development; unset STAYLINK_SYNTHETIC_PIC_ID STAYLINK_SYNTHETIC_SUPERVISOR_ID STAYLINK_SYNTHETIC_CALLBACK_KEY
  kit="$(npm run --silent db:uat-demo | sed -n 's/^Kit latihan ditulis ke //p')"
  export STAYLINK_SKB_MAIL_FIXTURE=true STAYLINK_SYNTHETIC_FINANCIAL_ADJUSTMENTS=true STAYLINK_SYNTHETIC_BKT=true \
    STAYLINK_SYNTHETIC_BKT_ATTACHMENTS=true STAYLINK_SYNTHETIC_RECORDS=true STAYLINK_SYNTHETIC_REOPEN=true \
    STAYLINK_COMPLETION_KIT_FILE="$kit/accounts.json" STAYLINK_SYNTHETIC_SECOND_UNIT_FEE_SEN=1234
  node --env-file="$kit/portal.env" node_modules/vitest/vitest.mjs run tests/synthetic-completion-api.test.ts 2>&1 | grep -E "Tests " | sed 's/^/candidate journey on upgraded DB: /' ) || true
R=staylink_issue62_restorek16${LABEL}_test
psql -q -h 127.0.0.1 -U postgres -c "DROP DATABASE IF EXISTS $R WITH (FORCE)" -c "CREATE DATABASE $R OWNER staylink_fixture" 2>/dev/null
PATH="$S/tools/docker-shim:$PATH" bash scripts/rehearse-synthetic-restore.sh local-pg staylink_fixture $DB $R
