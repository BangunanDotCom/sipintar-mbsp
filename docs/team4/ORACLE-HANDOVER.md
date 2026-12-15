# STAYLink MBSP — Team 4 Oracle integration handover

Status: **handover instructions only.** Team 4 has not merged, rebased or pushed to any Team 1–3 branch. This handover changes no migration history, provider control or security fix. The analysis is in [`PHASE-C-INTEGRATION.md`](PHASE-C-INTEGRATION.md). This file turns it into an ordered checklist for the owner-approved integration team.

## 1. Inputs (verified 2026-12-15)

| Item | Ref | Note |
| --- | --- | --- |
| Functional baseline (K01) | `issue-68-business-module-completion` @ `101e68b` (PR #87) | Starting point for the integration branch |
| Oracle / security candidate | `fix/fa02-inactive-reminder-final-gate` @ `63d5498` (PR #89) | Source of provider and security work |
| Team 4 remediation | `claude/quirky-einstein-8ng0yy` (Draft PR #90) | Replayed last (step 6) |
| Common ancestor | `72b04f6` | 51 conflicted files (Phase C §1) |

Team 4 commits to replay, oldest first. Together they change no schema and add no migration; the new roles are seed rows in `packages/shared` and `prisma/seed.ts`.

```
d765600 feat(completion): decision correction, SKB/Tangguh expiry referral and K07 SLA
2b30a82 feat(billing): void and reissue expired mock invoices without duplicate payment (K05)
3bc9562 fix(completion): queue summary counts all eligible cases (F-07)
7e51841 feat(roles): separate Finance and Records roles (K06, K08)
f6aeaed fix(ui,records,transfers): F-11, F-12, F-17, transfer-aware completion
20ee440 docs(team4): remediation matrix, K07 convention, Phase C analysis
5531401 feat(demo): 13-account synthetic demo package (K09, Phase D)
b8e026a test(finance): closure eligibility, Finance/Records authz, final-gate rollback; kit preflight fix
5d63722 test(completion): K03 lifecycle to closure and pre-K06 journal replay
1700470 test(transfer): downstream acceptance for an accepted cross-district transfer
9701a35 docs(team4): Priority 2 policy designs (not activated)
2b76b6e test(transfer): isolate the downstream transfer fixture from the journey case
(+ later docs/evidence commits on the same branch)
```

## 2. Preconditions (owner)

- [ ] Approval to create an integration branch from `101e68b`. Its name is the owner's choice; do not reuse a Team 1–3 branch.
- [ ] Decision on Phase C §3 step 4: a forward reconcile migration on existing databases, **or** a fresh fixture database. Either way, no edits to applied migrations.
- [ ] Decision on which FA-02 mechanism to keep (Oracle `withStaffAuthority` or PG lock-and-recheck). Both test sets stay either way.
- [ ] A CI budget decision for an Oracle Free service job. Without it the Oracle parity tests keep skipping, and must be reported as *not executed*.

## 3. Ordered steps

Each step is a separate PR into the integration branch, with green CI before the next step starts.

1. **Database layer (Phase C §3).**
   - Add Oracle-line `202611270002_training_outbox_locks` unchanged.
   - Add one new forward migration that `CREATE OR REPLACE`s all seven `staylink_outbox_*` functions. It combines:
     - PG's `STAFF_CASE_TRANSFER` branch;
     - Oracle's recipient `FOR SHARE` gate, eligibility CTE and `staylink_outbox_notify`;
     - Oracle's `REVOKE … FROM PUBLIC` grants.
   - Gate: the PG API suite, `training-outbox-postgres-privileges`, and `scripts/rehearse-training-outbox-role.sh` all pass.
2. **Oracle infrastructure (additive).**
   - Add `database/oracle/**`, `scripts/oracle/**`, `apps/api/src/oracle/**`, `database-provider.ts` and `*-repository.ts`.
   - Gate: behaviour with `DATABASE_PROVIDER=postgres` is unchanged. All PG suites pass.
3. **Security parity (Phase C §4).** Apply in this order:
   1. outbox claims;
   2. one FA-02 mechanism;
   3. invitation and evidence gates;
   4. admin revalidation;
   5. audited record access.

   Keep the stricter rule wherever the two lines differ. Add `delegation-provider-parity.test.ts` to PG CI.
4. **Business modules.** Work in the order completion → billing → reminders → staffing → analytics. Take PG behaviour and route data access through the repositories.
   - Oracle `synthetic-analytics.ts` must drop the rolling 7×24 h SLA in favour of K07 (23:59 MYT on calendar day 7, `packages/shared` clock helpers).
   - Oracle totals must drop the `FETCH FIRST 50` cap (F-07).
5. **Web and e2e.** Resolve the 5 web files and 4 e2e specs against the reconciled API.
6. **Team 4 replay.** Cherry-pick the commits in §1, in order. Conflicts to expect are in the 16 † files listed in Phase C Appendix A. For the Oracle provider, add:
   - role rows `KEWANGAN` and `REKOD` (seed only);
   - audit action `SYNTHETIC_PORTAL_INVOICE_VOIDED`, and `reissueOf` on `SYNTHETIC_PORTAL_INVOICE_ISSUED`;
   - completion commands `RETURN_DECISION`, `AMEND_DECISION`, `ENDORSE_DECISION`, `REFER_EXPIRED` (JSON in the audit journal; no DDL);
   - the finance-officer lock (`lockFinanceCase`) and `caseDistrict()`. Oracle has no `synthetic_case_transfers` yet, so `caseDistrict()` must fall back to the snapshot district until Oracle DDL `014+` ports the transfer tables;
   - the closure rule: refuse CLOSE while an adjustment is REQUESTED or REVIEWED (`syntheticPaymentStanding().pending`).
7. **CI parity.** Restore the `personal`, `completion` and outbox-role jobs on the merged line. Add the Oracle Free job. Record Oracle 19c SE2 as a separate, not-yet-run evidence item.

## 4. Must not change

- Applied migrations on either line, Oracle `NNN-inventory.json` history, or provider-specific controls (Oracle grants, PG `REVOKE`s, outbox role separation).
- Malware scanning, quarantine and file integrity checks; authentication, MFA, authorization, audit logging and segregation of duties.
- The rule that transfers are allowed only before registration (design P2-1 needs owner approval first).
- Mock-only MBSPPay behaviour.

## 5. Acceptance for the integration PR

- [ ] `npm ci`, `npm run db:generate`, `npm run typecheck`, `npm run lint`, `npm run build` pass.
- [ ] `npx vitest run --exclude tests/api.test.ts` passes. The PG API suite passes on a fresh database.
- [ ] The completion journey (`tests/synthetic-completion-api.test.ts`) passes with the 13-account kit and `PREFLIGHT_OK`.
- [ ] The Oracle parity tests ran against Oracle Free. If they did not, the PR says "not executed".
- [ ] Browser suites (`browser`, `kit`, `demo`, `personal`, `completion`) pass in CI with the real Nginx container and real Mailpit.
- [ ] Replaying a journal written by the pre-K06 PG line still closes the case (covered by `tests/team4-completion-remediation.test.ts`).

## 6. Additions under the Master Development Directive (K10–K16)

- Use the unified release candidate (`team4/unified-release-candidate`, Draft PR #91) as the PostgreSQL base. Stage 1 already reconciles the outbox migrations (`202612150030`) and records the Oracle-line twin `202611300005` as equivalent to `202611300070`.
- New PG migrations to port to Oracle DDL: `202612150010_synthetic_invoice_versions` (K11: table, partial unique active index, guard and receipt triggers, no truncate) and `202612150020_registered_case_transfers` (K10: `phase`, `issuingDistrict`). Oracle has no transfer tables yet, so K10 depends on porting U14 first.
- K12–K14 add audit-journal commands only (`SYNTHETIC_FINANCIAL_WAIVER`, reopen exceptional fields, CLOSE `financialStanding`); no extra DDL.
- Acceptance checklist §5: the kit now has **14** accounts.
- Remaining K16 merge scope and resume procedure: `K16-UNIFIED-RELEASE-CANDIDATE.md` on the RC branch.

## 7. K23 — Oracle Free investigation (Final Development and Consolidation Directive)

**Result: Oracle Free could not be run in the Team 4 environment. Oracle runtime verification remains PENDING.**

| Check | Finding |
| --- | --- |
| Container runtime | Docker CLI and `dockerd` binaries exist, but no daemon is running. |
| Image source | The Oracle Free images come from `container-registry.oracle.com` (or a community mirror on Docker Hub). Neither is on this session's network allowlist, which allows only the npm registry and Prisma binaries. |
| Cost | No paid resource was used or requested. Oracle Database Free has no licence fee but must be pulled from Oracle's registry under Oracle's terms. |
| MBSP Oracle | Not accessed. Not in scope. |

What was done instead (provider-neutral + static):

- **Oracle DDL `014-billing-evidence-recollections.sql`** (RC `fb461dd`). It covers:
  - BKT attachments and paper bindings;
  - invoice versions (K11, with `ISSUING_DISTRICT` from K10);
  - a receipt guard;
  - K21 recollections.

  It is registered in `scripts/oracle/migrations.ts` and `snapshot.ts`, and the contract inventory test passes. It has **never been executed**.
- The PG→Oracle semantic differences are listed in RC `K16-UNIFIED-RELEASE-CANDIDATE.md` §3a.

Exact commands for a team with Oracle Free (run on an isolated machine; synthetic data only; lab identities from `database/oracle/lab.env.example`):

```bash
docker run -d --name stl-oracle-free -p 127.0.0.1:15219:1521 -e ORACLE_PWD="$(openssl rand -hex 16)" container-registry.oracle.com/database/free:latest
```

```bash
git checkout team4/unified-release-candidate && npm ci && npm run db:generate
```

```bash
cp database/oracle/lab.env.example .env.oracle-lab   # fill loopback host/port/service and separate owner/runtime users
```

```bash
node --env-file=.env.oracle-lab node_modules/.bin/tsx scripts/oracle/bootstrap.ts
```

```bash
node --env-file=.env.oracle-lab node_modules/.bin/tsx scripts/oracle/install.ts preflight && node --env-file=.env.oracle-lab node_modules/.bin/tsx scripts/oracle/install.ts apply
```

```bash
node --env-file=.env.oracle-lab node_modules/vitest/vitest.mjs run tests/oracle*
```

Runtime requirements still to be met on Oracle:

1. Execute 000–014, and verify every 014 trigger and constraint with negative tests. Mirror the K21 guard exercise in `local-rehearsal/k21-upgrade.sh`.
2. Write adapters for BKT attachments, invoice versions, recollections and case transfers. Add an Oracle table for transfers.
3. Port K05–K22 into the `apps/api/src/oracle-lab/` modules, or retire them in favour of provider-neutral modules.
4. Add lab grants for the new tables, the `completion-gate.ts` gate, `import-postgres.ts` name mappings, and restore ordering for the self-referencing invoice versions and the recollection event rows.
5. Run the parity browser suite through `scripts/serve-provider-parity-proxy.mjs`.
6. Oracle Free results are **not** 19c SE2 acceptance. Acceptance runs on a JTIK-provided 19c SE2 environment, and any CI Oracle job needs a separate cost estimate and approval (K23).

## 8. Oracle parity completion (PR #91)

The RC business modules now run on Oracle through `apps/api/src/synthetic-store/`; `buildOracleLabApp` serves
the same routes as PostgreSQL. New additive Oracle migrations: `015-case-transfers.sql`,
`016-case-transfer-notices.sql`. Verified on Oracle AI Database 26ai Free 23.26.4 only — **not** on Oracle 19c SE2
(JTIK acceptance still required). Details, grants, deviations and findings: `docs/team4/ORACLE-PARITY-COMPLETION.md` (PR #91).
