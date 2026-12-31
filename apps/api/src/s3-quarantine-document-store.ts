import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  GetPublicAccessBlockCommand,
} from "@aws-sdk/client-s3";
import { isPrivateDocumentKeyForDraft } from "./private-document-keys.js";
import type { PrivateDocumentStore } from "./private-document-store.js";

// Dedicated private bucket. No ACLs, public URLs, redirects or presigned links.
export class S3QuarantineDocumentStore implements PrivateDocumentStore {
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
  ) {}
  private async assertPrivate() {
    const { PublicAccessBlockConfiguration: p } = await this.client.send(
      new GetPublicAccessBlockCommand({ Bucket: this.bucket }),
    );
    if (
      !p?.BlockPublicAcls ||
      !p.IgnorePublicAcls ||
      !p.BlockPublicPolicy ||
      !p.RestrictPublicBuckets
    )
      throw new Error("Bucket dokumen mesti menyekat semua akses awam.");
  }
  private key(key: string) {
    if (!isPrivateDocumentKeyForDraft(key, key.split("/")[1] ?? ""))
      throw new Error("Kunci storan tidak sah.");
    return key;
  }
  async putQuarantined(input: {
    key: string;
    content: Buffer;
    mimeType: string;
  }) {
    this.key(input.key);
    await this.assertPrivate();
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: this.key(input.key),
        Body: input.content,
        ContentType: input.mimeType,
        ServerSideEncryption: "AES256",
        IfNoneMatch: "*",
      }),
    );
  }
  async readQuarantined(key: string): Promise<Buffer> {
    this.key(key);
    await this.assertPrivate();
    const result = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: this.key(key) }),
    );
    if (!result.Body) throw new Error("Objek kuarantin tiada.");
    if (!["AES256", "aws:kms"].includes(result.ServerSideEncryption ?? "")) {
      (result.Body as { destroy?: () => void }).destroy?.();
      throw new Error("Objek dokumen mesti disulitkan.");
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of result.Body as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > 100 * 1024 * 1024) {
        (result.Body as { destroy?: () => void }).destroy?.();
        throw new Error("Objek terlalu besar.");
      }
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks, size);
  }
  async deleteQuarantined(key: string) {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: this.key(key) }),
    );
  }
}
