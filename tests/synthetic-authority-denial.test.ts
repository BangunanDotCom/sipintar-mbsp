import type { FastifyRequest } from "fastify";
import { describe, expect, it, vi } from "vitest";
import type { AuthSession } from "../apps/api/src/auth-repository";
import { denyAuthority, withAuthorityDenialAudit } from "../apps/api/src/synthetic-authority-denial";
import type { AuditWrite, SyntheticCoreTx } from "../apps/api/src/synthetic-store/types";

const { append, loadSession } = vi.hoisted(() => ({ append: vi.fn(), loadSession: vi.fn() }));
vi.mock("../apps/api/src/auth", () => ({ session: loadSession }));
vi.mock("../apps/api/src/synthetic-store/registry", () => ({
  syntheticAuth: vi.fn(),
  syntheticStore: () => ({
    provider: "postgres",
    transaction: async (operation: (tx: Partial<SyntheticCoreTx>) => Promise<void>) =>
      operation({ audit: { append, list: vi.fn() } }),
  }),
}));

const caseId = "4143258f-b99e-46b4-911b-3b08c3d41c96";
const actor = {
  userId: "private-actor",
  activeRole: "REKOD",
  mfaVerified: true,
  user: { kind: "OFFICER", roles: [] },
} as unknown as AuthSession;

function request() {
  const logError = vi.fn();
  return {
    req: {
      body: { action: "REVIEW_EXCEPTIONAL_REOPEN", reason: "private reason" },
      params: { id: caseId },
      headers: { "x-request-id": "untrusted-header" },
      log: { error: logError },
    } as unknown as FastifyRequest,
    logError,
  };
}
const rejected = () => denyAuthority(403, "Keputusan buka semula memerlukan pegawai bebas.", "SAME_ACTOR");

describe("K21/K22 denial audit boundaries", () => {
  it("records a request once and gives a separate attempt a distinct protected correlation", async () => {
    append.mockReset();
    const first = request();
    const attempt = (req: FastifyRequest) => withAuthorityDenialAudit(req, "K22", "SPU", async (observe) => {
      observe(actor);
      rejected();
    });
    await expect(attempt(first.req)).rejects.toMatchObject({ statusCode: 403 });
    await expect(attempt(first.req)).rejects.toMatchObject({ statusCode: 403 });
    await expect(attempt(request().req)).rejects.toMatchObject({ statusCode: 403 });
    const entries = append.mock.calls.map(([entry]) => entry as AuditWrite);
    expect(entries).toHaveLength(2);
    expect(new Set(entries.map(({ id }) => id)).size).toBe(2);
    for (const entry of entries) {
      expect(entry).toEqual({
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        actorId: "private-actor",
        activeRole: "REKOD",
        action: "SYNTHETIC_K22_DENIED",
        target: caseId,
        outcome: "DENIED",
        metadata: {
          action: "REVIEW_EXCEPTIONAL_REOPEN",
          status: 403, classification: "SAME_ACTOR", appointment: null, requestId: entry.id,
        },
      });
    }
  });

  it("preserves a concealed response and logs an audit failure without sensitive data", async () => {
    append.mockReset().mockRejectedValueOnce(Error("sensitive storage error"));
    const { req, logError } = request();
    const original = Object.assign(Error("Daftar rekod latihan tidak tersedia."), { statusCode: 404 });
    await expect(withAuthorityDenialAudit(req, "K22", "SPU", async (observe) => {
      observe(actor);
      throw original;
    })).rejects.toBe(original);
    expect(logError).toHaveBeenCalledExactlyOnceWith({
      code: "AUTHORITY_DENIAL_AUDIT_FAILED", requestId: append.mock.calls[0][0].id, family: "K22", provider: "postgres",
    }, "Audit penolakan kuasa latihan tidak dapat disimpan");
  });

  it("requires a validated session for pre-authentication validation failures", async () => {
    append.mockReset();
    loadSession.mockRejectedValueOnce(Object.assign(Error("CSRF rejected"), { statusCode: 403 }));
    const { req, logError } = request();
    const original = Object.assign(Error("Invalid input"), { statusCode: 400 });
    await expect(withAuthorityDenialAudit(req, "K22", "SPU", async () => { throw original; }))
      .rejects.toBe(original);
    expect(append).not.toHaveBeenCalled();
    expect(logError).not.toHaveBeenCalled();
  });
});
