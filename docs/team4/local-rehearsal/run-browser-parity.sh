#!/usr/bin/env bash
# RC browser suite through the Oracle-line synthetic parity proxy: each test gets a
# separate loopback source address; backend rate limits stay active. Stand-in SMTP.
set -uo pipefail
S=/tmp/claude-0/s/600445207690/scratchpad
cd "$(dirname "$0")/../../.."
source $S/tools/ci-env.sh browser
psql -q -h 127.0.0.1 -U postgres -c "DROP DATABASE IF EXISTS $( basename $DATABASE_URL ) WITH (FORCE)" -c "CREATE DATABASE $( basename $DATABASE_URL ) OWNER staylink_fixture" >/dev/null
npm run db:test:migrate >/dev/null 2>&1 && npm run db:seed >/dev/null 2>&1 || { echo migrate/seed failed; exit 1; }
export NODE_ENV=development STAYLINK_TEST_PARITY_PROXY=true CHROMIUM_PATH=/opt/pw-browsers/chromium-1243/chrome-linux64/chrome
npx concurrently -k 'npm:dev:api' 'vite --config apps/web/vite.config.ts --host 127.0.0.1 --port 5174 --strictPort' "node scripts/serve-provider-parity-proxy.mjs $S/parity/key.pem $S/parity/cert.pem" > $S/browser-servers.log 2>&1 &
server=$!
trap 'kill -TERM "$server" 2>/dev/null; pkill -f "vite --config apps/web" 2>/dev/null; pkill -f "tsx.*apps/api" 2>/dev/null; pkill -f serve-provider-parity-proxy 2>/dev/null' EXIT
for i in $(seq 1 60); do curl -fsS http://127.0.0.1:5173/api/health >/dev/null 2>&1 && curl -fsS http://127.0.0.1:5173/ >/dev/null 2>&1 && break; sleep 1; done
curl -fsS http://127.0.0.1:5173/api/health >/dev/null || { echo SERVERS_NOT_READY; tail -30 $S/browser-servers.log; exit 1; }
echo SERVERS_READY
npx playwright test --trace off "$@"
