"use strict";
/*
 * Focused tests for the backend hardening features:
 * startup checks, search typo/ranking/filter help, paged listings,
 * short-lived listing cache with invalidation, safe retries,
 * one-time idempotency keys, error reference codes, background worker
 * scans, and scheduled cleanup.
 *
 * Run with: node --test tests/backend-hardening.test.js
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
const { withRetry, retryDelay } = require("../lib/retry");
const { createWorkerQueue } = require("../lib/background-worker");

const ROOT = path.resolve(__dirname, "..");
const MEMBER = { id: "usr_hard_member", name: "Mia Member", email: "mia@hard.test", password: "hard-member-pass-123" };
const TOKEN = "hard-member-token";
const CSRF = crypto.createHash("sha256").update(`csrf:${TOKEN}`).digest("hex").slice(0, 32);

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function account(base) {
  const salt = crypto.randomBytes(16).toString("hex");
  return {
    ...base,
    role: "user",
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

function listing(id, name, category, pitch, worksIn, publishedAt) {
  return {
    id,
    ref: `TS-${id.toUpperCase()}`,
    ownerId: MEMBER.id,
    name,
    category,
    pitch,
    link: `https://example.com/${id}`,
    privacy: "https://example.com/privacy",
    worksIn,
    media: [],
    publishedAt
  };
}

let child;
let output = "";
let dataDir = "";
let base = "";

function readDB() {
  return JSON.parse(fs.readFileSync(path.join(dataDir, "db.json"), "utf8"));
}

async function request(method, pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.who) {
    headers.Cookie = `ts_session=${TOKEN}`;
    headers["X-CSRF-Token"] = CSRF;
  }
  if (method !== "GET" && method !== "HEAD" && !headers["X-Requested-With"]) headers["X-Requested-With"] = "telestore";
  let payload;
  if (options.body !== undefined) {
    headers["Content-Type"] = headers["Content-Type"] || "application/json";
    payload = JSON.stringify(options.body);
  }
  const res = await fetch(`${base}${pathname}`, { method, headers, body: payload });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (error) { data = null; }
  return { status: res.status, data, text, headers: res.headers };
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-hardening-"));
  const now = new Date().toISOString();
  const nowMs = Date.now();
  const old = "2001-01-01T00:00:00.000Z";
  const orphan = "11111111-1111-4111-8111-111111111111.png";
  fs.mkdirSync(path.join(dataDir, "media"), { recursive: true });
  fs.writeFileSync(path.join(dataDir, "media", orphan), Buffer.from("not really a png"));
  const seed = {
    users: [account(MEMBER)],
    sessions: [{
      id: "ses_hard_member",
      tokenHash: sha256(TOKEN),
      userId: MEMBER.id,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: nowMs + 60 * 60 * 1000,
      device: "Test device",
      csrfToken: CSRF
    }],
    collections: "damaged-shape",
    published: [
      listing("c-hard001", "Photo Editor", "design", "Edit photos and mockups in chat.", ["Chats", "Groups"], "2027-01-05T10:00:00.000Z"),
      listing("c-hard002", "Translator Pro", "ai", "Translate whole conversations in many languages.", ["Chats"], "2027-01-04T10:00:00.000Z"),
      listing("c-hard003", "Budget Helper", "finance", "Track spending and photo receipts.", ["Chats"], "2027-01-03T10:00:00.000Z"),
      listing("c-hard004", "Group Polls", "productivity", "Polls for big groups and channels.", ["Groups", "Channels"], "2027-01-02T10:00:00.000Z"),
      listing("c-hard005", "Music Queue", "music", "Share songs and vote on the queue.", ["Chats"], "2027-01-01T10:00:00.000Z")
    ],
    installSessions: [
      { id: "ins_expired", userId: MEMBER.id, extId: "c-hard001", codeHash: "old", expiresAt: old },
      { id: "ins_live", userId: MEMBER.id, extId: "c-hard001", codeHash: "live", expiresAt: new Date(nowMs + 60 * 60 * 1000).toISOString() }
    ],
    passwordResets: [{ tokenHash: "oldreset", userId: MEMBER.id, expiresAt: nowMs - 1000 }, { tokenHash: "livereset", userId: MEMBER.id, expiresAt: nowMs + 60 * 60 * 1000 }],
    emailVerifications: [{ tokenHash: "oldverify", userId: MEMBER.id, expiresAt: nowMs - 1000 }],
    reviewerLogins: [{ id: "rlg_old", userId: MEMBER.id, expiresAt: nowMs - 1000 }],
    adminLog: [{ id: "log_old", at: old, by: "old", action: "old", text: "Old log row" }, { id: "log_new", at: now, by: "new", action: "new", text: "New log row" }]
  };
  fs.writeFileSync(path.join(dataDir, "db.json"), JSON.stringify(seed));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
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
      TRUST_PROXY: "",
      TELEGRAM_BOT_TOKEN: "",
      TELEGRAM_WEBHOOK_URL: "",
      TELEGRAM_WEBHOOK_SECRET: "",
      TELEGRAM_POLLING: "",
      GEMINI_API_KEY: "",
      AI_REVIEW_API_KEY: "",
      MAIL_HOST: "",
      MONITOR_ENABLED: "0",
      CLEANUP_INTERVAL_MS: "700"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server exited early:\n${output}`);
    try {
      const res = await fetch(`${base}/health`);
      if (res.ok) break;
    } catch (error) { /* Not ready yet. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (Date.now() >= deadline) throw new Error(`Server did not start:\n${output}`);
});

after(async () => {
  if (child && child.exitCode === null) {
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    await exited;
    clearTimeout(timer);
  }
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test("retry helper retries temporary failures with growing waits and never repeats a success", async () => {
  const waits = [];
  let calls = 0;
  const result = await withRetry(async () => {
    calls += 1;
    if (calls < 3) {
      const error = new Error("temporary network failure");
      error.status = 503;
      throw error;
    }
    return "ok";
  }, { attempts: 3, baseDelayMs: 10, sleep: async (ms) => { waits.push(ms); } });
  assert.equal(result, "ok");
  assert.equal(calls, 3);
  assert.deepEqual(waits, [10, 30]);
  assert.ok(retryDelay(2, 250) > retryDelay(1, 250));

  let once = 0;
  assert.equal(await withRetry(async () => { once += 1; return "done"; }, { attempts: 4, sleep: async () => {} }), "done");
  assert.equal(once, 1);

  let permanent = 0;
  await assert.rejects(
    withRetry(async () => { permanent += 1; const error = new Error("bad request"); error.status = 400; throw error; }, { attempts: 4, sleep: async () => {} }),
    /bad request/
  );
  assert.equal(permanent, 1);
});

test("background worker runs listing scans off the main thread", async () => {
  const queue = createWorkerQueue();
  try {
    const scan = await queue.run("scan", {
      name: "Worker Tool",
      category: "productivity",
      pitch: "A safe listing scan in a separate worker.",
      link: "https://example.com/worker",
      privacy: "https://example.com/privacy",
      email: "builder@example.com",
      worksIn: ["Chats"],
      notes: "",
      media: []
    });
    assert.ok(scan && typeof scan === "object");
    assert.ok(["passed", "warning", "blocked"].includes(scan.status));
    assert.ok(Number.isFinite(Number(scan.riskScore)));
  } finally {
    await queue.close();
  }
});

test("backend hardening: startup checks, search, cache, paging, idempotency, errors, and cleanup", async () => {
  /* Startup check repaired the damaged list and reported it. */
  let res = await request("GET", "/health");
  assert.equal(res.status, 200, res.text);
  assert.ok(res.data.startup && Array.isArray(res.data.startup.issues));
  assert.match(res.data.startup.issues.join(" "), /collections/i);
  assert.match(output, /Startup check:/);
  assert.ok(Array.isArray(readDB().collections));

  /* Typo help finds Translator Pro. */
  res = await request("GET", "/api/extensions?q=transltor");
  assert.equal(res.status, 200, res.text);
  assert.ok(res.data.extensions.some((item) => item.name === "Translator Pro"), "typo query did not find Translator Pro");
  assert.equal(res.data.total, 1);

  /* Word ranking puts a name match above a description-only match. */
  res = await request("GET", "/api/extensions?q=photo");
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.extensions[0].name, "Photo Editor");
  assert.equal(res.data.extensions.length, 2);

  /* Filters keep only the matching category and chat type. */
  res = await request("GET", "/api/extensions?category=design&worksIn=groups");
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.data.extensions.map((item) => item.id), ["c-hard001", "lumen"]);

  /* Paged lists return one page at a time and cache the answer briefly. */
  res = await request("GET", "/api/extensions?limit=2&page=1");
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.extensions.length, 2);
  assert.equal(res.data.total, 17);
  assert.equal(res.data.page, 1);
  assert.equal(res.data.hasMore, true);
  assert.equal(res.data.nextPage, 2);
  assert.equal(res.headers.get("x-teleforge-cache"), "miss");
  const second = await request("GET", "/api/extensions?limit=2&page=1");
  assert.equal(second.headers.get("x-teleforge-cache"), "hit");
  res = await request("GET", "/api/extensions?limit=2&page=2");
  assert.equal(res.data.page, 2);
  assert.equal(res.data.extensions.length, 2);
  assert.equal(res.data.nextPage, 3);

  /* A data change clears the list cache. */
  res = await request("POST", "/api/activity", { body: { extensionId: "c-hard001", extensionName: "Photo Editor", category: "design", worksIn: "Chats", version: "1.0.0", action: "update" } });
  assert.equal(res.status, 201, res.text);
  const afterChange = await request("GET", "/api/extensions?limit=2&page=1");
  assert.equal(afterChange.headers.get("x-teleforge-cache"), "miss");

  /* One-time key: the second install click replays the first answer and does not install twice. */
  const installBody = { extId: "c-hard001", context: "private", optionalPermissions: [] };
  res = await request("POST", "/api/installs", { who: true, body: installBody, headers: { "Idempotency-Key": "hard-install-key-1" } });
  assert.equal(res.status, 201, res.text);
  const installId = res.data.install.id;
  const repeated = await request("POST", "/api/installs", { who: true, body: installBody, headers: { "Idempotency-Key": "hard-install-key-1" } });
  assert.equal(repeated.status, 201, repeated.text);
  assert.equal(repeated.data.install.id, installId);
  assert.equal(repeated.headers.get("idempotency-replayed"), "true");
  const installs = readDB().installs.filter((row) => row.userId === MEMBER.id && row.extId === "c-hard001");
  assert.equal(installs.length, 1);

  /* Rejected requests return a clear message and a short reference code. */
  res = await request("POST", "/api/auth/login", { body: { email: "not-an-email", password: "x", timezone: "UTC" } });
  assert.ok(res.status >= 400 && res.status < 500, res.text);
  assert.match(res.data.error, /email/i);
  assert.match(res.data.reference, /^E-[0-9A-F]{6}$/);
  assert.equal(res.data.ref, res.data.reference);

  /* Scheduled cleanup removes expired links, sign-in codes, old logs, and the unowned file; live rows stay. */
  const orphanPath = path.join(dataDir, "media", "11111111-1111-4111-8111-111111111111.png");
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const db = readDB();
    const cleaned = !db.installSessions.some((row) => row.id === "ins_expired")
      && !db.passwordResets.some((row) => row.tokenHash === "oldreset")
      && !db.emailVerifications.some((row) => row.tokenHash === "oldverify")
      && !db.reviewerLogins.some((row) => row.id === "rlg_old")
      && !db.adminLog.some((row) => row.id === "log_old")
      && !fs.existsSync(orphanPath);
    if (cleaned) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const db = readDB();
  assert.ok(db.installSessions.some((row) => row.id === "ins_live"), "live install link was removed");
  assert.ok(db.passwordResets.some((row) => row.tokenHash === "livereset"), "live reset code was removed");
  assert.ok(db.adminLog.some((row) => row.id === "log_new"), "new log row was removed");
  assert.ok(!db.installSessions.some((row) => row.id === "ins_expired"), "expired install link was not removed");
  assert.ok(!db.passwordResets.some((row) => row.tokenHash === "oldreset"), "expired reset code was not removed");
  assert.ok(!db.emailVerifications.some((row) => row.tokenHash === "oldverify"), "expired verification code was not removed");
  assert.ok(!db.reviewerLogins.some((row) => row.id === "rlg_old"), "expired reviewer sign-in code was not removed");
  assert.ok(!db.adminLog.some((row) => row.id === "log_old"), "old log row was not removed");
  assert.ok(!fs.existsSync(orphanPath), "unowned media file was not removed");
});
