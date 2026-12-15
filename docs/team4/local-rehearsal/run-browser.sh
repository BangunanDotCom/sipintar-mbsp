#!/usr/bin/env bash
# Local mirror of the CI "browser"/"kit" Playwright job. No Docker; SMTP is the fake-mailpit stand-in.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); S=${REHEARSAL_WORK:-$(mktemp -d)}; T=$HERE
suite=${1:-browser}; shift || true
cd "$HERE/../../.."
source $HERE/ci-env.sh $suite
[[ ${RESET:-1} == 1 ]] && psql -q -h 127.0.0.1 -U postgres -c "DROP DATABASE IF EXISTS $( basename $DATABASE_URL ) WITH (FORCE)" -c "CREATE DATABASE $( basename $DATABASE_URL ) OWNER staylink_fixture" >/dev/null
[[ ${RESET:-1} == 0 ]] || npm run db:test:migrate >/dev/null 2>&1 && npm run db:seed >/dev/null 2>&1 || { echo migrate/seed failed; exit 1; }
export NODE_ENV=development CHROMIUM_PATH=/opt/pw-browsers/chromium-1243/chrome-linux64/chrome
if [[ $suite == kit ]]; then
  kit="$(npm run --silent db:uat-demo | sed -n 's/^Kit latihan ditulis ke //p')"
  unset STAYLINK_SYNTHETIC_PIC_ID STAYLINK_SYNTHETIC_SUPERVISOR_ID STAYLINK_SYNTHETIC_CALLBACK_KEY STAYLINK_SYNTHETIC_DISTRICT
  node --env-file="$kit/portal.env" scripts/uat-preflight.mjs kit --kit "$kit" >/dev/null && echo PREFLIGHT_OK || echo PREFLIGHT_FAILED
  set -a; source "$kit/portal.env"; set +a
  export STAYLINK_UAT_KIT_FILE="$kit/accounts.json"
fi
npx concurrently -k 'npm:dev:api' 'vite --config apps/web/vite.config.ts --host 127.0.0.1 --strictPort' > $S/browser-servers.log 2>&1 &
server=$!
trap 'kill -TERM "$server" 2>/dev/null; pkill -f "vite --config apps/web" 2>/dev/null; pkill -f "tsx.*apps/api" 2>/dev/null' EXIT
for i in $(seq 1 60); do curl -fsS http://127.0.0.1:5173/api/health >/dev/null 2>&1 && break; sleep 1; done
curl -fsS http://127.0.0.1:5173/api/health >/dev/null || { echo SERVERS_NOT_READY; tail -30 $S/browser-servers.log; exit 1; }
echo SERVERS_READY
npx playwright test --trace off "$@"
