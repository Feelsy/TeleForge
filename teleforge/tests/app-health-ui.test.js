"use strict";
/*
 * Browser test for the admin health tab:
 * open the panel, view the check cards, run checks, and pause/resume alerts.
 *
 * Run with: node --test tests/app-health-ui.test.js
 * (The first run on a new machine needs `npx playwright install chromium`.)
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
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "..");
const TOKEN = "health-ui-admin-token";
const LISTING_ID = "c-healthui001";

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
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
let browser = null;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-health-ui-"));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const now = new Date().toISOString();
  const salt = crypto.randomBytes(16).toString("hex");
  const seed = {
    users: [{
      id: "usr_healthui_admin",
      name: "Ada Admin",
      email: "ada@healthui.test",
      role: "admin",
      salt,
      hash: crypto.scryptSync("admin-pass-123", salt, 64).toString("hex"),
      emailVerifiedAt: now,
      createdAt: now
    }],
    sessions: [{
      id: "ses_healthui_a",
      tokenHash: sha256(TOKEN),
      userId: "usr_healthui_admin",
      createdAt: now,
      lastSeenAt: now,
      expiresAt: Date.now() + 1000 * 60 * 60 * 12,
      device: "Test browser",
      csrfToken: "health-ui-csrf"
    }],
    submissions: [],
    published: [{
      id: LISTING_ID,
      ref: "TS-HLTHUI",
      ownerId: "usr_healthui_admin",
      name: "Health UI Helper",
      category: "productivity",
      pitch: "A listing used by the health UI test.",
      link: "https://t.me/healthuihelperbot",
      privacy: "https://teleforge.com/privacy.html",
      worksIn: ["Chats", "Groups", "Channels"],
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
      TELEGRAM_BOT_TOKEN: "",
      TELEGRAM_BOT: "TeleForgeBot",
      TELEGRAM_WEBHOOK_SECRET: "",
      TELEGRAM_WEBHOOK_URL: "",
      TELEGRAM_POLLING: "",
      GEMINI_API_KEY: "",
      AI_REVIEW_API_KEY: "",
      MAIL_HOST: "",
      MONITOR_ENABLED: "0"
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
      if (res.ok) break;
    } catch (error) { /* Not ready yet. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (Date.now() >= deadline) throw new Error(`Server did not answer on ${base}:\n${output}`);
  browser = await chromium.launch();
});

after(async () => {
  if (browser) await browser.close().catch(() => {});
  if (child && child.exitCode === null) {
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    await exited;
    clearTimeout(timer);
  }
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test("admin health tab shows checks, runs a manual check, and pauses alerts", async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addCookies([{ name: "ts_session", value: TOKEN, url: base, httpOnly: true, sameSite: "Lax" }]);
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  try {
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => /Account:/.test(document.querySelector("#accountBtn")?.getAttribute("aria-label") || ""), null, { timeout: 15000 });
    await page.click("#accountBtn");
    await page.locator("#accountAdminPanelBtn").click();
    await page.waitForSelector("#adminPanelDialog[open]", { timeout: 10000 });
    await page.click('#adminPanelTabs [data-panel-tab="health"]');
    await page.waitForSelector('[data-health-card="heartbeat"]', { timeout: 10000 });

    assert.equal(await page.locator('[data-health-card="heartbeat"]').count(), 1);
    assert.equal(await page.locator('[data-health-card="scripted"]').count(), 1);
    assert.equal(await page.locator('[data-health-response="home"]').count(), 1);
    assert.match((await page.locator("#adminPanelBody").textContent()) || "", /Current state/);
    assert.match((await page.locator("#adminPanelBody").textContent()) || "", /Response times/);
    assert.match((await page.locator("#adminPanelBody").textContent()) || "", /Incidents/);

    await page.click("[data-health-check]");
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-health-card="heartbeat"]');
      return Boolean(card && card.querySelector(".panel-scan-chip--ok"));
    }, null, { timeout: 15000 });
    assert.match((await page.locator('[data-health-card="heartbeat"]').textContent()) || "", /OK/);
    assert.match((await page.locator('[data-health-card="scripted"]').textContent()) || "", /OK/);

    await page.fill("#healthMaintReason", "Health UI test");
    await page.click('[data-health-maintenance="start"]');
    await page.waitForSelector('[data-health-maintenance="resume"]', { timeout: 10000 });
    assert.match((await page.locator("#adminPanelBody").textContent()) || "", /Alerts are paused until/);

    await page.click('[data-health-maintenance="resume"]');
    await page.waitForSelector('[data-health-maintenance="start"]', { timeout: 10000 });
    assert.match((await page.locator("#adminPanelBody").textContent()) || "", /Alerts on/);
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});
