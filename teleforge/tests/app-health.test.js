"use strict";
/*
 * Tests for the app health monitor over HTTP with a real server:
 * public /health, heartbeat, response timing, Telegram link check,
 * database check, scripted user test, error grouping and alerts,
 * install-flow counts, maintenance pause, and the weekly summary.
 *
 * Run with: node --test tests/app-health.test.js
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
const ADMIN = { id: "usr_health_admin", name: "Ada Admin", email: "ada@health.test", password: "admin-pass-123" };
const MEMBER = { id: "usr_health_member", name: "Max Member", email: "max@health.test", password: "member-pass-123" };
const TOKENS = { admin: "health-admin-token", member: "health-member-token" };
const LISTING_ID = "c-health001";
const WEBHOOK_SECRET = "health-webhook-secret";
const BOT_TOKEN = "123456:healthtesttoken";
const ADMIN_TG = "4242";
const MEMBER_TG = "555";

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

let child;
let output = "";
let dataDir = "";
let base = "";
let telegramStub = null;
let telegramCalls = [];
let tgPending = 0;
let tgLastError = "";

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
    payload = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
  }
  const res = await fetch(`${base}${pathname}`, { method, headers, body: payload });
  const buffer = Buffer.from(await res.arrayBuffer());
  let data = null;
  try { data = buffer.length ? JSON.parse(buffer.toString("utf8")) : null; } catch (error) { data = null; }
  return { status: res.status, data, text: buffer.toString("utf8") };
}

async function webhookUpdate(update) {
  return request("POST", "/api/telegram/webhook", {
    headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET, "X-Requested-With": "" },
    body: update
  });
}

function sentMessages() {
  return telegramCalls.filter((call) => call.method === "sendMessage").map((call) => call.body);
}

async function waitFor(predicate, message, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  assert.fail(message);
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-app-health-"));
  telegramStub = await startStub(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch (error) { body = {}; }
    const method = String(req.url || "").split("/").pop();
    telegramCalls.push({ method, body });
    res.setHeader("Content-Type", "application/json");
    if (method === "sendMessage") {
      const keyboard = body.reply_markup && body.reply_markup.inline_keyboard;
      res.end(JSON.stringify({ ok: true, result: { message_id: telegramCalls.length, chat: { id: body.chat_id } } }));
    } else if (method === "getMe") {
      res.end(JSON.stringify({ ok: true, result: { id: 123, is_bot: true, username: "TeleForgeBot", first_name: "TeleForge" } }));
    } else if (method === "getWebhookInfo") {
      res.end(JSON.stringify({
        ok: true,
        result: {
          url: `${base}/api/telegram/webhook`,
          pending_update_count: tgPending,
          last_error_message: tgLastError || undefined,
          last_error_date: tgLastError ? Math.floor(Date.now() / 1000) : undefined
        }
      }));
    } else {
      res.end(JSON.stringify({ ok: true, result: true }));
    }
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
    users: [account(ADMIN, "admin"), account(MEMBER, "user")],
    sessions: [session("ses_health_a", "admin", ADMIN.id), session("ses_health_m", "member", MEMBER.id)],
    published: [{
      id: LISTING_ID,
      ref: "TS-HLTH01",
      ownerId: MEMBER.id,
      name: "Health Helper",
      category: "productivity",
      pitch: "A listing used by the health monitor tests.",
      link: "https://t.me/healthhelperbot",
      privacy: "https://teleforge.com/privacy.html",
      worksIn: ["Chats", "Groups", "Channels"],
      media: [],
      publishedAt: now
    }],
    telegramLinks: [
      { userId: ADMIN.id, tgId: ADMIN_TG, username: "ada", name: "Ada", linkedAt: now },
      { userId: MEMBER.id, tgId: MEMBER_TG, username: "max", name: "Max", linkedAt: now }
    ],
    /* A damaged queue row makes the admin panel route throw a real server error. */
    showcaseRequests: [null],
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
      GEMINI_API_KEY: "",
      AI_REVIEW_API_KEY: "",
      MAIL_HOST: "",
      TELEGRAM_BOT_TOKEN: BOT_TOKEN,
      TELEGRAM_BOT: "TeleForgeBot",
      TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
      TELEGRAM_WEBHOOK_URL: "",
      TELEGRAM_POLLING: "",
      TELEGRAM_API_BASE: `http://127.0.0.1:${telegramStub.port}`,
      TELEFORGE_ALLOW_LOCAL_PUSH: "",
      MONITOR_ENABLED: "0",
      MONITOR_INSTALL_MIN: "2",
      MONITOR_INSTALL_FAIL_LIMIT: "5"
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
  if (telegramStub) {
    telegramStub.server.close();
    if (typeof telegramStub.server.closeAllConnections === "function") telegramStub.server.closeAllConnections();
  }
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test("public /health returns app state, version, uptime, and database state", async () => {
  const res = await request("GET", "/health");
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.ok, true);
  assert.equal(res.data.app, "TeleForge");
  assert.match(String(res.data.version), /^\d+\.\d+\.\d+/);
  assert.ok(Number(res.data.uptimeSeconds) >= 0);
  assert.equal(res.data.database.ok, true);
  assert.equal(res.data.database.readable, true);
  assert.equal(res.data.database.writable, true);
  assert.ok(Number(res.data.database.sizeBytes) > 0);
  assert.match(res.data.time, /^\d{4}-\d{2}-\d{2}T/);
  assert.ok(!JSON.stringify(res.data).includes(BOT_TOKEN), "health output must not show the bot token");

  const admin = await request("GET", "/api/admin/monitoring", { who: "admin" });
  assert.equal(admin.status, 200, admin.text);
  assert.equal(admin.data.app.version, res.data.version);
  assert.ok(Array.isArray(admin.data.checks));
  assert.equal(admin.data.overall.status, "waiting");
  assert.ok(admin.data.schedule.tickSeconds >= 1);
});

test("manual checks record response times, heartbeat, database, Telegram, scripted path, and certificate skip", async () => {
  await request("GET", "/");
  await request("GET", "/api/extensions");
  await request("POST", "/api/telegram/miniapp", { body: {} });

  const res = await request("POST", "/api/admin/monitoring/check", { who: "admin", body: {} });
  assert.equal(res.status, 200, res.text);
  const m = res.data.monitoring;
  const checks = Object.fromEntries(m.checks.map((row) => [row.key, row]));

  assert.equal(checks.heartbeat.status, "ok", JSON.stringify(checks.heartbeat));
  assert.equal(checks.heartbeat.details.statusCode, 200);
  assert.equal(checks.database.status, "ok", JSON.stringify(checks.database));
  assert.equal(checks.database.details.readOk, true);
  assert.equal(checks.database.details.writeOk, true);
  assert.equal(checks.certificate.skipped, true);
  assert.equal(checks.certificate.status, "waiting");
  assert.equal(checks.scripted.status, "ok", JSON.stringify(checks.scripted));
  assert.equal(checks.scripted.details.steps.length, 3);
  assert.ok(checks.scripted.details.steps.every((step) => step.ok));
  assert.equal(checks.telegramLink.status, "ok", JSON.stringify(checks.telegramLink));
  assert.equal(checks.telegramLink.details.pending, 0);

  const cats = m.responseTimes.categories;
  assert.ok(cats.home.samples >= 1, JSON.stringify(cats.home));
  assert.ok(cats.api.samples >= 1, JSON.stringify(cats.api));
  assert.ok(cats.miniapp.samples >= 1, JSON.stringify(cats.miniapp));
  assert.ok(Number(cats.home.limitMs) > 0);
  assert.ok(Number(cats.api.limitMs) > 0);
  assert.ok(Number(cats.miniapp.limitMs) > 0);

  const stored = readDB();
  assert.ok(!stored.users.some((user) => user && user.id === "usr_monitor_probe"), "the scripted probe account must be removed");
  assert.ok(!stored.sessions.some((session) => session && session.userId === "usr_monitor_probe"));
  assert.ok(!stored.installSessions.some((session) => session && session.userId === "usr_monitor_probe"));
  assert.ok(!stored.installSessions.some((session) => session && session.extId === LISTING_ID), "the scripted link must be cleaned up");
});

test("Telegram link check alerts when updates pile up and recovers when clear", async () => {
  tgPending = 12;
  tgLastError = "Wrong response from the webhook: 500 Internal Server Error";
  let res = await request("POST", "/api/admin/monitoring/check", { who: "admin", body: { kinds: ["telegramLink"] } });
  assert.equal(res.status, 200, res.text);
  let check = res.data.monitoring.checks.find((row) => row.key === "telegramLink");
  assert.equal(check.status, "fail");
  assert.match(check.cause, /updates are waiting/i);
  assert.ok(res.data.monitoring.incidents.some((row) => row.key === "telegramLink" && row.status === "open"));
  await waitFor(() => sentMessages().some((msg) => /TeleForge incident: Telegram link/.test(String(msg.text || ""))), "expected a Telegram incident alert");

  tgPending = 0;
  tgLastError = "";
  res = await request("POST", "/api/admin/monitoring/check", { who: "admin", body: { kinds: ["telegramLink"] } });
  assert.equal(res.status, 200, res.text);
  check = res.data.monitoring.checks.find((row) => row.key === "telegramLink");
  assert.equal(check.status, "ok", JSON.stringify(check));
  assert.ok(res.data.monitoring.incidents.some((row) => row.key === "telegramLink" && row.status === "resolved" && row.endedAt));
  await waitFor(() => sentMessages().some((msg) => /TeleForge recovery: Telegram link/.test(String(msg.text || ""))), "expected a Telegram recovery alert");
});

test("server errors are grouped by type and alert on new errors and count jumps", async () => {
  const beforeAlerts = sentMessages().filter((msg) => /TeleForge server error/.test(String(msg.text || ""))).length;
  const first = await request("GET", "/api/admin/panel", { who: "admin" });
  assert.equal(first.status, 500, first.text);
  await waitFor(() => sentMessages().filter((msg) => /TeleForge server error/.test(String(msg.text || ""))).length === beforeAlerts + 1, "expected a new-error Telegram alert");
  let stored = readDB();
  const row = stored.monitoring.errors.find((item) => item && item.type.includes("TypeError"));
  assert.ok(row, JSON.stringify(stored.monitoring.errors));
  assert.equal(row.context, "api");
  assert.equal(row.count, 1);
  const chatMessage = sentMessages().filter((msg) => /TeleForge server error/.test(String(msg.text || ""))).slice(-1)[0];
  assert.equal(String(chatMessage.chat_id), ADMIN_TG);

  for (let i = 0; i < 4; i += 1) {
    const again = await request("GET", "/api/admin/panel", { who: "admin" });
    assert.equal(again.status, 500);
  }
  await waitFor(() => sentMessages().filter((msg) => /TeleForge server error/.test(String(msg.text || ""))).length === beforeAlerts + 2, "expected a jump alert at five errors");
  stored = readDB();
  const updated = stored.monitoring.errors.find((item) => item && item.key === row.key);
  assert.equal(updated.count, 5);
  assert.equal(updated.windowCount, 5);
  assert.match(String(sentMessages().filter((msg) => /TeleForge server error/.test(String(msg.text || ""))).slice(-1)[0].text), /5 in the last 5 minutes/);
});

test("install-flow check counts links, starts, completions, and alerts on failure", async () => {
  let res = await request("POST", `/api/extensions/${LISTING_ID}/install/link`, { who: "member", body: { context: "private" } });
  assert.equal(res.status, 201, res.text);
  res = await request("POST", `/api/extensions/${LISTING_ID}/install/link`, { who: "member", body: { context: "private" } });
  assert.equal(res.status, 201, res.text);
  const startParam = (/(?:start|startgroup|startchannel)=([a-z0-9_-]+)$/.exec(res.data.links.private) || [])[1];
  assert.ok(startParam, res.data.links.private);

  res = await request("POST", "/api/admin/monitoring/check", { who: "admin", body: { kinds: ["installFlow"] } });
  assert.equal(res.status, 200, res.text);
  let check = res.data.monitoring.checks.find((row) => row.key === "installFlow");
  assert.equal(check.status, "fail");
  assert.match(check.cause, /no bot start/i);
  assert.equal(res.data.monitoring.installFlow.link, 2);
  assert.ok(res.data.monitoring.incidents.some((row) => row.key === "installFlow" && row.status === "open"));
  await waitFor(() => sentMessages().some((msg) => /TeleForge incident: Install flow/.test(String(msg.text || ""))), "expected an install-flow incident alert");

  const beforeMessages = sentMessages().length;
  res = await webhookUpdate({
    update_id: 9201,
    message: { chat: { id: Number(MEMBER_TG), type: "private" }, from: { id: Number(MEMBER_TG), first_name: "Max", username: "max" }, text: `/start ${startParam}` }
  });
  assert.equal(res.status, 200, res.text);
  const menu = sentMessages().slice(beforeMessages).reverse().find((msg) => msg.reply_markup && msg.reply_markup.inline_keyboard);
  assert.ok(menu, "expected the install permission menu");
  const installButton = menu.reply_markup.inline_keyboard.flat().find((button) => /^ins\|/.test(String(button.callback_data || "")) && /all$/.test(String(button.callback_data || "")));
  assert.ok(installButton, "expected an install callback button");

  res = await webhookUpdate({
    update_id: 9202,
    callback_query: {
      id: "health-callback-1",
      data: installButton.callback_data,
      from: { id: Number(MEMBER_TG), first_name: "Max", username: "max" },
      message: { message_id: 1, chat: { id: Number(MEMBER_TG), type: "private" } }
    }
  });
  assert.equal(res.status, 200, res.text);

  res = await request("POST", "/api/admin/monitoring/check", { who: "admin", body: { kinds: ["installFlow"] } });
  assert.equal(res.status, 200, res.text);
  check = res.data.monitoring.checks.find((row) => row.key === "installFlow");
  assert.equal(check.status, "ok", JSON.stringify(check));
  assert.equal(check.details.link, 2);
  assert.equal(check.details.start, 1);
  assert.equal(check.details.complete, 1);
  assert.ok(res.data.monitoring.incidents.some((row) => row.key === "installFlow" && row.status === "resolved" && row.endedAt));
  await waitFor(() => sentMessages().some((msg) => /TeleForge recovery: Install flow/.test(String(msg.text || ""))), "expected an install-flow recovery alert");
});

test("planned maintenance pauses alerts and the weekly report sends after resume", async () => {
  let res = await request("POST", "/api/admin/monitoring/maintenance", { who: "admin", body: { minutes: 60, reason: "Server upgrade" } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.monitoring.maintenance.active, true);
  assert.equal(res.data.monitoring.maintenance.reason, "Server upgrade");

  const beforeMessages = sentMessages().length;
  res = await request("POST", "/api/admin/monitoring/check", { who: "admin", body: { kinds: ["weekly"] } });
  assert.equal(res.status, 200, res.text);
  assert.equal(sentMessages().length, beforeMessages, "maintenance must pause Telegram alerts");
  assert.equal(res.data.monitoring.alerts[0].skipped, "maintenance");
  assert.equal(res.data.monitoring.alerts[0].sent, false);
  assert.ok(res.data.monitoring.weekly.lastReport, "the weekly summary should still be stored");

  res = await request("POST", "/api/admin/monitoring/maintenance", { who: "admin", body: { cancel: true } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.monitoring.maintenance.active, false);

  res = await request("POST", "/api/admin/monitoring/check", { who: "admin", body: { kinds: ["weekly"] } });
  assert.equal(res.status, 200, res.text);
  await waitFor(() => sentMessages().some((msg) => /TeleForge weekly health summary/.test(String(msg.text || ""))), "expected a weekly Telegram summary");
  const weekly = res.data.monitoring.alerts[0];
  assert.equal(weekly.sent, true);
  assert.ok(weekly.channels.includes("telegram"));
  assert.equal(res.data.monitoring.alerts[0].kind, "weekly");
  const report = res.data.monitoring.weekly.lastReport;
  assert.ok(report && typeof report.uptimePercent === "number");
  assert.ok(report.totalChecks >= 1);
  assert.match(String(sentMessages().filter((msg) => /TeleForge weekly health summary/.test(String(msg.text || ""))).slice(-1)[0].text), /Uptime:/);
});
