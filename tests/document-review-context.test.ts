import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { invalidateDocumentReviews } from "../apps/api/src/document-review-context.js";

describe("document review context", () => {
  it("requires fresh review for current documents after parent details change and preserves a reason in audit", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 2 });
    const create = vi.fn();
    const tx = {
      applicationDocument: { updateMany },
      auditLog: { create },
    } as unknown as Prisma.TransactionClient;
    await invalidateDocumentReviews(tx, "draft", "actor", "PEMOHON");
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        draftId: "draft",
        supersededAt: null,
        verificationStatus: { in: ["VERIFIED", "REJECTED"] },
      },
      data: {
        verificationStatus: "UNVERIFIED",
        verifiedBy: null,
        verifiedAt: null,
      },
    });
    expect(create).toHaveBeenCalledWith({
      data: {
        actorId: "actor",
        activeRole: "PEMOHON",
        action: "APPLICATION_DOCUMENT_REVIEWS_INVALIDATED",
        target: "draft",
        metadata: { count: 2 },
      },
    });
  });
});
