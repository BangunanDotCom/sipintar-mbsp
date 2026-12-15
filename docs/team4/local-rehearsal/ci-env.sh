# Mirrors .github/workflows/staylink-synthetic-uat.yml integrations env (synthetic only).
suite=${1:-api}
case $suite in
  completion) db=staylink_issue62_personal_completionci_test; origin=https://localhost:5444; demo=true;;
  demo) db=staylink_issue62_hosted_test; origin=https://localhost:5443; demo=true;;
  personal) db=staylink_issue62_personal_ci_test; origin=https://localhost:5444; demo=true;;
  *) db=staylink_issue58_${suite}_test; origin=http://localhost:5173; demo=false;;
esac
export NO_PROXY=localhost,127.0.0.1 no_proxy=localhost,127.0.0.1
export NODE_ENV=test DATABASE_URL=postgresql://staylink_fixture:staylink_fixture@127.0.0.1:5432/$db TEST_DATABASE_URL=postgresql://staylink_fixture:staylink_fixture@127.0.0.1:5432/$db
export APP_ORIGIN=$origin API_PORT=3001 STAYLINK_DEMO_HOST=$demo SMTP_HOST=127.0.0.1 SMTP_PORT=1025 SMTP_SECURE=false SMTP_PRODUCTION_ENABLED=false
export STAYLINK_DOCUMENT_STORE=disabled STAYLINK_LOCAL_DOCUMENT_STORE_ENABLED=false STAYLINK_CLAMAV_ENABLED=false STAYLINK_DOCUMENT_SCAN_BATCH_ENABLED=false
export STAYLINK_SYNTHETIC_PORTAL=true STAYLINK_SYNTHETIC_DISTRICT=SPU
export STAYLINK_SYNTHETIC_RECORDS=$([ $suite = completion ] && echo true || echo false)
export STAYLINK_SYNTHETIC_REMINDERS=$([ $suite = browser ] && echo true || echo false)
# Fresh synthetic keys per shell, as the CI job generates them.
for key in MFA_ENCRYPTION_KEY IDENTITY_DATA_KEY STAYLINK_SYNTHETIC_CALLBACK_KEY; do export "$key=$(openssl rand -hex 32)"; done
export STAYLINK_SYNTHETIC_PIC_ID=$(node -p "crypto.randomUUID()") STAYLINK_SYNTHETIC_SUPERVISOR_ID=$(node -p "crypto.randomUUID()")
