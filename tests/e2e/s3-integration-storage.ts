import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  S3Client,
  GetBucketLocationCommand,
  GetPublicAccessBlockCommand,
  GetBucketEncryptionCommand,
  GetBucketOwnershipControlsCommand,
  GetBucketPolicyStatusCommand,
  HeadObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { isPrivateDocumentKeyForDraft } from "../../apps/api/src/private-document-keys";

export function s3IntegrationTarget(env: NodeJS.ProcessEnv) {
  if (env.NODE_ENV !== "test" || env.STAYLINK_S3_INTEGRATION_ENABLED !== "true")
    throw new Error(
      "Real S3 integration requires explicit test-only activation.",
    );
  if (
    env.AWS_ENDPOINT_URL ||
    env.AWS_ENDPOINT_URL_S3 ||
    env.AWS_ENDPOINT_URL_STS
  )
    throw new Error(
      "Real AWS integration does not accept custom service endpoints.",
    );
  const bucket = env.STAYLINK_DOCUMENT_S3_BUCKET;
  const region = env.STAYLINK_DOCUMENT_S3_REGION;
  const account = env.STAYLINK_S3_TEST_ACCOUNT_ID;
  const role = env.STAYLINK_S3_TEST_ROLE_ARN;
  if (
    !bucket ||
    !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) ||
    !region ||
    !account ||
    !/^\d{12}$/.test(account) ||
    !role
  )
    throw new Error(
      "Approved test bucket, region, account ID and IAM role ARN are required.",
    );
  const match = role.match(
    /^arn:(aws|aws-us-gov|aws-cn):iam::(\d{12}):role\/(.+)$/,
  );
  if (!match || match[2] !== account)
    throw new Error("IAM test role must belong to the approved AWS account.");
  return {
    bucket,
    region,
    account,
    role,
    partition: match[1],
    roleName: match[3].split("/").at(-1)!,
  };
}

export function verifyTestIdentity(
  target: ReturnType<typeof s3IntegrationTarget>,
  identity: { Account?: string; Arn?: string },
) {
  if (
    identity.Account !== target.account ||
    !identity.Arn?.startsWith(
      `arn:${target.partition}:sts::${target.account}:assumed-role/${target.roleName}/`,
    )
  )
    throw new Error(
      "AWS caller is not the explicitly approved test account and assumed role.",
    );
}

// Opt-in test only. Never change bucket configuration or IAM; mutate only
// unique synthetic test objects and retain exact version IDs for cleanup.
export class S3IntegrationStorage {
  private readonly versions = new Map<string, Set<string | undefined>>();
  private readonly target: ReturnType<typeof s3IntegrationTarget>;
  private readonly client: S3Client;
  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.target = s3IntegrationTarget(env);
    this.client = new S3Client({
      region: this.target.region,
      maxAttempts: 2,
      ignoreConfiguredEndpointUrls: true,
    });
  }
  async preflight() {
    const identity = JSON.parse(
      execFileSync(
        "aws",
        [
          "sts",
          "get-caller-identity",
          "--region",
          this.target.region,
          "--output",
          "json",
        ],
        {
          encoding: "utf8",
          timeout: 15000,
          env: {
            ...process.env,
            AWS_EC2_METADATA_DISABLED: "true",
            AWS_PAGER: "",
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      ),
    );
    verifyTestIdentity(this.target, identity);
    const input = {
      Bucket: this.target.bucket,
      ExpectedBucketOwner: this.target.account,
    };
    const location = await this.client.send(
      new GetBucketLocationCommand(input),
    );
    const actualRegion =
      location.LocationConstraint === "EU"
        ? "eu-west-1"
        : (location.LocationConstraint ?? "us-east-1");
    if (actualRegion !== this.target.region)
      throw new Error("S3 bucket is not in the approved test region.");
    const block = (
      await this.client.send(new GetPublicAccessBlockCommand(input))
    ).PublicAccessBlockConfiguration;
    if (
      !block?.BlockPublicAcls ||
      !block.IgnorePublicAcls ||
      !block.BlockPublicPolicy ||
      !block.RestrictPublicBuckets
    )
      throw new Error(
        "All four bucket public-access blocks must already be enabled.",
      );
    const encryption = await this.client.send(
      new GetBucketEncryptionCommand(input),
    );
    const rules = encryption.ServerSideEncryptionConfiguration?.Rules;
    if (
      !rules?.length ||
      rules.some(
        (rule) =>
          rule.ApplyServerSideEncryptionByDefault?.SSEAlgorithm !== "AES256",
      )
    )
      throw new Error(
        "Current adapter writes SSE-S3 AES256. Preserve any SSE-KMS policy; do not downgrade it for this test.",
      );
    const ownership = await this.client.send(
      new GetBucketOwnershipControlsCommand(input),
    );
    if (
      !ownership.OwnershipControls?.Rules?.some(
        (rule) => rule.ObjectOwnership === "BucketOwnerEnforced",
      )
    )
      throw new Error(
        "Test bucket must already enforce bucket ownership with ACLs disabled.",
      );
    try {
      const policy = await this.client.send(
        new GetBucketPolicyStatusCommand(input),
      );
      if (policy.PolicyStatus?.IsPublic !== false)
        throw new Error("S3 bucket policy is public or its status is unknown.");
    } catch (error) {
      // No policy means no resource-policy grant; do not hide AccessDenied or network errors.
      if ((error as { name?: string }).name !== "NoSuchBucketPolicy")
        throw error;
    }
    return {
      accountAndRoleVerified: true,
      bucketOwnerVerified: true,
      regionVerified: true,
      allPublicAccessBlocksEnabled: true,
      bucketOwnershipEnforced: true,
      defaultEncryption: "AES256",
    };
  }
  private input(key: string) {
    return {
      Bucket: this.target.bucket,
      Key: key,
      ExpectedBucketOwner: this.target.account,
    };
  }
  async observe(key: string, draftId: string, size: number) {
    const head = await this.track(key, draftId);
    if (head.ServerSideEncryption !== "AES256" || head.ContentLength !== size)
      throw new Error(
        "Actual S3 object encryption or size differs from the expected upload.",
      );
    const suffix =
      this.target.partition === "aws-cn" ? "amazonaws.com.cn" : "amazonaws.com";
    const path = key.split("/").map(encodeURIComponent).join("/");
    const response = await fetch(
      `https://s3.${this.target.region}.${suffix}/${this.target.bucket}/${path}`,
      {
        redirect: "manual",
        signal: AbortSignal.timeout(15000),
      },
    );
    await response.body?.cancel();
    if (response.status !== 403)
      throw new Error(
        "Unsigned S3 object access did not return the required 403 denial.",
      );
    return {
      objectEncryption: head.ServerSideEncryption,
      anonymousReadDenied: true,
      versioned: !!head.VersionId,
    };
  }
  async track(key: string, draftId: string) {
    if (!isPrivateDocumentKeyForDraft(key, draftId))
      throw new Error("Object is outside this synthetic draft.");
    const head = await this.client.send(new HeadObjectCommand(this.input(key)));
    const versions = this.versions.get(key) ?? new Set<string | undefined>();
    versions.add(head.VersionId);
    this.versions.set(key, versions);
    return head;
  }
  async tamper(key: string) {
    if (!this.versions.has(key))
      throw new Error("Only a recorded synthetic test object may be changed.");
    const head = await this.client.send(new HeadObjectCommand(this.input(key)));
    if (!head.ETag)
      throw new Error("Object ETag required for conditional test tampering.");
    const result = await this.client.send(
      new PutObjectCommand({
        ...this.input(key),
        Body: Buffer.from("tampered synthetic content"),
        ContentType: "application/pdf",
        ServerSideEncryption: "AES256",
        IfMatch: head.ETag,
      }),
    );
    this.versions.get(key)!.add(result.VersionId);
  }
  async assertPrefixBoundary() {
    // Bounded negative IAM write probe, only inside the explicitly approved test bucket.
    const key = `staylink-denied-probe/${randomUUID()}`;
    let result;
    try {
      result = await this.client.send(
        new PutObjectCommand({
          ...this.input(key),
          Body: Buffer.from("STAYLink synthetic IAM boundary probe"),
          ServerSideEncryption: "AES256",
          IfNoneMatch: "*",
        }),
      );
    } catch (error) {
      if (
        (error as { name?: string }).name === "AccessDenied" &&
        (error as { $metadata?: { httpStatusCode?: number } }).$metadata
          ?.httpStatusCode === 403
      )
        return { outsideApplicationPrefixWriteDenied: true };
      throw error;
    }
    // An unexpectedly broad role must fail, even if cleanup succeeds.
    this.versions.set(key, new Set([result.VersionId]));
    await this.client.send(
      new DeleteObjectCommand({
        ...this.input(key),
        VersionId: result.VersionId,
      }),
    );
    this.versions.delete(key);
    throw new Error(
      "IAM role unexpectedly permits writes outside application-documents/. Review permissions; do not broaden them for tests.",
    );
  }
  async cleanup() {
    const failures: string[] = [];
    for (const [key, versions] of this.versions)
      for (const version of versions) {
        try {
          await this.client.send(
            new DeleteObjectCommand({ ...this.input(key), VersionId: version }),
          );
        } catch {
          failures.push(key);
        }
      }
    this.client.destroy();
    if (failures.length)
      throw new Error(
        `Cleanup of synthetic S3 objects failed (${failures.length} versions). Keep the test manifest for authorized cleanup.`,
      );
  }
  manifest() {
    return Array.from(this.versions, ([key, versions]) => ({
      key,
      versions: Array.from(versions, (version) => version ?? null),
    }));
  }
}
