#!/usr/bin/env node
/* =========================================================
   TeleForge server
   Serves files/ and a small JSON API for accounts, saved
   extensions, builder submissions, and admin review.
   Zero dependencies. Data lives in data/db.json.
   ========================================================= */
"use strict";

const http = require("node:http");
const fs = require("node:fs");
const vm = require("node:vm");
const zlib = require("node:zlib");
const path = require("node:path");
const crypto = require("node:crypto");
const tls = require("node:tls");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { runStaticSecurityScan, computeRiskAndStatus, scanListing } = require("./lib/security-scanner");
const { buildTelegramArtifacts, buildTelegramCsp } = require("./lib/telegram-exporter");
const { ENGINE_VERSION, ENGINE_DEFAULTS, BLOCKABLE_CHECKS, normalizeEngineSettings, evaluateSubmission } = require("./lib/review-engine");
const { aiEnvConfig, checkWithAI } = require("./lib/ai-reviewer");
const { runLimited, getSharedCache, cacheKey, createTtlCache } = require("./lib/ai-limiter");
const { withRetry, isRetryableError } = require("./lib/retry");
const { createWorkerQueue } = require("./lib/background-worker");
const searchLib = require("./lib/search");
const webPush = require("./lib/web-push");
const webauthn = require("./lib/webauthn");
const { sanitizeMedia } = require("./lib/media-sanitize");
const backupCrypto = require("./lib/backup-crypto");
const { qrSvg } = require("./lib/qr-code");

const ROOT = __dirname;
const APP_VERSION = (() => {
  try { return String(require("./package.json").version || "unknown"); } catch (error) { return "unknown"; }
})();
const FILES_DIR = path.join(ROOT, "files");
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, "data"));
const DB_FILE = path.join(DATA_DIR, "db.json");
const PORT = (() => {
  const raw = Number(process.env.PORT || 3000);
  return Number.isInteger(raw) && raw > 0 && raw <= 65535 ? raw : 3000;
})();
const HOST = process.env.HOST || "0.0.0.0";

const SESSION_DAYS = 30;
/* Reviewers can change the store, so their sessions end much sooner than member sessions. */
const REVIEWER_SESSION_HOURS = 12;
const SESSION_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;
const REVIEWER_SESSION_MS = REVIEWER_SESSION_HOURS * 60 * 60 * 1000;
const REVIEWER_CODE_TTL_MS = 10 * 60 * 1000;
const REVIEWER_CODE_MAX_ATTEMPTS = 5;
const MAX_BODY = 64 * 1024;
const TOOL_BODY_LIMIT = 256 * 1024;
const MEDIA_BODY_LIMIT = 22 * 1024 * 1024;
const RESTORE_BODY_LIMIT = 12 * 1024 * 1024;
const COOKIE_NAME = "ts_session";

const ADMIN_EMAILS = String(process.env.ADMIN_EMAILS || "")
  .split(",")
  .map((value) => value.trim().toLowerCase())
  .filter(Boolean);
const TELEGRAM_BOT = String(process.env.TELEGRAM_BOT || "TeleForgeBot").trim().replace(/^@/, "") || "TeleForgeBot";
const TELEGRAM_HANDOFF = process.env.TELEGRAM_HANDOFF === "miniapp" ? "miniapp" : "bot";
/* Short name of the bot's Mini App from BotFather (/newapp). It makes a direct Mini App link: t.me/<bot>/<app>. */
const TELEGRAM_APP = String(process.env.TELEGRAM_APP || "").trim().replace(/^@/, "").replace(/[^A-Za-z0-9_]/g, "").slice(0, 64);
const TELEGRAM_BOT_TOKEN = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
const TELEGRAM_API_BASE = String(process.env.TELEGRAM_API_BASE || "https://api.telegram.org").trim().replace(/\/+$/, "");
const PUBLIC_URL = String(process.env.PUBLIC_URL || "").trim().replace(/\/+$/, "");
/* Final site address. The page head (canonical, share links), robots.txt, and sitemap.xml use it.
   The files on disk hold this address; when PUBLIC_URL names a different host (for example a test
   host), the server swaps it for PUBLIC_URL on the way out. */
const SITE_ADDRESS_SAMPLE = "https://teleforge.com";
const SITE_ADDRESS = PUBLIC_URL || SITE_ADDRESS_SAMPLE;
/* Contact address in the footer, the bug reporter, and the legal pages.
   The files on disk hold this address; when CONTACT_EMAIL is set to a different mailbox, the server
   swaps it in on the way out. */
const CONTACT_EMAIL_SAMPLE = "hello@teleforge.com";
const CONTACT_EMAIL = (() => {
  const value = String(process.env.CONTACT_EMAIL || "").trim();
  if (!value) return CONTACT_EMAIL_SAMPLE;
  if (!/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(value)) {
    console.warn("CONTACT_EMAIL is not a valid email address; the sample address stays.");
    return CONTACT_EMAIL_SAMPLE;
  }
  return value;
})();
const TELEGRAM_WEBHOOK_URL = String(process.env.TELEGRAM_WEBHOOK_URL || (PUBLIC_URL ? `${PUBLIC_URL}/api/telegram/webhook` : "")).trim();
const TELEGRAM_WEBHOOK_SECRET = String(process.env.TELEGRAM_WEBHOOK_SECRET || "").trim();
const TELEGRAM_POLLING = process.env.TELEGRAM_POLLING === "1";
const COOKIE_SECURE = process.env.COOKIE_SECURE === "1";
const PACKAGE_SIGNING_SECRET = String(process.env.PACKAGE_SIGNING_SECRET || "").trim();
const GEMINI_API_KEY = String(process.env.GEMINI_API_KEY || "").trim();
const GEMINI_MODEL = String(process.env.GEMINI_MODEL || "gemini-2.5-flash").trim();
const GEMINI_API_BASE = String(process.env.GEMINI_API_BASE || "https://generativelanguage.googleapis.com").trim().replace(/\/+$/, "");

/* ---------- App health monitor settings ---------- */
function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}
const MONITOR_ENABLED = process.env.MONITOR_ENABLED !== "0";
const MONITOR_TICK_MS = Math.max(1000, positiveNumber(process.env.MONITOR_TICK_MS, 60 * 1000));
const MONITOR_RESPONSE_WINDOW_MS = Math.max(1000, positiveNumber(process.env.MONITOR_RESPONSE_WINDOW_MS, 5 * 60 * 1000));
const MONITOR_RESPONSE_LIMITS = {
  home: positiveNumber(process.env.MONITOR_HOME_LIMIT_MS, 1500),
  api: positiveNumber(process.env.MONITOR_API_LIMIT_MS, 800),
  miniapp: positiveNumber(process.env.MONITOR_MINIAPP_LIMIT_MS, 1500)
};
const MONITOR_DB_INTERVAL_MS = Math.max(1000, positiveNumber(process.env.MONITOR_DB_INTERVAL_MS, 5 * 60 * 1000));
const MONITOR_SCRIPTED_INTERVAL_MS = Math.max(1000, positiveNumber(process.env.MONITOR_SCRIPTED_INTERVAL_MS, 15 * 60 * 1000));
const MONITOR_CERT_INTERVAL_MS = Math.max(1000, positiveNumber(process.env.MONITOR_CERT_INTERVAL_MS, 6 * 60 * 60 * 1000));
const MONITOR_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const MONITOR_BACKUP_MAX_AGE_MS = Math.max(1000, positiveNumber(process.env.MONITOR_BACKUP_MAX_AGE_MS, 24 * 60 * 60 * 1000));
const MONITOR_INSTALL_WINDOW_MS = Math.max(1000, positiveNumber(process.env.MONITOR_INSTALL_WINDOW_MS, 60 * 60 * 1000));
const MONITOR_INSTALL_MIN = Math.max(1, positiveNumber(process.env.MONITOR_INSTALL_MIN, 3));
const MONITOR_INSTALL_FAIL_LIMIT = Math.max(1, positiveNumber(process.env.MONITOR_INSTALL_FAIL_LIMIT, 5));
const MONITOR_TELEGRAM_PENDING_LIMIT = Math.max(1, positiveNumber(process.env.MONITOR_TELEGRAM_PENDING_LIMIT, 10));
const MONITOR_ERROR_JUMP = Math.max(2, positiveNumber(process.env.MONITOR_ERROR_JUMP, 5));
const MONITOR_ERROR_WINDOW_MS = 5 * 60 * 1000;
const MONITOR_ERROR_COOLDOWN_MS = 10 * 60 * 1000;
const MONITOR_CERT_DAYS = Math.max(1, positiveNumber(process.env.MONITOR_CERT_DAYS, 14));
const MONITOR_ALERT_TELEGRAM_TIMEOUT_MS = 5000;

/* Password reset email. Mail is off until MAIL_HOST is set. */
const MAIL_HOST = String(process.env.MAIL_HOST || "").trim();
const MAIL_SECURE = process.env.MAIL_SECURE === "1";
const MAIL_PORT = (() => {
  const raw = Number(String(process.env.MAIL_PORT || "").trim());
  return Number.isInteger(raw) && raw >= 1 && raw <= 65535 ? raw : (MAIL_SECURE ? 465 : 587);
})();
const MAIL_USER = String(process.env.MAIL_USER || "").trim();
const MAIL_PASS = String(process.env.MAIL_PASS || "");
const MAIL_FROM = (() => {
  const raw = String(process.env.MAIL_FROM || "").trim();
  if (raw) return raw;
  const domain = MAIL_USER.includes("@") ? MAIL_USER.split("@").pop() : "localhost";
  return `TeleForge <no-reply@${domain}>`;
})();
const RESET_TTL_MS = 30 * 60 * 1000;
const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const TELEGRAM_RETRY_ATTEMPTS = Math.max(1, Math.min(8, Math.floor(positiveNumber(process.env.TELEGRAM_RETRY_ATTEMPTS, 3))));
const TELEGRAM_RETRY_BASE_MS = Math.min(5000, Math.max(0, positiveNumber(process.env.TELEGRAM_RETRY_BASE_MS, 250)));
const MAIL_RETRY_ATTEMPTS = Math.max(1, Math.min(8, Math.floor(positiveNumber(process.env.MAIL_RETRY_ATTEMPTS, 3))));
const MAIL_RETRY_BASE_MS = Math.min(5000, Math.max(0, positiveNumber(process.env.MAIL_RETRY_BASE_MS, 250)));
const LIST_CACHE_TTL_MS = Math.max(1000, positiveNumber(process.env.LIST_CACHE_TTL_MS, 15 * 1000));
const CLEANUP_INTERVAL_MS = Math.max(1000, positiveNumber(process.env.CLEANUP_INTERVAL_MS, 60 * 60 * 1000));
const IDEMPOTENCY_TTL_MS = Math.max(1000, positiveNumber(process.env.IDEMPOTENCY_TTL_MS, 10 * 60 * 1000));
const LOG_KEEP_DAYS = Math.max(1, positiveNumber(process.env.LOG_KEEP_DAYS, 90));
const CSP_LOG_KEEP_DAYS = Math.max(1, positiveNumber(process.env.CSP_LOG_KEEP_DAYS, 30));
const NOTICE_KEEP_DAYS = Math.max(1, positiveNumber(process.env.NOTICE_KEEP_DAYS, 60));
const MAX_REVIEWER_NOTICES = 50;
const MAX_ISSUE_REPORTS = 500;
const ISSUE_CATEGORIES = new Set(["notifications", "popups", "cache", "bot-reply", "client-wrapper", "account", "other"]);
const ISSUE_REF_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const CATEGORY_IDS = ["ai", "productivity", "finance", "design", "music", "lifestyle", "developer"];
const WORKS_IN = ["Chats", "Groups", "Channels"];
/* The test checklist in the Test in Telegram window. Ids match BUILDER_CHECKLIST in features.js. */
const BUILDER_CHECKLIST_IDS = ["open", "main", "buttons", "mobile", "desktop", "errors"];

/* The eight test methods in the Test in Telegram window. Ids match BUILDER_TEST_METHODS in features.js. */
const BUILDER_TEST_METHOD_IDS = ["chat", "link", "group", "web-a", "web-k", "desktop", "phone", "account"];

/* The Telegram clients an uploader can mark as tested. Ids match BUILDER_TEST_CLIENTS in features.js. */
const BUILDER_CLIENT_IDS = ["android", "ios", "desktop", "macos", "web-a", "web-k"];

function cleanChecklist(input) {
  if (!Array.isArray(input)) return [];
  return BUILDER_CHECKLIST_IDS.filter((id) => input.includes(id));
}

function cleanMethods(input) {
  if (!Array.isArray(input)) return [];
  return BUILDER_TEST_METHOD_IDS.filter((id) => input.includes(id));
}

function cleanClients(input) {
  if (!Array.isArray(input)) return [];
  return BUILDER_CLIENT_IDS.filter((id) => input.includes(id));
}
const EXT_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const REF_RE = /^TS-[A-Z0-9]{4,10}$/;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8"
};
const HIDDEN_STATIC = new Set(["launch.md", ".freebuff-project-files.json"]);

/* ---------- Tiny JSON database ---------- */
function defaultMonitoringState() {
  return {
    startedAt: new Date().toISOString(),
    checks: {},
    incidents: [],
    alerts: [],
    response: { windowSeconds: Math.round(MONITOR_RESPONSE_WINDOW_MS / 1000), categories: {} },
    slowRequests: [],
    errors: [],
    installFlow: { buckets: {}, lastAlertAt: "" },
    daily: {},
    maintenance: { until: "", reason: "", setAt: "", setBy: "" },
    weekly: { baseAt: "", lastSentAt: "", lastReport: null },
    lastRunAt: "",
    lastRuns: {}
  };
}

function emptyDB() {
  return {
    users: [],
    sessions: [],
    saved: [],
    media: [],
    sync: [],
    submissions: [],
    published: [],
    takenDown: [],
    showcaseRequests: [],
    reviewerNotices: [],
    telegramLinks: [],
    telegramConnected: [],
    telegramTickets: [],
    telegramUpdates: [],
    activity: [],
    passwordResets: [],
    emailVerifications: [],
    reviewerInvites: [],
    reviewerLogins: [],
    issueReports: [],
    notifications: [],
    stats: {},
    compat: { clients: {}, checks: {}, requests: {} },
    statusHistory: {},
    monitoring: defaultMonitoringState(),
    engine: { ...ENGINE_DEFAULTS },
    adminLog: [],
    reviews: [],
    collections: [],
    builderProfiles: [],
    listingFeedback: [],
    questions: [],
    follows: [],
    contentReports: [],
    listingEdits: [],
    builderTokens: [],
    pushSubscriptions: [],
    passkeys: [],
    adminApprovals: [],
    installs: [],
    installSessions: [],
    installConfigs: [],
    installUpdates: [],
    cspReports: [],
    vapid: null,
    signingKey: ""
  };
}

/* Rolling backups of db.json live next to it. Each save keeps the previous valid file. */
const BACKUP_DIR = path.join(DATA_DIR, "backups");
const BACKUP_KEEP = 20;
/* One save can happen many times a minute (view counts, for example). Keep at most one rolling backup per interval, so the 20 backups cover real time and not a few seconds. */
const BACKUP_MIN_INTERVAL_MS = 5 * 60 * 1000;
let backupSeq = 0;

function backupFileName(date = new Date()) {
  const stamp = date.toISOString().replace(/[-:.]/g, "");
  backupSeq += 1;
  return `db-${stamp}-${String(backupSeq).padStart(3, "0")}.json`;
}

/* Newest first. Names start with the UTC time, so a plain sort works. */
function listBackupFiles() {
  try {
    return fs.readdirSync(BACKUP_DIR).filter((name) => /^db-.*\.json$/.test(name)).sort().reverse();
  } catch (error) {
    return [];
  }
}

function pruneBackups() {
  listBackupFiles().slice(BACKUP_KEEP).forEach((name) => {
    try { fs.unlinkSync(path.join(BACKUP_DIR, name)); } catch (error) {}
  });
}

function writeBackupText(text) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  /* Rolling backups hold password hashes and session hashes, so they are encrypted at rest. */
  fs.writeFileSync(path.join(BACKUP_DIR, backupFileName()), backupCrypto.encryptBackupText(text, DATA_DIR));
  pruneBackups();
}

function backupInfo() {
  const names = listBackupFiles();
  let latestAt = null;
  if (names.length) {
    try { latestAt = fs.statSync(path.join(BACKUP_DIR, names[0])).mtime.toISOString(); } catch (error) { latestAt = null; }
  }
  let corruptCount = 0;
  try { corruptCount = fs.readdirSync(DATA_DIR).filter((name) => name.startsWith("db.json.corrupt-")).length; } catch (error) { corruptCount = 0; }
  return { count: names.length, keep: BACKUP_KEEP, latestAt, corruptCount };
}

/* True when the newest rolling backup is old enough to write another one. */
function backupDue() {
  const names = listBackupFiles();
  if (!names.length) return true;
  try {
    return Date.now() - fs.statSync(path.join(BACKUP_DIR, names[0])).mtimeMs >= BACKUP_MIN_INTERVAL_MS;
  } catch (error) {
    return true;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/* Every list and object a valid store database can hold. Restore ignores any other key. */
const RESTORE_ARRAY_KEYS = [
  ["submissions", "submissions"], ["published", "live listings"], ["saved", "saved lists"], ["media", "uploaded media"], ["sessions", "signed-in sessions"],
  ["issueReports", "bug reports"], ["notifications", "notices"], ["takenDown", "taken-down listings"], ["showcaseRequests", "showcase updates"],
  ["reviewerNotices", "reviewer notices"], ["reviewerInvites", "reviewer invites"], ["sync", "settings backups"], ["activity", "activity"],
  ["telegramLinks", "Telegram links"], ["telegramConnected", "Telegram connections"], ["telegramTickets", "Telegram tickets"],
  ["telegramUpdates", "Telegram updates"], ["passwordResets", "password resets"], ["emailVerifications", "email verifications"], ["reviewerLogins", "reviewer sign-in codes"], ["adminLog", "action log"],
  ["reviews", "reviews"], ["collections", "collections"], ["builderProfiles", "builder profiles"], ["listingFeedback", "listing feedback"], ["questions", "listing questions"],
  ["follows", "builder follows"], ["contentReports", "content reports"], ["listingEdits", "listing edit requests"], ["builderTokens", "builder API tokens"], ["pushSubscriptions", "push subscriptions"],
  ["passkeys", "passkeys"], ["adminApprovals", "reviewer approvals"], ["installs", "installed tools"], ["installSessions", "install sessions"],
  ["installConfigs", "install setups"], ["installUpdates", "install updates"], ["cspReports", "CSP reports"]];
const RESTORE_OBJECT_KEYS = [["stats", "stats"], ["compat", "compatibility checks"], ["statusHistory", "status history"], ["monitoring", "app health data"], ["engine", "review engine settings"]];

/* Checks a chosen backup file before it may replace the store database. Returns "" when it looks right. */
function restoreBackupProblem(raw) {
  const pick = "Choose a file made with Download backup in the admin panel.";
  if (!isPlainObject(raw)) return `This file is not a TeleForge store backup. ${pick}`;
  if (raw.format === "telestore-backup") return `That is a Backup & sync settings file, not a store backup. ${pick}`;
  if (!Array.isArray(raw.users) || !raw.users.length) return `This file is not a TeleForge store backup: it has no accounts. ${pick}`;
  if (!raw.users.every((user) => isPlainObject(user) && typeof user.id === "string" && user.id && typeof user.email === "string" && user.email)) {
    return `This file is not a TeleForge store backup: an account record is damaged. ${pick}`;
  }
  for (const [key, label] of RESTORE_ARRAY_KEYS) {
    if (raw[key] !== undefined && !Array.isArray(raw[key])) return `This file is not a TeleForge store backup: the ${label} list is damaged. ${pick}`;
  }
  for (const [key, label] of RESTORE_OBJECT_KEYS) {
    if (raw[key] !== undefined && !isPlainObject(raw[key])) return `This file is not a TeleForge store backup: the ${label} settings are damaged. ${pick}`;
  }
  return "";
}

/* ---------- Restore preview: compare the live store with a chosen backup before a reviewer confirms ---------- */
function restorePreviewRole(value) {
  return value === "admin" ? "admin" : "user";
}

function restorePreviewUserRow(user, { fromBackup = false, forced = false, rawHash = "" } = {}) {
  const verified = fromBackup && typeof user.emailVerifiedAt === "undefined" ? true : Boolean(user.emailVerifiedAt);
  return {
    id: cleanText(user.id, 80),
    name: cleanText(user.name, 80),
    email: cleanText(user.email, 160),
    role: restorePreviewRole(user.role),
    suspended: Boolean(user.suspended),
    verified: forced ? true : verified,
    _hash: String(rawHash || "")
  };
}

function restorePreviewPublicUser(row) {
  return { id: row.id, name: row.name, email: row.email, role: row.role, suspended: row.suspended, verified: row.verified };
}

function restorePreviewActiveReviewer(row) {
  return row.role === "admin" && !row.suspended && row.verified;
}

function restorePreviewListingRow(pub) {
  const media = Array.isArray(pub.media) ? pub.media : [];
  return {
    id: cleanText(pub.id, 80),
    ref: cleanText(pub.ref, 40),
    name: cleanText(pub.name, 80) || "Untitled listing",
    category: cleanText(pub.category, 40),
    pitch: cleanText(pub.pitch, 200),
    link: cleanText(pub.link, 400),
    publishedAt: cleanText(pub.publishedAt, 40),
    _mediaCount: media.length,
    _mediaKey: media.map((item) => cleanText(item && item.url, 200)).join("|")
  };
}

function restorePreviewPublicListing(row) {
  return { id: row.id, ref: row.ref, name: row.name, category: row.category, publishedAt: row.publishedAt };
}

function restorePreviewFirstMap(rows, key) {
  const map = new Map();
  rows.forEach((row) => {
    if (!map.has(row[key])) map.set(row[key], row);
  });
  return map;
}

function restorePreviewUserChange(field, before, after) {
  if (field === "role") return { from: before.role === "admin" ? "reviewer" : "user", to: after.role === "admin" ? "reviewer" : "user" };
  if (field === "suspended") return { from: before.suspended ? "suspended" : "active", to: after.suspended ? "suspended" : "active" };
  if (field === "verified") return { from: before.verified ? "verified" : "unverified", to: after.verified ? "verified" : "unverified" };
  if (field === "password") return { from: "", to: "" };
  return { from: before[field], to: after[field] };
}

function restorePreviewListingChange(field, before, after) {
  if (field === "media") return { from: before._mediaCount, to: after._mediaCount };
  if (field === "pitch" || field === "link") return { from: "", to: "" };
  return { from: before[field], to: after[field] };
}

function restorePreviewCompareUsers(beforeRows, afterRows) {
  const beforeMap = restorePreviewFirstMap(beforeRows, "id");
  const afterMap = restorePreviewFirstMap(afterRows, "id");
  const added = afterRows.filter((row) => !beforeMap.has(row.id)).map(restorePreviewPublicUser);
  const removed = beforeRows.filter((row) => !afterMap.has(row.id)).map(restorePreviewPublicUser);
  const changed = [];
  const fields = ["name", "email", "role", "suspended", "verified", "password"];
  afterMap.forEach((after, id) => {
    const before = beforeMap.get(id);
    if (!before) return;
    const changedFields = [];
    const changes = {};
    fields.forEach((field) => {
      const differs = field === "password" ? before._hash !== after._hash : before[field] !== after[field];
      if (!differs) return;
      changedFields.push(field);
      changes[field] = restorePreviewUserChange(field, before, after);
    });
    if (changedFields.length) changed.push({ ...restorePreviewPublicUser(after), fields: changedFields, changes });
  });
  changed.sort((a, b) => String(a.email).localeCompare(String(b.email)) || String(a.id).localeCompare(String(b.id)));
  return { before: beforeRows.length, after: afterRows.length, added, removed, changed };
}

function restorePreviewCompareListings(beforeRows, afterRows) {
  const beforeMap = restorePreviewFirstMap(beforeRows, "id");
  const afterMap = restorePreviewFirstMap(afterRows, "id");
  const added = afterRows.filter((row) => !beforeMap.has(row.id)).map(restorePreviewPublicListing);
  const removed = beforeRows.filter((row) => !afterMap.has(row.id)).map(restorePreviewPublicListing);
  const changed = [];
  afterMap.forEach((after, id) => {
    const before = beforeMap.get(id);
    if (!before) return;
    const changedFields = [];
    const changes = {};
    ["ref", "name", "category", "pitch", "link", "publishedAt"].forEach((field) => {
      if (before[field] === after[field]) return;
      changedFields.push(field);
      changes[field] = restorePreviewListingChange(field, before, after);
    });
    if (before._mediaKey !== after._mediaKey) {
      changedFields.push("media");
      changes.media = restorePreviewListingChange("media", before, after);
    }
    if (changedFields.length) changed.push({ ...restorePreviewPublicListing(after), fields: changedFields, changes });
  });
  changed.sort((a, b) => a.id.localeCompare(b.id));
  return { before: beforeRows.length, after: afterRows.length, added, removed, changed };
}

function restorePreviewCompareSubmissions(beforeRows, afterRows) {
  const beforeMap = restorePreviewFirstMap(beforeRows, "ref");
  const afterMap = restorePreviewFirstMap(afterRows, "ref");
  const added = afterRows.filter((row) => row.ref && !beforeMap.has(row.ref)).map((row) => ({ ref: row.ref, name: cleanText(row.name, 80), status: cleanText(row.status, 30) || "pending" }));
  const removed = beforeRows.filter((row) => row.ref && !afterMap.has(row.ref)).map((row) => ({ ref: row.ref, name: cleanText(row.name, 80), status: cleanText(row.status, 30) || "pending" }));
  const statusChanged = [];
  afterMap.forEach((after, ref) => {
    if (!ref) return;
    const before = beforeMap.get(ref);
    if (!before) return;
    const from = cleanText(before.status, 30) || "pending";
    const to = cleanText(after.status, 30) || "pending";
    if (from !== to) statusChanged.push({ ref, name: cleanText(after.name, 80), from, to });
  });
  return { before: beforeRows.length, after: afterRows.length, added, removed, statusChanged };
}

function fileDigestHex(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

/* Compare the uploaded media files with data/media/. Restore keeps live files that are not in the archive. */
async function restorePreviewMedia(mediaEntries) {
  const diskFiles = diskMediaFiles().map((file) => ({ filename: file.filename, size: file.size }));
  const diskMap = new Map(diskFiles.map((file) => [file.filename, file]));
  if (mediaEntries === null) {
    return {
      mode: "json",
      before: diskFiles.length,
      after: diskFiles.length,
      added: [],
      replaced: [],
      kept: diskFiles,
      unchangedCount: diskFiles.length
    };
  }
  const entries = Array.isArray(mediaEntries) ? mediaEntries : [];
  const archiveNames = new Set();
  const added = [];
  const replaced = [];
  let unchangedCount = 0;
  for (const entry of entries) {
    if (!entry || !SAFE_MEDIA_FILE_RE.test(String(entry.filename || ""))) continue;
    archiveNames.add(entry.filename);
    const existing = diskMap.get(entry.filename);
    if (!existing) {
      added.push({ filename: entry.filename, size: entry.size });
      continue;
    }
    let same = existing.size === entry.size;
    if (same) {
      try {
        const [oldDigest, newDigest] = await Promise.all([
          fileDigestHex(path.join(MEDIA_DIR, entry.filename)),
          fileDigestHex(entry.path)
        ]);
        same = oldDigest === newDigest;
      } catch (error) {
        same = false;
      }
    }
    if (same) unchangedCount += 1;
    else replaced.push({ filename: entry.filename, size: entry.size, previousSize: existing.size });
  }
  const kept = diskFiles.filter((file) => !archiveNames.has(file.filename));
  return {
    mode: "archive",
    before: diskFiles.length,
    after: diskFiles.length + added.length,
    added,
    replaced,
    kept,
    unchangedCount
  };
}

async function buildRestorePreview(raw, mediaEntries, admin) {
  const currentUsers = (Array.isArray(db.users) ? db.users : []).filter(isPlainObject);
  const backupUsers = (Array.isArray(raw.users) ? raw.users : []).filter(isPlainObject);
  const beforeUsers = currentUsers.map((user) => restorePreviewUserRow(user, { rawHash: user.hash }));
  const afterUsers = backupUsers.map((user) => restorePreviewUserRow(user, { fromBackup: true, rawHash: user.hash }));
  const adminEmail = String(admin.email || "").toLowerCase();
  const meIndex = backupUsers.findIndex((user) => user && (user.id === admin.id || String(user.email || "").toLowerCase() === adminEmail));
  let youAddedBack = false;
  let meAfter;
  if (meIndex === -1) {
    youAddedBack = true;
    const mine = currentUsers.find((user) => user.id === admin.id || String(user.email || "").toLowerCase() === adminEmail) || admin;
    meAfter = restorePreviewUserRow(mine, { forced: true, rawHash: mine.hash });
    afterUsers.push(meAfter);
  } else {
    meAfter = afterUsers[meIndex];
    meAfter.role = "admin";
    meAfter.suspended = false;
    meAfter.verified = true;
  }
  const backupReviewerCount = backupUsers.filter((user) => {
    const row = restorePreviewUserRow(user, { fromBackup: true });
    return restorePreviewActiveReviewer(row);
  }).length;

  const currentListings = (Array.isArray(db.published) ? db.published : []).filter(isPlainObject).map(restorePreviewListingRow);
  const backupListings = (Array.isArray(raw.published) ? raw.published : []).filter(isPlainObject).map(restorePreviewListingRow);
  const currentSubmissions = (Array.isArray(db.submissions) ? db.submissions : []).filter(isPlainObject);
  const backupSubmissions = (Array.isArray(raw.submissions) ? raw.submissions : []).filter(isPlainObject);

  const beforeActive = beforeUsers.filter(restorePreviewActiveReviewer);
  const afterActive = afterUsers.filter(restorePreviewActiveReviewer);
  const beforeActiveIds = new Set(beforeActive.map((row) => row.id));
  const afterActiveIds = new Set(afterActive.map((row) => row.id));
  const addedReviewers = afterActive.filter((row) => !beforeActiveIds.has(row.id)).map(restorePreviewPublicUser);
  const removedReviewers = beforeActive.filter((row) => !afterActiveIds.has(row.id)).map(restorePreviewPublicUser);

  const accounts = restorePreviewCompareUsers(beforeUsers, afterUsers);
  const listings = restorePreviewCompareListings(currentListings, backupListings);
  return {
    ok: true,
    fileKind: mediaEntries === null ? "json" : "archive",
    accounts,
    listings,
    submissions: restorePreviewCompareSubmissions(currentSubmissions, backupSubmissions),
    media: await restorePreviewMedia(mediaEntries),
    reviewerAccess: {
      before: beforeActive.length,
      after: afterActive.length,
      backupReviewers: backupReviewerCount,
      added: addedReviewers,
      removed: removedReviewers,
      you: { ...restorePreviewPublicUser(meAfter), addedBack: youAddedBack, staysSignedIn: true },
      sessionsBefore: Array.isArray(db.sessions) ? db.sessions.length : 0,
      sessionsInBackup: Array.isArray(raw.sessions) ? raw.sessions.length : 0
    }
  };
}

function loadDB() {
  let raw = null;
  try {
    raw = fs.readFileSync(DB_FILE, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("Could not read data/db.json:", error.message);
    return emptyDB();
  }
  try {
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) throw new Error("db.json does not hold a JSON object");
    /* Keep one backup of a healthy store from the very first start. */
    if (!listBackupFiles().length) {
      try { writeBackupText(raw); } catch (error) { console.warn("Could not write the first backup:", error.message); }
    }
    return { ...emptyDB(), ...parsed };
  } catch (error) {
    console.warn("data/db.json is damaged. Keeping a copy and trying the latest backup:", error.message);
    const stamp = new Date().toISOString().replace(/[-:.]/g, "");
    const kept = `${DB_FILE}.corrupt-${stamp}`;
    try {
      fs.copyFileSync(DB_FILE, kept);
      console.warn(`Kept the damaged file as ${path.basename(kept)}`);
    } catch (copyError) {
      console.warn("Could not keep the damaged db.json:", copyError.message);
    }
    for (const name of listBackupFiles()) {
      try {
        const stored = fs.readFileSync(path.join(BACKUP_DIR, name), "utf8");
        const text = backupCrypto.decryptBackupText(stored, DATA_DIR);
        const parsed = JSON.parse(text);
        if (!isPlainObject(parsed)) continue;
        try { fs.writeFileSync(DB_FILE, text); } catch (writeError) { console.warn("Could not write the restored db.json:", writeError.message); }
        console.log(`Restored data/db.json from backup ${name}.`);
        return { ...emptyDB(), ...parsed };
      } catch (backupError) {
        console.warn(`Backup ${name} could not be used:`, backupError.message);
      }
    }
    console.warn("No valid backup was found. Starting with an empty store. The damaged file is still in data/.");
    return emptyDB();
  }
}

const db = loadDB();

/* Short-lived copies of listing lists and search answers. Every database change clears them. */
const listCache = createTtlCache({ ttlMs: LIST_CACHE_TTL_MS, maxEntries: 120 });
function invalidateListCache() {
  listCache.clear();
}

/* One lock for database writes: tasks run one at a time in arrival order. */
let dbWriteQueue = Promise.resolve();
function runWithDbWriteLock(task) {
  const next = dbWriteQueue.then(task, task);
  dbWriteQueue = next.catch(() => {});
  return next;
}

/* Compact JSON is faster to build and smaller on disk than indented JSON. */
function saveDB() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const text = JSON.stringify(db);
  /* Roll the current valid file into backups before the new one takes its place. */
  try {
    if (fs.existsSync(DB_FILE)) {
      const current = fs.readFileSync(DB_FILE, "utf8");
      if (current !== text) {
        JSON.parse(current);
        if (backupDue()) writeBackupText(current);
      }
    }
  } catch (error) {
    console.warn("Could not write a rolling backup:", error.message);
  }
  const tmp = `${DB_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, DB_FILE);
  invalidateListCache();
}

/* ---------- Background worker and safe delivery helpers ---------- */
const backgroundQueue = createWorkerQueue();

function queueMail(mail, label = "Email") {
  if (!mail || !mail.host) return false;
  backgroundQueue.run("mail", {
    mail,
    attempts: MAIL_RETRY_ATTEMPTS,
    baseDelayMs: MAIL_RETRY_BASE_MS
  }).then((result) => {
    if (label) console.log(`${label} sent.`);
    return result;
  }).catch((error) => {
    console.warn(`${label} failed:`, error && error.message ? error.message : error);
  });
  return true;
}

function mailMessageFor(user, subject, text, html = "") {
  return {
    host: MAIL_HOST,
    port: MAIL_PORT,
    secure: MAIL_SECURE,
    user: MAIL_USER,
    pass: MAIL_PASS,
    from: MAIL_FROM,
    to: user.email,
    subject,
    text,
    ...(html ? { html } : {})
  };
}

/* Run the scanner in the worker thread. If the worker cannot answer, fall back to the same scanner here. */
async function runScanJob(input) {
  try {
    return await backgroundQueue.run("scan", input);
  } catch (error) {
    console.warn("Scan worker failed, using direct scan:", error && error.message ? error.message : error);
    return scanListing(input);
  }
}

/* One-time keys for risky actions. A repeated key gets the first result and the action does not run again. */
const idempotencyRecords = new Map();
function pruneIdempotencyRecords(now) {
  for (const [key, entry] of idempotencyRecords) {
    if (entry.expiresAt <= now) idempotencyRecords.delete(key);
  }
  while (idempotencyRecords.size > 500) {
    idempotencyRecords.delete(idempotencyRecords.keys().next().value);
  }
}
function idempotencyScope(req, method, pathname) {
  const rawKey = String(req.headers["idempotency-key"] || "").trim();
  if (!rawKey || rawKey.length > 200) return "";
  const cookie = parseCookies(req)[COOKIE_NAME] || "";
  const actor = cookie ? sha256(cookie).slice(0, 24) : `ip:${clientIP(req)}`;
  return `${actor}|${method}|${pathname}|${rawKey}`;
}
function beginIdempotency(req, method, pathname) {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return null;
  const key = idempotencyScope(req, method, pathname);
  if (!key) return null;
  const now = Date.now();
  pruneIdempotencyRecords(now);
  const existing = idempotencyRecords.get(key);
  if (existing) return existing.done ? { replay: existing } : { wait: existing.promise };
  const entry = { done: false, status: 0, payload: null, headers: {}, expiresAt: now + IDEMPOTENCY_TTL_MS };
  let resolveDone;
  entry.promise = new Promise((resolve) => { resolveDone = resolve; });
  entry.finish = (status, payload, headers = {}) => {
    if (entry.done) return;
    entry.done = true;
    entry.status = status;
    entry.payload = payload;
    entry.headers = headers || {};
    entry.expiresAt = Date.now() + IDEMPOTENCY_TTL_MS;
    resolveDone(entry);
  };
  idempotencyRecords.set(key, entry);
  return { entry };
}

/* ---------- Startup checks and scheduled cleanup ---------- */
let startupReport = { ok: true, issues: [], checkedAt: "" };
function ensureDirCheck(dir, label) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK | fs.constants.R_OK);
    return "";
  } catch (error) {
    return `${label} folder is not usable (${cleanText(error.message, 100)}).`;
  }
}
function runStartupChecks() {
  const issues = [];
  const shape = emptyDB();
  let repaired = false;
  for (const [key, value] of Object.entries(shape)) {
    if (Array.isArray(value) && !Array.isArray(db[key])) {
      issues.push(`The database list "${key}" is missing or damaged. Started with an empty list.`);
      db[key] = [];
      repaired = true;
    } else if (isPlainObject(value) && !isPlainObject(db[key])) {
      issues.push(`The database settings "${key}" are missing or damaged. Started with safe defaults.`);
      db[key] = JSON.parse(JSON.stringify(value));
      repaired = true;
    }
  }
  if (typeof db.signingKey !== "string") { db.signingKey = ""; repaired = true; }
  if (db.vapid !== null && !isPlainObject(db.vapid)) { db.vapid = null; repaired = true; }
  const folders = [[DATA_DIR, "Data"], [BACKUP_DIR, "Backup"], [MEDIA_DIR, "Media"], [APPROVALS_DIR, "Approvals"], [UPLOAD_DIR, "Upload"]];
  for (const [dir, label] of folders) {
    const problem = ensureDirCheck(dir, label);
    if (problem) issues.push(problem);
  }
  const rawPort = String(process.env.PORT || "").trim();
  if (rawPort && (!/^\d+$/.test(rawPort) || Number(rawPort) < 1 || Number(rawPort) > 65535)) {
    issues.push(`PORT "${cleanText(rawPort, 20)}" is not a valid port. Using ${PORT} instead.`);
  }
  const rawMailPort = String(process.env.MAIL_PORT || "").trim();
  if (MAIL_HOST && rawMailPort && (!/^\d+$/.test(rawMailPort) || Number(rawMailPort) < 1 || Number(rawMailPort) > 65535)) {
    issues.push(`MAIL_PORT "${cleanText(rawMailPort, 20)}" is not a valid port. Using ${MAIL_PORT} instead.`);
  }
  if (TELEGRAM_BOT_TOKEN && !/^\d+:[A-Za-z0-9_-]+$/.test(TELEGRAM_BOT_TOKEN)) {
    issues.push("TELEGRAM_BOT_TOKEN does not look like the usual token shape. Telegram calls may fail until it is fixed.");
  }
  if (!PUBLIC_URL) issues.push("PUBLIC_URL is not set. Email links use the request host until it is set.");
  if (!mailConfigured()) issues.push("MAIL_HOST is not set. Email is off; reset links are shown to reviewers instead.");
  startupReport = { ok: !issues.some((line) => /damaged|not usable|not a valid port|out of range/.test(line)), issues, checkedAt: nowISO() };
  if (repaired) {
    try { saveDB(); } catch (error) { console.warn("Startup check could not save the repaired database:", error.message); }
  }
  startupReport.issues.forEach((line) => console.warn(`Startup check: ${line}`));
  if (startupReport.ok) console.log("Startup checks passed: database shape, settings, and folders are ready.");
  return startupReport;
}

function dateMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = typeof value === "string" && value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : NaN;
}
function pruneRows(key, field, cutoff, max = 0) {
  if (!Array.isArray(db[key])) return 0;
  const before = db[key].length;
  db[key] = db[key].filter((row) => {
    if (!row || typeof row !== "object") return false;
    const when = dateMs(row[field]);
    return !Number.isFinite(when) || when >= cutoff;
  });
  if (max && db[key].length > max) db[key] = db[key].slice(0, max);
  return before - db[key].length;
}
function orphanMediaFiles() {
  if (!fs.existsSync(MEDIA_DIR)) return [];
  const referenced = new Set();
  const scanText = (value) => {
    if (!value) return;
    if (typeof value === "string") {
      const match = SAFE_MEDIA_FILE_RE.exec(value);
      if (match) referenced.add(match[0]);
    } else if (Array.isArray(value)) {
      value.forEach(scanText);
    } else if (typeof value === "object") {
      if (typeof value.filename === "string" && SAFE_MEDIA_FILE_RE.test(value.filename)) referenced.add(value.filename);
      Object.values(value).forEach(scanText);
    }
  };
  scanText([db.published, db.submissions, db.takenDown, db.showcaseRequests, db.reviewerNotices, db.listingEdits]);
  for (const record of Array.isArray(db.media) ? db.media : []) {
    if (record && record.userId && typeof record.filename === "string" && SAFE_MEDIA_FILE_RE.test(record.filename)) referenced.add(record.filename);
  }
  let names = [];
  try { names = fs.readdirSync(MEDIA_DIR); } catch (error) { return []; }
  return names.filter((name) => SAFE_MEDIA_FILE_RE.test(name) && !referenced.has(name));
}
function runScheduledCleanup() {
  const now = Date.now();
  const report = { installSessions: 0, passwordResets: 0, emailVerifications: 0, reviewerLogins: 0, telegramTickets: 0, reviewerInvites: 0, logs: 0, notices: 0, mediaFiles: 0 };
  for (const key of ["installSessions", "passwordResets", "emailVerifications", "reviewerLogins", "telegramTickets", "reviewerInvites"]) {
    report[key] = pruneRows(key, "expiresAt", now);
  }
  const dayMs = 24 * 60 * 60 * 1000;
  const logCutoff = now - LOG_KEEP_DAYS * dayMs;
  report.logs = pruneRows("adminLog", "at", logCutoff, 500)
    + pruneRows("activity", "timestamp", logCutoff)
    + pruneRows("cspReports", "at", now - CSP_LOG_KEEP_DAYS * dayMs, 200);
  report.notices = pruneRows("notifications", "createdAt", now - NOTICE_KEEP_DAYS * dayMs);
  cleanupStaleUploads();
  for (const name of orphanMediaFiles()) {
    try { fs.unlinkSync(path.join(MEDIA_DIR, name)); report.mediaFiles += 1; } catch (error) { /* Already gone. */ }
  }
  if (report.mediaFiles) reconcileMediaRecords({ save: false });
  if (Object.values(report).some((value) => value > 0)) saveDB();
  return report;
}
let cleanupTimer = null;
function startScheduledCleanup() {
  if (cleanupTimer) return;
  cleanupTimer = setInterval(() => {
    try {
      const report = runScheduledCleanup();
      const removed = Object.values(report).reduce((sum, value) => sum + value, 0);
      if (removed) console.log(`Scheduled cleanup: removed ${removed} old records or files.`);
    } catch (error) {
      console.warn("Scheduled cleanup failed:", error && error.message ? error.message : error);
    }
  }, CLEANUP_INTERVAL_MS);
  cleanupTimer.unref();
}

/* ---------- Small helpers ---------- */
const nowISO = () => new Date().toISOString();
const newId = (prefix) => `${prefix}_${crypto.randomBytes(9).toString("base64url")}`;
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

/* Short public reference for a bug report, for example BUG-7KQ2MD. */
function newIssueRef() {
  let out = "";
  for (let i = 0; i < 6; i += 1) out += ISSUE_REF_ALPHABET[crypto.randomInt(ISSUE_REF_ALPHABET.length)];
  return `BUG-${out}`;
}

/* Status page state: server uptime plus the latest Telegram probe. */
const SERVER_STARTED_AT = nowISO();
const STATUS_PROBE_TTL_MS = 20 * 1000;
const STATUS_PROBE_MIN_MS = 5 * 1000;
let telegramPolling = false;
let telegramLastUpdateAt = "";
let telegramLastPollAt = "";
let telegramLastPollError = "";
let telegramWebhookSetError = "";
let telegramProbeCache = { at: 0, data: null, promise: null };

/* Accounts made before email verification existed count as verified. */
let dbMigrated = false;
if (!Array.isArray(db.emailVerifications)) {
  db.emailVerifications = [];
  dbMigrated = true;
}
if (!Array.isArray(db.reviewerNotices)) {
  db.reviewerNotices = [];
  dbMigrated = true;
}
if (!Array.isArray(db.issueReports)) {
  db.issueReports = [];
  dbMigrated = true;
}
/* Live listings that were taken down, kept so a reviewer can restore them. */
if (!Array.isArray(db.takenDown)) {
  db.takenDown = [];
  dbMigrated = true;
}
if (!Array.isArray(db.notifications)) {
  db.notifications = [];
  dbMigrated = true;
}
/* Upload records: which account owns each file in data/media, and how big it is. */
if (!Array.isArray(db.media)) {
  db.media = [];
  dbMigrated = true;
}
if (!db.stats || typeof db.stats !== "object" || Array.isArray(db.stats)) {
  db.stats = {};
  dbMigrated = true;
}
if (!isPlainObject(db.monitoring)) {
  db.monitoring = defaultMonitoringState();
  dbMigrated = true;
}
for (const user of db.users) {
  if (typeof user.emailVerifiedAt === "undefined") {
    user.emailVerifiedAt = user.createdAt || nowISO();
    dbMigrated = true;
  }
}
if (dbMigrated) saveDB();

function cleanText(value, max) {
  return String(value == null ? "" : value)
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ")
    .trim()
    .slice(0, max);
}

/* Decode one URL part. A malformed percent sign becomes an empty string, so a bad link never causes a 500 error. */
function decodeParam(value) {
  try {
    return decodeURIComponent(String(value == null ? "" : value));
  } catch (error) {
    return "";
  }
}

function isWebLink(value, { httpsOnly = false } = {}) {
  try {
    const url = new URL(String(value));
    if (url.protocol === "https:") return true;
    return !httpsOnly && url.protocol === "http:";
  } catch (error) {
    return false;
  }
}

function isEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(value));
}

function escapeHTML(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[ch]));
}

function mailConfigured() {
  return Boolean(MAIL_HOST);
}

/* Only local development names count as safe without PUBLIC_URL.
   A forged Host header must not point email links at another site. */
function isLocalDevHost(host) {
  const match = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(host);
  if (!match) return false;
  const port = match[2] ? Number(match[2]) : 0;
  if (match[2] && (port < 1 || port > 65535)) return false;
  const name = match[1].toLowerCase();
  if (name === "localhost" || name.endsWith(".localhost")) return true;
  if (name === "[::1]" || name === "[0:0:0:0:0:0:0:1]") return true;
  if (/^127(?:\.\d{1,3}){3}$/.test(name)) {
    return name.split(".").every((part) => Number(part) >= 0 && Number(part) <= 255);
  }
  return false;
}

/* PUBLIC_URL is best for email links. Without it, only local development hosts are used.
   The Host header is never trusted for other names, so it cannot redirect links to another site. */
function siteBaseURL(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const host = String(req.headers.host || "").trim();
  if (!host || !isLocalDevHost(host)) return "";
  const forwarded = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  const proto = req.socket.encrypted || forwarded === "https" ? "https" : "http";
  return `${proto}://${host}`;
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}

function verifyPassword(password, user) {
  try {
    const expected = Buffer.from(user.hash, "hex");
    const actual = crypto.scryptSync(password, user.salt, expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch (error) {
    return false;
  }
}

/* Unknown emails still pay for one password hash check, so sign-in timing does not show which emails exist. */
const LOGIN_DUMMY_SALT = crypto.randomBytes(16).toString("hex");
const LOGIN_DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString("hex"), LOGIN_DUMMY_SALT);

/* Number of trusted proxy hops in front of the server. TRUST_PROXY=1 means one proxy. */
function trustProxyHops() {
  const raw = String(process.env.TRUST_PROXY || "").trim().toLowerCase();
  if (!raw || raw === "0" || raw === "false" || raw === "off") return 0;
  if (raw === "true" || raw === "on") return 1;
  const hops = Number(raw);
  return Number.isInteger(hops) && hops > 0 ? Math.min(hops, 10) : 0;
}

function requestOrigin(req) {
  const host = String(req.headers.host || "").trim();
  if (!host) return "";
  const forwarded = trustProxyHops() > 0 ? String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase() : "";
  const proto = forwarded === "https" || forwarded === "http" ? forwarded : (PUBLIC_URL.startsWith("https://") ? "https" : "http");
  return `${proto}://${host}`;
}

/* Optional separate media host. When PUBLIC_MEDIA_URL is set (for example https://media.example.com),
   new upload links use that host. The server still serves /api/media/<file> for old links. */
function mediaPublicBase() {
  const raw = String(process.env.PUBLIC_MEDIA_URL || "").trim().replace(/\/+$/, "");
  return /^https?:\/\/[^/\s]+$/i.test(raw) ? raw : "";
}

function mediaPublicURL(filename) {
  const base = mediaPublicBase();
  return `${base ? base : ""}/api/media/${filename}`;
}

function mediaFilenameFromURL(url) {
  const text = String(url || "").trim();
  const base = mediaPublicBase();
  if (base && text.startsWith(`${base}/api/media/`)) return text.slice(base.length + "/api/media/".length);
  const match = /^\/api\/media\/([^/]+)$/.exec(text);
  return match ? match[1] : "";
}

function clientIP(req) {
  /* Behind trusted proxies, read from the right: each trusted proxy appends the address it saw.
     The leftmost entries come from the client and can be forged, so they are not used. */
  const hops = trustProxyHops();
  if (hops > 0) {
    const parts = String(req.headers["x-forwarded-for"] || "")
      .split(",")
      .map((value) => value.trim())
      .filter((value) => value && value.length <= 64 && /^[0-9a-fA-F:.\[\]]+$/.test(value));
    if (parts.length) {
      const index = Math.max(0, parts.length - hops);
      const value = parts[index].replace(/^\[|\]$/g, "").replace(/^::ffff:/, "");
      if (value) return value;
    }
  }
  return String(req.socket.remoteAddress || "unknown").replace(/^::ffff:/, "");
}

/* ---------- Rate limits (in memory) ---------- */
const rateBuckets = new Map();

function allow(key, limit, windowMs) {
  const now = Date.now();
  if (rateBuckets.size > 5000) {
    for (const [bucketKey, entry] of rateBuckets) {
      if (entry.reset <= now) rateBuckets.delete(bucketKey);
    }
  }
  const entry = rateBuckets.get(key);
  if (!entry || entry.reset <= now) {
    rateBuckets.set(key, { count: 1, reset: now + windowMs });
    return true;
  }
  if (entry.count >= limit) return false;
  entry.count += 1;
  return true;
}

/* ---------- HTTP helpers ---------- */
/* Inline blocks in files/index.html are allowed by exact SHA-256 hash. The page needs no unsafe-inline script or style. */
function inlineBlockHashes(html, tag) {
  const hashes = [];
  const re = new RegExp(`<${tag}(?![^>]*\\b(?:src|href)=)[^>]*>([\\s\\S]*?)<\\/${tag}>`, "gi");
  let match;
  while ((match = re.exec(String(html || "")))) {
    if (!match[1].trim()) continue;
    const digest = crypto.createHash("sha256").update(match[1], "utf8").digest("base64");
    hashes.push(`'sha256-${digest}'`);
  }
  return hashes;
}

const SITE_INLINE_HASHES = (() => {
  try {
    const html = fs.readFileSync(path.join(FILES_DIR, "index.html"), "utf8");
    return { script: inlineBlockHashes(html, "script"), style: inlineBlockHashes(html, "style") };
  } catch (error) {
    console.warn("Could not read files/index.html for CSP hashes:", error.message);
    return { script: [], style: [] };
  }
})();

function mediaOriginSuffix() {
  const base = mediaPublicBase();
  if (!base) return "";
  try { return ` ${new URL(base).origin}`; } catch (error) { return ""; }
}

function siteContentSecurityPolicy() {
  return [
    "default-src 'none'",
    ["script-src 'self'", ...SITE_INLINE_HASHES.script].join(" "),
    ["style-src 'self' https://fonts.googleapis.com", ...SITE_INLINE_HASHES.style].join(" "),
    "style-src-attr 'none'",
    "font-src 'self' https://fonts.gstatic.com",
    `img-src 'self' data: blob:${mediaOriginSuffix()}`,
    `media-src 'self' data: blob:${mediaOriginSuffix()}`,
    "connect-src 'self'",
    "manifest-src 'self'",
    "frame-src 'none'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self' https://web.telegram.org https://telegram.org https://*.telegram.org",
    "report-uri /api/csp-report"
  ].join("; ");
}

function baseHeaders(extra = {}) {
  return {
    "X-Content-Type-Options": "nosniff",
    "X-Permitted-Cross-Domain-Policies": "none",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Content-Security-Policy": siteContentSecurityPolicy(),
    ...extra
  };
}

/* Small API replies go out as-is. Larger ones use Brotli or gzip when the client accepts it. */
const JSON_GZIP_MIN_BYTES = 1024;

function acceptsBrotli(req) {
  return /\bbr\b/i.test(String(req.headers["accept-encoding"] || ""));
}

function acceptsGzip(req) {
  return /\bgzip\b/i.test(String(req.headers["accept-encoding"] || ""));
}

function sendJSON(req, res, status, payload, extraHeaders = {}) {
  let body = Buffer.from(JSON.stringify(payload), "utf8");
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Vary": "Accept-Encoding",
    ...extraHeaders
  };
  if (body.length >= JSON_GZIP_MIN_BYTES) {
    if (acceptsBrotli(req)) {
      body = zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } });
      headers["Content-Encoding"] = "br";
    } else if (acceptsGzip(req)) {
      /* Level 1 is a good fit for API replies: almost the same size as level 6, with much less CPU. */
      body = zlib.gzipSync(body, { level: 1 });
      headers["Content-Encoding"] = "gzip";
    }
  }
  headers["Content-Length"] = body.length;
  if (typeof res.__recordJson === "function") {
    try { res.__recordJson(status, payload, extraHeaders); } catch (error) { /* Recording never blocks a reply. */ }
  }
  res.writeHead(status, baseHeaders(headers));
  res.end(req.method === "HEAD" ? undefined : body);
}

function sendEmpty(res, status, extraHeaders = {}) {
  res.writeHead(status, baseHeaders(extraHeaders));
  res.end();
}

function readJSONBody(req, maxBytes = MAX_BODY) {
  return new Promise((resolve, reject) => {
    if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
      const error = new Error("Send JSON with Content-Type: application/json.");
      error.status = 415;
      reject(error);
      return;
    }
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        const error = new Error("Request body is too large.");
        error.status = 413;
        reject(error);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        resolve(parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {});
      } catch (error) {
        const bad = new Error("Request body is not valid JSON.");
        bad.status = 400;
        reject(bad);
      }
    });
    req.on("error", reject);
  });
}

/* Raw body for browser reports (application/csp-report or reports+json). */
function readRawReportBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on("data", (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > maxBytes) {
        done = true;
        const error = new Error("Report is too large.");
        error.status = 413;
        reject(error);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => { if (!done) resolve(Buffer.concat(chunks)); });
    req.on("error", (error) => { if (!done) reject(error); });
  });
}

/* Raw request body for upload parts (application/octet-stream). */
function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("application/octet-stream")) {
      const error = new Error("Send the file part as application/octet-stream.");
      error.status = 415;
      reject(error);
      return;
    }
    const chunks = [];
    let size = 0;
    let done = false;
    req.on("data", (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > maxBytes) {
        done = true;
        const error = new Error("Upload part is too large.");
        error.status = 413;
        reject(error);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!done) resolve(Buffer.concat(chunks));
    });
    req.on("error", (error) => {
      if (!done) reject(error);
    });
  });
}

function parseCookies(req) {
  const out = {};
  String(req.headers.cookie || "").split(";").forEach((part) => {
    const index = part.indexOf("=");
    if (index === -1) return;
    const key = part.slice(0, index).trim();
    if (!key) return;
    try {
      out[key] = decodeURIComponent(part.slice(index + 1).trim());
    } catch (error) {
      out[key] = part.slice(index + 1).trim();
    }
  });
  return out;
}

function cookieHeader(req, value, maxAge) {
  const secure = COOKIE_SECURE || String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
  return `${COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

/* ---------- Users and sessions ---------- */
function publicUser(user) {
  return { id: user.id, email: user.email, name: user.name, role: user.role };
}

/* New accounts stay inactive until the owner opens the link sent to their email. */
function isVerified(user) {
  return Boolean(user && user.emailVerifiedAt);
}

function sessionMaxAgeMs(user) {
  return user && user.role === "admin" ? REVIEWER_SESSION_MS : SESSION_MS;
}

/* A session that belongs to a reviewer now ends 12 hours after it was made, even if the stored expiry is later. */
function sessionExpiresAt(user, session) {
  const stored = Number(session.expiresAt) || 0;
  if (user && user.role === "admin") {
    const created = Date.parse(session.createdAt || "");
    if (Number.isFinite(created) && created > 0) return Math.min(stored, created + REVIEWER_SESSION_MS);
  }
  return stored;
}

function pruneSessions() {
  const now = Date.now();
  const before = db.sessions.length;
  db.sessions = db.sessions.filter((session) => {
    if (!(session.expiresAt > now)) return false;
    const owner = db.users.find((user) => user.id === session.userId);
    return sessionExpiresAt(owner, session) > now;
  });
  return db.sessions.length !== before;
}

/* A friendly device name from the browser's sign-in request (for example "Chrome on macOS"). */
function describeDevice(req) {
  const ua = String(req.headers["user-agent"] || "");
  if (!ua.trim()) return "Unknown device";
  const browser = /Telegram/i.test(ua) ? "Telegram"
    : /Edg\/|EdgiOS|EdgA/i.test(ua) ? "Edge"
    : /OPR\/|Opera/i.test(ua) ? "Opera"
    : /Firefox\/|FxiOS/i.test(ua) ? "Firefox"
    : /Chrome\/|CriOS|Chromium/i.test(ua) ? "Chrome"
    : /Safari\//i.test(ua) ? "Safari"
    : "Browser";
  const os = /iPhone|iPad|iPod/i.test(ua) ? "iOS"
    : /Android/i.test(ua) ? "Android"
    : /Windows/i.test(ua) ? "Windows"
    : /Mac OS X|Macintosh/i.test(ua) ? "macOS"
    : /CrOS/i.test(ua) ? "ChromeOS"
    : /Linux/i.test(ua) ? "Linux"
    : "";
  return os ? `${browser} on ${os}` : browser;
}

/* Place from common proxy geo headers when the host sends them. Never stored as an IP address. */
function sessionPlace(req) {
  const headers = req.headers;
  const pick = (...keys) => {
    for (const key of keys) {
      const value = headers[key];
      if (value) return Array.isArray(value) ? value[0] : String(value);
    }
    return "";
  };
  const decode = (value) => {
    try { return decodeURIComponent(value); } catch (error) { return value; }
  };
  const city = cleanText(decode(pick("cf-ipcity", "x-vercel-ip-city", "x-city")), 60);
  const region = cleanText(decode(pick("cf-region", "x-vercel-ip-country-region", "x-region")), 60);
  const country = cleanText(pick("cf-ipcountry", "x-vercel-ip-country", "x-country-code", "x-forwarded-country"), 40).toUpperCase();
  const parts = [];
  if (city) parts.push(city);
  else if (region) parts.push(region);
  if (country && country !== "XX" && country !== "T1" && !parts.includes(country)) parts.push(country);
  return parts.join(", ");
}

function createSession(user, req, timezone, options = {}) {
  pruneSessions();
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  const stamp = new Date(now).toISOString();
  const ip = req ? clientIP(req) : "";
  const device = req ? describeDevice(req) : "Unknown device";
  const place = req ? sessionPlace(req) : "";
  db.sessions.push({
    id: newId("ses"),
    tokenHash: sha256(token),
    userId: user.id,
    createdAt: stamp,
    lastSeenAt: stamp,
    expiresAt: now + sessionMaxAgeMs(user),
    device,
    ip: cleanText(ip, 64),
    place,
    timezone: cleanText(timezone, 60),
    csrfToken: crypto.randomBytes(24).toString("base64url")
  });
  /* Email the owner when the account signs in from a new device or address. */
  const previousIp = String(user.lastSignInIp || "");
  const previousDevice = String(user.lastSignInDevice || "");
  const newSignIn = Boolean(user.lastSignInAt) && !options.silent && (previousIp !== ip || previousDevice !== device);
  user.lastSignInAt = stamp;
  user.lastSignInIp = ip;
  user.lastSignInDevice = device;
  saveDB();
  if (newSignIn) {
    sendSecurityAlert(user, "New sign-in to your TeleForge account", [
      `Device: ${device}`,
      `Address: ${ip || "unknown"}`,
      place ? `Place: ${place}` : "",
      `Time: ${stamp}`,
      "",
      "If this was not you, change your password and sign out other devices now."
    ].filter(Boolean).join("\n"));
  }
  return token;
}

function sessionForToken(token) {
  if (!token) return null;
  const tokenHash = sha256(token);
  return db.sessions.find((item) => item && item.tokenHash === tokenHash) || null;
}

/* Every signed-in session has a CSRF token. Older sessions get one the next time they load /api/me. */
function ensureSessionCsrf(req) {
  const session = sessionForToken(parseCookies(req)[COOKIE_NAME]);
  if (!session) return "";
  if (!session.csrfToken) {
    session.csrfToken = crypto.randomBytes(24).toString("base64url");
    saveDB();
  }
  return session.csrfToken;
}

function csrfForToken(token) {
  const session = sessionForToken(token);
  return session && session.csrfToken ? session.csrfToken : "";
}

/* Security alert email. Off when mail is not set up; sending runs in the background worker. */
async function sendSecurityAlert(user, subject, text) {
  if (!user || !user.email || !mailConfigured()) return;
  queueMail(mailMessageFor(user, subject, `Hi ${user.name || "there"},\n\n${text}\n\nTeleForge security`), "Security alert email");
}

function emailSecurityAlert(user, subject, text) {
  sendSecurityAlert(user, subject, text).catch(() => {});
}

function emailAdminsAlert(excludeUserId, subject, text) {
  db.users.filter((user) => user && user.role === "admin" && !user.suspended && user.id !== excludeUserId && user.email).forEach((user) => {
    emailSecurityAlert(user, subject, text);
  });
}

/* ---------- Two-person approval for risky reviewer actions ---------- */
const APPROVALS_DIR = path.join(DATA_DIR, "approvals");
const APPROVAL_TTL_MS = 30 * 60 * 1000;

function activeAdminCount() {
  return db.users.filter((user) => user && user.role === "admin" && !user.suspended).length;
}

function isLastAdmin(target) {
  return target.role === "admin" && db.users.filter((user) => user.role === "admin").length <= 1;
}

function publicAdminApproval(row) {
  return {
    id: row.id,
    action: row.action,
    targetId: row.targetId || "",
    targetLabel: row.targetLabel || "",
    summary: row.summary || "",
    requestedBy: row.requestedBy || "",
    requestedByEmail: row.requestedByEmail || "",
    requestedByName: row.requestedByName || "",
    requestedAt: row.requestedAt || null,
    expiresAt: row.expiresAt || null,
    status: row.status || "pending",
    approvedByEmail: row.approvedByEmail || "",
    approvedAt: row.approvedAt || null
  };
}

function removeApprovalFile(row) {
  if (!row || !row.backupFile) return;
  try { fs.unlinkSync(path.join(APPROVALS_DIR, path.basename(row.backupFile))); } catch (error) { /* Already gone. */ }
}

function pruneAdminApprovals() {
  if (!Array.isArray(db.adminApprovals)) db.adminApprovals = [];
  const now = Date.now();
  let changed = false;
  db.adminApprovals.forEach((row) => {
    if (row && row.status === "pending" && Date.parse(row.expiresAt) <= now) {
      row.status = "expired";
      removeApprovalFile(row);
      changed = true;
    }
  });
  if (db.adminApprovals.length > 100) {
    db.adminApprovals.slice(100).forEach(removeApprovalFile);
    db.adminApprovals = db.adminApprovals.slice(0, 100);
    changed = true;
  }
  if (changed) saveDB();
  return changed;
}

function pendingAdminApprovals() {
  pruneAdminApprovals();
  return (Array.isArray(db.adminApprovals) ? db.adminApprovals : []).filter((row) => row && row.status === "pending").map(publicAdminApproval);
}

function createAdminApproval(admin, data) {
  if (!Array.isArray(db.adminApprovals)) db.adminApprovals = [];
  const now = Date.now();
  const row = {
    id: newId("apr"),
    status: "pending",
    requestedBy: admin.id,
    requestedByEmail: admin.email || "",
    requestedByName: admin.name || admin.email || "Reviewer",
    requestedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + APPROVAL_TTL_MS).toISOString(),
    ...data
  };
  db.adminApprovals.unshift(row);
  return row;
}

function pendingApprovalFor(action, targetId) {
  return (Array.isArray(db.adminApprovals) ? db.adminApprovals : []).find((row) => row && row.status === "pending" && row.action === action && row.targetId === targetId) || null;
}

function nextAdminApproval(admin, data, duplicateMessage) {
  pruneAdminApprovals();
  if (pendingApprovalFor(data.action, data.targetId)) throw fail(409, duplicateMessage);
  return createAdminApproval(admin, data);
}

function closeAdminApproval(admin, row, status) {
  row.status = status;
  row.approvedBy = admin.id;
  row.approvedByEmail = admin.email;
  row.approvedAt = nowISO();
}

function pendingApprovalBody(approval, view, message) {
  return { ...view, pendingApproval: publicAdminApproval(approval), message };
}

function finishAdminApproval(admin, row, message, extra = {}) {
  closeAdminApproval(admin, row, "approved");
  logAdmin(admin, "approval-approve", `Approved the ${row.action} request from ${row.requestedByEmail || "a reviewer"}: ${row.summary || ""}`);
  saveDB();
  return { ...adminPanelView(), approvalResult: { action: row.action, message }, ...extra };
}

function applyRoleChange(admin, target, role) {
  target.role = role;
  target.roleChangedAt = nowISO();
  target.roleChangedBy = admin.email;
  /* The new role takes effect at once: end their sessions and pending sign-in codes. */
  db.sessions = db.sessions.filter((session) => session.userId !== target.id);
  db.reviewerLogins = (Array.isArray(db.reviewerLogins) ? db.reviewerLogins : []).filter((row) => row && row.userId !== target.id);
  if (role === "admin") {
    notifyUser(target.id, {
      kind: "account",
      title: "You are now a reviewer",
      body: "You can open the admin panel from your account dialog or the phone menu. Sign in again first.",
      href: "#browse"
    });
  } else {
    notifyUser(target.id, {
      kind: "account",
      title: "Reviewer access removed",
      body: "Your account is now a member account. Your saved list and submissions stay. Sign in again first.",
      href: "#library"
    });
  }
  logAdmin(admin, "user-role", `${role === "admin" ? "Made" : "Removed"} reviewer access ${role === "admin" ? "for" : "from"} ${target.name} (${target.email})`);
  emailSecurityAlert(target, role === "admin" ? "You are now a reviewer on TeleForge" : "Your reviewer access was removed", `A reviewer changed your account role to ${role === "admin" ? "reviewer" : "member"}. Sign in again to use the new role.`);
  emailAdminsAlert(admin.id, "Reviewer role changed", `${admin.email} changed ${target.name} (${target.email}) to ${role === "admin" ? "reviewer" : "member"}.`);
  saveDB();
}

function applySuspendChange(admin, target, suspended) {
  if (suspended) {
    target.suspended = true;
    target.suspendedAt = nowISO();
    target.suspendedBy = admin.email;
    db.sessions = db.sessions.filter((session) => session.userId !== target.id);
    db.reviewerLogins = (Array.isArray(db.reviewerLogins) ? db.reviewerLogins : []).filter((row) => row && row.userId !== target.id);
    logAdmin(admin, "user-suspend", `Suspended ${target.name} (${target.email}) and signed them out on every device`);
    emailAdminsAlert(admin.id, "Account suspended", `${admin.email} suspended ${target.name} (${target.email}).`);
  } else {
    delete target.suspended;
    delete target.suspendedAt;
    delete target.suspendedBy;
    notifyUser(target.id, {
      kind: "account",
      title: "Your account was restored",
      body: "You can sign in again. Your saved list and submissions are still here.",
      href: "#browse"
    });
    logAdmin(admin, "user-restore", `Restored ${target.name} (${target.email})`);
  }
  saveDB();
}

async function performLiveTakedown(req, admin, submission, note) {
  applyReviewDecision(submission, { status: "rejected", note, reviewer: admin.email, auto: false, req });
  logAdmin(admin, "reject", `Rejected or took down ${submission.name}`, { ref: submission.ref });
  saveDB();
  await emailReviewDecision(req, submission, { approved: false, note });
  emailAdminsAlert(admin.id, "Live listing taken down", `${submission.name} was taken down by ${admin.email}.\nNote: ${note}`);
}

/* Replace the live store with a checked backup. Returns how many media files were applied. */
function performStoreRestore(req, admin, raw, mediaEntries) {
  const previous = JSON.parse(JSON.stringify(db));
  /* Keep the database this restore replaces, even when the rolling backup is not due yet. */
  let previousText = JSON.stringify(previous);
  try {
    const currentText = fs.readFileSync(DB_FILE, "utf8");
    JSON.parse(currentText);
    previousText = currentText;
  } catch (error) { /* Use the in-memory copy. */ }
  writeBackupText(previousText);
  const token = parseCookies(req)[COOKIE_NAME];
  const tokenHash = token ? sha256(token) : "";
  /* Copy only known database keys. Unknown keys and legacy prototype keys are dropped. */
  const restored = emptyDB();
  for (const key of Object.keys(restored)) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) restored[key] = raw[key];
  }
  for (const [key] of RESTORE_ARRAY_KEYS) {
    if (!Array.isArray(restored[key])) restored[key] = [];
  }
  for (const [key] of RESTORE_OBJECT_KEYS) {
    if (!isPlainObject(restored[key])) restored[key] = emptyDB()[key];
  }
  if (typeof restored.signingKey !== "string") restored.signingKey = "";
  /* Keep the current VAPID keys when an older backup has none, so existing push devices still work. */
  if (!isPlainObject(restored.vapid) || typeof restored.vapid.publicKey !== "string" || !isPlainObject(restored.vapid.jwk)) {
    restored.vapid = isPlainObject(previous.vapid) ? previous.vapid : null;
  }
  /* Accounts made before email verification existed count as verified. */
  for (const user of restored.users) {
    if (isPlainObject(user) && typeof user.emailVerifiedAt === "undefined") user.emailVerifiedAt = user.createdAt || nowISO();
  }
  /* Keep the reviewer who pressed Restore able to check the result and undo it. */
  let me = restored.users.find((user) => isPlainObject(user) && (user.id === admin.id || String(user.email).toLowerCase() === String(admin.email).toLowerCase()));
  if (me) {
    me.role = "admin";
    me.suspended = false;
  } else {
    const mine = previous.users.find((user) => isPlainObject(user) && (user.id === admin.id || user.email === admin.email));
    if (mine) {
      me = { ...mine, role: "admin", suspended: false };
      restored.users.push(me);
    }
  }
  if (tokenHash && me && !restored.sessions.some((session) => isPlainObject(session) && session.tokenHash === tokenHash)) {
    const mineSession = previous.sessions.find((session) => isPlainObject(session) && session.tokenHash === tokenHash);
    restored.sessions.push(mineSession || {
      id: newId("ses"),
      tokenHash,
      userId: me.id,
      createdAt: nowISO(),
      lastSeenAt: nowISO(),
      expiresAt: Date.now() + sessionMaxAgeMs(me),
      device: describeDevice(req)
    });
  }
  let appliedMedia = 0;
  try {
    Object.keys(db).forEach((key) => { delete db[key]; });
    Object.assign(db, restored);
    /* Switch the database first. Media files change only after the new state is on disk. */
    saveDB();
    appliedMedia = applyRestoredMedia(mediaEntries);
    /* Keep db.media matched to the disk: restored files stay, extra files stay with no owner. */
    reconcileMediaRecords({ save: false });
    logAdmin(admin, "backup-restore", `Restored the store ${appliedMedia ? "from a backup archive" : "database from a backup file"}: ${db.users.length} accounts, ${db.published.length} live listings, ${db.submissions.length} submissions, ${db.issueReports.length} bug reports, ${db.saved.length} saved entries${appliedMedia ? `, and restored ${appliedMedia} media file${appliedMedia === 1 ? "" : "s"}` : ""}. The previous database was kept in data/backups/.`);
    saveDB();
  } catch (error) {
    /* Put the old database back if the switch or the media copy fails. */
    Object.keys(db).forEach((key) => { delete db[key]; });
    Object.assign(db, previous);
    try {
      reconcileMediaRecords({ save: false });
      saveDB();
    } catch (rollbackError) {
      console.warn("Restore rollback failed:", rollbackError.message);
    }
    throw error;
  }
  return appliedMedia;
}

function isBackupArchive(req) {
  const contentType = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  return contentType === "application/x-tar" || contentType === "application/tar" || contentType === "application/octet-stream";
}

/* Read a backup upload the same way for preview and restore. The caller removes workDir when present. */
async function readRestoreUpload(req, admin, { requirePassword = false } = {}) {
  const isArchive = isBackupArchive(req);
  const headerPassword = String(req.headers["x-confirm-password"] || "");
  if (requirePassword && isArchive) checkReviewerPassword(admin, headerPassword, "restore the store", "restore-confirm");
  let workDir = "";
  try {
    if (isArchive) {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
      workDir = fs.mkdtempSync(path.join(BACKUP_DIR, ".restore-"));
      const archivePath = path.join(workDir, "upload.tar");
      await saveArchiveUpload(req, archivePath, BACKUP_ARCHIVE_LIMIT);
      const extracted = await extractBackupArchive(archivePath, workDir);
      return { isArchive: true, archivePath, raw: extracted.raw, mediaEntries: extracted.media, workDir };
    }
    let body;
    try {
      body = await readJSONBody(req, RESTORE_BODY_LIMIT);
    } catch (error) {
      if (error.status === 413) throw fail(413, "The backup file is too large. The limit is 12 MB.");
      throw error;
    }
    if (requirePassword) {
      checkReviewerPassword(admin, body.confirmPassword != null ? body.confirmPassword : headerPassword, "restore the store", "restore-confirm");
    }
    return { isArchive: false, archivePath: "", raw: isPlainObject(body.backup) ? body.backup : null, mediaEntries: [], workDir: "" };
  } catch (error) {
    if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
    throw error;
  }
}

function storeApprovalBackup(approval, upload) {
  fs.mkdirSync(APPROVALS_DIR, { recursive: true });
  const filename = `${approval.id}.${upload.isArchive ? "tar" : "json"}`;
  const stored = upload.isArchive ? fs.readFileSync(upload.archivePath).toString("base64") : JSON.stringify(upload.raw);
  fs.writeFileSync(path.join(APPROVALS_DIR, filename), backupCrypto.encryptBackupText(stored, DATA_DIR), { mode: 0o600 });
  approval.backupFile = filename;
}

/* Read the encrypted backup saved with a pending restore request. The caller removes workDir when present. */
async function loadApprovalBackup(row) {
  if (!row.backupFile) throw fail(400, "This restore request has no backup file.");
  const storedPath = path.join(APPROVALS_DIR, path.basename(row.backupFile));
  const storedText = backupCrypto.decryptBackupText(fs.readFileSync(storedPath, "utf8"), DATA_DIR);
  if (!row.backupFile.endsWith(".tar")) return { raw: JSON.parse(storedText), mediaEntries: [], workDir: "" };
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const workDir = fs.mkdtempSync(path.join(BACKUP_DIR, ".approve-"));
  try {
    const archivePath = path.join(workDir, "upload.tar");
    fs.writeFileSync(archivePath, Buffer.from(storedText, "base64"), { mode: 0o600 });
    const extracted = await extractBackupArchive(archivePath, workDir);
    return { raw: extracted.raw, mediaEntries: extracted.media, workDir };
  } catch (error) {
    fs.rmSync(workDir, { recursive: true, force: true });
    throw error;
  }
}

function restoredCounts(appliedMedia) {
  return {
    users: db.users.length,
    live: db.published.length,
    submissions: db.submissions.length,
    reports: db.issueReports.length,
    media: appliedMedia
  };
}

/* Per-account sign-in slow-down. After several wrong passwords the account waits for a while. */
const loginFailures = new Map();
const LOGIN_FAIL_LIMIT = 6;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const LOGIN_FAIL_WINDOW_MS = 15 * 60 * 1000;

function loginLockRemaining(email) {
  const entry = loginFailures.get(email);
  if (!entry) return 0;
  if (entry.lockedUntil && entry.lockedUntil > Date.now()) return entry.lockedUntil - Date.now();
  if (entry.resetAt <= Date.now()) loginFailures.delete(email);
  return 0;
}

function noteLoginFailure(email) {
  const now = Date.now();
  let entry = loginFailures.get(email);
  if (!entry || entry.resetAt <= now) entry = { count: 0, resetAt: now + LOGIN_FAIL_WINDOW_MS, lockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= LOGIN_FAIL_LIMIT) {
    entry.lockedUntil = now + LOGIN_LOCK_MS;
    entry.count = 0;
    entry.resetAt = now + LOGIN_LOCK_MS;
  }
  loginFailures.set(email, entry);
  return entry;
}

function clearLoginFailures(email) {
  loginFailures.delete(email);
}

/* Last-seen is written at most once a minute per session, so page loads do not hammer the disk. */
function touchSession(session) {
  const now = Date.now();
  const seen = new Date(session.lastSeenAt || session.createdAt || 0).getTime();
  let changed = false;
  if (!session.id) {
    session.id = newId("ses");
    changed = true;
  }
  if (!Number.isFinite(seen) || now - seen > 60 * 1000) {
    session.lastSeenAt = new Date(now).toISOString();
    changed = true;
  }
  if (changed) saveDB();
}

function sessionView(session, currentHash) {
  return {
    id: session.id,
    device: session.device || "Unknown device",
    place: session.place || "",
    ip: session.ip || "",
    timezone: session.timezone || "",
    createdAt: session.createdAt || null,
    lastSeenAt: session.lastSeenAt || session.createdAt || null,
    current: Boolean(currentHash) && session.tokenHash === currentHash
  };
}

/* Signed-in devices for an account, newest activity first. Never includes the token hash. */
function sessionsForUser(userId, currentHash) {
  pruneSessions();
  const now = Date.now();
  let changed = false;
  const rows = db.sessions
    .filter((session) => session.userId === userId && session.expiresAt > now)
    .map((session) => {
      if (!session.id) {
        session.id = newId("ses");
        changed = true;
      }
      return sessionView(session, currentHash);
    })
    .sort((a, b) => String(b.lastSeenAt || "").localeCompare(String(a.lastSeenAt || "")));
  if (changed) saveDB();
  return rows;
}

function sessionUser(req) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return null;
  const tokenHash = sha256(token);
  const session = db.sessions.find((item) => item.tokenHash === tokenHash);
  if (!session) return null;
  const user = db.users.find((item) => item.id === session.userId) || null;
  if (sessionExpiresAt(user, session) <= Date.now()) {
    db.sessions = db.sessions.filter((item) => item !== session);
    saveDB();
    return null;
  }
  touchSession(session);
  return user && !user.suspended ? user : null;
}

function requireUser(req) {
  const user = sessionUser(req);
  if (!user) {
    const error = new Error("Sign in to continue.");
    error.status = 401;
    throw error;
  }
  return user;
}

function requireAdmin(req) {
  const user = requireUser(req);
  if (user.role !== "admin") {
    const error = new Error("Only reviewers can do this.");
    error.status = 403;
    throw error;
  }
  return user;
}

/* Sensitive reviewer actions ask for the password again, so a borrowed session alone is not enough. */
function checkReviewerPassword(admin, password, actionText, scope) {
  if (!allow(`${scope}:${admin.id}`, 10, 15 * 60 * 1000)) {
    throw fail(429, "Too many password attempts. Wait a few minutes and try again.");
  }
  const value = String(password == null ? "" : password);
  if (!value) {
    throw fail(400, `Enter your password again to ${actionText}.`, { confirmPassword: "Enter your password." });
  }
  if (value.length > 200 || !verifyPassword(value, admin)) {
    throw fail(400, "Your password is not correct.", { confirmPassword: "Your password is not correct." });
  }
}

function sessionCookie(req, user, token) {
  return cookieHeader(req, token, Math.floor(sessionMaxAgeMs(user) / 1000));
}

/* ---------- Data views ---------- */
function savedFor(userId) {
  return db.saved
    .filter((row) => row.userId === userId)
    .sort((a, b) => b.addedAt - a.addedAt)
    .map((row) => ({ id: row.extId, addedAt: row.addedAt }));
}

function syncFor(userId) {
  return (Array.isArray(db.sync) ? db.sync : []).find((row) => row.userId === userId) || null;
}

/* Keep only the known fields of a settings backup. Unknown keys are dropped. */
function sanitizeBackup(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.format !== "telestore-backup" || value.formatVersion !== 1) return null;
  const out = { format: "telestore-backup", formatVersion: 1 };
  if (value.exportedAt !== undefined) {
    const time = typeof value.exportedAt === "string" ? Date.parse(value.exportedAt) : NaN;
    if (!Number.isFinite(time)) return null;
    out.exportedAt = new Date(time).toISOString();
  }
  let sections = 0;
  if (value.theme !== undefined) {
    if (value.theme !== "light" && value.theme !== "dark") return null;
    out.theme = value.theme;
    sections += 1;
  }
  if (value.shortcuts !== undefined) {
    if (!value.shortcuts || typeof value.shortcuts !== "object" || Array.isArray(value.shortcuts)) return null;
    const entries = Object.entries(value.shortcuts);
    if (entries.length > 100) return null;
    const shortcuts = {};
    for (const [key, combo] of entries) {
      if (!/^[a-z0-9-]{1,40}$/.test(key)) return null;
      if (typeof combo !== "string" || combo.length > 60) return null;
      shortcuts[key] = combo;
    }
    out.shortcuts = shortcuts;
    sections += 1;
  }
  if (value.rules !== undefined) {
    if (!value.rules || typeof value.rules !== "object" || Array.isArray(value.rules) || !Array.isArray(value.rules.presets)) return null;
    if (value.rules.presets.length > 100) return null;
    const presets = value.rules.presets.filter((id) => typeof id === "string" && /^[a-z0-9-]{1,40}$/.test(id));
    out.rules = { presets: [...new Set(presets)] };
    sections += 1;
  }
  if (value.library !== undefined) {
    if (!value.library || typeof value.library !== "object" || Array.isArray(value.library) || !Array.isArray(value.library.extensions)) return null;
    if (value.library.extensions.length > 500) return null;
    const extensions = value.library.extensions.filter((id) => typeof id === "string" && /^[a-z0-9-]{1,80}$/.test(id));
    out.library = { extensions: [...new Set(extensions)] };
    sections += 1;
  }
  if (value.searches !== undefined) {
    if (!value.searches || typeof value.searches !== "object" || Array.isArray(value.searches)) return null;
    if (value.searches.off !== undefined && typeof value.searches.off !== "boolean") return null;
    if (value.searches.recent !== undefined && !Array.isArray(value.searches.recent)) return null;
    const list = Array.isArray(value.searches.recent) ? value.searches.recent : [];
    if (list.length > 100) return null;
    if (list.some((item) => typeof item !== "string" || item.length > 200)) return null;
    const off = value.searches.off === true;
    const recent = [];
    if (!off) {
      for (const item of list) {
        const term = item.replace(/\s+/g, " ").trim().slice(0, 60);
        if (!term) continue;
        if (recent.length >= 5) break;
        if (recent.some((other) => other.toLowerCase() === term.toLowerCase())) continue;
        recent.push(term);
      }
    }
    out.searches = { recent, off };
    sections += 1;
  }
  return sections ? out : null;
}

function showcaseRequestFor(submissionRef) {
  const list = db.showcaseRequests.filter((item) => item.submissionRef === submissionRef);
  return list.length ? list[list.length - 1] : null;
}

function publicShowcaseRequest(request) {
  if (!request) return null;
  return {
    ref: request.ref,
    submissionRef: request.submissionRef,
    status: request.status,
    reviewNote: request.reviewNote || "",
    createdAt: request.createdAt,
    updatedAt: request.updatedAt || null,
    reviewedAt: request.reviewedAt || null,
    media: Array.isArray(request.media) ? request.media : []
  };
}

function publicSubmission(sub) {
  return {
    ref: sub.ref,
    name: sub.name,
    category: sub.category,
    pitch: sub.pitch,
    link: sub.link,
    email: sub.email,
    privacy: sub.privacy,
    worksIn: sub.worksIn,
    notes: sub.notes,
    checklist: cleanChecklist(sub.checklist),
    methods: cleanMethods(sub.methods),
    clients: cleanClients(sub.clients),
    status: sub.status,
    reviewNote: sub.reviewNote || "",
    createdAt: sub.createdAt,
    updatedAt: sub.updatedAt || null,
    reviewedAt: sub.reviewedAt || null,
    scan: sub.scan || null,
    engine: publicEngineReport(sub.engine),
    media: Array.isArray(sub.media) ? sub.media : [],
    publishedId: sub.status === "approved" ? `c-${sub.ref.toLowerCase()}` : null,
    compat: sub.status === "approved" ? compatState(`c-${sub.ref.toLowerCase()}`) : null,
    showcaseRequest: publicShowcaseRequest(showcaseRequestFor(sub.ref))
  };
}

function meState(user) {
  const link = telegramLinkForUser(user.id);
  return {
    user: publicUser(user),
    saved: savedFor(user.id),
    submissions: db.submissions
      .filter((sub) => sub.userId === user.id)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .map(publicSubmission),
    connected: connectedFor(user.id),
    collections: collectionsFor(user.id),
    profile: builderProfileFor(user.id),
    following: followingIdsFor(user.id),
    notifySettings: notifyPrefsFor(user.id),
    pushSubscriptions: pushSubscriptionCount(user.id),
    listingEdits: listingEditsFor(user.id),
    apiToken: builderTokenStatus(user.id),
    telegram: { linked: Boolean(link), username: link ? link.username : "", linkedAt: link ? link.linkedAt : null },
    unreadNotifications: unreadNotificationCount(user.id)
  };
}

function adminCounts() {
  const counts = { pending: 0, approved: 0, changes_requested: 0, rejected: 0 };
  db.submissions.forEach((sub) => {
    if (counts[sub.status] !== undefined) counts[sub.status] += 1;
    else counts.pending += 1;
  });
  db.showcaseRequests.forEach((request) => {
    if (request.status === "pending" || request.status === "changes_requested" || request.status === "rejected") counts[request.status] += 1;
  });
  (Array.isArray(db.listingEdits) ? db.listingEdits : []).forEach((edit) => {
    if (edit.status === "pending" || edit.status === "changes_requested" || edit.status === "rejected") counts[edit.status] += 1;
  });
  return counts;
}

function showcaseQueueItem(request) {
  const submission = db.submissions.find((sub) => sub.ref === request.submissionRef);
  if (!submission) return null;
  return {
    kind: "showcase",
    ref: request.ref,
    submissionRef: request.submissionRef,
    name: submission.name,
    category: submission.category,
    pitch: submission.pitch,
    link: submission.link,
    email: submission.email,
    privacy: submission.privacy,
    worksIn: Array.isArray(submission.worksIn) ? submission.worksIn : [],
    notes: "",
    status: request.status,
    reviewNote: request.reviewNote || "",
    createdAt: request.createdAt,
    updatedAt: request.updatedAt || null,
    reviewedAt: request.reviewedAt || null,
    scan: null,
    engine: null,
    media: Array.isArray(request.media) ? request.media : [],
    previousMedia: Array.isArray(request.previousMedia) ? request.previousMedia : [],
    publishedId: submission.status === "approved" ? `c-${submission.ref.toLowerCase()}` : null,
    builderName: request.builderName || submission.builderName || "",
    builderEmail: request.builderEmail || submission.builderEmail || ""
  };
}

function publicReviewerNotice(notice) {
  return {
    id: notice.id || "",
    kind: notice.kind || "account_deleted",
    createdAt: notice.createdAt || "",
    listings: Array.isArray(notice.listings)
      ? notice.listings.map((item) => ({ id: item.id || "", ref: item.ref || "", name: item.name || "" }))
      : []
  };
}

/* Keep only the known fields of the optional bug report metadata. */
const ISSUE_META_TEXT_LIMITS = {
  appVersion: 24,
  userAgent: 320,
  language: 40,
  platform: 60,
  timezone: 60,
  screen: 30,
  viewport: 30,
  colorScheme: 20,
  displayMode: 20,
  pagePath: 160,
  statusLabel: 40,
  serviceHandler: 20,
  extensionName: 80,
  extensionVersion: 24
};

function sanitizeIssueMetadata(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out = {};
  let fields = 0;
  for (const [key, max] of Object.entries(ISSUE_META_TEXT_LIMITS)) {
    if (typeof value[key] !== "string") continue;
    const text = cleanText(value[key], max);
    if (text) {
      out[key] = text;
      fields += 1;
    }
  }
  if (typeof value.online === "boolean") {
    out.online = value.online;
    fields += 1;
  }
  if (typeof value.collectedAt === "string") {
    const time = Date.parse(value.collectedAt);
    if (Number.isFinite(time)) {
      out.collectedAt = new Date(time).toISOString();
      fields += 1;
    }
  }
  return fields ? out : null;
}

/* A bug report is open until a reviewer marks it done or dismissed. Old reports have no status. */
function reportStatus(report) {
  const status = report && report.status;
  return status === "done" || status === "dismissed" ? status : "open";
}

function issueReportCounts(list) {
  const source = Array.isArray(list) ? list : (Array.isArray(db.issueReports) ? db.issueReports : []);
  const counts = { open: 0, done: 0, dismissed: 0, total: source.length };
  source.forEach((report) => {
    counts[reportStatus(report)] += 1;
  });
  return counts;
}

function publicIssueReport(report) {
  return {
    id: report.id || "",
    ref: report.ref || "",
    createdAt: report.createdAt || "",
    category: report.category || "other",
    extensionId: report.extensionId || "",
    extensionName: report.extensionName || "",
    whatHappened: report.whatHappened || "",
    steps: report.steps || "",
    tried: report.tried || "",
    email: report.email || "",
    signedIn: Boolean(report.userId),
    metadata: report.metadata || null,
    status: reportStatus(report),
    resolutionNote: report.resolutionNote || "",
    resolvedAt: report.resolvedAt || "",
    resolvedBy: report.resolvedBy || ""
  };
}

/* ---------- Developer statistics and account notifications ---------- */
const STATS_DAY_COUNT = 30;
const STATS_KEEP_DAYS = 35;
const MAX_NOTIFICATIONS_PER_USER = 100;

function statsDayKey(ms = Date.now()) {
  return new Date(ms).toISOString().slice(0, 10);
}

/* Count a real server-side event (a Telegram connect) or a browser ping (view, add) for a live listing. */
function recordExtensionStat(extId, action) {
  if (!EXT_ID_RE.test(extId)) return false;
  if (!db.published.some((pub) => pub.id === extId)) return false;
  const field = { view: "views", add: "adds", connect: "connects" }[action];
  if (!field) return false;
  if (!db.stats || typeof db.stats !== "object" || Array.isArray(db.stats)) db.stats = {};
  const entry = db.stats[extId] || { total: { views: 0, adds: 0, connects: 0 }, daily: {} };
  if (!entry.total || typeof entry.total !== "object") entry.total = { views: 0, adds: 0, connects: 0 };
  entry.total[field] = Math.max(0, Number(entry.total[field]) || 0) + 1;
  if (!entry.daily || typeof entry.daily !== "object") entry.daily = {};
  const day = statsDayKey();
  const bucket = entry.daily[day] && typeof entry.daily[day] === "object" ? entry.daily[day] : { views: 0, adds: 0, connects: 0 };
  bucket[field] = Math.max(0, Number(bucket[field]) || 0) + 1;
  entry.daily[day] = bucket;
  const cutoff = statsDayKey(Date.now() - STATS_KEEP_DAYS * 24 * 60 * 60 * 1000);
  Object.keys(entry.daily).forEach((key) => { if (key < cutoff) delete entry.daily[key]; });
  db.stats[extId] = entry;
  return true;
}

/* Numbers for the live listings that belong to one builder. */
function statsForUser(userId) {
  const listings = [];
  for (const sub of db.submissions) {
    if (sub.userId !== userId || sub.status !== "approved") continue;
    const id = `c-${sub.ref.toLowerCase()}`;
    const pub = db.published.find((item) => item.id === id);
    if (!pub) continue;
    const entry = (db.stats && typeof db.stats === "object" && db.stats[id]) || {};
    const total = entry.total || {};
    const daily = [];
    for (let i = STATS_DAY_COUNT - 1; i >= 0; i -= 1) {
      const date = statsDayKey(Date.now() - i * 24 * 60 * 60 * 1000);
      const bucket = (entry.daily && entry.daily[date]) || {};
      daily.push({ date, views: Math.max(0, Number(bucket.views) || 0), adds: Math.max(0, Number(bucket.adds) || 0), connects: Math.max(0, Number(bucket.connects) || 0) });
    }
    listings.push({
      id,
      name: pub.name || sub.name || "Untitled listing",
      publishedAt: pub.publishedAt || sub.reviewedAt || sub.createdAt || "",
      totals: {
        views: Math.max(0, Number(total.views) || 0),
        adds: Math.max(0, Number(total.adds) || 0),
        connects: Math.max(0, Number(total.connects) || 0)
      },
      current: {
        saved: db.saved.filter((row) => row.extId === id).length,
        connected: db.telegramConnected.filter((item) => item.extId === id).length
      },
      daily
    });
  }
  return listings.sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)));
}

function publicNotification(item) {
  return {
    id: item.id || "",
    kind: item.kind || "update",
    title: item.title || "",
    body: item.body || "",
    href: item.href || "",
    createdAt: item.createdAt || "",
    read: Boolean(item.readAt)
  };
}

function unreadNotificationCount(userId) {
  return (Array.isArray(db.notifications) ? db.notifications : [])
    .reduce((count, item) => count + (item.userId === userId && !item.readAt ? 1 : 0), 0);
}

function notificationListFor(userId) {
  const rows = (Array.isArray(db.notifications) ? db.notifications : [])
    .filter((item) => item.userId === userId)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return {
    notifications: rows.slice(0, 40).map(publicNotification),
    unread: rows.reduce((count, item) => count + (item.readAt ? 0 : 1), 0),
    total: rows.length
  };
}

/* Add one notification for a user. The caller saves the database. */
function notifyUser(userId, { kind = "update", title = "", body = "", href = "" } = {}) {
  if (!userId || !title) return null;
  const user = db.users.find((item) => item.id === userId);
  if (!user) return null;
  if (!Array.isArray(db.notifications)) db.notifications = [];
  const link = typeof href === "string" ? href.trim().slice(0, 160) : "";
  const item = {
    id: newId("ntf"),
    userId,
    kind: cleanText(kind, 40) || "update",
    title: cleanText(title, 120),
    body: cleanText(body, 300),
    href: /^#[\/a-zA-Z0-9_-]*$/.test(link) ? link : "",
    createdAt: nowISO(),
    readAt: null
  };
  db.notifications.unshift(item);
  let kept = 0;
db.notifications = db.notifications.filter((row) => {
    if (row.userId !== userId) return true;
    kept += 1;
    return kept <= MAX_NOTIFICATIONS_PER_USER;
  });
  void deliverPushForNotification(userId, item);
  return item;
}

function notifyAdmins(payload) {
  db.users.filter((user) => user.role === "admin").forEach((admin) => notifyUser(admin.id, payload));
}

/* ---------- Community features: reviews, builder profiles, collections, feedback, questions ---------- */
function listingIsLive(extId) {
  if (!extId) return false;
  if (BUILTIN_NAMES.has(extId)) return true;
  return db.published.some((pub) => pub.id === extId);
}

/* The account that owns a live listing. New rows store ownerId; older rows find it through the submission. */
function pubOwnerId(pub) {
  if (!pub) return "";
  const sub = db.submissions.find((item) => item.ref && item.ref === pub.ref);
  return (sub && sub.userId) || pub.ownerId || "";
}

function pubOwnerInfo(pub) {
  const id = pubOwnerId(pub);
  if (!id) return null;
  const user = db.users.find((item) => item.id === id);
  return { id, name: (user && user.name) || "Builder" };
}

function publicReleases(pub) {
  return (Array.isArray(pub && pub.releases) ? pub.releases : [])
    .filter((item) => item && item.version)
    .slice(0, 20)
    .map((item) => ({ version: item.version || "", title: item.title || "", notes: item.notes || "", by: item.by || "", publishedAt: item.publishedAt || "" }));
}

function reviewSummaryFor(extId) {
  const rows = (Array.isArray(db.reviews) ? db.reviews : []).filter((row) => row && row.extId === extId && contentVisible(row));
  const count = rows.length;
  const sum = rows.reduce((total, row) => total + (Number(row.rating) || 0), 0);
  return { average: count ? Math.round((sum / count) * 10) / 10 : 0, count };
}

function publicReview(row) {
  const user = db.users.find((item) => item.id === row.userId);
  return {
    id: row.id || "",
    rating: Math.max(1, Math.min(5, Number(row.rating) || 5)),
    text: row.text || "",
    author: (user && user.name) || row.author || "Telegram user",
    createdAt: row.createdAt || "",
    updatedAt: row.updatedAt || null
  };
}

function reviewsFor(extId) {
  const rows = (Array.isArray(db.reviews) ? db.reviews : [])
    .filter((row) => row && row.extId === extId && contentVisible(row))
    .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
  return { extId, ...reviewSummaryFor(extId), reviews: rows.slice(0, 50).map(publicReview) };
}

function userConnectedExt(userId, extId) {
  return db.telegramConnected.some((item) => item.userId === userId && item.extId === extId);
}

function feedbackSummary(extId) {
  const rows = (Array.isArray(db.listingFeedback) ? db.listingFeedback : []).filter((row) => row && row.extId === extId && contentVisible(row));
  const works = rows.filter((row) => row.kind === "works").length;
  const broken = rows.filter((row) => row.kind === "broken").length;
  return {
    extId,
    works,
    broken,
    total: works + broken,
    recentBroken: rows.filter((row) => row.kind === "broken").slice(0, 5).map((row) => ({ note: row.note || "", createdAt: row.createdAt || "" }))
  };
}

/* Broken-link reports for the admin panel, newest first. */
function feedbackPanelRows() {
  return (Array.isArray(db.listingFeedback) ? db.listingFeedback : [])
    .filter((row) => row && row.kind === "broken" && contentVisible(row))
    .slice(0, 50)
    .map((row) => ({
      id: row.id || "",
      extId: row.extId || "",
      name: extensionName(row.extId) || row.extId || "Listing",
      note: row.note || "",
      userName: row.userName || "",
      createdAt: row.createdAt || ""
    }));
}

function publicQuestion(row) {
  const answer = visibleAnswer(row);
  return {
    id: row.id || "",
    extId: row.extId || "",
    name: row.name || "A visitor",
    text: row.text || "",
    createdAt: row.createdAt || "",
    answer: answer ? { text: answer.text || "", by: answer.by || "", at: answer.at || "" } : null
  };
}

function questionsFor(extId) {
  return (Array.isArray(db.questions) ? db.questions : [])
    .filter((row) => row && row.extId === extId && contentVisible(row))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 50)
    .map(publicQuestion);
}

function builderProfileFor(userId) {
  const row = (Array.isArray(db.builderProfiles) ? db.builderProfiles : []).find((item) => item && item.userId === userId);
  return { bio: (row && row.bio) || "", updatedAt: (row && row.updatedAt) || null };
}

function builderListingsFor(userId) {
  return db.published.filter((pub) => pubOwnerId(pub) === userId);
}

function collectionsFor(userId) {
  return (Array.isArray(db.collections) ? db.collections : [])
    .filter((row) => row && row.userId === userId)
    .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)))
    .map((row) => ({
      id: row.id,
      name: row.name || "Collection",
      shareId: row.shareId || "",
      extIds: Array.isArray(row.extIds) ? row.extIds : [],
      createdAt: row.createdAt || "",
      updatedAt: row.updatedAt || ""
    }));
}

function publicCollection(row) {
  if (!row) return null;
  const owner = db.users.find((item) => item.id === row.userId);
  return {
    shareId: row.shareId || "",
    name: row.name || "Collection",
    ownerName: (owner && owner.name) || "A TeleForge user",
    extIds: Array.isArray(row.extIds) ? row.extIds : [],
    createdAt: row.createdAt || "",
    updatedAt: row.updatedAt || ""
  };
}

function newShareId() {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  let out = "";
  for (let i = 0; i < 12; i += 1) out += alphabet[crypto.randomInt(alphabet.length)];
  return out;
}

function saverIdsFor(extId) {
  return Array.from(new Set((Array.isArray(db.saved) ? db.saved : []).filter((row) => row && row.extId === extId && row.userId).map((row) => row.userId)));
}

/* Tell the accounts that saved a listing about a new version or a compatibility change. */
async function notifySavers(req, extId, { title, body, emailSubject, emailText, followersOf = "" }) {
  const ids = saverIdsFor(extId);
  const ownerId = followersOf || "";
  if (ownerId) {
    followerIdsFor(ownerId).forEach((userId) => {
      if (userId !== ownerId && !ids.includes(userId)) ids.push(userId);
    });
  }
  let noted = 0;
  ids.forEach((userId) => {
    if (notifyUser(userId, { kind: "update", title, body, href: `#/extension/${extId}` })) noted += 1;
  });
  if (noted) saveDB();
  if (!mailConfigured() || !emailSubject) return noted;
  const base = siteBaseURL(req) || "";
  const link = base ? `${base}/#/extension/${extId}` : "";
  for (const userId of ids.slice(0, 200)) {
    if (!notifyPrefAllows(userId, "updates")) continue;
    const user = db.users.find((item) => item.id === userId);
    if (!user || !user.email) continue;
    queueMail(mailMessageFor(user, emailSubject, `${emailText}${link ? `\n\nOpen in TeleForge: ${link}` : ""}\n`), "Alert email");
  }
  return noted;
}

/* Email the builder of a live listing about a question or a save. Mail failures are logged only. */
async function emailBuilder(req, pub, subject, text) {
  if (!mailConfigured()) return false;
  const owner = db.users.find((item) => item.id === pubOwnerId(pub));
  if (owner && !notifyPrefAllows(owner.id, "questions")) return false;
  const sub = db.submissions.find((item) => item.ref && item.ref === pub.ref);
  const to = (owner && owner.email) || (sub && sub.builderEmail) || "";
  if (!to) return false;
  const base = siteBaseURL(req) || "";
  const link = base ? `${base}/#/extension/${pub.id}` : "";
  return queueMail({ ...mailMessageFor({ email: to }, subject, `${text}${link ? `\n\nOpen in TeleForge: ${link}` : ""}\n`) }, "Builder email");
}

/* ---------- Community extras: follows, moderation, listing edits, builder tokens, push, previews ---------- */
const NOTIFY_PREF_KEYS = ["updates", "questions", "decisions"];
const PUSH_SUBSCRIPTION_LIMIT = 5;

function contentVisible(row) {
  return Boolean(row) && !row.hidden && !row.removed;
}

function visibleAnswer(row) {
  const answer = row && row.answer && typeof row.answer === "object" ? row.answer : null;
  return answer && answer.text && !answer.hidden && !answer.removed ? answer : null;
}

function moderationState(row) {
  if (!row) return "visible";
  return row.removed ? "removed" : row.hidden ? "hidden" : "visible";
}

function notifyPrefsFor(userId) {
  const user = db.users.find((item) => item.id === userId);
  const saved = user && user.notifyPrefs && typeof user.notifyPrefs === "object" ? user.notifyPrefs : {};
  const out = {};
  NOTIFY_PREF_KEYS.forEach((key) => { out[key] = saved[key] !== false; });
  return out;
}

function notifyPrefAllows(userId, key) {
  if (!key || !NOTIFY_PREF_KEYS.includes(key)) return true;
  return notifyPrefsFor(userId)[key];
}

function followerIdsFor(builderId) {
  return Array.from(new Set((Array.isArray(db.follows) ? db.follows : [])
    .filter((row) => row && row.builderId === builderId && row.userId && row.userId !== builderId)
    .map((row) => row.userId)));
}

function followingIdsFor(userId) {
  return Array.from(new Set((Array.isArray(db.follows) ? db.follows : [])
    .filter((row) => row && row.userId === userId && row.builderId)
    .map((row) => row.builderId)));
}

function pushSubscriptionCount(userId) {
  return (Array.isArray(db.pushSubscriptions) ? db.pushSubscriptions : []).filter((row) => row && row.userId === userId).length;
}

async function emailFollowersNewListing(req, builderId, listing) {
  if (!mailConfigured() || !listing || !listing.id) return;
  const base = siteBaseURL(req) || "";
  const link = base ? `${base}/extension/${listing.id}` : "";
  for (const userId of followerIdsFor(builderId).slice(0, 200)) {
    if (!notifyPrefAllows(userId, "updates")) continue;
    const user = db.users.find((item) => item.id === userId);
    if (!user || !user.email) continue;
    queueMail(mailMessageFor(user, `${listing.name} is live on TeleForge`, `A builder you follow published a new listing: ${listing.name}.${link ? `\n\nOpen in TeleForge: ${link}` : ""}\n`), "Follower email");
  }
}

/* ----- Web push ----- */
/* Only real browser push services may receive a server request. Local addresses are allowed only for tests. */
const PUSH_ENDPOINT_HOSTS = [
  /(^|\.)fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)notify\.windows\.com$/,
  /(^|\.)push\.apple\.com$/
];
const ALLOW_LOCAL_PUSH = process.env.TELEFORGE_ALLOW_LOCAL_PUSH === "1";

function allowedPushEndpoint(value) {
  let url;
  try { url = new URL(value); } catch (error) { return false; }
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (ALLOW_LOCAL_PUSH && url.protocol === "http:" && (host === "127.0.0.1" || host === "localhost")) return true;
  if (url.protocol !== "https:") return false;
  return PUSH_ENDPOINT_HOSTS.some((pattern) => pattern.test(host));
}

function ensureVapidKeysForStore() {
  const keys = webPush.ensureVapidKeys(db.vapid);
  if (!db.vapid || db.vapid.publicKey !== keys.publicKey) {
    db.vapid = keys;
    saveDB();
  }
  return keys;
}

function pushPrefForKind(kind) {
  if (kind === "question") return "questions";
  if (kind === "review" || kind === "submission") return "decisions";
  return "updates";
}

async function deliverPushForNotification(userId, item) {
  if (!userId || !item) return;
  if (!notifyPrefAllows(userId, pushPrefForKind(item.kind))) return;
  const rows = (Array.isArray(db.pushSubscriptions) ? db.pushSubscriptions : []).filter((row) => row && row.userId === userId);
  if (!rows.length) return;
  let keys = null;
  try { keys = ensureVapidKeysForStore(); } catch (error) { console.warn("Push keys are not ready:", error.message); return; }
  const payload = { title: item.title || "TeleForge", body: item.body || "", url: item.href || "/", tag: item.id || "" };
  let removed = false;
  for (const row of rows) {
    if (!row || !allowedPushEndpoint(row.endpoint)) {
      db.pushSubscriptions = (Array.isArray(db.pushSubscriptions) ? db.pushSubscriptions : []).filter((sub) => sub !== row);
      removed = true;
      continue;
    }
    try {
      const result = await backgroundQueue.run("push", { row, message: payload, options: { vapid: keys, subject: `mailto:${CONTACT_EMAIL}` } });
      if (result.status === 404 || result.status === 410) {
        db.pushSubscriptions = db.pushSubscriptions.filter((sub) => sub !== row);
        removed = true;
      }
    } catch (error) {
      console.warn("Push delivery failed:", error.message);
    }
  }
  if (removed) saveDB();
}

/* ----- Listing edits: text and links go through the review queue ----- */
function publicListingEdit(edit) {
  if (!edit) return null;
  const proposed = edit.proposed || {};
  return {
    ref: edit.ref || "",
    listingId: edit.listingId || "",
    status: edit.status || "pending",
    reviewNote: edit.reviewNote || "",
    proposed: {
      name: proposed.name || "",
      category: proposed.category || "",
      pitch: proposed.pitch || "",
      link: proposed.link || "",
      email: proposed.email || "",
      privacy: proposed.privacy || "",
      worksIn: Array.isArray(proposed.worksIn) ? proposed.worksIn : [],
      notes: proposed.notes || ""
    },
    scan: scanSummary(edit.scan),
    engine: publicEngineReport(edit.engine),
    createdAt: edit.createdAt || "",
    updatedAt: edit.updatedAt || null,
    reviewedAt: edit.reviewedAt || null
  };
}

function listingEditsFor(userId) {
  return (Array.isArray(db.listingEdits) ? db.listingEdits : [])
    .filter((edit) => edit && edit.userId === userId)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 20)
    .map(publicListingEdit);
}

function editQueueItem(edit) {
  if (!edit) return null;
  const submission = db.submissions.find((sub) => sub.ref === edit.submissionRef) || {};
  const live = db.published.find((pub) => pub.id === edit.listingId) || null;
  const proposed = edit.proposed || {};
  return {
    kind: "edit",
    ref: edit.ref,
    listingId: edit.listingId || "",
    name: proposed.name || (live && live.name) || "Listing",
    category: proposed.category || "",
    pitch: proposed.pitch || "",
    link: proposed.link || "",
    email: proposed.email || "",
    privacy: proposed.privacy || "",
    worksIn: Array.isArray(proposed.worksIn) ? proposed.worksIn : [],
    notes: proposed.notes || "",
    status: edit.status || "pending",
    reviewNote: edit.reviewNote || "",
    createdAt: edit.createdAt,
    updatedAt: edit.updatedAt || null,
    reviewedAt: edit.reviewedAt || null,
    scan: edit.scan || null,
    engine: publicEngineReport(edit.engine),
    previous: edit.previous || {},
    proposed,
    publishedId: edit.listingId || null,
    builderName: edit.builderName || submission.builderName || "",
    builderEmail: edit.builderEmail || submission.builderEmail || ""
  };
}

/* ----- Builder API tokens ----- */
const BUILDER_TOKEN_SCOPES = ["releases:write", "questions:read", "questions:write"];
const BUILDER_TOKEN_SCOPE_LABELS = {
  "releases:write": "Post release notes",
  "questions:read": "Read listing questions",
  "questions:write": "Answer listing questions"
};
const BUILDER_TOKEN_DEFAULT_DAYS = 90;
const BUILDER_TOKEN_MAX_ACTIVE = 5;

function tokenIsExpired(row) {
  return Boolean(row && row.expiresAt) && Date.parse(row.expiresAt) <= Date.now();
}

function tokenScopes(row) {
  const scopes = Array.isArray(row && row.scopes) && row.scopes.length ? row.scopes : BUILDER_TOKEN_SCOPES;
  return BUILDER_TOKEN_SCOPES.filter((scope) => scopes.includes(scope));
}

function cleanTokenScopes(input) {
  if (input === undefined) return [...BUILDER_TOKEN_SCOPES];
  if (!Array.isArray(input)) throw fail(400, "Choose at least one token scope.");
  const picked = BUILDER_TOKEN_SCOPES.filter((scope) => input.includes(scope));
  if (!picked.length) throw fail(400, "Choose at least one token scope.");
  return picked;
}

function publicBuilderToken(row) {
  return {
    id: row.id,
    prefix: row.prefix || "",
    label: row.label || "API token",
    scopes: tokenScopes(row),
    createdAt: row.createdAt || "",
    expiresAt: row.expiresAt || null,
    expired: tokenIsExpired(row),
    lastUsedAt: row.lastUsedAt || null,
    lastIp: row.lastIp || ""
  };
}

function builderTokenStatus(userId) {
  const rows = (Array.isArray(db.builderTokens) ? db.builderTokens : []).filter((item) => item && item.userId === userId);
  const tokens = rows.map(publicBuilderToken).sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  const active = tokens.filter((row) => !row.expired);
  const latest = active[0] || tokens[0] || null;
  return {
    hasToken: active.length > 0,
    prefix: latest ? latest.prefix : "",
    createdAt: latest ? latest.createdAt : "",
    lastUsedAt: latest ? latest.lastUsedAt : null,
    tokens,
    scopes: BUILDER_TOKEN_SCOPES.map((id) => ({ id, label: BUILDER_TOKEN_SCOPE_LABELS[id] }))
  };
}

function newBuilderToken() {
  return `tf_${crypto.randomBytes(24).toString("hex")}`;
}

function requireBuilderToken(req, requiredScope = "") {
  const raw = String(req.headers.authorization || "").trim();
  const match = /^Bearer\s+(tf_[a-f0-9]{32,64})$/i.exec(raw);
  if (!match) throw fail(401, "Add your builder API token as a Bearer token.");
  const tokenHash = sha256(match[1].toLowerCase());
  const row = (Array.isArray(db.builderTokens) ? db.builderTokens : []).find((item) => item && item.tokenHash === tokenHash);
  if (!row) throw fail(401, "That builder API token is not valid.");
  if (tokenIsExpired(row)) throw fail(401, "This builder API token has expired. Make a new one.");
  const user = db.users.find((item) => item.id === row.userId && !item.suspended);
  if (!user) throw fail(401, "That builder API token is not valid.");
  if (requiredScope && !tokenScopes(row).includes(requiredScope)) {
    throw fail(403, `This token cannot do that. It needs the ${requiredScope} scope.`);
  }
  row.lastUsedAt = nowISO();
  row.lastIp = clientIP(req);
  saveDB();
  return { user, row };
}

/* ----- Shared release and answer actions (session routes and bearer routes) ----- */
async function postListingRelease(req, user, extId, body) {
  const pub = db.published.find((item) => item.id === extId);
  if (!pub) throw fail(404, "That listing is not live.");
  if (pubOwnerId(pub) !== user.id) throw fail(403, "Only the builder of this listing can post release notes.");
  const version = cleanText(body.version, 20).replace(/^v/i, "");
  const title = cleanText(body.title, 60);
  const notes = cleanText(body.notes, 600);
  if (!/^\d+(\.\d+){1,3}$/.test(version)) throw fail(400, "Enter a version like 1.1.0.", { version: "Enter a version like 1.1.0." });
  if (title.length < 2) throw fail(400, "Add a short release title.", { title: "Add a short release title." });
  if (notes.length < 5) throw fail(400, "Add release notes of at least 5 characters.", { notes: "Add release notes of at least 5 characters." });
  if (!Array.isArray(pub.releases)) pub.releases = [];
  const release = { id: newId("rel"), version, title, notes, by: user.name || "Builder", publishedAt: nowISO() };
  pub.releases = [release, ...pub.releases.filter((item) => item && item.version !== version)].slice(0, 20);
  saveDB();
  const notified = await notifySavers(req, extId, {
    title: `${pub.name} ${version} is out`,
    body: `${title}. ${notes}`.slice(0, 300),
    emailSubject: `${pub.name} ${version}: ${title}`,
    emailText: `A listing you saved, ${pub.name}, has a new release (${version}).\n\n${title}\n${notes}`,
    followersOf: pubOwnerId(pub)
  });
  return { releases: publicReleases(pub), notified };
}

async function answerListingQuestion(req, user, id, rawText) {
  const row = (Array.isArray(db.questions) ? db.questions : []).find((item) => item && item.id === id);
  if (!row) throw fail(404, "Question not found.");
  const pub = db.published.find((item) => item.id === row.extId);
  const ownerId = pub ? pubOwnerId(pub) : "";
  if (user.role !== "admin" && (!ownerId || ownerId !== user.id)) throw fail(403, "Only the builder of this listing can answer its questions.");
  const text = cleanText(rawText, 500);
  if (text.length < 2) throw fail(400, "Write a short answer first.", { text: "Write a short answer first." });
  if (row.hidden || row.removed) throw fail(403, "This question was hidden by a moderator. Wait for a reviewer to restore it before you answer it.");
  if (row.answer && (row.answer.hidden || row.answer.removed)) throw fail(403, "This answer was hidden by a moderator. Wait for a reviewer to restore it before you change it.");
  row.answer = { text, by: user.name || "Builder", at: nowISO() };
  const listingName = extensionName(row.extId) || "a listing";
  if (row.userId) {
    notifyUser(row.userId, {
      kind: "question",
      title: `Your question about ${listingName} got an answer`,
      body: `${row.answer.by}: ${text}`.slice(0, 300),
      href: `#/extension/${row.extId}`
    });
  }
  saveDB();
  const asker = row.userId ? db.users.find((item) => item.id === row.userId) : null;
  if (asker && asker.email && notifyPrefAllows(asker.id, "questions") && mailConfigured()) {
    const base = siteBaseURL(req) || "";
    const link = base ? `${base}/extension/${row.extId}` : "";
    queueMail(mailMessageFor(asker, `Your question about ${listingName} got an answer`, `${row.answer.by} answered your question on TeleForge:\n\n${text}${link ? `\n\nOpen in TeleForge: ${link}` : ""}\n`), "Answer email");
  }
  return publicQuestion(row);
}

/* ----- Community moderation ----- */
function moderationAuthorId(targetType, row) {
  if (targetType === "answer") {
    const pub = db.published.find((item) => item.id === row.extId);
    return pub ? pubOwnerId(pub) : "";
  }
  return row.userId || "";
}

function setContentModeration(target, action, adminEmail, note) {
  if (action === "restore") {
    delete target.hidden;
    delete target.removed;
    delete target.moderation;
    return;
  }
  target.hidden = action === "hide";
  target.removed = action === "remove";
  target.moderation = { action, note: note || "", by: adminEmail || "", at: nowISO() };
}

function communityAdminView() {
  const reports = (Array.isArray(db.contentReports) ? db.contentReports : [])
    .filter(Boolean)
    .slice()
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 100)
    .map((row) => ({
      id: row.id || "",
      targetType: row.targetType || "",
      targetId: row.targetId || "",
      extId: row.extId || "",
      listingName: extensionName(row.extId) || row.extId || "Listing",
      note: row.note || "",
      reporterName: row.reporterName || "Visitor",
      createdAt: row.createdAt || "",
      status: row.status === "resolved" || row.status === "dismissed" ? row.status : "open",
      resolvedBy: row.resolvedBy || "",
      resolvedAt: row.resolvedAt || ""
    }));
  const reviewerName = (row) => {
    const user = db.users.find((item) => item.id === row.userId);
    return (user && user.name) || row.author || "Telegram user";
  };
  const reviews = (Array.isArray(db.reviews) ? db.reviews : [])
    .filter(Boolean)
    .slice()
    .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)))
    .slice(0, 150)
    .map((row) => ({
      id: row.id || "",
      extId: row.extId || "",
      listingName: extensionName(row.extId) || row.extId || "Listing",
      author: reviewerName(row),
      authorId: row.userId || "",
      rating: Math.max(1, Math.min(5, Number(row.rating) || 5)),
      text: row.text || "",
      createdAt: row.createdAt || "",
      status: moderationState(row),
      moderation: row.moderation || null
    }));
  const questions = (Array.isArray(db.questions) ? db.questions : [])
    .filter(Boolean)
    .slice()
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 150)
    .map((row) => {
      const answer = row.answer && typeof row.answer === "object" ? row.answer : null;
      return {
        id: row.id || "",
        extId: row.extId || "",
        listingName: extensionName(row.extId) || row.extId || "Listing",
        name: row.name || "A visitor",
        text: row.text || "",
        createdAt: row.createdAt || "",
        status: moderationState(row),
        moderation: row.moderation || null,
        answer: answer ? {
          text: answer.text || "",
          by: answer.by || "",
          at: answer.at || "",
          status: moderationState(answer),
          moderation: answer.moderation || null
        } : null
      };
    });
  const feedback = (Array.isArray(db.listingFeedback) ? db.listingFeedback : [])
    .filter(Boolean)
    .slice()
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 150)
    .map((row) => ({
      id: row.id || "",
      extId: row.extId || "",
      listingName: extensionName(row.extId) || row.extId || "Listing",
      kind: row.kind === "broken" ? "broken" : "works",
      note: row.note || "",
      userName: row.userName || "Visitor",
      createdAt: row.createdAt || "",
      status: moderationState(row),
      moderation: row.moderation || null
    }));
  const openReports = reports.filter((row) => row.status === "open").length;
  const statuses = reviews.map((row) => row.status)
    .concat(questions.flatMap((row) => (row.answer ? [row.status, row.answer.status] : [row.status])))
    .concat(feedback.map((row) => row.status));
  return {
    generatedAt: nowISO(),
    counts: {
      openReports,
      totalReports: reports.length,
      reviews: reviews.length,
      questions: questions.length,
      feedback: feedback.length,
      hidden: statuses.filter((value) => value === "hidden").length,
      removed: statuses.filter((value) => value === "removed").length
    },
    reports,
    reviews,
    questions,
    feedback
  };
}

/* ----- Share previews on real paths ----- */
function socialPreviewRoute(pathname) {
  const extensionMatch = /^\/extension\/([A-Za-z0-9][A-Za-z0-9_-]{0,79})\/?$/.exec(pathname);
  if (extensionMatch) return { kind: "extension", key: extensionMatch[1] };
  const builderMatch = /^\/builder\/([A-Za-z0-9_-]{1,80})\/?$/.exec(pathname);
  if (builderMatch) return { kind: "builder", key: builderMatch[1] };
  const collectionMatch = /^\/collection\/([a-zA-Z0-9_-]{1,40})\/?$/.exec(pathname);
  if (collectionMatch) return { kind: "collection", key: collectionMatch[1] };
  return null;
}

function socialPreviewData(preview, req) {
  const base = String(PUBLIC_URL || SITE_ADDRESS || siteBaseURL(req) || "").replace(/\/+$/, "");
  const defaultImage = `${base}/preview-hero.png?v=6`;
  if (preview.kind === "extension") {
    const pub = db.published.find((item) => item.id === preview.key);
    if (!pub && !BUILTIN_NAMES.has(preview.key)) return null;
    const name = pub ? pub.name : BUILTIN_NAMES.get(preview.key);
    const file = pub ? mediaFilenames(pub.media)[0] : "";
    return {
      path: `/extension/${encodeURIComponent(preview.key)}`,
      hash: `#/extension/${encodeURIComponent(preview.key)}`,
      title: `${name} — TeleForge`,
      description: pub ? (pub.pitch || `View ${name} on TeleForge.`) : `Read ${name} on TeleForge: permissions, Telegram client support, reviews, and setup.`,
      image: file ? `${base}/api/media/${encodeURIComponent(file)}` : defaultImage
    };
  }
  if (preview.kind === "builder") {
    const user = db.users.find((item) => item.id === preview.key && !item.suspended);
    const listings = user ? builderListingsFor(user.id) : [];
    if (!user || !listings.length) return null;
    const profile = builderProfileFor(user.id);
    return {
      path: `/builder/${encodeURIComponent(preview.key)}`,
      hash: `#/builder/${encodeURIComponent(preview.key)}`,
      title: `${user.name || "Builder"} — TeleForge builder`,
      description: profile.bio || `${user.name || "This builder"} has ${listings.length} live listing${listings.length === 1 ? "" : "s"} on TeleForge.`,
      image: defaultImage
    };
  }
  const collection = (Array.isArray(db.collections) ? db.collections : []).find((item) => item && item.shareId === preview.key);
  if (!collection) return null;
  const owner = db.users.find((item) => item.id === collection.userId);
  const count = Array.isArray(collection.extIds) ? collection.extIds.length : 0;
  return {
    path: `/collection/${encodeURIComponent(preview.key)}`,
    hash: `#/collection/${encodeURIComponent(preview.key)}`,
    title: `${collection.name || "Collection"} — TeleForge`,
    description: `${count} extension${count === 1 ? "" : "s"} picked by ${(owner && owner.name) || "a TeleForge user"}.`,
    image: defaultImage
  };
}

function replaceSocialMeta(html, attr, key, value) {
  const re = new RegExp(`<meta ${attr}="${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}" content="[^"]*">`);
  const tag = `<meta ${attr}="${key}" content="${  escapeHTML(value)}">`;
  return re.test(html) ? html.replace(re, tag) : html.replace("</head>", `  ${tag}\n</head>`);
}

function serveSocialPreview(req, res, preview) {
  let meta = null;
  try { meta = socialPreviewData(preview, req); } catch (error) { meta = null; }
  if (!meta) {
    res.writeHead(404, baseHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    res.end(req.method === "HEAD" ? undefined : "Not found");
    return;
  }
  let html;
  try {
    html = fs.readFileSync(path.join(FILES_DIR, "index.html"), "utf8");
  } catch (error) {
    res.writeHead(500, baseHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    res.end(req.method === "HEAD" ? undefined : "Something went wrong.");
    return;
  }
  if (SITE_ADDRESS !== SITE_ADDRESS_SAMPLE) html = html.split(SITE_ADDRESS_SAMPLE).join(SITE_ADDRESS);
  if (CONTACT_EMAIL !== CONTACT_EMAIL_SAMPLE) html = html.split(CONTACT_EMAIL_SAMPLE).join(CONTACT_EMAIL);
  /* Real paths sit one folder deep. A root base keeps script, style, and API links working on them. */
  html = html.replace("<head>", '<head>\n  <base href="/">');
  const base = String(PUBLIC_URL || SITE_ADDRESS || siteBaseURL(req) || "").replace(/\/+$/, "");
  const fullURL = `${base}${meta.path}`;
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${  escapeHTML(meta.title)}</title>`);
  html = replaceSocialMeta(html, "name", "description", meta.description);
  html = replaceSocialMeta(html, "property", "og:url", fullURL);
  html = replaceSocialMeta(html, "property", "og:title", meta.title);
  html = replaceSocialMeta(html, "property", "og:description", meta.description);
  html = replaceSocialMeta(html, "property", "og:image", meta.image);
  html = replaceSocialMeta(html, "name", "twitter:title", meta.title);
  html = replaceSocialMeta(html, "name", "twitter:description", meta.description);
  html = replaceSocialMeta(html, "name", "twitter:image", meta.image);
  html = html.replace(/<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${  escapeHTML(fullURL)}">\n  <meta http-equiv="refresh" content="0; url=/${meta.hash}">`);
  const buffer = Buffer.from(html, "utf8");
  res.writeHead(200, baseHeaders({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-cache",
    "Content-Length": buffer.length
  }));
  res.end(req.method === "HEAD" ? undefined : buffer);
}

/* ---------- Telegram compatibility watch ---------- */
const COMPAT_CLIENTS = ["Telegram Web A", "Telegram Web K", "Telegram Desktop"];
const COMPAT_STATUSES = ["works", "limited", "broken"];
const COMPAT_STALE_DAYS = 120;

function defaultCompat() {
  return { clients: {}, checks: {}, requests: {}, history: {} };
}

function ensureCompat() {
  if (!db.compat || typeof db.compat !== "object" || Array.isArray(db.compat)) db.compat = defaultCompat();
  if (!db.compat.clients || typeof db.compat.clients !== "object" || Array.isArray(db.compat.clients)) db.compat.clients = {};
  if (!db.compat.checks || typeof db.compat.checks !== "object" || Array.isArray(db.compat.checks)) db.compat.checks = {};
  if (!db.compat.requests || typeof db.compat.requests !== "object" || Array.isArray(db.compat.requests)) db.compat.requests = {};
  if (!db.compat.history || typeof db.compat.history !== "object" || Array.isArray(db.compat.history)) db.compat.history = {};
  COMPAT_CLIENTS.forEach((name) => {
    const row = db.compat.clients[name];
    if (!row || typeof row !== "object") db.compat.clients[name] = { changedAt: null, note: "" };
  });
  return db.compat;
}

function dropCompatFor(extId) {
  const compat = ensureCompat();
  delete compat.checks[extId];
  delete compat.requests[extId];
  if (compat.history) delete compat.history[extId];
}

/* Earlier reviewer checks for one live listing, newest first. The newest check stays in compat.checks; each saved check is also kept here. */
const COMPAT_HISTORY_MAX = 8;
function compatHistory(compat, extId, revealReviewer = false) {
  const list = compat.history && Array.isArray(compat.history[extId]) ? compat.history[extId] : [];
  return list
    .filter((item) => item && item.checkedAt)
    .slice(0, COMPAT_HISTORY_MAX)
    .map((item) => {
      const stored = item.clients && typeof item.clients === "object" ? item.clients : {};
      return {
        checkedAt: item.checkedAt,
        checkedBy: item.checkedBy ? (revealReviewer ? item.checkedBy : "TeleForge reviewer") : "",
        note: item.note || "",
        clients: COMPAT_CLIENTS.map((name) => ({ name, status: COMPAT_STATUSES.includes(stored[name]) ? stored[name] : "unknown" }))
      };
    });
}

/* Work out whether a live listing is current for Telegram clients. A check goes out of date when a Telegram client changes after it, or when it is older than COMPAT_STALE_DAYS. */
function compatState(extId, { revealReviewer = false } = {}) {
  const compat = ensureCompat();
  const check = compat.checks[extId];
  const requestedAt = compat.requests[extId] || null;
  if (!check || !check.checkedAt) {
    return {
      state: "unchecked",
      label: "Not checked yet",
      checkedAt: null,
      checkedBy: "",
      ageDays: null,
      staleDays: COMPAT_STALE_DAYS,
      note: "",
      recheckRequestedAt: requestedAt,
      clients: COMPAT_CLIENTS.map((name) => ({ name, status: "unknown", changedAfterCheck: Boolean(compat.clients[name].changedAt) })),
      history: compatHistory(compat, extId, revealReviewer)
    };
  }
  const checkedMs = Date.parse(check.checkedAt) || 0;
  const stored = check.clients && typeof check.clients === "object" ? check.clients : {};
  const clients = COMPAT_CLIENTS.map((name) => {
    const changedMs = compat.clients[name].changedAt ? Date.parse(compat.clients[name].changedAt) || 0 : 0;
    return {
      name,
      status: COMPAT_STATUSES.includes(stored[name]) ? stored[name] : "unknown",
      changedAfterCheck: Boolean(changedMs && changedMs > checkedMs)
    };
  });
  const broken = clients.filter((item) => item.status === "broken");
  const limited = clients.filter((item) => item.status === "limited");
  const moved = clients.filter((item) => item.changedAfterCheck);
  const ageDays = Math.max(0, Math.floor((Date.now() - checkedMs) / (24 * 60 * 60 * 1000)));
  let state = "ok";
  let label = "Compatible";
  if (broken.length) {
    state = "broken";
    label = `Not compatible with ${broken.map((item) => item.name).join(", ")}`;
  } else if (moved.length) {
    state = "outdated";
    label = `Needs re-check: ${moved.map((item) => item.name).join(", ")} changed`;
  } else if (ageDays > COMPAT_STALE_DAYS) {
    state = "outdated";
    label = `Out of date: checked ${ageDays} days ago`;
  } else if (limited.length) {
    state = "limited";
    label = `Works with limits in ${limited.map((item) => item.name).join(", ")}`;
  }
  return { state, label, checkedAt: check.checkedAt, checkedBy: check.checkedBy ? (revealReviewer ? check.checkedBy : "TeleForge reviewer") : "", ageDays, staleDays: COMPAT_STALE_DAYS, note: check.note || "", recheckRequestedAt: requestedAt, clients, history: compatHistory(compat, extId, revealReviewer) };
}

function compatOverview(revealReviewer = false) {
  const compat = ensureCompat();
  const listings = db.published.map((pub) => ({ id: pub.id, ref: pub.ref || "", name: pub.name || "Untitled listing", ...compatState(pub.id, { revealReviewer }) }));
  const summary = { total: listings.length, ok: 0, limited: 0, outdated: 0, broken: 0, unchecked: 0 };
  listings.forEach((item) => { summary[item.state] = (summary[item.state] || 0) + 1; });
  return {
    clients: COMPAT_CLIENTS.map((name) => ({ name, changedAt: compat.clients[name].changedAt || null, note: compat.clients[name].note || "" })),
    staleDays: COMPAT_STALE_DAYS,
    listings,
    summary,
    generatedAt: nowISO()
  };
}

/* ---------- Install hub: one-tap links, guided bot setup, bundles, updates, and rollback ---------- */
const INSTALL_SESSION_TTL_MS = 30 * 60 * 1000;
const INSTALL_CODE_RE = /^[a-f0-9]{12}$/;
const INSTALL_CONTEXTS = ["private", "group", "channel"];
const INSTALL_BUNDLE_TYPES = ["bot", "miniapp", "commands", "settings"];
const INSTALL_DELIVERY_TYPES = ["chat", "webhook", "polling"];

function ensureInstallData() {
  if (!Array.isArray(db.installs)) db.installs = [];
  if (!Array.isArray(db.installSessions)) db.installSessions = [];
  if (!Array.isArray(db.installConfigs)) db.installConfigs = [];
  if (!Array.isArray(db.installUpdates)) db.installUpdates = [];
}

function cleanInstallPermissions(input, fallback) {
  if (input === undefined) return fallback.map((item) => ({ ...item }));
  if (!Array.isArray(input)) throw fail(400, "The permission list is not valid.");
  if (input.length > 12) throw fail(400, "Keep the permission list to 12 items or fewer.");
  const seen = new Set();
  const out = [];
  for (const raw of input) {
    if (!isPlainObject(raw)) throw fail(400, "Each permission must be an object.");
    const id = cleanText(raw.id, 24).toLowerCase();
    if (!/^[a-z][a-z0-9-]{1,23}$/.test(id) || seen.has(id)) throw fail(400, "Permission ids must be unique lowercase names.");
    const label = cleanText(raw.label, 80);
    if (label.length < 2) throw fail(400, "Add a label for each permission.");
    out.push({ id, label, why: cleanText(raw.why, 160), required: Boolean(raw.required) });
    seen.add(id);
  }
  return out;
}

function cleanInstallCommands(input, fallback) {
  if (input === undefined) return fallback.map((item) => ({ ...item }));
  if (!Array.isArray(input)) throw fail(400, "The command list is not valid.");
  if (input.length > 20) throw fail(400, "Keep the command list to 20 items or fewer.");
  const seen = new Set();
  const out = [];
  for (const raw of input) {
    if (!isPlainObject(raw)) throw fail(400, "Each command must be an object.");
    const command = cleanText(raw.command, 32).replace(/^\//, "").toLowerCase();
    if (!/^[a-z0-9_]{1,32}$/.test(command) || seen.has(command)) throw fail(400, "Command names must be unique lowercase words.");
    const description = cleanText(raw.description, 100);
    if (description.length < 2) throw fail(400, "Add a short description for each command.");
    out.push({ command, description });
    seen.add(command);
  }
  return out;
}

function cleanInstallBundle(input, fallback) {
  if (input === undefined) return fallback.map((item) => ({ ...item }));
  if (!Array.isArray(input)) throw fail(400, "The install bundle is not valid.");
  if (input.length > 12) throw fail(400, "Keep the install bundle to 12 items or fewer.");
  const out = [];
  input.forEach((raw, index) => {
    if (!isPlainObject(raw)) throw fail(400, "Each bundle item must be an object.");
    const type = cleanText(raw.type, 20).toLowerCase();
    if (!INSTALL_BUNDLE_TYPES.includes(type)) throw fail(400, "Choose a valid bundle item type.");
    const label = cleanText(raw.label, 60);
    if (label.length < 2) throw fail(400, "Add a label for each bundle item.");
    out.push({ id: cleanText(raw.id, 40) || `${type}-${index + 1}`, type, label, detail: cleanText(raw.detail, 160) });
  });
  return out;
}

function cleanInstallDemo(input, fallback) {
  if (input === undefined) return { title: fallback.title, messages: fallback.messages.map((item) => ({ ...item })) };
  if (!isPlainObject(input)) throw fail(400, "The demo script is not valid.");
  const messagesInput = Array.isArray(input.messages) ? input.messages : [];
  if (messagesInput.length < 1 || messagesInput.length > 12) throw fail(400, "Add 1 to 12 demo messages.");
  const messages = messagesInput.map((raw) => {
    if (!isPlainObject(raw)) throw fail(400, "Each demo message must be an object.");
    const from = raw.from === "bot" ? "bot" : raw.from === "user" ? "user" : "";
    const text = cleanText(raw.text, 400);
    if (!from || text.length < 1) throw fail(400, "Each demo message needs a sender and text.");
    return { from, text };
  });
  return { title: cleanText(input.title, 80) || fallback.title, messages };
}

function cleanInstallSetup(input, fallback) {
  if (input === undefined) return { ...fallback };
  if (!isPlainObject(input)) throw fail(400, "The install setup is not valid.");
  const delivery = cleanText(input.delivery, 20).toLowerCase();
  return {
    menuLabel: cleanText(input.menuLabel, 32) || fallback.menuLabel,
    commandsEnabled: input.commandsEnabled === undefined ? fallback.commandsEnabled : Boolean(input.commandsEnabled),
    delivery: INSTALL_DELIVERY_TYPES.includes(delivery) ? delivery : fallback.delivery
  };
}

function defaultInstallConfig(extId) {
  const pub = db.published.find((item) => item.id === extId) || null;
  const name = extensionName(extId) || "This tool";
  const worksIn = pub && Array.isArray(pub.worksIn) && pub.worksIn.length ? pub.worksIn : ["Chats"];
  const permissions = [
    { id: "profile", label: "See your Telegram name and username", why: "Shows your name in the tool and keeps your settings with your account.", required: true },
    { id: "messages", label: "Read and reply to messages you send", why: "The tool needs your messages to answer you.", required: true },
    { id: "storage", label: "Remember your settings", why: "Saves your choices so you do not set them again.", required: false }
  ];
  if (worksIn.includes("Groups") || worksIn.includes("Channels")) {
    permissions.push({ id: "groups", label: "Work in groups and channels", why: "Lets the tool work in the group or channel where you add it.", required: false });
  }
  const commands = [
    { command: "start", description: `Open ${name}`.slice(0, 100) },
    { command: "help", description: "See what this tool can do".slice(0, 100) }
  ];
  const bundle = [
    { id: "bot", type: "bot", label: "Bot access", detail: `Open ${name} in a Telegram chat`.slice(0, 160) },
    { id: "miniapp", type: "miniapp", label: "Mini App", detail: "Open the visual app from the bot menu".slice(0, 160) },
    { id: "commands", type: "commands", label: "Commands menu", detail: "Adds /start and /help to the chat menu".slice(0, 160) },
    { id: "settings", type: "settings", label: "Safe default settings", detail: "Starts with private settings and no extra access".slice(0, 160) }
  ];
  const demo = {
    title: `${name} demo`,
    messages: [
      { from: "user", text: `What can ${name} do?` },
      { from: "bot", text: pub && pub.pitch ? pub.pitch : `${name} helps you do more in Telegram.` },
      { from: "user", text: "Show me a quick example." },
      { from: "bot", text: "This is a sample demo with fake data. No real account or chat is touched." },
      { from: "user", text: "Can I remove it later?" },
      { from: "bot", text: "Yes. Open the install center in TeleForge to remove it and delete its saved data." }
    ]
  };
  const releases = pub ? publicReleases(pub) : [];
  return {
    version: releases.length ? releases[0].version : "1.0.0",
    permissions,
    commands,
    bundle,
    setup: { menuLabel: name.slice(0, 32), commandsEnabled: true, delivery: "chat" },
    demo
  };
}

function cleanInstallConfig(input, extId, base) {
  const fallback = base || defaultInstallConfig(extId);
  const source = isPlainObject(input) ? input : {};
  const rawVersion = cleanText(source.version, 20).replace(/^v/i, "");
  const version = /^\d+(\.\d+){1,3}$/.test(rawVersion) ? rawVersion : fallback.version;
  return {
    version,
    permissions: cleanInstallPermissions(source.permissions, fallback.permissions),
    commands: cleanInstallCommands(source.commands, fallback.commands),
    bundle: cleanInstallBundle(source.bundle, fallback.bundle),
    setup: cleanInstallSetup(source.setup, fallback.setup),
    demo: cleanInstallDemo(source.demo, fallback.demo)
  };
}

function installConfigFor(extId) {
  ensureInstallData();
  const fallback = defaultInstallConfig(extId);
  const saved = db.installConfigs.find((row) => row && row.extId === extId);
  if (!saved) return fallback;
  return cleanInstallConfig(saved, extId, fallback);
}

function saveInstallConfig(extId, config, user) {
  ensureInstallData();
  const row = { extId, ...config, updatedAt: nowISO(), updatedBy: (user && user.id) || "" };
  db.installConfigs = [row, ...db.installConfigs.filter((item) => item && item.extId !== extId)];
  return row;
}

function publicInstallConfig(extId) {
  const config = installConfigFor(extId);
  return {
    extId,
    name: extensionName(extId) || "This tool",
    version: config.version,
    permissions: config.permissions,
    commands: config.commands,
    bundle: config.bundle,
    setup: config.setup,
    demo: config.demo
  };
}

function publicInstallDemo(extId) {
  const config = installConfigFor(extId);
  return {
    extId,
    name: extensionName(extId) || "This tool",
    title: config.demo.title,
    messages: config.demo.messages,
    note: "This demo uses sample data. It does not use your account or send messages."
  };
}

function installCompatibility(extId, input, context = "private") {
  const body = isPlainObject(input) ? input : {};
  const chatType = INSTALL_CONTEXTS.includes(context) ? context : "private";
  const contextLabel = { private: "Chats", group: "Groups", channel: "Channels" }[chatType] || "Chats";
  const pub = db.published.find((item) => item.id === extId) || null;
  const worksIn = pub && Array.isArray(pub.worksIn) && pub.worksIn.length ? pub.worksIn : ["Chats"];
  const name = extensionName(extId) || "This tool";
  const client = cleanText(body.client, 40);
  const version = cleanText(body.version, 20);
  const platform = cleanText(body.platform, 20);
  const warnings = [];
  let supported = true;
  if (!worksIn.includes(contextLabel)) {
    supported = false;
    warnings.push(`${name} says it works in ${worksIn.join(", ")}, not ${contextLabel}.`);
  }
  const state = compatState(extId);
  if (state.state === "broken") {
    supported = false;
    warnings.push(`${state.label}.`);
  } else if (state.state === "limited" || state.state === "outdated") {
    warnings.push(`${state.label}.`);
  } else if (state.state === "unchecked" && pub) {
    warnings.push("TeleForge has not checked this listing with a Telegram client yet.");
  }
  const detected = Boolean(client || version || platform);
  if (!detected) warnings.push("Telegram client not detected. This check uses the listing details only.");
  const label = !supported
    ? "Not compatible with this chat type"
    : warnings.length ? "Works with notes" : "Compatible with your Telegram client";
  return {
    supported,
    context: chatType,
    worksIn,
    label,
    warnings,
    detected: { found: detected, client, version, platform },
    telegramCheck: { state: state.state, label: state.label, checkedAt: state.checkedAt }
  };
}

function publicInstallUpdate(row) {
  const builder = db.users.find((item) => item.id === row.publishedBy) || null;
  const verified = Boolean(builder && builder.emailVerifiedAt && !builder.suspended);
  return {
    id: row.id,
    extId: row.extId,
    version: row.version,
    title: row.title,
    notes: row.notes || "",
    changes: Array.isArray(row.changes) ? row.changes : [],
    permissions: Array.isArray(row.permissions) ? row.permissions : [],
    commands: Array.isArray(row.commands) ? row.commands : [],
    bundle: Array.isArray(row.bundle) ? row.bundle : [],
    setup: isPlainObject(row.setup) ? row.setup : {},
    demo: isPlainObject(row.demo) ? row.demo : { title: "", messages: [] },
    publishedAt: row.publishedAt || "",
    verified,
    builder: {
      id: (builder && builder.id) || row.publishedBy || "",
      name: (builder && builder.name) || row.publishedByName || "Builder",
      verified
    }
  };
}

function compareInstallVersions(left, right) {
  const a = String(left || "0").split(".").map((part) => Number(part) || 0);
  const b = String(right || "0").split(".").map((part) => Number(part) || 0);
  for (let index = 0; index < 4; index += 1) {
    const diff = (a[index] || 0) - (b[index] || 0);
    if (diff) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function latestInstallUpdate(extId) {
  ensureInstallData();
  return db.installUpdates.filter((row) => row && row.extId === extId).sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)))[0] || null;
}

function pendingInstallUpdate(install) {
  ensureInstallData();
  return db.installUpdates
    .filter((row) => row && row.extId === install.extId && row.version !== install.version)
    .sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)))[0] || null;
}

function publicInstall(row) {
  const pending = pendingInstallUpdate(row);
  return {
    id: row.id,
    extId: row.extId,
    name: extensionName(row.extId) || row.extName || "This tool",
    context: row.context || "private",
    chatTitle: row.chatTitle || "",
    tgId: row.tgId || "",
    version: row.version || "1.0.0",
    status: row.status || "active",
    permissions: Array.isArray(row.permissions) ? row.permissions : [],
    commands: Array.isArray(row.commands) ? row.commands : [],
    bundle: Array.isArray(row.bundle) ? row.bundle : [],
    setup: isPlainObject(row.setup) ? row.setup : {},
    installedAt: row.installedAt || row.createdAt || "",
    updatedAt: row.updatedAt || row.installedAt || "",
    previous: row.previous && row.previous.version ? { version: row.previous.version, savedAt: row.previous.savedAt || "" } : null,
    pendingUpdate: pending ? publicInstallUpdate(pending) : null
  };
}

function installsFor(userId) {
  ensureInstallData();
  return db.installs
    .filter((row) => row && row.userId === userId && row.status === "active")
    .sort((a, b) => String(b.updatedAt || b.installedAt).localeCompare(String(a.updatedAt || a.installedAt)))
    .map(publicInstall);
}

function normalizeOptionalPermissions(config, input) {
  const allOptional = config.permissions.filter((item) => !item.required).map((item) => item.id);
  if (!Array.isArray(input)) return allOptional;
  const known = new Set(config.permissions.map((item) => item.id));
  for (const id of input) {
    if (typeof id !== "string" || !known.has(id)) throw fail(400, "Choose valid permissions.");
  }
  return Array.from(new Set(input.filter((id) => allOptional.includes(id))));
}

function createInstallRecord(user, extId, options = {}) {
  ensureInstallData();
  const context = INSTALL_CONTEXTS.includes(options.context) ? options.context : "private";
  const chatId = cleanText(options.chatId, 80);
  const existing = db.installs.find((row) => row && row.userId === user.id && row.extId === extId && row.context === context && (context === "private" || row.chatId === chatId));
  if (existing) return { install: existing, created: false };
  const config = installConfigFor(extId);
  const allowedOptional = normalizeOptionalPermissions(config, options.optionalPermissions);
  const permissions = config.permissions.map((permission) => ({
    ...permission,
    granted: Boolean(permission.required || allowedOptional.includes(permission.id))
  }));
  const groups = permissions.find((permission) => permission.id === "groups");
  if (context !== "private" && groups && !groups.granted) throw fail(400, "Allow the group permission to install this tool in a group or channel.");
  const now = nowISO();
  const row = {
    id: newId("ins"),
    userId: user.id,
    extId,
    extName: extensionName(extId) || "This tool",
    context,
    chatId,
    chatTitle: cleanText(options.chatTitle, 80),
    tgId: cleanText(options.tgId, 40),
    version: config.version,
    permissions,
    commands: config.commands,
    bundle: config.bundle,
    setup: { ...config.setup, appliedAt: now, source: options.source || "web" },
    status: "active",
    installedAt: now,
    updatedAt: now,
    previous: null
  };
  db.installs.unshift(row);
  if (row.tgId) connectExtension(user, row.tgId, extId, "install");
  saveDB();
  return { install: row, created: true };
}

function applyInstallUpdate(user, install, update) {
  if (!install || install.userId !== user.id) throw fail(404, "That installed tool was not found.");
  if (!update) throw fail(409, "This tool is up to date.");
  const previousPermissions = new Map((Array.isArray(install.permissions) ? install.permissions : []).map((item) => [item.id, item]));
  const permissions = (Array.isArray(update.permissions) ? update.permissions : []).map((permission) => ({
    ...permission,
    granted: Boolean(permission.required || (previousPermissions.get(permission.id) && previousPermissions.get(permission.id).granted))
  }));
  const now = nowISO();
  install.previous = {
    version: install.version,
    permissions: Array.isArray(install.permissions) ? install.permissions : [],
    commands: Array.isArray(install.commands) ? install.commands : [],
    bundle: Array.isArray(install.bundle) ? install.bundle : [],
    setup: isPlainObject(install.setup) ? install.setup : {},
    savedAt: now
  };
  install.version = update.version;
  install.permissions = permissions;
  install.commands = Array.isArray(update.commands) ? update.commands : [];
  install.bundle = Array.isArray(update.bundle) ? update.bundle : [];
  install.setup = { ...(isPlainObject(update.setup) ? update.setup : {}), appliedAt: now, source: "update" };
  install.updatedAt = now;
  saveDB();
  return publicInstall(install);
}

function rollbackInstall(user, install) {
  if (!install || install.userId !== user.id) throw fail(404, "That installed tool was not found.");
  if (!install.previous || !install.previous.version) throw fail(409, "No earlier version is saved for this tool.");
  const now = nowISO();
  const current = {
    version: install.version,
    permissions: Array.isArray(install.permissions) ? install.permissions : [],
    commands: Array.isArray(install.commands) ? install.commands : [],
    bundle: Array.isArray(install.bundle) ? install.bundle : [],
    setup: isPlainObject(install.setup) ? install.setup : {},
    savedAt: now
  };
  install.version = install.previous.version;
  install.permissions = Array.isArray(install.previous.permissions) ? install.previous.permissions : [];
  install.commands = Array.isArray(install.previous.commands) ? install.previous.commands : [];
  install.bundle = Array.isArray(install.previous.bundle) ? install.previous.bundle : [];
  install.setup = { ...(isPlainObject(install.previous.setup) ? install.previous.setup : {}), appliedAt: now, source: "rollback" };
  install.previous = current;
  install.updatedAt = now;
  saveDB();
  return publicInstall(install);
}

function publishInstallUpdate(user, extId, body) {
  ensureInstallData();
  const pub = db.published.find((item) => item.id === extId);
  if (!pub) throw fail(404, "That listing is not live.");
  if (pubOwnerId(pub) !== user.id) throw fail(403, "Only the builder of this listing can publish an update.");
  if (!user.emailVerifiedAt) throw fail(403, "Verify your email before you publish an update.");
  const version = cleanText(body.version, 20).replace(/^v/i, "");
  if (!/^\d+(\.\d+){1,3}$/.test(version)) throw fail(400, "Enter a version like 1.1.0.", { version: "Enter a version like 1.1.0." });
  const title = cleanText(body.title, 80);
  if (title.length < 2) throw fail(400, "Add a short update title.", { title: "Add a short update title." });
  const notes = cleanText(body.notes, 600);
  const rawChanges = Array.isArray(body.changes) ? body.changes : (typeof body.changes === "string" ? body.changes.split(/\r?\n/) : []);
  const changes = rawChanges.map((item) => cleanText(item, 160)).filter(Boolean).slice(0, 8);
  if (!changes.length) changes.push(title);
  const base = installConfigFor(extId);
  if (compareInstallVersions(version, base.version) <= 0) throw fail(400, `Choose a version newer than ${base.version}.`, { version: `Choose a version newer than ${base.version}.` });
  if (db.installUpdates.some((row) => row && row.extId === extId && row.version === version)) throw fail(409, "This version already has an update.");
  const config = cleanInstallConfig({ ...body, version }, extId, base);
  saveInstallConfig(extId, config, user);
  const row = {
    id: newId("upd"),
    extId,
    version,
    title,
    notes,
    changes,
    permissions: config.permissions,
    commands: config.commands,
    bundle: config.bundle,
    setup: config.setup,
    demo: config.demo,
    publishedAt: nowISO(),
    publishedBy: user.id,
    publishedByName: user.name || "Builder"
  };
  db.installUpdates = [row, ...db.installUpdates.filter((item) => item && item !== row)].slice(0, 500);
  db.installs.forEach((install) => {
    if (install && install.extId === extId && install.userId !== user.id) {
      notifyUser(install.userId, {
        kind: "update",
        title: `Update ready for ${pub.name}`,
        body: `Version ${version}: ${title}. Open the install center to approve it or keep the current version.`,
        href: "#library"
      });
    }
  });
  saveDB();
  return { update: publicInstallUpdate(row), config: publicInstallConfig(extId) };
}

function pruneInstallSessions() {
  ensureInstallData();
  const now = Date.now();
  const before = db.installSessions.length;
  db.installSessions = db.installSessions.filter((row) => row && Date.parse(row.expiresAt) > now);
  return db.installSessions.length !== before;
}

function createInstallSession(user, extId, options = {}) {
  ensureInstallData();
  pruneInstallSessions();
  const config = installConfigFor(extId);
  const context = INSTALL_CONTEXTS.includes(options.context) ? options.context : "private";
  const allowedOptional = normalizeOptionalPermissions(config, options.optionalPermissions);
  if (context !== "private" && config.permissions.some((item) => item.id === "groups") && !allowedOptional.includes("groups")) {
    allowedOptional.push("groups");
  }
  const code = crypto.randomBytes(6).toString("hex");
  const now = Date.now();
  db.installSessions = db.installSessions.filter((row) => !(row && row.userId === user.id && row.extId === extId && row.context === context));
  const row = {
    id: newId("ireq"),
    codeHash: sha256(`install:${code}`),
    userId: user.id,
    extId,
    context,
    allowedOptional,
    status: "link",
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + INSTALL_SESSION_TTL_MS).toISOString()
  };
  db.installSessions.unshift(row);
  const mine = db.installSessions.filter((item) => item && item.userId === user.id);
  if (mine.length > 8) db.installSessions = db.installSessions.filter((item) => item && !mine.slice(8).includes(item));
  if (!options.skipSave) saveDB();
  const bot = encodeURIComponent(TELEGRAM_BOT);
  const start = `inst_${extId}_${code}`;
  const links = {
    private: `https://t.me/${bot}?start=${start}`,
    group: `https://t.me/${bot}?startgroup=${start}`,
    channel: `https://t.me/${bot}?startchannel=${start}`
  };
  let qr = "";
  try { qr = qrSvg(links[context] || links.private, { label: `Install ${extensionName(extId) || "tool"} in Telegram` }); } catch (error) { qr = ""; }
  return {
    session: { id: row.id, extId, context, expiresAt: row.expiresAt },
    links,
    qrSvg: qr
  };
}

function installSessionByCode(extId, code) {
  if (!INSTALL_CODE_RE.test(String(code || ""))) return null;
  ensureInstallData();
  const hash = sha256(`install:${code}`);
  const now = Date.now();
  return db.installSessions.find((row) => row && row.extId === extId && row.codeHash === hash && Date.parse(row.expiresAt) > now) || null;
}

/* Only the safe parts of a scan result go to visitors. */
function scanSummary(scan) {
  if (!scan || typeof scan !== "object") return null;
  const status = ["passed", "warning", "blocked"].includes(scan.status) ? scan.status : "warning";
  return {
    status,
    riskScore: Math.max(0, Math.min(100, Number(scan.riskScore) || 0)),
    findings: Array.isArray(scan.findings) ? scan.findings.length : 0,
    scannedAt: scan.scannedAt || null
  };
}

function adminView() {
  const showcaseItems = db.showcaseRequests
    .filter((request) => request.status !== "approved")
    .map(showcaseQueueItem)
    .filter(Boolean);
  const editItems = (Array.isArray(db.listingEdits) ? db.listingEdits : [])
    .filter((edit) => edit && edit.status !== "approved")
    .map(editQueueItem)
    .filter(Boolean);
  const items = db.submissions
    .map((sub) => ({ ...publicSubmission(sub), builderName: sub.builderName || "", builderEmail: sub.builderEmail || "" }))
    .concat(showcaseItems, editItems)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const notices = (Array.isArray(db.reviewerNotices) ? db.reviewerNotices : [])
    .slice(0, MAX_REVIEWER_NOTICES)
    .map(publicReviewerNotice);
  const issueReports = (Array.isArray(db.issueReports) ? db.issueReports : []).slice(0, 50).map(publicIssueReport);
  return { counts: adminCounts(), submissions: items, notices, issueReports, issueReportCounts: issueReportCounts(), compat: compatOverview(true), engine: engineView() };
}

/* ---------- Admin panel: store overview, users, settings, and the action log ---------- */
const ADMIN_LOG_LIMIT = 200;
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const REVIEWER_INVITE_LIMIT = 30;

/* A pending reviewer invite as the panel sees it. Never includes the token or its hash. */
function publicReviewerInvite(row, now) {
  return {
    id: row.id,
    email: row.email || "",
    name: row.name || "",
    invitedBy: row.invitedBy || "",
    createdAt: row.createdAt || null,
    expiresAt: new Date(row.expiresAt || 0).toISOString()
  };
}

/* Every admin change that matters is written here so reviewers can see who did what. */
function logAdmin(admin, action, text, extra = {}) {
  if (!Array.isArray(db.adminLog)) db.adminLog = [];
  const row = {
    id: newId("log"),
    at: nowISO(),
    by: admin && admin.email ? admin.email : "system",
    action: cleanText(action, 40),
    text: cleanText(text, 300)
  };
  if (extra && extra.ref) row.ref = cleanText(extra.ref, 40);
  db.adminLog.unshift(row);
  db.adminLog = db.adminLog.slice(0, ADMIN_LOG_LIMIT);
}

function dirUsage(dir) {
  let files = 0;
  let bytes = 0;
  try {
    for (const name of fs.readdirSync(dir)) {
      try {
        const stats = fs.statSync(path.join(dir, name));
        if (stats.isFile()) {
          files += 1;
          bytes += stats.size;
        }
      } catch (error) {
        /* Skip a file that vanished while we counted. */
      }
    }
  } catch (error) {
    /* No folder yet. */
  }
  return { files, bytes };
}

/* Where an account came from: a reviewer invite, a reviewer-created account, or the person's own sign-up. */
function adminUserOrigin(user) {
  const kind = user.invitedBy ? "invited" : user.createdBy ? "created" : "signup";
  const email = kind === "invited" ? user.invitedBy : kind === "created" ? user.createdBy : "";
  const safeEmail = email && email !== user.email ? email : "";
  const by = safeEmail ? db.users.find((item) => item.email === safeEmail && item.id !== user.id) : null;
  return {
    kind: safeEmail ? kind : "signup",
    byId: by ? by.id : "",
    byName: by ? (by.name || by.email || "") : safeEmail,
    byEmail: safeEmail,
    byDeleted: Boolean(safeEmail && !by),
    byRole: by ? (by.role === "admin" ? "admin" : "user") : ""
  };
}

function adminUserRow(user, now) {
  const owned = db.submissions.filter((sub) => sub.userId === user.id);
  return {
    id: user.id,
    name: user.name || "",
    email: user.email || "",
    role: user.role === "admin" ? "admin" : "user",
    origin: adminUserOrigin(user),
    verified: isVerified(user),
    suspended: Boolean(user.suspended),
    suspendedAt: user.suspended ? user.suspendedAt || null : null,
    createdAt: user.createdAt || null,
    submissions: owned.length,
    live: owned.filter((sub) => sub.status === "approved").length,
    saved: db.saved.filter((row) => row.userId === user.id).length,
    sessions: db.sessions.filter((session) => session.userId === user.id && session.expiresAt > now).length,
    /* Same session records as the account's own device list; never includes a token hash or IP address. */
    devices: sessionsForUser(user.id, null).map(({ ip, ...rest }) => rest)
  };
}

function adminListingRow(pub) {
  const submission = db.submissions.find((sub) => sub.ref && sub.ref === pub.ref);
  const entry = (db.stats && typeof db.stats === "object" && db.stats[pub.id]) || {};
  const total = entry.total || {};
  const compat = compatState(pub.id);
  return {
    id: pub.id,
    ref: pub.ref || "",
    name: pub.name || "Untitled listing",
    category: pub.category || "",
    link: pub.link || "",
    builderName: submission ? submission.builderName || "" : "",
    builderEmail: submission ? submission.builderEmail || "" : "",
    pitch: pub.pitch || "",
    publishedAt: pub.publishedAt || "",
    views: Math.max(0, Number(total.views) || 0),
    adds: Math.max(0, Number(total.adds) || 0),
    connects: Math.max(0, Number(total.connects) || 0),
    saved: db.saved.filter((row) => row.extId === pub.id).length,
    mediaItems: Array.isArray(pub.media) ? pub.media : [],
    media: Array.isArray(pub.media) ? pub.media.length : 0,
    scan: scanSummary(submission && submission.scan),
    compat: { state: compat.state, label: compat.label }
  };
}

function adminPanelView() {
  const now = Date.now();
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
  const users = db.users.map((user) => adminUserRow(user, now)).sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  const counts = adminCounts();
  const live = db.published.map(adminListingRow).sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)));
  const showcasePending = db.showcaseRequests.filter((request) => request.status === "pending").length;
  const allReports = Array.isArray(db.issueReports) ? db.issueReports : [];
  const reportCounts = issueReportCounts(allReports);
  /* Open reports come first, then the handled ones, newest first in each group. */
  const openReports = allReports.filter((report) => reportStatus(report) === "open");
  const handledReports = allReports.filter((report) => reportStatus(report) !== "open");
  const reports = openReports.slice(0, 50).concat(handledReports.slice(0, Math.max(0, 50 - Math.min(50, openReports.length)))).map(publicIssueReport);
  const invites = (Array.isArray(db.reviewerInvites) ? db.reviewerInvites : [])
    .filter((row) => row && row.expiresAt > now && row.email)
    .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
    .map((row) => publicReviewerInvite(row, now));
  const engine = engineView();
  let dataBytes = 0;
  try {
    dataBytes = fs.statSync(DB_FILE).size;
  } catch (error) {
    dataBytes = 0;
  }
  const media = dirUsage(path.join(DATA_DIR, "media"));
  const compat = compatOverview(true);
  return {
    generatedAt: nowISO(),
    overview: {
      users: {
        total: users.length,
        reviewers: users.filter((user) => user.role === "admin").length,
        suspended: users.filter((user) => user.suspended).length,
        unverified: users.filter((user) => !user.verified).length,
        invites: invites.length,
        newThisWeek: users.filter((user) => user.createdAt && Date.parse(user.createdAt) >= weekAgo).length
      },
      listings: {
        live: live.length,
        pending: counts.pending,
        changes_requested: counts.changes_requested,
        approved: counts.approved,
        rejected: counts.rejected,
        showcasePending
      },
      saved: db.saved.length,
      community: {
        openReports: (Array.isArray(db.contentReports) ? db.contentReports : []).filter((row) => row && row.status === "open").length
      },
      linkedTelegram: db.telegramLinks.length,
      connected: db.telegramConnected.length,
      reports: reportCounts.open,
      reportsTotal: reportCounts.total,
      reportsHandled: reportCounts.done + reportCounts.dismissed,
      reportDone: reportCounts.done,
      reportDismissed: reportCounts.dismissed,
      actionLog: Array.isArray(db.adminLog) ? db.adminLog.length : 0,
      server: {
        startedAt: SERVER_STARTED_AT,
        uptimeSeconds: Math.max(0, Math.floor(process.uptime())),
        dataBytes,
        mediaFiles: media.files,
        mediaBytes: media.bytes,
        backups: backupInfo(),
        mediaBackups: mediaBackupInfo(),
        telegram: telegramStatus(),
        mail: mailConfigured(),
        ai: { keySet: engine.ai.keySet, configured: engine.ai.configured, active: engine.ai.active, model: engine.ai.model, provider: engine.ai.provider }
      },
      compat: {
        summary: compat.summary || {},
        staleDays: compat.staleDays,
        clients: compat.clients
      }
    },
    counts,
    reportCounts,
    engine,
    live,
    takenDown: (Array.isArray(db.takenDown) ? db.takenDown : [])
      .filter((item) => item && item.id && db.submissions.some((sub) => sub.ref === item.ref))
      .sort((a, b) => String(b.takenDownAt || "").localeCompare(String(a.takenDownAt || "")))
      .slice(0, 100)
      .map((item) => {
        const owner = db.submissions.find((sub) => sub.ref === item.ref) || {};
        return {
          id: item.id,
          ref: item.ref || "",
          name: item.name || "Untitled listing",
          category: item.category || "",
          builderName: owner.builderName || "",
          builderEmail: owner.builderEmail || "",
          publishedAt: item.publishedAt || "",
          media: Array.isArray(item.media) ? item.media.length : 0,
          takenDownAt: item.takenDownAt || "",
          takenDownBy: item.takenDownBy || "",
          takenDownNote: item.takenDownNote || ""
        };
      }),
    users,
    invites,
    reports,
    approvals: pendingAdminApprovals(),
    cspReports: (Array.isArray(db.cspReports) ? db.cspReports : []).slice(0, 20),
    feedback: feedbackPanelRows(),
    monitoring: monitoringAdminView(),
    log: (Array.isArray(db.adminLog) ? db.adminLog : []).slice(0, 60)
  };
}

/* ---------- Auto-review engine ---------- */
function ensureEngineSettings() {
  const saved = db.engine && typeof db.engine === "object" && !Array.isArray(db.engine) ? db.engine : {};
  return normalizeEngineSettings(saved, ENGINE_DEFAULTS);
}

/* What reviewers see about the optional AI second pass. Never includes the key. */
function aiView(settings) {
  const env = aiEnvConfig();
  return {
    configured: env.configured,
    keySet: env.keySet,
    enabled: Boolean(settings.aiEnabled),
    active: Boolean(env.configured && settings.aiEnabled),
    model: env.model || "",
    provider: env.provider || "",
    minConfidence: settings.aiMinConfidence,
    approveFloor: settings.aiApproveFloor,
    rejectFloor: settings.aiRejectFloor
  };
}

function engineView() {
  const settings = ensureEngineSettings();
  const reports = db.submissions.map((sub) => sub.engine).filter((report) => report && report.auto);
  return {
    ...settings,
    version: ENGINE_VERSION,
    autoApproved: reports.filter((report) => report.decision === "approve").length,
    autoRejected: reports.filter((report) => report.decision === "reject").length,
    aiDecided: reports.filter((report) => report.ai && report.ai.status === "ok" && (report.ai.outcome === "approve" || report.ai.outcome === "reject")).length,
    waiting: db.submissions.filter((sub) => sub.status === "pending").length,
    ai: aiView(settings),
    blockableChecks: BLOCKABLE_CHECKS,
    batch: publicAutoReviewBatch()
  };
}

/* ---------- AI review log: a separate list for reviewers ---------- */
const AI_REVIEW_LIST_LIMIT = 100;

function aiReviewItem(sub) {
  const report = publicEngineReport(sub.engine);
  const ai = report && report.ai;
  if (!ai) return null;
  const outcome = ai.status !== "ok" ? "error" : (ai.outcome === "approve" || ai.outcome === "reject" ? ai.outcome : "human");
  /* True when a person changed the listing after the AI check decided it. */
  const overridden = ai.status === "ok" && ((ai.outcome === "approve" && sub.status !== "approved") || (ai.outcome === "reject" && sub.status !== "rejected"));
  return {
    ref: sub.ref,
    name: sub.name,
    category: sub.category,
    pitch: sub.pitch,
    link: sub.link,
    privacy: sub.privacy,
    builderName: sub.builderName || "",
    builderEmail: sub.builderEmail || "",
    status: sub.status,
    reviewNote: sub.reviewNote || "",
    reviewedAt: sub.reviewedAt || null,
    reviewedBy: sub.reviewedBy || "",
    publishedId: sub.status === "approved" ? `c-${sub.ref.toLowerCase()}` : null,
    createdAt: sub.createdAt,
    outcome,
    decidedByAi: outcome === "approve" || outcome === "reject",
    overridden,
    engine: {
      score: report.score,
      security: report.security,
      performance: report.performance,
      efficiency: report.efficiency,
      ruleDecision: report.ruleDecision,
      decision: report.decision,
      summary: report.summary,
      at: report.at || null
    },
    ai
  };
}

function aiReviewsView() {
  const all = db.submissions.map(aiReviewItem).filter(Boolean);
  const counts = { total: all.length, approve: 0, reject: 0, human: 0, error: 0, overridden: 0 };
  all.forEach((item) => {
    counts[item.outcome] += 1;
    if (item.overridden) counts.overridden += 1;
  });
  const items = all
    .sort((a, b) => String((b.ai && b.ai.at) || b.updatedAt || b.createdAt || "").localeCompare(String((a.ai && a.ai.at) || a.updatedAt || a.createdAt || "")))
    .slice(0, AI_REVIEW_LIST_LIMIT);
  return { counts, items, limit: AI_REVIEW_LIST_LIMIT, engine: engineView() };
}

/* Only the parts of an engine report that builders and reviewers need. */
function publicEngineReport(report) {
  if (!report || typeof report !== "object") return null;
  return {
    version: report.version || ENGINE_VERSION,
    at: report.at || null,
    decision: ["approve", "reject", "human"].includes(report.decision) ? report.decision : "human",
    ruleDecision: ["approve", "reject", "human"].includes(report.ruleDecision) ? report.ruleDecision : "human",
    auto: Boolean(report.auto),
    score: Number(report.score) || 0,
    security: Number(report.security) || 0,
    performance: Number(report.performance) || 0,
    efficiency: Number(report.efficiency) || 0,
    thresholds: report.thresholds || null,
    summary: report.summary || "",
    ai: report.ai && typeof report.ai === "object" ? {
      status: ["ok", "error"].includes(report.ai.status) ? report.ai.status : "error",
      model: report.ai.model || "",
      provider: report.ai.provider || "",
      decision: ["approve", "reject", "human"].includes(report.ai.decision) ? report.ai.decision : "human",
      outcome: ["approve", "reject", "human"].includes(report.ai.outcome) ? report.ai.outcome : "human",
      gated: Boolean(report.ai.gated),
      confidence: Math.max(0, Math.min(100, Number(report.ai.confidence) || 0)),
      security: Math.max(0, Math.min(100, Number(report.ai.security) || 0)),
      performance: Math.max(0, Math.min(100, Number(report.ai.performance) || 0)),
      efficiency: Math.max(0, Math.min(100, Number(report.ai.efficiency) || 0)),
      summary: report.ai.summary || "",
      reasons: Array.isArray(report.ai.reasons) ? report.ai.reasons.map(String).slice(0, 4) : [],
      detail: report.ai.detail || "",
      durationMs: Math.max(0, Number(report.ai.durationMs) || 0)
    } : null,
    checks: Array.isArray(report.checks) ? report.checks.map((item) => ({
      id: item.id || "",
      group: item.group || "",
      label: item.label || "",
      status: ["pass", "warn", "fail"].includes(item.status) ? item.status : "warn",
      detail: item.detail || "",
      blocking: Boolean(item.blocking)
    })) : [],
    durationMs: Math.max(0, Number(report.durationMs) || 0)
  };
}

/* One place that publishes, takes down, and tells the builder about a review
   decision. Human reviewers and the auto-review engine both use it. */
function applyReviewDecision(submission, { status, note = "", reviewer = "", auto = false, restored = false, req = null } = {}) {
  const nextStatus = status;
  submission.status = nextStatus;
  submission.reviewNote = note;
  submission.reviewedAt = nowISO();
  submission.reviewedBy = reviewer;
  const publishedId = `c-${submission.ref.toLowerCase()}`;
  if (nextStatus === "approved") {
    const existing = db.published.find((pub) => pub.id === publishedId);
    const record = {
      id: publishedId,
      ref: submission.ref,
      name: submission.name,
      category: submission.category,
      pitch: submission.pitch,
      link: submission.link,
      privacy: submission.privacy,
      worksIn: submission.worksIn,
      media: Array.isArray(submission.media) ? submission.media : [],
      ownerId: submission.userId || (existing && existing.ownerId) || "",
      releases: existing && Array.isArray(existing.releases) ? existing.releases : [],
      publishedAt: existing ? existing.publishedAt : nowISO()
    };
    if (existing) Object.assign(existing, record);
    else db.published.unshift(record);
    pushActivity({
      extensionId: publishedId,
      extensionName: submission.name,
      category: submission.category,
      worksIn: (submission.worksIn && submission.worksIn[0]) || "Chats",
      version: "1.0.0",
      action: "publish"
    }, { persist: false });
    if (!existing) {
      const builder = pubOwnerId(record);
      if (builder) {
        followerIdsFor(builder).forEach((userId) => {
          if (userId === builder) return;
          notifyUser(userId, {
            kind: "builder",
            title: `${submission.name} is live`,
            body: `A builder you follow published ${submission.name}.`,
            href: `#/extension/${publishedId}`
          });
        });
        if (req) void emailFollowersNewListing(req, builder, { id: publishedId, name: submission.name });
      }
    }
    notifyUser(submission.userId, {
      kind: "review",
      title: restored ? "Your listing is back in the store" : (auto ? "Your listing passed auto-review" : "Your listing is live"),
      body: restored
        ? `${submission.name} was restored by a reviewer and is live again.`
        : (auto
          ? `${submission.name} passed the auto-review check and is now in the store.`
          : `${submission.name} was approved and is now in the store.`),
      href: `#/extension/${publishedId}`
    });
  } else {
    const removed = db.published.find((pub) => pub.id === publishedId);
    if (removed && nextStatus === "rejected") {
      /* Keep a copy of a listing taken down from the store, so a reviewer can restore it later. */
      if (!Array.isArray(db.takenDown)) db.takenDown = [];
      db.takenDown = db.takenDown.filter((item) => item.id !== publishedId);
      db.takenDown.unshift({ ...removed, takenDownAt: nowISO(), takenDownBy: reviewer || "", takenDownNote: note || "" });
      if (db.takenDown.length > 100) db.takenDown.length = 100;
    }
    db.published = db.published.filter((pub) => pub.id !== publishedId);
    dropCompatFor(publishedId);
    /* The listing is not live any more, so pending showcase updates for it are moot. */
    db.showcaseRequests = db.showcaseRequests.filter((item) => item.submissionRef !== submission.ref);
    notifyUser(submission.userId, {
      kind: "review",
      title: nextStatus === "changes_requested" ? "Changes requested for your submission" : (auto ? "Submission not accepted by auto-review" : "Submission not accepted"),
      body: auto ? `Auto-review note: ${note}` : `Reviewer note: ${note}`,
      href: "#library"
    });
  }
  return publishedId;
}

/* Emails the builder about an approved or rejected listing. A mail failure must not undo a decision. */
async function emailReviewDecision(req, submission, { approved, note }) {
  if (!mailConfigured()) return;
  const owner = db.users.find((item) => item.id === submission.userId);
  if (owner && !notifyPrefAllows(owner.id, "decisions")) return;
  const to = (owner && owner.email) || submission.builderEmail || "";
  if (!to) return;
  const base = siteBaseURL(req) || `http://localhost:${PORT}`;
  const publishedId = `c-${submission.ref.toLowerCase()}`;
  const mail = reviewEmail(submission, {
    approved,
    note,
    link: `${base}/#/extension/${publishedId}`,
    base,
    name: (owner && owner.name) || submission.builderName || ""
  });
  queueMail({ ...mailMessageFor({ email: to }, mail.subject, mail.text, mail.html) }, "Review decision email");
}

/* How far the optional AI second pass can go. It only runs on rule "human"
   cases and can never override a rule approve or reject. */
const AI_APPROVE_FLOORS = { security: 60, performance: 40, efficiency: 40 };

function settleAiOutcome(report, ai) {
  let outcome = "human";
  if (ai.status !== "ok") {
    ai.outcome = "human";
    return;
  }
  if (ai.decision === "approve" && !ai.gated) {
    const below = Object.keys(AI_APPROVE_FLOORS).find((group) => (Number(report[group]) || 0) < AI_APPROVE_FLOORS[group]);
    if (below) {
      ai.gated = true;
      ai.gateReason = `rule ${below} score ${Number(report[below]) || 0} is below ${AI_APPROVE_FLOORS[below]}`;
    } else {
      outcome = "approve";
    }
  } else if (ai.decision === "reject" && !ai.gated) {
    outcome = "reject";
  }
  ai.outcome = outcome;
  if (outcome === "approve" || outcome === "reject") report.decision = outcome;
}

function aiSummary(report, ai) {
  const ruleSummary = String(report.summary || "").replace(/^Needs a human look: /, "");
  if (ai.status !== "ok") {
    return `Needs a human look: ${ruleSummary} The AI check did not answer (${ai.detail}).`;
  }
  const who = `${ai.model || "the AI model"}, confidence ${ai.confidence}/100`;
  if (ai.outcome === "approve") {
    return `Auto-approved after an AI check: score ${report.score}/100. The rules asked for a person (${ruleSummary}); the AI check (${who}) said the listing is safe to publish: ${ai.summary}`;
  }
  if (ai.outcome === "reject") {
    return `Auto-rejected after an AI check: score ${report.score}/100. The AI check (${who}): ${ai.summary}`;
  }
  const why = ai.gated && ai.gateReason ? `the AI check did not settle it (${ai.gateReason})` : "the AI check left it for a person";
  return `Needs a human look: ${why}. AI check (${who}): ${ai.summary} Rules: ${ruleSummary}`;
}

/* Runs the engine on one submission and applies its decision right away.
   Returns the saved report, or null when the engine is turned off. */
async function runAutoReview(submission, { req = null, reviewer = "Auto-review engine" } = {}) {
  const settings = ensureEngineSettings();
  if (!settings.enabled) {
    submission.engine = null;
    return null;
  }
  const others = [];
  db.published.forEach((pub) => {
    if (pub.ref && pub.ref !== submission.ref) others.push({ name: pub.name || "", link: pub.link || "", live: true });
  });
  db.submissions.forEach((sub) => {
    if (sub === submission || sub.ref === submission.ref || sub.status === "rejected") return;
    others.push({ name: sub.name || "", link: sub.link || "", live: sub.status === "approved" });
  });
  const started = Date.now();
  const report = evaluateSubmission(submission, { others, settings });
  report.durationMs = Math.max(0, Date.now() - started);
  report.ruleDecision = report.decision;
  report.ai = null;
  /* Optional AI second pass: only for hard cases the rules send to a person.
     Without a key (or with the AI check off) this block does nothing. */
  if (report.decision === "human" && settings.aiEnabled) {
    const ai = await checkWithAI(submission, report, {
      minConfidence: settings.aiMinConfidence,
      approveFloor: settings.aiApproveFloor,
      rejectFloor: settings.aiRejectFloor
    });
    if (ai) {
      report.ai = ai;
      settleAiOutcome(report, ai);
      report.summary = aiSummary(report, ai);
    }
  }
  /* A person may have reviewed or deleted this submission while the AI check was running. */
  if (!db.submissions.includes(submission) || submission.status !== "pending") return null;
  report.auto = report.decision !== "human";
  submission.engine = report;
  if (report.decision === "approve" || report.decision === "reject") {
    const approved = report.decision === "approve";
    applyReviewDecision(submission, {
      status: approved ? "approved" : "rejected",
      note: report.summary,
      reviewer,
      auto: true,
      req
    });
    if (req) await emailReviewDecision(req, submission, { approved, note: report.summary });
  }
  return report;
}

/* A reviewer can send every waiting submission through the auto-review engine
   in one action. The run works through the listings one at a time in the
   background, so a slow AI second pass cannot time out the request. The
   review queue polls GET /api/admin/auto-review-batch for progress. Only the
   current (or last) run is kept in memory. */
let autoReviewBatch = null;

function publicAutoReviewBatch() {
  if (!autoReviewBatch) return null;
  const b = autoReviewBatch;
  return {
    id: b.id,
    running: Boolean(b.running),
    total: b.total,
    done: b.done,
    approved: b.approved,
    rejected: b.rejected,
    human: b.human,
    skipped: b.skipped,
    startedAt: b.startedAt,
    finishedAt: b.finishedAt || null
  };
}

function startAutoReviewBatch(admin, req) {
  const waiting = db.submissions
    .filter((sub) => sub.status === "pending")
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const batch = {
    id: newId("arb"),
    running: true,
    total: waiting.length,
    done: 0,
    approved: 0,
    rejected: 0,
    human: 0,
    skipped: 0,
    startedAt: nowISO(),
    finishedAt: null
  };
  autoReviewBatch = batch;
  const reviewer = `Auto-review engine (run by ${admin.email})`;
  (async () => {
    for (const submission of waiting) {
      try {
        if (submission.status !== "pending") {
          batch.skipped += 1;
        } else {
          const report = await runAutoReview(submission, { reviewer, req });
          if (!report && (!db.submissions.includes(submission) || submission.status !== "pending")) batch.skipped += 1;
          else if (report && report.decision === "approve") batch.approved += 1;
          else if (report && report.decision === "reject") batch.rejected += 1;
          else batch.human += 1;
        }
      } catch (error) {
        console.warn("Batch auto-review failed for", submission.ref, error.message);
        batch.human += 1;
      }
      batch.done += 1;
      saveDB();
    }
    batch.running = false;
    batch.finishedAt = nowISO();
    logAdmin(admin, "auto-review", `Ran the auto-review engine on all waiting submissions: ${batch.done} checked, ${batch.approved} approved, ${batch.rejected} rejected, ${batch.human} left for a person${batch.skipped ? `, ${batch.skipped} skipped` : ""}`, { checked: String(batch.done), approved: String(batch.approved), rejected: String(batch.rejected), leftForPerson: String(batch.human) });
    saveDB();
  })().catch((error) => {
    console.warn("Batch auto-review stopped:", error.message);
    batch.running = false;
    batch.finishedAt = nowISO();
    saveDB();
  });
  return batch;
}

function publicPublished(pub) {
  const submission = db.submissions.find((sub) => sub.ref && sub.ref === pub.ref);
  const entry = (db.stats && typeof db.stats === "object" && db.stats[pub.id]) || {};
  const total = entry.total || {};
  return {
    id: pub.id,
    ref: pub.ref,
    name: pub.name,
    category: pub.category,
    pitch: pub.pitch,
    link: pub.link,
    privacy: pub.privacy,
    worksIn: pub.worksIn,
    adds: Math.max(0, Number(total.adds) || 0),
    media: Array.isArray(pub.media) ? pub.media : [],
    scan: scanSummary(submission && submission.scan),
    compat: compatState(pub.id),
    owner: pubOwnerInfo(pub),
    releases: publicReleases(pub),
    review: reviewSummaryFor(pub.id),
    verified: Boolean(pub.botVerified && pub.botVerified.verifiedAt),
    botVerified: pub.botVerified && pub.botVerified.verifiedAt ? {
      username: pub.botVerified.username || "",
      name: pub.botVerified.name || "",
      verifiedAt: pub.botVerified.verifiedAt || ""
    } : null,
    publishedAt: pub.publishedAt
  };
}

/* ---------- Validation ---------- */
function validateSubmission(input, options = {}) {
  const errors = {};
  const name = cleanText(input.name, 80);
  const category = cleanText(input.category, 40);
  const pitch = cleanText(input.pitch, 200);
  const link = cleanText(input.link, 400);
  const email = cleanText(input.email, 160);
  const privacy = cleanText(input.privacy, 400);
  const notes = cleanText(input.notes, 400);
  const worksIn = Array.isArray(input.worksIn) ? input.worksIn.map((item) => cleanText(item, 20)).filter((item) => WORKS_IN.includes(item)) : [];

  if (name.length < 2) errors.name = "Enter the name of your extension.";
  else if (name.length > 40) errors.name = "Keep the name to 40 characters or fewer.";
  if (!CATEGORY_IDS.includes(category)) errors.category = "Choose a category.";
  if (pitch.length < 8) errors.pitch = "Write a short pitch of at least 8 characters.";
  else if (pitch.length > 90) errors.pitch = "Keep the pitch to 90 characters or fewer.";
  if (!isWebLink(link)) errors.link = "Enter a full link that starts with https://.";
  if (!isEmail(email)) errors.email = "Enter a valid support email.";
  if (!isWebLink(privacy)) errors.privacy = "Enter a full link to your privacy policy.";
  if (notes.length > 300) errors.notes = "Keep notes to 300 characters or fewer.";
  const media = cleanSubmissionMedia(input, errors, options);
  if (input.checklist !== undefined && !Array.isArray(input.checklist)) {
    errors.checklist = "The test checklist is not valid.";
  }
  const checklist = cleanChecklist(input.checklist);
  if (input.methods !== undefined && !Array.isArray(input.methods)) {
    errors.methods = "The test methods list is not valid.";
  }
  const methods = cleanMethods(input.methods);
  if (input.clients !== undefined && !Array.isArray(input.clients)) {
    errors.clients = "The tested Telegram clients list is not valid.";
  }
  const clients = cleanClients(input.clients);

  return {
    errors,
    clean: { name, category, pitch, link, email, privacy, worksIn: Array.from(new Set(worksIn)), notes, media, checklist, methods, clients }
  };
}

/* File names on a media list, for example ["<uuid>.png"]. */
function mediaFilenames(list) {
  return (Array.isArray(list) ? list : [])
    .map((item) => String((item && typeof item === "object" ? item.url : item) || "").trim().replace(/^\/api\/media\//, ""))
    .filter(Boolean);
}

/* Only files uploaded through /api/media/upload and still on disk can go on a listing.
   A builder can use only their own uploads or files already on the item. A reviewer can use any file on disk. */
function cleanSubmissionMedia(input, errors, options = {}) {
  const ownerId = typeof options.userId === "string" ? options.userId : "";
  const allowExisting = new Set(Array.isArray(options.existing) ? options.existing : []);
  const anyFile = options.isAdmin === true;
  const raw = Array.isArray(input.media) ? input.media : [];
  if (raw.length > MAX_SUBMISSION_MEDIA) {
    errors.media = `Add up to ${MAX_SUBMISSION_MEDIA} photos or videos.`;
    return [];
  }
  const list = [];
  const seen = new Set();
  for (const item of raw) {
    const url = typeof item === "string" ? item : (item && typeof item === "object" && typeof item.url === "string" ? item.url : "");
    const filename = mediaFilenameFromURL(url);
    if (!filename || !SAFE_MEDIA_FILE_RE.test(filename) || seen.has(filename)) {
      errors.media = "Upload photos and videos with the showcase picker before you send the listing.";
      return [];
    }
    const mimeType = EXT_TO_MIME[filename.split(".").pop()] || "";
    let stats = null;
    try {
      stats = fs.statSync(path.resolve(MEDIA_DIR, filename));
    } catch (error) {
      stats = null;
    }
    if (!stats || !stats.isFile()) {
      errors.media = "One of the showcase files is missing. Upload it again.";
      return [];
    }
    if (!anyFile && !allowExisting.has(filename)) {
      const record = (Array.isArray(db.media) ? db.media : []).find((item) => item && item.filename === filename);
      const recordOwner = record && typeof record.userId === "string" ? record.userId : "";
      if (!ownerId || recordOwner !== ownerId) {
        errors.media = "Choose your own uploaded photos or videos.";
        return [];
      }
    }
    seen.add(filename);
    list.push({
      url: mediaPublicURL(filename),
      type: mimeType.startsWith("video/") ? "video" : "image",
      mimeType,
      size: stats.size
    });
  }
  return list;
}

function makeRef() {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const stamp = Date.now().toString(36).toUpperCase().slice(-5);
    const extra = Math.floor(Math.random() * 36).toString(36).toUpperCase();
    const ref = `TS-${stamp}${extra}`;
    if (!db.submissions.some((sub) => sub.ref === ref) && !db.showcaseRequests.some((item) => item.ref === ref)) return ref;
  }
  return `TS-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

function fail(status, message, fields) {
  const error = new Error(message);
  error.status = status;
  if (fields) error.fields = fields;
  return error;
}

/* ---------- Telegram bot ---------- */
const TICKET_TTL = 30 * 60 * 1000;
const TICKET_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const TELEGRAM_INIT_MAX_AGE = 24 * 60 * 60; // seconds
const START_PARAM_RE = /^ext_([a-z0-9][a-z0-9-]{0,39})(?:_([A-Za-z0-9]{12}))?$/;
const PAIR_PARAM_RE = /^pair_([A-Za-z0-9]{12})$/;
const MULTI_PARAM_RE = /^multi_([A-Za-z0-9]{12})$/;

function webhookSecret() {
  if (TELEGRAM_WEBHOOK_SECRET) return TELEGRAM_WEBHOOK_SECRET;
  if (!TELEGRAM_BOT_TOKEN) return "";
  return sha256(`telestore-webhook:${TELEGRAM_BOT_TOKEN}`);
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/* The built-in catalog comes from files/app.js, so the bot, the page, and search agree. */
const BUILTIN_CATEGORY_LABELS = {
  ai: "AI",
  productivity: "Productivity",
  finance: "Finance",
  design: "Design",
  music: "Music",
  lifestyle: "Lifestyle",
  developer: "Developer"
};
const BUILTIN_CATALOG = (() => {
  try {
    const source = fs.readFileSync(path.join(FILES_DIR, "app.js"), "utf8");
    const start = source.indexOf("const EXTENSIONS = [");
    const end = source.indexOf("const CATEGORIES", start + 1);
    if (start === -1) return [];
    const block = source.slice(start, end === -1 ? source.length : end);
    const open = block.indexOf("[");
    const close = block.lastIndexOf("];");
    if (open === -1 || close === -1) return [];
    const list = vm.runInNewContext(`(${block.slice(open, close + 1)})`, Object.create(null), { timeout: 1000 });
    if (!Array.isArray(list)) return [];
    return list.filter((item) => item && item.id).map((item) => ({
      ...item,
      worksIn: Array.isArray(item.worksIn) ? item.worksIn : ["Chats"],
      verified: true,
      builtin: true,
      community: false,
      categoryLabel: BUILTIN_CATEGORY_LABELS[item.category] || item.category,
      pitch: item.desc || "",
      installs: Math.max(0, Number(item.installs) || 0)
    }));
  } catch (error) {
    console.warn("Could not read built-in listings from files/app.js:", error.message);
    return [];
  }
})();
const BUILTIN_NAMES = new Map(BUILTIN_CATALOG.map((ext) => [ext.id, ext.name]));

function catalogListingForPublished(pub) {
  const row = publicPublished(pub);
  const added = Math.floor((Date.parse(row.publishedAt) || 0) / 60000);
  const rating = row.review && Number(row.review.count) ? Number(row.review.average) || 0 : 0;
  const categoryLabel = BUILTIN_CATEGORY_LABELS[row.category] || row.category;
  return {
    ...row,
    community: true,
    builtin: false,
    categoryLabel,
    added,
    rating,
    installs: Math.max(0, Number(row.adds) || 0),
    desc: row.pitch,
    keywords: [row.name, row.pitch, categoryLabel, Array.isArray(row.worksIn) ? row.worksIn.join(" ") : ""].join(" ").toLowerCase()
  };
}

function catalogRows() {
  return [...BUILTIN_CATALOG, ...db.published.map(catalogListingForPublished)];
}

function catalogVersion() {
  const signature = BUILTIN_CATALOG.map((ext) => `${ext.id}:${ext.name}:${ext.category}:${(ext.worksIn || []).join(",")}`).join("|") +
    "|" + db.published.map((pub) => `${pub.id}:${pub.publishedAt || ""}:${pub.name || ""}:${pub.pitch || ""}:${pub.category || ""}`).join("|");
  return crypto.createHash("sha1").update(signature).digest("hex").slice(0, 12);
}

function extensionName(extId) {
  if (BUILTIN_NAMES.has(extId)) return BUILTIN_NAMES.get(extId);
  const pub = db.published.find((item) => item.id === extId);
  return pub ? pub.name : "";
}

function pruneTickets() {
  const now = Date.now();
  const before = db.telegramTickets.length;
  db.telegramTickets = db.telegramTickets.filter((item) => item.expiresAt > now);
  return db.telegramTickets.length !== before;
}

function newTicket() {
  let out = "";
  for (let index = 0; index < 12; index += 1) out += TICKET_ALPHABET[crypto.randomInt(TICKET_ALPHABET.length)];
  return out;
}

function issueTicket(userId) {
  pruneTickets();
  const mine = db.telegramTickets.filter((item) => item.userId === userId).sort((a, b) => a.expiresAt - b.expiresAt);
  for (const old of mine.slice(0, Math.max(0, mine.length - 4))) {
    db.telegramTickets = db.telegramTickets.filter((item) => item !== old);
  }
  const now = Date.now();
  const ticket = { ticket: newTicket(), userId, createdAt: now, expiresAt: now + TICKET_TTL };
  db.telegramTickets.push(ticket);
  saveDB();
  return ticket;
}

function redeemTicket(value) {
  if (!/^[A-Za-z0-9]{12}$/.test(String(value || ""))) return null;
  const now = Date.now();
  const row = db.telegramTickets.find((item) => item.ticket === value && item.expiresAt > now);
  if (!row) return null;
  db.telegramTickets = db.telegramTickets.filter((item) => item !== row);
  const user = db.users.find((item) => item.id === row.userId) || null;
  saveDB();
  return user;
}

/* A multi-connect ticket holds several listing ids and connects them all in one Telegram start. */
function redeemMultiTicket(value) {
  if (!/^[A-Za-z0-9]{12}$/.test(String(value || ""))) return null;
  const now = Date.now();
  const row = db.telegramTickets.find((item) => item.ticket === value && item.expiresAt > now && Array.isArray(item.extIds));
  if (!row) return null;
  db.telegramTickets = db.telegramTickets.filter((item) => item !== row);
  const user = db.users.find((item) => item.id === row.userId) || null;
  saveDB();
  return user ? { user, extIds: row.extIds.filter((id) => typeof id === "string" && EXT_ID_RE.test(id)) } : null;
}

function telegramLinkFor(tgId) {
  return db.telegramLinks.find((item) => item.tgId === tgId) || null;
}

function telegramLinkForUser(userId) {
  return db.telegramLinks.find((item) => item.userId === userId) || null;
}

function linkTelegram(tg, user) {
  /* One Telegram account and one TeleForge account per link. A new link replaces the old one. */
  db.telegramLinks = db.telegramLinks.filter((item) => item.tgId !== tg.id && item.userId !== user.id);
  const link = { userId: user.id, tgId: tg.id, username: tg.username || "", name: tg.name || "", linkedAt: nowISO() };
  db.telegramLinks.push(link);
  notifyUser(user.id, {
    kind: "telegram",
    title: "Telegram account linked",
    body: `Your Telegram account${link.username ? ` @${link.username}` : ""} is now linked to TeleForge.`,
    href: "#account"
  });
  saveDB();
  return link;
}

function connectExtension(user, tgId, extId, source) {
  let changed = false;
  const existing = db.telegramConnected.find((item) => item.userId === user.id && item.extId === extId);
  if (existing) {
    if (existing.tgId !== tgId) {
      existing.tgId = tgId;
      changed = true;
    }
  } else {
    db.telegramConnected.push({ userId: user.id, tgId, extId, connectedAt: nowISO(), source });
    changed = true;
    recordExtensionStat(extId, "connect");
    const name = extensionName(extId);
    notifyUser(user.id, {
      kind: "telegram",
      title: "Extension connected in Telegram",
      body: `${name || "This extension"} is now connected in Telegram and in My extensions.`,
      href: "#library"
    });
  }
  if (!db.saved.some((row) => row.userId === user.id && row.extId === extId)) {
    if (db.saved.filter((row) => row.userId === user.id).length < 200) {
      db.saved.push({ userId: user.id, extId, addedAt: Date.now() });
      changed = true;
    }
  }
  if (changed) saveDB();
  return changed;
}

function connectedFor(userId) {
  return db.telegramConnected
    .filter((item) => item.userId === userId)
    .sort((a, b) => String(b.connectedAt).localeCompare(String(a.connectedAt)))
    .map((item) => ({ id: item.extId, connectedAt: item.connectedAt, source: item.source }));
}

function parseStartParam(raw) {
  const value = cleanText(raw, 80);
  if (!value) return null;
  const installMatch = /^inst_([a-z0-9][a-z0-9-]{0,39})_([a-f0-9]{12})$/.exec(value);
  if (installMatch) return { extId: installMatch[1], ticket: "", installCode: installMatch[2] };
  const multiMatch = MULTI_PARAM_RE.exec(value);
  if (multiMatch) return { extId: "", ticket: multiMatch[1], multi: true };
  const pairMatch = PAIR_PARAM_RE.exec(value);
  if (pairMatch) return { extId: "", ticket: pairMatch[1], pair: true };
  const match = START_PARAM_RE.exec(value);
  if (match) return { extId: match[1], ticket: match[2] || "" };
  /* Older Mini App links carry only the id. */
  if (EXT_ID_RE.test(value)) return { extId: value, ticket: "" };
  return null;
}

function telegramStatus() {
  const base = { bot: TELEGRAM_BOT, mode: TELEGRAM_HANDOFF, app: TELEGRAM_APP };
  if (!TELEGRAM_BOT_TOKEN) return { ...base, handler: "off" };
  if (TELEGRAM_POLLING) return { ...base, handler: "polling" };
  if (TELEGRAM_WEBHOOK_URL) return { ...base, handler: "webhook" };
  return { ...base, handler: "no-url" };
}

/* One Telegram Bot API call with safe retries. */
async function telegramRequest(token, method, payload, timeoutMs) {
  return withRetry(async () => {
    const response = await fetch(`${TELEGRAM_API_BASE}/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload || {}),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.ok !== true) {
      const error = new Error((data && data.description) || `Telegram answered with ${response.status}.`);
      error.status = response.status;
      throw error;
    }
    return data.result;
  }, { attempts: TELEGRAM_RETRY_ATTEMPTS, baseDelayMs: TELEGRAM_RETRY_BASE_MS, shouldRetry: isRetryableError });
}

/* A small, cached probe for the public status page. It never returns the bot token. */
async function telegramProbeCall(method, payload = {}, timeoutMs = 6000) {
  if (!TELEGRAM_BOT_TOKEN) return { ok: false, status: 0, error: "No bot token is set on this server." };
  try {
    const result = await telegramRequest(TELEGRAM_BOT_TOKEN, method, payload, timeoutMs);
    return { ok: true, status: 200, result };
  } catch (error) {
    const timedOut = /timeout|timed out|aborted/i.test(String(error && error.message));
    const status = Number(error && error.status) || 0;
    return { ok: false, status, error: timedOut ? "Telegram did not answer in time." : (status ? error.message : "Could not reach Telegram from this server.") };
  }
}

/* ---------- Status history: one small bucket per hour, last 24 hours ----------
   A sample is saved on each real Telegram probe (no extra calls to Telegram):
   did the Bot API answer, and did the webhook (or long polling) look healthy.
   Only counts are kept, never tokens, URLs, or error text. */
const STATUS_HISTORY_HOURS = 24;
const STATUS_HISTORY_BUCKET_MS = 60 * 60 * 1000;

function ensureStatusHistory() {
  if (!db.statusHistory || typeof db.statusHistory !== "object" || Array.isArray(db.statusHistory)) db.statusHistory = {};
  return db.statusHistory;
}

function countStatusSample(bucket, key, field) {
  if (!bucket[key] || typeof bucket[key] !== "object") bucket[key] = {};
  bucket[key][field] = (Number(bucket[key][field]) || 0) + 1;
}

function recordStatusSample(telegram) {
  if (!telegram || !telegram.tokenSet) return;
  const handler = telegram.handler || "off";
  if (handler === "off") return;
  const history = ensureStatusHistory();
  const now = Date.now();
  const start = Math.floor(now / STATUS_HISTORY_BUCKET_MS) * STATUS_HISTORY_BUCKET_MS;
  const oldest = start - (STATUS_HISTORY_HOURS - 1) * STATUS_HISTORY_BUCKET_MS;
  Object.keys(history).forEach((key) => { if (Number(key) < oldest) delete history[key]; });
  if (!history[start] || typeof history[start] !== "object") history[start] = {};
  const bucket = history[start];
  const apiOk = Boolean(telegram.api && telegram.api.status === "reachable");
  if (handler === "webhook" || handler === "polling" || handler === "no-url") countStatusSample(bucket, "api", apiOk ? "ok" : "fail");
  const hook = telegram.webhook || {};
  if (handler === "webhook") {
    if (hook.status === "registered") countStatusSample(bucket, "hook", "ok");
    else if (hook.status === "missing" || hook.status === "mismatch") countStatusSample(bucket, "hook", "bad");
    /* "unknown" with Telegram down means the webhook could not be checked, so no webhook sample. */
    else if (apiOk) countStatusSample(bucket, "hook", "warn");
  } else if (handler === "polling") {
    const polling = telegram.polling || {};
    countStatusSample(bucket, "hook", polling.lastError ? "warn" : "ok");
  }
  saveDB();
}

/* The last 24 hourly buckets, oldest first, ending with the current hour. */
function statusHistoryPayload() {
  const history = ensureStatusHistory();
  const now = Date.now();
  const current = Math.floor(now / STATUS_HISTORY_BUCKET_MS) * STATUS_HISTORY_BUCKET_MS;
  const buckets = [];
  for (let i = STATUS_HISTORY_HOURS - 1; i >= 0; i -= 1) {
    const start = current - i * STATUS_HISTORY_BUCKET_MS;
    const raw = history[start] && typeof history[start] === "object" ? history[start] : {};
    const api = raw.api && typeof raw.api === "object" ? raw.api : {};
    const hook = raw.hook && typeof raw.hook === "object" ? raw.hook : {};
    buckets.push({
      start: new Date(start).toISOString(),
      api: { ok: Number(api.ok) || 0, fail: Number(api.fail) || 0 },
      hook: { ok: Number(hook.ok) || 0, warn: Number(hook.warn) || 0, bad: Number(hook.bad) || 0 }
    });
  }
  return { windowHours: STATUS_HISTORY_HOURS, bucketMinutes: Math.round(STATUS_HISTORY_BUCKET_MS / 60000), buckets };
}

async function readTelegramStatus(force = false, ignoreMin = false) {
  const base = { bot: TELEGRAM_BOT, mode: TELEGRAM_HANDOFF, handler: telegramStatus().handler };
  const emptyWebhook = { status: "not_set_up", url: "", configuredUrl: "", matches: false, pending: 0, lastError: "", lastErrorAt: "" };
  const emptyPolling = { active: telegramPolling, lastPollAt: telegramLastPollAt, lastError: telegramLastPollError };
  if (!TELEGRAM_BOT_TOKEN) {
    return {
      ...base,
      tokenSet: false,
      checkedAt: nowISO(),
      api: { status: "not_checked", latencyMs: null, botUsername: "", error: "" },
      webhook: emptyWebhook,
      polling: emptyPolling,
      lastUpdateAt: telegramLastUpdateAt || "",
      setupError: "No bot token is set on this server."
    };
  }
  const now = Date.now();
  if (telegramProbeCache.data) {
    const age = now - telegramProbeCache.at;
    if (age < (force ? (ignoreMin ? 0 : STATUS_PROBE_MIN_MS) : STATUS_PROBE_TTL_MS)) return telegramProbeCache.data;
  }
  if (telegramProbeCache.promise) return telegramProbeCache.promise;
  telegramProbeCache.promise = (async () => {
    const started = Date.now();
    const me = await telegramProbeCall("getMe");
    /* Telegram answered and refused the token (401, 403, or 404): the bot setup is wrong,
       but Telegram itself is up. This is a setup state, not an outage. */
    const tokenRejected = !me.ok && [401, 403, 404].includes(Number(me.status));
    const api = me.ok
      ? { status: "reachable", latencyMs: Math.max(0, Date.now() - started), botUsername: cleanText((me.result && me.result.username) || "", 40), error: "" }
      : tokenRejected
        ? { status: "rejected", latencyMs: null, botUsername: "", error: `Telegram rejected the bot token (HTTP ${me.status}${me.error ? `: ${me.error}` : ""}).` }
        : { status: "unreachable", latencyMs: null, botUsername: "", error: me.error || "Could not reach Telegram from this server." };
    let webhook = emptyWebhook;
    if (base.handler === "webhook") {
      if (!me.ok) {
        webhook = {
          ...emptyWebhook,
          status: "unknown",
          lastError: tokenRejected ? "Could not check the webhook because Telegram rejected the bot token." : "Could not check the webhook while Telegram is unreachable."
        };
      } else {
        const check = await telegramProbeCall("getWebhookInfo");
        if (!check.ok) {
          webhook = { ...emptyWebhook, status: "unknown", lastError: check.error || "Could not get webhook info from Telegram." };
        } else {
          const info = check.result || {};
          const registered = cleanText(info.url || "", 400);
          const configured = TELEGRAM_WEBHOOK_URL || "";
          const normalize = (value) => String(value || "").trim().replace(/\/+$/, "");
          const matches = Boolean(registered && configured && normalize(registered) === normalize(configured));
          const lastError = cleanText(info.last_error_message || "", 200);
          const lastErrorAt = Number.isFinite(info.last_error_date) ? new Date(info.last_error_date * 1000).toISOString() : "";
          webhook = {
            status: !registered ? "missing" : !matches ? "mismatch" : lastError ? "error" : "registered",
            url: registered,
            configuredUrl: configured,
            matches,
            pending: Number(info.pending_update_count) || 0,
            lastError,
            lastErrorAt
          };
        }
      }
    } else if (base.handler === "polling") {
      webhook = { ...emptyWebhook, status: "polling" };
    } else if (base.handler === "no-url") {
      webhook = { ...emptyWebhook, status: "missing", lastError: "No webhook URL is configured. Set PUBLIC_URL or TELEGRAM_WEBHOOK_URL, or set TELEGRAM_POLLING=1." };
    }
    const data = {
      ...base,
      tokenSet: true,
      checkedAt: nowISO(),
      api,
      webhook,
      polling: { active: telegramPolling, lastPollAt: telegramLastPollAt, lastError: telegramLastPollError },
      lastUpdateAt: telegramLastUpdateAt || "",
      setupError: telegramWebhookSetError || ""
    };
    recordStatusSample(data);
    telegramProbeCache = { at: Date.now(), data, promise: null };
    return data;
  })().catch(() => {
    telegramProbeCache = { at: 0, data: null, promise: null };
    const failed = {
      ...base,
      tokenSet: true,
      checkedAt: nowISO(),
      api: { status: "unreachable", latencyMs: null, botUsername: "", error: "Could not check Telegram status." },
      webhook: emptyWebhook,
      polling: { ...emptyPolling, active: telegramPolling },
      lastUpdateAt: telegramLastUpdateAt || "",
      setupError: telegramWebhookSetError || ""
    };
    recordStatusSample(failed);
    return failed;
  });
  return telegramProbeCache.promise;
}

async function telegramCall(method, payload, timeoutMs = 10000) {
  if (!TELEGRAM_BOT_TOKEN) return null;
  try {
    return await telegramRequest(TELEGRAM_BOT_TOKEN, method, payload, timeoutMs);
  } catch (error) {
    console.warn(`Telegram ${method} failed: ${error.message}`);
    return null;
  }
}

/* Check a token someone pasted into the setup wizard. It is never stored or logged. */
async function telegramCallWithToken(token, method, payload = {}, timeoutMs = 8000) {
  try {
    return { ok: true, result: await telegramRequest(token, method, payload, timeoutMs) };
  } catch (error) {
    return { ok: false, status: Number(error && error.status) || 0, description: error.message || "Could not reach Telegram." };
  }
}

/* ---------- App health monitoring ---------- */
const MONITOR_CHECK_LABELS = {
  heartbeat: "Heartbeat check",
  responseTimes: "Response times",
  telegramLink: "Telegram link",
  database: "Database",
  installFlow: "Install flow",
  scripted: "Scripted user test",
  certificate: "Certificate and domain",
  errors: "Server errors"
};
const RESPONSE_KIND_LABELS = { home: "Home page", api: "API", miniapp: "Mini App" };
const responseSamples = { home: [], api: [], miniapp: [] };
let monitorTickPromise = null;
let monitorTimer = null;

function ensureMonitoring() {
  if (!isPlainObject(db.monitoring)) db.monitoring = defaultMonitoringState();
  const m = db.monitoring;
  if (!isPlainObject(m.checks)) m.checks = {};
  if (!Array.isArray(m.incidents)) m.incidents = [];
  if (!Array.isArray(m.alerts)) m.alerts = [];
  if (!isPlainObject(m.response)) m.response = { windowSeconds: Math.round(MONITOR_RESPONSE_WINDOW_MS / 1000), categories: {} };
  if (!isPlainObject(m.response.categories)) m.response.categories = {};
  if (!Array.isArray(m.slowRequests)) m.slowRequests = [];
  if (!Array.isArray(m.errors)) m.errors = [];
  if (!isPlainObject(m.installFlow)) m.installFlow = { buckets: {}, lastAlertAt: "" };
  if (!isPlainObject(m.installFlow.buckets)) m.installFlow.buckets = {};
  if (typeof m.installFlow.lastAlertAt !== "string") m.installFlow.lastAlertAt = "";
  if (!isPlainObject(m.daily)) m.daily = {};
  if (!isPlainObject(m.maintenance)) m.maintenance = { until: "", reason: "", setAt: "", setBy: "" };
  if (!isPlainObject(m.weekly)) m.weekly = { baseAt: "", lastSentAt: "", lastReport: null };
  if (!m.weekly.baseAt) m.weekly.baseAt = new Date().toISOString();
  if (!isPlainObject(m.lastRuns)) m.lastRuns = {};
  if (typeof m.lastRunAt !== "string") m.lastRunAt = "";
  if (typeof m.startedAt !== "string" || !m.startedAt) m.startedAt = new Date().toISOString();
  return m;
}

function monitorMaintenanceActive(now = Date.now()) {
  const m = ensureMonitoring();
  const until = Date.parse(m.maintenance && m.maintenance.until ? m.maintenance.until : "");
  return Number.isFinite(until) && until > now;
}

function databaseState() {
  let readable = false;
  let sizeBytes = 0;
  let fileMtimeMs = 0;
  let error = "";
  try {
    const text = fs.readFileSync(DB_FILE, "utf8");
    sizeBytes = Buffer.byteLength(text);
    const parsed = JSON.parse(text);
    readable = isPlainObject(parsed) && Array.isArray(parsed.users);
    if (!readable) error = "The database file is not valid.";
    try { fileMtimeMs = fs.statSync(DB_FILE).mtimeMs; } catch (statError) { fileMtimeMs = 0; }
  } catch (readError) {
    error = readError && readError.code === "ENOENT" ? "The database file is not saved yet." : "The database file could not be read.";
  }
  let writable = false;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.accessSync(DATA_DIR, fs.constants.W_OK);
    writable = true;
  } catch (writeError) {
    if (!error) error = "The data folder is not writable.";
  }
  const backups = backupInfo();
  const backupAt = backups.latestAt ? Date.parse(backups.latestAt) : 0;
  const backupAgeMs = backupAt ? Math.max(0, Date.now() - backupAt) : null;
  const backupStale = !backupAt || (fileMtimeMs > 0 && fileMtimeMs - backupAt > MONITOR_BACKUP_MAX_AGE_MS);
  return {
    ok: readable && writable,
    readable,
    writable,
    sizeBytes,
    fileMtimeAt: fileMtimeMs ? new Date(fileMtimeMs).toISOString() : "",
    lastBackupAt: backups.latestAt || "",
    backupAgeSeconds: backupAgeMs === null ? null : Math.round(backupAgeMs / 1000),
    backupStale,
    backups: backups.count,
    error
  };
}

function healthStatus() {
  const database = databaseState();
  const ok = database.ok;
  return {
    ok,
    status: ok ? "up" : "degraded",
    app: "TeleForge",
    version: APP_VERSION,
    time: nowISO(),
    startedAt: SERVER_STARTED_AT,
    uptimeSeconds: Math.max(0, Math.floor(process.uptime())),
    database,
    telegram: telegramStatus(),
    mail: mailConfigured() ? "smtp" : "off",
    startup: { ok: startupReport.ok, issues: startupReport.issues, checkedAt: startupReport.checkedAt }
  };
}

function monitorSelfBase() {
  return `http://127.0.0.1:${PORT}`;
}

function responseKindFor(req, url) {
  if (!req || !url || req.headers["x-teleforge-monitor"] === "1") return "";
  if (url.pathname.startsWith("/api/telegram/miniapp")) return "miniapp";
  if (req.method !== "GET" && req.method !== "HEAD") return "";
  if (url.pathname === "/health" || url.pathname === "/api/health" || url.pathname === "/api/status" || url.pathname.startsWith("/api/admin/monitoring")) return "";
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return "api";
  if (url.pathname === "/" || url.pathname === "/index.html") return "home";
  return "";
}

function recordRequestSample(kind, req, res, url, startNs) {
  if (!kind) return;
  const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
  const now = Date.now();
  const arr = responseSamples[kind];
  if (!arr) return;
  arr.push({ at: now, ms: durationMs });
  while (arr.length && arr[0].at < now - MONITOR_RESPONSE_WINDOW_MS) arr.shift();
  if (arr.length > 500) arr.splice(0, arr.length - 500);
  const limitMs = MONITOR_RESPONSE_LIMITS[kind];
  if (durationMs > limitMs) {
    const m = ensureMonitoring();
    m.slowRequests.unshift({
      at: new Date(now).toISOString(),
      kind,
      label: RESPONSE_KIND_LABELS[kind] || kind,
      method: req.method,
      path: cleanText(url.pathname, 160),
      status: res.statusCode,
      durationMs: Math.round(durationMs),
      limitMs
    });
    if (m.slowRequests.length > 100) m.slowRequests.length = 100;
  }
}

function computeResponseStats(kind, now = Date.now()) {
  const arr = responseSamples[kind] || [];
  while (arr.length && arr[0].at < now - MONITOR_RESPONSE_WINDOW_MS) arr.shift();
  const limitMs = MONITOR_RESPONSE_LIMITS[kind];
  const count = arr.length;
  const total = arr.reduce((sum, item) => sum + item.ms, 0);
  const maxMs = count ? Math.max(...arr.map((item) => item.ms)) : 0;
  const averageMs = count ? total / count : 0;
  const slowCount = arr.filter((item) => item.ms > limitMs).length;
  const status = count === 0 ? "waiting" : averageMs > limitMs ? "warn" : "ok";
  return {
    kind,
    label: RESPONSE_KIND_LABELS[kind] || kind,
    status,
    limitMs,
    windowSeconds: Math.round(MONITOR_RESPONSE_WINDOW_MS / 1000),
    samples: count,
    averageMs: count ? Math.round(averageMs * 10) / 10 : null,
    maxMs: count ? Math.round(maxMs * 10) / 10 : null,
    slowCount,
    checkedAt: nowISO()
  };
}

function responseAdminSnapshot(m) {
  const categories = {};
  ["home", "api", "miniapp"].forEach((kind) => {
    const live = computeResponseStats(kind);
    const stored = m.response && m.response.categories && m.response.categories[kind];
    if (live.samples > 0 || !stored || typeof stored !== "object") categories[kind] = live;
    else categories[kind] = { ...stored, fromLastRun: true };
  });
  return { windowSeconds: Math.round(MONITOR_RESPONSE_WINDOW_MS / 1000), categories };
}

function installFlowBucketKey(ms = Date.now()) {
  return String(Math.floor(ms / 3600000) * 3600000);
}

function recordInstallFlowEvent(type) {
  if (!["link", "start", "complete", "fail"].includes(type)) return;
  const m = ensureMonitoring();
  const now = Date.now();
  const key = installFlowBucketKey(now);
  const bucket = isPlainObject(m.installFlow.buckets[key]) ? m.installFlow.buckets[key] : { link: 0, start: 0, complete: 0, fail: 0 };
  bucket[type] = (Number(bucket[type]) || 0) + 1;
  m.installFlow.buckets[key] = bucket;
  const oldest = now - 8 * 24 * 3600000;
  Object.keys(m.installFlow.buckets).forEach((bucketKey) => {
    if (Number(bucketKey) < oldest) delete m.installFlow.buckets[bucketKey];
  });
}

function installFlowTotals(windowMs = MONITOR_INSTALL_WINDOW_MS, now = Date.now()) {
  const m = ensureMonitoring();
  const totals = { link: 0, start: 0, complete: 0, fail: 0 };
  Object.entries(m.installFlow.buckets).forEach(([key, bucket]) => {
    const at = Number(key);
    if (!Number.isFinite(at) || at < now - windowMs || !isPlainObject(bucket)) return;
    ["link", "start", "complete", "fail"].forEach((field) => {
      totals[field] += Number(bucket[field]) || 0;
    });
  });
  return totals;
}

function publicMonitoringIncident(row) {
  if (!row) return null;
  const started = Date.parse(row.startedAt || "");
  const ended = Date.parse(row.endedAt || "");
  return {
    id: row.id || "",
    key: row.key || "",
    title: row.title || "Health incident",
    cause: row.cause || "",
    severity: row.severity || "error",
    status: row.endedAt ? "resolved" : "open",
    startedAt: row.startedAt || "",
    endedAt: row.endedAt || "",
    lastSeenAt: row.lastSeenAt || row.startedAt || "",
    durationSeconds: Number.isFinite(started) ? Math.max(0, Math.floor(((Number.isFinite(ended) ? ended : Date.now()) - started) / 1000)) : 0
  };
}

function adminTelegramChatIds() {
  const ids = [];
  db.users.filter((user) => user && user.role === "admin" && !user.suspended).forEach((user) => {
    const link = db.telegramLinks.find((row) => row && row.userId === user.id && row.tgId);
    if (link && !ids.includes(String(link.tgId))) ids.push(String(link.tgId));
  });
  return ids;
}

async function sendMonitoringAlert(title, text, meta = {}) {
  const m = ensureMonitoring();
  const stamp = nowISO();
  const channels = [];
  let skipped = "";
  if (monitorMaintenanceActive()) {
    skipped = "maintenance";
  } else {
    const chatIds = adminTelegramChatIds();
    if (TELEGRAM_BOT_TOKEN && chatIds.length) {
      let sentAny = false;
      for (const chatId of chatIds) {
        const sent = await telegramCall("sendMessage", {
          chat_id: chatId,
          text: `${title}\n\n${text}`.slice(0, 4096),
          link_preview_options: { is_disabled: true }
        }, MONITOR_ALERT_TELEGRAM_TIMEOUT_MS);
        if (sent) sentAny = true;
      }
      if (sentAny) channels.push("telegram");
    }
    const hasAdminMail = db.users.some((user) => user && user.role === "admin" && !user.suspended && user.email);
    if (mailConfigured() && hasAdminMail) {
      emailAdminsAlert("", title, text);
      channels.push("email");
    }
  }
  const row = {
    id: newId("alr"),
    at: stamp,
    kind: cleanText(meta.kind || "alert", 40),
    key: cleanText(meta.key || "", 120),
    title: cleanText(title, 160),
    text: cleanText(text, 1000),
    sent: channels.length > 0,
    channels,
    skipped
  };
  m.alerts.unshift(row);
  if (m.alerts.length > 100) m.alerts.length = 100;
  saveDB();
  return row;
}

async function applyCheckIncident(key, title, result) {
  const m = ensureMonitoring();
  const stamp = nowISO();
  const open = m.incidents.find((row) => row && row.key === key && !row.endedAt);
  if (!result.ok) {
    const cause = cleanText(result.cause || result.error || `${title} failed.`, 300);
    if (!open) {
      const row = {
        id: newId("inc"),
        key,
        title: cleanText(result.title || title, 80),
        cause,
        severity: cleanText(result.severity || "error", 20),
        startedAt: stamp,
        lastSeenAt: stamp,
        endedAt: "",
        resolvedAt: ""
      };
      m.incidents.unshift(row);
      if (m.incidents.length > 100) m.incidents.length = 100;
      saveDB();
      await sendMonitoringAlert(`TeleForge incident: ${row.title}`, `Started: ${row.startedAt}\nCause: ${row.cause}`, { kind: "incident-open", key });
    } else {
      open.lastSeenAt = stamp;
      if (cause && cause !== open.cause) open.cause = cause;
      saveDB();
    }
  } else if (open) {
    open.endedAt = stamp;
    open.resolvedAt = stamp;
    open.lastSeenAt = stamp;
    saveDB();
    await sendMonitoringAlert(`TeleForge recovery: ${open.title}`, `Started: ${open.startedAt}\nEnded: ${stamp}\nCause: ${open.cause}`, { kind: "incident-resolved", key });
  }
}

function ensureMonitorDay(m, now = Date.now()) {
  const dayKey = new Date(now).toISOString().slice(0, 10);
  const cutoff = new Date(now - 31 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  Object.keys(m.daily).forEach((key) => { if (key < cutoff) delete m.daily[key]; });
  if (!isPlainObject(m.daily[dayKey])) m.daily[dayKey] = { checks: 0, up: 0, down: 0 };
  return m.daily[dayKey];
}

function storeMonitorCheck(key, result) {
  const m = ensureMonitoring();
  const row = {
    key,
    label: MONITOR_CHECK_LABELS[key] || key,
    ok: Boolean(result.ok),
    status: result.status || (result.ok ? "ok" : "fail"),
    checkedAt: nowISO(),
    cause: cleanText(result.cause || "", 300),
    skipped: Boolean(result.skipped),
    details: isPlainObject(result.details) ? result.details : {}
  };
  m.checks[key] = row;
  return row;
}

async function runHeartbeatCheck() {
  const started = Date.now();
  let result;
  try {
    const response = await fetch(`${monitorSelfBase()}/health`, {
      headers: { "X-Teleforge-Monitor": "1" },
      signal: AbortSignal.timeout(10000)
    });
    const data = await response.json().catch(() => null);
    const ok = response.ok && Boolean(data && data.ok === true);
    result = {
      ok,
      status: ok ? "ok" : "fail",
      title: "Heartbeat check",
      cause: ok ? "" : `The heartbeat returned HTTP ${response.status}${data && data.database && data.database.error ? `: ${data.database.error}` : "."}`,
      details: {
        statusCode: response.status,
        version: data && data.version ? String(data.version) : "",
        databaseOk: Boolean(data && data.database && data.database.ok),
        durationMs: Date.now() - started
      }
    };
  } catch (error) {
    result = {
      ok: false,
      status: "fail",
      title: "Heartbeat check",
      cause: `The heartbeat did not answer: ${cleanText(error && error.message ? error.message : "network error", 160)}`,
      details: { statusCode: 0, version: "", databaseOk: false, durationMs: Date.now() - started }
    };
  }
  const m = ensureMonitoring();
  const day = ensureMonitorDay(m);
  day.checks += 1;
  if (result.ok) day.up += 1;
  else day.down += 1;
  storeMonitorCheck("heartbeat", result);
  await applyCheckIncident("heartbeat", "Heartbeat check", result);
  return result;
}

async function runResponseTimeCheck() {
  const m = ensureMonitoring();
  const now = Date.now();
  const categories = {};
  const problems = [];
  for (const kind of ["home", "api", "miniapp"]) {
    const stats = computeResponseStats(kind, now);
    categories[kind] = stats;
    const result = stats.status === "warn"
      ? {
          ok: false,
          status: "warn",
          title: `Slow ${stats.label}`,
          cause: `${stats.label} average is ${stats.averageMs} ms, above the ${stats.limitMs} ms limit.`,
          details: { averageMs: stats.averageMs, samples: stats.samples, slowCount: stats.slowCount, limitMs: stats.limitMs }
        }
      : { ok: true, status: stats.status === "waiting" ? "waiting" : "ok", title: `Slow ${stats.label}`, details: { averageMs: stats.averageMs, samples: stats.samples, slowCount: stats.slowCount, limitMs: stats.limitMs } };
    if (!result.ok) problems.push(result.cause);
    await applyCheckIncident(`response:${kind}`, `Slow ${stats.label}`, result);
  }
  m.response = { windowSeconds: Math.round(MONITOR_RESPONSE_WINDOW_MS / 1000), categories, updatedAt: nowISO() };
  const anySamples = Object.values(categories).some((item) => item.samples > 0);
  const result = {
    ok: problems.length === 0,
    status: problems.length ? "warn" : anySamples ? "ok" : "waiting",
    title: "Response times",
    cause: problems.join(" "),
    details: { categories, windowSeconds: Math.round(MONITOR_RESPONSE_WINDOW_MS / 1000) }
  };
  storeMonitorCheck("responseTimes", result);
  return result;
}

async function runTelegramLinkCheck() {
  const status = await readTelegramStatus(true, true);
  let result;
  if (!status.tokenSet) {
    result = {
      ok: true,
      status: "waiting",
      skipped: true,
      title: "Telegram link",
      cause: "Telegram bot is off on this server.",
      details: { tokenSet: false, handler: status.handler || "off", apiStatus: "not_checked", pending: 0, lastError: "" }
    };
  } else {
    const handler = status.handler || "off";
    const api = status.api || {};
    const hook = status.webhook || {};
    const polling = status.polling || {};
    const problems = [];
    if (api.status !== "reachable") problems.push(api.error || `Telegram Bot API is ${api.status || "not reachable"}.`);
    if (handler === "webhook") {
      if (["missing", "mismatch", "error", "unknown"].includes(hook.status)) problems.push(hook.lastError || `The webhook state is ${hook.status}.`);
      else if (hook.lastError) problems.push(hook.lastError);
      if (Number(hook.pending) >= MONITOR_TELEGRAM_PENDING_LIMIT) problems.push(`${Number(hook.pending)} updates are waiting for the webhook.`);
    } else if (handler === "polling") {
      if (polling.lastError) problems.push(polling.lastError);
    } else if (handler === "no-url") {
      problems.push("No webhook URL is configured.");
    }
    result = {
      ok: problems.length === 0,
      status: problems.length ? "fail" : "ok",
      title: "Telegram link",
      cause: problems.join(" "),
      details: {
        tokenSet: true,
        handler,
        apiStatus: api.status || "unknown",
        apiLatencyMs: typeof api.latencyMs === "number" ? api.latencyMs : null,
        pending: Number(hook.pending) || 0,
        lastError: cleanText(hook.lastError || api.error || "", 200),
        pollingError: cleanText(polling.lastError || "", 200)
      }
    };
  }
  storeMonitorCheck("telegramLink", result);
  await applyCheckIncident("telegramLink", "Telegram link", result);
  return result;
}

async function runDatabaseCheck() {
  const started = Date.now();
  let readOk = false;
  let writeOk = false;
  let error = "";
  try {
    const text = fs.readFileSync(DB_FILE, "utf8");
    const parsed = JSON.parse(text);
    readOk = isPlainObject(parsed) && Array.isArray(parsed.users);
    if (!readOk) error = "The database file is not valid.";
  } catch (readError) {
    error = readError && readError.code === "ENOENT" ? "The database file is missing." : "The database file could not be read.";
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const probe = path.join(DATA_DIR, `.monitor-write-${process.pid}.tmp`);
    fs.writeFileSync(probe, String(Date.now()), { mode: 0o600 });
    fs.unlinkSync(probe);
    writeOk = true;
  } catch (writeError) {
    if (!error) error = "The data folder is not writable.";
  }
  const state = databaseState();
  const problems = [];
  if (!readOk) problems.push(error || "The database read test failed.");
  if (!writeOk) problems.push("The database write test failed.");
  if (state.backupStale) problems.push(state.lastBackupAt ? "The newest database backup is older than the current database." : "No database backup exists yet.");
  const result = {
    ok: problems.length === 0,
    status: problems.length ? "fail" : "ok",
    title: "Database",
    cause: problems.join(" "),
    details: {
      readOk,
      writeOk,
      sizeBytes: state.sizeBytes,
      lastBackupAt: state.lastBackupAt,
      backupAgeSeconds: state.backupAgeSeconds,
      backupStale: state.backupStale,
      backups: state.backups,
      durationMs: Date.now() - started
    }
  };
  storeMonitorCheck("database", result);
  await applyCheckIncident("database", "Database", result);
  return result;
}

async function runInstallFlowCheck() {
  const totals = installFlowTotals();
  const problems = [];
  if (totals.fail >= MONITOR_INSTALL_FAIL_LIMIT) problems.push(`${totals.fail} install steps failed in the last ${Math.round(MONITOR_INSTALL_WINDOW_MS / 60000)} minutes.`);
  if (totals.link >= MONITOR_INSTALL_MIN && totals.start === 0) problems.push(`${totals.link} install links were made, but no bot start arrived.`);
  if (totals.start >= MONITOR_INSTALL_MIN && totals.complete === 0) problems.push(`${totals.start} bot starts arrived, but no install completed.`);
  const waiting = totals.link + totals.start + totals.complete + totals.fail === 0;
  const result = {
    ok: problems.length === 0,
    status: problems.length ? "fail" : waiting ? "waiting" : "ok",
    title: "Install flow",
    cause: problems.join(" "),
    details: {
      ...totals,
      windowMinutes: Math.round(MONITOR_INSTALL_WINDOW_MS / 60000),
      minPerStep: MONITOR_INSTALL_MIN,
      failLimit: MONITOR_INSTALL_FAIL_LIMIT
    }
  };
  storeMonitorCheck("installFlow", result);
  await applyCheckIncident("installFlow", "Install flow", result);
  return result;
}

async function runScriptedUserTest() {
  const started = Date.now();
  const steps = [];
  const selfBase = monitorSelfBase();
  const headers = { "X-Teleforge-Monitor": "1", "User-Agent": "TelegramBot TeleForge monitor" };
  let listing = null;
  try {
    const response = await fetch(`${selfBase}/`, { headers, signal: AbortSignal.timeout(10000) });
    const html = await response.text();
    const ok = response.ok && html.includes('id="detailView"');
    steps.push({ name: "openMiniApp", label: "Open the Mini App", ok, error: ok ? "" : `The home page returned HTTP ${response.status}.` });
    if (!ok) throw new Error(steps[0].error);

    const listResponse = await fetch(`${selfBase}/api/extensions`, { headers, signal: AbortSignal.timeout(10000) });
    const listData = await listResponse.json().catch(() => null);
    const extensions = listData && Array.isArray(listData.extensions) ? listData.extensions : [];
    listing = extensions.find((item) => item && item.id && (Array.isArray(item.worksIn) && (item.worksIn.includes("Chats") || item.worksIn.length === 0))) || extensions.find((item) => item && item.id) || null;
    if (!listResponse.ok || !listing) {
      const okNoListing = Boolean(listResponse.ok && listData);
      steps.push({ name: "viewListing", label: "View a listing", ok: okNoListing, skipped: true, error: okNoListing ? "" : `The listing list returned HTTP ${listResponse.status}.` });
      if (!okNoListing) throw new Error(steps[1].error);
      const skipped = { ok: true, status: "waiting", skipped: true, title: "Scripted user test", cause: "No live listing is available to test.", details: { steps } };
      storeMonitorCheck("scripted", skipped);
      await applyCheckIncident("scripted", "Scripted user test", skipped);
      return skipped;
    }
    const viewResponse = await fetch(`${selfBase}/api/extensions/${encodeURIComponent(listing.id)}/install`, { headers, signal: AbortSignal.timeout(10000) });
    const viewData = await viewResponse.json().catch(() => null);
    const viewOk = viewResponse.ok && Boolean(viewData && viewData.ok !== false && viewData.name);
    steps.push({ name: "viewListing", label: "View a listing", ok: viewOk, error: viewOk ? "" : `The listing page returned HTTP ${viewResponse.status}.` });
    if (!viewOk) throw new Error(steps[1].error);

    const probeId = "usr_monitor_probe";
    db.users = (Array.isArray(db.users) ? db.users : []).filter((user) => !user || user.id !== probeId);
    db.sessions = (Array.isArray(db.sessions) ? db.sessions : []).filter((session) => !session || session.userId !== probeId);
    db.installSessions = (Array.isArray(db.installSessions) ? db.installSessions : []).filter((session) => !session || session.userId !== probeId);
    const token = crypto.randomBytes(32).toString("base64url");
    const csrf = crypto.randomBytes(24).toString("base64url");
    const stamp = nowISO();
    db.users.push({
      id: probeId,
      name: "Monitor Probe",
      email: "monitor-probe@localhost.invalid",
      role: "user",
      emailVerifiedAt: stamp,
      createdAt: stamp
    });
    db.sessions.push({
      id: newId("ses"),
      tokenHash: sha256(token),
      userId: probeId,
      createdAt: stamp,
      lastSeenAt: stamp,
      expiresAt: Date.now() + 60000,
      device: "Monitor",
      csrfToken: csrf
    });
    let linkOk = false;
    let linkError = "";
    try {
      const linkResponse = await fetch(`${selfBase}/api/extensions/${encodeURIComponent(listing.id)}/install/link`, {
        method: "POST",
        headers: {
          ...headers,
          Cookie: `ts_session=${token}`,
          "X-CSRF-Token": csrf,
          "X-Requested-With": "telestore",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ context: "private", optionalPermissions: [] }),
        signal: AbortSignal.timeout(10000)
      });
      const linkData = await linkResponse.json().catch(() => null);
      linkOk = linkResponse.ok && Boolean(linkData && linkData.links && typeof linkData.links.private === "string" && /^https:\/\/t\.me\//.test(linkData.links.private));
      linkError = linkOk ? "" : (linkData && linkData.error) || `The install link returned HTTP ${linkResponse.status}.`;
    } catch (linkFailure) {
      linkError = cleanText(linkFailure && linkFailure.message ? linkFailure.message : "The install link request failed.", 160);
    } finally {
      db.users = db.users.filter((user) => !user || user.id !== probeId);
      db.sessions = db.sessions.filter((session) => !session || session.userId !== probeId);
      db.installSessions = db.installSessions.filter((session) => !session || session.userId !== probeId);
      saveDB();
    }
    steps.push({ name: "makeInstallLink", label: "Make an install link", ok: linkOk, error: linkError });
  } catch (error) {
    const failedStep = steps.find((step) => !step.ok);
    if (failedStep && failedStep.name === "openMiniApp") {
      steps.push({ name: "viewListing", label: "View a listing", ok: false, skipped: true, error: "Skipped after the Mini App failed to open." });
      steps.push({ name: "makeInstallLink", label: "Make an install link", ok: false, skipped: true, error: "Skipped after the Mini App failed to open." });
    } else if (failedStep && failedStep.name === "viewListing") {
      steps.push({ name: "makeInstallLink", label: "Make an install link", ok: false, skipped: true, error: "Skipped after the listing failed to load." });
    }
  }
  const failed = steps.find((step) => !step.ok);
  const result = {
    ok: !failed,
    status: failed ? "fail" : "ok",
    title: "Scripted user test",
    cause: failed ? `${failed.label} failed. ${failed.error || ""}`.trim() : "",
    details: { steps, listingId: listing ? listing.id : "", durationMs: Date.now() - started }
  };
  storeMonitorCheck("scripted", result);
  await applyCheckIncident("scripted", "Scripted user test", result);
  return result;
}

function tlsCertificateState(host) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const socket = tls.connect({ host, servername: host, port: 443, timeout: 8000 }, () => {
      try {
        const cert = socket.getPeerCertificate();
        const validTo = cert && cert.valid_to ? new Date(cert.valid_to) : null;
        if (!validTo || Number.isNaN(validTo.getTime())) {
          socket.end();
          finish({ ok: false, error: "The certificate has no expiry date.", validTo: "", daysLeft: null });
          return;
        }
        const daysLeft = Math.ceil((validTo.getTime() - Date.now()) / 86400000);
        socket.end();
        finish({ ok: true, validTo: validTo.toISOString(), daysLeft, error: "" });
      } catch (error) {
        socket.destroy();
        finish({ ok: false, error: cleanText(error && error.message ? error.message : "Certificate check failed.", 160), validTo: "", daysLeft: null });
      }
    });
    socket.once("timeout", () => {
      socket.destroy();
      finish({ ok: false, error: "The TLS certificate check timed out.", validTo: "", daysLeft: null });
    });
    socket.once("error", (error) => {
      finish({ ok: false, error: cleanText(error && error.message ? error.message : "The TLS certificate check failed.", 160), validTo: "", daysLeft: null });
    });
  });
}

async function domainExpiryState(host) {
  if (!/^[A-Za-z0-9.-]+$/.test(host) || /^\d+(\.\d+){3}$/.test(host)) {
    return { checked: false, error: "Domain expiry does not apply to this host.", expiresAt: "", daysLeft: null };
  }
  try {
    const response = await fetch(`https://rdap.org/domain/${encodeURIComponent(host)}`, {
      headers: { Accept: "application/rdap+json" },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) return { checked: false, error: `RDAP answered with HTTP ${response.status}.`, expiresAt: "", daysLeft: null };
    const data = await response.json().catch(() => null);
    const events = data && Array.isArray(data.events) ? data.events : [];
    const event = events.find((item) => item && item.eventAction === "expiration" && item.eventDate);
    if (!event) return { checked: false, error: "RDAP did not list an expiry date.", expiresAt: "", daysLeft: null };
    const expiresAt = Date.parse(event.eventDate);
    if (!Number.isFinite(expiresAt)) return { checked: false, error: "RDAP returned an invalid expiry date.", expiresAt: "", daysLeft: null };
    return { checked: true, error: "", expiresAt: new Date(expiresAt).toISOString(), daysLeft: Math.ceil((expiresAt - Date.now()) / 86400000) };
  } catch (error) {
    return { checked: false, error: cleanText(error && error.message ? error.message : "The domain expiry check failed.", 160), expiresAt: "", daysLeft: null };
  }
}

async function runCertificateDomainCheck() {
  const target = String(PUBLIC_URL || "").replace(/\/+$/, "");
  if (!/^https:\/\//i.test(target)) {
    const result = {
      ok: true,
      status: "waiting",
      skipped: true,
      title: "Certificate and domain",
      cause: "Set PUBLIC_URL to an https address to watch the certificate and domain.",
      details: { host: "", cert: null, domain: null }
    };
    storeMonitorCheck("certificate", result);
    await applyCheckIncident("certificate", "Certificate and domain", result);
    return result;
  }
  let host = "";
  try { host = new URL(target).hostname; } catch (error) { host = ""; }
  if (!host || host === "localhost" || host === "::1" || /^127\./.test(host)) {
    const result = {
      ok: true,
      status: "waiting",
      skipped: true,
      title: "Certificate and domain",
      cause: "Certificate and domain checks need a public https host.",
      details: { host, cert: null, domain: null }
    };
    storeMonitorCheck("certificate", result);
    await applyCheckIncident("certificate", "Certificate and domain", result);
    return result;
  }
  const cert = await tlsCertificateState(host);
  const domainHost = host.replace(/^www\./i, "");
  const domain = await domainExpiryState(domainHost);
  const problems = [];
  if (!cert.ok) problems.push(cert.error || "The TLS certificate check failed.");
  else if (typeof cert.daysLeft === "number" && cert.daysLeft <= MONITOR_CERT_DAYS) problems.push(`The TLS certificate expires in ${cert.daysLeft} day${cert.daysLeft === 1 ? "" : "s"}.`);
  if (domain.checked && typeof domain.daysLeft === "number" && domain.daysLeft <= MONITOR_CERT_DAYS) problems.push(`The domain expires in ${domain.daysLeft} day${domain.daysLeft === 1 ? "" : "s"}.`);
  const result = {
    ok: problems.length === 0,
    status: problems.length ? "fail" : "ok",
    title: "Certificate and domain",
    cause: problems.join(" "),
    details: { host, cert, domain }
  };
  storeMonitorCheck("certificate", result);
  await applyCheckIncident("certificate", "Certificate and domain", result);
  return result;
}

function refreshErrorsCheck(m, now = Date.now()) {
  const recent = m.errors.filter((row) => row && now - Date.parse(row.lastAt || "") < MONITOR_ERROR_WINDOW_MS);
  m.checks.errors = {
    key: "errors",
    label: MONITOR_CHECK_LABELS.errors,
    ok: recent.length === 0,
    status: recent.length === 0 ? "ok" : "warn",
    checkedAt: nowISO(),
    cause: recent.length ? `${recent.length} error type${recent.length === 1 ? "" : "s"} appeared in the last 5 minutes.` : "",
    skipped: false,
    details: { recentTypes: recent.length, groups: m.errors.length }
  };
}

function captureServerError(error, meta = {}) {
  const m = ensureMonitoring();
  const now = Date.now();
  const stamp = new Date(now).toISOString();
  const status = Number(meta.status) || Number(error && error.status) || 500;
  const name = cleanText((error && error.name) || "Error", 40);
  const code = cleanText((error && error.code) || "", 40);
  const rawMessage = cleanText((error && error.message) || String(error || ""), 240);
  const normalized = rawMessage.replace(/[0-9a-f]{8,}/gi, "<id>").replace(/\d+/g, "<n>").slice(0, 120);
  const contextName = cleanText(meta.context || "server", 40);
  const key = `${contextName}|${status}|${name}|${code}|${normalized}`;
  let row = m.errors.find((item) => item && item.key === key);
  const isNew = !row;
  if (isNew) {
    row = {
      key,
      type: `${name} (${status})${code ? ` ${code}` : ""}`,
      context: contextName,
      status,
      message: rawMessage.slice(0, 160),
      count: 0,
      windowCount: 0,
      windowStart: stamp,
      firstAt: stamp,
      lastAt: stamp,
      lastAlertAt: "",
      lastAlertedCount: 0
    };
    m.errors.unshift(row);
    if (m.errors.length > 50) m.errors.length = 50;
  }
  if (!row.windowStart || now - Date.parse(row.windowStart) > MONITOR_ERROR_WINDOW_MS) {
    row.windowStart = stamp;
    row.windowCount = 0;
  }
  row.count += 1;
  row.windowCount += 1;
  row.lastAt = stamp;
  row.lastMessage = rawMessage;
  row.lastStatus = status;
  row.context = contextName;
  const coolDownPassed = !row.lastAlertAt || now - Date.parse(row.lastAlertAt) >= MONITOR_ERROR_COOLDOWN_MS;
  const jumpAlert = row.windowCount === MONITOR_ERROR_JUMP || (row.windowCount > MONITOR_ERROR_JUMP && row.windowCount % MONITOR_ERROR_JUMP === 0 && coolDownPassed);
  const shouldAlert = isNew || jumpAlert;
  if (shouldAlert) {
    row.lastAlertAt = stamp;
    row.lastAlertedCount = row.count;
  }
  refreshErrorsCheck(m, now);
  saveDB();
  if (shouldAlert) {
    sendMonitoringAlert("TeleForge server error", `Type: ${row.type}\nContext: ${row.context}\nCount: ${row.count} (${row.windowCount} in the last 5 minutes)\nMessage: ${row.lastMessage}`, { kind: "error", key }).catch(() => {});
  }
  return row;
}

function buildWeeklyReport(now = Date.now()) {
  const m = ensureMonitoring();
  const start = now - MONITOR_WEEK_MS;
  let up = 0;
  let down = 0;
  Object.entries(m.daily).forEach(([date, row]) => {
    const dayAt = Date.parse(`${date}T00:00:00.000Z`);
    if (!Number.isFinite(dayAt) || dayAt < start - 24 * 60 * 60 * 1000 || !isPlainObject(row)) return;
    up += Number(row.up) || 0;
    down += Number(row.down) || 0;
  });
  const incidents = m.incidents.filter((row) => row && Date.parse(row.startedAt || "") >= start);
  const slowPeriods = incidents.filter((row) => String(row.key || "").startsWith("response:"));
  const totals = installFlowTotals(MONITOR_WEEK_MS, now);
  const totalChecks = up + down;
  return {
    generatedAt: nowISO(),
    periodStart: new Date(start).toISOString(),
    periodEnd: new Date(now).toISOString(),
    uptimePercent: totalChecks ? Math.round((up / totalChecks) * 1000) / 10 : null,
    upChecks: up,
    downChecks: down,
    totalChecks,
    incidents: incidents.length,
    openIncidents: m.incidents.filter((row) => row && !row.endedAt).length,
    slowPeriods: slowPeriods.length,
    installFlow: totals,
    responseTimes: responseAdminSnapshot(m).categories
  };
}

function weeklyReportText(report) {
  const lines = [
    `Period: ${report.periodStart.slice(0, 10)} to ${report.periodEnd.slice(0, 10)}`,
    `Uptime: ${report.uptimePercent === null ? "no heartbeat samples" : `${report.uptimePercent}%`} (${report.upChecks} up, ${report.downChecks} down)`,
    `Slow periods: ${report.slowPeriods}`,
    `Incidents: ${report.incidents} (${report.openIncidents} open)`,
    `Install flow: ${report.installFlow.link} links, ${report.installFlow.start} starts, ${report.installFlow.complete} completed, ${report.installFlow.fail} failed`
  ];
  const times = Object.values(report.responseTimes || {});
  if (times.length) {
    lines.push(`Response averages: ${times.map((item) => `${item.label} ${item.averageMs === null || typeof item.averageMs === "undefined" ? "no data" : `${item.averageMs} ms`}`).join(", ")}`);
  }
  return lines.join("\n");
}

async function maybeSendWeeklyReport(now = Date.now(), force = false) {
  const m = ensureMonitoring();
  const base = Date.parse(m.weekly.baseAt || "") || now;
  const last = Date.parse(m.weekly.lastSentAt || "") || base;
  if (!force && now - last < MONITOR_WEEK_MS) return null;
  const report = buildWeeklyReport(now);
  await sendMonitoringAlert("TeleForge weekly health summary", weeklyReportText(report), { kind: "weekly", key: "weekly" });
  m.weekly.lastSentAt = nowISO();
  m.weekly.lastReport = report;
  saveDB();
  return report;
}

function monitoringAdminView() {
  const m = ensureMonitoring();
  const now = Date.now();
  refreshErrorsCheck(m, now);
  const checkKeys = ["heartbeat", "responseTimes", "telegramLink", "database", "installFlow", "scripted", "certificate", "errors"];
  const checks = checkKeys.map((key) => {
    const row = isPlainObject(m.checks[key]) ? m.checks[key] : {};
    return {
      key,
      label: row.label || MONITOR_CHECK_LABELS[key] || key,
      ok: typeof row.ok === "boolean" ? row.ok : null,
      status: row.status || "waiting",
      checkedAt: row.checkedAt || "",
      cause: row.cause || "",
      skipped: Boolean(row.skipped),
      details: isPlainObject(row.details) ? row.details : {}
    };
  });
  const openIncidents = m.incidents.filter((row) => row && !row.endedAt);
  const warnings = checks.filter((row) => row.status === "warn" || row.status === "fail").length;
  const checkedCount = checks.filter((row) => row.key !== "errors" && row.checkedAt).length;
  const overallStatus = openIncidents.length ? "issue" : warnings ? "warn" : checkedCount ? "ok" : "waiting";
  const overallLabel = overallStatus === "issue" ? "Incident open" : overallStatus === "warn" ? "Needs attention" : overallStatus === "waiting" ? "No checks run yet" : "All checks clear";
  const installCheck = checks.find((row) => row.key === "installFlow") || { details: {} };
  return {
    generatedAt: nowISO(),
    app: {
      version: APP_VERSION,
      startedAt: SERVER_STARTED_AT,
      uptimeSeconds: Math.max(0, Math.floor(process.uptime())),
      database: databaseState()
    },
    overall: { status: overallStatus, label: overallLabel, openIncidents: openIncidents.length, warnings },
    checks,
    responseTimes: responseAdminSnapshot(m),
    slowRequests: m.slowRequests.slice(0, 50),
    errors: m.errors.slice(0, 50),
    incidents: m.incidents.slice(0, 50).map(publicMonitoringIncident),
    installFlow: { ...installCheck.details, lastAlertAt: m.installFlow.lastAlertAt },
    maintenance: {
      active: monitorMaintenanceActive(now),
      until: m.maintenance.until || "",
      reason: m.maintenance.reason || "",
      setAt: m.maintenance.setAt || "",
      setBy: m.maintenance.setBy || ""
    },
    weekly: {
      lastSentAt: m.weekly.lastSentAt || "",
      lastReport: m.weekly.lastReport || null,
      nextDueAt: m.weekly.lastSentAt ? new Date(Date.parse(m.weekly.lastSentAt) + MONITOR_WEEK_MS).toISOString() : new Date((Date.parse(m.weekly.baseAt || "") || now) + MONITOR_WEEK_MS).toISOString()
    },
    alerts: m.alerts.slice(0, 20),
    schedule: {
      tickSeconds: Math.round(MONITOR_TICK_MS / 1000),
      databaseSeconds: Math.round(MONITOR_DB_INTERVAL_MS / 1000),
      scriptedSeconds: Math.round(MONITOR_SCRIPTED_INTERVAL_MS / 1000),
      certificateSeconds: Math.round(MONITOR_CERT_INTERVAL_MS / 1000),
      responseWindowSeconds: Math.round(MONITOR_RESPONSE_WINDOW_MS / 1000),
      weeklyDays: 7
    },
    lastRunAt: m.lastRunAt || ""
  };
}

async function runMonitoringTick(options = {}) {
  if (monitorTickPromise) return monitorTickPromise;
  const force = options.force === true;
  const requested = Array.isArray(options.kinds) ? options.kinds.filter((key) => Object.prototype.hasOwnProperty.call(MONITOR_CHECK_LABELS, key) || key === "weekly") : null;
  const selected = requested && requested.length ? new Set(requested) : null;
  const runKey = (key, interval, always = false) => {
    if (selected) return selected.has(key);
    if (force) return true;
    const m = ensureMonitoring();
    const last = Date.parse(m.lastRuns[key] || "") || 0;
    return always || Date.now() - last >= interval;
  };
  monitorTickPromise = (async () => {
    const m = ensureMonitoring();
    const now = Date.now();
    refreshErrorsCheck(m, now);
    const safely = async (key, fn) => {
      try {
        await fn();
      } catch (error) {
        console.warn(`Monitor check ${key} failed:`, error && error.message ? error.message : error);
        storeMonitorCheck(key, { ok: false, status: "fail", title: MONITOR_CHECK_LABELS[key] || key, cause: "The check could not run." });
      }
      m.lastRuns[key] = nowISO();
    };
    if (runKey("heartbeat", 0, true)) await safely("heartbeat", runHeartbeatCheck);
    if (runKey("responseTimes", 0, true)) await safely("responseTimes", runResponseTimeCheck);
    if (runKey("telegramLink", 0, true)) await safely("telegramLink", runTelegramLinkCheck);
    if (runKey("installFlow", 0, true)) await safely("installFlow", runInstallFlowCheck);
    if (runKey("database", MONITOR_DB_INTERVAL_MS)) await safely("database", runDatabaseCheck);
    if (runKey("scripted", MONITOR_SCRIPTED_INTERVAL_MS)) await safely("scripted", runScriptedUserTest);
    if (runKey("certificate", MONITOR_CERT_INTERVAL_MS)) await safely("certificate", runCertificateDomainCheck);
    if (selected && selected.has("weekly")) await maybeSendWeeklyReport(now, true);
    else if (force && !selected) {
      /* A manual full check does not send a weekly report early. */
    } else {
      await maybeSendWeeklyReport(now, false);
    }
    m.lastRunAt = nowISO();
    saveDB();
    return monitoringAdminView();
  })();
  try {
    return await monitorTickPromise;
  } finally {
    monitorTickPromise = null;
  }
}

function startMonitoring() {
  if (!MONITOR_ENABLED || monitorTimer) return;
  const m = ensureMonitoring();
  saveDB();
  monitorTimer = setInterval(() => {
    runMonitoringTick().catch((error) => console.warn("Monitoring tick failed:", error && error.message ? error.message : error));
  }, MONITOR_TICK_MS);
  if (typeof monitorTimer.unref === "function") monitorTimer.unref();
  return m;
}

function reply(chatId, text) {
  return telegramCall("sendMessage", { chat_id: chatId, text, link_preview_options: { is_disabled: true } });
}

function replyKeyboard(chatId, text, replyMarkup) {
  return telegramCall("sendMessage", { chat_id: chatId, text, link_preview_options: { is_disabled: true }, reply_markup: replyMarkup });
}

function telegramGreeting(tg) {
  return tg.name || tg.username ? `Hi ${tg.name || tg.username}!` : "Hi!";
}

/* Start a guided install from a one-tap link. The Telegram account links to the TeleForge account that made the link. */
async function handleBotInstallStart(message, tg, parsed) {
  const chat = message.chat || {};
  const from = message.from || {};
  const session = installSessionByCode(parsed.extId, parsed.installCode);
  if (!session) {
    recordInstallFlowEvent("fail");
    await reply(chat.id, [
      "This install link expired or was already used.",
      "Open TeleForge, sign in, and press Add to Telegram to make a new one.",
      ...(PUBLIC_URL ? ["", `Open TeleForge: ${PUBLIC_URL}/`] : [])
    ].join("\n"));
    return;
  }
  const name = extensionName(parsed.extId);
  const owner = db.users.find((item) => item.id === session.userId && !item.suspended);
  if (!name || !owner) {
    recordInstallFlowEvent("fail");
    await reply(chat.id, "This listing is not in the store now. Open TeleForge to pick another.");
    return;
  }
  recordInstallFlowEvent("start");
  let link = telegramLinkFor(tg.id);
  if (link && link.userId !== owner.id) {
    recordInstallFlowEvent("fail");
    await reply(chat.id, "This Telegram account is linked to another TeleForge account. Open the link from the account you want to use.");
    return;
  }
  const actualContext = chat.type === "private" ? "private" : chat.type === "channel" ? "channel" : "group";
  if (session.context !== actualContext) {
    recordInstallFlowEvent("fail");
    const where = session.context === "channel" ? "channel" : session.context === "group" ? "group" : "private chat";
    await reply(chat.id, `This install link is for a ${where}. Make a new link in TeleForge and choose ${where}.`);
    return;
  }
  const compatible = installCompatibility(parsed.extId, {}, actualContext);
  if (!compatible.supported) {
    recordInstallFlowEvent("fail");
    const where = actualContext === "group" ? "groups" : actualContext === "channel" ? "channels" : "private chats";
    await reply(chat.id, `${name} works in ${compatible.worksIn.join(", ")}, not ${where}. Make a new link in TeleForge and choose a supported chat.`);
    return;
  }
  if (actualContext !== "private") {
    const member = await telegramCall("getChatMember", { chat_id: chat.id, user_id: from.id });
    const status = member && member.status;
    if (status !== "creator" && status !== "administrator") {
      recordInstallFlowEvent("fail");
      await reply(chat.id, "Only a group admin can add this tool here. Ask an admin to open the link, or install it in a private chat.");
      return;
    }
    if (!link) {
      recordInstallFlowEvent("fail");
      await reply(chat.id, "This Telegram account is not linked to the TeleForge account that made this link. Open TeleForge, connect Telegram in My extensions, then make a new install link.");
      return;
    }
  }
  if (!link) link = linkTelegram(tg, owner);
  session.tgId = tg.id;
  session.username = tg.username || "";
  session.chatId = String(chat.id);
  session.chatTitle = cleanText(chat.title || "", 80);
  session.status = "permissions";
  session.updatedAt = nowISO();
  saveDB();
  const config = installConfigFor(parsed.extId);
  const selected = new Set(Array.isArray(session.allowedOptional) ? session.allowedOptional : []);
  const permissionLines = config.permissions.map((permission) => {
    const contextRequired = permission.id === "groups" && actualContext !== "private";
    const note = permission.required || contextRequired ? "required" : selected.has(permission.id) ? "optional, selected" : "optional, not selected";
    return `• ${permission.label} (${note})`;
  });
  const keyboard = {
    inline_keyboard: [
      [{ text: "Install with selected permissions", callback_data: `ins|${session.id}|all` }],
      [{ text: "Required only", callback_data: `ins|${session.id}|required` }],
      [{ text: "Cancel", callback_data: `ins|${session.id}|cancel` }]
    ]
  };
  await replyKeyboard(chat.id, [
    `${telegramGreeting(tg)} Ready to install ${name} v${config.version} in ${actualContext === "private" ? "this chat" : actualContext === "channel" ? "this channel" : "this group"}.`,
    "",
    "This tool asks for:",
    ...permissionLines,
    "",
    "Your choice stays on TeleForge until you press Start on this link. Pick what to allow below, or cancel."
  ].join("\n"), keyboard);
}

/* Handle the per-permission buttons from the install preview. */
async function handleBotCallback(query) {
  const match = /^ins\|(ireq_[A-Za-z0-9_-]{6,40})\|(all|required|cancel)$/.exec(String(query.data || ""));
  if (!match) return;
  const chat = (query.message && query.message.chat) || {};
  const from = query.from || {};
  const answer = (text) => telegramCall("answerCallbackQuery", { callback_query_id: query.id, text: String(text).slice(0, 180) });
  const session = db.installSessions.find((row) => row && row.id === match[1] && Date.parse(row.expiresAt) > Date.now());
  if (!session) {
    await answer("This install link expired. Make a new one in TeleForge.");
    return;
  }
  if (String(chat.id || "") !== String(session.chatId || "") || String(from.id || "") !== String(session.tgId || "")) {
    await answer("This install request belongs to another chat or user.");
    return;
  }
  const chatId = String(chat.id || session.chatId || "");
  if (match[2] === "cancel") {
    db.installSessions = db.installSessions.filter((row) => row !== session);
    saveDB();
    await answer("Install cancelled.");
    await reply(chatId, "Install cancelled. Nothing was added.");
    return;
  }
  const user = db.users.find((item) => item.id === session.userId && !item.suspended);
  if (!user) {
    await answer("This TeleForge account is not active now.");
    return;
  }
  const config = installConfigFor(session.extId);
  const selected = Array.isArray(session.allowedOptional) ? session.allowedOptional : config.permissions.filter((item) => !item.required).map((item) => item.id);
  const optionalPermissions = match[2] === "required" ? [] : selected.slice();
  if (session.context !== "private" && config.permissions.some((item) => item.id === "groups") && !optionalPermissions.includes("groups")) {
    optionalPermissions.push("groups");
  }
  let result;
  try {
    result = createInstallRecord(user, session.extId, {
      context: session.context,
      chatId,
      chatTitle: session.chatTitle || cleanText(chat.title || "", 80),
      tgId: session.tgId,
      optionalPermissions,
      source: "telegram"
    });
  } catch (error) {
    recordInstallFlowEvent("fail");
    await answer(error.message || "Could not install this tool.");
    return;
  }
  db.installSessions = db.installSessions.filter((row) => row !== session);
  saveDB();
  const install = result.install;
  const name = extensionName(session.extId) || install.extName || "This tool";
  await answer(result.created ? `Installed ${name}.` : `${name} is already installed here.`);
  if (!result.created) {
    await reply(chatId, `${name} is already installed here (v${install.version}). Use the install center in TeleForge to change or remove it.`);
    return;
  }
  recordInstallFlowEvent("complete");
  const granted = install.permissions.filter((item) => item.granted).map((item) => item.label);
  const where = session.context === "private" ? "this chat" : session.context === "channel" ? "this channel" : "this group";
  const lines = [
    `Installed ${name} v${install.version} in ${where}.`,
    "",
    `Allowed: ${granted.join(", ") || "No extra permissions"}.`,
    `Bundle: ${install.bundle.map((item) => item.label).join(", ") || "Standard setup"}.`,
    `Setup saved: menu "${(install.setup && install.setup.menuLabel) || name}", ${(Array.isArray(install.commands) ? install.commands.length : 0)} command(s), delivery ${(install.setup && install.setup.delivery) || "chat"}.`,
    ...(PUBLIC_URL ? ["", `Open the install center: ${PUBLIC_URL}/#library`] : [])
  ];
  await reply(chatId, lines.join("\n"));
}

function helpText(tg) {
  const lines = [
    `${telegramGreeting(tg)} I connect Telegram to your TeleForge account.`,
    "",
    "Open TeleForge in your browser, sign in, and tap Add on an extension. Telegram opens this chat and I connect the extension to your account."
  ];
  if (PUBLIC_URL) lines.push("", `Open TeleForge: ${PUBLIC_URL}/`);
  return lines.join("\n");
}

async function handleBotMessage(message) {
  const chat = message.chat || {};
  const from = message.from || {};
  if (!chat.id || !from.id || from.is_bot) return;
  const tg = {
    id: String(from.id),
    username: cleanText(from.username || "", 40),
    name: cleanText([from.first_name, from.last_name].filter(Boolean).join(" "), 80)
  };
  const tokens = String(message.text || "").trim().split(/\s+/).filter(Boolean);
  const first = tokens[0] || "";
  const command = first.startsWith("/") ? first.slice(1).split("@")[0].toLowerCase() : "";
  const payload = tokens.slice(1).join(" ");

  if (command !== "start") {
    await reply(chat.id, helpText(tg));
    return;
  }

  const parsed = parseStartParam(payload);
  if (parsed && parsed.installCode) {
    await handleBotInstallStart(message, tg, parsed);
    return;
  }
  let link = telegramLinkFor(tg.id);
  if (!link && parsed && parsed.ticket) {
    if (parsed.multi) {
      const redeemed = redeemMultiTicket(parsed.ticket);
      if (redeemed) {
        link = linkTelegram(tg, redeemed.user);
        parsed.extIds = redeemed.extIds;
      }
    } else {
      const owner = redeemTicket(parsed.ticket);
      if (owner) link = linkTelegram(tg, owner);
    }
  }
  const user = link ? db.users.find((item) => item.id === link.userId) : null;
  if (!user) {
    if (link) db.telegramLinks = db.telegramLinks.filter((item) => item !== link);
    if (parsed && parsed.pair) {
      await reply(chat.id, [
        telegramGreeting(tg),
        "",
        "This pairing link expired or was already used. Open the setup wizard in TeleForge, make a new link, and press Start again.",
        ...(PUBLIC_URL ? ["", `Open TeleForge: ${PUBLIC_URL}/`] : [])
      ].join("\n"));
      return;
    }
    if (parsed && parsed.multi) {
      await reply(chat.id, [
        telegramGreeting(tg),
        "",
        "This connect link expired or was already used. Open My extensions in TeleForge while signed in, pick the extensions, and press Connect in Telegram again.",
        ...(PUBLIC_URL ? ["", `Open TeleForge: ${PUBLIC_URL}/`] : [])
      ].join("\n"));
      return;
    }
    if (parsed && parsed.extId) {
      await reply(chat.id, [
        telegramGreeting(tg),
        "",
        "To connect this extension, open TeleForge in your browser while signed in, then tap Add again. I will link this Telegram account to your TeleForge account.",
        ...(PUBLIC_URL ? ["", `Open TeleForge: ${PUBLIC_URL}/`] : [])
      ].join("\n"));
      return;
    }
    await reply(chat.id, helpText(tg));
    return;
  }

  if (parsed && parsed.multi) {
    const items = (Array.isArray(parsed.extIds) ? parsed.extIds : []).map((id) => ({ id, name: extensionName(id) })).filter((item) => item.name);
    if (!items.length) {
      await reply(chat.id, `${telegramGreeting(tg)} I could not find those extensions. Open My extensions in TeleForge and try again.`);
      return;
    }
    const newly = [];
    items.forEach((item) => {
      if (connectExtension(user, tg.id, item.id, "bot")) newly.push(item.name);
    });
    await reply(chat.id, [
      `Connected ${items.length} extension${items.length === 1 ? "" : "s"}: ${items.map((item) => item.name).join(", ")}.`,
      "",
      `This Telegram account is linked to your TeleForge account (${user.email}). They are all in My extensions${newly.length ? "" : " (they were already connected)"}.`
    ].join("\n"));
    return;
  }

  if (!parsed || !parsed.extId) {
    await reply(chat.id, [
      `${telegramGreeting(tg)} This Telegram account is linked to TeleForge as ${user.email}.`,
      "",
      "Tap Add on an extension in the store to connect it here."
    ].join("\n"));
    return;
  }

  const name = extensionName(parsed.extId);
  if (!name) {
    await reply(chat.id, `${telegramGreeting(tg)} I could not find that extension. Open TeleForge and tap Add again.`);
    return;
  }

  const newlyConnected = connectExtension(user, tg.id, parsed.extId, "bot");
  if (newlyConnected) {
    await reply(chat.id, [
      `Connected: ${name}.`,
      "",
      `This Telegram account is linked to your TeleForge account (${user.email}). ${name} is now in My extensions.`
    ].join("\n"));
  } else {
    await reply(chat.id, `Already connected: ${name} is on your TeleForge account (${user.email}).`);
  }
}

async function handleTelegramUpdate(update) {
  if (!update || typeof update !== "object") return;
  telegramLastUpdateAt = nowISO();
  if (Number.isFinite(update.update_id)) {
    if (db.telegramUpdates.includes(update.update_id)) return;
    db.telegramUpdates.push(update.update_id);
    if (db.telegramUpdates.length > 300) db.telegramUpdates.splice(0, db.telegramUpdates.length - 300);
    saveDB();
  }
  if (update.callback_query && typeof update.callback_query === "object") {
    try {
      await handleBotCallback(update.callback_query);
    } catch (error) {
      console.warn("Telegram callback failed:", error.message);
      captureServerError(error, { status: 500, context: "telegram-callback" });
    }
    return;
  }
  if (update.message && typeof update.message.text === "string") {
    try {
      await handleBotMessage(update.message);
    } catch (error) {
      console.warn("Telegram update failed:", error.message);
      captureServerError(error, { status: 500, context: "telegram-update" });
    }
  }
}

/* Check the signature Telegram puts on Mini App start data. */
function verifyInitData(initData) {
  if (!initData || !TELEGRAM_BOT_TOKEN) return null;
  let params;
  try {
    params = new URLSearchParams(initData);
  } catch (error) {
    return null;
  }
  const hash = String(params.get("hash") || "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  params.delete("hash");
  const lines = [];
  for (const [key, value] of params) lines.push(`${key}=${value}`);
  lines.sort();
  const secret = crypto.createHmac("sha256", "WebAppData").update(TELEGRAM_BOT_TOKEN).digest();
  const expected = crypto.createHmac("sha256", secret).update(lines.join("\n")).digest("hex");
  if (!safeEqual(expected, hash)) return null;
  const authDate = Number(params.get("auth_date") || 0);
  if (!Number.isFinite(authDate) || Math.abs(Date.now() / 1000 - authDate) > TELEGRAM_INIT_MAX_AGE) return null;
  let user;
  try {
    user = JSON.parse(params.get("user") || "");
  } catch (error) {
    return null;
  }
  if (!user || !user.id) return null;
  return {
    tg: {
      id: String(user.id),
      username: cleanText(user.username || "", 40),
      name: cleanText([user.first_name, user.last_name].filter(Boolean).join(" "), 80)
    },
    startParam: params.get("start_param") || ""
  };
}

async function pollTelegram() {
  if (telegramPolling) return;
  telegramPolling = true;
  await telegramCall("deleteWebhook", { drop_pending_updates: false });
  console.log("Telegram bot: long polling started.");
  let offset = 0;
  while (telegramPolling) {
    const updates = await telegramCall("getUpdates", { offset, timeout: 20, allowed_updates: ["message", "callback_query"] }, 30000);
    if (!Array.isArray(updates)) {
      telegramLastPollError = "Telegram did not answer the update request.";
      await new Promise((resolve) => setTimeout(resolve, 3000));
      continue;
    }
    telegramLastPollAt = nowISO();
    telegramLastPollError = "";
    for (const update of updates) {
      if (update && Number.isFinite(update.update_id)) offset = Math.max(offset, update.update_id + 1);
      await handleTelegramUpdate(update);
    }
  }
}

async function startTelegram() {
  if (!TELEGRAM_BOT_TOKEN) {
    console.log("Telegram bot: off (set TELEGRAM_BOT_TOKEN to turn it on).");
    return;
  }
  if (TELEGRAM_POLLING) {
    pollTelegram();
    return;
  }
  if (!TELEGRAM_WEBHOOK_URL) {
    console.log("Telegram bot: token set, but no webhook URL. Set PUBLIC_URL or TELEGRAM_WEBHOOK_URL, or set TELEGRAM_POLLING=1.");
    return;
  }
  const result = await telegramCall("setWebhook", {
    url: TELEGRAM_WEBHOOK_URL,
    secret_token: webhookSecret(),
    allowed_updates: ["message", "callback_query"]
  });
  if (result) {
    telegramWebhookSetError = "";
    console.log(`Telegram bot: webhook set to ${TELEGRAM_WEBHOOK_URL}`);
  } else {
    telegramWebhookSetError = "Telegram did not accept the webhook at startup. Check the token and the public URL.";
  }
}

/* ---------- Developer tools (scanner, packages, media, activity) ---------- */
const MEDIA_DIR = path.join(DATA_DIR, "media");
const SCAN_CATEGORIES = new Set(["theme", "security", "productivity", "feature", "wallet"]);
const SCAN_TARGETS = new Set(["mobile", "desktop", "both"]);
const SCAN_SEVERITIES = new Set(["low", "medium", "high", "critical"]);
const ACTIVITY_ACTIONS = new Set(["install", "publish", "update", "export"]);
/* TeleForge package categories (from .tfx bundles) mapped onto store listing categories for the activity feed. */
const ACTIVITY_CATEGORY_MAP = { theme: "design", security: "developer", productivity: "productivity", feature: "developer", wallet: "finance" };
const MAX_ACTIVITY = 60;

const MEDIA_RULES = {
  "image/png": {
    ext: "png",
    kind: "image",
    maxBytes: 5 * 1024 * 1024,
    checkMagic: (b) => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a
  },
  "image/jpeg": {
    ext: "jpg",
    kind: "image",
    maxBytes: 5 * 1024 * 1024,
    checkMagic: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
  },
  "image/webp": {
    ext: "webp",
    kind: "image",
    maxBytes: 5 * 1024 * 1024,
    checkMagic: (b) => b.length >= 12 && b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP"
  },
  "image/gif": {
    ext: "gif",
    kind: "image",
    maxBytes: 5 * 1024 * 1024,
    checkMagic: (b) => {
      if (b.length < 6) return false;
      const head = b.subarray(0, 6).toString("ascii");
      return head === "GIF87a" || head === "GIF89a";
    }
  },
  "video/mp4": {
    ext: "mp4",
    kind: "video",
    maxBytes: 15 * 1024 * 1024,
    checkMagic: (b) => b.length >= 12 && b.subarray(4, 8).toString("ascii") === "ftyp"
  },
  "video/webm": {
    ext: "webm",
    kind: "video",
    maxBytes: 15 * 1024 * 1024,
    checkMagic: (b) => b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3
  }
};
const EXT_TO_MIME = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif", mp4: "video/mp4", webm: "video/webm" };
const SAFE_MEDIA_FILE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|gif|mp4|webm)$/;
const MAX_SUBMISSION_MEDIA = 6;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/* Resumable uploads wait here, part by part, until the client finishes or the files get too old. */
const MEDIA_CHUNK_SIZE = 1024 * 1024;
const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
const UPLOAD_TTL_MS = 2 * 60 * 60 * 1000;
const UPLOAD_PART_SLACK = 64 * 1024;
const UPLOAD_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function uploadMetaPath(id) {
  return path.join(UPLOAD_DIR, `${id}.json`);
}

function uploadPartPath(id) {
  return path.join(UPLOAD_DIR, `${id}.part`);
}

function readUploadMeta(id) {
  if (!UPLOAD_ID_RE.test(String(id || ""))) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(uploadMetaPath(id), "utf8"));
    return isPlainObject(meta) ? meta : null;
  } catch (error) {
    return null;
  }
}

function removeUpload(id) {
  for (const file of [uploadMetaPath(id), uploadPartPath(id)]) {
    try { fs.unlinkSync(file); } catch (error) { /* Already gone. */ }
  }
}

function cleanupStaleUploads() {
  let names = [];
  try { names = fs.readdirSync(UPLOAD_DIR); } catch (error) { return; }
  const cutoff = Date.now() - UPLOAD_TTL_MS;
  const seen = new Set();
  for (const name of names) {
    const id = name.replace(/\.(part|json)$/, "");
    if (!UPLOAD_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    try {
      if (fs.statSync(uploadMetaPath(id)).mtimeMs >= cutoff) continue;
    } catch (error) { /* No meta: remove what is left. */ }
    removeUpload(id);
  }
}
cleanupStaleUploads();

/* Upload storage limits: every account has its own cap, and all uploads share one server disk cap. */
const MEDIA_ACCOUNT_MAX_FILES = 30;
const MEDIA_ACCOUNT_MAX_BYTES = 100 * 1024 * 1024;
const MEDIA_DISK_MAX_BYTES = 500 * 1024 * 1024;

function diskMediaFiles() {
  let names = [];
  try { names = fs.readdirSync(MEDIA_DIR); } catch (error) { return []; }
  const files = [];
  for (const name of names) {
    if (!SAFE_MEDIA_FILE_RE.test(name)) continue;
    try {
      const stats = fs.statSync(path.join(MEDIA_DIR, name));
      if (stats.isFile()) files.push({ filename: name, size: stats.size, mtimeMs: stats.mtimeMs });
    } catch (error) { /* Skip a file that vanished. */ }
  }
  return files;
}

/* Rolling backups of uploaded media live in data/backups/media/. Each snapshot is a folder of hard links to the files in data/media/, so keeping 20 snapshots costs little extra disk space. When a file is replaced or removed, older snapshots still hold its bytes. */
const MEDIA_BACKUP_DIR = path.join(BACKUP_DIR, "media");
const MEDIA_BACKUP_KEEP = 20;
/* Like the database backups, take at most one snapshot per interval so the 20 snapshots cover real time. */
const MEDIA_BACKUP_MIN_INTERVAL_MS = 5 * 60 * 1000;

function listMediaBackupDirs() {
  try {
    return fs.readdirSync(MEDIA_BACKUP_DIR)
      .filter((name) => /^media-/.test(name) && fs.statSync(path.join(MEDIA_BACKUP_DIR, name)).isDirectory())
      .sort().reverse();
  } catch (error) {
    return [];
  }
}

function pruneMediaBackups() {
  listMediaBackupDirs().slice(MEDIA_BACKUP_KEEP).forEach((name) => {
    try { fs.rmSync(path.join(MEDIA_BACKUP_DIR, name), { recursive: true, force: true }); } catch (error) {}
  });
}

/* True when the newest media snapshot is old enough to write another one. */
function mediaBackupDue() {
  const names = listMediaBackupDirs();
  if (!names.length) return true;
  try {
    return Date.now() - fs.statSync(path.join(MEDIA_BACKUP_DIR, names[0])).mtimeMs >= MEDIA_BACKUP_MIN_INTERVAL_MS;
  } catch (error) {
    return true;
  }
}

/* Keep the current media files in a new snapshot folder. Hard links are used first; a copy is the fallback. */
function snapshotMedia({ force = false } = {}) {
  const files = diskMediaFiles();
  if (!files.length) return null;
  if (!force && !mediaBackupDue()) return null;
  fs.mkdirSync(MEDIA_BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:.]/g, "");
  let seq = 0;
  let name = "";
  do {
    seq += 1;
    name = `media-${stamp}-${String(seq).padStart(3, "0")}`;
  } while (fs.existsSync(path.join(MEDIA_BACKUP_DIR, name)));
  const temp = path.join(MEDIA_BACKUP_DIR, `.${name}.tmp`);
  fs.rmSync(temp, { recursive: true, force: true });
  fs.mkdirSync(temp, { recursive: true });
  try {
    for (const file of files) {
      const from = path.join(MEDIA_DIR, file.filename);
      const to = path.join(temp, file.filename);
      try { fs.linkSync(from, to); } catch (error) { fs.copyFileSync(from, to); }
    }
    fs.renameSync(temp, path.join(MEDIA_BACKUP_DIR, name));
  } catch (error) {
    fs.rmSync(temp, { recursive: true, force: true });
    throw error;
  }
  pruneMediaBackups();
  return name;
}

function trySnapshotMedia(options) {
  try { return snapshotMedia(options); } catch (error) { console.warn("Could not write a rolling media backup:", error.message); return null; }
}

/* Remove media files from the live folder and every rolling snapshot, so deleted uploads do not stay on disk. */
function removeMediaFiles(filenames) {
  for (const filename of filenames) {
    if (!filename || path.basename(filename) !== filename) continue;
    try { fs.rmSync(path.join(MEDIA_DIR, filename), { force: true }); } catch (error) {}
    for (const dir of listMediaBackupDirs()) {
      try { fs.rmSync(path.join(MEDIA_BACKUP_DIR, dir, filename), { force: true }); } catch (error) {}
    }
  }
}

function mediaBackupInfo() {
  const names = listMediaBackupDirs();
  let latestAt = null;
  let files = 0;
  if (names.length) {
    try {
      latestAt = fs.statSync(path.join(MEDIA_BACKUP_DIR, names[0])).mtime.toISOString();
      files = fs.readdirSync(path.join(MEDIA_BACKUP_DIR, names[0])).filter((name) => SAFE_MEDIA_FILE_RE.test(name)).length;
    } catch (error) { latestAt = null; files = 0; }
  }
  return { count: names.length, keep: MEDIA_BACKUP_KEEP, latestAt, files };
}

/* Copy a missing media file back from the newest snapshot that holds it. Returns true when it was recovered. */
function restoreMediaFileFromBackups(filename) {
  if (!SAFE_MEDIA_FILE_RE.test(String(filename || ""))) return false;
  const target = path.resolve(MEDIA_DIR, filename);
  if (!target.startsWith(MEDIA_DIR + path.sep)) return false;
  if (fs.existsSync(target)) return false;
  const rule = MEDIA_RULES[EXT_TO_MIME[filename.split(".").pop()]];
  if (!rule) return false;
  for (const name of listMediaBackupDirs()) {
    const source = path.join(MEDIA_BACKUP_DIR, name, filename);
    try {
      if (!fs.statSync(source).isFile()) continue;
      fs.mkdirSync(MEDIA_DIR, { recursive: true });
      const staging = path.join(MEDIA_DIR, `.recover-${crypto.randomUUID()}.tmp`);
      fs.copyFileSync(source, staging);
      const handle = fs.openSync(staging, "r");
      const head = Buffer.alloc(16, 0);
      try { fs.readSync(handle, head, 0, 16, 0); } finally { fs.closeSync(handle); }
      if (!rule.checkMagic(head)) { fs.rmSync(staging, { force: true }); continue; }
      fs.renameSync(staging, target);
      console.log(`Recovered data/media/${filename} from media backup ${name}.`);
      return true;
    } catch (error) { /* Try an older snapshot. */ }
  }
  return false;
}

/* Files the database still points to but that are missing from disk come back from the newest backup that has them. */
function recoverMissingMedia() {
  const wanted = new Set();
  const addMediaList = (list) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      const raw = typeof item === "string" ? item : (isPlainObject(item) && typeof item.url === "string" ? item.url : "");
      let filename = raw.trim();
      if (filename.startsWith("/api/media/")) filename = filename.slice("/api/media/".length);
      if (SAFE_MEDIA_FILE_RE.test(filename)) wanted.add(filename);
    }
  };
  addMediaList((Array.isArray(db.media) ? db.media : []).map((row) => (isPlainObject(row) && typeof row.filename === "string" ? `/api/media/${row.filename}` : "")));
  for (const list of [db.published, db.submissions, db.showcaseRequests, db.takenDown]) {
    for (const row of Array.isArray(list) ? list : []) {
      if (isPlainObject(row)) addMediaList(row.media);
    }
  }
  let recovered = 0;
  for (const filename of wanted) {
    if (restoreMediaFileFromBackups(filename)) recovered += 1;
  }
  if (recovered) console.log(`Recovered ${recovered} media file${recovered === 1 ? "" : "s"} from data/backups/media/.`);
  return recovered;
}

/* Bytes and file count kept by one account. Files count only while they are on disk. */
function accountMediaUsage(userId) {
  const onDisk = new Map(diskMediaFiles().map((file) => [file.filename, file]));
  const seen = new Set();
  let files = 0;
  let bytes = 0;
  for (const record of Array.isArray(db.media) ? db.media : []) {
    if (!isPlainObject(record) || record.userId !== userId || seen.has(record.filename)) continue;
    const file = onDisk.get(record.filename);
    if (!file) continue;
    seen.add(record.filename);
    files += 1;
    bytes += file.size;
  }
  return { files, bytes };
}

/* Open resumable uploads keep their declared size reserved until they finish, fail, or get too old. */
function pendingUploadUsage(excludeId = "") {
  const usage = { bytes: 0, byUser: new Map() };
  let names = [];
  try { names = fs.readdirSync(UPLOAD_DIR); } catch (error) { return usage; }
  const seen = new Set();
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -5);
    if (id === excludeId || !UPLOAD_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    const meta = readUploadMeta(id);
    if (!meta || typeof meta.userId !== "string" || !Number.isInteger(meta.size) || meta.size <= 0) continue;
    try {
      if (!fs.statSync(uploadPartPath(id)).isFile()) continue;
    } catch (error) { continue; }
    usage.bytes += meta.size;
    const mine = usage.byUser.get(meta.userId) || { files: 0, bytes: 0 };
    mine.files += 1;
    mine.bytes += meta.size;
    usage.byUser.set(meta.userId, mine);
  }
  return usage;
}

/* Refuse an upload before any new bytes reach the disk when it would pass the account or server limit. */
function assertMediaUploadAllowed(userId, size, excludeUploadId = "") {
  cleanupStaleUploads();
  const account = accountMediaUsage(userId);
  const pending = pendingUploadUsage(excludeUploadId);
  const mine = pending.byUser.get(userId) || { files: 0, bytes: 0 };
  if (account.files + mine.files + 1 > MEDIA_ACCOUNT_MAX_FILES) {
    throw fail(403, `This account reached its limit of ${MEDIA_ACCOUNT_MAX_FILES} uploaded files.`);
  }
  if (account.bytes + mine.bytes + size > MEDIA_ACCOUNT_MAX_BYTES) {
    throw fail(403, `This account reached its limit of ${Math.round(MEDIA_ACCOUNT_MAX_BYTES / (1024 * 1024))} MB of uploaded files.`);
  }
  const diskBytes = diskMediaFiles().reduce((sum, file) => sum + file.size, 0);
  if (diskBytes + pending.bytes + size > MEDIA_DISK_MAX_BYTES) {
    const error = fail(507, "The server upload storage is full right now. Try again later.");
    error.safe = true;
    throw error;
  }
}

function recordMediaFile(userId, filename, size, mimeType, kind) {
  if (!Array.isArray(db.media)) db.media = [];
  db.media.push({ filename, userId, size, mimeType, kind, createdAt: nowISO() });
  saveDB();
  trySnapshotMedia();
}

/* Keep db.media in step with the files on disk: drop missing files and add files with no record. Files with no record count for the server cap only. */
function reconcileMediaRecords({ save = true } = {}) {
  const files = diskMediaFiles();
  const onDisk = new Map(files.map((file) => [file.filename, file]));
  const seen = new Set();
  const keep = [];
  let changed = false;
  for (const record of Array.isArray(db.media) ? db.media : []) {
    const file = isPlainObject(record) && typeof record.filename === "string" ? onDisk.get(record.filename) : null;
    if (!file || seen.has(record.filename)) {
      changed = true;
      continue;
    }
    seen.add(record.filename);
    const mimeType = EXT_TO_MIME[record.filename.split(".").pop()] || "";
    keep.push({
      filename: record.filename,
      userId: typeof record.userId === "string" ? record.userId : "",
      size: file.size,
      mimeType,
      kind: mimeType.startsWith("video/") ? "video" : "image",
      createdAt: typeof record.createdAt === "string" ? record.createdAt : new Date(file.mtimeMs).toISOString()
    });
  }
  for (const file of files) {
    if (seen.has(file.filename)) continue;
    const mimeType = EXT_TO_MIME[file.filename.split(".").pop()] || "";
    keep.push({
      filename: file.filename,
      userId: "",
      size: file.size,
      mimeType,
      kind: mimeType.startsWith("video/") ? "video" : "image",
      createdAt: new Date(file.mtimeMs).toISOString()
    });
    changed = true;
  }
  if (changed || !Array.isArray(db.media)) {
    db.media = keep;
    if (save) saveDB();
  }
}
/* Bring back missing files first, then keep a snapshot from the first start, like the first database backup. */
recoverMissingMedia();
trySnapshotMedia({ force: true });
reconcileMediaRecords();

/* ---------- Full store backup archive (database + uploaded media) ---------- */
const BACKUP_DB_ENTRY = "db.json";
const BACKUP_MEDIA_PREFIX = "media/";
const BACKUP_ARCHIVE_LIMIT = MEDIA_DISK_MAX_BYTES + 32 * 1024 * 1024;
const TAR_BLOCK = 512;

function tarOctal(value, length) {
  const digits = Math.max(0, Math.floor(Number(value) || 0)).toString(8).padStart(length - 1, "0");
  return `${digits.slice(-(length - 1))}\0`;
}

function tarHeader(name, size, mtimeMs) {
  const raw = Buffer.from(String(name), "utf8");
  if (!raw.length || raw.length > 100) throw new Error("Backup entry name is too long.");
  const header = Buffer.alloc(TAR_BLOCK, 0);
  raw.copy(header, 0);
  header.write(tarOctal(0o644, 8), 100, 8, "ascii");
  header.write(tarOctal(0, 8), 108, 8, "ascii");
  header.write(tarOctal(0, 8), 116, 8, "ascii");
  header.write(tarOctal(size, 12), 124, 12, "ascii");
  header.write(tarOctal(Math.floor((Number(mtimeMs) || Date.now()) / 1000), 12), 136, 12, "ascii");
  header.fill(0x20, 148, 156);
  header.write("0", 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let sum = 0;
  for (let i = 0; i < TAR_BLOCK; i += 1) sum += header[i];
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return header;
}

function backupArchiveEntries() {
  const dbText = JSON.stringify(db);
  const entries = [{ name: BACKUP_DB_ENTRY, size: Buffer.byteLength(dbText), mtimeMs: Date.now(), buffer: Buffer.from(dbText, "utf8") }];
  for (const file of diskMediaFiles().sort((a, b) => a.filename.localeCompare(b.filename))) {
    entries.push({ name: `${BACKUP_MEDIA_PREFIX}${file.filename}`, size: file.size, mtimeMs: file.mtimeMs, filePath: path.join(MEDIA_DIR, file.filename) });
  }
  return entries;
}

function backupArchiveSize(entries) {
  return entries.reduce((sum, entry) => sum + TAR_BLOCK + Math.ceil(entry.size / TAR_BLOCK) * TAR_BLOCK, 0) + TAR_BLOCK * 2;
}

async function* backupArchiveChunks(entries) {
  for (const entry of entries) {
    yield tarHeader(entry.name, entry.size, entry.mtimeMs);
    if (entry.buffer) yield entry.buffer;
    else {
      for await (const chunk of fs.createReadStream(entry.filePath)) yield chunk;
    }
    const pad = (TAR_BLOCK - (entry.size % TAR_BLOCK)) % TAR_BLOCK;
    if (pad) yield Buffer.alloc(pad, 0);
  }
  yield Buffer.alloc(TAR_BLOCK * 2, 0);
}

function parseTarOctal(buffer, start, length) {
  const text = buffer.subarray(start, start + length).toString("ascii").replace(/\0.*$/, "").trim();
  return /^[0-7]+$/.test(text) ? parseInt(text, 8) : NaN;
}

function readTarName(buffer) {
  const name = buffer.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
  if (buffer.subarray(257, 262).toString("ascii") === "ustar") {
    const prefix = buffer.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    if (prefix) return `${prefix}/${name}`;
  }
  return name;
}

async function readArchiveRange(handle, start, size) {
  const buffer = Buffer.alloc(size);
  let read = 0;
  while (read < size) {
    const { bytesRead } = await handle.read(buffer, read, size - read, start + read);
    if (bytesRead <= 0) throw fail(400, "The backup archive is damaged.");
    read += bytesRead;
  }
  return buffer;
}

async function copyArchiveRange(handle, start, size, targetPath) {
  const out = await fs.promises.open(targetPath, "wx");
  const buffer = Buffer.alloc(1024 * 1024);
  let left = size;
  let position = start;
  try {
    while (left > 0) {
      const chunkSize = Math.min(buffer.length, left);
      const { bytesRead } = await handle.read(buffer, 0, chunkSize, position);
      if (bytesRead <= 0) throw fail(400, "The backup archive is damaged.");
      await out.write(buffer, 0, bytesRead);
      position += bytesRead;
      left -= bytesRead;
    }
  } finally {
    await out.close().catch(() => {});
  }
}

async function saveArchiveUpload(req, targetPath, maxBytes) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  let size = 0;
  const limiter = new Transform({
    transform(chunk, encoding, callback) {
      size += chunk.length;
      if (size > maxBytes) {
        callback(fail(413, `The backup archive is too large. The limit is ${Math.round(maxBytes / (1024 * 1024))} MB.`));
        return;
      }
      callback(null, chunk);
    }
  });
  try {
    await pipeline(req, limiter, fs.createWriteStream(targetPath, { flags: "wx" }));
  } catch (error) {
    await fs.promises.unlink(targetPath).catch(() => {});
    throw error;
  }
  return size;
}

async function extractBackupArchive(archivePath, workDir) {
  const handle = await fs.promises.open(archivePath, "r");
  const stats = await handle.stat();
  const media = [];
  const seen = new Set();
  let dbRaw = null;
  let mediaBytes = 0;
  let pos = 0;
  try {
    while (pos + TAR_BLOCK <= stats.size) {
      const header = await readArchiveRange(handle, pos, TAR_BLOCK);
      pos += TAR_BLOCK;
      if (header.every((byte) => byte === 0)) break;
      const storedSum = parseTarOctal(header, 148, 8);
      let sum = 0;
      for (let i = 0; i < TAR_BLOCK; i += 1) sum += i >= 148 && i < 156 ? 0x20 : header[i];
      if (!Number.isFinite(storedSum) || storedSum !== sum) throw fail(400, "The backup archive is damaged.");
      const name = readTarName(header);
      const size = parseTarOctal(header, 124, 12);
      const type = String.fromCharCode(header[156] || 0x30);
      if (!Number.isFinite(size) || size < 0) throw fail(400, "The backup archive is damaged.");
      const dataStart = pos;
      const padded = Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
      if (dataStart + padded > stats.size) throw fail(400, "The backup archive is damaged.");
      if (type !== "0" && type !== "\0") throw fail(400, "The backup archive contains an unsupported entry type.");
      if (name === BACKUP_DB_ENTRY) {
        if (dbRaw) throw fail(400, "The backup archive has more than one database file.");
        if (size > RESTORE_BODY_LIMIT) throw fail(413, "The database inside the backup archive is too large.");
        const buffer = await readArchiveRange(handle, dataStart, size);
        try {
          dbRaw = JSON.parse(buffer.toString("utf8"));
        } catch (error) {
          throw fail(400, "The database inside the backup archive is damaged.");
        }
      } else if (name.startsWith(BACKUP_MEDIA_PREFIX)) {
        const filename = name.slice(BACKUP_MEDIA_PREFIX.length);
        if (!SAFE_MEDIA_FILE_RE.test(filename)) throw fail(400, "The backup archive contains an invalid media file name.");
        if (seen.has(filename)) throw fail(400, "The backup archive has duplicate media files.");
        seen.add(filename);
        if (size <= 0) throw fail(400, "The backup archive contains an empty media file.");
        mediaBytes += size;
        if (mediaBytes > MEDIA_DISK_MAX_BYTES) throw fail(413, "The media files in this backup are larger than the server upload storage limit.");
        const mediaDir = path.join(workDir, "media");
        fs.mkdirSync(mediaDir, { recursive: true });
        const targetPath = path.join(mediaDir, filename);
        await copyArchiveRange(handle, dataStart, size, targetPath);
        const rule = MEDIA_RULES[EXT_TO_MIME[filename.split(".").pop()]];
        const head = Buffer.alloc(16, 0);
        const readHandle = await fs.promises.open(targetPath, "r");
        try {
          await readHandle.read(head, 0, 16, 0);
        } finally {
          await readHandle.close().catch(() => {});
        }
        if (!rule || !rule.checkMagic(head)) throw fail(400, "The backup archive contains a damaged or unsupported media file.");
        media.push({ filename, path: targetPath, size });
      } else {
        throw fail(400, "The backup archive contains an unexpected file.");
      }
      pos = dataStart + padded;
    }
  } finally {
    await handle.close().catch(() => {});
  }
  if (!dbRaw) throw fail(400, "This archive is not a TeleForge backup: it has no database file.");
  return { raw: dbRaw, media };
}

function applyRestoredMedia(entries) {
  if (!entries.length) return 0;
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  /* Keep the files that are about to be replaced in a media backup first. */
  if (entries.some((entry) => fs.existsSync(path.resolve(MEDIA_DIR, entry.filename)))) trySnapshotMedia({ force: true });
  let count = 0;
  for (const entry of entries) {
    const target = path.resolve(MEDIA_DIR, entry.filename);
    if (!target.startsWith(MEDIA_DIR + path.sep)) throw fail(400, "Invalid media file name in the backup archive.");
    try {
      fs.renameSync(entry.path, target);
    } catch (error) {
      const staging = path.join(MEDIA_DIR, `.restore-${crypto.randomUUID()}.tmp`);
      fs.copyFileSync(entry.path, staging);
      fs.rmSync(target, { force: true });
      fs.renameSync(staging, target);
      fs.rmSync(entry.path, { force: true });
    }
    count += 1;
  }
  return count;
}

function safeHexEqual(a, b) {
  if (!/^[a-f0-9]{64}$/i.test(String(a)) || !/^[a-f0-9]{64}$/i.test(String(b))) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/* The signing key comes from env, or from a random key kept in db.json so old signatures still verify after a restart. */
function signingSecret() {
  if (PACKAGE_SIGNING_SECRET) return PACKAGE_SIGNING_SECRET;
  if (!db.signingKey) {
    db.signingKey = crypto.randomBytes(32).toString("hex");
    saveDB();
  }
  return db.signingKey;
}

function computeCanonicalDigest(manifestJson, sourceCode) {
  return crypto.createHash("sha256").update(String(manifestJson).trim()).update("\n---TELEFORGE---\n").update(String(sourceCode).trim()).digest("hex");
}

function signDigest(id, version, sha256, securityStatus) {
  return crypto.createHmac("sha256", signingSecret()).update(`${id}|${version}|${sha256}|${securityStatus}`).digest("hex");
}

function sanitizeThemeTokens(raw) {
  if (!raw || typeof raw !== "object") return undefined;
  const pickHex = (value, fallback) => (typeof value === "string" && HEX_COLOR_RE.test(value.trim()) ? value.trim() : fallback);
  return {
    label: typeof raw.label === "string" ? raw.label.replace(/[\r\n]/g, " ").slice(0, 64) : "Custom Theme",
    wallpaper: pickHex(raw.wallpaper, "#0B0F17"),
    surface: pickHex(raw.surface, "#111826"),
    incomingBubble: pickHex(raw.incomingBubble, "#1A2333"),
    outgoingBubble: pickHex(raw.outgoingBubble, "#174263"),
    accent: pickHex(raw.accent, "#2AABEE"),
    textPrimary: pickHex(raw.textPrimary, "#EEF2F7"),
    textMuted: pickHex(raw.textMuted, "#8B96AB")
  };
}

/* Site activity feed: public facts only, no names or emails. */
function pushActivity(event, { persist = true } = {}) {
  db.activity.unshift({ ...event, id: `act-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`, timestamp: Date.now() });
  if (db.activity.length > MAX_ACTIVITY) db.activity.length = MAX_ACTIVITY;
  if (persist) saveDB();
}

function cleanActivity(body) {
  const extensionId = String(body.extensionId || "").trim();
  const extensionName = cleanText(body.extensionName, 64);
  const category = String(body.category || "").trim().toLowerCase();
  const worksIn = cleanText(body.worksIn, 20);
  const version = cleanText(body.version, 24) || "1.0.0";
  const action = String(body.action || "").trim().toLowerCase();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(extensionId) || !extensionName) return null;
  if (!ACTIVITY_ACTIONS.has(action) || !CATEGORY_IDS.includes(category) || !WORKS_IN.includes(worksIn)) return null;
  return { extensionId, extensionName, category, worksIn, version, action };
}

function stripCodeFence(value) {
  const text = String(value || "").trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  return match ? match[1] : text;
}

/* Optional AI code audit with the Gemini REST API. Skipped when GEMINI_API_KEY is empty. */
async function runAiAudit({ targetName, category, manifestJson, sourceCode, ruleFindings }) {
  const prompt = [
    `Extension Name: ${targetName}`,
    `Declared Category: ${category}`,
    `Manifest JSON:\n${manifestJson.slice(0, 8000)}`,
    `Entry Source Code:\n${sourceCode.slice(0, 16000)}`,
    `Stage 1 Rule Hits (${ruleFindings.length}):\n${JSON.stringify(ruleFindings.map((f) => ({ ruleId: f.ruleId, title: f.title, severity: f.severity, lineHint: f.lineHint })), null, 2)}`
  ].join("\n\n");
  const response = await fetch(`${GEMINI_API_BASE}/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{
          text: "You are a strict application security auditor protecting Telegram users from malware, session stealers, clipboard hijackers, crypto drainers, supply-chain droppers, and over-privileged extensions. Analyze semantic intent, privilege creep, hidden social engineering, Trojan Unicode tricks, and privacy exposure beyond regex rules. Keep summaries concise (1-2 sentences) and provide concrete remediation steps. Answer with JSON only in this shape: {\"summary\": string, \"findings\": [{\"title\": string, \"severity\": \"low\"|\"medium\"|\"high\"|\"critical\", \"category\": string, \"lineHint\": string, \"explanation\": string, \"remediation\": string}], \"remediation\": [string]}."
        }]
      },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.1, responseMimeType: "application/json" }
    }),
    signal: AbortSignal.timeout(45000)
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new Error((data && data.error && data.error.message) || `Gemini API answered with status ${response.status}.`);
  }
  const parts = data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
  const text = Array.isArray(parts) ? parts.map((part) => (part && typeof part.text === "string" ? part.text : "")).join("").trim() : "";
  if (!text) throw new Error("AI audit returned an empty response.");
  const parsed = JSON.parse(stripCodeFence(text));
  if (!parsed || typeof parsed !== "object") throw new Error("AI audit returned an unexpected answer.");
  const findings = Array.isArray(parsed.findings)
    ? parsed.findings.slice(0, 8).map((item, index) => ({
      id: `AI-${index + 1}`,
      source: "ai",
      title: cleanText(item && item.title || "Semantic finding", 120),
      severity: item && SCAN_SEVERITIES.has(item.severity) ? item.severity : "medium",
      category: cleanText(item && item.category || "Logic Review", 60),
      ...(item && item.lineHint ? { lineHint: cleanText(item.lineHint, 40) } : {}),
      explanation: cleanText(item && item.explanation, 400),
      remediation: cleanText(item && item.remediation, 300)
    }))
    : [];
  const remediation = Array.isArray(parsed.remediation)
    ? parsed.remediation.filter((item) => typeof item === "string").slice(0, 5).map((item) => cleanText(item, 300))
    : [];
  return { summary: cleanText(parsed.summary, 950), findings, remediation };
}

/* ---------- Reviewer invite email ---------- */
function reviewerInviteEmail({ name, inviterName, link }) {
  const who = inviterName || "A store reviewer";
  const hi = name ? `Hi ${name},` : "Hi there,";
  const days = Math.round(INVITE_TTL_MS / (24 * 60 * 60 * 1000));
  const text = [
    hi,
    "",
    `${who} invited you to be a reviewer on TeleForge. Reviewers open the admin panel, check new listings, and help run the store.`,
    "",
    "Open this link to choose your name and password:",
    link,
    "",
    `The link works once and expires in ${days} days. After you join, you can sign in with your email and password.`,
    "",
    "If you were not expecting this, ignore this email. No account is made without the link."
  ].join("\n");
  const html = [
    "<!doctype html><html><body style=\"margin:0;padding:24px;background:#f6f8fb;font-family:Arial,Helvetica,sans-serif;color:#0c1b2c;\">",
    "<div style=\"max-width:520px;margin:0 auto;background:#ffffff;border-radius:16px;padding:28px;border:1px solid #e2e9f1;\">",
    `<p style=\"margin:0 0 12px;font-size:16px;\">${escapeHTML(hi)}</p>`,
    `<p style=\"margin:0 0 16px;font-size:15px;line-height:1.5;\">${escapeHTML(who)} invited you to be a reviewer on TeleForge. Reviewers open the admin panel, check new listings, and help run the store.</p>`,
    `<p style=\"margin:0 0 20px;\"><a href=\"${escapeHTML(link)}\" style=\"display:inline-block;padding:12px 20px;border-radius:999px;background:#1c8fd6;color:#ffffff;font-weight:bold;text-decoration:none;\">Join as a reviewer</a></p>`,
    `<p style=\"margin:0 0 12px;font-size:13px;line-height:1.5;color:#4a5b6e;\">Or copy this link into your browser:<br><span style=\"word-break:break-all;\">${escapeHTML(link)}</span></p>`,
    `<p style=\"margin:0 0 12px;font-size:13px;line-height:1.5;color:#4a5b6e;\">The link works once and expires in ${days} days. After you join, you can sign in with your email and password.</p>`,
    "<p style=\"margin:0;font-size:13px;line-height:1.5;color:#4a5b6e;\">If you were not expecting this, ignore this email. No account is made without the link.</p>",
    "</div></body></html>"
  ].join("");
  return { subject: "You are invited to review on TeleForge", text, html };
}

/* ---------- Password reset email ---------- */
function resetEmail(user, link) {
  const name = user.name || "there";
  const minutes = Math.round(RESET_TTL_MS / 60000);
  const text = [
    `Hi ${name},`,
    "",
    "We received a request to reset the password for your TeleForge account.",
    "",
    "Open this link to choose a new password:",
    link,
    "",
    `The link works once and expires in ${minutes} minutes. After you set a new password, other signed-in devices are signed out.`,
    "",
    "If you did not ask for this, ignore this email. Your password does not change."
  ].join("\n");
  const html = [
    "<!doctype html><html><body style=\"margin:0;padding:24px;background:#f6f8fb;font-family:Arial,Helvetica,sans-serif;color:#0c1b2c;\">",
    "<div style=\"max-width:520px;margin:0 auto;background:#ffffff;border-radius:16px;padding:28px;border:1px solid #e2e9f1;\">",
    `<p style=\"margin:0 0 12px;font-size:16px;\">Hi ${escapeHTML(name)},</p>`,
    "<p style=\"margin:0 0 16px;font-size:15px;line-height:1.5;\">We received a request to reset the password for your TeleForge account.</p>",
    `<p style=\"margin:0 0 20px;\"><a href=\"${escapeHTML(link)}\" style=\"display:inline-block;padding:12px 20px;border-radius:999px;background:#1c8fd6;color:#ffffff;font-weight:bold;text-decoration:none;\">Choose a new password</a></p>`,
    `<p style=\"margin:0 0 12px;font-size:13px;line-height:1.5;color:#4a5b6e;\">Or copy this link into your browser:<br><span style=\"word-break:break-all;\">${escapeHTML(link)}</span></p>`,
    `<p style=\"margin:0 0 12px;font-size:13px;line-height:1.5;color:#4a5b6e;\">The link works once and expires in ${minutes} minutes. After you set a new password, other signed-in devices are signed out.</p>`,
    "<p style=\"margin:0;font-size:13px;line-height:1.5;color:#4a5b6e;\">If you did not ask for this, ignore this email. Your password does not change.</p>",
    "</div></body></html>"
  ].join("");
  return { text, html };
}

/* ---------- Email verification ---------- */
/* ---------- Reviewer sign-in codes ---------- */
function maskEmail(email) {
  const value = String(email || "");
  const at = value.indexOf("@");
  if (at <= 0) return value ? "***" : "";
  return `${value[0]}***${value.slice(at)}`;
}

function hashCode(code, salt) {
  return crypto.scryptSync(String(code), String(salt), 32).toString("hex");
}

function pruneReviewerLogins(now = Date.now()) {
  const rows = Array.isArray(db.reviewerLogins) ? db.reviewerLogins : [];
  const live = rows.filter((row) => row && row.expiresAt > now);
  if (live.length !== rows.length) {
    db.reviewerLogins = live;
    return true;
  }
  return false;
}

function reviewerCodeEmail(user, code) {
  const name = user.name || "there";
  const minutes = Math.round(REVIEWER_CODE_TTL_MS / 60000);
  const text = [
    `Hi ${name},`,
    "",
    "Your TeleForge reviewer sign-in code is:",
    "",
    code,
    "",
    `Enter this code to finish signing in. It works once and expires in ${minutes} minutes.`,
    "",
    "If you did not try to sign in, change your password now and tell the other reviewers."
  ].join("\n");
  return { subject: "Your TeleForge reviewer sign-in code", text };
}

/* Send the code by email. Without MAIL_HOST, write it to the server log so self-hosted stores still work. */
async function deliverReviewerCode(req, user, code) {
  const masked = maskEmail(user.email);
  if (mailConfigured()) {
    const mail = reviewerCodeEmail(user, code);
    queueMail(mailMessageFor(user, mail.subject, mail.text), "Reviewer sign-in code email");
    return {
      delivery: "email",
      maskedEmail: masked,
      message: `We sent a one-time code to ${masked}. Enter it to finish signing in.`
    };
  }
  console.log(`Reviewer sign-in code for ${user.email}: ${code}`);
  console.warn("MAIL_HOST is not set. The reviewer sign-in code was written to the server log only.");
  return {
    delivery: "log",
    maskedEmail: masked,
    message: "Email is not set up on this server, so the one-time code was written to the server log. Enter it to finish signing in."
  };
}

/* First step for a reviewer: store a hashed one-time code and send it. No session is made yet. */
async function startReviewerChallenge(req, user, timezone) {
  const now = Date.now();
  pruneReviewerLogins(now);
  const rows = Array.isArray(db.reviewerLogins) ? db.reviewerLogins : (db.reviewerLogins = []);
  const challenge = crypto.randomBytes(32).toString("base64url");
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  const salt = crypto.randomBytes(16).toString("hex");
  const row = {
    id: newId("rlg"),
    userId: user.id,
    challengeHash: sha256(challenge),
    codeSalt: salt,
    codeHash: hashCode(code, salt),
    createdAt: new Date(now).toISOString(),
    expiresAt: now + REVIEWER_CODE_TTL_MS,
    attempts: 0,
    device: describeDevice(req),
    place: sessionPlace(req),
    timezone: cleanText(timezone, 60)
  };
  rows.push(row);
  /* Keep the newest five pending sign-ins per reviewer, so a code request cannot grow the file. */
  const mine = rows
    .filter((item) => item && item.userId === user.id)
    .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
  while (mine.length > 5) {
    const old = mine.shift();
    const index = rows.indexOf(old);
    if (index >= 0) rows.splice(index, 1);
  }
  if (rows.length > 500) rows.splice(0, rows.length - 500);
  saveDB();
  let delivery;
  try {
    delivery = await deliverReviewerCode(req, user, code);
  } catch (error) {
    db.reviewerLogins = rows.filter((item) => item !== row);
    saveDB();
    throw error;
  }
  return {
    secondStep: "email",
    challenge,
    ...delivery,
    expiresAt: new Date(row.expiresAt).toISOString()
  };
}

async function resendReviewerChallenge(req, row) {
  const user = db.users.find((item) => item.id === row.userId);
  if (!user || user.suspended || !isVerified(user) || user.role !== "admin") {
    const failure = fail(400, "This sign-in has expired. Sign in again to get a new code.");
    failure.code = "login_expired";
    throw failure;
  }
  const now = Date.now();
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  const salt = crypto.randomBytes(16).toString("hex");
  row.kind = "email";
  row.codeSalt = salt;
  row.codeHash = hashCode(code, salt);
  row.attempts = 0;
  row.createdAt = new Date(now).toISOString();
  row.expiresAt = now + REVIEWER_CODE_TTL_MS;
  saveDB();
  const delivery = await deliverReviewerCode(req, user, code);
  return {
    secondStep: "email",
    ...delivery,
    expiresAt: new Date(row.expiresAt).toISOString()
  };
}

/* ---------- Passkeys (WebAuthn) for reviewers ---------- */
const PASSKEY_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const webauthnChallenges = new Map();

function webauthnConfig(req) {
  const origin = requestOrigin(req) || siteBaseURL(req) || `http://localhost:${PORT}`;
  let host = "";
  try { host = new URL(origin).hostname; } catch (error) { host = ""; }
  const rpId = cleanText(process.env.WEBAUTHN_RP_ID || host, 120).toLowerCase();
  return { origin, rpId };
}

function passkeysForUser(userId) {
  return (Array.isArray(db.passkeys) ? db.passkeys : []).filter((row) => row && row.userId === userId);
}

function publicPasskey(row) {
  return {
    id: row.id,
    label: row.label || "Passkey",
    createdAt: row.createdAt || null,
    lastUsedAt: row.lastUsedAt || null,
    algorithm: row.algorithm || ""
  };
}

function passkeyOptions(req, user, challenge, existing) {
  const rpId = webauthnConfig(req).rpId;
  return {
    challenge,
    rp: { name: "TeleForge", id: rpId },
    user: { id: webauthn.base64url(Buffer.from(user.id, "utf8")), name: user.email, displayName: user.name || user.email },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    rpId,
    timeout: 60000,
    attestation: "none",
    userVerification: "preferred",
    excludeCredentials: existing.map((row) => ({ type: "public-key", id: row.credentialId }))
  };
}

function putWebauthnChallenge(userId, kind) {
  const challenge = webauthn.randomChallenge();
  webauthnChallenges.set(`${kind}:${userId}`, { challenge, expiresAt: Date.now() + PASSKEY_CHALLENGE_TTL_MS });
  return challenge;
}

function takeWebauthnChallenge(userId, kind) {
  const key = `${kind}:${userId}`;
  const row = webauthnChallenges.get(key);
  webauthnChallenges.delete(key);
  if (!row || row.expiresAt <= Date.now()) throw fail(400, "This passkey request has expired. Try again.");
  return row.challenge;
}

function startPasskeyChallenge(req, user, timezone) {
  const now = Date.now();
  pruneReviewerLogins(now);
  const rows = Array.isArray(db.reviewerLogins) ? db.reviewerLogins : (db.reviewerLogins = []);
  const challenge = crypto.randomBytes(32).toString("base64url");
  const row = {
    id: newId("rlg"),
    kind: "passkey",
    userId: user.id,
    challengeHash: sha256(challenge),
    createdAt: new Date(now).toISOString(),
    expiresAt: now + PASSKEY_CHALLENGE_TTL_MS,
    attempts: 0,
    device: describeDevice(req),
    place: sessionPlace(req),
    timezone: cleanText(timezone, 60)
  };
  rows.push(row);
  const mine = rows.filter((item) => item && item.userId === user.id).sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
  while (mine.length > 5) {
    const old = mine.shift();
    const index = rows.indexOf(old);
    if (index >= 0) rows.splice(index, 1);
  }
  if (rows.length > 500) rows.splice(0, rows.length - 500);
  saveDB();
  const keys = passkeysForUser(user.id);
  return {
    secondStep: "passkey",
    challenge,
    publicKey: {
      challenge,
      rpId: webauthnConfig(req).rpId,
      timeout: 60000,
      userVerification: "preferred",
      allowCredentials: keys.map((key) => ({ type: "public-key", id: key.credentialId }))
    },
    message: "Use your passkey or security key to finish signing in. You can also ask for an email code instead.",
    expiresAt: new Date(row.expiresAt).toISOString()
  };
}

function verifyEmail(user, link) {
  const name = user.name || "there";
  const hours = Math.round(VERIFY_TTL_MS / 3600000);
  const text = [
    `Hi ${name},`,
    "",
    "Open this link to verify your email and finish your TeleForge account:",
    link,
    "",
    `The link works once and expires in ${hours} hours. When you open it, you are signed in.`,
    "",
    "If you did not create a TeleForge account, ignore this email. The account stays inactive."
  ].join("\n");
  const html = [
    "<!doctype html><html><body style=\"margin:0;padding:24px;background:#f6f8fb;font-family:Arial,Helvetica,sans-serif;color:#0c1b2c;\">",
    "<div style=\"max-width:520px;margin:0 auto;background:#ffffff;border-radius:16px;padding:28px;border:1px solid #e2e9f1;\">",
    `<p style=\"margin:0 0 12px;font-size:16px;\">Hi ${escapeHTML(name)},</p>`,
    "<p style=\"margin:0 0 20px;font-size:15px;line-height:1.5;\">Open the button below to verify your email and finish your TeleForge account.</p>",
    `<p style=\"margin:0 0 20px;\"><a href=\"${escapeHTML(link)}\" style=\"display:inline-block;padding:12px 20px;border-radius:999px;background:#1c8fd6;color:#ffffff;font-weight:bold;text-decoration:none;\">Verify my email</a></p>`,
    `<p style=\"margin:0 0 12px;font-size:13px;line-height:1.5;color:#4a5b6e;\">Or copy this link into your browser:<br><span style=\"word-break:break-all;\">${escapeHTML(link)}</span></p>`,
    `<p style=\"margin:0 0 12px;font-size:13px;line-height:1.5;color:#4a5b6e;\">The link works once and expires in ${hours} hours. When you open it, you are signed in.</p>`,
    "<p style=\"margin:0;font-size:13px;line-height:1.5;color:#4a5b6e;\">If you did not create a TeleForge account, ignore this email. The account stays inactive.</p>",
    "</div></body></html>"
  ].join("");
  return { subject: "Verify your email for TeleForge", text, html };
}

/* Make a fresh one-time link, save its hash, and mail the link. Old links for the user stop working. */
async function issueVerification(req, user) {
  const now = Date.now();
  db.emailVerifications = db.emailVerifications.filter((row) => row.expiresAt > now && row.userId !== user.id);
  const token = crypto.randomBytes(32).toString("base64url");
  db.emailVerifications.push({
    tokenHash: sha256(token),
    userId: user.id,
    email: user.email,
    createdAt: new Date(now).toISOString(),
    expiresAt: now + VERIFY_TTL_MS
  });
  if (db.emailVerifications.length > 500) db.emailVerifications = db.emailVerifications.slice(-500);
  saveDB();

  const link = `${siteBaseURL(req) || `http://localhost:${PORT}`}/?verify=${encodeURIComponent(token)}`;
  const mail = verifyEmail(user, link);
  queueMail(mailMessageFor(user, mail.subject, mail.text, mail.html), "Verification email");
}

function signupPending(email) {
  return {
    ok: true,
    verificationRequired: true,
    email,
    message: "Check your inbox for a verification link, then sign in. The link expires in 24 hours."
  };
}

/* ---------- Review decision email ---------- */
function reviewEmail(submission, { approved, note, link, base, name }) {
  const who = name || "there";
  /* Keep the listing name on one line so it cannot break the Subject header. */
  const listName = String(submission.name || "your listing").replace(/[\r\n]+/g, " ").trim() || "your listing";
  const cleanNote = String(note || "").trim();
  const home = `${base}/`;
  const subject = approved
    ? `Your TeleForge listing "${listName}" is live`
    : `Your TeleForge submission "${listName}" was not accepted`;
  const textLines = approved
    ? [
        `Hi ${who},`,
        "",
        `Good news: a reviewer approved "${listName}". It is live on TeleForge now.`,
        "",
        "Open your listing:",
        link,
        ...(cleanNote ? ["", "Note from the reviewer:", cleanNote] : []),
        "",
        "Need to change the screenshots or preview video later? Open My extensions in TeleForge and send a showcase update.",
        "",
        "Thanks for building with TeleForge."
      ]
    : [
        `Hi ${who},`,
        "",
        `A reviewer did not accept your submission "${listName}". It is not live on TeleForge.`,
        "",
        "Note from the reviewer:",
        cleanNote,
        "",
        "Fix the issue, then send the listing again from TeleForge:",
        home,
        "",
        "You can read the full note under My extensions in your account."
      ];
  const text = textLines.join("\n");
  const paragraph = (content, last) =>
    `<p style="margin:0 0 ${last ? "0" : "12px"};font-size:${last ? "13px" : "15px"};line-height:1.5;${last ? "color:#4a5b6e;" : ""}">${content}</p>`;
  const noteBlock = cleanNote
    ? `<div style="margin:0 0 16px;padding:12px 14px;border-radius:12px;background:#f6f8fb;border:1px solid #e2e9f1;font-size:14px;line-height:1.5;"><strong>Note from the reviewer:</strong><br>${escapeHTML(cleanNote).replace(/\n/g, "<br>")}</div>`
    : "";
  const body = approved
    ? [
        `<p style="margin:0 0 12px;font-size:16px;">Hi ${escapeHTML(who)},</p>`,
        paragraph(`Good news: a reviewer approved &ldquo;${escapeHTML(listName)}&rdquo;. It is live on TeleForge now.`),
        `<p style="margin:0 0 20px;"><a href="${escapeHTML(link)}" style="display:inline-block;padding:12px 20px;border-radius:999px;background:#1c8fd6;color:#ffffff;font-weight:bold;text-decoration:none;">Open your listing</a></p>`,
        noteBlock,
        paragraph(`Need to change the screenshots or preview video later? Open <a href="${escapeHTML(home)}" style="color:#1c8fd6;">My extensions</a> in TeleForge and send a showcase update.`),
        paragraph("Thanks for building with TeleForge.", true)
      ].join("")
    : [
        `<p style="margin:0 0 12px;font-size:16px;">Hi ${escapeHTML(who)},</p>`,
        paragraph(`A reviewer did not accept your submission &ldquo;${escapeHTML(listName)}&rdquo;. It is not live on TeleForge.`),
        noteBlock,
        `<p style="margin:0 0 16px;"><a href="${escapeHTML(home)}" style="display:inline-block;padding:12px 20px;border-radius:999px;background:#1c8fd6;color:#ffffff;font-weight:bold;text-decoration:none;">Open TeleForge</a></p>`,
        paragraph("Fix the issue, then send the listing again from TeleForge. You can read the full note under My extensions in your account.", true)
      ].join("");
  const html = [
    "<!doctype html><html><body style=\"margin:0;padding:24px;background:#f6f8fb;font-family:Arial,Helvetica,sans-serif;color:#0c1b2c;\">",
    "<div style=\"max-width:520px;margin:0 auto;background:#ffffff;border-radius:16px;padding:28px;border:1px solid #e2e9f1;\">",
    body,
    "</div></body></html>"
  ].join("");
  return { subject, text, html };
}

/* ---------- Reviewer notice for listings removed with a deleted account ---------- */
function reviewerEmails(excludeEmail) {
  const emails = new Set();
  db.users.forEach((item) => {
    if (item.role === "admin" && isEmail(item.email)) emails.add(item.email.toLowerCase());
  });
  ADMIN_EMAILS.forEach((email) => {
    if (isEmail(email)) emails.add(email.toLowerCase());
  });
  const skip = String(excludeEmail || "").toLowerCase();
  if (skip) emails.delete(skip);
  return Array.from(emails);
}

function removedListingsEmail(listings) {
  const count = listings.length;
  const listWord = count === 1 ? "This live listing was" : `These ${count} live listings were`;
  /* Keep each listing name on one line so it cannot break the Subject header. */
  const subject = count === 1
    ? "TeleForge: 1 live listing was taken down after an account was deleted"
    : `TeleForge: ${count} live listings were taken down after an account was deleted`;
  const textLines = [
    "Hi reviewer,",
    "",
    `A builder deleted their TeleForge account. ${listWord} taken out of the store:`,
    "",
    ...listings.map((item) => `- ${String(item.name || "Untitled listing").replace(/[\r\n]+/g, " ")} (${item.ref}${item.id ? `, ${item.id}` : ""})`),
    "",
    "The listings are no longer shown in the store. Sign in as a reviewer to see this notice in the review queue.",
    "No action is needed unless you want to record the change."
  ];
  const itemsHTML = listings.map((item) =>
    `<li style="margin:0 0 6px;"><strong>${escapeHTML(item.name || "Untitled listing")}</strong> <span style="color:#4a5b6e;font-size:13px;">${escapeHTML(item.ref || "")}${item.id ? ` &middot; ${escapeHTML(item.id)}` : ""}</span></li>`
  ).join("");
  const html = [
    "<!doctype html><html><body style=\"margin:0;padding:24px;background:#f6f8fb;font-family:Arial,Helvetica,sans-serif;color:#0c1b2c;\">",
    "<div style=\"max-width:520px;margin:0 auto;background:#ffffff;border-radius:16px;padding:28px;border:1px solid #e2e9f1;\">",
    "<p style=\"margin:0 0 12px;font-size:16px;\">Hi reviewer,</p>",
    `<p style=\"margin:0 0 14px;font-size:15px;line-height:1.5;\">A builder deleted their TeleForge account. ${listWord} taken out of the store:</p>`,
    `<ul style=\"margin:0 0 16px;padding:0 0 0 20px;font-size:15px;line-height:1.5;\">${itemsHTML}</ul>`,
    "<p style=\"margin:0 0 12px;font-size:13px;line-height:1.5;color:#4a5b6e;\">The listings are no longer shown in the store. Sign in as a reviewer to see this notice in the review queue. No action is needed unless you want to record the change.</p>",
    "</div></body></html>"
  ].join("");
  return { subject, text: textLines.join("\n"), html };
}

async function emailReviewersAboutRemovedListings(listings, excludeEmail) {
  if (!listings.length || !mailConfigured()) return;
  const recipients = reviewerEmails(excludeEmail);
  if (!recipients.length) {
    console.warn("Live listings were removed with a deleted account, but no reviewer email is set.");
    return;
  }
  const mail = removedListingsEmail(listings);
  for (const to of recipients) {
    queueMail({ ...mailMessageFor({ email: to }, mail.subject, mail.text, mail.html) }, "Reviewer notice email");
  }
}

/* ---------- API routes ---------- */
async function handleApi(req, res, url) {
  const pathname = url.pathname.replace(/\/+$/, "") || "/api";
  const method = req.method || "GET";

  /* Builder API tokens let a deploy script post release notes and read questions without a browser session. */
  const builderApiPath = pathname.startsWith("/api/builder/");

  /* Telegram calls this URL directly. It sends its own secret header instead of our client header. */
  /* Browsers send CSP violation reports without our custom request header. Accept them without a session. */
  if (pathname === "/api/csp-report" && method === "POST") {
    if (!allow(`csp-report:${clientIP(req)}`, 60, 60 * 1000)) {
      res.writeHead(204, baseHeaders());
      res.end();
      return;
    }
    let parsed = null;
    try {
      const raw = await readRawReportBody(req, 16 * 1024);
      parsed = JSON.parse(raw.toString("utf8"));
    } catch (error) {
      parsed = null;
    }
    const items = parsed && Array.isArray(parsed) ? parsed : [parsed && (parsed["csp-report"] || parsed)];
    const now = nowISO();
    let added = 0;
    items.slice(0, 3).forEach((item) => {
      if (!item || typeof item !== "object") return;
      const row = {
        id: newId("csp"),
        at: now,
        directive: cleanText(item["violated-directive"] || item.effectiveDirective || item.violatedDirective, 100),
        blocked: cleanText(item["blocked-uri"] || item.blockedURL || item.blockedUri, 300),
        document: cleanText(item["document-uri"] || item.documentURL || item.documentUri, 300),
        source: cleanText(item["source-file"] || item.sourceFile, 300),
        line: Number(item["line-number"] || item.lineNumber) || 0
      };
      if (!row.directive && !row.blocked && !row.document) return;
      if (!Array.isArray(db.cspReports)) db.cspReports = [];
      db.cspReports.unshift(row);
      added += 1;
    });
    if (added) {
      db.cspReports = db.cspReports.slice(0, 200);
      saveDB();
    }
    res.writeHead(204, baseHeaders());
    res.end();
    return;
  }

  if (pathname === "/api/telegram/webhook") {
    if (method !== "POST") {
      const methodError = fail(405, "Method not allowed.");
      methodError.headers = { Allow: "POST" };
      throw methodError;
    }
    if (!TELEGRAM_BOT_TOKEN) throw fail(503, "Telegram bot is not set up on this server.");
    if (!safeEqual(req.headers["x-telegram-bot-api-secret-token"] || "", webhookSecret())) {
      throw fail(401, "Wrong webhook secret.");
    }
    const body = await readJSONBody(req);
    await handleTelegramUpdate(body);
    sendJSON(req, res, 200, { ok: true });
    return;
  }

  // Block cross-site form posts. Our client always sends this header; builder API scripts use a Bearer token.
  const mutating = method !== "GET" && method !== "HEAD";
  if (mutating && String(req.headers["x-requested-with"] || "") !== "telestore" && !builderApiPath) {
    throw fail(403, "Missing request header.");
  }

  /* State-changing requests need a same-site origin and the session's CSRF token. */
  if (mutating && !builderApiPath) {
    const originHeader = String(req.headers.origin || "").trim();
    if (originHeader) {
      let originValue = "";
      try { originValue = new URL(originHeader).origin; } catch (error) { originValue = ""; }
      const allowedOrigins = new Set();
      const own = requestOrigin(req);
      if (own) { try { allowedOrigins.add(new URL(own).origin); } catch (error) {} }
      if (PUBLIC_URL) { try { allowedOrigins.add(new URL(PUBLIC_URL).origin); } catch (error) {} }
      if (!originValue || !allowedOrigins.has(originValue)) {
        throw fail(403, "Blocked cross-site request.");
      }
    }
    if (String(req.headers["sec-fetch-site"] || "").trim().toLowerCase() === "cross-site") {
      throw fail(403, "Blocked cross-site request.");
    }
    const cookieToken = parseCookies(req)[COOKIE_NAME];
    const session = cookieToken ? sessionForToken(cookieToken) : null;
    if (session) {
      const supplied = String(req.headers["x-csrf-token"] || "").trim();
      if (!session.csrfToken || !safeEqual(supplied, session.csrfToken)) {
        const csrfError = fail(403, "Refresh the page and try again.");
        csrfError.code = "csrf";
        throw csrfError;
      }
    }
  }

  if (pathname === "/api/health" && method === "GET") {
    sendJSON(req, res, 200, { ok: true, time: nowISO(), telegram: telegramStatus(), mail: mailConfigured() ? "smtp" : "off" });
    return;
  }

  /* Public compatibility and uptime check. It reports state only, never secrets. */
  if (pathname === "/api/status" && method === "GET") {
    const telegram = await readTelegramStatus(url.searchParams.get("refresh") === "1");
    sendJSON(req, res, 200, {
      ok: true,
      time: nowISO(),
      server: { status: "up", startedAt: SERVER_STARTED_AT, uptimeSeconds: Math.max(0, Math.floor(process.uptime())) },
      api: { status: "up" },
      telegram,
      history: statusHistoryPayload()
    });
    return;
  }

  if (pathname === "/api/config" && method === "GET") {
    sendJSON(req, res, 200, {
      auth: true,
      mail: mailConfigured(),
      telegram: { bot: TELEGRAM_BOT, mode: TELEGRAM_HANDOFF, app: TELEGRAM_APP, configured: Boolean(TELEGRAM_BOT_TOKEN) }
    });
    return;
  }

  /* ----- Setup wizard: safe status, token check, webhook check ----- */
  if (pathname === "/api/setup/status" && method === "GET") {
    const status = telegramStatus();
    const user = sessionUser(req);
    const link = user ? telegramLinkForUser(user.id) : null;
    sendJSON(req, res, 200, {
      telegram: {
        bot: TELEGRAM_BOT,
        mode: TELEGRAM_HANDOFF,
        app: TELEGRAM_APP,
        handler: status.handler,
        tokenSet: Boolean(TELEGRAM_BOT_TOKEN),
        polling: TELEGRAM_POLLING,
        webhookUrl: TELEGRAM_WEBHOOK_URL || "",
        webhookPath: "/api/telegram/webhook",
        webhookSecretSet: Boolean(TELEGRAM_WEBHOOK_SECRET),
        publicUrl: PUBLIC_URL || ""
      },
      pairing: {
        signedIn: Boolean(user),
        linked: Boolean(link),
        username: link ? link.username || "" : "",
        name: link ? link.name || "" : "",
        linkedAt: link ? link.linkedAt || "" : ""
      }
    });
    return;
  }

  if (pathname === "/api/setup/check-token" && method === "POST") {
    if (!allow(`setup-token:${clientIP(req)}`, 12, 10 * 60 * 1000)) throw fail(429, "Too many token checks. Wait a few minutes and try again.");
    const body = await readJSONBody(req);
    const supplied = typeof body.token === "string" ? body.token.trim() : "";
    const token = supplied || TELEGRAM_BOT_TOKEN;
    if (!token) throw fail(400, "No token yet. Paste a token from BotFather to check it, or add TELEGRAM_BOT_TOKEN to the server settings.");
    if (token.length > 200 || !/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) {
      throw fail(400, "That does not look like a bot token. Copy the full token from BotFather, with the number and colon at the start.");
    }
    const check = await telegramCallWithToken(token, "getMe");
    if (!check.ok) {
      const description = String(check.description || "Telegram rejected the token.");
      const hint = /unauthorized|not found/i.test(description)
        ? "Telegram rejected this token. Copy it again from BotFather and check for extra spaces."
        : /fetch failed|timeout|timed out|aborted|network/i.test(description)
          ? "Could not reach Telegram from this server. Check its network and try again."
          : description;
      sendJSON(req, res, 200, { ok: false, error: hint, telegramError: description.slice(0, 200) });
      return;
    }
    const bot = check.result || {};
    const username = String(bot.username || "").replace(/^@/, "");
    sendJSON(req, res, 200, {
      ok: true,
      source: supplied ? "pasted" : "server",
      bot: { username, name: [bot.first_name, bot.last_name].filter(Boolean).join(" ").trim() },
      matchesServerBot: !supplied || username.toLowerCase() === TELEGRAM_BOT.toLowerCase()
    });
    return;
  }

  if (pathname === "/api/setup/webhook/check" && method === "POST") {
    if (!allow(`setup-webhook:${clientIP(req)}`, 20, 10 * 60 * 1000)) throw fail(429, "Too many webhook checks. Wait a few minutes and try again.");
    if (!TELEGRAM_BOT_TOKEN) throw fail(400, "No bot token on this server yet. Finish the Bot token step first.");
    const info = await telegramCall("getWebhookInfo", {});
    if (!info) {
      sendJSON(req, res, 200, { ok: false, error: "Could not get webhook info from Telegram. Check the server token and its network, then try again." });
      return;
    }
    const normalize = (value) => String(value || "").trim().replace(/\/+$/, "");
    const registered = String(info.url || "");
    const configured = TELEGRAM_WEBHOOK_URL || "";
    sendJSON(req, res, 200, {
      ok: true,
      webhook: {
        url: registered,
        pending: Number(info.pending_update_count) || 0,
        lastErrorMessage: info.last_error_message ? String(info.last_error_message) : "",
        lastErrorDate: Number.isFinite(info.last_error_date) ? new Date(info.last_error_date * 1000).toISOString() : "",
        allowedUpdates: Array.isArray(info.allowed_updates) ? info.allowed_updates.map(String).slice(0, 12) : []
      },
      configured: {
        url: configured,
        polling: TELEGRAM_POLLING,
        secretSet: Boolean(TELEGRAM_WEBHOOK_SECRET),
        matches: Boolean(registered && configured && normalize(registered) === normalize(configured))
      }
    });
    return;
  }

  if ((pathname === "/api/extensions" || pathname === "/api/search" || pathname === "/api/search/suggestions") && method === "GET") {
    const params = url.searchParams;
    const q = String(params.get("q") || "").trim().slice(0, 120);
    const category = String(params.get("category") || "all").trim().toLowerCase().slice(0, 40);
    const context = String(params.get("context") || params.get("worksIn") || "").trim().toLowerCase().slice(0, 40);
    const tab = String(params.get("tab") || "new").trim().toLowerCase().slice(0, 30);
    const verified = params.get("verified") === "1" || params.get("verified") === "true";
    const minRating = params.has("minRating") ? Number(params.get("minRating")) : NaN;
    const idsParam = String(params.get("ids") || "").trim();
    const cacheKey = `${url.pathname}?${params.toString()}`;
    const cacheHit = listCache.get(cacheKey);
    if (cacheHit) {
      sendJSON(req, res, 200, cacheHit, { "X-Teleforge-Cache": "hit" });
      return;
    }
    const allRows = catalogRows();
    const version = catalogVersion();
    let payload;
    if (pathname === "/api/search/suggestions") {
      const suggestion = searchLib.suggestListings(allRows, q, { phraseLimit: 5, extensionLimit: 4 });
      payload = { query: q, phrases: suggestion.phrases, extensions: suggestion.extensions, catalogVersion: version };
      listCache.set(cacheKey, payload);
      sendJSON(req, res, 200, payload, { "X-Teleforge-Cache": "miss" });
      return;
    }
    if (idsParam) {
      const wanted = new Set(idsParam.split(",").map((value) => value.trim()).filter(Boolean).slice(0, 200));
      const rows = allRows.filter((ext) => wanted.has(ext.id));
      payload = { extensions: rows, total: rows.length, query: q, catalogVersion: version };
      listCache.set(cacheKey, payload);
      sendJSON(req, res, 200, payload, { "X-Teleforge-Cache": "miss" });
      return;
    }
    const hasPage = params.has("page") || params.has("limit");
    const page = Math.max(1, Math.floor(Number(params.get("page")) || 1));
    const limit = params.has("limit") ? Math.max(1, Math.min(100, Math.floor(Number(params.get("limit")) || 24))) : (hasPage ? 24 : 0);
    const filterBase = searchLib.filterAndRankListings(allRows, { category: "all", context, tab, verified, minRating });
    const categoryCounts = { all: filterBase.length };
    Object.keys(BUILTIN_CATEGORY_LABELS).forEach((id) => { categoryCounts[id] = 0; });
    filterBase.forEach((ext) => {
      const key = String(ext.category || "");
      if (key) categoryCounts[key] = (categoryCounts[key] || 0) + 1;
    });
    const extensions = searchLib.filterAndRankListings(filterBase, { q, category, context, tab, verified, minRating });
    const total = extensions.length;
    let suggestion = "";
    if (q && total === 0) {
      const withoutFilters = searchLib.filterAndRankListings(allRows, { q, tab: "trending" });
      if (!withoutFilters.length) suggestion = searchLib.suggestQueryCorrection(allRows, q);
    }
    if (limit > 0) {
      const start = Math.min((page - 1) * limit, total);
      const rows = extensions.slice(start, start + limit);
      const hasMore = start + rows.length < total;
      payload = { extensions: rows, total, page, limit, offset: start, hasMore, nextPage: hasMore ? page + 1 : null, query: q, suggestion, categoryCounts, catalogVersion: version };
    } else {
      payload = { extensions, total, query: q, suggestion, categoryCounts, catalogVersion: version };
    }
    if (pathname === "/api/search") payload.results = payload.extensions;
    listCache.set(cacheKey, payload);
    sendJSON(req, res, 200, payload, { "X-Teleforge-Cache": "miss" });
    return;
  }

  /* ----- Install hub: preview, one-tap link, compatibility, demo, updates, and removal ----- */
  const installLinkMatch = pathname.match(/^\/api\/extensions\/([^/]+)\/install\/link$/);
  if (installLinkMatch && method === "POST") {
    const user = requireUser(req);
    if (!allow(`install-link:${user.id}`, 30, 60 * 60 * 1000)) throw fail(429, "Too many install links. Wait a little and try again.");
    const extId = decodeParam(installLinkMatch[1]);
    if (!EXT_ID_RE.test(extId) || !listingIsLive(extId)) throw fail(404, "That tool is not in the store.");
    const body = await readJSONBody(req);
    const context = INSTALL_CONTEXTS.includes(body.context) ? body.context : "private";
    const compatibility = installCompatibility(extId, {}, context);
    if (!compatibility.supported) {
      const where = context === "group" ? "groups" : context === "channel" ? "channels" : "private chats";
      throw fail(400, `${extensionName(extId) || "This tool"} works in ${compatibility.worksIn.join(", ")}, not ${where}.`, { context: `This tool does not work in ${where}.` });
    }
    const isMonitor = req.headers["x-teleforge-monitor"] === "1";
    const link = createInstallSession(user, extId, { context, optionalPermissions: body.optionalPermissions, skipSave: isMonitor });
    if (!isMonitor) recordInstallFlowEvent("link");
    sendJSON(req, res, 201, { ok: true, ...link, linkedTelegram: Boolean(telegramLinkForUser(user.id)) });
    return;
  }

  const installInfoMatch = pathname.match(/^\/api\/extensions\/([^/]+)\/(install|demo|compatibility)$/);
  if (installInfoMatch) {
    const extId = decodeParam(installInfoMatch[1]);
    if (!EXT_ID_RE.test(extId) || !listingIsLive(extId)) throw fail(404, "That tool is not in the store.");
    const action = installInfoMatch[2];
    if (action === "install" && method === "GET") {
      const context = INSTALL_CONTEXTS.includes(url.searchParams.get("context")) ? url.searchParams.get("context") : "private";
      const user = sessionUser(req);
      const config = publicInstallConfig(extId);
      const updates = (Array.isArray(db.installUpdates) ? db.installUpdates : [])
        .filter((row) => row && row.extId === extId)
        .sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)))
        .slice(0, 10)
        .map(publicInstallUpdate);
      sendJSON(req, res, 200, {
        ok: true,
        ...config,
        configured: (Array.isArray(db.installConfigs) ? db.installConfigs : []).some((row) => row && row.extId === extId),
        context,
        compatibility: installCompatibility(extId, {}, context),
        installed: user ? installsFor(user.id).filter((row) => row.extId === extId) : [],
        updates
      });
      return;
    }
    if (action === "demo" && method === "GET") {
      sendJSON(req, res, 200, { ok: true, ...publicInstallDemo(extId) });
      return;
    }
    if (action === "compatibility" && method === "POST") {
      if (!allow(`install-compat:${clientIP(req)}`, 180, 60 * 60 * 1000)) throw fail(429, "Too many compatibility checks. Wait a little and try again.");
      const body = await readJSONBody(req);
      const context = INSTALL_CONTEXTS.includes(body.context) ? body.context : "private";
      sendJSON(req, res, 200, { ok: true, ...installCompatibility(extId, body, context) });
      return;
    }
  }

  if (pathname === "/api/installs" && method === "POST") {
    const user = requireUser(req);
    if (!allow(`install-create:${user.id}`, 60, 60 * 60 * 1000)) throw fail(429, "Too many install actions. Wait a little and try again.");
    const body = await readJSONBody(req);
    const extId = cleanText(body.extId, 80);
    if (!EXT_ID_RE.test(extId) || !listingIsLive(extId)) throw fail(404, "That tool is not in the store.");
    const context = INSTALL_CONTEXTS.includes(body.context) ? body.context : "private";
    if (context !== "private") throw fail(400, "Group and channel installs start with a Telegram link so we can check admin rights.");
    const link = telegramLinkForUser(user.id);
    const result = createInstallRecord(user, extId, {
      context: "private",
      tgId: link ? link.tgId : "",
      optionalPermissions: body.optionalPermissions,
      source: "web"
    });
    if (!result.created) throw fail(409, "This tool is already installed.");
    sendJSON(req, res, 201, { ok: true, install: publicInstall(result.install) });
    return;
  }

  if (pathname === "/api/me/installs" && method === "GET") {
    const user = requireUser(req);
    sendJSON(req, res, 200, { ok: true, installs: installsFor(user.id), installedAt: nowISO() });
    return;
  }

  const installActionMatch = pathname.match(/^\/api\/installs\/([^/]+)(?:\/(update|rollback))?$/);
  if (installActionMatch) {
    const user = requireUser(req);
    const id = decodeParam(installActionMatch[1]);
    const action = installActionMatch[2] || "";
    const install = (Array.isArray(db.installs) ? db.installs : []).find((row) => row && row.id === id && row.userId === user.id && row.status === "active");
    if (!install) throw fail(404, "That installed tool was not found.");
    if (action === "update" && method === "POST") {
      if (!allow(`install-update:${user.id}`, 60, 60 * 60 * 1000)) throw fail(429, "Too many update actions. Wait a little and try again.");
      const update = pendingInstallUpdate(install);
      if (!update) throw fail(409, "This tool is up to date.");
      sendJSON(req, res, 200, { ok: true, install: applyInstallUpdate(user, install, update) });
      return;
    }
    if (action === "rollback" && method === "POST") {
      if (!allow(`install-rollback:${user.id}`, 60, 60 * 60 * 1000)) throw fail(429, "Too many rollback actions. Wait a little and try again.");
      sendJSON(req, res, 200, { ok: true, install: rollbackInstall(user, install) });
      return;
    }
    if (!action && method === "DELETE") {
      if (!allow(`install-remove:${user.id}`, 60, 60 * 60 * 1000)) throw fail(429, "Too many removal actions. Wait a little and try again.");
      ensureInstallData();
      db.installs = db.installs.filter((row) => row !== install);
      const stillInstalled = db.installs.some((row) => row && row.userId === user.id && row.extId === install.extId && row.status === "active");
      if (!stillInstalled) {
        db.saved = db.saved.filter((row) => !(row.userId === user.id && row.extId === install.extId));
        db.telegramConnected = db.telegramConnected.filter((row) => !(row.userId === user.id && row.extId === install.extId));
        db.installSessions = db.installSessions.filter((row) => !(row && row.userId === user.id && row.extId === install.extId));
      }
      saveDB();
      sendJSON(req, res, 200, {
        ok: true,
        removed: { install: true, saved: !stillInstalled, connected: !stillInstalled, data: true },
        installs: installsFor(user.id),
        message: `${extensionName(install.extId) || install.extName || "Tool"} removed and its saved data deleted.`
      });
      return;
    }
    throw fail(405, "Method not allowed.");
  }

  const installConfigMatch = pathname.match(/^\/api\/me\/listings\/([^/]+)\/install-config$/);
  if (installConfigMatch && (method === "GET" || method === "PUT")) {
    const user = requireUser(req);
    const extId = decodeParam(installConfigMatch[1]);
    const pub = db.published.find((item) => item.id === extId);
    if (!EXT_ID_RE.test(extId) || !pub) throw fail(404, "That listing is not live.");
    if (pubOwnerId(pub) !== user.id) throw fail(403, "Only the builder of this listing can change its install setup.");
    if (method === "GET") {
      sendJSON(req, res, 200, {
        ok: true,
        ...publicInstallConfig(extId),
        configured: (Array.isArray(db.installConfigs) ? db.installConfigs : []).some((row) => row && row.extId === extId)
      });
      return;
    }
    if (!allow(`install-config:${user.id}`, 60, 60 * 60 * 1000)) throw fail(429, "Too many install setup changes. Wait a little and try again.");
    const body = await readJSONBody(req);
    const config = cleanInstallConfig(body, extId, installConfigFor(extId));
    saveInstallConfig(extId, config, user);
    saveDB();
    sendJSON(req, res, 200, { ok: true, ...publicInstallConfig(extId), configured: true, message: "Install setup saved." });
    return;
  }

  const installUpdateMatch = pathname.match(/^\/api\/me\/listings\/([^/]+)\/install-updates$/);
  if (installUpdateMatch && method === "POST") {
    const user = requireUser(req);
    if (!allow(`install-publish:${user.id}`, 30, 60 * 60 * 1000)) throw fail(429, "Too many update publishes. Wait a little and try again.");
    const extId = decodeParam(installUpdateMatch[1]);
    if (!EXT_ID_RE.test(extId)) throw fail(400, "Unknown listing.");
    const body = await readJSONBody(req);
    const result = publishInstallUpdate(user, extId, body);
    sendJSON(req, res, 201, { ok: true, ...result, message: `Update ${result.update.version} published.` });
    return;
  }

  /* ----- Reviews for built-in and live listings. One review per account, after a Telegram connect. ----- */
  const socialReviewMatch = pathname.match(/^\/api\/extensions\/([^/]+)\/reviews$/);
  if (socialReviewMatch && method === "GET") {
    const extId = decodeParam(socialReviewMatch[1]);
    if (!EXT_ID_RE.test(extId)) throw fail(400, "Unknown extension.");
    sendJSON(req, res, 200, reviewsFor(extId));
    return;
  }
  if (socialReviewMatch && method === "POST") {
    const user = requireUser(req);
    if (!allow(`review:${user.id}`, 30, 60 * 60 * 1000)) throw fail(429, "You sent many reviews in the last hour. Wait a little and try again.");
    const extId = decodeParam(socialReviewMatch[1]);
    if (!listingIsLive(extId)) throw fail(404, "That extension is not in the store.");
    if (!userConnectedExt(user.id, extId)) throw fail(403, "Connect this extension in Telegram first. Press Add, then come back to rate it.");
    const body = await readJSONBody(req);
    const rating = Number(body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      throw fail(400, "Choose a rating from 1 to 5 stars.", { rating: "Choose a rating from 1 to 5 stars." });
    }
    const text = cleanText(body.text, 500);
    if (text && text.length < 3) {
      throw fail(400, "Write at least 3 characters, or leave the review text empty.", { text: "Write at least 3 characters, or leave the review text empty." });
    }
    if (!Array.isArray(db.reviews)) db.reviews = [];
    const existing = db.reviews.find((row) => row.userId === user.id && row.extId === extId);
    if (existing) {
      if (existing.hidden || existing.removed) {
        throw fail(403, "This review was hidden by a moderator. Wait for a reviewer to restore it before you change it.");
      }
      existing.rating = rating;
      existing.text = text;
      existing.updatedAt = nowISO();
    } else {
      db.reviews.unshift({ id: newId("rev"), extId, userId: user.id, author: user.name || "", rating, text, createdAt: nowISO(), updatedAt: null });
    }
    saveDB();
    sendJSON(req, res, 201, { ok: true, ...reviewsFor(extId) });
    return;
  }

  /* ----- "Still works" votes and broken-link reports on a listing ----- */
  const socialFeedbackMatch = pathname.match(/^\/api\/extensions\/([^/]+)\/feedback$/);
  if (socialFeedbackMatch && method === "GET") {
    const extId = decodeParam(socialFeedbackMatch[1]);
    if (!EXT_ID_RE.test(extId)) throw fail(400, "Unknown extension.");
    sendJSON(req, res, 200, feedbackSummary(extId));
    return;
  }
  if (socialFeedbackMatch && method === "POST") {
    if (!allow(`feedback:${clientIP(req)}`, 30, 10 * 60 * 1000)) throw fail(429, "Too many reports from this connection. Wait a few minutes and try again.");
    const extId = decodeParam(socialFeedbackMatch[1]);
    if (!listingIsLive(extId)) throw fail(404, "That extension is not in the store.");
    const user = sessionUser(req);
    const body = await readJSONBody(req);
    const kind = body.kind === "broken" ? "broken" : body.kind === "works" ? "works" : "";
    if (!kind) throw fail(400, "Choose “Still works” or “Report a problem”.");
    const note = cleanText(body.note, 300);
    if (kind === "broken" && note.length < 3) {
      throw fail(400, "Add a short note about the problem (at least 3 characters).", { note: "Add a short note about the problem (at least 3 characters)." });
    }
    if (!Array.isArray(db.listingFeedback)) db.listingFeedback = [];
    const row = { id: newId("fdb"), extId, kind, note, userId: user ? user.id : "", userName: user ? user.name : "", createdAt: nowISO() };
    db.listingFeedback.unshift(row);
    if (db.listingFeedback.length > 3000) db.listingFeedback.length = 3000;
    if (kind === "broken") {
      notifyAdmins({
        kind: "report",
        title: `Broken-link report for ${extensionName(extId) || extId}`,
        body: note,
        href: "#admin-panel-reports"
      });
    }
    saveDB();
    sendJSON(req, res, 201, { ok: true, ...feedbackSummary(extId) });
    return;
  }

  /* ----- Questions for a listing, with public answers from the builder ----- */
  const socialQuestionMatch = pathname.match(/^\/api\/extensions\/([^/]+)\/questions$/);
  if (socialQuestionMatch && method === "GET") {
    const extId = decodeParam(socialQuestionMatch[1]);
    if (!EXT_ID_RE.test(extId)) throw fail(400, "Unknown extension.");
    sendJSON(req, res, 200, { extId, questions: questionsFor(extId) });
    return;
  }
  if (socialQuestionMatch && method === "POST") {
    if (!allow(`question:${clientIP(req)}`, 15, 10 * 60 * 1000)) throw fail(429, "Too many questions from this connection. Wait a few minutes and try again.");
    const extId = decodeParam(socialQuestionMatch[1]);
    if (!listingIsLive(extId)) throw fail(404, "That extension is not in the store.");
    const user = sessionUser(req);
    const body = await readJSONBody(req);
    const text = cleanText(body.text, 500);
    if (text.length < 10) {
      throw fail(400, "Write your question in at least 10 characters.", { text: "Write your question in at least 10 characters." });
    }
    const name = cleanText(body.name, 60) || (user && user.name) || "A visitor";
    if (!Array.isArray(db.questions)) db.questions = [];
    const row = { id: newId("q"), extId, userId: user ? user.id : "", name, text, createdAt: nowISO(), answer: null };
    db.questions.unshift(row);
    if (db.questions.length > 2000) db.questions.length = 2000;
    const pub = db.published.find((item) => item.id === extId);
    if (pub) {
      await emailBuilder(req, pub, `New question about ${pub.name}`, `${name} asked a question about ${pub.name} on TeleForge:\n\n${text}\n\nAnswer it from My extensions in the builder tools.`);
    }
    notifyAdmins({
      kind: "review",
      title: `New question about ${extensionName(extId) || extId}`,
      body: `${name}: ${text.slice(0, 140)}${text.length > 140 ? "…" : ""}`,
      href: "#admin-panel-reports"
    });
    saveDB();
    sendJSON(req, res, 201, { ok: true, question: publicQuestion(row), questions: questionsFor(extId) });
    return;
  }

  /* ----- Public builder profile with all live listings ----- */
  const socialBuilderMatch = pathname.match(/^\/api\/builders\/([^/]+)$/);
  if (socialBuilderMatch && method === "GET") {
    const userId = decodeParam(socialBuilderMatch[1]);
    const user = db.users.find((item) => item.id === userId);
    const listings = user ? builderListingsFor(userId) : [];
    if (!user || !listings.length) throw fail(404, "Builder not found.");
    const viewer = sessionUser(req);
    sendJSON(req, res, 200, {
      builder: { id: user.id, name: user.name || "Builder", ...builderProfileFor(user.id), joinedAt: user.createdAt || "", followers: followerIdsFor(user.id).length },
      listings: listings.map((pub) => publicPublished(pub)),
      following: Boolean(viewer && (Array.isArray(db.follows) ? db.follows : []).some((row) => row.userId === viewer.id && row.builderId === user.id))
    });
    return;
  }

  /* ----- Public shared collection ----- */
  const socialCollectionMatch = pathname.match(/^\/api\/collections\/([^/]+)$/);
  if (socialCollectionMatch && method === "GET") {
    const shareId = decodeParam(socialCollectionMatch[1]);
    const row = (Array.isArray(db.collections) ? db.collections : []).find((item) => item && item.shareId === shareId);
    if (!row) throw fail(404, "Collection not found.");
    sendJSON(req, res, 200, { collection: publicCollection(row) });
    return;
  }

  /* Public compatibility watch: per-client Telegram change dates and the state of each live community listing. */
  if (pathname === "/api/compat" && method === "GET") {
    sendJSON(req, res, 200, compatOverview());
    return;
  }

  /* ----- Site activity feed (public facts only) ----- */
  if (pathname === "/api/activity" && method === "GET") {
    sendJSON(req, res, 200, { events: db.activity, timestamp: nowISO() });
    return;
  }

  if (pathname === "/api/activity" && method === "POST") {
    if (!allow(`activity:${clientIP(req)}`, 30, 60 * 1000)) throw fail(429, "Too many activity updates. Slow down.");
    const event = cleanActivity(await readJSONBody(req));
    if (!event) throw fail(400, "Invalid activity payload.");
    pushActivity(event);
    sendJSON(req, res, 201, { ok: true, count: db.activity.length });
    return;
  }

  /* ----- Listing analytics pings (detail views and Add presses) ----- */
  const statPingMatch = pathname.match(/^\/api\/extensions\/([^/]+)\/activity$/);
  if (statPingMatch && method === "POST") {
    if (!allow(`extstat:${clientIP(req)}`, 90, 60 * 1000)) throw fail(429, "Too many activity updates. Slow down.");
    let extId = "";
    try { extId = decodeURIComponent(statPingMatch[1]); } catch (error) { extId = ""; }
    if (!EXT_ID_RE.test(extId)) throw fail(400, "Unknown extension.");
    const body = await readJSONBody(req);
    const action = String(body.action || "").trim().toLowerCase();
    if (action !== "view" && action !== "add") throw fail(400, "Unknown activity action.");
    const counted = recordExtensionStat(extId, action);
    if (counted) saveDB();
    sendJSON(req, res, 200, { ok: true, counted });
    return;
  }

  /* ----- Bug reports from the troubleshooting hub ----- */
  if (pathname === "/api/issues" && method === "POST") {
    const ip = clientIP(req);
    if (!allow(`issues:${ip}`, 8, 10 * 60 * 1000)) throw fail(429, "Too many bug reports from this connection. Wait a few minutes and try again.");
    const body = await readJSONBody(req);
    const user = sessionUser(req);
    const category = cleanText(body.category, 40);
    if (!ISSUE_CATEGORIES.has(category)) {
      throw fail(400, "Choose the kind of problem you found.", { category: "Choose the kind of problem you found." });
    }
    const whatHappened = cleanText(body.whatHappened, 1500);
    if (whatHappened.length < 20) {
      throw fail(400, "Describe what happened in at least 20 characters.", { whatHappened: "Describe what happened in at least 20 characters." });
    }
    const steps = cleanText(body.steps, 1000);
    const tried = cleanText(body.tried, 300);
    const email = cleanText(body.email, 160).toLowerCase() || (user ? user.email : "");
    if (email && !isEmail(email)) {
      throw fail(400, "Enter a valid email address, or leave it empty.", { email: "Enter a valid email address, or leave it empty." });
    }
    let extensionId = cleanText(body.extensionId, 80);
    if (extensionId && !/^[a-z0-9][a-z0-9-]{0,79}$/.test(extensionId)) extensionId = "";
    const extensionName = cleanText(body.extensionName, 80);
    const metadata = sanitizeIssueMetadata(body.metadata);
    const report = {
      id: newId("issue"),
      ref: newIssueRef(),
      createdAt: nowISO(),
      category,
      extensionId,
      extensionName,
      whatHappened,
      steps,
      tried,
      email,
      userId: user ? user.id : "",
      metadata
    };
    db.issueReports.unshift(report);
    if (db.issueReports.length > MAX_ISSUE_REPORTS) db.issueReports.length = MAX_ISSUE_REPORTS;
    /* Every reviewer hears about a new report, and the notice opens the Reports tab. */
    notifyAdmins({
      kind: "report",
      title: `New bug report ${report.ref} from the troubleshooting hub`,
      body: `${cleanText(whatHappened.replace(/\s+/g, " "), 140)}${whatHappened.length > 140 ? "…" : ""}`,
      href: "#admin-panel-reports"
    });
    saveDB();
    sendJSON(req, res, 201, {
      ok: true,
      ref: report.ref,
      metadataAttached: Boolean(metadata),
      message: "Report received. A reviewer can see it in the review queue."
    });
    return;
  }

  /* ----- Media upload and serving (photos and videos) ----- */
  if (pathname === "/api/media/upload" && method === "POST") {
    const user = requireUser(req);
    if (!allow(`media:${user.id}`, 15, 60 * 1000)) throw fail(429, "Upload limit reached. Wait a minute and try again.");
    const body = await readJSONBody(req, MEDIA_BODY_LIMIT);
    const rawMime = typeof body.mimeType === "string" ? body.mimeType.trim().toLowerCase() : "";
    const rawBase64 = typeof body.dataBase64 === "string" ? body.dataBase64.trim() : "";
    const rule = MEDIA_RULES[rawMime];
    if (!rule) throw fail(400, "Unsupported file format. Upload PNG, JPG, WebP, GIF photos or MP4, WebM videos.");
    /* Check the encoded length before decoding so a huge payload never becomes a Buffer. */
    const maxEncodedLength = Math.ceil((rule.maxBytes * 4) / 3) + 4;
    if (!rawBase64 || rawBase64.length > maxEncodedLength) {
      throw fail(rawBase64 ? 413 : 400, rawBase64 ? `File exceeds the ${Math.round(rule.maxBytes / (1024 * 1024))} MB limit for ${rule.kind} uploads.` : "Invalid media payload encoding.");
    }
    if (!/^[A-Za-z0-9+/=]+$/.test(rawBase64)) throw fail(400, "Invalid media payload encoding.");
    const buffer = Buffer.from(rawBase64, "base64");
    if (buffer.length === 0 || buffer.length > rule.maxBytes) throw fail(413, `File exceeds the ${Math.round(rule.maxBytes / (1024 * 1024))} MB limit for ${rule.kind} uploads.`);
    if (!rule.checkMagic(buffer)) throw fail(400, "File content does not match the declared photo or video format.");
    /* Re-encode images, strip metadata, and block malware before the file is stored. */
    let clean;
    try {
      clean = sanitizeMedia(buffer, rawMime);
    } catch (error) {
      throw fail(400, error.message || "This file did not pass the upload safety check.");
    }
    const cleanBuffer = clean.buffer;
    if (cleanBuffer.length > rule.maxBytes) throw fail(413, `File exceeds the ${Math.round(rule.maxBytes / (1024 * 1024))} MB limit for ${rule.kind} uploads.`);
    assertMediaUploadAllowed(user.id, cleanBuffer.length);
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    const filename = `${crypto.randomUUID()}.${rule.ext}`;
    const targetPath = path.resolve(MEDIA_DIR, filename);
    if (!targetPath.startsWith(MEDIA_DIR + path.sep)) throw fail(400, "Invalid upload destination.");
    fs.writeFileSync(targetPath, cleanBuffer, { flag: "wx" });
    recordMediaFile(user.id, filename, cleanBuffer.length, rawMime, rule.kind);
    sendJSON(req, res, 201, { url: mediaPublicURL(filename), type: rule.kind, mimeType: rawMime, size: cleanBuffer.length, metadataRemoved: clean.removedMetadata || 0 });
    return;
  }

  /* Resumable upload: start, send parts at an offset, ask how much arrived, then finish. */
  if (pathname === "/api/media/upload/start" && method === "POST") {
    const user = requireUser(req);
    if (!allow(`media:${user.id}`, 15, 60 * 1000)) throw fail(429, "Upload limit reached. Wait a minute and try again.");
    const body = await readJSONBody(req);
    const rawMime = typeof body.mimeType === "string" ? body.mimeType.trim().toLowerCase() : "";
    const size = Number(body.size);
    const rule = MEDIA_RULES[rawMime];
    if (!rule) throw fail(400, "Unsupported file format. Upload PNG, JPG, WebP, GIF photos or MP4, WebM videos.");
    if (!Number.isInteger(size) || size <= 0) throw fail(400, "The file is empty. Pick another file.");
    if (size > rule.maxBytes) throw fail(413, `File exceeds the ${Math.round(rule.maxBytes / (1024 * 1024))} MB limit for ${rule.kind} uploads.`);
    assertMediaUploadAllowed(user.id, size);
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    const id = crypto.randomUUID();
    fs.writeFileSync(uploadMetaPath(id), JSON.stringify({ id, userId: user.id, mimeType: rawMime, size, createdAt: nowISO() }), { flag: "wx" });
    fs.writeFileSync(uploadPartPath(id), Buffer.alloc(0), { flag: "wx" });
    sendJSON(req, res, 201, { uploadId: id, received: 0, size, chunkSize: MEDIA_CHUNK_SIZE });
    return;
  }

  const uploadPartMatch = pathname.match(/^\/api\/media\/upload\/([^/]+)\/part$/);
  if (uploadPartMatch && method === "POST") {
    const user = requireUser(req);
    if (!allow(`media-part:${user.id}`, 240, 60 * 1000)) throw fail(429, "Upload limit reached. Wait a minute and try again.");
    const id = decodeParam(uploadPartMatch[1]);
    const meta = readUploadMeta(id);
    if (!meta || meta.userId !== user.id) throw fail(404, "This upload is no longer open. Start the upload again.");
    const partPath = uploadPartPath(id);
    let currentSize = 0;
    try {
      currentSize = fs.statSync(partPath).size;
    } catch (error) {
      throw fail(404, "This upload is no longer open. Start the upload again.");
    }
    const offset = Number(new URL(req.url, "http://local").searchParams.get("offset"));
    if (!Number.isInteger(offset) || offset < 0) throw fail(400, "Upload offset is not valid.");
    if (offset !== currentSize) {
      req.resume();
      const offsetError = fail(409, "Upload offset is out of date. Continue from the received size.");
      offsetError.extra = { received: currentSize };
      throw offsetError;
    }
    const chunk = await readRawBody(req, MEDIA_CHUNK_SIZE + UPLOAD_PART_SLACK);
    if (!chunk.length) throw fail(400, "The upload part is empty.");
    if (currentSize + chunk.length > meta.size) throw fail(400, "The upload is larger than the file size given at the start.");
    fs.appendFileSync(partPath, chunk);
    sendJSON(req, res, 200, { uploadId: id, received: currentSize + chunk.length, size: meta.size });
    return;
  }

  const uploadFinishMatch = pathname.match(/^\/api\/media\/upload\/([^/]+)\/finish$/);
  if (uploadFinishMatch && method === "POST") {
    const user = requireUser(req);
    if (!allow(`media-finish:${user.id}`, 60, 60 * 1000)) throw fail(429, "Upload limit reached. Wait a minute and try again.");
    const id = decodeParam(uploadFinishMatch[1]);
    const meta = readUploadMeta(id);
    if (!meta || meta.userId !== user.id) throw fail(404, "This upload is no longer open. Start the upload again.");
    const rule = MEDIA_RULES[meta.mimeType];
    if (!rule) {
      removeUpload(id);
      throw fail(400, "Unsupported file format. Upload PNG, JPG, WebP, GIF photos or MP4, WebM videos.");
    }
    let received = 0;
    try {
      received = fs.statSync(uploadPartPath(id)).size;
    } catch (error) {
      throw fail(404, "This upload is no longer open. Start the upload again.");
    }
    if (received !== meta.size) {
      const incompleteError = fail(409, "The upload is not complete yet. Send the rest, then finish.");
      incompleteError.extra = { received, size: meta.size };
      throw incompleteError;
    }
    const buffer = fs.readFileSync(uploadPartPath(id));
    if (!rule.checkMagic(buffer)) {
      removeUpload(id);
      throw fail(400, "File content does not match the declared photo or video format.");
    }
    let clean;
    try {
      clean = sanitizeMedia(buffer, meta.mimeType);
    } catch (error) {
      removeUpload(id);
      throw fail(400, error.message || "This file did not pass the upload safety check.");
    }
    const cleanBuffer = clean.buffer;
    if (cleanBuffer.length > rule.maxBytes) {
      removeUpload(id);
      throw fail(413, `File exceeds the ${Math.round(rule.maxBytes / (1024 * 1024))} MB limit for ${rule.kind} uploads.`);
    }
    /* The open upload reserved this size at the start, so leave it out of the pending count once. */
    assertMediaUploadAllowed(user.id, cleanBuffer.length, id);
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    const filename = `${crypto.randomUUID()}.${rule.ext}`;
    const targetPath = path.resolve(MEDIA_DIR, filename);
    if (!targetPath.startsWith(MEDIA_DIR + path.sep)) throw fail(400, "Invalid upload destination.");
    fs.writeFileSync(targetPath, cleanBuffer, { flag: "wx" });
    removeUpload(id);
    recordMediaFile(user.id, filename, cleanBuffer.length, meta.mimeType, rule.kind);
    sendJSON(req, res, 201, { url: mediaPublicURL(filename), type: rule.kind, mimeType: meta.mimeType, size: cleanBuffer.length, metadataRemoved: clean.removedMetadata || 0 });
    return;
  }

  const uploadStatusMatch = pathname.match(/^\/api\/media\/upload\/([^/]+)$/);
  if (uploadStatusMatch && method === "GET") {
    const user = requireUser(req);
    const id = decodeParam(uploadStatusMatch[1]);
    const meta = readUploadMeta(id);
    if (!meta || meta.userId !== user.id) throw fail(404, "This upload is no longer open. Start the upload again.");
    let received = 0;
    try {
      received = fs.statSync(uploadPartPath(id)).size;
    } catch (error) {
      throw fail(404, "This upload is no longer open. Start the upload again.");
    }
    sendJSON(req, res, 200, { uploadId: id, received, size: meta.size, chunkSize: MEDIA_CHUNK_SIZE });
    return;
  }

  const mediaMatch = pathname.match(/^\/api\/media\/([^/]+)$/);
  if (mediaMatch && (method === "GET" || method === "HEAD")) {
    let filename = "";
    try {
      filename = decodeURIComponent(mediaMatch[1]);
    } catch (error) {
      throw fail(400, "Invalid media identifier.");
    }
    if (!SAFE_MEDIA_FILE_RE.test(filename)) throw fail(400, "Invalid media identifier.");
    const mime = EXT_TO_MIME[filename.split(".").pop()];
    if (!mime) throw fail(400, "Unsupported media type.");
    let stats = null;
    try {
      stats = fs.statSync(path.resolve(MEDIA_DIR, filename));
    } catch (error) {
      stats = null;
    }
    if (!stats || !stats.isFile()) {
      /* A file missing from data/media/ may still sit in a rolling media backup. */
      if (restoreMediaFileFromBackups(filename)) {
        try { stats = fs.statSync(path.resolve(MEDIA_DIR, filename)); } catch (error) { stats = null; }
      }
    }
    if (!stats || !stats.isFile()) throw fail(404, "Media file not found.");
    /* Files used by a live listing are public. Other uploads (waiting, replaced, or unused) belong to their account: only the owner and reviewers can open them. */
    const mediaUrl = `/api/media/${filename}`;
    const isLiveMedia = db.published.some((pub) => Array.isArray(pub.media) && pub.media.some((item) => item && (item.url === mediaUrl || mediaFilenameFromURL(item.url) === filename)));
    if (!isLiveMedia) {
      const viewer = sessionUser(req);
      const record = (Array.isArray(db.media) ? db.media : []).find((item) => item && item.filename === filename);
      const recordOwner = record && typeof record.userId === "string" ? record.userId : "";
      const canView = Boolean(viewer && (viewer.role === "admin" || (recordOwner && recordOwner === viewer.id)));
      if (!canView) throw fail(404, "Media file not found.");
    }
    /* Names are random and written once, so live files can be cached for a long time. Private files are never cached. */
    res.writeHead(200, baseHeaders({
      "Content-Type": mime,
      "Content-Length": stats.size,
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Content-Disposition": `inline; filename="${filename}"`,
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Cache-Control": isLiveMedia ? "public, max-age=31536000, immutable" : "private, no-store",
      ...(isLiveMedia ? {} : { "Vary": "Cookie" })
    }));
    if (method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(path.resolve(MEDIA_DIR, filename)).on("error", () => res.destroy()).pipe(res);
    return;
  }

  /* ----- Hybrid rule-based + AI security scanner ----- */
  if (pathname === "/api/scan" && method === "POST") {
    const user = requireUser(req);
    if (!allow(`scan:${clientIP(req)}`, 20, 60 * 1000)) throw fail(429, "Rate limit reached for security scans. Wait a minute and retry.");
    if (!allow(`scan-daily:${user.id}`, 10, 24 * 60 * 60 * 1000)) throw fail(429, "Daily scan limit reached. Try again tomorrow.");
    const body = await readJSONBody(req, TOOL_BODY_LIMIT);
    const targetName = cleanText(body.name, 80) || "Untitled Extension";
    const rawCategory = String(body.category || "feature");
    const category = SCAN_CATEGORIES.has(rawCategory) ? rawCategory : "feature";
    const manifestJson = typeof body.manifestJson === "string" ? body.manifestJson : "";
    const sourceCode = typeof body.sourceCode === "string" ? body.sourceCode : "";
    if (manifestJson.length > 16000 || sourceCode.length > 40000) throw fail(400, "Submitted manifest or source code exceeds allowed size limits.");
    if (!manifestJson.trim() && !sourceCode.trim()) throw fail(400, "Provide manifest.json or extension source code to scan.");

    /* Equal requests share one cached result for a while. */
    const scanCache = getSharedCache();
    const cacheId = `scan:${cacheKey({ targetName, category, manifestJson, sourceCode })}`;
    const cached = scanCache.get(cacheId);
    if (cached) {
      sendJSON(req, res, cached.status, { ...cached.payload, cached: true });
      return;
    }

    const staticResult = runStaticSecurityScan({ manifestJson, sourceCode, category });
    const ruleFindings = staticResult.findings;
    const scannedAt = nowISO();
    const { riskScore, overallStatus } = computeRiskAndStatus(ruleFindings);
    const ruleOnly = { targetName, category, overallStatus, riskScore, ruleFindings, aiFindings: [], remediation: ruleFindings.map((f) => f.remediation).slice(0, 5), scannedAt, modelUsed: GEMINI_MODEL };

    if (!GEMINI_API_KEY) {
      const error = fail(503, "Rule-based scan finished, but AI code audits are not set up on this server.");
      error.safe = true;
      error.extra = {
        ...ruleOnly,
        summary: "Rule-based anti-malware scan completed, but GEMINI_API_KEY is not configured for the AI code audit stage.",
        aiStatus: "error",
        aiError: "GEMINI_API_KEY is missing in the server environment. Set it to turn on AI audits."
      };
      throw error;
    }

    try {
      /* Parallel AI scans wait in one queue, so the service is never flooded. */
      const audit = await runLimited(() => runAiAudit({ targetName, category, manifestJson, sourceCode, ruleFindings }));
      const combined = [...ruleFindings, ...audit.findings];
      const result = computeRiskAndStatus(combined);
      const payload = {
        targetName,
        category,
        overallStatus: result.overallStatus,
        riskScore: result.riskScore,
        summary: audit.summary || (combined.length === 0 ? "No static rule violations or semantic security risks were identified." : `Identified ${combined.length} finding(s) across static rules and AI review.`),
        ruleFindings,
        aiFindings: audit.findings,
        remediation: audit.remediation.length > 0 ? audit.remediation : combined.map((f) => f.remediation).slice(0, 4),
        aiStatus: "completed",
        scannedAt,
        modelUsed: GEMINI_MODEL
      };
      scanCache.set(cacheId, { status: 200, payload });
      sendJSON(req, res, 200, payload);
    } catch (error) {
      const failed = fail(502, "Rule-based checks finished, but the AI code audit stage failed.");
      failed.safe = true;
      failed.extra = {
        ...ruleOnly,
        summary: "Rule-based checks finished, but the AI code audit stage failed.",
        aiStatus: "error",
        aiError: cleanText(error.message, 300)
      };
      throw failed;
    }
    return;
  }

  /* ----- Signed Telegram package exporter ----- */
  if (pathname === "/api/package/export" && method === "POST") {
    if (!allow(`export:${clientIP(req)}`, 30, 60 * 1000)) throw fail(429, "Rate limit reached for package exports. Please wait and retry.");
    const body = await readJSONBody(req, TOOL_BODY_LIMIT);
    const id = typeof body.id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(body.id) ? body.id : "extension";
    const name = cleanText(body.name, 64) || "TeleForge Extension";
    const slug = typeof body.slug === "string" && /^[a-z0-9-]{2,64}$/.test(body.slug) ? body.slug : "extension";
    const version = typeof body.version === "string" && /^[0-9]+\.[0-9]+\.[0-9]+$/.test(body.version) ? body.version : "1.0.0";
    const summary = cleanText(body.summary, 160);
    const category = SCAN_CATEGORIES.has(body.category) ? body.category : "feature";
    const targets = SCAN_TARGETS.has(body.targets) ? body.targets : "both";
    const manifestJson = typeof body.manifestJson === "string" ? body.manifestJson : "";
    const sourceCode = typeof body.sourceCode === "string" ? body.sourceCode : "";
    const commands = Array.isArray(body.commands)
      ? body.commands.filter((item) => typeof item === "string").slice(0, 8).map((item) => cleanText(item, 32))
      : undefined;
    const themeTokens = sanitizeThemeTokens(body.themeTokens);
    if (manifestJson.length > 16000 || sourceCode.length > 40000) throw fail(400, "Package exceeds allowed size limits.");

    /* Never sign a package that fails the anti-malware rules. */
    const scan = runStaticSecurityScan({ manifestJson, sourceCode, category });
    const { riskScore, overallStatus } = computeRiskAndStatus(scan.findings);
    if (overallStatus === "blocked") {
      const blockedError = fail(403, "Export blocked by anti-malware gate. Critical threats were detected in this package.");
      blockedError.extra = { findings: scan.findings, riskScore };
      throw blockedError;
    }

    const sha256 = computeCanonicalDigest(manifestJson, sourceCode);
    const signature = signDigest(id, version, sha256, overallStatus);
    const signedAt = nowISO();
    const csp = buildTelegramCsp(scan.allowedHosts);
    const built = buildTelegramArtifacts({
      id,
      name,
      slug,
      version,
      summary,
      category,
      targets,
      permissions: scan.parsedPermissions,
      allowedHosts: scan.allowedHosts,
      themeTokens,
      commands,
      sha256,
      signature,
      signedAt,
      securityStatus: overallStatus,
      riskScore,
      baseUrl: SITE_ADDRESS
    });

    pushActivity({ extensionId: id, extensionName: name, category: ACTIVITY_CATEGORY_MAP[category] || "developer", worksIn: "Chats", version, action: "export" });

    sendJSON(req, res, 200, {
      extensionId: id,
      name,
      version,
      category,
      targets,
      sha256,
      signature,
      signedAt,
      csp,
      securityStatus: overallStatus,
      riskScore,
      artifacts: built.artifacts,
      installSteps: built.installSteps,
      botFatherCommands: built.botFatherCommands
    });
    return;
  }

  /* ----- Signed package verifier ----- */
  if (pathname === "/api/package/verify" && method === "POST") {
    if (!allow(`verify:${clientIP(req)}`, 30, 60 * 1000)) throw fail(429, "Rate limit reached for verification checks.");
    const body = await readJSONBody(req, TOOL_BODY_LIMIT);
    const bundleJson = typeof body.bundleJson === "string" ? body.bundleJson : "";
    const manifestJson = typeof body.manifestJson === "string" ? body.manifestJson : "";
    const sourceCode = typeof body.sourceCode === "string" ? body.sourceCode : "";
    if (bundleJson.length > 32000 || manifestJson.length > 16000 || sourceCode.length > 40000) throw fail(400, "Verification payload exceeds size limits.");

    let bundle;
    try {
      bundle = JSON.parse(bundleJson);
    } catch (error) {
      throw fail(400, "Invalid package bundle syntax.");
    }
    if (!bundle || typeof bundle !== "object" || bundle.format !== "teleforge-package/v1") {
      throw fail(400, "Unrecognized bundle format. Expected teleforge-package/v1.");
    }

    const id = typeof bundle.id === "string" ? bundle.id : "";
    const name = typeof bundle.name === "string" ? bundle.name : "Extension";
    const version = typeof bundle.version === "string" ? bundle.version : "";
    const declaredHash = typeof bundle.sha256 === "string" ? bundle.sha256 : "";
    const declaredSig = typeof bundle.signature === "string" ? bundle.signature : "";
    const declaredStatus = typeof bundle.securityStatus === "string" ? bundle.securityStatus : "warning";
    const category = SCAN_CATEGORIES.has(bundle.category) ? bundle.category : "feature";

    const sourceProvided = Boolean(manifestJson.trim() || sourceCode.trim());
    const recomputedHash = sourceProvided ? computeCanonicalDigest(manifestJson, sourceCode) : declaredHash;
    const digestMatch = safeHexEqual(declaredHash, recomputedHash);
    const expectedSig = signDigest(id, version, declaredHash, declaredStatus);
    const signatureMatch = safeHexEqual(declaredSig, expectedSig);
    const malwareScan = sourceProvided ? runStaticSecurityScan({ manifestJson, sourceCode, category }) : { findings: [] };
    const malwareBlocked = computeRiskAndStatus(malwareScan.findings).overallStatus === "blocked";
    const valid = digestMatch && signatureMatch && !malwareBlocked;

    let message = sourceProvided
      ? "Signature and SHA-256 integrity verified cleanly."
      : "Server signature verified. Paste manifest and source to also verify the SHA-256 digest.";
    if (malwareBlocked) message = "Blocked: static anti-malware rules flagged critical threats in source.";
    else if (!digestMatch) message = "Tamper alert: SHA-256 digest does not match the submitted manifest and source.";
    else if (!signatureMatch) message = "Signature mismatch: package was not signed by this server key.";

    sendJSON(req, res, 200, {
      valid,
      digestMatch,
      signatureMatch,
      malwareBlocked,
      extensionName: name,
      version,
      sha256: recomputedHash,
      message,
      findingsCount: malwareScan.findings.length
    });
    return;
  }

  /* ----- Auth ----- */
  if (pathname === "/api/auth/register" && method === "POST") {
    const ip = clientIP(req);
    if (!allow(`register:${ip}`, 10, 10 * 60 * 1000)) throw fail(429, "Too many sign-up attempts. Wait a few minutes and try again.");
    const body = await readJSONBody(req);
    const name = cleanText(body.name, 60);
    const email = cleanText(body.email, 160).toLowerCase();
    const password = String(body.password == null ? "" : body.password);
    const fields = {};
    if (name.length < 2) fields.name = "Enter your name.";
    if (name.length > 60) fields.name = "Keep your name to 60 characters or fewer.";
    if (!isEmail(email)) fields.email = "Enter a valid email address.";
    if (password.length < 8) fields.password = "Use a password of at least 8 characters.";
    if (password.length > 200) fields.password = "Keep your password to 200 characters or fewer.";
    if (Object.keys(fields).length) throw fail(400, Object.values(fields)[0], fields);
    if (!mailConfigured()) {
      const error = fail(503, "Sign-up is not set up on this server yet. New accounts need email verification.");
      error.safe = true;
      throw error;
    }
    const existing = db.users.find((user) => user.email === email);
    if (existing) {
      if (isVerified(existing)) {
        throw fail(409, "An account with this email already exists. Sign in instead.");
      }
      /* The account was never verified. Send a fresh link instead of making a second account. */
      if (!allow(`verify-resend-email:${email}`, 3, 15 * 60 * 1000)) {
        throw fail(429, "Too many verification emails for this address. Wait a few minutes and try again.");
      }
      await issueVerification(req, existing);
      sendJSON(req, res, 201, signupPending(email));
      return;
    }

    /* Public sign-up never grants reviewer access on its own. Only an email listed in ADMIN_EMAILS gets it. */
    const role = ADMIN_EMAILS.includes(email) ? "admin" : "user";
    const salt = crypto.randomBytes(16).toString("hex");
    const user = {
      id: newId("usr"),
      name,
      email,
      salt,
      hash: hashPassword(password, salt),
      role,
      emailVerifiedAt: null,
      createdAt: nowISO()
    };
    db.users.push(user);
    /* No session yet: the account stays inactive until the owner opens the emailed link. */
    await issueVerification(req, user);
    sendJSON(req, res, 201, signupPending(email));
    return;
  }

  if (pathname === "/api/auth/login" && method === "POST") {
    const ip = clientIP(req);
    if (!allow(`login:${ip}`, 25, 10 * 60 * 1000)) throw fail(429, "Too many sign-in attempts. Wait a few minutes and try again.");
    const body = await readJSONBody(req);
    const email = cleanText(body.email, 160).toLowerCase();
    if (!allow(`login-email:${email}`, 10, 10 * 60 * 1000)) throw fail(429, "Too many sign-in attempts for this email. Wait a few minutes and try again.");
    const password = String(body.password == null ? "" : body.password);
    if (password.length > 200) {
      throw fail(401, "Email or password is not correct.");
    }
    if (loginLockRemaining(email) > 0) {
      const minutes = Math.max(1, Math.ceil(loginLockRemaining(email) / 60000));
      throw fail(429, `Too many wrong passwords for this account. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`);
    }
    const user = db.users.find((item) => item.email === email);
    const passwordOk = verifyPassword(password, user || { salt: LOGIN_DUMMY_SALT, hash: LOGIN_DUMMY_HASH });
    if (!user || !passwordOk) {
      if (user) {
        const failure = noteLoginFailure(email);
        if (allow(`login-fail-alert:${user.id}`, 1, 15 * 60 * 1000)) {
          emailSecurityAlert(user, "Failed sign-in attempt on your TeleForge account", [
            `Address: ${ip}`,
            `Device: ${describeDevice(req)}`,
            `Time: ${nowISO()}`,
            "",
            "Someone entered a wrong password for your account. If this was not you, consider changing your password."
          ].join("\n"));
        }
        if (failure.lockedUntil > Date.now()) {
          throw fail(429, "Too many wrong passwords for this account. Try again in 15 minutes.");
        }
      }
      throw fail(401, "Email or password is not correct.");
    }
    clearLoginFailures(email);
    if (!isVerified(user)) {
      const error = fail(403, "Verify your email before you sign in. Open the link in your inbox, or ask for a new one.");
      error.code = "email_unverified";
      throw error;
    }
    if (user.suspended) {
      throw fail(403, "This account is suspended. Contact the store team.");
    }
    if (user.role !== "admin" && ADMIN_EMAILS.includes(email)) {
      user.role = "admin";
    }
    /* Reviewers need a second step: a passkey when they added one, else an emailed one-time code. */
    if (user.role === "admin") {
      if (passkeysForUser(user.id).length) {
        sendJSON(req, res, 200, startPasskeyChallenge(req, user, body.timezone));
        return;
      }
      const challenge = await startReviewerChallenge(req, user, body.timezone);
      sendJSON(req, res, 200, challenge);
      return;
    }
    const token = createSession(user, req, body.timezone);
    sendJSON(req, res, 200, { ...meState(user), csrfToken: csrfForToken(token) }, { "Set-Cookie": sessionCookie(req, user, token) });
    return;
  }

  /* Second sign-in step for a reviewer with a passkey. */
  if (pathname === "/api/auth/login/passkey" && method === "POST") {
    const ip = clientIP(req);
    if (!allow(`login-passkey:${ip}`, 30, 10 * 60 * 1000)) throw fail(429, "Too many sign-in attempts. Wait a few minutes and try again.");
    const body = await readJSONBody(req);
    const challenge = String(body.challenge == null ? "" : body.challenge).trim();
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(challenge)) {
      const error = fail(400, "This sign-in has expired. Sign in again.");
      error.code = "login_expired";
      throw error;
    }
    const rows = Array.isArray(db.reviewerLogins) ? db.reviewerLogins : [];
    const row = rows.find((item) => item && item.kind === "passkey" && item.challengeHash === sha256(challenge));
    const now = Date.now();
    const expired = () => {
      const error = fail(400, "This passkey sign-in has expired. Sign in again.");
      error.code = "login_expired";
      return error;
    };
    if (!row || row.expiresAt <= now || (Number(row.attempts) || 0) >= REVIEWER_CODE_MAX_ATTEMPTS) {
      if (row) {
        db.reviewerLogins = rows.filter((item) => item !== row);
        saveDB();
      }
      throw expired();
    }
    const user = db.users.find((item) => item.id === row.userId);
    if (!user || user.suspended || !isVerified(user) || user.role !== "admin") {
      db.reviewerLogins = rows.filter((item) => item !== row);
      saveDB();
      throw expired();
    }
    const credentialId = cleanText(body.credentialId, 1024);
    const passkey = passkeysForUser(user.id).find((item) => item.credentialId === credentialId);
    if (!passkey) throw fail(400, "This passkey is not set up for this account.");
    let verified;
    try {
      const cfg = webauthnConfig(req);
      verified = webauthn.verifyAssertion({
        authenticatorData: body.authenticatorData,
        clientDataJSON: body.clientDataJSON,
        signature: body.signature,
        credentialPublicKeyJwk: passkey.publicKeyJwk,
        expectedChallenge: challenge,
        expectedOrigin: cfg.origin,
        expectedRpId: cfg.rpId,
        previousSignCount: passkey.signCount
      });
    } catch (error) {
      row.attempts = (Number(row.attempts) || 0) + 1;
      if (row.attempts >= REVIEWER_CODE_MAX_ATTEMPTS) {
        db.reviewerLogins = rows.filter((item) => item !== row);
        saveDB();
        const locked = fail(400, "Too many failed passkey attempts. Sign in again.");
        locked.code = "login_expired";
        throw locked;
      }
      saveDB();
      throw fail(400, "Passkey sign-in failed. Try again.");
    }
    db.reviewerLogins = rows.filter((item) => item !== row);
    passkey.signCount = Number(verified.signCount) || passkey.signCount || 0;
    passkey.lastUsedAt = nowISO();
    const timezone = cleanText(body.timezone, 60) || row.timezone || "";
    const token = createSession(user, req, timezone);
    sendJSON(req, res, 200, { ...meState(user), csrfToken: csrfForToken(token) }, { "Set-Cookie": sessionCookie(req, user, token) });
    return;
  }

  /* Second sign-in step for a reviewer: check the one-time code and make the short session. */
  if (pathname === "/api/auth/login/code" && method === "POST") {
    const ip = clientIP(req);
    if (!allow(`login-code:${ip}`, 30, 10 * 60 * 1000)) throw fail(429, "Too many sign-in attempts. Wait a few minutes and try again.");
    const body = await readJSONBody(req);
    const challenge = String(body.challenge == null ? "" : body.challenge).trim();
    const code = String(body.code == null ? "" : body.code).trim();
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(challenge)) {
      const error = fail(400, "This sign-in has expired. Sign in again.");
      error.code = "login_expired";
      throw error;
    }
    const rows = Array.isArray(db.reviewerLogins) ? db.reviewerLogins : [];
    const row = rows.find((item) => item && item.challengeHash === sha256(challenge));
    const now = Date.now();
    const expired = () => {
      const error = fail(400, "This sign-in code has expired. Sign in again to get a new code.");
      error.code = "login_expired";
      return error;
    };
    if (!row || row.expiresAt <= now || (Number(row.attempts) || 0) >= REVIEWER_CODE_MAX_ATTEMPTS) {
      if (row) {
        db.reviewerLogins = rows.filter((item) => item !== row);
        saveDB();
      }
      throw expired();
    }
    const user = db.users.find((item) => item.id === row.userId);
    if (!user || user.suspended || !isVerified(user) || user.role !== "admin") {
      db.reviewerLogins = rows.filter((item) => item !== row);
      saveDB();
      throw expired();
    }
    const expected = String(row.codeHash || "");
    const actual = hashCode(code, row.codeSalt || "");
    if (!/^\d{6}$/.test(code) || !safeEqual(actual, expected)) {
      row.attempts = (Number(row.attempts) || 0) + 1;
      if (row.attempts >= REVIEWER_CODE_MAX_ATTEMPTS) {
        db.reviewerLogins = rows.filter((item) => item !== row);
        saveDB();
        const locked = fail(400, "Too many wrong codes. Sign in again to get a new code.");
        locked.code = "login_expired";
        throw locked;
      }
      saveDB();
      throw fail(400, "That code is not correct. Check the code and try again.", { code: "Check the code and try again." });
    }
    /* One-time code: drop the pending row before making the session. */
    db.reviewerLogins = rows.filter((item) => item !== row);
    const timezone = cleanText(body.timezone, 60) || row.timezone || "";
    const token = createSession(user, req, timezone);
    sendJSON(req, res, 200, { ...meState(user), csrfToken: csrfForToken(token) }, { "Set-Cookie": sessionCookie(req, user, token) });
    return;
  }

  /* Send a new one-time code for a pending reviewer sign-in. A passkey challenge can switch to email code. */
  if (pathname === "/api/auth/login/code/resend" && method === "POST") {
    const ip = clientIP(req);
    if (!allow(`login-code-resend:${ip}`, 15, 10 * 60 * 1000)) throw fail(429, "Too many code requests. Wait a few minutes and try again.");
    const body = await readJSONBody(req);
    const challenge = String(body.challenge == null ? "" : body.challenge).trim();
    const rows = Array.isArray(db.reviewerLogins) ? db.reviewerLogins : [];
    const row = /^[A-Za-z0-9_-]{32,128}$/.test(challenge) ? rows.find((item) => item && item.challengeHash === sha256(challenge)) : null;
    if (!row || row.expiresAt <= Date.now()) {
      if (row) {
        db.reviewerLogins = rows.filter((item) => item !== row);
        saveDB();
      }
      const expired = fail(400, "This sign-in has expired. Sign in again to get a new code.");
      expired.code = "login_expired";
      throw expired;
    }
    if (!allow(`login-code-resend-row:${row.id}`, 3, 10 * 60 * 1000)) {
      throw fail(429, "We sent several codes already. Wait a few minutes and try again.");
    }
    const payload = await resendReviewerChallenge(req, row);
    sendJSON(req, res, 200, { ...payload, challenge });
    return;
  }

  if (pathname === "/api/auth/logout" && method === "POST") {
    const token = parseCookies(req)[COOKIE_NAME];
    if (token) {
      const tokenHash = sha256(token);
      db.sessions = db.sessions.filter((session) => session.tokenHash !== tokenHash);
      saveDB();
    }
    sendJSON(req, res, 200, { ok: true }, { "Set-Cookie": cookieHeader(req, "", 0) });
    return;
  }

  /* Open the link from the sign-up email. Marks the email verified and signs the user in. */
  if (pathname === "/api/auth/verify" && method === "POST") {
    const ip = clientIP(req);
    if (!allow(`verify:${ip}`, 20, 15 * 60 * 1000)) throw fail(429, "Too many verification attempts. Wait a few minutes and try again.");
    const body = await readJSONBody(req);
    const token = String(body.token == null ? "" : body.token).trim();
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw fail(400, "This verification link is not valid. Sign in and ask for a new link.");
    const now = Date.now();
    const row = db.emailVerifications.find((item) => item.tokenHash === sha256(token));
    const user = row ? db.users.find((item) => item.id === row.userId) : null;
    if (!row || !user || row.expiresAt <= now) {
      const pruned = db.emailVerifications.length !== db.emailVerifications.filter((item) => item.expiresAt > now).length;
      db.emailVerifications = db.emailVerifications.filter((item) => item.expiresAt > now);
      if (pruned) saveDB();
      throw fail(400, "This verification link is invalid or has expired. Sign in and ask for a new link.");
    }

    /* One-time link: drop every verification row for this user. */
    db.emailVerifications = db.emailVerifications.filter((item) => item.userId !== user.id);
    const firstVerification = !user.emailVerifiedAt;
    if (!user.emailVerifiedAt) user.emailVerifiedAt = nowISO();
    if (firstVerification) {
      notifyUser(user.id, {
        kind: "account",
        title: "Welcome to TeleForge",
        body: "Your email is verified. Save extensions, follow your submissions, and see account updates here.",
        href: "#browse"
      });
    }
    if (user.role === "admin") {
      saveDB();
      const challenge = await startReviewerChallenge(req, user, body.timezone);
      sendJSON(req, res, 200, { ...challenge, message: `Email verified. ${challenge.message}` });
      return;
    }
    const sessionToken = createSession(user, req, body.timezone);
    sendJSON(req, res, 200, { ...meState(user), csrfToken: csrfForToken(sessionToken), message: "Email verified. You are signed in." }, { "Set-Cookie": sessionCookie(req, user, sessionToken) });
    return;
  }

  /* ----- Passkeys for reviewer accounts ----- */
  if (pathname === "/api/me/passkeys" && method === "GET") {
    const user = requireAdmin(req);
    sendJSON(req, res, 200, { passkeys: passkeysForUser(user.id).map(publicPasskey) });
    return;
  }
  if (pathname === "/api/me/passkeys/options" && method === "POST") {
    const user = requireAdmin(req);
    if (!allow(`passkey-options:${user.id}`, 20, 10 * 60 * 1000)) throw fail(429, "Slow down. Try again in a little while.");
    const existing = passkeysForUser(user.id);
    if (existing.length >= 10) throw fail(400, "This account has 10 passkeys. Remove one before you add another.");
    const challenge = putWebauthnChallenge(user.id, "register");
    sendJSON(req, res, 200, { publicKey: passkeyOptions(req, user, challenge, existing) });
    return;
  }
  if (pathname === "/api/me/passkeys" && method === "POST") {
    const user = requireAdmin(req);
    if (!allow(`passkey-register:${user.id}`, 20, 10 * 60 * 1000)) throw fail(429, "Slow down. Try again in a little while.");
    const body = await readJSONBody(req);
    checkReviewerPassword(user, body.confirmPassword, "add a passkey", "passkey-confirm");
    const expectedChallenge = takeWebauthnChallenge(user.id, "register");
    let verified;
    try {
      const cfg = webauthnConfig(req);
      verified = webauthn.verifyRegistration({
        attestationObject: body.attestationObject,
        clientDataJSON: body.clientDataJSON,
        expectedChallenge,
        expectedOrigin: cfg.origin,
        expectedRpId: cfg.rpId
      });
    } catch (error) {
      throw fail(400, "Could not check this passkey. Try again.");
    }
    if (!verified || !verified.credentialId || !verified.publicKeyJwk) throw fail(400, "Could not check this passkey. Try again.");
    if ((Array.isArray(db.passkeys) ? db.passkeys : []).some((row) => row && row.credentialId === verified.credentialId)) {
      throw fail(409, "This passkey is already added.");
    }
    if (!Array.isArray(db.passkeys)) db.passkeys = [];
    const row = {
      id: newId("pky"),
      userId: user.id,
      credentialId: verified.credentialId,
      publicKeyJwk: verified.publicKeyJwk,
      algorithm: verified.algorithm,
      signCount: Number(verified.signCount) || 0,
      label: cleanText(body.label, 40) || "Passkey",
      createdAt: nowISO(),
      lastUsedAt: null
    };
    db.passkeys.push(row);
    saveDB();
    emailSecurityAlert(user, "Passkey added to your TeleForge account", `A new passkey (${row.label}) was added at ${nowISO()} from ${clientIP(req)}.\n\nIf this was not you, remove it in your account dialog and change your password.`);
    sendJSON(req, res, 201, { ok: true, passkey: publicPasskey(row), passkeys: passkeysForUser(user.id).map(publicPasskey) });
    return;
  }
  const passkeyDeleteMatch = pathname.match(/^\/api\/me\/passkeys\/([^/]+)$/);
  if (passkeyDeleteMatch && method === "DELETE") {
    const user = requireAdmin(req);
    let body = {};
    if (String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
      try { body = await readJSONBody(req); } catch (error) { body = {}; }
    }
    checkReviewerPassword(user, body.confirmPassword != null ? body.confirmPassword : req.headers["x-confirm-password"], "remove a passkey", "passkey-confirm");
    const id = decodeParam(passkeyDeleteMatch[1]);
    const rows = Array.isArray(db.passkeys) ? db.passkeys : [];
    const row = rows.find((item) => item && item.userId === user.id && item.id === id);
    if (!row) throw fail(404, "Passkey not found.");
    db.passkeys = rows.filter((item) => item !== row);
    db.reviewerLogins = (Array.isArray(db.reviewerLogins) ? db.reviewerLogins : []).filter((item) => item && !(item.userId === user.id && item.kind === "passkey"));
    saveDB();
    emailSecurityAlert(user, "Passkey removed from your TeleForge account", `The passkey (${row.label || "Passkey"}) was removed at ${nowISO()} from ${clientIP(req)}.`);
    sendJSON(req, res, 200, { ok: true, passkeys: passkeysForUser(user.id).map(publicPasskey) });
    return;
  }

  /* Open the link from a reviewer invite: makes the reviewer account and signs the person in. */
  if (pathname === "/api/auth/invite/accept" && method === "POST") {
    const ip = clientIP(req);
    if (!allow(`invite-accept:${ip}`, 20, 15 * 60 * 1000)) throw fail(429, "Too many attempts. Wait a few minutes and try again.");
    const body = await readJSONBody(req);
    const token = String(body.token == null ? "" : body.token).trim();
    const password = String(body.password == null ? "" : body.password);
    const givenName = cleanText(body.name, 60);
    const fields = {};
    if (password.length < 8) fields.password = "Use a password of at least 8 characters.";
    if (password.length > 200) fields.password = "Keep your password to 200 characters or fewer.";
    if (Object.keys(fields).length) throw fail(400, Object.values(fields)[0], fields);

    const now = Date.now();
    const live = (Array.isArray(db.reviewerInvites) ? db.reviewerInvites : []).filter((row) => row && row.expiresAt > now);
    const row = /^[A-Za-z0-9_-]{32,128}$/.test(token) ? live.find((item) => item.tokenHash === sha256(token)) : null;
    if (!row) {
      if ((db.reviewerInvites || []).length !== live.length) {
        db.reviewerInvites = live;
        saveDB();
      }
      throw fail(400, "This invite link is invalid or has expired. Ask a reviewer for a new invite.");
    }
    if (db.users.some((user) => user.email === row.email)) {
      db.reviewerInvites = live.filter((item) => item.email !== row.email);
      saveDB();
      throw fail(409, "An account with this email already exists. Sign in instead.");
    }
    const name = givenName.length >= 2 ? givenName : (row.name && row.name.length >= 2 ? row.name : "");
    if (!name) throw fail(400, "Enter your name.", { name: "Enter your name." });

    const salt = crypto.randomBytes(16).toString("hex");
    const user = {
      id: newId("usr"),
      name,
      email: row.email,
      salt,
      hash: hashPassword(password, salt),
      role: "admin",
      emailVerifiedAt: nowISO(),
      createdAt: nowISO(),
      invitedBy: row.invitedBy || ""
    };
    db.users.push(user);
    /* One-time link: drop every invite row for this email. */
    db.reviewerInvites = live.filter((item) => item.email !== row.email);
    const inviter = db.users.find((item) => item.email === row.invitedBy && item.id !== user.id);
    if (inviter) {
      notifyUser(inviter.id, {
        kind: "account",
        title: "New reviewer joined",
        body: `${name} (${row.email}) accepted your invite and can now open the admin panel.`,
        href: "#browse"
      });
    }
    logAdmin({ email: user.email }, "user-invite-accept", `Accepted the reviewer invite from ${row.invitedBy || "a reviewer"} and joined as a reviewer`);
    saveDB();
    const challenge = await startReviewerChallenge(req, user, body.timezone);
    sendJSON(req, res, 200, { ...challenge, message: `Your reviewer account is ready. ${challenge.message}` });
    return;
  }

  /* Send a fresh verification link. The answer is the same for known and unknown emails. */
  if (pathname === "/api/auth/verify/resend" && method === "POST") {
    if (!mailConfigured()) {
      const error = fail(503, "Email verification is not set up on this server yet.");
      error.safe = true;
      throw error;
    }
    const ip = clientIP(req);
    if (!allow(`verify-resend:${ip}`, 10, 15 * 60 * 1000)) throw fail(429, "Too many verification emails. Wait a few minutes and try again.");
    const body = await readJSONBody(req);
    const email = cleanText(body.email, 160).toLowerCase();
    if (!isEmail(email)) throw fail(400, "Enter a valid email address.", { email: "Enter a valid email address." });
    if (!allow(`verify-resend-email:${email}`, 3, 15 * 60 * 1000)) throw fail(429, "Too many verification emails for this address. Wait a few minutes and try again.");
    const generic = { ok: true, message: "If an account needs verification, we sent a new link. Check your inbox and spam folder." };
    const user = db.users.find((item) => item.email === email);
    if (user && !isVerified(user)) await issueVerification(req, user);
    sendJSON(req, res, 200, generic);
    return;
  }

  /* Change the password of the signed-in user. Other sessions end; this device stays signed in. */
  if (pathname === "/api/auth/password" && method === "POST") {
    const user = requireUser(req);
    if (!allow(`password:${user.id}`, 10, 15 * 60 * 1000)) throw fail(429, "Too many password attempts. Wait a few minutes and try again.");
    const body = await readJSONBody(req);
    const currentPassword = String(body.currentPassword == null ? "" : body.currentPassword);
    const newPassword = String(body.newPassword == null ? "" : body.newPassword);
    const fields = {};
    if (!currentPassword) fields.currentPassword = "Enter your current password.";
    else if (!verifyPassword(currentPassword, user)) fields.currentPassword = "Your current password is not correct.";
    if (newPassword.length < 8) fields.newPassword = "Use a password of at least 8 characters.";
    else if (newPassword.length > 200) fields.newPassword = "Keep your password to 200 characters or fewer.";
    else if (newPassword === currentPassword) fields.newPassword = "Choose a password that is different from your current one.";
    if (Object.keys(fields).length) throw fail(400, Object.values(fields)[0], fields);

    user.salt = crypto.randomBytes(16).toString("hex");
    user.hash = hashPassword(newPassword, user.salt);
    user.passwordChangedAt = nowISO();
    const oldSession = sessionForToken(parseCookies(req)[COOKIE_NAME]);
    const oldTimezone = oldSession ? oldSession.timezone || "" : "";
    /* Changing the password ends every old session and gives this device a fresh session and CSRF token. */
    db.sessions = db.sessions.filter((session) => session.userId !== user.id);
    db.passwordResets = db.passwordResets.filter((row) => row.userId !== user.id);
    db.reviewerLogins = (Array.isArray(db.reviewerLogins) ? db.reviewerLogins : []).filter((row) => row && row.userId !== user.id);
    const token = createSession(user, req, oldTimezone, { silent: true });
    notifyUser(user.id, {
      kind: "security",
      title: "Password changed",
      body: "Your password was changed. Other devices were signed out.",
      href: "#account"
    });
    saveDB();
    sendJSON(req, res, 200, { ...meState(user), csrfToken: csrfForToken(token), message: "Password updated. You are still signed in on this device." }, { "Set-Cookie": sessionCookie(req, user, token) });
    return;
  }

  /* End the sessions of the signed-in user on other devices. This device stays signed in. No password is needed. */
  if (pathname === "/api/auth/sessions/end-others" && method === "POST") {
    const user = requireUser(req);
    if (!allow(`end-others:${user.id}`, 20, 15 * 60 * 1000)) throw fail(429, "Too many requests. Wait a few minutes and try again.");
    const token = parseCookies(req)[COOKIE_NAME];
    const currentHash = token ? sha256(token) : "";
    const before = db.sessions.length;
    db.sessions = db.sessions.filter((session) => session.userId !== user.id || session.tokenHash === currentHash);
    const ended = before - db.sessions.length;
    if (ended > 0) {
      notifyUser(user.id, {
        kind: "security",
        title: "Other devices were signed out",
        body: `We ended ${ended} other ${ended === 1 ? "session" : "sessions"}. This device stays signed in.`,
        href: "#account"
      });
      saveDB();
    }
    const message = ended === 0
      ? "No other devices were signed in."
      : ended === 1
        ? "Signed out of 1 other device."
        : `Signed out of ${ended} other devices.`;
    sendJSON(req, res, 200, { ...meState(user), ended, message });
    return;
  }

  /* Delete the signed-in account, its private data, and all of its listings, including live ones. */
  if (pathname === "/api/auth/delete" && method === "POST") {
    const user = requireUser(req);
    /* A borrowed session must not be enough. Check the password and limit guesses per account. */
    if (!allow(`delete:${user.id}`, 10, 15 * 60 * 1000)) throw fail(429, "Too many password attempts. Wait a few minutes and try again.");
    const body = await readJSONBody(req);
    if (body.confirm !== true && body.confirm !== "delete") {
      throw fail(400, "Confirm that you want to delete your account.");
    }
    const currentPassword = String(body.currentPassword == null ? "" : body.currentPassword);
    if (!currentPassword) {
      throw fail(400, "Enter your password to delete your account.", { currentPassword: "Enter your password to delete your account." });
    }
    if (!verifyPassword(currentPassword, user)) {
      throw fail(400, "Your password is not correct.", { currentPassword: "Your password is not correct." });
    }
    /* The store must keep at least one reviewer. */
    if (user.role === "admin" && db.users.filter((item) => item.role === "admin").length <= 1) {
      throw fail(409, "Keep at least one reviewer. Make another account a reviewer before you delete yours.");
    }
    /* Every submission goes with the account. Approved listings also leave the store. */
    const ownedSubmissions = db.submissions.filter((sub) => sub.userId === user.id);
    const removedRefs = new Set(ownedSubmissions.map((sub) => sub.ref));
    const approvedIds = new Set(ownedSubmissions.filter((sub) => sub.status === "approved").map((sub) => `c-${sub.ref.toLowerCase()}`));
    const removedPublished = db.published.filter((pub) => removedRefs.has(pub.ref) || approvedIds.has(pub.id));
    const removedStoreIds = new Set(removedPublished.map((pub) => pub.id));
    for (const item of Array.isArray(db.takenDown) ? db.takenDown : []) {
      if (item && item.id && (removedRefs.has(item.ref) || removedStoreIds.has(item.id))) removedStoreIds.add(item.id);
    }
    const removedMedia = (Array.isArray(db.media) ? db.media : []).filter((row) => row && row.userId === user.id);
    /* Other users who saved one of the removed listings get a notification after the rows are gone. */
    const displacedSaved = db.saved.filter((row) => row.userId !== user.id && removedStoreIds.has(row.extId));
    db.users = db.users.filter((item) => item.id !== user.id);
    db.sessions = db.sessions.filter((session) => session.userId !== user.id);
    /* Saved-list rows for the removed listings go too, so they do not linger for other users. */
    db.saved = db.saved.filter((row) => row.userId !== user.id && !removedStoreIds.has(row.extId));
    db.sync = (Array.isArray(db.sync) ? db.sync : []).filter((row) => row.userId !== user.id);
    db.submissions = db.submissions.filter((sub) => sub.userId !== user.id);
    db.published = db.published.filter((pub) => !removedRefs.has(pub.ref) && !removedStoreIds.has(pub.id));
    db.showcaseRequests = db.showcaseRequests.filter((item) => item.userId !== user.id && !removedRefs.has(item.submissionRef));
    db.telegramLinks = db.telegramLinks.filter((item) => item.userId !== user.id);
    db.telegramConnected = db.telegramConnected.filter((item) => item.userId !== user.id && !(item.extId && removedStoreIds.has(item.extId)));
    db.telegramTickets = db.telegramTickets.filter((item) => item.userId !== user.id);
    db.follows = (Array.isArray(db.follows) ? db.follows : []).filter((item) => item.userId !== user.id && item.builderId !== user.id);
    const removedReviews = (Array.isArray(db.reviews) ? db.reviews : []).filter((item) => item && (item.userId === user.id || removedStoreIds.has(item.extId)));
    const removedQuestions = (Array.isArray(db.questions) ? db.questions : []).filter((item) => item && (item.userId === user.id || removedStoreIds.has(item.extId)));
    const removedFeedback = (Array.isArray(db.listingFeedback) ? db.listingFeedback : []).filter((item) => item && (item.userId === user.id || removedStoreIds.has(item.extId)));
    const removedReviewIds = new Set(removedReviews.map((item) => item.id).filter(Boolean));
    const removedQuestionIds = new Set(removedQuestions.map((item) => item.id).filter(Boolean));
    const removedFeedbackIds = new Set(removedFeedback.map((item) => item.id).filter(Boolean));
    db.reviews = (Array.isArray(db.reviews) ? db.reviews : []).filter((item) => !removedReviews.includes(item));
    db.questions = (Array.isArray(db.questions) ? db.questions : []).filter((item) => !removedQuestions.includes(item));
    db.listingFeedback = (Array.isArray(db.listingFeedback) ? db.listingFeedback : []).filter((item) => !removedFeedback.includes(item));
    db.collections = (Array.isArray(db.collections) ? db.collections : []).filter((item) => item && item.userId !== user.id);
    db.builderProfiles = (Array.isArray(db.builderProfiles) ? db.builderProfiles : []).filter((item) => item && item.userId !== user.id);
    db.takenDown = (Array.isArray(db.takenDown) ? db.takenDown : []).filter((item) => !(item && ((item.ref && removedRefs.has(item.ref)) || removedStoreIds.has(item.id))));
    db.contentReports = (Array.isArray(db.contentReports) ? db.contentReports : []).filter((item) => {
      if (!item || item.reporterId === user.id) return false;
      if (item.extId && removedStoreIds.has(item.extId)) return false;
      if (item.targetType === "review" && removedReviewIds.has(item.targetId)) return false;
      if ((item.targetType === "question" || item.targetType === "answer") && removedQuestionIds.has(item.targetId)) return false;
      if (item.targetType === "feedback" && removedFeedbackIds.has(item.targetId)) return false;
      return true;
    });
    db.listingEdits = (Array.isArray(db.listingEdits) ? db.listingEdits : []).filter((item) => item && item.userId !== user.id && !removedStoreIds.has(item.listingId));
    db.builderTokens = (Array.isArray(db.builderTokens) ? db.builderTokens : []).filter((item) => item.userId !== user.id);
    db.installs = (Array.isArray(db.installs) ? db.installs : []).filter((item) => item && item.userId !== user.id && !removedStoreIds.has(item.extId));
    db.installSessions = (Array.isArray(db.installSessions) ? db.installSessions : []).filter((item) => item && item.userId !== user.id && !removedStoreIds.has(item.extId));
    db.installConfigs = (Array.isArray(db.installConfigs) ? db.installConfigs : []).filter((item) => item && !removedStoreIds.has(item.extId));
    db.installUpdates = (Array.isArray(db.installUpdates) ? db.installUpdates : []).filter((item) => item && !removedStoreIds.has(item.extId));
    db.passkeys = (Array.isArray(db.passkeys) ? db.passkeys : []).filter((item) => item && item.userId !== user.id);
    (Array.isArray(db.adminApprovals) ? db.adminApprovals : []).forEach((item) => {
      if (item && (item.requestedBy === user.id || (item.targetId === user.id && item.action === "role"))) removeApprovalFile(item);
    });
    db.adminApprovals = (Array.isArray(db.adminApprovals) ? db.adminApprovals : []).filter((item) => item && item.requestedBy !== user.id && !(item.targetId === user.id && item.action === "role"));
    db.pushSubscriptions = (Array.isArray(db.pushSubscriptions) ? db.pushSubscriptions : []).filter((item) => item.userId !== user.id);
    db.issueReports = (Array.isArray(db.issueReports) ? db.issueReports : []).filter((item) => item.userId !== user.id);
    db.passwordResets = db.passwordResets.filter((item) => item.userId !== user.id);
    db.emailVerifications = db.emailVerifications.filter((item) => item.userId !== user.id);
    db.reviewerLogins = (Array.isArray(db.reviewerLogins) ? db.reviewerLogins : []).filter((item) => item && item.userId !== user.id);
    db.notifications = (Array.isArray(db.notifications) ? db.notifications : []).filter((item) => item.userId !== user.id);
    const remainingMediaRefs = JSON.stringify({ published: db.published, submissions: db.submissions, takenDown: db.takenDown, showcaseRequests: db.showcaseRequests });
    const deleteMediaNames = removedMedia.filter((row) => row.filename && !remainingMediaRefs.includes(row.filename)).map((row) => row.filename);
    if (deleteMediaNames.length) {
      const deleteMediaSet = new Set(deleteMediaNames);
      db.media = (Array.isArray(db.media) ? db.media : []).filter((row) => !(row && deleteMediaSet.has(row.filename)));
      removeMediaFiles(deleteMediaNames);
    }
    removedStoreIds.forEach((storeId) => { if (db.stats && typeof db.stats === "object") delete db.stats[storeId]; dropCompatFor(storeId); });
    /* Reviewers see a notice in the review queue, and get an email when mail is on. */
    let notice = null;
    if (removedPublished.length) {
      notice = {
        id: newId("notice"),
        kind: "account_deleted",
        createdAt: nowISO(),
        listings: removedPublished.map((pub) => ({ id: pub.id, ref: pub.ref || "", name: pub.name || "Untitled listing" }))
      };
      db.reviewerNotices.unshift(notice);
      if (db.reviewerNotices.length > MAX_REVIEWER_NOTICES) db.reviewerNotices.length = MAX_REVIEWER_NOTICES;
    }
    displacedSaved.forEach((row) => {
      const pub = removedPublished.find((item) => item.id === row.extId);
      if (!pub) return;
      notifyUser(row.userId, {
        kind: "listing",
        title: "A saved listing was removed",
        body: `${pub.name || "A listing you saved"} is no longer available in the store, so it was taken out of your saved list.`,
        href: "#browse"
      });
    });
    if (removedPublished.length) {
      notifyAdmins({
        kind: "review",
        title: "Live listing removed with a deleted account",
        body: `${removedPublished.map((pub) => pub.name || "Untitled listing").join(", ")} was removed because its builder deleted the account.`,
        href: "#admin"
      });
    }
    saveDB();
    sendJSON(req, res, 200, { ok: true, message: "Your account was deleted." }, { "Set-Cookie": cookieHeader(req, "", 0) });
    if (notice) {
      console.log(`Account deletion removed ${notice.listings.length} live listing(s); reviewers were told.`);
      /* Send email after the reply so the delete does not wait on the mail server. */
      emailReviewersAboutRemovedListings(notice.listings, user.email).catch((error) => console.warn("Reviewer notice email failed:", error.message));
    }
    return;
  }

  /* Ask for a reset link. The answer is the same for known and unknown emails. */
  if (pathname === "/api/auth/forgot" && method === "POST") {
    if (!mailConfigured()) {
      const error = fail(503, "Password reset by email is not set up on this server yet.");
      error.safe = true;
      throw error;
    }
    const ip = clientIP(req);
    if (!allow(`forgot:${ip}`, 10, 15 * 60 * 1000)) throw fail(429, "Too many reset requests. Wait a few minutes and try again.");
    const body = await readJSONBody(req);
    const email = cleanText(body.email, 160).toLowerCase();
    if (!isEmail(email)) throw fail(400, "Enter a valid email address.", { email: "Enter a valid email address." });
    if (!allow(`forgot-email:${email}`, 3, 15 * 60 * 1000)) throw fail(429, "Too many reset requests for this email. Wait a few minutes and try again.");
    const generic = { ok: true, message: "If an account exists for this email, we sent a reset link. Check your inbox and spam folder." };
    const user = db.users.find((item) => item.email === email);
    /* An unverified account cannot reset its way past verification. */
    if (!user || !isVerified(user)) {
      sendJSON(req, res, 200, generic);
      return;
    }

    const now = Date.now();
    db.passwordResets = db.passwordResets.filter((row) => row.expiresAt > now && row.userId !== user.id);
    const token = crypto.randomBytes(32).toString("base64url");
    db.passwordResets.push({
      tokenHash: sha256(token),
      userId: user.id,
      createdAt: new Date(now).toISOString(),
      expiresAt: now + RESET_TTL_MS
    });
    if (db.passwordResets.length > 500) db.passwordResets = db.passwordResets.slice(-500);
    saveDB();

    const link = `${siteBaseURL(req) || `http://localhost:${PORT}`}/?reset=${encodeURIComponent(token)}`;
    const mail = resetEmail(user, link);
    queueMail(mailMessageFor(user, "Reset your TeleForge password", mail.text, mail.html), "Password reset email");
    sendJSON(req, res, 200, generic);
    return;
  }

  /* Set a new password with a reset link token. Signs the user in and ends old sessions. */
  if (pathname === "/api/auth/reset" && method === "POST") {
    const ip = clientIP(req);
    if (!allow(`reset:${ip}`, 10, 15 * 60 * 1000)) throw fail(429, "Too many reset attempts. Wait a few minutes and try again.");
    const body = await readJSONBody(req);
    const token = String(body.token == null ? "" : body.token).trim();
    const password = String(body.password == null ? "" : body.password);
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw fail(400, "This reset link is not valid. Request a new one.");
    const fields = {};
    if (password.length < 8) fields.password = "Use a password of at least 8 characters.";
    if (password.length > 200) fields.password = "Keep your password to 200 characters or fewer.";
    if (Object.keys(fields).length) throw fail(400, Object.values(fields)[0], fields);

    const now = Date.now();
    const tokenHash = sha256(token);
    const row = db.passwordResets.find((item) => item.tokenHash === tokenHash);
    const user = row ? db.users.find((item) => item.id === row.userId) : null;
    if (!row || !user || !isVerified(user) || row.expiresAt <= now) {
      const pruned = db.passwordResets.length !== db.passwordResets.filter((item) => item.expiresAt > now).length;
      db.passwordResets = db.passwordResets.filter((item) => item.expiresAt > now);
      if (pruned) saveDB();
      throw fail(400, "This reset link is invalid or has expired. Request a new one.");
    }

    user.salt = crypto.randomBytes(16).toString("hex");
    user.hash = hashPassword(password, user.salt);
    user.passwordChangedAt = nowISO();
    /* One-time link: drop every reset row for this user and sign out old sessions. */
    db.passwordResets = db.passwordResets.filter((item) => item.userId !== user.id);
    db.sessions = db.sessions.filter((session) => session.userId !== user.id);
    db.reviewerLogins = (Array.isArray(db.reviewerLogins) ? db.reviewerLogins : []).filter((item) => item && item.userId !== user.id);
    notifyUser(user.id, {
      kind: "security",
      title: "Password reset",
      body: "Your password was reset by email. Other devices were signed out.",
      href: "#account"
    });
    if (user.role === "admin") {
      saveDB();
      const challenge = await startReviewerChallenge(req, user, body.timezone);
      sendJSON(req, res, 200, challenge);
      return;
    }
    const sessionToken = createSession(user, req, body.timezone);
    sendJSON(req, res, 200, { ...meState(user), csrfToken: csrfForToken(sessionToken) }, { "Set-Cookie": sessionCookie(req, user, sessionToken) });
    return;
  }

  if (pathname === "/api/auth/me" && method === "GET") {
    const user = requireUser(req);
    sendJSON(req, res, 200, { ...meState(user), csrfToken: ensureSessionCsrf(req) });
    return;
  }

  /* ----- Account: saved list and submissions ----- */
  if (pathname === "/api/me" && method === "GET") {
    const user = requireUser(req);
    sendJSON(req, res, 200, { ...meState(user), csrfToken: ensureSessionCsrf(req) });
    return;
  }

  /* Signed-in devices for the account dialog. Each row has the device, place, and last activity. */
  if (pathname === "/api/me/sessions" && method === "GET") {
    const user = requireUser(req);
    const token = parseCookies(req)[COOKIE_NAME];
    const currentHash = token ? sha256(token) : "";
    sendJSON(req, res, 200, { sessions: sessionsForUser(user.id, currentHash), generatedAt: nowISO() });
    return;
  }

  /* Sign out one device of the signed-in account. The session id is an opaque row id, never a token. */
  const sessionEndMatch = pathname.match(/^\/api\/me\/sessions\/([^/]+)\/end$/);
  if (sessionEndMatch && method === "POST") {
    const user = requireUser(req);
    if (!allow(`session-end:${user.id}`, 60, 15 * 60 * 1000)) throw fail(429, "Too many sign-out requests. Wait a few minutes and try again.");
    const id = decodeParam(sessionEndMatch[1]);
    if (!/^ses_[A-Za-z0-9_-]{1,64}$/.test(id)) throw fail(400, "Unknown device.");
    const token = parseCookies(req)[COOKIE_NAME];
    const currentHash = token ? sha256(token) : "";
    const session = db.sessions.find((item) => item.id === id && item.userId === user.id);
    if (!session) throw fail(404, "That device is no longer signed in.");
    const isCurrent = Boolean(currentHash) && session.tokenHash === currentHash;
    const device = session.device || "Unknown device";
    db.sessions = db.sessions.filter((item) => item !== session);
    saveDB();
    const message = isCurrent ? "Signed out of this device." : `Signed out of ${device}.`;
    const payload = { ok: true, endedId: id, device, signedOutCurrent: isCurrent, message };
    if (isCurrent) {
      sendJSON(req, res, 200, payload, { "Set-Cookie": cookieHeader(req, "", 0) });
    } else {
      sendJSON(req, res, 200, payload);
    }
    return;
  }

  /* Cloud backup of settings: theme, keyboard shortcuts, applied rules, and saved extensions. */
  if (pathname === "/api/me/sync" && method === "GET") {
    const user = requireUser(req);
    const row = syncFor(user.id);
    if (!row) {
      sendJSON(req, res, 200, { exists: false, backup: null, updatedAt: null });
      return;
    }
    sendJSON(req, res, 200, { exists: true, backup: row.backup, updatedAt: row.updatedAt });
    return;
  }

  if (pathname === "/api/me/sync" && method === "PUT") {
    const user = requireUser(req);
    if (!allow(`sync:${user.id}`, 40, 10 * 60 * 1000)) throw fail(429, "Slow down. Try again in a little while.");
    const body = await readJSONBody(req);
    const backup = sanitizeBackup(body && body.backup);
    if (!backup) throw fail(400, "This backup is not valid. Use a TeleForge backup file (format 1).");
    const serialized = JSON.stringify(backup);
    if (serialized.length > 48 * 1024) throw fail(413, "This backup is too large. Use a smaller file.");
    const stamp = nowISO();
    let row = syncFor(user.id);
    if (row) {
      row.backup = backup;
      row.updatedAt = stamp;
    } else {
      if (!Array.isArray(db.sync)) db.sync = [];
      row = { userId: user.id, backup, updatedAt: stamp };
      db.sync.push(row);
    }
    saveDB();
    sendJSON(req, res, 200, { exists: true, backup: row.backup, updatedAt: row.updatedAt });
    return;
  }

  /* Short-lived code that lets the bot link this signed-in account to a Telegram account. */
  if (pathname === "/api/me/telegram/ticket" && method === "POST") {
    const user = requireUser(req);
    if (!allow(`ticket:${user.id}`, 120, 60 * 60 * 1000)) throw fail(429, "Slow down. Try again in a little while.");
    const ticket = issueTicket(user.id);
    sendJSON(req, res, 200, { ticket: ticket.ticket, expiresAt: new Date(ticket.expiresAt).toISOString() });
    return;
  }

  /* Mini App start data: links the Telegram user and connects the extension in the start param. */
  if (pathname === "/api/telegram/miniapp" && method === "POST") {
    if (!TELEGRAM_BOT_TOKEN) throw fail(503, "Telegram is not set up on this server yet.");
    if (!allow(`tgmini:${clientIP(req)}`, 60, 10 * 60 * 1000)) throw fail(429, "Too many Telegram requests. Try again in a few minutes.");
    const body = await readJSONBody(req);
    const verified = verifyInitData(String(body.initData || ""));
    if (!verified) throw fail(400, "This Telegram session could not be verified. Open TeleForge from the bot again.");
    const tg = verified.tg;
    const parsed = parseStartParam(verified.startParam);
    /* Add inside the Mini App sends the listing id here. The start value of the launch link still comes first. */
    const wantedExt = cleanText(body.extId, 80);
    let link = telegramLinkFor(tg.id);
    let linkedNow = false;
    if (!link) {
      const owner = sessionUser(req) || (parsed && parsed.ticket ? redeemTicket(parsed.ticket) : null);
      if (owner) {
        link = linkTelegram(tg, owner);
        linkedNow = true;
      }
    }
    const user = link ? db.users.find((item) => item.id === link.userId) : null;
    if (!user) {
      sendJSON(req, res, 200, { linked: false, linkedNow: false, user: null, saved: [], connected: [], extension: null });
      return;
    }
    let extension = null;
    /* An Add tap in the Mini App names its own listing. The launch start code is used only on open. */
    const addExtId = EXT_ID_RE.test(wantedExt) ? wantedExt : (parsed && parsed.extId ? parsed.extId : "");
    if (addExtId) {
      const name = extensionName(addExtId);
      if (name) {
        const newlyConnected = connectExtension(user, tg.id, addExtId, "miniapp");
        extension = { id: addExtId, name, newlyConnected };
      }
    }
    sendJSON(req, res, 200, {
      linked: true,
      linkedNow,
      user: { name: user.name, email: user.email },
      saved: savedFor(user.id),
      connected: connectedFor(user.id),
      extension
    });
    return;
  }

  const savedMatch = pathname.match(/^\/api\/me\/saved\/([^/]+)$/);
  if (savedMatch && (method === "PUT" || method === "DELETE")) {
    const user = requireUser(req);
    const extId = decodeParam(savedMatch[1]);
    if (!EXT_ID_RE.test(extId)) throw fail(400, "Unknown extension.");
    const existing = db.saved.find((row) => row.userId === user.id && row.extId === extId);
    if (method === "PUT") {
      if (!existing) {
        if (db.saved.filter((row) => row.userId === user.id).length >= 200) throw fail(400, "Your saved list is full.");
        db.saved.push({ userId: user.id, extId, addedAt: Date.now() });
      }
    } else if (db.saved.some((row) => row.userId === user.id)) {
      db.saved = db.saved.filter((row) => !(row.userId === user.id && row.extId === extId));
    }
    saveDB();
    sendJSON(req, res, 200, meState(user));
    return;
  }

  if (pathname === "/api/me/saved/merge" && method === "POST") {
    const user = requireUser(req);
    const body = await readJSONBody(req);
    const items = Array.isArray(body.items) ? body.items.slice(0, 200) : [];
    let changed = false;
    for (const item of items) {
      if (!item || typeof item.id !== "string" || !EXT_ID_RE.test(item.id)) continue;
      if (db.saved.some((row) => row.userId === user.id && row.extId === item.id)) continue;
      const stamp = Number.isFinite(Number(item.addedAt)) ? Math.min(Number(item.addedAt), Date.now()) : Date.now();
      db.saved.push({ userId: user.id, extId: item.id, addedAt: stamp });
      changed = true;
    }
    if (changed) saveDB();
    sendJSON(req, res, 200, meState(user));
    return;
  }

  /* ----- Builder profile bio ----- */
  if (pathname === "/api/me/profile" && method === "PUT") {
    const user = requireUser(req);
    if (!allow(`profile:${user.id}`, 30, 60 * 60 * 1000)) throw fail(429, "Slow down. Try again in a little while.");
    const body = await readJSONBody(req);
    const bio = cleanText(body.bio, 280);
    if (!Array.isArray(db.builderProfiles)) db.builderProfiles = [];
    let row = db.builderProfiles.find((item) => item && item.userId === user.id);
    if (!row) {
      row = { userId: user.id, bio, updatedAt: nowISO() };
      db.builderProfiles.push(row);
    } else {
      row.bio = bio;
      row.updatedAt = nowISO();
    }
    saveDB();
    sendJSON(req, res, 200, { ok: true, profile: builderProfileFor(user.id) });
    return;
  }

  /* ----- Named collections of saved extensions, shareable by link ----- */
  if (pathname === "/api/me/collections" && method === "GET") {
    const user = requireUser(req);
    sendJSON(req, res, 200, { collections: collectionsFor(user.id) });
    return;
  }
  if (pathname === "/api/me/collections" && method === "POST") {
    const user = requireUser(req);
    if (!allow(`collection:${user.id}`, 40, 60 * 60 * 1000)) throw fail(429, "Slow down. Try again in a little while.");
    const body = await readJSONBody(req);
    const name = cleanText(body.name, 40);
    if (name.length < 2) throw fail(400, "Give the collection a name (at least 2 characters).", { name: "Give the collection a name (at least 2 characters)." });
    if (!Array.isArray(db.collections)) db.collections = [];
    if (db.collections.filter((row) => row.userId === user.id).length >= 30) throw fail(400, "You have 30 collections. Remove one before you make another.");
    const stamp = nowISO();
    db.collections.unshift({ id: newId("col"), userId: user.id, name, shareId: newShareId(), extIds: [], createdAt: stamp, updatedAt: stamp });
    saveDB();
    sendJSON(req, res, 201, { ok: true, collections: collectionsFor(user.id) });
    return;
  }
  const socialCollectionEditMatch = pathname.match(/^\/api\/me\/collections\/([^/]+)$/);
  if (socialCollectionEditMatch && (method === "PATCH" || method === "DELETE")) {
    const user = requireUser(req);
    if (!allow(`collection-edit:${user.id}`, 120, 60 * 60 * 1000)) throw fail(429, "Slow down. Try again in a little while.");
    const id = decodeParam(socialCollectionEditMatch[1]);
    const row = (Array.isArray(db.collections) ? db.collections : []).find((item) => item.id === id && item.userId === user.id);
    if (!row) throw fail(404, "Collection not found.");
    if (method === "DELETE") {
      db.collections = db.collections.filter((item) => item !== row);
      saveDB();
      sendJSON(req, res, 200, { ok: true, collections: collectionsFor(user.id) });
      return;
    }
    const body = await readJSONBody(req);
    if (!Array.isArray(row.extIds)) row.extIds = [];
    if (body.name !== undefined) {
      const name = cleanText(body.name, 40);
      if (name.length < 2) throw fail(400, "Give the collection a name (at least 2 characters).", { name: "Give the collection a name (at least 2 characters)." });
      row.name = name;
    }
    const addExt = typeof body.add === "string" ? body.add : "";
    const removeExt = typeof body.remove === "string" ? body.remove : "";
    if (addExt) {
      if (!EXT_ID_RE.test(addExt)) throw fail(400, "Unknown extension.");
      if (!db.saved.some((item) => item.userId === user.id && item.extId === addExt)) throw fail(400, "Save the extension first, then add it to a collection.");
      if (!row.extIds.includes(addExt)) {
        if (row.extIds.length >= 50) throw fail(400, "This collection is full (50 extensions).");
        row.extIds.push(addExt);
      }
    }
    if (removeExt) row.extIds = row.extIds.filter((item) => item !== removeExt);
    row.updatedAt = nowISO();
    saveDB();
    sendJSON(req, res, 200, { ok: true, collections: collectionsFor(user.id) });
    return;
  }

  /* ----- Connect several saved extensions in one Telegram start ----- */
  if (pathname === "/api/me/telegram/multi" && method === "POST") {
    const user = requireUser(req);
    if (!allow(`multi:${user.id}`, 60, 60 * 60 * 1000)) throw fail(429, "Slow down. Try again in a little while.");
    if (!TELEGRAM_BOT_TOKEN) throw fail(503, "Telegram is not set up on this server yet.");
    const body = await readJSONBody(req);
    const raw = Array.isArray(body.extIds) ? body.extIds : [];
    const extIds = [];
    raw.forEach((id) => {
      if (typeof id === "string" && EXT_ID_RE.test(id) && extensionName(id) && !extIds.includes(id)) extIds.push(id);
    });
    if (!extIds.length) throw fail(400, "Choose at least one extension to connect.");
    if (extIds.length > 10) extIds.length = 10;
    const now = Date.now();
    const ticket = newTicket();
    db.telegramTickets.push({ ticket, userId: user.id, createdAt: now, expiresAt: now + TICKET_TTL, extIds });
    saveDB();
    const start = `multi_${ticket}`;
    sendJSON(req, res, 200, {
      ok: true,
      extIds,
      ticket,
      expiresAt: new Date(now + TICKET_TTL).toISOString(),
      url: `https://t.me/${TELEGRAM_BOT}?start=${start}`,
      deepLink: `tg://resolve?domain=${TELEGRAM_BOT}&start=${start}`
    });
    return;
  }

  /* ----- Builder answers a question on their live listing ----- */
  const socialAnswerMatch = pathname.match(/^\/api\/me\/questions\/([^/]+)\/answer$/);
  if (socialAnswerMatch && method === "POST") {
    const user = requireUser(req);
    if (!allow(`answer:${user.id}`, 60, 60 * 60 * 1000)) throw fail(429, "Slow down. Try again in a little while.");
    const id = decodeParam(socialAnswerMatch[1]);
    const body = await readJSONBody(req);
    const question = await answerListingQuestion(req, user, id, body.text);
    sendJSON(req, res, 200, { ok: true, question });
    return;
  }

  /* ----- Builder posts a new version and release notes for a live listing ----- */
  const socialReleaseMatch = pathname.match(/^\/api\/me\/listings\/([^/]+)\/releases$/);
  if (socialReleaseMatch && method === "POST") {
    const user = requireUser(req);
    if (!allow(`release:${user.id}`, 20, 60 * 60 * 1000)) throw fail(429, "You can post a few release notes an hour. Wait a little and try again.");
    const extId = decodeParam(socialReleaseMatch[1]);
    const body = await readJSONBody(req);
    const result = await postListingRelease(req, user, extId, body);
    sendJSON(req, res, 201, { ok: true, ...result });
    return;
  }

  /* ----- Builder statistics as a CSV file. Daily rows for each live listing. ----- */
  if (pathname === "/api/me/stats.csv" && method === "GET") {
    const user = requireUser(req);
    const csvCell = (value) => `"${String(value == null ? "" : value).replace(/"/g, '""')}"`;
    const rows = ["listing,id,date,views,adds,connects"];
    statsForUser(user.id).forEach((listing) => {
      listing.daily.forEach((day) => {
        rows.push([csvCell(listing.name), listing.id, day.date, day.views, day.adds, day.connects || 0].join(","));
      });
    });
    const body = rows.join("\n") + "\n";
    res.writeHead(200, baseHeaders({
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="teleforge-statistics.csv"',
      "Cache-Control": "no-store",
      "Content-Length": Buffer.byteLength(body)
    }));
    res.end(body);
    return;
  }

  /* ----- Email and phone notification settings ----- */
  if (pathname === "/api/me/notification-settings" && method === "GET") {
    const user = requireUser(req);
    sendJSON(req, res, 200, { settings: notifyPrefsFor(user.id), pushSubscriptions: pushSubscriptionCount(user.id) });
    return;
  }
  if (pathname === "/api/me/notification-settings" && method === "PUT") {
    const user = requireUser(req);
    if (!allow(`notify-prefs:${user.id}`, 30, 60 * 60 * 1000)) throw fail(429, "Slow down. Try again in a little while.");
    const body = await readJSONBody(req);
    const current = notifyPrefsFor(user.id);
    const next = {};
    NOTIFY_PREF_KEYS.forEach((key) => { next[key] = typeof body[key] === "boolean" ? body[key] : current[key]; });
    user.notifyPrefs = next;
    saveDB();
    sendJSON(req, res, 200, { ok: true, settings: next, pushSubscriptions: pushSubscriptionCount(user.id) });
    return;
  }

  /* ----- Builder API tokens: scoped, expiring, shown once, with last use and address ----- */
  if (pathname === "/api/me/api-token" && method === "GET") {
    const user = requireUser(req);
    sendJSON(req, res, 200, builderTokenStatus(user.id));
    return;
  }
  if (pathname === "/api/me/api-token" && method === "POST") {
    const user = requireUser(req);
    if (!allow(`api-token:${user.id}`, 10, 60 * 60 * 1000)) throw fail(429, "Slow down. Try again in a little while.");
    const body = await readJSONBody(req);
    const scopes = cleanTokenScopes(body.scopes);
    const days = body.expiresInDays === undefined ? BUILDER_TOKEN_DEFAULT_DAYS : Number(body.expiresInDays);
    if (!Number.isInteger(days) || days < 1 || days > 365) throw fail(400, "Choose an expiry between 1 and 365 days.");
    if (!Array.isArray(db.builderTokens)) db.builderTokens = [];
    const active = db.builderTokens.filter((row) => row && row.userId === user.id && !tokenIsExpired(row));
    if (active.length >= BUILDER_TOKEN_MAX_ACTIVE) throw fail(400, `This account has ${BUILDER_TOKEN_MAX_ACTIVE} active tokens. Revoke one first.`);
    const token = newBuilderToken();
    const now = Date.now();
    db.builderTokens.push({
      id: newId("btk"),
      userId: user.id,
      tokenHash: sha256(token),
      prefix: token.slice(0, 9),
      label: cleanText(body.label, 40) || "API token",
      scopes,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + days * 24 * 60 * 60 * 1000).toISOString(),
      lastUsedAt: null,
      lastIp: ""
    });
    saveDB();
    emailSecurityAlert(user, "New builder API token created", [
      `Label: ${cleanText(body.label, 40) || "API token"}`,
      `Scopes: ${scopes.join(", ")}`,
      `Expires: ${days} day${days === 1 ? "" : "s"}`,
      `Address: ${clientIP(req)}`,
      "",
      "If you did not make this token, revoke it in your account settings and change your password."
    ].join("\n"));
    sendJSON(req, res, 201, { ...builderTokenStatus(user.id), token });
    return;
  }
  if (pathname === "/api/me/api-token" && method === "DELETE") {
    const user = requireUser(req);
    db.builderTokens = (Array.isArray(db.builderTokens) ? db.builderTokens : []).filter((row) => row.userId !== user.id);
    saveDB();
    sendJSON(req, res, 200, { ...builderTokenStatus(user.id), revoked: true });
    return;
  }
  const apiTokenDeleteMatch = pathname.match(/^\/api\/me\/api-tokens\/([^/]+)$/);
  if (apiTokenDeleteMatch && method === "DELETE") {
    const user = requireUser(req);
    const id = decodeParam(apiTokenDeleteMatch[1]);
    const rows = Array.isArray(db.builderTokens) ? db.builderTokens : [];
    const row = rows.find((item) => item && item.userId === user.id && item.id === id);
    if (!row) throw fail(404, "API token not found.");
    db.builderTokens = rows.filter((item) => item !== row);
    saveDB();
    sendJSON(req, res, 200, { ...builderTokenStatus(user.id), revoked: true });
    return;
  }

  /* ----- Follow a builder for new listings and releases ----- */
  const followMatch = pathname.match(/^\/api\/me\/builders\/([^/]+)\/follow$/);
  if (followMatch && (method === "POST" || method === "DELETE")) {
    const user = requireUser(req);
    if (!allow(`follow:${user.id}`, 60, 60 * 60 * 1000)) throw fail(429, "Slow down. Try again in a little while.");
    const builderId = decodeParam(followMatch[1]);
    const builder = db.users.find((item) => item.id === builderId && !item.suspended);
    if (!builder) throw fail(404, "Builder not found.");
    if (builder.id === user.id) throw fail(400, "You cannot follow your own builder page.");
    if (!Array.isArray(db.follows)) db.follows = [];
    if (method === "POST") {
      if (!db.follows.some((row) => row.userId === user.id && row.builderId === builder.id)) {
        db.follows.push({ userId: user.id, builderId: builder.id, createdAt: nowISO() });
      }
    } else {
      db.follows = db.follows.filter((row) => !(row.userId === user.id && row.builderId === builder.id));
    }
    saveDB();
    sendJSON(req, res, 200, {
      ok: true,
      following: method === "POST",
      followers: followerIdsFor(builder.id).length,
      followingIds: followingIdsFor(user.id)
    });
    return;
  }

  /* ----- Web push: key, subscribe, unsubscribe ----- */
  if (pathname === "/api/push/key" && method === "GET") {
    const keys = ensureVapidKeysForStore();
    sendJSON(req, res, 200, { enabled: true, publicKey: keys.publicKey });
    return;
  }
  if (pathname === "/api/me/push/subscribe" && method === "POST") {
    const user = requireUser(req);
    if (!allow(`push-sub:${user.id}`, 30, 60 * 60 * 1000)) throw fail(429, "Slow down. Try again in a little while.");
    const body = await readJSONBody(req);
    const input = body && body.subscription && typeof body.subscription === "object" ? body.subscription : {};
    const endpoint = typeof input.endpoint === "string" ? input.endpoint.trim() : "";
    const keys = input.keys && typeof input.keys === "object" ? input.keys : {};
    const p256dh = typeof keys.p256dh === "string" ? keys.p256dh.trim() : "";
    const auth = typeof keys.auth === "string" ? keys.auth.trim() : "";
    if (endpoint.length > 800 || !allowedPushEndpoint(endpoint)) {
      throw fail(400, "This push subscription is not valid.");
    }
    if (!/^[A-Za-z0-9_-]{80,120}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,40}$/.test(auth)) {
      throw fail(400, "This push subscription is not valid.");
    }
    if (!Array.isArray(db.pushSubscriptions)) db.pushSubscriptions = [];
    const existing = db.pushSubscriptions.find((row) => row && row.userId === user.id && row.endpoint === endpoint);
    if (existing) {
      existing.p256dh = p256dh;
      existing.auth = auth;
      existing.updatedAt = nowISO();
    } else {
      if (pushSubscriptionCount(user.id) >= PUSH_SUBSCRIPTION_LIMIT) {
        throw fail(400, `This account already has ${PUSH_SUBSCRIPTION_LIMIT} push devices. Turn one off first.`);
      }
      db.pushSubscriptions.push({ id: newId("psh"), userId: user.id, endpoint, p256dh, auth, createdAt: nowISO(), userAgent: cleanText(req.headers["user-agent"] || "", 120) });
    }
    saveDB();
    sendJSON(req, res, 200, { ok: true, pushSubscriptions: pushSubscriptionCount(user.id) });
    return;
  }
  if (pathname === "/api/me/push/unsubscribe" && method === "POST") {
    const user = requireUser(req);
    const body = await readJSONBody(req);
    const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
    db.pushSubscriptions = (Array.isArray(db.pushSubscriptions) ? db.pushSubscriptions : [])
      .filter((row) => !(row && row.userId === user.id && (!endpoint || row.endpoint === endpoint)));
    saveDB();
    sendJSON(req, res, 200, { ok: true, pushSubscriptions: pushSubscriptionCount(user.id) });
    return;
  }

  /* ----- Builder sends a text edit for a live listing to the review queue ----- */
  const listingEditMatch = pathname.match(/^\/api\/me\/listings\/([^/]+)\/edit$/);
  if (listingEditMatch && method === "POST") {
    const user = requireUser(req);
    if (!allow(`listing-edit:${user.id}`, 20, 60 * 60 * 1000)) throw fail(429, "You sent many listing edits in the last hour. Wait a little and try again.");
    const listingId = decodeParam(listingEditMatch[1]);
    const live = db.published.find((item) => item.id === listingId);
    if (!live) throw fail(404, "That listing is not live.");
    if (pubOwnerId(live) !== user.id) throw fail(403, "Only the builder of this listing can send an edit.");
    if (!Array.isArray(db.listingEdits)) db.listingEdits = [];
    if (db.listingEdits.some((edit) => edit.listingId === listingId && edit.status === "pending")) {
      throw fail(409, "You already sent an edit for this listing. Wait for the review team to check it.");
    }
    const body = await readJSONBody(req);
    const owner = db.submissions.find((sub) => sub.ref === live.ref) || {};
    const payload = {
      name: body.name !== undefined ? body.name : live.name,
      category: body.category !== undefined ? body.category : live.category,
      pitch: body.pitch !== undefined ? body.pitch : live.pitch,
      link: body.link !== undefined ? body.link : live.link,
      email: body.email !== undefined ? body.email : (owner.email || user.email),
      privacy: body.privacy !== undefined ? body.privacy : live.privacy,
      notes: body.notes !== undefined ? body.notes : (owner.notes || ""),
      worksIn: body.worksIn !== undefined ? body.worksIn : (live.worksIn || [])
    };
    const { errors, clean } = validateSubmission({ ...payload, media: [], checklist: [], methods: [], clients: [] }, { userId: user.id, isAdmin: user.role === "admin" });
    if (Object.keys(errors).length) throw fail(400, Object.values(errors)[0], errors);
    const proposed = { name: clean.name, category: clean.category, pitch: clean.pitch, link: clean.link, email: clean.email, privacy: clean.privacy, worksIn: clean.worksIn, notes: clean.notes };
    const previous = {
      name: live.name || "",
      category: live.category || "",
      pitch: live.pitch || "",
      link: live.link || "",
      email: owner.email || "",
      privacy: live.privacy || "",
      worksIn: Array.isArray(live.worksIn) ? live.worksIn : [],
      notes: owner.notes || ""
    };
    const scan = await runScanJob({ ...proposed, media: live.media });
    const probe = { ref: live.ref || live.id, ...proposed, media: live.media, status: "pending" };
    const settings = ensureEngineSettings();
    const others = [];
    db.published.forEach((pub) => {
      if (pub.id !== live.id && pub.ref !== live.ref) others.push({ name: pub.name || "", link: pub.link || "", live: true });
    });
    db.submissions.forEach((sub) => {
      if (sub.ref !== live.ref && sub.status !== "rejected") others.push({ name: sub.name || "", link: sub.link || "", live: sub.status === "approved" });
    });
    const started = Date.now();
    const report = evaluateSubmission(probe, { others, settings });
    report.durationMs = Math.max(0, Date.now() - started);
    report.ruleDecision = report.decision;
    report.ai = null;
    report.auto = false;
    const stamp = nowISO();
    const edit = {
      ref: makeRef(),
      submissionRef: live.ref || "",
      listingId: live.id,
      userId: user.id,
      builderName: user.name || "",
      builderEmail: user.email || "",
      proposed,
      previous,
      scan,
      engine: report,
      status: "pending",
      reviewNote: "",
      createdAt: stamp,
      updatedAt: null,
      reviewedAt: null,
      reviewedBy: null
    };
    db.listingEdits.unshift(edit);
    notifyAdmins({
      kind: "review",
      title: "Listing edit waiting for review",
      body: `${live.name}: ${user.name || "Builder"} sent new text and links. Engine score ${Number(report.score) || 0}/100.`,
      href: "#admin"
    });
    saveDB();
    sendJSON(req, res, 201, { ok: true, edit: publicListingEdit(edit), listingEdits: listingEditsFor(user.id) });
    return;
  }

  /* ----- Builder proves they control the bot in the listing link with a one-time token check ----- */
  const verifyBotMatch = pathname.match(/^\/api\/me\/listings\/([^/]+)\/verify-bot$/);
  if (verifyBotMatch && method === "POST") {
    const user = requireUser(req);
    if (!allow(`verify-bot:${user.id}`, 10, 60 * 60 * 1000)) throw fail(429, "Too many bot checks. Wait a little and try again.");
    const listingId = decodeParam(verifyBotMatch[1]);
    const live = db.published.find((item) => item.id === listingId);
    if (!live) throw fail(404, "That listing is not live.");
    if (pubOwnerId(live) !== user.id) throw fail(403, "Only the builder of this listing can verify its bot.");
    const body = await readJSONBody(req);
    const token = typeof body.token === "string" ? body.token.trim() : "";
    if (token.length > 200 || !/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) {
      throw fail(400, "Paste the full bot token from BotFather, with the number and colon at the start.");
    }
    const linkMatch = /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/([A-Za-z0-9_]{4,32})(?:[/?#]|$)/i.exec(String(live.link || "").trim());
    if (!linkMatch) throw fail(400, "This listing link is not a t.me bot link, so there is no bot to verify.");
    const expected = linkMatch[1];
    const check = await telegramCallWithToken(token, "getMe");
    if (!check.ok) {
      const description = String(check.description || "");
      const hint = /unauthorized|not found/i.test(description)
        ? "Telegram rejected that token. Copy it again from BotFather."
        : /fetch failed|timeout|timed out|aborted|network/i.test(description)
          ? "Could not reach Telegram from this server. Try again in a moment."
          : "Telegram did not answer with bot details.";
      throw fail(400, hint);
    }
    const bot = check.result || {};
    const username = String(bot.username || "").replace(/^@/, "");
    if (!username || username.toLowerCase() !== expected.toLowerCase()) {
      throw fail(400, `That token belongs to @${username || "unknown bot"}, but your listing link points to @${expected}.`);
    }
    live.botVerified = {
      username,
      name: [bot.first_name, bot.last_name].filter(Boolean).join(" ").trim(),
      verifiedAt: nowISO()
    };
    saveDB();
    sendJSON(req, res, 200, { ok: true, verified: true, botVerified: live.botVerified });
    return;
  }

  /* ----- Report a review, question, or answer ----- */
  const contentReportMatch = pathname.match(/^\/api\/extensions\/([^/]+)\/reports$/);
  if (contentReportMatch && method === "POST") {
    if (!allow(`content-report:${clientIP(req)}`, 20, 10 * 60 * 1000)) throw fail(429, "Too many reports from this connection. Wait a few minutes and try again.");
    const extId = decodeParam(contentReportMatch[1]);
    if (!EXT_ID_RE.test(extId)) throw fail(400, "Unknown extension.");
    const user = sessionUser(req);
    const body = await readJSONBody(req);
    const targetType = ["review", "question", "answer"].includes(body.targetType) ? body.targetType : "";
    const targetId = cleanText(body.targetId, 80);
    const note = cleanText(body.note, 300);
    if (!targetType || !targetId) throw fail(400, "Choose something to report.");
    let exists = false;
    if (targetType === "review") {
      exists = (Array.isArray(db.reviews) ? db.reviews : []).some((row) => row.id === targetId && row.extId === extId && contentVisible(row));
    } else {
      const row = (Array.isArray(db.questions) ? db.questions : []).find((item) => item.id === targetId && item.extId === extId && contentVisible(item));
      exists = Boolean(row) && (targetType === "question" || Boolean(visibleAnswer(row)));
    }
    if (!exists) throw fail(404, "That text is not on this listing any more.");
    if (!Array.isArray(db.contentReports)) db.contentReports = [];
    const reporterKey = user ? `user:${user.id}` : `ip:${clientIP(req)}`;
    const duplicate = db.contentReports.some((row) => row.status === "open" && row.targetType === targetType && row.targetId === targetId && row.reporterKey === reporterKey);
    if (!duplicate) {
      db.contentReports.unshift({
        id: newId("cr"),
        targetType,
        targetId,
        extId,
        note,
        reporterId: user ? user.id : "",
        reporterName: user ? user.name : "Visitor",
        reporterKey,
        status: "open",
        createdAt: nowISO()
      });
      if (db.contentReports.length > 1000) db.contentReports.length = 1000;
      notifyAdmins({
        kind: "report",
        title: `A visitor reported a ${targetType} on ${extensionName(extId) || extId}`,
        body: note || "No note added.",
        href: "#admin-panel-community"
      });
      saveDB();
    }
    sendJSON(req, res, 201, { ok: true, message: "Report sent to the TeleForge reviewers." });
    return;
  }

  /* ----- Admin community moderation: reports, reviews, questions, answers, votes ----- */
  if (pathname === "/api/admin/community" && method === "GET") {
    requireAdmin(req);
    sendJSON(req, res, 200, communityAdminView());
    return;
  }
  if (pathname === "/api/admin/community/moderate" && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`moderate:${admin.id}`, 240, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many moderation actions in the last hour.");
    const body = await readJSONBody(req);
    const targetType = String(body.targetType || "");
    const targetId = cleanText(body.targetId, 80);
    const action = String(body.action || "");
    const note = cleanText(body.note, 300);
    if (targetType === "report") {
      if (action !== "dismiss") throw fail(400, "Choose dismiss for a report.");
      const report = (Array.isArray(db.contentReports) ? db.contentReports : []).find((row) => row && row.id === targetId);
      if (!report) throw fail(404, "Report not found.");
      report.status = "dismissed";
      report.resolvedBy = admin.email;
      report.resolvedAt = nowISO();
      logAdmin(admin, "moderate", "Dismissed a visitor content report");
      saveDB();
      sendJSON(req, res, 200, communityAdminView());
      return;
    }
    if (!["review", "question", "answer", "feedback"].includes(targetType)) throw fail(400, "Unknown content type.");
    if (!["hide", "remove", "restore"].includes(action)) throw fail(400, "Choose hide, remove, or restore.");
    let row = null;
    let target = null;
    let extId = "";
    if (targetType === "review") {
      row = (Array.isArray(db.reviews) ? db.reviews : []).find((item) => item && item.id === targetId);
      target = row;
      extId = row && row.extId;
    } else if (targetType === "question") {
      row = (Array.isArray(db.questions) ? db.questions : []).find((item) => item && item.id === targetId);
      target = row;
      extId = row && row.extId;
    } else if (targetType === "answer") {
      row = (Array.isArray(db.questions) ? db.questions : []).find((item) => item && item.id === targetId);
      target = row && row.answer && typeof row.answer === "object" ? row.answer : null;
      extId = row && row.extId;
    } else {
      row = (Array.isArray(db.listingFeedback) ? db.listingFeedback : []).find((item) => item && item.id === targetId);
      target = row;
      extId = row && row.extId;
    }
    if (!target) throw fail(404, "Content not found.");
    setContentModeration(target, action, admin.email, note);
    if (action !== "restore") {
      const authorId = moderationAuthorId(targetType, row);
      if (authorId && db.users.some((item) => item.id === authorId)) {
        const kindWord = targetType === "review" ? "review" : targetType === "feedback" ? "vote or report" : targetType === "answer" ? "answer" : "question";
        notifyUser(authorId, {
          kind: "moderation",
          title: `Your ${kindWord} was ${action === "remove" ? "removed" : "hidden"}`,
          body: note ? `Reviewer note: ${note}` : `A reviewer ${action === "remove" ? "removed" : "hid"} your ${kindWord}. It no longer shows on the listing.`,
          href: extId ? `#/extension/${extId}` : "#browse"
        });
      }
      (Array.isArray(db.contentReports) ? db.contentReports : []).forEach((report) => {
        if (report.status === "open" && report.targetType === targetType && report.targetId === targetId) {
          report.status = "resolved";
          report.resolvedBy = admin.email;
          report.resolvedAt = nowISO();
        }
      });
    }
    logAdmin(admin, "moderate", `${action === "restore" ? "Restored" : action === "hide" ? "Hid" : "Removed"} a ${targetType} on ${extensionName(extId) || extId || "a listing"}${note ? `: ${note}` : ""}`);
    saveDB();
    sendJSON(req, res, 200, communityAdminView());
    return;
  }

  /* ----- Builder API with a Bearer token (scripts and deploy tools) ----- */
  if (pathname === "/api/builder/releases" && method === "POST") {
    const { user } = requireBuilderToken(req, "releases:write");
    if (!allow(`api-release:${user.id}`, 60, 60 * 60 * 1000)) throw fail(429, "Slow down. Try again in a little while.");
    const body = await readJSONBody(req);
    const listingId = cleanText(body.listingId, 80);
    if (!listingId) throw fail(400, "Add listingId to the request.");
    const result = await postListingRelease(req, user, listingId, body);
    sendJSON(req, res, 201, { ok: true, ...result });
    return;
  }
  if (pathname === "/api/builder/questions" && method === "GET") {
    const { user } = requireBuilderToken(req, "questions:read");
    const listings = builderListingsFor(user.id);
    const ids = new Set(listings.map((pub) => pub.id));
    const base = siteBaseURL(req) || "";
    const rows = [];
    (Array.isArray(db.questions) ? db.questions : []).forEach((question) => {
      if (!question || !ids.has(question.extId) || !contentVisible(question) || visibleAnswer(question)) return;
      rows.push({
        id: question.id || "",
        listingId: question.extId || "",
        listingName: extensionName(question.extId) || question.extId || "Listing",
        name: question.name || "A visitor",
        text: question.text || "",
        createdAt: question.createdAt || "",
        url: base ? `${base}/extension/${question.extId}` : ""
      });
    });
    rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    sendJSON(req, res, 200, {
      listings: listings.map((pub) => ({ id: pub.id, name: pub.name || "" })),
      questions: rows.slice(0, 100)
    });
    return;
  }
  const builderAnswerMatch = pathname.match(/^\/api\/builder\/questions\/([^/]+)\/answer$/);
  if (builderAnswerMatch && method === "POST") {
    const { user } = requireBuilderToken(req, "questions:write");
    if (!allow(`api-answer:${user.id}`, 120, 60 * 60 * 1000)) throw fail(429, "Slow down. Try again in a little while.");
    const body = await readJSONBody(req);
    const question = await answerListingQuestion(req, user, decodeParam(builderAnswerMatch[1]), body.text);
    sendJSON(req, res, 200, { ok: true, question });
    return;
  }

  /* ----- Account notifications ----- */
  if (pathname === "/api/me/notifications" && method === "GET") {
    const user = requireUser(req);
    sendJSON(req, res, 200, notificationListFor(user.id));
    return;
  }

  if (pathname === "/api/me/notifications/read-all" && method === "POST") {
    const user = requireUser(req);
    if (!allow(`notify-all:${user.id}`, 60, 60 * 1000)) throw fail(429, "Too many requests. Wait a minute and try again.");
    const stamp = nowISO();
    let marked = 0;
    (Array.isArray(db.notifications) ? db.notifications : []).forEach((item) => {
      if (item.userId === user.id && !item.readAt) {
        item.readAt = stamp;
        marked += 1;
      }
    });
    if (marked) saveDB();
    sendJSON(req, res, 200, { ok: true, marked, unread: 0 });
    return;
  }

  const notificationMatch = pathname.match(/^\/api\/me\/notifications\/([^/]+)\/read$/);
  if (notificationMatch && method === "POST") {
    const user = requireUser(req);
    if (!allow(`notify-read:${user.id}`, 240, 60 * 1000)) throw fail(429, "Too many requests. Wait a minute and try again.");
    const id = decodeParam(notificationMatch[1]);
    if (!/^ntf_[A-Za-z0-9_-]{1,64}$/.test(id)) throw fail(400, "Unknown notification.");
    const item = (Array.isArray(db.notifications) ? db.notifications : []).find((row) => row.id === id && row.userId === user.id);
    if (!item) throw fail(404, "We could not find that notification.");
    if (!item.readAt) {
      item.readAt = nowISO();
      saveDB();
    }
    sendJSON(req, res, 200, { ok: true, id, unread: unreadNotificationCount(user.id) });
    return;
  }

  /* ----- Developer statistics for the signed-in builder's live listings ----- */
  if (pathname === "/api/me/stats" && method === "GET") {
    const user = requireUser(req);
    sendJSON(req, res, 200, { listings: statsForUser(user.id), generatedAt: nowISO(), days: STATS_DAY_COUNT });
    return;
  }

  if (pathname === "/api/me/submissions" && method === "POST") {
    const user = requireUser(req);
    if (!allow(`submit:${user.id}`, 30, 60 * 60 * 1000)) throw fail(429, "You sent many submissions in the last hour. Wait a little and try again.");
    const body = await readJSONBody(req);
    const { errors, clean } = validateSubmission(body, { userId: user.id, isAdmin: user.role === "admin" });
    if (Object.keys(errors).length) throw fail(400, Object.values(errors)[0], errors);
    const minutes = Number(user.createdAt ? (Date.now() - Date.parse(user.createdAt)) / 60000 : 999);
    if (minutes < 2 && db.submissions.filter((sub) => sub.userId === user.id).length >= 5) {
      throw fail(429, "New accounts can send 5 submissions in the first 2 minutes. Try again shortly.");
    }
    const submission = {
      ref: makeRef(),
      userId: user.id,
      builderName: user.name,
      builderEmail: user.email,
      ...clean,
      scan: await runScanJob(clean),
      status: "pending",
      reviewNote: "",
      createdAt: nowISO(),
      updatedAt: null,
      reviewedAt: null,
      reviewedBy: null
    };
    db.submissions.unshift(submission);
    /* The auto-review engine checks the listing now. It can accept it, reject it,
       or leave it in the queue for a person with the full report attached. */
    const report = await runAutoReview(submission, { req });
    if (!report) {
      notifyUser(user.id, {
        kind: "submission",
        title: "Submission received",
        body: `${submission.name} is in the review queue. A reviewer will check it within three working days.`,
        href: "#library"
      });
      notifyAdmins({
        kind: "review",
        title: "New submission waiting for review",
        body: `${submission.name} by ${user.name}.`,
        href: "#admin"
      });
    } else if (report.decision === "human") {
      notifyUser(user.id, {
        kind: "submission",
        title: "Submission received",
        body: `${submission.name} passed the first automatic checks (score ${report.score}/100). A reviewer will look at the rest.`,
        href: "#library"
      });
      notifyAdmins({
        kind: "review",
        title: "Submission needs a human look",
        body: `${submission.name} by ${user.name}. Auto-review score ${report.score}/100. ${report.summary}`,
        href: "#admin"
      });
    }
    saveDB();
    sendJSON(req, res, 201, { ...meState(user), submission: publicSubmission(submission) });
    return;
  }

  /* Showcase updates for live listings: the change waits in the review queue, the live files stay. */
  const showcaseMatch = pathname.match(/^\/api\/me\/submissions\/([^/]+)\/showcase$/);
  if (showcaseMatch && method === "PATCH") {
    const user = requireUser(req);
    if (!allow(`showcase:${user.id}`, 30, 60 * 60 * 1000)) throw fail(429, "You sent many showcase updates in the last hour. Wait a little and try again.");
    const ref = decodeParam(showcaseMatch[1]);
    if (!REF_RE.test(ref)) throw fail(400, "Unknown reference.");
    const submission = db.submissions.find((sub) => sub.ref === ref && sub.userId === user.id);
    if (!submission) throw fail(404, "We could not find that submission.");
    if (submission.status !== "approved") {
      throw fail(409, "Only live listings can get a showcase update. Edit the submission instead.");
    }
    const existingRequest = showcaseRequestFor(submission.ref);
    if (existingRequest && existingRequest.status === "pending") {
      throw fail(409, "You already sent a showcase update. Wait for the review team to check it.");
    }
    const body = await readJSONBody(req);
    const publishedId = `c-${submission.ref.toLowerCase()}`;
    const live = db.published.find((pub) => pub.id === publishedId);
    const existingRequestForMedia = showcaseRequestFor(submission.ref);
    const existingMedia = mediaFilenames(live && live.media).concat(mediaFilenames(submission.media), mediaFilenames(existingRequestForMedia && existingRequestForMedia.media));
    const errors = {};
    const media = cleanSubmissionMedia({ media: body.media }, errors, { userId: user.id, isAdmin: user.role === "admin", existing: existingMedia });
    if (Object.keys(errors).length) throw fail(400, Object.values(errors)[0], errors);
    const previousMedia = live && Array.isArray(live.media)
      ? live.media.slice(0, MAX_SUBMISSION_MEDIA)
      : (Array.isArray(submission.media) ? submission.media.slice(0, MAX_SUBMISSION_MEDIA) : []);
    let request;
    if (existingRequest) {
      request = existingRequest;
      request.media = media;
      request.previousMedia = previousMedia;
      request.status = "pending";
      request.reviewNote = "";
      request.reviewedAt = null;
      request.reviewedBy = null;
      request.updatedAt = nowISO();
    } else {
      request = {
        ref: makeRef(),
        submissionRef: submission.ref,
        userId: user.id,
        builderName: user.name,
        builderEmail: user.email,
        media,
        previousMedia,
        status: "pending",
        reviewNote: "",
        createdAt: nowISO(),
        updatedAt: null,
        reviewedAt: null,
        reviewedBy: null
      };
      db.showcaseRequests.unshift(request);
    }
    notifyAdmins({
      kind: "review",
      title: "Showcase update waiting for review",
      body: `${submission.name} sent new showcase photos or videos.`,
      href: "#admin"
    });
    saveDB();
    sendJSON(req, res, 200, { ...meState(user), showcaseRequest: publicShowcaseRequest(request) });
    return;
  }

  /* A builder asks reviewers to check a live listing against Telegram again. */
  const compatReqMatch = pathname.match(/^\/api\/me\/submissions\/([^/]+)\/compat-request$/);
  if (compatReqMatch && method === "POST") {
    const user = requireUser(req);
    if (!allow(`compat-req:${user.id}`, 10, 60 * 60 * 1000)) throw fail(429, "You asked for many re-checks in the last hour. Wait a little and try again.");
    const ref = decodeParam(compatReqMatch[1]);
    if (!REF_RE.test(ref)) throw fail(400, "Unknown reference.");
    const submission = db.submissions.find((sub) => sub.ref === ref && sub.userId === user.id);
    if (!submission) throw fail(404, "We could not find that submission.");
    if (submission.status !== "approved") throw fail(409, "Only live listings can get a compatibility re-check.");
    const publishedId = `c-${submission.ref.toLowerCase()}`;
    if (!db.published.some((pub) => pub.id === publishedId)) throw fail(409, "That listing is not live right now.");
    const compat = ensureCompat();
    compat.requests[publishedId] = nowISO();
    notifyAdmins({
      kind: "review",
      title: "Compatibility re-check requested",
      body: `${submission.name} asked for a new Telegram compatibility check.`,
      href: "#admin"
    });
    saveDB();
    sendJSON(req, res, 200, { ...meState(user), ok: true, compat: compatState(publishedId) });
    return;
  }

  /* Test checklist ticks, test method ticks, and tested Telegram clients for a submission: saved as the builder ticks them off. */
  const progressMatch = pathname.match(/^\/api\/me\/submissions\/([^/]+)\/(checklist|methods|clients)$/);
  if (progressMatch && method === "PATCH") {
    const user = requireUser(req);
    const kind = progressMatch[2];
    if (!allow(`${kind}:${user.id}`, 240, 10 * 60 * 1000)) throw fail(429, "You updated the test progress many times. Wait a little and try again.");
    const ref = decodeParam(progressMatch[1]);
    if (!REF_RE.test(ref)) throw fail(400, "Unknown reference.");
    const submission = db.submissions.find((sub) => sub.ref === ref && sub.userId === user.id);
    if (!submission) throw fail(404, "We could not find that submission.");
    if (submission.status === "approved") {
      throw fail(409, "This listing is already live. Contact the team to change a live listing.");
    }
    if (submission.status === "rejected") {
      throw fail(409, "This submission was not accepted. Send a new one instead.");
    }
    const body = await readJSONBody(req);
    const progressMessages = {
      methods: "The test methods list is not valid.",
      checklist: "The test checklist is not valid.",
      clients: "The tested Telegram clients list is not valid."
    };
    if (!body || !Array.isArray(body[kind])) {
      throw fail(400, progressMessages[kind]);
    }
    if (kind === "methods") submission.methods = cleanMethods(body.methods);
    else if (kind === "clients") submission.clients = cleanClients(body.clients);
    else submission.checklist = cleanChecklist(body.checklist);
    submission[`${kind}UpdatedAt`] = nowISO();
    saveDB();
    sendJSON(req, res, 200, { ok: true, ref: submission.ref, [kind]: submission[kind] });
    return;
  }

  const subMatch = pathname.match(/^\/api\/me\/submissions\/([^/]+)$/);
  if (subMatch && (method === "PATCH" || method === "DELETE")) {
    const user = requireUser(req);
    const ref = decodeParam(subMatch[1]);
    const submission = db.submissions.find((sub) => sub.ref === ref && sub.userId === user.id);
    if (!submission) throw fail(404, "We could not find that submission.");
    if (submission.status === "approved") {
      throw fail(409, "This listing is already live. Contact the team to change a live listing.");
    }
    if (method === "DELETE") {
      db.submissions = db.submissions.filter((sub) => sub !== submission);
      saveDB();
      sendJSON(req, res, 200, meState(user));
      return;
    }
    if (submission.status === "rejected") {
      throw fail(409, "This submission was not accepted. Send a new one instead.");
    }
    if (!allow(`submission-resubmit:${user.id}`, 10, 60 * 60 * 1000)) {
      throw fail(429, "You sent many submission changes in the last hour. Wait a little and try again.");
    }
    const body = await readJSONBody(req);
    const { errors, clean } = validateSubmission(body, { userId: user.id, isAdmin: user.role === "admin", existing: mediaFilenames(submission.media) });
    if (Object.keys(errors).length) throw fail(400, Object.values(errors)[0], errors);
    Object.assign(submission, clean, {
      name: clean.name,
      scan: await runScanJob(clean),
      status: "pending",
      reviewNote: "",
      updatedAt: nowISO(),
      reviewedAt: null,
      reviewedBy: null
    });
    const report = await runAutoReview(submission, { req });
    if (report && report.decision === "human") {
      notifyAdmins({
        kind: "review",
        title: "Resubmitted listing needs a human look",
        body: `${submission.name} by ${user.name}. Auto-review score ${report.score}/100. ${report.summary}`,
        href: "#admin"
      });
    }
    saveDB();
    sendJSON(req, res, 200, { ...meState(user), submission: publicSubmission(submission) });
    return;
  }

  /* ----- Admin review ----- */
  if (pathname === "/api/admin/submissions" && method === "GET") {
    requireAdmin(req);
    sendJSON(req, res, 200, adminView());
    return;
  }

  /* Progress of the batch auto-review run (or the last one). */
  if (pathname === "/api/admin/auto-review-batch" && method === "GET") {
    requireAdmin(req);
    sendJSON(req, res, 200, { batch: publicAutoReviewBatch() });
    return;
  }

  /* The AI review log: every submission the AI second pass looked at. */
  if (pathname === "/api/admin/ai-reviews" && method === "GET") {
    requireAdmin(req);
    sendJSON(req, res, 200, aiReviewsView());
    return;
  }

  /* The admin panel: one place for the store overview, live listings, accounts, reports, settings, and the action log. */
  if (pathname === "/api/admin/panel" && method === "GET") {
    requireAdmin(req);
    sendJSON(req, res, 200, adminPanelView());
    return;
  }

  if (pathname === "/api/admin/monitoring" && method === "GET") {
    requireAdmin(req);
    sendJSON(req, res, 200, monitoringAdminView());
    return;
  }

  if (pathname === "/api/admin/monitoring/check" && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`admin-monitor-check:${admin.id}`, 60, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many health checks in the last hour.");
    const body = await readJSONBody(req).catch(() => ({}));
    const kinds = Array.isArray(body.kinds) ? body.kinds.map(String) : undefined;
    const monitoring = await runMonitoringTick({ force: true, kinds });
    logAdmin(admin, "monitoring-check", `Ran health checks from ${clientIP(req)}`);
    saveDB();
    sendJSON(req, res, 200, { ok: true, monitoring });
    return;
  }

  if (pathname === "/api/admin/monitoring/maintenance" && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`admin-monitor-maint:${admin.id}`, 30, 10 * 60 * 1000)) throw fail(429, "Slow down. Try again in a little while.");
    const body = await readJSONBody(req);
    const m = ensureMonitoring();
    const cancel = body.cancel === true || body.active === false || Number(body.minutes) === 0;
    if (cancel) {
      m.maintenance = { until: "", reason: "", setAt: nowISO(), setBy: admin.email || admin.id };
      logAdmin(admin, "monitoring-maintenance", `Ended planned maintenance pause from ${clientIP(req)}`);
    } else {
      const minutes = Math.max(1, Math.min(10080, Math.floor(Number(body.minutes) || Number(body.hours) * 60 || 0)));
      if (!minutes) throw fail(400, "Enter how long alerts should pause, from 1 minute to 7 days.");
      const until = new Date(Date.now() + minutes * 60000).toISOString();
      m.maintenance = {
        until,
        reason: cleanText(body.reason || "Planned maintenance", 120),
        setAt: nowISO(),
        setBy: admin.email || admin.id
      };
      logAdmin(admin, "monitoring-maintenance", `Paused health alerts until ${until} for: ${m.maintenance.reason}`);
    }
    saveDB();
    sendJSON(req, res, 200, { ok: true, monitoring: monitoringAdminView() });
    return;
  }

  /* A reviewer downloads the store database and all uploaded media as a .tar backup archive. `?format=json` keeps the older JSON download. */
  if (pathname === "/api/admin/backup" && method === "GET") {
    const admin = requireAdmin(req);
    if (!allow(`backup-download:${admin.id}`, 30, 60 * 60 * 1000)) throw fail(429, "Slow down. Try again in a little while.");
    /* A backup holds account data, so the reviewer must enter the password again for every download. */
    checkReviewerPassword(admin, req.headers["x-confirm-password"], "download the backup", "backup-confirm");
    const format = url.searchParams.get("format") === "json" ? "json" : "tar";
    logAdmin(admin, "backup-download", `Downloaded the store backup (${format}) from ${clientIP(req)}`);
    saveDB();
    emailAdminsAlert(admin.id, "Store backup downloaded", `${admin.email} downloaded a store backup (${format}) from ${clientIP(req)} at ${nowISO()}.`);
    const iso = new Date().toISOString().slice(0, 16);
    const stamp = `${iso.slice(0, 10).replace(/-/g, "")}-${iso.slice(11, 16).replace(":", "")}`;
    if (url.searchParams.get("format") === "json") {
      const filename = `teleforge-backup-${stamp}.json`;
      const body = Buffer.from(JSON.stringify(db), "utf8");
      res.writeHead(200, baseHeaders({
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
        "Content-Length": body.length
      }));
      res.end(body);
      return;
    }
    const entries = backupArchiveEntries();
    const total = backupArchiveSize(entries);
    const filename = `teleforge-backup-${stamp}.tar`;
    res.writeHead(200, baseHeaders({
      "Content-Type": "application/x-tar",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
      "Content-Length": total
    }));
    await pipeline(Readable.from(backupArchiveChunks(entries)), res);
    return;
  }

  /* A reviewer previews what a backup restore would change. This checks the same file and media rules as the restore, in a temporary folder, and never changes the live store. */
  if (pathname === "/api/admin/restore/preview" && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`admin-restore-preview:${admin.id}`, 60, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many restore previews in the last hour.");
    let upload;
    try {
      upload = await readRestoreUpload(req, admin);
      const problem = restoreBackupProblem(upload.raw);
      if (problem) throw fail(400, problem);
      sendJSON(req, res, 200, await buildRestorePreview(upload.raw, upload.isArchive ? upload.mediaEntries : null, admin));
      return;
    } finally {
      if (upload && upload.workDir) fs.rmSync(upload.workDir, { recursive: true, force: true });
    }
  }

  /* A reviewer loads a store backup back into the store. Accepts a .tar archive (database + media) or an older JSON backup. The current database is kept in data/backups/ first. */
  if (pathname === "/api/admin/restore" && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`admin-restore:${admin.id}`, 12, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many restore actions in the last hour.");
    let upload;
    try {
      /* Ask for the password again before the live store is replaced. Archive uploads send it in a header. */
      upload = await readRestoreUpload(req, admin, { requirePassword: true });
      const problem = restoreBackupProblem(upload.raw);
      if (problem) throw fail(400, problem);

      /* With two or more active reviewers, a restore waits for another reviewer to approve it. */
      if (activeAdminCount() >= 2) {
        const approval = nextAdminApproval(admin, {
          action: "restore",
          targetId: "store",
          targetLabel: "Store database",
          summary: `Restore store backup: ${upload.raw.users.length} accounts, ${Array.isArray(upload.raw.published) ? upload.raw.published.length : 0} live listings`
        }, "A backup restore is already waiting for another reviewer.");
        storeApprovalBackup(approval, upload);
        saveDB();
        sendJSON(req, res, 202, pendingApprovalBody(approval, adminPanelView(), "Backup restore sent to another reviewer for approval."));
        return;
      }

      const appliedMedia = performStoreRestore(req, admin, upload.raw, upload.mediaEntries);
      emailAdminsAlert(admin.id, "Store backup restored", `${admin.email} restored a store backup from ${clientIP(req)} at ${nowISO()}. The previous database is in data/backups/.`);
      sendJSON(req, res, 200, { ...adminPanelView(), restored: restoredCounts(appliedMedia) });
      return;
    } finally {
      if (upload && upload.workDir) fs.rmSync(upload.workDir, { recursive: true, force: true });
    }
  }

  /* A reviewer edits a live listing: name, pitch, category, link, and showcase files. */
  const adminListingEditMatch = pathname.match(/^\/api\/admin\/listings\/([^/]+)$/);
  if (adminListingEditMatch && method === "PATCH") {
    const admin = requireAdmin(req);
    if (!allow(`listing-edit:${admin.id}`, 120, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many listing changes in the last hour.");
    const id = decodeParam(adminListingEditMatch[1]);
    if (!/^c-ts-[a-z0-9]+$/.test(id)) throw fail(400, "Unknown listing.");
    const pub = db.published.find((item) => item.id === id);
    if (!pub) throw fail(404, "We could not find that live listing. Refresh the panel and try again.");
    const submission = db.submissions.find((sub) => sub.ref && sub.ref === pub.ref) || null;
    const body = await readJSONBody(req);
    const errors = {};
    const name = cleanText(body.name, 80);
    const category = cleanText(body.category, 40);
    const pitch = cleanText(body.pitch, 200);
    const link = cleanText(body.link, 400);
    if (name.length < 2) errors.name = "Enter the name of the extension.";
    else if (name.length > 40) errors.name = "Keep the name to 40 characters or fewer.";
    if (!CATEGORY_IDS.includes(category)) errors.category = "Choose a category.";
    if (pitch.length < 8) errors.pitch = "Write a short pitch of at least 8 characters.";
    else if (pitch.length > 90) errors.pitch = "Keep the pitch to 90 characters or fewer.";
    if (!isWebLink(link)) errors.link = "Enter a full link that starts with https://.";
    if (!Array.isArray(body.media)) throw fail(400, "Send the list of showcase files with the listing.");
    const media = cleanSubmissionMedia({ media: body.media }, errors, { userId: admin.id, isAdmin: true });
    if (Object.keys(errors).length) throw fail(400, Object.values(errors)[0], errors);
    const before = { name: pub.name || "", pitch: pub.pitch || "", category: pub.category || "", link: pub.link || "", media: JSON.stringify(Array.isArray(pub.media) ? pub.media : []) };
    const mediaChanged = before.media !== JSON.stringify(media);
    const changed = [];
    if (before.name !== name) changed.push("name");
    if (before.pitch !== pitch) changed.push("pitch");
    if (before.category !== category) changed.push("category");
    if (before.link !== link) changed.push("link");
    if (mediaChanged) changed.push("media");
    if (!changed.length) {
      sendJSON(req, res, 200, adminPanelView());
      return;
    }
    pub.name = name;
    pub.category = category;
    pub.pitch = pitch;
    pub.link = link;
    pub.media = media;
    if (submission) {
      submission.name = name;
      submission.category = category;
      submission.pitch = pitch;
      submission.link = link;
      submission.media = media;
      submission.scan = await runScanJob({ name, pitch, notes: submission.notes, link, privacy: submission.privacy, email: submission.email });
    }
    if (mediaChanged) {
      pushActivity({ extensionId: id, extensionName: name, category, worksIn: (pub.worksIn && pub.worksIn[0]) || "Chats", version: "1.0.0", action: "update" }, { persist: false });
      /* Everyone who saved the listing hears about the new photos or videos. */
      const savedBy = new Set(db.saved.filter((row) => row.extId === id).map((row) => row.userId));
      savedBy.forEach((userId) => {
        if (submission && userId === submission.userId) return;
        notifyUser(userId, {
          kind: "listing",
          title: "Listing updated",
          body: `${name} has new photos or videos in the store.`,
          href: `#/extension/${id}`
        });
      });
    }
    if (submission) {
      notifyUser(submission.userId, {
        kind: "listing",
        title: "Live listing updated",
        body: `A reviewer updated the ${changed.join(", ")} of ${name} in the store.`,
        href: `#/extension/${id}`
      });
    }
    logAdmin(admin, "listing-edit", `Edited the live listing ${before.name}${before.name !== name ? ` (now ${name})` : ""}: ${changed.join(", ")}`, { ref: pub.ref || id });
    saveDB();
    sendJSON(req, res, 200, adminPanelView());
    return;
  }

  /* A reviewer puts a taken-down listing back in the store. */
  const adminListingRestoreMatch = pathname.match(/^\/api\/admin\/listings\/([^/]+)\/restore$/);
  if (adminListingRestoreMatch && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`listing-edit:${admin.id}`, 120, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many listing changes in the last hour.");
    const id = decodeParam(adminListingRestoreMatch[1]);
    if (!/^c-ts-[a-z0-9]+$/.test(id)) throw fail(400, "Unknown listing.");
    const tomb = (Array.isArray(db.takenDown) ? db.takenDown : []).find((item) => item.id === id);
    const submission = tomb ? db.submissions.find((sub) => sub.ref === tomb.ref) : null;
    if (!tomb || !submission) throw fail(404, "We could not find that taken-down listing. Refresh the panel and try again.");
    if (db.published.some((pub) => pub.id === id)) throw fail(409, "This listing is already live. Refresh the panel.");
    db.takenDown = db.takenDown.filter((item) => item.id !== id);
    applyReviewDecision(submission, { status: "approved", note: "Restored by a reviewer.", reviewer: admin.email, auto: false, restored: true });
    const live = db.published.find((pub) => pub.id === id);
    if (live && tomb.publishedAt) live.publishedAt = tomb.publishedAt;
    logAdmin(admin, "listing-restore", `Restored the live listing ${submission.name}`, { ref: submission.ref });
    saveDB();
    sendJSON(req, res, 200, adminPanelView());
    return;
  }

  /* A reviewer marks a bug report done or dismissed, with a note. */
  const adminReportResolveMatch = pathname.match(/^\/api\/admin\/reports\/([^/]+)\/resolve$/);
  if (adminReportResolveMatch && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`report-resolve:${admin.id}`, 180, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many report changes in the last hour.");
    const id = decodeParam(adminReportResolveMatch[1]);
    if (!/^issue_[A-Za-z0-9_-]{4,60}$/.test(id)) throw fail(400, "Unknown bug report.");
    const report = (Array.isArray(db.issueReports) ? db.issueReports : []).find((item) => item && item.id === id);
    if (!report) throw fail(404, "We could not find that bug report. Refresh the panel and try again.");
    const body = await readJSONBody(req);
    const status = body.status === "done" || body.status === "dismissed" ? body.status : "";
    const note = cleanText(body.note, 300);
    const errors = {};
    if (!status) errors.status = "Choose Done or Dismissed.";
    if (note.length < 3) errors.note = "Add a short note (at least 3 characters).";
    if (Object.keys(errors).length) throw fail(400, Object.values(errors)[0], errors);
    const before = reportStatus(report);
    report.status = status;
    report.resolutionNote = note;
    report.resolvedBy = admin.email;
    report.resolvedAt = nowISO();
    logAdmin(admin, status === "done" ? "report-done" : "report-dismissed", `Marked bug report ${report.ref || report.id} ${status}${before !== "open" ? ` (was ${before})` : ""}: ${note}`, { ref: report.ref || "" });
    /* A signed-in reporter hears the outcome and the note. */
    if (report.userId && db.users.some((user) => user.id === report.userId)) {
      notifyUser(report.userId, {
        kind: "update",
        title: status === "done" ? `Bug report ${report.ref || ""} marked done` : `Bug report ${report.ref || ""} dismissed`,
        body: `A reviewer marked your report ${status}. Note: ${note}`,
        href: "#troubleshoot"
      });
    }
    saveDB();
    sendJSON(req, res, 200, adminPanelView());
    return;
  }

  /* A reviewer makes another account a reviewer, or removes that access. */
  const adminUserRoleMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/role$/);
  if (adminUserRoleMatch && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`admin-user:${admin.id}`, 120, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many account changes in the last hour.");
    const id = decodeParam(adminUserRoleMatch[1]);
    const target = db.users.find((user) => user.id === id);
    if (!target) throw fail(404, "We could not find that account.");
    const body = await readJSONBody(req);
    const role = body.role === "admin" ? "admin" : body.role === "user" ? "user" : "";
    if (!role) throw fail(400, "Choose reviewer or member.");
    if (target.id === admin.id) throw fail(409, "You cannot change your own role. Ask another reviewer.");
    if (target.role === role) {
      sendJSON(req, res, 200, adminPanelView());
      return;
    }
    if (role === "user" && isLastAdmin(target)) {
      throw fail(409, "Keep at least one reviewer.");
    }
    checkReviewerPassword(admin, body.confirmPassword, "change reviewer access", "role-confirm");
    /* With two or more active reviewers, a second reviewer must approve the role change. */
    if (activeAdminCount() >= 2) {
      const approval = nextAdminApproval(admin, {
        action: "role",
        targetId: target.id,
        targetLabel: `${target.name} (${target.email})`,
        summary: `${role === "admin" ? "Make reviewer" : "Remove reviewer access"}: ${target.name}`,
        payload: { role }
      }, "A role change for this account is already waiting for another reviewer.");
      saveDB();
      sendJSON(req, res, 202, pendingApprovalBody(approval, adminPanelView(), "Role change sent to another reviewer for approval."));
      return;
    }
    applyRoleChange(admin, target, role);
    sendJSON(req, res, 200, adminPanelView());
    return;
  }

  /* A reviewer suspends an account (signs it out everywhere and blocks sign-in) or restores it. */
  const adminUserSuspendMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/suspend$/);
  if (adminUserSuspendMatch && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`admin-user:${admin.id}`, 120, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many account changes in the last hour.");
    const id = decodeParam(adminUserSuspendMatch[1]);
    const target = db.users.find((user) => user.id === id);
    if (!target) throw fail(404, "We could not find that account.");
    const body = await readJSONBody(req);
    const suspended = Boolean(body.suspended);
    if (target.id === admin.id) throw fail(409, "You cannot suspend your own account.");
    if (suspended && isLastAdmin(target)) {
      throw fail(409, "Keep at least one reviewer.");
    }
    /* Suspending another reviewer needs a second reviewer when the team has two or more active reviewers. */
    if (suspended && target.role === "admin" && activeAdminCount() >= 2) {
      const approval = nextAdminApproval(admin, {
        action: "suspend",
        targetId: target.id,
        targetLabel: `${target.name} (${target.email})`,
        summary: `Suspend reviewer: ${target.name}`
      }, "A suspension for this reviewer is already waiting for another reviewer.");
      saveDB();
      sendJSON(req, res, 202, pendingApprovalBody(approval, adminPanelView(), "Reviewer suspension sent to another reviewer for approval."));
      return;
    }
    applySuspendChange(admin, target, suspended);
    sendJSON(req, res, 200, adminPanelView());
    return;
  }

  /* A reviewer makes a one-time password reset link for an account. Works with mail off. */
  const adminUserResetMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/reset-password$/);
  if (adminUserResetMatch && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`admin-user:${admin.id}`, 120, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many account changes in the last hour.");
    const id = decodeParam(adminUserResetMatch[1]);
    const target = db.users.find((user) => user.id === id);
    if (!target) throw fail(404, "We could not find that account.");
    if (target.id === admin.id) throw fail(409, "Use your account dialog to change your own password.");
    if (!isVerified(target)) throw fail(409, "This account has not verified its email yet, so it cannot get a reset link.");
    const now = Date.now();
    db.passwordResets = db.passwordResets.filter((row) => row.expiresAt > now && row.userId !== target.id);
    const token = crypto.randomBytes(32).toString("base64url");
    db.passwordResets.push({
      tokenHash: sha256(token),
      userId: target.id,
      createdAt: new Date(now).toISOString(),
      expiresAt: now + RESET_TTL_MS
    });
    if (db.passwordResets.length > 500) db.passwordResets = db.passwordResets.slice(-500);
    const link = `${siteBaseURL(req) || `http://localhost:${PORT}`}/?reset=${encodeURIComponent(token)}`;
    let emailed = false;
    if (mailConfigured()) {
      const mail = resetEmail(target, link);
      emailed = queueMail(mailMessageFor(target, "Reset your TeleForge password", mail.text, mail.html), "Password reset email");
    }
    notifyUser(target.id, {
      kind: "security",
      title: "A reviewer made a password reset link for you",
      body: "Ask the reviewer for the link and open it to choose a new password. Your current password stays the same until you use the link.",
      href: "#browse"
    });
    logAdmin(admin, "user-reset-password", `Made a password reset link for ${target.name} (${target.email})${emailed ? " and emailed it" : ""}`);
    saveDB();
    const view = adminPanelView();
    /* With mail off, the link goes back once so the reviewer can copy it. */
    if (!emailed) view.resetLink = link;
    view.emailed = emailed;
    sendJSON(req, res, 200, view);
    return;
  }

  /* A reviewer ends every session for an account. */
  const adminUserSignOutMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/sign-out$/);
  if (adminUserSignOutMatch && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`admin-user:${admin.id}`, 120, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many account changes in the last hour.");
    const id = decodeParam(adminUserSignOutMatch[1]);
    const target = db.users.find((user) => user.id === id);
    if (!target) throw fail(404, "We could not find that account.");
    if (target.id === admin.id) throw fail(409, "Use your account dialog to sign out your own devices.");
    const before = db.sessions.filter((session) => session.userId === target.id).length;
    db.sessions = db.sessions.filter((session) => session.userId !== target.id);
    if (before > 0) {
      notifyUser(target.id, {
        kind: "security",
        title: "You were signed out on every device",
        body: "A reviewer ended all sessions for your account. Sign in again with your password.",
        href: "#browse"
      });
      logAdmin(admin, "user-sign-out", `Signed out ${before} session${before === 1 ? "" : "s"} for ${target.name} (${target.email})`);
      saveDB();
    }
    sendJSON(req, res, 200, adminPanelView());
    return;
  }

  /* A reviewer invites another person to be a reviewer. The link works once and expires in seven days. */
  if (pathname === "/api/admin/reviewer-invites" && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`admin-user:${admin.id}`, 120, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many account changes in the last hour.");
    const body = await readJSONBody(req);
    const email = cleanText(body.email, 160).toLowerCase();
    const name = cleanText(body.name, 60);
    const fields = {};
    if (!isEmail(email)) fields.email = "Enter a valid email address.";
    if (name && name.length < 2) fields.name = "Use at least 2 characters for the name, or leave it empty.";
    if (Object.keys(fields).length) throw fail(400, Object.values(fields)[0], fields);
    const existing = db.users.find((user) => user.email === email);
    if (existing) {
      throw fail(409, existing.role === "admin"
        ? "That email already belongs to a reviewer. They can sign in as they are."
        : "An account with this email already exists. Use Make reviewer on that account instead.");
    }
    const now = Date.now();
    const live = (Array.isArray(db.reviewerInvites) ? db.reviewerInvites : []).filter((row) => row && row.expiresAt > now && row.email !== email);
    const token = crypto.randomBytes(32).toString("base64url");
    const invite = {
      id: newId("inv"),
      email,
      name,
      tokenHash: sha256(token),
      invitedBy: admin.email,
      createdAt: nowISO(),
      expiresAt: now + INVITE_TTL_MS
    };
    live.unshift(invite);
    db.reviewerInvites = live.slice(0, REVIEWER_INVITE_LIMIT);
    const link = `${siteBaseURL(req) || `http://localhost:${PORT}`}/?invite=${encodeURIComponent(token)}`;
    let emailed = false;
    if (mailConfigured()) {
      const mail = reviewerInviteEmail({ name, inviterName: admin.name || admin.email, link });
      emailed = queueMail({ ...mailMessageFor({ email }, mail.subject, mail.text, mail.html) }, "Reviewer invite email");
    }
    logAdmin(admin, "user-invite", `Invited ${name ? `${name} (${email})` : email} to be a reviewer${emailed ? " and emailed the link" : ""}`);
    saveDB();
    sendJSON(req, res, 200, { ...adminPanelView(), invite: { id: invite.id, email, name, url: link, emailed, expiresAt: new Date(invite.expiresAt).toISOString() } });
    return;
  }

  /* A reviewer cancels a pending invite. Its link stops working. */
  const adminInviteRevokeMatch = pathname.match(/^\/api\/admin\/reviewer-invites\/([^/]+)\/revoke$/);
  if (adminInviteRevokeMatch && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`admin-user:${admin.id}`, 120, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many account changes in the last hour.");
    const id = decodeParam(adminInviteRevokeMatch[1]);
    const invites = Array.isArray(db.reviewerInvites) ? db.reviewerInvites : [];
    const invite = invites.find((row) => row && row.id === id);
    if (!invite) throw fail(404, "That invite is no longer pending. Refresh the panel.");
    db.reviewerInvites = invites.filter((row) => row && row.id !== id);
    logAdmin(admin, "user-invite-revoke", `Cancelled the reviewer invite for ${invite.email}`);
    saveDB();
    sendJSON(req, res, 200, adminPanelView());
    return;
  }

  /* A reviewer creates a ready reviewer account at once, for stores where email is not set up. */
  if (pathname === "/api/admin/users" && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`admin-user:${admin.id}`, 120, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many account changes in the last hour.");
    const body = await readJSONBody(req);
    const name = cleanText(body.name, 60);
    const email = cleanText(body.email, 160).toLowerCase();
    const password = String(body.password == null ? "" : body.password);
    const fields = {};
    if (name.length < 2) fields.name = "Enter a name of at least 2 characters.";
    if (!isEmail(email)) fields.email = "Enter a valid email address.";
    if (password.length < 8) fields.password = "Use a password of at least 8 characters.";
    if (password.length > 200) fields.password = "Keep the password to 200 characters or fewer.";
    if (Object.keys(fields).length) throw fail(400, Object.values(fields)[0], fields);
    const existing = db.users.find((user) => user.email === email);
    if (existing) {
      throw fail(409, existing.role === "admin"
        ? "That email already belongs to a reviewer. They can sign in as they are."
        : "An account with this email already exists. Use Make reviewer on that account instead.");
    }
    const salt = crypto.randomBytes(16).toString("hex");
    const user = {
      id: newId("usr"),
      name,
      email,
      salt,
      hash: hashPassword(password, salt),
      role: "admin",
      emailVerifiedAt: nowISO(),
      createdAt: nowISO(),
      createdBy: admin.email
    };
    db.users.push(user);
    db.reviewerInvites = (Array.isArray(db.reviewerInvites) ? db.reviewerInvites : []).filter((row) => row && row.email !== email);
    notifyUser(user.id, {
      kind: "account",
      title: "You are a TeleForge reviewer",
      body: "A reviewer account was created for you. Sign in to open the admin panel and help run the store.",
      href: "#browse"
    });
    logAdmin(admin, "user-create", `Created reviewer account for ${name} (${email})`);
    saveDB();
    sendJSON(req, res, 200, adminPanelView());
    return;
  }

  /* Reviewers turn the auto-review engine on or off and set its thresholds. */
  if (pathname === "/api/admin/engine" && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`engine:${admin.id}`, 60, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many engine changes in the last hour.");
    const body = await readJSONBody(req);
    db.engine = normalizeEngineSettings(body, ensureEngineSettings());
    const saved = ensureEngineSettings();
    logAdmin(admin, "settings", `Saved auto-review settings: engine ${saved.enabled ? "on" : "off"}, auto-accept ${saved.autoApprove ? "on" : "off"}, auto-reject ${saved.autoReject ? "on" : "off"}, min score ${saved.minScore}, min security ${saved.minSecurity}, blocking checks ${saved.blockingChecks.length ? saved.blockingChecks.join(", ") : "none"}, AI check ${saved.aiEnabled ? "on" : "off"}, AI confidence ${saved.aiMinConfidence}, accept trust floor ${saved.aiApproveFloor}, reject trust floor ${saved.aiRejectFloor}`);
    saveDB();
    sendJSON(req, res, 200, adminView());
    return;
  }

  /* A reviewer can send every waiting submission through the engine at once. */
  if (pathname === "/api/admin/submissions/auto-review-all" && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`auto-review-all:${admin.id}`, 60, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many review actions in the last hour.");
    if (!ensureEngineSettings().enabled) throw fail(409, "The auto-review engine is off. Turn it on first.");
    if (autoReviewBatch && autoReviewBatch.running) throw fail(409, "The auto-review engine is already checking the waiting submissions.");
    if (!db.submissions.some((sub) => sub.status === "pending")) {
      sendJSON(req, res, 200, { ...adminView(), autoReviewBatch: null });
      return;
    }
    startAutoReviewBatch(admin, req);
    sendJSON(req, res, 202, { ...adminView(), autoReviewBatch: publicAutoReviewBatch() });
    return;
  }

  /* A reviewer can ask the engine to check one waiting submission again. */
  const autoReviewMatch = pathname.match(/^\/api\/admin\/submissions\/([^/]+)\/auto-review$/);
  if (autoReviewMatch && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`auto-review:${admin.id}`, 240, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many review actions in the last hour.");
    const ref = decodeParam(autoReviewMatch[1]);
    if (!REF_RE.test(ref)) throw fail(400, "Unknown reference.");
    const submission = db.submissions.find((sub) => sub.ref === ref);
    if (!submission) throw fail(404, "We could not find that submission.");
    if (submission.status !== "pending") throw fail(409, "Only submissions that are waiting for review can be checked again.");
    if (!ensureEngineSettings().enabled) throw fail(409, "The auto-review engine is off. Turn it on first.");
    await runAutoReview(submission, { reviewer: `Auto-review engine (run by ${admin.email})`, req });
    logAdmin(admin, "auto-review", `Ran the auto-review engine on ${submission.name} (${ref})`, { ref });
    saveDB();
    sendJSON(req, res, 200, adminView());
    return;
  }

  const noticeMatch = pathname.match(/^\/api\/admin\/notices\/([^/]+)\/dismiss$/);
  if (noticeMatch && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`notice:${admin.id}`, 120, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many notice changes in the last hour.");
    const id = decodeParam(noticeMatch[1]);
    if (!/^notice_[A-Za-z0-9_-]{1,64}$/.test(id)) throw fail(400, "Unknown notice.");
    const before = db.reviewerNotices.length;
    db.reviewerNotices = db.reviewerNotices.filter((item) => item.id !== id);
    if (db.reviewerNotices.length !== before) {
      logAdmin(admin, "notice", "Dismissed a takedown notice in the review queue");
      saveDB();
    }
    sendJSON(req, res, 200, adminView());
    return;
  }

  const reviewMatch = pathname.match(/^\/api\/admin\/submissions\/([^/]+)\/review$/);
  if (reviewMatch && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`review:${admin.id}`, 600, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many review actions in the last hour.");
    const ref = decodeParam(reviewMatch[1]);
    if (!REF_RE.test(ref)) throw fail(400, "Unknown reference.");
    const body = await readJSONBody(req);
    const action = String(body.action || "");
    const note = cleanText(body.note, 300);
    const nextStatus = { approve: "approved", changes: "changes_requested", reject: "rejected" }[action];
    if (!nextStatus) throw fail(400, "Choose approve, changes, or reject.");
    const submission = db.submissions.find((sub) => sub.ref === ref);
    const showcaseRequest = submission ? null : db.showcaseRequests.find((item) => item.ref === ref);
    const listingEdit = submission || showcaseRequest ? null : (Array.isArray(db.listingEdits) ? db.listingEdits : []).find((item) => item.ref === ref);
    if (!submission && !showcaseRequest && !listingEdit) throw fail(404, "We could not find that submission.");
    if (nextStatus !== "approved" && note.length < 3) {
      throw fail(400, "Add a short note so the builder knows what to change.");
    }

    /* Taking down a live listing needs a second reviewer when the store has two or more. */
    if (submission && submission.status === "approved" && nextStatus === "rejected" && activeAdminCount() >= 2) {
      const approval = nextAdminApproval(admin, {
        action: "takedown",
        targetId: submission.ref,
        targetLabel: submission.name,
        summary: `Take down live listing: ${submission.name}`,
        payload: { ref: submission.ref, note }
      }, "A takedown for this listing is already waiting for another reviewer.");
      saveDB();
      sendJSON(req, res, 202, { ...pendingApprovalBody(approval, adminView(), "Takedown sent to another reviewer for approval."), approvals: pendingAdminApprovals() });
      return;
    }

    /* Showcase updates only change the media of a live listing. */
    if (showcaseRequest) {
      const owner = db.submissions.find((sub) => sub.ref === showcaseRequest.submissionRef);
      const liveId = owner ? `c-${owner.ref.toLowerCase()}` : "";
      const live = nextStatus === "approved" && owner && owner.status === "approved"
        ? db.published.find((pub) => pub.id === liveId)
        : null;
      if (nextStatus === "approved" && !live) {
        throw fail(409, "This listing is not live right now. Review the listing instead.");
      }
      showcaseRequest.status = nextStatus;
      showcaseRequest.reviewNote = note;
      showcaseRequest.reviewedAt = nowISO();
      showcaseRequest.reviewedBy = admin.email;
      if (nextStatus === "approved" && live) {
        live.media = Array.isArray(showcaseRequest.media) ? showcaseRequest.media : [];
        pushActivity({
          extensionId: live.id,
          extensionName: owner.name,
          category: owner.category,
          worksIn: (owner.worksIn && owner.worksIn[0]) || "Chats",
          version: "1.0.0",
          action: "update"
        }, { persist: false });
        /* Everyone who saved the listing hears about the new media. */
        const savedBy = new Set(db.saved.filter((row) => row.extId === live.id && row.userId !== showcaseRequest.userId).map((row) => row.userId));
        savedBy.forEach((userId) => notifyUser(userId, {
          kind: "listing",
          title: "Listing updated",
          body: `${live.name} has new photos or videos in the store.`,
          href: `#/extension/${live.id}`
        }));
      }
      logAdmin(admin, nextStatus === "approved" ? "approve" : nextStatus === "changes_requested" ? "changes" : "reject", `${nextStatus === "approved" ? "Approved" : nextStatus === "changes_requested" ? "Asked for changes on" : "Rejected"} the showcase update for ${owner ? owner.name : "a listing"}`, { ref: showcaseRequest.ref });
      if (nextStatus === "approved") {
        notifyUser(showcaseRequest.userId, {
          kind: "showcase",
          title: "Showcase update approved",
          body: `The new photos or videos for ${owner ? owner.name : "your listing"} are now live.`,
          href: liveId ? `#/extension/${liveId}` : "#library"
        });
      } else {
        notifyUser(showcaseRequest.userId, {
          kind: "showcase",
          title: nextStatus === "changes_requested" ? "Changes asked for your showcase update" : "Showcase update not accepted",
          body: `Reviewer note: ${note}`,
          href: "#library"
        });
      }
      saveDB();
      sendJSON(req, res, 200, adminView());
      return;
    }

    /* Listing edits change only the text and links of a live listing after approval. */
    if (listingEdit) {
      const owner = db.submissions.find((sub) => sub.ref === listingEdit.submissionRef);
      const live = db.published.find((pub) => pub.id === listingEdit.listingId);
      if (nextStatus === "approved" && !live) throw fail(409, "This listing is not live right now. Review the listing instead.");
      listingEdit.status = nextStatus;
      listingEdit.reviewNote = note;
      listingEdit.reviewedAt = nowISO();
      listingEdit.reviewedBy = admin.email;
      if (nextStatus === "approved" && live) {
        const proposed = listingEdit.proposed || {};
        const changedLink = Boolean(proposed.link && proposed.link !== live.link);
        const fields = ["name", "category", "pitch", "link", "email", "privacy", "worksIn", "notes"];
        fields.forEach((key) => { if (proposed[key] !== undefined) live[key] = proposed[key]; });
        if (owner) fields.forEach((key) => { if (proposed[key] !== undefined) owner[key] = proposed[key]; });
        if (changedLink) delete live.botVerified;
        pushActivity({
          extensionId: live.id,
          extensionName: live.name,
          category: live.category,
          worksIn: (live.worksIn && live.worksIn[0]) || "Chats",
          version: "1.0.0",
          action: "update"
        }, { persist: false });
        notifyUser(listingEdit.userId, {
          kind: "review",
          title: "Listing edit approved",
          body: `${live.name} has your new text and links in the store.`,
          href: `#/extension/${live.id}`
        });
        saverIdsFor(live.id).forEach((userId) => {
          if (userId === listingEdit.userId) return;
          notifyUser(userId, {
            kind: "listing",
            title: "Listing updated",
            body: `${live.name} has new details in the store.`,
            href: `#/extension/${live.id}`
          });
        });
      } else {
        notifyUser(listingEdit.userId, {
          kind: "review",
          title: nextStatus === "changes_requested" ? "Changes asked for your listing edit" : "Listing edit not accepted",
          body: `Reviewer note: ${note}`,
          href: "#library"
        });
      }
      logAdmin(admin, nextStatus === "approved" ? "approve" : nextStatus === "changes_requested" ? "changes" : "reject", `${nextStatus === "approved" ? "Approved" : nextStatus === "changes_requested" ? "Asked for changes on" : "Rejected"} the listing edit for ${(owner && owner.name) || listingEdit.listingId}`, { ref: listingEdit.ref });
      saveDB();
      sendJSON(req, res, 200, adminView());
      return;
    }

    applyReviewDecision(submission, { status: nextStatus, note, reviewer: admin.email, auto: false, req });
    logAdmin(admin, nextStatus === "approved" ? "approve" : nextStatus === "changes_requested" ? "changes" : "reject", `${nextStatus === "approved" ? "Approved and published" : nextStatus === "changes_requested" ? "Asked for changes on" : "Rejected or took down"} ${submission.name}`, { ref });
    saveDB();
    if (nextStatus === "approved" || nextStatus === "rejected") {
      await emailReviewDecision(req, submission, { approved: nextStatus === "approved", note });
    }
    sendJSON(req, res, 200, adminView());
    return;
  }

  /* ----- Reviewer approvals: list, approve, reject ----- */
  if (pathname === "/api/admin/approvals" && method === "GET") {
    requireAdmin(req);
    sendJSON(req, res, 200, { approvals: pendingAdminApprovals() });
    return;
  }
  const approvalMatch = pathname.match(/^\/api\/admin\/approvals\/([^/]+)\/(approve|reject)$/);
  if (approvalMatch && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`approval:${admin.id}`, 120, 60 * 60 * 1000)) throw fail(429, "Slow down. Try again in a little while.");
    pruneAdminApprovals();
    const id = decodeParam(approvalMatch[1]);
    const decision = approvalMatch[2];
    const row = (Array.isArray(db.adminApprovals) ? db.adminApprovals : []).find((item) => item && item.id === id && item.status === "pending");
    if (!row) throw fail(404, "This approval request is gone or already handled.");
    if (decision === "reject") {
      closeAdminApproval(admin, row, "rejected");
      removeApprovalFile(row);
      logAdmin(admin, "approval-reject", `Rejected the request from ${row.requestedByEmail || "a reviewer"}: ${row.summary || row.action}`);
      saveDB();
      sendJSON(req, res, 200, { ...adminPanelView(), approvalResult: { action: row.action, rejected: true, message: "Request rejected." } });
      return;
    }
    if (row.requestedBy === admin.id) throw fail(403, "Another reviewer must approve this request.");

    if (row.action === "role") {
      const target = db.users.find((user) => user.id === row.targetId);
      if (!target) throw fail(404, "That account no longer exists.");
      const role = row.payload && row.payload.role === "admin" ? "admin" : "user";
      if (target.role === role) throw fail(409, "That account already has this role.");
      if (role === "user" && isLastAdmin(target)) throw fail(409, "Keep at least one reviewer.");
      applyRoleChange(admin, target, role);
      sendJSON(req, res, 200, finishAdminApproval(admin, row, "Role change approved."));
      return;
    }

    if (row.action === "suspend") {
      const target = db.users.find((user) => user.id === row.targetId);
      if (!target) throw fail(404, "That account no longer exists.");
      if (target.suspended) throw fail(409, "That account is already suspended.");
      if (target.id === admin.id) throw fail(409, "You cannot suspend your own account.");
      if (isLastAdmin(target)) throw fail(409, "Keep at least one reviewer.");
      applySuspendChange(admin, target, true);
      sendJSON(req, res, 200, finishAdminApproval(admin, row, "Reviewer suspension approved and applied."));
      return;
    }

    if (row.action === "takedown") {
      const ref = row.payload && row.payload.ref ? String(row.payload.ref) : "";
      const note = row.payload && row.payload.note ? String(row.payload.note) : "";
      const submission = db.submissions.find((sub) => sub.ref === ref);
      if (!submission || submission.status !== "approved") throw fail(409, "That listing is not live any more.");
      await performLiveTakedown(req, admin, submission, note);
      sendJSON(req, res, 200, finishAdminApproval(admin, row, "Takedown approved and applied."));
      return;
    }

    if (row.action === "restore") {
      let body = {};
      if (String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
        try { body = await readJSONBody(req); } catch (error) { body = {}; }
      }
      checkReviewerPassword(admin, body.confirmPassword, "approve the store restore", "approval-restore");
      let backup;
      try {
        backup = await loadApprovalBackup(row);
        const problem = restoreBackupProblem(backup.raw);
        if (problem) throw fail(400, problem);
        const appliedMedia = performStoreRestore(req, admin, backup.raw, backup.mediaEntries);
        const restoredRow = (Array.isArray(db.adminApprovals) ? db.adminApprovals : []).find((item) => item && item.id === row.id) || row;
        removeApprovalFile(row);
        emailAdminsAlert(admin.id, "Store backup restored", `${admin.email} approved and restored a backup requested by ${row.requestedByEmail || "a reviewer"}. The previous database is in data/backups/.`);
        sendJSON(req, res, 200, finishAdminApproval(admin, restoredRow, "Backup restore approved and applied.", { restored: restoredCounts(appliedMedia) }));
        return;
      } finally {
        if (backup && backup.workDir) fs.rmSync(backup.workDir, { recursive: true, force: true });
      }
    }

    throw fail(400, "Unknown approval action.");
  }

  /* Reviewers save a compatibility check for one live listing. */
  if (pathname === "/api/admin/compat/check" && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`compat:${admin.id}`, 240, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many compatibility checks in the last hour.");
    const body = await readJSONBody(req);
    const id = cleanText(body.id, 80);
    const pub = db.published.find((item) => item.id === id);
    if (!pub) throw fail(404, "That live listing was not found.");
    const input = body.clients && typeof body.clients === "object" && !Array.isArray(body.clients) ? body.clients : {};
    const statuses = {};
    COMPAT_CLIENTS.forEach((name) => {
      const value = typeof input[name] === "string" ? input[name] : "";
      if (COMPAT_STATUSES.includes(value)) statuses[name] = value;
    });
    if (!Object.keys(statuses).length) throw fail(400, "Choose a status for at least one Telegram client.");
    const note = cleanText(body.note, 200);
    const compat = ensureCompat();
    const check = { checkedAt: nowISO(), checkedBy: admin.email, clients: statuses, note };
    compat.checks[id] = check;
    const previous = Array.isArray(compat.history[id]) ? compat.history[id] : [];
    compat.history[id] = [check, ...previous].slice(0, COMPAT_HISTORY_MAX);
    delete compat.requests[id];
    const state = compatState(id);
    const submission = db.submissions.find((sub) => sub.ref === pub.ref);
    logAdmin(admin, "compat", `Saved a Telegram compatibility check for ${pub.name}: ${state.label}`, { ref: pub.ref || "" });
    if (submission && submission.userId) {
      const broken = state.clients.filter((item) => item.status === "broken").map((item) => item.name);
      notifyUser(submission.userId, broken.length
        ? { kind: "update", title: "Compatibility issue found", body: `${pub.name} was marked not compatible with ${broken.join(", ")}. Check your bot and send a fix.`, href: `#/extension/${id}` }
        : { kind: "update", title: "Compatibility check updated", body: `${pub.name}: ${state.label}.`, href: `#/extension/${id}` });
    }
    await notifySavers(req, id, {
      title: `Compatibility update for ${pub.name}`,
      body: `${pub.name}: ${state.label}.`,
      emailSubject: `Telegram compatibility update for ${pub.name}`,
      emailText: `A listing you saved, ${pub.name}, changed in the TeleForge Telegram compatibility check: ${state.label}.`
    });
    saveDB();
    sendJSON(req, res, 200, adminView());
    return;
  }

  /* Reviewers record that a Telegram client changed. Listings checked before this moment need a new check. */
  if (pathname === "/api/admin/compat/clients" && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`compat-change:${admin.id}`, 60, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many Telegram change records in the last hour.");
    const body = await readJSONBody(req);
    const client = cleanText(body.client, 40);
    if (!COMPAT_CLIENTS.includes(client)) throw fail(400, "Choose a Telegram client to update.");
    const note = cleanText(body.note, 200);
    const compat = ensureCompat();
    compat.clients[client] = { changedAt: nowISO(), note };
    const affected = db.published.filter((pub) => compatState(pub.id).clients.some((item) => item.name === client && item.changedAfterCheck));
    let notified = 0;
    affected.forEach((pub) => {
      const submission = db.submissions.find((sub) => sub.ref === pub.ref);
      if (!submission || !submission.userId) return;
      notified += 1;
      const alreadyChecked = compatState(pub.id).state !== "unchecked";
      notifyUser(submission.userId, {
        kind: "update",
        title: "Telegram update: re-check recommended",
        body: alreadyChecked
          ? `${client} changed. ${pub.name} was checked before this change, so it may be out of date.`
          : `${client} changed. ${pub.name} has no reviewer check recorded yet, so it may not work with the new ${client}.`,
        href: "#library"
      });
    });
    logAdmin(admin, "compat-client", `Recorded a ${client} change; ${affected.length} live listing${affected.length === 1 ? "" : "s"} need a re-check`);
    for (const pub of affected) {
      await notifySavers(req, pub.id, {
        title: `Compatibility re-check for ${pub.name}`,
        body: `${client} changed. ${pub.name} was checked before this change, so its compatibility state may change.`,
        emailSubject: `${client} changed: ${pub.name} may need a re-check`,
        emailText: `A Telegram client changed (${client}). The listing you saved, ${pub.name}, was checked before this change. Its TeleForge compatibility state may change after a new check.`
      });
    }
    saveDB();
    sendJSON(req, res, 200, { ...adminView(), compatChange: { client, affected: affected.length, notified } });
    return;
  }

  throw fail(404, "Not found.");
}

/* ---------- Static files ---------- */
const COMPRESSIBLE_STATIC = new Set([".html", ".css", ".js", ".json", ".webmanifest", ".svg", ".txt", ".xml"]);
const STATIC_GZIP_MIN_BYTES = 512;
/* Compressed copies of text assets stay in memory until the file changes on disk. */
const staticCompressedCache = new Map();

function staticEtag(stats) {
  return `W/"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`;
}

function etagMatches(header, etag) {
  if (!header) return false;
  const bare = etag.replace(/^W\//, "");
  return String(header).split(",").some((part) => {
    const value = part.trim();
    return value === "*" || value.replace(/^W\//, "") === bare;
  });
}

function compressStaticBuffer(buffer, encoding) {
  return new Promise((resolve, reject) => {
    const done = (error, result) => (error ? reject(error) : resolve(result));
    if (encoding === "br") {
      zlib.brotliCompress(buffer, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
          [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT
        }
      }, done);
    } else {
      zlib.gzip(buffer, { level: 6 }, done);
    }
  });
}

function compressedForStatic(filePath, stats, encoding) {
  const key = `${encoding}:${filePath}`;
  const cached = staticCompressedCache.get(key);
  if (cached && cached.size === stats.size && cached.mtimeMs === stats.mtimeMs) return cached.promise;
  const promise = fs.promises.readFile(filePath).then((buffer) => compressStaticBuffer(buffer, encoding));
  staticCompressedCache.set(key, { size: stats.size, mtimeMs: stats.mtimeMs, promise });
  promise.catch(() => {
    const current = staticCompressedCache.get(key);
    if (current && current.promise === promise) staticCompressedCache.delete(key);
  });
  return promise;
}

/* These text files carry the sample site address and the sample contact address.
   The live server answers with PUBLIC_URL and CONTACT_EMAIL instead. */
const SITE_TEXT_FILES = new Set(["index.html", "features.js", "robots.txt", "sitemap.xml", "terms.html", "privacy.html"]);
const siteTextCache = new Map();

function siteTextBuffer(filePath, stats) {
  const swapKey = `${SITE_ADDRESS}|${CONTACT_EMAIL}`;
  const cached = siteTextCache.get(filePath);
  if (cached && cached.size === stats.size && cached.mtimeMs === stats.mtimeMs && cached.swapKey === swapKey) {
    return cached.buffer;
  }
  let text = fs.readFileSync(filePath, "utf8");
  if (SITE_ADDRESS !== SITE_ADDRESS_SAMPLE) text = text.split(SITE_ADDRESS_SAMPLE).join(SITE_ADDRESS);
  if (CONTACT_EMAIL !== CONTACT_EMAIL_SAMPLE) text = text.split(CONTACT_EMAIL_SAMPLE).join(CONTACT_EMAIL);
  const buffer = Buffer.from(text, "utf8");
  siteTextCache.set(filePath, { size: stats.size, mtimeMs: stats.mtimeMs, swapKey, buffer });
  return buffer;
}

function compressedForBuffer(key, buffer, encoding) {
  const cached = staticCompressedCache.get(key);
  if (cached && cached.buffer === buffer) return cached.promise;
  const promise = compressStaticBuffer(buffer, encoding);
  staticCompressedCache.set(key, { buffer, promise });
  promise.catch(() => {
    const current = staticCompressedCache.get(key);
    if (current && current.promise === promise) staticCompressedCache.delete(key);
  });
  return promise;
}

function serveStatic(req, res, url) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendEmpty(res, 405, { Allow: "GET, HEAD" });
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (error) {
    sendEmpty(res, 400);
    return;
  }
  if (pathname === "/") pathname = "/index.html";
  if (pathname.includes("\0") || pathname.split("/").some((part) => part === "..")) {
    sendEmpty(res, 400);
    return;
  }
  const preview = socialPreviewRoute(pathname);
  if (preview) {
    serveSocialPreview(req, res, preview);
    return;
  }
  const filePath = path.resolve(FILES_DIR, `.${pathname}`);
  if (filePath !== FILES_DIR && !filePath.startsWith(FILES_DIR + path.sep)) {
    sendEmpty(res, 403);
    return;
  }
  const relative = path.relative(FILES_DIR, filePath).replace(/\\/g, "/");
  const baseName = path.basename(filePath).toLowerCase();
  if (baseName.startsWith(".") || HIDDEN_STATIC.has(baseName) || relative.toLowerCase() === "launch.md") {
    sendEmpty(res, 404);
    return;
  }
  fs.stat(filePath, (statError, stats) => {
    if (statError || !stats.isFile()) {
      res.writeHead(404, baseHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
      res.end("Not found");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const addressBuffer = SITE_TEXT_FILES.has(relative.toLowerCase()) ? siteTextBuffer(filePath, stats) : null;
    const servedSize = addressBuffer ? addressBuffer.length : stats.size;
    const compressible = COMPRESSIBLE_STATIC.has(ext) && servedSize >= STATIC_GZIP_MIN_BYTES;
    /* Assets with a ?v= version can never change, so the browser keeps them for a year.
       Everything else revalidates with its ETag, which makes repeat loads small 304 replies. */
    const versioned = ext !== ".html" && url.searchParams.has("v");
    const etag = staticEtag(stats);
    const headers = {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": versioned ? "public, max-age=31536000, immutable" : "no-cache",
      "ETag": etag,
      ...(compressible ? { "Vary": "Accept-Encoding" } : {})
    };
    if (etagMatches(req.headers["if-none-match"], etag)) {
      res.writeHead(304, baseHeaders(headers));
      res.end();
      return;
    }
    const streamRaw = () => {
      if (addressBuffer) {
        res.writeHead(200, baseHeaders({ ...headers, "Content-Length": addressBuffer.length }));
        if (req.method === "HEAD") {
          res.end();
          return;
        }
        res.end(addressBuffer);
        return;
      }
      res.writeHead(200, baseHeaders({ ...headers, "Content-Length": stats.size }));
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      const stream = fs.createReadStream(filePath);
      stream.on("error", () => res.destroy());
      stream.pipe(res);
    };
    const encoding = compressible ? (acceptsBrotli(req) ? "br" : acceptsGzip(req) ? "gzip" : "") : "";
    if (!encoding) {
      streamRaw();
      return;
    }
    const sendCompressed = (useEncoding, canFallback) => {
      const packedPromise = addressBuffer
        ? compressedForBuffer(`${useEncoding}:address:${filePath}`, addressBuffer, useEncoding)
        : compressedForStatic(filePath, stats, useEncoding);
      packedPromise.then((packed) => {
        if (res.destroyed || res.writableEnded) return;
        res.writeHead(200, baseHeaders({ ...headers, "Content-Length": packed.length, "Content-Encoding": useEncoding }));
        if (req.method === "HEAD") {
          res.end();
          return;
        }
        res.end(packed);
      }).catch(() => {
        if (res.destroyed || res.writableEnded) return;
        if (res.headersSent) {
          res.destroy();
          return;
        }
        if (canFallback && useEncoding === "br" && acceptsGzip(req)) {
          sendCompressed("gzip", false);
          return;
        }
        streamRaw();
      });
    };
    sendCompressed(encoding, true);
  });
}

/* ---------- One error handler for every API failure ---------- */
function newErrorReference() {
  return `E-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}
function handleApiError(req, res, error, context = "api") {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const status = Number(error && error.status) || 500;
  const reference = newErrorReference();
  const safeMessage = status >= 500 && !(error && error.safe)
    ? "Something went wrong on the server. Try again."
    : String((error && error.message) || "Something went wrong. Try again.");
  const detail = {
    reference,
    status,
    method: req && req.method ? req.method : "",
    path: req && req.url ? String(req.url).split("?")[0] : "",
    context,
    message: String((error && error.message) || error || ""),
    stack: error && error.stack ? String(error.stack) : ""
  };
  if (status >= 500) console.error(`[${reference}] API failure:`, detail, error);
  else console.warn(`[${reference}] Request rejected:`, detail);
  if (status >= 500) {
    try { captureServerError(error instanceof Error ? error : new Error(String(error || "Error")), { status, context, reference }); } catch (captureError) { console.error(`[${reference}] Could not record the failure:`, captureError); }
  }
  const payload = {
    error: safeMessage,
    reference,
    ref: reference,
    ...(error && error.extra && typeof error.extra === "object" ? error.extra : {}),
    ...(error && error.code ? { code: error.code } : {}),
    ...(error && error.fields ? { fields: error.fields } : {})
  };
  sendJSON(req, res, status, payload, error && error.headers && typeof error.headers === "object" ? error.headers : {});
}

/* ---------- Server ---------- */
const server = http.createServer(async (req, res) => {
  const requestStartNs = process.hrtime.bigint();
  /* Behind an HTTPS proxy the browser sees https, so tell it to stay on https for a year. */
  if (req.socket.encrypted || String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase() === "https") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000");
  }
  let url;
  try {
    url = new URL(req.url || "/", "http://localhost");
  } catch (error) {
    sendEmpty(res, 400);
    return;
  }

  const sampleKind = responseKindFor(req, url);
  if (sampleKind) res.once("finish", () => recordRequestSample(sampleKind, req, res, url, requestStartNs));

  if (url.pathname === "/health" && (req.method === "GET" || req.method === "HEAD")) {
    const status = healthStatus();
    sendJSON(req, res, status.ok ? 200 : 503, status);
    return;
  }

  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    const method = req.method || "GET";
    const idempotency = beginIdempotency(req, method, url.pathname);
    if (idempotency && (idempotency.replay || idempotency.wait)) {
      const done = idempotency.replay || await idempotency.wait;
      if (done && done.done) {
        sendJSON(req, res, done.status || 200, done.payload, { ...(done.headers || {}), "Idempotency-Replayed": "true" });
      } else {
        const busyError = fail(409, "This action is already in progress. Wait a moment and try again.");
        busyError.code = "in_progress";
        handleApiError(req, res, busyError, "idempotency");
      }
      return;
    }
    if (idempotency && idempotency.entry) {
      res.__recordJson = (status, payload, headers) => idempotency.entry.finish(status, payload, headers);
    }
    try {
      const writeLocked = method !== "GET" && method !== "HEAD" && method !== "OPTIONS"
        && !url.pathname.startsWith("/api/media/upload")
        && url.pathname !== "/api/admin/restore/preview"
        /* The manual monitoring check calls a POST install-link request on itself; that inner request takes the lock. */
        && url.pathname !== "/api/admin/monitoring/check";
      if (writeLocked) await runWithDbWriteLock(() => handleApi(req, res, url));
      else await handleApi(req, res, url);
    } catch (error) {
      handleApiError(req, res, error, "api");
    } finally {
      if (idempotency && idempotency.entry && !idempotency.entry.done) {
        idempotency.entry.finish(res.statusCode >= 400 ? res.statusCode : 500, {
          error: "Something went wrong on the server. Try again.",
          code: "interrupted"
        });
      }
    }
    return;
  }

  serveStatic(req, res, url);
});

server.listen(PORT, HOST, () => {
  const admins = db.users.filter((user) => user.role === "admin").map((user) => user.email);
  console.log(`TeleForge server: http://localhost:${PORT}`);
  console.log(`Data file: ${DB_FILE}`);
  console.log(`Telegram bot: @${TELEGRAM_BOT} (${TELEGRAM_HANDOFF} handoff)`);
  startTelegram();
  startMonitoring();
  if (ADMIN_EMAILS.length) console.log(`Admin emails: ${ADMIN_EMAILS.join(", ")}`);
  else if (admins.length) console.log(`Admins: ${admins.join(", ")}`);
  else console.log("No admin account yet. Set ADMIN_EMAILS to a reviewer email, then sign up with that email.");
  console.log(mailConfigured() ? `Password reset email: on (${MAIL_HOST}:${MAIL_PORT}, from ${MAIL_FROM})` : "Password reset email: off (set MAIL_HOST to turn it on).");
});

runStartupChecks();
startScheduledCleanup();

/* Limits for slow or broken clients: headers must arrive in 30 s, a full request (large uploads included) in 5 min. */
server.headersTimeout = 30000;
server.requestTimeout = 300000;
/* Keep idle sockets a little longer than a proxy does, so the two do not close the same socket at once. */
server.keepAliveTimeout = 65000;

/* A malformed request gets a plain 400 reply instead of a silent drop. */
server.on("clientError", (error, socket) => {
  if (!socket.writable || socket.destroyed) {
    socket.destroy();
    return;
  }
  const badRequest = error && error.code === "HPE_HEADER_OVERFLOW" ? "431 Request Header Fields Too Large" : "400 Bad Request";
  socket.end(`HTTP/1.1 ${badRequest}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
});

/* Stop cleanly: finish open replies, then leave. The database is saved on every change, so nothing is held in memory. */
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received. Closing the TeleForge server.`);
  if (cleanupTimer) clearInterval(cleanupTimer);
  backgroundQueue.close().catch(() => {});
  server.close(() => process.exit(0));
  if (typeof server.closeIdleConnections === "function") server.closeIdleConnections();
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

/* A stray rejected promise is logged and the server keeps serving. */
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
  captureServerError(reason instanceof Error ? reason : new Error(String(reason)), { status: 500, context: "promise" });
});
