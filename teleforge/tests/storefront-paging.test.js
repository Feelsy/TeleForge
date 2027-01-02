"use strict";
/*
 * Browser checks for paged storefront listings:
 * the first request sends page and limit, scrolling and Load more fetch page 2,
 * and a removed live listing leaves the storefront after a refresh.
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
const PAGE_LIMIT = 24;
const LIVE_COUNT = 30;
const TOTAL_COUNT = LIVE_COUNT + 12;
const REMOVED_ID = "c-pg25";
const KEPT_ID = "c-pg26";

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
      TELEGRAM_BOT: "TeleForgeBot",
      TELEGRAM_WEBHOOK_URL: "",
      TELEGRAM_WEBHOOK_SECRET: "",
      TELEGRAM_POLLING: "",
      GEMINI_API_KEY: "",
      AI_REVIEW_API_KEY: "",
      MAIL_HOST: "",
      MONITOR_ENABLED: "0"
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

function makeSeed() {
  const now = new Date().toISOString();
  const salt = crypto.randomBytes(16).toString("hex");
  const published = Array.from({ length: LIVE_COUNT }, (_, index) => ({
    id: `c-pg${String(index + 1).padStart(2, "0")}`,
    ref: `TS-PG${String(index + 1).padStart(2, "0")}`,
    ownerId: "usr_paging_admin",
    name: `Paged Tool ${index + 1}`,
    category: "productivity",
    pitch: `A seeded listing used to check paged loading number ${index + 1}.`,
    link: `https://t.me/pagedtool${index + 1}bot`,
    privacy: "https://teleforge.com/privacy.html",
    worksIn: ["Chats", "Groups"],
    media: [],
    publishedAt: new Date(Date.parse(now) - index * 60000).toISOString()
  }));
  return {
    users: [{
      id: "usr_paging_admin",
      name: "Ada Admin",
      email: "ada@paging.test",
      role: "admin",
      salt,
      hash: crypto.scryptSync("admin-pass-123", salt, 64).toString("hex"),
      emailVerifiedAt: now,
      createdAt: now
    }],
    sessions: [],
    submissions: [],
    published,
    media: [],
    adminLog: []
  };
}

async function waitForCards(page, count) {
  await page.waitForFunction(
    (wanted) => document.querySelectorAll("#extGrid .ext-card:not(.ext-card--skeleton)").length === wanted,
    count,
    { timeout: 15000 }
  );
}

test("storefront paging: initial request, scroll and Load more load page 2, and removed listings leave after refresh", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-paging-test-"));
  fs.writeFileSync(path.join(dataDir, "db.json"), JSON.stringify(makeSeed()));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let server = startServer(dataDir, port);
  let browser = null;
  try {
    await waitForServer(base, server);
    browser = await chromium.launch({ channel: "chromium" });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addInitScript(() => {
      try { localStorage.setItem("telestore:guide:v1", "1"); } catch (error) {}
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    const extensionRequests = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname === "/api/extensions") extensionRequests.push(url);
    });

    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await waitForCards(page, PAGE_LIMIT);

    /* The first grid request asks for page 1 with a limit. */
    assert.equal(extensionRequests.length, 1);
    assert.equal(extensionRequests[0].searchParams.get("page"), "1");
    assert.equal(extensionRequests[0].searchParams.get("limit"), String(PAGE_LIMIT));
    assert.equal(await page.locator("#resultRange").innerText(), `Showing ${PAGE_LIMIT} of ${TOTAL_COUNT} extensions`);

    /* Scrolling to the end fetches page 2. */
    extensionRequests.length = 0;
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
    await waitForCards(page, TOTAL_COUNT);
    const scrollRequest = extensionRequests.find((url) => url.searchParams.get("page") === "2");
    assert.ok(scrollRequest, "scrolling did not request page 2");
    assert.equal(scrollRequest.searchParams.get("limit"), String(PAGE_LIMIT));
    assert.equal(extensionRequests.every((url) => url.searchParams.has("page") && url.searchParams.has("limit")), true);
    assert.equal(await page.locator("#resultRange").innerText(), `Showing ${TOTAL_COUNT} of ${TOTAL_COUNT} extensions`);

    /* Load more also fetches page 2 on a fresh page. Keep focus in the grid so the scroll fallback stays idle. */
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await waitForCards(page, PAGE_LIMIT);
    extensionRequests.length = 0;
    await page.locator("#extGrid .ext-link").first().focus();
    await page.locator("#loadMore").click();
    await waitForCards(page, TOTAL_COUNT);
    const loadMoreRequest = extensionRequests.find((url) => url.searchParams.get("page") === "2");
    assert.ok(loadMoreRequest, "Load more did not request page 2");
    assert.equal(loadMoreRequest.searchParams.get("limit"), String(PAGE_LIMIT));
    assert.equal(await page.locator("#loadMore").isHidden(), true);

    /* Refresh after a live listing is removed: all requests stay paged, and the removed row leaves the list. */
    await stopServer(server);
    const dbFile = path.join(dataDir, "db.json");
    const db = JSON.parse(fs.readFileSync(dbFile, "utf8"));
    db.published = db.published.filter((row) => row.id !== REMOVED_ID);
    fs.writeFileSync(dbFile, JSON.stringify(db));
    server = startServer(dataDir, port);
    await waitForServer(base, server);

    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    extensionRequests.length = 0;
    await page.evaluate(() => loadPublished());
    await page.waitForFunction(
      (wanted) => document.querySelector("#resultCount")?.textContent === wanted,
      `${TOTAL_COUNT - 1} extensions`,
      { timeout: 15000 }
    );
    assert.equal(extensionRequests.length >= 2, true);
    assert.equal(extensionRequests.every((url) => url.searchParams.has("page") && url.searchParams.has("limit")), true, "a refresh request did not send page and limit");
    assert.equal(await page.evaluate((id) => EXTENSIONS.some((ext) => ext.id === id), REMOVED_ID), false);
    assert.equal(await page.evaluate((id) => EXTENSIONS.some((ext) => ext.id === id), KEPT_ID), true);
    assert.equal(await page.locator(`#extGrid .ext-card[data-ext-id="${REMOVED_ID}"]`).count(), 0);
    assert.equal(await page.locator("#resultRange").innerText(), `Showing ${PAGE_LIMIT} of ${TOTAL_COUNT - 1} extensions`);

    assert.deepEqual(pageErrors, []);
    await context.close();
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stopServer(server);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
