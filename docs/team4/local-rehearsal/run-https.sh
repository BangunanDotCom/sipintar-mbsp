#!/usr/bin/env bash
# Local mirror of `rehearse-demo-host.sh <kit>/portal.env` for the demo (5443) and personal (5444)
# suites, with the Nginx container replaced by tls-standin.mjs. SMTP = fake-mailpit stand-in.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); S=${REHEARSAL_WORK:-$(mktemp -d)}; T=$HERE
cd "$HERE/../../.."
source $HERE/ci-env.sh $suite
port=${APP_ORIGIN##*:}
psql -q -h 127.0.0.1 -U postgres -c "DROP DATABASE IF EXISTS $( basename $DATABASE_URL ) WITH (FORCE)" -c "CREATE DATABASE $( basename $DATABASE_URL ) OWNER staylink_fixture" >/dev/null
npm run db:test:migrate >/dev/null 2>&1 && npm run db:seed >/dev/null 2>&1 || { echo migrate/seed failed; exit 1; }
export NODE_ENV=development
[[ -d apps/web/dist ]] || npm run build >/dev/null 2>&1
unset STAYLINK_SYNTHETIC_PIC_ID STAYLINK_SYNTHETIC_SUPERVISOR_ID STAYLINK_SYNTHETIC_CALLBACK_KEY
node scripts/demo-host-readiness.mjs --prepare >/dev/null
kit="$(npm run --silent db:uat-demo | sed -n 's/^Kit latihan ditulis ke //p')"
[[ $suite == demo ]] && export STAYLINK_SYNTHETIC_STAFFING=true STAYLINK_SYNTHETIC_CASE_TRANSFERS=true
node --env-file="$kit/portal.env" scripts/demo-host-readiness.mjs >/dev/null && echo READINESS_OK || echo READINESS_FAILED
node --env-file="$kit/portal.env" scripts/uat-preflight.mjs kit --kit "$kit" >/dev/null && echo PREFLIGHT_OK || echo PREFLIGHT_FAILED
[[ $port == 5444 ]] && { node --env-file="$kit/portal.env" --import=tsx scripts/personal-demo-stage.ts "$kit" >/dev/null && echo STAGE_OK || echo STAGE_FAILED; }
work=$(mktemp -d -p $S); cp -R apps/web/dist "$work/web"
openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 1 -subj '/CN=localhost' \
  -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' -keyout "$work/key.pem" -out "$work/cert.pem" 2>/dev/null
start_api() { node --env-file="$kit/portal.env" --import=tsx apps/api/src/index.ts > "$work/api.log" 2>&1 & api=$!
  for i in $(seq 1 30); do curl -fsS http://127.0.0.1:3001/api/health >/dev/null 2>&1 && break; sleep 1; done; }
start_api
node $HERE/tls-standin.mjs $port "$work/web" "$work/key.pem" "$work/cert.pem" & proxy=$!
trap 'kill $api $proxy 2>/dev/null; rm -rf "$work"' EXIT
for i in $(seq 1 20); do curl -fsS --cacert "$work/cert.pem" $APP_ORIGIN/api/health >/dev/null 2>&1 && break; sleep 1; done
curl -fsS --cacert "$work/cert.pem" $APP_ORIGIN/api/health >/dev/null && echo HTTPS_READY || { echo HTTPS_NOT_READY; exit 1; }
export STAYLINK_HTTPS_REHEARSAL=true STAYLINK_UAT_KIT_FILE="$kit/accounts.json" CHROMIUM_PATH=/opt/pw-browsers/chromium-1243/chrome-linux64/chrome
pw() { node --env-file="$kit/portal.env" node_modules/@playwright/test/cli.js test --trace off "$@"; }
if [[ $port == 5444 ]]; then pw tests/e2e/personal-demo.spec.ts; exit; fi
pw tests/e2e/synthetic-portal.spec.ts tests/e2e/demo-host.spec.ts
kill $api; wait $api 2>/dev/null; start_api
pw tests/e2e/portal.spec.ts tests/e2e/staffing.spec.ts --grep 'one applicant manages two companies|staffing lab admin'
pw tests/e2e/case-transfers.spec.ts
