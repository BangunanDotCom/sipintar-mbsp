import type { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { syntheticRecordOverlay } from "../apps/api/src/synthetic-record-overlay";

const id = "47761b30-ad5b-407a-a33b-471106210e7a";
const successorDraftId = "2f5a97a3-a0bb-4d10-a4fc-cb336629c0fb";
function event(version: number, action: string, actorId: string, activeRole: string, target?: string) {
  return {
    metadata: { version, action, reason: "Sebab latihan.", ...(target && { successorDraftId: target }) },
    actorId, activeRole, createdAt: new Date("2026-11-30T00:00:00.000Z"),
  };
}
function read(...events: ReturnType<typeof event>[]) {
  return syntheticRecordOverlay({ auditLog: { findMany: () => events } } as unknown as Prisma.TransactionClient, id);
}

describe("Synthetic reopen audit replay", () => {
  const request = event(1, "REQUEST_REOPEN", "requester", "PPSK");

  it("retains a final independent rejection without creating a linked draft", async () => {
    const current = await read(event(2, "REJECT_REOPEN", "approver", "PIC_KAWASAN"), request);
    expect(current).toMatchObject({ reopenStatus: "REJECTED", successorDraftId: null, disposalEnabled: false });
    expect(current.history.map(({ action }) => action)).toEqual(["REQUEST_REOPEN", "REJECT_REOPEN"]);
  });

  it("fails closed for self-approval, legal hold, and replay after a final decision", async () => {
    await expect(read(request, event(2, "APPROVE_REOPEN", "requester", "PIC_KAWASAN", successorDraftId))).rejects.toThrow();
    await expect(read(request, event(2, "PLACE_HOLD", "requester", "PPSK"),
      event(3, "APPROVE_REOPEN", "approver", "PIC_KAWASAN", successorDraftId))).rejects.toThrow();
    await expect(read(request, event(2, "REJECT_REOPEN", "approver", "PIC_KAWASAN"),
      event(3, "APPROVE_REOPEN", "approver", "PIC_KAWASAN", successorDraftId))).rejects.toThrow();
  });

  it("allows a fresh request after a rejection, up to three requests (F-17)", async () => {
    const reject = (v: number) => event(v, "REJECT_REOPEN", "approver", "PIC_KAWASAN");
    const ask = (v: number) => event(v, "REQUEST_REOPEN", "requester", "PPSK");
    const second = await read(request, reject(2), ask(3));
    expect(second).toMatchObject({ reopenStatus: "PENDING", reopenRequested: true, reopenRequests: 2 });
    const approved = await read(request, reject(2), ask(3),
      event(4, "APPROVE_REOPEN", "approver", "PIC_KAWASAN", successorDraftId));
    expect(approved).toMatchObject({ reopenStatus: "APPROVED", successorDraftId });
    const third = await read(request, reject(2), ask(3), reject(4), ask(5), reject(6));
    expect(third).toMatchObject({ reopenStatus: "REJECTED", reopenRequested: false, reopenRequests: 3, reopenRequestsExhausted: true });
    await expect(read(request, reject(2), ask(3), reject(4), ask(5), reject(6), ask(7))).rejects.toThrow();
    // A pending or approved request still blocks another.
    await expect(read(request, ask(2))).rejects.toThrow();
  });
});
