"use strict";
/*
 * Tests for the install hub features, over HTTP with a real server:
 * permission preview, compatibility check, one-tap links and QR, demo,
 * guided bot install, group admin check, verified updates, rollback,
 * install center removal, cleanup, and hashed install codes.
 *
 * Run with: node --test tests/install-hub.test.js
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
const BUILDER = { id: "usr_hub_builder", name: "Bea Builder", email: "bea@hub.test", password: "builder-pass-123" };
const MEMBER = { id: "usr_hub_member", name: "Max Member", email: "max@hub.test", password: "member-pass-123" };
const NEWBIE = { id: "usr_hub_newbie", name: "Nia New", email: "nia@hub.test", password: "newbie-pass-123" };
const ADMIN = { id: "usr_hub_admin", name: "Ada Admin", email: "ada@hub.test", password: "admin-pass-123" };
const TOKENS = { builder: "hub-builder-token", member: "hub-member-token", newbie: "hub-newbie-token", admin: "hub-admin-token" };
const LISTING_ID = "c-thub001";
const WEBHOOK_SECRET = "hub-webhook-secret";
const BOT_TOKEN = "test-bot-token";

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
let tgMemberStatus = "member";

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

function lastMessageText() {
  const messages = sentMessages();
  return messages.length ? String(messages[messages.length - 1].text || "") : "";
}

function startCodeFromLink(link) {
  const match = /(?:start|startgroup|startchannel)=([a-z0-9_-]+)$/.exec(link);
  assert.ok(match, `expected an install link, got ${link}`);
  return match[1];
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-install-hub-"));
  telegramStub = await startStub(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch (error) { body = {}; }
    const method = String(req.url || "").split("/").pop();
    telegramCalls.push({ method, body });
    res.setHeader("Content-Type", "application/json");
    if (method === "sendMessage") {
      res.end(JSON.stringify({ ok: true, result: { message_id: telegramCalls.length, chat: { id: body.chat_id } } }));
    } else if (method === "answerCallbackQuery") {
      res.end(JSON.stringify({ ok: true, result: true }));
    } else if (method === "getChatMember") {
      res.end(JSON.stringify({ ok: true, result: { status: tgMemberStatus } }));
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
  const submission = {
    ref: "TS-HUB001",
    userId: BUILDER.id,
    builderName: BUILDER.name,
    builderEmail: BUILDER.email,
    name: "Hub Helper",
    category: "productivity",
    pitch: "A listing used by the install hub tests.",
    link: "https://t.me/hubhelperbot",
    privacy: "https://teleforge.com/privacy.html",
    worksIn: ["Chats", "Groups", "Channels"],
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
  };
  const seed = {
    users: [account(BUILDER, "user"), account(MEMBER, "user"), account(NEWBIE, "user"), account(ADMIN, "admin")],
    sessions: [
      session("ses_hub_b", "builder", BUILDER.id),
      session("ses_hub_m", "member", MEMBER.id),
      session("ses_hub_n", "newbie", NEWBIE.id),
      session("ses_hub_a", "admin", ADMIN.id)
    ],
    submissions: [submission],
    published: [{
      id: LISTING_ID,
      ref: "TS-HUB001",
      ownerId: BUILDER.id,
      name: "Hub Helper",
      category: "productivity",
      pitch: "A listing used by the install hub tests.",
      link: "https://t.me/hubhelperbot",
      privacy: "https://teleforge.com/privacy.html",
      worksIn: ["Chats", "Groups", "Channels"],
      media: [],
      publishedAt: now
    }, {
      id: "c-thub002",
      ref: "TS-HUB002",
      ownerId: BUILDER.id,
      name: "Chats Only Helper",
      category: "productivity",
      pitch: "A chats-only listing used by the install hub tests.",
      link: "https://t.me/chatshelperbot",
      privacy: "https://teleforge.com/privacy.html",
      worksIn: ["Chats"],
      media: [],
      publishedAt: now
    }],
    telegramLinks: [
      { userId: MEMBER.id, tgId: "555", username: "max", name: "Max", linkedAt: now },
      { userId: NEWBIE.id, tgId: "999", username: "nia", name: "Nia", linkedAt: now }
    ],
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
  if (telegramStub) {
    telegramStub.server.close();
    if (typeof telegramStub.server.closeAllConnections === "function") telegramStub.server.closeAllConnections();
  }
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test("install preview exposes permissions, bundle, demo, compatibility, and a QR link", async () => {
  let res = await request("GET", `/api/extensions/${LISTING_ID}/install`);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.name, "Hub Helper");
  assert.ok(res.data.permissions.some((item) => item.id === "storage" && !item.required));
  assert.ok(res.data.permissions.some((item) => item.id === "groups" && !item.required));
  assert.ok(res.data.permissions.filter((item) => item.required).length >= 2);
  assert.ok(res.data.bundle.length >= 4);
  assert.ok(res.data.demo.messages.length >= 2);
  assert.equal(res.data.configured, false);

  res = await request("GET", `/api/extensions/${LISTING_ID}/demo`);
  assert.equal(res.status, 200, res.text);
  assert.ok(res.data.messages.length >= 1);
  assert.match(res.data.note, /sample data/i);

  res = await request("POST", `/api/extensions/${LISTING_ID}/compatibility`, { body: { client: "Telegram Android", platform: "android", version: "10.2", context: "group" } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.supported, true);
  assert.equal(res.data.context, "group");
  assert.equal(res.data.detected.found, true);

  res = await request("POST", `/api/extensions/c-thub002/compatibility`, { body: { client: "Telegram Android", platform: "android", version: "10.2", context: "group" } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.supported, false, "a chats-only listing is not compatible with groups");

  res = await request("GET", `/api/extensions/not-a-real-tool/install`);
  assert.equal(res.status, 404, res.text);
});

test("one-tap links need a sign-in, cover each context, return a QR code, and store only a hash", async () => {
  let res = await request("POST", `/api/extensions/${LISTING_ID}/install/link`, { body: { context: "private" } });
  assert.equal(res.status, 401, res.text);

  res = await request("POST", `/api/extensions/${LISTING_ID}/install/link`, { who: "member", body: { context: "private" } });
  assert.equal(res.status, 201, res.text);
  assert.match(res.data.links.private, /^https:\/\/t\.me\/TeleForgeBot\?start=inst_c-thub001_[a-f0-9]{12}$/);
  assert.match(res.data.links.group, /\?startgroup=inst_c-thub001_[a-f0-9]{12}$/);
  assert.match(res.data.links.channel, /\?startchannel=inst_c-thub001_[a-f0-9]{12}$/);
  assert.match(res.data.qrSvg, /<svg[\s>]/);
  const code = /_([a-f0-9]{12})$/.exec(res.data.links.private)[1];
  const db = readDB();
  const saved = db.installSessions.find((row) => row.id === res.data.session.id);
  assert.ok(saved);
  assert.equal(saved.codeHash, sha256(`install:${code}`));
  assert.ok(!JSON.stringify(saved).includes(code), "the install code is not stored in plain text");
  assert.equal(saved.status, "link");

  res = await request("POST", `/api/extensions/${LISTING_ID}/install/link`, { who: "member", body: { context: "group", optionalPermissions: [] } });
  assert.equal(res.status, 201, res.text);
  assert.match(res.data.links.group, /startgroup=inst_c-thub001_/);
  const groupSession = readDB().installSessions.find((row) => row.id === res.data.session.id);
  assert.ok(groupSession.allowedOptional.includes("groups"), "group links always include the group permission");

  res = await request("POST", `/api/extensions/c-thub002/install/link`, { who: "member", body: { context: "group" } });
  assert.equal(res.status, 400, res.text, "a chats-only listing cannot make a group install link");
  res = await request("POST", `/api/extensions/c-thub002/install/link`, { who: "member", body: { context: "channel" } });
  assert.equal(res.status, 400, res.text, "a chats-only listing cannot make a channel install link");

  const noCsrf = await fetch(`${base}/api/extensions/${LISTING_ID}/install/link`, {
    method: "POST",
    headers: { Cookie: `ts_session=${TOKENS.member}`, "Content-Type": "application/json", "X-Requested-With": "telestore" },
    body: JSON.stringify({ context: "private" })
  });
  assert.equal(noCsrf.status, 403, "install routes still require the CSRF token");
});

test("builder install setup needs ownership, and direct installs respect optional permission refusal", async () => {
  let res = await request("GET", `/api/me/listings/${LISTING_ID}/install-config`, { who: "member" });
  assert.equal(res.status, 403, res.text);
  res = await request("GET", `/api/me/listings/${LISTING_ID}/install-config`, { who: "builder" });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.configured, false);

  res = await request("PUT", `/api/me/listings/${LISTING_ID}/install-config`, { who: "member", body: { setup: { menuLabel: "Nope" } } });
  assert.equal(res.status, 403, res.text);

  res = await request("PUT", `/api/me/listings/${LISTING_ID}/install-config`, { who: "builder", body: { setup: { menuLabel: "Hub Menu" } } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.setup.menuLabel, "Hub Menu");
  assert.ok(res.data.permissions.some((item) => item.id === "profile" && item.required));

  res = await request("POST", "/api/installs", { who: "member", body: { extId: LISTING_ID, context: "private", optionalPermissions: [] } });
  assert.equal(res.status, 201, res.text);
  const install = res.data.install;
  assert.equal(install.version, "1.0.0");
  assert.equal(install.permissions.find((item) => item.id === "profile").granted, true);
  assert.equal(install.permissions.find((item) => item.id === "storage").granted, false, "a refused optional permission stays off");
  assert.equal(install.permissions.find((item) => item.id === "groups").granted, false);

  const db = readDB();
  assert.ok(db.saved.some((row) => row.userId === MEMBER.id && row.extId === LISTING_ID));
  assert.ok(db.telegramConnected.some((row) => row.userId === MEMBER.id && row.extId === LISTING_ID));

  res = await request("POST", "/api/installs", { who: "member", body: { extId: LISTING_ID, context: "private", optionalPermissions: [] } });
  assert.equal(res.status, 409, res.text);
  res = await request("POST", "/api/installs", { who: "member", body: { extId: LISTING_ID, context: "group", optionalPermissions: ["groups"] } });
  assert.equal(res.status, 400, res.text);
  res = await request("POST", "/api/installs", { who: "newbie", body: { extId: LISTING_ID, context: "private", optionalPermissions: ["admin"] } });
  assert.equal(res.status, 400, res.text);
  res = await request("GET", "/api/me/installs");
  assert.equal(res.status, 401, res.text);
});

test("verified updates show changes, need builder ownership, apply with approval, roll back, and removal deletes data", async () => {
  let res = await request("GET", "/api/me/installs", { who: "member" });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.installs.length, 1);
  const installId = res.data.installs[0].id;

  res = await request("POST", `/api/me/listings/${LISTING_ID}/install-updates`, { who: "member", body: { version: "1.1.0", title: "Nope" } });
  assert.equal(res.status, 403, res.text);
  res = await request("POST", `/api/me/listings/${LISTING_ID}/install-updates`, { who: "builder", body: { version: "1.0.0", title: "Too old" } });
  assert.equal(res.status, 400, res.text);
  res = await request("POST", `/api/me/listings/${LISTING_ID}/install-updates`, { who: "builder", body: { version: "1.1.0", title: "Faster replies", changes: ["New permission: work in groups", "Faster start command"] } });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.data.update.version, "1.1.0");
  assert.equal(res.data.update.verified, true);
  assert.deepEqual(res.data.update.changes, ["New permission: work in groups", "Faster start command"]);

  res = await request("GET", "/api/me/installs", { who: "member" });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.installs[0].pendingUpdate.version, "1.1.0");
  assert.equal(res.data.installs[0].pendingUpdate.builder.name, BUILDER.name);
  assert.equal(res.data.installs[0].pendingUpdate.verified, true);

  res = await request("POST", `/api/installs/${installId}/update`, { who: "newbie", body: {} });
  assert.equal(res.status, 404, res.text);
  res = await request("POST", `/api/installs/${installId}/update`, { who: "member", body: {} });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.install.version, "1.1.0");
  assert.equal(res.data.install.previous.version, "1.0.0");
  assert.equal(res.data.install.permissions.find((item) => item.id === "storage").granted, false, "the refused optional permission stays off after an update");

  res = await request("POST", `/api/installs/${installId}/rollback`, { who: "member", body: {} });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.install.version, "1.0.0");
  assert.equal(res.data.install.previous.version, "1.1.0");

  res = await request("DELETE", `/api/installs/${installId}`, { who: "member" });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.installs.length, 0);
  assert.equal(res.data.removed.saved, true);
  assert.equal(res.data.removed.connected, true);
  assert.equal(res.data.removed.data, true);
  const db = readDB();
  assert.ok(!db.installs.some((row) => row.id === installId));
  assert.ok(!db.saved.some((row) => row.userId === MEMBER.id && row.extId === LISTING_ID));
  assert.ok(!db.telegramConnected.some((row) => row.userId === MEMBER.id && row.extId === LISTING_ID));
  assert.ok(!db.installSessions.some((row) => row.userId === MEMBER.id && row.extId === LISTING_ID));
});

test("the Telegram bot installs after Start, uses permission buttons, and checks group admin rights", async () => {
  let res = await request("POST", `/api/extensions/${LISTING_ID}/install/link`, { who: "member", body: { context: "private" } });
  assert.equal(res.status, 201, res.text);
  const startParam = startCodeFromLink(res.data.links.private);

  res = await webhookUpdate({
    update_id: 9001,
    message: { chat: { id: 777, type: "private" }, from: { id: 777, first_name: "Max", username: "max" }, text: `/start ${startParam}` }
  });
  assert.equal(res.status, 200, res.text);
  assert.match(lastMessageText(), /Ready to install Hub Helper/);
  assert.match(lastMessageText(), /Remember your settings/);
  const session = readDB().installSessions.find((row) => row.extId === LISTING_ID && row.context === "private" && row.chatId === "777");
  assert.ok(session, "the bot session moves to the permission step");
  assert.equal(session.status, "permissions");
  const callback = sentMessages().length ? telegramCalls.filter((call) => call.method === "sendMessage").slice(-1)[0].body.reply_markup.inline_keyboard : [];
  const installButton = callback.flat().find((button) => /^ins\|/.test(button.callback_data) && /all$/.test(button.callback_data));
  assert.ok(installButton);

  res = await webhookUpdate({
    update_id: 9002,
    callback_query: {
      id: "cb-private-1",
      from: { id: 777, first_name: "Max" },
      message: { chat: { id: 777, type: "private" } },
      data: installButton.callback_data
    }
  });
  assert.equal(res.status, 200, res.text);
  assert.match(lastMessageText(), /Installed Hub Helper v1\.1\.0/);
  assert.ok(telegramCalls.some((call) => call.method === "answerCallbackQuery"));
  const db = readDB();
  const privateInstall = db.installs.find((row) => row.userId === MEMBER.id && row.context === "private" && row.tgId === "777");
  assert.ok(privateInstall, "the bot created the private install");
  assert.equal(privateInstall.permissions.find((item) => item.id === "storage").granted, true);
  assert.ok(!db.installSessions.some((row) => row.id === session.id), "the install link is single use");

  res = await request("POST", `/api/extensions/${LISTING_ID}/install/link`, { who: "newbie", body: { context: "group" } });
  assert.equal(res.status, 201, res.text);
  const groupParam = startCodeFromLink(res.data.links.group);
  tgMemberStatus = "member";
  res = await webhookUpdate({
    update_id: 9003,
    message: { chat: { id: -1001, type: "supergroup", title: "Test Group" }, from: { id: 999, first_name: "Nia" }, text: `/start ${groupParam}` }
  });
  assert.equal(res.status, 200, res.text);
  assert.match(lastMessageText(), /Only a group admin can add this tool/);
  let fresh = readDB();
  assert.ok(!fresh.installs.some((row) => row.userId === NEWBIE.id && row.context === "group"));
  assert.ok(fresh.installSessions.some((row) => row.extId === LISTING_ID && row.context === "group" && row.status === "link"), "a refused admin check does not use the link");

  tgMemberStatus = "creator";
  res = await webhookUpdate({
    update_id: 9004,
    message: { chat: { id: -1001, type: "supergroup", title: "Test Group" }, from: { id: 12345, first_name: "Other Admin" }, text: `/start ${groupParam}` }
  });
  assert.equal(res.status, 200, res.text);
  assert.match(lastMessageText(), /not linked to the TeleForge account that made this link/);
  fresh = readDB();
  assert.ok(!fresh.installs.some((row) => row.userId === NEWBIE.id && row.context === "group"));
  assert.ok(fresh.installSessions.some((row) => row.extId === LISTING_ID && row.context === "group" && row.userId === NEWBIE.id && row.status === "link"), "an unlinked Telegram account cannot take over a group install link");

  res = await webhookUpdate({
    update_id: 9005,
    message: { chat: { id: -1001, type: "supergroup", title: "Test Group" }, from: { id: 999, first_name: "Nia" }, text: `/start ${groupParam}` }
  });
  assert.equal(res.status, 200, res.text);
  assert.match(lastMessageText(), /Ready to install Hub Helper/);
  const groupSession = readDB().installSessions.find((row) => row.extId === LISTING_ID && row.context === "group" && row.userId === NEWBIE.id && row.chatId === "-1001");
  assert.ok(groupSession);
  const groupKeyboard = telegramCalls.filter((call) => call.method === "sendMessage").slice(-1)[0].body.reply_markup.inline_keyboard.flat();
  const groupInstallButton = groupKeyboard.find((button) => /^ins\|/.test(button.callback_data) && /all$/.test(button.callback_data));
  res = await webhookUpdate({
    update_id: 9006,
    callback_query: {
      id: "cb-group-1",
      from: { id: 999, first_name: "Nia" },
      message: { chat: { id: -1001, type: "supergroup", title: "Test Group" } },
      data: groupInstallButton.callback_data
    }
  });
  assert.equal(res.status, 200, res.text);
  assert.match(lastMessageText(), /Installed Hub Helper v1\.1\.0 in this group/);
  fresh = readDB();
  const groupInstall = fresh.installs.find((row) => row.userId === NEWBIE.id && row.context === "group");
  assert.ok(groupInstall);
  assert.equal(groupInstall.chatId, "-1001");
  assert.equal(groupInstall.permissions.find((item) => item.id === "groups").granted, true);
  assert.ok(!fresh.installSessions.some((row) => row.id === groupSession.id));

  res = await request("POST", "/api/auth/delete", { who: "newbie", body: { confirm: true, currentPassword: NEWBIE.password } });
  assert.equal(res.status, 200, res.text);
  fresh = readDB();
  assert.ok(!fresh.users.some((row) => row.id === NEWBIE.id));
  assert.ok(!fresh.installs.some((row) => row.userId === NEWBIE.id), "account deletion removes installed tools");
  assert.ok(!fresh.installSessions.some((row) => row.userId === NEWBIE.id), "account deletion removes install sessions");
});

test("backup and restore keep the four install arrays", async () => {
  let res = await request("PUT", `/api/me/listings/${LISTING_ID}/install-config`, { who: "builder", body: { setup: { menuLabel: "Backup menu" } } });
  assert.equal(res.status, 200, res.text);
  res = await request("POST", `/api/me/listings/${LISTING_ID}/install-updates`, { who: "builder", body: { version: "1.2.0", title: "Backup round trip", changes: ["Keep install data"] } });
  assert.equal(res.status, 201, res.text);
  res = await request("POST", "/api/installs", { who: "member", body: { extId: LISTING_ID, context: "private", optionalPermissions: [] } });
  assert.ok(res.status === 201 || res.status === 409, res.text);
  res = await request("POST", `/api/extensions/${LISTING_ID}/install/link`, { who: "member", body: { context: "private" } });
  assert.equal(res.status, 201, res.text);

  const keys = ["installs", "installSessions", "installConfigs", "installUpdates"];
  const before = readDB();
  for (const key of keys) {
    assert.ok(Array.isArray(before[key]) && before[key].length > 0, `${key} has data before the backup`);
  }

  res = await request("GET", "/api/admin/backup?format=json", {
    who: "admin",
    headers: { "X-Confirm-Password": ADMIN.password }
  });
  assert.equal(res.status, 200, res.text);
  const backup = res.data;
  assert.ok(backup && Array.isArray(backup.users), "the backup holds the store database");
  for (const key of keys) {
    assert.deepEqual(backup[key], before[key], `the backup holds ${key}`);
  }

  const markers = {
    installs: [{ id: "ins_restore_marker", userId: MEMBER.id, extId: LISTING_ID, status: "active", marker: "installs" }],
    installSessions: [{ id: "try_restore_marker", userId: MEMBER.id, extId: LISTING_ID, marker: "installSessions" }],
    installConfigs: [{ extId: LISTING_ID, version: "9.9.9", marker: "installConfigs" }],
    installUpdates: [{ id: "upd_restore_marker", extId: LISTING_ID, version: "9.9.9", marker: "installUpdates" }]
  };
  const changed = JSON.parse(JSON.stringify(backup));
  for (const key of keys) changed[key] = markers[key];
  res = await request("POST", "/api/admin/restore", { who: "admin", body: { backup: changed, confirmPassword: ADMIN.password } });
  assert.equal(res.status, 200, res.text);
  let db = readDB();
  for (const key of keys) {
    assert.deepEqual(db[key], markers[key], `restore writes ${key}`);
  }

  res = await request("POST", "/api/admin/restore", { who: "admin", body: { backup, confirmPassword: ADMIN.password } });
  assert.equal(res.status, 200, res.text);
  db = readDB();
  for (const key of keys) {
    assert.deepEqual(db[key], backup[key], `restore brings back ${key} from the backup`);
  }
});
