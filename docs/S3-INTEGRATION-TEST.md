# Real S3 integration test — access required

The real S3 path is prepared but has not been executed. No approved AWS test bucket, region, account, assumed role or usable AWS connection was present when this work was prepared. Unit tests for this harness use mocked transports and are not evidence of real AWS access, IAM enforcement or encryption. The existing Linux private-filesystem integration is a separate result.

## Required test target

The owner must identify an existing dedicated test bucket, its AWS region and owning account ID, and the IAM role ARN approved for this task. Provide access through an established short-lived credential mechanism, preferably an existing GitHub Actions OIDC role. Do not paste access keys, secret keys or session tokens into chat or commit credentials. This change does not create buckets, OIDC providers, IAM roles/policies, GitHub environments or secrets, and does not change production access controls.

The test calls AWS STS to bind the live caller to the exact approved account and assumed role. It checks the expected bucket owner and region, all four Block Public Access settings, BucketOwnerEnforced ownership, bucket policy public status and default encryption. Custom/emulator endpoints are rejected. The current application adapter explicitly writes SSE-S3 AES256; this test refuses an SSE-KMS default rather than downgrading a KMS requirement. If the approved bucket requires KMS, preserve that policy and review explicit KMS support before proceeding.

## Permissions to review, not apply automatically

| Test operation | Permission / scope |
| --- | --- |
| Bucket region | `s3:GetBucketLocation` on the approved bucket |
| Public access blocks | `s3:GetBucketPublicAccessBlock` on the approved bucket |
| Default encryption | `s3:GetEncryptionConfiguration` on the approved bucket |
| Ownership controls | `s3:GetBucketOwnershipControls` on the approved bucket |
| Policy public status | `s3:GetBucketPolicyStatus` on the approved bucket |
| Real upload, HEAD, read and integrity checks | `s3:PutObject`, `s3:GetObject` under `application-documents/*` only |
| Synthetic object cleanup | `s3:DeleteObject` and, for versioned objects, `s3:DeleteObjectVersion` on the same prefix |

The harness expects a bounded write to `staylink-denied-probe/<random UUID>` inside the approved test bucket to return an explicit HTTP 403 AccessDenied. It does not test another bucket or account. If this write unexpectedly succeeds, it records and attempts to remove only that exact synthetic object/version, then fails the IAM boundary check. A broad `s3:*` grant must not be added to make the test pass. This probes the observed prefix boundary; it is not a complete certification of every effective IAM action or trust-policy condition. No bucket-policy, ACL, public-access-block or encryption-setting write is attempted.

The owner should approve these synthetic writes and cleanup within the dedicated bucket. The role used for cleanup is a test fixture role; production workload permissions do not need to be expanded to match it. Object Lock/retention is never bypassed. Cleanup failure fails the run and preserves a manifest for authorized follow-up; no bucket-wide list/delete or recursive cleanup is performed.

AWS references: [S3 actions and permissions](https://docs.aws.amazon.com/service-authorization/latest/reference/list_s3.html), [public access blocks](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetPublicAccessBlock.html), [policy public status and expected owner](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetBucketPolicyStatus.html), [GitHub Actions OIDC](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws).

## Execution once access is available

Use the existing disposable PostgreSQL `_test` database, real ClamAV, Mailpit and installed Chromium from the document integration setup. Keep `NODE_ENV=test`; `DATABASE_URL` and `TEST_DATABASE_URL` must match and point to a loopback PostgreSQL database ending in `_test`. The harness validates the actual connected database before seeding synthetic accounts. No external/production database is accepted.

Set these non-secret target variables in the authorized test runner, with AWS credentials supplied separately through its approved credential chain:

```text
STAYLINK_DOCUMENT_STORE=s3
STAYLINK_DOCUMENT_UPLOAD_ENABLED=true
STAYLINK_S3_INTEGRATION_ENABLED=true
STAYLINK_DOCUMENT_S3_BUCKET=<approved dedicated test bucket>
STAYLINK_DOCUMENT_S3_REGION=<approved region>
STAYLINK_S3_TEST_ACCOUNT_ID=<12-digit bucket-owner/test account ID>
STAYLINK_S3_TEST_ROLE_ARN=<approved assumed-role IAM ARN in that account>
STAYLINK_CLAMAV_ENABLED=true
STAYLINK_DOCUMENT_SCAN_BATCH_ENABLED=true
STAYLINK_CLAMAV_HOST=<trusted test daemon>
```

AWS CLI v2 is required for the live STS identity check. Once the test runner has authenticated, run:

```sh
npx playwright test --config playwright.documents.config.ts
```

The existing pull-request integration workflow intentionally remains in local-private-storage mode until an AWS access method and target are supplied. A green local run must never be reported as a real S3 run. The dedicated configuration also refuses S3 mode without all explicit target/activation values, before starting app servers. Do not merge or deploy to execute this test.

The same browser flow uploads a synthetic PDF to the actual S3 adapter, verifies the actual object encryption header and SHA-256 contents, confirms an unsigned S3 GET returns 403, exercises real ClamAV and officer MFA/review, rejects superseded/infected/tampered versions, and checks PostgreSQL audit records. It records actual S3 version IDs and cleans up only objects belonging to its newly created synthetic draft. The test report includes a cleanup manifest; it must contain no applicant documents or real personal information.
