// NGINX STAND-IN (local evidence only). Mirrors deploy/demo/linux/staylink-demo.nginx.conf:
// TLS on 127.0.0.1:PORT, static web root with SPA fallback, /api proxied to 127.0.0.1:3001
// with Host, X-Forwarded-Proto and X-Staylink-Demo-Client, and the same security headers.
import https from "node:https"; import http from "node:http";
import { readFileSync, statSync, createReadStream } from "node:fs"; import { join, extname, normalize } from "node:path";
const [,, port, root, key, cert] = process.argv;
const csp = "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; worker-src 'self' blob:";
const types = {".html":"text/html",".js":"application/javascript",".css":"text/css",".svg":"image/svg+xml",".png":"image/png",".json":"application/json",".woff2":"font/woff2",".ico":"image/x-icon",".webmanifest":"application/manifest+json"};
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
https.createServer({ key: readFileSync(key), cert: readFileSync(cert), minVersion: "TLSv1.2" }, (req, res) => {
  const url = new URL(req.url, "https://localhost");
  res.setHeader("X-Content-Type-Options","nosniff"); res.setHeader("Referrer-Policy","no-referrer");
  res.setHeader("X-Robots-Tag","noindex, nofollow");
  if (/^\/api(?:\/|$)/.test(url.pathname)) {
    if (req.headers["content-length"] && Number(req.headers["content-length"]) > 29*1024*1024) { res.writeHead(413).end(); return; }
    const headers = { ...req.headers, host: "localhost", "x-forwarded-proto": "https", "x-staylink-demo-client": req.socket.remoteAddress };
    const up = http.request({ host: "127.0.0.1", port: 3001, method: req.method, path: req.url, headers }, (r) => {
      const h = { ...r.headers }; delete h["x-content-type-options"]; delete h["referrer-policy"];
      res.writeHead(r.statusCode, h); r.pipe(res);
    });
    up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(up); return;
  }
  res.setHeader("Content-Security-Policy", csp);
  const p = normalize(join(root, decodeURIComponent(url.pathname)));
  if (!p.startsWith(root)) { res.writeHead(404).end(); return; }
  let file = isFile(p) ? p : isFile(join(p, "index.html")) ? join(p, "index.html") : null;
  if (!file && url.pathname.startsWith("/assets/")) { res.writeHead(404).end(); return; }
  file ??= join(root, "index.html");
  res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(res);
}).listen(Number(port), "127.0.0.1");
