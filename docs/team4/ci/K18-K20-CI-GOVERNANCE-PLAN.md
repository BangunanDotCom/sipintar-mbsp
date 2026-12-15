# K18–K20 — CI and repository governance plan (staged, not activated)

Status: **PREPARED, NOT ACTIVATED.** Nothing in this folder triggers a workflow run or changes a repository setting. Activation is an owner action.

Approval basis: issue #68 comment 7729310288 (BangunanDotCom, 2026-12-15T08:58:48Z) — K18 protect `main`/`staylink-mbsp-phase1`; K19 stacked-PR CI with concurrency and a quota/cost review; K20 private repo only after an impact review, with no paid subscription without approval.

## 1. What was found (K17 recap)

| Item | Current state |
|---|---|
| Visibility | Public, user-owned |
| Branch protection / rulesets | None on any branch |
| `staylink-checks.yml` | `pull_request` into `main` / `staylink-mbsp-phase1` only |
| `staylink-synthetic-uat.yml` | `push` on a fixed list of 20 Team 1–3 branch names |
| Stacked PRs (e.g. PR #90 → #87 head, PR #91 → RC) | **0 checks** — neither workflow matches |
| Secret scanning / push protection | Enabled |
| Dependabot | Disabled |

## 2. Quota and cost review (K19, K23)

- This session cannot read Actions usage or billing: the `/settings/billing/actions`, Actions settings, collaborator and secrets endpoints are refused by the session's network proxy (403). **The quota is therefore UNVERIFIED** and no chargeable run was started.
- Under GitHub's published terms, standard GitHub-hosted runners are free and unmetered for **public** repositories. For a **private** repository on a free personal plan, Linux minutes are metered against a monthly allowance and then billed or blocked depending on the spending limit (default USD 0 = blocked, not billed).
- Estimated load per PR push (from the existing UAT workflow timings, ubuntu-24.04):
  - static checks: about 6–9 min;
  - PostgreSQL integration (api, completion): about 2 × 10–15 min;
  - browser integration (4 suites): about 4 × 12–20 min, only when labelled `ci:browser`.
  - Default total: about **26–40 runner-min per push**; with the browser label, about **75–120**.
- If K20 moves the repository to private, the default path at about 10 pushes a week is roughly 1,000–1,600 min a month. That can exceed a free personal allowance, so a **separate estimate and approval is required (K23)** before activating on a private repository. Keeping the browser suites label-gated is the main cost control.

## 3. Staged workflow — `staylink-stacked-pr.yml`

The YAML was parsed with the repository's `yaml` package; it has 3 jobs and parses without error. It has not been run on GitHub.

| Control | Implementation |
|---|---|
| Stacked PRs | `pull_request` with no `branches:` filter, so every base is covered |
| Untrusted PRs | No `pull_request_target`, no `secrets.*`; fixture keys are generated per run with `openssl rand` and masked |
| Permissions | `permissions: contents: read` at the workflow level |
| Concurrency | `staylink-stacked-pr-<PR number>`, `cancel-in-progress: true` |
| Path filters | `paths-ignore: docs/**, **/*.md` |
| Static vs DB | `static-checks` (typecheck, lint, unit, build, `npm audit`, Cloudflare boundary rehearsal without provisioning) → `postgres-integration` (api, completion, with a `postgres:16` service and Mailpit) → `browser-integration` (label `ci:browser`) |
| Runners | `ubuntu-24.04` GitHub-hosted standard only; no larger or paid runners |
| Deploy | None. No Wrangler, Cloudflare or MBSPPay steps |
| Oracle | Not included. Oracle Free is a container image that needs a separate cost and runtime estimate (K23); see `docs/team4/ORACLE-HANDOVER.md` |

Note on duplication: PRs into `main`/`phase1` would run both `staylink-checks.yml` and this workflow. After activation, the owner may retire `staylink-checks.yml` or keep it as the required `validate` context. Team 4 has not changed it.

Note for the unified RC (PR #91): its Oracle-line `portal.spec.ts` exceeds the 10 logins / 15 min auth limiter from a single source. Before the browser job runs on the RC, route it through `scripts/serve-provider-parity-proxy.mjs` (one loopback source per test; limiter unchanged), as in RC `docs/team4/local-rehearsal/run-browser-parity.sh`. Do not relax the limiter.

## 4. Branch protection payloads (K18)

`branch-protection-main.json` and `branch-protection-phase1.json` are bodies for `PUT /repos/{owner}/{repo}/branches/{branch}/protection`. They set:

- required checks, strict;
- 1 approving review, stale reviews dismissed, last-push approval;
- conversation resolution required;
- no force-push or deletion;
- `enforce_admins: true`.

**Decision for the owner:** the repository is user-owned with one maintainer account. With `enforce_admins: true` and 1 required approval, the owner cannot merge their own PR without a second account to review it. Either add a reviewer account (preferred; segregation of duties) or set `required_approving_review_count` to 0 and rely on the checks. Team 4 will not make this choice.

Owner activation commands (run by the owner, not by Team 4):

```bash
gh api -X PUT repos/BangunanDotCom/sipintar-mbsp/branches/main/protection --input docs/team4/ci/branch-protection-main.json
```

```bash
gh api -X PUT repos/BangunanDotCom/sipintar-mbsp/branches/staylink-mbsp-phase1/protection --input docs/team4/ci/branch-protection-phase1.json
```

```bash
cp docs/team4/ci/staylink-stacked-pr.yml .github/workflows/staylink-stacked-pr.yml
```

Required check names only exist after the workflow has run once. Activate the workflow first, let one PR run, then apply protection.

## 5. K20 — private repository impact review (input for the owner)

| Area | Impact if the repository is made private |
|---|---|
| Actions minutes | Become metered (§2). The default spending limit of 0 blocks runs instead of billing |
| Branch protection | Protection on private repositories needs GitHub Pro/Team for personal accounts. **Making the repository private on a free plan can remove K18 protection** — a paid subscription would need approval (K20) |
| Secret scanning / push protection | Free for public repositories; for private repositories it is part of paid GitHub Advanced Security. **Making the repository private on a free plan would lose push protection** |
| Cloudflare / demo links | No impact identified from the repository side; not verified against Cloudflare (out of scope) |
| External reviewers | Would need explicit collaborator access |

Recommendation: keep the repository public until the owner confirms which plan applies. Exposure is limited because it holds synthetic data only and secret scanning is on. If privacy is required, budget for the plan that keeps branch protection and push protection first.

## 6. Evidence level

- Implemented: staged YAML and JSON files.
- Statically validated: YAML/JSON parse; manual review against the controls above.
- Locally tested: the commands the jobs run are the same ones Team 4 runs locally (see MASTER-DIRECTIVE-STATUS).
- Independently verified: no.
- Operationally accepted: no.
