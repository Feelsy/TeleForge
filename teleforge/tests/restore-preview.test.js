"use strict";
/*
 * Tests for POST /api/admin/restore/preview.
 *
 * The preview must show account, listing, media, and reviewer changes before a
 * reviewer confirms. It must not change the live database or media folder.
 * Run with: node --test tests/restore-preview.test.js
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const ADMIN = { id: "usr_preview_admin", name: "Preview Reviewer", email: "preview-reviewer@example.test", password: "preview-pass-123" };
const MEMBER = { id: "usr_preview_member", name: "Preview Member", email: "preview-member@example.test", password: "member-pass-123" };
const OLD_REVIEWER = { id: "usr_old_reviewer", name: "Old Reviewer", email: "old-reviewer@example.test", password: "old-pass-123" };
const NEW_REVIEWER = { id: "usr_new_reviewer", name: "New Reviewer", email: "new-reviewer@example.test", password: "new-pass-123" };
const PNG_A = "11111111-2222-3333-4444-555555555555.png";
const PNG_B = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.png";
const PNG_C = "99999999-8888-7777-6666-555555555555.png";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const PNG_CHANGED = Buffer.concat([PNG, Buffer.from("changed-content")]);

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}

function account(base, role, now, extra = {}) {
  const salt = crypto.randomBytes(16).toString("hex");
  return {
    id: base.id,
    name: base.name,
    email: base.email,
    role,
    salt,
    hash: hashPassword(base.password, salt),
    emailVerifiedAt: now,
    createdAt: now,
    ...extra
  };
}

function backupAccount(base, role, now, extra = {}) {
  return { ...account(base, role, now), ...extra };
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

function startServer(dataDir, port) {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: "127.0.0.1",
      PUBLIC_URL: `http://127.0.0.1:${port}`,
      COOKIE_SECURE: "0",
      ADMIN_EMAILS: "",
      TRUST_PROXY: "",
      TELEGRAM_BOT_TOKEN: "",
      TELEGRAM_WEBHOOK_URL: "",
      TELEGRAM_WEBHOOK_SECRET: "",
      TELEGRAM_POLLING: "",
      GEMINI_API_KEY: "",
      AI_REVIEW_API_KEY: "",
      MAIL_HOST: ""
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  return { child, output: () => output };
}

async function waitForServer(base, server) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (server.child.exitCode !== null) throw new Error(`Server exited early:\n${server.output()}`);
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch (error) { /* Not ready yet. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server did not answer on ${base}:\n${server.output()}`);
}

async function stopServer(server) {
  if (server.child.exitCode !== null) return;
  const exited = new Promise((resolve) => server.child.once("exit", resolve));
  server.child.kill("SIGTERM");
  const timer = setTimeout(() => server.child.kill("SIGKILL"), 3000);
  await exited;
  clearTimeout(timer);
}

async function reviewerCode(server, email) {
  const escaped = email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`Reviewer sign-in code for ${escaped}: (\\d{6})`, "i");
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const match = pattern.exec(server.output());
    if (match) return match[1];
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`The server log did not hold a reviewer sign-in code for ${email}:\n${server.output()}`);
}

const csrfByCookie = new Map();

async function signIn(base, server, details) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Requested-With": "telestore" },
    body: JSON.stringify({ email: details.email, password: details.password, timezone: "UTC" })
  });
  const text = await res.text();
  assert.equal(res.status, 200, `Sign-in failed for ${details.email}: ${text}`);
  let finalRes = res;
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (error) { data = null; }
  if (data && data.secondStep === "email") {
    const code = await reviewerCode(server, details.email);
    finalRes = await fetch(`${base}/api/auth/login/code`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Requested-With": "telestore" },
      body: JSON.stringify({ challenge: data.challenge, code, timezone: "UTC" })
    });
    const codeText = await finalRes.text();
    assert.equal(finalRes.status, 200, `Reviewer code step failed for ${details.email}: ${codeText}`);
    try { data = codeText ? JSON.parse(codeText) : null; } catch (error) { data = null; }
  }
  const token = /ts_session=([^;]+)/.exec(finalRes.headers.get("set-cookie") || "")?.[1];
  assert.ok(token, "Sign-in did not return a session cookie.");
  const cookie = `ts_session=${token}`;
  if (data && data.csrfToken) csrfByCookie.set(cookie, data.csrfToken);
  return cookie;
}

function apiClient(base, cookie) {
  return async function request(method, pathname, body, headers = {}) {
    const finalHeaders = { Cookie: cookie, ...headers };
    if (method !== "GET" && method !== "HEAD") {
      finalHeaders["X-Requested-With"] = "telestore";
      const csrf = csrfByCookie.get(cookie);
      if (csrf) finalHeaders["X-CSRF-Token"] = csrf;
    }
    let payload = body;
    if (body !== undefined && !Buffer.isBuffer(body) && typeof body !== "string") {
      finalHeaders["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${base}${pathname}`, { method, headers: finalHeaders, body: payload });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (error) { data = null; }
    return { status: res.status, data, text };
  };
}

function makeTarBuffer(entries) {
  const blocks = [];
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const header = Buffer.alloc(512, 0);
    const name = Buffer.from(entry.name, "utf8");
    assert.ok(name.length <= 100, "Test tar entry name is too long.");
    name.copy(header, 0);
    const octal = (value, length) => `${Math.max(0, Math.floor(value)).toString(8).padStart(length - 1, "0")}\0`;
    header.write(octal(0o644, 8), 100, 8, "ascii");
    header.write(octal(0, 8), 108, 8, "ascii");
    header.write(octal(0, 8), 116, 8, "ascii");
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

function seedStore(now) {
  const submission = (ref, name, status = "approved") => ({
    ref,
    userId: MEMBER.id,
    builderName: MEMBER.name,
    builderEmail: MEMBER.email,
    name,
    category: "productivity",
    pitch: `${name} pitch from the live store.`,
    link: `https://t.me/${name.toLowerCase()}_bot`,
    privacy: "https://example.test/privacy",
    worksIn: ["Chats"],
    notes: "",
    media: [],
    status,
    createdAt: now,
    reviewedAt: status === "approved" ? now : null
  });
  return {
    users: [
      account(ADMIN, "admin", now),
      account(MEMBER, "user", now),
      account(OLD_REVIEWER, "admin", now)
    ],
    sessions: [],
    saved: [],
    submissions: [submission("TS-OLD001", "Old Listing"), submission("TS-CHG001", "Changed Listing"), submission("TS-NEW001", "New Listing", "pending")],
    published: [
      { id: "c-ts-old001", ref: "TS-OLD001", name: "Old Listing", category: "productivity", pitch: "Old listing pitch from the live store.", link: "https://t.me/old_listing_bot", media: [], publishedAt: now },
      { id: "c-ts-chg001", ref: "TS-CHG001", name: "Changed Listing", category: "productivity", pitch: "Changed listing pitch from the live store.", link: "https://t.me/changed_listing_bot", media: [], publishedAt: now }
    ],
    media: [],
    adminLog: []
  };
}

test("restore preview: JSON backup shows account, listing, and reviewer changes without changing the store", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-preview-json-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const now = new Date().toISOString();
  fs.mkdirSync(path.join(dataDir, "media"), { recursive: true });
  fs.writeFileSync(path.join(dataDir, "media", PNG_B), PNG);
  const live = seedStore(now);
  live.media.push({ filename: PNG_B, userId: MEMBER.id, size: PNG.length, mimeType: "image/png", kind: "image", createdAt: now });
  fs.writeFileSync(path.join(dataDir, "db.json"), JSON.stringify(live));

  const backup = {
    users: [
      { ...live.users[0], role: "user", suspended: true },
      { ...live.users[1], suspended: true },
      backupAccount(NEW_REVIEWER, "admin", now)
    ],
    sessions: [],
    saved: [],
    submissions: [
      { ...live.submissions[1], pitch: "Changed listing pitch from the backup.", status: "changes_requested" },
      { ...live.submissions[2], status: "approved" }
    ],
    published: [
      { ...live.published[1], pitch: "Changed listing pitch from the backup." },
      { id: "c-ts-new001", ref: "TS-NEW001", name: "New Listing", category: "productivity", pitch: "New listing pitch from the backup.", link: "https://t.me/new_listing_bot", media: [], publishedAt: now }
    ],
    media: [],
    adminLog: []
  };

  const server = startServer(dataDir, port);
  try {
    await waitForServer(base, server);
    const adminApi = apiClient(base, await signIn(base, server, ADMIN));
    const memberApi = apiClient(base, await signIn(base, server, MEMBER));
    /* Sign-in saves sessions, so take the database snapshot after both sign-ins. */
    const dbBefore = fs.readFileSync(path.join(dataDir, "db.json"), "utf8");

    const denied = await memberApi("POST", "/api/admin/restore/preview", { backup });
    assert.equal(denied.status, 403, "A member must not see the restore preview.");

    const preview = await adminApi("POST", "/api/admin/restore/preview", { backup });
    assert.equal(preview.status, 200, `Preview failed: ${preview.text}`);
    const data = preview.data;
    assert.equal(data.ok, true);
    assert.equal(data.fileKind, "json");

    assert.equal(data.accounts.before, 3);
    assert.equal(data.accounts.after, 3);
    assert.deepEqual(data.accounts.added.map((user) => user.id), [NEW_REVIEWER.id]);
    assert.deepEqual(data.accounts.removed.map((user) => user.id), [OLD_REVIEWER.id]);
    assert.equal(data.accounts.changed.length, 1);
    assert.equal(data.accounts.changed[0].id, MEMBER.id);
    assert.deepEqual(data.accounts.changed[0].fields, ["suspended"]);
    assert.deepEqual(data.accounts.changed[0].changes.suspended, { from: "active", to: "suspended" });
    assert.equal(data.accounts.changed.some((user) => user.id === ADMIN.id), false, "The current reviewer must not appear as demoted after being forced back to reviewer.");
    assert.ok(!JSON.stringify(data).includes("hash"), "The preview must not leak password hashes.");

    assert.equal(data.listings.before, 2);
    assert.equal(data.listings.after, 2);
    assert.deepEqual(data.listings.added.map((item) => item.id), ["c-ts-new001"]);
    assert.deepEqual(data.listings.removed.map((item) => item.id), ["c-ts-old001"]);
    assert.deepEqual(data.listings.changed.map((item) => item.id), ["c-ts-chg001"]);
    assert.ok(data.listings.changed[0].fields.includes("pitch"));
    assert.equal(data.submissions.before, 3);
    assert.equal(data.submissions.after, 2);
    assert.deepEqual(
      data.submissions.statusChanged.map((item) => [item.ref, item.from, item.to]).sort(),
      [["TS-CHG001", "approved", "changes_requested"], ["TS-NEW001", "pending", "approved"]]
    );

    assert.equal(data.media.mode, "json");
    assert.equal(data.media.before, 1);
    assert.equal(data.media.after, 1);
    assert.deepEqual(data.media.added, []);
    assert.deepEqual(data.media.replaced, []);

    assert.equal(data.reviewerAccess.before, 2);
    assert.equal(data.reviewerAccess.after, 2);
    assert.equal(data.reviewerAccess.backupReviewers, 1);
    assert.deepEqual(data.reviewerAccess.added.map((user) => user.id), [NEW_REVIEWER.id]);
    assert.deepEqual(data.reviewerAccess.removed.map((user) => user.id), [OLD_REVIEWER.id]);
    assert.equal(data.reviewerAccess.you.id, ADMIN.id);
    assert.equal(data.reviewerAccess.you.role, "admin");
    assert.equal(data.reviewerAccess.you.staysSignedIn, true);
    assert.equal(data.reviewerAccess.you.addedBack, false);
    assert.equal(data.reviewerAccess.backupReviewers, 1, "The backup's only reviewer is forced to stay a reviewer.");

    assert.equal(fs.readFileSync(path.join(dataDir, "db.json"), "utf8"), dbBefore, "The preview changed the live database.");
    assert.deepEqual(fs.readFileSync(path.join(dataDir, "media", PNG_B)), PNG, "The preview changed a live media file.");
    assert.equal(fs.readdirSync(path.join(dataDir, "backups")).some((name) => name.startsWith(".preview-")), false, "A preview temp folder was left behind.");
  } finally {
    await stopServer(server);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("restore preview: tar archive shows media additions, replacements, and files that stay, and keeps the reviewer signed in", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-preview-tar-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const now = new Date().toISOString();
  fs.mkdirSync(path.join(dataDir, "media"), { recursive: true });
  fs.writeFileSync(path.join(dataDir, "media", PNG_A), PNG);
  fs.writeFileSync(path.join(dataDir, "media", PNG_B), PNG);
  const live = seedStore(now);
  live.media.push(
    { filename: PNG_A, userId: MEMBER.id, size: PNG.length, mimeType: "image/png", kind: "image", createdAt: now },
    { filename: PNG_B, userId: MEMBER.id, size: PNG.length, mimeType: "image/png", kind: "image", createdAt: now }
  );
  fs.writeFileSync(path.join(dataDir, "db.json"), JSON.stringify(live));

  const backup = {
    users: [{ ...live.users[1] }],
    sessions: [],
    saved: [],
    submissions: live.submissions.slice(0, 2),
    published: live.published,
    media: [],
    adminLog: []
  };
  const tar = makeTarBuffer([
    { name: "db.json", data: JSON.stringify(backup) },
    { name: `media/${PNG_A}`, data: PNG_CHANGED },
    { name: `media/${PNG_C}`, data: PNG }
  ]);

  const server = startServer(dataDir, port);
  try {
    await waitForServer(base, server);
    const adminApi = apiClient(base, await signIn(base, server, ADMIN));
    const preview = await adminApi("POST", "/api/admin/restore/preview", tar, { "Content-Type": "application/x-tar" });
    assert.equal(preview.status, 200, `Preview failed: ${preview.text}`);
    const data = preview.data;
    assert.equal(data.ok, true);
    assert.equal(data.fileKind, "archive");

    assert.equal(data.media.mode, "archive");
    assert.equal(data.media.before, 2);
    assert.equal(data.media.after, 3);
    assert.deepEqual(data.media.added.map((file) => file.filename), [PNG_C]);
    assert.deepEqual(data.media.replaced.map((file) => file.filename), [PNG_A]);
    assert.equal(data.media.replaced[0].previousSize, PNG.length);
    assert.equal(data.media.replaced[0].size, PNG_CHANGED.length);
    assert.deepEqual(data.media.kept.map((file) => file.filename), [PNG_B]);
    assert.equal(data.media.unchangedCount, 0);

    assert.equal(data.accounts.before, 3);
    assert.equal(data.accounts.after, 2);
    assert.deepEqual(data.accounts.removed.map((user) => user.id), [OLD_REVIEWER.id]);
    assert.equal(data.reviewerAccess.before, 2);
    assert.equal(data.reviewerAccess.after, 1);
    assert.equal(data.reviewerAccess.backupReviewers, 0);
    assert.deepEqual(data.reviewerAccess.removed.map((user) => user.id), [OLD_REVIEWER.id]);
    assert.equal(data.reviewerAccess.you.id, ADMIN.id);
    assert.equal(data.reviewerAccess.you.addedBack, true, "The preview must say the current reviewer will be added back.");
    assert.equal(data.reviewerAccess.you.role, "admin");
    assert.equal(data.reviewerAccess.you.suspended, false);

    assert.deepEqual(fs.readFileSync(path.join(dataDir, "media", PNG_A)), PNG, "The preview replaced a live media file.");
    assert.deepEqual(fs.readFileSync(path.join(dataDir, "media", PNG_B)), PNG, "The preview changed a kept media file.");
    assert.equal(fs.existsSync(path.join(dataDir, "media", PNG_C)), false, "The preview wrote a new media file into the live folder.");
    assert.equal(fs.readdirSync(path.join(dataDir, "backups")).some((name) => name.startsWith(".preview-")), false, "A preview temp folder was left behind.");

    const invalid = await adminApi("POST", "/api/admin/restore/preview", { backup: { format: "telestore-backup" } });
    assert.equal(invalid.status, 400, "The preview must reject a settings backup.");
  } finally {
    await stopServer(server);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
