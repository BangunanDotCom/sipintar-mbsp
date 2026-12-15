# Team 4 local rehearsal (Claude cloud environment, no Docker)

These scripts reproduce the `.github/workflows/staylink-synthetic-uat.yml` jobs inside a Claude cloud container. The container has PostgreSQL 16 and a preinstalled Chromium, but **no Docker daemon** and no network access to Docker Hub. They use synthetic data only, add no infrastructure and cost nothing extra.

## Two stand-ins — read before citing any evidence

| Real component in CI | Local stand-in | What the stand-in does **not** prove |
| --- | --- | --- |
| Mailpit container (SMTP 1025, HTTP 8025) | `fake-mailpit.mjs`: a minimal SMTP receiver plus a Mailpit-shaped `/api/v1/messages` JSON API | Real Mailpit parsing and storage, MIME edge cases, Mailpit's search API. **E-mail steps that pass here are "SMTP stand-in evidence", not Mailpit delivery evidence.** |
| `nginx:1.28-alpine` with `deploy/demo/linux/staylink-demo.nginx.conf` | `tls-standin.mjs`: a Node TLS server with the same listener, static root, SPA fallback, `/api` proxy headers (`Host`, `X-Forwarded-Proto`, `X-Staylink-Demo-Client`), CSP and security headers, and a 29 MiB body limit | That the Nginx config itself is valid (`nginx -t`), Nginx TLS cipher defaults, Nginx buffering and timeouts. **HTTPS browser results here are "TLS stand-in evidence".** |

CI with the real containers remains the evidence of record. These runs only show that the application behaves correctly behind an equivalent front end.

## Prerequisites

- PostgreSQL on `127.0.0.1:5432` with a superuser `postgres` and a login `staylink_fixture/staylink_fixture` (matches CI).
- `node fake-mailpit.mjs &` (from this folder) running before any run that sends mail.
- `npm ci && npm run db:generate`.
- The Playwright config uses `CHROMIUM_PATH`; the scripts point it at `/opt/pw-browsers/chromium-1243/chrome-linux64/chrome`.
- `ci-env.sh` generates fresh synthetic keys for each run. No secret is stored here.

## Scripts

| Script | CI job mirrored |
| --- | --- |
| `run-completion.sh` | `completion`: the vitest journey with the 13-account kit and `PREFLIGHT_OK` |
| `run-browser.sh browser` / `run-browser.sh kit tests/e2e/synthetic-portal.spec.ts` | `browser` / `kit` (Vite dev server + API over HTTP) |
| `run-https-completion.sh` | `completion` HTTPS step (`rehearse-demo-host.sh --completion`) |
| `run-https.sh demo` / `run-https.sh personal` | `demo` (5443) and `personal` (5444) HTTPS rehearsals |

Set `REHEARSAL_WORK=<dir>` to keep logs and temporary files in a known directory.

## Results recorded by Team 4 (2026-12-15, branch `claude/quirky-einstein-8ng0yy`)

| Run | Result | Evidence class |
| --- | --- | --- |
| `browser` (all 33 specs, HTTP) | 27 passed, 6 skipped. The skipped specs need HTTPS or flags and were run separately below | SMTP stand-in for the e-mail activation, reset and invitation steps |
| `browser` + `STAYLINK_SYNTHETIC_CASE_TRANSFERS`/`STAFFING` (after the synthetic-portal journey) | case-transfers 1 passed, staffing 1 passed | — |
| `kit` | synthetic-portal 1 passed, `PREFLIGHT_OK` | — |
| `completion` (HTTPS) | API journey 1 passed. Browser: applicant letters 1 passed, PPSK district summary 1 passed | TLS stand-in |
| `demo` (HTTPS 5443) | demo-host + synthetic-portal 2 passed; portal (two companies) + staffing 2 passed; case-transfers 1 passed | TLS stand-in, SMTP stand-in |
| `personal` (HTTPS 5444) | personal-demo 1 passed, `STAGE_OK` | TLS stand-in |

Chromium's background requests to `accounts.google.com` are refused by the environment's network policy. They are unrelated to the application and do not affect results.

**Defect found by this rehearsal and fixed.** The first HTTPS completion run failed the PPSK district-summary spec. The cause was a Team 4 test fixture (commit `1700470`) that shared the journey case's application draft, so its transfer also moved the closed journey case to SPT. Fixed in `2b76b6e`. Test-only; no application change.
