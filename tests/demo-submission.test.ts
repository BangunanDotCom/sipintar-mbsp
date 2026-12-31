import Fastify, { type FastifyInstance } from "fastify";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { emptyPremises } from "../packages/shared/src/premises.js";
const f = vi.hoisted(() => ({ tx: {} as any, draft: {} as any, denied: false,
  integrity: vi.fn(), authority: vi.fn(), failCommit: false }));
vi.mock("../apps/api/src/core.js", () => ({ db: { $transaction: async (fn: any) => {
  const result = await fn(f.tx); if (f.failCommit) throw new Error("commit failed"); return result;
} } }));
vi.mock("../apps/api/src/application-drafts.js", () => ({
  applicant: async () => { if (f.denied) throw Object.assign(new Error("Denied"), { statusCode: 403 });
    return { userId: "550e8400-e29b-41d4-a716-446655440002", activeRole: "PEMOHON" }; },
  companyAuthority: (...args: any[]) => f.authority(...args),
}));
vi.mock("../apps/api/src/auth.js", () => ({ fail: (statusCode: number, message: string) => {
  throw Object.assign(new Error(message), { statusCode });
} }));
vi.mock("../apps/api/src/document-store-config.js", () => ({ configuredDocumentStore: () => ({}) }));
vi.mock("../apps/api/src/private-document-store.js", () => ({
  readVerifiedQuarantinedDocument: (...args: any[]) => f.integrity(...args),
}));
import { demoSubmissionRoutes, demoSubmissionEnabled } from "../apps/api/src/demo-submission.js";
const id = "550e8400-e29b-41d4-a716-446655440000";
let app: FastifyInstance;
beforeEach(async () => {
  vi.stubEnv("NODE_ENV", "test"); vi.stubEnv("APP_ORIGIN", "http://127.0.0.98:5174");
  vi.stubEnv("STAYLINK_DEMO_SUBMISSION_ENABLED", "true");
  f.denied = false; f.failCommit = false; f.integrity.mockReset().mockResolvedValue(Buffer.from("safe"));
  f.authority.mockReset();
  f.draft = { id, version: 1, capacity: "INDIVIDUAL", companyId: null,
    initiatedByUserId: "550e8400-e29b-41d4-a716-446655440002", officialApplicantUserId: "550e8400-e29b-41d4-a716-446655440002",
    premises: { ...emptyPremises, address: "DATA UJIAN", postcode: "14000", lotNumber: "PT 123",
      locality: "Bukit Mertajam", districtId: "SPT", latitude: 5.363, longitude: 100.462,
      buildingType: "Rumah kedai", currentUse: "Penginapan", involvedFloors: 1,
      accommodationUnits: 1, totalRooms: 2, floorAreaSqm: 100, proposedWorkers: 4,
      certificateType: "NOT_APPLICABLE" },
    floors: [{ floorLabel: "Tingkat Bawah", rooms: 2, beds: 4, workers: 4, areaSqm: 100,
      facilities: { toilets: 1, bathrooms: 1, sinks: 1, diningTables: 1, diningChairs: 4, fireExtinguishers: 1 } }],
    documents: ["premises_plan", "floor_layout", "ownership_or_tenancy", "premises_photos"].map(category => ({
      id: category, category, version: 1, fileName: category, supersededAt: null,
      scanStatus: "CLEAN", verificationStatus: "UNVERIFIED", storageKey: category, sha256: category,
      byteSize: 10, mimeType: "application/pdf",
    })),
  };
  f.tx = { $queryRaw: vi.fn(), applicationDraft: { findFirst: vi.fn(async () => f.draft),
    findMany: vi.fn().mockResolvedValue([{ id }]) },
    auditLog: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn(async ({ data }) => ({
      ...data, id: "receipt-id", createdAt: new Date("2026-12-31T00:00:00Z"),
    })) } };
  app = Fastify(); await demoSubmissionRoutes(app);
});
afterEach(async () => { await app.close(); vi.unstubAllEnvs(); });
const submit = (declaration = true) => app.inject({ method: "POST",
  url: `/api/application-drafts/${id}/demo-submission`, payload: { declaration } });
describe("local demo submission", () => {
  it("lists persisted receipts for the authenticated owner and marks changes requiring resubmission", async () => {
    await submit();
    const data = f.tx.auditLog.create.mock.calls[0][0].data;
    f.tx.auditLog.findFirst.mockResolvedValue({ ...data, id: "receipt-id", createdAt: new Date("2026-12-31T00:00:00Z") });
    const response = await app.inject("/api/application-demo-submissions");
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(response.json().submissions).toEqual([expect.objectContaining({
      draftId: id, reference: "DEMO-receipt-id", current: true,
      reviewStatus: "MENUNGGU_PENGESAHAN_PEGAWAI", documentCount: 4, verifiedDocumentCount: 0,
    })]);
    expect(f.tx.applicationDraft.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { initiatedByUserId: "550e8400-e29b-41d4-a716-446655440002", status: "DRAFT" },
    }));
    expect(JSON.stringify(response.json())).not.toContain("storageKey");
    expect(JSON.stringify(response.json())).not.toContain("fingerprint");
    for (const doc of f.draft.documents) doc.verificationStatus = "VERIFIED";
    expect((await app.inject("/api/application-demo-submissions")).json().submissions[0].reviewStatus).toBe("DOKUMEN_DISAHKAN");
    f.draft.documents[0].verificationStatus = "REJECTED";
    expect((await app.inject("/api/application-demo-submissions")).json().submissions[0].reviewStatus).toBe("PERLU_PEMBETULAN");
    f.draft.version++;
    const changed = (await app.inject("/api/application-demo-submissions")).json().submissions[0];
    expect(changed.reference).toBe("DEMO-receipt-id");
    expect(changed.current).toBe(false);
    expect(changed.reviewStatus).toBe("PERLU_HANTAR_SEMULA");
  });
  it("withholds receipts after ownership or company authority loss, and denies unauthorized sessions", async () => {
    f.tx.applicationDraft.findFirst.mockResolvedValueOnce(null);
    expect((await app.inject("/api/application-demo-submissions")).json().submissions).toEqual([]);
    f.draft.capacity = "COMPANY"; f.draft.companyId = "550e8400-e29b-41d4-a716-446655440003";
    f.draft.officialApplicantUserId = null;
    f.authority.mockRejectedValue(Object.assign(new Error("revoked"), { statusCode: 403 }));
    expect((await app.inject("/api/application-demo-submissions")).json().submissions).toEqual([]);
    f.denied = true;
    expect((await app.inject("/api/application-demo-submissions")).statusCode).toBe(403);
  });
  it.each(["production", "staging", ""])("is disabled in %s even with its flag set", env => {
    vi.stubEnv("NODE_ENV", env); expect(demoSubmissionEnabled()).toBe(false);
  });
  it.each(["https://demo.example.test", "http://192.168.1.2:5174", "invalid"])("rejects non-loopback origin %s", origin => {
    vi.stubEnv("APP_ORIGIN", origin); expect(demoSubmissionEnabled()).toBe(false);
  });
  it("records a demo receipt only after every private file passes integrity validation", async () => {
    const response = await submit(); expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ reference: "DEMO-receipt-id", officerValidationRequired: true });
    expect(f.integrity).toHaveBeenCalledTimes(4);
    expect(f.tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      action: "APPLICATION_DEMO_SUBMITTED", metadata: expect.objectContaining({ demoOnly: true, declaration: true }),
    }) });
    const data = f.tx.auditLog.create.mock.calls[0][0].data;
    f.tx.auditLog.findFirst.mockResolvedValue({ ...data, id: "receipt-id", createdAt: new Date("2026-12-31T00:00:00Z") });
    expect((await submit()).json().reference).toBe("DEMO-receipt-id");
    expect(f.tx.auditLog.create).toHaveBeenCalledTimes(1);
    f.draft.version++;
    const status = await app.inject(`/api/application-drafts/${id}/demo-submission`);
    expect(status.json().receipt).toBeNull();
  });
  it.each(["PENDING", "SCANNING", "INFECTED", "FAILED"])("rejects any %s attachment", async scanStatus => {
    f.draft.documents.push({ ...f.draft.documents[0], id: "extra", version: 2, scanStatus });
    expect((await submit()).statusCode).toBe(409);
    expect(f.tx.auditLog.create).not.toHaveBeenCalled();
  });
  it("rejects missing data, inconsistent totals, rejected files and missing declarations", async () => {
    f.draft.premises.totalRooms = 3; expect((await submit()).statusCode).toBe(409);
    f.draft.premises.totalRooms = 2; f.draft.documents[0].verificationStatus = "REJECTED";
    expect((await submit()).statusCode).toBe(409);
    f.draft.documents[0].verificationStatus = "UNVERIFIED";
    expect((await submit(false)).statusCode).not.toBe(200);
    f.draft.floors = []; expect((await submit()).statusCode).toBe(409);
  });
  it("releases no receipt after authorization, ownership, integrity or commit failures", async () => {
    f.denied = true; expect((await submit()).statusCode).toBe(403); f.denied = false;
    f.tx.applicationDraft.findFirst.mockResolvedValueOnce(null); expect((await submit()).statusCode).toBe(404);
    f.integrity.mockRejectedValueOnce(new Error("integrity failure"));
    expect((await submit()).statusCode).toBe(500); expect(f.tx.auditLog.create).not.toHaveBeenCalled();
    f.failCommit = true; expect((await submit()).statusCode).toBe(500);
  });
});
