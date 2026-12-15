// Team 4 remediation of the synthetic Completion engine (owner decisions
// K03, K04 and K07 of 15 December 2026; findings F-01, F-05, F-06, F-08, F-16).
import { describe, expect, it } from "vitest";
import {
  applyCompletion,
  completionState,
  expiredDecisionScopes,
  noTechnicalComment,
  replayCompletionCommand,
  sixMonthLimit,
  startOfMalaysiaDay,
  technicalReferralDeadline,
  technicalReferralOverdueBefore,
  type CompletionCommand,
  type CompletionRole,
  type CompletionState,
} from "../packages/shared/src/synthetic-completion";
import { completionEventRole, completionProvider } from "../packages/shared/src/synthetic-completion-contract";
import { overdueTechnicalDepartments, technicalConsolidation } from "../packages/shared/src/synthetic-technical-consolidation";

const day = 86_400_000;
const hour = 3_600_000;
// Monday 31 August 2026, 20:00 Malaysia time.
const now = Date.UTC(2026, 7, 31, 12);
const unitA = "9a9bf093-e801-4135-a615-cc6ee6f89f02";
const unitB = "4c1d1c5e-7b3a-4e71-9c1b-2f0e58c7d001";
const floorId = "a78c8455-e65f-4c0b-afff-21f25d270bf1";
const scopes = [{ unitId: unitA, floorId }, { unitId: unitB, floorId }];

function engine(bkt = false) {
  let state = completionState();
  const apply = (command: CompletionCommand, role: CompletionRole, time: number, actorId: string = role) =>
    (state = applyCompletion(state, command, {
      scopes, role, actorId, now: time, feeSen: 1000, firstPaid: true, invoiceId: crypto.randomUUID(),
    }).state);
  if (bkt) apply({ action: "RECEIVE_BKT", note: "BKT latihan diterima" }, "URUS_SETIA_JK", now);
  apply({ action: "REFER" }, "PIC_KAWASAN", now);
  return { apply, get: () => state };
}
const decision = (unitId: string, outcome: "SK" | "SKB" | "TANGGUH" | "TOLAK", extra = {}) => ({
  unitId, floorId, outcome, reason: "Keputusan latihan", ...extra,
});
const due = technicalReferralDeadline(now);

describe("K07 seven-calendar-day SLA ending 23:59 Malaysia time", () => {
  it("counts day 0 as the Malaysia referral date and ends at the last millisecond of day seven", () => {
    expect(new Date(due).toISOString()).toBe("2026-09-07T15:59:59.999Z"); // 23:59:59.999 MYT 7 Sep
    // A referral at 00:00 and at 23:59 Malaysia time on the same date share one deadline.
    const midnight = Date.UTC(2026, 7, 30, 16); // 00:00 MYT 31 Aug
    expect(technicalReferralDeadline(midnight)).toBe(due);
    expect(technicalReferralDeadline(midnight + day - 1)).toBe(due);
    // One millisecond earlier is the previous Malaysia date.
    expect(technicalReferralDeadline(midnight - 1)).toBe(due - day);
    expect(startOfMalaysiaDay(now)).toBe(midnight);
  });

  it("is not overdue at the deadline and is overdue one millisecond later, in the engine and in the report threshold", () => {
    const flow = engine();
    expect(overdueTechnicalDepartments(flow.get(), due)).toEqual([]);
    expect(overdueTechnicalDepartments(flow.get(), due + 1)).toEqual(["PERANCANG_BANDAR", "KEJURUTERAAN"]);
    // Report SQL treats a referral as overdue when referredAt < threshold(now).
    expect(now < technicalReferralOverdueBefore(due)).toBe(false);
    expect(now < technicalReferralOverdueBefore(due + 1)).toBe(true);
    expect(() => flow.apply({ action: "SUBMIT_PAPER", summary: "KP awal" }, "PIC_KAWASAN", due)).toThrow("belum sedia");
    flow.apply({ action: "SUBMIT_PAPER", summary: "KP selepas SLA" }, "PIC_KAWASAN", due + 1);
  });

  it("F-16 clears overdue once the Kertas Pertimbangan is submitted", () => {
    const flow = engine();
    flow.apply({ action: "SUBMIT_PAPER", summary: "KP selepas SLA" }, "PIC_KAWASAN", due + 1);
    expect(overdueTechnicalDepartments(flow.get(), due + 30 * day)).toEqual([]);
  });
});

describe("F-06 technical comments in the Kertas Pertimbangan", () => {
  it("records a comment returned for correction as RETURNED with its reason, not as no comment received", () => {
    const flow = engine(true);
    flow.apply({ action: "ACK_REFERRAL" }, "PERANCANG_BANDAR", now + hour);
    flow.apply({ action: "ACK_REFERRAL" }, "KEJURUTERAAN", now + hour);
    flow.apply({ action: "COMMENT", general: "Ulasan perancangan", details: [] }, "PERANCANG_BANDAR", now + 2 * hour);
    flow.apply({ action: "COMMENT", general: "Ulasan kejuruteraan awal", details: [] }, "KEJURUTERAAN", now + 2 * hour);
    flow.apply({ action: "RETURN_COMMENT", department: "KEJURUTERAAN", reason: "Lampiran struktur tiada" }, "PIC_KAWASAN", now + 3 * hour);
    expect(technicalConsolidation(flow.get(), due + 1)?.departments[1].returnReason).toBe("Lampiran struktur tiada");
    const paper = flow.apply({ action: "SUBMIT_PAPER", summary: "KP latihan" }, "PIC_KAWASAN", due + 1).papers[0];
    expect(paper.comments.map(({ status }) => status)).toEqual(["RECEIVED", "RETURNED"]);
    expect(paper.comments[1].text).toContain("dikembalikan untuk pembetulan");
    expect(paper.comments[1].text).toContain("Lampiran struktur tiada");
    expect(paper.comments[1].text).not.toBe(noTechnicalComment);
  });

  it("clears the returned flag when the department resubmits", () => {
    const flow = engine(true);
    flow.apply({ action: "ACK_REFERRAL" }, "KEJURUTERAAN", now + hour);
    flow.apply({ action: "COMMENT", general: "Ulasan awal", details: [] }, "KEJURUTERAAN", now + hour);
    flow.apply({ action: "RETURN_COMMENT", department: "KEJURUTERAAN", reason: "Perlu pindaan" }, "PIC_KAWASAN", now + hour);
    flow.apply({ action: "COMMENT", general: "Ulasan dipinda", details: [] }, "KEJURUTERAAN", now + 2 * hour);
    const paper = flow.apply({ action: "SUBMIT_PAPER", summary: "KP" }, "PIC_KAWASAN", due + 1).papers[0];
    expect(paper.comments.map(({ status }) => status)).toEqual(["NOT_RECEIVED", "RECEIVED"]);
    expect(paper.comments[0].text).toBe(noTechnicalComment);
  });
});

function decided() {
  const flow = engine();
  const meeting = due + 1;
  flow.apply({ action: "SUBMIT_PAPER", summary: "KP latihan" }, "PIC_KAWASAN", meeting);
  flow.apply({ action: "DECIDE", decisions: [
    decision(unitA, "TOLAK"),
    decision(unitB, "SKB", { conditionUntil: sixMonthLimit(meeting) }),
  ] }, "URUS_SETIA_JK", meeting);
  return { flow, meeting };
}

describe("K04 return and correction of an unsigned decision (F-01)", () => {
  it("lets the signatory return the decision and blocks signing until JK corrects it", () => {
    const { flow, meeting } = decided();
    flow.apply({ action: "RETURN_DECISION", reason: "Unit A sepatutnya SK" }, "PEGAWAI_PENANDATANGAN", meeting + hour);
    expect(() => flow.apply({ action: "SIGN" }, "PEGAWAI_PENANDATANGAN", meeting + hour)).toThrow("dikembalikan");
    expect(() => flow.apply({ action: "RETURN_DECISION", reason: "Kali kedua" }, "PEGAWAI_PENANDATANGAN", meeting + hour)).toThrow();
    // A substantive correction (outcome change) needs committee re-endorsement.
    const amended = flow.apply({ action: "AMEND_DECISION", reason: "Pembetulan keputusan unit A", decisions: [
      decision(unitA, "SK"),
      decision(unitB, "SKB", { conditionUntil: sixMonthLimit(meeting) }),
    ] }, "URUS_SETIA_JK", meeting + 2 * hour);
    expect(amended.decisionReturn).toBeNull();
    expect(amended.decisionAmendments).toEqual([
      expect.objectContaining({ substantive: true, returnReason: "Unit A sepatutnya SK" }),
    ]);
    expect(() => flow.apply({ action: "SIGN" }, "PEGAWAI_PENANDATANGAN", meeting + 2 * hour)).toThrow("pengesahan semula");
    flow.apply({ action: "ENDORSE_DECISION", minute: "Minit JK latihan bil. 2/2026" }, "URUS_SETIA_JK", meeting + 3 * hour);
    expect(() => flow.apply({ action: "ENDORSE_DECISION", minute: "Ulang" }, "URUS_SETIA_JK", meeting + 3 * hour)).toThrow();
    const signed = flow.apply({ action: "SIGN" }, "PEGAWAI_PENANDATANGAN", meeting + 4 * hour);
    expect(signed.letters[0].decisions.find((item) => item.unitId === unitA)?.outcome).toBe("SK");
  });

  it("treats a wording-only correction as non-substantive and keeps the endorsement state", () => {
    const { flow, meeting } = decided();
    const amended = flow.apply({ action: "AMEND_DECISION", reason: "Ejaan sebab", decisions: [
      { ...decision(unitA, "TOLAK"), reason: "Sebab dibetulkan" },
      decision(unitB, "SKB", { conditionUntil: sixMonthLimit(meeting) }),
    ] }, "URUS_SETIA_JK", meeting + hour);
    expect(amended.endorsement).toBeNull();
    expect(amended.decisionAmendments[0].substantive).toBe(false);
    flow.apply({ action: "SIGN" }, "PEGAWAI_PENANDATANGAN", meeting + hour);
  });

  it("rejects an amendment that changes nothing, covers other scopes, or follows signature", () => {
    const { flow, meeting } = decided();
    const same = [decision(unitA, "TOLAK"), decision(unitB, "SKB", { conditionUntil: sixMonthLimit(meeting) })];
    expect(() => flow.apply({ action: "AMEND_DECISION", reason: "Tiada", decisions: same }, "URUS_SETIA_JK", meeting)).toThrow("tidak mengubah");
    expect(() => flow.apply({ action: "AMEND_DECISION", reason: "Separa", decisions: [same[0]] }, "URUS_SETIA_JK", meeting)).toThrow("tepat semua skop");
    flow.apply({ action: "SIGN" }, "PEGAWAI_PENANDATANGAN", meeting);
    expect(() => flow.apply({ action: "AMEND_DECISION", reason: "Lewat", decisions: [{ ...same[0], outcome: "SK" }, same[1]] }, "URUS_SETIA_JK", meeting)).toThrow("belum bertandatangan");
    expect(() => flow.apply({ action: "RETURN_DECISION", reason: "Lewat" }, "PEGAWAI_PENANDATANGAN", meeting)).toThrow();
  });

  it("keeps the SKB clock at the original approval when a correction is made later", () => {
    const { flow, meeting } = decided();
    const later = meeting + 40 * day;
    expect(() => flow.apply({ action: "AMEND_DECISION", reason: "Lanjut", decisions: [
      decision(unitA, "TOLAK"),
      decision(unitB, "SKB", { conditionUntil: sixMonthLimit(later) }),
    ] }, "URUS_SETIA_JK", later)).toThrow("enam bulan dari kelulusan asal");
  });
});

describe("K03 SKB and Tangguh lifecycle (F-05)", () => {
  it("requires the committee to set the Tangguh period", () => {
    const flow = engine();
    flow.apply({ action: "SUBMIT_PAPER", summary: "KP" }, "PIC_KAWASAN", due + 1);
    expect(() => flow.apply({ action: "DECIDE", decisions: [decision(unitA, "TANGGUH"), decision(unitB, "SK")] }, "URUS_SETIA_JK", due + 1))
      .toThrow("Tempoh Tangguh");
  });

  it("refers an expired SKB or Tangguh to an officer, never closes automatically, and allows a fresh committee decision", () => {
    const flow = engine();
    const meeting = due + 1;
    flow.apply({ action: "SUBMIT_PAPER", summary: "KP" }, "PIC_KAWASAN", meeting);
    flow.apply({ action: "DECIDE", decisions: [
      decision(unitA, "TANGGUH", { followUpBy: "2026-09-30" }),
      decision(unitB, "SKB", { conditionUntil: "2026-10-31" }),
    ] }, "URUS_SETIA_JK", meeting);
    flow.apply({ action: "SIGN" }, "PEGAWAI_PENANDATANGAN", meeting);
    const onLastDay = Date.UTC(2026, 8, 30, 15, 59); // 23:59 MYT 30 Sep
    expect(expiredDecisionScopes(flow.get(), onLastDay)).toEqual([]);
    expect(() => flow.apply({ action: "REFER_EXPIRED", note: "Belum tamat" }, "PIC_KAWASAN", onLastDay)).toThrow("tamat tempoh");
    const afterTangguh = Date.UTC(2026, 8, 30, 16); // 00:00 MYT 1 Oct
    expect(expiredDecisionScopes(flow.get(), afterTangguh)).toEqual([{ unitId: unitA, floorId }]);
    const afterBoth = Date.UTC(2026, 10, 1, 1);
    expect(expiredDecisionScopes(flow.get(), afterBoth)).toHaveLength(2);
    expect(flow.get().closed).toBe(false);
    expect(() => flow.apply({ action: "CLOSE" }, "REKOD", afterBoth)).toThrow("tertunggak");
    const referred = flow.apply({ action: "REFER_EXPIRED", note: "Tamat tempoh dirujuk" }, "PIC_KAWASAN", afterBoth, "pic-1");
    expect(referred.response).toMatchObject({ origin: "EXPIRY", checkedBy: "pic-1", allowed: false });
    expect(referred.response?.lateScopes).toHaveLength(2);
    expect(() => flow.apply({ action: "REFER_EXPIRED", note: "Ulang" }, "PIC_KAWASAN", afterBoth)).toThrow();
    expect(() => flow.apply({ action: "RESPOND", note: "Pemohon" }, "PEMOHON", afterBoth)).toThrow();
    // A separate supervisor allows reconsideration; the committee then decides afresh.
    expect(() => flow.apply({ action: "ALLOW_RECONSIDERATION" }, "PPSK", afterBoth, "pic-1")).toThrow("berasingan");
    flow.apply({ action: "ALLOW_RECONSIDERATION" }, "PPSK", afterBoth, "ppsk-1");
    flow.apply({ action: "SUBMIT_PAPER", summary: "KP tamat tempoh" }, "PIC_KAWASAN", afterBoth);
    flow.apply({ action: "DECIDE", decisions: [decision(unitA, "TOLAK"), decision(unitB, "TOLAK")] }, "URUS_SETIA_JK", afterBoth);
    flow.apply({ action: "SIGN" }, "PEGAWAI_PENANDATANGAN", afterBoth);
    expect(flow.apply({ action: "CLOSE" }, "REKOD", afterBoth).closed).toBe(true);
  });

  it("F-08 blocks a re-referral after a follow-up paper has been submitted", () => {
    const flow = engine();
    const meeting = due + 1;
    flow.apply({ action: "SUBMIT_PAPER", summary: "KP" }, "PIC_KAWASAN", meeting);
    flow.apply({ action: "DECIDE", decisions: [
      decision(unitA, "TANGGUH", { followUpBy: "2026-09-30" }), decision(unitB, "SK"),
    ] }, "URUS_SETIA_JK", meeting);
    flow.apply({ action: "SIGN" }, "PEGAWAI_PENANDATANGAN", meeting);
    flow.apply({ action: "RESPOND", note: "Maklumat tambahan" }, "PEMOHON", meeting + day);
    flow.apply({ action: "CHECK_RESPONSE" }, "PIC_KAWASAN", meeting + day, "pic-1");
    flow.apply({ action: "ALLOW_RECONSIDERATION" }, "PPSK", meeting + day, "ppsk-1");
    flow.apply({ action: "SUBMIT_PAPER", summary: "KP susulan" }, "PIC_KAWASAN", meeting + day);
    expect(() => flow.apply({ action: "REREFER", departments: ["KEJURUTERAAN"] }, "PIC_KAWASAN", meeting + day))
      .toThrow("Rujukan semula");
  });
});

describe("journal compatibility", () => {
  const replay = (commands: [CompletionCommand, CompletionRole, number][]) => {
    let state: CompletionState = completionState();
    for (const [command, role, time] of commands)
      state = replayCompletionCommand(state, command, { scopes, role, actorId: role, now: time, feeSen: null, firstPaid: true }).state;
    return state;
  };
  it("replays journals recorded under the 168-hour clock and before Tangguh periods were mandatory", () => {
    const legacyPaperAt = now + 7 * day; // within the new day-seven window
    expect(legacyPaperAt).toBeLessThan(due);
    const state = replay([
      [{ action: "REFER" }, "PIC_KAWASAN", now],
      [{ action: "SUBMIT_PAPER", summary: "KP lama" }, "PIC_KAWASAN", legacyPaperAt],
      [{ action: "DECIDE", decisions: [decision(unitA, "TANGGUH"), decision(unitB, "SK")] }, "URUS_SETIA_JK", legacyPaperAt],
      [{ action: "SIGN" }, "PEGAWAI_PENANDATANGAN", legacyPaperAt],
    ]);
    expect(state.letters).toHaveLength(1);
    expect(state.referral?.deadline).toBe(due);
  });
});

describe("K03 full lifecycle to closure with K06 roles", () => {
  it("SKB expiry: referral, fresh authorised decision, stage-2 billing by Finance, closure by Records", () => {
    const flow = engine();
    const meeting = due + 1;
    flow.apply({ action: "SUBMIT_PAPER", summary: "KP" }, "PIC_KAWASAN", meeting);
    flow.apply({ action: "DECIDE", decisions: [decision(unitA, "SK"), decision(unitB, "SKB", { conditionUntil: "2026-10-31" })] }, "URUS_SETIA_JK", meeting);
    flow.apply({ action: "SIGN" }, "PEGAWAI_PENANDATANGAN", meeting);
    const expired = Date.UTC(2026, 10, 2, 1);
    expect(expiredDecisionScopes(flow.get(), expired)).toEqual([{ unitId: unitB, floorId }]);
    expect(() => flow.apply({ action: "ISSUE_SECOND" }, "PPSK", expired)).toThrow();
    flow.apply({ action: "REFER_EXPIRED", note: "SKB tamat tempoh" }, "PIC_KAWASAN", expired, "pic-1");
    flow.apply({ action: "ALLOW_RECONSIDERATION" }, "PPSK", expired, "ppsk-1");
    flow.apply({ action: "SUBMIT_PAPER", summary: "Syarat dipenuhi" }, "PIC_KAWASAN", expired);
    // The fresh decision covers only the referred scope and cannot extend SKB beyond six months.
    expect(() => flow.apply({ action: "DECIDE", decisions: [decision(unitB, "SKB", { conditionUntil: "2027-06-30" })] }, "URUS_SETIA_JK", expired)).toThrow();
    flow.apply({ action: "DECIDE", decisions: [decision(unitB, "SK")] }, "URUS_SETIA_JK", expired);
    expect(() => flow.apply({ action: "CLOSE" }, "REKOD", expired)).toThrow();
    flow.apply({ action: "SIGN" }, "PEGAWAI_PENANDATANGAN", expired);
    expect(flow.get().letters).toHaveLength(2);
    expect(expiredDecisionScopes(flow.get(), expired)).toEqual([]);
    // K06: PPSK issues, Finance collects, Records closes.
    expect(() => flow.apply({ action: "SETTLE_SECOND" }, "KEWANGAN", expired)).toThrow();
    flow.apply({ action: "ISSUE_SECOND" }, "PPSK", expired);
    expect(() => flow.apply({ action: "SETTLE_SECOND" }, "PPSK", expired)).toThrow("Peranan");
    expect(() => flow.apply({ action: "CLOSE" }, "REKOD", expired)).toThrow();
    flow.apply({ action: "SETTLE_SECOND" }, "KEWANGAN", expired);
    expect(() => flow.apply({ action: "CLOSE" }, "PPSK", expired)).toThrow("Peranan");
    expect(flow.apply({ action: "CLOSE" }, "REKOD", expired).closed).toBe(true);
    expect(() => flow.apply({ action: "REFER_EXPIRED", note: "Selepas tutup" }, "PIC_KAWASAN", expired)).toThrow();
  });

  it("Tangguh: the applicant responds within the committee period and the committee decides SK", () => {
    const flow = engine();
    const meeting = due + 1;
    flow.apply({ action: "SUBMIT_PAPER", summary: "KP" }, "PIC_KAWASAN", meeting);
    flow.apply({ action: "DECIDE", decisions: [decision(unitA, "TANGGUH", { followUpBy: "2026-10-15" }), decision(unitB, "TOLAK")] }, "URUS_SETIA_JK", meeting);
    flow.apply({ action: "SIGN" }, "PEGAWAI_PENANDATANGAN", meeting);
    const within = Date.UTC(2026, 9, 1, 2);
    expect(expiredDecisionScopes(flow.get(), within)).toEqual([]);
    flow.apply({ action: "RESPOND", note: "Maklumat Tangguh dikemukakan" }, "PEMOHON", within);
    expect(flow.get().response?.origin).toBe("APPLICANT");
    flow.apply({ action: "CHECK_RESPONSE" }, "PIC_KAWASAN", within, "pic-1");
    flow.apply({ action: "ALLOW_RECONSIDERATION" }, "PPSK", within, "ppsk-1");
    flow.apply({ action: "SUBMIT_PAPER", summary: "KP susulan Tangguh" }, "PIC_KAWASAN", within);
    flow.apply({ action: "DECIDE", decisions: [decision(unitA, "SK")] }, "URUS_SETIA_JK", within);
    flow.apply({ action: "SIGN" }, "PEGAWAI_PENANDATANGAN", within);
    flow.apply({ action: "ISSUE_SECOND" }, "PPSK", within);
    flow.apply({ action: "SETTLE_SECOND" }, "KEWANGAN", within);
    expect(flow.apply({ action: "CLOSE" }, "REKOD", within).closed).toBe(true);
  });
});

describe("pre-K06 journal compatibility", () => {
  it("replays stage-2 settlement and closure recorded under PPSK, and the provider callback", () => {
    expect(completionEventRole("6a3d7c55-6f0d-4f37-8a51-5ad1b2d7e001", "PPSK", "CLOSE")).toBe("PPSK");
    expect(completionEventRole("6a3d7c55-6f0d-4f37-8a51-5ad1b2d7e001", "PPSK", "SETTLE_SECOND")).toBe("PPSK");
    expect(completionEventRole(completionProvider, null, "SETTLE_SECOND")).toBe("PPSK");
    expect(completionEventRole("6a3d7c55-6f0d-4f37-8a51-5ad1b2d7e001", "PPSK", "ISSUE_SECOND")).toBe("PPSK");
    expect(completionEventRole("6a3d7c55-6f0d-4f37-8a51-5ad1b2d7e001", "KEWANGAN", "CLOSE")).toBeNull();
    let state: CompletionState = completionState();
    const step = (command: CompletionCommand, role: CompletionRole, actorId: string = role) =>
      (state = replayCompletionCommand(state, command, { scopes, role, actorId, now: due + 1, feeSen: 1000, firstPaid: true, invoiceId: crypto.randomUUID() }).state);
    step({ action: "REFER" }, "PIC_KAWASAN");
    step({ action: "SUBMIT_PAPER", summary: "KP lama" }, "PIC_KAWASAN");
    step({ action: "DECIDE", decisions: [decision(unitA, "SK"), decision(unitB, "SK")] }, "URUS_SETIA_JK");
    step({ action: "SIGN" }, "PEGAWAI_PENANDATANGAN");
    step({ action: "ISSUE_SECOND" }, "PPSK");
    step({ action: "SETTLE_SECOND" }, "PPSK");
    expect(step({ action: "CLOSE" }, "PPSK").closed).toBe(true);
    // The same PPSK close is refused as a live command.
    let live: CompletionState = completionState();
    const run = (command: CompletionCommand, role: CompletionRole, time = due + 1) =>
      (live = applyCompletion(live, command, { scopes, role, actorId: role, now: time, feeSen: 1000, firstPaid: true, invoiceId: crypto.randomUUID() }).state);
    run({ action: "REFER" }, "PIC_KAWASAN", now);
    run({ action: "SUBMIT_PAPER", summary: "KP" }, "PIC_KAWASAN");
    run({ action: "DECIDE", decisions: [decision(unitA, "TOLAK"), decision(unitB, "TOLAK")] }, "URUS_SETIA_JK");
    run({ action: "SIGN" }, "PEGAWAI_PENANDATANGAN");
    expect(() => run({ action: "CLOSE" }, "PPSK")).toThrow("Peranan");
  });
});

