import { expect, it } from "vitest";
import { recollectionReplay } from "../scripts/oracle/snapshot";

it("closes each recollection before a simultaneous reissue and preserves the canonical rows", () => {
  const columns = ["RECOLLECTION_ID", "EVENT", "CREATED_AT"];
  const rows = [
    ["open", "ISSUED", "2026-12-01"],
    ["old", "SETTLED", "2026-12-01"],
    ["old", "ISSUED", "2026-12-01"],
  ];
  const data = { name: "STL_SYNTH_RECOLLECTIONS", columns, rows };
  const original = structuredClone(rows);
  expect(recollectionReplay(data)).toEqual([
    original[2],
    original[1],
    original[0],
  ]);
  expect(rows).toEqual(original);
  expect(() =>
    recollectionReplay({ ...data, rows: rows.slice(0, 2) }),
  ).toThrow();
  expect(() =>
    recollectionReplay({ ...data, rows: [rows[0], rows[0]] }),
  ).toThrow();
});
