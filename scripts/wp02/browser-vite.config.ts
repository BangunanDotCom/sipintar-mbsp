import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import webConfig from "../../apps/web/vite.config";

const origin = new URL(process.env.APP_ORIGIN ?? "");
const apiPort = Number(process.env.API_PORT ?? "3001");
const tls = process.env.STAYLINK_HTTPS_REHEARSAL === "true";
if (
  process.env.STAYLINK_TEST_ISOLATED_API !== "true" ||
  origin.protocol !== (tls ? "https:" : "http:") ||
  !["127.0.0.1", "localhost"].includes(origin.hostname) ||
  !origin.port ||
  origin.origin !== process.env.APP_ORIGIN ||
  !Number.isInteger(apiPort) ||
  apiPort < 1024 ||
  apiPort > 65535
) {
  throw Error("The isolated browser web server requires loopback ports.");
}

const loopback = {
  host: "127.0.0.1",
  port: Number(origin.port),
  strictPort: true,
  proxy: { "/api": `http://127.0.0.1:${apiPort}` },
};

export default defineConfig({
  ...webConfig,
  server: loopback,
  ...(tls && {
    preview: {
      ...loopback,
      https: {
        cert: readFileSync(process.env.STAYLINK_WP02_TLS_CERT!),
        key: readFileSync(process.env.STAYLINK_WP02_TLS_KEY!),
      },
    },
  }),
});
