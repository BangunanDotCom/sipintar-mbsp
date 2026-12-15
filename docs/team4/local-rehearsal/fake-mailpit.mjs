// MAILPIT STAND-IN (not Mailpit). // Minimal local stand-in for Mailpit (SMTP :1025, HTTP API :8025) for synthetic tests only.
import net from "node:net";
import http from "node:http";
import { randomUUID } from "node:crypto";

const messages = [];

function decode(body, encoding) {
  const enc = (encoding || "").toLowerCase();
  if (enc === "base64") return Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
  if (enc === "quoted-printable")
    return Buffer.from(
      body.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))),
      "latin1",
    ).toString("utf8");
  return body;
}

function parseHeaders(raw) {
  const headers = {};
  raw.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/).forEach((line) => {
    const i = line.indexOf(":");
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  });
  return headers;
}

function split(raw) {
  const i = raw.search(/\r?\n\r?\n/);
  if (i < 0) return { headers: parseHeaders(raw), body: "" };
  const sep = raw.slice(i).match(/^\r?\n\r?\n/)[0];
  return { headers: parseHeaders(raw.slice(0, i)), body: raw.slice(i + sep.length) };
}

function textOf(part) {
  const type = part.headers["content-type"] || "text/plain";
  const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
  if (/^multipart\//i.test(type) && boundary) {
    const parts = part.body.split(`--${boundary}`).slice(1).filter((p) => !p.startsWith("--"));
    for (const p of parts) {
      const t = textOf(split(p.replace(/^\r?\n/, "")));
      if (t !== null) return t;
    }
    return null;
  }
  if (/^text\/plain/i.test(type)) return decode(part.body, part.headers["content-transfer-encoding"]);
  return null;
}

function addresses(value = "") {
  return value.split(",").map((v) => v.trim()).filter(Boolean).map((v) => {
    const m = /<([^>]+)>/.exec(v);
    return { Name: m ? v.slice(0, m.index).trim().replace(/^"|"$/g, "") : "", Address: m ? m[1] : v };
  });
}

function store(raw, rcpt) {
  const part = split(raw);
  const h = part.headers;
  messages.unshift({
    ID: randomUUID(),
    MessageID: (h["message-id"] || "").replace(/^<|>$/g, ""),
    From: addresses(h.from)[0] ?? null,
    To: h.to ? addresses(h.to) : rcpt.map((Address) => ({ Name: "", Address })),
    Subject: h.subject || "",
    Created: new Date().toISOString(),
    Text: (textOf(part) ?? "").replace(/\r\n/g, "\n"),
  });
}

net.createServer((socket) => {
  let buffer = "", data = false, rcpt = [], lines = [];
  const say = (s) => socket.write(s + "\r\n");
  say("220 fake-mailpit ESMTP");
  socket.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let idx;
    while ((idx = buffer.indexOf("\r\n")) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      if (data) {
        if (line === ".") { data = false; store(lines.join("\r\n"), rcpt); lines = []; rcpt = []; say("250 OK queued"); }
        else lines.push(line.startsWith("..") ? line.slice(1) : line);
        continue;
      }
      const cmd = line.slice(0, 4).toUpperCase();
      if (cmd === "EHLO") { socket.write("250-fake-mailpit\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250 SIZE 10485760\r\n"); }
      else if (cmd === "HELO") say("250 fake-mailpit");
      else if (cmd === "MAIL") { rcpt = []; say("250 OK"); }
      else if (cmd === "RCPT") { rcpt.push((/<([^>]+)>/.exec(line) || [])[1]); say("250 OK"); }
      else if (cmd === "DATA") { data = true; say("354 End data with <CR><LF>.<CR><LF>"); }
      else if (cmd === "QUIT") { say("221 Bye"); socket.end(); }
      else if (cmd === "RSET") { rcpt = []; say("250 OK"); }
      else say("250 OK");
    }
  });
  socket.on("error", () => {});
}).listen(1025, "127.0.0.1");

http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const json = (code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  const summary = ({ Text, ...m }) => ({ ...m, Snippet: Text.slice(0, 200) });
  if (url.pathname === "/api/v1/messages" && req.method === "GET") {
    const limit = Number(url.searchParams.get("limit") || 50);
    return json(200, { total: messages.length, count: Math.min(limit, messages.length), messages: messages.slice(0, limit).map(summary) });
  }
  if (url.pathname === "/api/v1/messages" && req.method === "DELETE") { messages.length = 0; return json(200, {}); }
  if (url.pathname === "/api/v1/search") {
    const q = (url.searchParams.get("query") || "").toLowerCase().replace(/^(to|subject|message-id):/, "").replace(/"/g, "");
    const hits = messages.filter((m) => JSON.stringify(m).toLowerCase().includes(q));
    return json(200, { total: hits.length, count: hits.length, messages: hits.map(summary) });
  }
  const m = /^\/api\/v1\/message\/([^/]+)$/.exec(url.pathname);
  if (m) { const found = messages.find((x) => x.ID === decodeURIComponent(m[1])); return found ? json(200, found) : json(404, {}); }
  json(404, { error: "not found" });
}).listen(8025, "127.0.0.1");
console.log("fake-mailpit listening on 1025/8025");
