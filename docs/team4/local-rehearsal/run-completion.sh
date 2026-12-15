#!/usr/bin/env bash
# Recreates the CI "completion" API job locally: fresh DB, kit, preflight, Completion vitest.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); S=${REHEARSAL_WORK:-$(mktemp -d)}; T=$HERE
cd "$HERE/../../.."
source $HERE/ci-env.sh completion
psql -q -h 127.0.0.1 -U postgres -c "DROP DATABASE IF EXISTS $( basename $DATABASE_URL ) WITH (FORCE)" -c "CREATE DATABASE $( basename $DATABASE_URL ) OWNER staylink_fixture" >/dev/null
npm run db:test:migrate >/dev/null 2>&1 && npm run db:seed >/dev/null 2>&1 || { echo migrate/seed failed; exit 1; }
export NODE_ENV=development
unset STAYLINK_SYNTHETIC_PIC_ID STAYLINK_SYNTHETIC_SUPERVISOR_ID STAYLINK_SYNTHETIC_CALLBACK_KEY
kit="$(npm run --silent db:uat-demo | sed -n 's/^Kit latihan ditulis ke //p')"
node --env-file="$kit/portal.env" scripts/uat-preflight.mjs kit --kit "$kit" >/dev/null && echo PREFLIGHT_OK || { echo PREFLIGHT_FAILED; node --env-file="$kit/portal.env" scripts/uat-preflight.mjs kit --kit "$kit" | tail -3; }
export STAYLINK_SKB_MAIL_FIXTURE=true STAYLINK_SYNTHETIC_FINANCIAL_ADJUSTMENTS=true STAYLINK_SYNTHETIC_BKT=true \
  STAYLINK_SYNTHETIC_BKT_ATTACHMENTS=true STAYLINK_SYNTHETIC_RECORDS=true STAYLINK_SYNTHETIC_REOPEN=true \
  STAYLINK_COMPLETION_KIT_FILE="$kit/accounts.json" STAYLINK_SYNTHETIC_SECOND_UNIT_FEE_SEN=1234
ls "$kit"; cat "$kit/demo.env"; node --env-file="$kit/portal.env" node_modules/vitest/vitest.mjs run tests/synthetic-completion-api.test.ts "$@"
