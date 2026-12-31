import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import type { Readable } from "node:stream";
import { z } from "zod";
import { db } from "./core.js";
import { applicant, companyAuthority } from "./application-drafts.js";
import { authorize, fail } from "./auth.js";
import {
  draftDocumentUploadPolicy,
  uploadKindForSupportingDocument,
} from "./draft-document-upload-policy.js";
import {
  validDraftApplicantContext,
  isDraftApplicantCapacity,
} from "./draft-applicant-context.js";
import { configuredDocumentStore } from "./document-store-config.js";
import { configuredMalwareScanner } from "./malware-scanner-config.js";
import {
  DisabledDocumentStore,
  storeQuarantinedDocument,
  readVerifiedQuarantinedDocument,
} from "./private-document-store.js";
import { DisabledMalwareScanner } from "./document-malware-scanner.js";
import { createPrivateDocumentKey } from "./private-document-keys.js";
import { readDocumentUpload, documentFileName } from "./document-upload.js";
import { supportingDocumentCategorySchema } from "../../../packages/shared/src/supporting-documents.js";
import {
  UPLOAD_CATEGORIES,
  uploadLimitMiB,
  uploadPolicyKey,
} from "./upload-policy.js";

const metadata = {
  id: true,
  draftId: true,
  category: true,
  version: true,
  fileName: true,
  mimeType: true,
  byteSize: true,
  scanStatus: true,
  verificationStatus: true,
  uploadedAt: true,
  supersededAt: true,
} as const;

async function ownedDraft(
  tx: Prisma.TransactionClient,
  userId: string,
  id: string,
) {
  const draft = await tx.applicationDraft.findFirst({
    where: { id, initiatedByUserId: userId, status: "DRAFT" },
  });
  if (!draft) fail(404, "Draf tidak ditemui.");
  if (
    !isDraftApplicantCapacity(draft.capacity) ||
    !validDraftApplicantContext(
      draft.capacity,
      draft.companyId,
      draft.officialApplicantUserId,
      draft.initiatedByUserId,
    )
  )
    fail(409, "Maklumat pemohon draf tidak konsisten.");
  if (draft.companyId) await companyAuthority(tx, userId, draft.companyId);
  return draft;
}

// No new role receives access. Verification uses a dedicated permission and active PIC appointment.
async function officer(req: Parameters<typeof authorize>[0]) {
  const s = await authorize(req, "application.documents.verify");
  if (s.user.kind !== "OFFICER" || s.activeRole !== "PIC_KAWASAN")
    fail(403, "PIC aktif diperlukan.");
  return s;
}
function inDistrict(
  s: Awaited<ReturnType<typeof officer>>,
  districtId: string | null,
) {
  return (
    districtId !== null &&
    s.assignments.some((a) => !a.districtId || a.districtId === districtId)
  );
}
async function officerDraft(
  tx: Prisma.TransactionClient,
  s: Awaited<ReturnType<typeof officer>>,
  id: string,
) {
  const draft = await tx.applicationDraft.findUnique({
    where: { id },
    include: { premises: true },
  });
  if (
    !draft ||
    draft.status !== "DRAFT" ||
    !inDistrict(s, draft.premises?.districtId ?? null)
  )
    fail(404, "Draf tidak ditemui dalam skop anda.");
  if (
    !isDraftApplicantCapacity(draft.capacity) ||
    !validDraftApplicantContext(
      draft.capacity,
      draft.companyId,
      draft.officialApplicantUserId,
      draft.initiatedByUserId,
    )
  )
    fail(409, "Maklumat pemohon draf tidak konsisten.");
  if (draft.initiatedByUserId === s.userId)
    fail(403, "Semakan permohonan sendiri tidak dibenarkan.");
  return draft;
}

// Private upload, metadata and explicit officer review. Never expose object keys or URLs.
export async function applicationDocumentRoutes(app: FastifyInstance) {
  const store = configuredDocumentStore();
  const scanner = configuredMalwareScanner();
  const uploadEnabled =
    process.env.STAYLINK_DOCUMENT_UPLOAD_ENABLED === "true" &&
    !(store instanceof DisabledDocumentStore) &&
    !(scanner instanceof DisabledMalwareScanner) &&
    process.env.STAYLINK_DOCUMENT_SCAN_BATCH_ENABLED === "true";

  // Encapsulate the streaming parser so unrelated routes keep their existing parsers.
  await app.register(async (uploads) => {
    uploads.addContentTypeParser(
      "application/octet-stream",
      (_req, payload, done) => done(null, payload),
    );
    uploads.post(
      "/api/application-drafts/:id/documents/:category",
      {
        config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      },
      async (req, reply) => {
        const s = await applicant(req);
        if (!uploadEnabled) fail(503, "Muat naik dokumen belum dikonfigurasi.");
        const { id, category } = z
          .object({ id: z.uuid(), category: supportingDocumentCategorySchema })
          .parse(req.params);
        if (req.headers["content-type"] !== "application/octet-stream")
          fail(415, "Gunakan muat naik fail binari.");
        const fileName = documentFileName(req.headers["x-file-name"]);
        const options = z.object({
          append: z.enum(["true"]).optional(),
          replace: z.uuid().optional(),
        }).strict().parse(req.query);
        if (options.append && options.replace) fail(400, "Pilih tambah atau ganti fail.");
        const mimeType = z
          .enum(["application/pdf", "image/jpeg", "image/png"])
          .parse(req.headers["x-file-type"]);
        const kind = uploadKindForSupportingDocument(category);
        if (!UPLOAD_CATEGORIES[kind].mime.split(",").includes(mimeType))
          fail(400, "Jenis fail tidak dibenarkan bagi kategori.");
        const snapshot = await db.$transaction(async (tx) => {
          const draft = await ownedDraft(tx, s.userId, id);
          if (
            !draftDocumentUploadPolicy(
              draft.capacity as "INDIVIDUAL" | "COMPANY",
            ).some((row) => row.category === category)
          )
            fail(400, "Kategori tidak terpakai.");
          const setting = await tx.systemConfiguration.findUnique({
            where: { key: uploadPolicyKey(kind) },
          });
          return {
            version: draft.version,
            limit: uploadLimitMiB(kind, setting?.value),
          };
        });
        const content = await readDocumentUpload(
          req.body as Readable,
          snapshot.limit * 1024 * 1024,
          mimeType,
        );
        const storageKey = createPrivateDocumentKey(id, category);
        const prepared = await storeQuarantinedDocument(store, {
          draftId: id,
          storageKey,
          content,
          mimeType,
        });
        // Revalidate authority and context after slow I/O, serialize versions with parent row lock.
        // Failed DB writes leave inaccessible orphans for documented reconciliation, never delete on ambiguous commit.
        const document = await db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM application_drafts WHERE id = ${id} FOR UPDATE`;
          const draft = await ownedDraft(tx, s.userId, id);
          if (draft.version !== snapshot.version)
            fail(409, "Draf telah berubah. Muat semula sebelum mencuba lagi.");
          const latest = await tx.applicationDocument.aggregate({
            where: { draftId: id, category },
            _max: { version: true },
          });
          // The parent lock serializes concurrent uploads and replacements. Count
          // actual stored bytes, including files still quarantined or rejected.
          const active = await tx.applicationDocument.findMany({
            where: { draftId: id, category, supersededAt: null },
            select: { id: true, byteSize: true },
          });
          if (options.replace && !active.some(d => d.id === options.replace))
            fail(409, "Fail untuk diganti telah berubah. Muat semula senarai.");
          const retained = options.append ? active : options.replace
            ? active.filter(d => d.id !== options.replace) : [];
          const setting = await tx.systemConfiguration.findUnique({ where: { key: uploadPolicyKey(kind) } });
          const totalBytes = retained.reduce((sum, d) => sum + d.byteSize, 0) + prepared.byteSize;
          if (totalBytes > uploadLimitMiB(kind, setting?.value) * 1024 * 1024)
            fail(413, "Jumlah saiz semua fail aktif melebihi had kategori.");
          if (!options.append) await tx.applicationDocument.updateMany({
            where: { draftId: id, category, supersededAt: null,
              ...(options.replace ? { id: options.replace } : {}) },
            data: { supersededAt: new Date() },
          });
          const result = await tx.applicationDocument.create({
            data: {
              ...prepared,
              draftId: id,
              category,
              fileName,
              version: (latest._max.version ?? 0) + 1,
              uploadedBy: s.userId,
              scanStatus: "PENDING",
              verificationStatus: "UNVERIFIED",
            },
            select: metadata,
          });
          await tx.auditLog.create({
            data: {
              actorId: s.userId,
              activeRole: s.activeRole,
              action: "APPLICATION_DOCUMENT_UPLOADED",
              target: result.id,
              metadata: { draftId: id, category, version: result.version },
            },
          });
          return result;
        });
        reply.header("Cache-Control", "private, no-store").code(201);
        return document;
      },
    );
  });

  app.get("/api/officer/application-documents", async (req, reply) => {
    const s = await officer(req);
    reply.header("Cache-Control", "private, no-store");
    const districts = s.assignments.some((a) => !a.districtId)
      ? undefined
      : s.assignments.flatMap((a) => (a.districtId ? [a.districtId] : []));
    return db.applicationDocument.findMany({
      where: {
        supersededAt: null,
        scanStatus: "CLEAN",
        verificationStatus: "UNVERIFIED",
        draft: {
          status: "DRAFT",
          initiatedByUserId: { not: s.userId },
          premises: {
            districtId: districts ? { in: districts } : { not: null },
          },
        },
      },
      select: {
        ...metadata,
        draft: {
          select: { version: true, premises: { select: { districtId: true } } },
        },
      },
      orderBy: [{ uploadedAt: "asc" }, { id: "asc" }],
      take: 100,
    });
  });

  app.get(
    "/api/officer/application-drafts/:id/documents/:documentId/file",
    async (req, reply) => {
      const s = await officer(req);
      const { id, documentId } = z
        .object({ id: z.uuid(), documentId: z.uuid() })
        .parse(req.params);
      // Hold the parent lock through the read to prevent supersession during access.
      const file = await db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM application_drafts WHERE id = ${id} FOR SHARE`;
          await officerDraft(tx, s, id);
          const doc = await tx.applicationDocument.findFirst({
            where: {
              id: documentId,
              draftId: id,
              supersededAt: null,
              scanStatus: "CLEAN",
            },
          });
          if (!doc) fail(404, "Dokumen bersih tidak ditemui.");
          if (doc.uploadedBy === s.userId)
            fail(403, "Semakan fail sendiri tidak dibenarkan.");
          const bytes = await readVerifiedQuarantinedDocument(store, {
            draftId: id,
            storageKey: doc.storageKey,
            expectedSha256: doc.sha256,
            expectedByteSize: doc.byteSize,
            expectedMimeType: doc.mimeType,
          });
          await tx.auditLog.create({
            data: {
              actorId: s.userId,
              activeRole: s.activeRole,
              action: "APPLICATION_DOCUMENT_DOWNLOADED",
              target: doc.id,
            },
          });
          return { bytes, fileName: doc.fileName, mimeType: doc.mimeType };
        },
        { timeout: 30000 },
      );
      // Release bytes only after the access audit has committed successfully.
      reply.header("Cache-Control", "private, no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Disposition", `attachment; filename="document"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`)
        .type(file.mimeType);
      return reply.send(file.bytes);
    },
  );

  app.post(
    "/api/officer/application-drafts/:id/documents/:documentId/verify",
    async (req) => {
      const s = await officer(req);
      const { id, documentId } = z
        .object({ id: z.uuid(), documentId: z.uuid() })
        .parse(req.params);
      const body = z
        .object({
          version: z.number().int().positive(),
          draftVersion: z.number().int().positive(),
          decision: z.enum(["VERIFIED", "REJECTED"]),
          reason: z.string().trim().min(10).max(1000),
        })
        .strict()
        .parse(req.body);
      return db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM application_drafts WHERE id = ${id} FOR UPDATE`;
          const draft = await officerDraft(tx, s, id);
          if (draft.version !== body.draftVersion)
            fail(
              409,
              "Butiran draf telah berubah. Semak semula sebelum membuat keputusan.",
            );
          const doc = await tx.applicationDocument.findFirst({
            where: {
              id: documentId,
              draftId: id,
              version: body.version,
              supersededAt: null,
            },
          });
          if (!doc) fail(409, "Versi dokumen telah berubah.");
          if (doc.uploadedBy === s.userId)
            fail(403, "Pengesahan fail sendiri tidak dibenarkan.");
          if (
            doc.scanStatus !== "CLEAN" ||
            doc.verificationStatus !== "UNVERIFIED"
          )
            fail(409, "Dokumen mesti lulus imbasan dan belum diputuskan.");
          // Recheck stored bytes before recording an officer's decision.
          await readVerifiedQuarantinedDocument(store, {
            draftId: id,
            storageKey: doc.storageKey,
            expectedSha256: doc.sha256,
            expectedByteSize: doc.byteSize,
            expectedMimeType: doc.mimeType,
          });
          const changed = await tx.applicationDocument.updateMany({
            where: {
              id: doc.id,
              version: body.version,
              supersededAt: null,
              scanStatus: "CLEAN",
              verificationStatus: "UNVERIFIED",
              sha256: doc.sha256,
            },
            data: {
              verificationStatus: body.decision,
              verifiedBy: s.userId,
              verifiedAt: new Date(),
            },
          });
          if (changed.count !== 1) fail(409, "Status dokumen telah berubah.");
          await tx.auditLog.create({
            data: {
              actorId: s.userId,
              activeRole: s.activeRole,
              action: "APPLICATION_DOCUMENT_REVIEWED",
              target: doc.id,
              metadata: {
                draftId: id,
                draftVersion: body.draftVersion,
                version: body.version,
                decision: body.decision,
                reason: body.reason,
              },
            },
          });
          return { ok: true };
        },
        { timeout: 30000 },
      );
    },
  );
  app.get("/api/application-drafts/:id/documents", async (req, reply) => {
    reply.header("Cache-Control", "private, no-store, max-age=0");
    reply.header("Pragma", "no-cache");
    const s = await applicant(req);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    return db.$transaction(async (tx) => {
      const draft = await tx.applicationDraft.findFirst({
        where: { id, initiatedByUserId: s.userId, status: "DRAFT" },
        select: {
          id: true,
          companyId: true,
          capacity: true,
          officialApplicantUserId: true,
          initiatedByUserId: true,
        },
      });
      if (!draft) fail(404, "Draf tidak ditemui.");
      if (
        !isDraftApplicantCapacity(draft.capacity) ||
        !validDraftApplicantContext(
          draft.capacity,
          draft.companyId,
          draft.officialApplicantUserId,
          draft.initiatedByUserId,
        )
      )
        fail(409, "Maklumat pemohon draf tidak konsisten.");
      if (draft.companyId)
        await companyAuthority(tx, s.userId, draft.companyId);
      const documents = await tx.applicationDocument.findMany({
        where: { draftId: id },
        select: {
          id: true,
          category: true,
          version: true,
          fileName: true,
          mimeType: true,
          byteSize: true,
          scanStatus: true,
          verificationStatus: true,
          uploadedAt: true,
          supersededAt: true,
        },
        orderBy: [{ category: "asc" }, { version: "desc" }],
      });
      const uploadPolicy = await Promise.all(
        draftDocumentUploadPolicy(draft.capacity).map(async (row) => {
          const kind = uploadKindForSupportingDocument(row.category);
          const setting = await tx.systemConfiguration.findUnique({
            where: { key: uploadPolicyKey(kind) },
          });
          return {
            ...row,
            defaultMaxMiB: uploadLimitMiB(kind, setting?.value),
          };
        }),
      );
      return {
        draftId: id,
        capacity: draft.capacity,
        documents,
        uploadPolicy,
        uploadEnabled,
        multipleDocuments: true,
        submissionEnabled: false,
      };
    });
  });
}
