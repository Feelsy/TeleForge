"use strict";
/*
 * End-to-end test for store search on the home page.
 *
 * It starts a real server on a free port with a throwaway DATA_DIR, opens the
 * store in a real browser, types a word that matches one built-in listing and
 * checks that only that listing stays in the grid. Then it types a word with no
 * matches and checks the empty state, the empty title, and the Clear search
 * button that brings the full grid back.
 *
 * Run with: npm test
 * (The first run on a new machine needs `npx playwright install chromium`.)
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "..");
const MATCH_TERM = "translate";
const MATCH_NAME = "Lingo";
const MISS_TERM = "zzzzzz-no-such-bot";
const CLEAN_COPY = "Check the spelling, try a shorter word, or show all extensions to see what is in the store.";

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

test("store search: filter the grid to one listing and show the empty state for a term with no matches", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-search-test-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const server = startServer(dataDir, port);
  let browser = null;
  try {
    await waitForServer(base, server);

    browser = await chromium.launch({ channel: "chromium" });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    /* Wait for the built-in listings to replace the loading skeleton. */
    await page.waitForFunction(
      () => document.querySelectorAll("#extGrid .ext-card:not(.ext-card--skeleton)").length === 12,
      null,
      { timeout: 15000 }
    );
    const cardNames = () => page.locator("#extGrid .ext-card h3").allTextContents();
    const allNames = await cardNames();
    assert.equal(allNames.length, 12, "The store did not show all 12 built-in listings.");
    assert.equal(await page.locator("#resultCount").textContent(), "12 extensions");
    assert.equal(await page.locator("#emptyState").isVisible(), false, "The empty state shows before any search.");

    /* A term that matches one listing must leave only that listing in the grid. */
    const search = page.locator("#searchInput");
    await search.fill(MATCH_TERM);
    await page.waitForFunction(
      (term) => document.querySelector("#resultCount")?.textContent === `1 result for “${term}”`,
      MATCH_TERM,
      { timeout: 5000 }
    );
    assert.equal(await page.locator("#extGrid").isVisible(), true, "The grid is hidden while it shows one match.");
    assert.deepEqual(await cardNames(), [MATCH_NAME], "The search did not filter the grid to the matching listing.");
    assert.ok(!(await cardNames()).includes(allNames[0]), "A listing that does not match the search stayed in the grid.");
    assert.equal(await page.locator("#emptyState").isVisible(), false, "The empty state shows while there is a match.");
    assert.equal(await page.locator("#searchClear").isVisible(), true, "The search box clear button did not show.");
    assert.equal(await page.locator("#clearFilters").isVisible(), true, "The clear filters button did not show.");

    /* A term with no matches must show the empty state and hide the grid. */
    await search.fill(MISS_TERM);
    await page.waitForFunction(
      (term) => document.querySelector("#resultCount")?.textContent === `0 results for “${term}”`,
      MISS_TERM,
      { timeout: 5000 }
    );
    assert.equal(await page.locator("#extGrid").isVisible(), false, "The grid still shows with no matches.");
    assert.equal(await page.locator("#extGrid").isHidden(), true, "The grid is not hidden with no matches.");
    assert.equal(await page.locator("#emptyState").isVisible(), true, "The empty state did not show for a term with no matches.");
    assert.equal(await page.locator("#emptyTitle").textContent(), `No matches for “${MISS_TERM}”`);
    assert.equal(await page.locator("#emptyCopy").textContent(), CLEAN_COPY);
    assert.equal(await page.locator("#emptyAction").textContent(), "Clear search");
    assert.equal(await page.locator("#emptyAction").isVisible(), true, "The empty state Clear search button is hidden.");
    assert.equal(await page.locator("#emptyClearSearch").isVisible(), false, "The extra clear button shows when there are no other filters.");

    /* Clear search from the empty state and check that the full grid comes back. */
    await page.locator("#emptyAction").click();
    await page.waitForFunction(
      () => document.querySelector("#resultCount")?.textContent === "12 extensions",
      null,
      { timeout: 5000 }
    );
    assert.equal(await search.inputValue(), "", "Clear search did not empty the search box.");
    assert.equal(await page.locator("#emptyState").isVisible(), false, "The empty state still shows after Clear search.");
    assert.equal(await page.locator("#extGrid").isVisible(), true, "The grid did not come back after Clear search.");
    assert.deepEqual(await cardNames(), allNames, "Clear search did not bring back all 12 listings.");
    assert.equal(await page.locator("#clearFilters").isVisible(), false, "The clear filters button still shows after Clear search.");
    assert.equal(await page.locator("#searchClear").isVisible(), false, "The search box clear button still shows after Clear search.");

    assert.deepEqual(pageErrors, []);
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stopServer(server);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
