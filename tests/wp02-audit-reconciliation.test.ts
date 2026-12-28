import { describe, expect, it } from "vitest";
import {
  auditRowDigest,
  reconcileAuditStages,
  reconcileAuditInventory,
  type AuditReconciliationRow,
} from "../scripts/wp02/audit-reconciliation";

function fixtures(): AuditReconciliationRow[] {
  const uuid = (prefix: number) =>
    `00000000-0000-4000-8000-${prefix.toString().padStart(12, "0")}`;
  const baseline = Array.from({ length: 1149 }, (_, index) => ({
    ID: uuid(index + 1),
    ACTION: "SYNTHETIC_PORTAL_COMPLETE",
    OUTCOME: "SUCCESS",
  }));
  const k21 = Array.from({ length: 10 }, (_, index) => ({
    ID: uuid(index + 1150),
    ACTION: "SYNTHETIC_K21_DENIED",
    OUTCOME: "DENIED",
    METADATA: JSON.stringify({ classification: "SAME_ACTOR", k21Fixture: index }),
  }));
  const k22 = Array.from({ length: 11 }, (_, index) => ({
    ID: uuid(index + 1160),
    ACTION: "SYNTHETIC_K22_DENIED",
    OUTCOME: "DENIED",
    METADATA: JSON.stringify({ classification: "SAME_ACTOR", k22Fixture: index }),
  }));
  return [...baseline, ...k21, ...k22];
}

function metadataText(row: AuditReconciliationRow) {
  return typeof row.METADATA === "string" ? row.METADATA : JSON.stringify(row.METADATA);
}

function prismaFixtures(): AuditReconciliationRow[] {
  const base = fixtures();
  return base.map((row, index) => ({
    id: row.ID,
    actorId: index < 1149 ? `actor-baseline-${index}` : `actor-${index}`,
    activeRole: index < 1149 ? "PPSK" : index < 1159 ? "KEWANGAN" : "PENGARAH_BANGUNAN",
    action: row.ACTION,
    target: `target-${index}`,
    outcome: row.OUTCOME,
    metadata:
      typeof row.METADATA === "string"
        ? JSON.parse(row.METADATA)
        : row.METADATA ?? null,
    createdAt: new Date(`2026-12-28T08:${String(index % 60).padStart(2, "0")}:00.000Z`),
  }));
}

describe("WP-02 audit inventory reconciliation", () => {
  it("accepts realistic lowercase Prisma AuditLog records", () => {
    expect(reconcileAuditInventory(prismaFixtures())).toEqual({
      baseline: 1149,
      k21Denied: 10,
      k22Denied: 11,
      total: 1170,
    });
  });

  it("rejects missing lowercase Prisma IDs and normalizes canonical metadata", () => {
    const rows = prismaFixtures();
    rows[1149].id = null;
    expect(() => reconcileAuditInventory(rows)).toThrow(/missing, empty or invalid audit IDs/);

    const oracleDenial: AuditReconciliationRow = {
      ID: "00000000-0000-4000-8000-000000001149",
      ACTOR_ID: "actor-1",
      ACTIVE_ROLE: "KEWANGAN",
      ACTION: "SYNTHETIC_K21_DENIED",
      TARGET: "target-1",
      OUTCOME: "DENIED",
      METADATA: JSON.stringify({ classification: "SAME_ACTOR", nested: { z: 1, a: 2 } }),
      CREATED_AT: "2026-12-28T08:20:00.000Z",
    };
    const prismaDenial: AuditReconciliationRow = {
      id: "00000000-0000-4000-8000-000000001149",
      actorId: "actor-1",
      activeRole: "KEWANGAN",
      action: "SYNTHETIC_K21_DENIED",
      target: "target-1",
      outcome: "DENIED",
      metadata: { classification: "SAME_ACTOR", nested: { z: 1, a: 2 } },
      createdAt: new Date("2026-12-28T08:20:00.000Z"),
    };
    expect(auditRowDigest(oracleDenial)).toBe(auditRowDigest(prismaDenial));
  });

  it("accepts the canonical 1149 baseline plus 10 K21 and 11 K22 records", () => {
    expect(reconcileAuditInventory(fixtures())).toEqual({
      baseline: 1149,
      k21Denied: 10,
      k22Denied: 11,
      total: 1170,
    });
  });

  it("detects missing K21 records", () => {
    const rows = fixtures().filter((row) =>
      !(row.ACTION === "SYNTHETIC_K21_DENIED" && metadataText(row).includes('"k21Fixture":9')),
    );
    expect(() => reconcileAuditInventory(rows)).toThrow(/K21.*got 9/);
  });

  it("detects missing K22 records", () => {
    const rows = fixtures().filter((row) =>
      !(row.ACTION === "SYNTHETIC_K22_DENIED" && metadataText(row).includes('"k22Fixture":10')),
    );
    expect(() => reconcileAuditInventory(rows)).toThrow(/K22.*got 10/);
  });

  it("rejects missing, null, empty and malformed audit IDs", () => {
    for (const invalidId of [undefined, null, "", "k21-invalid"]) {
      const rows = fixtures();
      rows[1149].ID = invalidId;
      expect(() => reconcileAuditInventory(rows)).toThrow(/missing, empty or invalid audit IDs/);
    }
  });

  it("detects duplicate audit IDs", () => {
    const rows = fixtures();
    rows[1149].ID = rows[1148].ID;
    expect(() => reconcileAuditInventory(rows)).toThrow(/duplicate audit IDs/);
  });

  it("detects altered K21 and K22 outcomes", () => {
    const k21 = fixtures();
    k21.find(({ ACTION, METADATA }) =>
      ACTION === "SYNTHETIC_K21_DENIED" && typeof METADATA === "string" && METADATA.includes('"k21Fixture":0'),
    )!.OUTCOME = "SUCCESS";
    expect(() => reconcileAuditInventory(k21)).toThrow(/K21.*altered outcomes/);

    const k22 = fixtures();
    k22.find(({ ACTION, METADATA }) =>
      ACTION === "SYNTHETIC_K22_DENIED" && typeof METADATA === "string" && METADATA.includes('"k22Fixture":0'),
    )!.OUTCOME = "SUCCESS";
    expect(() => reconcileAuditInventory(k22)).toThrow(/K22.*altered outcomes/);
  });

  it("detects same-count record substitution or content alteration", () => {
    const packed = prismaFixtures();
    const substitute = prismaFixtures();
    substitute[1149].metadata = { classification: "ALTERED", k21Fixture: 0 };
    expect(() => reconcileAuditStages(packed, substitute, packed, packed))
      .toThrow(/api altered K21\/K22 denial record/);

    const swap = fixtures();
    const first = swap[1149];
    const second = swap[1150];
    swap[1149] = { ...first, ID: second.ID };
    expect(() => reconcileAuditInventory(swap)).toThrow(/duplicate audit IDs|missing, empty or invalid audit IDs/);
  });

  it("preserves exact canonical K21/K22 IDs and contents through every stage", () => {
    const rows = prismaFixtures();
    expect(reconcileAuditStages(rows, rows, rows, rows)).toEqual({
      packedDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
      recordCount: 21,
    });
  });

  it("detects unexpected extra denial records", () => {
    const rows = fixtures();
    rows.push({
      ID: "unexpected-denial",
      ACTION: "UNEXPECTED_DENIED",
      OUTCOME: "DENIED",
    });
    expect(() => reconcileAuditInventory(rows)).toThrow(/baseline audit records|expected 1170/);
  });
});
