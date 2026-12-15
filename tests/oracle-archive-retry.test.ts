import { describe, expect, it, vi } from "vitest";
import type { OraclePool } from "../apps/api/src/oracle/pool";
import { createOracleSyntheticAnalytics } from "../apps/api/src/oracle/synthetic-analytics";
import type { ReviewOfficer } from "../apps/api/src/oracle-lab/synthetic-portal-review";

vi.mock("node:timers/promises", () => ({
  setTimeout: vi.fn().mockResolvedValue(undefined),
}));

const officer = { district: "SPU" } as ReviewOfficer;
const conflict = Object.assign(Error("Fixture serializable conflict"), {
  code: "ORA-08177",
});

function archive(transaction: ReturnType<typeof vi.fn>) {
  const pool = { owner: "STL_LAB_RETENTION", transaction } as unknown as OraclePool;
  return createOracleSyntheticAnalytics(pool).archive;
}

describe("Oracle serializable retention review", () => {
  it("retries the whole transaction and returns the first committed result", async () => {
    const transaction = vi.fn()
      .mockRejectedValueOnce(conflict)
      .mockRejectedValueOnce(conflict)
      .mockResolvedValueOnce([]);
    await expect(archive(transaction)(officer, 1, 7)).resolves.toEqual([]);
    expect(transaction).toHaveBeenCalledTimes(3);
  });

  it("bounds retries and reports a conflict if no attempt commits", async () => {
    const transaction = vi.fn().mockRejectedValue(conflict);
    await expect(archive(transaction)(officer, 1, 7)).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(transaction).toHaveBeenCalledTimes(5);
  });

  it("leaves read-only failures and uncertain connection failures to the caller", async () => {
    const readOnly = vi.fn().mockRejectedValue(conflict);
    await expect(archive(readOnly)(officer, 1, null)).rejects.toBe(conflict);
    expect(readOnly).toHaveBeenCalledTimes(1);

    const disconnected = Object.assign(Error("Fixture connection loss"), {
      code: "ORA-03113",
    });
    const transaction = vi.fn().mockRejectedValue(disconnected);
    await expect(archive(transaction)(officer, 1, 7)).rejects.toBe(disconnected);
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});
