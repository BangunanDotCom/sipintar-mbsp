import { spawn } from "node:child_process";
import { open } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { test as base } from "@playwright/test";
import { oracleConfig } from "../../apps/api/src/oracle/config";

export { expect } from "@playwright/test";

export const test = base.extend<{
  isolatedApi: void;
  sourcePicId: string | undefined;
}>({
  sourcePicId: [undefined, { option: true }],
  isolatedApi: [
    async ({ baseURL, sourcePicId }, use, testInfo) => {
      if (process.env.STAYLINK_TEST_ISOLATED_API !== "true") {
        await use();
        return;
      }
      const origin = new URL(baseURL ?? "");
      const oracle = process.env.STAYLINK_ORACLE_LAB_HTTP === "true";
      const database = oracle ? undefined : new URL(process.env.TEST_DATABASE_URL ?? "");
      if (oracle) {
        const provider = oracleConfig(process.env, "runtime");
        if (process.env.NODE_ENV !== "test" || process.env.STAYLINK_DEMO_HOST === "true" ||
            process.env.STAYLINK_ORACLE_LAB_SYNTHETIC !== "true" || provider.service !== "FREEPDB1" ||
            process.env.ORACLE_LAB_API_PORT !== process.env.API_PORT) {
          throw Error("Oracle browser isolation requires the loopback synthetic runtime profile.");
        }
      }
      const port = Number(process.env.API_PORT ?? "3001");
      if (
        !["localhost", "127.0.0.1"].includes(origin.hostname) ||
        origin.origin !== process.env.APP_ORIGIN ||
        (database && (database.protocol !== "postgresql:" ||
          database.hostname !== "127.0.0.1" ||
          !/^\/staylink_[a-z0-9_]+_test$/.test(database.pathname) ||
          database.href !== process.env.DATABASE_URL)) ||
        !["test", "development"].includes(process.env.NODE_ENV ?? "") ||
        !Number.isInteger(port) ||
        port < 1024 ||
        port > 65535
      ) {
        throw Error(
          "Browser API isolation requires loopback services and a synthetic test database.",
        );
      }

      const probe = createServer();
      await new Promise<void>((resolve, reject) => {
        probe.once("error", reject);
        probe.listen(port, "127.0.0.1", () => probe.close(() => resolve()));
      }).catch((error: unknown) => {
        throw Error(
          "Stop the existing API listener before running browser API isolation.",
          {
            cause: error,
          },
        );
      });

      const log = await open(testInfo.outputPath("api.log"), "w", 0o600);
      const child = spawn(
        process.execPath,
        ["--import", "tsx", oracle ? "scripts/oracle/serve-lab.ts" : "apps/api/src/index.ts"],
        {
          stdio: ["ignore", log.fd, log.fd],
          env: sourcePicId
            ? { ...process.env, STAYLINK_SYNTHETIC_PIC_ID: sourcePicId }
            : process.env,
        },
      );
      const stopped = new AbortController();
      child.once("close", () => stopped.abort());
      child.once("error", () => stopped.abort());
      await log.close();

      try {
        const deadline = Date.now() + 20_000;
        while (!stopped.signal.aborted && Date.now() < deadline) {
          const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
            signal: AbortSignal.timeout(500),
          }).catch(() => null);
          if (
            response?.ok &&
            (await response.json()).service === "STAYLink MBSP"
          ) {
            await use();
            return;
          }
          await delay(200);
        }
        throw Error(
          "The isolated browser API did not start. See api.log for this test.",
        );
      } finally {
        if (!stopped.signal.aborted) {
          child.kill("SIGTERM");
          await delay(5_000, undefined, { signal: stopped.signal }).catch(
            () => undefined,
          );
          if (!stopped.signal.aborted) child.kill("SIGKILL");
        }
      }
    },
    { auto: true, timeout: 35_000 },
  ],
});
