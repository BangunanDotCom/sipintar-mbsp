#!/usr/bin/env bash
# Generate the WP-02 corpus in new databases on a disposable loopback PostgreSQL server.
set -euo pipefail
umask 077

if [[ $# != 2 || ! $1 =~ ^[a-f0-9]{6}$ || -e $2 ]]; then
  echo "Usage: bash scripts/wp02/generate-history.sh NEW_HEX_SUFFIX NEW_PRIVATE_DIRECTORY" >&2
  exit 2
fi
: "${WP02_PG_CONTAINER:?}" "${WP02_PG_ADMIN:?}" "${WP02_PG_URL:?}"
node --input-type=module -e '
  const url = new URL(process.env.WP02_PG_URL);
  if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" ||
    url.port !== "5432" || url.pathname !== "/postgres" || !url.username ||
    !url.password || url.search || url.hash) throw Error("Use the disposable loopback PostgreSQL profile.");
'
db_owner=$(node -p 'decodeURIComponent(new URL(process.env.WP02_PG_URL).username)')
[[ $db_owner =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ && $WP02_PG_ADMIN =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ ]]
docker port "$WP02_PG_CONTAINER" 5432/tcp | awk '
  $0 == "127.0.0.1:5432" { found=1; next }
  { exit 1 }
  END { if (!found) exit 1 }
'
for inherited in "${!STAYLINK_@}" "${!ORACLE_@}"; do unset "$inherited"; done
unset SMTP_USER SMTP_PASSWORD MAIL_FROM

suffix=$1
mkdir -m 700 -- "$2"
out=$(cd -- "$2" && pwd)
packed_db=staylink_issue62_personal_completionwp${suffix}_test
api_db=staylink_issue58_wp02_api${suffix}_test
h08_db=staylink_issue62_personal_completionparity${suffix}_test
history_db=staylink_issue58_wp02_history${suffix}_test
invalid_db=staylink_issue58_wp02_invalid${suffix}_test
accumulated_db=staylink_issue58_wp02_extra${suffix}_test

new_db() {
  docker exec "$WP02_PG_CONTAINER" createdb -U "$WP02_PG_ADMIN" -O "$db_owner" "$@"
}

profile() {
  source docs/team4/local-rehearsal/ci-env.sh "$1"
  export DATABASE_URL="${WP02_PG_URL%/*}/$2" TEST_DATABASE_URL="${WP02_PG_URL%/*}/$2"
}

new_db "$packed_db"
profile completion "$packed_db"
for key in MFA_ENCRYPTION_KEY IDENTITY_DATA_KEY; do
  printf 'export %s=%q\n' "$key" "${!key}" >> "$out/keys.sh"
done
npm run db:test:migrate >"$out/migrate.log" 2>&1
npm run db:seed >"$out/seed.log" 2>&1
(
  export NODE_ENV=development
  unset STAYLINK_SYNTHETIC_PIC_ID STAYLINK_SYNTHETIC_SUPERVISOR_ID STAYLINK_SYNTHETIC_CALLBACK_KEY
  node scripts/demo-host-readiness.mjs --prepare >"$out/prepare.log" 2>&1
  kit="$(npm run --silent db:uat-demo | sed -n 's/^Kit latihan ditulis ke //p')"
  test -f "$kit/portal.env"
  export STAYLINK_COMPLETION_KIT_FILE="$kit/accounts.json" STAYLINK_SYNTHETIC_SECOND_UNIT_FEE_SEN=1234
  export STAYLINK_SKB_MAIL_FIXTURE=true STAYLINK_SYNTHETIC_FINANCIAL_ADJUSTMENTS=true
  export STAYLINK_SYNTHETIC_BKT=true STAYLINK_SYNTHETIC_BKT_ATTACHMENTS=true
  export STAYLINK_SYNTHETIC_RECORDS=true STAYLINK_SYNTHETIC_REOPEN=true
  node --env-file="$kit/portal.env" node_modules/vitest/vitest.mjs run tests/synthetic-completion-api.test.ts >"$out/packed.log" 2>&1
)

(
  profile completion "$packed_db"
  source "$out/keys.sh"
  node --import tsx scripts/wp02/capture-audit-denials.ts "$out/packed-audit-denials.json"
)

new_db -T "$packed_db" "$api_db"
(
  profile api "$api_db"
  source "$out/keys.sh"
  export STAYLINK_SYNTHETIC_CASE_TRANSFERS=true STAYLINK_SYNTHETIC_REGISTERED_TRANSFERS=true
  npm test -- tests/api.test.ts >"$out/api.log" 2>&1
)
rg -q 'Tests +106 passed' "$out/api.log"
(
  profile api "$api_db"
  source "$out/keys.sh"
  node --import tsx scripts/wp02/capture-audit-denials.ts "$out/api-audit-denials.json"
)

new_db -T "$api_db" "$h08_db"
(
  profile completion "$h08_db"
  source "$out/keys.sh"
  export STAYLINK_TEST_COMPLETION_PARITY=true STAYLINK_COMPLETION_PARITY_DB_SUFFIX="$suffix" STAYLINK_WP02_H08=true
  npm test -- tests/completion-provider-parity.test.ts -t 'PostgreSQL.*INDIVIDUAL' >"$out/h08.log" 2>&1
)
rg -q 'Tests +1 passed' "$out/h08.log"
(
  profile completion "$h08_db"
  source "$out/keys.sh"
  node --import tsx scripts/wp02/capture-audit-denials.ts "$out/h08-audit-denials.json"
)

new_db -T "$h08_db" "$history_db"
profile api "$history_db"
source "$out/keys.sh"
node --import tsx scripts/wp02/retain-long-history.ts >"$out/h15.json"
node --import tsx scripts/wp02/seed-restore-mfa.ts >"$out/mfa-probe.env"
(
  node --import tsx scripts/wp02/capture-audit-denials.ts "$out/final-audit-denials.json"
)
node --import tsx scripts/wp02/compare-audit-stages.ts \
  "$out/packed-audit-denials.json" \
  "$out/api-audit-denials.json" \
  "$out/h08-audit-denials.json" \
  "$out/final-audit-denials.json" \
  >"$out/audit-stage-reconciliation.json"

new_db -T "$history_db" "$invalid_db"
docker exec "$WP02_PG_CONTAINER" psql -U "$WP02_PG_ADMIN" -d "$invalid_db" -v ON_ERROR_STOP=1 \
  -c 'ALTER TABLE synthetic_reopen_links ADD COLUMN wp02_schema_drift text' >"$out/schema-drift.log"
new_db -T "$history_db" "$accumulated_db"
(
  export DATABASE_URL="${WP02_PG_URL%/*}/$accumulated_db" TEST_DATABASE_URL="${WP02_PG_URL%/*}/$accumulated_db"
  node --import tsx scripts/wp02/seed-restore-mfa.ts >"$out/accumulated-probe.env"
)
export ORACLE_LAB_POSTGRES_URL="$DATABASE_URL" WP02_INVALID_POSTGRES_URL="${WP02_PG_URL%/*}/$invalid_db"
export WP02_ACCUMULATED_POSTGRES_URL="${WP02_PG_URL%/*}/$accumulated_db"
for key in ORACLE_LAB_POSTGRES_URL WP02_INVALID_POSTGRES_URL WP02_ACCUMULATED_POSTGRES_URL MFA_ENCRYPTION_KEY; do
  printf 'export %s=%q\n' "$key" "${!key}" >> "$out/restore-env.sh"
done
printf 'Private rehearsal evidence saved in %s\n' "$out"
