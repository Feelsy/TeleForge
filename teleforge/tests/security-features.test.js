"use strict";
/*
 * Tests for the ten security features, over HTTP with a real server:
 * passkeys, two-reviewer approvals, trusted proxy IP and lockout, password
 * session rotation, scoped expiring API tokens, scan limits and cache,
 * upload cleanup and headers, CSRF checks, backup password and logging,
 * CSP reports, and backup encryption.
 *
 * Run with: node --test tests/security-features.test.js
 */

const test = require("node:test");
const before = test.before;
const after = test.after;
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { base64url } = require("../lib/webauthn");

const ROOT = path.resolve(__dirname, "..");
const ADMIN1 = { id: "usr_sec_admin1", name: "Ann Admin", email: "ann@sec.test", password: "admin-one-pass-123" };
const ADMIN2 = { id: "usr_sec_admin2", name: "Ben Admin", email: "ben@sec.test", password: "admin-two-pass-123" };
const MEMBER = { id: "usr_sec_member", name: "Mia Member", email: "mia@sec.test", password: "member-pass-123" };
const TARGET = { id: "usr_sec_target", name: "Tom Target", email: "tom@sec.test", password: "target-pass-123" };
const NEWBIE = { id: "usr_sec_newbie", name: "Nia New", email: "nia@sec.test", password: "newbie-pass-123" };
const LOCKED = { id: "usr_sec_locked", name: "Lou Locked", email: "lou@sec.test", password: "locked-pass-123" };
const TOKENS = { admin1: "sec-admin1-token", admin2: "sec-admin2-token", member: "sec-member-token" };
const LISTING_ID = "c-ts-sec001";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

function sha256Raw(value) {
  return crypto.createHash("sha256").update(value).digest();
}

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

function startStub(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

function cborHead(major, length) {
  if (length < 24) return Buffer.from([(major << 5) | length]);
  if (length < 256) return Buffer.from([(major << 5) | 24, length]);
  const out = Buffer.alloc(3);
  out[0] = (major << 5) | 25;
  out.writeUInt16BE(length, 1);
  return out;
}

function cborEncode(value) {
  if (typeof value === "number") {
    if (!Number.isInteger(value)) throw new Error("Only integers are needed.");
    if (value >= 0) return cborHead(0, value);
    return cborHead(1, -1 - value);
  }
  if (typeof value === "string") {
    const bytes = Buffer.from(value, "utf8");
    return Buffer.concat([cborHead(3, bytes.length), bytes]);
  }
  if (Buffer.isBuffer(value)) return Buffer.concat([cborHead(2, value.length), value]);
  if (value instanceof Map) {
    const parts = [];
    for (const [key, entry] of value) parts.push(cborEncode(key), cborEncode(entry));
    return Buffer.concat([cborHead(5, value.size), ...parts]);
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    return Buffer.concat([cborHead(5, entries.length), ...entries.flatMap(([key, entry]) => [cborEncode(key), cborEncode(entry)])]);
  }
  throw new Error("Unsupported CBOR value.");
}

function makeTarBuffer(entries) {
  const blocks = [];
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const header = Buffer.alloc(512, 0);
    Buffer.from(entry.name, "utf8").copy(header, 0, 0, 100);
    const octal = (value, length) => `${Math.max(0, Math.floor(value)).toString(8).padStart(length - 1, "0")}\0`;
    header.write(octal(0o644, 8), 100, 8, "ascii");
    header.write(octal(data.length, 12), 124, 12, "ascii");
    header.write(octal(Math.floor(Date.now() / 1000), 12), 136, 12, "ascii");
    header.fill(0x20, 148, 156);
    header.write("0", 156, 1, "ascii");
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i];
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
    blocks.push(header, data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) blocks.push(Buffer.alloc(pad, 0));
  }
  blocks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(blocks);
}

function authData({ rpId, flags, signCount, credentialId, keyMap }) {
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(signCount, 0);
  const base = Buffer.concat([sha256Raw(rpId), Buffer.from([flags]), counter]);
  if (!keyMap) return base;
  const length = Buffer.alloc(2);
  length.writeUInt16BE(credentialId.length, 0);
  return Buffer.concat([base, Buffer.alloc(16, 0), length, credentialId, cborEncode(keyMap)]);
}

let child;
let output = "";
let dataDir = "";
let base = "";
let geminiStub = null;
let geminiHits = 0;

function readDB() {
  return JSON.parse(fs.readFileSync(path.join(dataDir, "db.json"), "utf8"));
}

async function request(method, pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.who) {
    headers.Cookie = `ts_session=${TOKENS[options.who]}`;
    headers["X-CSRF-Token"] = options.noCsrf ? "" : csrfFor(options.who);
  }
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.csrf) headers["X-CSRF-Token"] = options.csrf;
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

function cookieFrom(res) {
  const token = /ts_session=([^;]+)/.exec(res.headers.get("set-cookie") || "")?.[1];
  return token ? `ts_session=${token}` : "";
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-security-features-"));
  geminiStub = await startStub(async (req, res) => {
    for await (const chunk of req) { /* Drain the request body. */ }
    geminiHits += 1;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ summary: "Stub audit passed.", findings: [], remediation: [] }) }] } }]
    }));
  });
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const now = new Date().toISOString();
  const nowMs = Date.now();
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
      account(TARGET, "user"),
      account(NEWBIE, "user"),
      account(LOCKED, "user")
    ],
    sessions: [
      session("ses_sec_a1", "admin1", ADMIN1.id),
      session("ses_sec_a2", "admin2", ADMIN2.id),
      session("ses_sec_m", "member", MEMBER.id)
    ],
    submissions: [{
      ref: "TS-SEC001",
      userId: MEMBER.id,
      builderName: MEMBER.name,
      builderEmail: MEMBER.email,
      name: "Secure Bot",
      category: "productivity",
      pitch: "A listing used by the security feature tests.",
      link: "https://t.me/securebot",
      privacy: "https://teleforge.com/privacy.html",
      worksIn: ["Chats"],
      notes: "",
      checklist: [],
      methods: [],
      clients: [],
      media: [],
      status: "approved",
      reviewNote: "",
      createdAt: now,
      reviewedAt: now,
      scan: null
    }],
    published: [{
      id: LISTING_ID,
      ref: "TS-SEC001",
      name: "Secure Bot",
      category: "productivity",
      pitch: "A listing used by the security feature tests.",
      link: "https://t.me/securebot",
      privacy: "https://teleforge.com/privacy.html",
      worksIn: ["Chats"],
      media: [],
      publishedAt: now
    }],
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
      COOKIE_SECURE: "0",
      ADMIN_EMAILS: "",
      TRUST_PROXY: "1",
      WEBAUTHN_RP_ID: "",
      PUBLIC_MEDIA_URL: "",
      GEMINI_API_KEY: "test-gemini-key",
      GEMINI_MODEL: "test-model",
      GEMINI_API_BASE: `http://127.0.0.1:${geminiStub.port}`,
      AI_REVIEW_API_KEY: "",
      MAIL_HOST: "",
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
  if (geminiStub) {
    geminiStub.server.close();
    if (typeof geminiStub.server.closeAllConnections === "function") geminiStub.server.closeAllConnections();
  }
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test("CSRF checks block cookie requests without a matching token or with a foreign origin", async () => {
  const pathName = "/api/me/notification-settings";
  const body = { updates: false, questions: true, decisions: true };
  let res = await request("PUT", pathName, { who: "member", noCsrf: true, body });
  assert.equal(res.status, 403, res.text);
  assert.equal(res.data.code, "csrf");

  res = await request("PUT", pathName, { who: "member", csrf: "wrong-token", body });
  assert.equal(res.status, 403, res.text);
  assert.equal(res.data.code, "csrf");

  res = await request("PUT", pathName, { who: "member", body, headers: { Origin: "https://evil.example" } });
  assert.equal(res.status, 403, res.text);
  assert.match(res.data.error, /cross-site/i);

  res = await request("PUT", pathName, { who: "member", body, headers: { Origin: base } });
  assert.equal(res.status, 200, res.text);
});

test("CSP reports are collected without a session and stored safely", async () => {
  const res = await request("POST", "/api/csp-report", {
    body: { "csp-report": { "violated-directive": "script-src-elem", "blocked-uri": "https://evil.example/x.js", "document-uri": `${base}/`, "line-number": 12 } },
    headers: { "Content-Type": "application/csp-report", "X-Requested-With": "" }
  });
  assert.equal(res.status, 204);
  const db = readDB();
  assert.ok(db.cspReports.length >= 1);
  const row = db.cspReports[0];
  assert.equal(row.directive, "script-src-elem");
  assert.equal(row.blocked, "https://evil.example/x.js");
  assert.equal(row.line, 12);
});

test("passkeys can be added by a reviewer and used for sign-in", async () => {
  let res = await request("POST", "/api/me/passkeys/options", { who: "admin1", body: {} });
  assert.equal(res.status, 200, res.text);
  const options = res.data.publicKey;
  assert.equal(options.rp.id, "127.0.0.1");
  assert.ok(options.challenge);

  const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwkPub = crypto.createPublicKey(privateKey).export({ format: "jwk" });
  const credentialId = crypto.randomBytes(16);
  const keyMap = new Map([
    [1, 2], [3, -7], [-1, 1],
    [-2, Buffer.from(jwkPub.x, "base64url")],
    [-3, Buffer.from(jwkPub.y, "base64url")]
  ]);
  const regAuth = authData({ rpId: options.rp.id, flags: 0x41, signCount: 0, credentialId, keyMap });
  const regClient = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin: base }));
  const attestationObject = cborEncode({ fmt: "none", attStmt: {}, authData: regAuth });
  res = await request("POST", "/api/me/passkeys", {
    who: "admin1",
    body: {
      label: "Test key",
      attestationObject: base64url(attestationObject),
      clientDataJSON: base64url(regClient)
    }
  });
  assert.equal(res.status, 400, "adding a passkey needs the reviewer password again");
  res = await request("POST", "/api/me/passkeys", {
    who: "admin1",
    body: {
      label: "Test key",
      confirmPassword: ADMIN1.password,
      attestationObject: base64url(attestationObject),
      clientDataJSON: base64url(regClient)
    }
  });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.data.passkeys.length, 1);
  assert.equal(res.data.passkeys[0].label, "Test key");
  const passkeyId = res.data.passkeys[0].id;

  res = await request("POST", "/api/auth/login", { body: { email: ADMIN1.email, password: ADMIN1.password, timezone: "UTC" } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.secondStep, "passkey");
  const challenge = res.data.challenge;
  assert.equal(res.data.publicKey.allowCredentials[0].id, base64url(credentialId));

  const assertAuth = authData({ rpId: "127.0.0.1", flags: 0x01, signCount: 1, credentialId });
  const assertClient = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin: base }));
  const signature = crypto.sign("sha256", Buffer.concat([assertAuth, sha256Raw(assertClient)]), { key: privateKey, dsaEncoding: "der" });
  res = await request("POST", "/api/auth/login/passkey", {
    body: {
      challenge,
      credentialId: base64url(credentialId),
      authenticatorData: base64url(assertAuth),
      clientDataJSON: base64url(assertClient),
      signature: base64url(signature),
      timezone: "UTC"
    }
  });
  assert.equal(res.status, 200, res.text);
  assert.ok(res.data.csrfToken);
  const cookie = cookieFrom(res);
  assert.ok(cookie);
  res = await request("GET", "/api/auth/me", { cookie });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.user.id, ADMIN1.id);

  res = await request("DELETE", `/api/me/passkeys/${passkeyId}`, { who: "admin1", body: {} });
  assert.equal(res.status, 400, "removing a passkey needs the reviewer password again");
  res = await request("DELETE", `/api/me/passkeys/${passkeyId}`, { who: "admin1", body: { confirmPassword: ADMIN1.password } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.passkeys.length, 0);
});

test("trusted proxy address, per-account lockout, and password session rotation", async () => {
  const forwarded = { "X-Forwarded-For": "1.2.3.4, 203.0.113.9" };
  let res = await request("POST", "/api/auth/login", { body: { email: NEWBIE.email, password: NEWBIE.password, timezone: "UTC" }, headers: forwarded });
  assert.equal(res.status, 200, res.text);
  const cookie = cookieFrom(res);
  const csrf = res.data.csrfToken;
  assert.ok(cookie && csrf);
  const token = cookie.split("=")[1];
  const sessionRow = readDB().sessions.find((row) => row.tokenHash === sha256(token));
  assert.ok(sessionRow);
  assert.equal(sessionRow.ip, "203.0.113.9", "the rightmost trusted proxy hop is the client address");
  assert.equal(sessionRow.csrfToken, csrf);

  for (let i = 0; i < 5; i += 1) {
    res = await request("POST", "/api/auth/login", { body: { email: LOCKED.email, password: "wrong-password", timezone: "UTC" } });
    assert.equal(res.status, 401, `attempt ${i + 1}: ${res.text}`);
  }
  res = await request("POST", "/api/auth/login", { body: { email: LOCKED.email, password: "wrong-password", timezone: "UTC" } });
  assert.equal(res.status, 429, res.text);
  assert.match(res.data.error, /Too many wrong passwords/i);
  res = await request("POST", "/api/auth/login", { body: { email: LOCKED.email, password: LOCKED.password, timezone: "UTC" } });
  assert.equal(res.status, 429, res.text);

  res = await request("POST", "/api/auth/password", {
    cookie,
    csrf,
    body: { currentPassword: NEWBIE.password, newPassword: "newbie-pass-456", timezone: "UTC" }
  });
  assert.equal(res.status, 200, res.text);
  const newCookie = cookieFrom(res);
  assert.ok(newCookie && newCookie !== cookie, "password change makes a new session cookie");
  assert.ok(res.data.csrfToken && res.data.csrfToken !== csrf, "password change makes a new CSRF token");

  res = await request("GET", "/api/auth/me", { cookie });
  assert.equal(res.status, 401, "the old session is ended");
  res = await request("GET", "/api/auth/me", { cookie: newCookie });
  assert.equal(res.status, 200, res.text);
});

test("builder API tokens have scopes, expiry, and last use details", async () => {
  let res = await request("POST", "/api/me/api-token", { who: "member", body: { label: "Read only", scopes: ["questions:read"], expiresInDays: 2 } });
  assert.equal(res.status, 201, res.text);
  const token = res.data.token;
  assert.match(token, /^tf_[a-f0-9]{48}$/);
  assert.equal(res.data.tokens.length, 1);
  assert.deepEqual(res.data.tokens[0].scopes, ["questions:read"]);
  assert.ok(res.data.tokens[0].expiresAt);
  const tokenId = res.data.tokens[0].id;

  res = await request("GET", "/api/builder/questions", { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(res.status, 200, res.text);
  const stored = readDB().builderTokens.find((row) => row.id === tokenId);
  assert.ok(stored.lastUsedAt, "last use time is recorded");
  assert.equal(stored.lastIp, "127.0.0.1");
  const view = await request("GET", "/api/me/api-token", { who: "member" });
  assert.equal(view.data.tokens[0].lastIp, "127.0.0.1");
  assert.ok(view.data.tokens[0].lastUsedAt);

  res = await request("POST", "/api/builder/releases", {
    headers: { Authorization: `Bearer ${token}` },
    body: { listingId: LISTING_ID, version: "2.0.0", title: "Scope check", notes: "This must be blocked." }
  });
  assert.equal(res.status, 403, res.text);
  assert.match(res.data.error, /releases:write/);

  res = await request("POST", "/api/me/api-token", { who: "member", body: { label: "Bad", scopes: ["questions:read"], expiresInDays: 0 } });
  assert.equal(res.status, 400, res.text);

  res = await request("DELETE", `/api/me/api-tokens/${tokenId}`, { who: "member" });
  assert.equal(res.status, 200, res.text);
  res = await request("GET", "/api/builder/questions", { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(res.status, 401);
});

test("scans need sign-in, run through the cache, and stop at the daily quota", async () => {
  const body = { name: "Cache Test", category: "feature", manifestJson: "{\"name\":\"CacheTest\"}", sourceCode: "console.log('hello');" };
  let res = await request("POST", "/api/scan", { body });
  assert.equal(res.status, 401, res.text);

  res = await request("POST", "/api/scan", { who: "member", body });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.aiStatus, "completed");
  assert.equal(geminiHits, 1);

  res = await request("POST", "/api/scan", { who: "member", body });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.cached, true);
  assert.equal(geminiHits, 1, "an equal scan request uses the cached answer");

  for (let i = 0; i < 8; i += 1) {
    res = await request("POST", "/api/scan", { who: "member", body });
    assert.equal(res.status, 200, res.text);
  }
  res = await request("POST", "/api/scan", { who: "member", body });
  assert.equal(res.status, 429, res.text);
  assert.match(res.data.error, /Daily scan limit/i);
});

test("uploads are cleaned and served with safe headers", async () => {
  let res = await request("POST", "/api/media/upload", { who: "member", body: { mimeType: "image/png", dataBase64: PNG.toString("base64") } });
  assert.equal(res.status, 201, res.text);
  assert.match(res.data.url, /^\/api\/media\/[0-9a-f-]+\.png$/);
  assert.ok(res.data.size > 0);
  const url = res.data.url;
  const stored = fs.readFileSync(path.join(dataDir, "media", url.split("/").pop()));
  assert.equal(stored.length, res.data.size);

  res = await request("GET", url, { who: "member" });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition") || "", /^inline;/);
  assert.match(res.headers.get("content-security-policy") || "", /sandbox/);
  assert.equal(res.headers.get("cross-origin-resource-policy"), "cross-origin");
});

test("two reviewers must approve role changes and takedowns, and backups need the password", async () => {
  let res = await request("POST", `/api/admin/users/${ADMIN2.id}/suspend`, { who: "admin1", body: { suspended: true } });
  assert.equal(res.status, 202, res.text);
  const suspendApproval = res.data.pendingApproval;
  assert.ok(suspendApproval && suspendApproval.action === "suspend");
  assert.equal(readDB().users.find((user) => user.id === ADMIN2.id).suspended, undefined, "a reviewer stays active until another reviewer approves");
  res = await request("POST", `/api/admin/approvals/${suspendApproval.id}/approve`, { who: "admin1", body: {} });
  assert.equal(res.status, 403, "the requester cannot approve their own suspension request");
  res = await request("POST", `/api/admin/approvals/${suspendApproval.id}/approve`, { who: "admin2", body: {} });
  assert.equal(res.status, 409, "a reviewer cannot approve their own suspension");
  res = await request("POST", `/api/admin/approvals/${suspendApproval.id}/reject`, { who: "admin2", body: {} });
  assert.equal(res.status, 200, res.text);

  res = await request("POST", `/api/admin/users/${TARGET.id}/role`, { who: "admin1", body: { role: "admin", confirmPassword: ADMIN1.password } });
  assert.equal(res.status, 202, res.text);
  const roleApproval = res.data.pendingApproval;
  assert.ok(roleApproval && roleApproval.action === "role");
  res = await request("POST", `/api/admin/approvals/${roleApproval.id}/approve`, { who: "admin1", body: {} });
  assert.equal(res.status, 403, "the requester cannot approve their own request");
  res = await request("POST", `/api/admin/approvals/${roleApproval.id}/approve`, { who: "admin2", body: {} });
  assert.equal(res.status, 200, res.text);
  assert.equal(readDB().users.find((user) => user.id === TARGET.id).role, "admin");

  res = await request("POST", `/api/admin/users/${TARGET.id}/suspend`, { who: "admin1", body: { suspended: true } });
  assert.equal(res.status, 202, res.text);
  const suspendTarget = res.data.pendingApproval;
  res = await request("POST", `/api/admin/approvals/${suspendTarget.id}/approve`, { who: "admin2", body: {} });
  assert.equal(res.status, 200, res.text);
  assert.equal(readDB().users.find((user) => user.id === TARGET.id).suspended, true);

  res = await request("POST", "/api/admin/submissions/TS-SEC001/review", { who: "admin1", body: { action: "reject", note: "This listing should come down." } });
  assert.equal(res.status, 202, res.text);
  const takedown = res.data.pendingApproval;
  assert.ok(takedown && takedown.action === "takedown");
  res = await request("POST", `/api/admin/approvals/${takedown.id}/approve`, { who: "admin2", body: {} });
  assert.equal(res.status, 200, res.text);
  assert.equal(readDB().published.some((row) => row.id === LISTING_ID), false, "the takedown removes the live listing");

  res = await request("GET", "/api/admin/backup?format=json", { who: "admin1" });
  assert.equal(res.status, 400, res.text);
  assert.match(res.data.error, /Enter your password again/i);
  res = await request("GET", "/api/admin/backup?format=json", { who: "admin1", headers: { "X-Confirm-Password": "wrong-password" } });
  assert.equal(res.status, 400, res.text);
  res = await request("GET", "/api/admin/backup?format=json", { who: "admin1", headers: { "X-Confirm-Password": ADMIN1.password } });
  assert.equal(res.status, 200, res.text);
  assert.ok(readDB().adminLog.some((row) => row.action === "backup-download" && /127\.0\.0\.1/.test(row.text || "")));
});

test("a restore needs another reviewer and stores pending JSON and tar backups encrypted", async () => {
  const tarBackup = readDB();
  tarBackup.published = [{
    id: LISTING_ID,
    ref: "TS-SEC001",
    name: "Secure Bot",
    category: "productivity",
    pitch: "Pitch from the approved tar restore backup.",
    link: "https://t.me/securebot",
    privacy: "https://teleforge.com/privacy.html",
    worksIn: ["Chats"],
    media: [],
    publishedAt: new Date().toISOString()
  }];
  const tar = makeTarBuffer([{ name: "db.json", data: JSON.stringify(tarBackup) }]);
  let res = await request("POST", "/api/admin/restore", {
    who: "admin1",
    body: tar,
    headers: { "Content-Type": "application/x-tar", "X-Confirm-Password": ADMIN1.password }
  });
  assert.equal(res.status, 202, res.text);
  const tarApproval = res.data.pendingApproval;
  assert.ok(tarApproval && tarApproval.action === "restore");
  const storedTar = path.join(dataDir, "approvals", `${tarApproval.id}.tar`);
  const tarText = fs.readFileSync(storedTar, "utf8");
  assert.ok(tarText.startsWith("TFENC1:"), "the pending tar backup is encrypted at rest");
  assert.equal(tarText.includes("db.json"), false, "the pending tar backup has no plaintext db.json");
  assert.equal(tarText.includes('"hash"'), false, "the pending tar backup has no plaintext password hashes");
  res = await request("POST", `/api/admin/approvals/${tarApproval.id}/approve`, { who: "admin2", body: { confirmPassword: ADMIN2.password } });
  assert.equal(res.status, 200, res.text);
  assert.equal(readDB().published[0].pitch, "Pitch from the approved tar restore backup.");
  assert.equal(fs.existsSync(storedTar), false, "the stored tar backup is removed after approval");

  const backup = readDB();
  backup.published = [{
    id: LISTING_ID,
    ref: "TS-SEC001",
    name: "Secure Bot",
    category: "productivity",
    pitch: "Pitch from the approved restore backup.",
    link: "https://t.me/securebot",
    privacy: "https://teleforge.com/privacy.html",
    worksIn: ["Chats"],
    media: [],
    publishedAt: new Date().toISOString()
  }];
  res = await request("POST", "/api/admin/restore", { who: "admin1", body: { backup, confirmPassword: ADMIN1.password } });
  assert.equal(res.status, 202, res.text);
  const approval = res.data.pendingApproval;
  assert.ok(approval && approval.action === "restore");
  const storedFile = path.join(dataDir, "approvals", `${approval.id}.json`);
  assert.ok(fs.existsSync(storedFile), "the pending backup is stored for the approving reviewer");
  assert.ok(fs.readFileSync(storedFile, "utf8").startsWith("TFENC1:"), "the pending JSON backup is encrypted at rest");

  res = await request("POST", `/api/admin/approvals/${approval.id}/approve`, { who: "admin2", body: { confirmPassword: "wrong-password" } });
  assert.equal(res.status, 400, res.text);
  res = await request("POST", `/api/admin/approvals/${approval.id}/approve`, { who: "admin2", body: { confirmPassword: ADMIN2.password } });
  assert.equal(res.status, 200, res.text);
  assert.ok(res.data.restored);
  const db = readDB();
  assert.equal(db.published[0].pitch, "Pitch from the approved restore backup.");
  assert.equal(fs.existsSync(storedFile), false, "the stored backup is removed after approval");
});
