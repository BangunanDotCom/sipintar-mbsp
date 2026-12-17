# Verification notes for Team 3

Synthetic, isolated lab only. Follow the [original environment notes](https://github.com/BangunanDotCom/sipintar-mbsp/blob/24d826559f250798c3c410f7cd400e4b3ecee41d/docs/team2/rc91/lab.md) for fixture accounts, independent baseline and service layout. Use the new checkout for every executable. Keep keys, database files, snapshots and Playwright traces private.

## Test evidence

[Suite summaries](suites.json) use passed, failed, skipped per file. Counts overlap across runs. Testing was incremental. The final PPSK test change was covered by the paired Completion suite and static checks.

- npm ci, db:generate, typecheck, lint and build passed. Both dependency audits found zero vulnerabilities. Existing duplicate manifest keys and bundle-size warnings remain. No GitHub workflow dispatch.
- Base Vitest excluding api.test.ts passed 430, skipped 149 environment-dependent cases. Each gated test file also had a dedicated integration run. Do not add totals. PG API passed 106 with the Issue 24 case skipped, then that case passed with the required isolated issue24 database. PG kit preflight and Completion API passed. Draft parity passed 10, skipped two Oracle-only checks on PG. Journal tests passed four.
- Contract and Oracle integration group passed 94. Historical Completion passed four across both capacities and providers. Use dedicated disposable schemas, real service profiles, STAYLINK_TEST_COMPLETION_PARITY=true and STAYLINK_SYNTHETIC_BKT_ATTACHMENTS=true. For registration, a synthetic trigger delays the notification by three seconds after audit insertion. PPSK expires after two seconds by database clock. Both HTTP 403 responses followed the delay, audit and notification counts were unchanged, then the same version succeeded after restoration. Run alone because the lab triggers affect concurrent fixtures.
- P0 A/B including A-N03 passed 32 paired checks. FA-02 passed six on actual databases. Two restricted staffing and eight Oracle Mailpit tests passed, including MYT SKB expiry, two workers and SMTP failure. Separate PG privilege run passed three and skipped the Oracle staffing case covered above. The disposable PG worker rehearsal passed one. Apply scripts/postgresql/grant-training-outbox.sql with worker_role set after migrations, then repeat denial tests. Verify inherited roles as well as column grants.
- Chromium via loopback Nginx HTTPS passed seven dashboard tests and nine additional personas per provider. The supplementary kit-browser.mjs uses browser login and request-context MFA and role selection. On both providers the synthetic portal, acting and temporary staffing and PPSK to PIC handoff journeys passed. A reused PG API database failed the first portal card lookup. Repeat in a fresh issue58 database. Run synthetic-portal before case-transfers and reuse the same provisioned SPU PIC ID in the server environment. Regenerating the configured PIC without creating its account failed transfer proposals. Enable CASE_TRANSFERS and REGISTERED_TRANSFERS with the STAYLINK_SYNTHETIC_ prefix. These are distinct journeys, not exhaustive UI acceptance.
- Set STAYLINK_TEST_SNAPSHOT=true. Run node --import tsx on scripts/team2/snapshot-probe.ts and postgres-control.ts with the seeded disposable databases, then register-probe.ts on the restored Oracle copy. Probes commit synthetic markers. Never point at operational data.

## Capacity

[Raw measurements](performance.json) include operation classes and HTTP status counts. Run scripts/perf/synthetic-mixed-workload.ts with provider oracle or postgres, STAYLINK_PERF=true, STAYLINK_PERF_OPERATIONS=1000 and STAYLINK_PERF_CONCURRENCY=1,4,8,16,32,48,1. For Oracle preload --import tsx --import ./scripts/team2/observe-pool.mjs. The mix uses 60% reads, 30% rollback mutations and 10% contended rollback. This is a synthetic store benchmark, not a 5,000-case report SLO. PG had no errors, with other lab activity during its run. Do not rank providers by these single runs.

|Oracle queue|Concurrency|Successful|Rejected|Success/s|p95 ms|p99 ms|
|---|---:|---:|---:|---:|---:|---:|
|12|16|15|985|574.1|26.08|26.08|
|12|32|15|985|762.2|19.62|19.62|
|29|16|1000|0|1192.5|4.81|829.21|
|29|32|1000|0|1299.8|6.60|762.39|
|29|48|32|968|450.1|41.66|71.02|
|29 recovery|1|1000|0|889.5|2.43|3.06|

Three active connections plus 12 queued explain early NJS-076. ORACLE_LAB_QUEUE_MAX=29 allows 32 outstanding calls with the same session cap and five-second pool timeout. No driver timeouts. Peak Node RSS 145672 KiB in the expanded run. Maximum observed driver queue wait 1079 ms. Latency excludes rejected calls. The short overload burst and high p99 warrant further fairness and sustained-load testing. Default unchanged.

Set STAYLINK_TEST_ORACLE_HTTP=true and NODE_EXTRA_CA_CERTS to the lab CA, then run scripts/team2/http-probe.mjs against the seeded PIC session. Same-officer reports initially failed under contention. Three fresh process runs with queue 29 after sequencing returned HTTP 200 for 288 of 288 requests including the dashboard, applications, CSV and archive. At 32 concurrent requests, p95 ranged from 311 to 490 ms. Default profile returned 80 successes and 16 HTTP 503 in 96 requests. Production rate limits unchanged.

## Recovery and JTIK

[Inventory](recovery.json) covers 40 tables, including explicit empty tables, 183 valid STL_ objects, zero compilation errors and 16 generated SYS_IL indexes proposed as technical exceptions subject to JTIK. Fresh apply and reapply succeeded, all 001–016 APPLIED. Historical migration files unchanged. PG test databases migrated and seeded from empty. Prior-version upgrade evidence remains in #92. No new upgrade or physical rollback claim.

Run scripts/oracle/backup.ts import-postgres with ORACLE_LAB_POSTGRES_URL pointing to the isolated PG test database, then export, restore into a different freshly migrated empty lab schema and export again. Compare canonical table digests. The first guarded invoice failure rolled back and reimport succeeded on the same target. Two separate restores including the final replay ordering change matched the populated digest. Kit-only import digest was 213cfe0fe0a264effc57322fc19a862fb992d68d31ea02c594f40068c512cb82. Retain synthetic encryption keys separately. Logical equality does not prove physical recovery.

Before acceptance JTIK must approve an isolated 19.30 SE2 PDB, INDECS namespace, SYS_IL exceptions, direct and inherited grants for owner/API/scanner/worker, character set, time zone, LOB and JSON plans. Repeat P0, FA-02 and the performance matrix including PGA, sustained mixed loads and lock waits. Verify managed ClamAV, TLS trust, no-store cache headers and redacted logs. Agree RPO/RTO, rehearse RMAN restore and disaster recovery with independent keys. Freeze versions and checksums, quiesce writers, capture SCN and counts, compare ledgers, evidence hashes and outbox before cutover. Abort on mismatch and restore the approved pre-cutover state before resuming writes. Keep training and production separate. No cutover authorized.
