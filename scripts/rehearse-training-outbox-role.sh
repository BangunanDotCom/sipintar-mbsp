#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# != 3 ]] || [[ ! "$1" =~ ^[a-zA-Z0-9_.-]+$ ]] || [[ ! "$2" =~ ^[a-zA-Z0-9_]+$ ]] ||
   [[ ! "$3" =~ ^staylink_issue58_[a-z0-9_]+_test$ ]]; then
  echo "Usage: $0 <test-container> <fixture-role> <synthetic-test-db>" >&2
  exit 2
fi

container=$1 owner=$2 database=$3
worker="staylink_proof_$(openssl rand -hex 8)"
password=$(openssl rand -hex 32)
docker_cmd=(docker --host unix:///var/run/docker.sock)
psql() { "${docker_cmd[@]}" exec -i "$container" psql -X -U "$owner" -d "$database" -v ON_ERROR_STOP=1 "$@"; }

node - "$database" <<'NODE'
const url = new URL(process.env.TEST_DATABASE_URL || "");
if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || url.port !== "5432" ||
    url.pathname !== `/${process.argv[2]}` || url.search || url.hash) process.exit(2);
NODE

psql >/dev/null <<SQL
CREATE ROLE $worker LOGIN PASSWORD '$password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
SQL
cleanup() { psql -v worker_role="$worker" >/dev/null <<'SQL'
DROP OWNED BY :"worker_role";
DROP ROLE :"worker_role";
SQL
}
trap cleanup EXIT
psql -v worker_role="$worker" < scripts/postgresql/grant-training-outbox.sql >/dev/null
# K15 (from PR #88): PostgreSQL grants TEMPORARY to PUBLIC by default and an
# inherited grant cannot be revoked per role. The fixture database is
# dedicated to this proof, so revoke it from PUBLIC here.
psql >/dev/null <<SQL
REVOKE TEMPORARY, CREATE ON DATABASE $database FROM PUBLIC;
REVOKE TEMPORARY, CREATE ON DATABASE $database FROM $worker;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL
export STAYLINK_OUTBOX_ROLE_TEST_URL="postgresql://$worker:$password@127.0.0.1:5432/$database"
node node_modules/vitest/vitest.mjs run tests/training-outbox-role.test.ts
