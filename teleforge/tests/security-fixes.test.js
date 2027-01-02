"use strict";
/*
 * Tests for the review fixes: public reviewer emails, push endpoint rules,
 * moderation locks, restore safety and VAPID keys, account deletion cleanup,
 * and push notification URLs in the service worker.
 *
 * Run with: node --test tests/security-fixes.test.js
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
const vm = require("node:vm");
const { ensureVapidKeys } = require("../lib/web-push");
const backupCrypto = require("../lib/backup-crypto");

const ROOT = path.resolve(__dirname, "..");
const MEMBER = { id: "usr_fix_member", name: "Mia Member", email: "mia@fix.test", password: "member-pass-123" };
const ADMIN = { id: "usr_fix_admin", name: "Ari Admin", email: "ari@fix.test", password: "admin-pass-123" };
const SAVER = { id: "usr_fix_saver", name: "Sam Saver", email: "sam@fix.test" };
const TOKENS = { member: "fix-member-token", admin: "fix-admin-token", saver: "fix-saver-token" };
const LISTING_ID = "c-ts-fix1";
const SHARE_ID = "fixshare1234";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function csrfFor(key) {
  return sha256(`csrf:${TOKENS[key]}`).slice(0, 32);
}

function account(base, role) {
  const salt = crypto.randomBytes(16).toString("hex");
  const password = base.password || "fix-pass-123";
  return {
    ...base,
    role: role || "user",
    salt,
    hash: crypto.scryptSync(password, salt, 64).toString("hex"),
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

let child;
let output = "";
let dataDir = "";
let base = "";

function readDB() {
  return JSON.parse(fs.readFileSync(path.join(dataDir, "db.json"), "utf8"));
}

function backupFiles() {
  const dir = path.join(dataDir, "backups");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => /^db-.*\.json$/.test(name)).sort().reverse();
}

async function api(method, pathname, who, body, headers = {}) {
  const finalHeaders = { ...headers };
  if (who) finalHeaders.Cookie = `ts_session=${TOKENS[who]}`;
  if (who) finalHeaders["X-CSRF-Token"] = csrfFor(who);
  if (method !== "GET" && method !== "HEAD" && !finalHeaders.Authorization) finalHeaders["X-Requested-With"] = "telestore";
  let payload;
  if (body !== undefined) {
    finalHeaders["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${base}${pathname}`, { method, headers: finalHeaders, body: payload });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (error) { data = null; }
  return { status: res.status, data, text, headers: res.headers };
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-security-fixes-"));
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
  const vapid = ensureVapidKeys();
  const seed = {
    users: [account(MEMBER), account(SAVER), account(ADMIN, "admin")],
    sessions: [
      session("ses_fix_m", "member", MEMBER.id),
      session("ses_fix_a", "admin", ADMIN.id),
      session("ses_fix_s", "saver", SAVER.id)
    ],
    saved: [
      { userId: MEMBER.id, extId: "polaris", addedAt: nowMs },
      { userId: SAVER.id, extId: LISTING_ID, addedAt: nowMs }
    ],
    telegramConnected: [
      { userId: MEMBER.id, tgId: "9001", extId: "polaris", connectedAt: now, source: "bot" },
      { userId: SAVER.id, tgId: "9002", extId: LISTING_ID, connectedAt: now, source: "bot" }
    ],
    submissions: [{
      userId: MEMBER.id,
      builderName: MEMBER.name,
      builderEmail: MEMBER.email,
      name: "Fix Bot",
      category: "productivity",
      pitch: "A listing used by the security fix tests.",
      link: "https://t.me/fixbot",
      email: MEMBER.email,
      privacy: "https://teleforge.com/privacy.html",
      worksIn: ["Chats"],
      notes: "",
      checklist: [],
      methods: [],
      clients: [],
      media: [],
      ref: "TS-FIX1",
      status: "approved",
      reviewNote: "",
      createdAt: now,
      reviewedAt: now,
      scan: null
    }],
    published: [{
      id: LISTING_ID,
      ref: "TS-FIX1",
      name: "Fix Bot",
      category: "productivity",
      pitch: "A listing used by the security fix tests.",
      link: "https://t.me/fixbot",
      privacy: "https://teleforge.com/privacy.html",
      worksIn: ["Chats"],
      media: [],
      publishedAt: now
    }],
    reviews: [
      { id: "rev_member_polaris", extId: "polaris", userId: MEMBER.id, author: MEMBER.name, rating: 5, text: "Seed review", createdAt: now, updatedAt: null },
      { id: "rev_saver_listing", extId: LISTING_ID, userId: SAVER.id, author: SAVER.name, rating: 4, text: "Saver review on listing", createdAt: now, updatedAt: null }
    ],
    questions: [
      { id: "q_member_polaris", extId: "polaris", userId: MEMBER.id, name: MEMBER.name, text: "Member question on polaris", createdAt: now, answer: null },
      { id: "q_saver_listing", extId: LISTING_ID, userId: SAVER.id, name: SAVER.name, text: "Question on member listing for cleanup", createdAt: now, answer: null }
    ],
    listingFeedback: [
      { id: "fdb_member", extId: "polaris", kind: "broken", note: "Member note", userId: MEMBER.id, userName: MEMBER.name, createdAt: now },
      { id: "fdb_saver_listing", extId: LISTING_ID, kind: "broken", note: "Saver note on listing", userId: SAVER.id, userName: SAVER.name, createdAt: now }
    ],
    collections: [{ id: "col_member", userId: MEMBER.id, name: "Private collection", shareId: SHARE_ID, extIds: ["polaris"], createdAt: now, updatedAt: now }],
    builderProfiles: [{ userId: MEMBER.id, bio: "Private bio", updatedAt: now }],
    contentReports: [
      { id: "cr_member", targetType: "review", targetId: "rev_saver_listing", extId: LISTING_ID, reporterId: MEMBER.id, reporterName: MEMBER.name, note: "Report by member", createdAt: now, status: "open" },
      { id: "cr_saver", targetType: "review", targetId: "rev_member_polaris", extId: "polaris", reporterId: SAVER.id, reporterName: SAVER.name, note: "Report on member review", createdAt: now, status: "open" }
    ],
    listingEdits: [{ id: "edit_member", userId: MEMBER.id, listingId: LISTING_ID, ref: "TS-FIX1", status: "pending", proposed: {}, createdAt: now }],
    follows: [{ userId: SAVER.id, builderId: MEMBER.id, createdAt: now }],
    adminLog: [],
    media: [],
    vapid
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
      TRUST_PROXY: "",
      GEMINI_API_KEY: "",
      AI_REVIEW_API_KEY: "",
      MAIL_HOST: "",
      TELEGRAM_BOT_TOKEN: "",
      TELEGRAM_BOT: "",
      TELEGRAM_WEBHOOK_SECRET: "",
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
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test("reviewer email is hidden from public compatibility data but kept for admins", async () => {
  let res = await api("POST", "/api/admin/compat/check", "admin", { id: LISTING_ID, clients: { "Telegram Web A": "works" }, note: "Public check" });
  assert.equal(res.status, 200, res.text);

  res = await api("GET", "/api/extensions");
  assert.equal(res.status, 200);
  assert.ok(!res.text.includes(ADMIN.email), "public extensions must not include the reviewer email");
  const live = res.data.extensions.find((item) => item.id === LISTING_ID);
  assert.equal(live.compat.checkedBy, "TeleForge reviewer");
  assert.equal(live.compat.history[0].checkedBy, "TeleForge reviewer");

  res = await api("GET", "/api/compat");
  assert.equal(res.status, 200);
  assert.ok(!res.text.includes(ADMIN.email), "public compatibility watch must not include the reviewer email");

  res = await api("GET", "/api/admin/submissions", "admin");
  assert.equal(res.status, 200);
  const adminListing = res.data.compat.listings.find((item) => item.id === LISTING_ID);
  assert.equal(adminListing.checkedBy, ADMIN.email, "admins still see who checked the listing");
  assert.equal(adminListing.history[0].checkedBy, ADMIN.email);
});

test("push subscribe refuses unknown and local endpoints without the test flag", async () => {
  const clientKeys = crypto.createECDH("prime256v1");
  clientKeys.generateKeys();
  const keys = {
    p256dh: clientKeys.getPublicKey().toString("base64url"),
    auth: crypto.randomBytes(16).toString("base64url")
  };
  let res = await api("POST", "/api/me/push/subscribe", "member", { subscription: { endpoint: "https://evil.example/push", keys } });
  assert.equal(res.status, 400, res.text);
  res = await api("POST", "/api/me/push/subscribe", "member", { subscription: { endpoint: "http://127.0.0.1:9999/push", keys } });
  assert.equal(res.status, 400, res.text);
});

test("hidden reviews and answers cannot be changed until a moderator restores them", async () => {
  let res = await api("POST", "/api/admin/community/moderate", "admin", { targetType: "review", targetId: "rev_member_polaris", action: "hide", note: "Hidden for test" });
  assert.equal(res.status, 200, res.text);
  res = await api("POST", "/api/extensions/polaris/reviews", "member", { rating: 3, text: "Trying to edit a hidden review." });
  assert.equal(res.status, 403, res.text);
  res = await api("GET", "/api/extensions/polaris/reviews");
  assert.ok(!res.data.reviews.some((row) => row.id === "rev_member_polaris"), "a hidden review stays hidden after an edit try");

  res = await api("POST", "/api/admin/community/moderate", "admin", { targetType: "review", targetId: "rev_member_polaris", action: "restore" });
  assert.equal(res.status, 200, res.text);
  res = await api("POST", "/api/extensions/polaris/reviews", "member", { rating: 4, text: "Updated after a moderator restored it." });
  assert.equal(res.status, 201, res.text);
  res = await api("GET", "/api/extensions/polaris/reviews");
  assert.ok(res.data.reviews.some((row) => row.text === "Updated after a moderator restored it."));

  res = await api("POST", "/api/me/questions/q_saver_listing/answer", "member", { text: "First answer." });
  assert.equal(res.status, 200, res.text);
  res = await api("POST", "/api/admin/community/moderate", "admin", { targetType: "answer", targetId: "q_saver_listing", action: "remove", note: "Removed for test" });
  assert.equal(res.status, 200, res.text);
  res = await api("POST", "/api/me/questions/q_saver_listing/answer", "member", { text: "Trying to replace a removed answer." });
  assert.equal(res.status, 403, res.text);
  res = await api("GET", `/api/extensions/${LISTING_ID}/questions`);
  assert.equal(res.data.questions.find((row) => row.id === "q_saver_listing").answer, null);

  res = await api("POST", "/api/admin/community/moderate", "admin", { targetType: "answer", targetId: "q_saver_listing", action: "restore" });
  assert.equal(res.status, 200, res.text);
  res = await api("POST", "/api/me/questions/q_saver_listing/answer", "member", { text: "Answer after restore." });
  assert.equal(res.status, 200, res.text);
});

test("restore always keeps a backup and keeps the VAPID keys for existing push devices", async () => {
  const beforeDB = readDB();
  const backupsBefore = backupFiles().length;
  const backup = JSON.parse(JSON.stringify(beforeDB));
  delete backup.vapid;
  backup.published[0].pitch = "Restored pitch marker";
  let res = await api("POST", "/api/admin/restore", "admin", { backup, confirmPassword: ADMIN.password });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.restored.live, 1);

  const afterDB = readDB();
  assert.equal(afterDB.published[0].pitch, "Restored pitch marker");
  assert.equal(afterDB.vapid.publicKey, beforeDB.vapid.publicKey, "the VAPID public key must survive restore");
  assert.equal(afterDB.vapid.jwk.d, beforeDB.vapid.jwk.d, "the VAPID private key must survive restore");
  const backupsAfter = backupFiles();
  assert.ok(backupsAfter.length >= backupsBefore + 1, "restore must write a backup even when the rolling timer is not due");
  const storedNewest = fs.readFileSync(path.join(dataDir, "backups", backupsAfter[0]), "utf8");
  assert.ok(storedNewest.startsWith("TFENC1:"), "rolling backups must be encrypted at rest");
  const newest = JSON.parse(backupCrypto.decryptBackupText(storedNewest, dataDir));
  assert.notEqual(newest.published[0].pitch, "Restored pitch marker", "the newest backup holds the database replaced by restore");
});

test("account deletion removes uploads, collections, profile, community posts, and related rows", async () => {
  const uploaded = await api("POST", "/api/media/upload", "member", { mimeType: "image/png", dataBase64: PNG.toString("base64") });
  assert.equal(uploaded.status, 201, uploaded.text);
  const mediaFile = String(uploaded.data.url || "").split("/").pop();
  assert.match(mediaFile, /\.png$/);
  const mediaDir = path.join(dataDir, "media");
  assert.equal(fs.existsSync(path.join(mediaDir, mediaFile)), true);
  const snapshotDir = path.join(dataDir, "backups", "media", "media-20260101T000000000Z-999");
  fs.mkdirSync(snapshotDir, { recursive: true });
  fs.copyFileSync(path.join(mediaDir, mediaFile), path.join(snapshotDir, mediaFile));

  const res = await api("POST", "/api/auth/delete", "member", { confirm: true, currentPassword: MEMBER.password });
  assert.equal(res.status, 200, res.text);

  const db = readDB();
  assert.ok(!db.users.some((row) => row.id === MEMBER.id));
  assert.ok(!db.published.some((row) => row.id === LISTING_ID));
  assert.ok(!(db.collections || []).some((row) => row.userId === MEMBER.id));
  assert.ok(!(db.builderProfiles || []).some((row) => row.userId === MEMBER.id));
  assert.ok(!(db.reviews || []).some((row) => row.userId === MEMBER.id || row.extId === LISTING_ID));
  assert.ok(!(db.questions || []).some((row) => row.userId === MEMBER.id || row.extId === LISTING_ID));
  assert.ok(!(db.listingFeedback || []).some((row) => row.userId === MEMBER.id || row.extId === LISTING_ID));
  assert.ok(!(db.listingEdits || []).some((row) => row.userId === MEMBER.id || row.listingId === LISTING_ID));
  assert.ok(!(db.contentReports || []).some((row) => row.reporterId === MEMBER.id || row.targetId === "rev_member_polaris" || row.targetId === "rev_saver_listing"));
  assert.ok(!(db.telegramConnected || []).some((row) => row.userId === MEMBER.id || row.extId === LISTING_ID));
  assert.ok(!(db.follows || []).some((row) => row.userId === MEMBER.id || row.builderId === MEMBER.id));
  assert.ok(!(db.media || []).some((row) => row.filename === mediaFile));
  assert.equal(fs.existsSync(path.join(mediaDir, mediaFile)), false, "the uploaded file must leave the live media folder");
  assert.equal(fs.existsSync(path.join(snapshotDir, mediaFile)), false, "the uploaded file must leave rolling media backups");

  const collectionRes = await api("GET", `/api/collections/${SHARE_ID}`);
  assert.equal(collectionRes.status, 404);
});

test("push notification clicks resolve hash links against the site root", async () => {
  const code = fs.readFileSync(path.join(ROOT, "files", "sw.js"), "utf8");
  let clickHandler = null;
  const opened = [];
  const self = {
    location: new URL("https://example.test/sw.js"),
    addEventListener(type, handler) { if (type === "notificationclick") clickHandler = handler; },
    skipWaiting() {},
    clients: {
      claim() { return Promise.resolve(); },
      matchAll() { return Promise.resolve([]); },
      openWindow(url) { opened.push(url); return Promise.resolve(); }
    },
    registration: {}
  };
  vm.runInNewContext(code, { self, URL, Promise });
  assert.equal(typeof clickHandler, "function");
  const click = (url) => {
    let wait = null;
    clickHandler({
      notification: { close() {}, data: { url } },
      waitUntil(promise) { wait = promise; }
    });
    return wait;
  };
  await click("#library");
  assert.equal(opened[0], "https://example.test/#library");
  await click("https://evil.example/phish");
  assert.equal(opened[1], "https://example.test/");
});
