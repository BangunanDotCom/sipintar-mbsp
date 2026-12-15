#!/usr/bin/env bash
# K21 upgrade rehearsal (synthetic only). 1) populate a database with the
# pre-K21 code (worktree at $PRE, e.g. da092e8) via the completion journey;
# 2) apply current migrations with the checksum-verifying migrator; 3) verify
# the recollection table's constraints, triggers, privileges and that earlier
# checksums are unchanged; 4) run the current completion suite (incl. K21/K22)
# on the upgraded database; 5) dump/restore into a separate database.
set -euo pipefail
S=${SCRATCH:?}; PRE=${PRE:?pre-K21 worktree}; REPO=$(cd "$(dirname "$0")/../../.." && pwd)
DB=staylink_issue62_personal_completionk21_test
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
echo "pre-K21 suite: $(node --env-file="$kit/portal.env" node_modules/vitest/vitest.mjs run tests/synthetic-completion-api.test.ts 2>&1 | grep -E 'Tests ')"
q() { psql -X -h 127.0.0.1 -U postgres -d $DB -Atc "$1"; }
echo "pre-K21: migrations=$(q 'SELECT count(*) FROM _staylink_migrations') table=$(q "SELECT to_regclass('synthetic_recollection_entries')") receipts=$(q "SELECT count(*) FROM synthetic_financial_entries") audit=$(q "SELECT count(*) FROM audit_logs")"
before=$(q "SELECT encode(sha256(convert_to(string_agg(name||checksum, ',' ORDER BY name),'UTF8')),'hex') FROM _staylink_migrations")
rows_before=$(q "SELECT count(*) FROM synthetic_financial_entries")/$(q "SELECT count(*) FROM audit_logs")
cd "$REPO"
npm run --silent db:test:migrate
after=$(q "SELECT encode(sha256(convert_to(string_agg(name||checksum, ',' ORDER BY name),'UTF8')),'hex') FROM _staylink_migrations WHERE name < '202612160010'")
[[ "$before" == "$after" ]] && echo "Existing migration checksums unchanged." || echo "CHECKSUM MISMATCH"
echo "post-K21 migrations=$(q 'SELECT count(*) FROM _staylink_migrations') rows(fin/audit) before=$rows_before after=$(q "SELECT count(*) FROM synthetic_financial_entries")/$(q "SELECT count(*) FROM audit_logs")"
echo "constraints: $(q "SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint WHERE conrelid='synthetic_recollection_entries'::regclass")"
echo "triggers: $(q "SELECT string_agg(tgname||':'||tgenabled::text, ',' ORDER BY tgname) FROM pg_trigger WHERE tgrelid='synthetic_recollection_entries'::regclass AND NOT tgisinternal")"
# The 16-account kit can only be generated on an empty database (by design), so the
# current HTTP suite runs on fresh databases elsewhere. Here: replay the current
# readers over every pre-K21 case, then exercise the new guards on real rows.
node --env-file="$kit/portal.env" node_modules/.bin/tsx docs/team4/local-rehearsal/k21-replay.ts
rec=$(q "SELECT e.id||'|'||e.\"submissionId\"||'|'||e.stage||'|'||a.\"amountSen\" FROM synthetic_financial_entries e JOIN synthetic_financial_adjustments a ON a.\"receiptId\"=e.id AND a.event='REVERSAL' WHERE e.event='RECEIPT' LIMIT 1")
if [[ -n "$rec" ]]; then
  IFS='|' read -r rid sid stage amt <<<"$rec"
  u1=$(q "SELECT id FROM users ORDER BY id LIMIT 1"); u2=$(q "SELECT id FROM users ORDER BY id OFFSET 1 LIMIT 1")
  ins() { echo "INSERT INTO synthetic_recollection_entries (id,\"recollectionId\",\"submissionId\",stage,\"receiptId\",\"receiptEvent\",event,\"amountSen\",\"actorId\",\"activeRole\",reason,\"issuingDistrict\",\"expiresAt\") VALUES (gen_random_uuid(),'$1','$sid',$stage,'$rid','RECEIPT','$2',$3,'$4','X','rehearsal',$5,$6);"; }
  echo "guard exercise on reversed receipt (stage $stage, reversed $amt sen), rolled back:"
  run() { psql -X -h 127.0.0.1 -U postgres -d $DB -Atc "BEGIN; $1 ROLLBACK;" 2>&1 | grep -E 'ERROR|ROLLBACK' | sed 's/^/    /' | tail -1 || true; }
  echo "  over-collect:";  run "$(ins rh-1 ISSUED $((amt+1)) $u1 "'SPU'" "now()+interval '14 days'")"
  echo "  issue+second open:"; run "$(ins rh-1 ISSUED 1 $u1 "'SPU'" "now()+interval '14 days'") $(ins rh-2 ISSUED 1 $u1 "'SPU'" "now()+interval '14 days'")"
  echo "  settle by issuer:"; run "$(ins rh-1 ISSUED 1 $u1 "'SPU'" "now()+interval '14 days'") $(ins rh-1 SETTLED 1 $u1 NULL NULL)"
  echo "  settle by other (expect ROLLBACK only):"; run "$(ins rh-1 ISSUED 1 $u1 "'SPU'" "now()+interval '14 days'") $(ins rh-1 SETTLED 1 $u2 NULL NULL)"
  echo "  update after insert:"; run "$(ins rh-1 ISSUED 1 $u1 "'SPU'" "now()+interval '14 days'") UPDATE synthetic_recollection_entries SET reason='x';"
  echo "  delete after insert:"; run "$(ins rh-1 ISSUED 1 $u1 "'SPU'" "now()+interval '14 days'") DELETE FROM synthetic_recollection_entries;"
fi
echo "rows unchanged after exercise: $(q "SELECT count(*) FROM synthetic_recollection_entries")"
# TRUNCATE guard (statement-level, fires on an empty table too).
echo "truncate blocked: $(psql -X -h 127.0.0.1 -U postgres -d $DB -Atc "BEGIN; TRUNCATE synthetic_recollection_entries; ROLLBACK;" 2>&1 | grep -c ERROR)"
psql -q -h 127.0.0.1 -U postgres -c "DROP DATABASE IF EXISTS staylink_issue62_restorek21_test WITH (FORCE)" -c "CREATE DATABASE staylink_issue62_restorek21_test OWNER staylink_fixture"
PATH="$S/tools/docker-shim:$PATH" bash scripts/rehearse-synthetic-restore.sh local-pg staylink_fixture $DB staylink_issue62_restorek21_test
