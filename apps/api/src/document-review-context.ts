import type { Prisma } from "@prisma/client";

// Caller must hold the parent draft write lock. Preserve past decisions in audit,
// but require a new review when premises or floor details change.
export async function invalidateDocumentReviews(
  tx: Prisma.TransactionClient,
  draftId: string,
  actorId: string,
  activeRole: string | null,
) {
  const changed = await tx.applicationDocument.updateMany({
    where: {
      draftId,
      supersededAt: null,
      verificationStatus: { in: ["VERIFIED", "REJECTED"] },
    },
    data: {
      verificationStatus: "UNVERIFIED",
      verifiedBy: null,
      verifiedAt: null,
    },
  });
  if (changed.count)
    await tx.auditLog.create({
      data: {
        actorId,
        activeRole,
        action: "APPLICATION_DOCUMENT_REVIEWS_INVALIDATED",
        target: draftId,
        metadata: { count: changed.count },
      },
    });
}
