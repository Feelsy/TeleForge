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
const zlib = require("node:zlib");
const path = require("node:path");
const crypto = require("node:crypto");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { runStaticSecurityScan, computeRiskAndStatus, scanListing } = require("./lib/security-scanner");
const { buildTelegramArtifacts, buildTelegramCsp } = require("./lib/telegram-exporter");
const { sendMail } = require("./lib/mailer");
const { ENGINE_VERSION, ENGINE_DEFAULTS, BLOCKABLE_CHECKS, normalizeEngineSettings, evaluateSubmission } = require("./lib/review-engine");
const { aiEnvConfig, checkWithAI } = require("./lib/ai-reviewer");

const ROOT = __dirname;
const FILES_DIR = path.join(ROOT, "files");
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, "data"));
const DB_FILE = path.join(DATA_DIR, "db.json");
const PORT = Number(process.env.PORT || 3000);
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

/* Password reset email. Mail is off until MAIL_HOST is set. */
const MAIL_HOST = String(process.env.MAIL_HOST || "").trim();
const MAIL_SECURE = process.env.MAIL_SECURE === "1";
const MAIL_PORT = Number(String(process.env.MAIL_PORT || "").trim()) || (MAIL_SECURE ? 465 : 587);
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
    engine: { ...ENGINE_DEFAULTS },
    adminLog: [],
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
  fs.writeFileSync(path.join(BACKUP_DIR, backupFileName()), text);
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
  ["telegramUpdates", "Telegram updates"], ["passwordResets", "password resets"], ["emailVerifications", "email verifications"], ["reviewerLogins", "reviewer sign-in codes"], ["adminLog", "action log"]
];
const RESTORE_OBJECT_KEYS = [["stats", "stats"], ["compat", "compatibility checks"], ["statusHistory", "status history"], ["engine", "review engine settings"]];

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
        const text = fs.readFileSync(path.join(BACKUP_DIR, name), "utf8");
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

function clientIP(req) {
  /* Only trust X-Forwarded-For when the server runs behind a proxy you control (TRUST_PROXY=1).
     Otherwise a client can rotate that header to get a fresh rate-limit bucket. */
  if (process.env.TRUST_PROXY === "1") {
    const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    if (forwarded) return forwarded;
  }
  return req.socket.remoteAddress || "unknown";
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

function siteContentSecurityPolicy() {
  return [
    "default-src 'none'",
    ["script-src 'self'", ...SITE_INLINE_HASHES.script].join(" "),
    ["style-src 'self' https://fonts.googleapis.com", ...SITE_INLINE_HASHES.style].join(" "),
    "style-src-attr 'none'",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "connect-src 'self'",
    "manifest-src 'self'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self' https://web.telegram.org https://telegram.org https://*.telegram.org"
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

function createSession(user, req, timezone) {
  pruneSessions();
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  const stamp = new Date(now).toISOString();
  db.sessions.push({
    id: newId("ses"),
    tokenHash: sha256(token),
    userId: user.id,
    createdAt: stamp,
    lastSeenAt: stamp,
    expiresAt: now + sessionMaxAgeMs(user),
    device: req ? describeDevice(req) : "Unknown device",
    place: req ? sessionPlace(req) : "",
    timezone: cleanText(timezone, 60)
  });
  saveDB();
  return token;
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
  if (action !== "connect") {
    if (!entry.daily || typeof entry.daily !== "object") entry.daily = {};
    const day = statsDayKey();
    const bucket = entry.daily[day] && typeof entry.daily[day] === "object" ? entry.daily[day] : { views: 0, adds: 0 };
    bucket[field] = Math.max(0, Number(bucket[field]) || 0) + 1;
    entry.daily[day] = bucket;
    const cutoff = statsDayKey(Date.now() - STATS_KEEP_DAYS * 24 * 60 * 60 * 1000);
    Object.keys(entry.daily).forEach((key) => { if (key < cutoff) delete entry.daily[key]; });
  }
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
      daily.push({ date, views: Math.max(0, Number(bucket.views) || 0), adds: Math.max(0, Number(bucket.adds) || 0) });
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
  return item;
}

function notifyAdmins(payload) {
  db.users.filter((user) => user.role === "admin").forEach((admin) => notifyUser(admin.id, payload));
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
function compatHistory(compat, extId) {
  const list = compat.history && Array.isArray(compat.history[extId]) ? compat.history[extId] : [];
  return list
    .filter((item) => item && item.checkedAt)
    .slice(0, COMPAT_HISTORY_MAX)
    .map((item) => {
      const stored = item.clients && typeof item.clients === "object" ? item.clients : {};
      return {
        checkedAt: item.checkedAt,
        checkedBy: item.checkedBy || "",
        note: item.note || "",
        clients: COMPAT_CLIENTS.map((name) => ({ name, status: COMPAT_STATUSES.includes(stored[name]) ? stored[name] : "unknown" }))
      };
    });
}

/* Work out whether a live listing is current for Telegram clients. A check goes out of date when a Telegram client changes after it, or when it is older than COMPAT_STALE_DAYS. */
function compatState(extId) {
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
      history: compatHistory(compat, extId)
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
  return { state, label, checkedAt: check.checkedAt, checkedBy: check.checkedBy || "", ageDays, staleDays: COMPAT_STALE_DAYS, note: check.note || "", recheckRequestedAt: requestedAt, clients, history: compatHistory(compat, extId) };
}

function compatOverview() {
  const compat = ensureCompat();
  const listings = db.published.map((pub) => ({ id: pub.id, ref: pub.ref || "", name: pub.name || "Untitled listing", ...compatState(pub.id) }));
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
  const items = db.submissions
    .map((sub) => ({ ...publicSubmission(sub), builderName: sub.builderName || "", builderEmail: sub.builderEmail || "" }))
    .concat(showcaseItems)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const notices = (Array.isArray(db.reviewerNotices) ? db.reviewerNotices : [])
    .slice(0, MAX_REVIEWER_NOTICES)
    .map(publicReviewerNotice);
  const issueReports = (Array.isArray(db.issueReports) ? db.issueReports : []).slice(0, 50).map(publicIssueReport);
  return { counts: adminCounts(), submissions: items, notices, issueReports, issueReportCounts: issueReportCounts(), compat: compatOverview(), engine: engineView() };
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
    devices: sessionsForUser(user.id, null)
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
  const compat = compatOverview();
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
function applyReviewDecision(submission, { status, note = "", reviewer = "", auto = false, restored = false } = {}) {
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
  try {
    await sendMail({
      host: MAIL_HOST,
      port: MAIL_PORT,
      secure: MAIL_SECURE,
      user: MAIL_USER,
      pass: MAIL_PASS,
      from: MAIL_FROM,
      to,
      subject: mail.subject,
      text: mail.text,
      html: mail.html
    });
  } catch (error) {
    console.warn("Review decision email failed:", error.message);
  }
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
  report.auto = report.decision !== "human";
  submission.engine = report;
  if (report.decision === "approve" || report.decision === "reject") {
    const approved = report.decision === "approve";
    applyReviewDecision(submission, {
      status: approved ? "approved" : "rejected",
      note: report.summary,
      reviewer,
      auto: true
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
          if (report && report.decision === "approve") batch.approved += 1;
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
    const match = /^\/api\/media\/([^/]+)$/.exec(url.trim());
    if (!match || !SAFE_MEDIA_FILE_RE.test(match[1]) || seen.has(match[1])) {
      errors.media = "Upload photos and videos with the showcase picker before you send the listing.";
      return [];
    }
    const filename = match[1];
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
      url: `/api/media/${filename}`,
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

/* Listing names for the bot come from files/app.js, so the bot and the page agree. */
const BUILTIN_NAMES = (() => {
  const names = new Map();
  try {
    const source = fs.readFileSync(path.join(FILES_DIR, "app.js"), "utf8");
    const start = source.indexOf("const EXTENSIONS = [");
    const end = source.indexOf("const CATEGORIES", start + 1);
    if (start !== -1) {
      const block = source.slice(start, end === -1 ? source.length : end);
      const re = /id:\s*"([a-z0-9][a-z0-9-]{0,39})",\s*\n\s*name:\s*"([^"]+)"/g;
      let match;
      while ((match = re.exec(block))) names.set(match[1], match[2]);
    }
  } catch (error) {
    console.warn("Could not read listing names from files/app.js:", error.message);
  }
  return names;
})();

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

/* A small, cached probe for the public status page. It never returns the bot token. */
async function telegramProbeCall(method, payload = {}, timeoutMs = 6000) {
  if (!TELEGRAM_BOT_TOKEN) return { ok: false, status: 0, error: "No bot token is set on this server." };
  try {
    const response = await fetch(`${TELEGRAM_API_BASE}/bot${TELEGRAM_BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.ok !== true) {
      const description = data && data.description ? cleanText(data.description, 200) : "";
      return { ok: false, status: response.status, error: description || `Telegram answered with ${response.status}.` };
    }
    return { ok: true, status: response.status, result: data.result };
  } catch (error) {
    const timedOut = /timeout|timed out|aborted/i.test(String(error && error.message));
    return { ok: false, status: 0, error: timedOut ? "Telegram did not answer in time." : "Could not reach Telegram from this server." };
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

async function readTelegramStatus(force = false) {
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
    if (age < (force ? STATUS_PROBE_MIN_MS : STATUS_PROBE_TTL_MS)) return telegramProbeCache.data;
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
    const response = await fetch(`${TELEGRAM_API_BASE}/bot${TELEGRAM_BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.ok !== true) {
      console.warn(`Telegram ${method} failed: ${(data && data.description) || response.status}`);
      return null;
    }
    return data.result;
  } catch (error) {
    console.warn(`Telegram ${method} failed: ${error.message}`);
    return null;
  }
}

/* Check a token someone pasted into the setup wizard. It is never stored or logged. */
async function telegramCallWithToken(token, method, payload = {}, timeoutMs = 8000) {
  try {
    const response = await fetch(`${TELEGRAM_API_BASE}/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.ok !== true) {
      return { ok: false, status: response.status, description: (data && data.description) || `Telegram answered with ${response.status}.` };
    }
    return { ok: true, result: data.result };
  } catch (error) {
    return { ok: false, status: 0, description: error.message || "Could not reach Telegram." };
  }
}

function reply(chatId, text) {
  return telegramCall("sendMessage", { chat_id: chatId, text, link_preview_options: { is_disabled: true } });
}

function telegramGreeting(tg) {
  return tg.name || tg.username ? `Hi ${tg.name || tg.username}!` : "Hi!";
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
  let link = telegramLinkFor(tg.id);
  if (!link && parsed && parsed.ticket) {
    const owner = redeemTicket(parsed.ticket);
    if (owner) link = linkTelegram(tg, owner);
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
  if (update.message && typeof update.message.text === "string") {
    try {
      await handleBotMessage(update.message);
    } catch (error) {
      console.warn("Telegram update failed:", error.message);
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
    const updates = await telegramCall("getUpdates", { offset, timeout: 20, allowed_updates: ["message"] }, 30000);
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
    allowed_updates: ["message"]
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
    try {
      await sendMail({
        host: MAIL_HOST,
        port: MAIL_PORT,
        secure: MAIL_SECURE,
        user: MAIL_USER,
        pass: MAIL_PASS,
        from: MAIL_FROM,
        to: user.email,
        subject: mail.subject,
        text: mail.text
      });
    } catch (error) {
      console.warn("Reviewer sign-in code email failed:", error.message);
      const failure = fail(503, "We could not send your sign-in code email. Try again in a moment.");
      failure.safe = true;
      throw failure;
    }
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
  try {
    await sendMail({
      host: MAIL_HOST,
      port: MAIL_PORT,
      secure: MAIL_SECURE,
      user: MAIL_USER,
      pass: MAIL_PASS,
      from: MAIL_FROM,
      to: user.email,
      subject: mail.subject,
      text: mail.text,
      html: mail.html
    });
  } catch (error) {
    console.warn("Verification email failed:", error.message);
  }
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
    try {
      await sendMail({
        host: MAIL_HOST,
        port: MAIL_PORT,
        secure: MAIL_SECURE,
        user: MAIL_USER,
        pass: MAIL_PASS,
        from: MAIL_FROM,
        to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html
      });
    } catch (error) {
      console.warn("Reviewer notice email failed:", error.message);
    }
  }
}

/* ---------- API routes ---------- */
async function handleApi(req, res, url) {
  const pathname = url.pathname.replace(/\/+$/, "") || "/api";
  const method = req.method || "GET";

  /* Telegram calls this URL directly. It sends its own secret header instead of our client header. */
  if (pathname === "/api/telegram/webhook") {
    if (method !== "POST") {
      sendJSON(req, res, 405, { error: "Method not allowed." }, { Allow: "POST" });
      return;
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

  // Block cross-site form posts. Our client always sends this header.
  if (method !== "GET" && method !== "HEAD" && String(req.headers["x-requested-with"] || "") !== "telestore") {
    sendJSON(req, res, 403, { error: "Missing request header." });
    return;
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

  if (pathname === "/api/extensions" && method === "GET") {
    const extensions = db.published
      .slice()
      .sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)))
      .map(publicPublished);
    sendJSON(req, res, 200, { extensions });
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
    assertMediaUploadAllowed(user.id, buffer.length);
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    const filename = `${crypto.randomUUID()}.${rule.ext}`;
    const targetPath = path.resolve(MEDIA_DIR, filename);
    if (!targetPath.startsWith(MEDIA_DIR + path.sep)) throw fail(400, "Invalid upload destination.");
    fs.writeFileSync(targetPath, buffer, { flag: "wx" });
    recordMediaFile(user.id, filename, buffer.length, rawMime, rule.kind);
    sendJSON(req, res, 201, { url: `/api/media/${filename}`, type: rule.kind, mimeType: rawMime, size: buffer.length });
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
      sendJSON(req, res, 409, { error: "Upload offset is out of date. Continue from the received size.", received: currentSize });
      return;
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
      sendJSON(req, res, 409, { error: "The upload is not complete yet. Send the rest, then finish.", received, size: meta.size });
      return;
    }
    const buffer = fs.readFileSync(uploadPartPath(id));
    if (!rule.checkMagic(buffer)) {
      removeUpload(id);
      throw fail(400, "File content does not match the declared photo or video format.");
    }
    /* The open upload reserved this size at the start, so leave it out of the pending count once. */
    assertMediaUploadAllowed(user.id, meta.size, id);
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    const filename = `${crypto.randomUUID()}.${rule.ext}`;
    const targetPath = path.resolve(MEDIA_DIR, filename);
    if (!targetPath.startsWith(MEDIA_DIR + path.sep)) throw fail(400, "Invalid upload destination.");
    fs.renameSync(uploadPartPath(id), targetPath);
    removeUpload(id);
    recordMediaFile(user.id, filename, buffer.length, meta.mimeType, rule.kind);
    sendJSON(req, res, 201, { url: `/api/media/${filename}`, type: rule.kind, mimeType: meta.mimeType, size: buffer.length });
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
    const isLiveMedia = db.published.some((pub) => Array.isArray(pub.media) && pub.media.some((item) => item && item.url === mediaUrl));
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
    if (!allow(`scan:${clientIP(req)}`, 20, 60 * 1000)) throw fail(429, "Rate limit reached for security scans. Wait a minute and retry.");
    const body = await readJSONBody(req, TOOL_BODY_LIMIT);
    const targetName = cleanText(body.name, 80) || "Untitled Extension";
    const rawCategory = String(body.category || "feature");
    const category = SCAN_CATEGORIES.has(rawCategory) ? rawCategory : "feature";
    const manifestJson = typeof body.manifestJson === "string" ? body.manifestJson : "";
    const sourceCode = typeof body.sourceCode === "string" ? body.sourceCode : "";
    if (manifestJson.length > 16000 || sourceCode.length > 40000) throw fail(400, "Submitted manifest or source code exceeds allowed size limits.");
    if (!manifestJson.trim() && !sourceCode.trim()) throw fail(400, "Provide manifest.json or extension source code to scan.");

    const staticResult = runStaticSecurityScan({ manifestJson, sourceCode, category });
    const ruleFindings = staticResult.findings;
    const scannedAt = nowISO();
    const { riskScore, overallStatus } = computeRiskAndStatus(ruleFindings);
    const ruleOnly = { targetName, category, overallStatus, riskScore, ruleFindings, aiFindings: [], remediation: ruleFindings.map((f) => f.remediation).slice(0, 5), scannedAt, modelUsed: GEMINI_MODEL };

    if (!GEMINI_API_KEY) {
      sendJSON(req, res, 503, {
        ...ruleOnly,
        summary: "Rule-based anti-malware scan completed, but GEMINI_API_KEY is not configured for the AI code audit stage.",
        aiStatus: "error",
        aiError: "GEMINI_API_KEY is missing in the server environment. Set it to turn on AI audits."
      });
      return;
    }

    try {
      const audit = await runAiAudit({ targetName, category, manifestJson, sourceCode, ruleFindings });
      const combined = [...ruleFindings, ...audit.findings];
      const result = computeRiskAndStatus(combined);
      sendJSON(req, res, 200, {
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
      });
    } catch (error) {
      sendJSON(req, res, 502, {
        ...ruleOnly,
        summary: "Rule-based checks finished, but the AI code audit stage failed.",
        aiStatus: "error",
        aiError: cleanText(error.message, 300)
      });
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
      sendJSON(req, res, 403, { error: "Export blocked by anti-malware gate. Critical threats were detected in this package.", findings: scan.findings, riskScore });
      return;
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
    const user = db.users.find((item) => item.email === email);
    const passwordOk = verifyPassword(password, user || { salt: LOGIN_DUMMY_SALT, hash: LOGIN_DUMMY_HASH });
    if (!user || !passwordOk) {
      throw fail(401, "Email or password is not correct.");
    }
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
    /* Reviewers need a second step. No session is made until the emailed one-time code is entered. */
    if (user.role === "admin") {
      const challenge = await startReviewerChallenge(req, user, body.timezone);
      sendJSON(req, res, 200, challenge);
      return;
    }
    const token = createSession(user, req, body.timezone);
    sendJSON(req, res, 200, meState(user), { "Set-Cookie": sessionCookie(req, user, token) });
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
    sendJSON(req, res, 200, meState(user), { "Set-Cookie": sessionCookie(req, user, token) });
    return;
  }

  /* Send a new one-time code for a pending reviewer sign-in. The challenge stays the same. */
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
    sendJSON(req, res, 200, { ...meState(user), message: "Email verified. You are signed in." }, { "Set-Cookie": sessionCookie(req, user, sessionToken) });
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
    const token = parseCookies(req)[COOKIE_NAME];
    const currentHash = token ? sha256(token) : "";
    db.sessions = db.sessions.filter((session) => session.userId !== user.id || session.tokenHash === currentHash);
    db.passwordResets = db.passwordResets.filter((row) => row.userId !== user.id);
    db.reviewerLogins = (Array.isArray(db.reviewerLogins) ? db.reviewerLogins : []).filter((row) => row && row.userId !== user.id);
    notifyUser(user.id, {
      kind: "security",
      title: "Password changed",
      body: "Your password was changed. Other devices were signed out.",
      href: "#account"
    });
    saveDB();
    sendJSON(req, res, 200, { ...meState(user), message: "Password updated. You are still signed in on this device." });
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
    db.telegramConnected = db.telegramConnected.filter((item) => item.userId !== user.id);
    db.telegramTickets = db.telegramTickets.filter((item) => item.userId !== user.id);
    db.issueReports = (Array.isArray(db.issueReports) ? db.issueReports : []).filter((item) => item.userId !== user.id);
    db.passwordResets = db.passwordResets.filter((item) => item.userId !== user.id);
    db.emailVerifications = db.emailVerifications.filter((item) => item.userId !== user.id);
    db.reviewerLogins = (Array.isArray(db.reviewerLogins) ? db.reviewerLogins : []).filter((item) => item && item.userId !== user.id);
    db.notifications = (Array.isArray(db.notifications) ? db.notifications : []).filter((item) => item.userId !== user.id);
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
    try {
      await sendMail({
        host: MAIL_HOST,
        port: MAIL_PORT,
        secure: MAIL_SECURE,
        user: MAIL_USER,
        pass: MAIL_PASS,
        from: MAIL_FROM,
        to: user.email,
        subject: "Reset your TeleForge password",
        text: mail.text,
        html: mail.html
      });
    } catch (error) {
      /* Keep the public answer the same, so nobody can check which emails have accounts. */
      console.warn("Password reset email failed:", error.message);
    }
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
    sendJSON(req, res, 200, meState(user), { "Set-Cookie": sessionCookie(req, user, sessionToken) });
    return;
  }


  if (pathname === "/api/auth/me" && method === "GET") {
    const user = requireUser(req);
    sendJSON(req, res, 200, meState(user));
    return;
  }

  /* ----- Account: saved list and submissions ----- */
  if (pathname === "/api/me" && method === "GET") {
    const user = requireUser(req);
    sendJSON(req, res, 200, meState(user));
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
      scan: scanListing(clean),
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
    const body = await readJSONBody(req);
    const { errors, clean } = validateSubmission(body, { userId: user.id, isAdmin: user.role === "admin", existing: mediaFilenames(submission.media) });
    if (Object.keys(errors).length) throw fail(400, Object.values(errors)[0], errors);
    Object.assign(submission, clean, {
      name: clean.name,
      scan: scanListing(clean),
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

  /* A reviewer downloads the store database and all uploaded media as a .tar backup archive. `?format=json` keeps the older JSON download. */
  if (pathname === "/api/admin/backup" && method === "GET") {
    requireAdmin(req);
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
    const contentType = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    const isArchive = contentType === "application/x-tar" || contentType === "application/tar" || contentType === "application/octet-stream";
    let workDir = "";
    let mediaEntries = null;
    let raw = null;
    try {
      if (isArchive) {
        fs.mkdirSync(BACKUP_DIR, { recursive: true });
        workDir = fs.mkdtempSync(path.join(BACKUP_DIR, ".preview-"));
        const archivePath = path.join(workDir, "upload.tar");
        await saveArchiveUpload(req, archivePath, BACKUP_ARCHIVE_LIMIT);
        const extracted = await extractBackupArchive(archivePath, workDir);
        raw = extracted.raw;
        mediaEntries = extracted.media;
        fs.rmSync(archivePath, { force: true });
      } else {
        let body;
        try {
          body = await readJSONBody(req, RESTORE_BODY_LIMIT);
        } catch (error) {
          if (error.status === 413) throw fail(413, "The backup file is too large. The limit is 12 MB.");
          throw error;
        }
        raw = isPlainObject(body.backup) ? body.backup : null;
      }
      const problem = restoreBackupProblem(raw);
      if (problem) throw fail(400, problem);
      const preview = await buildRestorePreview(raw, mediaEntries, admin);
      sendJSON(req, res, 200, preview);
      return;
    } finally {
      if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  /* A reviewer loads a store backup back into the store. Accepts a .tar archive (database + media) or an older JSON backup. The current database is kept in data/backups/ first. */
  if (pathname === "/api/admin/restore" && method === "POST") {
    const admin = requireAdmin(req);
    if (!allow(`admin-restore:${admin.id}`, 12, 60 * 60 * 1000)) throw fail(429, "Slow down. Too many restore actions in the last hour.");
    const contentType = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    const isArchive = contentType === "application/x-tar" || contentType === "application/tar" || contentType === "application/octet-stream";
    const headerPassword = String(req.headers["x-confirm-password"] || "");
    /* Ask for the password again before the live store is replaced. Archive uploads send it in a header. */
    if (isArchive) checkReviewerPassword(admin, headerPassword, "restore the store", "restore-confirm");
    let workDir = "";
    let mediaEntries = [];
    let raw = null;
    try {
      if (isArchive) {
        fs.mkdirSync(BACKUP_DIR, { recursive: true });
        workDir = fs.mkdtempSync(path.join(BACKUP_DIR, ".restore-"));
        const archivePath = path.join(workDir, "upload.tar");
        await saveArchiveUpload(req, archivePath, BACKUP_ARCHIVE_LIMIT);
        const extracted = await extractBackupArchive(archivePath, workDir);
        raw = extracted.raw;
        mediaEntries = extracted.media;
        fs.rmSync(archivePath, { force: true });
      } else {
        let body;
        try {
          body = await readJSONBody(req, RESTORE_BODY_LIMIT);
        } catch (error) {
          if (error.status === 413) throw fail(413, "The backup file is too large. The limit is 12 MB.");
          throw error;
        }
        checkReviewerPassword(
          admin,
          body.confirmPassword != null ? body.confirmPassword : headerPassword,
          "restore the store",
          "restore-confirm"
        );
        raw = isPlainObject(body.backup) ? body.backup : null;
      }
      const problem = restoreBackupProblem(raw);
      if (problem) throw fail(400, problem);

      const previous = JSON.parse(JSON.stringify(db));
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
      const appliedMedia = applyRestoredMedia(mediaEntries);
      Object.keys(db).forEach((key) => { delete db[key]; });
      Object.assign(db, restored);
      /* Keep db.media matched to the disk: restored files stay, extra files stay with no owner. */
      reconcileMediaRecords({ save: false });
      logAdmin(admin, "backup-restore", `Restored the store ${appliedMedia ? "from a backup archive" : "database from a backup file"}: ${db.users.length} accounts, ${db.published.length} live listings, ${db.submissions.length} submissions, ${db.issueReports.length} bug reports, ${db.saved.length} saved entries${appliedMedia ? `, and restored ${appliedMedia} media file${appliedMedia === 1 ? "" : "s"}` : ""}. The previous database was kept in data/backups/.`);
      saveDB();
      sendJSON(req, res, 200, { ...adminPanelView(), restored: { users: db.users.length, live: db.published.length, submissions: db.submissions.length, reports: db.issueReports.length, media: appliedMedia } });
      return;
    } finally {
      if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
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
      submission.scan = scanListing({ name, pitch, notes: submission.notes, link, privacy: submission.privacy, email: submission.email });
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
    if (target.role === "admin" && role === "user" && db.users.filter((user) => user.role === "admin").length <= 1) {
      throw fail(409, "Keep at least one reviewer.");
    }
    checkReviewerPassword(admin, body.confirmPassword, "change reviewer access", "role-confirm");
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
    saveDB();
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
    if (suspended && target.role === "admin" && db.users.filter((user) => user.role === "admin").length <= 1) {
      throw fail(409, "Keep at least one reviewer.");
    }
    if (suspended) {
      target.suspended = true;
      target.suspendedAt = nowISO();
      target.suspendedBy = admin.email;
      db.sessions = db.sessions.filter((session) => session.userId !== target.id);
      db.reviewerLogins = (Array.isArray(db.reviewerLogins) ? db.reviewerLogins : []).filter((row) => row && row.userId !== target.id);
      logAdmin(admin, "user-suspend", `Suspended ${target.name} (${target.email}) and signed them out on every device`);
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
      try {
        await sendMail({
          host: MAIL_HOST,
          port: MAIL_PORT,
          secure: MAIL_SECURE,
          user: MAIL_USER,
          pass: MAIL_PASS,
          from: MAIL_FROM,
          to: target.email,
          subject: "Reset your TeleForge password",
          text: mail.text,
          html: mail.html
        });
        emailed = true;
      } catch (error) {
        console.warn("Password reset email failed:", error.message);
      }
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
      try {
        await sendMail({
          host: MAIL_HOST,
          port: MAIL_PORT,
          secure: MAIL_SECURE,
          user: MAIL_USER,
          pass: MAIL_PASS,
          from: MAIL_FROM,
          to: email,
          subject: mail.subject,
          text: mail.text,
          html: mail.html
        });
        emailed = true;
      } catch (error) {
        console.warn("Reviewer invite email failed:", error.message);
      }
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
    if (!submission && !showcaseRequest) throw fail(404, "We could not find that submission.");
    if (nextStatus !== "approved" && note.length < 3) {
      throw fail(400, "Add a short note so the builder knows what to change.");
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

    applyReviewDecision(submission, { status: nextStatus, note, reviewer: admin.email, auto: false });
    logAdmin(admin, nextStatus === "approved" ? "approve" : nextStatus === "changes_requested" ? "changes" : "reject", `${nextStatus === "approved" ? "Approved and published" : nextStatus === "changes_requested" ? "Asked for changes on" : "Rejected or took down"} ${submission.name}`, { ref });
    saveDB();
    if (nextStatus === "approved" || nextStatus === "rejected") {
      await emailReviewDecision(req, submission, { approved: nextStatus === "approved", note });
    }
    sendJSON(req, res, 200, adminView());
    return;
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

/* ---------- Server ---------- */
const server = http.createServer(async (req, res) => {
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

  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    try {
      await handleApi(req, res, url);
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const status = Number(error.status) || 500;
      if (status >= 500) console.error("API error:", error);
      sendJSON(req, res, status, {
        error: status >= 500 && !error.safe ? "Something went wrong on the server. Try again." : error.message,
        ...(error.code ? { code: error.code } : {}),
        ...(error.fields ? { fields: error.fields } : {})
      });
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
  if (ADMIN_EMAILS.length) console.log(`Admin emails: ${ADMIN_EMAILS.join(", ")}`);
  else if (admins.length) console.log(`Admins: ${admins.join(", ")}`);
  else console.log("No admin account yet. Set ADMIN_EMAILS to a reviewer email, then sign up with that email.");
  console.log(mailConfigured() ? `Password reset email: on (${MAIL_HOST}:${MAIL_PORT}, from ${MAIL_FROM})` : "Password reset email: off (set MAIL_HOST to turn it on).");
});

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
  server.close(() => process.exit(0));
  if (typeof server.closeIdleConnections === "function") server.closeIdleConnections();
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

/* A stray rejected promise is logged and the server keeps serving. */
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
});
