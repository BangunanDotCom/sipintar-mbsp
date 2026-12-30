import { defineConfig } from "@playwright/test";
import { s3IntegrationTarget } from "./tests/e2e/s3-integration-storage";

const database = process.env.TEST_DATABASE_URL;
if (
  process.env.NODE_ENV !== "test" ||
  !database ||
  database !== process.env.DATABASE_URL
)
  throw new Error(
    "Matching disposable test database URLs are required before starting servers.",
  );
if (process.env.STAYLINK_DOCUMENT_STORE === "s3")
  s3IntegrationTarget(process.env);
const target = new URL(database);
if (
  !["postgres:", "postgresql:"].includes(target.protocol) ||
  !target.pathname.endsWith("_test") ||
  !["localhost", "127.0.0.1"].includes(target.hostname)
)
  throw new Error(
    "Document integration may only use a loopback PostgreSQL _test database.",
  );

export default defineConfig({
  testDir: "tests/e2e",
  testMatch: "application-documents.spec.ts",
  workers: 1,
  retries: 0,
  timeout: 240000,
  expect: { timeout: 15000 },
  use: {
    baseURL: "http://localhost:5173",
    headless: true,
    actionTimeout: 15000,
    navigationTimeout: 30000,
    // Use Playwright's installed Chromium. No user browser profile or real data.
    trace: "off",
    screenshot: "off",
  },
  webServer: [
    {
      command: "node --import tsx apps/api/src/index.ts",
      url: "http://127.0.0.1:3001/api/health",
      reuseExistingServer: false,
      timeout: 60000,
    },
    {
      command: "npx vite --config apps/web/vite.config.ts --host 127.0.0.1",
      url: "http://localhost:5173",
      reuseExistingServer: false,
      timeout: 60000,
    },
  ],
  reporter: [["list"], ["html", { open: "never" }]],
});
