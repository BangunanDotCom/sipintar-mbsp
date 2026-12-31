import { describe, expect, it } from "vitest";
import { documentChecklistRows, type DocumentStatusRecord } from "../packages/shared/src/document-checklist-status.js";
import { documentSubmissionReadiness } from "../apps/api/src/document-submission-readiness.js";

const first: DocumentStatusRecord = { category: "premises_plan", version: 1,
  fileName: "a.pdf", scanStatus: "CLEAN", verificationStatus: "VERIFIED", supersededAt: null };
const second = { ...first, version: 2, fileName: "b.pdf" };
const required = ["floor_layout", "ownership_or_tenancy", "premises_photos"].map(category => ({ ...first, category }));
const status = (docs: DocumentStatusRecord[]) => documentChecklistRows("INDIVIDUAL", docs, true)[0].state;

describe("multiple attachments per category", () => {
  it("requires every attachment to be verified before showing the category as verified", () => {
    expect(status([first, second])).toBe("VERIFIED");
    expect(status([{ ...first, verificationStatus: "UNVERIFIED" }, second])).toBe("PENDING_REVIEW");
    expect(documentSubmissionReadiness("INDIVIDUAL", [...required, first, second], true).ready).toBe(true);
  });
  it.each(["INFECTED", "FAILED", "UNKNOWN"])("never hides an older %s file behind a clean newer file", scanStatus => {
    const docs = [{ ...first, scanStatus }, second];
    expect(status(docs)).toBe("UNSAFE");
    expect(documentSubmissionReadiness("INDIVIDUAL", [...required, ...docs], true).ready).toBe(false);
  });
  it.each(["PENDING", "SCANNING"])("blocks submission for any %s file", scanStatus => {
    const docs = [{ ...first, scanStatus }, second];
    expect(status(docs)).toBe("PENDING_SCAN");
    expect(documentSubmissionReadiness("INDIVIDUAL", [...required, ...docs], true).pendingScanCategories).toContain("premises_plan");
  });
  it("blocks rejected and unknown review statuses, duplicate history and invalid versions", () => {
    expect(status([{ ...first, verificationStatus: "REJECTED" }, second])).toBe("REJECTED");
    expect(status([{ ...first, verificationStatus: "UNKNOWN" }, second])).toBe("UNSAFE");
    expect(status([first, { ...second, version: 1 }])).toBe("CONFLICT");
    expect(documentSubmissionReadiness("INDIVIDUAL", [...required, first, { ...second, version: 0 }], true).ready).toBe(false);
  });
  it("still blocks unsafe optional attachments and preserves legacy conflict detection", () => {
    expect(documentSubmissionReadiness("INDIVIDUAL", [...required, first,
      { ...second, category: "fire_safety", scanStatus: "FAILED" }], true).ready).toBe(false);
    expect(documentChecklistRows("INDIVIDUAL", [first, second])[0].state).toBe("CONFLICT");
  });
});
