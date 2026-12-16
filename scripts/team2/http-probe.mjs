// Only the synthetic seeded Oracle Free PIC session, through loopback TLS.
import { performance } from "node:perf_hooks";
import https from "node:https";
if (process.env.STAYLINK_TEST_ORACLE_HTTP !== "true")
  throw Error("Lab opt-in required");
const paths = [
  "/api/dashboard",
  "/api/synthetic-portal/reports/applications",
  "/api/synthetic-portal/reports/applications?format=csv",
  "/api/synthetic-portal/reports/archive",
];
const agent = new https.Agent({ keepAlive: true, maxSockets: 32 });
function get(path) {
  return new Promise((resolve) => {
    const req = https.get(
      {
        host: "127.0.0.1",
        port: 5443,
        path,
        agent,
        servername: "localhost",
        headers: {
          Host: "localhost:5443",
          cookie: "staylink=STL_LAB_SESSION_62",
        },
        timeout: 20000,
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
        res.on("error", () => resolve("response_error"));
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", (err) => resolve(err.code));
  });
}
for (const concurrency of [1, 4, 8, 16, 32, 1]) {
  let i = 0;
  const codes = paths.map(() => ({})),
    times = [];
  const start = performance.now();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (i < Math.max(12, concurrency)) {
        const k = i++ % paths.length,
          t = performance.now();
        const status = await get(paths[k]);
        codes[k][status] = (codes[k][status] ?? 0) + 1;
        if (status === 200) times.push(performance.now() - t);
      }
    }),
  );
  const elapsed = performance.now() - start;
  times.sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      concurrency,
      codes,
      ok: times.length,
      okPerSec: +((1000 * times.length) / elapsed).toFixed(1),
      ms: [0.5, 0.95, 0.99].map((p) => times[Math.ceil(times.length * p) - 1]),
    }),
  );
}
agent.destroy();
