import { describe, expect, it } from "vitest";
import {
  reconcileAuditInventory,
  type AuditReconciliationRow,
} from "../scripts/wp02/audit-reconciliation";

function fixtures(): AuditReconciliationRow[] {
  const baseline = Array.from({ length: 1149 }, (_, index) => ({
    ID: `baseline-${index}`,
    ACTION: "SYNTHETIC_PORTAL_COMPLETE",
    OUTCOME: "SUCCESS",
  }));
  const k21 = Array.from({ length: 10 }, (_, index) => ({
    ID: `k21-${index}`,
    ACTION: "SYNTHETIC_K21_DENIED",
    OUTCOME: "DENIED",
  }));
  const k22 = Array.from({ length: 11 }, (_, index) => ({
    ID: `k22-${index}`,
    ACTION: "SYNTHETIC_K22_DENIED",
    OUTCOME: "DENIED",
  }));
  return [...baseline, ...k21, ...k22];
}

describe("WP-02 audit inventory reconciliation", () => {
  it("accepts the canonical 1149 baseline plus 10 K21 and 11 K22 records", () => {
    expect(reconcileAuditInventory(fixtures())).toEqual({
      baseline: 1149,
      k21Denied: 10,
      k22Denied: 11,
      total: 1170,
    });
  });

  it("detects missing K21 records", () => {
    const rows = fixtures().filter(({ ID }) => ID !== "k21-9");
    expect(() => reconcileAuditInventory(rows)).toThrow(/K21.*got 9/);
  });

  it("detects missing K22 records", () => {
    const rows = fixtures().filter(({ ID }) => ID !== "k22-10");
    expect(() => reconcileAuditInventory(rows)).toThrow(/K22.*got 10/);
  });

  it("detects duplicate audit IDs", () => {
    const rows = fixtures();
    rows[1149].ID = rows[1148].ID;
    expect(() => reconcileAuditInventory(rows)).toThrow(/duplicate audit IDs/);
  });

  it("detects altered K21 and K22 outcomes", () => {
    const k21 = fixtures();
    k21.find(({ ID }) => ID === "k21-0")!.OUTCOME = "SUCCESS";
    expect(() => reconcileAuditInventory(k21)).toThrow(/K21.*altered outcomes/);

    const k22 = fixtures();
    k22.find(({ ID }) => ID === "k22-0")!.OUTCOME = "SUCCESS";
    expect(() => reconcileAuditInventory(k22)).toThrow(/K22.*altered outcomes/);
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
