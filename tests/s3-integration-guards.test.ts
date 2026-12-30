import { afterEach, describe, expect, it, vi } from "vitest";
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import {
  s3IntegrationTarget,
  verifyTestIdentity,
  S3IntegrationStorage,
} from "./e2e/s3-integration-storage";

const env = {
  NODE_ENV: "test",
  STAYLINK_S3_INTEGRATION_ENABLED: "true",
  STAYLINK_DOCUMENT_S3_BUCKET: "synthetic-test-bucket",
  STAYLINK_DOCUMENT_S3_REGION: "ap-southeast-1",
  STAYLINK_S3_TEST_ACCOUNT_ID: "111111111111",
  STAYLINK_S3_TEST_ROLE_ARN:
    "arn:aws:iam::111111111111:role/testing/staylink-test",
};
afterEach(() => vi.restoreAllMocks());

describe("real S3 integration safety guards (no AWS requests)", () => {
  it("binds test execution to an explicit account, role, region and bucket", () => {
    expect(s3IntegrationTarget(env)).toMatchObject({
      account: "111111111111",
      roleName: "staylink-test",
      region: "ap-southeast-1",
      bucket: "synthetic-test-bucket",
    });
  });
  it.each([
    "STAYLINK_DOCUMENT_S3_BUCKET",
    "STAYLINK_DOCUMENT_S3_REGION",
    "STAYLINK_S3_TEST_ACCOUNT_ID",
    "STAYLINK_S3_TEST_ROLE_ARN",
  ])("refuses missing %s", (key) => {
    expect(() => s3IntegrationTarget({ ...env, [key]: undefined })).toThrow();
  });
  it.each(["production", "development", ""])(
    "refuses NODE_ENV=%s",
    (NODE_ENV) => {
      expect(() => s3IntegrationTarget({ ...env, NODE_ENV })).toThrow();
    },
  );
  it("refuses implicit activation or a role from another account", () => {
    expect(() =>
      s3IntegrationTarget({ ...env, STAYLINK_S3_INTEGRATION_ENABLED: "false" }),
    ).toThrow();
    expect(() =>
      s3IntegrationTarget({
        ...env,
        STAYLINK_S3_TEST_ACCOUNT_ID: "222222222222",
      }),
    ).toThrow();
  });
  it.each(["AWS_ENDPOINT_URL", "AWS_ENDPOINT_URL_S3", "AWS_ENDPOINT_URL_STS"])(
    "refuses emulator endpoint %s",
    (key) => {
      expect(() =>
        s3IntegrationTarget({ ...env, [key]: "http://localhost:4566" }),
      ).toThrow("custom service endpoints");
    },
  );
  it("requires the live caller to match the approved assumed role", () => {
    const target = s3IntegrationTarget(env);
    expect(() =>
      verifyTestIdentity(target, {
        Account: "111111111111",
        Arn: "arn:aws:sts::111111111111:assumed-role/staylink-test/synthetic-session",
      }),
    ).not.toThrow();
    for (const identity of [
      {
        Account: "222222222222",
        Arn: "arn:aws:sts::222222222222:assumed-role/staylink-test/session",
      },
      {
        Account: "111111111111",
        Arn: "arn:aws:iam::111111111111:user/synthetic-user",
      },
      {
        Account: "111111111111",
        Arn: "arn:aws:sts::111111111111:assumed-role/other-role/session",
      },
    ])
      expect(() => verifyTestIdentity(target, identity)).toThrow();
  });
  it("accepts only an explicit 403 AccessDenied for the negative prefix probe", async () => {
    const send = vi
      .spyOn(S3Client.prototype, "send")
      .mockRejectedValue(
        Object.assign(new Error("Denied"), {
          name: "AccessDenied",
          $metadata: { httpStatusCode: 403 },
        }) as never,
      );
    const storage = new S3IntegrationStorage(env);
    await expect(storage.assertPrefixBoundary()).resolves.toEqual({
      outsideApplicationPrefixWriteDenied: true,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBeInstanceOf(PutObjectCommand);
    await storage.cleanup();
  });
  it("does not count network errors as proof of IAM denial", async () => {
    vi.spyOn(S3Client.prototype, "send").mockRejectedValue(
      new Error("Network unavailable") as never,
    );
    const storage = new S3IntegrationStorage(env);
    await expect(storage.assertPrefixBoundary()).rejects.toThrow(
      "Network unavailable",
    );
    await storage.cleanup();
  });
  it("fails a broad role after deleting only its exact synthetic probe version", async () => {
    const send = vi
      .spyOn(S3Client.prototype, "send")
      .mockResolvedValueOnce({ VersionId: "synthetic-version" } as never)
      .mockResolvedValueOnce({} as never);
    const storage = new S3IntegrationStorage(env);
    await expect(storage.assertPrefixBoundary()).rejects.toThrow(
      "unexpectedly permits writes",
    );
    const write = send.mock.calls[0][0] as PutObjectCommand;
    const deletion = send.mock.calls[1][0] as DeleteObjectCommand;
    expect(deletion).toBeInstanceOf(DeleteObjectCommand);
    expect(deletion.input).toMatchObject({
      Bucket: "synthetic-test-bucket",
      ExpectedBucketOwner: "111111111111",
      Key: write.input.Key,
      VersionId: "synthetic-version",
    });
    expect(storage.manifest()).toEqual([]);
    await storage.cleanup();
  });
  it("prohibits modifying any object not recorded as a synthetic upload", async () => {
    const send = vi.spyOn(S3Client.prototype, "send");
    const storage = new S3IntegrationStorage(env);
    await expect(storage.tamper("arbitrary-key")).rejects.toThrow(
      "recorded synthetic",
    );
    expect(send).not.toHaveBeenCalled();
    await storage.cleanup();
  });
});
