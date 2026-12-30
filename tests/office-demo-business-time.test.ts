import { expect, it } from "vitest";
import { malaysiaTime } from "../apps/web/src/api";
import { malaysiaDate, startOfMalaysiaDay, technicalReferralDeadline } from "../packages/shared/src/synthetic-completion";

it("uses Malaysian midnight and local presentation for UTC-backed demo evidence", () => {
  const before = "2026-12-30T15:59:59.999Z";
  const midnight = "2026-12-30T16:00:00.000Z";
  expect(malaysiaDate(Date.parse(before))).toBe("2026-12-30");
  expect(malaysiaDate(Date.parse(midnight))).toBe("2026-12-31");
  expect(startOfMalaysiaDay(Date.parse(midnight))).toBe(Date.parse(midnight));
  expect(new Date(technicalReferralDeadline(Date.parse(midnight))).toISOString()).toBe("2027-01-07T15:59:59.999Z");
  expect(malaysiaTime("2026-12-30T02:15:00.000Z")).toMatch(/10:15/);
  expect(malaysiaTime(midnight)).toMatch(/31/);
});
