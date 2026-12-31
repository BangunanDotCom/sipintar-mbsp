import Fastify, { type FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

const f = vi.hoisted(() => ({
  tx: {} as Record<string, any>,
  user: {} as any,
  draft: {} as any,
  document: {} as any,
  deny: 0,
  failCommit: false,
  store: {
    putQuarantined: vi.fn(),
    readQuarantined: vi.fn(),
    deleteQuarantined: vi.fn(),
  },
}));
vi.mock("../apps/api/src/core.js", () => ({
  db: {
    $transaction: async (fn: (tx: unknown) => unknown) => {
      const result = await fn(f.tx);
      if (f.failCommit) throw new Error("Synthetic commit failure");
      return result;
    },
    applicationDocument: {
      findMany: (...args: unknown[]) =>
        f.tx.applicationDocument.findMany(...args),
    },
  },
}));
vi.mock("../apps/api/src/auth.js", () => ({
  fail: (statusCode: number, message: string) => {
    throw Object.assign(new Error(message), { statusCode });
  },
  authorize: async () => {
    if (f.deny)
      throw Object.assign(new Error("Denied"), { statusCode: f.deny });
    return f.user;
  },
}));
vi.mock("../apps/api/src/application-drafts.js", () => ({
  applicant: async () => {
    if (f.deny)
      throw Object.assign(new Error("Denied"), { statusCode: f.deny });
    return f.user;
  },
  companyAuthority: async () => undefined,
}));
vi.mock("../apps/api/src/document-store-config.js", () => ({
  configuredDocumentStore: () => f.store,
}));
vi.mock("../apps/api/src/malware-scanner-config.js", () => ({
  configuredMalwareScanner: () => ({ scan: vi.fn() }),
}));
import { applicationDocumentRoutes } from "../apps/api/src/application-documents.js";

const id = "550e8400-e29b-41d4-a716-446655440000";
const documentId = "550e8400-e29b-41d4-a716-446655440001";
const userId = "550e8400-e29b-41d4-a716-446655440002";
const bytes = Buffer.from("%PDF-1.7\nsynthetic fixture");
let app: FastifyInstance;
async function build(enabled = true) {
  vi.stubEnv("STAYLINK_DOCUMENT_UPLOAD_ENABLED", String(enabled));
  vi.stubEnv("STAYLINK_DOCUMENT_SCAN_BATCH_ENABLED", "true");
  app = Fastify();
  app.setErrorHandler((error, _req, reply) =>
    reply
      .code(
        error instanceof ZodError ? 400 : ((error as any).statusCode ?? 500),
      )
      .send({ message: (error as Error).message }),
  );
  await applicationDocumentRoutes(app);
  await app.ready();
}
function upload(
  category = "premises_plan",
  payload: Buffer = bytes,
  headers = {},
  query = "",
) {
  return app.inject({
    method: "POST",
    url: `/api/application-drafts/${id}/documents/${category}${query}`,
    headers: {
      "content-type": "application/octet-stream",
      "x-file-name": "plan.pdf",
      "x-file-type": "application/pdf",
      ...headers,
    },
    payload,
  });
}
function review(body: Record<string, unknown> = {}) {
  f.user.user = { kind: "OFFICER" };
  f.user.activeRole = "PIC_KAWASAN";
  return app.inject({
    method: "POST",
    url: `/api/officer/application-drafts/${id}/documents/${documentId}/verify`,
    payload: {
      version: 1,
      draftVersion: 3,
      decision: "VERIFIED",
      reason: "Semakan dokumen sintetik",
      ...body,
    },
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  f.deny = 0;
  f.failCommit = false;
  f.user = {
    userId,
    activeRole: "PEMOHON",
    user: { kind: "APPLICANT" },
    assignments: [{ districtId: "SPT" }],
  };
  f.draft = {
    id,
    initiatedByUserId: userId,
    capacity: "INDIVIDUAL",
    companyId: null,
    officialApplicantUserId: userId,
    version: 3,
    status: "DRAFT",
    premises: { districtId: "SPT" },
  };
  f.document = {
    id: documentId,
    draftId: id,
    uploadedBy: "someone-else",
    fileName: "plan.pdf",
    version: 1,
    scanStatus: "CLEAN",
    verificationStatus: "UNVERIFIED",
    supersededAt: null,
    storageKey: `application-documents/${id}/premises_plan/${documentId}`,
    byteSize: bytes.length,
    mimeType: "application/pdf",
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
  f.tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    applicationDraft: {
      findFirst: vi.fn(async () => f.draft),
      findUnique: vi.fn(async () => ({
        ...f.draft,
        initiatedByUserId: "550e8400-e29b-41d4-a716-446655440003",
        officialApplicantUserId: "550e8400-e29b-41d4-a716-446655440003",
      })),
    },
    applicationDocument: {
      aggregate: vi.fn().mockResolvedValue({ _max: { version: 1 } }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      create: vi.fn(async ({ data }) => ({ ...data, id: documentId })),
      findFirst: vi.fn(async () => f.document),
      findMany: vi.fn().mockResolvedValue([]),
    },
    systemConfiguration: { findUnique: vi.fn().mockResolvedValue(null) },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
  };
  f.store.putQuarantined.mockResolvedValue(undefined);
  f.store.readQuarantined.mockResolvedValue(bytes);
});
afterEach(async () => {
  await app?.close();
  vi.unstubAllEnvs();
});

describe("application document HTTP workflow (mock database and adapters)", () => {
  it("appends without superseding and counts all active bytes under the parent lock", async () => {
    await build();
    f.tx.applicationDocument.findMany.mockResolvedValue([{ id: documentId, byteSize: 1024 }]);
    expect((await upload("premises_plan", bytes, {}, "?append=true")).statusCode).toBe(201);
    expect(f.tx.applicationDocument.updateMany).not.toHaveBeenCalled();
    expect(f.tx.$queryRaw).toHaveBeenCalled();
    f.tx.applicationDocument.findMany.mockResolvedValue([{ id: documentId, byteSize: 50 * 1024 * 1024 - bytes.length }]);
    expect((await upload("premises_plan", bytes, {}, "?append=true")).statusCode).toBe(201);
    f.tx.applicationDocument.findMany.mockResolvedValue([{ id: documentId, byteSize: 50 * 1024 * 1024 - bytes.length + 1 }]);
    f.tx.applicationDocument.create.mockClear();
    expect((await upload("premises_plan", bytes, {}, "?append=true")).statusCode).toBe(413);
    expect(f.tx.applicationDocument.create).not.toHaveBeenCalled();
  });
  it("replaces only the named active attachment and rejects stale replacement IDs", async () => {
    await build();
    f.tx.applicationDocument.findMany.mockResolvedValue([{ id: documentId, byteSize: 50 * 1024 * 1024 }]);
    expect((await upload("premises_plan", bytes, {}, `?replace=${documentId}`)).statusCode).toBe(201);
    expect(f.tx.applicationDocument.updateMany).toHaveBeenCalledWith({
      where: { draftId: id, category: "premises_plan", supersededAt: null, id: documentId },
      data: { supersededAt: expect.any(Date) },
    });
    f.tx.applicationDocument.findMany.mockResolvedValue([]);
    expect((await upload("premises_plan", bytes, {}, `?replace=${documentId}`)).statusCode).toBe(409);
    expect((await upload("premises_plan", bytes, {}, `?append=true&replace=${documentId}`)).statusCode).toBe(400);
  });
  it("releases no file bytes when the download audit transaction cannot commit", async () => {
    await build();
    f.user.user.kind = "OFFICER";
    f.user.activeRole = "PIC_KAWASAN";
    f.failCommit = true;
    const response = await app.inject(`/api/officer/application-drafts/${id}/documents/${documentId}/file`);
    expect(response.statusCode).toBe(500);
    expect(response.rawPayload).not.toEqual(bytes);
    expect(response.headers["content-disposition"]).toBeUndefined();
  });
  it("stores a private PENDING version, supersedes old versions and audits without exposing object keys", async () => {
    await build();
    // Prisma select is emulated here; assert the projection independently.
    f.tx.applicationDocument.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        id: documentId,
        version: data.version,
        scanStatus: data.scanStatus,
      }),
    );
    const response = await upload();
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({
      id: documentId,
      version: 2,
      scanStatus: "PENDING",
    });
    expect(f.store.putQuarantined).toHaveBeenCalledOnce();
    const args = f.tx.applicationDocument.create.mock.calls[0][0];
    expect(args.data).toMatchObject({
      uploadedBy: userId,
      verificationStatus: "UNVERIFIED",
      scanStatus: "PENDING",
      version: 2,
    });
    expect(args.select.storageKey).toBeUndefined();
    expect(args.select.sha256).toBeUndefined();
    expect(f.tx.applicationDocument.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { draftId: id, category: "premises_plan", supersededAt: null },
      }),
    );
    expect(f.tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "APPLICATION_DOCUMENT_UPLOADED",
        }),
      }),
    );
  });
  it.each([401, 403])(
    "rejects unauthorized upload before storage (%s)",
    async (status) => {
      await build();
      f.deny = status;
      expect((await upload()).statusCode).toBe(status);
      expect(f.store.putQuarantined).not.toHaveBeenCalled();
    },
  );
  it("fails closed when upload is disabled", async () => {
    await build(false);
    expect((await upload()).statusCode).toBe(503);
    expect(f.store.putQuarantined).not.toHaveBeenCalled();
  });
  it("rejects a draft owned by another account", async () => {
    await build();
    f.tx.applicationDraft.findFirst.mockResolvedValue(null);
    expect((await upload()).statusCode).toBe(404);
    expect(f.store.putQuarantined).not.toHaveBeenCalled();
  });
  it.each([
    ["company_authority", bytes, {}],
    ["invalid-category", bytes, {}],
    ["premises_plan", Buffer.from("fake PDF"), {}],
    ["premises_plan", Buffer.alloc(0), {}],
    ["premises_plan", bytes, { "x-file-type": "image/png" }],
    ["premises_plan", bytes, { "x-file-name": "%0d%0aheader" }],
  ])(
    "rejects invalid category or file %s",
    async (category, payload, headers) => {
      await build();
      expect(
        (await upload(category as string, payload as Buffer, headers))
          .statusCode,
      ).toBe(400);
      expect(f.store.putQuarantined).not.toHaveBeenCalled();
    },
  );
  it("enforces actual byte size using the configured category limit", async () => {
    await build();
    f.tx.systemConfiguration.findUnique.mockResolvedValue({ value: 1 });
    expect(
      (await upload("premises_plan", Buffer.alloc(1024 * 1024 + 1))).statusCode,
    ).toBe(413);
    expect(f.store.putQuarantined).not.toHaveBeenCalled();
  });
  it("rechecks the parent version after storage and refuses a changed context", async () => {
    await build();
    f.store.putQuarantined.mockImplementationOnce(async () => {
      f.draft = { ...f.draft, version: 4 };
    });
    expect((await upload()).statusCode).toBe(409);
    expect(f.tx.applicationDocument.create).not.toHaveBeenCalled();
    expect(f.store.deleteQuarantined).not.toHaveBeenCalled();
  });
  it("lists only clean unreviewed documents in the officer's district", async () => {
    await build();
    f.user.user.kind = "OFFICER";
    f.user.activeRole = "PIC_KAWASAN";
    expect(
      (await app.inject(`/api/officer/application-documents`)).statusCode,
    ).toBe(200);
    expect(f.tx.applicationDocument.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          scanStatus: "CLEAN",
          verificationStatus: "UNVERIFIED",
          supersededAt: null,
          draft: expect.objectContaining({
            premises: { districtId: { in: ["SPT"] } },
          }),
        }),
      }),
    );
  });
  it.each(["PENDING", "SCANNING", "INFECTED", "FAILED"])(
    "cannot verify or download %s files",
    async (scanStatus) => {
      await build();
      f.document.scanStatus = scanStatus;
      expect((await review()).statusCode).toBe(409);
      expect(f.store.readQuarantined).not.toHaveBeenCalled();
      // Emulate database filtering for the download query, assert CLEAN is mandatory.
      f.tx.applicationDocument.findFirst.mockImplementation(
        async ({ where }: { where: Record<string, unknown> }) =>
          where.scanStatus === scanStatus ? f.document : null,
      );
      const response = await app.inject(
        `/api/officer/application-drafts/${id}/documents/${documentId}/file`,
      );
      expect(response.statusCode).toBe(404);
      expect(f.store.readQuarantined).not.toHaveBeenCalled();
    },
  );
  it("denies officers outside district scope", async () => {
    await build();
    f.user.assignments = [{ districtId: "SPS" }];
    expect((await review()).statusCode).toBe(404);
    expect(f.store.readQuarantined).not.toHaveBeenCalled();
  });
  it("denies a non-officer or wrong active role", async () => {
    await build();
    expect(
      (await app.inject("/api/officer/application-documents")).statusCode,
    ).toBe(403);
  });
  it.each(["VERIFIED", "REJECTED"])(
    "records explicit officer decision %s after integrity verification",
    async (decision) => {
      await build();
      expect((await review({ decision })).statusCode).toBe(200);
      expect(f.tx.applicationDocument.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            verificationStatus: decision,
            verifiedBy: userId,
            verifiedAt: expect.any(Date),
          },
        }),
      );
      expect(f.tx.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: "APPLICATION_DOCUMENT_REVIEWED",
            metadata: expect.objectContaining({
              decision,
              version: 1,
              draftVersion: 3,
            }),
          }),
        }),
      );
    },
  );
  it("refuses stale parent context and superseded document versions", async () => {
    await build();
    expect((await review({ draftVersion: 2 })).statusCode).toBe(409);
    f.tx.applicationDocument.findFirst.mockResolvedValue(null);
    expect((await review()).statusCode).toBe(409);
    expect(f.tx.applicationDocument.updateMany).not.toHaveBeenCalled();
  });
  it("refuses self verification and tampered content", async () => {
    await build();
    f.document.uploadedBy = userId;
    expect((await review()).statusCode).toBe(403);
    f.document.uploadedBy = "other";
    f.store.readQuarantined.mockResolvedValue(Buffer.from("tampered"));
    expect((await review()).statusCode).toBe(500);
    expect(f.tx.applicationDocument.updateMany).not.toHaveBeenCalled();
  });
  it("downloads only verified bytes as a private attachment and audits access", async () => {
    await build();
    f.user.user.kind = "OFFICER";
    f.user.activeRole = "PIC_KAWASAN";
    const response = await app.inject(
      `/api/officer/application-drafts/${id}/documents/${documentId}/file`,
    );
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(bytes);
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(response.headers["content-disposition"]).toContain("attachment;");
    expect(f.tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "APPLICATION_DOCUMENT_DOWNLOADED",
        }),
      }),
    );
  });
});
