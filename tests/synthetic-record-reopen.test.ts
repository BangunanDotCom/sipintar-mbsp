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

describe("K12 Records ownership and K13 exceptional reopening (replay)", () => {
  const ask = (v: number) => event(v, "REQUEST_REOPEN", "requester", "PPSK");
  const rekodReject = (v: number) => event(v, "REJECT_REOPEN", "records", "REKOD");
  const exhausted = [ask(1), rekodReject(2), ask(3), rekodReject(4), ask(5), rekodReject(6)];
  const exceptional = (v: number, reason = "Justifikasi bertulis untuk buka semula luar biasa latihan.") => ({
    ...event(v, "REQUEST_EXCEPTIONAL_REOPEN", "requester", "PPSK"),
    metadata: { version: v, action: "REQUEST_EXCEPTIONAL_REOPEN", reason },
  });

  it("accepts Records decisions and still replays historical PIC decisions", async () => {
    expect(await read(ask(1), event(2, "APPROVE_REOPEN", "records", "REKOD", successorDraftId)))
      .toMatchObject({ reopenStatus: "APPROVED", successorDraftId, reopenKind: "ORDINARY" });
    expect(await read(ask(1), event(2, "REJECT_REOPEN", "approver", "PIC_KAWASAN")))
      .toMatchObject({ reopenStatus: "REJECTED" });
    // Holds recorded by PPSK before K12 remain valid history.
    expect(await read(event(1, "PLACE_HOLD", "supervisor", "PPSK"))).toMatchObject({ legalHold: true });
    // No other role may decide, and the requester may never decide.
    await expect(read(ask(1), event(2, "APPROVE_REOPEN", "other", "PPSK", successorDraftId))).rejects.toThrow();
    await expect(read(ask(1), event(2, "REJECT_REOPEN", "requester", "REKOD"))).rejects.toThrow();
  });

  it("allows an exceptional request only after three ordinary requests", async () => {
    await expect(read(ask(1), rekodReject(2), exceptional(3))).rejects.toThrow();
    const pending = await read(...exhausted, exceptional(7));
    expect(pending).toMatchObject({ reopenStatus: "PENDING", reopenKind: "EXCEPTIONAL", exceptionalRequests: 1, reopenRequested: true });
  });

  it("is decided only by the higher-level role, independently, and never under legal hold", async () => {
    const approve = (v: number, actor = "signer", role = "PEGAWAI_PENANDATANGAN") =>
      event(v, "APPROVE_EXCEPTIONAL_REOPEN", actor, role, successorDraftId);
    expect(await read(...exhausted, exceptional(7), approve(8)))
      .toMatchObject({ reopenStatus: "APPROVED", successorDraftId, exceptionalDecisions: 1 });
    await expect(read(...exhausted, exceptional(7), approve(8, "records", "REKOD"))).rejects.toThrow();
    await expect(read(...exhausted, exceptional(7), approve(8, "requester"))).rejects.toThrow();
    await expect(read(...exhausted, exceptional(7), event(8, "PLACE_HOLD", "records", "REKOD"), approve(9))).rejects.toThrow();
    // An ordinary decision cannot settle an exceptional request, and vice versa.
    await expect(read(...exhausted, exceptional(7), event(8, "APPROVE_REOPEN", "records", "REKOD", successorDraftId))).rejects.toThrow();
    await expect(read(ask(1), approve(2))).rejects.toThrow();
    // After a rejected exceptional request another exceptional request may follow.
    const again = await read(...exhausted, exceptional(7),
      event(8, "REJECT_EXCEPTIONAL_REOPEN", "signer", "PEGAWAI_PENANDATANGAN"), exceptional(9));
    expect(again).toMatchObject({ reopenStatus: "PENDING", exceptionalRequests: 2, exceptionalDecisions: 1 });
  });

  it("refuses a short exceptional justification", async () => {
    await expect(read(...exhausted, exceptional(7, "Terlalu ringkas"))).rejects.toThrow();
  });
});

describe("K22 exceptional reopening: requester, Records reviewer and Director (replay)", () => {
  const ask = (v: number) => event(v, "REQUEST_REOPEN", "requester", "PPSK");
  const rekodReject = (v: number) => event(v, "REJECT_REOPEN", "records", "REKOD");
  const exhausted = [ask(1), rekodReject(2), ask(3), rekodReject(4), ask(5), rekodReject(6)];
  const exceptional = {
    ...event(7, "REQUEST_EXCEPTIONAL_REOPEN", "requester", "PPSK"),
    metadata: { version: 7, action: "REQUEST_EXCEPTIONAL_REOPEN", reason: "Justifikasi bertulis untuk buka semula luar biasa latihan." },
  };
  const review = (actor: string, role: string, recommendation = "SUPPORT") => ({
    ...event(8, "REVIEW_EXCEPTIONAL_REOPEN", actor, role),
    metadata: { version: 8, action: "REVIEW_EXCEPTIONAL_REOPEN", recommendation, reason: "Semakan Rekod latihan." },
  });

  it("records the Records review and lets a third officer decide", async () => {
    const reviewed = await read(...exhausted, exceptional, review("records", "REKOD", "OPPOSE"));
    expect(reviewed).toMatchObject({ reopenStatus: "PENDING", reviewedBy: "records", exceptionalRecommendation: "OPPOSE" });
    const decided = await read(...exhausted, exceptional, review("records", "REKOD"),
      event(9, "APPROVE_EXCEPTIONAL_REOPEN", "director", "PENGARAH_BANGUNAN", successorDraftId));
    expect(decided).toMatchObject({ reopenStatus: "APPROVED", exceptionalDecisions: 1, successorDraftId });
    expect(decided.history.at(-1)).toMatchObject({ role: "PENGARAH_BANGUNAN" });
  });

  it("refuses a review by the requester, by a non-Records role, or twice", async () => {
    await expect(read(...exhausted, exceptional, review("requester", "REKOD"))).rejects.toThrow();
    await expect(read(...exhausted, exceptional, review("other", "PIC_KAWASAN"))).rejects.toThrow();
    await expect(read(...exhausted, exceptional, review("records", "REKOD"),
      { ...review("records2", "REKOD"), metadata: { ...review("records2", "REKOD").metadata, version: 9 } })).rejects.toThrow();
  });

  it("refuses a decision by the reviewer even in an approver role", async () => {
    await expect(read(...exhausted, exceptional, review("records", "REKOD"),
      event(9, "REJECT_EXCEPTIONAL_REOPEN", "records", "PENGARAH_BANGUNAN"))).rejects.toThrow();
  });

  it("still replays K13 decisions made without a review (signing officer or JK secretariat)", async () => {
    expect(await read(...exhausted, exceptional,
      event(8, "REJECT_EXCEPTIONAL_REOPEN", "council", "URUS_SETIA_JK"))).toMatchObject({ reopenStatus: "REJECTED" });
  });

  it("defaults the approver to the Director and refuses an unlisted role", async () => {
    const { exceptionalReopenRole } = await import("../apps/api/src/synthetic-record-overlay");
    expect(exceptionalReopenRole({})).toBe("PENGARAH_BANGUNAN");
    expect(exceptionalReopenRole({ STAYLINK_SYNTHETIC_REOPEN_EXCEPTION_ROLE: "PEGAWAI_PENANDATANGAN" })).toBe("PEGAWAI_PENANDATANGAN");
    expect(() => exceptionalReopenRole({ STAYLINK_SYNTHETIC_REOPEN_EXCEPTION_ROLE: "URUS_SETIA_JK" })).toThrow();
    expect(() => exceptionalReopenRole({ STAYLINK_SYNTHETIC_REOPEN_EXCEPTION_ROLE: "REKOD" })).toThrow();
  });
});
