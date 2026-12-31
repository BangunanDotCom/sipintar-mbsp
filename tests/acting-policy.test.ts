import { describe, expect, it } from "vitest";
import { appointmentWindow, mayManageActing } from "../apps/api/src/acting-policy";

describe("pemangkuan bertarikh", () => {
  it("meliputi hari akhir Malaysia dan tamat tepat pada tengah malam berikutnya", () => {
    const { startsAt, endsAt } = appointmentWindow("2026-12-30", "2027-01-02");
    expect(startsAt.toISOString()).toBe("2026-12-29T16:00:00.000Z");
    expect(endsAt.toISOString()).toBe("2027-01-02T16:00:00.000Z");
  });
  it("menolak tarikh palsu atau songsang", () => {
    expect(() => appointmentWindow("2026-02-30", "2026-03-01")).toThrow();
    expect(() => appointmentWindow("2027-01-02", "2027-01-01")).toThrow();
  });
  it("membezakan Pengarah hakiki daripada Pengarah pemangku", () => {
    const now = new Date("2027-01-01T00:00:00.000Z");
    const base = { roleId: "PENGARAH_OPERASI", status: "ACTIVE", startsAt: new Date("2026-12-30T00:00:00Z"), endsAt: null };
    expect(mayManageActing([{ ...base, reference: "PEMANGKUAN: cuti tahunan" }], now)).toBe(false);
    expect(mayManageActing([{ ...base, reference: "Surat pelantikan rasmi" }], now)).toBe(true);
    expect(mayManageActing([{ ...base, reference: "Surat pelantikan rasmi", endsAt: now }], now)).toBe(false);
  });
});
