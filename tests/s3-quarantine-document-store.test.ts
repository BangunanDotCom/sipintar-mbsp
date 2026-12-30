import { Readable } from "node:stream";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  GetPublicAccessBlockCommand,
} from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { S3QuarantineDocumentStore } from "../apps/api/src/s3-quarantine-document-store.js";
import { configuredDocumentStore } from "../apps/api/src/document-store-config.js";

const key =
  "application-documents/550e8400-e29b-41d4-a716-446655440000/premises_plan/550e8400-e29b-41d4-a716-446655440001";
const privateBlock = {
  BlockPublicAcls: true,
  IgnorePublicAcls: true,
  BlockPublicPolicy: true,
  RestrictPublicBuckets: true,
};
function fixture(block: Record<string, boolean> | undefined = privateBlock) {
  const client = new S3Client({
    region: "ap-southeast-1",
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
  });
  const send = vi
    .spyOn(client, "send")
    .mockImplementation(async (command: any) => {
      if (command instanceof GetPublicAccessBlockCommand)
        return { PublicAccessBlockConfiguration: block };
      if (command instanceof GetObjectCommand)
        return {
          Body: Readable.from([Buffer.from("synthetic")]),
          ServerSideEncryption: "AES256",
        };
      return {};
    });
  return {
    store: new S3QuarantineDocumentStore(client, "private-test-bucket"),
    send,
  };
}
describe("S3 quarantine adapter (mock AWS transport)", () => {
  it("requires a private bucket and encrypted, exclusive object creation", async () => {
    const f = fixture();
    const content = Buffer.from("synthetic");
    await f.store.putQuarantined({ key, content, mimeType: "application/pdf" });
    expect(f.send.mock.calls[0][0]).toBeInstanceOf(GetPublicAccessBlockCommand);
    const put = f.send.mock.calls[1][0] as PutObjectCommand;
    expect(put).toBeInstanceOf(PutObjectCommand);
    expect(put.input).toMatchObject({
      Bucket: "private-test-bucket",
      Key: key,
      ServerSideEncryption: "AES256",
      IfNoneMatch: "*",
      Body: content,
    });
    expect(put.input.ACL).toBeUndefined();
  });
  it.each(Object.keys(privateBlock))(
    "rejects uploads and reads if %s is disabled",
    async (flag) => {
      const f = fixture({ ...privateBlock, [flag]: false });
      await expect(
        f.store.putQuarantined({
          key,
          content: Buffer.from("synthetic"),
          mimeType: "application/pdf",
        }),
      ).rejects.toThrow("akses awam");
      await expect(f.store.readQuarantined(key)).rejects.toThrow("akses awam");
      expect(
        f.send.mock.calls.every(
          ([command]) => command instanceof GetPublicAccessBlockCommand,
        ),
      ).toBe(true);
    },
  );
  it("rejects invalid object keys before contacting AWS", async () => {
    const f = fixture();
    await expect(f.store.readQuarantined("../secret")).rejects.toThrow();
    expect(f.send).not.toHaveBeenCalled();
  });
  it("reads encrypted objects without generating a URL", async () => {
    const f = fixture();
    await expect(f.store.readQuarantined(key)).resolves.toEqual(
      Buffer.from("synthetic"),
    );
    expect(f.send.mock.calls[1][0]).toBeInstanceOf(GetObjectCommand);
  });
  it("rejects a storage object whose encryption metadata is absent", async () => {
    const f = fixture();
    f.send
      .mockResolvedValueOnce({
        PublicAccessBlockConfiguration: privateBlock,
      } as never)
      .mockResolvedValueOnce({
        Body: Readable.from([Buffer.from("synthetic")]),
      } as never);
    await expect(f.store.readQuarantined(key)).rejects.toThrow("disulitkan");
  });
  it("requires explicit S3 bucket and region configuration", () => {
    expect(() =>
      configuredDocumentStore({ STAYLINK_DOCUMENT_STORE: "s3" }),
    ).toThrow();
    expect(
      configuredDocumentStore({
        STAYLINK_DOCUMENT_STORE: "s3",
        STAYLINK_DOCUMENT_S3_BUCKET: "private-test-bucket",
        STAYLINK_DOCUMENT_S3_REGION: "ap-southeast-1",
      }),
    ).toBeInstanceOf(S3QuarantineDocumentStore);
  });
});
