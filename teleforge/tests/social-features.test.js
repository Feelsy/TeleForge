"use strict";
/*
 * Focused tests for the community routes added with social.js:
 * reviews, collections, multi-connect, release notes, questions, and CSV download.
 * No browser is needed. One temporary server runs for the whole file.
 *
 * Run with: node --test tests/social-features.test.js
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
const MEMBER = { id: "usr_social_member", name: "Maya Builder", email: "maya@social.test" };
const SAVER = { id: "usr_social_saver", name: "Sam Saver", email: "sam@social.test" };
const TOKENS = { member: "social-member-token", saver: "social-saver-token" };
const WEBHOOK_SECRET = "social-hook-secret";
const LISTING_ID = "c-ts-social1";

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function csrfFor(key) {
  return sha256(`csrf:${TOKENS[key]}`).slice(0, 32);
}

function account(base) {
  const salt = crypto.randomBytes(16).toString("hex");
  return {
    ...base,
    role: "user",
    salt,
    hash: crypto.scryptSync("social-pass-123", salt, 64).toString("hex"),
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

async function api(method, pathname, who, body, headers = {}) {
  const finalHeaders = { ...headers };
  if (who) finalHeaders.Cookie = `ts_session=${TOKENS[who]}`;
  if (who) finalHeaders["X-CSRF-Token"] = csrfFor(who);
  if (method !== "GET" && method !== "HEAD") finalHeaders["X-Requested-With"] = "telestore";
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
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-social-"));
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
    users: [account(MEMBER), account(SAVER)],
    sessions: [session("ses_social_m", "member", MEMBER.id), session("ses_social_s", "saver", SAVER.id)],
    saved: [
      { userId: MEMBER.id, extId: "polaris", addedAt: nowMs },
      { userId: SAVER.id, extId: LISTING_ID, addedAt: nowMs }
    ],
    telegramConnected: [
      { userId: MEMBER.id, tgId: "9001", extId: "polaris", connectedAt: now, source: "bot" }
    ],
    submissions: [{
      ref: "TS-SOCIAL1",
      userId: MEMBER.id,
      builderName: MEMBER.name,
      builderEmail: MEMBER.email,
      name: "Social Bot",
      category: "productivity",
      pitch: "A small listing for the community route tests.",
      link: "https://t.me/socialbot",
      email: MEMBER.email,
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
      ref: "TS-SOCIAL1",
      name: "Social Bot",
      category: "productivity",
      pitch: "A small listing for the community route tests.",
      link: "https://t.me/socialbot",
      privacy: "https://teleforge.com/privacy.html",
      worksIn: ["Chats"],
      media: [],
      publishedAt: now
    }],
    media: [],
    adminLog: []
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
      TELEGRAM_BOT_TOKEN: "123456:socialtesttoken",
      TELEGRAM_BOT: "SocialTestBot",
      TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
      TELEGRAM_API_BASE: "http://127.0.0.1:9"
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

test("reviews need a Telegram connect, then save once per account", async () => {
  let res = await api("POST", "/api/extensions/dayline/reviews", "member", { rating: 5, text: "Not connected yet." });
  assert.equal(res.status, 403, "a listing that is not connected cannot be reviewed");

  res = await api("POST", "/api/extensions/polaris/reviews", "member", { rating: 5, text: "Clear thread briefs." });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.data.count, 1);
  assert.equal(res.data.average, 5);

  res = await api("POST", "/api/extensions/polaris/reviews", "member", { rating: 4, text: "Still good after a week." });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.data.count, 1, "a second review replaces the first");
  assert.equal(res.data.average, 4);

  res = await api("GET", "/api/extensions/polaris/reviews");
  assert.equal(res.status, 200);
  assert.equal(res.data.reviews.length, 1);
  assert.equal(res.data.reviews[0].rating, 4);
  assert.equal(res.data.reviews[0].text, "Still good after a week.");
  assert.equal(res.data.reviews[0].author, MEMBER.name);
});

test("collections create, add a saved listing, share, and refuse other accounts", async () => {
  let res = await api("POST", "/api/me/collections", "member", { name: "Support team" });
  assert.equal(res.status, 201, res.text);
  const collection = res.data.collections[0];
  assert.equal(collection.name, "Support team");
  assert.ok(collection.shareId, "the collection has a share id");

  res = await api("PATCH", `/api/me/collections/${collection.id}`, "member", { add: "polaris" });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.data.collections[0].extIds, ["polaris"]);

  res = await api("PATCH", `/api/me/collections/${collection.id}`, "member", { add: "dayline" });
  assert.equal(res.status, 400, "an unsaved listing cannot join a collection");

  res = await api("GET", `/api/collections/${collection.shareId}`);
  assert.equal(res.status, 200);
  assert.equal(res.data.collection.name, "Support team");
  assert.equal(res.data.collection.ownerName, MEMBER.name);
  assert.deepEqual(res.data.collection.extIds, ["polaris"]);

  res = await api("GET", "/api/collections/unknown-share");
  assert.equal(res.status, 404);

  res = await api("DELETE", `/api/me/collections/${collection.id}`, "saver");
  assert.equal(res.status, 404, "another account cannot delete the collection");
});

test("multi-connect link connects several saved listings in one Telegram start", async () => {
  let res = await api("POST", "/api/me/telegram/multi", "member", { extIds: ["polaris", LISTING_ID] });
  assert.equal(res.status, 200, res.text);
  assert.match(res.data.url, /^https:\/\/t\.me\/SocialTestBot\?start=multi_/);
  assert.deepEqual(res.data.extIds, ["polaris", LISTING_ID]);
  const ticket = res.data.ticket;
  assert.ok(readDB().telegramTickets.some((row) => row.ticket === ticket && row.extIds.length === 2));

  res = await api("POST", "/api/telegram/webhook", null, {
    update_id: 501,
    message: {
      chat: { id: 778899 },
      from: { id: 778899, first_name: "Tara", username: "tarasocial" },
      text: `/start multi_${ticket}`
    }
  }, { "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET });
  assert.equal(res.status, 200, res.text);

  const db = readDB();
  assert.ok(db.telegramLinks.some((row) => row.tgId === "778899" && row.userId === MEMBER.id), "the Telegram account is linked");
  assert.ok(db.telegramConnected.some((row) => row.tgId === "778899" && row.extId === "polaris"), "the first listing is connected");
  assert.ok(db.telegramConnected.some((row) => row.tgId === "778899" && row.extId === LISTING_ID), "the second listing is connected");
  assert.ok(!db.telegramTickets.some((row) => row.ticket === ticket), "the ticket works once");
});

test("release notes are builder-only, public, and notify savers", async () => {
  let res = await api("POST", `/api/me/listings/${LISTING_ID}/releases`, "saver", { version: "1.1.0", title: "Not mine", notes: "Another account cannot post here." });
  assert.equal(res.status, 403);

  res = await api("POST", `/api/me/listings/${LISTING_ID}/releases`, "member", { version: "bad", title: "Bad version", notes: "Version must look like 1.1.0." });
  assert.equal(res.status, 400);

  res = await api("POST", `/api/me/listings/${LISTING_ID}/releases`, "member", { version: "1.1.0", title: "Group mode", notes: "Works in groups and channels now." });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.data.releases[0].version, "1.1.0");
  assert.ok(res.data.notified >= 1, "accounts that saved the listing get a notice");

  res = await api("GET", "/api/extensions");
  assert.equal(res.status, 200);
  const listing = res.data.extensions.find((item) => item.id === LISTING_ID);
  assert.equal(listing.releases[0].title, "Group mode");

  res = await api("GET", "/api/me/notifications", "saver");
  assert.equal(res.status, 200);
  assert.match(res.data.notifications[0].title, /Social Bot 1\.1\.0 is out/);
});

test("questions accept guest posts and only the builder or a reviewer answers", async () => {
  let res = await api("POST", `/api/extensions/${LISTING_ID}/questions`, null, { text: "Does this work in large groups?", name: "Guest Visitor" });
  assert.equal(res.status, 201, res.text);
  const questionId = res.data.question.id;
  assert.equal(res.data.question.name, "Guest Visitor");
  assert.equal(res.data.question.answer, null);

  res = await api("POST", "/api/extensions/dayline/questions", null, { text: "Short" });
  assert.equal(res.status, 400, "a question needs at least 10 characters");

  res = await api("POST", `/api/me/questions/${questionId}/answer`, "saver", { text: "Not the owner." });
  assert.equal(res.status, 403);

  res = await api("POST", `/api/me/questions/${questionId}/answer`, "member", { text: "Yes, it works in groups of any size." });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.question.answer.text, "Yes, it works in groups of any size.");
  assert.equal(res.data.question.answer.by, MEMBER.name);

  res = await api("GET", `/api/extensions/${LISTING_ID}/questions`);
  assert.equal(res.status, 200);
  assert.equal(res.data.questions[0].answer.text, "Yes, it works in groups of any size.");
});

test("statistics CSV downloads daily rows for the signed-in builder", async () => {
  let res = await api("GET", "/api/me/stats.csv", null);
  assert.equal(res.status, 401, "the CSV needs a signed-in account");

  res = await api("GET", "/api/me/stats", "member");
  assert.equal(res.status, 200);
  assert.ok(res.data.listings[0].daily.some((day) => day.connects >= 1), "the connect from this test is counted today");

  res = await api("GET", "/api/me/stats.csv", "member");
  assert.equal(res.status, 200, res.text);
  assert.match(res.headers.get("content-type") || "", /text\/csv/);
  assert.match(res.headers.get("content-disposition") || "", /attachment; filename="teleforge-statistics\.csv"/);
  const lines = res.text.trim().split("\n");
  assert.equal(lines[0], "listing,id,date,views,adds,connects");
  assert.ok(lines.some((line) => line.startsWith(`"Social Bot",${LISTING_ID},`)), "the live listing has daily rows");
});
