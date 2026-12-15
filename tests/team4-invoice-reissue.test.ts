import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  activeMockInvoice,
  issueMockInvoice,
  maxMockReissues,
  reconcileMockCallback,
  voidMockInvoice,
  type MockLedger,
} from "../apps/api/src/synthetic-billing";
import type { SyntheticReviewState } from "../packages/shared/src/synthetic-review";

// K05 / F-04: expired invoices are voided with a reason and reissued; the
// history is append-only and a case can only be paid once.
const review: SyntheticReviewState = {
  caseId: "case",
  status: "REGISTERED",
  officialReference: "SYNTHETIC-case",
  version: 3,
  submissionId: "sub",
  initiatorId: "owner",
  scopeId: "SPU",
};
const unit = randomUUID();
const verified = { submissionId: "sub", unitIds: [unit] };
const secret = randomBytes(32);
const empty: MockLedger = { invoices: [], settlements: [] };

function issue(ledger: MockLedger, now: number, ttl = 1000) {
  const out = issueMockInvoice(
    true,
    ledger,
    review,
    verified,
    randomUUID(),
    now + ttl,
    now,
  );
  if (out.status !== "ISSUED") throw Error(out.status);
  return out;
}
function pay(ledger: MockLedger, invoiceId: string, now: number) {
  const invoice = ledger.invoices.find((row) => row.id === invoiceId)!;
  const payload = JSON.stringify({
    invoiceId,
    eventId: invoiceId,
    providerReference: `SYNTHETIC-${invoiceId}`,
    currency: "MYR",
    amountSen: invoice.amountSen,
    outcome: "SETTLED",
  });
  const signature = createHmac("sha256", secret).update(payload).digest("hex");
  return reconcileMockCallback(true, ledger, payload, signature, secret, now);
}

describe("K05 expired invoice void and reissue", () => {
  it("refuses to replay or reissue an expired invoice until it is voided", () => {
    const first = issue(empty, 100);
    const again = issueMockInvoice(
      true,
      first.ledger,
      review,
      verified,
      randomUUID(),
      5000,
      2000,
    );
    expect(again.status).toBe("EXPIRED_NOT_VOIDED");
    // Before expiry the same invoice is replayed, not duplicated.
    expect(
      issueMockInvoice(true, first.ledger, review, verified, randomUUID(), 900, 500)
        .status,
    ).toBe("REPLAY");
  });

  it("voids only an expired, unsettled invoice and requires a reason", () => {
    const first = issue(empty, 100);
    expect(voidMockInvoice(true, first.ledger, "Tamat tempoh", 500).status).toBe(
      "NOT_EXPIRED",
    );
    expect(voidMockInvoice(true, first.ledger, "x", 2000).status).toBe(
      "INVALID_REASON",
    );
    expect(voidMockInvoice(false, first.ledger, "Tamat tempoh", 2000).status).toBe(
      "DISABLED",
    );
    expect(voidMockInvoice(true, empty, "Tamat tempoh", 2000).status).toBe(
      "NO_ACTIVE_INVOICE",
    );
    const paid = pay(first.ledger, first.invoice.id, 500);
    if (paid.status !== "SETTLED") throw Error(paid.status);
    expect(voidMockInvoice(true, paid.ledger, "Tamat tempoh", 2000).status).toBe(
      "ALREADY_SETTLED",
    );
  });

  it("reissues after a void, keeps history and rejects payment of the voided invoice", () => {
    const first = issue(empty, 100);
    const voided = voidMockInvoice(true, first.ledger, "Tamat tempoh bayaran", 2000);
    if (voided.status !== "VOIDED") throw Error(voided.status);
    expect(activeMockInvoice(voided.ledger)).toBeUndefined();
    expect(voidMockInvoice(true, voided.ledger, "Sekali lagi", 2100).status).toBe(
      "NO_ACTIVE_INVOICE",
    );
    const second = issue(voided.ledger, 2000);
    expect(second.ledger.invoices.map((row) => row.id)).toEqual([
      first.invoice.id,
      second.invoice.id,
    ]);
    expect(second.invoice.amountSen).toBe(first.invoice.amountSen);
    expect(second.ledger.voids).toEqual(voided.ledger.voids);
    expect(activeMockInvoice(second.ledger)?.id).toBe(second.invoice.id);
    // A late callback against the cancelled invoice is refused.
    expect(pay(second.ledger, first.invoice.id, 2500).status).toBe("VOIDED");
    const paid = pay(second.ledger, second.invoice.id, 2500);
    expect(paid.status).toBe("SETTLED");
  });

  it("never records a second payment for the same case", () => {
    const first = issue(empty, 100);
    const paid = pay(first.ledger, first.invoice.id, 500);
    if (paid.status !== "SETTLED") throw Error(paid.status);
    expect(
      issueMockInvoice(true, paid.ledger, review, verified, randomUUID(), 9000, 2000)
        .status,
    ).toBe("ALREADY_SETTLED");
    // Even a forged ledger with a second open invoice cannot be paid twice.
    const forged: MockLedger = {
      ...paid.ledger,
      invoices: [
        ...paid.ledger.invoices,
        { ...first.invoice, id: randomUUID(), expiresAt: 9000 },
      ],
    };
    expect(pay(forged, forged.invoices[1].id, 2000).status).toBe(
      "DUPLICATE_PAYMENT",
    );
  });

  it("caps the number of reissues", () => {
    let ledger = empty;
    let now = 100;
    for (let i = 0; i <= maxMockReissues; i++) {
      ledger = issue(ledger, now).ledger;
      now += 2000;
      const voided = voidMockInvoice(true, ledger, "Tamat tempoh bayaran", now);
      if (voided.status !== "VOIDED") throw Error(voided.status);
      ledger = voided.ledger;
    }
    expect(
      issueMockInvoice(true, ledger, review, verified, randomUUID(), now + 10, now)
        .status,
    ).toBe("REISSUE_LIMIT");
  });

  it("refuses a reissue whose unit snapshot differs from the original", () => {
    const first = issue(empty, 100);
    const voided = voidMockInvoice(true, first.ledger, "Tamat tempoh bayaran", 2000);
    if (voided.status !== "VOIDED") throw Error(voided.status);
    expect(
      issueMockInvoice(
        true,
        voided.ledger,
        review,
        { submissionId: "sub", unitIds: [unit, randomUUID()] },
        randomUUID(),
        9000,
        2000,
      ).status,
    ).toBe("SNAPSHOT_CONFLICT");
  });
});
