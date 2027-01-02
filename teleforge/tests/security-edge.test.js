"use strict";
/*
 * Focused tests for security edge cases:
 * expired and max-5 builder API tokens, PUBLIC_MEDIA_URL and media CSP,
 * approval rejection and expiry, and security alert emails through a stub SMTP server.
 *
 * Run with: node --test tests/security-edge.test.js
 */

const test = require("node:test");
const before = test.before;
const after = test.after;
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const ADMIN1 = { id: "usr_edge_admin1", name: "Ann Admin", email: "ann@edge.test", password: "edge-admin-one-123" };
const ADMIN2 = { id: "usr_edge_admin2", name: "Ben Admin", email: "ben@edge.test", password: "edge-admin-two-123" };
const MEMBER = { id: "usr_edge_member", name: "Mia Member", email: "mia@edge.test", password: "edge-member-pass-123" };
const TARGET = { id: "usr_edge_target", name: "Tom Target", email: "tom@edge.test", password: "edge-target-pass-123" };
const TOKENS = { admin1: "edge-admin1-token", admin2: "edge-admin2-token", member: "edge-member-token" };
const EXPIRED_TOKEN = `tf_${"a".repeat(48)}`;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const MEDIA_ORIGIN = "https://media.example.test";

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function csrfFor(key) {
  return sha256(`csrf:${TOKENS[key]}`).slice(0, 32);
}

function account(base, role) {
  const salt = crypto.randomBytes(16).toString("hex");
  return {
    ...base,
    role,
    salt,
    hash: crypto.scryptSync(base.password, salt, 64).toString("hex"),
    emailVerifiedAt: new Date().toISOString(),
    createdAt: new Date().toISOString()
  };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function startSmtpStub() {
  const messages = [];
  const server = net.createServer((socket) => {
    let buffer = "";
    let inData = false;
    socket.write("220 stub ESMTP\r\n");
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      while (true) {
        if (inData) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end === -1) break;
          const raw = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          const headers = raw.split("\r\n\r\n")[0] || "";
          const subject = /^Subject:\s*(.*)$/mi.exec(headers);
          const to = /^To:\s*(.*)$/mi.exec(headers);
          messages.push({
            raw,
            subject: subject ? subject[1].trim() : "",
            to: to ? to[1].trim() : ""
          });
          socket.write("250 2.0.0 queued\r\n");
          continue;
        }
        const lineEnd = buffer.indexOf("\r\n");
        if (lineEnd === -1) break;
        const line = buffer.slice(0, lineEnd);
        buffer = buffer.slice(lineEnd + 2);
        if (/^EHLO/i.test(line)) socket.write("250-stub\r\n250 OK\r\n");
        else if (/^HELO/i.test(line)) socket.write("250 OK\r\n");
        else if (/^DATA/i.test(line)) { inData = true; socket.write("354 End data with <CR><LF>.<CR><LF>\r\n"); }
        else if (/^QUIT/i.test(line)) { socket.write("221 Bye\r\n"); socket.end(); }
        else socket.write("250 OK\r\n");
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port, messages }));
  });
}

async function waitForMail(messages, predicate, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const found = messages.find(predicate);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`No email matched. Got: ${messages.map((item) => `${item.to} / ${item.subject}`).join(" | ") || "(none)"}`);
}

let child;
let output = "";
let dataDir = "";
let base = "";
let smtp = null;
let mailMessages = [];

function readDB() {
  return JSON.parse(fs.readFileSync(path.join(dataDir, "db.json"), "utf8"));
}

async function request(method, pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.who) {
    headers.Cookie = `ts_session=${TOKENS[options.who]}`;
    headers["X-CSRF-Token"] = csrfFor(options.who);
  }
  if (method !== "GET" && method !== "HEAD" && !headers["X-Requested-With"]) headers["X-Requested-With"] = "telestore";
  let payload;
  if (options.body !== undefined) {
    headers["Content-Type"] = headers["Content-Type"] || "application/json";
    payload = typeof options.body === "string" || Buffer.isBuffer(options.body) ? options.body : JSON.stringify(options.body);
  }
  const res = await fetch(`${base}${pathname}`, { method, headers, body: payload });
  const buffer = Buffer.from(await res.arrayBuffer());
  let data = null;
  try { data = buffer.length ? JSON.parse(buffer.toString("utf8")) : null; } catch (error) { data = null; }
  return { status: res.status, data, text: buffer.toString("utf8"), headers: res.headers, buffer };
}

before(async () => {
  smtp = await startSmtpStub();
  mailMessages = smtp.messages;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-security-edge-"));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const past = new Date(nowMs - 60 * 1000).toISOString();
  const session = (id, key, userId) => ({
    id,
    tokenHash: sha256(TOKENS[key]),
    userId,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: nowMs + 1000 * 60 * 60 * 24,
    device: "Test device",
    csrfToken: csrfFor(key)
  });
  const seed = {
    users: [
      account(ADMIN1, "admin"),
      account(ADMIN2, "admin"),
      account(MEMBER, "user"),
      account(TARGET, "user")
    ],
    sessions: [
      session("ses_edge_a1", "admin1", ADMIN1.id),
      session("ses_edge_a2", "admin2", ADMIN2.id),
      session("ses_edge_m", "member", MEMBER.id)
    ],
    builderTokens: [{
      id: "btk_expired",
      userId: MEMBER.id,
      tokenHash: sha256(EXPIRED_TOKEN),
      prefix: EXPIRED_TOKEN.slice(0, 9),
      label: "Old script",
      scopes: ["questions:read"],
      createdAt: past,
      expiresAt: past,
      lastUsedAt: null,
      lastIp: ""
    }],
    adminApprovals: [{
      id: "apr_expired",
      status: "pending",
      action: "role",
      targetId: TARGET.id,
      targetLabel: `${TARGET.name} (${TARGET.email})`,
      requestedBy: ADMIN1.id,
      requestedByEmail: ADMIN1.email,
      requestedByName: ADMIN1.name,
      requestedAt: past,
      expiresAt: past,
      summary: `Make reviewer: ${TARGET.name}`,
      payload: { role: "admin" }
    }],
    submissions: [],
    published: [],
    media: []
  };
  fs.writeFileSync(path.join(dataDir, "db.json"), JSON.stringify(seed));
  child = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: "127.0.0.1",
      PUBLIC_URL: base,
      PUBLIC_MEDIA_URL: MEDIA_ORIGIN,
      COOKIE_SECURE: "0",
      ADMIN_EMAILS: "",
      TRUST_PROXY: "1",
      MAIL_HOST: "127.0.0.1",
      MAIL_PORT: String(smtp.port),
      MAIL_SECURE: "0",
      MAIL_USER: "",
      MAIL_PASS: "",
      MAIL_FROM: "TeleForge <no-reply@teleforge.test>",
      GEMINI_API_KEY: "",
      AI_REVIEW_API_KEY: "",
      TELEGRAM_BOT_TOKEN: "",
      TELEGRAM_BOT: "",
      TELEGRAM_WEBHOOK_SECRET: "",
      TELEGRAM_WEBHOOK_URL: "",
      TELEGRAM_POLLING: "",
      TELEFORGE_ALLOW_LOCAL_PUSH: ""
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server exited early:\n${output}`);
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch (error) { /* Not ready yet. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server did not answer on ${base}:\n${output}`);
});

after(async () => {
  if (child && child.exitCode === null) {
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    await exited;
    clearTimeout(timer);
  }
  if (smtp) {
    smtp.server.close();
    if (typeof smtp.server.closeAllConnections === "function") smtp.server.closeAllConnections();
  }
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test("expired API tokens are rejected and do not count toward the five-token limit", async () => {
  let res = await request("GET", "/api/builder/questions", { headers: { Authorization: `Bearer ${EXPIRED_TOKEN}` } });
  assert.equal(res.status, 401, res.text);
  assert.match(res.data.error, /expired/i);

  res = await request("GET", "/api/me/api-token", { who: "member" });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.hasToken, false);
  assert.equal(res.data.tokens.length, 1);
  assert.equal(res.data.tokens[0].id, "btk_expired");
  assert.equal(res.data.tokens[0].expired, true);

  const createdIds = [];
  for (let i = 0; i < 5; i += 1) {
    res = await request("POST", "/api/me/api-token", {
      who: "member",
      body: { label: `Token ${i + 1}`, scopes: ["questions:read"], expiresInDays: 30 }
    });
    assert.equal(res.status, 201, `token ${i + 1}: ${res.text}`);
    assert.match(res.data.token, /^tf_[a-f0-9]{48}$/);
    assert.equal(res.data.tokens.filter((row) => !row.expired).length, i + 1);
    createdIds.push(res.data.tokens.find((row) => row.prefix === res.data.token.slice(0, 9)).id);
  }
  assert.equal(new Set(createdIds).size, 5);

  res = await request("POST", "/api/me/api-token", {
    who: "member",
    body: { label: "Token 6", scopes: ["questions:read"], expiresInDays: 30 }
  });
  assert.equal(res.status, 400, res.text);
  assert.match(res.data.error, /5 active tokens/i);

  res = await request("GET", "/api/me/api-token", { who: "member" });
  assert.equal(res.status, 200);
  assert.equal(res.data.tokens.filter((row) => !row.expired).length, 5);
  assert.equal(res.data.tokens.filter((row) => row.expired).length, 1);
});

test("PUBLIC_MEDIA_URL sets upload links and adds the media origin to the CSP", async () => {
  let res = await request("GET", "/api/health");
  assert.equal(res.status, 200);
  const csp = res.headers.get("content-security-policy") || "";
  assert.match(csp, /img-src[^;]*https:\/\/media\.example\.test/);
  assert.match(csp, /media-src[^;]*https:\/\/media\.example\.test/);

  res = await request("POST", "/api/media/upload", {
    who: "member",
    body: { mimeType: "image/png", dataBase64: PNG.toString("base64") }
  });
  assert.equal(res.status, 201, res.text);
  assert.match(res.data.url, /^https:\/\/media\.example\.test\/api\/media\/[0-9a-f-]+\.png$/);
  const filename = res.data.url.split("/").pop();
  assert.equal(fs.existsSync(path.join(dataDir, "media", filename)), true);

  /* The server still serves old and local media links itself. */
  res = await request("GET", `/api/media/${filename}`, { who: "member" });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-security-policy") || "", /sandbox/);
  assert.equal(res.headers.get("cross-origin-resource-policy"), "cross-origin");
});

test("approvals can be rejected and expired approvals cannot be approved", async () => {
  let res = await request("GET", "/api/admin/approvals", { who: "admin2" });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.approvals.some((row) => row.id === "apr_expired"), false, "expired requests are not listed as pending");
  assert.equal(readDB().adminApprovals.find((row) => row.id === "apr_expired").status, "expired");

  res = await request("POST", "/api/admin/approvals/apr_expired/approve", { who: "admin2", body: {} });
  assert.equal(res.status, 404, res.text);
  assert.equal(readDB().users.find((user) => user.id === TARGET.id).role, "user");

  res = await request("POST", `/api/admin/users/${MEMBER.id}/role`, {
    who: "admin1",
    body: { role: "admin", confirmPassword: ADMIN1.password }
  });
  assert.equal(res.status, 202, res.text);
  const pending = res.data.pendingApproval;
  assert.ok(pending && pending.action === "role");

  res = await request("GET", "/api/admin/approvals", { who: "admin2" });
  assert.equal(res.status, 200);
  assert.ok(res.data.approvals.some((row) => row.id === pending.id));

  res = await request("POST", `/api/admin/approvals/${pending.id}/reject`, { who: "admin2", body: {} });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.approvalResult.rejected, true);
  assert.equal(readDB().users.find((user) => user.id === MEMBER.id).role, "user");
  assert.equal(readDB().adminApprovals.find((row) => row.id === pending.id).status, "rejected");

  res = await request("GET", "/api/admin/approvals", { who: "admin2" });
  assert.equal(res.data.approvals.some((row) => row.id === pending.id), false);
});

test("security alerts are sent through the stub SMTP server", async () => {
  const tokenMail = await waitForMail(mailMessages, (mail) => mail.to.includes(MEMBER.email) && /New builder API token created/i.test(mail.subject));
  assert.ok(tokenMail.raw.length > 0);

  let res = await request("POST", "/api/auth/login", {
    body: { email: MEMBER.email, password: "wrong-password", timezone: "UTC" }
  });
  assert.equal(res.status, 401, res.text);
  await waitForMail(mailMessages, (mail) => mail.to.includes(MEMBER.email) && /Failed sign-in attempt/i.test(mail.subject));

  res = await request("POST", "/api/auth/login", {
    body: { email: MEMBER.email, password: MEMBER.password, timezone: "UTC" },
    headers: { "X-Forwarded-For": "203.0.113.20", "User-Agent": "EdgeTest/1.0" }
  });
  assert.equal(res.status, 200, res.text);

  res = await request("POST", "/api/auth/login", {
    body: { email: MEMBER.email, password: MEMBER.password, timezone: "UTC" },
    headers: { "X-Forwarded-For": "203.0.113.21", "User-Agent": "EdgeTest/2.0" }
  });
  assert.equal(res.status, 200, res.text);
  await waitForMail(mailMessages, (mail) => mail.to.includes(MEMBER.email) && /New sign-in to your TeleForge account/i.test(mail.subject));

  res = await request("GET", "/api/admin/backup?format=json", {
    who: "admin1",
    headers: { "X-Confirm-Password": ADMIN1.password }
  });
  assert.equal(res.status, 200, res.text);
  await waitForMail(mailMessages, (mail) => mail.to.includes(ADMIN2.email) && /Store backup downloaded/i.test(mail.subject));

  res = await request("POST", `/api/admin/users/${TARGET.id}/role`, {
    who: "admin1",
    body: { role: "admin", confirmPassword: ADMIN1.password }
  });
  assert.equal(res.status, 202, res.text);
  const approval = res.data.pendingApproval;
  res = await request("POST", `/api/admin/approvals/${approval.id}/approve`, { who: "admin2", body: {} });
  assert.equal(res.status, 200, res.text);
  assert.equal(readDB().users.find((user) => user.id === TARGET.id).role, "admin");
  await waitForMail(mailMessages, (mail) => mail.to.includes(TARGET.email) && /You are now a reviewer on TeleForge/i.test(mail.subject));
  await waitForMail(mailMessages, (mail) => mail.to.includes(ADMIN1.email) && /Reviewer role changed/i.test(mail.subject));
});
