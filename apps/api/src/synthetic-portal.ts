import { syntheticAuth, syntheticStore, syntheticTransaction } from "./synthetic-store/registry.js";
import {
  syntheticVerifiedDelegation,
} from "./synthetic-store/delegation.js";
import { syntheticCaseTransferRoutes } from "./synthetic-case-transfers.js";
import { trainingReminderRoutes } from "./training-reminders.js";
import { syntheticAnalyticsRoutes } from "./synthetic-analytics.js";
import {
  loadSyntheticOwnerPolicy,
  syntheticDocumentFacts,
} from "./synthetic-owner-policy.js";
import {
  documentRuleApplicability,
  summarizeDocumentRequirements,
} from "../../../packages/shared/src/document-policy.js";
import { lockSyntheticApplicantSession } from "./synthetic-portal-session.js";
import { syntheticCompletionRoutes } from "./synthetic-portal-completion.js";
import { syntheticFinancialAdjustmentRoutes } from "./synthetic-financial-adjustments.js";
import { syntheticBillingRoutes } from "./synthetic-portal-billing.js";
import {
  loadSyntheticReview,
  syntheticReviewRoutes,
} from "./synthetic-portal-review.js";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { applicant } from "./application-drafts.js";
import { fail } from "./auth.js";
import { db, hash } from "./core.js";
import { oracleLabSyntheticPortal, syntheticPortalDatabase } from "./synthetic-portal-gate.js";
import type { ObservedPortalSession } from "./synthetic-portal-session.js";
import { asCore } from "./synthetic-store/pg-only.js";
import { portalData } from "./synthetic-store/portal.js";
import type { SyntheticCoreTx } from "./synthetic-store/types.js";
import {
  captureSyntheticSubmission,
  loadSyntheticReadiness,
  loadSyntheticInventory,
  loadSyntheticEvidence,
  documentContext,
  requireSyntheticSnapshotAuthority,
  syntheticCompanyAuthority,
  syntheticDraft,
  type SyntheticPolicy,
} from "./synthetic-submissions.js";

const params = z.strictObject({ id: z.uuid() });
const version = z.number().int().positive();
const verdict = z.enum(["PENDING", "CLEAN", "FAILED", "INFECTED"]);
const evidenceBody = z.strictObject({ version, verdict });
const submitBody = z.strictObject({
  version,
  key: z.uuid(),
  accepted: z.literal(true),
  declarationVersion: z.string().max(80),
  policyFingerprint: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  previousId: z.uuid().nullable(),
});

async function correctionRequested(
  tx: Prisma.TransactionClient | SyntheticCoreTx,
  id: string | null,
) {
  return portalData(asCore(tx)).submissions.correctionRequested(id);
}

type OwnerPolicy = NonNullable<ReturnType<typeof loadSyntheticOwnerPolicy>>;

/** Applicant view of a draft's training readiness (read-only transaction). */
export async function syntheticDraftStatus(
  tx: SyntheticCoreTx,
  userId: string,
  id: string,
  owner: OwnerPolicy,
  policy: SyntheticPolicy,
) {
  const { declaration, documents } = owner.config;
  const draft = await syntheticDraft(tx, userId, id);
  const authority = await syntheticCompanyAuthority(tx, userId, draft);
  const latest = await portalData(tx).submissions.latest(id);
  const original = latest
    ? await requireSyntheticSnapshotAuthority(tx, latest)
    : null;
  const review = latest
    ? await loadSyntheticReview(tx, latest)
    : null;
  const correction = review?.state.status === "CORRECTION_REQUESTED";
  const inventory = await loadSyntheticInventory(tx, id);
  const evidence = await loadSyntheticEvidence(tx, id);
  const context = documentContext(draft, inventory, evidence);
  let blocker = "";
  try {
    await loadSyntheticReadiness(tx, draft, authority, policy, {
      inventory,
      documents: evidence,
    });
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("statusCode" in error) ||
      error.statusCode !== 409
    )
      throw error;
    blocker = error.message;
  }
  if (latest && (!correction || draft.version <= latest.draftVersion))
    blocker = correction
      ? "Simpan pembetulan sebelum membuat serahan semula."
      : "Serahan sudah diterima untuk semakan.";
  if (
    original &&
    (original.capacity !== draft.capacity ||
      original.companyId !== draft.companyId)
  )
    blocker =
      "Kapasiti dan syarikat asal mesti dikekalkan untuk pembetulan sintetik.";
  return {
    declaration,
    policyVersion: documents.version,
    policyFingerprint: owner.fingerprint,
    draftVersion: draft.version,
    latest: latest
      ? { id: latest.id, draftVersion: latest.draftVersion }
      : null,
    reviewStatus: review?.state.status ?? null,
    reference: review?.state.officialReference ?? null,
    correctionReason: review?.correctionReason ?? null,
    correctionRequested: correction,
    evidence: evidence.map(
      ({ id, category, version, scanStatus, scope }) => ({
        id,
        category,
        version,
        scanStatus,
        scope,
      }),
    ),
    requirements: summarizeDocumentRequirements(documents, context),
    inventory: {
      unitCount: context.targets.UNIT.length,
      floorCount: context.targets.FLOOR.length,
    },
    blocker,
    ready: !blocker,
  };
}

/** Replace the draft's synthetic evidence fixtures with one scan verdict. */
export async function saveSyntheticEvidence(
  tx: SyntheticCoreTx,
  operator: ObservedPortalSession,
  id: string,
  input: z.infer<typeof evidenceBody>,
  owner: OwnerPolicy,
) {
  const { documents, version: ownerVersion } = owner.config;
  const { userId } = operator;
  const data = portalData(tx);
  const activeRole = await lockSyntheticApplicantSession(tx, operator);
  const draft = await syntheticDraft(tx, userId, id);
  if (draft.version !== input.version)
    fail(409, "Versi draf telah berubah.");
  if (draft.companyId) {
    const authority = await syntheticCompanyAuthority(tx, userId, draft);
    await syntheticVerifiedDelegation(tx, authority!);
  }
  if (!(await data.drafts.claimVersion(id, input.version)))
    fail(409, "Versi draf telah berubah.");
  const current = await data.submissions.latest(id);
  if (current) {
    const original = await requireSyntheticSnapshotAuthority(tx, current);
    if (
      original.capacity !== draft.capacity ||
      original.companyId !== draft.companyId
    )
      fail(
        409,
        "Kapasiti dan syarikat asal mesti dikekalkan untuk pembetulan sintetik.",
      );
    if (!(await correctionRequested(tx, current.id)))
      fail(409, "Tiada pembetulan dibuka.");
  }
  const floors = await data.inventory.floorIds(id);
  const premises = await data.inventory.premisesSummary(id);
  if (!floors.length) fail(409, "Simpan inventori tingkat dahulu.");
  const units = premises?.units ?? [];
  const context = {
    capacity: draft.companyId
      ? ("COMPANY" as const)
      : ("INDIVIDUAL" as const),
    premiseType: premises?.buildingType ?? null,
    facts: syntheticDocumentFacts(
      units.length,
      premises?.certificateType ?? null,
    ),
  };
  const targets = { DRAFT: [{ id }], UNIT: units, FLOOR: floors };
  const selected = new Map<
    string,
    { category: string; floorId: string | null; unitId: string | null }
  >();
  const applicable = new Set<string>();
  for (const rule of documents.rules) {
    const relevance = documentRuleApplicability(rule, context);
    if (relevance === "NOT_APPLICABLE") continue;
    if (
      relevance === "UNKNOWN" ||
      applicable.has(rule.requirement) ||
      !targets[rule.scope].length
    )
      fail(409, "Syarat atau skop bukti latihan belum jelas.");
    applicable.add(rule.requirement);
    const category = rule.alternatives[0];
    for (const target of targets[rule.scope]) {
      selected.set(`${category}:${rule.scope}:${target.id}`, {
        category,
        floorId: rule.scope === "FLOOR" ? target.id : null,
        unitId: rule.scope === "UNIT" ? target.id : null,
      });
    }
  }
  if (!applicable.size)
    fail(409, "Tiada syarat bukti latihan yang sesuai.");
  if (draft.companyId)
    selected.set(`company_authority:DRAFT:${id}`, {
      category: "company_authority",
      floorId: null,
      unitId: null,
    });
  if (selected.size > 600)
    fail(409, "Bilangan bukti latihan melebihi had.");
  const categories = [
    ...new Set([...selected.values()].map(({ category }) => category)),
  ];
  const nextVersion = await data.inventory.fixtureVersions(id, categories);
  await data.inventory.supersedeFixtures(id);
  const fixtures = [...selected.values()].map(
    ({ category, floorId, unitId }) => {
      const documentId = randomUUID();
      const storageKey = `issue31-fixture/${id}/${documentId}`;
      const version = (nextVersion.get(category) ?? 0) + 1;
      nextVersion.set(category, version);
      return {
        document: {
          id: documentId,
          draftId: id,
          category,
          version,
          fileName: "simulasi-metadata.pdf",
          mimeType: "application/pdf",
          byteSize: Buffer.byteLength(storageKey),
          sha256: hash(storageKey),
          uploadedBy: userId,
          storageKey,
          scanStatus: input.verdict,
          verificationStatus:
            draft.companyId &&
            category === "company_authority" &&
            input.verdict === "CLEAN" &&
            floorId === null &&
            unitId === null
              ? "VERIFIED"
              : "UNVERIFIED",
        },
        scope: { documentId, draftId: id, floorId, unitId },
      };
    },
  );
  await data.inventory.createFixtures(fixtures);
  await tx.audit.append({
    actorId: userId,
    activeRole,
    action: "SYNTHETIC_PORTAL_EVIDENCE",
    target: id,
    metadata: {
      verdict: input.verdict,
      policyVersion: ownerVersion,
      policyFingerprint: owner.fingerprint,
    },
  });
  return { version: input.version + 1 };
}

export async function syntheticPortalRoutes(app: FastifyInstance) {
  // PostgreSQL: the named synthetic *_test database only. Oracle: the
  // in-process lab app with its runtime pool (buildOracleLabApp).
  const oracle = syntheticStore().provider === "oracle";
  const database = oracle ? null : syntheticPortalDatabase();
  if (oracle ? !oracleLabSyntheticPortal() : !database) return;
  const owner = loadSyntheticOwnerPolicy();
  if (!owner) {
    app.log.warn(
      { code: "SYNTHETIC_POLICY_INVALID" },
      "Polisi portal latihan tidak sah. Portal latihan ditutup.",
    );
    return;
  }
  const {
    declaration,
    documents,
    review,
    billing,
    version: ownerVersion,
  } = owner.config;
  const policy = {
    declarationVersion: declaration.version,
    documents,
    owner: { version: ownerVersion, fingerprint: owner.fingerprint },
  };
  if (!oracle) {
    const [active] = await db.$queryRaw<
      { name: string }[]
    >`SELECT current_database()::text AS name`;
    if (active?.name !== database)
      throw Error("Pangkalan data portal sintetik tidak sepadan.");
  }

  await app.register(
    async (portal) => {
      portal.addHook("onRequest", async (_req, reply) => {
        reply.header("Cache-Control", "private, no-store, max-age=0");
        reply.header("Pragma", "no-cache");
      });

      portal.get("/drafts/:id", async (req) => {
        const { userId } = await applicant(req, syntheticAuth());
        const { id } = params.parse(req.params);
        return syntheticTransaction(
          (tx) => syntheticDraftStatus(asCore(tx), userId, id, owner, policy),
          { isolationLevel: "RepeatableRead" },
        );
      });

      portal.post("/drafts/:id/evidence", { bodyLimit: 1024 }, async (req) => {
        const operator = await applicant(req, syntheticAuth());
        const { id } = params.parse(req.params);
        const input = evidenceBody.parse(req.body);
        return syntheticTransaction((tx) =>
          saveSyntheticEvidence(asCore(tx), operator, id, input, owner),
        );
      });

      portal.post("/drafts/:id/submit", { bodyLimit: 2048 }, async (req) => {
        const operator = await applicant(req, syntheticAuth());
        const { id } = params.parse(req.params);
        const { policyFingerprint, ...input } = submitBody.parse(req.body);
        if (
          (owner.custom || policyFingerprint !== undefined) &&
          policyFingerprint !== owner.fingerprint
        )
          fail(
            409,
            "Polisi latihan telah berubah. Muat semula dan sahkan akuan sekali lagi.",
          );
        const correction = await syntheticStore().transaction(
          (tx) => correctionRequested(tx, input.previousId),
          { readOnly: true },
        );
        return captureSyntheticSubmission(
          operator.userId,
          { ...input, draftId: id },
          {
            ...policy,
            correctionFor: correction
              ? (input.previousId ?? undefined)
              : undefined,
          },
          operator,
        );
      });
      if (review.enabled) {
        await syntheticReviewRoutes(portal);
        await syntheticAnalyticsRoutes(portal);
        await trainingReminderRoutes(portal);
        await syntheticCaseTransferRoutes(portal);
      }
      if (billing.mode === "MOCK") {
        await syntheticBillingRoutes(portal, {
          ttlMinutes: billing.ttlMinutes,
          policyVersion: ownerVersion,
        });
        if (review.enabled) {
          await syntheticCompletionRoutes(portal);
          await syntheticFinancialAdjustmentRoutes(portal);
        }
      }
    },
    { prefix: "/api/synthetic-portal" },
  );
}
