import { syntheticStore } from "./synthetic-store/registry.js";
import {
  syntheticCompanyRepresentative,
  syntheticVerifiedDelegation,
} from "./synthetic-store/delegation.js";
import { syntheticDocumentFacts } from "./synthetic-owner-policy.js";
import {
  lockSyntheticApplicantSession,
  type ObservedPortalSession,
} from "./synthetic-portal-session.js";
import type { ApplicationDraft, Prisma } from "@prisma/client";
import { oracleLabSyntheticPortal, syntheticPortalDatabase } from "./synthetic-portal-gate.js";
import { z } from "zod";
import { db } from "./core.js";
import { fail } from "./auth.js";
import { asCore } from "./synthetic-store/pg-only.js";
import { portalData } from "./synthetic-store/portal.js";
import type { SyntheticCoreTx } from "./synthetic-store/types.js";
import { validDraftApplicantContext } from "./draft-applicant-context.js";
import { premisesFields } from "./premises.js";
import { evaluateDraftReadiness } from "../../../packages/shared/src/draft-readiness.js";
import { companyAuthority } from "./application-drafts.js";
import {
  evaluateDocumentPolicy,
  type Evidence,
} from "../../../packages/shared/src/document-policy.js";

const inputSchema = z.strictObject({
  draftId: z.uuid(),
  version: z.number().int().positive(),
  key: z.uuid(),
  accepted: z.literal(true),
  declarationVersion: z.string().max(80),
  previousId: z.uuid().nullable(),
});

export type SyntheticPolicy = {
  declarationVersion: string;
  documents: unknown;
  correctionFor?: string;
  owner?: { version: string; fingerprint: string };
};

function assertSandbox() {
  const portalDatabase = syntheticPortalDatabase();
  if (portalDatabase) return portalDatabase;
  const configured = process.env.TEST_DATABASE_URL;
  const actual = process.env.DATABASE_URL;
  if (process.env.NODE_ENV !== "test" || !configured || actual !== configured)
    fail(404, "Serahan sintetik tidak tersedia.");
  const local = new URL(configured);
  if (
    local.protocol !== "postgresql:" ||
    local.hostname !== "127.0.0.1" ||
    local.port !== "5432" ||
    !/^\/staylink_issue24_[a-z0-9_]+_test$/.test(local.pathname) ||
    local.search ||
    local.hash
  )
    fail(404, "Serahan sintetik tidak tersedia.");
  return local.pathname.slice(1);
}

// The caller supplies a server-owned policy; this service only writes to eligible synthetic databases.
export async function captureSyntheticSubmission(
  userId: string,
  payload: unknown,
  policy?: SyntheticPolicy,
  operator?: ObservedPortalSession,
) {
  const oracle = syntheticStore().provider === "oracle";
  if (oracle && !oracleLabSyntheticPortal()) fail(404, "Serahan sintetik tidak tersedia.");
  const expectedDatabase = oracle ? null : assertSandbox();
  if (!policy || !policy.declarationVersion.startsWith("SYNTHETIC-"))
    fail(409, "Polisi akuan sintetik belum tersedia.");
  const input = inputSchema.parse(payload);
  if (oracle)
    return syntheticStore().transaction((tx) =>
      captureSyntheticSubmissionInTx(tx, userId, input, policy, operator),
    );
  return db.$transaction(async (tx) => {
    const [active] = await tx.$queryRaw<
      { name: string }[]
    >`SELECT current_database()::text AS name`;
    if (active?.name !== expectedDatabase)
      fail(404, "Pangkalan data sintetik tidak tersedia.");
    return captureSyntheticSubmissionInTx(asCore(tx), userId, input, policy, operator);
  });
}

/**
 * The applicant's open draft, with the company authority check of
 * authorizedDraft(), on either provider.
 */
export async function syntheticDraft(
  tx: SyntheticCoreTx,
  userId: string,
  draftId: string,
) {
  const draft = await portalData(tx).drafts.owned(userId, draftId);
  if (!draft) fail(404, "Draf permohonan tidak ditemui.");
  if (draft.companyId)
    await syntheticCompanyRepresentative(tx, userId, draft.companyId);
  return draft;
}

export async function syntheticCompanyAuthority(
  tx: SyntheticCoreTx,
  userId: string,
  draft: ApplicationDraft,
) {
  return draft.companyId
    ? await syntheticCompanyRepresentative(tx, userId, draft.companyId)
    : null;
}

/** Capture inside an open provider transaction (sandbox checks done by the caller). */
export async function captureSyntheticSubmissionInTx(
  tx: SyntheticCoreTx,
  userId: string,
  input: z.infer<typeof inputSchema>,
  policy: SyntheticPolicy,
  operator?: ObservedPortalSession,
) {
  const data = portalData(tx);
  let activeRole: "PEMOHON" | "WAKIL_SYARIKAT" = "PEMOHON";
  if (syntheticPortalDatabase() || tx.provider === "oracle") {
    if (!operator || operator.userId !== userId)
      fail(403, "Sesi portal diperlukan.");
    activeRole = await lockSyntheticApplicantSession(tx, operator);
  }
  const draft = await syntheticDraft(tx, userId, input.draftId);
  const authority = await syntheticCompanyAuthority(tx, userId, draft);
  assertSyntheticCapacity(draft, authority);
  // Serializes submission, correction and existing versioned draft edits.
  const currentVersion = await data.drafts.lockVersion(draft.id);
  const current = currentVersion === null ? undefined : { version: currentVersion };
  const prior = await data.submissions.byKey(draft.id, input.key);
  if (prior) {
    const savedPolicy = z
      .object({ policyFingerprint: z.string().optional() })
      .safeParse(prior.snapshot);
    if (
      policy.owner &&
      savedPolicy.success &&
      savedPolicy.data.policyFingerprint &&
      savedPolicy.data.policyFingerprint !== policy.owner.fingerprint
    )
      fail(409, "Serahan latihan ini menggunakan polisi terdahulu.");
    if (authority || syntheticPortalDatabase() || tx.provider === "oracle")
      await requireSyntheticSnapshotAuthority(tx, prior);
    if (
      prior.actorId !== userId ||
      prior.draftVersion !== input.version ||
      prior.previousId !== input.previousId ||
      prior.declarationVersion !== input.declarationVersion
    )
      fail(409, "Kunci idempotensi telah digunakan untuk serahan lain.");
    return { id: prior.id, version: prior.draftVersion };
  }
  if (
    current?.version !== input.version ||
    input.declarationVersion !== policy.declarationVersion
  )
    fail(409, "Versi draf atau akuan tidak sepadan.");
  // The content read before acquiring the draft lock must match the claimed version.
  if (draft.version !== current.version) fail(409, "Draf telah berubah.");
  const latest = await data.submissions.latest(draft.id);
  if (
    (latest?.id ?? null) !== input.previousId ||
    (latest &&
      (latest.draftVersion >= input.version ||
        policy.correctionFor !== latest.id))
  )
    fail(409, "Pembetulan sintetik belum dibenarkan.");
  if (latest && (syntheticPortalDatabase() || tx.provider === "oracle")) {
    const original = await requireSyntheticSnapshotAuthority(tx, latest);
    if (
      original.capacity !== draft.capacity ||
      original.companyId !== draft.companyId
    )
      fail(
        409,
        "Kapasiti dan syarikat asal mesti dikekalkan untuk pembetulan sintetik.",
      );
  }

  // A scan-state change cannot invalidate these rows until the capture commits.
  await data.inventory.lockDocuments(draft.id);
  const { premises, floors, eligible, evidence, readiness, authorityProof } =
    await loadSyntheticReadiness(tx, draft, authority, policy);

  const row = await data.submissions.create({
    draftId: draft.id,
    draftVersion: input.version,
    key: input.key,
    actorId: userId,
    declarationVersion: input.declarationVersion,
    previousId: input.previousId,
    policyVersion: readiness.version,
    snapshot: {
      capacity: draft.capacity,
      companyId: draft.companyId,
      premisesId: premises.id,
      buildingType: premises.buildingType,
      ...(policy.owner && {
        ownerPolicyVersion: policy.owner.version,
        policyFingerprint: policy.owner.fingerprint,
      }),
      districtId: premises.districtId,
      representativeId: authority?.id ?? null,
      authorityProof,
      authorityType: authority?.authorityType ?? null,
      floors: floors.map(
        ({
          id,
          floorLabel,
          rooms,
          beds,
          workers,
          areaSqm,
          facilities,
        }) => ({
          id,
          floorLabel,
          rooms,
          beds,
          workers,
          areaSqm: areaSqm.toString(),
          facilities,
        }),
      ),
      units: premises.units.map(({ id, unitLabel, floorLinks }) => ({
        id,
        unitLabel,
        floorIds: floorLinks.map(({ floorId }) => floorId),
      })),
      evidence: eligible.map(({ id, version }, index) => ({
        id,
        version,
        ...evidence[index],
      })),
    },
  });
  await tx.audit.append({
    actorId: userId,
    activeRole,
    action: "SYNTHETIC_SUBMISSION_CAPTURED",
    target: row.id,
    metadata: {
      draftVersion: row.draftVersion,
      previousId: input.previousId,
      ...(policy.owner && {
        ownerPolicyVersion: policy.owner.version,
        policyFingerprint: policy.owner.fingerprint,
      }),
    },
  });
  // Recheck the captured proof after audit insertion, while the authority locks are held.
  if (authority) await requireSyntheticSnapshotAuthority(tx, row);
  return { id: row.id, version: row.draftVersion };
}

type Authority = Awaited<ReturnType<typeof companyAuthority>> | null;

function assertSyntheticCapacity(
  draft: ApplicationDraft,
  authority: Authority,
) {
  if (
    (draft.capacity === "COMPANY" &&
      (!authority || authority.status !== "VERIFIED")) ||
    (draft.capacity !== "INDIVIDUAL" && draft.capacity !== "COMPANY")
  )
    fail(409, "Kuasa wakil sintetik belum disahkan.");
  if (
    !validDraftApplicantContext(
      draft.capacity,
      draft.companyId,
      draft.officialApplicantUserId,
      draft.initiatedByUserId,
    )
  )
    fail(409, "Konteks pemohon sintetik tidak sah.");
}

export async function loadSyntheticInventory(
  tx: Prisma.TransactionClient | SyntheticCoreTx,
  draftId: string,
) {
  return portalData(asCore(tx)).inventory.load(draftId);
}

export async function loadSyntheticEvidence(
  tx: Prisma.TransactionClient | SyntheticCoreTx,
  draftId: string,
) {
  const core = asCore(tx);
  // The Oracle portal only ever reads synthetic fixture evidence.
  return portalData(core).inventory.evidence(
    draftId,
    Boolean(syntheticPortalDatabase()) || core.provider === "oracle",
  );
}

export function documentContext(
  draft: ApplicationDraft,
  { premises, floors }: Awaited<ReturnType<typeof loadSyntheticInventory>>,
  documents: Awaited<ReturnType<typeof loadSyntheticEvidence>>,
) {
  const eligible = documents.filter(
    (item) =>
      item.scanStatus === "CLEAN" &&
      ["VERIFIED", "UNVERIFIED"].includes(item.verificationStatus),
  );
  const evidence = eligible.map((item): Evidence => ({
    scope: item.scope?.unitId
      ? "UNIT"
      : item.scope?.floorId
        ? "FLOOR"
        : "DRAFT",
    targetId: item.scope?.unitId ?? item.scope?.floorId ?? draft.id,
    category: item.category,
    scanStatus: item.scanStatus,
    verificationStatus: item.verificationStatus,
  }));
  const capacity =
    draft.capacity === "COMPANY"
      ? ("COMPANY" as const)
      : ("INDIVIDUAL" as const);
  return {
    eligible,
    capacity,
    evidence,
    premiseType: premises?.buildingType ?? null,
    facts: syntheticDocumentFacts(
      premises?.units.length ?? 0,
      premises?.certificateType ?? null,
    ),
    targets: {
      DRAFT: [draft.id],
      UNIT: premises?.units.map(({ id }) => id) ?? [],
      FLOOR: floors.map(({ id }) => id),
    },
  };
}

export async function loadSyntheticReadiness(
  prismaOrCore: Prisma.TransactionClient | SyntheticCoreTx,
  draft: ApplicationDraft,
  authority: Authority,
  policy: SyntheticPolicy,
  loaded?: {
    inventory: Awaited<ReturnType<typeof loadSyntheticInventory>>;
    documents: Awaited<ReturnType<typeof loadSyntheticEvidence>>;
  },
) {
  const tx = asCore(prismaOrCore);
  assertSyntheticCapacity(draft, authority);
  const authorityProof = authority
    ? await syntheticVerifiedDelegation(tx, authority)
    : null;
  const inventory =
    loaded?.inventory ?? (await loadSyntheticInventory(tx, draft.id));
  const { premises, floors } = inventory;
  if (
    !premises?.buildingType ||
    !floors.length ||
    !premises.units.length ||
    premises.accommodationUnits !== premises.units.length ||
    premises.units.some((unit) => !unit.floorLinks.length) ||
    new Set(
      premises.units.flatMap((unit) =>
        unit.floorLinks.map((link) => link.floorId),
      ),
    ).size !== floors.length
  )
    fail(409, "Inventori premis sintetik belum lengkap.");

  if (syntheticPortalDatabase() || tx.provider === "oracle") {
    const inventory = evaluateDraftReadiness({
      premises: premisesFields(premises),
      floors: floors.map(
        ({ id, floorLabel, rooms, beds, workers, areaSqm, facilities }) => ({
          id,
          floorLabel,
          rooms,
          beds,
          workers,
          areaSqm: Number(areaSqm),
          facilities,
        }),
      ),
    });
    if (!inventory.readyForNextStage)
      fail(
        409,
        inventory.issues[0] ?? "Butiran premis sintetik belum lengkap.",
      );
  }

  const context = documentContext(
    draft,
    inventory,
    loaded?.documents ?? (await loadSyntheticEvidence(tx, draft.id)),
  );
  const { eligible, evidence } = context;
  if (
    authority &&
    !evidence.some(
      (item) =>
        item.scope === "DRAFT" &&
        item.category === "company_authority" &&
        item.verificationStatus === "VERIFIED",
    )
  )
    fail(409, "Bukti kuasa wakil sintetik belum disahkan.");
  const readiness = evaluateDocumentPolicy(policy.documents, context);
  if (
    readiness.status !== "READY" ||
    !readiness.version?.startsWith("SYNTHETIC-")
  )
    fail(409, "Bukti dokumen sintetik belum lengkap.");

  return { premises, floors, eligible, evidence, readiness, authorityProof };
}

export async function requireSyntheticSnapshotAuthority(
  prismaOrCore: Prisma.TransactionClient | SyntheticCoreTx,
  row: { snapshot: Prisma.JsonValue; actorId: string },
) {
  const context = z
    .object({
      capacity: z.enum(["INDIVIDUAL", "COMPANY"]),
      companyId: z.uuid().nullable(),
      representativeId: z.uuid().nullable().optional(),
      authorityProof: z.object({ id: z.uuid(), version: z.number().int().positive(), sha256: z.string() }).nullable().optional(),
    })
    .safeParse(row.snapshot);
  if (
    !context.success ||
    (context.data.capacity === "COMPANY") !== Boolean(context.data.companyId)
  )
    fail(409, "Konteks kuasa serahan sintetik tidak sah.");
  if (context.data.companyId) {
    const tx = asCore(prismaOrCore);
    const authority = await syntheticCompanyRepresentative(
      tx,
      row.actorId,
      context.data.companyId,
    );
    const current = await syntheticVerifiedDelegation(tx, authority);
    const saved = context.data.authorityProof;
    if (!saved || context.data.representativeId !== authority.id ||
        current.id !== saved.id || current.version !== saved.version || current.sha256 !== saved.sha256)
      fail(409, "Kuasa serahan sintetik tidak lagi disahkan.");
  }
  return context.data;
}
