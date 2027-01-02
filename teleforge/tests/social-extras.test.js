"use strict";
/*
 * Tests for the second community batch: alert settings, follows, listing edits,
 * bot ownership checks, builder API tokens, moderation, share previews, and Web Push.
 * No browser is needed. One temporary server and two small stub servers run for the file.
 *
 * Run with: node --test tests/social-extras.test.js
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

const ROOT = path.resolve(__dirname, "..");
const MEMBER = { id: "usr_social_member", name: "Maya Builder", email: "maya@social.test" };
const SAVER = { id: "usr_social_saver", name: "Sam Saver", email: "sam@social.test" };
const ADMIN = { id: "usr_social_admin", name: "Rae Reviewer", email: "rae@social.test" };
const TOKENS = { member: "social-member-token", saver: "social-saver-token", admin: "social-admin-token" };
const WEBHOOK_SECRET = "social-hook-secret";
const LISTING_ID = "c-ts-social1";
const GOOD_TOKEN = "123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const MISMATCH_TOKEN = "123456:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const BAD_TOKEN = "123456:CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";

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
    role: role || "user",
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

function startStub(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

function stopStub(server) {
  return new Promise((resolve) => {
    if (!server) { resolve(); return; }
    server.close(() => resolve());
    if (typeof server.closeAllConnections === "function") server.closeAllConnections();
  });
}

function readBody(buffer) {
  return new Promise((resolve) => {
    const chunks = [];
    buffer.on("data", (chunk) => chunks.push(chunk));
    buffer.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

let child;
let output = "";
let dataDir = "";
let base = "";
let telegramStub = null;
let pushStub = null;
let pushRequests = [];

function readDB() {
  return JSON.parse(fs.readFileSync(path.join(dataDir, "db.json"), "utf8"));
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

function submission(overrides) {
  const now = new Date().toISOString();
  return {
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
    scan: null,
    ...overrides
  };
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-social-extras-"));
  telegramStub = await startStub(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    await readBody(req);
    res.setHeader("Content-Type", "application/json");
    if (url.pathname.endsWith(`/bot${GOOD_TOKEN}/getMe`)) {
      res.end(JSON.stringify({ ok: true, result: { id: 1, username: "SocialBot", first_name: "Social", last_name: "Bot" } }));
      return;
    }
    if (url.pathname.endsWith(`/bot${MISMATCH_TOKEN}/getMe`)) {
      res.end(JSON.stringify({ ok: true, result: { id: 2, username: "OtherBot", first_name: "Other" } }));
      return;
    }
    res.statusCode = 401;
    res.end(JSON.stringify({ ok: false, description: "Unauthorized" }));
  });
  pushStub = await startStub(async (req, res) => {
    const body = await readBody(req);
    pushRequests.push({ url: req.url, headers: req.headers, body });
    res.statusCode = 201;
    res.end("");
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
    users: [account(MEMBER), account(SAVER), account(ADMIN, "admin")],
    sessions: [
      session("ses_social_m", "member", MEMBER.id),
      session("ses_social_s", "saver", SAVER.id),
      session("ses_social_a", "admin", ADMIN.id)
    ],
    saved: [
      { userId: MEMBER.id, extId: "polaris", addedAt: nowMs },
      { userId: SAVER.id, extId: LISTING_ID, addedAt: nowMs }
    ],
    telegramConnected: [
      { userId: MEMBER.id, tgId: "9001", extId: "polaris", connectedAt: now, source: "bot" }
    ],
    submissions: [
      submission({ ref: "TS-SOCIAL1" }),
      submission({ ref: "TS-SOCIAL2", name: "Second Bot", link: "https://t.me/secondbot", pitch: "Another small listing for follow alerts.", status: "pending", reviewedAt: null })
    ],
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
      TELEGRAM_API_BASE: `http://127.0.0.1:${telegramStub.port}`,
      TELEFORGE_ALLOW_LOCAL_PUSH: "1"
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
  await stopStub(telegramStub && telegramStub.server);
  await stopStub(pushStub && pushStub.server);
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test("notification settings save per account", async () => {
  let res = await api("GET", "/api/me/notification-settings", "member");
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.settings, { updates: true, questions: true, decisions: true });

  res = await api("PUT", "/api/me/notification-settings", "member", { updates: false, questions: true, decisions: false });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.data.settings, { updates: false, questions: true, decisions: false });
  assert.deepEqual(readDB().users.find((user) => user.id === MEMBER.id).notifyPrefs, { updates: false, questions: true, decisions: false });

  res = await api("GET", "/api/me", "saver");
  assert.equal(res.status, 200);
  assert.deepEqual(res.data.notifySettings, { updates: true, questions: true, decisions: true }, "each account keeps its own settings");

  res = await api("PUT", "/api/me/notification-settings", "member", { updates: true, questions: true, decisions: true });
  assert.equal(res.status, 200);

  res = await api("GET", "/api/me/notification-settings", null);
  assert.equal(res.status, 401);
});

test("follow a builder and hear about a new live listing", async () => {
  let res = await api("POST", `/api/me/builders/${MEMBER.id}/follow`, "member");
  assert.equal(res.status, 400, "a builder cannot follow their own page");

  res = await api("POST", `/api/me/builders/${MEMBER.id}/follow`, "saver");
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.following, true);
  assert.equal(res.data.followers, 1);

  res = await api("GET", `/api/builders/${MEMBER.id}`, "saver");
  assert.equal(res.status, 200);
  assert.equal(res.data.builder.followers, 1);
  assert.equal(res.data.following, true);

  res = await api("POST", "/api/admin/submissions/TS-SOCIAL2/review", "admin", { action: "approve", note: "Looks good." });
  assert.equal(res.status, 200, res.text);

  res = await api("GET", "/api/me/notifications", "saver");
  assert.equal(res.status, 200);
  assert.ok(res.data.notifications.some((item) => item.title === "Second Bot is live"), "a follower hears about the new listing");
  assert.ok(res.data.notifications.some((item) => item.kind === "builder" && item.href === "#/extension/c-ts-social2"));

  res = await api("DELETE", `/api/me/builders/${MEMBER.id}/follow`, "saver");
  assert.equal(res.status, 200);
  assert.equal(res.data.following, false);
  assert.equal(res.data.followers, 0);
});

test("listing edits wait for review with a scan and engine report, then go live", async () => {
  let res = await api("POST", `/api/me/listings/${LISTING_ID}/edit`, "saver", { pitch: "Not my listing at all." });
  assert.equal(res.status, 403);

  res = await api("POST", `/api/me/listings/${LISTING_ID}/edit`, "member", { pitch: "A better pitch for the listing." });
  assert.equal(res.status, 201, res.text);
  const edit = res.data.edit;
  assert.equal(edit.status, "pending");
  assert.equal(edit.proposed.pitch, "A better pitch for the listing.");
  assert.ok(edit.scan && ["passed", "warning", "blocked"].includes(edit.scan.status), "the scan ran on the new text");
  assert.ok(edit.engine && Number(edit.engine.score) > 0, "the review engine ran again");
  assert.equal(readDB().published.find((pub) => pub.id === LISTING_ID).pitch, "A small listing for the community route tests.", "the live listing waits until approval");

  res = await api("POST", `/api/me/listings/${LISTING_ID}/edit`, "member", { pitch: "A second edit while the first waits." });
  assert.equal(res.status, 409);

  res = await api("GET", "/api/admin/submissions", "admin");
  assert.equal(res.status, 200);
  const queued = res.data.submissions.find((item) => item.ref === edit.ref);
  assert.equal(queued.kind, "edit");
  assert.equal(queued.proposed.pitch, "A better pitch for the listing.");
  assert.equal(queued.previous.pitch, "A small listing for the community route tests.");
  assert.ok(queued.engine && queued.scan);

  res = await api("POST", `/api/admin/submissions/${edit.ref}/review`, "admin", { action: "changes", note: "Use a shorter pitch." });
  assert.equal(res.status, 200, res.text);
  res = await api("GET", "/api/me/notifications", "member");
  assert.ok(res.data.notifications.some((item) => item.title === "Changes asked for your listing edit" && /shorter pitch/.test(item.body)));

  res = await api("POST", `/api/me/listings/${LISTING_ID}/edit`, "member", { pitch: "Short pitch, still clear." });
  assert.equal(res.status, 201, res.text);
  const secondEdit = res.data.edit;
  res = await api("POST", `/api/admin/submissions/${secondEdit.ref}/review`, "admin", { action: "approve", note: "Pitch is clear." });
  assert.equal(res.status, 200, res.text);

  res = await api("GET", "/api/extensions");
  const live = res.data.extensions.find((item) => item.id === LISTING_ID);
  assert.equal(live.pitch, "Short pitch, still clear.");
  assert.equal(live.name, "Social Bot", "other fields stay the same");
  assert.ok((await api("GET", "/api/me/notifications", "member")).data.notifications.some((item) => item.title === "Listing edit approved"));
});

test("bot ownership check reads getMe once and does not save the token", async () => {
  let res = await api("POST", `/api/me/listings/${LISTING_ID}/verify-bot`, "saver", { token: GOOD_TOKEN });
  assert.equal(res.status, 403);

  res = await api("POST", `/api/me/listings/${LISTING_ID}/verify-bot`, "member", { token: "not-a-token" });
  assert.equal(res.status, 400);

  res = await api("POST", `/api/me/listings/${LISTING_ID}/verify-bot`, "member", { token: BAD_TOKEN });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /rejected that token/i);

  res = await api("POST", `/api/me/listings/${LISTING_ID}/verify-bot`, "member", { token: MISMATCH_TOKEN });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /@OtherBot/);

  res = await api("POST", `/api/me/listings/${LISTING_ID}/verify-bot`, "member", { token: GOOD_TOKEN });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.botVerified.username, "SocialBot");

  res = await api("GET", "/api/extensions");
  const live = res.data.extensions.find((item) => item.id === LISTING_ID);
  assert.equal(live.verified, true);
  assert.equal(live.botVerified.username, "SocialBot");

  const dbText = fs.readFileSync(path.join(dataDir, "db.json"), "utf8");
  assert.ok(!dbText.includes(GOOD_TOKEN), "the bot token is never saved");
});

test("builder API token posts releases, reads questions, and stops after revoke", async () => {
  let res = await api("GET", "/api/me/api-token", "member");
  assert.equal(res.status, 200);
  assert.equal(res.data.hasToken, false);

  res = await api("POST", "/api/me/api-token", "member", {});
  assert.equal(res.status, 201, res.text);
  const token = res.data.token;
  assert.match(token, /^tf_[a-f0-9]{48}$/);

  res = await api("GET", "/api/me/api-token", "member");
  assert.equal(res.data.hasToken, true);
  assert.ok(!("token" in res.data), "the plain token is shown once");

  res = await api("POST", `/api/extensions/${LISTING_ID}/questions`, null, { text: "Can a script answer this question?", name: "Script Tester" });
  assert.equal(res.status, 201, res.text);
  const questionId = res.data.question.id;

  res = await api("GET", "/api/builder/questions", null, undefined, { Authorization: `Bearer ${token}` });
  assert.equal(res.status, 200, res.text);
  assert.ok(res.data.questions.some((item) => item.id === questionId && item.listingId === LISTING_ID));

  res = await api("POST", "/api/builder/releases", null, { listingId: LISTING_ID, version: "2.0.0", title: "Script release", notes: "Posted from a deploy script." }, { Authorization: `Bearer ${token}` });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.data.releases[0].version, "2.0.0");
  assert.ok(res.data.notified >= 1);

  res = await api("POST", `/api/builder/questions/${questionId}/answer`, null, { text: "Yes, the API can answer it." }, { Authorization: `Bearer ${token}` });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.question.answer.text, "Yes, the API can answer it.");

  res = await api("POST", "/api/builder/releases", null, { listingId: LISTING_ID, version: "2.0.1", title: "No token", notes: "Should fail." });
  assert.equal(res.status, 401);

  res = await api("DELETE", "/api/me/api-token", "member");
  assert.equal(res.status, 200);
  assert.equal(res.data.hasToken, false);

  res = await api("GET", "/api/builder/questions", null, undefined, { Authorization: `Bearer ${token}` });
  assert.equal(res.status, 401, "a revoked token stops working");
});

test("moderation hides, removes, and restores reviews, questions, answers, and votes", async () => {
  let res = await api("POST", "/api/extensions/polaris/reviews", "member", { rating: 5, text: "Good thread briefs." });
  assert.equal(res.status, 201, res.text);
  const reviewId = res.data.reviews[0].id;

  res = await api("POST", "/api/extensions/polaris/reports", "saver", { targetType: "review", targetId: reviewId, note: "Looks like spam." });
  assert.equal(res.status, 201, res.text);

  res = await api("GET", "/api/admin/community", "saver");
  assert.equal(res.status, 403);

  res = await api("GET", "/api/admin/community", "admin");
  assert.equal(res.status, 200);
  assert.equal(res.data.counts.openReports, 1);
  assert.equal(res.data.reports[0].note, "Looks like spam.");

  res = await api("POST", "/api/admin/community/moderate", "admin", { targetType: "review", targetId: reviewId, action: "hide", note: "Spam text removed from view." });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.counts.openReports, 0, "moderating closes the open report");
  assert.equal(res.data.reviews.find((row) => row.id === reviewId).status, "hidden");

  res = await api("GET", "/api/extensions/polaris/reviews");
  assert.equal(res.data.count, 0);
  assert.equal(res.data.reviews.length, 0);

  res = await api("GET", "/api/me/notifications", "member");
  assert.ok(res.data.notifications.some((item) => item.title === "Your review was hidden" && /Spam text removed from view/.test(item.body)));

  res = await api("POST", "/api/admin/community/moderate", "admin", { targetType: "review", targetId: reviewId, action: "restore" });
  assert.equal(res.status, 200, res.text);
  res = await api("GET", "/api/extensions/polaris/reviews");
  assert.equal(res.data.count, 1);
  assert.equal(res.data.reviews[0].id, reviewId);

  res = await api("POST", `/api/extensions/${LISTING_ID}/questions`, null, { text: "Is the answer moderated too?", name: "Visitor" });
  assert.equal(res.status, 201, res.text);
  const questionId = res.data.question.id;
  res = await api("POST", `/api/me/questions/${questionId}/answer`, "member", { text: "This answer will be removed." });
  assert.equal(res.status, 200, res.text);

  res = await api("POST", "/api/admin/community/moderate", "admin", { targetType: "answer", targetId: questionId, action: "remove", note: "Wrong answer." });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.questions.find((row) => row.id === questionId).answer.status, "removed");
  res = await api("GET", `/api/extensions/${LISTING_ID}/questions`);
  assert.equal(res.data.questions.find((row) => row.id === questionId).answer, null, "a removed answer is not public");

  res = await api("POST", "/api/admin/community/moderate", "admin", { targetType: "question", targetId: questionId, action: "remove", note: "Question removed." });
  assert.equal(res.status, 200, res.text);
  res = await api("GET", `/api/extensions/${LISTING_ID}/questions`);
  assert.ok(!res.data.questions.some((row) => row.id === questionId));

  res = await api("POST", `/api/extensions/${LISTING_ID}/feedback`, "saver", { kind: "works", note: "" });
  assert.equal(res.status, 201, res.text);
  const worksBefore = res.data.works;
  const vote = (await api("GET", "/api/admin/community", "admin")).data.feedback.find((row) => row.extId === LISTING_ID && row.kind === "works");
  res = await api("POST", "/api/admin/community/moderate", "admin", { targetType: "feedback", targetId: vote.id, action: "hide", note: "Test vote." });
  assert.equal(res.status, 200, res.text);
  res = await api("GET", `/api/extensions/${LISTING_ID}/feedback`);
  assert.equal(res.data.works, worksBefore - 1);
  res = await api("POST", "/api/admin/community/moderate", "admin", { targetType: "feedback", targetId: vote.id, action: "restore" });
  assert.equal(res.status, 200, res.text);
  res = await api("GET", `/api/extensions/${LISTING_ID}/feedback`);
  assert.equal(res.data.works, worksBefore);
});

test("real paths carry share preview tags and redirect to the store view", async () => {
  let res = await api("GET", `/extension/${LISTING_ID}`);
  assert.equal(res.status, 200, res.text);
  assert.match(res.headers.get("content-type") || "", /text\/html/);
  assert.match(res.text, /<meta property="og:title" content="Social Bot — TeleForge">/);
  assert.match(res.text, /<meta property="og:url" content="[^"]*\/extension\/c-ts-social1">/);
  assert.match(res.text, /<meta http-equiv="refresh" content="0; url=\/#\/extension\/c-ts-social1">/);
  assert.match(res.text, /<base href="\/">/, "assets load from the site root on a real path");

  res = await api("GET", `/builder/${MEMBER.id}`);
  assert.equal(res.status, 200);
  assert.match(res.text, /<meta property="og:title" content="Maya Builder — TeleForge builder">/);
  assert.match(res.text, /<meta http-equiv="refresh" content="0; url=\/#\/builder\/usr_social_member">/);

  let created = await api("POST", "/api/me/collections", "member", { name: "Support team" });
  assert.equal(created.status, 201, created.text);
  const collection = created.data.collections[0];
  await api("PATCH", `/api/me/collections/${collection.id}`, "member", { add: "polaris" });
  res = await api("GET", `/collection/${collection.shareId}`);
  assert.equal(res.status, 200);
  assert.match(res.text, /<meta property="og:title" content="Support team — TeleForge">/);
  assert.match(res.text, /1 extension picked by Maya Builder/);

  res = await api("GET", "/extension/not-a-listing");
  assert.equal(res.status, 404);
  res = await api("GET", "/collection/missing-share");
  assert.equal(res.status, 404);
});

test("phone alerts store a subscription and send an encrypted Web Push message", async () => {
  let res = await api("GET", "/api/push/key");
  assert.equal(res.status, 200);
  assert.match(res.data.publicKey, /^[A-Za-z0-9_-]{80,120}$/, "the VAPID public key is an uncompressed P-256 point");

  const clientKeys = crypto.createECDH("prime256v1");
  clientKeys.generateKeys();
  const uaPublic = clientKeys.getPublicKey();
  const authSecret = crypto.randomBytes(16);
  const endpoint = `http://127.0.0.1:${pushStub.port}/push/member`;
  const subscription = {
    endpoint,
    keys: { p256dh: uaPublic.toString("base64url"), auth: authSecret.toString("base64url") }
  };
  res = await api("POST", "/api/me/push/subscribe", "saver", { subscription });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.pushSubscriptions, 1);
  assert.equal(readDB().pushSubscriptions[0].endpoint, endpoint);

  res = await api("POST", `/api/extensions/${LISTING_ID}/questions`, "saver", { text: "Will I get a phone alert for answers?" });
  assert.equal(res.status, 201, res.text);
  const questionId = res.data.question.id;

  pushRequests = [];
  res = await api("POST", `/api/me/questions/${questionId}/answer`, "member", { text: "Yes, you will get a phone alert." });
  assert.equal(res.status, 200, res.text);

  const deadline = Date.now() + 3000;
  while (!pushRequests.length && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.equal(pushRequests.length, 1, "one push message went to the subscribed device");
  const sent = pushRequests[0];
  assert.match(String(sent.headers.authorization || ""), /^vapid t=[^,]+, k=/);
  assert.equal(sent.headers["content-encoding"], "aes128gcm");

  /* Decrypt the message the way a browser push service would (RFC 8188 + RFC 8291). */
  const body = sent.body;
  const salt = body.subarray(0, 16);
  const recordSize = body.readUInt32BE(16);
  assert.equal(recordSize, 4096);
  const idLength = body.readUInt8(20);
  assert.equal(idLength, 65);
  const asPublic = body.subarray(21, 21 + idLength);
  const cipherText = body.subarray(21 + idLength);
  const shared = clientKeys.computeSecret(asPublic);
  const hkdfExpand = (prk, info, length) => {
    const blocks = [];
    let previous = Buffer.alloc(0);
    let counter = 1;
    while (Buffer.concat(blocks).length < length) {
      previous = crypto.createHmac("sha256", prk).update(previous).update(info).update(Buffer.from([counter])).digest();
      blocks.push(previous);
      counter += 1;
    }
    return Buffer.concat(blocks).subarray(0, length);
  };
  const prk1 = crypto.createHmac("sha256", authSecret).update(shared).digest();
  const ikm = hkdfExpand(prk1, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32);
  const prk2 = crypto.createHmac("sha256", salt).update(ikm).digest();
  const cek = hkdfExpand(prk2, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdfExpand(prk2, Buffer.from("Content-Encoding: nonce\0"), 12);
  const tag = cipherText.subarray(cipherText.length - 16);
  const decipher = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(cipherText.subarray(0, cipherText.length - 16)), decipher.final()]);
  assert.equal(plaintext[plaintext.length - 1], 2, "last record delimiter");
  const payload = JSON.parse(plaintext.subarray(0, plaintext.length - 1).toString("utf8"));
  assert.match(payload.title, /got an answer/);
  assert.match(payload.body, /phone alert/);
  assert.equal(payload.url, `#/extension/${LISTING_ID}`);

  /* Turning off the questions alert stops the next push. */
  res = await api("PUT", "/api/me/notification-settings", "saver", { updates: true, questions: false, decisions: true });
  assert.equal(res.status, 200);
  res = await api("POST", `/api/extensions/${LISTING_ID}/questions`, "saver", { text: "No phone alert for this answer, please." });
  assert.equal(res.status, 201, res.text);
  const secondQuestion = res.data.question.id;
  pushRequests = [];
  res = await api("POST", `/api/me/questions/${secondQuestion}/answer`, "member", { text: "This answer stays quiet." });
  assert.equal(res.status, 200, res.text);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(pushRequests.length, 0, "a turned-off alert does not send push");

  res = await api("POST", "/api/me/push/unsubscribe", "saver", { endpoint });
  assert.equal(res.status, 200);
  assert.equal(res.data.pushSubscriptions, 0);
});
