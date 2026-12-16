import { expect, it, vi } from "vitest";
import { oracleSyntheticStore } from "../apps/api/src/synthetic-store/oracle";
import type { OraclePool } from "../apps/api/src/oracle/pool";

const options = { isolation: "RepeatableRead", reportActor: "fixture" } as const;
const conflict = Object.assign(Error("serialization conflict"), { code: "ORA-08177" });

function fixture(commit = async () => {}) {
  const execute = vi.fn();
  const transaction = vi.fn(async (work: (connection: unknown) => Promise<unknown>) => {
    const result = await work({ execute });
    await commit();
    return result;
  });
  const store = oracleSyntheticStore({ owner: "STL_LAB_REPORT", transaction } as unknown as OraclePool);
  return { store, transaction, execute };
}

it("starts the next actor snapshot after commit without blocking another officer", async () => {
  let resume!: () => void;
  const block = new Promise<void>((resolve) => { resume = resolve; });
  const { store, execute } = fixture(vi.fn(async () => {}).mockImplementationOnce(() => block));
  const first = store.transaction(async () => 1, options);
  const second = store.transaction(async () => 2, options);
  await expect(store.transaction(async () => 3, { ...options, reportActor: "other" })).resolves.toBe(3);
  expect(execute).toHaveBeenCalledTimes(2);
  resume();
  await expect(Promise.all([first, second])).resolves.toEqual([1, 2]);
  expect(execute).toHaveBeenCalledTimes(3);
  expect(execute).toHaveBeenCalledWith("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
});

it("bounds serialization retries, releases failed actors and never retries commit or ordinary writes", async () => {
  const { store, transaction } = fixture();
  const reject = async () => { throw conflict; };
  await expect(store.transaction(reject, options)).rejects.toMatchObject({ statusCode: 409 });
  expect(transaction).toHaveBeenCalledTimes(4);
  await expect(store.transaction(async () => true, options)).resolves.toBe(true);
  await expect(store.transaction(reject)).rejects.toBe(conflict);
  expect(transaction).toHaveBeenCalledTimes(6);
  const uncertain = fixture(reject);
  await expect(uncertain.store.transaction(async () => true, options)).rejects.toBe(conflict);
  expect(uncertain.transaction).toHaveBeenCalledTimes(1);
});
