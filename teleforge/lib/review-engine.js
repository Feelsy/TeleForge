/* =========================================================
   TeleForge auto-review engine
   ---------------------------------------------------------
   Deterministic checks and scores for new submissions.

   The engine uses fixed rules only: no external model, no API key, and no
   network call. The same listing always gets the same result, one review
   takes a few milliseconds, and listing data never leaves the server.

   Three groups, each scored 0 to 100:
     security    (50% of the total)  scan result, links, short links, privacy
                                     page, support email
     performance (25% of the total)  pitch length, showcase count and weight,
                                     tracking parameters on links
     efficiency  (25% of the total)  clear name and pitch, "works in" set,
                                     duplicate link or name
   ========================================================= */

const net = require("net");

const ENGINE_VERSION = 1;
const ENGINE_DEFAULTS = {
  enabled: true,
  autoApprove: true,
  autoReject: true,
  minScore: 80,
  minSecurity: 80,
  aiEnabled: true,
  aiMinConfidence: 80,
  aiApproveFloor: 80,
  aiRejectFloor: 85,
  blockingChecks: ["scan", "link", "privacy-link", "duplicate"]
};

/* Checks a reviewer can make blocking: when one of these fails, the engine
   rejects the listing instead of only lowering its score. Warnings never
   reject. The default set (ENGINE_DEFAULTS.blockingChecks) is the set that
   blocked before reviewers could choose. */
const BLOCKABLE_CHECKS = [
  { id: "scan", label: "Security scan", group: "security" },
  { id: "link", label: "Extension link", group: "security" },
  { id: "privacy-link", label: "Privacy link", group: "security" },
  { id: "short-links", label: "No short links", group: "security" },
  { id: "media-size", label: "Showcase weight", group: "performance" },
  { id: "duplicate", label: "Not a duplicate", group: "efficiency" }
];
const BLOCKABLE_CHECK_IDS = BLOCKABLE_CHECKS.map((item) => item.id);
const WEIGHTS = { security: 0.5, performance: 0.25, efficiency: 0.25 };
const GROUP_MIN = 60; // performance and efficiency must reach this to auto-approve
const LOW_SCORE_REJECT = 45; // totals below this go back without a human
const MEDIA_WARN_BYTES = 20 * 1024 * 1024;
const MEDIA_FAIL_BYTES = 40 * 1024 * 1024;

const SHORTENER_HOSTS = new Set([
  "bit.ly", "tinyurl.com", "t.co", "goo.gl", "is.gd", "cutt.ly", "shorturl.at", "rb.gy", "ow.ly",
  "buff.ly", "rebrand.ly", "tiny.cc", "lnkd.in", "s.id", "v.gd", "clck.ru", "shorte.st", "adf.ly",
  "bit.do", "t.ly", "bl.ink", "snip.ly", "urlz.fr", "shrtco.de"
]);
const DISPOSABLE_MAIL_HOSTS = new Set([
  "mailinator.com", "guerrillamail.com", "10minutemail.com", "tempmail.com", "temp-mail.org", "yopmail.com",
  "sharklasers.com", "trashmail.com", "getnada.com", "dispostable.com", "maildrop.cc", "throwawaymail.com",
  "fakeinbox.com", "mohmal.com", "emailondeck.com", "tempr.email", "burnermail.io", "spam4.me"
]);
const TRACKING_PARAM_RE = /^(utm_[a-z]+|fbclid|gclid|yclid|mc_cid|mc_eid|igshid)$/i;

function clampThreshold(value, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(50, Math.min(100, Math.round(number)));
}

/* Keeps only known check ids, in the order given, with no repeats. An empty
   list is allowed (no check blocks a listing by itself). */
function cleanBlockingChecks(value, fallback) {
  if (!Array.isArray(value)) return fallback.slice();
  const picked = value.map((id) => String(id)).filter((id) => BLOCKABLE_CHECK_IDS.includes(id));
  return Array.from(new Set(picked));
}

/* Accepts partial settings and fills the rest from base. */
function normalizeEngineSettings(input, base = ENGINE_DEFAULTS) {
  const from = base && typeof base === "object" ? base : {};
  const next = {
    enabled: typeof from.enabled === "boolean" ? from.enabled : ENGINE_DEFAULTS.enabled,
    autoApprove: typeof from.autoApprove === "boolean" ? from.autoApprove : ENGINE_DEFAULTS.autoApprove,
    autoReject: typeof from.autoReject === "boolean" ? from.autoReject : ENGINE_DEFAULTS.autoReject,
    minScore: clampThreshold(from.minScore, ENGINE_DEFAULTS.minScore),
    minSecurity: clampThreshold(from.minSecurity, ENGINE_DEFAULTS.minSecurity),
    aiEnabled: typeof from.aiEnabled === "boolean" ? from.aiEnabled : ENGINE_DEFAULTS.aiEnabled,
    aiMinConfidence: clampThreshold(from.aiMinConfidence, ENGINE_DEFAULTS.aiMinConfidence),
    aiApproveFloor: clampThreshold(from.aiApproveFloor, ENGINE_DEFAULTS.aiApproveFloor),
    aiRejectFloor: clampThreshold(from.aiRejectFloor, ENGINE_DEFAULTS.aiRejectFloor),
    blockingChecks: cleanBlockingChecks(from.blockingChecks, ENGINE_DEFAULTS.blockingChecks)
  };
  const patch = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  ["enabled", "autoApprove", "autoReject", "aiEnabled"].forEach((key) => {
    if (typeof patch[key] === "boolean") next[key] = patch[key];
  });
  if (patch.minScore !== undefined) next.minScore = clampThreshold(patch.minScore, next.minScore);
  if (patch.minSecurity !== undefined) next.minSecurity = clampThreshold(patch.minSecurity, next.minSecurity);
  if (patch.aiMinConfidence !== undefined) next.aiMinConfidence = clampThreshold(patch.aiMinConfidence, next.aiMinConfidence);
  if (patch.aiApproveFloor !== undefined) next.aiApproveFloor = clampThreshold(patch.aiApproveFloor, next.aiApproveFloor);
  if (patch.aiRejectFloor !== undefined) next.aiRejectFloor = clampThreshold(patch.aiRejectFloor, next.aiRejectFloor);
  if (patch.blockingChecks !== undefined) next.blockingChecks = cleanBlockingChecks(patch.blockingChecks, next.blockingChecks);
  return next;
}

function parseUrl(value) {
  try {
    return new URL(String(value || "").trim());
  } catch (error) {
    return null;
  }
}

function hostOf(value) {
  const url = parseUrl(value);
  return url ? url.hostname.toLowerCase().replace(/^www\./, "") : "";
}

function isPublicHost(host) {
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localhost")) return false;
  if (net.isIP(host) || host.includes(":")) return false;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) && /[a-z]{2,}$/.test(host);
}

function hasTracking(value) {
  const url = parseUrl(value);
  if (!url) return false;
  for (const key of url.searchParams.keys()) {
    if (TRACKING_PARAM_RE.test(key)) return true;
  }
  return false;
}

function isShouty(text) {
  return /\b[A-Z]{4,}\b/.test(String(text || ""));
}

function findTitles(findings) {
  const names = findings.map((item) => (item && item.title ? String(item.title) : "")).filter(Boolean);
  const unique = Array.from(new Set(names));
  if (!unique.length) return "see the scan result";
  return unique.slice(0, 3).join(", ") + (unique.length > 3 ? `, and ${unique.length - 3} more` : "");
}

/* Evaluate one submission.
   submission: { name, category, pitch, link, privacy, email, worksIn, notes, media, scan }
   context:    { others: [{ name, link, live }], settings }
   Returns the report that is stored on the submission as `engine`. */
function evaluateSubmission(submission, context = {}) {
  const sub = submission && typeof submission === "object" ? submission : {};
  const others = Array.isArray(context.others) ? context.others.filter((item) => item && typeof item === "object") : [];
  const settings = normalizeEngineSettings(context.settings, ENGINE_DEFAULTS);
  const scan = sub.scan && typeof sub.scan === "object" ? sub.scan : { status: "passed", findings: [] };
  const checks = [];
  const add = (group, id, label, status, penalty, detail, flags = {}) => {
    checks.push({
      id, group, label, status, detail,
      penalty: status === "pass" ? 0 : Math.max(0, Number(penalty) || 0),
      blocking: Boolean(flags.blocking),
      autoReject: Boolean(flags.autoReject)
    });
  };

  /* ---------- Security ---------- */
  const findings = Array.isArray(scan.findings) ? scan.findings : [];
  const critical = findings.filter((item) => item && item.severity === "critical");
  if (scan.status === "blocked") {
    add("security", "scan", "Security scan", "fail", 100, `The security scan blocked this listing: ${findTitles(critical.length ? critical : findings)}`, { blocking: true, autoReject: true });
  } else if (findings.length) {
    add("security", "scan", "Security scan", "warn", Math.min(40, 15 * findings.length), `The security scan flagged: ${findTitles(findings)}`, {});
  } else {
    add("security", "scan", "Security scan", "pass", 0, "No risky wording, hidden characters, or unsafe links were found.");
  }

  const linkHost = hostOf(sub.link);
  const privacyHost = hostOf(sub.privacy);
  const linkOk = Boolean(parseUrl(sub.link) && parseUrl(sub.link).protocol === "https:" && isPublicHost(linkHost));
  const privacyOk = Boolean(parseUrl(sub.privacy) && parseUrl(sub.privacy).protocol === "https:" && isPublicHost(privacyHost));
  if (linkOk) add("security", "link", "Extension link", "pass", 0, `Uses HTTPS on ${linkHost}.`);
  else add("security", "link", "Extension link", "fail", 60, "The extension link must be a public https:// address, not a private or local host.", { blocking: true, autoReject: true });
  if (privacyOk) add("security", "privacy-link", "Privacy link", "pass", 0, `Uses HTTPS on ${privacyHost}.`);
  else add("security", "privacy-link", "Privacy link", "fail", 60, "The privacy policy must be a public https:// address, not a private or local host.", { blocking: true, autoReject: true });

  const shortHosts = Array.from(new Set([linkHost, privacyHost].filter((host) => SHORTENER_HOSTS.has(host))));
  if (shortHosts.length) add("security", "short-links", "No short links", "fail", 35, `${shortHosts.join(", ")} hides the real destination. Use the full link.`);
  else add("security", "short-links", "No short links", "pass", 0, "Links point directly to the real pages.");

  if (sub.privacy && sub.privacy === sub.link) add("security", "privacy-page", "Privacy policy page", "warn", 10, "The privacy policy uses the same link as the extension. Link a page that explains how data is handled.");
  else add("security", "privacy-page", "Privacy policy page", "pass", 0, "The privacy policy has its own link.");

  const mailHost = String(sub.email || "").split("@").pop().toLowerCase();
  if (DISPOSABLE_MAIL_HOSTS.has(mailHost)) add("security", "contact", "Support email", "warn", 15, `${mailHost} is a throwaway mail service. Use an address you check often.`);
  else add("security", "contact", "Support email", "pass", 0, "A support address is listed so users can report problems.");

  /* ---------- Performance ---------- */
  const pitch = String(sub.pitch || "").trim();
  if (pitch.length >= 24) add("performance", "pitch", "Short pitch", "pass", 0, "The pitch is short and fits store cards.");
  else add("performance", "pitch", "Short pitch", "warn", 15, "The pitch is very short. Add a few words about what it does so users can scan cards quickly.");

  const media = Array.isArray(sub.media) ? sub.media : [];
  if (media.length) add("performance", "media-count", "Showcase files", "pass", 0, `${media.length} showcase file${media.length === 1 ? "" : "s"} attached.`);
  else add("performance", "media-count", "Showcase files", "warn", 10, "No showcase photos or videos. One or two files help users trust the listing.");

  const bytes = media.reduce((sum, item) => sum + (Number(item && item.size) || 0), 0);
  const mb = Math.round((bytes / (1024 * 1024)) * 10) / 10;
  const warnMb = MEDIA_WARN_BYTES / (1024 * 1024);
  if (bytes > MEDIA_FAIL_BYTES) add("performance", "media-size", "Showcase weight", "fail", 40, `The showcase files total ${mb} MB. Keep them under ${warnMb} MB so the listing opens fast on phones.`);
  else if (bytes > MEDIA_WARN_BYTES) add("performance", "media-size", "Showcase weight", "warn", 15, `The showcase files total ${mb} MB. Keep them under ${warnMb} MB so the listing opens fast on phones.`);
  else add("performance", "media-size", "Showcase weight", "pass", 0, bytes ? `The showcase files total ${mb} MB.` : "No showcase files to load.");

  const tracked = [sub.link, sub.privacy].filter((href) => hasTracking(href));
  if (tracked.length) add("performance", "tracking", "Clean links", "warn", 10, "Links carry tracking parameters (like utm_). Remove them so links stay short and stable.");
  else add("performance", "tracking", "Clean links", "pass", 0, "Links have no tracking parameters.");

  /* ---------- Efficiency ---------- */
  const name = String(sub.name || "").trim();
  const cleanName = name.length >= 2 && name.length <= 40 && !isShouty(name) && !/[!?]{2,}/.test(name);
  if (cleanName) add("efficiency", "clear-name", "Clear name", "pass", 0, "The name is short, plain, and easy to scan.");
  else add("efficiency", "clear-name", "Clear name", "warn", 15, "The name has shouting, repeated punctuation, or an odd length. Use a plain name.");

  if (!isShouty(pitch) && !/(.)\1{4,}/.test(pitch) && !/https?:\/\//i.test(pitch)) add("efficiency", "pitch-spam", "Plain pitch", "pass", 0, "The pitch is plain text without links or repeated letters.");
  else add("efficiency", "pitch-spam", "Plain pitch", "warn", 15, "The pitch has shouting, repeated letters, or a link. Keep it plain text.");

  if (Array.isArray(sub.worksIn) && sub.worksIn.length) add("efficiency", "works-in", "Works in", "pass", 0, `Places listed: ${sub.worksIn.join(", ")}.`);
  else add("efficiency", "works-in", "Works in", "warn", 10, "No “Works in” places were chosen. Pick where the extension can be used.");

  const token = (value) => String(value || "").trim().toLowerCase().replace(/\/+$/, "");
  const sameLink = others.find((item) => item.link && token(item.link) === token(sub.link));
  const sameName = others.find((item) => item.name && token(item.name) === token(sub.name));
  if (sameLink) {
    add("efficiency", "duplicate", "Not a duplicate", "fail", 60, `${sameLink.live ? "A live listing" : "Another submission"} already uses this link${sameLink.name ? ` (${sameLink.name})` : ""}.`, { autoReject: true });
  } else if (sameName) {
    add("efficiency", "duplicate", "Not a duplicate", "warn", 25, `${sameName.live ? "A live listing" : "Another submission"} already uses the name “${sameName.name}”. Pick a name users can tell apart.`);
  } else {
    add("efficiency", "duplicate", "Not a duplicate", "pass", 0, "No live listing or waiting submission shares this link or name.");
  }

  /* ---------- Scores and decision ---------- */
  const groupScore = (group) => Math.max(0, Math.min(100, 100 - checks.filter((item) => item.group === group && item.status !== "pass").reduce((sum, item) => sum + item.penalty, 0)));
  const security = groupScore("security");
  const performance = groupScore("performance");
  const efficiency = groupScore("efficiency");
  const score = Math.max(0, Math.min(100, Math.round(security * WEIGHTS.security + performance * WEIGHTS.performance + efficiency * WEIGHTS.efficiency)));
  const failed = checks.filter((item) => item.status !== "pass");
  /* Only a failed check that the reviewer marked as blocking rejects the listing. */
  const blocking = new Set(settings.blockingChecks);
  const severe = failed.filter((item) => item.status === "fail" && blocking.has(item.id));
  const { minScore, minSecurity } = settings;

  let rawDecision = "human";
  if (severe.length) rawDecision = "reject";
  else if (security >= minSecurity && performance >= GROUP_MIN && efficiency >= GROUP_MIN && score >= minScore) rawDecision = "approve";
  else if (score < LOW_SCORE_REJECT) rawDecision = "reject";

  let decision = rawDecision;
  if (decision === "approve" && !settings.autoApprove) decision = "human";
  if (decision === "reject" && !settings.autoReject) decision = "human";

  let summary;
  if (decision === "approve") {
    summary = `Auto-approved: score ${score}/100 (security ${security}, performance ${performance}, efficiency ${efficiency}). ${failed.length ? `${failed.length} minor warning${failed.length === 1 ? "" : "s"}.` : "Every check passed."}`;
  } else if (decision === "reject") {
    summary = severe.length
      ? `Auto-rejected: ${severe[0].detail.replace(/\.$/, "")}. Score ${score}/100.`
      : `Auto-rejected: the overall score is ${score}/100, below ${LOW_SCORE_REJECT}. Failed checks: ${failed.map((item) => item.label).join(", ")}.`;
  } else if (rawDecision === "approve") {
    summary = `Needs a human look: the score is high enough (${score}/100), but automatic acceptance is turned off.`;
  } else if (rawDecision === "reject") {
    summary = `Needs a human look: automatic rejection is turned off, but the engine flagged: ${(severe.length ? severe : failed).map((item) => item.detail.replace(/\.$/, "")).slice(0, 2).join("; ")}. Score ${score}/100.`;
  } else {
    const gaps = [];
    if (security < minSecurity) gaps.push(`security ${security} is below the minimum ${minSecurity}`);
    if (performance < GROUP_MIN) gaps.push(`performance ${performance} is below ${GROUP_MIN}`);
    if (efficiency < GROUP_MIN) gaps.push(`efficiency ${efficiency} is below ${GROUP_MIN}`);
    if (score < minScore) gaps.push(`the score ${score} is below ${minScore}`);
    if (!gaps.length) gaps.push("the engine asked for a second look");
    summary = `Needs a human look: ${gaps.join("; ")}. Score ${score}/100.`;
  }

  return {
    version: ENGINE_VERSION,
    at: new Date().toISOString(),
    decision,
    rawDecision,
    auto: decision !== "human",
    score,
    security,
    performance,
    efficiency,
    thresholds: { minScore, minSecurity, groupMin: GROUP_MIN, blockingChecks: settings.blockingChecks.slice() },
    summary,
    checks,
    failed: failed.length,
    warnings: failed.filter((item) => item.status === "warn").length
  };
}

module.exports = {
  ENGINE_VERSION,
  ENGINE_DEFAULTS,
  BLOCKABLE_CHECKS,
  WEIGHTS,
  GROUP_MIN,
  LOW_SCORE_REJECT,
  cleanBlockingChecks,
  normalizeEngineSettings,
  evaluateSubmission
};
