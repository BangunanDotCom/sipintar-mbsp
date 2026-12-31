# Multiple documents and local submission rehearsal

This follows PR #98. Official submission, payment and approval remain disabled.
No schema, migration, production setting or role/permission change is required.

Applicants can select several files in a category, or add files later. The current
administrator-configured category limit is the **combined size of active files**
in that category, including pending, unsafe and rejected files. Superseded history
is retained and excluded from that active quota. The UI shows bytes used and file
count. Every active file is listed with its scan and officer review status.

The upload endpoint accepts `?append=true` or `?replace=<active-document-UUID>`.
Replacement affects only that file and always requires fresh scanning and review.
The original request without query options retains its category-replacement
behavior for existing clients. Actual byte totals and the current configured
limit are rechecked under the parent draft lock after private storage I/O, so
concurrent uploads cannot both spend the same remaining quota. Failed metadata
transactions may leave inaccessible objects for the existing orphan reconciliation
procedure. Multi-file UI uploads are sequential, not an atomic batch; partial
success is reported and the list is refreshed. Existing rate limits remain active.

All active attachments contribute to category readiness. Any unsafe, unknown,
pending or rejected attachment blocks rehearsal submission. Duplicate version
history and malformed versions still fail closed. Each attachment needs its own
officer review; a clean/verified newer attachment never hides an unsafe older one.

For an explicitly isolated local environment only, set
`STAYLINK_DEMO_SUBMISSION_ENABLED=true`. The server also requires `NODE_ENV` to be
`development` or `test`, and HTTP `APP_ORIGIN` on the allowlisted loopback hosts
`localhost`, `127.0.0.1` or `127.0.0.98`. Production, staging, unset environments,
LAN addresses and external origins cannot enable this rehearsal.

`GET /api/application-drafts/:id/demo-submission` returns local eligibility and
the current receipt. `POST` requires `{ "declaration": true }`, normal applicant
authorization and CSRF. It rechecks ownership/company authority, applicant
context, complete premises/floors, parent consistency, all document verdicts and
the private stored bytes' size/MIME/SHA-256 under the parent lock. A failed audit
commit releases no receipt. A successful audit event stores a version/document
fingerprint and returns a clearly marked `DEMO-…` reference. Repeating an unchanged
snapshot is idempotent. Reload restores the receipt; editing the parent or changing
active attachments requires another rehearsal submission.

This is a persisted rehearsal receipt, **not an official application lifecycle
transition**: the underlying record stays `DRAFT`, editable, and has no official
MBSP reference. The audit records the submitted snapshot identifiers and declaration.
Officer validation remains mandatory before any approval. Officers review each
clean attachment through the existing permission, district, MFA, integrity,
audit and segregation-of-duties controls. No payment is performed.

The applicant dashboard reads the existing persisted receipts through
`GET /api/application-demo-submissions`. It shows the latest receipt for each of
the owner's 50 most recently updated authorized drafts: DEMO reference, submission
time, applicant/premises, review status, verified/active document counts and a link
to the review/documents page. Current submissions are removed from the unsent draft
list. Changed snapshots preserve their earlier receipt as a reference and clearly
require resubmission. Document verification is never described as MBSP approval.
Every listed record rechecks ownership, applicant context and current company
authority; revoked/missing applications are omitted. Responses are private/no-store
and never contain private object keys, hashes or receipt fingerprints. The UI
invalidates the receipt/draft queries on submission and refreshes on dashboard mount.

Obsolete future-phase registration/application banners have been removed across
the portal, registration, guide, FAQ and dashboard. Demo identification and the
boundaries for real payments and official decisions remain explicit.

The document integration workflow enables the rehearsal only in its disposable
loopback PostgreSQL test environment. Its original malware/tampering/replacement
test remains, with explicit single-file replacement selection. An additional
browser test uploads two files together, fills the remaining mandatory categories,
rejects premature submission, scans through real ClamAV, submits/reloads the demo
receipt, and verifies both attachments individually through an MFA officer session.
The new browser test also requires the rehearsal flag when the optional real-S3
test configuration is used. This does not establish new real-S3 verification.
