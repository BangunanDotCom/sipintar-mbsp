import { syntheticCompletionOpen } from "./synthetic-store/gates.js";
import { syntheticTransaction } from "./synthetic-store/registry.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import type { CompletionState } from "../../../packages/shared/src/synthetic-completion.js";
import { fail } from "./auth.js";
import { matchesDeclaredFileSignature } from "./document-file-signatures.js";
import {
  hasCleanPrivatePdfVerdict,
  matchesPrivatePdfBytes,
  privatePdfDigest,
} from "./private-pdf-verdict.js";
import { validateDelegationPdf } from "./upload-policy.js";
import { asCore } from "./synthetic-store/pg-only.js";
import { reviewData, type BktAttachmentMeta } from "./synthetic-store/review.js";
import type { SyntheticCoreTx } from "./synthetic-store/types.js";

type Tx = Prisma.TransactionClient;
type CoreTx = SyntheticCoreTx;
type Attachment = BktAttachmentMeta;
const params = z.strictObject({ id: z.uuid() });
const input = z.strictObject({
  slot: z.number().int().min(1).max(5),
  expectedId: z.uuid().nullable(),
  fileName: z
    .string()
    .min(5)
    .max(120)
    .regex(/^[^/\\]+\.pdf$/iu)
    .refine((value) =>
      Array.from(value, (character) => character.charCodeAt(0)).every(
        (code) => code >= 32 && code !== 127,
      ),
    )
    .refine((value) => Buffer.from(value).toString() === value),
  content: z.string().max(2_796_204),
});
const paperBindingLimit = 100;

export function bktAttachmentsEnabled(env = process.env) {
  return (
    syntheticCompletionOpen(env) &&
    env.STAYLINK_SYNTHETIC_BKT === "true" &&
    env.STAYLINK_SYNTHETIC_BKT_ATTACHMENTS === "true"
  );
}

function downloadable(doc: Attachment) {
  return (
    doc.supersededAt === null && hasCleanPrivatePdfVerdict(doc, new Date())
  );
}

async function verifiedAttachment(tx: CoreTx, doc: Attachment) {
  if (!downloadable(doc)) return null;
  const stored = await reviewData(tx).bkt.content(doc.id);
  if (!stored || !matchesPrivatePdfBytes(doc, stored) || !downloadable(doc))
    return null;
  const content = Buffer.from(stored);
  return matchesDeclaredFileSignature(content, doc.mimeType) ? content : null;
}

async function lockAttachments(tx: CoreTx, id: string) {
  await reviewData(tx).bkt.lockCurrent(id);
}

export async function bindBktPaperAttachments(
  transaction: Tx | CoreTx,
  id: string,
  paperVersion: number,
) {
  const tx = asCore(transaction);
  await lockAttachments(tx, id);
  const rows = await reviewData(tx).bkt.current(id);
  for (const row of rows) {
    if (!(await verifiedAttachment(tx, row)))
      fail(
        409,
        "Lampiran BKT semasa mesti mempunyai verdict CLEAN yang sah sebelum KP diserah.",
      );
  }
  if (rows.length)
    await reviewData(tx).bkt.bind(
      id,
      paperVersion,
      rows.map(({ id: attachmentId }) => attachmentId),
    );
  if (rows.some((row) => !downloadable(row)))
    fail(409, "Verdict lampiran BKT telah tamat sebelum KP dapat diserah.");
}

type Scope = {
  state: CompletionState;
  actor: { userId: string; role: string };
  recheck: () => Promise<void>;
};
type Access = (
  tx: CoreTx,
  req: FastifyRequest,
  id: string,
  write: boolean,
) => Promise<Scope>;

export function registerBktAttachments(api: FastifyInstance, access: Access) {
  api.get("/completion/:id/bkt-attachments", async (req, reply) => {
    reply.header("Cache-Control", "private, no-store, max-age=0");
    const { id } = params.parse(req.params);
    return syntheticTransaction(async (tx) => {
      const { state, actor, recheck } = await access(tx, req, id, false);
      const bkt = reviewData(asCore(tx)).bkt;
      const bindings = await bkt.bindings(id, paperBindingLimit);
      const history = await bkt.history(id);
      await recheck();
      return {
        canUpload:
          actor.role === "URUS_SETIA_JK" &&
          !state.closed &&
          !state.referral?.paperSubmitted,
        items: history.map((doc) => ({
          id: doc.id,
          slot: doc.slot,
          version: doc.version,
          fileName: doc.fileName,
          byteSize: doc.byteSize,
          sha256: doc.sha256,
          status: doc.scanStatus,
          replaced: doc.supersededAt !== null,
          downloadable: downloadable(doc),
        })),
        bindings,
      };
    });
  });

  api.post(
    "/completion/:id/bkt-attachments",
    { bodyLimit: 2_800_000 },
    async (req, reply) => {
      reply.header("Cache-Control", "private, no-store, max-age=0");
      const { id } = params.parse(req.params);
      const body = input.parse(req.body);
      const result = await syntheticTransaction(async (tx) => {
        const { state, actor, recheck } = await access(tx, req, id, true);
        const core = asCore(tx);
        const bkt = reviewData(core).bkt;
        if (actor.role !== "URUS_SETIA_JK")
          fail(404, "Lampiran BKT latihan tidak ditemui.");
        if (state.closed || state.referral?.paperSubmitted)
          fail(
            409,
            "Lampiran BKT tidak boleh dipinda ketika KP masih diserah atau selepas kes ditutup.",
          );
        let bytes: Buffer;
        try {
          bytes = validateDelegationPdf(body.content, 2);
        } catch {
          fail(400, "Lampiran mesti PDF sah dan tidak melebihi 2 MiB.");
        }
        const current = await bkt.currentInSlot(id, body.slot);
        if ((current?.id ?? null) !== body.expectedId)
          fail(409, "Versi lampiran BKT telah berubah.");
        if ((current?.version ?? 0) >= 30)
          fail(409, "Had versi lampiran BKT latihan telah dicapai.");
        if (current) await bkt.supersede(current.id, new Date());
        const row = await bkt.create({
          submissionId: id,
          slot: body.slot,
          version: (current?.version ?? 0) + 1,
          fileName: body.fileName,
          content: bytes,
          sha256: privatePdfDigest(bytes),
          uploadedBy: actor.userId,
        });
        await core.audit.append({
          actorId: actor.userId,
          activeRole: actor.role,
          action: "SYNTHETIC_BKT_ATTACHMENT_UPLOADED",
          target: id,
          metadata: {
            attachmentId: row.id,
            slot: body.slot,
            version: row.version,
            previousId: current?.id ?? null,
          },
        });
        await recheck();
        return row;
      });
      return reply.code(201).send(result);
    },
  );

  api.get("/completion/:id/bkt-attachments/:attachment", async (req, reply) => {
    reply.header("Cache-Control", "private, no-store, max-age=0");
    const { id, attachment } = params
      .extend({ attachment: z.uuid() })
      .parse(req.params);
    const bytes = await syntheticTransaction(async (tx) => {
      const { actor, recheck } = await access(tx, req, id, false);
      const core = asCore(tx);
      await lockAttachments(core, id);
      const row = await reviewData(core).bkt.find(id, attachment);
      const content = row ? await verifiedAttachment(core, row) : null;
      if (!row || !content) fail(404, "Lampiran BKT latihan tidak ditemui.");
      await core.audit.append({
        actorId: actor.userId,
        activeRole: actor.role,
        action: "SYNTHETIC_BKT_ATTACHMENT_DOWNLOADED",
        target: id,
        metadata: { attachmentId: row.id, version: row.version },
      });
      await recheck();
      if (!downloadable(row)) fail(404, "Lampiran BKT latihan tidak ditemui.");
      return content;
    });
    return reply
      .type("application/pdf")
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Security-Policy", "sandbox; default-src 'none'")
      .header("Referrer-Policy", "no-referrer")
      .header(
        "Content-Disposition",
        'attachment; filename="lampiran-bkt-latihan.pdf"',
      )
      .send(bytes);
  });
}
