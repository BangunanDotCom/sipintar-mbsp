import { defineConfig } from "@playwright/test";

const isolatedApi = process.env.STAYLINK_TEST_ISOLATED_API === "true";
const httpsRehearsal = process.env.STAYLINK_HTTPS_REHEARSAL === "true";
const isolatedTls =
  httpsRehearsal && Boolean(process.env.STAYLINK_WP02_TLS_CERT);
const baseURL =
  (isolatedApi && process.env.APP_ORIGIN) ||
  (httpsRehearsal
    ? process.env.APP_ORIGIN === "https://localhost:5444"
      ? "https://localhost:5444"
      : "https://localhost:5443"
    : "http://localhost:5173");

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 45000,
  webServer:
    isolatedApi && (!httpsRehearsal || isolatedTls)
      ? {
          command: isolatedTls
            ? "node node_modules/vite/bin/vite.js preview --config scripts/wp02/browser-vite.config.ts"
            : "node node_modules/vite/bin/vite.js --config scripts/wp02/browser-vite.config.ts",
          url: baseURL,
          ignoreHTTPSErrors: isolatedTls,
          reuseExistingServer: false,
        }
      : undefined,
  use: {
    baseURL,
    ignoreHTTPSErrors: httpsRehearsal,
    headless: true,
    launchOptions: {
      executablePath:
        process.env.CHROMIUM_PATH ??
        (process.env.CI ? undefined : "/usr/bin/chromium"),
      args: ["--no-sandbox"],
    },
    trace: process.env.STAYLINK_UAT_KIT_FILE ? "off" : "retain-on-failure",
  },
  reporter: [["list"], ["html", { open: "never" }]],
});
