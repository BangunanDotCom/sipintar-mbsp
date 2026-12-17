import { defineConfig } from "vite";
import webConfig from "../../apps/web/vite.config";

const origin = new URL(process.env.APP_ORIGIN ?? "");
const apiPort = Number(process.env.API_PORT ?? "3001");
if (
  process.env.STAYLINK_TEST_ISOLATED_API !== "true" ||
  origin.protocol !== "http:" ||
  !["127.0.0.1", "localhost"].includes(origin.hostname) ||
  !origin.port ||
  origin.origin !== process.env.APP_ORIGIN ||
  !Number.isInteger(apiPort) ||
  apiPort < 1024 ||
  apiPort > 65535
) {
  throw Error("The isolated browser web server requires HTTP loopback ports.");
}

export default defineConfig({
  ...webConfig,
  server: {
    host: "127.0.0.1",
    port: Number(origin.port),
    strictPort: true,
    proxy: { "/api": `http://127.0.0.1:${apiPort}` },
  },
});
