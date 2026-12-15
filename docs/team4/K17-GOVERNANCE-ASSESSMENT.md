# K17 — Repository governance assessment (read-only)

Date: 2026-12-15. Method: GitHub REST API (`gh api`, read calls only) and a local `git` history scan.
**No setting was changed.** Visibility, permissions, branch protection, rulesets, Actions settings and team
access are untouched. This is an assessment for the owner; every change below needs owner approval.

## 1. Observed state

| Area | Observed | Source |
|---|---|---|
| Visibility | **Public**, owner type *User* (personal account, not an organization), forking allowed | `GET /repos/...` |
| Default branch | `main` | same |
| Branch protection `main` | **None** (404 "Branch not protected") | `GET /branches/main/protection` |
| Branch protection `staylink-mbsp-phase1` | **None** | same |
| Rulesets | **None** (`[]`) | `GET /rulesets` |
| Secret scanning / push protection | Enabled / enabled (validity checks and non-provider patterns disabled) | `security_and_analysis` |
| Dependabot security updates | Disabled | same |
| Auto-merge / delete-branch-on-merge | Disabled / disabled | same |
| Teams with access | None (`[]`) | `GET /teams` |
| Collaborators, Actions permissions, Actions secret names, environments, app installation | **Not readable from this session** (proxy returns 403 / 401). Must be checked by the owner in Settings. | — |
| Workflows on `main` | Only `staylink-weekly-audit.yml` (schedule + manual) | `git ls-tree origin/main` |
| Workflows known to GitHub | 6 active (branch checks, phase-1 checks ×3, synthetic UAT, weekly audit) | `GET /actions/workflows` |
| Open stacked draft PRs | #86, #87, #88, #89, #90, #91 — none targets `main` or `staylink-mbsp-phase1` | `GET /pulls/{n}` |
| CI on PR #90 head `97e8743` / PR #91 head `3f549fc` | **0 check runs, 0 statuses** | `GET /commits/{sha}/check-runs` |
| Agent instruction files | `AGENTS.md` present (used by Codex-style agents); no `CLAUDE.md`, `.claude/` or `.codex/` | working tree |

## 2. Stacked-PR trigger gap (material)

`staylink-checks.yml` runs on `pull_request` only for bases `main` and `staylink-mbsp-phase1`; `staylink-synthetic-uat.yml`
runs on `push` only for a fixed list of `issue-*`/`feature/*`/`security/*` branches. Every current Team 1–4 PR is stacked
on another feature branch, so **no workflow runs on any of them**. All Team 4 test evidence is local execution in this
session; none of it is GitHub-hosted CI. Suggested (owner-approved) options:

1. Add `pull_request: {}` (all bases) to `staylink-checks.yml`, or a `branches: ['**']` filter; or
2. Add `claude/**`, `team4/**`, `integration/**`, `fix/**` to the synthetic-UAT push list; and
3. Use `workflow_dispatch` against each head branch for a one-off run before review.

## 3. Risks

| # | Risk | Severity | Note |
|---|---|---|---|
| G-1 | `main` and `staylink-mbsp-phase1` are unprotected: any writer can push or force-push, and merges need no review or passing checks | High | AGENTS.md hard-stops are policy only; nothing technical enforces them |
| G-2 | Public repository holds municipal workflow logic, Oracle DDL, privilege models and test evidence | Medium | No secrets were found (see §4), but threat-model detail is public; keep "synthetic data only" strict |
| G-3 | Stacked PRs get no CI (§2) | High | Reviewers cannot rely on green checks |
| G-4 | Dependabot security updates disabled | Low | `npm audit` is 0 at `7b2d312`; the weekly audit workflow partially covers this |
| G-5 | Collaborator roles, Actions token permissions and secrets inventory could not be verified here | Unknown | Owner check required |

## 4. Secrets-in-history scan (no paid tooling)

`git fetch` of all 84 remote branches (856 commits), then `git log --all -p` pattern scan for AWS keys, private-key
headers, GitHub/Slack/OpenAI/Google token formats and Cloudflare API tokens: **no match**. Secret-like file names in
history: only `.env.example` and `apps/web/.env.example` (placeholders). Assignment scan for `*PASSWORD/SECRET/TOKEN=`
found only SQL bind parameters (`:tokenHash`, `:passwordHash`) and fixture values. This is a heuristic scan, not a
substitute for GitHub secret scanning (which is enabled) or an independent review.

## 5. Impact of possible changes (assessment only — do not apply without owner approval)

| Possible change | Effect | Cost / plan caveat (verify against GitHub's current plan documentation before deciding) |
|---|---|---|
| Protect `main` and `staylink-mbsp-phase1` (require PR, 1 review, required checks, no force-push) | Enforces AGENTS.md hard stops technically | Free for public repositories. For a **private** repository on a personal Free plan, branch protection/rulesets are generally not available — would need a paid plan |
| Make the repository private | Hides design detail (G-2) | GitHub-hosted Actions minutes become metered against the plan allowance; secret scanning/push protection for private repositories generally needs a paid add-on; branch protection caveat above. Conflicts with "no additional paid infrastructure" unless approved |
| Required checks | Must match job names that actually run on the PR base; fix §2 first or PRs will be blocked forever | None |
| Move to an organization with teams | Enables team-level access for Teams 1–4 and CODEOWNERS review | Organization Free plan exists; private-repo features as above |
| Enable Dependabot security updates | Automatic dependency PRs | Free |

## 6. Agent compatibility

- **Claude Code (this session)**: works through a proxy that allows `gh api` REST only; GraphQL, `gh pr`, Actions
  settings and collaborator endpoints are refused. It reads `AGENTS.md` via the session context. A `CLAUDE.md` is not
  required; if added it should point to `AGENTS.md` instead of duplicating it.
- **Codex-style agents**: read `AGENTS.md` natively.
- Both are bound only by policy until G-1 is fixed. Per AGENTS.md "Agent readiness", unattended coding is **not**
  enabled: there is no configured runner, task intake or branch protection.

## 7. Owner decisions required

1. Approve branch protection on `main` and `staylink-mbsp-phase1` (and decide reviewer count and required checks).
2. Decide whether stacked PRs should trigger CI (§2 options) — needed before any green-check claim.
3. Decide visibility (public vs private), weighing G-2 against the plan/cost caveats in §5.
4. Verify collaborator list, Actions workflow permissions and Actions secret inventory (not readable here).
