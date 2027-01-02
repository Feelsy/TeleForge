"use strict";
/*
 * End-to-end test for the admin backup and restore flow.
 *
 * It starts a real server on a free port with a throwaway DATA_DIR, signs in as a
 * reviewer, downloads the .tar backup from the admin panel in a real browser,
 * changes the store (suspends an account, removes an uploaded file, adds a new
 * upload), then restores the downloaded .tar through the Restore backup dialog.
 *
 * Run with: npm test
 * (The first run on a new machine needs `npx playwright install chromium`.)
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "..");
const ADMIN = { id: "usr_backup_reviewer", name: "Backup Reviewer", email: "reviewer@backup.test", password: "review-pass-123" };
const MEMBER = { id: "usr_backup_member", name: "Backup Member", email: "member@backup.test", password: "member-pass-123" };
/* A real 1x1 PNG. The server checks the file signature on upload and on restore. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}

function seedAccount(base, role, now) {
  const salt = crypto.randomBytes(16).toString("hex");
  return {
    id: base.id,
    name: base.name,
    email: base.email,
    role,
    salt,
    hash: hashPassword(base.password, salt),
    emailVerifiedAt: now,
    createdAt: now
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
      const res = await fetch(`${base}/api/status`);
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

function apiClient(base, cookie, csrfToken = "") {
  return async function request(method, pathname, body) {
    const headers = { Cookie: cookie };
    if (method !== "GET" && method !== "HEAD") {
      headers["X-Requested-With"] = "telestore";
      if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
    }
    let payload;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${base}${pathname}`, { method, headers, body: payload });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (error) { data = null; }
    return { status: res.status, headers: res.headers, data, text };
  };
}

/* Minimal reader for the ustar files the server writes (regular files only). */
function readTarEntries(tar) {
  const entries = [];
  let pos = 0;
  while (pos + 512 <= tar.length) {
    const header = tar.subarray(pos, pos + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const size = parseInt(header.subarray(124, 136).toString("ascii").replace(/\0.*$/, "").trim(), 8);
    assert.ok(Number.isFinite(size), `Invalid tar entry size for ${name}`);
    const start = pos + 512;
    entries.push({ name, data: tar.subarray(start, start + size) });
    pos = start + Math.ceil(size / 512) * 512;
  }
  return entries;
}

test("admin backup and restore: download a .tar, restore it through the dialog, and recover the store", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-backup-test-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const now = new Date().toISOString();
  const seed = {
    users: [seedAccount(ADMIN, "admin", now), seedAccount(MEMBER, "user", now)],
    sessions: [],
    saved: [],
    submissions: [],
    published: [],
    adminLog: []
  };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "db.json"), JSON.stringify(seed));

  const server = startServer(dataDir, port);
  let browser = null;
  try {
    await waitForServer(base, server);

    /* Sign in as the reviewer: password first, then the one-time code from the server log. */
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Requested-With": "telestore" },
      body: JSON.stringify({ email: ADMIN.email, password: ADMIN.password, timezone: "UTC" })
    });
    const loginText = await loginRes.text();
    assert.equal(loginRes.status, 200, `Reviewer sign-in failed: ${loginText}`);
    const loginData = JSON.parse(loginText);
    let sessionToken = /ts_session=([^;]+)/.exec(loginRes.headers.get("set-cookie") || "")?.[1];
    let csrfToken = loginData.csrfToken || "";
    if (!sessionToken && loginData.secondStep === "email") {
      const pattern = /Reviewer sign-in code for reviewer@backup\.test: (\d{6})/i;
      const deadline = Date.now() + 3000;
      let code = "";
      while (Date.now() < deadline && !code) {
        code = (pattern.exec(server.output()) || [])[1] || "";
        if (!code) await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.ok(code, `The server log did not hold a reviewer sign-in code:\n${server.output()}`);
      const codeRes = await fetch(`${base}/api/auth/login/code`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Requested-With": "telestore" },
        body: JSON.stringify({ challenge: loginData.challenge, code, timezone: "UTC" })
      });
      const codeText = await codeRes.text();
      assert.equal(codeRes.status, 200, `Reviewer code step failed: ${codeText}`);
      try { csrfToken = JSON.parse(codeText).csrfToken || ""; } catch (error) { csrfToken = ""; }
      sessionToken = /ts_session=([^;]+)/.exec(codeRes.headers.get("set-cookie") || "")?.[1];
    }
    assert.ok(sessionToken, "Sign-in did not return a session cookie.");
    const cookie = `ts_session=${sessionToken}`;
    const api = apiClient(base, cookie, csrfToken);

    /* Upload the file that must come back from the .tar archive. */
    const uploaded = await api("POST", "/api/media/upload", { mimeType: "image/png", dataBase64: PNG.toString("base64") });
    assert.equal(uploaded.status, 201, `Media upload failed: ${uploaded.text}`);
    const archivedFile = String(uploaded.data.url || "").split("/").pop();
    assert.match(archivedFile, /^[0-9a-f-]+\.png$/);
    const mediaDir = path.join(dataDir, "media");
    const uploadedBytes = fs.readFileSync(path.join(mediaDir, archivedFile));
    assert.ok(uploadedBytes.length > 8, "The sanitized upload was written to disk.");
    assert.deepEqual([...uploadedBytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], "The sanitized upload is still a PNG.");

    /* Open the store in a browser with the reviewer session, then download the backup from the admin panel. */
    browser = await chromium.launch();
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 900 } });
    await context.addCookies([{ name: "ts_session", value: sessionToken, url: base, httpOnly: true, sameSite: "Lax" }]);
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => /Account:/.test(document.querySelector("#accountBtn")?.getAttribute("aria-label") || ""), null, { timeout: 15000 });
    await page.click("#accountBtn");
    await page.locator("#accountAdminPanelBtn").click();
    await page.waitForSelector("#adminPanelDialog[open]", { timeout: 10000 });
    const downloadButton = page.locator("#adminPanelDialog [data-panel-download-backup]").first();
    await downloadButton.waitFor({ state: "visible", timeout: 10000 });

    await downloadButton.click();
    await page.waitForSelector("#panelBackupDialog[open]", { timeout: 10000 });
    await page.fill("#panelBackupPassword", ADMIN.password);
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 15000 }),
      page.click("#panelBackupConfirm")
    ]);
    const archiveName = download.suggestedFilename();
    assert.match(archiveName, /^teleforge-backup-\d{8}-\d{4}\.tar$/, "The admin panel did not download a .tar backup.");
    const tarPath = path.join(dataDir, archiveName);
    await download.saveAs(tarPath);
    const tarBuffer = fs.readFileSync(tarPath);
    const archiveEntries = readTarEntries(tarBuffer);
    const archiveNames = archiveEntries.map((entry) => entry.name);
    assert.ok(archiveNames.includes("db.json"), "The archive is missing db.json.");
    assert.ok(archiveNames.includes(`media/${archivedFile}`), "The archive is missing the uploaded media file.");
    assert.deepEqual(archiveEntries.find((entry) => entry.name === `media/${archivedFile}`).data, uploadedBytes);
    const archivedDb = JSON.parse(archiveEntries.find((entry) => entry.name === "db.json").data.toString("utf8"));
    assert.ok(archivedDb.users.some((user) => user.id === ADMIN.id));
    assert.ok(archivedDb.users.some((user) => user.id === MEMBER.id));
    assert.ok(Array.isArray(archivedDb.media) && archivedDb.media.some((row) => row.filename === archivedFile));

    /* Change the store after the backup: suspend the member, lose the archived file, and add a new upload. */
    const suspended = await api("POST", `/api/admin/users/${MEMBER.id}/suspend`, { suspended: true });
    assert.equal(suspended.status, 200, `Suspend failed: ${suspended.text}`);
    assert.equal(suspended.data.users.find((user) => user.id === MEMBER.id).suspended, true);
    fs.rmSync(path.join(mediaDir, archivedFile), { force: true });
    const extraUpload = await api("POST", "/api/media/upload", { mimeType: "image/png", dataBase64: PNG.toString("base64") });
    assert.equal(extraUpload.status, 201, `Second media upload failed: ${extraUpload.text}`);
    const extraFile = String(extraUpload.data.url || "").split("/").pop();
    assert.notEqual(extraFile, archivedFile);
    assert.equal(fs.existsSync(path.join(mediaDir, archivedFile)), false);
    assert.equal(fs.existsSync(path.join(mediaDir, extraFile)), true);

    /* Click Restore backup, pick the downloaded .tar, and check the dialog before pressing the confirm button. */
    const chooserPromise = page.waitForEvent("filechooser", { timeout: 10000 });
    await page.locator("#adminPanelDialog [data-panel-restore-backup]").first().click();
    const chooser = await chooserPromise;
    await chooser.setFiles(tarPath);
    await page.waitForSelector("#panelRestoreDialog[open]", { timeout: 10000 });
    await page.waitForSelector("#panelRestorePreview:not([hidden]) [data-restore-preview='media']", { timeout: 15000 });

    const summaryText = (await page.locator("#panelRestoreSummary").textContent()) || "";
    assert.match(summaryText, new RegExp(`Archive\\s+${archiveName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+\\(.+\\)\\s+holds the store database and uploaded media files\\.`));
    assert.match(summaryText, /checked and restored when you press Restore backup\./);
    assert.equal(await page.locator("#panelRestoreError").isVisible(), false, "The .tar archive showed an error in the restore dialog.");

    /* The preview shows what will change before the reviewer confirms. */
    const accountsPreview = (await page.locator("[data-restore-preview='accounts']").textContent()) || "";
    assert.match(accountsPreview, /2 → 2/);
    assert.match(accountsPreview, /1 changed/);
    assert.match(accountsPreview, /Backup Member/);
    assert.ok(accountsPreview.includes("suspension (suspended → active)"), "The account preview does not show the suspended account becoming active.");
    const listingsPreview = (await page.locator("[data-restore-preview='listings']").textContent()) || "";
    assert.match(listingsPreview, /No live listing changes/);
    const mediaPreview = (await page.locator("[data-restore-preview='media']").textContent()) || "";
    assert.match(mediaPreview, /1 → 2/);
    assert.match(mediaPreview, /1 added/);
    assert.match(mediaPreview, /1 stay on the server/);
    assert.ok(mediaPreview.includes(archivedFile), "The preview does not name the media file that will come back from the backup.");
    assert.ok(mediaPreview.includes(extraFile), "The preview does not name the media file that stays on the server.");
    const reviewerPreview = (await page.locator("[data-restore-preview='reviewers']").textContent()) || "";
    assert.match(reviewerPreview, /you stay signed in as a reviewer/i);
    assert.match(reviewerPreview, /1 active reviewer now · 1 after restore/);

    const confirmButton = page.locator("#panelRestoreConfirm");
    assert.equal(await confirmButton.isEnabled(), true, "The Restore backup button is disabled for a valid .tar archive.");
    assert.equal(await confirmButton.textContent(), "Restore backup");
    /* The dialog and preview alone must not change the store. */
    assert.equal(fs.existsSync(path.join(mediaDir, archivedFile)), false);
    assert.equal(fs.readdirSync(path.join(dataDir, "backups")).some((name) => name.startsWith(".preview-")), false, "A temporary preview folder was left behind.");

    /* The confirm button asks for the reviewer password again before the live store is replaced. */
    await page.fill("#panelRestorePassword", "");
    await confirmButton.click();
    await page.waitForFunction(() => !document.querySelector("#panelRestoreError")?.hidden, null, { timeout: 5000 });
    assert.match((await page.locator("#panelRestoreError").textContent()) || "", /Enter your password again to restore the store\./);
    assert.equal(fs.existsSync(path.join(mediaDir, archivedFile)), false, "An empty password must not restore the store.");
    await page.fill("#panelRestorePassword", ADMIN.password);
    await confirmButton.click();
    await page.waitForFunction(() => !document.querySelector("#panelRestoreDialog")?.open, null, { timeout: 15000 });
    await page.waitForFunction(
      () => /Backup restored: 2 accounts, 0 live listings, 0 submissions, 1 media file\./.test(document.querySelector("#toastText")?.textContent || ""),
      null,
      { timeout: 15000 }
    );

    /* The panel refreshed from the restore answer: the member is active again. */
    await page.waitForFunction(
      () => /0 suspended/.test(document.querySelector('[data-panel-stat="users"]')?.textContent || ""),
      null,
      { timeout: 10000 }
    );
    assert.deepEqual(pageErrors, []);

    /* Check the server state and the media folder after the restore. */
    const panelAfter = await api("GET", "/api/admin/panel");
    assert.equal(panelAfter.status, 200, `Admin session was lost after restore: ${panelAfter.text}`);
    const memberAfter = panelAfter.data.users.find((user) => user.id === MEMBER.id);
    assert.ok(memberAfter, "The restored store is missing the member account.");
    assert.equal(memberAfter.suspended, false, "The suspended account was not restored.");
    assert.equal(panelAfter.data.overview.users.total, 2);
    assert.equal(panelAfter.data.overview.users.suspended, 0);
    assert.equal(panelAfter.data.overview.server.mediaFiles, 2, "The restored media folder should hold the archived file and the extra file.");
    assert.equal(panelAfter.data.log[0].action, "backup-restore");
    assert.match(panelAfter.data.log[0].text, /Restored the store from a backup archive/);
    assert.match(panelAfter.data.log[0].text, /restored 1 media file/);

    assert.deepEqual(fs.readFileSync(path.join(mediaDir, archivedFile)), uploadedBytes, "The archived media file was not restored.");
    assert.equal(fs.existsSync(path.join(mediaDir, extraFile)), true, "A media file that was not in the archive was removed.");
    assert.ok(fs.readdirSync(dataDir).filter((name) => name.startsWith("db.json.corrupt-")).length === 0);
    assert.ok(fs.existsSync(path.join(dataDir, "backups")), "The pre-restore database backup folder is missing.");
    assert.equal(fs.readdirSync(path.join(dataDir, "backups")).some((name) => name.startsWith(".restore-")), false, "A temporary restore folder was left behind.");
    assert.equal(fs.readdirSync(path.join(dataDir, "backups")).some((name) => name.startsWith(".preview-")), false, "A temporary preview folder was left behind.");
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stopServer(server);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
