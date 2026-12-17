import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { oracleConfig } from "../apps/api/src/oracle/config";
import {
  oracleBoolean,
  fromOracleBoolean,
  oracleDateOnly,
  oracleInstant,
  oracleOptionalText,
} from "../apps/api/src/oracle/codecs";

const env = {
  ORACLE_ENV: "isolated-synthetic",
  ORACLE_HOST: "127.0.0.1",
  ORACLE_SERVICE: "STLTEST_PDB",
  ORACLE_EXPECTED_DB_NAME: "STLTEST_PDB",
  ORACLE_PORT: "15219",
  ORACLE_SCHEMA: "STL_LAB_OWNER",
  ORACLE_USER: "STL_LAB_RUNTIME",
  ORACLE_PASSWORD: "fixture",
};

describe("Oracle isolated lab boundary", () => {
  it("admits explicit, separate loopback identities", () => {
    expect(oracleConfig(env, "runtime")).toMatchObject({
      owner: env.ORACLE_SCHEMA,
      port: 15219,
    });
    expect(
      oracleConfig({ ...env, ORACLE_USER: env.ORACLE_SCHEMA }, "install")
        .purpose,
    ).toBe("install");
  });
  it("bounds runtime backlog without allowing an unlimited queue", () => {
    expect(oracleConfig(env,"runtime").queueMax).toBe(12);
    expect(oracleConfig({...env,ORACLE_LAB_QUEUE_MAX:"29"},"runtime").queueMax).toBe(29);
    for (const limit of ["0","30","-1","NaN","1.5",""]) {
      expect(()=>oracleConfig({...env,ORACLE_LAB_QUEUE_MAX:limit},"runtime")).toThrow();
    }
  });
  it.each([
    { ORACLE_ENV: "production" },
    { ORACLE_HOST: "db.invalid" },
    { ORACLE_PORT: "15219/OTHER" },
    { ORACLE_SERVICE: "EXTERNAL_APP" },
    { ORACLE_SCHEMA: "SHARED_OWNER" },
    { ORACLE_USER: "STL_LAB_OWNER" },
    { ORACLE_USER: 'STL_LAB_R"_ABC' },
    { ORACLE_PASSWORD: "" },
  ])("refuses invalid or ambiguous inputs %o", (change) => {
    expect(() => oracleConfig({ ...env, ...change }, "runtime")).toThrow();
  });
});

it("preserves date-only, UTC, Boolean and optional text contracts", () => {
  expect(oracleOptionalText("")).toBeNull();
  expect(oracleOptionalText(" ")).toBe(" ");
  expect(fromOracleBoolean(oracleBoolean(false))).toBe(false);
  expect(() => fromOracleBoolean(2)).toThrow();
  expect(oracleInstant(new Date("2026-11-24T03:00:00.123Z"))).toBe(
    "2026-11-24T03:00:00.123 +00:00",
  );
  expect(oracleDateOnly("2024-02-29")).toBe("2024-02-29");
  expect(() => oracleDateOnly("2025-02-29")).toThrow();
});

it("inventories all Prisma tables and all user-defined DDL names as STL", async () => {
  const inventories = await Promise.all(
    [
      "001",
      "002",
      "003",
      "004",
      "005",
      "006",
      "007",
      "008",
      "009",
      "010",
      "011",
      "012",
      "013",
      "014",
      "015",
      "016",
    ].map(
      async (number) =>
        JSON.parse(
          await readFile(`database/oracle/${number}-inventory.json`, "utf8"),
        ) as { type: string; name: string }[],
    ),
  );
  const inventory = inventories.flat();
  const prisma = await readFile("prisma/schema.prisma", "utf8");
  const oracleTableNames: Record<string, string> = {
    company_representation_invitations: "STL_COMPANY_REP_INVITATIONS",
    synthetic_financial_entries: "STL_SYNTH_FINANCIAL_ENTRIES",
    synthetic_financial_adjustments: "STL_SYNTH_FIN_ADJUSTMENTS",
    synthetic_reopen_links: "STL_SYNTH_REOPEN_LINKS",
    synthetic_recollection_entries: "STL_SYNTH_RECOLLECTIONS",
    synthetic_case_transfers: "STL_SYNTH_CASE_TRANSFERS",
  };
  const tables = [...prisma.matchAll(/@@map\("([^"]+)"\)/g)].map(
    ([, name]) => oracleTableNames[name] ?? "STL_" + name.toUpperCase(),
  );
  const reopenMigration = await readFile(
    "prisma/migrations/202611300030_record_reopen_links/migration.sql",
    "utf8",
  );
  const reopenTable = /^CREATE TABLE (synthetic_reopen_links)\b/m.exec(
    reopenMigration,
  );
  expect(reopenTable).not.toBeNull();
  tables.push(oracleTableNames[reopenTable![1]]);
  const transferMigration = await readFile(
    "prisma/migrations/202611300010_case_transfers/migration.sql",
    "utf8",
  );
  const transferTable = /^CREATE TABLE (synthetic_case_transfers)\b/m.exec(
    transferMigration,
  );
  expect(transferTable).not.toBeNull();
  tables.push(oracleTableNames[transferTable![1]]);
  expect(
    inventory
      .filter(({ type }) => type === "TABLE")
      .map(({ name }) => name)
      .sort(),
  ).toEqual(tables.sort());
  expect(
    inventory.every(({ name }) => /^STL_[A-Z0-9_]{1,26}$/.test(name)),
  ).toBe(true);
  expect(
    new Set(inventory.map(({ type, name }) => type + ":" + name)).size,
  ).toBe(inventory.length);
  const ddl = await readFile("database/oracle/001-baseline.sql", "utf8");
  expect(ddl).not.toMatch(
    /\b(?:DROP|TRUNCATE|DELETE FROM|CREATE OR REPLACE|CREATE SEQUENCE)\b/i,
  );
});

it("allows the Oracle TLS rehearsal only for an explicit synthetic loopback origin", async () => {
  const { oracleLabHttpsEnabled } =
    await import("../apps/api/src/oracle/lab-https");
  const options = {
    NODE_ENV: "test",
    STAYLINK_ORACLE_LAB_HTTP: "true",
    STAYLINK_ORACLE_LAB_HTTPS: "true",
    APP_ORIGIN: "https://localhost:5443",
  };
  expect(oracleLabHttpsEnabled(options)).toBe(true);
  for (const change of [
    { NODE_ENV: "production" },
    { STAYLINK_ORACLE_LAB_HTTP: "false" },
    { STAYLINK_ORACLE_LAB_HTTPS: "false" },
    { STAYLINK_DEMO_HOST: "true" },
    { APP_ORIGIN: "https://external.invalid" },
    { APP_ORIGIN: "http://localhost:5173" },
    { APP_ORIGIN: "https://localhost:5443/path" },
  ])
    expect(oracleLabHttpsEnabled({ ...options, ...change })).toBe(false);
});
