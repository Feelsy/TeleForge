"use strict";
/*
 * Tests for reviewer sign-in security.
 *
 * Covers the second sign-in step (one-time email code), shorter reviewer
 * sessions, and the password check before restore, role change, and account
 * deletion. Uses HTTP only and a real server on a free local port.
 * Run with: node --test tests/reviewer-security.test.js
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
const ADMIN = { id: "usr_sec_admin", name: "Security Reviewer", email: "reviewer@security.test", password: "reviewer-pass-123" };
const SECOND = { id: "usr_sec_second", name: "Second Reviewer", email: "second@security.test", password: "second-pass-123" };
const MEMBER = { id: "usr_sec_member", name: "Store Member", email: "member@security.test", password: "member-pass-123" };
const TARGET = { id: "usr_sec_target", name: "Target Member", email: "target@security.test", password: "target-pass-123" };
const UNVERIFIED = { id: "usr_sec_unverified", name: "New Reviewer", email: "unverified@security.test", password: "unverified-pass-123" };
const INVITEE = { email: "invitee@security.test", password: "invitee-pass-123" };
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function sha256(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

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

async function codesFromLog(server, email) {
  const escaped = email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`Reviewer sign-in code for ${escaped}: (\\d{6})`, "gi");
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const matches = [...server.output().matchAll(pattern)].map((match) => match[1]);
    if (matches.length) return matches;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`The server log did not hold a reviewer sign-in code for ${email}:\n${server.output()}`);
}

async function waitForCodeCount(server, email, count) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const codes = await codesFromLog(server, email).catch(() => []);
    if (codes.length >= count) return codes;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`The server log did not hold ${count} codes for ${email}:\n${server.output()}`);
}

function apiClient(base, cookie, csrf = "") {
  return async function request(method, pathname, body, headers = {}) {
    const finalHeaders = { ...headers };
    if (cookie) finalHeaders.Cookie = cookie;
    if (method !== "GET" && method !== "HEAD") {
      finalHeaders["X-Requested-With"] = "telestore";
      if (csrf) finalHeaders["X-CSRF-Token"] = csrf;
    }
    let payload = body;
    if (body !== undefined && typeof body !== "string") {
      finalHeaders["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${base}${pathname}`, { method, headers: finalHeaders, body: payload });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (error) { data = null; }
    return { status: res.status, headers: res.headers, data, text };
  };
}

function cookieFrom(res) {
  const token = /ts_session=([^;]+)/.exec(res.headers.get("set-cookie") || "")?.[1];
  return token ? `ts_session=${token}` : "";
}

test("reviewer security: second sign-in step, short sessions, and password re-checks", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "teleforge-reviewer-security-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const verifyToken = crypto.randomBytes(32).toString("base64url");
  const inviteToken = crypto.randomBytes(32).toString("base64url");
  const oldReviewerToken = "old-reviewer-session-token";
  const oldMemberToken = "old-member-session-token";

  const seedUsers = [
    account(ADMIN, "admin", now),
    account(SECOND, "admin", now),
    account(MEMBER, "user", now),
    account(TARGET, "user", now),
    account(UNVERIFIED, "admin", now, { emailVerifiedAt: null })
  ];
  const seed = {
    users: seedUsers,
    sessions: [
      {
        id: "ses_old_reviewer",
        tokenHash: sha256(oldReviewerToken),
        userId: ADMIN.id,
        createdAt: new Date(nowMs - 13 * HOUR).toISOString(),
        lastSeenAt: new Date(nowMs - 13 * HOUR).toISOString(),
        expiresAt: nowMs + 29 * DAY,
        device: "Old Reviewer Device"
      },
      {
        id: "ses_old_member",
        tokenHash: sha256(oldMemberToken),
        userId: MEMBER.id,
        createdAt: new Date(nowMs - 2 * DAY).toISOString(),
        lastSeenAt: new Date(nowMs - 2 * DAY).toISOString(),
        expiresAt: nowMs + 28 * DAY,
        device: "Old Member Device"
      }
    ],
    saved: [],
    submissions: [],
    published: [],
    media: [],
    adminLog: [],
    emailVerifications: [
      {
        tokenHash: sha256(verifyToken),
        userId: UNVERIFIED.id,
        email: UNVERIFIED.email,
        createdAt: now,
        expiresAt: nowMs + DAY
      }
    ],
    reviewerInvites: [
      {
        id: "inv_security",
        email: INVITEE.email,
        name: "Invitee Reviewer",
        tokenHash: sha256(inviteToken),
        invitedBy: ADMIN.email,
        createdAt: now,
        expiresAt: nowMs + 7 * DAY
      }
    ]
  };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "db.json"), JSON.stringify(seed));
  const dbFile = path.join(dataDir, "db.json");
  const readDB = () => JSON.parse(fs.readFileSync(dbFile, "utf8"));

  const server = startServer(dataDir, port);
  try {
    await waitForServer(base, server);
    const anonymous = apiClient(base);

    /* Old sessions: a member session made two days ago still works, but an old reviewer session is already over. */
    const oldMember = await apiClient(base, `ts_session=${oldMemberToken}`)("GET", "/api/auth/me");
    assert.equal(oldMember.status, 200, `An old member session should still work: ${oldMember.text}`);
    const oldReviewer = await apiClient(base, `ts_session=${oldReviewerToken}`)("GET", "/api/auth/me");
    assert.equal(oldReviewer.status, 401, "A reviewer session older than 12 hours must not work.");
    assert.equal(readDB().sessions.some((row) => row.id === "ses_old_reviewer"), false, "The expired reviewer session was not removed.");

    /* A member signs in with one step and gets a 30-day session. */
    const memberLogin = await anonymous("POST", "/api/auth/login", { email: MEMBER.email, password: MEMBER.password, timezone: "UTC" });
    assert.equal(memberLogin.status, 200, memberLogin.text);
    assert.equal(memberLogin.data.secondStep, undefined, "A member must not need a second sign-in step.");
    assert.equal(memberLogin.data.user.id, MEMBER.id);
    const memberCookie = cookieFrom(memberLogin);
    assert.ok(memberCookie, "Member sign-in did not return a session cookie.");
    assert.match(memberLogin.headers.get("set-cookie") || "", new RegExp(`Max-Age=${30 * 24 * 60 * 60}`));
    const memberRow = readDB().sessions.find((row) => row.tokenHash === sha256(memberCookie.split("=")[1]));
    assert.ok(memberRow);
    const memberLife = Number(memberRow.expiresAt) - Date.parse(memberRow.createdAt);
    assert.ok(Math.abs(memberLife - 30 * DAY) < 5000, `Member session should last 30 days, got ${memberLife} ms.`);

    /* A reviewer's password alone gives a challenge, not a session. */
    const start = await anonymous("POST", "/api/auth/login", { email: ADMIN.email, password: ADMIN.password, timezone: "UTC" });
    assert.equal(start.status, 200, start.text);
    assert.equal(start.data.secondStep, "email");
    assert.ok(start.data.challenge && start.data.challenge.length >= 32, "The second step needs a challenge.");
    assert.equal(start.data.maskedEmail, "r***@security.test");
    assert.equal(start.data.delivery, "log");
    assert.equal(cookieFrom(start), "", "The first sign-in step must not make a session.");
    const firstCode = (await codesFromLog(server, ADMIN.email)).at(-1);
    const pendingRow = readDB().reviewerLogins.find((row) => row.challengeHash === sha256(start.data.challenge));
    assert.ok(pendingRow, "The pending reviewer sign-in was not stored.");
    assert.notEqual(pendingRow.codeHash, firstCode, "The one-time code must be stored hashed.");
    assert.ok(pendingRow.codeHash.length === 64 && pendingRow.codeSalt.length === 32);
    assert.equal(JSON.stringify(readDB()).includes(firstCode), false, "The one-time code must not be stored as plain text.");

    /* A wrong code fails and counts an attempt. */
    const wrongCode = firstCode === "000000" ? "111111" : "000000";
    const wrong = await anonymous("POST", "/api/auth/login/code", { challenge: start.data.challenge, code: wrongCode, timezone: "UTC" });
    assert.equal(wrong.status, 400, wrong.text);
    assert.match(wrong.text, /not correct/i);
    assert.equal(cookieFrom(wrong), "");
    assert.equal(readDB().reviewerLogins.find((row) => row.id === pendingRow.id).attempts, 1);

    /* The right code makes a 12-hour reviewer session and cannot be used twice. */
    const finish = await anonymous("POST", "/api/auth/login/code", { challenge: start.data.challenge, code: firstCode, timezone: "UTC" });
    assert.equal(finish.status, 200, finish.text);
    assert.equal(finish.data.user.id, ADMIN.id);
    const adminCookie = cookieFrom(finish);
    assert.ok(adminCookie, "The code step did not return a session cookie.");
    assert.match(finish.headers.get("set-cookie") || "", new RegExp(`Max-Age=${12 * 60 * 60}`));
    const adminRow = readDB().sessions.find((row) => row.tokenHash === sha256(adminCookie.split("=")[1]));
    assert.ok(adminRow);
    const adminLife = Number(adminRow.expiresAt) - Date.parse(adminRow.createdAt);
    assert.ok(Math.abs(adminLife - 12 * HOUR) < 5000, `Reviewer session should last 12 hours, got ${adminLife} ms.`);
    assert.equal(readDB().reviewerLogins.some((row) => row.id === pendingRow.id), false, "The used sign-in code was not removed.");
    const reused = await anonymous("POST", "/api/auth/login/code", { challenge: start.data.challenge, code: firstCode, timezone: "UTC" });
    assert.equal(reused.status, 400, "A used code must not work again.");
    assert.equal(reused.data.code, "login_expired");
    const adminMe = await apiClient(base, adminCookie)("GET", "/api/auth/me");
    assert.equal(adminMe.status, 200, adminMe.text);

    /* A reviewer can ask for a new code; the old code then stops working. */
    const secondStart = await anonymous("POST", "/api/auth/login", { email: SECOND.email, password: SECOND.password, timezone: "UTC" });
    assert.equal(secondStart.status, 200, secondStart.text);
    assert.equal(secondStart.data.secondStep, "email");
    const secondCodes = await codesFromLog(server, SECOND.email);
    const codeBeforeResend = secondCodes.at(-1);
    let resend = await anonymous("POST", "/api/auth/login/code/resend", { challenge: secondStart.data.challenge, timezone: "UTC" });
    assert.equal(resend.status, 200, resend.text);
    assert.equal(resend.data.secondStep, "email");
    assert.equal(resend.data.challenge, secondStart.data.challenge);
    let resentCodes = await waitForCodeCount(server, SECOND.email, secondCodes.length + 1);
    let codeAfterResend = resentCodes.at(-1);
    if (codeAfterResend === codeBeforeResend) {
      resend = await anonymous("POST", "/api/auth/login/code/resend", { challenge: secondStart.data.challenge, timezone: "UTC" });
      assert.equal(resend.status, 200, resend.text);
      resentCodes = await waitForCodeCount(server, SECOND.email, secondCodes.length + 2);
      codeAfterResend = resentCodes.at(-1);
    }
    if (codeAfterResend !== codeBeforeResend) {
      const oldCode = await anonymous("POST", "/api/auth/login/code", { challenge: secondStart.data.challenge, code: codeBeforeResend, timezone: "UTC" });
      assert.equal(oldCode.status, 400, "A code replaced by resend must not work.");
    }
    const secondFinish = await anonymous("POST", "/api/auth/login/code", { challenge: secondStart.data.challenge, code: codeAfterResend, timezone: "UTC" });
    assert.equal(secondFinish.status, 200, secondFinish.text);
    const secondCookie = cookieFrom(secondFinish);
    assert.ok(secondCookie, "The second reviewer did not get a cookie.");
    const secondApi = apiClient(base, secondCookie, secondFinish.data.csrfToken || "");

    /* An email verification link for a reviewer also asks for the code before it signs them in. */
    const verifyRes = await anonymous("POST", "/api/auth/verify", { token: verifyToken, timezone: "UTC" });
    assert.equal(verifyRes.status, 200, verifyRes.text);
    assert.equal(verifyRes.data.secondStep, "email");
    assert.equal(cookieFrom(verifyRes), "", "Verifying a reviewer email must not skip the second step.");
    const verifyCode = (await codesFromLog(server, UNVERIFIED.email)).at(-1);
    const verifyFinish = await anonymous("POST", "/api/auth/login/code", { challenge: verifyRes.data.challenge, code: verifyCode, timezone: "UTC" });
    assert.equal(verifyFinish.status, 200, verifyFinish.text);
    assert.equal(verifyFinish.data.user.id, UNVERIFIED.id);
    assert.ok(readDB().users.find((user) => user.id === UNVERIFIED.id).emailVerifiedAt, "The reviewer email was not marked verified.");

    /* Accepting a reviewer invite asks for the code too. */
    const inviteRes = await anonymous("POST", "/api/auth/invite/accept", { token: inviteToken, name: "Invitee Reviewer", password: INVITEE.password, timezone: "UTC" });
    assert.equal(inviteRes.status, 200, inviteRes.text);
    assert.equal(inviteRes.data.secondStep, "email");
    assert.equal(cookieFrom(inviteRes), "", "Accepting a reviewer invite must not skip the second step.");
    const inviteCode = (await codesFromLog(server, INVITEE.email)).at(-1);
    const inviteFinish = await anonymous("POST", "/api/auth/login/code", { challenge: inviteRes.data.challenge, code: inviteCode, timezone: "UTC" });
    assert.equal(inviteFinish.status, 200, inviteFinish.text);
    assert.equal(inviteFinish.data.user.role, "admin");

    /* A password reset for a reviewer also needs the code. */
    const resetLink = await secondApi("POST", `/api/admin/users/${ADMIN.id}/reset-password`, {});
    assert.equal(resetLink.status, 200, resetLink.text);
    assert.ok(resetLink.data.resetLink, "The reset link was not returned when mail is off.");
    const resetToken = new URL(resetLink.data.resetLink).searchParams.get("reset");
    assert.ok(resetToken, "The reset link has no token.");
    const resetRes = await anonymous("POST", "/api/auth/reset", { token: resetToken, password: "reviewer-pass-456", timezone: "UTC" });
    assert.equal(resetRes.status, 200, resetRes.text);
    assert.equal(resetRes.data.secondStep, "email");
    assert.equal(cookieFrom(resetRes), "", "A reviewer password reset must not skip the second step.");
    const resetCode = (await codesFromLog(server, ADMIN.email)).at(-1);
    const resetFinish = await anonymous("POST", "/api/auth/login/code", { challenge: resetRes.data.challenge, code: resetCode, timezone: "UTC" });
    assert.equal(resetFinish.status, 200, resetFinish.text);
    assert.equal(resetFinish.data.user.id, ADMIN.id);
    const latestAdminApi = apiClient(base, cookieFrom(resetFinish), resetFinish.data.csrfToken || "");

    /* Restore preview needs no password, but the restore itself does. */
    const backup = {
      users: JSON.parse(JSON.stringify(seedUsers)),
      sessions: [],
      saved: [],
      submissions: [],
      published: [],
      media: [],
      adminLog: []
    };
    const preview = await secondApi("POST", "/api/admin/restore/preview", { backup });
    assert.equal(preview.status, 200, `Preview failed: ${preview.text}`);
    const beforeRestore = fs.readFileSync(dbFile, "utf8");
    const noRestorePassword = await secondApi("POST", "/api/admin/restore", { backup });
    assert.equal(noRestorePassword.status, 400, noRestorePassword.text);
    assert.match(noRestorePassword.data.error, /Enter your password again to restore the store/);
    assert.equal(fs.readFileSync(dbFile, "utf8"), beforeRestore, "A restore without the password changed the database.");
    const wrongRestorePassword = await secondApi("POST", "/api/admin/restore", { backup, confirmPassword: "not-the-password" });
    assert.equal(wrongRestorePassword.status, 400, wrongRestorePassword.text);
    assert.match(wrongRestorePassword.data.error, /password is not correct/i);
    assert.equal(readDB().adminLog.some((row) => row.action === "backup-restore"), false);
    const restore = await secondApi("POST", "/api/admin/restore", { backup, confirmPassword: SECOND.password });
    assert.equal(restore.status, 202, restore.text);
    assert.ok(restore.data.pendingApproval && restore.data.pendingApproval.action === "restore", "A restore with two reviewers must wait for approval.");
    const restoreApprove = await latestAdminApi("POST", `/api/admin/approvals/${restore.data.pendingApproval.id}/approve`, { confirmPassword: "reviewer-pass-456" });
    assert.equal(restoreApprove.status, 200, restoreApprove.text);
    assert.ok(restoreApprove.data.restored, "The approved restore did not report a result.");
    assert.ok(readDB().adminLog.some((row) => row.action === "backup-restore"));

    /* A restore replaces sessions, so the second reviewer signs in again. */
    const secondAgain = await anonymous("POST", "/api/auth/login", { email: SECOND.email, password: SECOND.password, timezone: "UTC" });
    assert.equal(secondAgain.status, 200, secondAgain.text);
    const secondAgainCode = (await codesFromLog(server, SECOND.email)).at(-1);
    const secondAgainFinish = await anonymous("POST", "/api/auth/login/code", { challenge: secondAgain.data.challenge, code: secondAgainCode, timezone: "UTC" });
    assert.equal(secondAgainFinish.status, 200, secondAgainFinish.text);
    const secondApiAgain = apiClient(base, cookieFrom(secondAgainFinish), secondAgainFinish.data.csrfToken || "");

    /* An archive restore sends the password in the X-Confirm-Password header. The JSON route accepts it too. */
    const headerRestore = await secondApiAgain("POST", "/api/admin/restore", { backup }, { "X-Confirm-Password": SECOND.password });
    assert.equal(headerRestore.status, 202, headerRestore.text);
    const headerApprove = await latestAdminApi("POST", `/api/admin/approvals/${headerRestore.data.pendingApproval.id}/approve`, { confirmPassword: ADMIN.password });
    assert.equal(headerApprove.status, 200, headerApprove.text);

    /* Sign in the second reviewer again after the second restore. */
    const secondThird = await anonymous("POST", "/api/auth/login", { email: SECOND.email, password: SECOND.password, timezone: "UTC" });
    assert.equal(secondThird.status, 200, secondThird.text);
    const secondThirdCode = (await codesFromLog(server, SECOND.email)).at(-1);
    const secondThirdFinish = await anonymous("POST", "/api/auth/login/code", { challenge: secondThird.data.challenge, code: secondThirdCode, timezone: "UTC" });
    assert.equal(secondThirdFinish.status, 200, secondThirdFinish.text);
    const secondApiForRole = apiClient(base, cookieFrom(secondThirdFinish), secondThirdFinish.data.csrfToken || "");

    /* Changing a role needs the reviewer password again. The target is signed out at once. */
    const targetLogin = await anonymous("POST", "/api/auth/login", { email: TARGET.email, password: TARGET.password, timezone: "UTC" });
    assert.equal(targetLogin.status, 200, targetLogin.text);
    const targetCookie = cookieFrom(targetLogin);
    assert.ok(targetCookie);
    const roleNoPassword = await secondApiForRole("POST", `/api/admin/users/${TARGET.id}/role`, { role: "admin" });
    assert.equal(roleNoPassword.status, 400, roleNoPassword.text);
    assert.match(roleNoPassword.data.error, /Enter your password again to change reviewer access/);
    assert.equal(readDB().users.find((user) => user.id === TARGET.id).role, "user");
    const roleWrong = await secondApiForRole("POST", `/api/admin/users/${TARGET.id}/role`, { role: "admin", confirmPassword: "wrong-password" });
    assert.equal(roleWrong.status, 400, roleWrong.text);
    const roleOK = await secondApiForRole("POST", `/api/admin/users/${TARGET.id}/role`, { role: "admin", confirmPassword: SECOND.password });
    assert.equal(roleOK.status, 202, roleOK.text);
    assert.ok(roleOK.data.pendingApproval, "A role change with two reviewers must wait for approval.");
    const roleApprove = await latestAdminApi("POST", `/api/admin/approvals/${roleOK.data.pendingApproval.id}/approve`, {});
    assert.equal(roleApprove.status, 200, roleApprove.text);
    assert.equal(readDB().users.find((user) => user.id === TARGET.id).role, "admin");
    const targetAfter = await apiClient(base, targetCookie)("GET", "/api/auth/me");
    assert.equal(targetAfter.status, 401, "The promoted account should be signed out at once.");
    assert.equal(readDB().sessions.some((row) => row.userId === TARGET.id), false, "The role change did not end the target's sessions.");

    /* Account deletion already asks for the password again. */
    const memberAgain = await anonymous("POST", "/api/auth/login", { email: MEMBER.email, password: MEMBER.password, timezone: "UTC" });
    assert.equal(memberAgain.status, 200, memberAgain.text);
    const memberAgainCookie = cookieFrom(memberAgain);
    assert.ok(memberAgainCookie);
    const memberApi = apiClient(base, memberAgainCookie, memberAgain.data.csrfToken || "");
    const deleteNoPassword = await memberApi("POST", "/api/auth/delete", { confirm: true });
    assert.equal(deleteNoPassword.status, 400, deleteNoPassword.text);
    assert.equal(readDB().users.some((user) => user.id === MEMBER.id), true);
    const deleteWrong = await memberApi("POST", "/api/auth/delete", { confirm: true, currentPassword: "wrong-password" });
    assert.equal(deleteWrong.status, 400, deleteWrong.text);
    assert.equal(readDB().users.some((user) => user.id === MEMBER.id), true);
    const deleted = await memberApi("POST", "/api/auth/delete", { confirm: true, currentPassword: MEMBER.password });
    assert.equal(deleted.status, 200, deleted.text);
    assert.equal(readDB().users.some((user) => user.id === MEMBER.id), false);
    const memberAfterDelete = await memberApi("GET", "/api/auth/me");
    assert.equal(memberAfterDelete.status, 401);
  } finally {
    await stopServer(server);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
