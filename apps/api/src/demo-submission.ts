import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { applicant, companyAuthority } from "./application-drafts.js";
import { db } from "./core.js";
import { fail } from "./auth.js";
import { validDraftApplicantContext, isDraftApplicantCapacity } from "./draft-applicant-context.js";
import { evaluateDraftReadiness } from "../../../packages/shared/src/draft-readiness.js";
import { emptyPremises } from "../../../packages/shared/src/premises.js";
import { documentSubmissionReadiness } from "./document-submission-readiness.js";
import { configuredDocumentStore } from "./document-store-config.js";
import { readVerifiedQuarantinedDocument } from "./private-document-store.js";

// Explicit local-only rehearsal. Never enables official submission or approval.
export function demoSubmissionEnabled() {
  if (!["development", "test"].includes(process.env.NODE_ENV || "") || process.env.STAYLINK_DEMO_SUBMISSION_ENABLED !== "true") return false;
  try {
    const url = new URL(process.env.APP_ORIGIN || "");
    return url.protocol === "http:" && ["localhost", "127.0.0.1", "127.0.0.98"].includes(url.hostname);
  } catch { return false; }
}

async function snapshot(tx: Prisma.TransactionClient, userId: string, id: string) {
  const draft = await tx.applicationDraft.findFirst({
    where: { id, initiatedByUserId: userId, status: "DRAFT" },
    include: { premises: true, floors: { orderBy: { position: "asc" } },
      documents: { orderBy: [{ category: "asc" }, { version: "asc" }, { id: "asc" }] } },
  });
  if (!draft) fail(404, "Draf tidak ditemui.");
  if (!isDraftApplicantCapacity(draft.capacity) || !validDraftApplicantContext(
    draft.capacity, draft.companyId, draft.officialApplicantUserId, draft.initiatedByUserId,
  )) fail(409, "Maklumat pemohon draf tidak konsisten.");
  if (draft.companyId) await companyAuthority(tx, userId, draft.companyId);
  const p = draft.premises;
  const readiness = evaluateDraftReadiness({
    premises: p ? { ...Object.fromEntries(Object.keys(emptyPremises).map(key => [key, p[key as keyof typeof p]])),
      floorAreaSqm: p.floorAreaSqm === null ? null : Number(p.floorAreaSqm),
      certificateDate: p.certificateDate?.toISOString().slice(0, 10) ?? null } : null,
    floors: draft.floors.map(f => ({ floorLabel: f.floorLabel, rooms: f.rooms, beds: f.beds,
      workers: f.workers, facilities: f.facilities, areaSqm: Number(f.areaSqm) })),
  });
  const documents = documentSubmissionReadiness(draft.capacity, draft.documents.map(d => ({
    ...d, supersededAt: d.supersededAt?.toISOString() ?? null,
  })), true);
  const active = draft.documents.filter(d => !d.supersededAt);
  const fingerprint = createHash("sha256").update(JSON.stringify({ version: draft.version,
    documents: active.map(d => ({ id: d.id, sha256: d.sha256, version: d.version })) })).digest("hex");
  const previous = await tx.auditLog.findFirst({
    where: { actorId: userId, target: id, action: "APPLICATION_DEMO_SUBMITTED" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  const saved = previous?.metadata as Record<string, unknown> | null;
  const receipt = previous && saved?.fingerprint === fingerprint ? {
    reference: `DEMO-${previous.id}`, submittedAt: previous.createdAt.toISOString(),
    status: "DITERIMA_UNTUK_DEMO", officerValidationRequired: true,
  } : null;
  return { draft, active, fingerprint, receipt, ready: readiness.readyForNextStage && documents.ready,
    issues: [...readiness.issues, ...(!documents.ready ? ["Lengkapkan dokumen; semua fail mesti lulus imbasan dan tidak ditolak pegawai."] : [])] };
}

export async function demoSubmissionRoutes(app: FastifyInstance) {
  app.get("/api/application-drafts/:id/demo-submission", async (req, reply) => {
    const s = await applicant(req);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    reply.header("Cache-Control", "private, no-store");
    if (!demoSubmissionEnabled()) return { enabled: false };
    return db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM application_drafts WHERE id = ${id} FOR SHARE`;
      const state = await snapshot(tx, s.userId, id);
      return { enabled: true, ready: state.ready, issues: state.issues, receipt: state.receipt };
    });
  });
  app.post("/api/application-drafts/:id/demo-submission", async (req, reply) => {
    const s = await applicant(req);
    if (!demoSubmissionEnabled()) fail(409, "Penghantaran demo tempatan tidak diaktifkan.");
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const body = z.object({ declaration: z.literal(true) }).strict().parse(req.body);
    reply.header("Cache-Control", "private, no-store");
    return db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM application_drafts WHERE id = ${id} FOR UPDATE`;
      const state = await snapshot(tx, s.userId, id);
      if (!state.ready) fail(409, state.issues.join(" "));
      // Integrity is checked again against private bytes before a receipt is recorded.
      const store = configuredDocumentStore();
      for (const doc of state.active) await readVerifiedQuarantinedDocument(store, {
        draftId: id, storageKey: doc.storageKey, expectedSha256: doc.sha256,
        expectedByteSize: doc.byteSize, expectedMimeType: doc.mimeType,
      });
      if (state.receipt) return state.receipt;
      const event = await tx.auditLog.create({ data: {
        actorId: s.userId, activeRole: s.activeRole, action: "APPLICATION_DEMO_SUBMITTED", target: id,
        metadata: { fingerprint: state.fingerprint, draftVersion: state.draft.version,
          documentIds: state.active.map(d => d.id), declaration: body.declaration,
          demoOnly: true, officerValidationRequired: true },
      } });
      return { reference: `DEMO-${event.id}`, submittedAt: event.createdAt.toISOString(),
        status: "DITERIMA_UNTUK_DEMO", officerValidationRequired: true };
    }, { timeout: 60000 });
  });
}
