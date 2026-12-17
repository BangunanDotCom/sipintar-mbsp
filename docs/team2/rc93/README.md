# Team 2 | Unified RC stabilisation | Draft #93

**Personal Demo deferred. Complete Release and Go Live NO-GO.** No independent sign-off. Synthetic loopback only, PostgreSQL 16, Oracle Free 23.26.4.0.0 FREEPDB1 Thin, Node 24.22.3. These results do not establish compatibility with Oracle 19.30 SE2.

Based on [#91](https://github.com/BangunanDotCom/sipintar-mbsp/pull/91) at `d5f87bf49924d303a06efd01d27b8a43e5b6c14c`. The original [#92 evidence](https://github.com/BangunanDotCom/sipintar-mbsp/blob/24d826559f250798c3c410f7cd400e4b3ecee41d/docs/team2/rc91/README.md) remains on its own branch. Selected lab probes were carried forward separately. [Implementation commits](commits.txt) end at **a74eeb3938ef91567be1fb9e79db188d9517d6e1**. The PR records the frozen documentation-inclusive head.

Team 2 notified Team 1 on #91 and #93, proceeded with non-overlapping changes first, then took the PostgreSQL fallback after no reply or competing fix was visible. Review the isolated semver, PG worker and paired fixture commits with Team 1 before integration. Team 3 or another qualified independent reviewer must repeat the tests. No Team 4 branch edits, protected merge, paid runs, official connections or deployments.

## Defect evidence

|Finding|Before|Local result and boundaries|
|---|---|---|
|Transfer routing|HTTP 501 for reports and authorized Completion queues|PASS. The accepted assignment follows the draft. A pending offer changes neither count. SPU loses one and SPT gains one on acceptance. Old reader and foreign filter return 404. Returning restores counts. Reports, CSV, archive and scoped queues tested.|
|F-P3 consistency|Oracle marker [0,1], register [2,2] → [2,3] → [3,3]|PASS. PG and Oracle [0,0] then 1. Oracle register [6,6] → [6,6] → [7,7] with an interposed committed writer. Read-only control [7,7] → [7,7] → [8,8].|
|F-P3 contention|Simultaneous locked snapshots produced ORA-08177 and HTTP 500 on the same user's FOR UPDATE|PASS at tested load. Route supplies authenticated actor as a scheduling hint. Only admitted connections wait for the preceding report through commit. Locks, database clock and authority checks remain inside each attempt. Process-local sequencing cannot prevent other processes writing. Three retries maximum for callback serialization conflicts, then 409. Ordinary writes and uncertain commit errors are never replayed.|
|F-P1 outbox|Release grant restored direct notification INSERT and notifiedAt UPDATE|PASS with real restricted PG login after reapplying the grant script over the previous profile. Both column grants revoked. EXECUTE on staylink_outbox_notify(text,text,text) derives recipient and type from a valid SENDING lease. Worker verifies the marker before SMTP. Direct writes denied. Oracle scoped package and restricted login tested separately. No new owner, API or scanner rights. Review inherited grants separately on each target.|
|F-P2|All four historical journeys failed during appointment setup or capability comparison|PASS 4/4 with assigned Finance and Records officers, transfer flags enabled, MYT day-seven boundary, distinct simulated clients and the shared journal failure seam. Production request limits unchanged.|
|Import|Missing four mappings, then ORA-20015 during populated invoice import|PASS. Explicit aliases and checked raw SQL columns, adjustment steps and invoice versions ordered, void replayed via guarded update, terminal recollections before equal-time reissue. No trigger bypass or placeholder tables.|
|DEP-01|Two semver trees affected|PASS npm ci, Prisma generation, npm audit and npm audit --omit=dev. Zero findings at run time. semver 6.3.2 and 7.8.6.|
|Capacity|985/1,000 rejected at 16 and 32|PASS for bounded lab profile at 16 and 32. FAIL for sustained demand at 48. Default remains 12. [Measurements](lab.md).|

## K01–K23 implementation matrix

PASS covers the stated local evidence only. BLOCKED identifies acceptance beyond that evidence.

|Decision|PG|Oracle Free|Scope|
|---|---|---|---|
|K01 baseline|PASS|PASS|Exact #91 parent, history retained|
|K02 ownership|PASS|PASS|Separate acting-lead branch and Draft|
|K03 decision periods|BLOCKED|BLOCKED|SKB timing tested. Exhaustive expiry UI across Tangguh and rejection remains open|
|K04 unsigned correction|PASS|PASS|Ordered decision, return, correction and re-endorsement|
|K05 billing|PASS|PASS|Two stages, invoice replacement and settlement|
|K06 segregation|PASS|PASS|Wrong role, district, Finance and Records controls|
|K07 referral SLA|PASS|PASS|Same MYT deadline, returned comment, detail, overdue queue, report and CSV|
|K08 post-closure refund|BLOCKED|BLOCKED|No dedicated closed-case refund proof claimed|
|K09 kit|PASS|PASS|16 dashboard personas each, 14 MFA factors. No claim of every role action in UI|
|K10 transfer|PASS|PASS|Browser offer, acceptance and receiving PIC search. Registered reference continuity in UI still requires separate proof|
|K11 invoice versions|PASS|PASS|Void, immutable history, replacement settlement|
|K12 records|PASS|PASS|Register, review, retention cutoff, hold and release before paging|
|K13 reopening|PASS|PASS|One successor, immutable link, rollback|
|K14 closure|PASS|PASS|Authorized closure, denied actor and closed draft gate in API. Exhaustive letter UI open|
|K15 security|PASS|PASS|P0 A/B, A-N03, FA-02, restricted services and audits. Operational approval open|
|K16 unified RC|BLOCKED|BLOCKED|Paired journeys pass. Independent frozen-candidate review pending|
|K17 governance|BLOCKED|BLOCKED|Owner review|
|K18 branch protection|BLOCKED|BLOCKED|Owner administration only|
|K19 CI budget|BLOCKED|BLOCKED|No paid dispatch, no GitHub CI result claimed|
|K20 visibility|BLOCKED|BLOCKED|Owner decision|
|K21 finance|PASS|PASS|Ledger, reversal, recollection, waiver segregation, adjustment rollback|
|K22 exception|PASS|PASS|Requester, independent Records review, Director decision, self-review rejected|
|K23 platform|BLOCKED|BLOCKED|JTIK 19.30 SE2 staging required|

## Independent review

Follow [lab and staging notes](lab.md). Check the immutable history and role boundaries on a fresh synthetic environment. In particular, recheck PPSK expiry, revocation, P0 final SQL gates, outbox rights, the held-item page boundary and report snapshots under a concurrent writer. Authority is checked at the final SQL statement. Physical COMMIT occurs later and is not a second time check. Policy for that interval belongs to the process owner.
