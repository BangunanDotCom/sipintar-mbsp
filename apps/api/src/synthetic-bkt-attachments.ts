import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import type { CompletionState } from "../../../packages/shared/src/synthetic-completion.js";
import { fail } from "./auth.js";
import { db } from "./core.js";
import { completionSandbox } from "./synthetic-completion-gate.js";
import { matchesDeclaredFileSignature } from "./document-file-signatures.js";
import {
  hasCleanPrivatePdfVerdict,
  matchesPrivatePdfBytes,
  privatePdfDigest,
} from "./private-pdf-verdict.js";
import { validateDelegationPdf } from "./upload-policy.js";

type Tx = Prisma.TransactionClient;
const metadata = {
  id: true,
  slot: true,
  version: true,
  fileName: true,
  mimeType: true,
  sha256: true,
  byteSize: true,
  supersededAt: true,
  scanStatus: true,
  scanSha256: true,
  scanEngine: true,
  scanValidUntil: true,
  scanLeaseToken: true,
  scanLeaseExpiresAt: true,
} satisfies Prisma.BktAttachmentSelect;
type Attachment = Prisma.BktAttachmentGetPayload<{ select: typeof metadata }>;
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
    completionSandbox(env) &&
    env.STAYLINK_SYNTHETIC_BKT === "true" &&
    env.STAYLINK_SYNTHETIC_BKT_ATTACHMENTS === "true"
  );
}

function downloadable(doc: Attachment) {
  return (
    doc.supersededAt === null && hasCleanPrivatePdfVerdict(doc, new Date())
  );
}

async function verifiedAttachment(tx: Tx, doc: Attachment) {
  if (!downloadable(doc)) return null;
  const row = await tx.bktAttachment.findUnique({
    where: { id: doc.id },
    select: { content: true },
  });
  if (!row || !matchesPrivatePdfBytes(doc, row.content) || !downloadable(doc))
    return null;
  const content = Buffer.from(row.content);
  return matchesDeclaredFileSignature(content, doc.mimeType) ? content : null;
}

async function lockAttachments(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM bkt_attachments WHERE "submissionId" = ${id}
    AND "supersededAt" IS NULL ORDER BY slot FOR SHARE`;
}

export async function bindBktPaperAttachments(
  tx: Tx,
  id: string,
  paperVersion: number,
) {
  await lockAttachments(tx, id);
  const rows = await tx.bktAttachment.findMany({
    where: { submissionId: id, supersededAt: null },
    select: metadata,
    orderBy: { slot: "asc" },
  });
  for (const row of rows) {
    if (!(await verifiedAttachment(tx, row)))
      fail(
        409,
        "Lampiran BKT semasa mesti mempunyai verdict CLEAN yang sah sebelum KP diserah.",
      );
  }
  if (rows.length)
    await tx.bktPaperAttachment.createMany({
      data: rows.map(({ id: attachmentId }) => ({
        submissionId: id,
        paperVersion,
        attachmentId,
      })),
    });
  if (rows.some((row) => !downloadable(row)))
    fail(409, "Verdict lampiran BKT telah tamat sebelum KP dapat diserah.");
}

type Scope = {
  state: CompletionState;
  actor: { userId: string; role: string };
  recheck: () => Promise<void>;
};
type Access = (
  tx: Tx,
  req: FastifyRequest,
  id: string,
  write: boolean,
) => Promise<Scope>;

export function registerBktAttachments(api: FastifyInstance, access: Access) {
  api.get("/completion/:id/bkt-attachments", async (req, reply) => {
    reply.header("Cache-Control", "private, no-store, max-age=0");
    const { id } = params.parse(req.params);
    return db.$transaction(async (tx) => {
      const { state, actor, recheck } = await access(tx, req, id, false);
      const papers = await tx.bktPaperAttachment.groupBy({
        by: ["paperVersion"],
        where: { submissionId: id },
        orderBy: { paperVersion: "desc" },
        take: paperBindingLimit,
      });
      const bindings = await tx.bktPaperAttachment.findMany({
        where: {
          submissionId: id,
          paperVersion: { in: papers.map(({ paperVersion }) => paperVersion) },
        },
        select: { paperVersion: true, attachmentId: true },
        orderBy: { paperVersion: "desc" },
      });
      const history = await tx.bktAttachment.findMany({
        where: { submissionId: id },
        select: metadata,
        orderBy: [{ slot: "asc" }, { version: "desc" }],
      });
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
      const result = await db.$transaction(async (tx) => {
        const { state, actor, recheck } = await access(tx, req, id, true);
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
        const current = await tx.bktAttachment.findFirst({
          where: { submissionId: id, slot: body.slot, supersededAt: null },
          select: metadata,
        });
        if ((current?.id ?? null) !== body.expectedId)
          fail(409, "Versi lampiran BKT telah berubah.");
        if ((current?.version ?? 0) >= 30)
          fail(409, "Had versi lampiran BKT latihan telah dicapai.");
        if (current)
          await tx.bktAttachment.update({
            where: { id: current.id },
            data: { supersededAt: new Date() },
          });
        const row = await tx.bktAttachment.create({
          data: {
            submissionId: id,
            slot: body.slot,
            version: (current?.version ?? 0) + 1,
            fileName: body.fileName,
            mimeType: "application/pdf",
            content: Uint8Array.from(bytes),
            byteSize: bytes.length,
            sha256: privatePdfDigest(bytes),
            uploadedBy: actor.userId,
          },
          select: { id: true, version: true, scanStatus: true },
        });
        await tx.auditLog.create({
          data: {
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
    const bytes = await db.$transaction(async (tx) => {
      const { actor, recheck } = await access(tx, req, id, false);
      await lockAttachments(tx, id);
      const row = await tx.bktAttachment.findFirst({
        where: { id: attachment, submissionId: id, supersededAt: null },
        select: metadata,
      });
      const content = row ? await verifiedAttachment(tx, row) : null;
      if (!row || !content) fail(404, "Lampiran BKT latihan tidak ditemui.");
      await tx.auditLog.create({
        data: {
          actorId: actor.userId,
          activeRole: actor.role,
          action: "SYNTHETIC_BKT_ATTACHMENT_DOWNLOADED",
          target: id,
          metadata: { attachmentId: row.id, version: row.version },
        },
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
