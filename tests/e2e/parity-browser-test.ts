import { createHash } from "node:crypto";
import { test as base } from "@playwright/test";

export const test = base.extend({
  extraHTTPHeaders: async ({ extraHTTPHeaders }, use, testInfo) => {
    if (process.env.STAYLINK_TEST_PARITY_PROXY !== "true") {
      await use(extraHTTPHeaders);
      return;
    }

    // The production login limit (10 per 15 minutes per client) stays active.
    // A repeat or retry gets its own synthetic client address, so a retry is
    // not throttled by the logins of the attempt it replaces.
    const index = createHash("sha256")
      .update(`${testInfo.titlePath.join(" › ")}#${testInfo.repeatEachIndex}#${testInfo.retry}`)
      .digest()[0];
    await use({
      ...extraHTTPHeaders,
      "x-staylink-demo-client": `192.0.2.${32 + (index % 192)}`,
    });
  },
});
