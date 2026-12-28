#!/usr/bin/env bash
# Provision four new schemas and their restricted principals on local Oracle Free.
set -euo pipefail
umask 077
if [[ $# != 2 || ! $1 =~ ^[a-f0-9]{6}$ || -e $2 ]]; then
  echo "Usage: bash scripts/wp02/provision-oracle.sh NEW_HEX_SUFFIX NEW_PRIVATE_DIRECTORY" >&2
  exit 2
fi
: "${WP02_ORACLE_CONTAINER:?}"
port_mapping=$(docker port "$WP02_ORACLE_CONTAINER" 1521/tcp)
[[ $port_mapping =~ ^127\.0\.0\.1:([0-9]{1,5})$ ]]
port=${BASH_REMATCH[1]}
docker exec "$WP02_ORACLE_CONTAINER" healthcheck.sh >/dev/null
for inherited in "${!ORACLE_@}"; do unset "$inherited"; done

suffix=$1
mkdir -m 700 -- "$2"
out=$(cd -- "$2" && pwd)
for copy in import first second negative; do
  case "$copy" in
    import) letter=I;;
    first) letter=A;;
    second) letter=B;;
    negative) letter=N;;
  esac
  owner="STL_LAB_WP02${suffix^^}_$letter"
  sql="$out/$copy.sql"
  printf '%s\n' 'WHENEVER SQLERROR EXIT SQL.SQLCODE' 'ALTER SESSION SET CONTAINER=FREEPDB1;' >"$sql"
  for principal in owner api scanner worker; do
    case "$principal" in
      owner) login=$owner;;
      api) login=${owner}_API;;
      scanner) login=${owner}_SCAN;;
      worker) login=${owner}_WORKER;;
    esac
    password="LabA7$(openssl rand -hex 14)"
    printf 'CREATE USER %s IDENTIFIED BY "%s";\nGRANT CREATE SESSION TO %s;\n' "$login" "$password" "$login" >>"$sql"
    {
      printf '%s\n' 'ORACLE_ENV=isolated-synthetic' 'ORACLE_HOST=127.0.0.1' 'ORACLE_SERVICE=FREEPDB1'
      printf '%s\n' 'ORACLE_EXPECTED_DB_NAME=FREEPDB1' 'ORACLE_EXPECTED_SERVER_VERSION=23.26.4.0.0'
      printf 'ORACLE_PORT=%s\nORACLE_SCHEMA=%s\nORACLE_USER=%s\nORACLE_PASSWORD=%s\n' "$port" "$owner" "$login" "$password"
      printf 'ORACLE_LAB_RUNTIME_USER=%s_API\nORACLE_LAB_DELEGATION_SCANNER_USER=%s_SCAN\nORACLE_LAB_TRAINING_WORKER_USER=%s_WORKER\n' "$owner" "$owner" "$owner"
      for flag in AUTH MANAGEMENT COMPANY_INVITATIONS DOCUMENT_SCAN DRAFTS APPLICANTS DASHBOARD SUBMISSIONS ADMIN COMPLETION FINANCIAL_ADJUSTMENTS; do
        printf 'ORACLE_LAB_ENABLE_%s=true\n' "$flag"
      done
    } >"$out/$copy-$principal.env"
  done
  printf 'ALTER USER %s QUOTA 384M ON USERS;\nGRANT CREATE TABLE, CREATE VIEW, CREATE TRIGGER, CREATE PROCEDURE TO %s;\nGRANT EXECUTE ON SYS.DBMS_CRYPTO TO %s;\nEXIT\n' "$owner" "$owner" "$owner" >>"$sql"
  docker exec -i "$WP02_ORACLE_CONTAINER" sqlplus -s / as sysdba <"$sql" >"$out/$copy-provision.log"
  node --env-file="$out/$copy-owner.env" --import tsx scripts/oracle/install.ts apply >"$out/$copy-migrate.log"
done
