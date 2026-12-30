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
