"use strict";
/*
 * Browser tests for the install hub:
 * mobile deep links keep startgroup and startchannel, and an unavailable chat
 * type disables Add and QR without making an install link.
 *
 * Run with: node --test tests/install-hub-ui.test.js
 * (The first run on a new machine needs `npx playwright install chromium`.)
 */

const test = require("node:test");
const before = test.before;
const after = test.after;
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "..");
const LISTING_ID = "c-thub002";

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
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-install-ui-"));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const now = new Date().toISOString();
  const seed = {
    users: [{
      id: "usr_ui_builder",
      name: "Bea Builder",
      email: "bea@ui.test",
      role: "user",
      salt: "ui-salt",
      hash: "ui-hash",
      emailVerifiedAt: now,
      createdAt: now
    }],
    sessions: [],
    submissions: [],
    published: [{
      id: LISTING_ID,
      ref: "TS-UI002",
      ownerId: "usr_ui_builder",
      name: "Chats Only Helper",
      category: "productivity",
      pitch: "A chats-only listing used by the install hub UI tests.",
      link: "https://t.me/chatshelperbot",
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
      TELEGRAM_BOT_TOKEN: "",
      TELEGRAM_BOT: "TeleForgeBot",
      TELEGRAM_WEBHOOK_SECRET: "",
      TELEGRAM_WEBHOOK_URL: "",
      TELEGRAM_POLLING: "",
      GEMINI_API_KEY: "",
      AI_REVIEW_API_KEY: "",
      MAIL_HOST: ""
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

test("mobile deep links keep startgroup and startchannel", async () => {
  const context = await browser.newContext({
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  try {
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => typeof telegramDeepLinkFromURL === "function" && typeof detectInstallClient === "function");
    const result = await page.evaluate(() => {
      const code = "inst_c-thub002_abcdef123456";
      return {
        mobile: detectInstallClient().isMobile,
        group: telegramDeepLinkFromURL(`https://t.me/TeleForgeBot?startgroup=${code}`),
        channel: telegramDeepLinkFromURL(`https://t.me/TeleForgeBot?startchannel=${code}`)
      };
    });
    assert.equal(result.mobile, true, "the iPhone user agent is detected as mobile");
    assert.equal(result.group, "tg://resolve?domain=TeleForgeBot&startgroup=inst_c-thub002_abcdef123456");
    assert.equal(result.channel, "tg://resolve?domain=TeleForgeBot&startchannel=inst_c-thub002_abcdef123456");
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

test("an unavailable chat type disables Add and QR in the install hub", async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  const linkRequests = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    if (/\/install\/link$/.test(new URL(request.url()).pathname)) linkRequests.push(request.url());
  });
  try {
    await page.goto(`${base}/#/extension/${LISTING_ID}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#installHub [data-hub-add]:not([disabled])", { timeout: 15000 });
    const add = page.locator("[data-hub-add]");
    const qr = page.locator("[data-hub-qr]");
    assert.equal(await add.isEnabled(), true, "Add is enabled for a supported chat type");
    assert.equal(await qr.isEnabled(), true, "QR is enabled for a supported chat type");

    await page.click('[data-hub-context="group"]');
    await page.waitForFunction(
      () => {
        const button = document.querySelector("[data-hub-add]");
        const note = document.querySelector("[data-hub-context-note]");
        return Boolean(button && button.disabled && /does not work in groups/.test(note?.textContent || ""));
      },
      null,
      { timeout: 10000 }
    );
    assert.equal(await add.isDisabled(), true, "Add is disabled for groups");
    assert.equal(await qr.isDisabled(), true, "QR is disabled for groups");
    assert.match((await page.locator("[data-hub-context-note]").textContent()) || "", /does not work in groups/);
    assert.match((await page.locator("[data-hub-compat]").textContent()) || "", /Not compatible with this chat type/);
    assert.deepEqual(linkRequests, [], "an unavailable chat type must not make an install link");

    await page.click('[data-hub-context="private"]');
    await page.waitForSelector("[data-hub-add]:not([disabled])", { timeout: 10000 });
    await page.waitForSelector("[data-hub-qr]:not([disabled])", { timeout: 10000 });
    assert.equal(await add.isEnabled(), true, "Add comes back for a supported chat type");
    assert.equal(await qr.isEnabled(), true, "QR comes back for a supported chat type");
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});
