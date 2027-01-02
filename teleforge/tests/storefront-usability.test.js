"use strict";
/*
 * Browser checks for the storefront usability features:
 * first-visit guide, command search, saved filters, clear empty states,
 * quick preview, builder steps and hints, undo, keyboard support, and the
 * phone bottom bar.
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
const MISS_TERM = "zzzzzz-no-such-bot";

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

async function waitForCards(page, count = 12) {
  await page.waitForFunction(
    (wanted) => document.querySelectorAll("#extGrid .ext-card:not(.ext-card--skeleton)").length === wanted,
    count,
    { timeout: 15000 }
  );
}

test("storefront usability: guide, command search, saved filters, preview, builder steps, and undo", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-usability-test-"));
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
    await waitForCards(page);

    /* Keyboard skip link and first-visit guide. */
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("skip-link")), true);
    assert.equal(await page.locator("#guidePanel").isVisible(), true);
    const guideText = await page.locator("#guidePanel").innerText();
    assert.match(guideText, /Find a tool/);
    assert.match(guideText, /Check permissions/);
    assert.match(guideText, /Add it to Telegram/);
    assert.equal(await page.locator(".skip-link").count(), 3);

    await page.locator("#guideSkip").click();
    assert.equal(await page.locator("#guidePanel").isVisible(), false);
    assert.equal(await page.evaluate(() => localStorage.getItem("telestore:guide:v1")), "1");
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForCards(page);
    assert.equal(await page.locator("#guidePanel").isVisible(), false);

    /* Command search: arrow keys move through results and Enter opens one. */
    const search = page.locator("#searchInput");
    assert.match(await search.getAttribute("placeholder"), /settings/i);
    await search.focus();
    await search.fill("settings");
    await page.waitForSelector("#searchSuggest .search-suggest-row");
    assert.match(await page.locator("#searchSuggest").innerText(), /Open settings/);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector("#backupDialog")?.open === true);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector("#backupDialog")?.open === false);

    /* Saved filters stay after a reload and Clear all filters removes them. */
    await page.locator("#clearFilters").click();
    await waitForCards(page);
    assert.equal(await search.inputValue(), "");
    assert.equal(await page.evaluate(() => localStorage.getItem("telestore:filters:v1")), null);

    await page.locator('[data-category="finance"]').click();
    await page.locator('[data-tab="top"]').click();
    await search.fill("split");
    await page.waitForFunction(() => document.querySelector("#resultCount")?.textContent === "1 result for “split”");
    const storedFilters = JSON.parse(await page.evaluate(() => localStorage.getItem("telestore:filters:v1")));
    assert.deepEqual(storedFilters, { category: "finance", tab: "top", query: "split" });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => document.querySelector("#searchInput")?.value === "split" &&
        document.querySelector('[data-category="finance"]')?.classList.contains("is-active") &&
        document.querySelector('[data-tab="top"]')?.classList.contains("is-active")
    );
    await waitForCards(page, 1);
    await page.locator("#clearFilters").click();
    await waitForCards(page);
    assert.equal(await search.inputValue(), "");
    assert.equal(await page.locator('[data-category="all"]').getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator('[data-tab="trending"]').getAttribute("aria-pressed"), "true");
    assert.equal(await page.evaluate(() => localStorage.getItem("telestore:filters:v1")), null);

    /* Clear empty state with a single fix button. */
    await page.locator('[data-category="finance"]').click();
    await search.fill(MISS_TERM);
    await page.waitForFunction(() => !document.querySelector("#emptyState")?.hidden);
    assert.match(await page.locator("#emptyCopy").textContent(), /No tools match this search/);
    assert.equal(await page.locator("#emptyAction").textContent(), "Show all tools");
    assert.equal(await page.locator("#emptyClearSearch").isVisible(), false);
    await page.locator("#emptyAction").click();
    await waitForCards(page);
    assert.equal(await search.inputValue(), "");

    /* Quick preview card shows name, chat types, permissions, and install button. */
    await page.locator('[data-preview="polaris"]').click();
    await page.waitForFunction(() => document.querySelector("#quickPreviewDialog")?.open === true);
    await page.waitForFunction(() => document.querySelector("#previewPermissions")?.textContent.includes("Read messages you select"));
    assert.equal(await page.locator("#previewTitle").textContent(), "Polaris AI");
    assert.match(await page.locator("#previewWorksIn").textContent(), /Chats/);
    assert.match(await page.locator("#previewPermissions").textContent(), /Send replies in the current chat/);
    assert.equal(await page.locator("#previewInstallBtn").textContent(), "Add to Telegram");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector("#quickPreviewDialog")?.open === false);

    /* Builder form steps, progress state, and inline hints. */
    await page.locator(".header-cta").click();
    await page.waitForFunction(() => document.querySelector("#builderDialog")?.open === true);
    assert.equal(await page.locator("#builderStepCount").textContent(), "Step 1 of 3");
    assert.equal(await page.locator('[data-step-indicator="1"] [data-step-state]').textContent(), "Current");
    assert.equal(await page.locator('[data-step-indicator="2"] [data-step-state]').textContent(), "Left");
    assert.equal(await page.locator("#submitBtn").isVisible(), false);
    assert.equal(await page.locator("#subLink").isVisible(), false);
    assert.match(await page.locator("#subName").getAttribute("aria-describedby"), /subNameHint/);
    assert.match(await page.locator("#subNameHint").textContent(), /Example: Starry Night/);
    assert.match(await page.locator("#subPitchHint").textContent(), /Example:/);
    await page.locator("#builderNextBtn").click();
    assert.equal(await page.locator("#builderStepCount").textContent(), "Step 1 of 3");
    assert.equal(await page.locator("#subNameError").isVisible(), true);
    await page.locator("#subName").fill("Starry Night");
    await page.locator("#subCategory").selectOption("ai");
    await page.locator("#subPitch").fill("Turns long group threads into short answers for busy teams.");
    await page.locator("#builderNextBtn").click();
    assert.equal(await page.locator("#builderStepCount").textContent(), "Step 2 of 3");
    assert.equal(await page.locator('[data-step-indicator="1"] [data-step-state]').textContent(), "Done");
    assert.equal(await page.locator('[data-step-indicator="2"] [data-step-state]').textContent(), "Current");
    assert.equal(await page.locator('[data-step-indicator="3"] [data-step-state]').textContent(), "Left");
    assert.equal(await page.locator("#subLink").isVisible(), true);
    await page.locator("#subLink").fill("https://t.me/starry_bot");
    await page.locator("#subEmail").fill("support@example.com");
    await page.locator("#subPrivacy").fill("https://example.com/privacy");
    await page.locator("#builderNextBtn").click();
    assert.equal(await page.locator("#builderStepCount").textContent(), "Step 3 of 3");
    assert.equal(await page.locator('[data-step-indicator="2"] [data-step-state]').textContent(), "Done");
    assert.equal(await page.locator("#submitBtn").isVisible(), true);
    assert.equal(await page.locator("#builderNextBtn").isVisible(), false);
    await page.locator("#builderDialog .form-actions [data-close-builder]").click();
    await page.waitForFunction(() => document.querySelector("#builderDialog")?.open === false);

    /* Undo after removing a saved tool. */
    await page.evaluate(() => {
      localStorage.setItem("telestore:added:v1", JSON.stringify(["polaris"]));
      localStorage.setItem("telestore:added-at:v1", JSON.stringify({ polaris: Date.now() }));
      localStorage.setItem("telestore:guest-saved:v1", "1");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForCards(page);
    await page.locator("#libraryBtn").click();
    await page.waitForFunction(() => document.querySelector("#libraryDialog")?.open === true);
    await page.waitForSelector('[data-remove="polaris"]');
    await page.locator('[data-remove="polaris"]').click();
    await page.waitForSelector("#toastUndo", { state: "visible", timeout: 3000 });
    assert.equal(await page.locator("#toastUndo").isVisible(), true);
    assert.match(await page.locator("#toastText").textContent(), /removed from My extensions/);
    await page.locator("#toastUndo").click();
    await page.waitForSelector('[data-remove="polaris"]');
    assert.match(await page.evaluate(() => localStorage.getItem("telestore:added:v1")), /polaris/);

    assert.deepEqual(pageErrors, []);
    await context.close();
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stopServer(server);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("storefront usability: phone bottom bar is fixed, easy to tap, and opens search, library, and account", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-mobile-bar-test-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const server = startServer(dataDir, port);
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
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await waitForCards(page);

    const bar = page.locator("#mobileBottomBar");
    assert.equal(await bar.isVisible(), true);
    const barInfo = await bar.evaluate((element) => {
      const style = getComputedStyle(element);
      return { position: style.position, bottom: style.bottom };
    });
    assert.equal(barInfo.position, "fixed");
    assert.equal(barInfo.bottom, "0px");
    const labels = await page.locator("#mobileBottomBar .mobile-bottom-link").allInnerTexts();
    assert.deepEqual(labels.map((text) => text.trim()), ["Home", "Search", "Library", "Account"]);
    const heights = await page.locator("#mobileBottomBar .mobile-bottom-link").evaluateAll((items) => items.map((item) => item.getBoundingClientRect().height));
    assert.equal(heights.every((height) => height >= 44), true);

    await page.locator("#mobileBottomBar [data-bottom-search]").click();
    await page.waitForFunction(() => document.activeElement?.id === "searchInput");

    await page.locator("#mobileBottomBar [data-open-library]").click();
    await page.waitForFunction(() => document.querySelector("#libraryDialog")?.open === true);
    await page.locator("#libraryClose").click();
    await page.waitForFunction(() => document.querySelector("#libraryDialog")?.open === false);

    await page.locator("#mobileBottomBar [data-open-account]").click();
    await page.waitForFunction(() => document.querySelector("#accountDialog")?.open === true);

    assert.deepEqual(pageErrors, []);
    await context.close();
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stopServer(server);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
