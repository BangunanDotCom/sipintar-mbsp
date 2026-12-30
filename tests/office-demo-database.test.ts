import { vi, expect, it, beforeEach } from "vitest";
import { createOfficeDemoDatabase, verifyOfficeDatabase } from "../apps/api/src/office-demo-database.mjs";

const { connect, query, end, client } = vi.hoisted(() => {
  const connect = vi.fn();
  const query = vi.fn();
  const end = vi.fn();
  return { connect, query, end, client: vi.fn(function () { return { connect, query, end }; }) };
});
vi.mock("pg", () => ({ default: { Client: client } }));

const database = "staylink_issue62_personal_local0123456789_test";
const url = "postgresql://staylink_local_demo:fixture@127.0.0.1:5433/" + database;
const identity = {
  database, username: "staylink_local_demo", owner: "staylink_local_demo", address: "127.0.0.1",
  port: 5433, version: 160016, listeners: "127.0.0.1", system_id: "7600000000000000001",
  timezone: "UTC", timezone_source: "configuration file",
  can_create: true, superuser: false, can_create_role: false, replication: false, bypass_rls: false,
};
const office = {
  NODE_ENV: "development", APP_ORIGIN: "https://localhost:5444", API_PORT: "3001",
  DATABASE_URL: url, TEST_DATABASE_URL: url, STAYLINK_DEMO_HOST: "true",
  STAYLINK_SYNTHETIC_PORTAL: "true", STAYLINK_DEMO_PROFILE: "office-windows",
  STAYLINK_OFFICE_PG_SYSTEM_ID: identity.system_id,
  MFA_ENCRYPTION_KEY: "ab".repeat(32), IDENTITY_DATA_KEY: "cd".repeat(32),
  STAYLINK_DOCUMENT_STORE: "disabled", STAYLINK_LOCAL_DOCUMENT_STORE_ENABLED: "false",
  STAYLINK_CLAMAV_ENABLED: "false", STAYLINK_DOCUMENT_SCAN_BATCH_ENABLED: "false",
  SMTP_PRODUCTION_ENABLED: "false", SMTP_SECURE: "false", SMTP_HOST: "127.0.0.1", SMTP_PORT: "1025",
};
beforeEach(() => {
  vi.clearAllMocks();
  query.mockReset();
  query.mockResolvedValue({ rows: [identity] });
});

it("rejects 5432 before constructing a database client for either operation", async () => {
  const endpoint = url.replace(":5433/", ":5432/");
  const env = { ...office, DATABASE_URL: endpoint, TEST_DATABASE_URL: endpoint };
  await expect(verifyOfficeDatabase(env)).rejects.toThrow(/sebelum sambungan/);
  await expect(createOfficeDemoDatabase(env)).rejects.toThrow(/sebelum sambungan/);
  expect(client).not.toHaveBeenCalled();
  expect(connect).not.toHaveBeenCalled();
});

it.each([
  { database: "postgres" }, { system_id: "7600000000000000002" }, { version: 170000 },
  { owner: "postgres" }, { username: "postgres" }, { address: "172.16.0.2" }, { port: 5432 },
  { listeners: "*" }, { superuser: true }, { can_create_role: true }, { bypass_rls: true },
])("rejects connected identity %j", async (changes) => {
  query.mockResolvedValue({ rows: [{ ...identity, ...changes }] });
  await expect(verifyOfficeDatabase(office)).rejects.toThrow(/tidak sepadan/);
  expect(query).toHaveBeenCalledTimes(1);
  expect(end).toHaveBeenCalledOnce();
});

it("verifies the maintenance connection before CREATE and verifies the fresh synthetic database", async () => {
  query.mockReset()
    .mockResolvedValueOnce({ rows: [{ ...identity, database: "postgres", owner: "postgres" }] })
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [identity] })
    .mockResolvedValueOnce({ rows: [{ empty: true }] });
  await createOfficeDemoDatabase(office);
  expect(client.mock.calls.map((args) => (args as unknown as [{ connectionString: string }])[0].connectionString))
    .toEqual([url.replace(database, "postgres"), url]);
  expect(query).toHaveBeenNthCalledWith(2, `CREATE DATABASE "${database}" TEMPLATE template1`);
});

it("does not create a fixture on a different maintenance cluster", async () => {
  query.mockResolvedValue({ rows: [{ ...identity, database: "postgres", system_id: "7600000000000000002" }] });
  await expect(createOfficeDemoDatabase(office)).rejects.toThrow(/tidak sepadan/);
  expect(query).toHaveBeenCalledTimes(1);
});

it.each([undefined, "laboratory", "", "office", "office-windows"])(
  "rejects office markers with profile %s on 5432 before any connection",
  async (profile) => {
    const endpoint = url.replace(":5433/", ":5432/");
    const env = { ...office, STAYLINK_DEMO_PROFILE: profile, DATABASE_URL: endpoint, TEST_DATABASE_URL: endpoint };
    await expect(verifyOfficeDatabase(env)).rejects.toThrow();
    await expect(createOfficeDemoDatabase(env)).rejects.toThrow();
    expect(client).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  },
);

it("treats a blank office marker as contradictory and preserves unmarked lab settings", async () => {
  const endpoint = url.replace(":5433/", ":5432/");
  const { STAYLINK_DEMO_PROFILE: _profile, STAYLINK_OFFICE_PG_SYSTEM_ID: _systemId, ...settings } = office;
  const lab = { ...settings, DATABASE_URL: endpoint, TEST_DATABASE_URL: endpoint };
  await expect(verifyOfficeDatabase({ ...lab, STAYLINK_OFFICE_PG_SYSTEM_ID: "" })).rejects.toThrow(/office-windows/);
  await expect(verifyOfficeDatabase({ ...lab, staylink_office_pg_system_id: "" })).rejects.toThrow(/office-windows/);
  await expect(verifyOfficeDatabase(lab)).resolves.toBeUndefined();
  expect(client).not.toHaveBeenCalled();
});

it.each(["configuration file", "command line"])("accepts verified UTC from %s", async (source) => {
  query.mockResolvedValue({ rows: [{ ...identity, timezone_source: source }] });
  await expect(verifyOfficeDatabase(office)).resolves.toBeUndefined();
});

it.each([
  { timezone: "Asia/Kuala_Lumpur" },
  { timezone_source: "session" },
  { timezone_source: "user" },
  { timezone_source: "database" },
])("refuses to create a database when effective timezone overrides are %j", async (changes) => {
  query.mockResolvedValue({ rows: [{ ...identity, database: "postgres", ...changes }] });
  await expect(createOfficeDemoDatabase(office)).rejects.toThrow(/UTC/);
  expect(query).toHaveBeenCalledTimes(1);
  expect(end).toHaveBeenCalledOnce();
});
