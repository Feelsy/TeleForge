/* =========================================================
   TeleForge — saved extensions, detail view, theme, library
   ========================================================= */

const ADDED_KEY = "telestore:added:v1";
const ADDED_AT_KEY = "telestore:added-at:v1";
const SUBMISSIONS_KEY = "telestore:submissions:v1";
const THEME_KEY = "telestore:theme:v1";
const GUEST_KEY = "telestore:guest-saved:v1";
const PRESET_KEY = "telestore:presets:v1";
const BASE_TITLE = "TeleForge — Extensions that make Telegram do more";

const STATUS_META = {
  pending: { label: "In review", cls: "pending" },
  changes_requested: { label: "Changes requested", cls: "changes" },
  approved: { label: "Approved", cls: "approved" },
  rejected: { label: "Not accepted", cls: "rejected" }
};
/* A submission that lives in this browser only and was not sent to the review queue. */
const LOCAL_STATUS_META = { label: "Saved in this browser", cls: "local" };
const CATEGORY_ICONS = {
  ai: "sparkles",
  productivity: "calendar",
  finance: "wallet",
  design: "pen",
  music: "headphones",
  lifestyle: "plane",
  developer: "terminal"
};

let addedAt = {};
let editingRef = null;
let lastRenderedCount = null;
let detailBarObserver = null;

/* Big data files load only when the page needs them. That keeps the first load small. */
const DATA_SCRIPTS = {
  detail: "detail-data.js?v=4",
  demo: "demo-data.js?v=1",
  changelog: "changelog-data.js?v=1",
  preset: "preset-data.js?v=1"
};
const dataScriptPromises = {};

function loadDataScript(name) {
  const src = DATA_SCRIPTS[name];
  if (!src) return Promise.resolve();
  if (name === "detail" && typeof DETAILS !== "undefined") return Promise.resolve();
  if (name === "demo" && typeof DEMO_SCENES !== "undefined") return Promise.resolve();
  if (name === "changelog" && typeof CHANGELOGS !== "undefined") return Promise.resolve();
  if (name === "preset" && typeof PRESETS !== "undefined") return Promise.resolve();
  if (!dataScriptPromises[name]) {
    dataScriptPromises[name] = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => {
        delete dataScriptPromises[name];
        script.remove();
        reject(new Error(`Could not load ${src}.`));
      };
      document.head.appendChild(script);
    });
  }
  return dataScriptPromises[name];
}

/* Showcase media limits. They match the server rules in MEDIA_RULES. */
const MAX_SUBMISSION_MEDIA = 6;
const MEDIA_LIMITS = { image: 5 * 1024 * 1024, video: 15 * 1024 * 1024 };
const MEDIA_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "video/mp4", "video/webm"]);
const MEDIA_URL_RE = /^\/api\/media\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|gif|mp4|webm)$/;
let formMedia = [];
let mediaBusy = false;
let mediaFailedFiles = [];
let mediaErrorText = "";
let formUploadProgress = [];
let formProgressSeq = 0;
let showcasePhotos = [];
let showcaseAt = 0;

/* Server session state. When the API is missing, the site falls back to browser-only data. */
let backend = { available: false, mail: false, bot: "TeleForgeBot", mode: "bot", app: "", botConfigured: false };
let telegramTicket = "";
let telegramTicketAt = 0;
/* Mini App launch data for this visit. Kept in memory only and never saved. */
let telegramInitData = "";
const telegramConnected = new Set();
let currentUser = null;
let authReady = false;
let authChecked = false;
let pendingAfterAuth = null;
let pendingAccountMode = "signin";
/* Reviewer second sign-in step: { challenge, message } while the one-time code form is open. */
let pendingReviewerLogin = null;
let pendingAccountLead = "";
let pendingAccountToken = "";
let accountMode = "signin";
let resetToken = "";
let inviteToken = "";
let pendingVerifyEmail = "";
let adminSubmissions = [];
let adminNotices = [];
let adminReports = [];
let adminEngineData = null;
let aiReviewsData = null;
let aiReviewFilter = "all";
let aiReviewsToken = 0;
let notifications = [];
let notificationsUnread = 0;
let notificationsTotal = 0;
let notificationsLoading = false;
let notificationsError = "";
let notificationsBusy = false;
let statsListings = [];
let statsSelectedId = "";
let statsRange = 7;
let statsLoading = false;
let statsError = "";
let statsLoaded = false;
let statsLoadToken = 0;
let libraryTab = "saved";
let adminFilter = "pending";
let adminBusy = false;
let withdrawingRef = "";
let sendingRef = "";
let showcaseRef = "";
let initialDataPending = true;
let libraryLoading = true;
let libraryError = "";
let publishedLoadFailed = false;
let homeRetryBusy = false;
let telegramTicketTimer = null;
let setupInfo = null;
let setupTrack = "web";
let setupPairLink = "";
let setupPairExpiresAt = "";
let appliedPresets = new Set();
let presetFilter = "all";
let presetQuery = "";
let presetDataReady = false;
let presetObserver = null;
const presetBusy = new Set();

function readJSON(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (error) {
    return fallback;
  }
}

function writeJSON(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    /* Storage can be full or blocked. The UI still works for this visit. */
  }
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[ch]));
}

function categoryLabel(id) {
  return CATEGORIES.find((cat) => cat.id === id)?.label || "Extension";
}

function formatRelative(timestamp) {
  if (!timestamp) return "recently";
  const time = typeof timestamp === "number" ? timestamp : new Date(timestamp).getTime();
  if (!Number.isFinite(time)) return "recently";
  const diff = Math.max(0, Date.now() - time);
  const seconds = Math.floor(diff / 1000);
  if (seconds < 45) return "just now";
  const minutes = Math.max(1, Math.floor(seconds / 60));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return new Date(time).toLocaleDateString("en", { month: "short", day: "numeric" });
}

function legacyCopy(text) {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch (error) {
    copied = false;
  }
  area.remove();
  return copied;
}

async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (error) {
      return legacyCopy(text);
    }
  }
  return legacyCopy(text);
}

/* ---------- Saved extensions (localStorage) ---------- */
function loadSavedAdded() {
  const list = readJSON(ADDED_KEY, []);
  if (!Array.isArray(list)) return new Set();
  return new Set(list.filter((id) => typeof id === "string" && EXTENSIONS.some((ext) => ext.id === id)));
}

function loadAddedAt() {
  const map = readJSON(ADDED_AT_KEY, {});
  if (!map || typeof map !== "object" || Array.isArray(map)) return {};
  const clean = {};
  EXTENSIONS.forEach((ext) => {
    if (typeof map[ext.id] === "number") clean[ext.id] = map[ext.id];
  });
  return clean;
}

function saveAdded() {
  writeJSON(ADDED_KEY, Array.from(state.added));
  writeJSON(ADDED_AT_KEY, addedAt);
}

function markGuestSaved() {
  try {
    window.localStorage.setItem(GUEST_KEY, "1");
  } catch (error) {
    /* Storage can be blocked. The guest list still works for this visit. */
  }
}

function clearGuestSaved() {
  try {
    window.localStorage.removeItem(GUEST_KEY);
  } catch (error) {
    /* Nothing to clear. */
  }
}

function guestItemsFromStorage() {
  const ids = loadSavedAdded();
  const at = loadAddedAt();
  return Array.from(ids).map((id) => ({ id, addedAt: at[id] || Date.now() }));
}

function applySaved(saved) {
  const nextAdded = new Set();
  const nextAt = {};
  (Array.isArray(saved) ? saved : []).forEach((item) => {
    if (!item || typeof item.id !== "string") return;
    nextAdded.add(item.id);
    const time = typeof item.addedAt === "number" ? item.addedAt : Date.parse(item.addedAt);
    nextAt[item.id] = Number.isFinite(time) ? time : Date.now();
  });
  state.added = nextAdded;
  addedAt = nextAt;
  syncAddedUI();
}

function applyMe(data) {
  if (!data) return;
  if (data.user) currentUser = data.user;
  if (Array.isArray(data.saved)) applySaved(data.saved);
  if (Array.isArray(data.connected)) {
    telegramConnected.clear();
    data.connected.forEach((item) => {
      if (item && typeof item.id === "string") telegramConnected.add(item.id);
    });
  }
  if (Array.isArray(data.submissions)) {
    /* Keep browser-saved submissions (not sent to the review queue) beside the account list. */
    const serverSubs = data.submissions;
    const browserSubs = loadSubmissions().filter((item) => isLocalSubmission(item) && !serverSubs.some((sub) => sub.ref === item.ref));
    submissions = browserSubs.concat(serverSubs);
  }
  if (typeof data.unreadNotifications === "number") setNotificationsUnread(data.unreadNotifications);
  updateAccountUI();
  renderLibrary();
}

function applyAddButton(button, ext, isAdded) {
  const labelAdd = button.dataset.labelAdd || "Add";
  const labelAdded = button.dataset.labelAdded || "Added";
  button.classList.toggle("is-added", isAdded);
  button.setAttribute("aria-pressed", String(isAdded));
  button.setAttribute("aria-label", `${isAdded ? "Remove" : "Add"} ${ext.name}`);
  button.innerHTML = `${icon(isAdded ? "check" : "plus")}<span>${isAdded ? labelAdded : labelAdd}</span>`;
}

function syncAddedUI() {
  saveAdded();
  $$("[data-add]").forEach((button) => {
    const ext = EXTENSIONS.find((item) => item.id === button.dataset.add);
    if (ext) applyAddButton(button, ext, state.added.has(ext.id));
  });
  renderLibrary();
}

/* Tell the server about a detail view or an Add press on a live community listing. These are browser pings, not verified installs. */
function recordExtensionActivity(id, action) {
  if (!backend.available) return;
  const ext = EXTENSIONS.find((item) => item.id === id);
  if (!ext || !ext.community) return;
  apiFetch(`extensions/${encodeURIComponent(id)}/activity`, { method: "POST", body: { action } }).catch(() => {
    /* Counting must never block the store or show an error for a visitor. */
  });
}

/* Public activity feed: one install event per Add press. Public facts only: no name, email, or IP. */
function announceAdd(ext) {
  if (!backend.available || !ext || !EXTENSIONS.some((item) => item.id === ext.id)) return;
  const send = () => {
    const detail = typeof DETAILS !== "undefined" && DETAILS[ext.id] ? DETAILS[ext.id] : null;
    const worksInList = (detail && Array.isArray(detail.worksIn) && detail.worksIn) || (Array.isArray(ext.worksIn) ? ext.worksIn : []);
    const worksIn = worksInList.find((item) => item === "Chats" || item === "Groups" || item === "Channels") || "Chats";
    const version = (detail && detail.version) || "1.0.0";
    apiFetch("activity", {
      method: "POST",
      body: { extensionId: ext.id, extensionName: ext.name, category: ext.category, worksIn, version, action: "install" }
    }).then(() => loadLiveFeed()).catch(() => {
      /* The feed must never block an Add press or show an error for a visitor. */
    });
  };
  if (!ext.community && typeof DETAILS === "undefined") {
    loadDataScript("detail").then(send, send);
    return;
  }
  send();
}

/* Pulse the adds count on cards and the detail page, pop a "+1", and tick up real community counts. */
function tickAddsCount(id) {
  const ext = EXTENSIONS.find((item) => item.id === id);
  if (!ext) return;
  if (ext.community) {
    ext.adds = Math.max(0, Math.floor(Number(ext.adds) || 0)) + 1;
    ext.installs = ext.adds;
  }
  const reduce = typeof prefersReducedMotion !== "undefined" && prefersReducedMotion.matches;
  $$(`[data-adds-for="${id}"]`).forEach((el) => {
    if (ext.community) el.textContent = `${ext.adds} ${ext.adds === 1 ? "add" : "adds"}`;
    if (reduce) return;
    el.classList.remove("is-bumped");
    void el.offsetWidth;
    el.classList.add("is-bumped");
    const old = el.querySelector(".adds-pop");
    if (old) old.remove();
    const pop = document.createElement("span");
    pop.className = "adds-pop";
    pop.setAttribute("aria-hidden", "true");
    pop.textContent = "+1";
    el.appendChild(pop);
    window.setTimeout(() => {
      pop.remove();
      el.classList.remove("is-bumped");
    }, 1100);
  });
}

/* A short pop on every Add button for the listing, so a save feels confirmed. */
function popAddedButtons(id) {
  $$(`[data-add="${id}"]`).forEach((button) => {
    button.classList.remove("is-just-added");
    void button.offsetWidth;
    button.classList.add("is-just-added");
    window.clearTimeout(button._addedPopTimer);
    button._addedPopTimer = window.setTimeout(() => button.classList.remove("is-just-added"), 520);
  });
}

function setAdded(id, added, { silent = false } = {}) {
  const ext = EXTENSIONS.find((item) => item.id === id);
  if (!ext) return;
  if (added === state.added.has(id)) {
    syncAddedUI();
    return;
  }
  if (added) {
    state.added.add(id);
    addedAt[id] = Date.now();
  } else {
    state.added.delete(id);
    delete addedAt[id];
  }
  syncAddedUI();
  if (added) popAddedButtons(id);
  pushLiveEvent(added ? `You added <strong>${escapeHTML(ext.name)}</strong>` : `You removed <strong>${escapeHTML(ext.name)}</strong>`);
  if (!silent) {
    showToast(added ? `${ext.name} added to My extensions` : `${ext.name} removed from My extensions`);
  }
  if (added) {
    tickAddsCount(id);
    announceAdd(ext);
    recordExtensionActivity(id, "add");
  }

  if (currentUser && backend.available) {
    const time = Date.now();
    apiFetch(`me/saved/${encodeURIComponent(id)}`, { method: added ? "PUT" : "DELETE", keepalive: true })
      .then((data) => {
        if (data && Array.isArray(data.saved)) applySaved(data.saved);
      })
      .catch((error) => {
        if (error.status === 401) {
          handleSessionLost();
          return;
        }
        /* Put the local list back the way it was before the failed request. */
        if (added) {
          state.added.delete(id);
          delete addedAt[id];
        } else {
          state.added.add(id);
          addedAt[id] = time;
        }
        syncAddedUI();
        showToast(error.message || "Could not save your change. Try again.");
      });
  } else {
    markGuestSaved();
  }
}

/* ---------- Telegram handoff and Add flow ---------- */
function normalizeBotUsername(value) {
  return String(value || "").trim().replace(/^@/, "");
}

function telegramStartParam(ext) {
  const base = `ext_${ext.id}`;
  if (currentUser && telegramTicket) return `${base}_${telegramTicket}`;
  return base;
}

function telegramHandoffURL(ext) {
  if (ext && ext.handoffUrl) return ext.handoffUrl;
  const bot = normalizeBotUsername(backend.bot) || "TeleForgeBot";
  const start = encodeURIComponent(telegramStartParam(ext));
  if (backend.mode === "miniapp") {
    /* A direct Mini App link needs the short app name from BotFather. Without it, use the bot's Main Mini App link. */
    const app = String(backend.app || "").replace(/[^A-Za-z0-9_]/g, "").slice(0, 64);
    return `https://t.me/${encodeURIComponent(bot)}${app ? `/${encodeURIComponent(app)}` : ""}?startapp=${start}`;
  }
  return `https://t.me/${encodeURIComponent(bot)}?start=${start}`;
}

/* ---------- One-click install and client detection ---------- */
const INSTALL_STORES = [
  { id: "chrome", label: "Chrome", store: "Chrome Web Store" },
  { id: "edge", label: "Edge", store: "Edge Add-ons" },
  { id: "firefox", label: "Firefox", store: "Firefox Add-ons" },
  { id: "safari", label: "Safari", store: "Safari extensions" }
];

/* Read the user agent only. Unknown values stay unknown, so we never claim a wrong match. */
function detectInstallClient(userAgent, options = {}) {
  const agent = String(userAgent == null ? navigator.userAgent || "" : userAgent);
  const touchPoints = typeof options.touchPoints === "number" ? options.touchPoints : (navigator.maxTouchPoints || 0);
  const isTelegram = /Telegram|Telegram-Android|Telegram-iOS|TelegramWeb|Telegram-Web/i.test(agent);

  let browser = "other";
  let browserLabel = "Unknown browser";
  if (/Edg(?:e|A|iOS)?\//i.test(agent)) {
    browser = "edge";
    browserLabel = "Edge";
  } else if (/OPR\/|OPiOS\/|Opera\b/i.test(agent)) {
    browser = "opera";
    browserLabel = "Opera";
  } else if (/SamsungBrowser\//i.test(agent)) {
    browser = "samsung";
    browserLabel = "Samsung Internet";
  } else if (/Firefox\/|FxiOS\//i.test(agent)) {
    browser = "firefox";
    browserLabel = "Firefox";
  } else if (/Chrome\/|CriOS\//i.test(agent)) {
    browser = "chrome";
    browserLabel = "Chrome";
  } else if (/Safari\//i.test(agent) && /Version\//i.test(agent)) {
    browser = "safari";
    browserLabel = "Safari";
  }
  if (isTelegram) {
    browser = "telegram";
    browserLabel = "Telegram";
  }

  let os = "unknown";
  let osLabel = "Unknown system";
  let device = "desktop";
  if (/iPhone|iPad|iPod/i.test(agent) || (/Macintosh/i.test(agent) && touchPoints > 1)) {
    os = "ios";
    osLabel = "iOS";
    device = "mobile";
  } else if (/Android/i.test(agent)) {
    os = "android";
    osLabel = "Android";
    device = "mobile";
  } else if (/CrOS/i.test(agent)) {
    os = "chromeos";
    osLabel = "ChromeOS";
  } else if (/Windows/i.test(agent)) {
    os = "windows";
    osLabel = "Windows";
  } else if (/Mac OS X|Macintosh/i.test(agent)) {
    os = "macos";
    osLabel = "macOS";
  } else if (/Linux|X11/i.test(agent)) {
    os = "linux";
    osLabel = "Linux";
  }

  return { os, osLabel, browser, browserLabel, device, isMobile: device === "mobile", isTelegram };
}

/* Turn a t.me handoff link into a tg:// deep link that opens the Telegram app. */
function telegramDeepLinkFromURL(value) {
  try {
    const web = new URL(String(value || ""));
    if (!/^(t\.me|telegram\.me|telegram\.dog)$/i.test(web.hostname)) return "";
    const parts = web.pathname.split("/").filter(Boolean);
    const domain = parts[0] || "";
    if (!domain || domain === "share" || domain === "proxy") return "";
    const params = new URLSearchParams();
    params.set("domain", domain);
    ["start", "startapp", "startattach"].forEach((key) => {
      const val = web.searchParams.get(key);
      if (val) params.set(key, val);
    });
    /* A direct Mini App link carries the app short name as the second path part. */
    if (parts[1] && web.searchParams.get("startapp") && /^[A-Za-z0-9_]{1,64}$/.test(parts[1])) params.set("appname", parts[1]);
    return `tg://resolve?${params.toString()}`;
  } catch (error) {
    return "";
  }
}

function telegramDeepLink(ext) {
  return telegramDeepLinkFromURL(telegramHandoffURL(ext));
}

function safeInstallURL(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  try {
    const url = new URL(value.trim());
    return /^https?:$/.test(url.protocol) ? url.href : "";
  } catch (error) {
    return "";
  }
}

/* Browser add-on links come from ext.install or from a community link that points at a store. */
function storeLinksFor(ext) {
  const links = {};
  const source = ext && ext.install && typeof ext.install === "object" ? ext.install : {};
  INSTALL_STORES.forEach((store) => {
    const href = safeInstallURL(source[store.id]);
    if (href) links[store.id] = href;
  });
  const link = safeInstallURL(ext && ext.link);
  if (link && !Object.keys(links).length) {
    try {
      const url = new URL(link);
      const host = url.hostname.replace(/^www\./, "").toLowerCase();
      if (host === "chromewebstore.google.com" || (host === "chrome.google.com" && url.pathname.startsWith("/webstore"))) links.chrome = url.href;
      else if (host === "microsoftedge.microsoft.com" && url.pathname.startsWith("/addons")) links.edge = url.href;
      else if (host === "addons.mozilla.org" && url.pathname.includes("/firefox/")) links.firefox = url.href;
    } catch (error) {
      /* Not a browser store link. */
    }
  }
  return links;
}

function telegramDownloadURL(os) {
  if (os === "android") return "https://play.google.com/store/apps/details?id=org.telegram.messenger";
  if (os === "ios") return "https://apps.apple.com/app/telegram-messenger/id686449807";
  return "https://telegram.org/apps";
}

function getTelegramLabel(os) {
  const labels = { android: "Get Telegram for Android", ios: "Get Telegram for iOS", windows: "Get Telegram for Windows", macos: "Get Telegram for macOS", linux: "Get Telegram for Linux", chromeos: "Get Telegram for ChromeOS" };
  return labels[os] || "Get Telegram";
}

/* Stores that can install an add-on on this device. Desktop browsers can use any store.
   On phones, Chrome Web Store and Edge Add-ons cannot install add-ons: Android keeps only
   Firefox Add-ons in Firefox, and iOS keeps only the App Store in Safari. */
function storeTargetsForDevice(client) {
  if (!client.isMobile) return null;
  if (client.os === "ios") return client.browser === "safari" ? ["safari"] : [];
  if (client.browser === "firefox") return ["firefox"];
  return [];
}

function installModelFor(ext, client) {
  const links = storeLinksFor(ext);
  const webURL = safeInstallURL(telegramHandoffURL(ext));
  const appURL = telegramDeepLink(ext);
  const allowedStores = storeTargetsForDevice(client);
  const targets = [];
  INSTALL_STORES.forEach((store) => {
    if (!links[store.id]) return;
    if (allowedStores && !allowedStores.includes(store.id)) return;
    targets.push({
      id: store.id,
      kind: "store",
      store: store.store,
      label: `Install for ${store.label}`,
      shortLabel: store.label,
      ariaLabel: `Install for ${store.label} from the ${store.store}`,
      url: links[store.id],
      icon: "arrow-up-right"
    });
  });
  if (appURL) {
    targets.push({
      id: "telegram-app",
      kind: "telegram",
      label: "Install in Telegram",
      shortLabel: "Telegram app",
      ariaLabel: `Install ${ext.name} in the Telegram app`,
      url: appURL,
      icon: "send"
    });
  }
  if (webURL) {
    targets.push({
      id: "telegram-web",
      kind: "web",
      label: client.isTelegram ? "Open bot chat" : "Open Telegram Web",
      shortLabel: "Telegram Web",
      ariaLabel: `Open ${ext.name} in Telegram Web`,
      url: webURL,
      icon: "send"
    });
  }

  const byId = (id) => targets.find((target) => target.id === id) || null;
  let primary = null;
  if (client.isTelegram) primary = byId("telegram-web") || byId("telegram-app");
  /* On phones the Telegram app is the one-tap path, never a desktop browser store. */
  else if (client.isMobile) primary = byId("telegram-app") || byId(client.browser) || byId("telegram-web") || targets[0] || null;
  else primary = byId(client.browser) || byId("telegram-app") || byId("telegram-web") || targets[0] || null;
  if (!primary) return null;

  const browserKnown = client.browser !== "other";
  const osKnown = client.os !== "unknown";
  const detected = browserKnown && osKnown;
  const detectedLabel = detected
    ? `${client.browserLabel} on ${client.osLabel}`
    : browserKnown
      ? `${client.browserLabel} browser`
      : osKnown
        ? `${client.osLabel} device`
        : "Could not detect";

  const forWhere = detected
    ? `${client.browserLabel} on ${client.osLabel}`
    : browserKnown
      ? `the ${client.browserLabel} browser`
      : osKnown
        ? `a device on ${client.osLabel}`
        : "";
  let hint;
  if (!detected && primary.kind !== "store") {
    hint = forWhere
      ? `We could not detect both your browser and system. We picked the Telegram app for ${forWhere}. Pick another path below if you prefer.`
      : "We could not detect your browser and system. Pick any install path below.";
  } else if (primary.kind === "store") {
    hint = `We picked the ${primary.store} for ${forWhere}. The add-on installs in one click. Other paths are below.`;
  } else if (client.isTelegram) {
    hint = `You are inside Telegram${osKnown ? ` on ${client.osLabel}` : ""}. This opens the bot chat directly. If nothing happens, use the Telegram app link below.`;
  } else if (primary.id === "telegram-app") {
    hint = `We picked the Telegram app for ${forWhere}. It opens the bot in one tap. If nothing happens, choose Telegram Web below.`;
  } else {
    hint = `We picked Telegram Web for ${forWhere}. Choose another path below if you prefer.`;
  }

  const fallbacks = targets.filter((target) => target !== primary);
  const getLabel = getTelegramLabel(client.os);
  fallbacks.push({
    id: "get-telegram",
    kind: "tool",
    shortLabel: getLabel,
    ariaLabel: getLabel,
    url: telegramDownloadURL(client.os),
    icon: "arrow-up-right"
  });

  return { client, primary, fallbacks, hint, detected, detectedLabel };
}

function installPanelHTML(ext) {
  const client = detectInstallClient();
  const model = installModelFor(ext, client);
  if (!model) return "";
  const name = escapeHTML(ext.name);
  const id = escapeHTML(ext.id);
  const linkAttrs = (target) => {
    const newTab = target.kind === "telegram" ? "" : " target=\"_blank\" rel=\"noopener noreferrer\"";
    const kind = target.kind === "store" ? "store" : target.kind === "web" ? "web" : "telegram";
    return `href="${escapeHTML(target.url)}"${newTab} data-install-link data-install-kind="${kind}" data-install-id="${escapeHTML(target.id)}" data-install-ext="${id}"`;
  };
  const fallbackHTML = model.fallbacks.map((target) => {
    const attrs = target.kind === "tool"
      ? `href="${escapeHTML(target.url)}" target="_blank" rel="noopener noreferrer" data-install-tool="get-telegram"`
      : linkAttrs(target);
    return `<a class="install-chip" ${attrs} aria-label="${escapeHTML(target.ariaLabel || target.shortLabel)}">${icon(target.icon)}<span>${escapeHTML(target.shortLabel)}</span></a>`;
  }).join("");
  const primary = model.primary;
  const primaryTrailing = primary.kind === "telegram" ? "" : icon("arrow-up-right");
  return `
      <section class="install-panel" id="installPanel" aria-labelledby="installTitle" data-install-panel data-install-ext="${id}" data-install-browser="${escapeHTML(client.browser)}" data-install-os="${escapeHTML(client.os)}">
        <div class="install-head">
          <div class="install-head-copy">
            <span class="eyebrow"><span class="eyebrow-line" aria-hidden="true"></span>One-click install</span>
            <h2 id="installTitle">Install <em>${name}</em> in one click.</h2>
            <p class="install-hint">${escapeHTML(model.hint)}</p>
          </div>
          <span class="install-detected" data-install-detected>
            <span class="install-detected-icon" aria-hidden="true">${icon(client.isMobile ? "smartphone" : "monitor")}</span>
            <span class="install-detected-copy">
              <small>${model.detected ? "Detected" : "Auto-detect"}</small>
              <strong>${escapeHTML(model.detectedLabel)}</strong>
            </span>
          </span>
        </div>
        <div class="install-actions">
          <a class="btn btn--primary install-primary" ${linkAttrs(primary)} aria-label="${escapeHTML(primary.ariaLabel || primary.label)}">
            ${icon(primary.icon)}<span>${escapeHTML(primary.label)}</span>${primaryTrailing}
          </a>
          <div class="install-fallbacks" role="group" aria-label="Other install options">
            <span class="install-fallbacks-label">Other options</span>
            ${fallbackHTML}
          </div>
        </div>
      </section>

      `;
}

/* Short-lived code that lets the bot link the signed-in account to a Telegram account. */
async function refreshTelegramTicket(force = false) {
  if (!backend.available || !currentUser) {
    telegramTicket = "";
    telegramTicketAt = 0;
    return;
  }
  if (!force && telegramTicket && Date.now() - telegramTicketAt < 10 * 60 * 1000) return;
  try {
    const data = await apiFetch("me/telegram/ticket", { method: "POST" });
    if (data && typeof data.ticket === "string" && data.ticket) {
      telegramTicket = data.ticket;
      telegramTicketAt = Date.now();
    }
  } catch (error) {
    /* Add still opens Telegram without a code. The bot then explains how to link. */
  }
}

/* Open the Telegram handoff for real.
   A phone opens the Telegram app with a tg:// link. A desktop browser opens a new tab with the t.me link.
   If the browser blocks the new tab, this tab goes to the link, so the handoff never stops at the local save. */
function openTelegramHandoffURL(openUrl, webFallback = "", useApp = false) {
  const isDeep = /^tg:\/\//i.test(openUrl);
  const client = detectInstallClient();
  if (isDeep) {
    /* Deep links must open in this tab, so the phone can switch to the Telegram app. */
    window.location.href = openUrl;
    if (webFallback) {
      window.setTimeout(() => {
        if (!document.hidden) window.location.href = webFallback;
      }, 1200);
    }
    return;
  }
  const deep = useApp || client.isMobile ? telegramDeepLinkFromURL(openUrl) : "";
  if (deep) {
    let left = false;
    const onHide = () => { left = true; };
    document.addEventListener("visibilitychange", onHide, { once: true });
    window.location.href = deep;
    /* The Telegram app did not take over. Open the t.me page in this tab instead. */
    window.setTimeout(() => {
      document.removeEventListener("visibilitychange", onHide);
      if (!left && !document.hidden) window.location.href = openUrl;
    }, 1200);
    return;
  }
  const win = window.open(openUrl, "_blank");
  if (win) {
    try { win.opener = null; } catch (error) { /* The new tab is already separate. */ }
    return;
  }
  /* The browser blocked the new tab. Go to the link in this tab. */
  window.location.href = openUrl;
}

/* Inside the Telegram Mini App, Add connects through the Mini App session. No link or bot chat is needed. */
async function addThroughMiniApp(ext) {
  if (!telegramInitData || !backend.available) return false;
  const wasAdded = state.added.has(ext.id);
  try {
    const result = await apiFetch("telegram/miniapp", { method: "POST", body: { initData: telegramInitData, extId: ext.id } });
    if (result && result.linked && result.extension) {
      if (!wasAdded) setAdded(ext.id, true, { silent: true });
      if (Array.isArray(result.saved)) applySaved(result.saved);
      if (Array.isArray(result.connected)) {
        telegramConnected.clear();
        result.connected.forEach((item) => {
          if (item && typeof item.id === "string") telegramConnected.add(item.id);
        });
        renderLibrary();
      }
      showToast(`${ext.name} connected in Telegram`);
      return true;
    }
    if (result && !result.linked) {
      /* This Telegram account is not linked to a TeleForge account yet: open the bot chat to link it. */
      openInstallSafety(ext, "web", telegramHandoffURL(ext));
      return true;
    }
  } catch (error) {
    /* The Mini App session could not be checked. Use the normal Telegram handoff below. */
  }
  return false;
}

/* Add saves the extension and opens its Telegram bot or Mini App handoff. */
function toggleAdd(id) {
  const ext = EXTENSIONS.find((item) => item.id === id);
  if (!ext) return;
  if (state.added.has(id)) {
    setAdded(id, false);
    return;
  }
  /* Inside the Telegram Mini App, Add is handled by the Mini App session itself. */
  if (telegramInitData && backend.available) {
    addThroughMiniApp(ext).then((handled) => {
      if (!handled) openInstallSafety(ext, "web", telegramHandoffURL(ext));
    });
    return;
  }
  /* A safety check opens first. Add is saved only after the visitor confirms. */
  openInstallSafety(ext, "web", telegramHandoffURL(ext));
}

/* ---------- API client ---------- */
async function apiFetch(path, { method = "GET", body, keepalive = false } = {}) {
  const headers = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET") headers["X-Requested-With"] = "telestore";
  let response;
  try {
    response = await fetch(`api/${path}`, {
      method,
      credentials: "same-origin",
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      keepalive: keepalive === true
    });
  } catch (networkError) {
    throw new Error("Cannot reach the TeleForge server. Check your connection and try again.");
  }
  let data = null;
  try {
    data = await response.json();
  } catch (parseError) {
    data = null;
  }
  if (!response.ok) {
    const error = new Error((data && data.error) || `The server answered with an error (${response.status}).`);
    error.status = response.status;
    error.fields = data && data.fields ? data.fields : null;
    error.code = data && data.code ? String(data.code) : "";
    throw error;
  }
  return data || {};
}

/* ---------- Library dialog ---------- */
function statusMeta(status) {
  return STATUS_META[status] || STATUS_META.pending;
}

function showcaseNoteHTML(request) {
  if (!request) return "";
  const count = safeMediaList(request.media).length;
  const files = `${count} file${count === 1 ? "" : "s"}`;
  if (request.status === "pending") {
    return `<p class="sub-note">${icon("clock")}<span><strong>Showcase update in review:</strong> ${files}. Your current showcase stays live until a reviewer approves it.</span></p>`;
  }
  if (request.status === "changes_requested" || request.status === "rejected") {
    const label = request.status === "changes_requested" ? "Showcase update needs changes" : "Showcase update was not accepted";
    return `<p class="sub-note">${icon("bell")}<span><strong>${label}:</strong> ${escapeHTML(request.reviewNote || "Open Edit showcase to send a new set of files.")}</span></p>`;
  }
  return "";
}

/* ---------- Use-case templates and presets ---------- */
function presetById(id) {
  return typeof PRESETS !== "undefined" ? PRESETS.find((preset) => preset.id === id) || null : null;
}

function presetCategory(categoryId) {
  const list = typeof PRESET_CATEGORIES !== "undefined" ? PRESET_CATEGORIES : [];
  return list.find((category) => category.id === categoryId) || { id: categoryId, label: categoryId, icon: "grid" };
}

function presetExtension(id) {
  return EXTENSIONS.find((ext) => ext.id === id) || null;
}

function presetNameList(preset) {
  return preset.extensions.map((id) => {
    const ext = presetExtension(id);
    return ext ? ext.name : id;
  });
}

function presetItemCount(preset) {
  const settingCount = (preset.settings || []).reduce((total, group) => total + group.items.length, 0);
  const manualCount = (preset.manual || []).reduce((total, group) => total + group.items.length, 0);
  return settingCount + manualCount + (preset.macros || []).length;
}

function loadAppliedPresets() {
  const list = readJSON(PRESET_KEY, []);
  if (!Array.isArray(list)) return new Set();
  const hasPresets = typeof PRESETS !== "undefined";
  return new Set(list.filter((id) => typeof id === "string" && (!hasPresets || presetById(id))));
}

function saveAppliedPresets() {
  writeJSON(PRESET_KEY, Array.from(appliedPresets));
}

function presetSearchText(preset) {
  const parts = [preset.name, preset.tagline, preset.description, presetCategory(preset.category).label, `v${preset.version}`, preset.updated];
  preset.extensions.forEach((id) => {
    const ext = presetExtension(id);
    if (ext) parts.push(ext.name, ext.desc);
  });
  (preset.settings || []).forEach((group) => {
    const ext = presetExtension(group.app);
    parts.push(ext ? ext.name : group.app);
    group.items.forEach((item) => parts.push(item.key, item.value));
  });
  (preset.manual || []).forEach((group) => {
    parts.push(group.label, group.note || "");
    group.items.forEach((item) => parts.push(item.key, item.value));
  });
  (preset.tips || []).forEach((tip) => parts.push(tip));
  (preset.macros || []).forEach((macro) => parts.push(macro.name, macro.text));
  return parts.join(" ").toLowerCase();
}

function presetCopyText(preset) {
  if (preset.macros && preset.macros.length) {
    return `${preset.name} — TeleForge\n\n${preset.macros.map((macro) => `${macro.name}\n${macro.text}`).join("\n\n")}`;
  }
  const lines = [`TeleForge preset: ${preset.name} (v${preset.version}, ${preset.updated})`, `Use case: ${presetCategory(preset.category).label}`];
  lines.push(preset.extensions.length ? `Extensions: ${presetNameList(preset).join(", ")}` : "Extensions: none needed");
  lines.push("", preset.description);
  (preset.settings || []).forEach((group) => {
    const ext = presetExtension(group.app);
    lines.push("", ext ? ext.name : group.app);
    group.items.forEach((item) => lines.push(`- ${item.key}: ${item.value}`));
  });
  (preset.manual || []).forEach((group) => {
    lines.push("", `${group.label} — do by hand`);
    if (group.note) lines.push(group.note);
    group.items.forEach((item) => lines.push(`- ${item.key}: ${item.value}`));
  });
  lines.push("", "Template only. TeleForge does not change settings inside third-party bots.");
  return lines.join("\n");
}

function presetDownloadData(preset) {
  return {
    format: "telestore-preset",
    formatVersion: 1,
    preset: {
      id: preset.id,
      name: preset.name,
      version: preset.version,
      updated: preset.updated,
      category: { id: preset.category, label: presetCategory(preset.category).label },
      setupTime: preset.setupTime,
      description: preset.description
    },
    extensions: preset.extensions.map((id) => {
      const ext = presetExtension(id);
      const detail = typeof DETAILS !== "undefined" && DETAILS[id] ? DETAILS[id] : null;
      return { id, name: ext ? ext.name : id, version: detail ? detail.version : "" };
    }),
    settings: (preset.settings || []).map((group) => {
      const ext = presetExtension(group.app);
      return { app: group.app, name: ext ? ext.name : group.app, settings: group.items.map((item) => ({ key: item.key, value: item.value })) };
    }),
    manualSteps: (preset.manual || []).map((group) => ({
      label: group.label,
      note: group.note || "",
      steps: group.items.map((item) => ({ key: item.key, value: item.value }))
    })),
    tips: preset.tips || [],
    macros: (preset.macros || []).map((macro) => ({ name: macro.name, text: macro.text })),
    notes: "TeleForge use-case template. Use this file as a checklist for each named extension. It does not change settings inside third-party bots."
  };
}

function presetConfigHTML(preset) {
  const groups = (preset.settings || []).map((group) => {
    const ext = presetExtension(group.app);
    const rows = group.items.map((item) => `<div><dt>${escapeHTML(item.key)}</dt><dd>${escapeHTML(item.value)}</dd></div>`).join("");
    return `<div class="preset-config-group"><h4>${icon(ext ? ext.icon : "bolt")}${escapeHTML(ext ? ext.name : group.app)}</h4><dl class="preset-config-list">${rows}</dl></div>`;
  }).join("");
  const manual = (preset.manual || []).map((group) => {
    const rows = group.items.map((item) => `<div><dt>${escapeHTML(item.key)}</dt><dd>${escapeHTML(item.value)}</dd></div>`).join("");
    return `<div class="preset-config-group preset-config-group--manual"><h4>${icon("shield")}${escapeHTML(group.label)}</h4>${group.note ? `<p>${escapeHTML(group.note)}</p>` : ""}<dl class="preset-config-list">${rows}</dl></div>`;
  }).join("");
  const tips = (preset.tips || []).length ? `<div class="preset-config-group"><h4>${icon("list")}How to use these macros</h4><ul class="preset-tip-list">${preset.tips.map((tip) => `<li>${escapeHTML(tip)}</li>`).join("")}</ul></div>` : "";
  const macros = (preset.macros || []).length ? `<div class="preset-config-group preset-config-group--macros"><h4>${icon("shield")}Macros (${preset.macros.length})</h4><ol class="preset-macro-list">${preset.macros.map((macro) => `<li><strong>${escapeHTML(macro.name)}</strong><p>${escapeHTML(macro.text)}</p></li>`).join("")}</ol></div>` : "";
  return groups + manual + tips + macros;
}

function presetCardHTML(preset) {
  const applied = appliedPresets.has(preset.id);
  const category = presetCategory(preset.category);
  const count = presetItemCount(preset);
  const extChips = preset.extensions.length ? preset.extensions.map((id) => {
    const ext = presetExtension(id);
    if (!ext) return "";
    return `<a class="preset-ext" href="#/extension/${escapeHTML(ext.id)}">${icon(ext.icon)}<span>${escapeHTML(ext.name)}</span></a>`;
  }).join("") : `<span class="preset-ext preset-ext--none">${icon("shield")}<span>No extension needed</span></span>`;
  const copyLabel = (preset.macros || []).length ? "Copy macros" : "Copy config";
  return `
      <article class="preset-card${applied ? " is-applied" : ""}" data-preset="${escapeHTML(preset.id)}" data-preset-category="${escapeHTML(preset.category)}" data-preset-text="${escapeHTML(presetSearchText(preset))}">
        <div class="preset-card-top">
          <span class="preset-icon preset-icon--${escapeHTML(preset.category)}" aria-hidden="true">${icon(preset.icon)}</span>
          <div class="preset-card-heading">
            <div class="preset-meta"><span class="preset-cat">${icon(category.icon)}${escapeHTML(category.label)}</span><span aria-hidden="true">·</span><span>${count} setting${count === 1 ? "" : "s"}</span><span aria-hidden="true">·</span><span>${escapeHTML(preset.setupTime)} setup</span></div>
            <h3 class="preset-name">${escapeHTML(preset.name)}</h3>
          </div>
        </div>
        <p class="preset-tagline">${escapeHTML(preset.tagline)}</p>
        <p class="preset-desc">${escapeHTML(preset.description)}</p>
        <div class="preset-exts" aria-label="Extensions in this preset">${extChips}</div>
        <details class="preset-details">
          <summary><span>View settings</span><span class="preset-details-count">${count}</span></summary>
          <div class="preset-config">${presetConfigHTML(preset)}</div>
          <p class="preset-template-note">${icon("shield")}<span>Template only. TeleForge does not change settings inside third-party bots.</span></p>
        </details>
        <div class="preset-actions">
          <button class="btn btn--primary preset-apply${applied ? " is-applied" : ""}" type="button" data-preset-apply="${escapeHTML(preset.id)}" aria-pressed="${applied}" aria-label="${applied ? "Remove preset" : "Apply preset"} ${escapeHTML(preset.name)}">${icon(applied ? "check" : "plus")}<span>${applied ? "Applied" : "Apply preset"}</span></button>
          <button class="btn btn--light preset-btn" type="button" data-preset-download="${escapeHTML(preset.id)}" aria-label="Download JSON file for ${escapeHTML(preset.name)}">${icon("download")}<span>Download JSON</span></button>
          <button class="btn btn--light preset-btn" type="button" data-preset-copy="${escapeHTML(preset.id)}" aria-label="${copyLabel} for ${escapeHTML(preset.name)}">${icon("copy")}<span>${copyLabel}</span></button>
        </div>
      </article>`;
}

function renderPresetFilters() {
  const wrap = $("#presetFilters");
  if (!wrap) return;
  if (typeof PRESETS === "undefined") {
    wrap.innerHTML = "";
    return;
  }
  const categories = [{ id: "all", label: "All" }, ...(typeof PRESET_CATEGORIES !== "undefined" ? PRESET_CATEGORIES : [])];
  wrap.innerHTML = categories.map((category) => {
    const count = category.id === "all" ? PRESETS.length : PRESETS.filter((preset) => preset.category === category.id).length;
    const active = presetFilter === category.id;
    return `<button class="preset-filter${active ? " is-active" : ""}" type="button" data-preset-filter="${escapeHTML(category.id)}" aria-pressed="${active}">${escapeHTML(category.label)}<span class="preset-filter-count">${count}</span></button>`;
  }).join("");
}

function presetTokensMatch(text, query) {
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((token) => {
    if (token.length > 2) return text.includes(token);
    const safe = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-z0-9])${safe}($|[^a-z0-9])`).test(text);
  });
}

function applyPresetFilter() {
  const cards = $$("#presetGrid [data-preset]");
  let shown = 0;
  cards.forEach((card) => {
    const matchesCategory = presetFilter === "all" || card.dataset.presetCategory === presetFilter;
    const matchesQuery = !presetQuery || presetTokensMatch(card.dataset.presetText || "", presetQuery);
    const visible = matchesCategory && matchesQuery;
    card.hidden = !visible;
    if (visible) shown += 1;
  });
  const count = $("[data-preset-count]");
  if (count) count.textContent = `Showing ${shown} of ${cards.length} presets`;
  const grid = $("#presetGrid");
  if (grid) grid.hidden = shown === 0;
  const empty = $("[data-preset-empty]");
  if (empty) empty.hidden = shown !== 0;
  const inlineReset = $(".presets-reset[data-preset-reset]");
  if (inlineReset) inlineReset.hidden = !(presetQuery || presetFilter !== "all");
}

function resetPresetFilters() {
  const input = $("[data-preset-search]");
  if (input) input.value = "";
  presetQuery = "";
  presetFilter = "all";
  renderPresetFilters();
  applyPresetFilter();
  if (input) input.focus({ preventScroll: true });
}

function renderPresets() {
  if (typeof PRESETS === "undefined") return;
  const grid = $("#presetGrid");
  if (!grid) return;
  grid.innerHTML = PRESETS.map(presetCardHTML).join("");
  grid.removeAttribute("aria-busy");
  const summary = $("#presetSummaryTitle");
  if (summary) summary.textContent = `${PRESETS.length} presets`;
  renderPresetFilters();
  applyPresetFilter();
}

/* Load preset-data.js once, then show the presets gallery and applied presets. */
function preparePresetData() {
  if (typeof PRESETS !== "undefined") {
    if (presetDataReady) return Promise.resolve();
    presetDataReady = true;
    appliedPresets = loadAppliedPresets();
    renderPresets();
    renderLibrary();
    return Promise.resolve();
  }
  return loadDataScript("preset").then(() => {
    if (presetDataReady) return;
    presetDataReady = true;
    appliedPresets = loadAppliedPresets();
    renderPresets();
    renderLibrary();
  }).catch((error) => {
    /* If the preset data cannot load, replace the skeletons so the section does not look stuck. */
    const grid = $("#presetGrid");
    const filters = $("#presetFilters");
    if (grid) {
      grid.innerHTML = `<div class="preset-empty presets-failed"><span class="preset-empty-icon" aria-hidden="true">${icon("bell")}</span><strong>Presets could not load</strong><p>Check your connection, then reload the page to try again.</p></div>`;
      grid.removeAttribute("aria-busy");
    }
    if (filters) filters.innerHTML = "";
    const count = $("[data-preset-count]");
    if (count) count.textContent = "Presets are not available right now.";
    throw error;
  });
}

function updatePresetUI(id) {
  const preset = presetById(id);
  if (!preset) return;
  const applied = appliedPresets.has(id);
  $$(`[data-preset="${id}"]`).forEach((card) => card.classList.toggle("is-applied", applied));
  $$(`[data-preset-apply="${id}"]`).forEach((button) => {
    button.classList.toggle("is-applied", applied);
    button.setAttribute("aria-pressed", String(applied));
    button.setAttribute("aria-label", `${applied ? "Remove preset" : "Apply preset"} ${preset.name}`);
    button.innerHTML = `${icon(applied ? "check" : "plus")}<span>${applied ? "Applied" : "Apply preset"}</span>`;
  });
}

function flashPresetButton(button, label) {
  if (!button) return;
  const span = button.querySelector("span") || button;
  const firstUse = button.querySelector("use");
  if (!button.dataset.presetLabel) {
    button.dataset.presetLabel = span.textContent;
    if (firstUse) button.dataset.presetIcon = firstUse.getAttribute("href") || "";
  }
  span.textContent = label;
  if (firstUse) firstUse.setAttribute("href", "#i-check");
  button.classList.remove("is-flashing");
  void button.offsetWidth;
  button.classList.add("is-flashing");
  window.clearTimeout(button._presetFlashTimer);
  button._presetFlashTimer = window.setTimeout(() => {
    span.textContent = button.dataset.presetLabel;
    const use = button.querySelector("use");
    if (use && button.dataset.presetIcon) use.setAttribute("href", button.dataset.presetIcon);
    button.classList.remove("is-flashing");
  }, 1600);
}

/* Swap a button's icon and label to a check mark for a moment, then put it back. */
function flashButtonCopied(button, label = "Copied") {
  if (!button) return;
  if (!button.dataset.copyHtml) button.dataset.copyHtml = button.innerHTML;
  button.innerHTML = `${icon("check")}<span>${escapeHTML(label)}</span>`;
  button.classList.remove("is-copied");
  void button.offsetWidth;
  button.classList.add("is-copied");
  window.clearTimeout(button._copyFlashTimer);
  button._copyFlashTimer = window.setTimeout(() => {
    button.innerHTML = button.dataset.copyHtml;
    button.classList.remove("is-copied");
  }, 1600);
}

function setPresetStatus(message) {
  const status = $("[data-preset-status]");
  if (status) status.textContent = message;
}

async function copyPreset(preset, button) {
  const copied = await copyText(presetCopyText(preset));
  const macros = Boolean((preset.macros || []).length);
  if (!copied) {
    setPresetStatus("Could not copy the preset. Use Download JSON instead.");
    showToast("Could not copy. Use Download JSON to save the preset file.");
    return;
  }
  setPresetStatus(macros ? "Macros copied to clipboard." : "Preset config copied to clipboard.");
  showToast(macros ? "Macros copied to clipboard" : "Preset config copied to clipboard");
  flashPresetButton(button, "Copied");
}

async function downloadPreset(preset, button) {
  const filename = `teleforge-preset-${preset.id}.json`;
  try {
    await loadDataScript("detail").catch(() => {});
    const blob = new Blob([JSON.stringify(presetDownloadData(preset), null, 2) + "\n"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noopener";
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    setPresetStatus(`Downloaded ${filename}.`);
    showToast(`Preset file downloaded: ${filename}`);
    flashPresetButton(button, "Saved");
  } catch (error) {
    setPresetStatus("Could not make the preset file. Try again.");
    showToast("Could not make the preset file. Try again.");
  }
}

function removePreset(id) {
  const preset = presetById(id);
  if (!preset) return;
  appliedPresets.delete(id);
  saveAppliedPresets();
  updatePresetUI(id);
  renderLibrary();
  setPresetStatus(`${preset.name} removed from your applied presets. Its extensions stay in My extensions.`);
  showToast("Preset removed. Its extensions stay in My extensions.");
}

async function finishPresetApply(preset, missing) {
  const names = missing.map((id) => (presetExtension(id) || { name: id }).name);
  let addedText = "";
  if (missing.length === 1) addedText = ` ${names[0]} was added to My extensions.`;
  else if (missing.length > 1) addedText = ` ${names.length} extensions were added to My extensions.`;
  else if (preset.extensions.length) addedText = " Its extensions were already in My extensions.";
  if ((preset.macros || []).length) {
    const copied = await copyText(presetCopyText(preset));
    if (copied) {
      setPresetStatus(`${preset.name} applied.${addedText} Macros copied to your clipboard.`);
      showToast(`${preset.name} applied and macros copied.`);
    } else {
      setPresetStatus(`${preset.name} applied.${addedText} Press Copy macros to copy the pack.`);
      showToast(`${preset.name} applied. Copy macros from the card.`);
    }
    return;
  }
  setPresetStatus(`${preset.name} applied.${addedText}`);
  showToast(`${preset.name} applied.${addedText}`);
}

async function applyPreset(preset) {
  if (presetBusy.has(preset.id)) return;
  if (appliedPresets.has(preset.id)) {
    removePreset(preset.id);
    return;
  }
  const missing = preset.extensions.filter((id) => !state.added.has(id));
  const stamp = Date.now();
  missing.forEach((id, index) => {
    state.added.add(id);
    addedAt[id] = stamp - index;
  });
  appliedPresets.add(preset.id);
  saveAppliedPresets();
  syncAddedUI();
  updatePresetUI(preset.id);
  renderLibrary();

  if (missing.length && currentUser && backend.available) {
    presetBusy.add(preset.id);
    try {
      const data = await apiFetch("me/saved/merge", { method: "POST", body: { items: missing.map((id) => ({ id, addedAt: addedAt[id] })) } });
      if (data && Array.isArray(data.saved)) applySaved(data.saved);
      pushLiveEvent(`You applied <strong>${escapeHTML(preset.name)}</strong>`);
      await finishPresetApply(preset, missing);
    } catch (error) {
      if (error.status === 401) {
        handleSessionLost();
        markGuestSaved();
        pushLiveEvent(`You applied <strong>${escapeHTML(preset.name)}</strong>`);
        await finishPresetApply(preset, missing);
        return;
      }
      missing.forEach((id) => {
        state.added.delete(id);
        delete addedAt[id];
      });
      appliedPresets.delete(preset.id);
      saveAppliedPresets();
      syncAddedUI();
      updatePresetUI(preset.id);
      renderLibrary();
      const message = error.message || "Could not apply the preset. Try again.";
      setPresetStatus(`Could not apply ${preset.name}. ${message}`);
      showToast(message);
    } finally {
      presetBusy.delete(preset.id);
    }
    return;
  }

  if (missing.length) {
    markGuestSaved();
    pushLiveEvent(`You applied <strong>${escapeHTML(preset.name)}</strong>`);
  }
  await finishPresetApply(preset, missing);
}

function wirePresets() {
  appliedPresets = loadAppliedPresets();
  const findSearch = (event) => (event.target instanceof Element ? event.target.closest("[data-preset-search]") : null);
  document.addEventListener("input", (event) => {
    if (!findSearch(event)) return;
    presetQuery = event.target.value.trim().toLowerCase();
    applyPresetFilter();
    preparePresetData().catch(() => {});
  });
  document.addEventListener("keydown", (event) => {
    const input = findSearch(event);
    if (input && event.key === "Escape" && input.value) {
      event.preventDefault();
      input.value = "";
      presetQuery = "";
      applyPresetFilter();
    }
  });
  if (typeof PRESETS !== "undefined") {
    preparePresetData();
    return;
  }
  if (window.location.hash === "#presets") preparePresetData().catch(() => {});
  const section = $("#presets");
  if (!section) return;
  if ("IntersectionObserver" in window) {
    presetObserver = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      if (presetObserver) {
        presetObserver.disconnect();
        presetObserver = null;
      }
      preparePresetData().catch(() => {});
    }, { rootMargin: "400px 0px" });
    presetObserver.observe(section);
  } else {
    /* Older browsers: load soon after the page settles. */
    window.setTimeout(() => preparePresetData().catch(() => {}), 3000);
  }
}

/* ---------- Settings backup, keyboard shortcuts, and cloud sync ---------- */
const SHORTCUTS_KEY = "telestore:shortcuts:v1";
const BACKUP_FORMAT = "telestore-backup";
const BACKUP_FORMAT_VERSION = 1;
const BACKUP_MAX_FILE = 64 * 1024;
const BACKUP_RECENT_KEY = "telestore:recentsearches:v1";
const BACKUP_RECENT_OFF_KEY = "telestore:recentsearchesoff:v1";
const BACKUP_RECENT_MAX = 5;
const SHORTCUT_DEFS = [
  { id: "focus-search", label: "Focus store search", description: "Jump to the search box on the home page.", defaultKey: "/", icon: "search" },
  { id: "open-library", label: "Open My extensions", description: "Open your saved extensions list.", defaultKey: "Alt+L", icon: "grid" },
  { id: "toggle-theme", label: "Switch light or dark theme", description: "Flip between the light and dark look.", defaultKey: "Alt+T", icon: "moon" },
  { id: "open-presets", label: "Go to presets gallery", description: "Jump to the use-case presets on the home page.", defaultKey: "Alt+P", icon: "sparkles" },
  { id: "open-backup", label: "Open Backup & sync", description: "Open this window from anywhere in the store.", defaultKey: "Alt+B", icon: "download" },
  { id: "open-setup", label: "Open bot setup wizard", description: "Open the guided bot setup steps.", defaultKey: "Alt+W", icon: "bolt" }
];
let shortcutOverrides = {};
let backupInclude = { theme: true, shortcuts: true, rules: true, extensions: true, searches: true };
let backupPreview = null;
let backupCloud = { loading: false, loaded: false, exists: false, updatedAt: "", backup: null, error: "" };
let backupCloudBusy = false;
let backupImportBusy = false;

function shortcutDef(id) {
  return SHORTCUT_DEFS.find((def) => def.id === id) || null;
}

function loadShortcutOverrides() {
  const raw = readJSON(SHORTCUTS_KEY, {});
  const clean = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return clean;
  SHORTCUT_DEFS.forEach((def) => {
    if (!Object.prototype.hasOwnProperty.call(raw, def.id)) return;
    const value = raw[def.id];
    if (typeof value === "string" && value.length <= 60) clean[def.id] = value;
  });
  return clean;
}

function saveShortcutOverrides() {
  writeJSON(SHORTCUTS_KEY, shortcutOverrides);
}

function shortcutMap() {
  const map = {};
  SHORTCUT_DEFS.forEach((def) => {
    map[def.id] = Object.prototype.hasOwnProperty.call(shortcutOverrides, def.id) ? shortcutOverrides[def.id] : def.defaultKey;
  });
  return map;
}

function shortcutParts(combo) {
  const parts = String(combo || "").split("+");
  return { mods: parts.slice(0, -1), key: parts[parts.length - 1] || "" };
}

function shortcutValidFor(actionId, combo) {
  if (!combo) return true;
  if (combo === "/") return actionId === "focus-search";
  const { mods, key } = shortcutParts(combo);
  if (!key || key.length > 12) return false;
  if (!mods.length || mods.length > 4) return false;
  if (!mods.every((mod) => ["Alt", "Ctrl", "Cmd", "Shift"].includes(mod))) return false;
  if (!mods.some((mod) => mod === "Alt" || mod === "Ctrl" || mod === "Cmd")) return false;
  return new Set(mods).size === mods.length;
}

function shortcutComboFromEvent(event) {
  const modKeys = ["Alt", "Control", "Meta", "Shift"];
  if (!event.key || modKeys.includes(event.key)) return null;
  const mods = [];
  if (event.altKey) mods.push("Alt");
  if (event.ctrlKey) mods.push("Ctrl");
  if (event.metaKey) mods.push("Cmd");
  if (event.shiftKey) mods.push("Shift");
  let key = event.key === " " ? "Space" : event.key;
  if (key.length === 1) key = key.toUpperCase();
  return { combo: [...mods, key].join("+"), mods, key };
}

function renderShortcutRows() {
  const list = $("[data-shortcut-list]");
  if (!list) return;
  const map = shortcutMap();
  list.innerHTML = SHORTCUT_DEFS.map((def) => {
    const combo = map[def.id] || "";
    return `<li class="shortcut-row" data-shortcut-row="${escapeHTML(def.id)}">
      <span class="shortcut-icon" aria-hidden="true">${icon(def.icon)}</span>
      <span class="shortcut-copy"><strong>${escapeHTML(def.label)}</strong><small>${escapeHTML(def.description)}</small></span>
      <span class="shortcut-controls">
        <input class="shortcut-input" type="text" readonly value="${escapeHTML(combo)}" placeholder="Not set" data-shortcut-input="${escapeHTML(def.id)}" aria-label="Shortcut for ${escapeHTML(def.label)}" title="Click, then press the keys you want">
        <button class="shortcut-clear" type="button" data-shortcut-clear="${escapeHTML(def.id)}" aria-label="Clear shortcut for ${escapeHTML(def.label)}" ${combo ? "" : "disabled"}>Clear</button>
      </span>
    </li>`;
  }).join("");
}

function setShortcutError(message) {
  const error = $("[data-shortcut-error]");
  if (!error) return;
  error.textContent = message || "";
  error.hidden = !message;
}

function commitShortcut(actionId, combo) {
  const def = shortcutDef(actionId);
  if (!def) return false;
  if (combo && !shortcutValidFor(actionId, combo)) {
    setShortcutError("Use Alt, Ctrl, or Cmd with a key (for example Alt+L). Only Focus store search can use /.");
    return false;
  }
  const map = shortcutMap();
  const conflict = combo
    ? SHORTCUT_DEFS.find((item) => item.id !== actionId && map[item.id] && map[item.id].toLowerCase() === combo.toLowerCase())
    : null;
  if (conflict) {
    setShortcutError(`${combo} is already used by "${conflict.label}". Pick other keys or clear that shortcut first.`);
    return false;
  }
  if (combo === def.defaultKey) delete shortcutOverrides[actionId];
  else shortcutOverrides[actionId] = combo;
  saveShortcutOverrides();
  renderShortcutRows();
  setShortcutError("");
  renderBackupInclude();
  setBackupStatus(combo ? `Shortcut saved: ${def.label} is ${combo}.` : `Shortcut cleared: ${def.label} is not set.`);
  return true;
}

function resetShortcuts() {
  shortcutOverrides = {};
  saveShortcutOverrides();
  renderShortcutRows();
  setShortcutError("");
  renderBackupInclude();
  setBackupStatus("Keyboard shortcuts reset to their defaults.");
}

function beginShortcutRecording(input) {
  if (!input || input.dataset.recording === "1") return;
  input.dataset.previous = input.value;
  input.dataset.recording = "1";
  input.value = "Press keys…";
  input.classList.add("is-recording");
  setShortcutError("");
}

function cancelShortcutRecording(input) {
  if (!input || input.dataset.recording !== "1") return;
  input.value = input.dataset.previous || "";
  delete input.dataset.recording;
  delete input.dataset.previous;
  input.classList.remove("is-recording");
  setShortcutError("");
}

function handleShortcutInputKey(event, input) {
  if (input.dataset.recording !== "1") return;
  if (event.key === "Tab") {
    cancelShortcutRecording(input);
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  const actionId = input.dataset.shortcutInput || "";
  if (event.key === "Escape") {
    cancelShortcutRecording(input);
    return;
  }
  if (event.key === "Backspace" || event.key === "Delete") {
    commitShortcut(actionId, "");
    return;
  }
  if (["Alt", "Control", "Meta", "Shift"].includes(event.key)) {
    input.value = "Press keys…";
    return;
  }
  const recorded = shortcutComboFromEvent(event);
  if (!recorded) return;
  if (!commitShortcut(actionId, recorded.combo)) {
    input.dataset.recording = "1";
    input.value = "Press keys…";
  }
}

function runShortcutAction(actionId, event) {
  if (actionId === "focus-search") {
    if (event) event.preventDefault();
    closeMobileNav();
    const focusSearch = () => {
      const input = $("#searchInput");
      if (input) {
        input.focus();
        input.select();
      }
    };
    if (!homeView.hidden) {
      const browse = $("#browse");
      if (browse) browse.scrollIntoView({ block: "start", behavior: "auto" });
      focusSearch();
    } else {
      window.location.hash = "#browse";
      window.setTimeout(focusSearch, 120);
    }
    return;
  }
  if (actionId === "open-library") {
    if (event) event.preventDefault();
    openLibraryDialog();
    return;
  }
  if (actionId === "toggle-theme") {
    if (event) event.preventDefault();
    closeMobileNav();
    toggleTheme();
    return;
  }
  if (actionId === "open-presets") {
    if (event) event.preventDefault();
    closeMobileNav();
    preparePresetData().catch(() => {});
    const section = $("#presets");
    if (section && !homeView.hidden) {
      if (window.location.hash !== "#presets") window.location.hash = "#presets";
      section.scrollIntoView({ block: "start", behavior: "auto" });
      section.setAttribute("tabindex", "-1");
      section.focus({ preventScroll: true });
    } else {
      window.location.hash = "#presets";
    }
    return;
  }
  if (actionId === "open-backup") {
    if (event) event.preventDefault();
    openBackupDialog();
    return;
  }
  if (actionId === "open-setup") {
    if (event) event.preventDefault();
    openSetupDialog();
  }
}

function handleGlobalShortcut(event) {
  if (event.defaultPrevented || event.repeat) return;
  if (document.querySelector("dialog[open]")) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target && target.closest("input, textarea, select, [contenteditable='true'], [contenteditable='']")) return;
  const recorded = shortcutComboFromEvent(event);
  if (!recorded) return;
  if (!recorded.mods.length && recorded.combo !== "/") return;
  const map = shortcutMap();
  const action = SHORTCUT_DEFS.find((def) => map[def.id] && map[def.id].toLowerCase() === recorded.combo.toLowerCase());
  if (!action) return;
  runShortcutAction(action.id, event);
}

function currentThemeName() {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function backupThemeLabel(theme) {
  if (theme === "dark") return "Dark theme";
  if (theme === "light") return "Light theme";
  return "";
}

function backupPresetIds() {
  if (typeof PRESETS === "undefined") return Array.from(appliedPresets);
  return PRESETS.filter((preset) => appliedPresets.has(preset.id)).map((preset) => preset.id);
}

function backupPresetNames(ids) {
  return ids.map((id) => {
    const preset = typeof presetById === "function" ? presetById(id) : null;
    return preset ? preset.name : id;
  });
}

function backupExtensionIds() {
  return EXTENSIONS.filter((ext) => state.added.has(ext.id)).map((ext) => ext.id);
}

function backupExtensionNames(ids) {
  return ids.map((id) => {
    const ext = EXTENSIONS.find((item) => item.id === id);
    return ext ? ext.name : id;
  });
}

/* Recent searches and their on/off switch live in this browser (see app.js). The backup keeps both. */
function cleanRecentSearchTerm(value) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, 60);
}

function readRecentSearchesBackup() {
  let off = false;
  try {
    off = window.localStorage.getItem(BACKUP_RECENT_OFF_KEY) === "1";
  } catch (error) {
    off = false;
  }
  if (off) return { recent: [], off: true };
  const recent = [];
  try {
    const raw = JSON.parse(window.localStorage.getItem(BACKUP_RECENT_KEY) || "[]");
    if (Array.isArray(raw)) {
      raw.forEach((item) => {
        const term = typeof item === "string" ? cleanRecentSearchTerm(item) : "";
        if (!term || recent.length >= BACKUP_RECENT_MAX) return;
        if (recent.some((other) => other.toLowerCase() === term.toLowerCase())) return;
        recent.push(term);
      });
    }
  } catch (error) {
    /* A broken value means no saved searches. */
  }
  return { recent, off: false };
}

function countBoundShortcuts(shortcuts) {
  return Object.values(shortcuts || {}).filter((combo) => typeof combo === "string" && combo).length;
}

function collectBackup(include) {
  const chosen = include || backupInclude;
  const backup = { format: BACKUP_FORMAT, formatVersion: BACKUP_FORMAT_VERSION, exportedAt: new Date().toISOString() };
  if (chosen.theme) backup.theme = currentThemeName();
  if (chosen.shortcuts) backup.shortcuts = shortcutMap();
  if (chosen.rules) backup.rules = { presets: backupPresetIds() };
  if (chosen.extensions) backup.library = { extensions: backupExtensionIds() };
  if (chosen.searches) backup.searches = readRecentSearchesBackup();
  return backup;
}

function describeBackup(backup) {
  if (!backup) return "No sections";
  const bits = [];
  if (backup.theme) bits.push(backupThemeLabel(backup.theme));
  if (backup.shortcuts) {
    const count = countBoundShortcuts(backup.shortcuts);
    bits.push(`${count} shortcut${count === 1 ? "" : "s"}`);
  }
  if (backup.rules && Array.isArray(backup.rules.presets)) {
    const count = backup.rules.presets.length;
    bits.push(`${count} rule${count === 1 ? "" : "s"}`);
  }
  if (backup.library && Array.isArray(backup.library.extensions)) {
    const count = backup.library.extensions.length;
    bits.push(`${count} extension${count === 1 ? "" : "s"}`);
  }
  if (backup.searches && typeof backup.searches === "object") {
    if (backup.searches.off === true) bits.push("recent searches off");
    else {
      const count = Array.isArray(backup.searches.recent) ? backup.searches.recent.length : 0;
      bits.push(`${count} recent search${count === 1 ? "" : "es"}`);
    }
  }
  return bits.join(" · ") || "No sections";
}

function formatBackupDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "just now";
  try {
    return date.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  } catch (error) {
    return date.toISOString();
  }
}

function setBackupError(message) {
  const error = $("[data-backup-error]");
  if (!error) return;
  error.textContent = message || "";
  error.hidden = !message;
}

function setBackupStatus(message) {
  const status = $("[data-backup-status]");
  if (status) status.textContent = message || "";
}

function renderBackupInclude() {
  $$("[data-backup-include]").forEach((box) => {
    const key = box.dataset.backupInclude;
    if (key in backupInclude) box.checked = Boolean(backupInclude[key]);
  });
  const theme = $('[data-backup-summary="theme"]');
  if (theme) theme.textContent = backupThemeLabel(currentThemeName());
  const shortcuts = $('[data-backup-summary="shortcuts"]');
  if (shortcuts) {
    const bound = countBoundShortcuts(shortcutMap());
    const custom = Object.keys(shortcutOverrides).length;
    shortcuts.textContent = `${bound} active${custom ? ` · ${custom} custom` : ""}`;
  }
  const rules = $('[data-backup-summary="rules"]');
  if (rules) {
    const ids = backupPresetIds();
    rules.textContent = ids.length ? `${ids.length} applied: ${backupPresetNames(ids).join(", ")}` : "No applied presets";
  }
  const extensions = $('[data-backup-summary="extensions"]');
  if (extensions) {
    const ids = backupExtensionIds();
    extensions.textContent = ids.length ? `${ids.length} saved: ${backupExtensionNames(ids).join(", ")}` : "0 saved";
  }
  const searches = $('[data-backup-summary="searches"]');
  if (searches) {
    const info = readRecentSearchesBackup();
    searches.textContent = info.off ? "Off in this browser" : info.recent.length ? `${info.recent.length} saved: ${info.recent.join(", ")}` : "None saved yet";
  }
}

function renderBackupCloud() {
  const box = $("#backupCloud");
  if (!box) return;
  if (!backend.available) {
    box.innerHTML = `<span class="backup-cloud-icon" aria-hidden="true">${icon("monitor")}</span><div class="backup-cloud-copy"><strong>Backup files work on this copy</strong><span>Cloud sync needs the TeleForge server. Use the JSON export and import below.</span></div>`;
    return;
  }
  if (!currentUser) {
    box.innerHTML = `<span class="backup-cloud-icon" aria-hidden="true">${icon("loop")}</span><div class="backup-cloud-copy"><strong>Cloud sync</strong><span>Sign in to save this setup to your TeleForge account and restore it on another machine. As a guest, use the JSON backup below.</span></div><button class="btn btn--light backup-cloud-btn" type="button" data-backup-signin>Sign in to sync</button>`;
    return;
  }
  const name = escapeHTML(currentUser.name || "your account");
  let copy;
  if (backupCloud.loading) copy = `<span>Checking your cloud backup for <strong>${name}</strong>…</span>`;
  else if (backupCloud.error) copy = `<span>${escapeHTML(backupCloud.error)}</span>`;
  else if (backupCloud.exists) copy = `<span>Signed in as <strong>${name}</strong>. Last saved ${escapeHTML(formatBackupDate(backupCloud.updatedAt))} · ${escapeHTML(describeBackup(backupCloud.backup))}.</span>`;
  else if (backupCloud.loaded) copy = `<span>Signed in as <strong>${name}</strong>. No cloud backup yet. Save this setup to use it on another machine.</span>`;
  else copy = `<span>Signed in as <strong>${name}</strong>.</span>`;
  const busy = backupCloudBusy || backupCloud.loading ? "disabled" : "";
  const actions = `<div class="backup-cloud-actions">
    <button class="btn btn--primary backup-cloud-btn" type="button" data-backup-cloud-save ${busy}>${icon("loop")}<span>${backupCloudBusy ? "Saving…" : "Save to cloud"}</span></button>
    <button class="btn btn--light backup-cloud-btn" type="button" data-backup-cloud-restore ${busy || !backupCloud.exists ? "disabled" : ""}>${icon("download")}<span>Restore from cloud</span></button>
    ${backupCloud.error ? `<button class="btn btn--light backup-cloud-btn" type="button" data-backup-cloud-retry ${busy}>Try again</button>` : ""}
  </div>`;
  box.innerHTML = `<span class="backup-cloud-icon" aria-hidden="true">${icon("loop")}</span><div class="backup-cloud-copy"><strong>Cloud sync</strong>${copy}</div>${actions}`;
}

function validateBackup(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "This backup is not valid JSON for TeleForge." };
  }
  if (raw.format !== BACKUP_FORMAT || raw.formatVersion !== BACKUP_FORMAT_VERSION) {
    return { ok: false, error: "This is not a TeleForge backup. Choose a backup made in TeleForge." };
  }
  const clean = { format: BACKUP_FORMAT, formatVersion: BACKUP_FORMAT_VERSION };
  const skipped = { shortcuts: 0, rules: 0, extensions: 0, searches: 0 };
  const present = [];
  if (raw.exportedAt !== undefined) {
    const time = typeof raw.exportedAt === "string" ? Date.parse(raw.exportedAt) : NaN;
    if (Number.isFinite(time)) clean.exportedAt = new Date(time).toISOString();
  }
  if (raw.theme !== undefined) {
    if (raw.theme !== "light" && raw.theme !== "dark") {
      return { ok: false, error: "The theme in this backup must be \"light\" or \"dark\"." };
    }
    clean.theme = raw.theme;
    present.push("theme");
  }
  if (raw.shortcuts !== undefined) {
    if (!raw.shortcuts || typeof raw.shortcuts !== "object" || Array.isArray(raw.shortcuts)) {
      return { ok: false, error: "The shortcuts section in this backup is not valid." };
    }
    const shortcuts = {};
    const used = new Map();
    for (const [key, combo] of Object.entries(raw.shortcuts)) {
      const def = shortcutDef(key);
      if (!def) {
        skipped.shortcuts += 1;
        continue;
      }
      if (typeof combo !== "string" || combo.length > 60) {
        return { ok: false, error: `The shortcut for "${def.label}" is not valid.` };
      }
      const value = combo.trim();
      if (value && !shortcutValidFor(key, value)) {
        return { ok: false, error: `The shortcut for "${def.label}" is not valid: "${value}". Use Alt, Ctrl, or Cmd with a key.` };
      }
      if (value) {
        const lower = value.toLowerCase();
        if (used.has(lower)) {
          return { ok: false, error: `The shortcut "${value}" is used for two actions in this backup.` };
        }
        used.set(lower, key);
      }
      shortcuts[key] = value;
    }
    clean.shortcuts = shortcuts;
    present.push("shortcuts");
  }
  if (raw.rules !== undefined) {
    if (!raw.rules || typeof raw.rules !== "object" || Array.isArray(raw.rules) || !Array.isArray(raw.rules.presets)) {
      return { ok: false, error: "The rules section in this backup is not valid." };
    }
    const presets = [];
    raw.rules.presets.forEach((id) => {
      if (typeof id !== "string" || typeof presetById !== "function" || !presetById(id)) {
        skipped.rules += 1;
        return;
      }
      if (!presets.includes(id)) presets.push(id);
    });
    clean.rules = { presets };
    present.push("rules");
  }
  if (raw.library !== undefined) {
    if (!raw.library || typeof raw.library !== "object" || Array.isArray(raw.library) || !Array.isArray(raw.library.extensions)) {
      return { ok: false, error: "The saved extensions section in this backup is not valid." };
    }
    const extensions = [];
    raw.library.extensions.forEach((id) => {
      if (typeof id !== "string" || !EXTENSIONS.some((ext) => ext.id === id)) {
        skipped.extensions += 1;
        return;
      }
      if (!extensions.includes(id)) extensions.push(id);
    });
    clean.library = { extensions };
    present.push("extensions");
  }
  if (raw.searches !== undefined) {
    if (!raw.searches || typeof raw.searches !== "object" || Array.isArray(raw.searches)) {
      return { ok: false, error: "The recent searches section in this backup is not valid." };
    }
    if (raw.searches.recent !== undefined && !Array.isArray(raw.searches.recent)) {
      return { ok: false, error: "The recent searches section in this backup is not valid." };
    }
    if (raw.searches.off !== undefined && typeof raw.searches.off !== "boolean") {
      return { ok: false, error: "The recent searches section in this backup is not valid." };
    }
    const off = raw.searches.off === true;
    const recent = [];
    (raw.searches.recent || []).forEach((item) => {
      const term = typeof item === "string" ? cleanRecentSearchTerm(item) : "";
      if (!term) {
        skipped.searches += 1;
        return;
      }
      if (recent.length >= BACKUP_RECENT_MAX) return;
      if (recent.some((other) => other.toLowerCase() === term.toLowerCase())) return;
      recent.push(term);
    });
    clean.searches = { recent: off ? [] : recent, off };
    present.push("searches");
  }
  if (!present.length) {
    return { ok: false, error: "This backup has no theme, shortcuts, rules, saved extensions, or recent searches." };
  }
  const skippedBits = [];
  if (skipped.shortcuts) skippedBits.push(`${skipped.shortcuts} unknown shortcut${skipped.shortcuts === 1 ? "" : "s"}`);
  if (skipped.rules) skippedBits.push(`${skipped.rules} unknown rule${skipped.rules === 1 ? "" : "s"}`);
  if (skipped.extensions) skippedBits.push(`${skipped.extensions} unknown extension${skipped.extensions === 1 ? "" : "s"}`);
  if (skipped.searches) skippedBits.push(`${skipped.searches} empty search entr${skipped.searches === 1 ? "y" : "ies"}`);
  return {
    ok: true,
    backup: clean,
    skipped,
    present,
    note: skippedBits.length ? `Skipped ${skippedBits.join(", ")} from another version.` : ""
  };
}

function renderBackupPreview() {
  const box = $("[data-backup-preview]");
  const modes = $("[data-backup-modes]");
  const importBtn = $("[data-backup-import]");
  if (!backupPreview) {
    if (box) {
      box.hidden = true;
      box.innerHTML = "";
    }
    if (modes) modes.hidden = true;
    if (importBtn) importBtn.disabled = true;
    return;
  }
  const b = backupPreview.backup;
  const rows = [];
  if (b.theme) rows.push(`<li><strong>Theme</strong><span>${escapeHTML(backupThemeLabel(b.theme))}</span></li>`);
  if (b.shortcuts) {
    const bound = countBoundShortcuts(b.shortcuts);
    const custom = Object.entries(b.shortcuts).filter(([id, combo]) => {
      const def = shortcutDef(id);
      return def && combo !== def.defaultKey;
    }).length;
    rows.push(`<li><strong>Keyboard shortcuts</strong><span>${bound} set${custom ? ` · ${custom} custom` : ""}</span></li>`);
  }
  if (b.rules) {
    const names = backupPresetNames(b.rules.presets);
    rows.push(`<li><strong>Rules</strong><span>${names.length ? `${names.length} applied preset${names.length === 1 ? "" : "s"}: ${escapeHTML(names.join(", "))}` : "No applied presets"}</span></li>`);
  }
  if (b.library) {
    const names = backupExtensionNames(b.library.extensions);
    rows.push(`<li><strong>Saved extensions</strong><span>${names.length ? `${names.length} saved: ${escapeHTML(names.join(", "))}` : "No saved extensions"}</span></li>`);
  }
  if (b.searches) {
    const list = b.searches.recent || [];
    const text = b.searches.off === true
      ? "Off in this browser (new searches are not saved)"
      : list.length ? `${list.length} saved: ${escapeHTML(list.join(", "))}` : "No recent searches (turns them on)";
    rows.push(`<li><strong>Recent searches</strong><span>${text}</span></li>`);
  }
  box.innerHTML = `<strong>Backup check passed</strong><p>${escapeHTML(describeBackup(b))}${b.exportedAt ? ` · exported ${escapeHTML(formatBackupDate(b.exportedAt))}` : ""}</p><ul>${rows.join("")}</ul>${backupPreview.note ? `<p class="backup-preview-note">${escapeHTML(backupPreview.note)}</p>` : ""}`;
  box.hidden = false;
  if (modes) modes.hidden = false;
  if (importBtn) importBtn.disabled = backupImportBusy;
}

function clearBackupPreview(statusMessage) {
  backupPreview = null;
  renderBackupPreview();
  setBackupError("");
  if (statusMessage) setBackupStatus(statusMessage);
}

async function checkBackupText(text) {
  const value = String(text || "").trim();
  if (!value) {
    setBackupError("Choose a backup file or paste backup JSON first.");
    return false;
  }
  if (value.length > BACKUP_MAX_FILE) {
    setBackupError("This backup is too large. Use a file under 64 KB.");
    return false;
  }
  let raw;
  try {
    raw = JSON.parse(value);
  } catch (error) {
    backupPreview = null;
    renderBackupPreview();
    setBackupError("This is not valid JSON. Check that you copied or chose the whole TeleForge backup file.");
    setBackupStatus("");
    return false;
  }
  await preparePresetData().catch(() => {});
  const result = validateBackup(raw);
  if (!result.ok) {
    backupPreview = null;
    renderBackupPreview();
    setBackupError(result.error);
    setBackupStatus("");
    return false;
  }
  backupPreview = result;
  setBackupError("");
  renderBackupPreview();
  setBackupStatus("Backup checked. Review the summary, pick Merge or Replace, then press Import backup.");
  return true;
}

async function handleBackupFile(input) {
  const file = input.files && input.files[0];
  if (!file) return;
  if (file.size > BACKUP_MAX_FILE) {
    input.value = "";
    clearBackupPreview("");
    setBackupError("This file is too large. Use a backup file under 64 KB.");
    return;
  }
  try {
    const text = await file.text();
    const area = $("[data-backup-text]");
    if (area) area.value = text;
    await checkBackupText(text);
  } catch (error) {
    setBackupError("Could not read that file. Try again.");
  } finally {
    input.value = "";
  }
}

function selectedBackupMode() {
  const checked = document.querySelector("[data-backup-mode]:checked");
  return checked && checked.value === "replace" ? "replace" : "merge";
}

function applyShortcutBackup(shortcuts, mode) {
  const base = mode === "replace" ? {} : { ...shortcutOverrides };
  SHORTCUT_DEFS.forEach((def) => {
    if (!Object.prototype.hasOwnProperty.call(shortcuts, def.id)) return;
    const combo = shortcuts[def.id];
    if (combo === def.defaultKey) delete base[def.id];
    else base[def.id] = combo;
  });
  shortcutOverrides = base;
  saveShortcutOverrides();
  renderShortcutRows();
}

function applySearchesBackup(searches, mode) {
  const incoming = (Array.isArray(searches.recent) ? searches.recent : []).map(cleanRecentSearchTerm).filter(Boolean).slice(0, BACKUP_RECENT_MAX);
  const off = searches.off === true;
  let next = [];
  if (!off) {
    if (mode === "replace") {
      incoming.forEach((term) => {
        if (!next.some((other) => other.toLowerCase() === term.toLowerCase())) next.push(term);
      });
    } else {
      next = readRecentSearchesBackup().recent.slice();
      incoming.forEach((term) => {
        if (next.length >= BACKUP_RECENT_MAX) return;
        if (next.some((other) => other.toLowerCase() === term.toLowerCase())) return;
        next.push(term);
      });
    }
  }
  try {
    if (off) {
      window.localStorage.setItem(BACKUP_RECENT_OFF_KEY, "1");
      window.localStorage.removeItem(BACKUP_RECENT_KEY);
    } else {
      window.localStorage.removeItem(BACKUP_RECENT_OFF_KEY);
      if (next.length) window.localStorage.setItem(BACKUP_RECENT_KEY, JSON.stringify(next));
      else window.localStorage.removeItem(BACKUP_RECENT_KEY);
    }
  } catch (error) {
    /* Storage can be blocked; nothing else to do. */
  }
  return next;
}

async function applyLibraryBackup(ids, mode) {
  const targetIds = ids.filter((id) => EXTENSIONS.some((ext) => ext.id === id));
  const target = mode === "replace" ? new Set(targetIds) : new Set([...state.added, ...targetIds]);
  const adds = Array.from(target).filter((id) => !state.added.has(id));
  const removes = Array.from(state.added).filter((id) => !target.has(id));
  if (!adds.length && !removes.length) return;
  if (currentUser && backend.available) {
    try {
      if (adds.length) {
        const stamp = Date.now();
        await apiFetch("me/saved/merge", { method: "POST", body: { items: adds.map((id, index) => ({ id, addedAt: stamp - index })) } });
      }
      for (const id of removes) {
        await apiFetch(`me/saved/${encodeURIComponent(id)}`, { method: "DELETE" });
      }
      const fresh = await apiFetch("me");
      applyMe(fresh);
    } catch (error) {
      if (error.status === 401) handleSessionLost();
      try {
        applyMe(await apiFetch("me"));
      } catch (inner) {
        /* Keep the current list if the server cannot be reached. */
      }
      throw error;
    }
  } else {
    const stamp = Date.now();
    adds.forEach((id, index) => {
      state.added.add(id);
      addedAt[id] = stamp - index;
    });
    removes.forEach((id) => {
      state.added.delete(id);
      delete addedAt[id];
    });
    if (state.added.size) markGuestSaved();
    else clearGuestSaved();
    syncAddedUI();
  }
}

async function importBackupFromPreview() {
  if (!backupPreview || backupImportBusy) return;
  const mode = selectedBackupMode();
  const checked = validateBackup(backupPreview.backup);
  if (!checked.ok) {
    setBackupError(checked.error);
    return;
  }
  const b = checked.backup;
  if (b.rules) await preparePresetData().catch(() => {});
  backupImportBusy = true;
  setBackupError("");
  const importBtn = $("[data-backup-import]");
  if (importBtn) {
    importBtn.disabled = true;
    importBtn.classList.add("is-loading");
  }
  try {
    const done = [];
    if (b.theme) {
      applyTheme(b.theme);
      try {
        window.localStorage.setItem(THEME_KEY, b.theme);
      } catch (error) {
        /* The theme still applies for this visit. */
      }
      done.push("theme");
    }
    if (b.shortcuts) {
      applyShortcutBackup(b.shortcuts, mode);
      done.push("shortcuts");
    }
    if (b.rules) {
      if (mode === "replace") appliedPresets = new Set(b.rules.presets);
      else b.rules.presets.forEach((id) => appliedPresets.add(id));
      saveAppliedPresets();
      (typeof PRESETS !== "undefined" ? PRESETS : []).forEach((preset) => updatePresetUI(preset.id));
      renderLibrary();
      done.push("rules");
    }
    if (b.library) {
      await applyLibraryBackup(b.library.extensions, mode);
      done.push("saved extensions");
    }
    if (b.searches) {
      applySearchesBackup(b.searches, mode);
      done.push("recent searches");
    }
    renderBackupInclude();
    const message = done.length ? `Backup imported. Updated: ${done.join(", ")}.` : "Backup had nothing to change.";
    setBackupStatus(message);
    showToast("Backup imported.");
  } catch (error) {
    setBackupError(error.message || "Could not import the backup. Check your connection and try again.");
    setBackupStatus("Import did not finish.");
  } finally {
    backupImportBusy = false;
    if (importBtn) {
      importBtn.disabled = !backupPreview;
      importBtn.classList.remove("is-loading");
    }
  }
}

async function loadBackupCloudInfo() {
  if (!currentUser || !backend.available) {
    backupCloud = { loading: false, loaded: true, exists: false, updatedAt: "", backup: null, error: "" };
    renderBackupCloud();
    return;
  }
  backupCloud = { loading: true, loaded: false, exists: false, updatedAt: "", backup: null, error: "" };
  renderBackupCloud();
  try {
    const data = await apiFetch("me/sync");
    backupCloud = {
      loading: false,
      loaded: true,
      exists: Boolean(data && data.exists),
      updatedAt: (data && data.updatedAt) || "",
      backup: (data && data.backup) || null,
      error: ""
    };
  } catch (error) {
    if (error.status === 401) handleSessionLost();
    backupCloud = {
      loading: false,
      loaded: false,
      exists: false,
      updatedAt: "",
      backup: null,
      error: error.message || "Could not check the cloud backup. Try again."
    };
  }
  renderBackupCloud();
}

async function saveBackupToCloud(button) {
  if (!currentUser || !backend.available) {
    setBackupStatus("Sign in to save a cloud backup.");
    return;
  }
  if (backupCloudBusy) return;
  backupCloudBusy = true;
  setBackupError("");
  renderBackupCloud();
  try {
    await preparePresetData().catch(() => {});
    const backup = collectBackup({ theme: true, shortcuts: true, rules: true, extensions: true, searches: true });
    const data = await apiFetch("me/sync", { method: "PUT", body: { backup } });
    backupCloud = {
      loading: false,
      loaded: true,
      exists: true,
      updatedAt: (data && data.updatedAt) || new Date().toISOString(),
      backup: (data && data.backup) || backup,
      error: ""
    };
    setBackupStatus(`Cloud backup saved: ${describeBackup(backup)}.`);
    showToast("Settings saved to your account.");
  } catch (error) {
    if (error.status === 401) handleSessionLost();
    backupCloud.error = error.message || "Could not save to the cloud. Try again.";
    backupCloud.loaded = true;
    setBackupStatus(backupCloud.error);
    showToast(backupCloud.error);
  } finally {
    backupCloudBusy = false;
    renderBackupCloud();
    flashPresetButton(button, "Saved");
  }
}

async function restoreBackupFromCloud(button) {
  if (backupCloudBusy || backupCloud.loading) return;
  if (!backupCloud.exists || !backupCloud.backup) {
    setBackupError("There is no cloud backup to restore yet. Press Save to cloud first.");
    setBackupStatus("No cloud backup yet.");
    return;
  }
  const text = JSON.stringify(backupCloud.backup, null, 2);
  const area = $("[data-backup-text]");
  if (area) area.value = text;
  const replace = document.querySelector('[data-backup-mode][value="replace"]');
  if (replace) replace.checked = true;
  if (await checkBackupText(text)) {
    setBackupStatus("Cloud backup loaded. Check the summary, then press Import backup.");
    const modes = $("[data-backup-modes]");
    if (modes) modes.scrollIntoView({ block: "nearest" });
    flashPresetButton(button, "Loaded");
  }
}

async function downloadBackupFile(button) {
  await preparePresetData().catch(() => {});
  const backup = collectBackup();
  const filename = "teleforge-backup.json";
  try {
    const blob = new Blob([JSON.stringify(backup, null, 2) + "\n"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noopener";
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    setBackupStatus(`Downloaded ${filename}: ${describeBackup(backup)}.`);
    showToast(`Backup file downloaded: ${filename}`);
    flashPresetButton(button, "Saved");
  } catch (error) {
    setBackupError("Could not make the backup file. Try again.");
  }
}

async function copyBackupJSON(button) {
  await preparePresetData().catch(() => {});
  const backup = collectBackup();
  const ok = await copyText(JSON.stringify(backup, null, 2));
  if (ok) {
    setBackupStatus(`Copied backup JSON to the clipboard: ${describeBackup(backup)}.`);
    showToast("Backup JSON copied.");
    flashPresetButton(button, "Copied");
  } else {
    setBackupError("Could not copy the backup. Use Download backup JSON instead.");
  }
}

function resetBackupImport() {
  backupPreview = null;
  setBackupError("");
  const area = $("[data-backup-text]");
  if (area) area.value = "";
  const file = $("[data-backup-file]");
  if (file) file.value = "";
  const merge = document.querySelector('[data-backup-mode][value="merge"]');
  if (merge) merge.checked = true;
  renderBackupPreview();
  setBackupStatus("");
}

function cancelAllShortcutRecordings() {
  $$("[data-shortcut-input]").forEach((input) => {
    if (input.dataset.recording === "1") cancelShortcutRecording(input);
  });
}

function openBackupDialog() {
  const dialog = $("#backupDialog");
  if (!dialog) return;
  closeMobileNav();
  [libraryDialog, accountDialog, formDialog, adminDialog, aiReviewsDialog, setupDialog, $("#statusDialog"), $("#troubleshootDialog"), adminPanelDialog].forEach((item) => {
    if (item && item.open) item.close();
  });
  backupInclude = { theme: true, shortcuts: true, rules: true, extensions: true, searches: true };
  shortcutOverrides = loadShortcutOverrides();
  backupCloud = { loading: false, loaded: false, exists: false, updatedAt: "", backup: null, error: "" };
  backupCloudBusy = false;
  backupImportBusy = false;
  cancelAllShortcutRecordings();
  resetBackupImport();
  setShortcutError("");
  renderBackupInclude();
  renderShortcutRows();
  renderBackupCloud();
  preparePresetData().then(() => {
    if (dialog.open) renderBackupInclude();
  }).catch(() => {});
  openDialog(dialog);
  dialog.focus({ preventScroll: true });
  if (currentUser && backend.available) loadBackupCloudInfo();
}

function wireBackup() {
  const dialog = $("#backupDialog");
  if (!dialog) return;
  shortcutOverrides = loadShortcutOverrides();
  document.addEventListener("keydown", handleGlobalShortcut);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      dialog.close();
      return;
    }
    const input = event.target instanceof Element ? event.target.closest("[data-shortcut-input]") : null;
    if (input) beginShortcutRecording(input);
  });
  dialog.addEventListener("keydown", (event) => {
    const input = event.target instanceof Element ? event.target.closest("[data-shortcut-input]") : null;
    if (input) handleShortcutInputKey(event, input);
  }, true);
  dialog.addEventListener("focusout", (event) => {
    const input = event.target instanceof Element ? event.target.closest("[data-shortcut-input]") : null;
    if (input) cancelShortcutRecording(input);
  });
  dialog.addEventListener("change", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.matches("[data-backup-include]")) {
      const key = target.dataset.backupInclude;
      if (key in backupInclude) backupInclude[key] = target.checked;
      renderBackupInclude();
    } else if (target.matches("[data-backup-file]")) {
      handleBackupFile(target);
    }
  });
  dialog.addEventListener("input", (event) => {
    if (event.target instanceof Element && event.target.matches("[data-backup-text]")) {
      if (backupPreview) {
        backupPreview = null;
        renderBackupPreview();
      }
      setBackupError("");
      setBackupStatus("Text changed. Press Check backup to check it again.");
    }
  });
}

/* ---------- Compatibility and service status ---------- */
const STATUS_REFRESH_MS = 60 * 1000;
let statusData = null;
let statusLoading = false;
let statusError = "";
let statusFetchedAt = 0;
let statusRequest = null;
let statusPollTimer = null;

function statusEl(selector) {
  const dialog = $("#statusDialog");
  return dialog ? dialog.querySelector(selector) : null;
}

function formatStatusUptime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days) return `${days} day${days === 1 ? "" : "s"}, ${hours} hr`;
  if (hours) return `${hours} hr, ${minutes} min`;
  if (minutes) return `${minutes} min`;
  return `${total} sec`;
}

function formatStatusClock(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" });
}

function formatStatusDateTime(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleString("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function changelogEntries() {
  if (typeof CHANGELOGS === "undefined" || !CHANGELOGS || typeof CHANGELOGS !== "object") return [];
  return Object.keys(CHANGELOGS)
    .map((id) => ({ id, releases: Array.isArray(CHANGELOGS[id]) ? CHANGELOGS[id] : [] }))
    .filter((entry) => entry.releases.length > 0);
}

function listingName(id) {
  const ext = EXTENSIONS.find((item) => item.id === id);
  if (ext) return ext.name;
  return typeof DETAILS !== "undefined" && DETAILS[id] ? id : id;
}

function latestWebClientSupport(clientName) {
  const entries = changelogEntries();
  const rows = entries.map((entry) => {
    const latest = entry.releases[0] || {};
    const notes = Array.isArray(latest.web) ? latest.web.filter((note) => note && String(note.client || "") === clientName) : [];
    const note = notes[0] || null;
    const status = note ? (CHANGELOG_WEB_STATUS[note.status] ? note.status : "works") : "none";
    return { id: entry.id, name: listingName(entry.id), version: latest.version || "", date: latest.date || "", status, note };
  });
  const checked = rows.filter((row) => row.status !== "none");
  const okRows = checked.filter((row) => row.status === "works" || row.status === "fixed");
  const limitedRows = checked.filter((row) => row.status === "limited");
  const fixed = okRows.filter((row) => row.status === "fixed").length;
  const newest = checked.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)))[0] || null;
  const tone = !checked.length ? "muted" : limitedRows.length ? "warn" : "ok";
  const label = !checked.length ? "No data" : limitedRows.length ? "Limited" : "Supported";
  return { total: rows.length, checked: checked.length, ok: okRows.length, limitedRows, fixed, works: okRows.length - fixed, newest, tone, label };
}

function desktopWrapperSupport() {
  const entries = changelogEntries();
  const tested = [];
  let limited = 0;
  const desktopNote = /desktop client|desktop app|telegram desktop/i;
  entries.forEach((entry) => {
    let mentioned = false;
    entry.releases.forEach((release) => {
      const notes = Array.isArray(release.web) ? release.web : [];
      notes.forEach((note) => {
        if (!desktopNote.test(String(note.text || ""))) return;
        mentioned = true;
        if (note.status === "limited") limited += 1;
      });
      const changes = Array.isArray(release.changes) ? release.changes : [];
      if (changes.some((change) => desktopNote.test(String(change.text || "")))) mentioned = true;
    });
    if (mentioned) tested.push(listingName(entry.id));
  });
  return { total: entries.length, tested, limited };
}

function statusSummary() {
  if (!statusData) {
    if (statusLoading) {
      return { tone: "muted", label: "Checking status", title: "Checking service status.", text: "Contacting the server for live checks.", verdict: "Live checks are loading." };
    }
    if (statusError) {
      const serverExpected = backend.available || publishedLoadFailed;
      return {
        tone: serverExpected ? "bad" : "muted",
        label: serverExpected ? "Status issue" : "Static copy",
        title: serverExpected ? "Could not reach the TeleForge server." : "This page has no TeleForge server.",
        text: serverExpected ? "The status endpoint did not answer. The TeleForge server or your connection may be down." : "Live API and webhook checks are off in this static copy.",
        verdict: serverExpected
          ? "If the store also fails to load, the TeleForge server is down. If the store works, the status endpoint is blocked. Client support below still comes from the built-in release notes."
          : "Client support below still comes from the built-in release notes. Open the copy served by the TeleForge server to see live API and webhook checks."
      };
    }
    return { tone: "muted", label: "Checking status", title: "Checking service status.", text: "Contacting the server for live checks.", verdict: "Live checks are loading." };
  }
  const tg = statusData.telegram || {};
  const api = tg.api || {};
  const hook = tg.webhook || {};
  const handler = tg.handler || "off";
  if (!tg.tokenSet || handler === "off") {
    return {
      tone: "warn",
      label: "Bot off",
      title: "Server online. Bot is off.",
      text: "The TeleForge API answered, but this server has no Telegram bot token. Telegram API and webhook checks are off.",
      verdict: "This is a setup state, not an outage. Add TELEGRAM_BOT_TOKEN to turn on bot replies and live Telegram checks.",
      showSetup: true
    };
  }
  if (api.status === "rejected") {
    return {
      tone: "warn",
      label: "Bot token issue",
      title: "Telegram answered, but rejected the bot token.",
      text: api.error || "Telegram rejected the bot token.",
      verdict: "Telegram itself is up. A wrong, revoked, or placeholder bot token is a server setup issue, not an outage. Check TELEGRAM_BOT_TOKEN on the server, then restart it.",
      showSetup: true
    };
  }
  if (handler === "no-url") {
    return {
      tone: "warn",
      label: "Webhook not set",
      title: "Bot token is set, but no webhook URL is set.",
      text: "The bot cannot receive updates until the server has a public webhook URL or long polling is on.",
      verdict: "Set PUBLIC_URL or TELEGRAM_WEBHOOK_URL, or turn on long polling. This is a server setup issue, not an extension issue.",
      showSetup: true
    };
  }
  if (api.status === "unreachable") {
    return {
      tone: "bad",
      label: "Telegram issue",
      title: "Telegram API is not reachable.",
      text: api.error || "Telegram did not answer this server.",
      verdict: "Telegram did not answer this server. The issue is on Telegram’s side or in the server’s network, not in the extension. Try again in a moment."
    };
  }
  if (handler === "webhook") {
    if (hook.status === "missing") {
      return {
        tone: "bad",
        label: "Webhook issue",
        title: "No webhook is registered.",
        text: "Telegram has no webhook URL for this bot, so updates will not arrive.",
        verdict: "Telegram is reachable, but the webhook is not set. Bot replies will not arrive. This is a server setup issue.",
        showSetup: true
      };
    }
    if (hook.status === "mismatch") {
      return {
        tone: "bad",
        label: "Webhook issue",
        title: "The webhook URL does not match.",
        text: `Telegram sends updates to ${hook.url || "no URL"}. This server expects ${hook.configuredUrl || "no URL"}.`,
        verdict: "Telegram is reachable, but it sends updates to a different address. Bot replies will not arrive. This is a server setup issue.",
        showSetup: true
      };
    }
    if (hook.status === "unknown") {
      return {
        tone: "warn",
        label: "Webhook issue",
        title: "Could not check the webhook.",
        text: hook.lastError || "Could not get webhook info from Telegram.",
        verdict: "Telegram answered, but the webhook check failed. Bot replies may be delayed or missing. Open the setup wizard to check the webhook.",
        showSetup: true
      };
    }
    if (hook.status === "error") {
      return {
        tone: "warn",
        label: "Webhook issue",
        title: "Telegram reported a webhook delivery error.",
        text: `${hook.lastError || "Telegram could not deliver an update."}${hook.lastErrorAt ? ` Last error: ${formatStatusDateTime(hook.lastErrorAt)}.` : ""}`,
        verdict: "The webhook is registered, but the last delivery failed. Bot replies may be missing. This is a server or webhook issue, not the extension.",
        showSetup: true
      };
    }
    if (hook.status !== "registered") {
      return {
        tone: "warn",
        label: "Webhook issue",
        title: "The webhook needs a check.",
        text: "Telegram did not report a normal webhook state.",
        verdict: "Open the setup wizard to check the webhook address and secret.",
        showSetup: true
      };
    }
    return {
      tone: "ok",
      label: "Operational",
      title: "All systems are answering.",
      text: `Telegram API is reachable, and the webhook is registered with no reported errors.${tg.lastUpdateAt ? ` Last update received: ${formatStatusDateTime(tg.lastUpdateAt)}.` : ""}`,
      verdict: "Telegram and TeleForge are talking. If one extension fails while others work, the issue is likely in that extension. Check its changelog notes below."
    };
  }
  if (handler === "polling") {
    const poll = tg.polling || {};
    if (poll.lastError) {
      return {
        tone: "warn",
        label: "Polling issue",
        title: "Long polling had a problem.",
        text: poll.lastError,
        verdict: "Telegram answered, but the last update request failed. Bot replies may be delayed. This is a server or Telegram issue, not the extension."
      };
    }
    return {
      tone: "ok",
      label: "Operational",
      title: "All systems are answering.",
      text: `Telegram API is reachable, and long polling is active.${tg.lastUpdateAt ? ` Last update received: ${formatStatusDateTime(tg.lastUpdateAt)}.` : ""}`,
      verdict: "Telegram and TeleForge are talking. If one extension fails while others work, the issue is likely in that extension. Check its changelog notes below."
    };
  }
  return {
    tone: "warn",
    label: "Check details",
    title: "Some checks need a look.",
    text: "Open the live checks below for details.",
    verdict: "Use the live checks to find which side is not answering.",
    showSetup: true
  };
}

function statusVerdictHeading(summary) {
  if (!statusData) return statusLoading ? "Checking now" : "Live checks are off";
  if (summary.tone === "ok") return "No Telegram-side issue seen";
  if (summary.tone === "bad") return "A live check failed";
  if (summary.tone === "warn") return summary.showSetup ? "This needs setup" : "A check reported a warning";
  return "Limited live checks";
}

function statusCheckRow(iconName, label, tone, badge, text, meta) {
  return `
    <article class="status-check" data-tone="${tone}">
      <span class="status-check-icon" aria-hidden="true">${icon(iconName)}</span>
      <div class="status-check-copy">
        <div class="status-check-top"><span class="status-check-label">${escapeHTML(label)}</span><span class="status-badge status-badge--${tone}">${escapeHTML(badge)}</span></div>
        <p>${escapeHTML(text)}</p>
        ${meta ? `<small>${escapeHTML(meta)}</small>` : ""}
      </div>
    </article>`;
}

function statusLiveChecksHTML() {
  const rows = [];
  if (!statusData) {
    if (statusLoading) {
      rows.push(statusCheckRow("bolt", "TeleForge API", "muted", "Checking", "Waiting for the status endpoint to answer.", ""));
      rows.push(statusCheckRow("globe", "Telegram Bot API", "muted", "Waiting", "Telegram is checked after the TeleForge API answers.", ""));
      rows.push(statusCheckRow("send", "Webhook or polling", "muted", "Waiting", "The update path is checked with the Telegram API.", ""));
      rows.push(statusCheckRow("clock", "Last Telegram update", "muted", "Waiting", "No live answer yet.", ""));
    } else {
      const serverExpected = backend.available || publishedLoadFailed;
      rows.push(statusCheckRow("bolt", "TeleForge API", serverExpected ? "bad" : "muted", serverExpected ? "No answer" : "No server", serverExpected ? "The status endpoint did not answer. The server may be down." : "This static copy has no TeleForge API.", serverExpected ? "" : "Open the copy served by the TeleForge server for live checks."));
      rows.push(statusCheckRow("globe", "Telegram Bot API", "muted", "Not checked", "Telegram is checked by the TeleForge server.", ""));
      rows.push(statusCheckRow("send", "Webhook or polling", "muted", "Not checked", "The update path is checked by the TeleForge server.", ""));
      rows.push(statusCheckRow("clock", "Last Telegram update", "muted", "Not checked", "No Telegram updates reach this page.", ""));
    }
    return rows.join("");
  }
  const server = statusData.server || {};
  const tg = statusData.telegram || {};
  const api = tg.api || {};
  const hook = tg.webhook || {};
  const handler = tg.handler || "off";
  rows.push(statusCheckRow(
    "bolt",
    "TeleForge API",
    "ok",
    "Online",
    `The status endpoint answered. Server uptime: ${formatStatusUptime(server.uptimeSeconds)}.`,
    `Server started ${formatStatusDateTime(server.startedAt)}.`
  ));
  if (!tg.tokenSet) {
    rows.push(statusCheckRow("globe", "Telegram Bot API", "muted", "Not checked", "No bot token is set on this server, so live Telegram checks are off.", "This is a setup state, not an outage."));
  } else if (api.status === "reachable") {
    rows.push(statusCheckRow("globe", "Telegram Bot API", "ok", "Reachable", `Telegram Bot API answered${api.botUsername ? ` as @${api.botUsername}` : ""} in ${Number(api.latencyMs) || 0} ms.`, `Checked at ${formatStatusClock(tg.checkedAt)}.`));
  } else if (api.status === "rejected") {
    rows.push(statusCheckRow("globe", "Telegram Bot API", "warn", "Token rejected", api.error || "Telegram rejected the bot token.", "Telegram itself is reachable. Check TELEGRAM_BOT_TOKEN on the server, then restart it."));
  } else {
    rows.push(statusCheckRow("globe", "Telegram Bot API", "bad", "Unreachable", api.error || "Telegram did not answer this server.", "The problem is on Telegram’s side or in the server’s network."));
  }
  if (handler === "off") {
    rows.push(statusCheckRow("send", "Webhook or polling", "muted", "Not set up", "The bot is off. No webhook or polling is running.", ""));
  } else if (handler === "no-url") {
    rows.push(statusCheckRow("send", "Webhook or polling", "warn", "Not set up", "The token is set, but no webhook URL is configured.", "Set PUBLIC_URL or TELEGRAM_WEBHOOK_URL, or turn on long polling."));
  } else if (handler === "polling") {
    const poll = tg.polling || {};
    rows.push(statusCheckRow("send", "Webhook or polling", poll.lastError ? "warn" : "ok", "Long polling", `Long polling is active.${poll.lastPollAt ? ` Last poll answered at ${formatStatusClock(poll.lastPollAt)}.` : " No poll answer yet."}`, poll.lastError || ""));
  } else if (hook.status === "registered") {
    rows.push(statusCheckRow("send", "Webhook", "ok", "Registered", `Telegram reports the webhook at ${hook.url}. Pending updates: ${Number(hook.pending) || 0}.`, ""));
  } else if (hook.status === "error") {
    rows.push(statusCheckRow("send", "Webhook", "warn", "Last error", hook.lastError || "Telegram could not deliver an update.", `${hook.lastErrorAt ? `Last error: ${formatStatusDateTime(hook.lastErrorAt)}. ` : ""}Registered at ${hook.url}. Pending updates: ${Number(hook.pending) || 0}.`));
  } else if (hook.status === "mismatch") {
    rows.push(statusCheckRow("send", "Webhook", "bad", "URL mismatch", `Telegram has ${hook.url || "no URL"}; this server expects ${hook.configuredUrl || "no URL"}.`, "Telegram is reachable, so this is a server setup issue."));
  } else if (hook.status === "missing") {
    rows.push(statusCheckRow("send", "Webhook", "bad", "Not registered", "Telegram has no webhook URL for this bot.", "Telegram is reachable, so this is a server setup issue."));
  } else {
    rows.push(statusCheckRow("send", "Webhook", "warn", "Check failed", hook.lastError || "Could not get webhook info from Telegram.", ""));
  }
  if (tg.lastUpdateAt) {
    rows.push(statusCheckRow("clock", "Last Telegram update", "ok", "Received", `Last update received at ${formatStatusDateTime(tg.lastUpdateAt)}.`, "Counts only updates handled since this server started."));
  } else {
    rows.push(statusCheckRow("clock", "Last Telegram update", tg.tokenSet && handler !== "off" ? "muted" : "muted", "None yet", "No Telegram update has reached this server since it started.", "This is normal on a quiet bot or before the bot is set up."));
  }
  return rows.join("");
}

function statusWebCardHTML(clientName) {
  const info = latestWebClientSupport(clientName);
  const slug = clientName === "Telegram Web A" ? "web-a" : "web-k";
  let detail;
  if (!info.checked) {
    detail = "No built-in listing has a note for this client yet.";
  } else if (info.limitedRows.length) {
    const names = info.limitedRows.map((row) => `${row.name} ${row.version}`).join(", ");
    detail = `${info.ok} of ${info.checked} checked listings pass their newest note. ${info.limitedRows.length} limited: ${names}.`;
  } else {
    detail = `${info.ok} of ${info.checked} checked listings pass their newest ${clientName} note. ${info.works} work and ${info.fixed} got a fix in the newest release.`;
  }
  const meta = info.newest ? `Newest note: ${info.newest.name} ${info.newest.version} · ${publishedDateLabel(info.newest.date)}` : "No release note data.";
  return `
    <article class="status-client" data-client="${slug}" data-tone="${info.tone}" data-badge="${escapeHTML(info.label)}" data-pass="${info.ok}" data-checked="${info.checked}" data-limited="${info.limitedRows.length}">
      <div class="status-client-head">
        <span class="status-client-icon" aria-hidden="true">${icon("globe")}</span>
        <div class="status-client-name"><strong>${escapeHTML(clientName)}</strong><small>${clientName === "Telegram Web A" ? "web.telegram.org/a" : "web.telegram.org/k"}</small></div>
        <span class="status-badge status-badge--${info.tone}">${escapeHTML(info.label)}</span>
      </div>
      <p>${escapeHTML(detail)}</p>
      <small>${escapeHTML(meta)}</small>
    </article>`;
}

function statusDesktopRowsHTML() {
  const desk = desktopWrapperSupport();
  const webA = latestWebClientSupport("Telegram Web A");
  const webK = latestWebClientSupport("Telegram Web K");
  const webOk = webA.tone === "ok" && webK.tone === "ok";
  const webLimited = webA.tone === "warn" || webK.tone === "warn" || webA.tone === "ok" || webK.tone === "ok";
  const webTone = webOk ? "ok" : webLimited ? "warn" : "muted";
  const webLabel = webOk ? "Supported" : webLimited ? "Limited" : "No data";
  const desktopTone = !desk.tested.length ? "muted" : desk.limited ? "warn" : "ok";
  const desktopLabel = !desk.tested.length ? "No data" : desk.limited ? "Limited" : "Supported";
  const desktopText = desk.tested.length
    ? `The official app for Windows, macOS, and Linux. Release notes mention the desktop client for ${desk.tested.length} of ${desk.total} built-in listings${desk.limited ? `, including ${desk.limited} limited note${desk.limited === 1 ? "" : "s"}.` : ", with no limited desktop note."}`
    : "No built-in release note mentions the desktop client yet.";
  const rows = [
    { key: "desktop", iconName: "monitor", name: "Telegram Desktop", tone: desktopTone, badge: desktopLabel, text: desktopText, meta: desk.tested.length ? `Mentioned: ${desk.tested.join(", ")}.` : "" },
    { key: "web-wrapper", iconName: "globe", name: "Desktop browser wrappers", tone: webTone, badge: webLabel, text: "Desktop browser windows and installed web apps use Telegram Web A or Telegram Web K. Their current support is shown above.", meta: "" },
    { key: "third-party", iconName: "grid", name: "Third-party desktop wrappers", tone: "muted", badge: "Not verified", text: "TeleForge does not test third-party desktop wrappers. If cards, buttons, or links fail only in a wrapper, try Telegram Desktop or a browser to see if the wrapper is the cause.", meta: "" }
  ];
  return rows.map((row) => `
    <article class="status-desktop-row" data-wrapper="${row.key}" data-tone="${row.tone}" data-badge="${escapeHTML(row.badge)}">
      <span class="status-check-icon" aria-hidden="true">${icon(row.iconName)}</span>
      <div class="status-desktop-copy">
        <div class="status-check-top"><strong>${escapeHTML(row.name)}</strong><span class="status-badge status-badge--${row.tone}">${escapeHTML(row.badge)}</span></div>
        <p>${escapeHTML(row.text)}</p>
        ${row.meta ? `<small>${escapeHTML(row.meta)}</small>` : ""}
      </div>
    </article>`).join("");
}

/* ---------- Status history: last 24 hours ---------- */
function formatStatusBucket(iso, minutes) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const end = new Date(date.getTime() + (Number(minutes) || 60) * 60 * 1000);
  const time = (value) => value.toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hour12: false });
  const day = date.toLocaleDateString("en", { month: "short", day: "numeric" });
  return `${day}, ${time(date)}–${time(end)}`;
}

function statusHistoryBucketTone(counts, kind) {
  const ok = Number(counts.ok) || 0;
  if (kind === "api") {
    const fail = Number(counts.fail) || 0;
    if (!ok && !fail) return "empty";
    if (!fail) return "ok";
    return ok ? "warn" : "bad";
  }
  const warn = Number(counts.warn) || 0;
  const bad = Number(counts.bad) || 0;
  if (!ok && !warn && !bad) return "empty";
  if (bad && !ok && !warn) return "bad";
  if (bad || warn) return "warn";
  return "ok";
}

function uptimeRowHTML(key, label, kind, buckets, minutes) {
  let ok = 0;
  let problems = 0;
  let checked = 0;
  let problemHours = 0;
  const bars = buckets.map((bucket) => {
    const counts = (kind === "api" ? bucket.api : bucket.hook) || {};
    const tone = statusHistoryBucketTone(counts, kind);
    const good = Number(counts.ok) || 0;
    const issue = kind === "api" ? Number(counts.fail) || 0 : (Number(counts.warn) || 0) + (Number(counts.bad) || 0);
    ok += good;
    problems += issue;
    if (tone !== "empty") {
      checked += 1;
      if (tone !== "ok") problemHours += 1;
    }
    const detail = kind === "api"
      ? `${good} answered, ${issue} failed`
      : `${good} OK, ${Number(counts.warn) || 0} warning, ${Number(counts.bad) || 0} failed`;
    return `<span class="uptime-bar" data-tone="${tone}" title="${escapeHTML(`${formatStatusBucket(bucket.start, minutes)}: ${detail}`)}"></span>`;
  }).join("");
  const total = ok + problems;
  const passRate = total ? Math.round((ok / total) * 1000) / 10 : 0;
  let summary = "No checks recorded yet.";
  let tone = "empty";
  if (checked) {
    tone = problemHours ? (ok ? "warn" : "bad") : "ok";
    summary = problemHours
      ? `${problemHours} of ${checked} checked hours had a problem · ${passRate}% of ${total} checks passed`
      : `${checked} of ${buckets.length} hours checked · all ${total} checks passed`;
  }
  return `
    <div class="uptime-row" data-uptime="${key}" data-tone="${tone}">
      <div class="uptime-head"><strong>${escapeHTML(label)}</strong><span class="uptime-summary">${escapeHTML(summary)}</span></div>
      <div class="uptime-bars" role="img" aria-label="${escapeHTML(`${label}: ${summary}`)}">${bars}</div>
    </div>`;
}

function statusHistoryHTML() {
  if (!backend.available && !publishedLoadFailed) return `<p class="compat-note">The 24-hour history needs the TeleForge server. This static copy shows only the built-in release notes.</p>`;
  if (statusError && !statusData) return `<p class="compat-note">Could not load the 24-hour history. The TeleForge server did not answer.</p>`;
  if (!statusData) return `<p class="compat-note">Loading the 24-hour history…</p>`;
  const history = statusData.history;
  if (!history || !Array.isArray(history.buckets) || !history.buckets.length) return `<p class="compat-note">This server does not keep a history yet.</p>`;
  const buckets = history.buckets;
  const minutes = Number(history.bucketMinutes) || 60;
  const handler = statusData.telegram && statusData.telegram.handler ? statusData.telegram.handler : "off";
  const hookLabel = handler === "polling" ? "Long polling" : "Webhook";
  let note;
  if (handler === "off") note = "The bot is off on this server, so no live checks are recorded. Old bars stay until they age out after 24 hours.";
  else if (handler === "no-url") note = "No webhook URL is set on this server, so the webhook row has no checks.";
  else note = "A sample is saved on each real Telegram check: at most one every 20 seconds for the page's regular refresh, or every 5 seconds when someone presses Check again. Counts are kept for 24 hours.";
  return `
    <div class="uptime-rows">${uptimeRowHTML("api", "Telegram Bot API", "api", buckets, minutes)}${uptimeRowHTML("hook", hookLabel, "hook", buckets, minutes)}</div>
    <div class="uptime-axis" aria-hidden="true"><span>24 h ago</span><span>12 h ago</span><span>Now</span></div>
    <div class="uptime-legend" aria-hidden="true"><span data-tone="ok">Up</span><span data-tone="warn">Some problems</span><span data-tone="bad">Down</span><span data-tone="empty">No data</span></div>
    <p class="compat-note">${escapeHTML(note)}</p>`;
}

function renderStatusDialog() {
  const dialog = $("#statusDialog");
  if (!dialog) return;
  const summary = statusSummary();
  const overall = statusEl("[data-status-overall]");
  if (overall) {
    const probeAt = statusData && statusData.telegram ? statusData.telegram.checkedAt : "";
    const updated = statusData ? `Checked at ${formatStatusClock(probeAt || statusData.time)}` : statusLoading ? "Checking now…" : statusError ? "Live checks are off" : "Not checked";
    overall.dataset.tone = summary.tone;
    overall.innerHTML = `
      <span class="status-overall-dot${statusLoading ? " is-loading" : ""}" aria-hidden="true"></span>
      <div class="status-overall-copy">
        <strong>${escapeHTML(summary.title)}</strong>
        <p>${escapeHTML(summary.text)}</p>
        <small>${escapeHTML(updated)}</small>
      </div>`;
  }
  const live = statusEl("[data-status-live]");
  if (live) live.innerHTML = statusLiveChecksHTML();
  const history = statusEl("[data-status-history]");
  if (history) history.innerHTML = statusHistoryHTML();
  const verdict = statusEl("[data-status-verdict]");
  if (verdict) {
    const iconName = summary.tone === "ok" ? "check" : summary.tone === "bad" ? "bell" : summary.tone === "warn" ? "bolt" : "clock";
    verdict.dataset.tone = summary.tone;
    verdict.innerHTML = `
      <span class="status-verdict-icon" aria-hidden="true">${icon(iconName)}</span>
      <div>
        <strong>${escapeHTML(statusVerdictHeading(summary))}</strong>
        <p>${escapeHTML(summary.verdict)}</p>
      </div>`;
  }
  const actions = statusEl("[data-status-actions]");
  if (actions) actions.hidden = !summary.showSetup;
  const web = statusEl("[data-status-web]");
  if (web) web.innerHTML = statusWebCardHTML("Telegram Web A") + statusWebCardHTML("Telegram Web K");
  const desktop = statusEl("[data-status-desktop]");
  if (desktop) desktop.innerHTML = statusDesktopRowsHTML();
  const watch = statusEl("[data-status-watch]");
  if (watch) watch.innerHTML = compatWatchHTML();
  const refresh = statusEl("[data-status-refresh]");
  if (refresh) {
    refresh.disabled = statusLoading;
    refresh.classList.toggle("is-loading", statusLoading);
    const label = refresh.querySelector("span");
    if (label) label.textContent = statusLoading ? "Checking…" : "Check again";
  }
  dialog.setAttribute("aria-busy", String(statusLoading));
}

/* ---------- Site-wide outage banner ---------- */
/* The banner shows when a live check says the TeleForge API, Telegram, or the
   webhook is down, or when update delivery had a problem. It hides as soon as
   a check recovers. "Bot off", "Bot token issue", and "Static copy" are setup
   states, not outages, so they never show the banner. */
const OUTAGE_LABELS = ["Status issue", "Telegram issue", "Webhook issue", "Webhook not set", "Polling issue"];

function outageBannerInfo(summary) {
  if (!summary || !OUTAGE_LABELS.includes(summary.label)) return null;
  const tg = statusData && statusData.telegram ? statusData.telegram : null;
  const hook = tg && tg.webhook ? tg.webhook : {};
  let text = "";
  if (summary.label === "Status issue") {
    text = "Live checks could not reach the TeleForge server. Sign-in, saving, and submissions may not work until it answers.";
  } else if (summary.label === "Telegram issue") {
    text = "The TeleForge server cannot reach Telegram. Bot replies and Telegram links may fail until Telegram answers.";
  } else if (summary.label === "Webhook not set") {
    text = "The bot token is set, but no webhook URL is set, so updates will not arrive.";
  } else if (summary.label === "Webhook issue") {
    if (hook.status === "mismatch") text = "Telegram sends updates to a different address than this server expects, so bot replies will not arrive.";
    else if (hook.status === "error") text = "Telegram reported a webhook delivery error, so bot replies may be missing.";
    else if (hook.status === "unknown") text = "The webhook check failed, so bot replies may be delayed or missing.";
    else text = "No webhook is registered for this bot, so updates will not arrive.";
  } else {
    text = "The last long-poll request failed, so bot replies may be delayed.";
  }
  return {
    tone: summary.tone === "bad" ? "bad" : "warn",
    title: summary.title,
    text: `${text} This banner hides when the checks recover.`
  };
}

function renderOutageBanner(summary) {
  const banner = $("#outageBanner");
  if (!banner) return;
  const info = outageBannerInfo(summary);
  if (!info) {
    banner.hidden = true;
    return;
  }
  const title = $("#outageBannerTitle");
  const text = $("#outageBannerText");
  const use = $("#outageBannerIcon");
  if (title) title.textContent = info.title;
  if (text) text.textContent = info.text;
  if (use) use.setAttribute("href", info.tone === "bad" ? "#i-bell" : "#i-bolt");
  banner.dataset.tone = info.tone;
  banner.hidden = false;
}

/* ---------- Per-extension status: client compatibility and Telegram now ---------- */
/* Shown on each detail page and in each row of My extensions, so one extension
   can be checked without opening the status dialog. The Telegram part uses the
   same live check as the status dialog and the outage banner, and it refreshes
   with them every minute. */
const EXT_CLIENT_SHORT = { "web-a": "Web A", "web-k": "Web K", desktop: "Desktop" };
const EXT_CLIENT_KEYS = { "Telegram Web A": "web-a", "Telegram Web K": "web-k", "Telegram Desktop": "desktop" };

function clientCompatMeta(status) {
  if (status === "works" || status === "fixed") return { label: "Works", short: "Works", tone: "ok" };
  if (status === "limited") return { label: "Works with limits", short: "Limited", tone: "warn" };
  if (status === "broken") return { label: "Not compatible", short: "Broken", tone: "bad" };
  return { label: "Not checked", short: "Unknown", tone: "muted" };
}

/* Built-in listings have no community flag and a DETAILS entry. Do not require
   detail-data.js to tell the two apart before it has loaded. */
function isCommunityExt(ext) {
  if (!ext) return false;
  if (ext.community) return true;
  if (typeof DETAILS !== "undefined") return !DETAILS[ext.id];
  return false;
}

/* Client rows for one extension: built-in listings use the newest release
   notes; community listings use TeleForge reviewer checks. */
function extensionCompatInfo(ext) {
  const isCommunity = isCommunityExt(ext);
  if (isCommunity) {
    const compat = (ext && ext.compat) || { state: "unchecked", clients: [], checkedAt: null };
    const state = COMPAT_STATE_META[compat.state] ? compat.state : "unchecked";
    const meta = compatMeta(state);
    const byName = {};
    (Array.isArray(compat.clients) ? compat.clients : []).forEach((client) => { if (client && client.name) byName[client.name] = client; });
    const rows = COMPAT_CLIENT_NAMES.map((name) => {
      const key = EXT_CLIENT_KEYS[name];
      const client = byName[name];
      const status = client && client.status ? client.status : "unknown";
      let info = clientCompatMeta(status);
      let detail = status === "unknown" ? "No reviewer check is recorded for this client yet." : "";
      if (client && client.changedAfterCheck && status !== "unknown") {
        info = { label: "Needs re-check", short: "Re-check", tone: "warn" };
        detail = "A Telegram client changed after the last reviewer check.";
      }
      return { key, name, status, label: info.label, short: info.short, tone: info.tone, detail };
    });
    const source = compat.checkedAt ? `Reviewer check: ${publishedDateLabel(compat.checkedAt)}` : "No TeleForge reviewer check recorded yet";
    return { state, badge: meta.short, tone: meta.tone, source, rows };
  }
  const releases = typeof CHANGELOGS !== "undefined" && Array.isArray(CHANGELOGS[ext.id]) ? CHANGELOGS[ext.id] : [];
  const latest = releases[0] || null;
  const notes = latest && Array.isArray(latest.web) ? latest.web : [];
  /* Same rule as the status dialog: any release note that mentions the desktop
     client counts, newest first. "Desktop width" notes do not count. */
  const desktopNote = /desktop client|desktop app|telegram desktop/i;
  const rows = COMPAT_CLIENT_NAMES.map((name) => {
    const key = EXT_CLIENT_KEYS[name];
    if (key === "desktop") {
      let mention = null;
      for (const release of releases) {
        const releaseNotes = Array.isArray(release.web) ? release.web : [];
        const releaseChanges = Array.isArray(release.changes) ? release.changes : [];
        const note = releaseNotes.find((item) => desktopNote.test(String(item.client || "")) || desktopNote.test(String(item.text || "")));
        const said = note || releaseChanges.find((item) => desktopNote.test(String(item.text || "")));
        if (said) { mention = { release, note, said }; break; }
      }
      if (!mention) return { key, name, status: "unknown", ...clientCompatMeta("unknown"), detail: "No release note mentions the desktop app yet." };
      const status = mention.note && mention.note.status === "limited" ? "limited" : "works";
      const text = String((mention.note || mention.said).text || "");
      const from = latest && mention.release.version !== latest.version ? ` (from v${mention.release.version})` : "";
      return { key, name, status, ...clientCompatMeta(status), detail: `${text}${from}` };
    }
    const note = notes.find((item) => String(item.client || "") === name);
    if (!note) return { key, name, status: "unknown", ...clientCompatMeta("unknown"), detail: "The newest release notes have no note for this client." };
    const status = note.status === "limited" ? "limited" : "works";
    return { key, name, status, ...clientCompatMeta(status), detail: String(note.text || "") };
  });
  const known = rows.filter((row) => row.status !== "unknown");
  const state = !known.length ? "unchecked" : known.some((row) => row.status === "limited" || row.status === "broken") ? "limited" : "ok";
  const meta = compatMeta(state);
  const source = latest ? `Newest release notes: v${latest.version} · ${publishedDateLabel(latest.date)}` : "No release notes yet";
  return { state, badge: state === "limited" ? "With limits" : meta.short, tone: meta.tone, source, rows };
}

/* ---------- Per-extension compatibility history (shown in the detail status block) ---------- */
const EXT_COMPAT_DESKTOP_RE = /desktop client|desktop app|telegram desktop/i;

function compatHistoryNoteTone(status) {
  if (status === "limited") return "warn";
  if (status === "broken") return "bad";
  if (status === "works" || status === "fixed") return "ok";
  return "muted";
}

/* Built-in listings: one entry for each release that has Telegram client notes, newest first. */
function builtInCompatHistory(ext) {
  const releases = typeof CHANGELOGS !== "undefined" && Array.isArray(CHANGELOGS[ext.id]) ? CHANGELOGS[ext.id] : [];
  const items = [];
  releases.forEach((release) => {
    const web = Array.isArray(release.web) ? release.web : [];
    const changes = Array.isArray(release.changes) ? release.changes : [];
    const notes = [];
    let desktopSeen = false;
    web.forEach((note) => {
      if (!note) return;
      const rawClient = String(note.client || "Telegram Web");
      const isDesktop = EXT_COMPAT_DESKTOP_RE.test(rawClient) || EXT_COMPAT_DESKTOP_RE.test(String(note.text || ""));
      if (isDesktop) desktopSeen = true;
      const status = note.status === "limited" ? "limited" : note.status === "fixed" ? "fixed" : "works";
      notes.push({ client: isDesktop ? "Telegram Desktop" : rawClient, status, label: CHANGELOG_WEB_STATUS[status] || "Works", tone: compatHistoryNoteTone(status), text: String(note.text || "") });
    });
    if (!desktopSeen) {
      const desktopChange = changes.find((change) => change && EXT_COMPAT_DESKTOP_RE.test(String(change.text || "")));
      if (desktopChange) notes.push({ client: "Telegram Desktop", status: "works", label: "Works", tone: "ok", text: String(desktopChange.text || "") });
    }
    if (!notes.length) return;
    items.push({
      key: `v${release.version}`,
      head: `v${release.version}`,
      sub: String(release.title || ""),
      when: publishedDateLabel(release.date),
      datetime: String(release.date || ""),
      notes,
      note: ""
    });
  });
  return { source: items.length ? "From this extension’s release notes, newest first." : "", empty: "No Telegram client notes in this extension’s releases yet.", items };
}

/* Community listings: one entry for each saved reviewer check, newest first. */
function communityCompatHistory(ext) {
  const compat = (ext && ext.compat) || {};
  const statusLabel = { works: "Works", limited: "Works with limits", broken: "Not compatible", unknown: "Not checked" };
  let history = Array.isArray(compat.history) ? compat.history.filter((item) => item && item.checkedAt) : [];
  if (!history.length && compat.checkedAt) {
    history = [{ checkedAt: compat.checkedAt, checkedBy: compat.checkedBy || "", note: compat.note || "", clients: Array.isArray(compat.clients) ? compat.clients : [] }];
  }
  const items = history.map((item) => {
    const clients = Array.isArray(item.clients) ? item.clients : [];
    const notes = clients.filter((client) => client && client.name && client.status && client.status !== "unknown").map((client) => ({
      client: String(client.name),
      status: client.status,
      label: statusLabel[client.status] || "Not checked",
      tone: compatHistoryNoteTone(client.status),
      text: ""
    }));
    return {
      key: item.checkedAt,
      head: `Checked ${publishedDateLabel(item.checkedAt)}`,
      sub: item.checkedBy ? `Checked by ${item.checkedBy}` : "Reviewer check",
      when: "",
      datetime: String(item.checkedAt),
      notes,
      note: String(item.note || "")
    };
  });
  return { source: items.length ? "TeleForge reviewer checks, newest first." : "", empty: "No TeleForge reviewer checks recorded yet.", items };
}

function extensionCompatHistoryHTML(ext) {
  const isCommunity = isCommunityExt(ext);
  const history = isCommunity ? communityCompatHistory(ext) : builtInCompatHistory(ext);
  const items = history.items.map((item) => `
      <li class="ext-history-item" data-history-key="${escapeHTML(item.key)}">
        <div class="ext-history-top"><strong>${escapeHTML(item.head)}</strong>${item.when ? `<time datetime="${escapeHTML(item.datetime)}">${escapeHTML(item.when)}</time>` : ""}</div>
        ${item.sub ? `<small>${escapeHTML(item.sub)}</small>` : ""}
        ${item.notes.length ? `<ul class="ext-history-notes">${item.notes.map((note) => `
          <li class="ext-history-note" data-tone="${note.tone}" data-client="${escapeHTML(note.client)}"><span class="ext-history-client">${escapeHTML(note.client)}</span><span class="ext-history-status">${escapeHTML(note.label)}</span>${note.text ? `<p>${escapeHTML(note.text)}</p>` : ""}</li>`).join("")}
        </ul>` : ""}
        ${item.note ? `<p class="ext-history-reviewer-note">Reviewer note: ${escapeHTML(item.note)}</p>` : ""}
      </li>`).join("");
  return `
    <div class="ext-history" data-ext-history data-history-count="${history.items.length}">
      <div class="ext-history-head"><h3>Compatibility history</h3>${history.source ? `<small>${escapeHTML(history.source)}</small>` : ""}</div>
      ${history.items.length ? `<ol class="ext-history-list">${items}</ol>` : `<p class="ext-history-empty">${escapeHTML(history.empty)}</p>`}
    </div>`;
}

/* One short line about Telegram right now, taken from the live site check. */
function telegramNowInfo() {
  const summary = statusSummary();
  const tg = statusData && statusData.telegram ? statusData.telegram : null;
  const api = tg && tg.api ? tg.api : {};
  const hook = tg && tg.webhook ? tg.webhook : {};
  const handler = tg && tg.handler ? tg.handler : "off";
  switch (summary.label) {
    case "Operational": {
      const latency = Number(api.latencyMs);
      const ms = api.status === "reachable" && Number.isFinite(latency) && latency > 0 ? ` in ${latency} ms` : "";
      const how = handler === "polling" ? "Bot replies arrive through long polling." : "Bot replies arrive through the webhook.";
      return { tone: "ok", value: "Answering", text: `Telegram answered${ms}. ${how}` };
    }
    case "Bot token issue":
      return { tone: "warn", value: "Token rejected", text: "Telegram answers, but it rejected the bot token. Bot replies will not arrive until the server token is fixed." };
    case "Telegram issue":
      return { tone: "bad", value: "Not answering", text: "Telegram did not answer the TeleForge server. Add and Open in Telegram may fail right now." };
    case "Webhook issue": {
      const value = hook.status === "missing" ? "Webhook missing" : hook.status === "mismatch" ? "Webhook mismatch" : hook.status === "error" ? "Delivery failing" : "Webhook check failed";
      return { tone: summary.tone === "bad" ? "bad" : "warn", value, text: "Telegram answers, but bot replies may not arrive until the webhook works." };
    }
    case "Webhook not set":
      return { tone: "warn", value: "Webhook not set", text: "Telegram answers, but no webhook URL is set, so bot replies will not arrive." };
    case "Polling issue":
      return { tone: "warn", value: "Replies delayed", text: "Telegram answers, but the last long-poll request failed. Bot replies may be delayed." };
    case "Bot off":
      return { tone: "muted", value: "Bot is off", text: "This server has no Telegram bot token, so live Telegram checks are off. Add still opens Telegram." };
    case "Status issue":
      return { tone: "bad", value: "Not checked", text: "The TeleForge server did not answer, so Telegram could not be checked. Add may fail." };
    case "Static copy":
      return { tone: "muted", value: "Live checks off", text: "This page has no TeleForge server, so Telegram cannot be checked here." };
    case "Checking status":
      return { tone: "muted", value: "Checking…", text: "Waiting for the live checks to answer." };
    default:
      return { tone: "warn", value: "Check needed", text: "The last check needs a look. Open the full status for details." };
  }
}

function extensionStatusBodyHTML(ext) {
  const compat = extensionCompatInfo(ext);
  const tg = telegramNowInfo();
  const overall = compatMeta(compat.state);
  const rows = [
    `<li class="ext-status-row ext-status-row--telegram" data-ext-row="telegram" data-tone="${tg.tone}">
      <span class="ext-status-row-head"><span class="ext-status-dot" aria-hidden="true"></span><span class="ext-status-name">Telegram now</span><span class="ext-status-value">${escapeHTML(tg.value)}</span></span>
      <small>${escapeHTML(tg.text)}</small>
    </li>`,
    ...compat.rows.map((row) => `
    <li class="ext-status-row" data-ext-row="${row.key}" data-tone="${row.tone}" data-client-status="${escapeHTML(row.status)}">
      <span class="ext-status-row-head"><span class="ext-status-dot" aria-hidden="true"></span><span class="ext-status-name">${escapeHTML(row.name)}</span><span class="ext-status-value">${escapeHTML(row.label)}</span></span>
      ${row.detail ? `<small>${escapeHTML(row.detail)}</small>` : ""}
    </li>`)
  ].join("");
  return `
    <div class="ext-status-head">
      <h2 id="extStatusTitle">Compatibility &amp; Telegram status</h2>
      <span class="compat-chip compat-chip--${overall.tone}" data-ext-compat-label title="${escapeHTML(overall.label)}">${icon(overall.icon)}<span>${escapeHTML(compat.badge)}</span></span>
    </div>
    <p class="ext-status-lead">Live Telegram state for the whole site, and how this extension works in Telegram clients.</p>
    <ul class="ext-status-rows">${rows}</ul>
    ${extensionCompatHistoryHTML(ext)}`;
}

function extensionStatusHTML(ext) {
  const compat = extensionCompatInfo(ext);
  const tg = telegramNowInfo();
  return `
    <section class="detail-block ext-status" id="extensionStatus" aria-labelledby="extStatusTitle" data-ext-status="${escapeHTML(ext.id)}" data-compat-state="${escapeHTML(compat.state)}" data-telegram-tone="${tg.tone}">
      <div class="ext-status-body" data-ext-status-body>${extensionStatusBodyHTML(ext)}</div>
      <div class="ext-status-foot">
        <small>${escapeHTML(compat.source)}</small>
        <button class="mini-link" type="button" data-open-status>${icon("clock")}<span>Full status</span></button>
      </div>
    </section>`;
}

function libraryStatusChipsHTML(ext) {
  const compat = extensionCompatInfo(ext);
  const tg = telegramNowInfo();
  const clients = compat.rows.map((row) => `<span class="ext-chip ext-chip--${row.tone}" data-client="${row.key}" title="${escapeHTML(`${row.name}: ${row.label}`)}"><span>${escapeHTML(EXT_CLIENT_SHORT[row.key])}:</span> ${escapeHTML(row.label)}</span>`).join("");
  return `${clients}<span class="ext-chip ext-chip--${tg.tone} ext-chip--tg" data-telegram-tone="${tg.tone}" title="${escapeHTML(tg.text)}">${icon("send")}<span>Telegram: ${escapeHTML(tg.value)}</span></span>`;
}

/* Runs after every status change: patches the detail strip and the My extensions
   rows in place, so no focus or scroll position is lost. */
function refreshExtensionStatusViews() {
  const strip = document.getElementById("extensionStatus");
  if (strip) {
    const match = window.location.hash.match(/^#\/extension\/([\w-]+)$/);
    const ext = match ? EXTENSIONS.find((item) => item.id === match[1]) : null;
    const body = strip.querySelector("[data-ext-status-body]");
    if (ext && body) {
      const tg = telegramNowInfo();
      body.innerHTML = extensionStatusBodyHTML(ext);
      strip.dataset.telegramTone = tg.tone;
    }
  }
  document.querySelectorAll("[data-library-status]").forEach((line) => {
    const ext = EXTENSIONS.find((item) => item.id === line.dataset.libraryStatus);
    if (ext) line.innerHTML = libraryStatusChipsHTML(ext);
  });
}

function renderStatusUI() {
  const summary = statusSummary();
  const button = $("#statusBtn");
  if (button) {
    button.dataset.tone = summary.tone;
    const label = button.querySelector("[data-status-label]");
    if (label) label.textContent = summary.label;
    button.title = summary.title;
    button.setAttribute("aria-label", `Service status: ${summary.label}. Open details.`);
  }
  renderOutageBanner(summary);
  refreshExtensionStatusViews();
  const dialog = $("#statusDialog");
  if (dialog && dialog.open) renderStatusDialog();
}

function loadStatus({ force = false, quiet = false } = {}) {
  if (statusRequest) return statusRequest;
  statusLoading = true;
  if (!quiet) renderStatusUI();
  statusRequest = fetch(`api/status${force ? "?refresh=1" : ""}`, {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store",
    headers: { Accept: "application/json" }
  })
    .then(async (response) => {
      let data = null;
      try {
        data = await response.json();
      } catch (error) {
        data = null;
      }
      if (!response.ok || !data || data.ok !== true || !data.server || !data.telegram) {
        throw new Error("Status check is not available on this server.");
      }
      statusData = data;
      statusError = "";
      statusFetchedAt = Date.now();
    })
    .catch((error) => {
      statusData = null;
      statusError = (error && error.message) || "Could not reach the status check.";
    })
    .finally(() => {
      statusLoading = false;
      statusRequest = null;
      renderStatusUI();
    });
  return statusRequest;
}

function openStatusDialog() {
  const dialog = $("#statusDialog");
  if (!dialog) return;
  closeMobileNav();
  [libraryDialog, accountDialog, formDialog, adminDialog, aiReviewsDialog, setupDialog, $("#backupDialog"), $("#troubleshootDialog"), adminPanelDialog].forEach((item) => {
    if (item && item.open) item.close();
  });
  openDialog(dialog);
  dialog.focus({ preventScroll: true });
  statusLoading = true;
  renderStatusUI();
  if (typeof CHANGELOGS === "undefined") {
    loadDataScript("changelog").then(() => {
      if (dialog.open) renderStatusDialog();
    }).catch(() => {});
  }
  loadStatus({ force: true });
  if (backend.available) loadCompat({ quiet: true });
}

function wireStatus() {
  const dialog = $("#statusDialog");
  if (!dialog) return;
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  window.clearInterval(statusPollTimer);
  statusPollTimer = window.setInterval(() => {
    if (document.visibilityState === "visible") loadStatus({ quiet: true });
  }, STATUS_REFRESH_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Date.now() - statusFetchedAt > STATUS_REFRESH_MS) loadStatus({ quiet: true });
  });
  loadStatus();
}

/* ---------- Troubleshooting hub, FAQ, and bug reporter ---------- */
const TELESTORE_CLIENT_VERSION = "1.0.0";
const ISSUE_CATEGORY_LABELS = {
  notifications: "Notifications do not arrive",
  popups: "Pop-up or new tab is blocked",
  cache: "Old page, old settings, or stale errors",
  "bot-reply": "Bot does not reply in Telegram",
  "client-wrapper": "Extension fails in one client or wrapper",
  account: "Sign-in, saved list, or account problem",
  other: "Something else"
};
let faqQuery = "";
let troubleshootSent = null;
let troubleshootBusy = false;
let reportFallbackText = "";

const TROUBLESHOOT_FIXES = [
  {
    id: "notifications",
    category: "notifications",
    tag: "Notification blockers",
    icon: "bell",
    title: "Notifications never arrive",
    summary: "Telegram Web or the bot sends nothing to your screen. The browser, the system, or another blocker is usually in the way.",
    steps: [
      "Open Telegram Web in the same browser. Open Settings, then Notifications, and turn on alerts for this chat.",
      "Look for the lock icon or site controls at the left of the address bar. Set Notifications to Allow for web.telegram.org and for this site.",
      "Turn off Do Not Disturb, Focus, or quiet hours on your computer or phone.",
      "Pause ad blockers, privacy tools, or script blockers for this site. Allow them again one at a time to find the one that blocks alerts.",
      "In the Telegram app, check that the chat or bot is not muted. Muted chats do not show alerts."
    ],
    check: "notify",
    checkLabel: "Check notification permission",
    note: "This check reads this browser only. It does not turn on notifications and cannot change Telegram settings."
  },
  {
    id: "popups",
    category: "popups",
    tag: "CSP and pop-up conflicts",
    icon: "arrow-up-right",
    title: "Add does nothing, or no Telegram tab opens",
    summary: "Add saves the extension, then opens Telegram in a new tab. A pop-up blocker, a strict content policy, or an in-app browser can stop that tab.",
    steps: [
      "Look for a blocked pop-up icon at the right of the address bar. Choose Always allow pop-ups from this site, then press Add again.",
      "If you opened TeleForge inside another app (for example the Telegram in-app browser or a desktop wrapper), copy the page address and open it in a full browser.",
      "Pause extensions that change page security rules or block scripts. Strict content security policies can stop the Telegram hand-off.",
      "The extension is still in My extensions after Add. Open My extensions and use the Open in Telegram link."
    ],
    check: "popup",
    checkLabel: "Test a pop-up",
    note: "The test opens a blank tab and closes it at once. It does not open Telegram or change your settings."
  },
  {
    id: "cache",
    category: "cache",
    tag: "Cache reset",
    icon: "loop",
    title: "The page, theme, or settings look old",
    summary: "After an update, an old cached script or old browser data can keep a fixed bug on screen.",
    steps: [
      "Reload the page with a hard refresh: Ctrl+Shift+R (Windows and Linux) or Cmd+Shift+R (macOS).",
      "If the page still looks old, close every TeleForge tab and open the site again.",
      "Clear this browser's TeleForge data below to remove the theme, shortcuts, applied presets, and guest saved list. Your account and cloud backup stay as they are.",
      "Signed in? Use Backup & sync to restore your settings from the cloud after the reset."
    ],
    check: "clear",
    checkLabel: "Clear TeleForge browser data",
    note: "This keeps your account, submissions, and cloud backup. It does not clear Telegram or other sites."
  },
  {
    id: "bot-reply",
    category: "bot-reply",
    tag: "Bot setup",
    icon: "send",
    title: "The bot does not reply in Telegram",
    summary: "The Add hand-off can open Telegram while the server bot is off, has no webhook, or cannot reach Telegram.",
    steps: [
      "Open Service status in the announcement bar and read the verdict. It says if the problem is on Telegram's side or this server's side.",
      "If the status says Bot off or Webhook not set, open the Bot setup wizard and follow the token or webhook steps.",
      "In Telegram, press Start in the chat with the bot. A hand-off link works once and lasts 30 minutes, so press Add again for a new link.",
      "If the status is Operational, check that you pressed Start in the right bot chat. Then try Add again."
    ],
    check: "status",
    checkLabel: "Open service status",
    note: "Service status shows live checks from this server. It never shows the bot token."
  },
  {
    id: "client-wrapper",
    category: "client-wrapper",
    tag: "Client mismatch",
    icon: "globe",
    title: "An extension fails in one Telegram client",
    summary: "Some features work in one Telegram Web client or desktop app and fail in another.",
    steps: [
      "Open Service status and compare the Telegram Web A and Web K cards, plus the desktop wrapper rows.",
      "Try the same action in a second client, such as Telegram Web in a browser or Telegram Desktop.",
      "Open the extension page and check its Changelog for a recent note about that client.",
      "If it fails in every client while the status is Operational, send a bug report and name the extension and client."
    ],
    check: "status",
    checkLabel: "Compare client support",
    note: "Client notes come from the built-in release data, which is sample data. Third-party wrappers are not verified."
  }
];

const TROUBLESHOOT_FAQ = [
  {
    q: "Why do I not get notifications from Telegram or TeleForge?",
    a: "TeleForge is a storefront, not a chat app. Telegram and your browser send alerts. The Notifications fix in this hub walks through the common blockers: site permission, Do Not Disturb, muted chats, and blockers."
  },
  {
    q: "What happens when I press Add?",
    a: "Add saves the extension to My extensions and opens the Telegram bot chat with a short link. Your Telegram account connects to the extension when you press Start. A new tab that never opens is usually a pop-up blocker."
  },
  {
    q: "Does TeleForge install the extension for me?",
    a: "No. TeleForge keeps your saved list and sends you to the bot, mini app, or install store that the listing names. The listing page shows each install path."
  },
  {
    q: "Where is my saved list kept?",
    a: "Signed-in accounts keep the list on the TeleForge server, so it follows you to other devices. Guests keep it in this browser only. The list merges into the account at sign-in."
  },
  {
    q: "Do the presets in the Presets gallery change my Telegram settings?",
    a: "No. A preset is a template. Apply adds its extensions to My extensions and saves the preset in this browser. You copy the settings into each extension or change them by hand."
  },
  {
    q: "What does Bot off in the status bar mean?",
    a: "Bot off means the TeleForge API answered but this server has no Telegram bot token. It is a setup state, not an outage. Add TELEGRAM_BOT_TOKEN on the server, then check again."
  },
  {
    q: "Why do Telegram Web A and Web K show different support notes?",
    a: "Telegram Web A (web.telegram.org/a) and Web K (web.telegram.org/k) are two different Telegram Web clients. Each release note in the built-in changelog records how the extension works in each one. The status window uses the newest release of each listing."
  },
  {
    q: "Does TeleForge work in a third-party desktop wrapper?",
    a: "TeleForge does not test third-party wrappers. If cards, buttons, or links fail only in a wrapper, open TeleForge in Telegram Desktop or a normal browser to see if the wrapper is the cause."
  },
  {
    q: "What is in a bug report, and who can read it?",
    a: "A bug report holds the kind of problem, the extension name, what happened, your steps and tried fixes, and your email if you give one. Browser and extension details are added only when you switch the optional box on. Reviewers read reports in the review queue. They are not posted in the store."
  },
  {
    q: "How do I reset the theme, shortcuts, or saved list?",
    a: "Use Backup & sync to export a copy first. Then open the Cache reset fix and clear TeleForge browser data. Signed-in accounts keep their saved list and cloud backup on the server."
  },
  {
    q: "How do I delete my account?",
    a: "Sign in, open the account window from the top bar, and choose Delete account. You enter your password to confirm. The account, saved list, submissions, live listings, and bug reports linked to it are removed."
  },
  {
    q: "Why does the page say Static copy?",
    a: "This copy is served without the TeleForge server. Accounts, live checks, and bug report sending need the server. You can still copy a bug report and email the team, or open the copy served by the server."
  }
];

function troubleshootDialogEl() {
  return $("#troubleshootDialog");
}

function fixById(id) {
  return TROUBLESHOOT_FIXES.find((fix) => fix.id === id) || null;
}

function fixCardHTML(fix) {
  const checkAttr = fix.check === "status" ? "data-fix-status" : fix.check === "clear" ? "data-fix-clear-open" : fix.check === "popup" ? "data-fix-popup" : "data-fix-notify";
  const checkIcon = fix.check === "status" ? "globe" : fix.check === "clear" ? "loop" : fix.check === "popup" ? "arrow-up-right" : "bell";
  const clearBox = fix.check === "clear"
    ? `<div class="fix-clear-confirm" data-fix-clear-box hidden>
        <p><strong>Clear local TeleForge data?</strong> This removes the theme, shortcuts, applied presets, and guest saved list from this browser. Your account, submissions, and cloud backup stay.</p>
        <div class="fix-clear-actions">
          <button class="btn btn--danger setup-btn" type="button" data-fix-clear-confirm>Clear local data</button>
          <button class="btn btn--light setup-btn" type="button" data-fix-clear-cancel>Cancel</button>
        </div>
      </div>`
    : "";
  return `
    <article class="fix-card" data-fix="${escapeHTML(fix.id)}">
      <div class="fix-card-head">
        <span class="fix-card-icon" aria-hidden="true">${icon(fix.icon)}</span>
        <div class="fix-card-title">
          <span class="fix-tag">${escapeHTML(fix.tag)}</span>
          <h3>${escapeHTML(fix.title)}</h3>
        </div>
      </div>
      <p class="fix-summary">${escapeHTML(fix.summary)}</p>
      <ol class="fix-steps">
        ${fix.steps.map((step, index) => `<li><span class="fix-step-num" aria-hidden="true">${index + 1}</span><span>${escapeHTML(step)}</span></li>`).join("")}
      </ol>
      <div class="fix-tool">
        <button class="btn btn--light setup-btn" type="button" ${checkAttr}>${icon(checkIcon)}<span>${escapeHTML(fix.checkLabel)}</span></button>
        <p class="field-hint">${escapeHTML(fix.note)}</p>
        ${clearBox}
        <p class="fix-result" data-fix-result="${escapeHTML(fix.id)}" role="status" hidden></p>
      </div>
      <div class="fix-card-foot">
        <span>Still broken after these steps?</span>
        <button class="mini-link" type="button" data-fix-report="${escapeHTML(fix.id)}"><span>Report this issue</span>${icon("arrow-right")}</button>
      </div>
    </article>`;
}

function fixResult(fixId, tone, title, text) {
  const dialog = troubleshootDialogEl();
  if (!dialog) return null;
  const result = dialog.querySelector(`[data-fix-result="${fixId}"]`);
  if (!result) return null;
  const cls = tone === "ok" ? "ok" : tone === "info" ? "info" : tone === "error" ? "error" : "warn";
  result.className = `setup-result fix-result setup-result--${cls}`;
  result.dataset.tone = tone;
  result.hidden = false;
  result.innerHTML = `<strong>${escapeHTML(title)}</strong>${escapeHTML(text)}`;
  return result;
}

function runNotificationCheck() {
  let state = "warn";
  let permission = "unsupported";
  let title = "Notifications are blocked for this site";
  let text = "Open the site controls (the lock icon in the address bar), allow notifications for this site, then reload. Also check Telegram's own notification setting and Do Not Disturb.";
  try {
    if (typeof Notification === "undefined") {
      title = "This browser has no notification control here";
      text = "In-app browsers and some wrappers do not offer notifications. Open TeleForge in a full browser, then check again.";
    } else {
      permission = Notification.permission;
      if (permission === "granted") {
        state = "ok";
        title = "This browser allows notifications for this site";
        text = "If Telegram alerts still do not arrive, check Telegram's own notification setting, muted chats, and system Do Not Disturb or Focus.";
      } else if (permission === "default") {
        state = "info";
        title = "This site has not asked for notification permission yet";
        text = "Telegram Web asks for permission when you turn on alerts there. If no prompt appears, open the site controls next to the address bar and allow notifications.";
      }
    }
  } catch (error) {
    title = "This browser has no notification control here";
    text = "In-app browsers and some wrappers do not offer notifications. Open TeleForge in a full browser, then check again.";
  }
  const result = fixResult("notifications", state, title, text);
  const button = document.querySelector("[data-fix-notify]");
  if (button) {
    const label = button.querySelector("span");
    if (label) label.textContent = "Check again";
  }
  if (result) result.dataset.permission = permission;
}

function runPopupCheck() {
  let opened = null;
  try {
    opened = window.open("about:blank", "_blank");
  } catch (error) {
    opened = null;
  }
  let result;
  if (opened) {
    try { opened.close(); } catch (error) { /* the browser may block close */ }
    result = fixResult("popups", "ok", "Pop-ups work in this browser", "The test tab opened and closed. If Add still opens nothing, a script blocker or an embedded app view may be the cause. Open TeleForge in a full browser.");
    if (result) result.dataset.popup = "allowed";
  } else {
    result = fixResult("popups", "warn", "The browser blocked the test pop-up", "Open the site controls (the lock icon in the address bar) and allow pop-ups for this site. Pause pop-up or script blockers, then press Add again.");
    if (result) result.dataset.popup = "blocked";
  }
  const button = document.querySelector("[data-fix-popup]");
  if (button) {
    const label = button.querySelector("span");
    if (label) label.textContent = "Test again";
  }
}

function clearTeleForgeBrowserData() {
  const dialog = troubleshootDialogEl();
  if (!dialog) return;
  let removed = 0;
  [window.localStorage, window.sessionStorage].forEach((store) => {
    try {
      if (!store) return;
      const keys = [];
      for (let i = 0; i < store.length; i += 1) {
        const key = store.key(i);
        if (key && key.indexOf("telestore:") === 0) keys.push(key);
      }
      keys.forEach((key) => store.removeItem(key));
      removed += keys.length;
    } catch (error) {
      /* storage can be blocked */
    }
  });
  const jobs = [];
  try {
    if (window.caches && typeof window.caches.keys === "function") {
      jobs.push(window.caches.keys().then((keys) => Promise.all(keys.map((key) => window.caches.delete(key)))).catch(() => {}));
    }
  } catch (error) { /* caches are optional */ }
  try {
    if (navigator.serviceWorker && typeof navigator.serviceWorker.getRegistrations === "function") {
      jobs.push(navigator.serviceWorker.getRegistrations().then((list) => Promise.all(list.map((item) => item.unregister()))).catch(() => {}));
    }
  } catch (error) { /* service workers are optional */ }
  const box = dialog.querySelector("[data-fix-clear-box]");
  if (box) box.hidden = true;
  fixResult("cache", "info", "Clearing local TeleForge data…", "This takes a moment.");
  Promise.all(jobs).then(() => {
    const result = fixResult("cache", "ok", "Local TeleForge data cleared", `Removed ${removed} saved item${removed === 1 ? "" : "s"} from this browser. Reload the page to start fresh. Signed-in accounts still have their saved list and cloud backup on the server.`);
    if (result) {
      result.dataset.cleared = String(removed);
      result.insertAdjacentHTML("beforeend", ` <button class="mini-link" type="button" data-fix-reload>Reload page ${icon("arrow-right")}</button>`);
    }
  });
}

function renderFaq() {
  const list = $("[data-faq-list]");
  if (!list) return;
  const query = faqQuery.trim().toLowerCase();
  const items = TROUBLESHOOT_FAQ.filter((item) => !query || presetTokensMatch(`${item.q} ${item.a}`.toLowerCase(), query));
  list.innerHTML = items.map((item) => `
    <details class="faq-item"${query && items.length <= 3 ? " open" : ""}>
      <summary>${escapeHTML(item.q)}</summary>
      <p>${escapeHTML(item.a)}</p>
    </details>`).join("");
  const count = $("[data-faq-count]");
  if (count) count.textContent = `Showing ${items.length} of ${TROUBLESHOOT_FAQ.length} question${TROUBLESHOOT_FAQ.length === 1 ? "" : "s"}`;
  const empty = $("[data-faq-empty]");
  if (empty) empty.hidden = items.length > 0;
  const inlineReset = $(".faq-search-reset");
  if (inlineReset) inlineReset.hidden = !faqQuery;
}

function showTroubleshootTab(tab, { focus = false } = {}) {
  const dialog = troubleshootDialogEl();
  if (!dialog) return;
  const tabs = ["fixes", "faq", "report"];
  if (!tabs.includes(tab)) tab = "fixes";
  dialog.querySelectorAll("[data-troubleshoot-tab]").forEach((button) => {
    const active = button.dataset.troubleshootTab === tab;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
  });
  dialog.querySelectorAll("[data-troubleshoot-panel]").forEach((panel) => {
    panel.hidden = panel.dataset.troubleshootPanel !== tab;
  });
  dialog.scrollTop = 0;
  if (tab === "report") updateReportMeta();
  if (focus) {
    const active = dialog.querySelector(`[data-troubleshoot-tab="${tab}"]`);
    if (active) active.focus({ preventScroll: true });
  }
}

function openTroubleshootDialog(tab = "fixes") {
  const dialog = troubleshootDialogEl();
  if (!dialog) return;
  closeMobileNav();
  [libraryDialog, accountDialog, formDialog, adminDialog, aiReviewsDialog, setupDialog, $("#backupDialog"), $("#statusDialog"), adminPanelDialog].forEach((item) => {
    if (item && item.open) item.close();
  });
  const staticNote = $("[data-report-static-note]");
  if (staticNote) staticNote.hidden = backend.available;
  prefillReportEmail();
  openDialog(dialog);
  if (typeof CHANGELOGS === "undefined") {
    loadDataScript("changelog").then(() => {
      if (dialog.open && typeof updateReportMeta === "function") updateReportMeta();
    }).catch(() => {});
  }
  showTroubleshootTab(tab, { focus: true });
}

function renderTroubleshootBase() {
  const fixList = $("[data-fix-list]");
  if (fixList) fixList.innerHTML = TROUBLESHOOT_FIXES.map(fixCardHTML).join("");
  const triedList = $("[data-report-tried-list]");
  if (triedList) {
    triedList.innerHTML = TROUBLESHOOT_FIXES.map((fix) => `<label class="report-tried-item"><input type="checkbox" data-report-tried value="${escapeHTML(fix.id)}"><span><strong>${escapeHTML(fix.tag)}:</strong> ${escapeHTML(fix.title)}</span></label>`).join("");
  }
  const extSelect = $("[data-report-extension]");
  if (extSelect && extSelect.options.length <= 1) {
    EXTENSIONS.forEach((ext) => {
      const option = document.createElement("option");
      option.value = ext.id;
      option.textContent = ext.name;
      extSelect.appendChild(option);
    });
  }
  updateReportCounter();
  updateReportMeta();
  renderFaq();
}

function prefillReportEmail() {
  const email = $("[data-report-email]");
  if (!email || email.dataset.autofilled === "1") return;
  if (currentUser && currentUser.email && !email.value) {
    email.value = currentUser.email;
    email.dataset.autofilled = "1";
  }
}

function latestExtensionVersion(extId) {
  if (typeof CHANGELOGS !== "undefined" && CHANGELOGS && Array.isArray(CHANGELOGS[extId]) && CHANGELOGS[extId][0] && CHANGELOGS[extId][0].version) {
    return String(CHANGELOGS[extId][0].version);
  }
  if (typeof DETAILS !== "undefined" && DETAILS && DETAILS[extId] && DETAILS[extId].version) return String(DETAILS[extId].version);
  return "";
}

function collectReportMetadata() {
  const extSelect = $("[data-report-extension]");
  const extId = extSelect ? extSelect.value : "";
  const ext = EXTENSIONS.find((item) => item.id === extId) || null;
  const nav = window.navigator || {};
  const scr = window.screen || {};
  let timezone = "";
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch (error) {
    timezone = "";
  }
  let standalone = false;
  try {
    standalone = typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches;
  } catch (error) {
    standalone = false;
  }
  const summary = typeof statusSummary === "function" ? statusSummary() : null;
  const tg = statusData && statusData.telegram ? statusData.telegram : null;
  return {
    appVersion: `TeleForge web ${TELESTORE_CLIENT_VERSION}`,
    userAgent: String(nav.userAgent || "").slice(0, 320),
    language: String(nav.language || "").slice(0, 40),
    platform: String(nav.platform || "").slice(0, 60),
    timezone: timezone.slice(0, 60),
    screen: `${Number(scr.width) || 0}×${Number(scr.height) || 0}`,
    viewport: `${window.innerWidth}×${window.innerHeight}`,
    colorScheme: document.documentElement.dataset.theme === "dark" ? "dark" : "light",
    displayMode: standalone ? "standalone" : "browser",
    online: nav.onLine !== false,
    pagePath: `${window.location.pathname}${window.location.hash}`.slice(0, 160),
    statusLabel: summary ? summary.label : "Unknown",
    serviceHandler: tg ? (tg.handler || "off") : "not checked",
    extensionName: ext ? ext.name : "",
    extensionVersion: ext ? latestExtensionVersion(ext.id) : "",
    collectedAt: new Date().toISOString()
  };
}

function updateReportMeta() {
  const preview = $("[data-report-meta-preview]");
  if (!preview) return;
  const box = $("[data-report-meta]");
  const attached = Boolean(box && box.checked);
  const meta = collectReportMetadata();
  const rows = [
    ["TeleForge web version", meta.appVersion],
    ["Browser ID (user agent)", meta.userAgent],
    ["Platform", meta.platform],
    ["Language", meta.language],
    ["Time zone", meta.timezone || "Unknown"],
    ["Screen", meta.screen],
    ["Window size", meta.viewport],
    ["Theme", meta.colorScheme],
    ["Display mode", meta.displayMode],
    ["Online", meta.online ? "yes" : "no"],
    ["Page path", meta.pagePath],
    ["Service status shown", meta.statusLabel],
    ["Telegram handler", meta.serviceHandler],
    ["Selected extension", meta.extensionName ? `${meta.extensionName}${meta.extensionVersion ? ` ${meta.extensionVersion}` : ""}` : "None chosen"],
    ["Collected at", formatStatusDateTime(meta.collectedAt) || meta.collectedAt]
  ];
  preview.dataset.attached = String(attached);
  preview.innerHTML = `
    <div class="report-meta-head"><strong>Details to attach</strong><span class="report-meta-state">${attached ? "Will attach" : "Not attached"}</span></div>
    <dl class="report-meta-list">
      ${rows.map(([label, value]) => `<div><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(String(value))}</dd></div>`).join("")}
    </dl>
    <p class="report-meta-note">No passwords, bot tokens, cookies, chat text, or page content are collected.</p>`;
}

function updateReportCounter() {
  const area = $("[data-report-what]");
  const counter = $("[data-report-what-count]");
  if (area && counter) counter.textContent = `${area.value.length} / 1500`;
}

function startReportFromFix(fixId) {
  const fix = fixById(fixId);
  if (!fix) return;
  if (troubleshootSent) resetTroubleshootReport();
  showTroubleshootTab("report");
  const category = $("[data-report-category]");
  if (category) category.value = fix.category;
  clearReportFieldError("category");
  $$("[data-report-tried]").forEach((box) => {
    box.checked = box.value === fix.id;
  });
  const what = $("[data-report-what]");
  if (what) what.focus({ preventScroll: true });
  const status = $("[data-report-status]");
  if (status) status.textContent = `Prefilled from the fix: ${fix.title}.`;
}

function clearReportFieldError(name) {
  const dialog = troubleshootDialogEl();
  if (!dialog) return;
  const inputs = { category: "[data-report-category]", whatHappened: "[data-report-what]", email: "[data-report-email]" };
  const input = inputs[name] ? dialog.querySelector(inputs[name]) : null;
  const error = dialog.querySelector(`[data-report-field-error="${name}"]`);
  if (input) input.removeAttribute("aria-invalid");
  if (error) {
    error.hidden = true;
    error.textContent = "";
  }
}

function clearReportError() {
  const dialog = troubleshootDialogEl();
  if (!dialog) return;
  const summary = dialog.querySelector("[data-report-error]");
  if (summary) {
    summary.hidden = true;
    summary.textContent = "";
  }
  ["category", "whatHappened", "email"].forEach(clearReportFieldError);
}

function setReportError(message, fields = {}) {
  const dialog = troubleshootDialogEl();
  if (!dialog) return;
  const summary = dialog.querySelector("[data-report-error]");
  const inputs = { category: "[data-report-category]", whatHappened: "[data-report-what]", email: "[data-report-email]" };
  Object.keys(inputs).forEach((name) => {
    const input = dialog.querySelector(inputs[name]);
    const error = dialog.querySelector(`[data-report-field-error="${name}"]`);
    const text = fields[name] || "";
    if (input) {
      if (text) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    }
    if (error) {
      error.hidden = !text;
      error.textContent = text;
    }
  });
  if (summary) {
    summary.hidden = !message;
    summary.textContent = message || "";
    if (message) summary.focus();
  }
}

function currentReportPayload() {
  const category = $("[data-report-category]");
  const extSelect = $("[data-report-extension]");
  const what = $("[data-report-what]");
  const steps = $("[data-report-steps]");
  const email = $("[data-report-email]");
  const meta = $("[data-report-meta]");
  const extId = extSelect ? extSelect.value : "";
  const ext = EXTENSIONS.find((item) => item.id === extId) || null;
  const triedFixes = $$("[data-report-tried]:checked").map((box) => fixById(box.value)).filter(Boolean);
  return {
    category: category ? category.value : "",
    extensionId: extId,
    extensionName: ext ? ext.name : "",
    whatHappened: what ? what.value.trim() : "",
    steps: steps ? steps.value.trim() : "",
    tried: triedFixes.map((fix) => fix.title).join("; "),
    email: email ? email.value.trim() : "",
    metadata: meta && meta.checked ? collectReportMetadata() : null
  };
}

function reportTextFromPayload(payload) {
  const lines = [
    "TeleForge bug report",
    `Problem: ${ISSUE_CATEGORY_LABELS[payload.category] || payload.category || "Not chosen"}`,
    `Extension: ${payload.extensionName || "Not about one extension"}`,
    `What happened: ${payload.whatHappened || ""}`,
    `Steps: ${payload.steps || "Not given"}`,
    `Fixes tried: ${payload.tried || "None listed"}`,
    `Contact email: ${payload.email || "Not given"}`
  ];
  if (payload.metadata) {
    lines.push("Attached browser and extension details:");
    const labels = [
      ["appVersion", "TeleForge web version"],
      ["userAgent", "Browser ID (user agent)"],
      ["platform", "Platform"],
      ["language", "Language"],
      ["timezone", "Time zone"],
      ["screen", "Screen"],
      ["viewport", "Window size"],
      ["colorScheme", "Theme"],
      ["displayMode", "Display mode"],
      ["online", "Online"],
      ["pagePath", "Page path"],
      ["statusLabel", "Service status shown"],
      ["serviceHandler", "Telegram handler"],
      ["extensionName", "Selected extension"],
      ["extensionVersion", "Extension version"],
      ["collectedAt", "Collected at"]
    ];
    labels.forEach(([key, label]) => {
      const value = payload.metadata[key];
      if (value === undefined || value === "") return;
      lines.push(`  ${label}: ${typeof value === "boolean" ? (value ? "yes" : "no") : value}`);
    });
  } else {
    lines.push("Browser and extension details: not attached");
  }
  return lines.join("\n");
}

function renderReportFallback(payload, { staticCopy = false } = {}) {
  reportFallbackText = reportTextFromPayload(payload);
  const box = $("[data-report-fallback]");
  const title = $("[data-report-fallback-title]");
  const note = $("[data-report-fallback-note]");
  if (title) title.textContent = staticCopy ? "This copy has no TeleForge server" : "The report was not sent";
  if (note) {
    note.textContent = staticCopy
      ? "Copy the report text and send it to the team. Do not include passwords or bot tokens."
      : "Check your connection and press Send bug report again. Or copy the report text and send it to the team.";
  }
  if (box) box.hidden = false;
  const mail = $("[data-report-mailto]");
  if (mail) {
    const subject = `TeleForge bug report: ${ISSUE_CATEGORY_LABELS[payload.category] || "Problem"}`;
    mail.href = `mailto:hello@teleforge.com?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(reportFallbackText.slice(0, 1800))}`;
  }
}

function renderReportDone() {
  const form = $("#reportForm");
  const done = $("[data-report-done]");
  const sent = troubleshootSent || {};
  if (form) form.hidden = true;
  if (done) done.hidden = false;
  const ref = $("[data-report-done-ref]");
  if (ref) ref.textContent = sent.ref || "";
  const receipt = $("[data-report-done-receipt]");
  if (receipt) {
    const count = Number(sent.metadataCount) || 0;
    const rows = [
      ["Problem", ISSUE_CATEGORY_LABELS[sent.category] || sent.category || "Other"],
      ["Extension", sent.extensionName || "Not about one extension"],
      ["Contact email", sent.email || "Not given"],
      ["Browser and extension details", sent.metadataAttached ? `Attached (${count} item${count === 1 ? "" : "s"})` : "Not attached"],
      ["Account", sent.signedIn ? `Signed in as ${sent.accountEmail || "your account"}` : "Guest report"]
    ];
    receipt.innerHTML = rows.map(([label, value]) => `<div><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(String(value))}</dd></div>`).join("");
  }
  const status = $("[data-report-status]");
  if (status) status.textContent = `Bug report sent. Reference ${sent.ref || ""}.`;
  if (done) done.focus();
}

function resetTroubleshootReport() {
  const form = $("#reportForm");
  const done = $("[data-report-done]");
  const fallback = $("[data-report-fallback]");
  if (form) form.reset();
  const email = $("[data-report-email]");
  if (email) delete email.dataset.autofilled;
  clearReportError();
  if (fallback) fallback.hidden = true;
  reportFallbackText = "";
  troubleshootSent = null;
  if (done) done.hidden = true;
  if (form) form.hidden = false;
  prefillReportEmail();
  updateReportCounter();
  updateReportMeta();
  const status = $("[data-report-status]");
  if (status) status.textContent = "";
  const what = $("[data-report-what]");
  if (what) what.focus({ preventScroll: true });
}

function setReportBusy(busy) {
  const button = $("[data-report-submit]");
  if (!button) return;
  button.disabled = busy;
  button.classList.toggle("is-loading", busy);
  button.setAttribute("aria-busy", String(busy));
  const label = button.querySelector("span");
  if (label) label.textContent = busy ? "Sending…" : "Send bug report";
}

async function sendBugReport(event) {
  if (event) event.preventDefault();
  if (troubleshootBusy) return;
  clearReportError();
  const fallback = $("[data-report-fallback]");
  if (fallback) fallback.hidden = true;
  reportFallbackText = "";
  const payload = currentReportPayload();
  const fields = {};
  if (!ISSUE_CATEGORY_LABELS[payload.category]) fields.category = "Choose the kind of problem you found.";
  if (payload.whatHappened.length < 20) fields.whatHappened = "Describe what happened in at least 20 characters.";
  if (payload.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(payload.email)) fields.email = "Enter a valid email address, or leave it empty.";
  if (Object.keys(fields).length) {
    setReportError(Object.values(fields)[0], fields);
    return;
  }
  if (!backend.available) {
    setReportError("This copy has no TeleForge server, so the report cannot be sent here.", {});
    renderReportFallback(payload, { staticCopy: true });
    return;
  }
  troubleshootBusy = true;
  setReportBusy(true);
  try {
    const data = await apiFetch("issues", { method: "POST", body: payload });
    const metadataCount = payload.metadata
      ? Object.values(payload.metadata).filter((value) => value !== "" && value !== undefined && value !== null).length
      : 0;
    troubleshootSent = {
      ref: String(data.ref || ""),
      category: payload.category,
      extensionName: payload.extensionName,
      email: payload.email,
      metadataAttached: Boolean(data.metadataAttached),
      metadataCount,
      signedIn: Boolean(currentUser),
      accountEmail: currentUser ? currentUser.email : ""
    };
    renderReportDone();
    showToast(`Bug report sent. Reference ${troubleshootSent.ref}.`);
  } catch (error) {
    setReportError(error.message || "Could not send the report. Check your connection and try again.", error.fields || {});
    renderReportFallback(payload, { staticCopy: false });
  } finally {
    troubleshootBusy = false;
    setReportBusy(false);
  }
}

function wireTroubleshoot() {
  const dialog = troubleshootDialogEl();
  if (!dialog) return;
  renderTroubleshootBase();
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("submit", (event) => {
    if (event.target instanceof Element && event.target.id === "reportForm") sendBugReport(event);
  });
  dialog.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.matches("[data-faq-search]")) {
      faqQuery = target.value.trim().toLowerCase();
      renderFaq();
    } else if (target.matches("[data-report-what]")) {
      updateReportCounter();
      clearReportFieldError("whatHappened");
    } else if (target.matches("[data-report-email]")) {
      clearReportFieldError("email");
    }
  });
  dialog.addEventListener("change", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.matches("[data-report-meta]") || target.matches("[data-report-extension]")) updateReportMeta();
    else if (target.matches("[data-report-category]")) clearReportFieldError("category");
  });
  dialog.addEventListener("cancel", (event) => {
    const active = document.activeElement;
    if (active instanceof Element && active.matches("[data-faq-search]") && faqQuery) {
      event.preventDefault();
      faqQuery = "";
      active.value = "";
      renderFaq();
    }
  });
  dialog.querySelectorAll("[data-troubleshoot-tab]").forEach((button) => {
    button.addEventListener("keydown", (event) => {
      if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const tabs = ["fixes", "faq", "report"];
      const current = tabs.indexOf(button.dataset.troubleshootTab);
      let next = current;
      if (event.key === "ArrowRight") next = (current + 1) % tabs.length;
      else if (event.key === "ArrowLeft") next = (current + tabs.length - 1) % tabs.length;
      else if (event.key === "Home") next = 0;
      else next = tabs.length - 1;
      showTroubleshootTab(tabs[next]);
      const target = dialog.querySelector(`[data-troubleshoot-tab="${tabs[next]}"]`);
      if (target) target.focus();
    });
  });
}

function renderLibrary() {
  if (!libraryList) return;
  const addedExts = EXTENSIONS.filter((ext) => state.added.has(ext.id));
  const count = addedExts.length;

  libraryCount.textContent = String(count);
  libraryBtn.setAttribute("aria-label", `My extensions, ${count} added`);
  libraryBtn.classList.toggle("has-items", count > 0);
  if (lastRenderedCount !== null && count > lastRenderedCount) {
    libraryCount.classList.remove("is-bumped");
    void libraryCount.offsetWidth;
    libraryCount.classList.add("is-bumped");
  }
  lastRenderedCount = count;

  const loading = libraryLoading;
  if (libraryLead && libraryTab === "saved") {
    libraryLead.textContent = loading
      ? "Checking your account and loading your saved extensions and submissions…"
      : currentUser
        ? "Extensions saved to your account. They follow you to every device you sign in to."
        : backend.available
          ? "Extensions saved in this browser. Sign in to keep them on every device."
          : "Extensions you added on this device. They stay saved when you come back.";
  }
  if (libraryNote) {
    libraryNote.textContent = backend.available
      ? "Add opens Telegram to connect the extension. Remove takes it out of this list."
      : "Demo store: this list is saved in this browser only. It is not connected to Telegram.";
  }
  if (libraryAccount) {
    libraryAccount.hidden = !backend.available || loading;
    if (backend.available && !loading) {
      libraryAccount.innerHTML = currentUser
        ? `<span class="library-account-copy">${icon("user")}<span>Signed in as <strong>${escapeHTML(currentUser.name)}</strong></span></span>
           <button class="library-account-btn" type="button" data-open-account>Account</button>`
        : `<span class="library-account-copy">${icon("user")}<span>Browsing as a guest. Sign in to sync this list and send submissions.</span></span>
           <button class="library-account-btn library-account-btn--primary" type="button" data-open-account-from-library>Sign in</button>`;
    }
  }

  const librarySkeleton = Array.from({ length: 4 }, () => `
    <li class="library-item library-item--skeleton" aria-hidden="true">
      <span class="skeleton skeleton-avatar"></span>
      <div class="library-item-copy">
        <span class="skeleton skeleton-line skeleton-line--65"></span>
        <span class="skeleton skeleton-line skeleton-line--40"></span>
      </div>
      <span class="skeleton skeleton-pill skeleton-pill--sm"></span>
    </li>`).join("") + `<li class="sr-only" role="status">Loading your saved extensions…</li>`;
  const libraryErrorHTML = libraryError ? `
    <li class="library-error" role="alert">
      <span class="library-error-icon" aria-hidden="true">${icon("bell")}</span>
      <div class="library-error-copy">
        <strong>Could not refresh your saved list</strong>
        <p>${escapeHTML(libraryError)}</p>
      </div>
      <button class="btn btn--light library-error-btn" type="button" data-retry-library>${icon("loop")}<span>Try again</span></button>
    </li>` : "";
  libraryList.setAttribute("aria-busy", String(loading));
  libraryList.innerHTML = loading
    ? librarySkeleton
    : addedExts.length
    ? libraryErrorHTML + addedExts.map((ext) => {
      const id = escapeHTML(ext.id);
      const name = escapeHTML(ext.name);
      return `
      <li class="library-item">
        <span class="ext-icon ext-icon--sm tile--${id}" aria-hidden="true">${icon(ext.icon)}</span>
        <div class="library-item-copy">
          <strong>${name}</strong>
          <span class="library-item-sub">${categoryLabel(ext.category)}${ext.community ? " · Community listing" : ` · ${ext.rating.toFixed(1)} rating`}${telegramConnected.has(ext.id) ? " · Connected in Telegram" : ""}</span>
          <span class="library-item-time">${icon("clock")}Added ${formatRelative(addedAt[ext.id])}</span>
          <span class="library-item-status" data-library-status="${id}">${libraryStatusChipsHTML(ext)}</span>
        </div>
        <div class="library-item-actions">
          <a class="mini-link" href="#/extension/${id}" data-close-library>Details</a>
          <a class="mini-link mini-link--tg" href="${escapeHTML(telegramHandoffURL(ext))}" target="_blank" rel="noopener noreferrer" aria-label="Open ${name} in Telegram">${icon("send")}<span>Telegram</span></a>
          <button class="remove-btn" type="button" data-remove="${id}" aria-label="Remove ${name}">
            ${icon("close")}<span>Remove</span>
          </button>
        </div>
      </li>`;
    }).join("")
    : libraryErrorHTML || `
      <li class="library-empty">
        <span class="library-empty-icon" aria-hidden="true">${icon("grid")}</span>
        <strong>No extensions yet</strong>
        <p>Tap Add on any extension in the store. It will wait for you here on your next visit.</p>
        <a class="btn btn--primary" href="#browse" data-close-library>Browse extensions ${icon("arrow-right")}</a>
      </li>`;

  if (libraryMore) libraryMore.hidden = loading || addedExts.length === 0;

  if (libraryPresets) {
    const appliedList = (typeof PRESETS !== "undefined" ? PRESETS : []).filter((preset) => appliedPresets.has(preset.id));
    libraryPresets.hidden = loading || appliedList.length === 0;
    if (libraryPresetCount) libraryPresetCount.textContent = String(appliedList.length);
    if (libraryPresetList) {
      libraryPresetList.innerHTML = appliedList.map((preset) => {
        const names = presetNameList(preset);
        const sub = names.length ? names.join(" · ") : "Macro pack · no extension needed";
        return `
      <li class="library-preset-item">
        <span class="library-preset-icon" aria-hidden="true">${icon(preset.icon)}</span>
        <div class="library-preset-copy">
          <strong>${escapeHTML(preset.name)}</strong>
          <span>${escapeHTML(sub)} · v${escapeHTML(preset.version)}</span>
        </div>
        <div class="library-preset-actions">
          <button class="mini-link" type="button" data-preset-download="${escapeHTML(preset.id)}" aria-label="Download JSON file for ${escapeHTML(preset.name)}">${icon("download")}<span>Download</span></button>
          <button class="remove-btn" type="button" data-preset-remove="${escapeHTML(preset.id)}" aria-label="Remove preset ${escapeHTML(preset.name)}">${icon("close")}<span>Remove</span></button>
        </div>
      </li>`;
      }).join("");
    }
  }

  librarySubmissions.hidden = false;
  const countPill = $("#submissionCount");
  if (countPill) countPill.textContent = loading ? "…" : String(submissions.length);
  submissionList.setAttribute("aria-busy", String(loading || Boolean(withdrawingRef || sendingRef)));
  const submissionSkeleton = Array.from({ length: 2 }, () => `
    <li class="sub-item sub-item--skeleton" aria-hidden="true">
      <div class="sub-top">
        <span class="skeleton skeleton-line skeleton-line--45 sub-skeleton-title"></span>
        <span class="skeleton skeleton-pill skeleton-pill--sm"></span>
      </div>
      <span class="skeleton skeleton-text sub-skeleton-row"></span>
      <span class="skeleton skeleton-text skeleton-text--short sub-skeleton-row"></span>
      <div class="sub-meta">
        <span class="skeleton skeleton-line skeleton-line--35"></span>
        <span class="skeleton skeleton-line skeleton-line--35"></span>
      </div>
      <div class="sub-actions">
        <span class="skeleton skeleton-btn"></span>
        <span class="skeleton skeleton-btn"></span>
      </div>
    </li>`).join("") + `<li class="sr-only" role="status">Loading your submissions…</li>`;
  submissionList.innerHTML = loading ? submissionSkeleton : !submissions.length ? `
    <li class="library-empty library-empty--sub">
      <span class="library-empty-icon" aria-hidden="true">${icon("list")}</span>
      <strong>No submissions yet</strong>
      <p>Built something for Telegram? Send it to the review queue. A real person reads every submission, and you can track the status here.</p>
      <button class="btn btn--primary" type="button" data-open-builder>Submit an extension ${icon("arrow-right")}</button>
    </li>` : submissions.map((item) => {
    const local = isLocalSubmission(item);
    const meta = local ? LOCAL_STATUS_META : statusMeta(item.status);
    const open = !item.status || item.status === "pending" || item.status === "changes_requested";
    const withdrawing = withdrawingRef === item.ref;
    const sending = sendingRef === item.ref;
    const busy = withdrawing || sending;
    const ref = escapeHTML(item.ref);
    const name = escapeHTML(item.name);
    const when = item.updatedAt ? `Updated ${formatRelative(item.updatedAt)}` : `Submitted ${formatRelative(item.createdAt)}`;
    const mediaCount = safeMediaList(item.media).length;
    // The full auto-review report replaces the one-line auto note; a person's note still shows on its own.
    const engineReport = item.engine ? adminEngineReportHTML(item.engine, { builder: true }) : "";
    const noteIsReportSummary = Boolean(engineReport && item.reviewNote && item.engine.summary && item.reviewNote === item.engine.summary);
    return `
    <li class="sub-item">
      <div class="sub-top">
        <strong>${name}</strong>
        <span class="sub-status sub-status--${meta.cls}"><i aria-hidden="true"></i>${meta.label}</span>
      </div>
      <p class="sub-pitch">“${escapeHTML(item.pitch)}”</p>
      ${item.reviewNote && !noteIsReportSummary ? `<p class="sub-note">${icon("bell")}<span><strong>Reviewer note:</strong> ${escapeHTML(item.reviewNote)}</span></p>` : ""}
      ${engineReport}
      ${showcaseNoteHTML(item.showcaseRequest)}
      ${local && backend.available ? `<p class="sub-note sub-note--local">${icon("lock")}<span><strong>Saved in this browser only.</strong> ${currentUser ? "Press Send to review to send it to the review queue." : "Sign in, then press Send to review to send it to the review queue."}</span></p>` : ""}
      <div class="sub-meta">
        <span class="sub-meta-ref">Ref ${ref}</span>
        <span>${escapeHTML(categoryLabel(item.category))}</span>
        ${mediaCount ? `<span>${mediaCount} showcase file${mediaCount === 1 ? "" : "s"}</span>` : ""}
        <span class="sub-meta-time">${when}</span>
      </div>
      <div class="sub-actions">
        ${item.link ? `<button class="sub-btn sub-btn--test" type="button" data-open-builder-test data-test-link="${escapeHTML(item.link)}" data-test-name="${name}" data-test-ref="${ref}" aria-label="Test ${name} in Telegram">${icon("send")}<span>Test in Telegram</span></button>` : ""}
        ${item.status === "approved" && item.publishedId ? `<a class="sub-btn sub-btn--view" href="#/extension/${escapeHTML(item.publishedId)}" data-close-library>${icon("arrow-up-right")}<span>View in store</span></a>` : ""}
        ${item.status === "approved" && !(item.showcaseRequest && item.showcaseRequest.status === "pending") ? `<button class="sub-btn sub-btn--edit" type="button" data-edit-showcase="${ref}" aria-label="Edit showcase media for ${name}">${icon("pen")}<span>Edit showcase</span></button>` : ""}
        ${open ? `${local && backend.available ? `<button class="sub-btn sub-btn--send${sending ? " is-loading" : ""}" type="button" data-send-submission="${ref}" aria-label="Send ${name} to the review queue"${busy ? " disabled aria-busy=\"true\"" : ""}>${sending ? icon("loop") : icon("send")}<span>${sending ? "Sending…" : "Send to review"}</span></button>` : ""}<button class="sub-btn sub-btn--edit" type="button" data-edit-submission="${ref}" aria-label="Edit ${name}"${busy ? " disabled" : ""}>${icon("pen")}<span>Edit</span></button>
        <button class="sub-btn sub-btn--withdraw${withdrawing ? " is-loading" : ""}" type="button" data-withdraw="${ref}" aria-label="${withdrawing ? "Withdrawing" : (local ? "Remove" : "Withdraw")} ${name}"${busy ? " disabled aria-busy=\"true\"" : ""}>${withdrawing ? "" : icon("close")}<span>${withdrawing ? "Withdrawing…" : (local ? "Remove" : "Withdraw")}</span></button>` : ""}
      </div>
    </li>`;
  }).join("");
}

async function withdrawSubmission(ref) {
  if (withdrawingRef || sendingRef) return;
  const target = submissions.find((item) => item.ref === ref);
  if (target && isLocalSubmission(target)) {
    /* Browser-saved submissions are removed here only; nothing is sent to the server. */
    submissions = submissions.filter((item) => item.ref !== ref);
    saveLocalSubmissions();
    renderLibrary();
    showToast(backend.available ? "Removed from this browser" : "Submission withdrawn");
    return;
  }
  if (backend.available && currentUser) {
    withdrawingRef = ref;
    renderLibrary();
    try {
      applyMe(await apiFetch(`me/submissions/${encodeURIComponent(ref)}`, { method: "DELETE" }));
      showToast("Submission withdrawn");
    } catch (error) {
      if (error.status === 401) {
        handleSessionLost();
        return;
      }
      showToast(error.message || "Could not withdraw the submission. Try again.");
    } finally {
      withdrawingRef = "";
      renderLibrary();
    }
    return;
  }
  submissions = submissions.filter((item) => item.ref !== ref);
  saveLocalSubmissions();
  renderLibrary();
}

/* Send a browser-saved submission to the review queue on the signed-in account. */
async function sendLocalSubmission(ref) {
  if (sendingRef || withdrawingRef) return;
  const item = submissions.find((sub) => sub.ref === ref);
  if (!item || !isLocalSubmission(item) || !backend.available) return;
  if (!currentUser) {
    if (libraryDialog.open) libraryDialog.close();
    openAccountDialog({
      mode: "signin",
      lead: "Sign in to send this submission to the review queue. It stays saved in this browser until then.",
      after: () => sendLocalSubmission(ref)
    });
    return;
  }
  sendingRef = ref;
  libraryError = "";
  renderLibrary();
  try {
    const fields = {
      name: String(item.name || "").trim(),
      category: String(item.category || ""),
      pitch: String(item.pitch || "").trim(),
      link: String(item.link || "").trim(),
      email: String(item.email || currentUser.email || "").trim(),
      privacy: String(item.privacy || "").trim(),
      worksIn: Array.isArray(item.worksIn) ? item.worksIn.map(String) : [],
      notes: String(item.notes || "").trim(),
      media: safeMediaList(item.media).map((media) => media.url),
      checklist: Array.isArray(item.checklist) ? item.checklist : [],
      methods: Array.isArray(item.methods) ? item.methods : [],
      clients: Array.isArray(item.clients) ? item.clients : []
    };
    const result = await apiFetch("me/submissions", { method: "POST", body: fields });
    const created = result.submission;
    const sentName = created && created.name ? created.name : item.name;
    /* The browser copy is now on the account, so drop it to avoid a duplicate card. */
    submissions = submissions.filter((sub) => sub.ref !== ref);
    saveLocalSubmissions();
    applyMe(result);
    showToast(`Sent to review: ${sentName}`);
    pushLiveEvent(`You submitted <strong>${escapeHTML(sentName)}</strong> for review`);
  } catch (error) {
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    const message = error.fields ? Object.values(error.fields)[0] : (error.message || "Could not send the submission. Try again.");
    showToast(message);
  } finally {
    sendingRef = "";
    renderLibrary();
  }
}

async function refreshLibraryFromServer() {
  libraryError = "";
  try {
    applyMe(await apiFetch("me"));
  } catch (error) {
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    libraryError = error.message || "The TeleForge server did not answer. Check your connection, then try again.";
  } finally {
    libraryLoading = false;
    renderLibrary();
  }
}

async function retryLibraryLoad() {
  if (!backend.available || !currentUser) return;
  if (state.added.size === 0) libraryLoading = true;
  libraryError = "";
  renderLibrary();
  await refreshLibraryFromServer();
}

function openLibraryDialog() {
  closeMobileNav();
  if (accountDialog && accountDialog.open) accountDialog.close();
  const troubleshootDialog = $("#troubleshootDialog");
  if (troubleshootDialog && troubleshootDialog.open) troubleshootDialog.close();
  statsLoaded = false;
  if (libraryTab !== "saved") setLibraryTab("saved");
  const refreshFromServer = backend.available && Boolean(currentUser);
  /* Show skeleton rows only when there is no saved list to show yet. */
  if (refreshFromServer && state.added.size === 0) libraryLoading = true;
  libraryError = "";
  renderLibrary();
  if (appliedPresets.size) preparePresetData().catch(() => {});
  if (state.added.size && typeof CHANGELOGS === "undefined") {
    loadDataScript("changelog").then(() => {
      if (libraryDialog.open) renderLibrary();
    }).catch(() => {});
  }
  openDialog(libraryDialog);
  libraryDialog.focus({ preventScroll: true });
  if (refreshFromServer) refreshLibraryFromServer();
}

/* ---------- Detail view ---------- */
function starsHTML(rating) {
  const filled = Math.round(rating);
  return `<span class="stars" aria-hidden="true">${Array.from({ length: 5 }, (_, index) =>
    `<svg class="icon star${index < filled ? " is-on" : ""}"><use href="#i-star"></use></svg>`).join("")}</span>`;
}

function addButtonHTML(ext, { large = false, labelAdd = "Add", labelAdded = "Added" } = {}) {
  const isAdded = state.added.has(ext.id);
  const cls = large ? "btn btn--primary add-btn detail-add" : "add-btn";
  const id = escapeHTML(ext.id);
  const name = escapeHTML(ext.name);
  return `<button class="${cls}${isAdded ? " is-added" : ""}" type="button" data-add="${id}" data-label-add="${labelAdd}" data-label-added="${labelAdded}" aria-pressed="${isAdded}" aria-label="${isAdded ? "Remove" : "Add"} ${name}">${icon(isAdded ? "check" : "plus")}<span>${isAdded ? labelAdded : labelAdd}</span></button>`;
}

function getRelated(ext) {
  const same = EXTENSIONS
    .filter((item) => item.category === ext.category && item.id !== ext.id)
    .sort((a, b) => b.installs - a.installs);
  const others = EXTENSIONS
    .filter((item) => item.category !== ext.category)
    .sort((a, b) => b.installs - a.installs);
  return [...same, ...others].slice(0, 3);
}

function notFoundHTML() {
  return `
    <div class="container">
      <div class="detail-empty">
        <span class="detail-empty-icon" aria-hidden="true">${icon("search")}</span>
        <h1 id="detailTitle">We could not find that extension</h1>
        <p>The link may be old, or the extension may have moved. Head back to the store to keep browsing.</p>
        <a class="btn btn--primary" href="#browse">Back to the store ${icon("arrow-right")}</a>
      </div>
    </div>`;
}

function detailErrorHTML() {
  return `
    <div class="container">
      <div class="detail-empty detail-empty--error" role="alert">
        <span class="detail-empty-icon" aria-hidden="true">${icon("bell")}</span>
        <h1 id="detailTitle">We could not load this listing</h1>
        <p>The TeleForge server did not answer. Check your connection, then try again. Your saved list and the sample store still work.</p>
        <div class="empty-actions">
          <button class="btn btn--primary" type="button" data-retry-detail>${icon("loop")}<span>Try again</span></button>
          <a class="btn btn--light" href="#browse">Back to the store</a>
        </div>
      </div>
    </div>`;
}

/* ---------- Interactive feature demo ---------- */
let liveDemo = null;

function demoConfigFor(ext) {
  if (typeof DEMO_SCENES === "undefined" || !ext) return null;
  const conf = DEMO_SCENES[ext.id];
  if (!conf || !Array.isArray(conf.tabs) || !conf.tabs.length) return null;
  return conf;
}

function demoStop() {
  if (!liveDemo) return;
  window.clearTimeout(liveDemo.timer);
  window.clearTimeout(liveDemo.loopTimer);
  liveDemo = null;
}

function liveDemoHTML(ext, detail) {
  const conf = demoConfigFor(ext);
  if (!conf) {
    return `
        <aside class="detail-preview" aria-label="Sample ${ext.name} conversation">
          <div class="preview-window">
            <div class="chat-head">
              <div class="chat-avatar tile--${ext.id}" aria-hidden="true">${icon(ext.icon)}</div>
              <div class="chat-who">
                <strong>${ext.name}</strong>
                <span><i></i> bot · online</span>
              </div>
              <span class="chat-dots" aria-hidden="true"><i></i><i></i><i></i></span>
            </div>
            <div class="chat-body">
              <div class="chat-day">Today · 09:41</div>
              <div class="bubble bubble--user">${detail.demo.ask}</div>
              <div class="bubble bubble--bot">
                <div class="bot-name">${icon(ext.icon)} ${ext.name}</div>
                <p>${detail.demo.intro}</p>
                ${detail.demo.lines.map((line, index) => `
                  <div class="summary-item"><span>${index + 1}</span><p>${line}</p></div>`).join("")}
              </div>
            </div>
            <div class="chat-compose">
              <span>Message ${ext.name}…</span>
              <span class="compose-send" aria-hidden="true">${icon("send")}</span>
            </div>
          </div>
          <p class="preview-caption">Sample conversation · Demo preview</p>
        </aside>`;
  }
  const name = escapeHTML(ext.name);
  const tabs = conf.tabs.map((scene, index) => `<button class="demo-tab${index === 0 ? " is-active" : ""}" type="button" data-demo-scene="${index}" aria-pressed="${index === 0}">${escapeHTML(scene.label || `Scene ${index + 1}`)}</button>`).join("");
  const quick = Array.isArray(conf.quick) ? conf.quick : [];
  const quickChips = quick.map((item, index) => `<button class="demo-quick-chip" type="button" data-demo-quick="${index}">${icon("bolt")}<span>${escapeHTML(item.label)}</span></button>`).join("");
  const panel = conf.panel && Array.isArray(conf.panel.items) ? conf.panel : null;
  let panelHTML = "";
  if (panel) {
    const tagLabel = (tag) => {
      const filter = (panel.filters || []).find((item) => item.id === tag);
      return filter ? filter.label : tag || "";
    };
    const filters = (panel.filters || []).map((filter, index) => `<button class="demo-filter" type="button" data-demo-filter="${escapeHTML(filter.id)}" aria-pressed="${index === 0 || filter.id === "all"}">${escapeHTML(filter.label)}</button>`).join("");
    const items = panel.items.map((item) => {
      const label = tagLabel(item.tag);
      const metaParts = [label, item.meta].filter(Boolean);
      return `<li class="demo-side-item" data-demo-tag="${escapeHTML(item.tag || "")}">
          <span class="demo-side-dot" aria-hidden="true"></span>
          <div class="demo-side-item-body">
            <strong>${escapeHTML(item.title)}</strong>
            ${item.text ? `<p>${escapeHTML(item.text)}</p>` : ""}
            ${metaParts.length ? `<small>${escapeHTML(metaParts.join(" · "))}</small>` : ""}
          </div>
        </li>`;
    }).join("");
    panelHTML = `
              <div class="demo-side" id="demoSidePanel" data-demo-side hidden>
                <div class="demo-side-head">
                  <div>
                    <small>${escapeHTML(panel.kicker || "Side panel")}</small>
                    <strong>${escapeHTML(panel.title || "Details")}</strong>
                  </div>
                  <button class="demo-side-close" type="button" data-demo-panel-close aria-label="Close side panel">${icon("close")}</button>
                </div>
                <p class="demo-side-sub">${escapeHTML(panel.subtitle || "")}</p>
                <div class="demo-filters" role="group" aria-label="Filter ${escapeHTML(panel.title || "panel")}">${filters}</div>
                <ul class="demo-side-list">${items}</ul>
                <p class="demo-side-empty" data-demo-empty hidden>${escapeHTML(panel.empty || "Nothing matches this filter.")}</p>
              </div>`;
  }
  return `
        <aside class="detail-preview live-demo" id="liveDemo" data-live-demo data-demo-ext="${escapeHTML(ext.id)}" aria-label="Interactive demo: ${name}">
          <div class="demo-topbar">
            <div class="demo-topbar-head">
              <span class="demo-kicker" data-demo-kicker><i aria-hidden="true"></i>Live demo · tap to try</span>
              <div class="demo-controls">
                <button type="button" data-demo-replay>${icon("loop")}<span>Replay</span></button>
                <button type="button" data-demo-autoplay aria-pressed="true">${icon("bolt")}<span>Pause loop</span></button>
              </div>
            </div>
            <div class="demo-tabs" role="group" aria-label="Demo scenes">${tabs}</div>
          </div>
          <div class="demo-stage">
            <div class="preview-window demo-window">
              <div class="chat-head">
                <div class="chat-avatar tile--${escapeHTML(ext.id)}" aria-hidden="true">${icon(ext.icon)}</div>
                <div class="chat-who">
                  <strong>${name}</strong>
                  <span><i></i> interactive demo · in Telegram</span>
                </div>
                <div class="demo-head-tools">
                  ${panel ? `<button class="demo-panel-btn" type="button" data-demo-panel-toggle aria-expanded="false" aria-controls="demoSidePanel">${icon("grid")}<span>Panel</span></button>` : ""}
                </div>
              </div>
              <div class="chat-body demo-body" data-demo-body aria-live="off"></div>
              <div class="demo-quick-tray" id="demoQuickTray" data-demo-tray hidden>
                <div class="demo-tray-head"><span>Quick replies</span><button class="demo-tray-close" type="button" data-demo-quick-close aria-label="Close quick replies">${icon("close")}</button></div>
                <div class="demo-tray-chips">${quickChips}</div>
              </div>
              <div class="chat-compose">
                <span class="demo-compose-text">Try a quick reply…</span>
                ${quick.length ? `<button class="demo-quick-btn" type="button" data-demo-quick-toggle aria-expanded="false" aria-controls="demoQuickTray">${icon("bolt")}<span>Quick replies</span></button>` : ""}
                <span class="compose-send" aria-hidden="true">${icon("send")}</span>
              </div>
              ${panelHTML}
            </div>
          </div>
          <div class="demo-footer">
            <p class="preview-caption">Interactive sandbox · no real messages are sent</p>
          </div>
        </aside>`;
}

function demoBotItemsHTML(items) {
  return (Array.isArray(items) ? items : []).map((item, index) => {
    const title = typeof item === "string" ? item : item.title;
    const text = typeof item === "string" ? "" : item.text || "";
    return `<div class="summary-item"><span>${index + 1}</span><p><strong>${escapeHTML(title || "")}</strong>${text ? `<em>${escapeHTML(text)}</em>` : ""}</p></div>`;
  }).join("");
}

/* CSP-safe bar sizes: set width and height through the CSSOM after the markup is in the page, never as inline style attributes. */
function applyBarSizes(root) {
  if (!root) return;
  root.querySelectorAll("[data-bar-width]").forEach((el) => {
    const value = Number(el.getAttribute("data-bar-width"));
    if (Number.isFinite(value)) el.style.width = `${Math.max(0, Math.min(100, value))}%`;
  });
  root.querySelectorAll("[data-bar-height]").forEach((el) => {
    const value = Number(el.getAttribute("data-bar-height"));
    if (Number.isFinite(value)) el.style.height = `${Math.max(0, Math.min(100, value))}%`;
  });
}

function demoReplyHTML(ext, reply) {
  const items = Array.isArray(reply.items) ? reply.items : [];
  return `
      <div class="bubble bubble--bot">
        <div class="bot-name">${icon(ext.icon)} ${escapeHTML(ext.name)}</div>
        ${reply.intro ? `<p>${escapeHTML(reply.intro)}</p>` : ""}
        ${items.length ? `<div class="demo-summary-list">${demoBotItemsHTML(items)}</div>` : ""}
        ${reply.note ? `<p class="demo-note">${escapeHTML(reply.note)}</p>` : ""}
        ${reply.widget ? `<div class="demo-widget" data-demo-widget>${demoWidgetInnerHTML(reply.widget)}</div>` : ""}
      </div>`;
}

function demoWidgetInnerHTML(widget) {
  const demo = liveDemo;
  if (!demo || !widget) return "";
  const title = escapeHTML(widget.title || "");
  if (widget.type === "checklist") {
    const items = Array.isArray(widget.items) ? widget.items : [];
    const states = items.map((item) => (demo.checks[item.id] !== undefined ? demo.checks[item.id] : Boolean(item.done)));
    const doneCount = states.filter(Boolean).length;
    const rows = items.map((item, index) => {
      const done = states[index];
      return `<button class="demo-check${done ? " is-done" : ""}" type="button" data-demo-check="${escapeHTML(item.id)}" aria-pressed="${done}">
          <span class="demo-check-box" aria-hidden="true">${icon("check")}</span>
          <span class="demo-check-label"><span>${escapeHTML(item.label)}</span>${item.meta ? `<small>${escapeHTML(item.meta)}</small>` : ""}</span>
        </button>`;
    }).join("");
    return `<div class="demo-widget-head"><strong>${title}</strong><small>${doneCount} of ${items.length} ${escapeHTML(widget.progress || "done")}</small></div>${widget.hint ? `<p class="demo-widget-hint">${escapeHTML(widget.hint)}</p>` : ""}<div class="demo-checks">${rows}</div>`;
  }
  const options = Array.isArray(widget.options) ? widget.options : [];
  const selected = options.find((option) => option.id === demo.choice) || null;
  const withVotes = options.some((option) => typeof option.votes === "number");
  const totalVotes = options.reduce((sum, option) => sum + (Number(option.votes) || 0), 0) + (selected && withVotes ? 1 : 0);
  const rows = options.map((option) => {
    const isSelected = Boolean(selected && selected.id === option.id);
    const meta = option.meta ? `<small>${escapeHTML(option.meta)}</small>` : "";
    let voteHTML = "";
    if (withVotes) {
      const count = (Number(option.votes) || 0) + (isSelected ? 1 : 0);
      const pct = totalVotes ? Math.round((count / totalVotes) * 100) : 0;
      voteHTML = `<span class="demo-votes">${count}<small>${pct}%</small></span><span class="demo-option-bar" aria-hidden="true"><i data-bar-width="${pct}"></i></span>`;
    }
    return `<button class="demo-option${isSelected ? " is-selected" : ""}" type="button" data-demo-option="${escapeHTML(option.id)}" aria-pressed="${isSelected}">
        <span class="demo-option-main"><strong>${escapeHTML(option.label)}</strong>${meta}</span>${voteHTML}
      </button>`;
  }).join("");
  let result = "";
  if (selected) {
    const text = [withVotes ? `Your vote: ${selected.label} (${(Number(selected.votes) || 0) + 1} votes).` : selected.result, !withVotes ? "" : selected.result || ""].filter(Boolean).join(" ");
    if (text) result = `<p class="demo-result" role="status">${escapeHTML(text)}</p>`;
  } else if (widget.hint) {
    result = `<p class="demo-result demo-result--hint">${escapeHTML(widget.hint)}</p>`;
  }
  return `<div class="demo-widget-head"><strong>${title}</strong>${withVotes ? `<small>${totalVotes} vote${totalVotes === 1 ? "" : "s"}</small>` : ""}</div><div class="demo-options">${rows}</div>${result}`;
}

/* ---------- Permissions and security breakdown ---------- */
const PERMISSION_KIND_ICONS = { Read: "search", Write: "send", Files: "grid", External: "globe", Payments: "wallet" };
const ACCESS_LABELS = { low: "Low access", medium: "Medium access", high: "High access" };
const ACCESS_LEAD = {
  low: "With low access, it can use only the chats and messages you choose.",
  medium: "With medium access, it can also reach another chat or a service you connect.",
  high: "With high access, it can act across many chats or handle money."
};
const ACCESS_LEGEND = [
  { level: "low", label: "Low", text: "Limited to what you send or pick in the chat where you added it." },
  { level: "medium", label: "Medium", text: "Reaches more than one chat or another service you connect." },
  { level: "high", label: "High", text: "Can act across many chats or handle money." }
];

function normalizePermission(permission) {
  if (typeof permission === "string") return { label: permission, kind: "Access", risk: "low", why: "", data: "" };
  return permission || { label: "", kind: "Access", risk: "low", why: "", data: "" };
}

function permissionRisk(risk) {
  return ["low", "medium", "high"].includes(risk) ? risk : "low";
}

function accessSummary(permissions) {
  const list = (Array.isArray(permissions) ? permissions : []).map(normalizePermission);
  const order = { low: 0, medium: 1, high: 2 };
  const top = list.reduce((max, permission) => (order[permissionRisk(permission.risk)] > order[max] ? permissionRisk(permission.risk) : max), "low");
  return { list, top, label: ACCESS_LABELS[top] || "Low access" };
}

function securityChecksHTML(checks) {
  return checks.map((item) => `
      <li class="security-check security-check--${item.state}">
        <span class="security-check-state">${escapeHTML(item.tag)}</span>
        <div><strong>${escapeHTML(item.label)}</strong><p>${escapeHTML(item.text)}</p></div>
      </li>`).join("");
}

function securityLegendHTML() {
  return `
      <details class="security-legend">
        <summary>How we rate access</summary>
        <ul>${ACCESS_LEGEND.map((item) => `<li><span class="risk-badge risk-badge--${item.level}">${item.label}</span><span>${escapeHTML(item.text)}</span></li>`).join("")}</ul>
        <p>Ratings describe what a permission can reach. They are not a score of how safe the code is.</p>
      </details>`;
}

function builtInSecurityHTML(ext, detail) {
  const name = escapeHTML(ext.name);
  const access = accessSummary(detail.permissions);
  const security = detail.security || {};
  const count = access.list.length;
  const countLabel = `${count} permission${count === 1 ? "" : "s"}`;
  const cards = access.list.map((permission) => {
    const risk = permissionRisk(permission.risk);
    const kind = permission.kind || "Access";
    return `
        <li class="perm-card perm-card--${risk}">
          <div class="perm-card-top">
            <span class="perm-kind">${icon(PERMISSION_KIND_ICONS[kind] || "lock")}${escapeHTML(kind)}</span>
            <span class="risk-badge risk-badge--${risk}">${risk.charAt(0).toUpperCase() + risk.slice(1)} risk</span>
          </div>
          <strong>${escapeHTML(permission.label)}</strong>
          ${permission.why ? `<p>${escapeHTML(permission.why)}</p>` : ""}
          ${permission.data ? `<div class="perm-data"><small>Can reach</small><span>${escapeHTML(permission.data)}</span></div>` : ""}
        </li>`;
  }).join("");
  const limits = (security.limits || []).map((item) => `<li>${icon("close")}<span>${escapeHTML(item)}</span></li>`).join("");
  const checks = securityChecksHTML([
    { state: "pass", tag: "Checked", label: "Listing review", text: "A TeleForge reviewer checked the listing details, links, and declared permissions." },
    { state: "pass", tag: "Published", label: "Permission list", text: `${countLabel} declared on this page, in plain words.` },
    { state: "none", tag: "Not done", label: "Code audit", text: "TeleForge has not audited the extension code line by line." },
    { state: "none", tag: "Not linked", label: "Privacy policy", text: "This built-in listing has no separate privacy policy link." }
  ]);
  return `
        <section class="detail-block detail-security" id="permissions" tabindex="-1" aria-labelledby="securityTitle">
          <div class="security-head">
            <div class="security-head-copy">
              <span class="security-kicker">${icon("shield")}Permissions and security</span>
              <h2 id="securityTitle">What ${name} can access</h2>
              <p class="security-lead">${name} asks for ${countLabel}. ${escapeHTML(ACCESS_LEAD[access.top] || ACCESS_LEAD.low)}</p>
            </div>
            <div class="security-score security-score--${access.top}">
              <small>Overall access</small>
              <strong>${access.label}</strong>
              <span>${countLabel} declared</span>
            </div>
          </div>
          <div class="security-perms">
            <h3 class="security-sub">Permissions (${count})</h3>
            <ul class="perm-grid">${cards}
            </ul>
            ${securityLegendHTML()}
          </div>
          <div class="security-grid">
            <div class="security-box">
              <h3>${icon("close")}What it cannot do</h3>
              <ul class="security-limits">${limits}</ul>
            </div>
            <div class="security-box">
              <h3>${icon("lock")}How it handles data</h3>
              <p>${escapeHTML(security.data || "")}</p>
              <dl class="security-facts">
                <div><dt>Data path</dt><dd>${escapeHTML(security.dataRoute || "Stays in Telegram")}</dd></div>
                <div><dt>Kept by the bot</dt><dd>${escapeHTML(security.retention || "See the privacy policy")}</dd></div>
              </dl>
            </div>
          </div>
          <div class="security-checks">
            <h3 class="security-sub">What TeleForge checked</h3>
            <ul class="security-check-list">${checks}</ul>
          </div>
          <p class="security-foot">${icon("shield")}<span>A listing review checks the details, links, and declared access on this page. It is not a line-by-line code audit. This built-in listing is a sample, and its access declarations are samples too.</span></p>
        </section>`;
}

function builtInPrivacyCardHTML(ext, detail) {
  const access = accessSummary(detail.permissions);
  const count = access.list.length;
  return `
          <div class="side-card side-card--privacy">
            <h3>${icon("shield")}Permissions and security</h3>
            <div class="privacy-summary">
              <span class="security-score security-score--${access.top}"><small>Overall access</small><strong>${access.label}</strong></span>
              <span class="privacy-count">${count} permission${count === 1 ? "" : "s"}</span>
            </div>
            <p class="side-note">Each permission is listed with what it can reach and how the data is handled.</p>
            <button class="side-link" type="button" data-security-jump><span>See the full breakdown</span>${icon("arrow-right")}</button>
          </div>`;
}

function communitySecurityHTML(ext) {
  let host = "the builder’s site";
  try {
    host = new URL(ext.link).hostname.replace(/^www\./, "");
  } catch (error) {
    host = "the builder’s site";
  }
  const safeHost = escapeHTML(host);
  const link = ext.link ? escapeHTML(ext.link) : "";
  const privacy = ext.privacy ? escapeHTML(ext.privacy) : "";
  const hasPolicy = Boolean(privacy);
  const advice = [
    "Open the extension link and check who runs it and what it asks for.",
    hasPolicy ? "Read its privacy policy before you share any data." : "Ask the builder for a privacy policy before you share any data.",
    "Give it only the chats and data you mean to share.",
    "Remove it from My extensions at any time."
  ].map((item) => `<li>${icon("check")}<span>${escapeHTML(item)}</span></li>`).join("");
  const links = `${link ? `<a class="security-link" href="${link}" target="_blank" rel="noopener noreferrer">${icon("arrow-up-right")}<span>Open ${safeHost}</span></a>` : ""}${privacy ? `<a class="security-link" href="${privacy}" target="_blank" rel="noopener noreferrer">${icon("shield")}<span>Read the privacy policy</span></a>` : ""}`;
  const checks = securityChecksHTML([
    { state: "pass", tag: "Checked", label: "Listing review", text: "A reviewer checked the link, the pitch, and the privacy policy before publishing." },
    { state: "pass", tag: "Checked", label: "Link and host", text: `Opens ${host} or a Telegram bot. TeleForge does not host or run it.` },
    { state: hasPolicy ? "pass" : "none", tag: hasPolicy ? "Provided" : "Not provided", label: "Privacy policy", text: hasPolicy ? "The builder shared a privacy policy link. Read it before you share data." : "The builder did not share a privacy policy link." },
    { state: "none", tag: "Not provided", label: "Permission list", text: "The builder has not declared which chats, files, or data the extension can reach." },
    { state: "none", tag: "Not done", label: "Code audit", text: "TeleForge has not reviewed the extension code." }
  ]);
  return `
          <section class="detail-block detail-security" id="permissions" tabindex="-1" aria-labelledby="securityTitle">
            <div class="security-head">
              <div class="security-head-copy">
                <span class="security-kicker">${icon("shield")}Permissions and security</span>
                <h2 id="securityTitle">What ${escapeHTML(ext.name)} can access</h2>
                <p class="security-lead">This community listing has not shared a permission list with TeleForge. Here is what a reviewer checked, and what is still unknown.</p>
              </div>
              <div class="security-score security-score--unknown">
                <small>Permission list</small>
                <strong>Not provided</strong>
                <span>Community listing</span>
              </div>
            </div>
            <div class="security-grid">
              <div class="security-box">
                <h3>${icon("search")}What to check before you add it</h3>
                <ul class="security-limits security-limits--advice">${advice}</ul>
                ${links ? `<div class="security-links">${links}</div>` : ""}
              </div>
              <div class="security-box">
                <h3>${icon("shield")}What TeleForge checked</h3>
                <ul class="security-check-list">${checks}</ul>
              </div>
            </div>
            <p class="security-foot">${icon("shield")}<span>TeleForge lists community extensions and does not host or audit their code. A reviewer checks the link, the pitch, and the privacy policy before publishing. Check the builder’s own pages before you share data with it.</span></p>
          </section>`;
}

function communityPrivacyCardHTML() {
  return `
          <div class="side-card side-card--privacy">
            <h3>${icon("shield")}Permissions and security</h3>
            <div class="privacy-summary">
              <span class="security-score security-score--unknown"><small>Permission list</small><strong>Not provided</strong></span>
            </div>
            <p class="side-note">The builder has not declared what this extension can reach. TeleForge did not review its code.</p>
            <button class="side-link" type="button" data-security-jump><span>See the security breakdown</span>${icon("arrow-right")}</button>
          </div>`;
}

/* ---------- Versioned changelog and release notes ---------- */
const CHANGELOG_TYPES = [
  { id: "new", label: "New", icon: "sparkles" },
  { id: "improve", label: "Improved", icon: "bolt" },
  { id: "fix", label: "Fixed", icon: "check" },
  { id: "web", label: "Telegram Web", icon: "globe" },
  { id: "security", label: "Security", icon: "shield" }
];
const CHANGELOG_WEB_STATUS = { works: "Works", fixed: "Fixed", limited: "Limited" };

function changelogTypeMeta(type) {
  return CHANGELOG_TYPES.find((item) => item.id === type) || CHANGELOG_TYPES[2];
}

function changelogTypeIds(release) {
  const changeTypes = release.changes.map((change) => change.type);
  const hasWebNotes = Array.isArray(release.web) && release.web.length > 0;
  return CHANGELOG_TYPES.map((type) => type.id).filter((id) => changeTypes.includes(id) || (id === "web" && hasWebNotes));
}

function builtInChangelogHTML(ext) {
  const releases = typeof CHANGELOGS !== "undefined" && Array.isArray(CHANGELOGS[ext.id]) ? CHANGELOGS[ext.id] : [];
  if (!releases.length) return "";
  const name = escapeHTML(ext.name);
  const total = releases.length;
  const latest = releases[0];
  const counts = { all: total };
  CHANGELOG_TYPES.forEach((type) => {
    counts[type.id] = releases.filter((release) => changelogTypeIds(release).includes(type.id)).length;
  });
  const filterItems = [{ id: "all", label: "All" }, ...CHANGELOG_TYPES.map((type) => ({ id: type.id, label: type.label }))];
  const filters = filterItems.map((item, index) => `
                <button class="changelog-filter${index === 0 ? " is-active" : ""}" type="button" data-changelog-filter="${item.id}" aria-pressed="${index === 0}">${escapeHTML(item.label)}<span class="changelog-filter-count">${counts[item.id]}</span></button>`).join("");
  const entries = releases.map((release, index) => {
    const types = changelogTypeIds(release);
    const badges = types.map((type) => {
      const meta = changelogTypeMeta(type);
      return `<span class="rel-tag rel-tag--${meta.id}">${icon(meta.icon)}${escapeHTML(meta.label)}</span>`;
    }).join("");
    const changes = release.changes.map((change) => {
      const meta = changelogTypeMeta(change.type);
      return `
              <li class="release-change release-change--${meta.id}">
                <span class="rel-tag rel-tag--${meta.id}">${icon(meta.icon)}${escapeHTML(meta.label)}</span>
                <p>${escapeHTML(change.text)}</p>
              </li>`;
    }).join("");
    const webNotes = Array.isArray(release.web) && release.web.length ? `
            <div class="release-web">
              <div class="release-web-head">${icon("globe")}<strong>Telegram Web compatibility</strong><span>${release.web.length} client note${release.web.length === 1 ? "" : "s"}</span></div>
              <ul class="release-web-list">${release.web.map((note) => {
                const status = CHANGELOG_WEB_STATUS[note.status] ? note.status : "works";
                return `
                <li class="release-web-note">
                  <div class="release-web-top"><span class="release-client">${escapeHTML(note.client || "Telegram Web")}</span><span class="release-status release-status--${status}">${escapeHTML(CHANGELOG_WEB_STATUS[status])}</span></div>
                  <p>${escapeHTML(note.text)}</p>
                </li>`;
              }).join(" ")}
              </ul>
            </div>` : "";
    const dateLabel = publishedDateLabel(release.date);
    const searchParts = [
      release.version,
      release.title,
      ...release.changes.map((change) => `${changelogTypeMeta(change.type).label} ${change.text}`),
      ...(Array.isArray(release.web) ? release.web : []).flatMap((note) => {
        const status = CHANGELOG_WEB_STATUS[note.status] ? note.status : "works";
        return [`${note.client || "Telegram Web"} ${CHANGELOG_WEB_STATUS[status]} ${note.text}`];
      })
    ];
    return `
            <li class="release${index === 0 ? " release--latest" : ""}" data-release data-release-types="${escapeHTML(types.join(" "))}" data-release-text="${escapeHTML(searchParts.join(" ").toLowerCase())}">
              <div class="release-head">
                <div class="release-version-row">
                  <span class="release-version">v${escapeHTML(release.version)}</span>
                  ${index === 0 ? "<span class=\"release-latest\">Latest</span>" : ""}
                  <time class="release-date" datetime="${escapeHTML(release.date)}">${escapeHTML(dateLabel)}</time>
                </div>
                <h3 class="release-title">${escapeHTML(release.title)}</h3>
                <div class="release-tags">${badges}</div>
              </div>
              <ul class="release-changes">${changes}
              </ul>${webNotes}
            </li>`;
  }).join("");
  return `
          <section class="detail-block detail-changelog" id="changelog" tabindex="-1" aria-labelledby="changelogTitle">
            <div class="changelog-head">
              <div class="changelog-head-copy">
                <span class="changelog-kicker">${icon("clock")}Release notes</span>
                <h2 id="changelogTitle">Changelog for ${name}</h2>
                <p class="changelog-lead">Every release, bug fix, and Telegram Web compatibility note in one log. Search by version, feature, or web client to see what changed.</p>
              </div>
              <div class="changelog-latest">
                <small>Latest release</small>
                <strong>v${escapeHTML(latest.version)}</strong>
                <span>${escapeHTML(publishedDateLabel(latest.date))} · ${total} release${total === 1 ? "" : "s"}</span>
              </div>
            </div>
            <div class="changelog-controls" role="search">
              <label class="sr-only" for="changelogSearch">Search release notes for ${name}</label>
              <div class="changelog-search">
                ${icon("search")}
                <input id="changelogSearch" type="search" autocomplete="off" spellcheck="false" placeholder="Search versions, fixes, or Telegram Web notes" data-changelog-search>
                <button class="changelog-reset" type="button" data-changelog-reset hidden>${icon("close")}<span>Reset</span></button>
              </div>
              <div class="changelog-filters" role="group" aria-label="Filter releases by type">${filters}
              </div>
            </div>
            <p class="changelog-count" role="status" aria-live="polite" data-changelog-count>Showing ${total} of ${total} releases</p>
            <ol class="changelog-list" id="changelogList">${entries}
            </ol>
            <div class="changelog-empty" data-changelog-empty hidden>
              <span class="changelog-empty-icon" aria-hidden="true">${icon("search")}</span>
              <strong>No releases match your search</strong>
              <p>Try another word or version, or show every release again.</p>
              <button class="btn btn--light changelog-reset-btn" type="button" data-changelog-reset>Show all releases</button>
            </div>
            <p class="changelog-foot">${icon("clock")}<span>Dates and versions match the details at the top of this page. Each release is a new version of ${name}, and the newest one is first.</span></p>
          </section>`;
}

function applyChangelogControls() {
  const section = document.getElementById("changelog");
  if (!section) return;
  const input = section.querySelector("[data-changelog-search]");
  const query = input ? input.value.trim().toLowerCase() : "";
  const tokens = query.split(/\s+/).filter(Boolean);
  const shortPatterns = tokens.map((token) => {
    if (token.length > 2) return null;
    const safe = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-z0-9])${safe}($|[^a-z0-9])`);
  });
  const activeFilter = section.querySelector("[data-changelog-filter][aria-pressed='true']");
  const filter = activeFilter ? activeFilter.dataset.changelogFilter : "all";
  const releases = Array.from(section.querySelectorAll("[data-release]"));
  let shown = 0;
  releases.forEach((release) => {
    const types = (release.dataset.releaseTypes || "").split(/\s+/);
    const text = release.dataset.releaseText || release.textContent.toLowerCase();
    const matchesType = filter === "all" || types.includes(filter);
    const matchesQuery = tokens.every((token, tokenIndex) => (shortPatterns[tokenIndex] ? shortPatterns[tokenIndex].test(text) : text.includes(token)));
    const visible = matchesType && matchesQuery;
    release.hidden = !visible;
    if (visible) shown += 1;
  });
  const count = section.querySelector("[data-changelog-count]");
  if (count) count.textContent = `Showing ${shown} of ${releases.length} releases`;
  const list = section.querySelector("#changelogList");
  if (list) list.hidden = shown === 0;
  const empty = section.querySelector("[data-changelog-empty]");
  if (empty) empty.hidden = shown !== 0;
  const inlineReset = section.querySelector(".changelog-reset[data-changelog-reset]");
  if (inlineReset) inlineReset.hidden = !(query || filter !== "all");
}

function resetChangelogControls() {
  const section = document.getElementById("changelog");
  if (!section) return;
  const input = section.querySelector("[data-changelog-search]");
  if (input) input.value = "";
  section.querySelectorAll("[data-changelog-filter]").forEach((button) => {
    const active = button.dataset.changelogFilter === "all";
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  applyChangelogControls();
  if (input) input.focus({ preventScroll: true });
}

function wireChangelog() {
  const findSearch = (event) => (event.target instanceof Element ? event.target.closest("[data-changelog-search]") : null);
  document.addEventListener("input", (event) => {
    if (findSearch(event)) applyChangelogControls();
  });
  document.addEventListener("keydown", (event) => {
    const input = findSearch(event);
    if (input && event.key === "Escape" && input.value) {
      event.preventDefault();
      input.value = "";
      applyChangelogControls();
    }
  });
}

function detailHTML(ext) {
  if (typeof DETAILS === "undefined" || !DETAILS[ext.id]) return communityDetailHTML(ext);
  const detail = DETAILS[ext.id];
  const cat = categoryLabel(ext.category);
  const related = getRelated(ext);
  const releases = typeof CHANGELOGS !== "undefined" && Array.isArray(CHANGELOGS[ext.id]) ? CHANGELOGS[ext.id] : [];

  const reviewCards = detail.reviews.map((review, index) => `
    <article class="review-card">
      ${starsHTML(review.stars)}
      <p>“${review.text}”</p>
      <div class="review-author">
        <span class="avatar review-initial a${(index % 4) + 1}" aria-hidden="true">${review.name.charAt(0)}</span>
        <div><strong>${review.name}</strong><span>${review.role}</span></div>
      </div>
    </article>`).join("");

  const relatedCards = related.map(cardHTML).join("");

  return `
    <div class="container">
      <nav class="breadcrumb" aria-label="Breadcrumb">
        <a href="#browse">${icon("arrow-left")}Store</a>
        <span aria-hidden="true">/</span>
        <span>${cat}</span>
        <span aria-hidden="true">/</span>
        <span class="breadcrumb-current" aria-current="page">${ext.name}</span>
      </nav>

      <article class="detail-hero">
        <div class="detail-main">
          <div class="detail-head">
            <div class="detail-icon ext-icon tile--${ext.id}" aria-hidden="true">${icon(ext.icon)}</div>
            <div class="detail-heading">
              <div class="detail-tags">
                <span class="tag tag--cat">${cat}</span>
                ${badgeHTML(ext)}
              </div>
              <h1 id="detailTitle"><span class="detail-title-text">${ext.name}</span><span class="verified" title="Verified by TeleForge" aria-label="Verified by TeleForge">${icon("check")}</span></h1>
              <p class="detail-tagline">${detail.tagline}</p>
            </div>
          </div>

          <div class="detail-meta">
            <span class="detail-rating">${starsHTML(ext.rating)}<strong>${ext.rating.toFixed(1)}</strong><small>(${ext.reviews} reviews)</small></span>
            <span class="detail-meta-item detail-adds" data-adds-for="${escapeHTML(ext.id)}">${ext.installsLabel} adds</span>
            <span class="detail-meta-item">${detail.worksIn.join(" · ")}</span>
          </div>

          <p class="detail-desc">${ext.desc}</p>

          <div class="detail-actions">
            ${addButtonHTML(ext, { large: true, labelAdd: "Add to My extensions", labelAdded: "Added to My extensions" })}
            <button class="btn btn--light" type="button" data-safe-telegram="${escapeHTML(ext.id)}" aria-label="Open ${ext.name} in Telegram">
              ${icon("send")}<span>Open in Telegram</span>
            </button>
            <button class="btn btn--light" type="button" data-copy-link>
              ${icon("copy")}<span>Copy link</span>
            </button>
          </div>
        </div>

        ${liveDemoHTML(ext, detail)}
      </article>

      ${installPanelHTML(ext)}

      <div class="detail-layout">
        <div class="detail-content">
          ${extensionStatusHTML(ext)}

          <section class="detail-block" aria-labelledby="aboutTitle">
            <h2 id="aboutTitle">About ${ext.name}</h2>
            <p>${detail.about}</p>
          </section>

          <section class="detail-block" aria-labelledby="featuresTitle">
            <h2 id="featuresTitle">What you can do</h2>
            <ul class="feature-list">
              ${detail.features.map((feature) => `
                <li class="feature-item">
                  <span class="feature-check" aria-hidden="true">${icon("check")}</span>
                  <div><strong>${feature.title}</strong><p>${feature.text}</p></div>
                </li>`).join("")}
            </ul>
          </section>

          <section class="detail-block" aria-labelledby="stepsTitle">
            <h2 id="stepsTitle">How it works</h2>
            <ol class="step-list">
              ${detail.steps.map((step, index) => `
                <li class="step-item">
                  <span class="step-num" aria-hidden="true">${index + 1}</span>
                  <p>${step}</p>
                </li>`).join("")}
            </ol>
          </section>

          ${builtInSecurityHTML(ext, detail)}

          ${builtInChangelogHTML(ext)}

          <section class="detail-block" id="reviews" aria-labelledby="reviewsTitle">
            <h2 id="reviewsTitle">Ratings and reviews</h2>
            <div class="reviews-summary">
              <strong class="reviews-score">${ext.rating.toFixed(1)}</strong>
              <div>
                ${starsHTML(ext.rating)}
                <small>Based on ${ext.reviews} reviews from Telegram users</small>
              </div>
            </div>
            <div class="review-list">${reviewCards}</div>
          </section>
        </div>

        <aside class="detail-side" aria-label="Extension details">
          <div class="side-card">
            <h3>At a glance</h3>
            <dl class="fact-list">
              <div><dt>Category</dt><dd>${cat}</dd></div>
              <div><dt>Developer</dt><dd>${detail.developer}</dd></div>
              <div><dt>Version</dt><dd>${detail.version}</dd></div>
              <div><dt>Last updated</dt><dd>${detail.updated}</dd></div>
              ${releases.length ? `<div><dt>Releases</dt><dd>${releases.length} version${releases.length === 1 ? "" : "s"} · <button class="fact-link" type="button" data-changelog-jump>See changelog</button></dd></div>` : ""}
              <div><dt>Works in</dt><dd>${detail.worksIn.join(", ")}</dd></div>
            </dl>
          </div>
          ${builtInPrivacyCardHTML(ext, detail)}
          <div class="side-card side-card--help">
            <h3>Not sure yet?</h3>
            <p class="side-note">Add it for free. Add opens Telegram to connect it. You can remove it from My extensions at any time.</p>
            ${addButtonHTML(ext, { labelAdd: "Add", labelAdded: "Added" })}
          </div>
        </aside>
      </div>

      <section class="detail-related" aria-labelledby="relatedTitle">
        <div class="detail-related-head">
          <h2 id="relatedTitle">More extensions <em>to explore</em></h2>
          <a class="text-link" href="#browse">See all ${icon("arrow-right")}</a>
        </div>
        <div class="ext-grid">${relatedCards}</div>
      </section>

      <div class="detail-mobile-bar" id="detailMobileBar" aria-label="Add ${ext.name}">
        <div class="detail-mobile-bar-info">
          <span class="ext-icon ext-icon--xs tile--${ext.id}" aria-hidden="true">${icon(ext.icon)}</span>
          <div><strong>${ext.name}</strong><span>${cat} · ${ext.rating.toFixed(1)} rating</span></div>
        </div>
        ${addButtonHTML(ext, { large: true, labelAdd: "Add", labelAdded: "Added" })}
      </div>
    </div>`;
}

/* ---------- Community listings published from review ---------- */
function isTelegramURL(value) {
  try {
    const host = new URL(value).hostname.toLowerCase().replace(/^www\./, "");
    return host === "t.me" || host === "telegram.me" || host === "telegram.dog";
  } catch (error) {
    return false;
  }
}

function publishedDateLabel(iso) {
  const value = String(iso == null ? "" : iso).trim();
  /* A plain YYYY-MM-DD release date is a calendar day, not a UTC instant. Keep that day in every time zone. */
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const day = new Date(`${value}T00:00:00Z`);
    if (!Number.isFinite(day.getTime())) return "Recently";
    return day.toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Recently";
  return date.toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" });
}

function showcaseHTML(ext) {
  const media = safeMediaList(ext.media);
  if (!media.length) return "";
  const name = escapeHTML(ext.name);
  const photos = [];
  const items = media.map((item, index) => {
    const url = escapeHTML(item.url);
    if (item.type === "video") {
      return `
        <figure class="showcase-item showcase-item--video">
          <video controls preload="metadata" playsinline src="${url}" aria-label="${name} showcase video ${index + 1}"></video>
        </figure>`;
    }
    const photoIndex = photos.push(item.url) - 1;
    return `
      <button class="showcase-item showcase-item--image" type="button" data-showcase-open="${photoIndex}" aria-label="View ${name} photo ${photoIndex + 1} larger">
        <img src="${url}" alt="${name} showcase photo ${photoIndex + 1}" loading="lazy" decoding="async">
      </button>`;
  }).join("");
  const dialog = photos.length ? `
    <dialog class="showcase-lightbox" id="showcaseLightbox" aria-label="${name} showcase photos">
      <button class="dialog-close showcase-lightbox-close" type="button" data-showcase-close aria-label="Close photo">${icon("close")}</button>
      <img id="showcaseLightboxImage" alt="${name} showcase photo" decoding="async">
      <div class="showcase-lightbox-nav">
        <button class="btn btn--light" type="button" data-showcase-step="-1" aria-label="Previous photo">${icon("arrow-left")}</button>
        <span id="showcaseLightboxCount" aria-live="polite"></span>
        <button class="btn btn--light" type="button" data-showcase-step="1" aria-label="Next photo">${icon("arrow-right")}</button>
      </div>
    </dialog>` : "";
  return `
    <section class="detail-block detail-showcase" aria-labelledby="showcaseTitle">
      <h2 id="showcaseTitle">Showcase</h2>
      <p class="showcase-lead">Photos and videos from ${name}.</p>
      <div class="showcase-grid">${items}</div>
    </section>${dialog}`;
}

function showShowcasePhoto(index) {
  const dialog = document.getElementById("showcaseLightbox");
  if (!dialog || !showcasePhotos.length) return;
  showcaseAt = (index + showcasePhotos.length) % showcasePhotos.length;
  const image = document.getElementById("showcaseLightboxImage");
  const count = document.getElementById("showcaseLightboxCount");
  if (image) image.src = showcasePhotos[showcaseAt];
  if (count) count.textContent = `${showcaseAt + 1} / ${showcasePhotos.length}`;
  const single = showcasePhotos.length < 2;
  dialog.querySelectorAll("[data-showcase-step]").forEach((button) => {
    button.hidden = single;
  });
  openDialog(dialog);
}

function wireLiveDemo(ext) {
  demoStop();
  const root = detailView.querySelector("[data-live-demo]");
  const conf = demoConfigFor(ext);
  if (!root || !conf) return;
  const reduced = Boolean(typeof prefersReducedMotion !== "undefined" && prefersReducedMotion && prefersReducedMotion.matches);
  liveDemo = {
    ext,
    conf,
    root,
    sceneIndex: 0,
    view: { kind: "scene", index: 0 },
    choice: null,
    checks: {},
    filter: "all",
    quickOpen: false,
    panelOpen: false,
    autoplay: !reduced,
    reduced,
    timer: null,
    loopTimer: null
  };
  const loopBtn = root.querySelector("[data-demo-autoplay]");
  if (loopBtn) loopBtn.hidden = reduced;
  syncDemoControls();
  demoShowView({ kind: "scene", index: 0 }, { animate: !reduced, schedule: true });
}

function demoShowView(view, { animate = true, schedule = true } = {}) {
  const demo = liveDemo;
  if (!demo) return;
  window.clearTimeout(demo.timer);
  window.clearTimeout(demo.loopTimer);
  demo.view = view;
  demo.choice = null;
  demo.checks = {};
  const isScene = view.kind === "scene";
  const reply = isScene ? demo.conf.tabs[view.index] : (demo.conf.quick || [])[view.index];
  if (!reply) return;
  if (isScene) demo.sceneIndex = view.index;
  const promptText = isScene ? reply.prompt : (reply.prompt || reply.label);
  const body = demo.root.querySelector("[data-demo-body]");
  demo.root.querySelectorAll("[data-demo-scene]").forEach((tab) => {
    const active = isScene && Number(tab.dataset.demoScene) === view.index;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-pressed", String(active));
  });
  body.setAttribute("aria-live", demo.autoplay && !demo.reduced ? "off" : "polite");
  const headline = isScene ? "Today · 09:41" : "Quick reply";
  body.innerHTML = `
      <div class="chat-day">${headline}</div>
      <div class="bubble bubble--user">${escapeHTML(promptText)}</div>
      ${animate ? `<div class="chat-typing"><span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>${escapeHTML(reply.typing || `${demo.ext.name} is typing…`)}</span></div>` : ""}
    `;
  body.scrollTop = 0;
  const reveal = () => {
    if (liveDemo !== demo || demo.view !== view) return;
    body.innerHTML = `
        <div class="chat-day">${headline}</div>
        <div class="bubble bubble--user">${escapeHTML(promptText)}</div>
        ${demoReplyHTML(demo.ext, reply)}
      `;
    applyBarSizes(body);
    body.scrollTop = 0;
    if (schedule && demo.autoplay && !demo.reduced) {
      demo.loopTimer = window.setTimeout(() => {
        if (liveDemo !== demo || !demo.autoplay) return;
        const next = (demo.sceneIndex + 1) % demo.conf.tabs.length;
        demoShowView({ kind: "scene", index: next }, { animate: true, schedule: true });
      }, 4200);
    }
  };
  if (animate) demo.timer = window.setTimeout(reveal, 650);
  else reveal();
}

function syncDemoControls() {
  const demo = liveDemo;
  if (!demo) return;
  const root = demo.root;
  const loopBtn = root.querySelector("[data-demo-autoplay]");
  if (loopBtn) {
    loopBtn.setAttribute("aria-pressed", String(demo.autoplay));
    const label = loopBtn.querySelector("span");
    if (label) label.textContent = demo.autoplay ? "Pause loop" : "Play loop";
  }
  const kicker = root.querySelector("[data-demo-kicker]");
  if (kicker) kicker.classList.toggle("is-paused", !demo.autoplay);
  const tray = root.querySelector("[data-demo-tray]");
  if (tray) tray.hidden = !demo.quickOpen;
  root.querySelectorAll("[data-demo-quick-toggle]").forEach((button) => {
    button.setAttribute("aria-expanded", String(demo.quickOpen));
  });
  const side = root.querySelector("[data-demo-side]");
  if (side) side.hidden = !demo.panelOpen;
  root.querySelectorAll("[data-demo-panel-toggle]").forEach((button) => {
    button.setAttribute("aria-expanded", String(demo.panelOpen));
  });
  const body = root.querySelector("[data-demo-body]");
  if (body) body.setAttribute("aria-live", demo.autoplay && !demo.reduced ? "off" : "polite");
}

function demoRefreshWidget() {
  const demo = liveDemo;
  if (!demo) return;
  const reply = demo.view.kind === "scene" ? demo.conf.tabs[demo.view.index] : (demo.conf.quick || [])[demo.view.index];
  const widget = demo.root.querySelector("[data-demo-widget]");
  if (reply && reply.widget && widget) {
    widget.innerHTML = demoWidgetInnerHTML(reply.widget);
    applyBarSizes(widget);
  }
}

function handleDemoClick(control) {
  const demo = liveDemo;
  if (!demo) return;
  const root = demo.root;
  const stopLoop = () => {
    demo.autoplay = false;
    window.clearTimeout(demo.loopTimer);
  };
  if (control.matches("[data-demo-scene]")) {
    const index = Number(control.dataset.demoScene);
    if (!Number.isFinite(index) || !demo.conf.tabs[index]) return;
    stopLoop();
    demo.quickOpen = false;
    demoShowView({ kind: "scene", index }, { animate: !demo.reduced, schedule: false });
    syncDemoControls();
    return;
  }
  if (control.matches("[data-demo-quick]")) {
    const index = Number(control.dataset.demoQuick);
    if (!Number.isFinite(index) || !(demo.conf.quick || [])[index]) return;
    stopLoop();
    demo.quickOpen = false;
    demoShowView({ kind: "quick", index }, { animate: !demo.reduced, schedule: false });
    syncDemoControls();
    return;
  }
  if (control.matches("[data-demo-quick-toggle]")) {
    demo.quickOpen = !demo.quickOpen;
    if (demo.quickOpen) stopLoop();
    syncDemoControls();
    if (demo.quickOpen) {
      const first = root.querySelector("[data-demo-quick]");
      if (first) first.focus({ preventScroll: true });
    }
    return;
  }
  if (control.matches("[data-demo-quick-close]")) {
    demo.quickOpen = false;
    syncDemoControls();
    const toggle = root.querySelector(".demo-quick-btn");
    if (toggle) toggle.focus({ preventScroll: true });
    return;
  }
  if (control.matches("[data-demo-panel-toggle]")) {
    demo.panelOpen = !demo.panelOpen;
    if (demo.panelOpen) stopLoop();
    syncDemoControls();
    if (demo.panelOpen) {
      const closeBtn = root.querySelector("[data-demo-panel-close]");
      if (closeBtn) closeBtn.focus({ preventScroll: true });
    }
    return;
  }
  if (control.matches("[data-demo-panel-close]")) {
    demo.panelOpen = false;
    syncDemoControls();
    const toggle = root.querySelector("[data-demo-panel-toggle]");
    if (toggle) toggle.focus({ preventScroll: true });
    return;
  }
  if (control.matches("[data-demo-filter]")) {
    demo.filter = control.dataset.demoFilter || "all";
    stopLoop();
    root.querySelectorAll("[data-demo-filter]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.demoFilter === demo.filter));
    });
    let shown = 0;
    root.querySelectorAll("[data-demo-tag]").forEach((item) => {
      const visible = demo.filter === "all" || item.dataset.demoTag === demo.filter;
      item.hidden = !visible;
      if (visible) shown += 1;
    });
    const empty = root.querySelector("[data-demo-empty]");
    if (empty) empty.hidden = shown > 0;
    syncDemoControls();
    return;
  }
  if (control.matches("[data-demo-option]")) {
    stopLoop();
    demo.choice = control.dataset.demoOption || "";
    demoRefreshWidget();
    const next = root.querySelector(`[data-demo-option="${demo.choice}"]`);
    if (next) next.focus({ preventScroll: true });
    syncDemoControls();
    return;
  }
  if (control.matches("[data-demo-check]")) {
    const id = control.dataset.demoCheck || "";
    const reply = demo.view.kind === "scene" ? demo.conf.tabs[demo.view.index] : (demo.conf.quick || [])[demo.view.index];
    const widget = reply && reply.widget;
    if (!id || !widget || widget.type !== "checklist") return;
    const item = (Array.isArray(widget.items) ? widget.items : []).find((entry) => entry.id === id);
    if (!item) return;
    stopLoop();
    const current = demo.checks[id] !== undefined ? demo.checks[id] : Boolean(item.done);
    demo.checks[id] = !current;
    demoRefreshWidget();
    const next = root.querySelector(`[data-demo-check="${id}"]`);
    if (next) next.focus({ preventScroll: true });
    syncDemoControls();
    return;
  }
  if (control.matches("[data-demo-replay]")) {
    demo.quickOpen = false;
    demoShowView(demo.view, { animate: !demo.reduced, schedule: demo.autoplay });
    syncDemoControls();
    return;
  }
  if (control.matches("[data-demo-autoplay]")) {
    demo.autoplay = !demo.autoplay;
    demo.quickOpen = false;
    if (demo.autoplay) {
      const sceneIndex = demo.view.kind === "scene" ? demo.view.index : demo.sceneIndex;
      demoShowView({ kind: "scene", index: sceneIndex }, { animate: !demo.reduced, schedule: true });
    } else {
      window.clearTimeout(demo.loopTimer);
    }
    syncDemoControls();
  }
}

function communityDetailHTML(ext) {
  const name = escapeHTML(ext.name);
  const cat = categoryLabel(ext.category);
  const relatedCards = getRelated(ext).map(cardHTML).join("");
  const handoff = escapeHTML(telegramHandoffURL(ext));
  const worksIn = ext.worksIn && ext.worksIn.length ? ext.worksIn.map(escapeHTML).join(" · ") : "Chats";
  const published = escapeHTML(publishedDateLabel(ext.publishedAt));
  const addsCount = Math.max(0, Math.floor(Number(ext.adds) || 0));
  const link = ext.link ? escapeHTML(ext.link) : "";
  const privacy = ext.privacy ? escapeHTML(ext.privacy) : link;
  const linkIsTelegram = isTelegramURL(ext.link);
  let linkHost = "the builder’s site";
  try {
    linkHost = new URL(ext.link).hostname.replace(/^www\./, "");
  } catch (error) {
    linkHost = "the builder’s site";
  }
  const safeHost = escapeHTML(linkHost);

  return `
    <div class="container">
      <nav class="breadcrumb" aria-label="Breadcrumb">
        <a href="#browse">${icon("arrow-left")}Store</a>
        <span aria-hidden="true">/</span>
        <span>${cat}</span>
        <span aria-hidden="true">/</span>
        <span class="breadcrumb-current" aria-current="page">${name}</span>
      </nav>

      <article class="detail-hero">
        <div class="detail-main">
          <div class="detail-head">
            <div class="detail-icon ext-icon tile--${ext.icon}" aria-hidden="true">${icon(ext.icon)}</div>
            <div class="detail-heading">
              <div class="detail-tags">
                <span class="tag tag--cat">${cat}</span>
                ${badgeHTML(ext)}
                <span class="tag tag--community">Community listing</span>
              </div>
              <h1 id="detailTitle"><span class="detail-title-text">${name}</span><span class="verified" title="Checked by a TeleForge reviewer" aria-label="Checked by a TeleForge reviewer">${icon("check")}</span></h1>
              <p class="detail-tagline">${escapeHTML(ext.desc)}</p>
            </div>
          </div>

          <div class="detail-meta">
            <span class="detail-meta-item">${icon("calendar")} Published ${published}</span>
            <span class="detail-meta-item detail-adds" data-adds-for="${escapeHTML(ext.id)}">${addsCount} ${addsCount === 1 ? "add" : "adds"}</span>
            <span class="detail-meta-item">Works in ${worksIn}</span>
          </div>

          <p class="detail-desc">${escapeHTML(ext.desc)}</p>

          <div class="detail-actions">
            ${addButtonHTML(ext, { large: true, labelAdd: "Add to My extensions", labelAdded: "Added to My extensions" })}
            ${link ? `<a class="btn btn--light" href="${link}" target="_blank" rel="noopener noreferrer">${icon("arrow-up-right")}<span>Open extension link</span></a>` : ""}
            <button class="btn btn--light" type="button" data-copy-link>
              ${icon("copy")}<span>Copy link</span>
            </button>
          </div>
        </div>

        <aside class="detail-preview" aria-label="How to add ${name}">
          <div class="preview-window">
            <div class="chat-head">
              <div class="chat-avatar tile--${ext.icon}" aria-hidden="true">${icon(ext.icon)}</div>
              <div class="chat-who">
                <strong>${name}</strong>
                <span><i></i> community listing · checked by a person</span>
              </div>
            </div>
            <div class="chat-body community-body">
              <div class="community-step"><span class="step-num" aria-hidden="true">1</span><p>Tap <strong>Add</strong>. Telegram opens ${linkIsTelegram ? "the extension’s own bot" : "the TeleForge bot with this listing"}.</p></div>
              <div class="community-step"><span class="step-num" aria-hidden="true">2</span><p>Press <strong>Start</strong> in the chat with the bot.</p></div>
              <div class="community-step"><span class="step-num" aria-hidden="true">3</span><p>The listing stays in <strong>My extensions</strong> on every device you sign in to.</p></div>
            </div>
          </div>
          <p class="preview-caption">Reviewed before publishing · Ref ${escapeHTML(ext.ref || "")}</p>
        </aside>
      </article>

      ${installPanelHTML(ext)}

      <div class="detail-layout">
        <div class="detail-content">
          ${extensionStatusHTML(ext)}
          ${communityCompatHTML(ext)}
          ${showcaseHTML(ext)}
          <section class="detail-block" aria-labelledby="aboutTitle">
            <h2 id="aboutTitle">About ${name}</h2>
            <p>${escapeHTML(ext.desc)}</p>
            <p>${name} is a community listing for Telegram in the ${cat} category. A TeleForge reviewer checked the link, the pitch, and the privacy policy before publishing. Check the extension’s own pages before you share data with it.</p>
          </section>

          <section class="detail-block" aria-labelledby="linkTitle">
            <h2 id="linkTitle">Where it lives</h2>
            <p>${linkIsTelegram ? "This extension opens in Telegram." : `This extension runs on ${safeHost}.`} TeleForge does not host community extensions. It lists them and points you to the builder.</p>
            <ul class="permission-list">
              ${link ? `<li>${icon("arrow-up-right")}<span><a class="text-link" href="${link}" target="_blank" rel="noopener noreferrer">Open ${safeHost}</a></span></li>` : ""}
              ${privacy ? `<li>${icon("shield")}<span><a class="text-link" href="${privacy}" target="_blank" rel="noopener noreferrer">Read the privacy policy</a></span></li>` : ""}
              <li>${icon("send")}<span><button class="text-link" type="button" data-safe-telegram="${escapeHTML(ext.id)}">Open in Telegram</button></span></li>
            </ul>
          </section>

          ${communitySecurityHTML(ext)}
        </div>

        <aside class="detail-side" aria-label="Listing details">
          <div class="side-card">
            <h3>At a glance</h3>
            <dl class="fact-list">
              <div><dt>Category</dt><dd>${cat}</dd></div>
              <div><dt>Listing</dt><dd>Community, checked by a reviewer</dd></div>
              <div><dt>Published</dt><dd>${published}</dd></div>
              <div><dt>Works in</dt><dd>${worksIn}</dd></div>
              <div><dt>Reference</dt><dd>${escapeHTML(ext.ref || "—")}</dd></div>
            </dl>
          </div>
          ${communityPrivacyCardHTML()}
          <div class="side-card side-card--help">
            <h3>Not sure yet?</h3>
            <p class="side-note">Add it for free. Add opens Telegram to connect it. You can remove it from My extensions at any time.</p>
            ${addButtonHTML(ext, { labelAdd: "Add", labelAdded: "Added" })}
          </div>
        </aside>
      </div>

      <section class="detail-related" aria-labelledby="relatedTitle">
        <div class="detail-related-head">
          <h2 id="relatedTitle">More extensions <em>to explore</em></h2>
          <a class="text-link" href="#browse">See all ${icon("arrow-right")}</a>
        </div>
        <div class="ext-grid">${relatedCards}</div>
      </section>

      <div class="detail-mobile-bar" id="detailMobileBar" aria-label="Add ${name}">
        <div class="detail-mobile-bar-info">
          <span class="ext-icon ext-icon--xs tile--${ext.icon}" aria-hidden="true">${icon(ext.icon)}</span>
          <div><strong>${name}</strong><span>${cat} · Community listing</span></div>
        </div>
        ${addButtonHTML(ext, { large: true, labelAdd: "Add", labelAdded: "Added" })}
      </div>
    </div>`;
}

function publishedToExtension(pub) {
  const publishedAt = Date.parse(pub.publishedAt) || Date.now();
  return {
    id: pub.id,
    name: pub.name,
    icon: CATEGORY_ICONS[pub.category] || "sparkles",
    category: pub.category,
    rating: 0,
    reviews: "0",
    installs: Math.max(0, Math.floor(Number(pub.adds) || 0)),
    adds: Math.max(0, Math.floor(Number(pub.adds) || 0)),
    installsLabel: "New",
    badge: "new",
    added: Math.floor(publishedAt / 60000),
    desc: pub.pitch,
    keywords: [pub.name, pub.pitch, categoryLabel(pub.category), Array.isArray(pub.worksIn) ? pub.worksIn.join(" ") : ""].join(" ").toLowerCase(),
    community: true,
    ref: pub.ref || "",
    link: pub.link || "",
    privacy: pub.privacy || "",
    worksIn: Array.isArray(pub.worksIn) ? pub.worksIn : [],
    media: safeMediaList(pub.media),
    scan: pub.scan || null,
    compat: pub.compat || null,
    publishedAt: pub.publishedAt || null,
    handoffUrl: isTelegramURL(pub.link) ? pub.link : ""
  };
}

async function loadPublished(prefetched) {
  if (!backend.available) return;
  try {
    const data = await (prefetched || apiFetch("extensions"));
    const list = Array.isArray(data.extensions) ? data.extensions : [];
    let changed = false;
    const liveIds = new Set();
    list.forEach((pub) => {
      if (!pub || typeof pub.id !== "string" || !pub.name || !CATEGORIES.some((cat) => cat.id === pub.category)) return;
      liveIds.add(pub.id);
      const mapped = publishedToExtension(pub);
      const index = EXTENSIONS.findIndex((item) => item.id === pub.id);
      if (index === -1) {
        EXTENSIONS.push(mapped);
        changed = true;
      } else if (EXTENSIONS[index].community) {
        EXTENSIONS[index] = mapped;
        changed = true;
      }
    });
    /* A community listing that a reviewer took down leaves the storefront at once. */
    for (let i = EXTENSIONS.length - 1; i >= 0; i -= 1) {
      if (EXTENSIONS[i].community && !liveIds.has(EXTENSIONS[i].id)) {
        EXTENSIONS.splice(i, 1);
        changed = true;
      }
    }
    publishedLoadFailed = false;
    if (typeof setHomeError === "function") setHomeError("");
    if (changed) {
      renderChips();
      render();
      renderLibrary();
      if (/^#\/extension\//.test(window.location.hash)) route();
    }
  } catch (error) {
    /* The sample store still works, but say that community listings did not load. */
    publishedLoadFailed = true;
    if (typeof setHomeError === "function") {
      setHomeError("Some listings did not load", "We could not load community listings from the server. Check your connection, then try again. The sample listings below still work.");
    }
    if (/^#\/extension\/c-/i.test(window.location.hash)) route();
  }
}

/* ---------- Theme ---------- */
function applyTheme(theme) {
  const dark = theme === "dark";
  document.documentElement.dataset.theme = theme;
  if (themeToggle) {
    themeToggle.setAttribute("aria-pressed", String(dark));
    themeToggle.setAttribute("aria-label", dark ? "Switch to light theme" : "Switch to dark theme");
    themeToggle.title = dark ? "Switch to light theme" : "Switch to dark theme";
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#07121e" : "#f6f8fb");
}

function initTheme() {
  let stored = null;
  try {
    stored = window.localStorage.getItem(THEME_KEY);
  } catch (error) {
    stored = null;
  }
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  applyTheme(stored === "dark" || stored === "light" ? stored : (prefersDark ? "dark" : "light"));
}

function toggleTheme() {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  try {
    window.localStorage.setItem(THEME_KEY, next);
  } catch (error) {
    /* Theme still switches for this visit. */
  }
  applyTheme(next);
}

/* ---------- DOM refs for saved items, library and form ---------- */
const homeView = $("#homeView");
const detailView = $("#detailView");
const themeToggle = $("#themeToggle");
const libraryBtn = $("#libraryBtn");
const libraryCount = $("#libraryCount");
const libraryDialog = $("#libraryDialog");
const libraryList = $("#libraryList");
const libraryPresets = $("#libraryPresets");
const libraryPresetList = $("#libraryPresetList");
const libraryPresetCount = $("#libraryPresetCount");
const librarySubmissions = $("#librarySubmissions");
const submissionList = $("#submissionList");
const formDialog = $("#builderDialog");
const builderFormView = $("#builderFormView");
const builderSuccess = $("#builderSuccess");
const submitForm = $("#submitForm");
const pitchInput = $("#subPitch");
const pitchCount = $("#pitchCount");
const editingBanner = $("#editingBanner");
const editingRefLabel = $("#editingRef");
const builderEyebrow = $("#builderEyebrow");
const builderDialogTitle = $("#builderDialogTitle");
const builderDialogLead = $("#builderDialogLead");
const submitBtnLabel = $("#submitBtnLabel");
const formNote = $("#formNote");
const formErrorSummary = $("#formErrorSummary");
const libraryMore = $("#libraryMore");
const successTitle = $("#successTitle");
const successBody = $("#successBody");
const successNote = $("#successNote");
const successNewActions = $("#successNewActions");
const successEditActions = $("#successEditActions");
const liveEvent = $("#liveEvent");
const liveStrip = $("#liveStrip");
const liveTag = $("#liveTag");
const libraryLead = $("#libraryLead");
const libraryNote = $("#libraryNote");
const libraryAccount = $("#libraryAccount");
const libraryPanelSaved = $("#libraryPanelSaved");
const libraryPanelStats = $("#libraryPanelStats");
const libraryTabButtons = $$("#libraryTabs [data-library-tab]");
const libraryTitleEl = $("#libraryTitle");
const statsContent = $("#statsContent");
const notificationsDialog = $("#notificationsDialog");
const notifyBtn = $("#notifyBtn");
const notifyBadge = $("#notifyBadge");
const notifyList = $("#notifyList");
const notifyCount = $("#notifyCount");
const notifyReadAll = $("#notifyReadAll");
const mobileNotifyBtn = $("#mobileNotifyBtn");
const mobileNotifyLabel = $("#mobileNotifyLabel");
const mediaInput = $("#subMedia");
const mediaPickLabel = $("#mediaPickLabel");
const mediaPickerNote = $("#mediaPickerNote");
const mediaListEl = $("#mediaList");
const mediaProgressEl = $("#mediaProgress");
const mediaResumeEl = $("#mediaResume");
const mediaResumeListEl = $("#mediaResumeList");
const panelMediaResumeEl = $("#panelMediaResume");
const panelMediaResumeListEl = $("#panelMediaResumeList");
const subMediaError = $("#subMediaError");

/* Account dialog refs */
const accountBtn = $("#accountBtn");
const accountAvatar = $("#accountAvatar");
const accountLabel = $("#accountLabel");
const accountDialog = $("#accountDialog");
const accountLoadingView = $("#accountLoadingView");
const accountAuthView = $("#accountAuthView");
const accountSignedInView = $("#accountSignedInView");
const accountTitle = $("#accountTitle");
const accountLead = $("#accountLead");
const accountForm = $("#accountForm");
const accountErrorEl = $("#accountError");
const accountNameField = $("#accountNameField");
const accName = $("#accName");
const accEmail = $("#accEmail");
const accPassword = $("#accPassword");
const accountSubmit = $("#accountSubmit");
const accountSubmitLabel = $("#accountSubmitLabel");
const accountTabSignin = $("#accountTabSignin");
const accountTabSignup = $("#accountTabSignup");
const accountTabs = $("#accountTabs");
const accountEmailField = $("#accountEmailField");
const accountPasswordField = $("#accountPasswordField");
const accountConfirmField = $("#accountConfirmField");
const accPasswordLabel = $("#accPasswordLabel");
const accPasswordHint = $("#accPasswordHint");
const accPasswordConfirm = $("#accPasswordConfirm");
const accountCodeField = $("#accountCodeField");
const accCode = $("#accCode");
const accountCodeResendBtn = $("#accountCodeResendBtn");
const accountForgotRow = $("#accountForgotRow");
const accountBackRow = $("#accountBackRow");
const accountSuccessEl = $("#accountSuccess");
const accountNoteEl = $("#accountNote");
const accountAuthEyebrow = $("#accountAuthEyebrow");
const accountVerifyRow = $("#accountVerifyRow");
const accountResendBtn = $("#accountResendBtn");
const accountVerifyView = $("#accountVerifyView");
const accountVerifyEmail = $("#accountVerifyEmail");
const verifyErrorEl = $("#verifyError");
const verifySuccessEl = $("#verifySuccess");
const verifyResendBtn = $("#verifyResendBtn");
const verifyResendLabel = $("#verifyResendLabel");
const verifyBackBtn = $("#verifyBackBtn");
const accountSignedInMain = $("#accountSignedInMain");
const accountPasswordView = $("#accountPasswordView");
const accountChangePasswordBtn = $("#accountChangePasswordBtn");
const accountSignOutOthersBtn = $("#accountSignOutOthers");
const passwordForm = $("#passwordForm");
const passwordErrorEl = $("#passwordError");
const passwordSuccessEl = $("#passwordSuccess");
const pwCurrent = $("#pwCurrent");
const pwNew = $("#pwNew");
const pwConfirm = $("#pwConfirm");
const passwordSubmit = $("#passwordSubmit");
const passwordSubmitLabel = $("#passwordSubmitLabel");
const passwordCancel = $("#passwordCancel");
const accountDeleteView = $("#accountDeleteView");
const accountDeleteBtn = $("#accountDeleteBtn");
const deleteForm = $("#deleteForm");
const deleteErrorEl = $("#deleteError");
const accountDeleteConfirm = $("#accountDeleteConfirm");
const deleteConfirmLabel = $("#deleteConfirmLabel");
const accountDeleteCancel = $("#accountDeleteCancel");
const deletePassword = $("#deletePassword");
const accountSessionsBtn = $("#accountSessionsBtn");
const accountSessionsView = $("#accountSessionsView");
const sessionsList = $("#sessionsList");
const sessionsErrorEl = $("#sessionsError");
const sessionsSuccessEl = $("#sessionsSuccess");
const sessionsBackBtn = $("#sessionsBackBtn");
const sessionsRefreshBtn = $("#sessionsRefreshBtn");
const accountDevicesList = $("#accountDevicesList");
const accountDevicesCount = $("#accountDevicesCount");
const accountDevicesErrorEl = $("#accountDevicesError");
const accountDevicesSuccessEl = $("#accountDevicesSuccess");
const accountDevicesRefreshBtn = $("#accountDevicesRefresh");
let accountSessions = [];
let sessionsBusy = false;
let accountDevicesBusy = false;

/* Setup wizard refs */
const setupDialog = $("#setupDialog");

/* Admin review refs */
const adminDialog = $("#adminDialog");
const adminList = $("#adminList");
const aiReviewsDialog = $("#aiReviewsDialog");
const aiReviewsList = $("#aiReviewsList");
const aiReviewsSummary = $("#aiReviewsSummary");
const aiReviewsFilters = $("#aiReviewsFilters");
const adminNoticesEl = $("#adminNotices");

let submissions = loadSubmissions();
let liveEvents = [];
let liveIndex = 0;
let liveTimer = null;

function loadSubmissions() {
  const list = readJSON(SUBMISSIONS_KEY, []);
  if (!Array.isArray(list)) return [];
  return list.filter((item) => item && typeof item === "object" && item.ref && item.name).slice(0, 20);
}

/* True for a submission saved in this browser only. Server submissions always carry a status. */
function isLocalSubmission(item) {
  return Boolean(item) && (item.localOnly === true || !item.status);
}

/* Write only the browser-saved submissions, so account submissions never land in localStorage. */
function saveLocalSubmissions() {
  writeJSON(SUBMISSIONS_KEY, submissions.filter((item) => isLocalSubmission(item)).slice(0, 20));
}

/* ---------- Showcase media ---------- */
function safeMediaList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  list.forEach((item) => {
    if (!item || typeof item !== "object") return;
    const url = typeof item.url === "string" ? item.url : "";
    if (!MEDIA_URL_RE.test(url)) return;
    out.push({
      url,
      type: item.type === "video" ? "video" : "image",
      mimeType: typeof item.mimeType === "string" ? item.mimeType : "",
      size: Number(item.size) || 0
    });
  });
  return out.slice(0, MAX_SUBMISSION_MEDIA);
}

function formatBytes(bytes) {
  if (!bytes) return "";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function mediaUploadErrorText(file, error) {
  const name = file && file.name ? file.name : "The file";
  if (error && error.readFailed) return `${name} could not be read from this device. Pick it again or choose another file.`;
  if (error && error.status === 429) return `${name} did not upload because there were too many uploads. Wait a minute, then retry.`;
  if (error && error.status === 413) return `${name} is too large for the server. Choose a smaller file.`;
  if (error && error.status === 507) return `${name} did not upload: ${error.message || "the server upload storage is full."}`;
  if (error && error.status >= 500) return `${name} did not upload because the server had a problem.`;
  if (error && error.status) return `${name} did not upload: ${error.message || "the server refused the file."}`;
  if (error && error.message && !/failed to fetch|networkerror|load failed/i.test(error.message)) return `${name} did not upload: ${error.message}`;
  return `${name} did not upload. Check your internet connection.`;
}

function setMediaError(message, options = {}) {
  if (!subMediaError) return;
  mediaErrorText = message || "";
  subMediaError.innerHTML = "";
  subMediaError.hidden = !message;
  if (!message) return;
  const text = document.createElement("span");
  text.textContent = message;
  subMediaError.appendChild(text);
  const retryable = options.retry !== undefined ? options.retry : mediaFailedFiles.length > 0;
  if (retryable && mediaFailedFiles.length && !mediaBusy) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "field-error-retry";
    btn.dataset.mediaRetry = "";
    btn.textContent = mediaFailedFiles.length === 1 ? "Retry upload" : `Retry ${mediaFailedFiles.length} uploads`;
    subMediaError.appendChild(btn);
    const hint = document.createElement("span");
    hint.className = "field-error-hint";
    hint.textContent = "The file stays on this device until it uploads. Nothing was added to your list.";
    subMediaError.appendChild(hint);
  }
}

function refreshMediaPickerState() {
  if (!mediaInput) return;
  const full = formMedia.length >= MAX_SUBMISSION_MEDIA;
  const off = !backend.available || !currentUser;
  mediaInput.disabled = off || mediaBusy || full;
  if (mediaPickLabel) {
    mediaPickLabel.classList.toggle("is-disabled", mediaInput.disabled);
    mediaPickLabel.classList.toggle("is-loading", mediaBusy);
    mediaPickLabel.setAttribute("aria-disabled", String(mediaInput.disabled));
    mediaPickLabel.setAttribute("aria-busy", String(mediaBusy));
    const pickText = mediaPickLabel.querySelector("span");
    if (pickText) pickText.textContent = mediaBusy ? "Uploading…" : "Choose photos or videos";
  }
  if (mediaPickerNote) {
    if (!backend.available) {
      mediaPickerNote.textContent = "Photo and video upload is off in this static copy. It turns on when the site runs with the TeleForge server.";
    } else if (!currentUser) {
      mediaPickerNote.textContent = "Sign in to add photos and videos. Your listing text stays saved in this browser.";
    } else if (mediaBusy) {
      mediaPickerNote.textContent = "Uploading… This can take a moment for videos.";
    } else if (full) {
      mediaPickerNote.textContent = `You added ${MAX_SUBMISSION_MEDIA} files. Remove one to add another.`;
    } else {
      mediaPickerNote.textContent = "Uploads are saved to your account as soon as you pick them. They show on the store page after a reviewer approves the listing.";
    }
  }
  renderSavedUploadNote();
}

function mediaProgressRowHTML(row) {
  const pct = row.state === "failed" ? 0 : Math.max(0, Math.min(100, Math.round(Number(row.percent) || 0)));
  const label = row.state === "done" ? "Uploaded" : row.state === "failed" ? "Upload failed" : row.state === "reading" ? "Reading file…" : `Uploading… ${pct}%`;
  const mark = row.state === "done" ? icon("check") : row.state === "failed" ? icon("close") : "";
  return `<li class="media-progress-item is-${escapeHTML(row.state)}" data-media-progress-row="${escapeHTML(row.id)}">
      <div class="media-progress-top">
        <span class="media-progress-name">${escapeHTML(row.name || "File")}</span>
        <span class="media-progress-status" role="status">${mark}<span>${escapeHTML(label)}</span></span>
      </div>
      <div class="media-progress-track" role="progressbar" aria-label="Upload progress for ${escapeHTML(row.name || "file")}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span class="media-progress-bar" data-bar-width="${pct}"></span></div>
    </li>`;
}

function renderMediaProgress(el, rows) {
  if (!el) return;
  el.innerHTML = rows.map(mediaProgressRowHTML).join("");
  applyBarSizes(el);
  el.hidden = !rows.length;
}

/*
 * Resumable showcase uploads. Each file keeps its open upload (id and bytes the server
 * has) in memory, so Retry after a failure sends only the rest of the file.
 * Progress is also saved in this browser, so picking the same file after a page reload
 * goes on from the bytes the server kept instead of starting again.
 */
const mediaUploadStates = new Map();
const MEDIA_UPLOAD_STORE_KEY = "telestore-uploads-v1";
const MEDIA_UPLOAD_STORE_TTL_MS = 2 * 60 * 60 * 1000;
const MEDIA_UPLOAD_STORE_MAX = 12;

function readSavedUploads() {
  try {
    const raw = window.localStorage.getItem(MEDIA_UPLOAD_STORE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list)) return [];
    const now = Date.now();
    return list.filter((item) => item && typeof item.uploadId === "string" && item.uploadId && now - Number(item.savedAt || 0) < MEDIA_UPLOAD_STORE_TTL_MS);
  } catch (error) {
    return [];
  }
}

function writeSavedUploads(list) {
  try {
    if (!list.length) window.localStorage.removeItem(MEDIA_UPLOAD_STORE_KEY);
    else window.localStorage.setItem(MEDIA_UPLOAD_STORE_KEY, JSON.stringify(list.slice(0, MEDIA_UPLOAD_STORE_MAX)));
  } catch (error) {
    /* Storage is off or full: resume works only while this page stays open. */
  }
}

/* Only the signed-in account's own uploads. Another account on this browser never sees or uses them. */
function savedUploadsForMe() {
  if (!currentUser || !currentUser.id) return [];
  return readSavedUploads().filter((item) => item.userId === currentUser.id);
}

function saveUploadProgress(file, state, mimeType) {
  if (!currentUser || !currentUser.id || !state || !state.uploadId || !file) return;
  const list = readSavedUploads().filter((item) => item.uploadId !== state.uploadId);
  list.unshift({
    uploadId: state.uploadId,
    userId: currentUser.id,
    name: file.name || "File",
    size: Number(state.size) || Number(file.size) || 0,
    mimeType: mimeType || state.mimeType || "",
    context: state.context === "panel" ? "panel" : "form",
    sent: Math.max(0, Math.min(Number(state.sent) || 0, Number(state.size) || Number(file.size) || 0)),
    savedAt: Date.now()
  });
  writeSavedUploads(list);
  renderSavedUploadNote();
}

function forgetSavedUpload(uploadId) {
  if (!uploadId) return;
  const list = readSavedUploads();
  const next = list.filter((item) => item.uploadId !== uploadId);
  if (next.length !== list.length) writeSavedUploads(next);
  restoredUploadFiles.delete(uploadId);
  deleteUploadBytes(uploadId);
  renderSavedUploadNote();
}

/* Drops a file's open upload for good: memory and the copy saved in this browser. */
function dropMediaUpload(file) {
  const state = mediaUploadStates.get(file);
  if (state && state.uploadId) forgetSavedUpload(state.uploadId);
  mediaUploadStates.delete(file);
}

/*
 * File bytes of an open upload live in IndexedDB (photos up to 5 MB and videos up to
 * 15 MB do not fit in localStorage), keyed by upload id. After a page reload the
 * Retry button reads the bytes back and sends only the rest of the file.
 */
const MEDIA_UPLOAD_DB = "telestore-uploads";
const MEDIA_UPLOAD_DB_STORE = "files";
let mediaUploadDbPromise = null;
/* Bytes read back from browser storage for open uploads, keyed by upload id. */
const restoredUploadFiles = new Map();
let savedUploadsLoading = false;
let savedUploadsLoadedFor = "";

function mediaUploadDb() {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (!mediaUploadDbPromise) {
    mediaUploadDbPromise = new Promise((resolve) => {
      let request;
      try {
        request = indexedDB.open(MEDIA_UPLOAD_DB, 1);
      } catch (error) {
        resolve(null);
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (db && !db.objectStoreNames.contains(MEDIA_UPLOAD_DB_STORE)) db.createObjectStore(MEDIA_UPLOAD_DB_STORE);
      };
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    });
  }
  return mediaUploadDbPromise;
}

/* Runs one IndexedDB request in the upload store. Resolves null when storage is off or the request fails. */
function mediaUploadTx(mode, run) {
  return mediaUploadDb().then((db) => new Promise((resolve) => {
    if (!db) {
      resolve(null);
      return;
    }
    try {
      const tx = db.transaction(MEDIA_UPLOAD_DB_STORE, mode);
      let result = null;
      const request = run(tx.objectStore(MEDIA_UPLOAD_DB_STORE));
      if (request) request.onsuccess = () => { result = request.result; };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    } catch (error) {
      resolve(null);
    }
  }));
}

function uploadBytesGet(uploadId) {
  if (!uploadId) return Promise.resolve(null);
  return mediaUploadTx("readonly", (store) => store.get(uploadId));
}

/* Saves the picked file once for an open upload, so Retry can go on after a page reload. */
function storeUploadBytes(uploadId, file, mimeType) {
  if (!uploadId || !file) return Promise.resolve();
  return uploadBytesGet(uploadId).then((existing) => {
    if (existing) return null;
    return mediaUploadTx("readwrite", (store) => store.put({
      blob: file,
      name: file.name || "File",
      size: Number(file.size) || 0,
      mimeType: mimeType || file.type || "",
      savedAt: Date.now()
    }, uploadId));
  }).catch(() => null);
}

function deleteUploadBytes(uploadId) {
  if (!uploadId) return Promise.resolve();
  return mediaUploadTx("readwrite", (store) => store.delete(uploadId));
}

/* Removes saved bytes whose small record is gone (upload finished, forgotten, or past the 2-hour limit). */
function pruneUploadBytes(keep) {
  return mediaUploadTx("readwrite", (store) => {
    const request = store.getAllKeys();
    request.onsuccess = () => {
      (request.result || []).forEach((key) => {
        if (!keep.has(key)) store.delete(key);
      });
    };
    return request;
  });
}

/* Reads the saved bytes for this account's open uploads, then shows Retry on each one that can go on. */
async function loadSavedUploadFiles() {
  if (!currentUser || !currentUser.id || !backend.available) return;
  const me = currentUser.id;
  savedUploadsLoading = true;
  try {
    if (savedUploadsLoadedFor && savedUploadsLoadedFor !== me) restoredUploadFiles.clear();
    savedUploadsLoadedFor = me;
    const mine = savedUploadsForMe();
    await pruneUploadBytes(new Set(mine.map((item) => item.uploadId)));
    if (!currentUser || currentUser.id !== me) return;
    for (const item of mine) {
      if (restoredUploadFiles.has(item.uploadId)) continue;
      const row = await uploadBytesGet(item.uploadId);
      if (row && row.blob) restoredUploadFiles.set(item.uploadId, row);
    }
  } finally {
    savedUploadsLoading = false;
    renderSavedUploadNote();
  }
}

function kickSavedUploadFiles() {
  if (savedUploadsLoading || !currentUser || !currentUser.id || !backend.available) return;
  if (savedUploadsLoadedFor === currentUser.id) return;
  loadSavedUploadFiles();
}

/* Shows unfinished uploads kept in this browser. With the file bytes saved, Retry goes on by itself.
   The builder form and the admin panel's edit listing window each have a box: uploads saved in the builder form go to the form box (context "form"), uploads saved while editing a live listing go to the panel box (context "panel"). */
function renderSavedUploadNote() {
  const ready = Boolean(currentUser && currentUser.id && backend.available);
  const inUse = new Set(Array.from(mediaUploadStates.values()).map((state) => state.uploadId).filter(Boolean));
  const mine = ready ? savedUploadsForMe().filter((item) => Number(item.size) > 0 && !inUse.has(item.uploadId)) : [];
  if (mine.length) kickSavedUploadFiles();
  const saved = mine.filter((item) => Number(item.sent) > 0 || restoredUploadFiles.has(item.uploadId));
  renderResumeBox(mediaResumeEl, mediaResumeListEl, saved.filter((item) => (item.context || "form") !== "panel"), "mediaResumeRetry");
  renderResumeBox(panelMediaResumeEl, panelMediaResumeListEl, saved.filter((item) => item.context === "panel"), "panelResumeRetry");
}

function renderResumeBox(boxEl, listEl, items, retryKey) {
  if (!boxEl || !listEl) return;
  listEl.innerHTML = "";
  if (!items.length) {
    boxEl.hidden = true;
    return;
  }
  items.forEach((item) => {
    const name = item.name || "File";
    const pct = Math.max(1, Math.min(100, Math.round((Number(item.sent) / Number(item.size)) * 100)));
    const ready = restoredUploadFiles.has(item.uploadId);
    const li = document.createElement("li");
    li.className = "media-resume-item";
    li.dataset.mediaResume = item.uploadId;
    const text = document.createElement("span");
    text.className = "media-resume-text";
    text.textContent = ready
      ? (pct >= 100
        ? `${name}: all parts sent. Press Retry to finish the upload.`
        : `${name}: ${pct}% sent. Press Retry to continue from where it stopped.`)
      : (pct >= 100
        ? `${name}: all parts sent before the page closed. Pick the same file again to finish the upload.`
        : `${name}: ${pct}% sent before the page closed. Pick the same file again to continue from where it stopped.`);
    const actions = document.createElement("span");
    actions.className = "media-resume-actions";
    if (ready) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "media-resume-retry";
      retry.dataset[retryKey] = item.uploadId;
      retry.textContent = "Retry";
      retry.setAttribute("aria-label", `Retry the upload of ${name}`);
      actions.appendChild(retry);
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "media-resume-forget";
    btn.dataset.mediaResumeForget = item.uploadId;
    btn.textContent = "Forget";
    btn.setAttribute("aria-label", `Forget the unfinished upload of ${name}`);
    actions.appendChild(btn);
    li.appendChild(text);
    li.appendChild(actions);
    listEl.appendChild(li);
  });
  boxEl.hidden = false;
}

/* Retry on a saved upload after a page reload: read the saved file bytes back and go on from where it stopped. */
async function resumeSavedUpload(button, uploadId) {
  if (mediaBusy || !uploadId || !currentUser || !currentUser.id || !backend.available) return;
  const saved = savedUploadsForMe().find((item) => item.uploadId === uploadId);
  if (!saved) {
    renderSavedUploadNote();
    return;
  }
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
  }
  let row = restoredUploadFiles.get(uploadId);
  if (!row) {
    row = await uploadBytesGet(uploadId);
    if (row && row.blob) restoredUploadFiles.set(uploadId, row);
  }
  if (!row || !row.blob) {
    if (button) {
      button.disabled = false;
      button.classList.remove("is-loading");
    }
    renderSavedUploadNote();
    showToast("Pick the same file again to continue from where it stopped.");
    return;
  }
  let file;
  try {
    file = new File([row.blob], saved.name || row.name || "File", { type: saved.mimeType || row.mimeType || "" });
  } catch (error) {
    if (button) {
      button.disabled = false;
      button.classList.remove("is-loading");
    }
    showToast("Pick the same file again to continue from where it stopped.");
    return;
  }
  /* Put the upload in use now, so its row leaves the unfinished list while it runs. */
  mediaUploadStateFor(file, String(file.type || "").toLowerCase());
  await uploadFormMediaFiles([file]);
}

/* Retry on a saved panel upload after a page reload: read the saved file bytes back and add the file to the live listing that is open for editing. */
async function resumeSavedPanelUpload(button, uploadId) {
  if (panelListingMediaBusy || !uploadId || !currentUser || !currentUser.id || !backend.available) return;
  if (!panelEditDialog || !panelEditDialog.open || !adminPanelEditId) {
    showToast("Open the listing in the admin panel, then press Retry.");
    return;
  }
  const saved = savedUploadsForMe().find((item) => item.uploadId === uploadId && item.context === "panel");
  if (!saved) {
    renderSavedUploadNote();
    return;
  }
  if (panelListingMedia.length >= MAX_SUBMISSION_MEDIA) {
    setPanelListingError(`You added ${MAX_SUBMISSION_MEDIA} files. Remove one to add another.`);
    return;
  }
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
  }
  let row = restoredUploadFiles.get(uploadId);
  if (!row) {
    row = await uploadBytesGet(uploadId);
    if (row && row.blob) restoredUploadFiles.set(uploadId, row);
  }
  if (!row || !row.blob) {
    if (button) {
      button.disabled = false;
      button.classList.remove("is-loading");
    }
    renderSavedUploadNote();
    showToast("Pick the same file again to continue from where it stopped.");
    return;
  }
  let file;
  try {
    file = new File([row.blob], saved.name || row.name || "File", { type: saved.mimeType || row.mimeType || "" });
  } catch (error) {
    if (button) {
      button.disabled = false;
      button.classList.remove("is-loading");
    }
    showToast("Pick the same file again to continue from where it stopped.");
    return;
  }
  /* Put the upload in use now, so its row leaves the unfinished list while it runs. */
  mediaUploadStateFor(file, String(file.type || "").toLowerCase(), "panel");
  await uploadPanelMediaFiles([file]);
}

function mediaUploadStateFor(file, mimeType, context = "form") {
  let state = mediaUploadStates.get(file);
  if (!state) {
    state = { uploadId: "", sent: 0, chunkSize: 1024 * 1024, size: file.size, mimeType, context };
    /* After a page reload the browser has no file bytes yet. Pick the same file again (or press Retry on a restored upload) to find the open upload saved in this browser. */
    const saved = savedUploadsForMe().find((item) => (item.context || "form") === context && item.name === (file.name || "File") && Number(item.size) === file.size && String(item.mimeType || "") === String(mimeType || ""));
    if (saved) {
      state.uploadId = saved.uploadId;
      state.sent = Math.min(Number(saved.sent) || 0, file.size);
      restoredUploadFiles.delete(saved.uploadId);
    }
    mediaUploadStates.set(file, state);
  }
  return state;
}

function sendMediaPart(uploadId, offset, blob, onRatio) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `api/media/upload/${encodeURIComponent(uploadId)}/part?offset=${offset}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Accept", "application/json");
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("X-Requested-With", "telestore");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onRatio(event.loaded / event.total);
    };
    xhr.upload.onload = () => onRatio(1);
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch (error) { data = null; }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data || {});
        return;
      }
      const error = new Error((data && data.error) || `The server answered with an error (${xhr.status}).`);
      error.status = xhr.status;
      error.fields = data && data.fields ? data.fields : null;
      reject(error);
    };
    xhr.onerror = () => reject(new Error("Cannot reach the TeleForge server. Check your connection and try again."));
    xhr.onabort = () => reject(new Error("The upload stopped. Try again."));
    xhr.ontimeout = () => reject(new Error("The upload took too long. Try again."));
    xhr.send(blob);
  });
}

async function uploadMediaResumable(file, mimeType, state, onProgress) {
  if (typeof XMLHttpRequest === "undefined") {
    const dataBase64 = await fileToBase64(file);
    const uploaded = await apiFetch("media/upload", { method: "POST", body: { mimeType, dataBase64 } });
    onProgress(1);
    return uploaded;
  }
  /* Coming back to an open upload: ask the server how many bytes it kept, then go on from there. */
  if (state.uploadId) {
    try {
      const open = await apiFetch(`media/upload/${encodeURIComponent(state.uploadId)}`);
      state.chunkSize = Math.max(64 * 1024, Number(open.chunkSize) || state.chunkSize || 1024 * 1024);
      state.sent = Math.min(Number(open.received) || 0, state.size);
      saveUploadProgress(file, state, mimeType);
    } catch (error) {
      /* No connection or signed out: keep the open upload so the next try can still go on. The server no longer has it: start over. */
      if (!error || !error.status || error.status === 401) throw error;
      forgetSavedUpload(state.uploadId);
      state.uploadId = "";
      state.sent = 0;
    }
  }
  if (!state.uploadId) {
    const started = await apiFetch("media/upload/start", { method: "POST", body: { mimeType, size: state.size } });
    state.uploadId = String(started.uploadId || "");
    if (!state.uploadId) throw new Error("The server did not open the upload. Try again.");
    state.chunkSize = Math.max(64 * 1024, Number(started.chunkSize) || 1024 * 1024);
    state.sent = Math.min(Number(started.received) || 0, state.size);
    saveUploadProgress(file, state, mimeType);
  }
  /* Keep the file bytes in browser storage until the upload finishes, so Retry still works after a page reload. */
  await storeUploadBytes(state.uploadId, file, mimeType);
  onProgress(Math.min(1, state.sent / Math.max(1, state.size)));
  while (state.sent < state.size) {
    const base = state.sent;
    const end = Math.min(state.size, base + state.chunkSize);
    const chunk = file.slice(base, end);
    const result = await sendMediaPart(state.uploadId, base, chunk, (ratio) => {
      onProgress(Math.min(1, (base + Math.max(0, Math.min(1, ratio)) * chunk.size) / Math.max(1, state.size)));
    });
    const received = Number(result.received);
    state.sent = Number.isFinite(received) && received > base ? Math.min(received, state.size) : end;
    saveUploadProgress(file, state, mimeType);
    onProgress(Math.min(1, state.sent / Math.max(1, state.size)));
  }
  const doneId = state.uploadId;
  try {
    const uploaded = await apiFetch(`media/upload/${encodeURIComponent(doneId)}/finish`, { method: "POST", body: {} });
    forgetSavedUpload(doneId);
    state.uploadId = "";
    state.sent = 0;
    mediaUploadStates.delete(file);
    return uploaded;
  } catch (error) {
    /* The server closed this upload (wrong file, gone, too large, or over a storage limit), so the next try starts over. */
    if (error.status === 400 || error.status === 403 || error.status === 404 || error.status === 413) {
      forgetSavedUpload(doneId);
      state.uploadId = "";
      state.sent = 0;
    }
    throw error;
  }
}

function renderFormMedia() {
  if (!mediaListEl) return;
  renderMediaProgress(mediaProgressEl, formUploadProgress);
  mediaListEl.innerHTML = formMedia.map((item, index) => {
    const url = escapeHTML(item.url);
    const label = item.type === "video" ? "Video" : "Photo";
    const thumb = item.type === "video"
      ? `<video src="${url}" muted playsinline preload="metadata" aria-hidden="true"></video><span class="media-kind">Video</span>`
      : `<img src="${url}" alt="Showcase photo ${index + 1}" loading="lazy" decoding="async">`;
    return `
      <li class="media-item">
        <span class="media-thumb">${thumb}</span>
        <span class="media-meta"><strong>${label} ${index + 1}</strong><small>${escapeHTML(formatBytes(item.size))}</small></span>
        <button class="media-remove" type="button" data-media-remove="${index}" aria-label="Remove ${label.toLowerCase()} ${index + 1}">${icon("close")}</button>
      </li>`;
  }).join("");
  refreshMediaPickerState();
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const comma = result.indexOf(",");
      resolve(comma === -1 ? "" : result.slice(comma + 1));
    };
    reader.onerror = () => {
      const error = new Error("Could not read that file.");
      error.readFailed = true;
      reject(error);
    };
    reader.readAsDataURL(file);
  });
}

async function uploadFormMediaFiles(files) {
  if (!files.length || mediaBusy) return;
  mediaBusy = true;
  mediaFailedFiles = [];
  formUploadProgress = [];
  setMediaError("");
  refreshMediaPickerState();
  const skipped = [];
  const failed = [];
  try {
    for (const file of files) {
      if (formMedia.length >= MAX_SUBMISSION_MEDIA) {
        skipped.push(`You can add up to ${MAX_SUBMISSION_MEDIA} photos and videos. Extra files were skipped.`);
        break;
      }
      const mimeType = String(file.type || "").toLowerCase();
      if (!MEDIA_TYPES.has(mimeType)) {
        skipped.push(`${file.name} is not a supported type. Use PNG, JPG, WebP, or GIF photos, or MP4 or WebM videos.`);
        continue;
      }
      const kind = mimeType.startsWith("video/") ? "video" : "image";
      if (file.size > MEDIA_LIMITS[kind]) {
        skipped.push(`${file.name} is too large. The limit is ${kind === "video" ? "15" : "5"} MB for ${kind === "video" ? "videos" : "photos"}.`);
        continue;
      }
      if (!file.size) {
        skipped.push(`${file.name} is empty. Pick another file.`);
        continue;
      }
      refreshMediaPickerState();
      const state = mediaUploadStateFor(file, mimeType);
      const kept = state.uploadId ? Math.min(state.sent, file.size) : 0;
      const row = { id: `p${(formProgressSeq += 1)}`, name: file.name || "File", percent: Math.round((kept / Math.max(1, file.size)) * 100), state: "uploading" };
      formUploadProgress.push(row);
      renderMediaProgress(mediaProgressEl, formUploadProgress);
      try {
        const uploaded = await uploadMediaResumable(file, mimeType, state, (ratio) => {
          row.state = "uploading";
          row.percent = Math.round(Math.max(0, Math.min(1, ratio)) * 100);
          renderMediaProgress(mediaProgressEl, formUploadProgress);
        });
        if (!uploaded || typeof uploaded.url !== "string") throw new Error("The server did not send the file back.");
        formMedia.push({
          url: uploaded.url,
          type: uploaded.type === "video" ? "video" : "image",
          mimeType: uploaded.mimeType || mimeType,
          size: Number(uploaded.size) || file.size
        });
        formMedia = safeMediaList(formMedia);
        row.percent = 100;
        row.state = "done";
        renderFormMedia();
        window.setTimeout(() => {
          if (!formUploadProgress.includes(row)) return;
          formUploadProgress = formUploadProgress.filter((item) => item !== row);
          renderMediaProgress(mediaProgressEl, formUploadProgress);
        }, 1500);
      } catch (error) {
        if (error.status === 401) {
          mediaUploadStates.delete(file);
          formUploadProgress = formUploadProgress.filter((item) => item !== row);
          renderMediaProgress(mediaProgressEl, formUploadProgress);
          handleSessionLost();
          return;
        }
        if (error.readFailed) {
          mediaUploadStates.delete(file);
          formUploadProgress = formUploadProgress.filter((item) => item !== row);
          renderMediaProgress(mediaProgressEl, formUploadProgress);
          skipped.push(mediaUploadErrorText(file, error));
          continue;
        }
        if (error.status === 400 || error.status === 403 || error.status === 404 || error.status === 413) dropMediaUpload(file);
        row.state = "failed";
        row.percent = 0;
        renderMediaProgress(mediaProgressEl, formUploadProgress);
        failed.push({ file, message: mediaUploadErrorText(file, error) });
      }
    }
  } finally {
    mediaBusy = false;
    mediaFailedFiles = failed.map((row) => row.file);
    renderFormMedia();
    const parts = [];
    if (failed.length) {
      const more = failed.length > 1 ? ` (${failed.length - 1} more file${failed.length === 2 ? "" : "s"} also failed)` : "";
      const resumable = failed.some((item) => {
        const info = mediaUploadStates.get(item.file);
        return Boolean(info && info.uploadId && info.sent > 0);
      });
      parts.push(`${failed[0].message}${more} ${resumable ? "Press Retry to continue from where it stopped." : "Press Retry to try again."}`);
    }
    if (skipped.length) {
      const more = skipped.length > 1 ? ` (${skipped.length - 1} more file${skipped.length === 2 ? "" : "s"} skipped)` : "";
      parts.push(skipped[0] + more);
    }
    setMediaError(parts.join(" "), { retry: failed.length > 0 });
  }
}

async function handleMediaPick() {
  const files = Array.from(mediaInput.files || []);
  mediaInput.value = "";
  if (!files.length || !backend.available || !currentUser || mediaBusy) return;
  await uploadFormMediaFiles(files);
}

function retryFormMediaUploads(button) {
  if (mediaBusy || !mediaFailedFiles.length) return;
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
  }
  uploadFormMediaFiles(mediaFailedFiles.slice());
}

/* ---------- Submit form ---------- */
function isWebLink(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch (error) {
    return false;
  }
}

const fieldConfig = {
  name: {
    input: $("#subName"),
    error: $("#subNameError"),
    test(value) {
      const text = value.trim();
      if (text.length < 2) return "Enter the name of your extension.";
      if (text.length > 40) return "Keep the name to 40 characters or fewer.";
      return "";
    }
  },
  category: {
    input: $("#subCategory"),
    error: $("#subCategoryError"),
    test(value) {
      return CATEGORIES.some((cat) => cat.id === value && cat.id !== "all") ? "" : "Choose a category.";
    }
  },
  pitch: {
    input: pitchInput,
    error: $("#subPitchError"),
    test(value) {
      const text = value.trim();
      if (text.length < 8) return "Write a short pitch of at least 8 characters.";
      if (text.length > 90) return "Keep the pitch to 90 characters or fewer.";
      return "";
    }
  },
  link: {
    input: $("#subLink"),
    error: $("#subLinkError"),
    test(value) {
      return isWebLink(value.trim()) ? "" : "Enter a full link that starts with https://.";
    }
  },
  email: {
    input: $("#subEmail"),
    error: $("#subEmailError"),
    test(value) {
      return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim()) ? "" : "Enter a valid support email.";
    }
  },
  privacy: {
    input: $("#subPrivacy"),
    error: $("#subPrivacyError"),
    test(value) {
      return isWebLink(value.trim()) ? "" : "Enter a full link to your privacy policy.";
    }
  },
  confirm: {
    input: $("#subConfirm"),
    error: $("#subConfirmError"),
    test() {
      return fieldConfig.confirm.input.checked ? "" : "Please confirm this is your extension.";
    }
  }
};

function validateField(key) {
  const field = fieldConfig[key];
  const message = field.test(field.input.value);
  const invalid = Boolean(message);
  field.error.textContent = message;
  field.error.hidden = !invalid;
  if (invalid) field.input.setAttribute("aria-invalid", "true");
  else field.input.removeAttribute("aria-invalid");
  field.input.closest(".field")?.classList.toggle("is-invalid", invalid);
  refreshErrorSummary();
  return !invalid;
}

function refreshErrorSummary() {
  const invalidCount = Object.keys(fieldConfig).filter((key) => fieldConfig[key].input.getAttribute("aria-invalid") === "true").length;
  if (!invalidCount) {
    formErrorSummary.textContent = "";
    formErrorSummary.hidden = true;
    return;
  }
  formErrorSummary.textContent = `Please check ${invalidCount} field${invalidCount === 1 ? "" : "s"} below.`;
  formErrorSummary.hidden = false;
}

function updatePitchCount() {
  const length = pitchInput.value.length;
  pitchCount.textContent = `${length}/90`;
  pitchCount.classList.toggle("is-near", length >= 80);
}

function fillForm(sub) {
  fieldConfig.name.input.value = sub.name || "";
  fieldConfig.category.input.value = sub.category || "";
  pitchInput.value = sub.pitch || "";
  fieldConfig.link.input.value = sub.link || "";
  fieldConfig.email.input.value = sub.email || "";
  fieldConfig.privacy.input.value = sub.privacy || "";
  $("#subNotes").value = sub.notes || "";
  const worksIn = Array.isArray(sub.worksIn) ? sub.worksIn : [];
  submitForm.querySelectorAll('input[name="worksIn"]').forEach((box) => {
    box.checked = worksIn.includes(box.value);
  });
  $("#subConfirm").checked = true;
  formMedia = safeMediaList(sub.media);
  mediaFailedFiles = [];
  formUploadProgress = [];
  setMediaError("");
  renderFormMedia();
  updatePitchCount();
}

function applyFormMode() {
  const showcase = Boolean(showcaseRef);
  const editing = Boolean(editingRef);
  submitForm.classList.toggle("is-showcase-only", showcase);
  if (showcase) {
    const submission = submissions.find((item) => item.ref === showcaseRef);
    const listingName = submission ? submission.name : "your listing";
    builderEyebrow.textContent = "Showcase update";
    builderDialogTitle.innerHTML = "Update the <em>showcase.</em>";
    builderDialogLead.textContent = `New photos and videos for ${listingName}. A reviewer checks them before they replace the files on the live store page.`;
    submitBtnLabel.textContent = "Send showcase update";
    const showcaseBtn = $("#submitBtn");
    if (showcaseBtn) showcaseBtn.disabled = false;
    formNote.textContent = "Your current showcase stays live until a reviewer approves the new files. You can send one showcase update at a time.";
    editingBanner.hidden = true;
    editingRefLabel.textContent = "";
    return;
  }
  builderEyebrow.textContent = editing ? "Editing submission" : "Builder submission";
  builderDialogTitle.innerHTML = editing ? "Edit your <em>extension.</em>" : "List your <em>extension.</em>";
  builderDialogLead.textContent = editing
    ? "Change any detail below. Your reference number stays the same."
    : "Tell us the basics. A real person reviews every submission, usually within three working days.";
  submitBtnLabel.textContent = editing ? "Save changes" : (backend.available && !currentUser ? "Save in this browser" : "Submit for review");
  const submitBtn = $("#submitBtn");
  if (submitBtn) submitBtn.disabled = false;
  formNote.textContent = backend.available
    ? (currentUser
      ? (editing
        ? "Changes go back to the review queue. Your reference number stays the same."
        : "Your submission is saved to your account and sent to the review queue. You can edit or withdraw it until a reviewer approves it.")
      : (editing
        ? "You are not signed in. Changes are saved in this browser only and are not sent to the review queue. Sign in, then press Send to review."
        : "You are not signed in. This submission is saved in this browser only. Sign in, then press Send to review to send it to the review queue."))
    : (editing
      ? "Changes are saved in this browser only. Nothing is sent to a server."
      : "Demo form: your submission is saved in this browser only. Nothing is sent to a server.");
  editingBanner.hidden = !editing;
  editingRefLabel.textContent = editing ? editingRef : "";
}

function resetBuilderForm() {
  submitForm.reset();
  editingRef = null;
  showcaseRef = "";
  Object.keys(fieldConfig).forEach((key) => {
    const field = fieldConfig[key];
    field.error.textContent = "";
    field.error.hidden = true;
    field.input.removeAttribute("aria-invalid");
    field.input.closest(".field")?.classList.remove("is-invalid");
  });
  formErrorSummary.textContent = "";
  formErrorSummary.hidden = true;
  formMedia = [];
  mediaBusy = false;
  mediaFailedFiles = [];
  formUploadProgress = [];
  setMediaError("");
  renderFormMedia();
  updatePitchCount();
  applyFormMode();
  builderSuccess.hidden = true;
  builderFormView.hidden = false;
}

function fillShowcaseForm(submission) {
  formMedia = safeMediaList(submission.media);
  mediaFailedFiles = [];
  formUploadProgress = [];
  setMediaError("");
  renderFormMedia();
}

function openBuilderDialog({ editRef = null, showcaseRef: showcaseFor = null } = {}) {
  closeMobileNav();
  if (!authReady && !currentUser) {
    window.setTimeout(() => openBuilderDialog({ editRef, showcaseRef: showcaseFor }), 250);
    return;
  }
  /* Showcase updates belong to a live listing on the account, so they need sign-in.
     A new submission or a browser-saved one opens right away; a guest's work stays in this browser. */
  if (backend.available && !currentUser && showcaseFor) {
    openAccountDialog({
      mode: "signin",
      lead: "Sign in to update the showcase on your live listing.",
      after: () => openBuilderDialog({ editRef, showcaseRef: showcaseFor })
    });
    return;
  }
  if (libraryDialog.open) libraryDialog.close();
  if (accountDialog.open) accountDialog.close();
  resetBuilderForm();
  if (showcaseFor) {
    const submission = submissions.find((item) => item.ref === showcaseFor);
    if (submission && submission.status === "approved") {
      showcaseRef = submission.ref;
      fillShowcaseForm(submission);
      applyFormMode();
    }
  } else if (editRef) {
    const submission = submissions.find((item) => item.ref === editRef);
    if (submission) {
      editingRef = submission.ref;
      fillForm(submission);
      applyFormMode();
    }
  }
  openDialog(formDialog);
  formDialog.scrollTop = 0;
}

function makeRef() {
  const stamp = Date.now().toString(36).toUpperCase().slice(-5);
  const extra = Math.floor(Math.random() * 36).toString(36).toUpperCase();
  return `TS-${stamp}${extra}`;
}

function showSubmitSuccess(submission, { edited = false } = {}) {
  if (submission && submission.link) builderTestLastLink = String(submission.link);
  const browserOnly = !currentUser;
  const browserLive = browserOnly && backend.available;
  const title = escapeHTML(submission.name);
  const category = categoryLabel(submission.category);
  successTitle.textContent = edited ? "Changes saved!" : (browserLive ? "Saved in this browser!" : "You’re in the queue!");
  successBody.innerHTML = edited
    ? (browserLive
      ? `<strong>${title}</strong>, your updates are saved in this browser. Sign in and press Send to review to send them to the review queue.`
      : `<strong>${title}</strong>, your updates are saved. The review team will see this version, and your reference number stays the same.`)
    : (browserOnly
      ? `<strong>${title}</strong>, your submission is saved in this browser.${browserLive ? " Sign in and press Send to review to send it to the review queue." : " In the live store, a real person reviews it within three working days."}`
      : `<strong>${title}</strong>, your submission is in the review queue. A reviewer reads it, and the status shows under My extensions.`);
  successRef.textContent = submission.ref;
  successMeta.textContent = edited
    ? `${category} · Updated ${formatRelative(submission.updatedAt)}`
    : (browserOnly
      ? `${category} · Saved in this browser`
      : `${category} · Awaiting review`);
  successNewActions.hidden = edited;
  successEditActions.hidden = !edited;
  successNote.textContent = browserOnly
    ? (browserLive
      ? "Saved in this browser only. Nothing was sent to the review queue yet. Sign in, then press Send to review under My extensions."
      : (edited
        ? "Demo store: your changes are saved in this browser only. Nothing is sent to a server."
        : "Demo store: this form does not send data to a server. Your submission stays in this browser and you can track it under My extensions."))
    : "Track review status under My extensions. You can edit or withdraw while the review is open.";
  builderFormView.hidden = true;
  builderSuccess.hidden = false;
  formDialog.scrollTop = 0;
  const primary = (edited ? successEditActions : successNewActions).querySelector(".btn--primary");
  if (primary) primary.focus();
}

function showShowcaseSuccess(submission, request) {
  const name = submission ? submission.name : "Your listing";
  successTitle.textContent = "Showcase sent for review!";
  successBody.innerHTML = `<strong>${escapeHTML(name)}</strong>, your new showcase files are in the review queue. Your current photos and videos stay live until a reviewer approves them.`;
  successRef.textContent = request ? request.ref : "";
  successMeta.textContent = "Showcase update · Awaiting review";
  successNewActions.hidden = true;
  successEditActions.hidden = false;
  successNote.textContent = "Track the showcase update under My extensions. You can send a new set if a reviewer asks for changes.";
  builderFormView.hidden = true;
  builderSuccess.hidden = false;
  formDialog.scrollTop = 0;
  const primary = successEditActions.querySelector(".btn--primary");
  if (primary) primary.focus();
}

function setFormBusy(busy) {
  const submitBtn = $("#submitBtn");
  if (!submitBtn) return;
  submitBtn.disabled = busy;
  submitBtn.classList.toggle("is-loading", busy);
  submitBtn.setAttribute("aria-busy", String(busy));
  const showcase = Boolean(showcaseRef);
  const editing = Boolean(editingRef);
  submitBtnLabel.textContent = busy
    ? (showcase ? "Sending…" : editing ? "Saving…" : "Sending…")
    : (showcase ? "Send showcase update" : editing ? "Save changes" : "Submit for review");
}

function saveSubmissionLocally(fields) {
  /* Saved in this browser only: the static copy, or a guest on the live store before sign-in. */
  const now = new Date().toISOString();
  if (editingRef) {
    const index = submissions.findIndex((item) => item.ref === editingRef);
    if (index !== -1) {
      const updated = { ...submissions[index], ...fields, localOnly: true, updatedAt: now };
      submissions[index] = updated;
      saveLocalSubmissions();
      showSubmitSuccess(updated, { edited: true });
      renderLibrary();
      pushLiveEvent(`You updated <strong>${escapeHTML(updated.name)}</strong>`);
      return;
    }
  }
  const submission = { ref: makeRef(), createdAt: now, updatedAt: null, localOnly: true, ...fields };
  submissions.unshift(submission);
  submissions = submissions.slice(0, 20);
  saveLocalSubmissions();
  showSubmitSuccess(submission);
  renderLibrary();
  pushLiveEvent(backend.available && !currentUser
    ? `You saved <strong>${escapeHTML(submission.name)}</strong> in this browser`
    : `You submitted <strong>${escapeHTML(submission.name)}</strong> for review`);
}

async function handleSubmit(event) {
  event.preventDefault();
  const submitBtn = $("#submitBtn");
  if (submitBtn && submitBtn.disabled) return;
  if (mediaBusy) {
    setMediaError("Wait for the upload to finish, then send again.");
    return;
  }
  let firstInvalid = null;
  if (!showcaseRef) {
    Object.keys(fieldConfig).forEach((key) => {
      const valid = validateField(key);
      if (!valid && !firstInvalid) firstInvalid = fieldConfig[key].input;
    });
  }
  if (firstInvalid) {
    firstInvalid.focus();
    return;
  }

  const data = new FormData(submitForm);
  const fields = {
    name: String(data.get("name") || "").trim(),
    category: String(data.get("category") || ""),
    pitch: String(data.get("pitch") || "").trim(),
    link: String(data.get("link") || "").trim(),
    email: String(data.get("email") || "").trim(),
    privacy: String(data.get("privacy") || "").trim(),
    worksIn: data.getAll("worksIn").map(String),
    notes: String(data.get("notes") || "").trim(),
    media: formMedia.map((item) => item.url),
    checklist: showcaseRef ? [] : checklistForSubmission(String(data.get("link") || "").trim()),
    methods: showcaseRef ? [] : methodsForSubmission(String(data.get("link") || "").trim()),
    clients: showcaseRef ? [] : clientsForSubmission(String(data.get("link") || "").trim())
  };

  if (showcaseRef && (!backend.available || !currentUser)) {
    formErrorSummary.textContent = "Showcase updates need a signed-in account on the TeleForge server.";
    formErrorSummary.hidden = false;
    return;
  }
  if (!backend.available || !currentUser) {
    saveSubmissionLocally(fields);
    return;
  }

  setFormBusy(true);
  formErrorSummary.hidden = true;
  formErrorSummary.textContent = "";
  try {
    if (showcaseRef) {
      const currentRef = showcaseRef;
      const result = await apiFetch(`me/submissions/${encodeURIComponent(currentRef)}/showcase`, { method: "PATCH", body: { media: fields.media } });
      applyMe(result);
      const updated = submissions.find((item) => item.ref === currentRef);
      showShowcaseSuccess(updated, result.showcaseRequest || (updated && updated.showcaseRequest));
    } else if (editingRef) {
      const result = await apiFetch(`me/submissions/${encodeURIComponent(editingRef)}`, { method: "PATCH", body: fields });
      const updated = result.submission;
      applyMe(result);
      showSubmitSuccess(updated, { edited: true });
      pushLiveEvent(`You updated <strong>${escapeHTML(updated.name)}</strong>`);
    } else {
      const result = await apiFetch("me/submissions", { method: "POST", body: fields });
      const created = result.submission;
      applyMe(result);
      showSubmitSuccess(created);
      pushLiveEvent(`You submitted <strong>${escapeHTML(created.name)}</strong> for review`);
    }
  } catch (error) {
    if (error.status === 401) {
      const editRef = editingRef;
      const mediaRef = showcaseRef;
      handleSessionLost();
      openAccountDialog({
        mode: "signin",
        lead: "Your session ended. Sign in again to send your submission.",
        after: () => openBuilderDialog({ editRef, showcaseRef: mediaRef })
      });
      return;
    }
    const message = error.fields ? Object.values(error.fields)[0] : (error.message || "Could not send your submission. Try again.");
    formErrorSummary.textContent = message;
    formErrorSummary.hidden = false;
    formErrorSummary.setAttribute("tabindex", "-1");
    formErrorSummary.focus({ preventScroll: false });
  } finally {
    setFormBusy(false);
  }
}

/* ---------- Live activity feed ----------
   Real store events from GET /api/activity when the server has them. A static copy, or a server with no
   events yet, keeps the labelled sample feed. */
let liveSampleEvents = [];
let liveServerEvents = [];
let liveLocalEvents = [];
let liveServerSignature = "";
let liveFeedState = "sample";
let liveFeedTimer = null;

function renderLiveEvent(animate = false) {
  if (!liveEvent || !liveEvents.length) return;
  const event = liveEvents[liveIndex % liveEvents.length];
  const html = `<span class="live-event-text">${event.html}</span> <span class="live-event-time">${formatRelative(event.at)}</span>`;
  if (animate && !prefersReducedMotion.matches) {
    liveEvent.classList.remove("is-swapping");
    void liveEvent.offsetWidth;
    liveEvent.innerHTML = html;
    liveEvent.classList.add("is-swapping");
  } else {
    liveEvent.innerHTML = html;
  }
}

function updateLiveTag() {
  const real = liveFeedState === "server" && liveServerEvents.length > 0;
  if (liveTag) liveTag.textContent = real ? "Store activity" : "Sample feed";
  if (liveStrip) {
    liveStrip.setAttribute("aria-label", real ? "Recent store activity" : "Recent store activity, sample feed");
    liveStrip.classList.toggle("is-real", real);
  }
}

function composeLiveEvents() {
  const now = Date.now();
  liveLocalEvents = liveLocalEvents.filter((event) => now - event.at < 30000).slice(0, 2);
  const base = liveFeedState === "server" && liveServerEvents.length ? liveServerEvents : liveSampleEvents;
  const next = liveLocalEvents.concat(base).slice(0, 8);
  const before = liveEvents.map((event) => `${event.at}|${event.html}`).join("|");
  const after = next.map((event) => `${event.at}|${event.html}`).join("|");
  updateLiveTag();
  if (after === before) return;
  liveEvents = next;
  liveIndex = 0;
  renderLiveEvent(true);
  restartLiveTimer();
}

function liveEventHTML(event) {
  const name = `<strong>${escapeHTML(event.extensionName || event.name || "A listing")}</strong>`;
  if (event.action === "install") return `Someone added ${name}`;
  if (event.action === "publish") return `${name} went live`;
  if (event.action === "update") return `${name} got an update`;
  if (event.action === "export") return `A signed package for ${name} was exported`;
  return "";
}

function liveServerList(events) {
  const out = [];
  (Array.isArray(events) ? events : []).forEach((item) => {
    if (!item || typeof item !== "object") return;
    const html = liveEventHTML(item);
    const at = Number(item.timestamp) || Date.parse(item.timestamp) || 0;
    if (html && at) out.push({ html, at });
  });
  return out.slice(0, 8);
}

async function loadLiveFeed() {
  if (!backend.available) return;
  try {
    const data = await apiFetch("activity");
    const list = liveServerList(data && data.events);
    const signature = list.map((event) => `${event.at}|${event.html}`).join("|");
    if (signature === liveServerSignature) return;
    liveServerSignature = signature;
    liveServerEvents = list;
    liveFeedState = list.length ? "server" : "sample";
    composeLiveEvents();
  } catch (error) {
    /* Keep the current events when the server cannot be reached. */
  }
}

function restartLiveTimer() {
  window.clearInterval(liveTimer);
  liveTimer = window.setInterval(() => {
    if (!liveEvents.length) return;
    liveIndex = (liveIndex + 1) % liveEvents.length;
    renderLiveEvent(true);
  }, 4200);
}

function pushLiveEvent(html) {
  liveLocalEvents.unshift({ html, at: Date.now() });
  if (liveLocalEvents.length > 2) liveLocalEvents.length = 2;
  composeLiveEvents();
}

function initLive() {
  const now = Date.now();
  liveSampleEvents = [
    { html: "Maya added <strong>Polaris AI</strong>", at: now - 60000 },
    { html: "<strong>Lingo</strong> passed review and went live", at: now - 3 * 60000 },
    { html: "Jon installed <strong>Folio</strong>", at: now - 6 * 60000 },
    { html: "New 5-star review for <strong>Dayline</strong>", at: now - 11 * 60000 },
    { html: "Aiko added <strong>Lumen</strong>", at: now - 18 * 60000 }
  ];
  liveFeedState = "sample";
  liveEvents = liveSampleEvents.slice();
  liveIndex = 0;
  renderLiveEvent();
  updateLiveTag();
  restartLiveTimer();
  window.clearInterval(liveFeedTimer);
  liveFeedTimer = window.setInterval(() => {
    if (!document.hidden) loadLiveFeed();
  }, 20000);
  window.setInterval(() => {
    if (libraryDialog.open) renderLibrary();
  }, 30000);
}

/* ---------- Routing ---------- */
function detailSkeletonHTML() {
  return `
    <div class="container">
      <div class="skeleton skeleton-line skeleton-breadcrumb" aria-hidden="true"></div>
      <article class="detail-hero detail-skeleton" aria-hidden="true">
        <div class="detail-main">
          <div class="detail-head">
            <span class="skeleton skeleton-detail-icon"></span>
            <div class="detail-heading detail-skeleton-heading">
              <span class="skeleton skeleton-pill skeleton-pill--sm"></span>
              <span class="skeleton skeleton-detail-title"></span>
              <span class="skeleton skeleton-line skeleton-line--70"></span>
            </div>
          </div>
          <div class="detail-meta detail-skeleton-meta">
            <span class="skeleton skeleton-stat"></span>
            <span class="skeleton skeleton-stat skeleton-stat--sm"></span>
          </div>
          <span class="skeleton skeleton-text"></span>
          <span class="skeleton skeleton-text skeleton-text--short"></span>
          <div class="detail-actions">
            <span class="skeleton skeleton-btn skeleton-btn--lg"></span>
            <span class="skeleton skeleton-btn skeleton-btn--lg"></span>
          </div>
        </div>
        <div class="skeleton skeleton-preview"></div>
      </article>
      <div class="detail-layout">
        <div class="detail-content">
          <div class="detail-block">
            <span class="skeleton skeleton-line skeleton-line--35"></span>
            <span class="skeleton skeleton-text"></span>
            <span class="skeleton skeleton-text"></span>
            <span class="skeleton skeleton-text skeleton-text--short"></span>
          </div>
          <div class="detail-block">
            <span class="skeleton skeleton-line skeleton-line--35"></span>
            <span class="skeleton skeleton-text"></span>
            <span class="skeleton skeleton-text skeleton-text--short"></span>
          </div>
        </div>
        <aside class="detail-side">
          <div class="side-card">
            <span class="skeleton skeleton-line skeleton-line--45"></span>
            <span class="skeleton skeleton-text"></span>
            <span class="skeleton skeleton-text"></span>
            <span class="skeleton skeleton-text skeleton-text--short"></span>
          </div>
        </aside>
      </div>
      <p class="sr-only" role="status">Loading this extension…</p>
    </div>`;
}

function wireDetailBar() {
  if (detailBarObserver) {
    detailBarObserver.disconnect();
    detailBarObserver = null;
  }
  const bar = detailView.querySelector(".detail-mobile-bar");
  const trigger = detailView.querySelector(".detail-actions");
  if (!bar || !trigger) return;
  if (!("IntersectionObserver" in window)) {
    bar.classList.add("is-visible");
    return;
  }
  detailBarObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      const passed = !entry.isIntersecting && entry.boundingClientRect.top < 0;
      bar.classList.toggle("is-visible", passed);
    });
  }, { threshold: 0 });
  detailBarObserver.observe(trigger);
}

let routeSeq = 0;
async function route() {
  const seq = ++routeSeq;
  demoStop();
  const match = window.location.hash.match(/^#\/extension\/([\w-]+)$/);
  if (match) {
    const ext = EXTENSIONS.find((item) => item.id === match[1]);
    if (!ext && initialDataPending && /^c-/i.test(match[1])) {
      /* A shared link to a community listing: the list may still be on its way from the server. */
      detailView.innerHTML = detailSkeletonHTML();
      detailView.setAttribute("aria-busy", "true");
      document.title = "Loading extension — TeleForge";
      homeView.hidden = true;
      detailView.hidden = false;
      closeMobileNav();
      window.scrollTo({ top: 0, behavior: "instant" });
      return;
    }
    if (!ext && /^c-/i.test(match[1]) && publishedLoadFailed) {
      detailView.removeAttribute("aria-busy");
      detailView.innerHTML = detailErrorHTML();
      document.title = "Could not load this listing — TeleForge";
      homeView.hidden = true;
      detailView.hidden = false;
      closeMobileNav();
      window.scrollTo({ top: 0, behavior: "instant" });
      return;
    }
    if (ext && !ext.community && (typeof DETAILS === "undefined" || typeof DEMO_SCENES === "undefined" || typeof CHANGELOGS === "undefined")) {
      detailView.innerHTML = detailSkeletonHTML();
      detailView.setAttribute("aria-busy", "true");
      document.title = "Loading extension — TeleForge";
      homeView.hidden = true;
      detailView.hidden = false;
      closeMobileNav();
      window.scrollTo({ top: 0, behavior: "instant" });
      await Promise.all([
        loadDataScript("detail").catch(() => {}),
        loadDataScript("demo").catch(() => {}),
        loadDataScript("changelog").catch(() => {})
      ]);
      if (seq !== routeSeq) return;
    }
    detailView.removeAttribute("aria-busy");
    detailView.innerHTML = ext ? detailHTML(ext) : notFoundHTML();
    if (ext) wireLiveDemo(ext);
    if (ext) recordExtensionActivity(ext.id, "view");
    document.title = ext ? `${ext.name} — TeleForge` : "Extension not found — TeleForge";
    homeView.hidden = true;
    detailView.hidden = false;
    closeMobileNav();
    wireDetailBar();
    window.scrollTo({ top: 0, behavior: "instant" });
    return;
  }

  homeView.hidden = false;
  detailView.hidden = true;
  detailView.innerHTML = "";
  detailView.removeAttribute("aria-busy");
  if (detailBarObserver) {
    detailBarObserver.disconnect();
    detailBarObserver = null;
  }
  document.title = BASE_TITLE;
  closeMobileNav();

  const id = window.location.hash.slice(1);
  if (id === "presets") preparePresetData().catch(() => {});
  if (id && id !== "top") {
    window.requestAnimationFrame(() => {
      const target = document.getElementById(id);
      if (target) target.scrollIntoView({ behavior: "instant", block: "start" });
    });
  } else if (id === "top") {
    window.scrollTo({ top: 0, behavior: "instant" });
  }
}

/* ---------- Account dialog ---------- */
function readGuestFlag() {
  try {
    return window.localStorage.getItem(GUEST_KEY) === "1";
  } catch (error) {
    return false;
  }
}

function initialsOf(name) {
  const text = String(name || "").trim();
  return text ? text.charAt(0).toUpperCase() : "?";
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const ACCOUNT_LEAD_DEFAULT = "Keep your saved list on every device. Track your submissions and their review status.";
const ACCOUNT_COPY = {
  signin: { title: "Sign in to <em>TeleForge.</em>", submit: "Sign in", busy: "Signing in…" },
  signup: { title: "Create your <em>account.</em>", submit: "Create account", busy: "Creating account…" },
  forgot: { title: "Reset your <em>password.</em>", lead: "Enter the email for your account. We will send you a link to choose a new password.", submit: "Send reset link", busy: "Sending…" },
  reset: { title: "Choose a new <em>password.</em>", lead: "Your reset link works once and expires 30 minutes after we send it.", submit: "Set new password", busy: "Saving…" },
  invite: { title: "Join as a <em>reviewer.</em>", lead: "A reviewer invited you to help run the store. Choose a name and password to finish. You can then open the admin panel and review listings.", submit: "Create reviewer account", busy: "Creating account…" },
  code: { title: "Enter your <em>one-time code.</em>", lead: "Enter the 6-digit code we sent you to finish signing in.", submit: "Verify code", busy: "Checking code…" }
};

function accountLeadFor(mode) {
  if (mode === "signup" && !backend.mail) {
    return "Sign-up needs email verification. Email is not set up on this server yet, so new accounts are paused. Existing accounts can still sign in.";
  }
  return ACCOUNT_LEAD_DEFAULT;
}

function updateAccountNote() {
  if (!accountNoteEl) return;
  if (accountMode === "code") {
    accountNoteEl.textContent = "Reviewer accounts use a second step at sign-in. The 6-digit code works once and expires in 10 minutes. If you did not try to sign in, change your password.";
    return;
  }
  if (accountMode === "invite") {
    accountNoteEl.textContent = backend.mail
      ? "This invite link works once. Your name and password are all you need. You can change your password later from this window, or reset it by email if you forget it."
      : "This invite link works once. Your name and password are all you need. Email is not set up on this server yet, so keep your password safe.";
    return;
  }
  accountNoteEl.textContent = backend.mail
    ? "Saved extensions and submissions follow your account on every device. New accounts must verify their email before sign-in. You can reset your password by email if you forget it."
    : "Saved extensions and submissions follow your account on every device. Email is not set up on this server yet, so sign-up and password reset by email are paused. Keep your password safe.";
}

function setAccountError(message, fields) {
  accountErrorEl.textContent = message || "";
  accountErrorEl.hidden = !message;
  if (message && accountSuccessEl) {
    accountSuccessEl.textContent = "";
    accountSuccessEl.hidden = true;
  }
  [[accName, "name"], [accEmail, "email"], [accPassword, "password"], [accPasswordConfirm, "confirm"], [accCode, "code"]].forEach(([input, key]) => {
    if (!input) return;
    const invalid = Boolean(fields && fields[key]);
    if (invalid) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
    input.closest(".field")?.classList.toggle("is-invalid", invalid);
  });
  if (message && fields) accountErrorEl.focus({ preventScroll: true });
}

function setAccountSuccess(message) {
  if (!accountSuccessEl) return;
  accountSuccessEl.textContent = message || "";
  accountSuccessEl.hidden = !message;
  if (message) {
    accountErrorEl.textContent = "";
    accountErrorEl.hidden = true;
  }
}

function setAccountMode(mode, token) {
  const nextMode = ["signup", "forgot", "reset", "verify", "invite", "code"].includes(mode) ? mode : "signin";
  if (nextMode !== "code") pendingReviewerLogin = null;
  accountMode = nextMode;
  if (nextMode === "reset" && token) resetToken = String(token);
  if (nextMode === "invite" && token) inviteToken = String(token);
  const verify = nextMode === "verify";
  const signup = nextMode === "signup";
  const forgot = nextMode === "forgot";
  const reset = nextMode === "reset";
  const invite = nextMode === "invite";
  const codeStep = nextMode === "code";
  const tabs = nextMode === "signin" || signup;
  const copy = ACCOUNT_COPY[nextMode];
  accountAuthEyebrow.hidden = verify;
  accountTitle.hidden = verify;
  accountLead.hidden = verify;
  accountForm.hidden = verify;
  accountVerifyView.hidden = !verify;
  accountVerifyRow.hidden = true;
  accountDialog.setAttribute("aria-labelledby", verify ? "accountVerifyTitle" : "accountTitle");
  if (verify) {
    accountTabs.hidden = true;
    setAccountError("");
    setAccountSuccess("");
    return;
  }
  accountTabs.hidden = !tabs;
  accountNameField.hidden = !(signup || invite);
  accountEmailField.hidden = reset || invite || codeStep;
  accountPasswordField.hidden = forgot || codeStep;
  accountConfirmField.hidden = !(reset || invite);
  if (accountCodeField) accountCodeField.hidden = !codeStep;
  if (accCode) accCode.value = "";
  accountBackRow.hidden = tabs;
  accountForgotRow.hidden = nextMode !== "signin" || !backend.mail;
  accountTabSignin.classList.toggle("is-active", nextMode === "signin");
  accountTabSignup.classList.toggle("is-active", signup);
  accountTabSignin.setAttribute("aria-pressed", String(nextMode === "signin"));
  accountTabSignup.setAttribute("aria-pressed", String(signup));
  accountTitle.innerHTML = copy.title;
  if (codeStep) accountLead.textContent = (pendingReviewerLogin && pendingReviewerLogin.message) || copy.lead;
  else if (!tabs) accountLead.textContent = copy.lead;
  accountSubmitLabel.textContent = copy.submit;
  accPasswordLabel.textContent = reset ? "New password" : "Password";
  accPasswordHint.textContent = reset ? "Use 8 characters or more. Pick a password you do not use on other sites." : "Use 8 characters or more.";
  accPassword.setAttribute("autocomplete", signup || reset || invite ? "new-password" : "current-password");
  accPasswordConfirm.value = "";
  setAccountError("");
  setAccountSuccess("");
  updateAccountNote();
}

function setAccountBusy(busy) {
  const copy = ACCOUNT_COPY[accountMode] || ACCOUNT_COPY.signin;
  accountSubmit.disabled = busy;
  accountSubmit.classList.toggle("is-loading", busy);
  accountSubmit.setAttribute("aria-busy", String(busy));
  accountSubmitLabel.textContent = busy ? copy.busy : copy.submit;
  if (accountTabs) {
    accountTabs.querySelectorAll("button").forEach((btn) => { btn.disabled = busy; });
  }
  ["#accountForgotBtn", "#accountBackBtn", "#accountCodeResendBtn"].forEach((selector) => {
    const btn = $(selector);
    if (btn) btn.disabled = busy;
  });
  if (accCode) accCode.disabled = busy;
}

function setPasswordError(message, field) {
  if (!passwordErrorEl) return;
  passwordErrorEl.textContent = message || "";
  passwordErrorEl.hidden = !message;
  [pwCurrent, pwNew, pwConfirm].forEach((input) => {
    if (!input) return;
    const invalid = Boolean(field) && input === field;
    if (invalid) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
    input.closest(".field")?.classList.toggle("is-invalid", invalid);
  });
  if (message && field) passwordErrorEl.focus({ preventScroll: true });
}

function setPasswordSuccess(message) {
  if (!passwordSuccessEl) return;
  passwordSuccessEl.textContent = message || "";
  passwordSuccessEl.hidden = !message;
  if (message) {
    if (passwordErrorEl) {
      passwordErrorEl.textContent = "";
      passwordErrorEl.hidden = true;
    }
  }
}

function setPasswordBusy(busy) {
  if (!passwordSubmit) return;
  passwordSubmit.disabled = busy;
  passwordSubmit.classList.toggle("is-loading", busy);
  passwordSubmit.setAttribute("aria-busy", String(busy));
  if (passwordSubmitLabel) passwordSubmitLabel.textContent = busy ? "Saving…" : "Update password";
  if (passwordCancel) passwordCancel.disabled = busy;
  [pwCurrent, pwNew, pwConfirm].forEach((input) => { if (input) input.disabled = busy; });
}

function resetPasswordForm() {
  if (passwordForm) passwordForm.reset();
  setPasswordError("");
  setPasswordSuccess("");
  setPasswordBusy(false);
}

function showPasswordView(show) {
  if (!accountSignedInMain || !accountPasswordView) return;
  accountSignedInMain.hidden = show;
  accountPasswordView.hidden = !show;
  if (accountSessionsView) accountSessionsView.hidden = true;
  accountDialog.setAttribute("aria-labelledby", show ? "accountPasswordTitle" : "accountTitleSignedIn");
  accountDialog.scrollTop = 0;
  resetPasswordForm();
  if (show) {
    if (pwCurrent) pwCurrent.focus({ preventScroll: true });
  } else if (accountChangePasswordBtn) {
    accountChangePasswordBtn.focus({ preventScroll: true });
  }
}

async function handlePasswordSubmit(event) {
  event.preventDefault();
  if (!passwordSubmit || passwordSubmit.disabled) return;
  const current = pwCurrent.value;
  const next = pwNew.value;
  const confirm = pwConfirm.value;
  if (!current) {
    setPasswordError("Enter your current password.", pwCurrent);
    pwCurrent.focus();
    return;
  }
  if (next.length < 8) {
    setPasswordError("Use a password of at least 8 characters.", pwNew);
    pwNew.focus();
    return;
  }
  if (next.length > 200) {
    setPasswordError("Keep your password to 200 characters or fewer.", pwNew);
    pwNew.focus();
    return;
  }
  if (next === current) {
    setPasswordError("Choose a password that is different from your current one.", pwNew);
    pwNew.focus();
    return;
  }
  if (confirm !== next) {
    setPasswordError("The two new passwords do not match.", pwConfirm);
    pwConfirm.focus();
    return;
  }
  setPasswordError("");
  setPasswordSuccess("");
  setPasswordBusy(true);
  try {
    const data = await apiFetch("auth/password", { method: "POST", body: { currentPassword: current, newPassword: next } });
    applyMe(data);
    if (passwordForm) passwordForm.reset();
    setPasswordSuccess(data.message || "Password updated. You are still signed in on this device.");
    showToast("Password updated");
  } catch (error) {
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    const field = error.fields && error.fields.currentPassword ? pwCurrent : (error.fields && error.fields.newPassword ? pwNew : null);
    setPasswordError(error.message || "Could not update your password. Try again.", field);
    if (field) field.focus();
  } finally {
    setPasswordBusy(false);
  }
}

function setDeleteError(message, field) {
  if (!deleteErrorEl) return;
  deleteErrorEl.textContent = message || "";
  deleteErrorEl.hidden = !message;
  if (deletePassword) {
    const invalid = Boolean(field) && field === deletePassword;
    if (invalid) deletePassword.setAttribute("aria-invalid", "true");
    else deletePassword.removeAttribute("aria-invalid");
    deletePassword.closest(".field")?.classList.toggle("is-invalid", invalid);
  }
  if (message) deleteErrorEl.focus({ preventScroll: true });
}

function setDeleteBusy(busy) {
  if (!accountDeleteConfirm) return;
  accountDeleteConfirm.disabled = busy;
  accountDeleteConfirm.classList.toggle("is-loading", busy);
  accountDeleteConfirm.setAttribute("aria-busy", String(busy));
  if (deleteConfirmLabel) deleteConfirmLabel.textContent = busy ? "Deleting…" : "Delete my account";
  if (accountDeleteCancel) accountDeleteCancel.disabled = busy;
  if (deletePassword) deletePassword.disabled = busy;
}

function resetDeleteForm() {
  if (deleteForm) deleteForm.reset();
  setDeleteError("");
  setDeleteBusy(false);
}

function showDeleteView(show) {
  if (!accountSignedInMain || !accountDeleteView) return;
  accountSignedInMain.hidden = show;
  accountDeleteView.hidden = !show;
  if (accountPasswordView) accountPasswordView.hidden = true;
  if (accountSessionsView) accountSessionsView.hidden = true;
  accountDialog.setAttribute("aria-labelledby", show ? "accountDeleteTitle" : "accountTitleSignedIn");
  accountDialog.scrollTop = 0;
  resetDeleteForm();
  if (show) {
    if (deletePassword) deletePassword.focus({ preventScroll: true });
    else if (accountDeleteConfirm) accountDeleteConfirm.focus({ preventScroll: true });
  } else if (accountDeleteBtn) {
    accountDeleteBtn.focus({ preventScroll: true });
  }
}

async function handleDeleteSubmit(event) {
  event.preventDefault();
  if (!accountDeleteConfirm || accountDeleteConfirm.disabled) return;
  const password = deletePassword ? deletePassword.value : "";
  if (!password) {
    setDeleteError("Enter your password to delete your account.", deletePassword);
    if (deletePassword) deletePassword.focus();
    return;
  }
  setDeleteError("");
  setDeleteBusy(true);
  try {
    const data = await apiFetch("auth/delete", { method: "POST", body: { confirm: true, currentPassword: password } });
    clearSignedInState();
    showToast(data.message || "Your account was deleted");
  } catch (error) {
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    const badPassword = Boolean(error.fields && error.fields.currentPassword);
    /* Enable the field first so it can take focus and select the text for a retry. */
    setDeleteBusy(false);
    setDeleteError(error.message || "Could not delete your account. Try again.", badPassword ? deletePassword : null);
    if (badPassword && deletePassword) {
      deletePassword.focus();
      deletePassword.select();
    }
  } finally {
    setDeleteBusy(false);
  }
}

/* ---------- Signed-in devices ---------- */
function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch (error) {
    return "";
  }
}

function sessionTimeLabel(iso) {
  if (!iso) return "Not known";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "Not known";
  const abs = date.toLocaleString("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return `${abs} · ${formatRelative(iso)}`;
}

function sessionPlaceLabel(session) {
  return session.place || "Not known";
}

function setSessionsError(message) {
  if (!sessionsErrorEl) return;
  sessionsErrorEl.textContent = message || "";
  sessionsErrorEl.hidden = !message;
  if (message && sessionsSuccessEl) {
    sessionsSuccessEl.textContent = "";
    sessionsSuccessEl.hidden = true;
  }
  if (message) sessionsErrorEl.focus({ preventScroll: true });
}

function setSessionsSuccess(message) {
  if (!sessionsSuccessEl) return;
  sessionsSuccessEl.textContent = message || "";
  sessionsSuccessEl.hidden = !message;
  if (message && sessionsErrorEl) {
    sessionsErrorEl.textContent = "";
    sessionsErrorEl.hidden = true;
  }
}

function sessionItemHTML(session) {
  const id = escapeHTML(session.id || "");
  const device = escapeHTML(session.device || "Unknown device");
  const place = escapeHTML(sessionPlaceLabel(session));
  const lastSeen = escapeHTML(sessionTimeLabel(session.lastSeenAt));
  const signedIn = session.createdAt ? escapeHTML(sessionTimeLabel(session.createdAt)) : "";
  return `
      <li class="session-item${session.current ? " is-current" : ""}">
        <span class="session-icon" aria-hidden="true"><svg class="icon"><use href="#i-monitor"></use></svg></span>
        <div class="session-copy">
          <strong class="session-device">${device}${session.current ? ` <span class="session-current">This device</span>` : ""}</strong>
          <span class="session-meta"><strong>Place:</strong> ${place}</span>
          <span class="session-meta"><strong>Last seen:</strong> ${lastSeen}</span>
          ${signedIn ? `<span class="session-meta session-meta--dim"><strong>Signed in:</strong> ${signedIn}</span>` : ""}
        </div>
        ${session.current ? "" : `<button class="btn btn--light session-end" type="button" data-end-session="${id}" data-session-device="${device}">Sign out</button>`}
      </li>`;
}

function renderSessionsInto(list) {
  if (!list) return;
  if (!accountSessions.length) {
    list.innerHTML = `<li class="session-empty">No signed-in devices found. Refresh to check again.</li>`;
    return;
  }
  list.innerHTML = accountSessions.map(sessionItemHTML).join("");
}

function setAccountDevicesError(message) {
  if (!accountDevicesErrorEl) return;
  accountDevicesErrorEl.textContent = message || "";
  accountDevicesErrorEl.hidden = !message;
  if (message && accountDevicesSuccessEl) {
    accountDevicesSuccessEl.textContent = "";
    accountDevicesSuccessEl.hidden = true;
  }
}

function setAccountDevicesSuccess(message) {
  if (!accountDevicesSuccessEl) return;
  accountDevicesSuccessEl.textContent = message || "";
  accountDevicesSuccessEl.hidden = !message;
  if (message && accountDevicesErrorEl) {
    accountDevicesErrorEl.textContent = "";
    accountDevicesErrorEl.hidden = true;
  }
}

/* The short device list that sits right in the signed-in account view. */
function renderAccountDevices() {
  if (!accountDevicesList) return;
  const count = accountSessions.length;
  if (accountDevicesCount) accountDevicesCount.textContent = count ? `(${count} device${count === 1 ? "" : "s"})` : "";
  renderSessionsInto(accountDevicesList);
}

function renderAccountSessions() {
  renderSessionsInto(sessionsList);
  renderAccountDevices();
}

async function loadAccountDevices(options = {}) {
  if (!accountDevicesList || accountDevicesBusy) return;
  const quiet = options.quiet === true;
  accountDevicesBusy = true;
  setAccountDevicesError("");
  if (!quiet) setAccountDevicesSuccess("");
  if (!quiet || !accountSessions.length) accountDevicesList.innerHTML = `<li class="session-empty">Loading devices…</li>`;
  if (accountDevicesRefreshBtn) {
    accountDevicesRefreshBtn.disabled = true;
    accountDevicesRefreshBtn.classList.add("is-loading");
    accountDevicesRefreshBtn.setAttribute("aria-busy", "true");
  }
  try {
    const data = await apiFetch("me/sessions");
    accountSessions = Array.isArray(data.sessions) ? data.sessions : [];
    renderAccountSessions();
  } catch (error) {
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    accountDevicesList.innerHTML = `<li class="session-empty">Could not load your devices.</li>`;
    if (accountDevicesCount) accountDevicesCount.textContent = "";
    setAccountDevicesError(error.message || "Could not load your signed-in devices. Try again.");
  } finally {
    accountDevicesBusy = false;
    if (accountDevicesRefreshBtn) {
      accountDevicesRefreshBtn.disabled = false;
      accountDevicesRefreshBtn.classList.remove("is-loading");
      accountDevicesRefreshBtn.removeAttribute("aria-busy");
    }
  }
}

async function loadAccountSessions() {
  if (sessionsBusy) return;
  sessionsBusy = true;
  setSessionsError("");
  if (sessionsList) sessionsList.innerHTML = `<li class="session-empty">Loading devices…</li>`;
  if (sessionsRefreshBtn) {
    sessionsRefreshBtn.disabled = true;
    sessionsRefreshBtn.classList.add("is-loading");
    sessionsRefreshBtn.setAttribute("aria-busy", "true");
  }
  try {
    const data = await apiFetch("me/sessions");
    accountSessions = Array.isArray(data.sessions) ? data.sessions : [];
    renderAccountSessions();
  } catch (error) {
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    accountSessions = [];
    if (sessionsList) sessionsList.innerHTML = `<li class="session-empty">Could not load your devices.</li>`;
    setSessionsError(error.message || "Could not load your signed-in devices. Try again.");
  } finally {
    sessionsBusy = false;
    if (sessionsRefreshBtn) {
      sessionsRefreshBtn.disabled = false;
      sessionsRefreshBtn.classList.remove("is-loading");
      sessionsRefreshBtn.removeAttribute("aria-busy");
    }
  }
}

function showSessionsView(show) {
  if (!accountSignedInMain || !accountSessionsView) return;
  accountSignedInMain.hidden = show;
  accountSessionsView.hidden = !show;
  if (accountPasswordView) accountPasswordView.hidden = true;
  if (accountDeleteView) accountDeleteView.hidden = true;
  accountDialog.setAttribute("aria-labelledby", show ? "accountSessionsTitle" : "accountTitleSignedIn");
  accountDialog.scrollTop = 0;
  setSessionsError("");
  setSessionsSuccess("");
  if (show) {
    loadAccountSessions();
    if (sessionsBackBtn) sessionsBackBtn.focus({ preventScroll: true });
  } else if (accountSessionsBtn) {
    accountSessionsBtn.focus({ preventScroll: true });
  }
}

async function endOneSession(button) {
  if (!button || button.disabled) return;
  const id = button.getAttribute("data-end-session") || "";
  if (!id) return;
  const device = button.getAttribute("data-session-device") || "this device";
  const label = button.textContent;
  button.disabled = true;
  button.classList.add("is-loading");
  button.setAttribute("aria-busy", "true");
  button.textContent = "Signing out…";
  setSessionsError("");
  setSessionsSuccess("");
  try {
    const data = await apiFetch(`me/sessions/${encodeURIComponent(id)}/end`, { method: "POST" });
    if (data.signedOutCurrent) {
      clearSignedInState();
      showToast(data.message || "Signed out of this device.");
      return;
    }
    accountSessions = accountSessions.filter((session) => session.id !== id);
    renderAccountSessions();
    setSessionsSuccess(data.message || `Signed out of ${device}.`);
    setAccountDevicesSuccess(data.message || `Signed out of ${device}.`);
    showToast(data.message || `Signed out of ${device}.`);
  } catch (error) {
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    if (error.status === 404) {
      accountSessions = accountSessions.filter((session) => session.id !== id);
      renderAccountSessions();
      setSessionsSuccess(error.message || "That device is already signed out.");
      setAccountDevicesSuccess(error.message || "That device is already signed out.");
      return;
    }
    button.disabled = false;
    button.classList.remove("is-loading");
    button.removeAttribute("aria-busy");
    button.textContent = label;
    setSessionsError(error.message || "Could not sign out that device. Try again.");
    setAccountDevicesError(error.message || "Could not sign out that device. Try again.");
  }
}

function fillAccountCard() {
  if (!currentUser) return;
  const big = $("#accountBigAvatar");
  if (big) big.textContent = initialsOf(currentUser.name);
  const name = $("#accountCardName");
  if (name) name.textContent = currentUser.name;
  const email = $("#accountCardEmail");
  if (email) email.textContent = currentUser.email;
  const role = $("#accountRole");
  if (role) {
    role.textContent = currentUser.role === "admin" ? "Reviewer · can approve listings" : "Builder account";
    role.classList.toggle("is-admin", currentUser.role === "admin");
  }
  const lead = $("#accountSignedLead");
  if (lead) {
    lead.textContent = currentUser.role === "admin"
      ? "Your saved list and submissions are tied to this account. You can also open the review queue."
      : "Your saved list and submissions are tied to this account.";
  }
}

function updateAccountUI() {
  const available = backend.available;
  const signedIn = Boolean(currentUser);
  if (accountBtn) {
    accountBtn.hidden = !available;
    accountBtn.classList.toggle("is-signed-in", signedIn);
    if (signedIn) {
      const first = String(currentUser.name || "Account").split(/\s+/)[0];
      accountAvatar.textContent = initialsOf(currentUser.name);
      accountLabel.textContent = first;
      accountBtn.setAttribute("aria-label", `Account: ${currentUser.name}, ${currentUser.email}`);
    } else {
      accountAvatar.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#i-user"></use></svg>`;
      accountLabel.textContent = "Sign in";
      accountBtn.setAttribute("aria-label", "Sign in to TeleForge");
    }
  }
  const mobileLabel = $("#mobileAccountLabel");
  if (mobileLabel) {
    mobileLabel.textContent = signedIn ? `${String(currentUser.name || "Account").split(/\s+/)[0]} · Account` : "Sign in or create account";
  }
  const mobileAccountBtn = $("#mobileAccountBtn");
  if (mobileAccountBtn) mobileAccountBtn.hidden = !available;
  const isAdmin = signedIn && currentUser.role === "admin";
  ["#mobileAdminPanelBtn", "#accountAdminPanelBtn", "#mobileAdminBtn", "#accountAdminBtn", "#mobileAiReviewsBtn", "#accountAiReviewsBtn"].forEach((selector) => {
    const el = $(selector);
    if (el) el.hidden = !isAdmin;
  });
  if (signedIn) fillAccountCard();
  updateAccountNote();
  updateNotificationsUI();
  document.body.classList.toggle("has-account", available);
}

function clearSignedInState() {
  currentUser = null;
  submissions = loadSubmissions();
  telegramTicket = "";
  telegramTicketAt = 0;
  telegramConnected.clear();
  state.added = new Set();
  addedAt = {};
  writeJSON(ADDED_KEY, []);
  writeJSON(ADDED_AT_KEY, {});
  clearGuestSaved();
  adminSubmissions = [];
  adminNotices = [];
  adminReports = [];
  renderAdminNotices();
  renderAdminReports();
  notifications = [];
  notificationsUnread = 0;
  notificationsTotal = 0;
  notificationsLoading = false;
  notificationsError = "";
  notificationsBusy = false;
  statsListings = [];
  statsSelectedId = "";
  statsLoaded = false;
  statsLoading = false;
  statsError = "";
  statsLoadToken += 1;
  if (notificationsDialog && notificationsDialog.open) notificationsDialog.close();
  if (accountDialog && accountDialog.open) accountDialog.close();
  updateAccountUI();
  syncAddedUI();
}

function handleSessionLost() {
  clearSignedInState();
  showToast("Your session ended. Sign in again.");
}

function showVerifyView(email) {
  pendingVerifyEmail = email || "";
  if (accountVerifyEmail) accountVerifyEmail.textContent = pendingVerifyEmail;
  if (verifyErrorEl) {
    verifyErrorEl.textContent = "";
    verifyErrorEl.hidden = true;
  }
  if (verifySuccessEl) {
    verifySuccessEl.textContent = "";
    verifySuccessEl.hidden = true;
  }
  accountAuthView.hidden = false;
  accountSignedInView.hidden = true;
  setAccountMode("verify");
  accountDialog.scrollTop = 0;
  if (verifyResendBtn) verifyResendBtn.focus({ preventScroll: true });
}

async function resendVerificationFromView() {
  if (!verifyResendBtn || verifyResendBtn.disabled) return;
  const email = pendingVerifyEmail || accEmail.value.trim();
  if (verifyErrorEl) {
    verifyErrorEl.textContent = "";
    verifyErrorEl.hidden = true;
  }
  if (verifySuccessEl) {
    verifySuccessEl.textContent = "";
    verifySuccessEl.hidden = true;
  }
  verifyResendBtn.disabled = true;
  verifyResendBtn.classList.add("is-loading");
  verifyResendBtn.setAttribute("aria-busy", "true");
  if (verifyResendLabel) verifyResendLabel.textContent = "Sending…";
  try {
    const data = await apiFetch("auth/verify/resend", { method: "POST", body: { email } });
    if (verifySuccessEl) {
      verifySuccessEl.textContent = data.message || "If an account needs verification, we sent a new link. Check your inbox and spam folder.";
      verifySuccessEl.hidden = false;
    }
  } catch (error) {
    if (verifyErrorEl) {
      verifyErrorEl.textContent = error.message || "Could not send the email. Try again.";
      verifyErrorEl.hidden = false;
      verifyErrorEl.focus({ preventScroll: true });
    }
  } finally {
    verifyResendBtn.disabled = false;
    verifyResendBtn.classList.remove("is-loading");
    verifyResendBtn.removeAttribute("aria-busy");
    if (verifyResendLabel) verifyResendLabel.textContent = "Send a new link";
  }
}

async function resendVerificationFromForm() {
  if (!accountResendBtn || accountResendBtn.disabled) return;
  const email = accEmail.value.trim();
  if (!EMAIL_RE.test(email)) {
    setAccountError("Enter the email for your account, then try again.", { email: "Enter a valid email address." });
    accEmail.focus();
    return;
  }
  accountResendBtn.disabled = true;
  accountResendBtn.classList.add("is-loading");
  accountResendBtn.textContent = "Sending…";
  try {
    const data = await apiFetch("auth/verify/resend", { method: "POST", body: { email } });
    if (accountVerifyRow) accountVerifyRow.hidden = true;
    setAccountSuccess(data.message || "If an account needs verification, we sent a new link. Check your inbox and spam folder.");
  } catch (error) {
    setAccountError(error.message || "Could not send the email. Try again.", error.fields);
  } finally {
    accountResendBtn.disabled = false;
    accountResendBtn.classList.remove("is-loading");
    accountResendBtn.textContent = "Resend verification email";
  }
}

function showReviewerCodeStep(data, prefix = "") {
  pendingReviewerLogin = {
    challenge: data && data.challenge ? String(data.challenge) : "",
    message: `${prefix}${(data && data.message) || "Enter the 6-digit one-time code to finish signing in."}`
  };
  if (accountDialog && accountDialog.open) {
    setAccountMode("code");
    if (accCode) accCode.focus({ preventScroll: true });
  } else {
    openAccountDialog({ mode: "code" });
  }
}

function openAccountDialog({ mode = "signin", after = null, lead = "", token = "" } = {}) {
  closeMobileNav();
  if (!backend.available) {
    showToast("Accounts are not available right now. Try again in a moment.");
    return;
  }
  pendingAfterAuth = after || null;
  pendingAccountMode = mode;
  pendingAccountLead = lead || "";
  pendingAccountToken = token || "";
  [libraryDialog, formDialog, adminDialog, aiReviewsDialog, $("#troubleshootDialog"), adminPanelDialog].forEach((dialog) => {
    if (dialog && dialog.open) dialog.close();
  });
  const resetView = mode === "reset" || mode === "invite";
  const showSignedIn = Boolean(currentUser) && !resetView;
  /* The first sign-in check can still be running. Show a skeleton until it answers, so nobody sees the wrong view. */
  const checking = Boolean(backend.available) && !authChecked && !currentUser && !resetView;
  if (accountLoadingView) accountLoadingView.hidden = !checking;
  accountDialog.classList.toggle("is-checking", checking);
  if (checking) accountDialog.setAttribute("aria-busy", "true");
  else accountDialog.removeAttribute("aria-busy");
  if (checking) {
    accountAuthView.hidden = true;
    accountSignedInView.hidden = true;
  } else if (showSignedIn) {
    fillAccountCard();
    accountAuthView.hidden = true;
    accountSignedInView.hidden = false;
    if (accountSignedInMain) accountSignedInMain.hidden = false;
    if (accountPasswordView) accountPasswordView.hidden = true;
    if (accountDeleteView) accountDeleteView.hidden = true;
    if (accountSessionsView) accountSessionsView.hidden = true;
    resetPasswordForm();
    resetDeleteForm();
    setAccountDevicesError("");
    setAccountDevicesSuccess("");
    loadAccountDevices();
  } else {
    setAccountMode(mode, token);
    if (!resetView && mode !== "forgot" && mode !== "verify" && mode !== "code") accountLead.textContent = lead || accountLeadFor(mode);
    accountAuthView.hidden = false;
    accountSignedInView.hidden = true;
  }
  accountDialog.setAttribute("aria-labelledby", checking ? "accountLoadingTitle" : showSignedIn ? "accountTitleSignedIn" : "accountTitle");
  openDialog(accountDialog);
  accountDialog.scrollTop = 0;
  if (checking) {
    const closeBtn = $("#accountClose");
    if (closeBtn) closeBtn.focus({ preventScroll: true });
    return;
  }
  if (showSignedIn) $("#accountSignOut").focus({ preventScroll: true });
  else if (mode === "code" && accCode) accCode.focus({ preventScroll: true });
  else if (mode === "invite") accName.focus({ preventScroll: true });
  else if (mode === "reset") accPassword.focus({ preventScroll: true });
  else if (mode === "forgot") accEmail.focus({ preventScroll: true });
  else (accountMode === "signup" ? accName : accEmail).focus({ preventScroll: true });
}

/* The first sign-in check has answered. If the account dialog is waiting on it, show the real view now. */
function refreshAccountDialogCheck() {
  if (!accountDialog || !accountDialog.open) return;
  if (!accountLoadingView || accountLoadingView.hidden) return;
  accountLoadingView.hidden = true;
  accountDialog.classList.remove("is-checking");
  accountDialog.removeAttribute("aria-busy");
  const mode = pendingAccountMode || "signin";
  const resetView = mode === "reset" || mode === "invite";
  if (currentUser && !resetView && backend.available) {
    fillAccountCard();
    accountAuthView.hidden = true;
    accountSignedInView.hidden = false;
    if (accountSignedInMain) accountSignedInMain.hidden = false;
    if (accountPasswordView) accountPasswordView.hidden = true;
    if (accountDeleteView) accountDeleteView.hidden = true;
    if (accountSessionsView) accountSessionsView.hidden = true;
    resetPasswordForm();
    resetDeleteForm();
    setAccountDevicesError("");
    setAccountDevicesSuccess("");
    loadAccountDevices();
    accountDialog.setAttribute("aria-labelledby", "accountTitleSignedIn");
    accountDialog.scrollTop = 0;
    const signOutBtn = $("#accountSignOut");
    if (signOutBtn) signOutBtn.focus({ preventScroll: true });
    return;
  }
  setAccountMode(mode, pendingAccountToken || "");
  if (!resetView && mode !== "forgot" && mode !== "verify" && mode !== "code") accountLead.textContent = pendingAccountLead || accountLeadFor(mode);
  accountAuthView.hidden = false;
  accountSignedInView.hidden = true;
  accountDialog.scrollTop = 0;
  let focusEl = accountMode === "signup" ? accName : accEmail;
  if (mode === "invite") focusEl = accName;
  else if (mode === "reset") focusEl = accPassword;
  else if (mode === "forgot") focusEl = accEmail;
  else if (mode === "code") focusEl = accCode;
  if (focusEl) focusEl.focus({ preventScroll: true });
}

function clearResetQuery() {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("reset")) return;
    url.searchParams.delete("reset");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  } catch (error) {
    /* Keep the address as it is. */
  }
}

function clearInviteQuery() {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("invite")) return;
    url.searchParams.delete("invite");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  } catch (error) {
    /* Keep the address as it is. */
  }
}

function clearVerifyQuery() {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("verify")) return;
    url.searchParams.delete("verify");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  } catch (error) {
    /* Keep the address as it is. */
  }
}

/* The verification link signs the user in and clears the token from the address bar. */
async function handleVerifyLink(token) {
  clearVerifyQuery();
  try {
    const data =     await apiFetch("auth/verify", { method: "POST", body: { token, timezone: browserTimeZone() } });
    if (data && data.secondStep === "email") {
      showReviewerCodeStep(data, "Email verified. ");
      return;
    }
    await finishSignIn(data, "verify");
  } catch (error) {
    const message = error.message || "This verification link is invalid or has expired. Sign in and ask for a new link.";
    if (currentUser) {
      showToast(message);
      return;
    }
    openAccountDialog({ mode: "signin" });
    setAccountError(message);
  }
}

async function finishSignIn(data, mode) {
  const guestItems = guestItemsFromStorage();
  let me = data;
  if (guestItems.length && data && data.user) {
    try {
      me = await apiFetch("me/saved/merge", { method: "POST", body: { items: guestItems } });
    } catch (error) {
      me = data;
    }
  }
  clearGuestSaved();
  const next = pendingAfterAuth;
  pendingAfterAuth = null;
  accPassword.value = "";
  if (accPasswordConfirm) accPasswordConfirm.value = "";
  if (accountDialog.open) accountDialog.close();
  currentUser = (me && me.user) || (data && data.user) || null;
  applyMe(me);
  if (!currentUser) return;
  await refreshTelegramTicket(true);
  if (mode === "reset") {
    resetToken = "";
    clearResetQuery();
    showToast("Password updated. You are signed in.");
  } else if (mode === "verify") {
    showToast(`Email verified. Welcome, ${currentUser.name}.`);
  } else if (mode === "invite") {
    inviteToken = "";
    clearInviteQuery();
    showToast(`You are now a reviewer. Welcome, ${currentUser.name}.`);
  } else {
    showToast(mode === "signup" ? `Welcome, ${currentUser.name}. Your account is ready.` : `Welcome back, ${currentUser.name}.`);
  }
  if (typeof next === "function") next();
}

async function handleAccountSubmit(event) {
  event.preventDefault();
  if (accountSubmit.disabled) return;
  const mode = accountMode;
  const email = accEmail.value.trim();
  const password = accPassword.value;
  const fields = {};

  if (mode === "forgot") {
    if (!EMAIL_RE.test(email)) fields.email = "Enter a valid email address.";
    if (Object.keys(fields).length) {
      setAccountError(Object.values(fields)[0], fields);
      accEmail.focus();
      return;
    }
    setAccountError("");
    setAccountSuccess("");
    setAccountBusy(true);
    try {
      const data = await apiFetch("auth/forgot", { method: "POST", body: { email } });
      setAccountSuccess(data.message || "If an account exists for this email, we sent a reset link. Check your inbox and spam folder.");
    } catch (error) {
      setAccountError(error.message || "Could not send the reset email. Try again.", error.fields);
    } finally {
      setAccountBusy(false);
    }
    return;
  }

  if (mode === "code") {
    const challenge = pendingReviewerLogin && pendingReviewerLogin.challenge;
    const code = (accCode ? accCode.value : "").replace(/\D+/g, "");
    if (!challenge) {
      setAccountMode("signin");
      setAccountError("Your sign-in expired. Sign in again to get a new code.");
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      setAccountError("Enter the 6-digit code from your email.", { code: "Enter the 6-digit code." });
      if (accCode) accCode.focus();
      return;
    }
    setAccountError("");
    setAccountBusy(true);
    try {
      const data = await apiFetch("auth/login/code", { method: "POST", body: { challenge, code, timezone: browserTimeZone() } });
      pendingReviewerLogin = null;
      await finishSignIn(data, "signin");
    } catch (error) {
      if (error.code === "login_expired") {
        setAccountMode("signin");
        setAccountError(error.message || "Your sign-in code expired. Sign in again to get a new code.");
        accEmail.focus();
      } else {
        setAccountError(error.message || "That code is not correct. Try again.", error.fields);
      }
    } finally {
      setAccountBusy(false);
    }
    return;
  }

  if (mode === "invite") {
    const inviteName = accName.value.trim();
    if (inviteName.length < 2) fields.name = "Enter your name.";
    if (password.length < 8) fields.password = "Use a password of at least 8 characters.";
    else if (password.length > 200) fields.password = "Keep your password to 200 characters or fewer.";
    if (!fields.password && accPasswordConfirm.value !== password) fields.confirm = "The two passwords do not match.";
    if (Object.keys(fields).length) {
      setAccountError(Object.values(fields)[0], fields);
      ({ name: accName, confirm: accPasswordConfirm, password: accPassword }[Object.keys(fields)[0]]).focus();
      return;
    }
    setAccountError("");
    setAccountBusy(true);
    try {
      const data = await apiFetch("auth/invite/accept", { method: "POST", body: { token: inviteToken, name: inviteName, password, timezone: browserTimeZone() } });
      if (data && data.secondStep === "email") {
        inviteToken = "";
        clearInviteQuery();
        accPassword.value = "";
        if (accPasswordConfirm) accPasswordConfirm.value = "";
        showReviewerCodeStep(data, "Your reviewer account is ready. ");
        return;
      }
      await finishSignIn(data, "invite");
    } catch (error) {
      setAccountError(error.message || "Could not use this invite. Ask a reviewer for a new link.", error.fields);
    } finally {
      setAccountBusy(false);
    }
    return;
  }

  if (mode === "reset") {
    if (password.length < 8) fields.password = "Use a password of at least 8 characters.";
    else if (password.length > 200) fields.password = "Keep your password to 200 characters or fewer.";
    if (!fields.password && accPasswordConfirm.value !== password) fields.confirm = "The two passwords do not match.";
    if (Object.keys(fields).length) {
      setAccountError(Object.values(fields)[0], fields);
      (fields.confirm ? accPasswordConfirm : accPassword).focus();
      return;
    }
    setAccountError("");
    setAccountBusy(true);
    try {
      const data = await apiFetch("auth/reset", { method: "POST", body: { token: resetToken, password, timezone: browserTimeZone() } });
      if (data && data.secondStep === "email") {
        resetToken = "";
        clearResetQuery();
        accPassword.value = "";
        if (accPasswordConfirm) accPasswordConfirm.value = "";
        showReviewerCodeStep(data);
        return;
      }
      await finishSignIn(data, "reset");
    } catch (error) {
      setAccountError(error.message || "Could not set your new password. Try again.", error.fields);
    } finally {
      setAccountBusy(false);
    }
    return;
  }

  const signup = mode === "signup";
  const name = accName.value.trim();
  if (signup && name.length < 2) fields.name = "Enter your name.";
  if (!EMAIL_RE.test(email)) fields.email = "Enter a valid email address.";
  if (password.length < 8) fields.password = "Use a password of at least 8 characters.";
  if (Object.keys(fields).length) {
    setAccountError(Object.values(fields)[0], fields);
    const firstKey = Object.keys(fields)[0];
    ({ name: accName, email: accEmail, password: accPassword }[firstKey]).focus();
    return;
  }
  setAccountError("");
  setAccountBusy(true);
  try {
    const data = await apiFetch(signup ? "auth/register" : "auth/login", { method: "POST", body: { name, email, password, timezone: browserTimeZone() } });
    if (signup && data && data.verificationRequired) {
      accPassword.value = "";
      if (accPasswordConfirm) accPasswordConfirm.value = "";
      showVerifyView(data.email || email);
      return;
    }
    if (!signup && data && data.secondStep === "email") {
      accPassword.value = "";
      if (accPasswordConfirm) accPasswordConfirm.value = "";
      showReviewerCodeStep(data);
      return;
    }
    await finishSignIn(data, accountMode);
  } catch (error) {
    setAccountError(error.message || "Could not sign you in. Try again.", error.fields);
    if (!signup && error.code === "email_unverified" && accountVerifyRow) accountVerifyRow.hidden = false;
  } finally {
    setAccountBusy(false);
  }
}

async function signOutOtherDevices() {
  const btn = accountSignOutOthersBtn;
  if (btn && btn.disabled) return;
  if (btn) {
    btn.disabled = true;
    btn.classList.add("is-loading");
    btn.setAttribute("aria-busy", "true");
    btn.textContent = "Signing out other devices…";
  }
  try {
    const data = await apiFetch("auth/sessions/end-others", { method: "POST" });
    applyMe(data);
    showToast(data.message || "Other devices were signed out");
    if (accountSessionsView && !accountSessionsView.hidden) loadAccountSessions();
    if (accountDialog && accountDialog.open && accountSignedInMain && !accountSignedInMain.hidden) loadAccountDevices({ quiet: true });
  } catch (error) {
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not sign out other devices. Try again.");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove("is-loading");
      btn.removeAttribute("aria-busy");
      btn.textContent = "Sign out of other devices";
    }
  }
}

async function signOutAccount() {
  const btn = $("#accountSignOut");
  if (btn && btn.disabled) return;
  if (btn) {
    btn.disabled = true;
    btn.classList.add("is-loading");
    btn.setAttribute("aria-busy", "true");
    btn.textContent = "Signing out…";
  }
  try {
    await apiFetch("auth/logout", { method: "POST" });
  } catch (error) {
    /* Local state still clears, so the device stops showing account data. */
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove("is-loading");
      btn.removeAttribute("aria-busy");
      btn.textContent = "Sign out";
    }
  }
  clearSignedInState();
  showToast("Signed out");
}

/* ---------- Notifications ---------- */
const NOTIFY_ICONS = { review: "shield", submission: "list", listing: "grid", security: "lock", telegram: "send", account: "user", showcase: "sparkles", update: "bell", report: "bell" };

function updateNotificationsUI() {
  const signedIn = Boolean(currentUser) && backend.available;
  if (notifyBtn) {
    notifyBtn.hidden = !signedIn;
    if (signedIn) {
      const unread = Math.max(0, Number(notificationsUnread) || 0);
      const label = unread ? `${unread} unread notification${unread === 1 ? "" : "s"}` : "No unread notifications";
      notifyBtn.setAttribute("aria-label", `Notifications, ${label}`);
      notifyBtn.classList.toggle("has-unread", unread > 0);
      if (notifyBadge) {
        notifyBadge.hidden = unread === 0;
        notifyBadge.textContent = unread > 99 ? "99+" : String(unread);
      }
    }
  }
  if (mobileNotifyBtn) {
    mobileNotifyBtn.hidden = !signedIn;
    if (mobileNotifyLabel) mobileNotifyLabel.textContent = signedIn && notificationsUnread > 0 ? `Notifications (${notificationsUnread} unread)` : "Notifications";
  }
}

function setNotificationsUnread(count) {
  notificationsUnread = Math.max(0, Number(count) || 0);
  updateNotificationsUI();
}

function renderNotifications() {
  if (!notifyList) return;
  if (notifyCount) {
    notifyCount.textContent = notificationsLoading
      ? "Loading…"
      : notificationsError
        ? "Could not load notifications"
        : notifications.length === 0
          ? "No notifications yet"
          : `${notificationsUnread > 0 ? `${notificationsUnread} unread · ` : ""}Showing ${notifications.length} of ${notificationsTotal}`;
  }
  if (notifyReadAll) {
    notifyReadAll.hidden = notificationsLoading || Boolean(notificationsError) || notificationsUnread === 0;
    notifyReadAll.disabled = notificationsBusy;
    notifyReadAll.classList.toggle("is-loading", notificationsBusy);
  }
  if (notificationsLoading) {
    notifyList.innerHTML = Array.from({ length: 3 }, () => `
      <li class="notify-item notify-item--skeleton" aria-hidden="true">
        <span class="skeleton skeleton-avatar"></span>
        <div class="notify-copy"><span class="skeleton skeleton-line skeleton-line--65"></span><span class="skeleton skeleton-line skeleton-line--85 skeleton-row"></span></div>
      </li>`).join("") + `<li class="sr-only" role="status">Loading notifications…</li>`;
    return;
  }
  if (notificationsError) {
    notifyList.innerHTML = `
      <li class="notify-empty notify-empty--error" role="alert">
        <span class="notify-empty-icon" aria-hidden="true">${icon("bell")}</span>
        <strong>Could not load your notifications</strong>
        <p>${escapeHTML(notificationsError)}</p>
        <button class="btn btn--light" type="button" data-notify-retry>${icon("loop")}<span>Try again</span></button>
      </li>`;
    return;
  }
  if (!notifications.length) {
    notifyList.innerHTML = `
      <li class="notify-empty">
        <span class="notify-empty-icon" aria-hidden="true">${icon("bell")}</span>
        <strong>Nothing new yet</strong>
        <p>When a reviewer answers your submission, your password changes, a listing you saved is updated or removed, or a Telegram account links, a note appears here.</p>
      </li>`;
    return;
  }
  notifyList.innerHTML = notifications.map((item) => {
    const unread = !item.read;
    const title = escapeHTML(item.title || "Update");
    return `
      <li class="notify-item${unread ? " is-unread" : ""}">
        <button class="notify-open" type="button" data-notification-open="${escapeHTML(item.id)}"${unread ? ` aria-label="${title} (unread)"` : ""}>
          <span class="notify-icon" aria-hidden="true">${icon(NOTIFY_ICONS[item.kind] || "bell")}</span>
          <span class="notify-copy">
            <strong>${title}</strong>
            ${item.body ? `<span class="notify-body">${escapeHTML(item.body)}</span>` : ""}
            <span class="notify-time">${unread ? `<i class="notify-dot" aria-hidden="true"></i>` : ""}${escapeHTML(formatRelative(item.createdAt))}${item.href ? " · Open" : ""}</span>
          </span>
        </button>
      </li>`;
  }).join("");
}

async function loadNotifications() {
  if (!backend.available || !currentUser) return;
  notificationsLoading = true;
  notificationsError = "";
  renderNotifications();
  try {
    const data = await apiFetch("me/notifications");
    notifications = Array.isArray(data.notifications) ? data.notifications : [];
    notificationsTotal = Number(data.total) || notifications.length;
    setNotificationsUnread(Number(data.unread) || 0);
  } catch (error) {
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    notificationsError = error.message || "The TeleForge server did not answer. Check your connection, then try again.";
  } finally {
    notificationsLoading = false;
    renderNotifications();
  }
}

function openNotificationsDialog() {
  closeMobileNav();
  if (!backend.available || !currentUser) {
    openAccountDialog({ mode: "signin", lead: "Sign in to see your notifications." });
    return;
  }
  [libraryDialog, formDialog, adminDialog, aiReviewsDialog, accountDialog, $("#troubleshootDialog"), adminPanelDialog].forEach((dialog) => {
    if (dialog && dialog.open) dialog.close();
  });
  notifications = [];
  notificationsTotal = 0;
  notificationsError = "";
  openDialog(notificationsDialog);
  notificationsDialog.scrollTop = 0;
  loadNotifications();
}

async function markNotificationRead(id) {
  const item = notifications.find((row) => row.id === id);
  if (!item || item.read) return;
  item.read = true;
  setNotificationsUnread(notificationsUnread - 1);
  renderNotifications();
  try {
    const data = await apiFetch(`me/notifications/${encodeURIComponent(id)}/read`, { method: "POST" });
    if (typeof data.unread === "number") setNotificationsUnread(data.unread);
  } catch (error) {
    if (error.status === 401) handleSessionLost();
    /* A failed mark-read does not block the link. The count catches up on the next refresh. */
  }
}

function followNotificationHref(href) {
  if (!href) return;
  if (href === "#library") {
    openLibraryDialog();
    return;
  }
  if (href === "#account") {
    openAccountDialog();
    return;
  }
  if (href === "#admin") {
    openAdminDialog();
    return;
  }
  if (href === "#troubleshoot") {
    openTroubleshootDialog();
    return;
  }
  if (href === "#admin-panel-reports") {
    openAdminPanelDialog().then(() => {
      if (!adminPanelDialog || !adminPanelDialog.open) return;
      adminPanelTab = "reports";
      renderAdminPanel();
      const tab = adminPanelDialog.querySelector('#adminPanelTabs [data-panel-tab="reports"]');
      if (tab) tab.focus({ preventScroll: true });
      adminPanelDialog.scrollTop = 0;
    });
    return;
  }
  if (window.location.hash === href) {
    if (href.startsWith("#/extension/")) route();
    else {
      const target = document.getElementById(href.slice(1));
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    return;
  }
  window.location.hash = href.slice(1);
}

async function openNotification(id) {
  const item = notifications.find((row) => row.id === id);
  if (!item) return;
  if (!item.read) await markNotificationRead(id);
  if (!currentUser) return;
  if (notificationsDialog.open) notificationsDialog.close();
  followNotificationHref(item.href);
}

async function markAllNotificationsRead() {
  if (notificationsBusy || notificationsUnread === 0) return;
  notificationsBusy = true;
  renderNotifications();
  try {
    await apiFetch("me/notifications/read-all", { method: "POST" });
    notifications = notifications.map((item) => ({ ...item, read: true }));
    setNotificationsUnread(0);
    showToast("All notifications marked as read");
  } catch (error) {
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not mark notifications as read. Try again.");
  } finally {
    notificationsBusy = false;
    renderNotifications();
  }
}

/* ---------- My extensions tabs and developer statistics ---------- */
const STATS_RANGE_OPTIONS = [7, 30];
const LIBRARY_TITLE_SAVED = "Saved for <em>your chats.</em>";
const LIBRARY_LEAD_STATS = "Views and Add presses for the listings you published. Pick a listing and a time range.";

function setLibraryTab(tab = "saved", { focus = false } = {}) {
  libraryTab = tab === "stats" ? "stats" : "saved";
  const onStats = libraryTab === "stats";
  if (libraryPanelSaved) libraryPanelSaved.hidden = onStats;
  if (libraryPanelStats) libraryPanelStats.hidden = !onStats;
  libraryTabButtons.forEach((button) => {
    const active = (button.dataset.libraryTab === "stats") === onStats;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
    if (active && focus) button.focus({ preventScroll: true });
  });
  if (libraryTitleEl) libraryTitleEl.innerHTML = onStats ? "Numbers for <em>your listings.</em>" : LIBRARY_TITLE_SAVED;
  if (onStats) {
    if (libraryLead) libraryLead.textContent = LIBRARY_LEAD_STATS;
    ensureStatsLoaded();
  } else {
    renderLibrary();
  }
  if (libraryDialog) libraryDialog.scrollTop = 0;
}

function dayLabel(isoDate, { long = false } = {}) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return String(isoDate || "");
  return date.toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC", ...(long ? { year: "numeric" } : {}) });
}

function formatStatNumber(value) {
  return Math.max(0, Number(value) || 0).toLocaleString("en-US");
}

function statsRangeData(listing) {
  const days = Array.isArray(listing.daily) ? listing.daily.slice(-statsRange) : [];
  return {
    days,
    views: days.reduce((sum, day) => sum + (Number(day.views) || 0), 0),
    adds: days.reduce((sum, day) => sum + (Number(day.adds) || 0), 0)
  };
}

function statsLoadingHTML() {
  return `
    <div class="stats-skeleton" aria-hidden="true">
      <span class="skeleton skeleton-line skeleton-line--35"></span>
      <div class="stats-cards">${Array.from({ length: 4 }, () => `<div class="stat-card"><span class="skeleton skeleton-line skeleton-line--45"></span><span class="skeleton skeleton-line skeleton-line--65 skeleton-row"></span><span class="skeleton skeleton-line skeleton-line--85"></span></div>`).join("")}</div>
      <span class="skeleton skeleton-line skeleton-line--25"></span>
      <span class="skeleton skeleton-chart"></span>
    </div>
    <p class="sr-only" role="status">Loading statistics…</p>`;
}

function renderStats() {
  if (!statsContent) return;
  if (!backend.available) {
    statsContent.innerHTML = `
      <div class="stats-empty">
        <span class="stats-empty-icon" aria-hidden="true">${icon("chart")}</span>
        <strong>Statistics need the TeleForge server</strong>
        <p>This copy has no server, so it cannot record views or Add presses.</p>
      </div>`;
    return;
  }
  if (!currentUser) {
    statsContent.innerHTML = `
      <div class="stats-empty">
        <span class="stats-empty-icon" aria-hidden="true">${icon("chart")}</span>
        <strong>Sign in to see your statistics</strong>
        <p>Statistics are for builders. Sign in to see numbers for listings you published.</p>
        <button class="btn btn--primary" type="button" data-open-stats-signin>Sign in</button>
      </div>`;
    return;
  }
  if (statsLoading) {
    statsContent.innerHTML = statsLoadingHTML();
    return;
  }
  if (statsError) {
    statsContent.innerHTML = `
      <div class="stats-empty stats-empty--error" role="alert">
        <span class="stats-empty-icon" aria-hidden="true">${icon("chart")}</span>
        <strong>Could not load your statistics</strong>
        <p>${escapeHTML(statsError)}</p>
        <button class="btn btn--light" type="button" data-stats-retry>${icon("loop")}<span>Try again</span></button>
      </div>`;
    return;
  }
  if (!statsListings.length) {
    statsContent.innerHTML = `
      <div class="stats-empty">
        <span class="stats-empty-icon" aria-hidden="true">${icon("chart")}</span>
        <strong>No live listings yet</strong>
        <p>Statistics appear here after a reviewer approves one of your submissions. You can follow the review under Saved &amp; submissions.</p>
        <button class="btn btn--primary" type="button" data-show-submissions>${icon("list")}<span>View your submissions</span></button>
      </div>`;
    return;
  }
  const listing = statsListings.find((item) => item.id === statsSelectedId) || statsListings[0];
  statsSelectedId = listing.id;
  const { days, views, adds } = statsRangeData(listing);
  const max = Math.max(1, ...days.map((day) => Math.max(Number(day.views) || 0, Number(day.adds) || 0)));
  const columns = days.map((day) => {
    const dayViews = Math.max(0, Number(day.views) || 0);
    const dayAdds = Math.max(0, Number(day.adds) || 0);
    const label = dayLabel(day.date);
    return `
      <li class="stats-col">
        <span class="stats-bars" aria-hidden="true">
          <span class="stats-bar stats-bar--views" data-bar-height="${Math.round((dayViews / max) * 100)}"></span>
          <span class="stats-bar stats-bar--adds" data-bar-height="${Math.round((dayAdds / max) * 100)}"></span>
        </span>
        <span class="stats-day" aria-hidden="true">${escapeHTML(label)}</span>
        <span class="sr-only">${escapeHTML(label)}: ${dayViews} view${dayViews === 1 ? "" : "s"}, ${dayAdds} add${dayAdds === 1 ? "" : "s"}</span>
      </li>`;
  }).join("");
  const rows = days.slice().reverse().map((day) => `
    <tr><th scope="row">${escapeHTML(dayLabel(day.date))}</th><td>${formatStatNumber(day.views)}</td><td>${formatStatNumber(day.adds)}</td></tr>`).join("");
  const liveSince = listing.publishedAt ? dayLabel(String(listing.publishedAt).slice(0, 10), { long: true }) : "";
  const picker = statsListings.length > 1
    ? `<label for="statsListing">Listing</label>
       <select id="statsListing" data-stats-listing>
         ${statsListings.map((item) => `<option value="${escapeHTML(item.id)}"${item.id === listing.id ? " selected" : ""}>${escapeHTML(item.name)}</option>`).join("")}
       </select>`
    : `<span class="stats-picker-label">Listing</span>
       <strong class="stats-single-name">${escapeHTML(listing.name)}</strong>`;
  statsContent.innerHTML = `
    <div class="stats-head">
      <div class="stats-picker">${picker}</div>
      <div class="stats-range" role="group" aria-label="Time range">
        ${STATS_RANGE_OPTIONS.map((value) => `<button class="stats-range-btn${value === statsRange ? " is-active" : ""}" type="button" data-stats-range="${value}" aria-pressed="${value === statsRange}">${value} days</button>`).join("")}
      </div>
    </div>
    <div class="stats-meta">
      <span>${icon("clock")}${liveSince ? `Live since ${escapeHTML(liveSince)}` : "Live now"}</span>
      <a class="mini-link" href="#/extension/${escapeHTML(listing.id)}" data-close-library>View in store ${icon("arrow-up-right")}</a>
    </div>
    <div class="stats-cards">
      <div class="stat-card">
        <span class="stat-card-label">Detail views</span>
        <strong class="stat-card-value" data-stat="views-range">${formatStatNumber(views)}</strong>
        <span class="stat-card-sub">Last ${statsRange} days · All time ${formatStatNumber(listing.totals.views)}</span>
      </div>
      <div class="stat-card">
        <span class="stat-card-label">Add presses</span>
        <strong class="stat-card-value" data-stat="adds-range">${formatStatNumber(adds)}</strong>
        <span class="stat-card-sub">Last ${statsRange} days · All time ${formatStatNumber(listing.totals.adds)}</span>
      </div>
      <div class="stat-card">
        <span class="stat-card-label">Telegram connects</span>
        <strong class="stat-card-value" data-stat="connects">${formatStatNumber(listing.totals.connects)}</strong>
        <span class="stat-card-sub">All time · ${formatStatNumber(listing.current.connected)} connected now</span>
      </div>
      <div class="stat-card">
        <span class="stat-card-label">Saved by accounts</span>
        <strong class="stat-card-value" data-stat="saved">${formatStatNumber(listing.current.saved)}</strong>
        <span class="stat-card-sub">Right now · guests are not counted</span>
      </div>
    </div>
    <div class="stats-chart-card">
      <div class="stats-chart-head">
        <h3>Daily activity</h3>
        <span class="stats-legend"><i class="stats-legend-dot stats-legend-dot--views" aria-hidden="true"></i>Views <i class="stats-legend-dot stats-legend-dot--adds" aria-hidden="true"></i>Adds</span>
      </div>
      <ol class="stats-chart" aria-label="Daily views and adds for the last ${statsRange} days">
        ${columns}
      </ol>
      ${statsRange > 7 ? '<p class="stats-scroll-hint">The newest day is on the right. Scroll sideways inside the chart for older days.</p>' : ""}
      <details class="stats-table">
        <summary>Show daily numbers</summary>
        <div class="stats-table-wrap">
          <table>
            <thead><tr><th scope="col">Day</th><th scope="col">Views</th><th scope="col">Adds</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </details>
    </div>
    <p class="stats-note">${icon("bell")}<span>Views count detail pages opened in a browser, and Add presses count presses of Add. This site records both from browser pings, so repeat visits, bots, or blocked scripts can change them. They are not verified installs. Telegram connects count linked accounts that started this listing through the bot or Mini App. Daily history keeps 30 days.</span></p>`;
  applyBarSizes(statsContent);
  const chart = statsContent.querySelector(".stats-chart");
  if (chart && statsRange > 7) chart.scrollLeft = chart.scrollWidth;
}

async function loadStats(force = false) {
  if (!backend.available || !currentUser) {
    renderStats();
    return;
  }
  if (statsLoaded && !force) {
    renderStats();
    return;
  }
  const token = (statsLoadToken += 1);
  statsLoading = true;
  statsError = "";
  renderStats();
  try {
    const data = await apiFetch("me/stats");
    if (token !== statsLoadToken) return;
    statsListings = Array.isArray(data.listings) ? data.listings : [];
    if (!statsListings.some((item) => item.id === statsSelectedId)) statsSelectedId = statsListings.length ? statsListings[0].id : "";
    statsLoaded = true;
  } catch (error) {
    if (token !== statsLoadToken) return;
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    statsError = error.message || "The TeleForge server did not answer. Check your connection, then try again.";
  } finally {
    if (token === statsLoadToken) {
      statsLoading = false;
      renderStats();
    }
  }
}

function ensureStatsLoaded() {
  if (!backend.available) {
    renderStats();
    return;
  }
  if (!currentUser) {
    statsListings = [];
    statsLoaded = false;
    renderStats();
    return;
  }
  loadStats(false);
}

function wireLibraryExtras() {
  libraryTabButtons.forEach((button) => {
    button.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      setLibraryTab(libraryTab === "stats" ? "saved" : "stats", { focus: true });
    });
  });
  if (statsContent) {
    statsContent.addEventListener("change", (event) => {
      const select = event.target instanceof Element ? event.target.closest("[data-stats-listing]") : null;
      if (!select) return;
      statsSelectedId = select.value;
      renderStats();
    });
  }
}

/* ---------- Admin review ---------- */
function adminSkeletonHTML() {
  return Array.from({ length: 3 }, () => `
    <div class="admin-item admin-item--skeleton" aria-hidden="true">
      <div class="admin-item-top">
        <span class="skeleton skeleton-line skeleton-line--35"></span>
        <span class="skeleton skeleton-pill skeleton-pill--sm"></span>
      </div>
      <span class="skeleton skeleton-line skeleton-line--80 skeleton-row"></span>
      <div class="admin-skeleton-facts">
        ${Array.from({ length: 6 }, () => `<span class="skeleton skeleton-line"></span>`).join("")}
      </div>
      <span class="skeleton skeleton-field"></span>
      <div class="admin-actions">
        <span class="skeleton skeleton-btn"></span>
        <span class="skeleton skeleton-btn skeleton-btn--sm"></span>
        <span class="skeleton skeleton-btn skeleton-btn--sm"></span>
      </div>
    </div>`).join("") + `<p class="sr-only" role="status">Loading the review queue…</p>`;
}

function countAdmin() {
  const counts = { pending: 0, approved: 0, changes_requested: 0, rejected: 0 };
  adminSubmissions.forEach((item) => {
    const key = item.status || "pending";
    if (counts[key] !== undefined) counts[key] += 1;
  });
  return counts;
}

function adminEmptyHTML(filter) {
  const copy = {
    pending: {
      icon: "check",
      title: "You’re all caught up",
      text: "No submissions are waiting for review. New ones from builders will show here.",
      action: "Refresh queue",
      tab: ""
    },
    changes_requested: {
      icon: "clock",
      title: "No changes requested",
      text: "Submissions that need a fix from the builder show here until they are sent back for review.",
      action: "Go to pending",
      tab: "pending"
    },
    approved: {
      icon: "sparkles",
      title: "No approved listings yet",
      text: "When you approve a submission, it goes live in the store and shows here.",
      action: "Go to pending",
      tab: "pending"
    },
    rejected: {
      icon: "shield",
      title: "No rejected submissions",
      text: "Rejected submissions stay here with the note for the builder.",
      action: "Go to pending",
      tab: "pending"
    }
  }[filter] || { icon: "list", title: "Nothing here yet", text: "This queue is empty right now.", action: "Go to pending", tab: "pending" };
  const action = copy.tab
    ? `<button class="btn btn--primary admin-empty-btn" type="button" data-admin-tab="${copy.tab}">${icon("arrow-right")}<span>${copy.action}</span></button>`
    : `<button class="btn btn--primary admin-empty-btn" type="button" data-admin-refresh>${icon("loop")}<span>${copy.action}</span></button>`;
  return `
    <div class="admin-empty">
      <span class="admin-empty-icon" aria-hidden="true">${icon(copy.icon)}</span>
      <strong>${copy.title}</strong>
      <p>${copy.text}</p>
      ${action}
    </div>`;
}

/* ---------- Auto-review engine panel and report ---------- */
const ENGINE_DECISION_META = {
  approve: { label: "Auto-approved", cls: "approve", icon: "check" },
  reject: { label: "Auto-rejected", cls: "reject", icon: "close" },
  human: { label: "Needs a human look", cls: "human", icon: "clock" }
};
const ENGINE_GROUP_LABELS = { security: "Security", performance: "Performance", efficiency: "Efficiency" };
const ENGINE_CHECK_ICON = { pass: "check", warn: "bell", fail: "close" };
const ENGINE_CHECK_WORD = { pass: "Pass", warn: "Warning", fail: "Fail" };

function engineScoreTone(score) {
  const value = Number(score) || 0;
  if (value >= 80) return "good";
  if (value >= 60) return "warn";
  return "bad";
}

/* Rules editor in the engine panel: the two thresholds and the checks that block a listing.
   The open state and an unsaved draft survive panel redraws (progress polls, On/Off), so a
   reviewer does not lose what they typed while a run is going. */
let adminEngineRulesOpen = false;
let adminEngineRulesDraft = null;
let adminEngineRulesBusy = false;

function cleanEngineRuleNumber(raw) {
  const text = String(raw === undefined || raw === null ? "" : raw).trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return value >= 50 && value <= 100 ? value : null;
}

function engineRulesHTML(e) {
  const draft = adminEngineRulesDraft;
  const minScore = draft ? draft.minScore : String(Number(e.minScore) || 80);
  const minSecurity = draft ? draft.minSecurity : String(Number(e.minSecurity) || 80);
  const picked = draft ? draft.blockingChecks : (Array.isArray(e.blockingChecks) ? e.blockingChecks : []);
  const list = Array.isArray(e.blockableChecks) ? e.blockableChecks : [];
  const savedCount = Array.isArray(e.blockingChecks) ? e.blockingChecks.length : 0;
  const options = list.map((item) => `
            <label class="engine-rules-check">
              <input type="checkbox" name="blockingChecks" value="${escapeHTML(item.id)}"${picked.includes(item.id) ? " checked" : ""}>
              <span class="engine-rules-check-box" aria-hidden="true">${icon("check")}</span>
              <span class="engine-rules-check-copy"><strong>${escapeHTML(item.label || item.id)}</strong><span>${escapeHTML(ENGINE_GROUP_LABELS[item.group] || item.group || "")}</span></span>
            </label>`).join("");
  return `
    <details class="admin-engine-rules" data-engine-rules${adminEngineRulesOpen || draft ? " open" : ""}>
      <summary>${icon("pen")}<span><strong>Thresholds and blocking checks</strong><span class="admin-engine-rules-hint">Accepts at ${escapeHTML(String(e.minScore))}+ overall and ${escapeHTML(String(e.minSecurity))}+ security · ${savedCount} blocking check${savedCount === 1 ? "" : "s"}</span></span></summary>
      <form class="engine-rules-form" data-engine-rules-form novalidate>
        <div class="engine-rules-thresholds">
          <label class="engine-rules-field">
            <span>Minimum overall score</span>
            <input name="minScore" type="number" min="50" max="100" step="1" inputmode="numeric" value="${escapeHTML(minScore)}" aria-describedby="engineRuleMinScoreHelp">
            <small id="engineRuleMinScoreHelp">50 to 100. A listing needs this score or higher to be accepted automatically.</small>
          </label>
          <label class="engine-rules-field">
            <span>Minimum security score</span>
            <input name="minSecurity" type="number" min="50" max="100" step="1" inputmode="numeric" value="${escapeHTML(minSecurity)}" aria-describedby="engineRuleMinSecurityHelp">
            <small id="engineRuleMinSecurityHelp">50 to 100. A listing needs this security score or higher to be accepted automatically.</small>
          </label>
        </div>
        <fieldset class="engine-rules-checks">
          <legend>Checks that block a listing</legend>
          <p class="engine-rules-note">When a checked check fails, the engine rejects the listing. Unchecked checks only lower the score. A warning never rejects a listing.</p>
          <div class="engine-rules-check-list">${options}</div>
        </fieldset>
        <p class="engine-rules-error" data-engine-rules-error role="alert" hidden></p>
        <div class="engine-rules-actions">
          <button class="btn btn--primary engine-rules-save${adminEngineRulesBusy ? " is-loading" : ""}" type="submit"${adminEngineRulesBusy ? " disabled aria-busy=\"true\"" : ""}>${icon("check")}<span>${adminEngineRulesBusy ? "Saving…" : "Save rules"}</span></button>
          <button class="sub-btn" type="button" data-engine-rules-cancel${adminEngineRulesBusy ? " disabled" : ""}>Cancel</button>
        </div>
      </form>
    </details>`;
}

function syncEngineRulesDraft(event) {
  const target = event.target;
  const form = target && target.closest ? target.closest("[data-engine-rules-form]") : null;
  if (!form) return;
  const scoreEl = form.querySelector('[name="minScore"]');
  const secEl = form.querySelector('[name="minSecurity"]');
  adminEngineRulesDraft = {
    minScore: scoreEl ? String(scoreEl.value) : "",
    minSecurity: secEl ? String(secEl.value) : "",
    blockingChecks: [...form.querySelectorAll('[name="blockingChecks"]:checked')].map((box) => box.value)
  };
  const err = form.querySelector("[data-engine-rules-error]");
  if (err) { err.hidden = true; err.textContent = ""; }
  form.querySelectorAll("input[type=number]").forEach((el) => { el.removeAttribute("aria-invalid"); el.classList.remove("is-invalid"); });
}

async function saveEngineRules(form) {
  if (!form || adminEngineRulesBusy) return;
  const errorEl = form.querySelector("[data-engine-rules-error]");
  const showError = (message, field) => {
    if (errorEl) { errorEl.textContent = message; errorEl.hidden = false; }
    form.querySelectorAll("input[type=number]").forEach((el) => { el.removeAttribute("aria-invalid"); el.classList.remove("is-invalid"); });
    if (field) { field.setAttribute("aria-invalid", "true"); field.classList.add("is-invalid"); field.focus(); }
  };
  const scoreEl = form.querySelector('[name="minScore"]');
  const secEl = form.querySelector('[name="minSecurity"]');
  const minScore = cleanEngineRuleNumber(scoreEl && scoreEl.value);
  if (minScore === null) { showError("Enter a whole number from 50 to 100 for the minimum overall score.", scoreEl); return; }
  const minSecurity = cleanEngineRuleNumber(secEl && secEl.value);
  if (minSecurity === null) { showError("Enter a whole number from 50 to 100 for the minimum security score.", secEl); return; }
  const blockingChecks = [...form.querySelectorAll('[name="blockingChecks"]:checked')].map((box) => box.value);
  if (errorEl) { errorEl.hidden = true; errorEl.textContent = ""; }
  adminEngineRulesDraft = { minScore: String(minScore), minSecurity: String(minSecurity), blockingChecks };
  adminEngineRulesBusy = true;
  renderAdminEngine();
  try {
    const data = await apiFetch("admin/engine", { method: "POST", body: { minScore, minSecurity, blockingChecks } });
    adminEngineRulesBusy = false;
    adminEngineRulesDraft = null;
    adminEngineRulesOpen = false;
    applyAdminView(data);
    const saved = data && data.engine ? data.engine : {};
    const count = Array.isArray(saved.blockingChecks) ? saved.blockingChecks.length : blockingChecks.length;
    showToast(`Auto-review rules saved. Accepts at ${Number(saved.minScore) || minScore}+ overall and ${Number(saved.minSecurity) || minSecurity}+ security with ${count} blocking check${count === 1 ? "" : "s"}.`);
  } catch (error) {
    adminEngineRulesBusy = false;
    if (error.status === 401 || error.status === 403) {
      adminDialog.close();
      handleSessionLost();
      return;
    }
    renderAdminEngine();
    const box = document.querySelector("#adminEngine [data-engine-rules-error]");
    const message = error.message || "Could not save the rules. Try again.";
    if (box) { box.textContent = message; box.hidden = false; }
    showToast(message);
  }
}

function renderAdminEngine() {
  const box = $("#adminEngine");
  if (!box) return;
  if (!adminEngineData) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  const e = adminEngineData;
  const on = Boolean(e.enabled);
  const ai = e.ai && typeof e.ai === "object" ? e.ai : { configured: false, keySet: false, enabled: false, active: false, model: "", provider: "", minConfidence: 80, approveFloor: 80, rejectFloor: 85 };
  const aiThreshold = Number(e.aiMinConfidence) || Number(ai.minConfidence) || 80;
  const aiApproveFloor = Number(e.aiApproveFloor) || Number(ai.approveFloor) || 80;
  const aiRejectFloor = Number(e.aiRejectFloor) || Number(ai.rejectFloor) || 85;
  const aiAccept = Math.max(aiThreshold, aiApproveFloor);
  const aiReject = Math.max(aiThreshold, aiRejectFloor);
  const aiState = !ai.configured ? "unset" : (on && ai.enabled ? "on" : "off");
  const aiModel = escapeHTML(ai.model || "the AI model");
  const aiProvider = ai.provider ? ` at ${escapeHTML(ai.provider)}` : "";
  const aiCopy = aiState === "unset"
    ? (ai.keySet
      ? "AI second pass: a key is set, but the model name is missing. Set AI_REVIEW_MODEL on the server."
      : "AI second pass: not set. Hard cases go to a person. Set GEMINI_API_KEY, or set AI_REVIEW_API_KEY and AI_REVIEW_MODEL, on the server to turn it on.")
    : aiState === "on"
      ? `AI second pass: on. Hard cases (the ones the rules send to a person) go to ${aiModel}${aiProvider} with only the listing text. It needs confidence ${escapeHTML(String(aiAccept))}+ to accept, and ${escapeHTML(String(aiReject))}+ to reject. Change the AI confidence threshold and the accept and reject trust floors under Settings in the admin panel. If it fails or is unsure, the listing waits here.`
      : (ai.configured && on
        ? `AI second pass: off. Hard cases go to a person. The model ${aiModel}${aiProvider} is ready when you turn it on.`
        : "AI second pass: off while the engine is off.");
  const aiButton = ai.configured && on
    ? `<button class="sub-btn admin-engine-ai-toggle" type="button" data-ai-toggle="${ai.enabled ? "off" : "on"}" aria-pressed="${ai.enabled}">${icon(ai.enabled ? "close" : "sparkles")}<span>${ai.enabled ? "Turn AI off" : "Turn AI on"}</span></button>`
    : "";
  const batch = e.batch && typeof e.batch === "object" ? e.batch : null;
  const batchRunning = Boolean(batch && batch.running);
  const waitingCount = Number(e.waiting) || 0;
  const runAllLabel = batchRunning
    ? `Checking ${escapeHTML(String(batch.done))} of ${escapeHTML(String(batch.total))}…`
    : (adminBatchBusy ? "Starting…" : `Run on all waiting (${escapeHTML(String(waitingCount))})`);
  const runAllButton = on
    ? `<button class="sub-btn sub-btn--engine admin-engine-runall${batchRunning || adminBatchBusy ? " is-loading" : ""}" type="button" data-engine-run-all${batchRunning || adminBatchBusy || waitingCount === 0 ? " disabled" : ""}${batchRunning || adminBatchBusy ? " aria-busy=\"true\"" : ""}>${icon("sparkles")}<span>${runAllLabel}</span></button>`
    : "";
  const batchLine = batchRunning
    ? `<p class="admin-engine-batch" role="status">Checking the waiting submissions: ${escapeHTML(String(batch.done))} of ${escapeHTML(String(batch.total))} done · ${escapeHTML(String(batch.approved))} approved · ${escapeHTML(String(batch.rejected))} rejected · ${escapeHTML(String(batch.human))} left for a person. You can keep working in the queue.</p>`
    : "";
  box.hidden = false;
  box.dataset.engineState = on ? "on" : "off";
  box.innerHTML = `
    <div class="admin-engine-main">
      <span class="admin-engine-icon" aria-hidden="true">${icon("shield")}</span>
      <div class="admin-engine-copy">
        <strong>Auto-review engine <span class="engine-state-chip">${on ? "On" : "Off"}</span></strong>
        <p>${on
          ? `Checks each new submission for security, performance, and efficiency with fixed rules first. Accepts at ${escapeHTML(String(e.minScore))}+ overall and ${escapeHTML(String(e.minSecurity))}+ security. A failed blocking check rejects the listing; the rest wait here with a report.`
          : "New submissions wait for a reviewer. Turn the engine on to check them right away."}</p>
        <p class="admin-engine-stats">${icon("check")}<span>${escapeHTML(String(e.autoApproved))} auto-approved</span>${icon("close")}<span>${escapeHTML(String(e.autoRejected))} auto-rejected</span>${icon("clock")}<span>${escapeHTML(String(e.waiting))} waiting</span>${e.aiDecided ? `${icon("sparkles")}<span>${escapeHTML(String(e.aiDecided))} by AI check</span>` : ""}</p>
        ${batchLine}
      </div>
      <div class="admin-engine-actions">
        ${runAllButton}
        <button class="sub-btn admin-engine-toggle" type="button" data-engine-toggle="${on ? "off" : "on"}" aria-pressed="${on}">${icon(on ? "close" : "check")}<span>${on ? "Turn off" : "Turn on"}</span></button>
      </div>
    </div>
    <div class="admin-engine-ai" data-ai-state="${aiState}">
      <span class="admin-engine-ai-icon" aria-hidden="true">${icon("sparkles")}</span>
      <p>${aiCopy}</p>
      ${aiButton}
    </div>
    ${engineRulesHTML(e)}`;
}

/* Security scan result for one submission in the review queue. The server runs the scan when a builder sends or edits a listing. */
function adminScanHTML(scan) {
  if (!scan || typeof scan !== "object") {
    return `
    <section class="admin-scan admin-scan--none" data-scan-status="none" aria-label="Security scan">
      <div class="admin-scan-top">
        <span class="admin-scan-chip admin-scan-chip--none">${icon("clock")}<span>Security scan: not stored</span></span>
      </div>
      <p class="admin-scan-lead">No security scan is saved for this submission. Check the links and the listing text by hand before you approve it.</p>
    </section>`;
  }
  const rawFindings = Array.isArray(scan.findings) ? scan.findings.filter((item) => item && typeof item === "object") : [];
  const total = rawFindings.length;
  const status = ["passed", "warning", "blocked"].includes(scan.status) ? scan.status : (total ? "warning" : "passed");
  const risk = Math.max(0, Math.min(100, Number(scan.riskScore) || 0));
  const urgent = rawFindings.filter((item) => item.severity === "critical" || item.severity === "high").length;
  const meta = {
    passed: { cls: "ok", icon: "check", label: "Security scan passed" },
    warning: { cls: "warn", icon: "bolt", label: `Security scan warning${total === 1 ? "" : "s"}` },
    blocked: { cls: "bad", icon: "close", label: "Security scan found problems" }
  }[status];
  const lead = status === "passed"
    ? "No security problems were found in the listing text and links."
    : status === "blocked"
      ? `The scan found ${total} finding${total === 1 ? "" : "s"} that block approval. Read ${total === 1 ? "it" : "them"} before you decide.`
      : `The scan found ${total} warning${total === 1 ? "" : "s"} to check before you approve${urgent ? ` (${urgent} high or critical)` : ""}.`;
  const when = scan.scannedAt ? ` · Scanned ${formatRelative(scan.scannedAt)}` : "";
  const shown = rawFindings.slice(0, 12);
  const rows = shown.map((finding) => {
    const severity = ["critical", "high", "medium", "low"].includes(String(finding.severity || "").toLowerCase()) ? String(finding.severity).toLowerCase() : "low";
    const sevLabel = { critical: "Critical", high: "High", medium: "Medium", low: "Low" }[severity];
    const parts = [finding.category || "Security"];
    if (finding.field) parts.push(`Field: ${finding.field}`);
    if (finding.ruleId) parts.push(finding.ruleId);
    return `
      <li class="admin-scan-finding admin-scan-finding--${severity}">
        <div class="admin-scan-finding-top">
          <strong>${escapeHTML(finding.title || finding.ruleId || "Scan finding")}</strong>
          <span class="admin-scan-sev admin-scan-sev--${severity}">${sevLabel}</span>
        </div>
        <span class="admin-scan-finding-meta">${escapeHTML(parts.join(" · "))}</span>
        ${finding.explanation ? `<p>${escapeHTML(finding.explanation)}</p>` : ""}
        ${finding.remediation ? `<p class="admin-scan-fix"><strong>Fix:</strong> ${escapeHTML(finding.remediation)}</p>` : ""}
      </li>`;
  }).join("");
  const more = total > shown.length ? `<p class="admin-scan-more">${total - shown.length} more finding${total - shown.length === 1 ? "" : "s"} not shown.</p>` : "";
  return `
    <section class="admin-scan admin-scan--${meta.cls}" data-scan-status="${status}" aria-label="Security scan">
      <div class="admin-scan-top">
        <span class="admin-scan-chip admin-scan-chip--${meta.cls}">${icon(meta.icon)}<span>${escapeHTML(meta.label)}</span></span>
        <span class="admin-scan-score">Risk <strong>${risk}</strong>/100 · ${total} finding${total === 1 ? "" : "s"}${escapeHTML(when)}</span>
      </div>
      <p class="admin-scan-lead">${escapeHTML(lead)}</p>
      ${total ? `<ul class="admin-scan-findings">${rows}</ul>${more}` : ""}
    </section>`;
}

function adminEngineReportHTML(report, options) {
  if (!report || typeof report !== "object") return "";
  const builder = Boolean(options && options.builder);
  const meta = ENGINE_DECISION_META[report.decision] || ENGINE_DECISION_META.human;
  const scores = ["security", "performance", "efficiency"].map((group) => {
    const value = Number(report[group]) || 0;
    return `
      <div class="engine-score" data-group="${group}" data-score="${value}" data-tone="${engineScoreTone(value)}">
        <span>${ENGINE_GROUP_LABELS[group]}</span>
        <strong>${value}</strong>
      </div>`;
  }).join("");
  const checks = Array.isArray(report.checks) ? report.checks : [];
  const flagged = checks.filter((check) => check.status !== "pass").length;
  const rows = checks.map((check) => {
    const status = ENGINE_CHECK_ICON[check.status] ? check.status : "warn";
    return `
      <li class="engine-check engine-check--${status}" data-check="${escapeHTML(check.id || "")}">
        <span class="engine-check-icon" aria-hidden="true">${icon(ENGINE_CHECK_ICON[status])}</span>
        <div class="engine-check-copy">
          <strong>${escapeHTML(check.label || check.id || "")}</strong>
          <span class="engine-check-group">${escapeHTML(ENGINE_GROUP_LABELS[check.group] || check.group || "")}</span>
          <p>${escapeHTML(check.detail || "")}</p>
        </div>
        <span class="engine-check-status">${ENGINE_CHECK_WORD[status]}</span>
      </li>`;
  }).join("");
  const ms = Number(report.durationMs) || 0;
  const viaAi = report.ruleDecision === "human" && report.ai && report.ai.status === "ok"
    && (report.ai.outcome === "approve" || report.ai.outcome === "reject") && report.ai.outcome === report.decision;
  const footText = report.ai
    ? `Checked by the auto-review engine and the AI second pass${ms ? ` in ${Math.max(1, ms)} ms` : ""} · fixed rules first, then an AI check on listing text only. A reviewer can still change this decision.`
    : `Checked by the auto-review engine${ms ? ` in ${Math.max(1, ms)} ms` : ""} · fixed rules, no network calls. A reviewer can still change this decision.`;
  // Builders see the same report under My extensions: the checks start open, and the summary names both counts.
  const checksWord = `${checks.length} check${checks.length === 1 ? "" : "s"}`;
  const checksSummary = builder
    ? `${checksWord}: ${checks.length - flagged} passed${flagged ? `, ${flagged} to note` : ""}`
    : `Show ${checksWord}${flagged ? ` (${flagged} flagged)` : ""}`;
  return `
    <section class="engine-report" data-engine-decision="${escapeHTML(report.decision)}" data-score="${Number(report.score) || 0}" aria-label="Auto-review report">
      <div class="engine-report-top">
        <span class="engine-chip engine-chip--${meta.cls}">${icon(viaAi ? "sparkles" : meta.icon)}<span>${meta.label}${viaAi ? " · AI check" : ""}</span></span>
        <span class="engine-total"><strong>${Number(report.score) || 0}</strong><span>/100 overall${flagged ? ` · ${flagged} to note` : ""}</span></span>
      </div>
      <div class="engine-scores">${scores}</div>
      <p class="engine-summary">${escapeHTML(report.summary || "")}</p>
      ${adminEngineAiReportHTML(report.ai)}
      <details class="engine-checks"${builder ? " open" : ""}>
        <summary>${checksSummary}</summary>
        <ul>${rows}</ul>
      </details>
      <p class="engine-foot">${icon("shield")}<span>${footText}</span></p>
    </section>`;
}

function adminEngineAiReportHTML(ai) {
  if (!ai || typeof ai !== "object") return "";
  const ok = ai.status === "ok";
  const outcome = ok ? (ai.outcome === "approve" ? "Accepted" : ai.outcome === "reject" ? "Rejected" : "Left for a person") : "No answer";
  const reasons = Array.isArray(ai.reasons) ? ai.reasons.filter(Boolean) : [];
  const meta = ok
    ? `${outcome} · confidence ${Number(ai.confidence) || 0}/100${ai.gated ? " · not enough to decide alone" : ""}${Number(ai.durationMs) ? ` · ${Number(ai.durationMs)} ms` : ""}`
    : "";
  return `
    <div class="engine-ai" data-ai-status="${ok ? "ok" : "error"}" data-ai-outcome="${escapeHTML(ai.outcome || "human")}">
      <span class="engine-ai-icon" aria-hidden="true">${icon(ok ? "sparkles" : "bell")}</span>
      <div class="engine-ai-copy">
        <strong>AI second pass <span class="engine-ai-model">${escapeHTML(ai.model || "AI model")}${ai.provider ? ` · ${escapeHTML(ai.provider)}` : ""}</span></strong>
        ${ok
          ? `<p>${escapeHTML(ai.summary || "")}</p>
             ${reasons.length ? `<ul class="engine-ai-reasons">${reasons.map((item) => `<li>${escapeHTML(item)}</li>`).join("")}</ul>` : ""}
             <p class="engine-ai-meta">${escapeHTML(meta)} · only listing text was sent</p>`
          : `<p>The AI check did not answer: ${escapeHTML(ai.detail || "unknown error")}. The listing stays in the queue.</p>`}
      </div>
    </div>`;
}

function adminShowcaseItemHTML(item) {
  const meta = statusMeta(item.status);
  const ref = escapeHTML(item.ref);
  const name = escapeHTML(item.name);
  const noteId = `adminNote-${ref}`;
  const when = item.updatedAt ? `Edited ${formatRelative(item.updatedAt)}` : formatRelative(item.createdAt);
  const media = safeMediaList(item.media);
  const previous = safeMediaList(item.previousMedia || []);
  const fileWord = (n) => `${n} file${n === 1 ? "" : "s"}`;
  const mediaHTML = media.length
    ? `<div class="admin-media" aria-label="New showcase files">
        ${media.map((file, index) => file.type === "video"
          ? `<a class="admin-media-item admin-media-item--video" href="${escapeHTML(file.url)}" target="_blank" rel="noopener noreferrer" aria-label="Open new showcase video ${index + 1} in a new tab">${icon("arrow-up-right")}<span>New video ${index + 1}</span></a>`
          : `<a class="admin-media-item" href="${escapeHTML(file.url)}" target="_blank" rel="noopener noreferrer" aria-label="Open new showcase photo ${index + 1} in a new tab"><img src="${escapeHTML(file.url)}" alt="New showcase photo ${index + 1}" loading="lazy" decoding="async"></a>`).join("")}
      </div>`
    : `<p class="admin-media-note">No new files. Approving removes every showcase photo and video from the live listing.</p>`;
  return `
    <article class="admin-item admin-item--showcase">
      <div class="admin-item-top">
        <strong>${name} <span class="admin-kind">Showcase update</span></strong>
        <span class="sub-status sub-status--${meta.cls}"><i aria-hidden="true"></i>${meta.label}</span>
      </div>
      <p class="admin-pitch">The builder wants to change the photos and videos on this live listing. Approving replaces them on the store page right away. The listing text and links stay the same.</p>
      <p class="admin-showcase-count">${icon("grid")}<span>Live showcase: ${fileWord(previous.length)} → New: ${fileWord(media.length)}</span></p>
      ${mediaHTML}
      <dl class="admin-facts">
        <div><dt>Builder</dt><dd>${escapeHTML(item.builderName || "Unknown")} · ${escapeHTML(item.builderEmail || "")}</dd></div>
        <div><dt>Listing</dt><dd>${escapeHTML(categoryLabel(item.category))}</dd></div>
        <div><dt>Timing</dt><dd>${escapeHTML(when)} · Ref ${ref}</dd></div>
      </dl>
      ${item.reviewNote ? `<p class="sub-note">${icon("bell")}<span><strong>Last note:</strong> ${escapeHTML(item.reviewNote)}</span></p>` : ""}
      <label class="sr-only" for="${noteId}">Note for the builder about the showcase update for ${name}</label>
      <input class="admin-note" id="${noteId}" type="text" maxlength="300" autocomplete="off" placeholder="Note for the builder (needed for changes or reject)">
      <div class="admin-actions">
        <button class="sub-btn sub-btn--approve" type="button" data-admin-action="approve" data-ref="${ref}">${icon("check")}<span>Approve new showcase</span></button>
        <button class="sub-btn" type="button" data-admin-action="changes" data-ref="${ref}">${icon("pen")}<span>Request changes</span></button>
        <button class="sub-btn sub-btn--withdraw" type="button" data-admin-action="reject" data-ref="${ref}">${icon("close")}<span>Reject</span></button>
      </div>
      ${item.publishedId ? `<a class="mini-link admin-view-link" href="#/extension/${escapeHTML(item.publishedId)}" data-close-admin>View live listing ${icon("arrow-right")}</a>` : ""}
    </article>`;
}

function renderAdminNotices() {
  if (!adminNoticesEl) return;
  if (!adminNotices.length) {
    adminNoticesEl.hidden = true;
    adminNoticesEl.innerHTML = "";
    return;
  }
  adminNoticesEl.hidden = false;
  adminNoticesEl.innerHTML = adminNotices.map((notice) => {
    const id = escapeHTML(notice.id || "");
    const listings = Array.isArray(notice.listings) ? notice.listings : [];
    const count = listings.length;
    const names = listings.map((item) => `<strong>${escapeHTML(item.name || "Untitled listing")}</strong>${item.ref ? ` <span class="admin-notice-ref">${escapeHTML(item.ref)}</span>` : ""}`).join(", ");
    const title = count === 1 ? "1 live listing was taken down" : `${count} live listings were taken down`;
    return `
      <div class="admin-notice" role="status">
        <span class="admin-notice-icon" aria-hidden="true">${icon("bell")}</span>
        <div class="admin-notice-copy">
          <strong>${title}</strong>
          <p>The builder deleted their account. Removed from the store: ${names}.</p>
        </div>
        <button class="sub-btn admin-notice-dismiss" type="button" data-admin-dismiss-notice="${id}" aria-label="Dismiss notice">${icon("close")}<span>Dismiss</span></button>
      </div>`;
  }).join("");
}

function applyAdminView(data) {
  adminSubmissions = Array.isArray(data && data.submissions) ? data.submissions : [];
  adminNotices = Array.isArray(data && data.notices) ? data.notices : [];
  adminReports = Array.isArray(data && data.issueReports) ? data.issueReports : [];
  adminCompatData = (data && data.compat) || null;
  adminEngineData = (data && data.engine) || null;
  if (data && data.compat) compatData = data.compat;
  renderAdminEngine();
  renderAdminCompat();
  renderAdminNotices();
  renderAdminReports();
  renderAdmin();
  syncAdminBatchPolling();
}

function adminReportMetaRows(meta) {
  if (!meta || typeof meta !== "object") return "";
  return Object.keys(meta).map((key) => `<div><dt>${escapeHTML(key)}</dt><dd>${escapeHTML(String(meta[key]))}</dd></div>`).join("");
}

function renderAdminReports() {
  const box = $("#adminReports");
  if (!box) return;
  if (!adminReports.length) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  box.hidden = false;
  const openCount = adminReports.filter((report) => reportStatusMeta(report.status).value === "open").length;
  box.innerHTML = `
    <details class="admin-reports-box">
      <summary><span>Bug reports from the troubleshooting hub</span><span class="count-pill">${openCount} open${adminReports.length > openCount ? ` of ${adminReports.length}` : ""}</span></summary>
      <p class="admin-reports-lead">${openCount} open of ${adminReports.length} shown, newest first, up to 50. Browser and extension details appear only when the visitor chose to attach them. Mark a report done or dismissed with a note in the Admin panel Reports tab.</p>
      <div class="admin-report-list">
        ${adminReports.map((report) => {
          const category = ISSUE_CATEGORY_LABELS[report.category] || report.category || "Other";
          const reportMeta = reportStatusMeta(report.status);
          const facts = [formatRelative(report.createdAt)];
          if (report.extensionName) facts.push(report.extensionName);
          if (report.email) facts.push(report.email);
          if (report.signedIn) facts.push("signed in");
          const hasMeta = report.metadata && typeof report.metadata === "object" && Object.keys(report.metadata).length > 0;
          return `<article class="admin-report admin-report--${reportMeta.value}">
            <div class="admin-report-top"><strong>${escapeHTML(category)}</strong><span class="admin-report-top-right"><span class="panel-scan-chip panel-scan-chip--${reportMeta.tone}">${icon(reportMeta.icon)}${reportMeta.label}</span><span class="admin-report-ref">${escapeHTML(report.ref || "")}</span></span></div>
            <p class="admin-report-when">${escapeHTML(facts.join(" · "))}</p>
            <p class="admin-report-what">${escapeHTML(report.whatHappened || "")}</p>
            ${report.steps ? `<p class="admin-report-fact"><strong>Steps:</strong> ${escapeHTML(report.steps)}</p>` : ""}
            ${report.tried ? `<p class="admin-report-fact"><strong>Tried:</strong> ${escapeHTML(report.tried)}</p>` : ""}
            ${reportMeta.value !== "open" && report.resolutionNote ? `<p class="admin-report-resolution"><strong>${reportMeta.label}:</strong> ${escapeHTML(report.resolutionNote)}</p>` : ""}
            ${hasMeta
              ? `<details class="admin-report-meta"><summary>Attached browser and extension details</summary><dl>${adminReportMetaRows(report.metadata)}</dl></details>`
              : `<p class="admin-report-nometa">No browser or extension details attached.</p>`}
          </article>`;
        }).join("")}
      </div>
    </details>`;
}

function adminChecklistHTML(list) {
  const ids = cleanChecklistIds(list);
  const rows = BUILDER_CHECKLIST.map((item) => {
    const done = ids.includes(item.id);
    return `<li class="${done ? "is-done" : "is-todo"}">${icon(done ? "check" : "close")}<span>${escapeHTML(item.label)}</span></li>`;
  }).join("");
  return `<details class="admin-checks${ids.length ? "" : " admin-checks--empty"}">
    <summary>${icon("list")}<span>Uploader test checklist: <strong>${ids.length} of ${BUILDER_CHECKLIST.length}</strong> ticked</span></summary>
    <ul class="admin-checks-list">${rows}</ul>
  </details>`;
}

function adminClientsHTML(list) {
  const ids = cleanClientIds(list);
  const rows = BUILDER_TEST_CLIENTS.map((client) => {
    const done = ids.includes(client.id);
    return `<li class="${done ? "is-done" : "is-todo"}">${icon(done ? "check" : "close")}<span>${escapeHTML(client.label)}</span></li>`;
  }).join("");
  return `<details class="admin-checks${ids.length ? "" : " admin-checks--empty"}">
    <summary>${icon("globe")}<span>Tested Telegram clients: <strong>${ids.length} of ${BUILDER_TEST_CLIENTS.length}</strong> covered</span></summary>
    <ul class="admin-checks-list">${rows}</ul>
  </details>`;
}

function adminMethodsHTML(list) {
  const ids = cleanMethodIds(list);
  const rows = BUILDER_TEST_METHODS.map((method) => {
    const done = ids.includes(method.id);
    return `<li class="${done ? "is-done" : "is-todo"}">${icon(done ? "check" : "close")}<span>${escapeHTML(method.title)}</span></li>`;
  }).join("");
  return `<details class="admin-checks${ids.length ? "" : " admin-checks--empty"}">
    <summary>${icon("send")}<span>Uploader test methods: <strong>${ids.length} of ${BUILDER_TEST_METHODS.length}</strong> marked done</span></summary>
    <ul class="admin-checks-list">${rows}</ul>
  </details>`;
}

function renderAdmin() {
  if (!adminList) return;
  adminList.removeAttribute("aria-busy");
  const counts = countAdmin();
  $$("[data-admin-count]").forEach((el) => {
    el.textContent = String(counts[el.dataset.adminCount] || 0);
  });
  $$("[data-admin-tab]").forEach((tab) => {
    const active = tab.dataset.adminTab === adminFilter;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-pressed", String(active));
  });

  const list = adminSubmissions.filter((item) => (item.status || "pending") === adminFilter);
  if (!list.length) {
    adminList.innerHTML = adminEmptyHTML(adminFilter);
    return;
  }

  adminList.innerHTML = list.map((item) => {
    if (item.kind === "showcase") return adminShowcaseItemHTML(item);
    const meta = statusMeta(item.status);
    const ref = escapeHTML(item.ref);
    const name = escapeHTML(item.name);
    const noteId = `adminNote-${ref}`;
    const when = item.updatedAt ? `Edited ${formatRelative(item.updatedAt)}` : formatRelative(item.createdAt);
    const worksIn = Array.isArray(item.worksIn) && item.worksIn.length ? item.worksIn.join(", ") : "Not stated";
    const media = safeMediaList(item.media);
    return `
    <article class="admin-item">
      <div class="admin-item-top">
        <strong>${name}${item.engine && item.engine.auto ? ` <span class="admin-kind admin-kind--auto">Auto</span>` : ""}</strong>
        <span class="sub-status sub-status--${meta.cls}"><i aria-hidden="true"></i>${meta.label}</span>
      </div>
      <p class="admin-pitch">“${escapeHTML(item.pitch)}”</p>
      ${adminScanHTML(item.scan)}
      ${media.length ? `<div class="admin-media" aria-label="Showcase files">
        ${media.map((file, index) => file.type === "video"
          ? `<a class="admin-media-item admin-media-item--video" href="${escapeHTML(file.url)}" target="_blank" rel="noopener noreferrer" aria-label="Open showcase video ${index + 1} in a new tab">${icon("arrow-up-right")}<span>Video ${index + 1}</span></a>`
          : `<a class="admin-media-item" href="${escapeHTML(file.url)}" target="_blank" rel="noopener noreferrer" aria-label="Open showcase photo ${index + 1} in a new tab"><img src="${escapeHTML(file.url)}" alt="Showcase photo ${index + 1}" loading="lazy" decoding="async"></a>`).join("")}
      </div>` : ""}
      <dl class="admin-facts">
        <div><dt>Builder</dt><dd>${escapeHTML(item.builderName || "Unknown")} · ${escapeHTML(item.builderEmail || "")}</dd></div>
        <div><dt>Category</dt><dd>${escapeHTML(categoryLabel(item.category))}</dd></div>
        <div><dt>Link</dt><dd><a href="${escapeHTML(item.link)}" target="_blank" rel="noopener noreferrer">${escapeHTML(item.link)}</a></dd></div>
        <div><dt>Privacy policy</dt><dd><a href="${escapeHTML(item.privacy)}" target="_blank" rel="noopener noreferrer">${escapeHTML(item.privacy)}</a></dd></div>
        <div><dt>Support</dt><dd>${escapeHTML(item.email)}</dd></div>
        <div><dt>Works in</dt><dd>${escapeHTML(worksIn)}</dd></div>
        <div><dt>Notes</dt><dd>${escapeHTML(item.notes || "None")}</dd></div>
        <div><dt>Timing</dt><dd>${escapeHTML(when)} · Ref ${ref}</dd></div>
      </dl>
      ${adminChecklistHTML(item.checklist)}
      ${adminClientsHTML(item.clients)}
      ${adminMethodsHTML(item.methods)}
      ${adminEngineReportHTML(item.engine)}
      ${item.reviewNote ? `<p class="sub-note">${icon("bell")}<span><strong>Last note:</strong> ${escapeHTML(item.reviewNote)}</span></p>` : ""}
      <label class="sr-only" for="${noteId}">Note for the builder about ${name}</label>
      <input class="admin-note" id="${noteId}" type="text" maxlength="300" autocomplete="off" placeholder="Note for the builder (needed for changes or reject)">
      <div class="admin-actions">
        ${item.status === "pending" && adminEngineData && adminEngineData.enabled ? `<button class="sub-btn sub-btn--engine" type="button" data-admin-action="auto" data-ref="${ref}">${icon("sparkles")}<span>Run auto-review</span></button>` : ""}
        <button class="sub-btn sub-btn--approve" type="button" data-admin-action="approve" data-ref="${ref}">${icon("check")}<span>${item.status === "approved" ? "Keep approved" : "Approve and publish"}</span></button>
        <button class="sub-btn" type="button" data-admin-action="changes" data-ref="${ref}">${icon("pen")}<span>Request changes</span></button>
        <button class="sub-btn sub-btn--withdraw" type="button" data-admin-action="reject" data-ref="${ref}">${icon("close")}<span>Reject</span></button>
      </div>
      ${item.status === "approved" && item.publishedId ? `<a class="mini-link admin-view-link" href="#/extension/${escapeHTML(item.publishedId)}" data-close-admin>View live listing ${icon("arrow-right")}</a>` : ""}
    </article>`;
  }).join("");
}

async function loadAdmin() {
  adminList.setAttribute("aria-busy", "true");
  adminList.innerHTML = adminSkeletonHTML();
  $$("[data-admin-count]").forEach((el) => { el.textContent = "…"; });
  try {
    const data = await apiFetch("admin/submissions");
    applyAdminView(data);
  } catch (error) {
    adminList.removeAttribute("aria-busy");
    adminNotices = [];
    renderAdminNotices();
    $$("[data-admin-count]").forEach((el) => { el.textContent = "–"; });
    if (error.status === 401 || error.status === 403) {
      adminDialog.close();
      handleSessionLost();
      return;
    }
    adminList.innerHTML = `
      <div class="admin-empty admin-empty--error" role="alert">
        <span class="admin-empty-icon" aria-hidden="true">${icon("bell")}</span>
        <strong>Could not load the review queue</strong>
        <p>${escapeHTML(error.message || "The queue did not load. Check your connection and try again.")}</p>
        <button class="btn btn--primary admin-empty-btn" type="button" data-admin-refresh>${icon("loop")}<span>Try again</span></button>
      </div>`;
  }
}

async function openAdminDialog() {
  closeMobileNav();
  if (!currentUser || currentUser.role !== "admin") {
    showToast("Only reviewers can open the review queue.");
    return;
  }
  [accountDialog, libraryDialog, formDialog, aiReviewsDialog, adminPanelDialog].forEach((dialog) => {
    if (dialog && dialog.open) dialog.close();
  });
  adminEngineRulesDraft = null;
  adminEngineRulesOpen = false;
  openDialog(adminDialog);
  adminDialog.scrollTop = 0;
  await loadAdmin();
  const firstTab = adminDialog.querySelector("[data-admin-tab]");
  if (firstTab) firstTab.focus({ preventScroll: true });
}

function setAdminBusy(busy) {
  if (!adminList) return;
  adminList.querySelectorAll("button, input").forEach((el) => {
    el.disabled = busy;
  });
}

async function dismissAdminNotice(id, button) {
  if (!id || !button || button.disabled) return;
  button.disabled = true;
  button.classList.add("is-loading");
  button.setAttribute("aria-busy", "true");
  try {
    const data = await apiFetch(`admin/notices/${encodeURIComponent(id)}/dismiss`, { method: "POST" });
    applyAdminView(data);
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      adminDialog.close();
      handleSessionLost();
      return;
    }
    button.disabled = false;
    button.classList.remove("is-loading");
    button.removeAttribute("aria-busy");
    showToast(error.message || "Could not dismiss the notice. Try again.");
  }
}

async function reviewSubmission(ref, action) {
  if (adminBusy) return;
  const input = document.getElementById(`adminNote-${ref}`);
  const note = input ? input.value.trim() : "";
  if (action !== "approve" && note.length < 3) {
    showToast(action === "reject" ? "Add a note before you reject a submission." : "Add a note so the builder knows what to change.");
    if (input) input.focus();
    return;
  }
  const queueItem = adminSubmissions.find((item) => item.ref === ref);
  const isShowcase = Boolean(queueItem && queueItem.kind === "showcase");
  adminBusy = true;
  setAdminBusy(true);
  const activeBtn = adminList.querySelector(`[data-admin-action="${action}"][data-ref="${ref}"]`);
  const originalBtnHTML = activeBtn ? activeBtn.innerHTML : "";
  if (activeBtn) {
    activeBtn.classList.add("is-loading");
    activeBtn.setAttribute("aria-busy", "true");
    activeBtn.innerHTML = `<span>${{ approve: "Approving…", changes: "Sending…", reject: "Rejecting…" }[action] || "Saving…"}</span>`;
  }
  try {
    const data = await apiFetch(`admin/submissions/${encodeURIComponent(ref)}/review`, { method: "POST", body: { action, note } });
    applyAdminView(data);
    await loadPublished();
    if (isShowcase) {
      showToast(action === "approve" ? "Showcase updated on the live listing." : action === "changes" ? "Changes requested. The builder sees your note." : "Showcase update rejected. The live listing is unchanged.");
    } else {
      showToast(action === "approve" ? "Approved and published in the store." : action === "changes" ? "Changes requested. The builder sees your note." : "Submission rejected.");
    }
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      adminDialog.close();
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not save the review. Try again.");
  } finally {
    adminBusy = false;
    if (activeBtn && activeBtn.isConnected) {
      activeBtn.classList.remove("is-loading");
      activeBtn.removeAttribute("aria-busy");
      activeBtn.innerHTML = originalBtnHTML;
    }
    setAdminBusy(false);
  }
}

/* A reviewer turns the auto-review engine on or off. */
async function setEngineEnabled(enabled, button) {
  if (adminBusy) return;
  adminBusy = true;
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
    button.setAttribute("aria-busy", "true");
  }
  try {
    const data = await apiFetch("admin/engine", { method: "POST", body: { enabled } });
    applyAdminView(data);
    showToast(enabled ? "Auto-review engine is on. New submissions are checked right away." : "Auto-review engine is off. New submissions wait for a reviewer.");
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      adminDialog.close();
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not change the engine. Try again.");
  } finally {
    adminBusy = false;
    if (button && button.isConnected) {
      button.disabled = false;
      button.classList.remove("is-loading");
      button.removeAttribute("aria-busy");
    }
  }
}

/* A reviewer turns the optional AI second pass on or off. */
async function setAiEnabled(enabled, button) {
  if (adminBusy) return;
  adminBusy = true;
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
    button.setAttribute("aria-busy", "true");
  }
  try {
    const data = await apiFetch("admin/engine", { method: "POST", body: { aiEnabled: enabled } });
    applyAdminView(data);
    showToast(enabled ? "AI second pass is on. Hard cases go to the model first." : "AI second pass is off. Hard cases go to a person.");
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      adminDialog.close();
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not change the AI check. Try again.");
  } finally {
    adminBusy = false;
    if (button && button.isConnected) {
      button.disabled = false;
      button.classList.remove("is-loading");
      button.removeAttribute("aria-busy");
    }
  }
}

/* A reviewer runs the auto-review engine on every waiting submission at once.
   The server works through them one at a time in the background, so a slow AI
   check cannot time out the request; the queue polls the progress. */
const ADMIN_BATCH_POLL_MS = 1500;
const ADMIN_BATCH_MAX_POLLS = 240;
let adminBatchBusy = false;
let adminBatchTimer = 0;
let adminBatchPolls = 0;
let adminBatchNotifiedId = "";

function adminBatchSummary(batch) {
  const n = (value) => Number(value) || 0;
  const checked = n(batch.done);
  const parts = [`${n(batch.approved)} approved`, `${n(batch.rejected)} rejected`, `${n(batch.human)} left for a person`];
  if (n(batch.skipped)) parts.push(`${n(batch.skipped)} skipped`);
  return `Auto-review checked ${checked} waiting submission${checked === 1 ? "" : "s"}: ${parts.join(", ")}.`;
}

function stopAdminBatchPolling() {
  if (adminBatchTimer) clearTimeout(adminBatchTimer);
  adminBatchTimer = 0;
  adminBatchPolls = 0;
}

function syncAdminBatchPolling() {
  const batch = adminEngineData && adminEngineData.batch;
  if (batch && batch.running) {
    if (!adminBatchTimer) {
      adminBatchPolls = 0;
      adminBatchTimer = setTimeout(pollAdminBatch, ADMIN_BATCH_POLL_MS);
    }
  } else {
    stopAdminBatchPolling();
  }
}

async function pollAdminBatch() {
  adminBatchTimer = 0;
  adminBatchPolls += 1;
  try {
    const data = await apiFetch("admin/auto-review-batch");
    const batch = data && data.batch ? data.batch : null;
    if (batch && batch.running) {
      if (adminEngineData) adminEngineData.batch = batch;
      renderAdminEngine();
      if (adminBatchPolls < ADMIN_BATCH_MAX_POLLS) adminBatchTimer = setTimeout(pollAdminBatch, ADMIN_BATCH_POLL_MS);
      return;
    }
    adminBatchPolls = 0;
    // The run ended: reload the queue so the cards, tabs, counts, and engine panel match.
    const view = await apiFetch("admin/submissions");
    applyAdminView(view);
    if (batch && batch.id && batch.id !== adminBatchNotifiedId) {
      adminBatchNotifiedId = batch.id;
      showToast(adminBatchSummary(batch));
      if (Number(batch.approved) > 0) await loadPublished();
    }
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      stopAdminBatchPolling();
      return;
    }
    if (adminBatchPolls > 0 && adminBatchPolls < ADMIN_BATCH_MAX_POLLS) adminBatchTimer = setTimeout(pollAdminBatch, ADMIN_BATCH_POLL_MS * 2);
  }
}

async function runAllAutoReview() {
  if (adminBatchBusy) return;
  adminBatchBusy = true;
  renderAdminEngine();
  try {
    const data = await apiFetch("admin/submissions/auto-review-all", { method: "POST" });
    adminBatchBusy = false;
    applyAdminView(data);
    const batch = data && data.autoReviewBatch;
    if (!batch) {
      showToast("Nothing is waiting for review.");
      return;
    }
    if (batch.running) {
      showToast(`Auto-review is checking ${batch.total} waiting submission${batch.total === 1 ? "" : "s"}. You can keep working in the queue.`);
      syncAdminBatchPolling();
    }
  } catch (error) {
    adminBatchBusy = false;
    if (error.status === 401 || error.status === 403) {
      adminDialog.close();
      handleSessionLost();
      return;
    }
    renderAdminEngine();
    showToast(error.message || "Could not start the auto-review. Try again.");
  }
}

/* A reviewer asks the engine to check one waiting submission again. */
async function runAutoReviewAction(ref) {
  if (!ref || adminBusy) return;
  adminBusy = true;
  setAdminBusy(true);
  const activeBtn = adminList.querySelector(`[data-admin-action="auto"][data-ref="${ref}"]`);
  const originalBtnHTML = activeBtn ? activeBtn.innerHTML : "";
  if (activeBtn) {
    activeBtn.classList.add("is-loading");
    activeBtn.setAttribute("aria-busy", "true");
    activeBtn.innerHTML = `<span>Checking…</span>`;
  }
  try {
    const data = await apiFetch(`admin/submissions/${encodeURIComponent(ref)}/auto-review`, { method: "POST" });
    applyAdminView(data);
    const item = adminSubmissions.find((entry) => entry.ref === ref && entry.kind !== "showcase");
    const decision = item && item.engine ? item.engine.decision : "human";
    if (decision === "approve") {
      await loadPublished();
      showToast("Auto-review approved it and published the listing.");
    } else if (decision === "reject") {
      showToast("Auto-review rejected it. The builder sees the report.");
    } else {
      showToast("Auto-review left it in the queue for a person.");
    }
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      adminDialog.close();
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not run the auto-review. Try again.");
  } finally {
    adminBusy = false;
    if (activeBtn && activeBtn.isConnected) {
      activeBtn.classList.remove("is-loading");
      activeBtn.removeAttribute("aria-busy");
      activeBtn.innerHTML = originalBtnHTML;
    }
    setAdminBusy(false);
  }
}

/* ---------- Builder test kit: reliable ways to test an extension in Telegram ---------- */
const BUILDER_TEST_KEY = "telestore:buildertest:v1";
const BUILDER_CHECKLIST_KEY = "telestore:builderchecklist:v1";
const BUILDER_CLIENTS_KEY = "telestore:builderclients:v1";
/* The test checklist in the Test in Telegram window. Ids match BUILDER_CHECKLIST_IDS in server.js. */
const BUILDER_CHECKLIST = [
  { id: "open", label: "The t.me link opens the bot or Mini App in Telegram", hint: "Use the link from @BotFather, not a username typed by hand." },
  { id: "main", label: "The main task works from start to finish", hint: "The first result is right and matches your pitch." },
  { id: "buttons", label: "Every button, menu, and reply answers", hint: "No step leads to a dead end or a blank screen." },
  { id: "mobile", label: "Tried it on a phone in Telegram", hint: "The layout fits a small screen and the keyboard does not hide the main button." },
  { id: "desktop", label: "Tried it in Telegram Web or Telegram Desktop", hint: "The same steps work outside the phone app." },
  { id: "errors", label: "No errors, crashes, or stuck loading screens", hint: "Try the first run, a wrong input, and going back." }
];
/* The Telegram clients an uploader can mark as tested. Ids match BUILDER_CLIENT_IDS in server.js. */
const BUILDER_TEST_CLIENTS = [
  { id: "android", label: "Telegram for Android", hint: "The phone app from Google Play or telegram.org." },
  { id: "ios", label: "Telegram for iOS", hint: "The iPhone and iPad app from the App Store." },
  { id: "desktop", label: "Telegram Desktop", hint: "The desktop app for Windows, Linux, or macOS." },
  { id: "macos", label: "Telegram for macOS", hint: "The separate Mac app from the Mac App Store." },
  { id: "web-a", label: "Telegram Web A", hint: "The web.telegram.org/a/ app in a browser." },
  { id: "web-k", label: "Telegram Web K", hint: "The web.telegram.org/k/ app in a browser." }
];
const BUILDER_TEST_WEB_A = "https://web.telegram.org/a/";
const BUILDER_TEST_WEB_K = "https://web.telegram.org/k/";
const BUILDER_TEST_DESKTOP = "https://desktop.telegram.org/";
const BUILDER_TEST_BOTFATHER_APP = "tg://resolve?domain=BotFather";
const builderTestDialog = $("#builderTestDialog");
const builderTestLinkInput = $("#builderTestLink");
const builderTestLinkState = $("#builderTestLinkState");
const builderTestTopActions = $("#builderTestTopActions");
const builderTestMethodList = $("#builderTestMethodList");
const builderTestProgress = $("#builderTestProgress");
const builderTestSubject = $("#builderTestSubject");
const builderChecklistList = $("#builderChecklist");
const builderChecklistProgress = $("#builderChecklistProgress");
const builderChecklistSaveEl = $("#builderChecklistSave");
const builderMethodsSaveEl = $("#builderMethodsSave");
const builderClientsList = $("#builderClients");
const builderClientsProgress = $("#builderClientsProgress");
const builderClientsSaveEl = $("#builderClientsSave");
let builderTestMarks = loadBuilderTestMarks();
let builderChecklist = loadBuilderChecklist();
let builderClients = loadBuilderClients();
let builderTestContext = { ref: "", draft: false };
let builderChecklistSaveSeq = 0;
let builderMethodsSaveSeq = 0;
let builderClientsSaveSeq = 0;
let builderTestLastLink = "";

function loadBuilderTestMarks() {
  const map = readJSON(BUILDER_TEST_KEY, {});
  if (!map || typeof map !== "object" || Array.isArray(map)) return {};
  return map;
}

function saveBuilderTestMarks() {
  writeJSON(BUILDER_TEST_KEY, builderTestMarks);
}

function loadBuilderChecklist() {
  const map = readJSON(BUILDER_CHECKLIST_KEY, {});
  if (!map || typeof map !== "object" || Array.isArray(map)) return {};
  return map;
}

function saveBuilderChecklistStore() {
  writeJSON(BUILDER_CHECKLIST_KEY, builderChecklist);
}

function loadBuilderClients() {
  const map = readJSON(BUILDER_CLIENTS_KEY, {});
  if (!map || typeof map !== "object" || Array.isArray(map)) return {};
  return map;
}

function saveBuilderClientsStore() {
  writeJSON(BUILDER_CLIENTS_KEY, builderClients);
}

function cleanChecklistIds(list) {
  return BUILDER_CHECKLIST.map((item) => item.id).filter((id) => Array.isArray(list) && list.includes(id));
}

function cleanMethodIds(list) {
  return BUILDER_TEST_METHODS.map((method) => method.id).filter((id) => Array.isArray(list) && list.includes(id));
}

function cleanClientIds(list) {
  return BUILDER_TEST_CLIENTS.map((client) => client.id).filter((id) => Array.isArray(list) && list.includes(id));
}

function builderChecklistFor(parsed) {
  return cleanChecklistIds(builderChecklist[builderTestKey(parsed)]);
}

function builderClientsFor(parsed) {
  return cleanClientIds(builderClients[builderTestKey(parsed)]);
}

/* The submission this window is working for, when the typed link is the link on that submission. */
function checklistContextFor(parsed) {
  if (!parsed.linkOk || !builderTestContext.ref) return null;
  const submission = submissions.find((item) => item.ref === builderTestContext.ref);
  if (!submission) return null;
  const subParsed = parseBuilderTestLink(submission.link);
  return subParsed.linkOk && builderTestKey(subParsed) === builderTestKey(parsed) ? submission : null;
}

/* Read a t.me link and build the matching Telegram app link (tg://resolve).
   Direct Mini App links use t.me/<bot>/<app> and tg://resolve?...&appname=<app>. */
function parseBuilderTestLink(value) {
  const raw = String(value == null ? "" : value).trim();
  const none = { ok: false, linkOk: false, kind: "empty", problems: [] };
  if (!raw) return { ...none, reason: "Paste your t.me link to build the test links." };
  let url;
  try {
    url = new URL(raw);
  } catch (error) {
    return { ...none, kind: "bad", reason: "This is not a full web address. Start with https://t.me/." };
  }
  if (url.protocol !== "https:") return { ...none, kind: "bad", reason: "The link must start with https://." };
  if (url.username || url.password) return { ...none, kind: "bad", reason: "The link carries a user name or password. Remove that part." };
  const host = url.hostname.toLowerCase();
  if (!/^(t\.me|telegram\.me|telegram\.dog)$/.test(host)) {
    return { ...none, kind: "other", host, reason: `This link points to ${host}, not to t.me. The Telegram app methods need a t.me/<bot> link from @BotFather.` };
  }
  const parts = url.pathname.split("/").filter(Boolean);
  const bot = parts[0] || "";
  if (!/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(bot)) return { ...none, kind: "bad", reason: "The link does not name a Telegram bot. Bot usernames are 5 to 32 letters, digits, or _, and start with a letter. A bot link looks like https://t.me/your_bot." };
  if (parts.length > 2) return { ...none, kind: "bad", reason: "The link has extra parts after the bot name. Use https://t.me/<bot> or https://t.me/<bot>/<app>." };
  const app = parts[1] || "";
  if (app && !/^[A-Za-z0-9_]{1,64}$/.test(app)) return { ...none, kind: "bad", reason: "The Mini App short name in the link has an unexpected form." };
  const start = url.searchParams.get("start") || "";
  const startapp = url.searchParams.get("startapp") || "";
  /* A bare ?startapp flag is valid and opens the bot's Main Mini App with no start value. */
  const hasStartapp = url.searchParams.has("startapp");
  const mode = url.searchParams.get("mode") || "";
  const isMini = Boolean(app) || hasStartapp;
  const problems = [];
  if (start && !/^[A-Za-z0-9_-]{1,64}$/.test(start)) problems.push("The start value must be 1 to 64 letters, digits, _ or -.");
  if (startapp && !/^[A-Za-z0-9_-]{1,512}$/.test(startapp)) problems.push("The startapp value must be 1 to 512 letters, digits, _ or -.");
  if (start && hasStartapp) problems.push("The link has both start and startapp. Telegram reads one. Keep only the one you need.");
  /* Telegram only knows compact and fullscreen for the mode value (see core.telegram.org/api/links). */
  if (mode && !/^(compact|fullscreen)$/.test(mode)) problems.push("The mode value must be compact or fullscreen. Telegram does not use other values.");
  if (mode && !isMini) problems.push("The mode value only works on a Mini App link, like t.me/<bot>/<app>?startapp=value&mode=compact or t.me/<bot>?startapp&mode=compact.");
  if (start && app && !hasStartapp) problems.push("A Mini App link reads startapp, not start. Use ?startapp=value for the Mini App, or t.me/<bot>?start=value for the bot chat.");
  /* Build the links by hand so a bare startapp stays bare (?startapp), as Telegram documents it. */
  const queryBits = [];
  if (start) queryBits.push(`start=${encodeURIComponent(start)}`);
  if (hasStartapp) queryBits.push(startapp ? `startapp=${encodeURIComponent(startapp)}` : "startapp");
  if (mode) queryBits.push(`mode=${encodeURIComponent(mode)}`);
  const webQuery = queryBits.join("&");
  const webUrl = `https://t.me/${bot}${app ? `/${app}` : ""}${webQuery ? `?${webQuery}` : ""}`;
  const tgBits = [`domain=${encodeURIComponent(bot)}`];
  if (app) tgBits.push(`appname=${encodeURIComponent(app)}`);
  const tgUrl = `tg://resolve?${tgBits.concat(queryBits).join("&")}`;
  const storeBot = normalizeBotUsername(backend.bot) || "TeleForgeBot";
  return {
    ok: problems.length === 0,
    linkOk: true,
    kind: app ? "app" : hasStartapp ? "startapp" : "chat",
    bot, app, start, startapp, hasStartapp, mode,
    tgUrl,
    webUrl,
    groupUrl: `https://t.me/${bot}?startgroup=test`,
    problems,
    isStoreBot: bot.toLowerCase() === storeBot.toLowerCase()
  };
}

function builderTestIconLink(href, iconName, label, cls, extra) {
  return `<a class="btn ${cls} testkit-btn" href="${escapeHTML(href)}"${extra || ""}>${icon(iconName)}<span>${escapeHTML(label)}</span></a>`;
}

function builderTestOffBtn(iconName, label) {
  return `<button class="btn btn--light testkit-btn" type="button" disabled>${icon(iconName)}<span>${escapeHTML(label)}</span></button>`;
}

function builderTestCopyBtn(label) {
  return `<button class="btn btn--light testkit-btn" type="button" data-builder-test-copy>${icon("copy")}<span>${escapeHTML(label)}</span></button>`;
}

function builderTestActionHTML(parsed, key) {
  const blank = ' target="_blank" rel="noopener noreferrer"';
  if (key === "web-a") return builderTestIconLink(BUILDER_TEST_WEB_A, "globe", "Open Telegram Web A", "btn--light", blank);
  if (key === "web-k") return builderTestIconLink(BUILDER_TEST_WEB_K, "globe", "Open Telegram Web K", "btn--light", blank);
  if (key === "desktop-get") return builderTestIconLink(BUILDER_TEST_DESKTOP, "download", "Get Telegram Desktop", "btn--light", blank);
  if (key === "botfather") return builderTestIconLink(BUILDER_TEST_BOTFATHER_APP, "send", "Open @BotFather in Telegram", "btn--light");
  if (key === "copy") return builderTestCopyBtn("Copy test link");
  if (!parsed.linkOk) {
    const labels = {
      app: ["send", "Open in Telegram app"],
      web: ["arrow-up-right", "Open t.me link"],
      listing: ["arrow-up-right", "Open listing link"],
      group: ["user", "Open add-to-group link"]
    };
    const pair = labels[key] || ["send", "Open in Telegram"];
    return builderTestOffBtn(pair[0], pair[1]);
  }
  if (key === "chat") return builderTestIconLink(`https://t.me/${encodeURIComponent(parsed.bot)}`, "send", "Open bot chat", "btn--light", blank);
  if (key === "app") return builderTestIconLink(parsed.tgUrl, "send", "Open in Telegram app", "btn--primary");
  if (key === "web") return builderTestIconLink(parsed.webUrl, "arrow-up-right", "Open t.me link", "btn--light", blank);
  if (key === "listing") return builderTestIconLink(parsed.webUrl, "arrow-up-right", "Open listing link", "btn--primary", blank);
  if (key === "group") return builderTestIconLink(parsed.groupUrl, "user", "Open add-to-group link", "btn--light", blank);
  return "";
}

function builderTestBot(parsed) {
  return parsed.linkOk ? `<code>@${escapeHTML(parsed.bot)}</code>` : "your bot";
}

const BUILDER_TEST_METHODS = [
  {
    id: "chat",
    title: "Private chat with your bot",
    tag: "Every Telegram app",
    needsLink: true,
    intro: "Checks the first thing a new user sees, in the app you have installed.",
    steps: (p) => {
      const mini = p.linkOk && (p.kind === "app" || p.kind === "startapp");
      const first = !mini
        ? `Press <strong>Open in Telegram app</strong>. The app opens the chat with ${builderTestBot(p)}.`
        : p.kind === "app"
          ? `Press <strong>Open bot chat</strong> for the bot chat with ${builderTestBot(p)}, or <strong>Open in Telegram app</strong> for the Mini App <code>${escapeHTML(p.app)}</code>.`
          : `Press <strong>Open bot chat</strong> for the bot chat with ${builderTestBot(p)}, or <strong>Open in Telegram app</strong> for the bot's Main Mini App.`;
      return [
        first,
        "Press <strong>Start</strong>, or send <code>/start</code>. A bot only gets <code>/start</code> after a user presses Start.",
        "Try each command you list, then press the bot menu button if you set one.",
        "Close the chat, open the link again, and check the reply is still right."
      ];
    },
    actions: (p) => `${builderTestActionHTML(p, "app")}${builderTestActionHTML(p, p.linkOk && (p.kind === "app" || p.kind === "startapp") ? "chat" : "web")}`
  },
  {
    id: "link",
    title: "Your exact listing link",
    tag: "Link you will list",
    needsLink: true,
    intro: (p) => (p.linkOk && (p.start || p.startapp || p.app)
      ? "Checks the same link you will list, with its start value or Mini App path."
      : "Checks the link you will list. It has no start value yet: add <code>?start=your_value</code> or <code>?startapp=your_value</code> if your bot or Mini App reads one."),
    steps: (p) => [
      "Press <strong>Open listing link</strong>. Telegram must open the bot chat or the Mini App, not a plain web page.",
      "If the link uses <code>?start=</code>, the bot gets <code>/start &lt;value&gt;</code>. Check it answers for that value.",
      "If the link uses <code>?startapp=</code> or <code>t.me/&lt;bot&gt;/&lt;app&gt;</code>, check the Mini App reads <code>start_param</code> from its launch data.",
      "Open the same link a second time. Check it still works after the first use."
    ],
    actions: (p) => `${builderTestActionHTML(p, "listing")}${builderTestActionHTML(p, "copy")}`
  },
  {
    id: "group",
    title: "Private test group or channel",
    tag: "Groups and Channels",
    needsLink: true,
    intro: "Checks how it behaves with more than one person, and with admin rights.",
    steps: (p) => [
      `Make a private test group and add ${builderTestBot(p)} as a member.`,
      "Give the bot admin rights only if the extension needs them. Then test add, remove, and admin-only actions.",
      "Press <strong>Open add-to-group link</strong> to test adding it from a link. Telegram asks you to pick a group, then adds the bot.",
      "Add the bot to a private test channel and check what it answers there."
    ],
    actions: (p) => builderTestActionHTML(p, "group")
  },
  {
    id: "web-a",
    title: "Telegram Web A",
    tag: "Web client",
    needsLink: false,
    intro: "One of the two Telegram web clients in the TeleForge compatibility check. Run the same steps as in the private chat.",
    steps: (p) => [
      "Press <strong>Open Telegram Web A</strong> and sign in.",
      `Open ${builderTestBot(p)} or open the listing link in the browser. Run the main path from start to finish.`,
      "Switch between light and dark theme and check each screen again."
    ],
    actions: (p) => `${builderTestActionHTML(p, "web-a")}${builderTestActionHTML(p, "copy")}`
  },
  {
    id: "web-k",
    title: "Telegram Web K",
    tag: "Web client",
    needsLink: false,
    intro: "The second Telegram web client in the TeleForge compatibility check. It is a different code base from Web A, so test it on its own.",
    steps: (p) => [
      "Press <strong>Open Telegram Web K</strong> and sign in.",
      `Open ${builderTestBot(p)} or open the listing link in the browser. Run the main path from start to finish.`,
      "Open a Mini App from a menu button and from a link, then check the Back button."
    ],
    actions: (p) => `${builderTestActionHTML(p, "web-k")}${builderTestActionHTML(p, "copy")}`
  },
  {
    id: "desktop",
    title: "Telegram Desktop",
    tag: "Desktop app",
    needsLink: true,
    intro: "The desktop app. Mini Apps open in their own window here, and a right click opens the browser tools.",
    steps: (p) => [
      `Press <strong>Open in Telegram app</strong>. If Telegram Desktop is installed, the chat with ${builderTestBot(p)} or the Mini App opens there.`,
      "If nothing opens, get Telegram Desktop, install it, then press the button again.",
      "Resize the window, open the Mini App in full screen, and close it to go back to the chat."
    ],
    actions: (p) => `${builderTestActionHTML(p, "app")}${builderTestActionHTML(p, "desktop-get")}`
  },
  {
    id: "phone",
    title: "Phone (Android or iPhone)",
    tag: "Mobile app",
    needsLink: true,
    intro: "The phone app. Mini Apps run in their own mobile window, and the on-screen keyboard changes the height.",
    steps: (p) => [
      "Press <strong>Copy test link</strong>.",
      "On your phone, open Saved Messages in Telegram and send the link to yourself, then tap it there. The bot or Mini App opens inside Telegram.",
      "Open the keyboard, turn the phone sideways, and press the Back button in a Mini App.",
      "If this page is open on the phone itself, press <strong>Open t.me link</strong> instead."
    ],
    actions: (p) => `${builderTestActionHTML(p, "copy")}${builderTestActionHTML(p, "web")}`
  },
  {
    id: "account",
    title: "A second Telegram account",
    tag: "First-run check",
    needsLink: false,
    intro: "A clean first run as a new user. Catches anything that only works because of your own account or a chat you already have.",
    steps: () => [
      "Add a second account in Telegram (Settings → Add Account), or use another phone.",
      "Open the same link with the second account and go through the main path as a new user.",
      "Check what is saved for the first account, and what the second account sees."
    ],
    actions: (p) => `${p.linkOk ? builderTestActionHTML(p, "listing") : builderTestOffBtn("arrow-up-right", "Open listing link")}`
  }
];

function testProgressStatusHTML(parsed) {
  const ctx = checklistContextFor(parsed);
  if (ctx) return { text: `Ticks save with your submission ${ctx.ref}.`, tone: "ok" };
  if (!parsed.linkOk && (builderTestContext.ref || builderTestContext.draft)) return { text: "This link is not a t.me bot link, so ticks stay in this browser.", tone: "" };
  if (builderTestContext.draft) return { text: "Your ticks save with the submission when you send the builder form.", tone: "" };
  if (builderTestContext.ref) return { text: "This link is not the link on your submission, so ticks stay in this browser.", tone: "" };
  return { text: "Open this window from the builder form or from My extensions to save ticks with a submission.", tone: "" };
}

function builderChecklistProgressHTML(parsed) {
  const list = builderChecklistFor(parsed);
  const total = BUILDER_CHECKLIST.length;
  return `<span>${icon("check")}<strong>${list.length} of ${total}</strong> ticked</span>${list.length ? `<button class="mini-link testkit-reset" type="button" data-builder-checklist-reset>Clear checklist</button>` : ""}`;
}

function builderChecklistHTML(parsed) {
  const list = builderChecklistFor(parsed);
  return BUILDER_CHECKLIST.map((item) => {
    const done = list.includes(item.id);
    return `
      <li class="testcheck-item${done ? " is-done" : ""}">
        <label class="testcheck-row">
          <input type="checkbox" data-builder-checklist-item="${item.id}"${done ? " checked" : ""}>
          <span class="testcheck-copy"><strong>${escapeHTML(item.label)}</strong><small>${escapeHTML(item.hint)}</small></span>
        </label>
      </li>`;
  }).join("");
}

function builderClientsProgressHTML(parsed) {
  const list = builderClientsFor(parsed);
  const total = BUILDER_TEST_CLIENTS.length;
  return `<span>${icon("check")}<strong>${list.length} of ${total}</strong> clients</span>${list.length ? `<button class="mini-link testkit-reset" type="button" data-builder-clients-reset>Clear clients</button>` : ""}`;
}

function builderClientsHTML(parsed) {
  const list = builderClientsFor(parsed);
  return BUILDER_TEST_CLIENTS.map((item) => {
    const done = list.includes(item.id);
    return `
      <li class="testcheck-item${done ? " is-done" : ""}">
        <label class="testcheck-row">
          <input type="checkbox" data-builder-client-item="${item.id}"${done ? " checked" : ""}>
          <span class="testcheck-copy"><strong>${escapeHTML(item.label)}</strong><small>${escapeHTML(item.hint)}</small></span>
        </label>
      </li>`;
  }).join("");
}

function builderClientsStatus() {
  if (!builderClientsSaveEl) return;
  const parsed = parseBuilderTestLink(builderTestLinkInput ? builderTestLinkInput.value : "");
  const state = testProgressStatusHTML(parsed);
  builderClientsSaveEl.textContent = state.text;
  builderClientsSaveEl.dataset.tone = state.tone;
}

function setBuilderClientsStatus(text, tone) {
  if (!builderClientsSaveEl) return;
  builderClientsSaveEl.textContent = text;
  builderClientsSaveEl.dataset.tone = tone || "";
}

function builderChecklistStatus() {
  if (!builderChecklistSaveEl) return;
  const parsed = parseBuilderTestLink(builderTestLinkInput ? builderTestLinkInput.value : "");
  const state = testProgressStatusHTML(parsed);
  builderChecklistSaveEl.textContent = state.text;
  builderChecklistSaveEl.dataset.tone = state.tone;
}

function setBuilderChecklistStatus(text, tone) {
  if (!builderChecklistSaveEl) return;
  builderChecklistSaveEl.textContent = text;
  builderChecklistSaveEl.dataset.tone = tone || "";
}

function builderMethodsStatus() {
  if (!builderMethodsSaveEl) return;
  const parsed = parseBuilderTestLink(builderTestLinkInput ? builderTestLinkInput.value : "");
  const state = testProgressStatusHTML(parsed);
  builderMethodsSaveEl.textContent = state.text;
  builderMethodsSaveEl.dataset.tone = state.tone;
}

function setBuilderMethodsStatus(text, tone) {
  if (!builderMethodsSaveEl) return;
  builderMethodsSaveEl.textContent = text;
  builderMethodsSaveEl.dataset.tone = tone || "";
}

/* Save the current ticks to the submission (server when signed in, local demo list otherwise).
   kind is "checklist" (the Test checklist), "clients" (Telegram clients tested on), or "methods" (the Tested ticks under The methods). */
function persistBuilderTestProgress(kind, parsed, list) {
  const setStatus = kind === "methods" ? setBuilderMethodsStatus : kind === "clients" ? setBuilderClientsStatus : setBuilderChecklistStatus;
  const clean = kind === "methods" ? cleanMethodIds : kind === "clients" ? cleanClientIds : cleanChecklistIds;
  const ctx = checklistContextFor(parsed);
  if (!ctx) {
    const state = testProgressStatusHTML(parsed);
    setStatus(state.text, state.tone);
    return;
  }
  if (ctx.status === "approved" || ctx.status === "rejected") {
    setStatus("This submission is closed, so ticks stay in this browser.", "");
    return;
  }
  if (!backend.available || !currentUser) {
    ctx[kind] = list.slice();
    saveLocalSubmissions();
    setStatus(`Saved in this browser with your submission ${ctx.ref}.`, "ok");
    return;
  }
  const seq = kind === "methods" ? ++builderMethodsSaveSeq : kind === "clients" ? ++builderClientsSaveSeq : ++builderChecklistSaveSeq;
  const current = () => (kind === "methods" ? builderMethodsSaveSeq : kind === "clients" ? builderClientsSaveSeq : builderChecklistSaveSeq);
  const ref = ctx.ref;
  setStatus("Saving to your submission…", "saving");
  apiFetch(`me/submissions/${encodeURIComponent(ref)}/${kind}`, { method: "PATCH", body: { [kind]: list } }).then((result) => {
    if (seq !== current()) return;
    const submission = submissions.find((item) => item.ref === ref);
    if (submission && result && Array.isArray(result[kind])) submission[kind] = clean(result[kind]);
    setStatus(`Saved with your submission ${ref}.`, "ok");
  }).catch((error) => {
    if (seq !== current()) return;
    if (error && error.status === 401) {
      setStatus("Sign in again to save ticks to your submission. They stay in this browser for now.", "error");
      return;
    }
    setStatus("Could not save to your submission. Ticks stay in this browser.", "error");
  });
}

function persistBuilderChecklist(parsed, list) {
  persistBuilderTestProgress("checklist", parsed, list);
}

function persistBuilderMethods(parsed, list) {
  persistBuilderTestProgress("methods", parsed, list);
}

function persistBuilderClients(parsed, list) {
  persistBuilderTestProgress("clients", parsed, list);
}

/* Ticks sent with the builder form. Local ticks for the link win; else the submission's saved list stays. */
function progressForSubmission(kind, link) {
  const parsed = parseBuilderTestLink(link);
  if (!parsed.linkOk) return [];
  const key = builderTestKey(parsed);
  if (kind === "methods") {
    if (Object.prototype.hasOwnProperty.call(builderTestMarks, key)) return builderTestMarksFor(parsed).list;
  } else if (kind === "clients") {
    if (Object.prototype.hasOwnProperty.call(builderClients, key)) return builderClientsFor(parsed);
  } else if (Object.prototype.hasOwnProperty.call(builderChecklist, key)) {
    return builderChecklistFor(parsed);
  }
  if (editingRef) {
    const submission = submissions.find((item) => item.ref === editingRef);
    if (submission) {
      const subParsed = parseBuilderTestLink(submission.link);
      if (subParsed.linkOk && builderTestKey(subParsed) === key) {
        return kind === "methods" ? cleanMethodIds(submission.methods) : kind === "clients" ? cleanClientIds(submission.clients) : cleanChecklistIds(submission.checklist);
      }
    }
  }
  return [];
}

function checklistForSubmission(link) {
  return progressForSubmission("checklist", link);
}

function methodsForSubmission(link) {
  return progressForSubmission("methods", link);
}

function clientsForSubmission(link) {
  return progressForSubmission("clients", link);
}

function builderTestKey(parsed) {
  if (!parsed.linkOk) return "no-link";
  return `${parsed.bot.toLowerCase()}${parsed.app ? "/" + parsed.app.toLowerCase() : ""}`;
}

function builderTestMarksFor(parsed) {
  const key = builderTestKey(parsed);
  const saved = Array.isArray(builderTestMarks[key]) ? builderTestMarks[key] : [];
  return { key, list: saved.filter((id) => BUILDER_TEST_METHODS.some((method) => method.id === id)) };
}

function builderTestProgressHTML(parsed) {
  const { list } = builderTestMarksFor(parsed);
  const total = BUILDER_TEST_METHODS.length;
  return `<span>${icon("check")}<strong>${list.length} of ${total}</strong> methods ticked</span>${list.length ? `<button class="mini-link testkit-reset" type="button" data-builder-test-reset>Clear ticks</button>` : ""}`;
}

function builderTestLinkStateHTML(parsed) {
  if (!parsed.linkOk) {
    const bad = parsed.kind === "bad" || parsed.kind === "other";
    const hint = parsed.kind === "empty"
      ? "Get a bot link from @BotFather: send <code>/newbot</code>, then use <code>https://t.me/&lt;your_bot&gt;</code>. For a Mini App, send <code>/newapp</code> to get a <code>t.me/&lt;bot&gt;/&lt;app&gt;</code> link."
      : "Use the t.me link from @BotFather. Send <code>/newbot</code> for a bot chat link, or <code>/newapp</code> for a Mini App link.";
    return `<p class="testkit-state-line testkit-state-line--${bad ? "bad" : "info"}">${icon(bad ? "close" : "send")}<span>${escapeHTML(parsed.reason)}</span></p>
      <p class="testkit-state-line testkit-state-line--info">${icon("bolt")}<span>${hint}</span></p>
      <a class="testkit-botfather" href="${BUILDER_TEST_BOTFATHER_APP}">${icon("send")}<span>Open @BotFather in Telegram</span></a>`;
  }
  const bot = escapeHTML(parsed.bot);
  const kindLine = parsed.kind === "app"
    ? `Mini App link: <strong>@${bot} / ${escapeHTML(parsed.app)}</strong>${parsed.startapp ? ` · start value <code>${escapeHTML(parsed.startapp)}</code>` : ""}`
    : parsed.kind === "startapp"
      ? `Main Mini App link: <strong>@${bot}</strong>${parsed.startapp ? ` · start value <code>${escapeHTML(parsed.startapp)}</code>` : ""}`
      : parsed.start
        ? `Bot chat link: <strong>@${bot}</strong> · start value <code>${escapeHTML(parsed.start)}</code>`
        : `Bot chat link: <strong>@${bot}</strong> · no start value`;
  const chips = [
    `<span class="testkit-chip testkit-chip--ok">${icon("check")}HTTPS on t.me</span>`,
    `<span class="testkit-chip testkit-chip--ok">${icon("check")}Bot @${bot}</span>`
  ];
  if (parsed.app) chips.push(`<span class="testkit-chip testkit-chip--ok">${icon("check")}Mini App ${escapeHTML(parsed.app)}</span>`);
  if (parsed.hasStartapp && !parsed.app) chips.push(`<span class="testkit-chip testkit-chip--ok">${icon("check")}Main Mini App</span>`);
  if (parsed.start || parsed.startapp) chips.push(`<span class="testkit-chip testkit-chip--ok">${icon("check")}Start value</span>`);
  if (parsed.mode) chips.push(`<span class="testkit-chip testkit-chip--ok">${icon("check")}Mode ${escapeHTML(parsed.mode)}</span>`);
  const hasProblem = parsed.problems.length > 0;
  const problems = hasProblem
    ? `<p class="testkit-state-line testkit-state-line--warn">${icon("bolt")}<span>${escapeHTML(parsed.problems.join(" "))}</span></p>`
    : "";
  const storeNote = parsed.isStoreBot
    ? `<p class="testkit-state-line testkit-state-line--info">${icon("shield")}<span>This is the TeleForge store bot. For your own test, use the t.me link of your own bot.</span></p>`
    : "";
  return `<p class="testkit-state-line testkit-state-line--${hasProblem ? "warn" : "ok"}">${icon(hasProblem ? "bolt" : "check")}<span>${kindLine}</span></p>
    <div class="testkit-chips">${chips.join("")}</div>${problems}${storeNote}`;
}

function builderTestTopActionsHTML(parsed) {
  if (!parsed.linkOk) {
    return `${builderTestOffBtn("send", "Open in Telegram app")}${builderTestOffBtn("arrow-up-right", "Open t.me link")}
      <p class="testkit-tgline">The app buttons turn on when your link is a t.me bot link.</p>`;
  }
  return `${builderTestIconLink(parsed.tgUrl, "send", "Open in Telegram app", "btn--primary")}${builderTestIconLink(parsed.webUrl, "arrow-up-right", "Open t.me link", "btn--light", ' target="_blank" rel="noopener noreferrer"')}
    <p class="testkit-tgline">App link: <code>${escapeHTML(parsed.tgUrl)}</code></p>`;
}

function builderTestMethodHTML(method, index, parsed, marks) {
  const steps = (method.steps(parsed) || []).map((step) => `<li>${step}</li>`).join("");
  const intro = typeof method.intro === "function" ? method.intro(parsed) : method.intro;
  const marked = marks.includes(method.id);
  const note = method.needsLink && !parsed.linkOk
    ? `<p class="testkit-note">Add a t.me bot link above to turn the app buttons on. The steps still apply.</p>`
    : "";
  return `
    <article class="testkit-item${marked ? " is-done" : ""}" data-test-method="${method.id}">
      <div class="testkit-item-head">
        <span class="testkit-num" aria-hidden="true">${index + 1}</span>
        <div class="testkit-item-title">
          <strong>${escapeHTML(method.title)}</strong>
          <span class="testkit-tag">${escapeHTML(method.tag)}</span>
        </div>
        <label class="testkit-check"><input type="checkbox" data-builder-test-mark="${method.id}"${marked ? " checked" : ""}><span>Tested</span></label>
      </div>
      <p class="testkit-intro">${intro}</p>
      <ol class="testkit-steps">${steps}</ol>
      <div class="testkit-actions">${method.actions(parsed)}${note}</div>
    </article>`;
}

function renderBuilderTest() {
  if (!builderTestDialog) return;
  const parsed = parseBuilderTestLink(builderTestLinkInput ? builderTestLinkInput.value : "");
  const { list } = builderTestMarksFor(parsed);
  if (builderTestLinkState) builderTestLinkState.innerHTML = builderTestLinkStateHTML(parsed);
  if (builderTestTopActions) builderTestTopActions.innerHTML = builderTestTopActionsHTML(parsed);
  if (builderTestMethodList) {
    builderTestMethodList.innerHTML = BUILDER_TEST_METHODS.map((method, index) => builderTestMethodHTML(method, index, parsed, list)).join("");
  }
  if (builderTestProgress) builderTestProgress.innerHTML = builderTestProgressHTML(parsed);
  if (builderChecklistList) builderChecklistList.innerHTML = builderChecklistHTML(parsed);
  if (builderChecklistProgress) builderChecklistProgress.innerHTML = builderChecklistProgressHTML(parsed);
  if (builderClientsList) builderClientsList.innerHTML = builderClientsHTML(parsed);
  if (builderClientsProgress) builderClientsProgress.innerHTML = builderClientsProgressHTML(parsed);
  builderChecklistStatus();
  builderClientsStatus();
  builderMethodsStatus();
}

function openBuilderTestDialog(link, options = {}) {
  closeMobileNav();
  if (!builderTestDialog) return;
  const value = String(link || "").trim();
  if (builderTestLinkInput) builderTestLinkInput.value = value;
  if (value) builderTestLastLink = value;
  builderTestContext = { ref: String(options.subRef || ""), draft: Boolean(options.draft) && !options.subRef };
  builderChecklistSaveSeq += 1;
  builderMethodsSaveSeq += 1;
  builderClientsSaveSeq += 1;
  /* The submission keeps the saved progress, so it wins over an older local copy for this link. */
  const startParsed = parseBuilderTestLink(value);
  const startCtx = checklistContextFor(startParsed);
  if (startCtx) {
    const startKey = builderTestKey(startParsed);
    builderChecklist[startKey] = cleanChecklistIds(startCtx.checklist);
    saveBuilderChecklistStore();
    builderClients[startKey] = cleanClientIds(startCtx.clients);
    saveBuilderClientsStore();
    if (Array.isArray(startCtx.methods)) {
      const methodIds = cleanMethodIds(startCtx.methods);
      if (methodIds.length) builderTestMarks[startKey] = methodIds;
      else delete builderTestMarks[startKey];
      saveBuilderTestMarks();
    }
  }
  const name = String(options.name || "").trim();
  if (builderTestSubject) {
    builderTestSubject.hidden = !name;
    builderTestSubject.textContent = name ? `Testing ${name}` : "";
  }
  renderBuilderTest();
  openDialog(builderTestDialog);
  builderTestDialog.scrollTop = 0;
}

function closeBuilderTestDialog() {
  if (builderTestDialog && builderTestDialog.open) builderTestDialog.close();
}

/* ---------- AI review log: a separate window for reviewers ---------- */
const AI_OUTCOME_META = {
  approve: { label: "Accepted by AI", cls: "approve", icon: "check" },
  reject: { label: "Rejected by AI", cls: "reject", icon: "close" },
  human: { label: "Left for a person", cls: "human", icon: "clock" },
  error: { label: "AI did not answer", cls: "error", icon: "bell" }
};
const AI_LISTING_STATUS = { approved: "Live", rejected: "Not accepted", changes_requested: "Changes asked", pending: "In review" };

function aiReviewCardHTML(item) {
  const meta = AI_OUTCOME_META[item.outcome] || AI_OUTCOME_META.human;
  const ai = item.ai && typeof item.ai === "object" ? item.ai : {};
  const when = formatRelative(ai.at || item.reviewedAt || item.createdAt);
  const ref = escapeHTML(item.ref);
  const engine = item.engine && typeof item.engine === "object" ? item.engine : {};
  const scores = ["security", "performance", "efficiency"].map((group) => {
    const value = Number(engine[group]) || 0;
    return `
      <div class="engine-score" data-group="${group}" data-score="${value}" data-tone="${engineScoreTone(value)}">
        <span>${ENGINE_GROUP_LABELS[group]}</span>
        <strong>${value}</strong>
      </div>`;
  }).join("");
  const now = AI_LISTING_STATUS[item.status] || "In review";
  const after = item.overridden
    ? ` · changed by a reviewer after the AI check${item.reviewedBy ? ` (${escapeHTML(item.reviewedBy)})` : ""}`
    : (item.decidedByAi ? " · published or closed by the AI check" : "");
  return `
    <article class="admin-item ai-review-item" data-ai-review="${ref}" data-outcome="${escapeHTML(item.outcome)}">
      <div class="admin-item-top">
        <strong>${escapeHTML(item.name)}</strong>
        <span class="engine-chip engine-chip--${meta.cls}">${icon(meta.icon)}<span>${meta.label}</span></span>
      </div>
      <p class="ai-review-facts">${escapeHTML(item.builderName || "Unknown builder")} · ${escapeHTML(categoryLabel(item.category))} · ${escapeHTML(when)} · Ref ${ref}</p>
      <p class="ai-review-status">${icon("shield")}<span><strong>Listing now: ${now}</strong>${after}</span></p>
      ${adminEngineAiReportHTML(item.ai)}
      <details class="engine-checks ai-review-checks">
        <summary>Show rule scores and final summary</summary>
        <div class="engine-scores">${scores}</div>
        <p class="engine-summary">${escapeHTML(engine.summary || "")}</p>
      </details>
      ${item.publishedId ? `<a class="mini-link admin-view-link" href="#/extension/${escapeHTML(item.publishedId)}" data-close-ai-reviews>View live listing ${icon("arrow-right")}</a>` : ""}
    </article>`;
}

function renderAiReviews() {
  if (!aiReviewsList) return;
  aiReviewsList.removeAttribute("aria-busy");
  const data = aiReviewsData;
  const counts = (data && data.counts) || { total: 0, approve: 0, reject: 0, human: 0, error: 0, overridden: 0 };
  if (aiReviewsSummary) {
    aiReviewsSummary.innerHTML = `
      <span class="ai-reviews-total">${escapeHTML(String(counts.total))} checked by the AI second pass</span>
      <span class="ai-reviews-chips">
        <span class="engine-chip engine-chip--approve">${icon("check")}<span>${escapeHTML(String(counts.approve))} accepted</span></span>
        <span class="engine-chip engine-chip--reject">${icon("close")}<span>${escapeHTML(String(counts.reject))} rejected</span></span>
        <span class="engine-chip engine-chip--human">${icon("clock")}<span>${escapeHTML(String(counts.human))} left for a person</span></span>
        <span class="engine-chip engine-chip--error">${icon("bell")}<span>${escapeHTML(String(counts.error))} no answer</span></span>
      </span>`;
  }
  if (aiReviewsFilters) {
    const filters = [["all", "All"], ["approve", "Accepted by AI"], ["reject", "Rejected by AI"], ["human", "Left for a person"], ["error", "No answer"]];
    aiReviewsFilters.innerHTML = filters.map(([key, label]) => `<button class="admin-tab ai-filter${aiReviewFilter === key ? " is-active" : ""}" type="button" data-ai-filter="${key}" aria-pressed="${aiReviewFilter === key}">${label} <span class="count-pill">${escapeHTML(String(key === "all" ? counts.total : counts[key]))}</span></button>`).join("");
  }
  const all = Array.isArray(data && data.items) ? data.items : [];
  const list = aiReviewFilter === "all" ? all : all.filter((item) => item.outcome === aiReviewFilter);
  if (!list.length) {
    aiReviewsList.innerHTML = `
      <div class="admin-empty">
        <span class="admin-empty-icon" aria-hidden="true">${icon("sparkles")}</span>
        <strong>${all.length ? "No AI reviews in this filter" : "No AI reviews yet"}</strong>
        <p>${all.length ? "Pick another filter to see the rest." : "When the AI second pass checks a hard submission, the answer shows here. With no AI key set, hard cases go to a person and nothing shows here."}</p>
      </div>`;
    return;
  }
  aiReviewsList.innerHTML = list.map(aiReviewCardHTML).join("");
}

async function loadAiReviews() {
  if (!aiReviewsList) return;
  const token = (aiReviewsToken += 1);
  aiReviewsList.setAttribute("aria-busy", "true");
  /* Clear the previous counts and filters so only the loading line shows until the new answer arrives. */
  if (aiReviewsSummary) aiReviewsSummary.innerHTML = "";
  if (aiReviewsFilters) aiReviewsFilters.innerHTML = "";
  aiReviewsList.innerHTML = `<p class="ai-reviews-loading" role="status"><span class="flight-line" aria-hidden="true"></span><span>Loading AI reviews…</span></p>`;
  try {
    const data = await apiFetch("admin/ai-reviews");
    if (token !== aiReviewsToken) return;
    aiReviewsData = data;
    renderAiReviews();
  } catch (error) {
    if (token !== aiReviewsToken) return;
    aiReviewsList.removeAttribute("aria-busy");
    if (error.status === 401 || error.status === 403) {
      aiReviewsDialog.close();
      handleSessionLost();
      return;
    }
    aiReviewsList.innerHTML = `
      <div class="admin-empty admin-empty--error" role="alert">
        <span class="admin-empty-icon" aria-hidden="true">${icon("bell")}</span>
        <strong>Could not load AI reviews</strong>
        <p>${escapeHTML(error.message || "The list did not load. Check your connection and try again.")}</p>
        <button class="btn btn--primary admin-empty-btn" type="button" data-ai-refresh>${icon("loop")}<span>Try again</span></button>
      </div>`;
  }
}

async function openAiReviewsDialog() {
  closeMobileNav();
  if (!currentUser || currentUser.role !== "admin") {
    showToast("Only reviewers can open the AI review log.");
    return;
  }
  [accountDialog, libraryDialog, formDialog, adminDialog, adminPanelDialog].forEach((dialog) => {
    if (dialog && dialog.open) dialog.close();
  });
  aiReviewFilter = "all";
  aiReviewsData = null;
  openDialog(aiReviewsDialog);
  aiReviewsDialog.scrollTop = 0;
  await loadAiReviews();
  const firstFilter = aiReviewsDialog.querySelector("[data-ai-filter]");
  if (firstFilter) firstFilter.focus({ preventScroll: true });
}

/* ---------- Admin panel: one window to run the store ---------- */
const adminPanelDialog = $("#adminPanelDialog");
const adminPanelBody = $("#adminPanelBody");
const panelEditDialog = $("#panelEditDialog");
const panelListingForm = $("#panelListingForm");
const panelListingMediaList = $("#panelListingMediaList");
const panelListingMediaInput = $("#panelListingMediaInput");
const panelMediaProgressEl = $("#panelListingMediaProgress");
const panelRestoreDialog = $("#panelRestoreDialog");
const panelRestoreFile = $("#panelRestoreFile");
const panelRestorePassword = $("#panelRestorePassword");
const panelRoleDialog = $("#panelRoleDialog");
const panelRoleForm = $("#panelRoleForm");
const panelRolePassword = $("#panelRolePassword");
const panelRoleError = $("#panelRoleError");
const panelRoleLead = $("#panelRoleLead");
let pendingRoleChange = null;
let panelRoleBusy = false;
let panelRestoreBackup = null;
let panelRestoreArchive = null;
let panelRestorePreview = null;
let panelRestorePreviewSeq = 0;
let panelRestoreBusy = false;
let adminPanelData = null;
let adminPanelTab = "overview";
let adminPanelError = "";
let adminPanelUserFilter = "";
/* "all" shows every account; "active" shows only accounts signed in on a device right now (sessions > 0). */
let adminPanelUserSessions = "all";
let adminPanelListingFilter = "";
let adminPanelUserPage = 1;
let adminPanelListingPage = 1;
let adminPanelReportFilter = "";
let adminPanelReportStatus = "open";
let adminPanelReportHideResolved = true;
let adminPanelLogFilter = "";
let adminPanelLogType = "all";
let adminPanelPending = null;
let adminPanelBusy = false;
let adminPanelShare = null;
let adminPanelEditId = "";
let adminPanelLoading = false;
let adminPanelRequestSeq = 0;
let adminPanelLoadedAt = 0;
let panelEditStale = false;
let panelListingMedia = [];
let panelListingMediaBusy = false;
let panelMediaFailedFiles = [];
let panelMediaErrorText = "";
let panelUploadProgress = [];
let panelProgressSeq = 0;
let panelListingSaving = false;
const ADMIN_PANEL_LISTING_PAGE_SIZE = 5;
const ADMIN_PANEL_USER_PAGE_SIZE = 8;

const PANEL_LOG_META = {
  approve: { label: "Approved", icon: "check" },
  changes: { label: "Changes asked", icon: "pen" },
  reject: { label: "Rejected", icon: "close" },
  settings: { label: "Settings", icon: "shield" },
  "auto-review": { label: "Auto-review", icon: "sparkles" },
  notice: { label: "Notice", icon: "bell" },
  compat: { label: "Compatibility", icon: "bolt" },
  "compat-client": { label: "Telegram change", icon: "loop" },
  "user-role": { label: "Role", icon: "user" },
  "user-reset-password": { label: "Reset link made", icon: "lock" },
  "user-sign-out": { label: "Signed out", icon: "arrow-right" },
  "user-suspend": { label: "Suspended", icon: "lock" },
  "user-restore": { label: "Restored", icon: "check" },
  "user-create": { label: "New reviewer", icon: "shield" },
  "user-invite": { label: "Invite sent", icon: "send" },
  "user-invite-revoke": { label: "Invite cancelled", icon: "close" },
  "user-invite-accept": { label: "Reviewer joined", icon: "check" },
  "listing-edit": { label: "Listing edited", icon: "pen" },
  "listing-restore": { label: "Listing restored", icon: "loop" },
  "report-done": { label: "Report marked done", icon: "check" },
  "report-dismissed": { label: "Report dismissed", icon: "close" },
  "backup-restore": { label: "Backup restored", icon: "loop" }
};
const PANEL_HANDLER_LABELS = { webhook: "Webhook", polling: "Long polling", off: "Off · no bot token", "no-url": "No webhook URL set" };

function panelBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

function panelUptime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const mins = Math.floor((total % 3600) / 60);
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function panelDate(value) {
  if (!value) return "Unknown";
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return "Unknown";
  try {
    return new Date(time).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  } catch (error) {
    return new Date(time).toISOString().slice(0, 10);
  }
}

function panelStatCard(key, label, value, hint) {
  return `<div class="panel-stat" data-panel-stat="${escapeHTML(key)}">
      <span class="panel-stat-label">${escapeHTML(label)}</span>
      <strong>${escapeHTML(String(value))}</strong>
      <span class="panel-stat-hint">${escapeHTML(hint)}</span>
    </div>`;
}

function panelCompatSummaryText(summary) {
  const parts = ["ok", "limited", "outdated", "broken", "unchecked"].map((state) => {
    const meta = compatMeta(state);
    return `${Number(summary[state]) || 0} ${meta.label.toLowerCase()}`;
  });
  return parts.join(" · ");
}

function panelServerFactsHTML(ov) {
  const server = ov.server || {};
  const tg = server.telegram || {};
  const ai = server.ai || {};
  const engine = (adminPanelData && adminPanelData.engine) || {};
  const compat = ov.compat || {};
  const aiReady = Boolean(ai.configured);
  const aiText = !aiReady
    ? "No AI key set. Hard cases go to a person."
    : `${ai.active ? "On for hard cases" : (engine.enabled && engine.ai.enabled ? "On for hard cases" : "Key set, but turned off")} · ${ai.model || "model"}${ai.provider ? ` at ${ai.provider}` : ""}`;
  const rows = [
    ["TeleForge server", `Running for ${panelUptime(server.uptimeSeconds)} · started ${panelDate(server.startedAt)}`],
    ["Telegram bot", `${tg.bot ? `@${tg.bot}` : "No bot name"} · ${PANEL_HANDLER_LABELS[tg.handler] || tg.handler || "Unknown"} · handoff: ${tg.mode === "miniapp" ? "Mini App" : "Bot chat"}`],
    ["Email (SMTP)", server.mail ? "On. Review decision emails and password resets go out." : "Off. Sign-up, password reset, and review emails are paused."],
    ["Auto-review engine", `${engine.enabled ? "On" : "Off"} · accept at score ${engine.minScore}+ and security ${engine.minSecurity}+ · auto-accept ${engine.autoApprove ? "on" : "off"} · auto-reject ${engine.autoReject ? "on" : "off"}`],
    ["AI second pass", aiText],
    ["Compatibility watch", `${panelCompatSummaryText(compat.summary || {})} · a check is out of date after ${compat.staleDays || 120} days`],
    ["Data file", `db.json: ${panelBytes(server.dataBytes)} · media folder: ${Number(server.mediaFiles) || 0} file(s), ${panelBytes(server.mediaBytes)}`],
    ["Backups", `${Number((server.backups || {}).count) || 0} rolling backup${(Number((server.backups || {}).count) || 0) === 1 ? "" : "s"} kept (last ${Number((server.backups || {}).keep) || 20})${(server.backups || {}).latestAt ? ` · latest ${panelDate(server.backups.latestAt)}` : " · none yet"}${(Number((server.backups || {}).corruptCount) || 0) ? ` · ${Number(server.backups.corruptCount)} damaged file${Number(server.backups.corruptCount) === 1 ? "" : "s"} kept` : ""}`],
    ["Media backups", `${Number((server.mediaBackups || {}).count) || 0} rolling snapshot${(Number((server.mediaBackups || {}).count) || 0) === 1 ? "" : "s"} kept (last ${Number((server.mediaBackups || {}).keep) || 20})${(server.mediaBackups || {}).latestAt ? ` · latest ${panelDate(server.mediaBackups.latestAt)}` : " · none yet"}${Number((server.mediaBackups || {}).files) ? ` · ${Number(server.mediaBackups.files)} file${Number(server.mediaBackups.files) === 1 ? "" : "s"}` : ""}`]
  ];
  return `<dl class="panel-facts">${rows.map(([label, value]) => `<div><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value)}</dd></div>`).join("")}</dl>`;
}

async function downloadStoreBackup(button) {
  if (button && button.dataset.busy === "1") return;
  if (button) button.dataset.busy = "1";
  try {
    const res = await fetch("/api/admin/backup", { credentials: "same-origin", cache: "no-store", headers: { "X-Requested-With": "telestore" } });
    if (res.status === 401 || res.status === 403) {
      adminPanelDialog.close();
      handleSessionLost();
      return;
    }
    if (!res.ok) throw new Error("Could not download the backup. Try again.");
    const blob = await res.blob();
    const match = String(res.headers.get("Content-Disposition") || "").match(/filename="([^"]+)"/);
    const filename = match ? match[1] : "teleforge-backup.tar";
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Backup file downloaded: ${filename}`);
  } catch (error) {
    showToast(error.message || "Could not download the backup. Try again.");
  } finally {
    if (button) delete button.dataset.busy;
  }
}

function restoreBackupProblem(raw) {
  const pick = "Choose a file made with Download backup in the admin panel.";
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return `This file is not a TeleForge store backup. ${pick}`;
  if (raw.format === "telestore-backup") return `That is a Backup & sync settings file, not a store backup. ${pick}`;
  if (!Array.isArray(raw.users) || !raw.users.length) return `This file is not a TeleForge store backup: it has no accounts. ${pick}`;
  if (!raw.users.every((user) => user && typeof user === "object" && typeof user.id === "string" && user.id && typeof user.email === "string" && user.email)) {
    return `This file is not a TeleForge store backup: an account record is damaged. ${pick}`;
  }
  for (const [key, label] of [["submissions", "submissions"], ["published", "live listings"], ["saved", "saved lists"], ["sessions", "signed-in sessions"], ["issueReports", "bug reports"], ["notifications", "notices"]]) {
    if (raw[key] !== undefined && !Array.isArray(raw[key])) return `This file is not a TeleForge store backup: the ${label} list is damaged. ${pick}`;
  }
  return "";
}

function setPanelRestoreError(message) {
  const el = $("#panelRestoreError");
  if (!el) return;
  el.textContent = message || "";
  el.hidden = !message;
}

function setPanelRestoreConfirm(disabled, label = "Restore backup") {
  const confirmBtn = $("#panelRestoreConfirm");
  if (!confirmBtn) return;
  confirmBtn.disabled = Boolean(disabled);
  confirmBtn.textContent = label;
  confirmBtn.classList.remove("is-loading");
  confirmBtn.removeAttribute("aria-busy");
}

const RESTORE_PREVIEW_FIELD_LABELS = {
  name: "name", email: "email", role: "role", suspended: "suspension", verified: "email check", password: "password",
  ref: "reference", category: "category", pitch: "pitch", link: "link", publishedAt: "publish date", media: "showcase files"
};

function restorePreviewFieldText(fields, changes) {
  return (Array.isArray(fields) ? fields : []).map((field) => {
    const label = RESTORE_PREVIEW_FIELD_LABELS[field] || field;
    const change = changes && changes[field];
    if (!change || field === "password" || field === "pitch" || field === "link") return label;
    const from = String(change.from == null ? "" : change.from).slice(0, 80);
    const to = String(change.to == null ? "" : change.to).slice(0, 80);
    return `${label} (${from} → ${to})`;
  }).join(", ");
}

function restorePreviewLine(mark, tone, title, detail) {
  return `<li><span class="restore-preview-mark restore-preview-mark--${tone}" aria-hidden="true">${mark}</span><span class="restore-preview-item"><strong>${escapeHTML(title || "Untitled")}</strong>${detail ? `<small>${escapeHTML(detail)}</small>` : ""}</span></li>`;
}

function restorePreviewUserLine(mark, tone, user, extra) {
  const role = user.role === "admin" ? "reviewer" : "user";
  const detail = [user.email || "No email", role, user.suspended ? "suspended" : "", user.verified === false ? "email not verified" : "", extra || ""].filter(Boolean).join(" · ");
  return restorePreviewLine(mark, tone, user.name || user.email || "Unnamed account", detail);
}

function renderPanelRestorePreview(preview) {
  const el = $("#panelRestorePreview");
  if (!el) return;
  if (!preview || !preview.ok) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  const accounts = preview.accounts || {};
  const listings = preview.listings || {};
  const media = preview.media || {};
  const reviewers = preview.reviewerAccess || {};
  const subs = preview.submissions || {};
  const list = (value) => (Array.isArray(value) ? value : []);
  const countPair = (before, after) => `${Number(before) || 0} → ${Number(after) || 0}`;
  const changeSummary = (added, removed, changed) => {
    const parts = [];
    if (added) parts.push(`${added} added`);
    if (removed) parts.push(`${removed} removed`);
    if (changed) parts.push(`${changed} changed`);
    return parts.length ? parts.join(" · ") : "No changes";
  };
  const listHTML = (items, label) => `<ul class="restore-preview-list" aria-label="${escapeHTML(label)}">${items.join("")}</ul>`;

  const accountItems = [];
  list(accounts.added).forEach((user) => accountItems.push(restorePreviewUserLine("+", "add", user, "added from the backup")));
  list(accounts.removed).forEach((user) => accountItems.push(restorePreviewUserLine("−", "remove", user, "not in this backup")));
  list(accounts.changed).forEach((user) => accountItems.push(restorePreviewUserLine("~", "change", user, restorePreviewFieldText(user.fields, user.changes))));
  const accountsBody = accountItems.length
    ? listHTML(accountItems, "Account changes")
    : `<p class="restore-preview-empty">No account records change. The same accounts stay.</p>`;

  const listingItems = [];
  list(listings.added).forEach((item) => listingItems.push(restorePreviewLine("+", "add", item.name || item.id, `${item.id}${item.category ? ` · ${item.category}` : ""} · added from the backup`)));
  list(listings.removed).forEach((item) => listingItems.push(restorePreviewLine("−", "remove", item.name || item.id, `${item.id}${item.category ? ` · ${item.category}` : ""} · not in this backup`)));
  list(listings.changed).forEach((item) => listingItems.push(restorePreviewLine("~", "change", item.name || item.id, `${item.id}${item.category ? ` · ${item.category}` : ""} · ${restorePreviewFieldText(item.fields, item.changes)}`)));
  const listingsBody = listingItems.length
    ? listHTML(listingItems, "Live listing changes")
    : `<p class="restore-preview-empty">No live listing changes. The same live listings stay.</p>`;

  let mediaBody = "";
  if (media.mode === "json") {
    mediaBody = `<p class="restore-preview-empty">Showcase files stay as they are. JSON backups do not hold media files.</p>`;
  } else {
    const mediaItems = [];
    const added = list(media.added);
    const replaced = list(media.replaced);
    const kept = list(media.kept);
    added.forEach((file) => mediaItems.push(restorePreviewLine("+", "add", file.filename, `new from the backup · ${panelBytes(file.size)}`)));
    replaced.forEach((file) => mediaItems.push(restorePreviewLine("~", "change", file.filename, `replaced by the backup · ${panelBytes(file.previousSize)} → ${panelBytes(file.size)}`)));
    kept.forEach((file) => mediaItems.push(restorePreviewLine("=", "keep", file.filename, `not in this backup · stays on the server · ${panelBytes(file.size)}`)));
    if (mediaItems.length) mediaBody = listHTML(mediaItems, "Showcase file changes");
    else mediaBody = `<p class="restore-preview-empty">No showcase files will be added or replaced.</p>`;
  }
  const mediaSubParts = [];
  if (media.mode !== "json") {
    if (list(media.added).length) mediaSubParts.push(`${list(media.added).length} added`);
    if (list(media.replaced).length) mediaSubParts.push(`${list(media.replaced).length} replaced`);
    if (media.unchangedCount) mediaSubParts.push(`${Number(media.unchangedCount) || 0} unchanged`);
    if (list(media.kept).length) mediaSubParts.push(`${list(media.kept).length} stay on the server`);
  }

  const reviewerItems = [];
  const you = reviewers.you || {};
  if (you.email || you.name) {
    const youExtra = `you stay signed in as a reviewer${you.addedBack ? " · added back because this account is not in the backup" : ""}`;
    reviewerItems.push(restorePreviewUserLine("✓", "keep", you, youExtra));
  }
  list(reviewers.added).forEach((user) => reviewerItems.push(restorePreviewUserLine("+", "add", user, "gains reviewer access")));
  list(reviewers.removed).forEach((user) => reviewerItems.push(restorePreviewUserLine("−", "remove", user, "loses reviewer access")));
  const reviewerNote = Number(reviewers.backupReviewers) === 0
    ? `<p class="restore-preview-note">This backup has no active reviewer account. You keep reviewer access so you can check the result and undo it.</p>`
    : "";
  const reviewerEmpty = !list(reviewers.added).length && !list(reviewers.removed).length
    ? `<p class="restore-preview-empty">No other reviewer access changes.</p>`
    : "";

  const subBits = [];
  if (list(subs.added).length) subBits.push(`${list(subs.added).length} added`);
  if (list(subs.removed).length) subBits.push(`${list(subs.removed).length} removed`);
  if (list(subs.statusChanged).length) subBits.push(`${list(subs.statusChanged).length} status change${list(subs.statusChanged).length === 1 ? "" : "s"}`);
  const subExtra = `<p class="restore-preview-extra"><strong>Submissions:</strong> ${countPair(subs.before, subs.after)}${subBits.length ? ` (${subBits.join(", ")})` : ""}.</p>`;

  el.innerHTML = `<div class="restore-preview-head"><strong>What will change</strong><span>Live store → after restore</span></div>
    <div class="restore-preview-grid">
      <section class="restore-preview-card" data-restore-preview="accounts">
        <div class="restore-preview-card-head"><h3>Accounts</h3><span class="restore-preview-count">${escapeHTML(countPair(accounts.before, accounts.after))}</span></div>
        <p class="restore-preview-sub">${escapeHTML(changeSummary(list(accounts.added).length, list(accounts.removed).length, list(accounts.changed).length))}</p>
        ${accountsBody}
      </section>
      <section class="restore-preview-card" data-restore-preview="listings">
        <div class="restore-preview-card-head"><h3>Live listings</h3><span class="restore-preview-count">${escapeHTML(countPair(listings.before, listings.after))}</span></div>
        <p class="restore-preview-sub">${escapeHTML(changeSummary(list(listings.added).length, list(listings.removed).length, list(listings.changed).length))}</p>
        ${listingsBody}
      </section>
      <section class="restore-preview-card" data-restore-preview="media">
        <div class="restore-preview-card-head"><h3>Media files</h3><span class="restore-preview-count">${escapeHTML(countPair(media.before, media.after))}</span></div>
        <p class="restore-preview-sub">${escapeHTML(media.mode === "json" ? "Media stays as it is" : (mediaSubParts.join(" · ") || "No showcase file changes"))}</p>
        ${mediaBody}
      </section>
      <section class="restore-preview-card" data-restore-preview="reviewers">
        <div class="restore-preview-card-head"><h3>Reviewer access</h3><span class="restore-preview-count">${escapeHTML(countPair(reviewers.before, reviewers.after))}</span></div>
        <p class="restore-preview-sub">${escapeHTML(`${Number(reviewers.before) || 0} active reviewer${Number(reviewers.before) === 1 ? "" : "s"} now · ${Number(reviewers.after) || 0} after restore`)}</p>
        ${reviewerItems.length ? listHTML(reviewerItems, "Reviewer access changes") : ""}
        ${reviewerNote}
        ${reviewerEmpty}
        <p class="restore-preview-sub">Other signed-in sessions come from the backup. Your current session stays signed in.</p>
      </section>
    </div>
    ${subExtra}`;
  el.hidden = false;
}

function resetPanelRestore() {
  panelRestorePreviewSeq += 1;
  panelRestoreBackup = null;
  panelRestoreArchive = null;
  panelRestorePreview = null;
  panelRestoreBusy = false;
  if (panelRestorePassword) panelRestorePassword.value = "";
  setPanelRestoreError("");
  renderPanelRestorePreview(null);
  setPanelRestoreConfirm(true);
}

function openPanelRestoreDialog(fileName, backup, problem, archive = null) {
  const summary = $("#panelRestoreSummary");
  const safeName = fileName || "backup.tar";
  if (summary) {
    if (problem || (!backup && !archive)) {
      summary.textContent = `File: ${safeName}`;
    } else if (archive) {
      summary.innerHTML = `Archive <strong>${escapeHTML(safeName)}</strong> (${panelBytes(archive.size)}) holds the store database and uploaded media files. They are checked and restored when you press <strong>Restore backup</strong>.`;
    } else {
      const count = (value) => Number(Array.isArray(value) ? value.length : 0) || 0;
      const reviewers = backup.users.filter((user) => user && user.role === "admin").length;
      const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
      summary.innerHTML = `File <strong>${escapeHTML(safeName)}</strong> holds ${plural(backup.users.length, "account", "accounts")} (${reviewers} reviewer${reviewers === 1 ? "" : "s"}), ${plural(count(backup.published), "live listing", "live listings")}, ${plural(count(backup.submissions), "submission", "submissions")}, ${plural(count(backup.saved), "saved entry", "saved entries")}, and ${plural(count(backup.issueReports), "bug report", "bug reports")}.`;
    }
  }
  panelRestorePreview = null;
  const previewEl = $("#panelRestorePreview");
  if (previewEl) {
    previewEl.hidden = true;
    previewEl.innerHTML = "";
  }
  setPanelRestoreConfirm(true);
  setPanelRestoreError(problem || "");
  if (panelRestoreDialog) {
    openDialog(panelRestoreDialog);
    panelRestoreDialog.scrollTop = 0;
  }
}

async function fetchRestorePreview(file, isArchive, raw) {
  if (!isArchive) return apiFetch("admin/restore/preview", { method: "POST", body: { backup: raw } });
  let response;
  try {
    response = await fetch("/api/admin/restore/preview", {
      method: "POST",
      credentials: "same-origin",
      headers: { Accept: "application/json", "Content-Type": "application/x-tar", "X-Requested-With": "telestore" },
      body: file
    });
  } catch (networkError) {
    throw new Error("Cannot reach the TeleForge server. Check your connection and try again.");
  }
  let parsed = null;
  try {
    parsed = await response.json();
  } catch (parseError) {
    parsed = null;
  }
  if (!response.ok) {
    const error = new Error((parsed && parsed.error) || `The server answered with an error (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return parsed || {};
}

async function loadRestorePreview(file, isArchive, raw) {
  const seq = ++panelRestorePreviewSeq;
  panelRestorePreview = null;
  const previewEl = $("#panelRestorePreview");
  if (previewEl) {
    previewEl.hidden = false;
    previewEl.innerHTML = `<p class="restore-preview-loading">Checking what will change…</p>`;
  }
  setPanelRestoreConfirm(true, "Checking backup…");
  setPanelRestoreError("");
  try {
    const preview = await fetchRestorePreview(file, isArchive, raw);
    if (seq !== panelRestorePreviewSeq) return;
    if (!preview || preview.ok !== true) throw new Error("The server could not check what this backup will change. Try again.");
    panelRestorePreview = preview;
    renderPanelRestorePreview(preview);
    setPanelRestoreConfirm(!(panelRestoreDialog && panelRestoreDialog.open) || panelRestoreBusy);
  } catch (error) {
    if (seq !== panelRestorePreviewSeq) return;
    if (error.status === 401 || error.status === 403) {
      if (panelRestoreDialog && panelRestoreDialog.open) panelRestoreDialog.close();
      resetPanelRestore();
      adminPanelDialog.close();
      handleSessionLost();
      return;
    }
    panelRestorePreview = null;
    if (previewEl) {
      previewEl.hidden = true;
      previewEl.innerHTML = "";
    }
    setPanelRestoreConfirm(true);
    setPanelRestoreError(error.message || "Could not check what this backup will change. Try again.");
  }
}

async function handleRestoreFilePick() {
  const file = panelRestoreFile && panelRestoreFile.files && panelRestoreFile.files[0];
  if (panelRestoreFile) panelRestoreFile.value = "";
  if (!file) return;
  if (!currentUser || currentUser.role !== "admin") {
    showToast("Only reviewers can restore a backup.");
    return;
  }
  resetPanelRestore();
  const name = String(file.name || "").toLowerCase();
  const mime = String(file.type || "").toLowerCase();
  const isArchive = name.endsWith(".tar") || mime === "application/x-tar" || mime === "application/tar";
  if (isArchive) {
    if (file.size > 532 * 1024 * 1024) {
      openPanelRestoreDialog(file.name, null, "This backup archive is too large. The limit is 532 MB.");
      return;
    }
    panelRestoreArchive = file;
    openPanelRestoreDialog(file.name, null, "", file);
    await loadRestorePreview(file, true, null);
    return;
  }
  if (!name.endsWith(".json") && mime !== "application/json") {
    openPanelRestoreDialog(file.name, null, "Choose a backup file made with Download backup: a .tar archive or an older .json file.");
    return;
  }
  if (file.size > 12 * 1024 * 1024) {
    openPanelRestoreDialog(file.name, null, "This backup file is too large. The limit is 12 MB.");
    return;
  }
  let raw;
  try {
    raw = JSON.parse(await file.text());
  } catch (error) {
    openPanelRestoreDialog(file.name, null, "This file is not valid JSON. Choose a backup file made with Download backup.");
    return;
  }
  const problem = restoreBackupProblem(raw);
  if (!problem) panelRestoreBackup = raw;
  openPanelRestoreDialog(file.name, problem ? null : raw, problem);
  if (!problem) await loadRestorePreview(file, false, raw);
}

async function confirmPanelRestore() {
  if (panelRestoreBusy || !panelRestorePreview || panelRestorePreview.ok !== true || (!panelRestoreBackup && !panelRestoreArchive)) return;
  const password = panelRestorePassword ? panelRestorePassword.value : "";
  if (!password) {
    setPanelRestoreError("Enter your password again to restore the store.");
    if (panelRestorePassword) panelRestorePassword.focus();
    return;
  }
  panelRestoreBusy = true;
  const confirmBtn = $("#panelRestoreConfirm");
  if (confirmBtn) {
    confirmBtn.disabled = true;
    confirmBtn.classList.add("is-loading");
    confirmBtn.setAttribute("aria-busy", "true");
    confirmBtn.textContent = "Restoring…";
  }
  setPanelRestoreError("");
  try {
    let data;
    if (panelRestoreArchive) {
      let response;
      try {
        response = await fetch("/api/admin/restore", {
          method: "POST",
          credentials: "same-origin",
          headers: { Accept: "application/json", "Content-Type": "application/x-tar", "X-Requested-With": "telestore", "X-Confirm-Password": password },
          body: panelRestoreArchive
        });
      } catch (networkError) {
        throw new Error("Cannot reach the TeleForge server. Check your connection and try again.");
      }
      let parsed = null;
      try {
        parsed = await response.json();
      } catch (parseError) {
        parsed = null;
      }
      if (!response.ok) {
        const error = new Error((parsed && parsed.error) || `The server answered with an error (${response.status}).`);
        error.status = response.status;
        throw error;
      }
      data = parsed || {};
    } else {
      data = await apiFetch("admin/restore", { method: "POST", body: { backup: panelRestoreBackup, confirmPassword: password } });
    }
    if (panelRestoreDialog && panelRestoreDialog.open) panelRestoreDialog.close();
    resetPanelRestore();
    if (data && Array.isArray(data.users)) {
      adminPanelData = data;
      adminPanelLoadedAt = Date.now();
      adminPanelError = "";
      renderAdminPanel();
      checkPanelEditStillLive(data);
    } else {
      await loadAdminPanel();
    }
    const restored = data && data.restored;
    const mediaPart = restored && Number(restored.media) ? `, ${Number(restored.media)} media file${Number(restored.media) === 1 ? "" : "s"}` : "";
    showToast(restored
      ? `Backup restored: ${restored.users} accounts, ${restored.live} live listings, ${restored.submissions} submissions${mediaPart}. Previous data kept in data/backups/.`
      : "Backup restored. Previous data kept in data/backups/.");
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      if (panelRestoreDialog && panelRestoreDialog.open) panelRestoreDialog.close();
      resetPanelRestore();
      adminPanelDialog.close();
      handleSessionLost();
      return;
    }
    panelRestoreBusy = false;
    setPanelRestoreConfirm(!(panelRestorePreview && panelRestorePreview.ok === true));
    setPanelRestoreError(error.message || "The backup was not restored. Try again.");
    if (error.fields && error.fields.confirmPassword && panelRestorePassword) {
      panelRestorePassword.focus();
      panelRestorePassword.select();
    }
  }
}

function renderAdminPanelOverview() {
  const data = adminPanelData;
  const ov = data.overview;
  const users = ov.users;
  const listings = ov.listings;
  const engine = data.engine || {};
  const ai = engine.ai || {};
  const compat = ov.compat || {};
  const summary = compat.summary || {};
  const queueWaiting = (listings.pending || 0) + (listings.showcasePending || 0);
  /* Accounts with at least one live session: their device names and count, newest activity first. */
  const signedIn = (Array.isArray(data.users) ? data.users : [])
    .map((user) => ({ user, devices: Array.isArray(user.devices) ? user.devices : [] }))
    .filter((row) => row.devices.length > 0)
    .sort((a, b) => String((b.devices[0] && b.devices[0].lastSeenAt) || "").localeCompare(String((a.devices[0] && a.devices[0].lastSeenAt) || "")));
  const signedInDevices = signedIn.reduce((sum, row) => sum + row.devices.length, 0);
  const signedInRows = signedIn
    .map(({ user, devices }) => {
      const counts = new Map();
      devices.forEach((item) => {
        const label = item.device || "Unknown device";
        counts.set(label, (counts.get(label) || 0) + 1);
      });
      const deviceNames = Array.from(counts, ([label, count]) => `${escapeHTML(label)}${count > 1 ? ` × ${count}` : ""}`).join(", ");
      const account = user.name ? `${escapeHTML(user.name)} <span>(${escapeHTML(user.email || "")})</span>` : escapeHTML(user.email || "Unnamed account");
      return `<li class="panel-device">${icon("monitor")}<span><strong>${account}</strong> — ${deviceNames}</span></li>`;
    })
    .join("");
  const stats = [
    panelStatCard("users", "Accounts", users.total, `${users.reviewers} reviewer${users.reviewers === 1 ? "" : "s"} · ${users.suspended} suspended · ${users.newThisWeek} new this week`),
    panelStatCard("signedin", "Signed in now", signedIn.length, signedIn.length ? `${signedInDevices} device${signedInDevices === 1 ? "" : "s"} in use right now` : "No accounts are signed in right now"),
    panelStatCard("live", "Live listings", listings.live, `${ov.saved} saved item${ov.saved === 1 ? "" : "s"} · ${ov.linkedTelegram} linked Telegram account${ov.linkedTelegram === 1 ? "" : "s"}`),
    panelStatCard("queue", "Waiting for review", queueWaiting, `${listings.pending} submission${listings.pending === 1 ? "" : "s"} · ${listings.showcasePending} showcase update${listings.showcasePending === 1 ? "" : "s"}`),
    panelStatCard("decided", "Review decisions", `${listings.approved} / ${listings.rejected}`, `${listings.changes_requested} waiting on builder changes`),
    panelStatCard("reports", "Bug reports", ov.reports, ov.reportsTotal ? `${ov.reports} open · ${ov.reportDone || 0} done · ${ov.reportDismissed || 0} dismissed` : "No reports from the troubleshooting hub"),
    panelStatCard("ai", "AI second pass", ai.active ? "On" : "Off", ai.configured ? `${ai.model || "model"}${ai.provider ? ` · ${ai.provider}` : ""} · ${engine.aiDecided || 0} decided by AI` : "No key set. Hard cases go to a person."),
    panelStatCard("compat", "Compatibility watch", `${summary.ok || 0} ok`, panelCompatSummaryText(summary)),
    panelStatCard("data", "Storage", panelBytes(ov.server.dataBytes), `media: ${Number(ov.server.mediaFiles) || 0} file(s), ${panelBytes(ov.server.mediaBytes)} · ${ov.actionLog} log entries`)
  ].join("");

  const todo = [];
  if (queueWaiting) {
    todo.push(`<li class="panel-todo-item" data-todo="queue"><span class="panel-todo-icon" aria-hidden="true">${icon("clock")}</span><span class="panel-todo-text">${listings.pending} submission${listings.pending === 1 ? "" : "s"} and ${listings.showcasePending} showcase update${listings.showcasePending === 1 ? "" : "s"} are waiting for a reviewer.</span><button class="sub-btn sub-btn--edit" type="button" data-open-admin>Open review queue</button></li>`);
  }
  if ((summary.outdated || 0) + (summary.broken || 0)) {
    todo.push(`<li class="panel-todo-item" data-todo="compat"><span class="panel-todo-icon" aria-hidden="true">${icon("bolt")}</span><span class="panel-todo-text">${(summary.outdated || 0) + (summary.broken || 0)} live listing${(summary.outdated || 0) + (summary.broken || 0) === 1 ? "" : "s"} need a compatibility re-check or are marked not compatible.</span><button class="sub-btn sub-btn--edit" type="button" data-panel-tab="listings">Open live listings</button></li>`);
  }
  if (ov.reports) {
    todo.push(`<li class="panel-todo-item" data-todo="reports"><span class="panel-todo-icon" aria-hidden="true">${icon("bell")}</span><span class="panel-todo-text">${ov.reports} open bug report${ov.reports === 1 ? "" : "s"} from the troubleshooting hub to read.</span><button class="sub-btn sub-btn--edit" type="button" data-panel-tab="reports">Read reports</button></li>`);
  }
  if (users.unverified) {
    todo.push(`<li class="panel-todo-item" data-todo="unverified"><span class="panel-todo-icon" aria-hidden="true">${icon("user")}</span><span class="panel-todo-text">${users.unverified} account${users.unverified === 1 ? " has" : "s have"} not verified ${users.unverified === 1 ? "its" : "their"} email yet. ${users.unverified === 1 ? "That account cannot sign in." : "They cannot sign in."}</span><button class="sub-btn sub-btn--edit" type="button" data-panel-tab="users">Open accounts</button></li>`);
  }
  return `
    <div class="panel-stats">${stats}</div>
    <section class="panel-section" aria-labelledby="panelSignedInTitle">
      <div class="panel-section-head"><h3 id="panelSignedInTitle">Signed in right now</h3></div>
      ${signedIn.length
        ? `<div class="panel-devices" data-panel-signed-in="${signedIn.length}">
        <p class="panel-devices-title">${icon("monitor")}<span>${signedIn.length} account${signedIn.length === 1 ? "" : "s"} signed in · ${signedInDevices} device${signedInDevices === 1 ? "" : "s"}</span></p>
        <ul class="panel-device-list">${signedInRows}</ul>
      </div>`
        : `<p class="panel-clear">${icon("check")}<span>No accounts are signed in right now.</span></p>`}
      <p class="panel-note">Device names come from the browser or app used to sign in. Refresh the panel to update this list.</p>
    </section>
    <section class="panel-section" aria-labelledby="panelTodoTitle">
      <div class="panel-section-head"><h3 id="panelTodoTitle">Needs attention</h3><button class="mini-link panel-refresh" type="button" data-panel-refresh>${icon("loop")}<span>Refresh</span></button></div>
      ${todo.length ? `<ul class="panel-todo">${todo.join("")}</ul>` : `<p class="panel-clear">${icon("check")}<span>Nothing needs attention right now.</span></p>`}
    </section>
    <section class="panel-section" aria-labelledby="panelServerTitle">
      <div class="panel-section-head"><h3 id="panelServerTitle">Server and services</h3></div>
      ${panelServerFactsHTML(ov)}
      <p class="panel-note">Server settings come from the environment variables on the server. Change them there and restart the server. Passwords, bot tokens, and keys never show in this window.</p>
    </section>
    <section class="panel-section" aria-labelledby="panelShortTitle">
      <div class="panel-section-head"><h3 id="panelShortTitle">Short cuts</h3></div>
      <div class="panel-shortcuts">
        <button class="btn btn--primary panel-btn" type="button" data-open-admin>${icon("list")}<span>Open review queue</span></button>
        <button class="btn btn--light panel-btn" type="button" data-open-ai-reviews>${icon("sparkles")}<span>Open AI reviews</span></button>
        <button class="btn btn--light panel-btn" type="button" data-panel-tab="settings">${icon("shield")}<span>Engine settings</span></button>
        <button class="btn btn--light panel-btn" type="button" data-panel-download-backup>${icon("download")}<span>Download backup</span></button>
        <button class="btn btn--light panel-btn" type="button" data-panel-restore-backup>${icon("loop")}<span>Restore backup</span></button>
      </div>
      <p class="panel-note">Each change keeps the previous valid db.json in <code>data/backups/</code> (last ${Number(((ov.server || {}).backups || {}).keep) || 20}). If db.json is damaged, the server keeps the damaged copy as <code>db.json.corrupt-…</code> and loads the newest good backup. Uploaded media gets the same rolling backups in <code>data/backups/media/</code> (last ${Number(((ov.server || {}).mediaBackups || {}).keep) || 20}), and a missing media file comes back from them on its own. <strong>Download backup</strong> saves a <code>.tar</code> archive with db.json and every file in <code>data/media/</code>. <strong>Restore backup</strong> loads that archive (or an older .json backup) back into the store; the current database is kept in <code>data/backups/</code> first.</p>
    </section>`;
}

function panelListingCardHTML(item) {
    const id = escapeHTML(item.id);
    const ref = escapeHTML(item.ref || "");
    const meta = compatMeta(item.compat && item.compat.state);
    const scan = item.scan;
    const scanTone = scan ? (scan.status === "passed" ? "ok" : scan.status === "blocked" ? "bad" : "warn") : "muted";
    const scanText = scan
      ? (scan.status === "passed"
        ? `Scan passed · risk ${Number(scan.riskScore) || 0}/100 · ${Number(scan.findings) || 0} finding${Number(scan.findings) === 1 ? "" : "s"}`
        : scan.status === "blocked"
          ? `Scan problem · risk ${Number(scan.riskScore) || 0}/100 · ${Number(scan.findings) || 0} finding${Number(scan.findings) === 1 ? "" : "s"}`
          : `Scan warnings · risk ${Number(scan.riskScore) || 0}/100 · ${Number(scan.findings) || 0} finding${Number(scan.findings) === 1 ? "" : "s"}`)
      : "No security scan stored";
    const noteId = `panelNote-${item.id}`;
    return `
      <article class="panel-listing" data-panel-listing="${id}">
        <div class="panel-row-top">
          <strong>${escapeHTML(item.name)}</strong>
          <span class="compat-chip compat-chip--${meta.tone}" title="${escapeHTML((item.compat && item.compat.label) || meta.label)}">${icon(meta.icon)}<span>${escapeHTML((item.compat && item.compat.state === "ok") ? "Compatible" : meta.short)}</span></span>
        </div>
        <p class="panel-facts-line">${escapeHTML(item.builderName || "Unknown builder")}${item.builderEmail ? ` · ${escapeHTML(item.builderEmail)}` : ""} · ${escapeHTML(categoryLabel(item.category))} · live since ${panelDate(item.publishedAt)}${item.ref ? ` · Ref ${ref}` : ""}</p>
        <p class="panel-stats-line">${icon("chart")}<span>${item.views} view${item.views === 1 ? "" : "s"} · ${item.adds} Add press${item.adds === 1 ? "" : "es"} · ${item.connects} Telegram connect${item.connects === 1 ? "" : "s"} · ${item.saved} saved now · ${item.media} showcase file${item.media === 1 ? "" : "s"}</span></p>
        <p class="panel-scan-line"><span class="panel-scan-chip panel-scan-chip--${scanTone}">${icon(scanTone === "ok" ? "check" : scanTone === "muted" ? "clock" : "bolt")}${escapeHTML(scanText)}</span></p>
        <div class="panel-listing-actions">
          <a class="sub-btn sub-btn--view" href="#/extension/${id}" data-close-admin-panel>${icon("arrow-up-right")}<span>View live listing</span></a>
          <button class="sub-btn sub-btn--edit" type="button" data-panel-edit="${id}" aria-label="Edit live listing ${escapeHTML(item.name)}">${icon("pen")}<span>Edit listing</span></button>
          ${item.ref ? `<label class="sr-only" for="${escapeHTML(noteId)}">Note for the builder about ${escapeHTML(item.name)}</label>
          <input class="admin-note panel-note" id="${escapeHTML(noteId)}" type="text" maxlength="300" autocomplete="off" placeholder="Note for the builder (needed to take down)">
          <button class="sub-btn sub-btn--withdraw" type="button" data-panel-takedown="${ref}" data-panel-listing="${id}">${icon("close")}<span>Take down</span></button>` : ""}
        </div>
      </article>`;
}

function listingSearchText(item) {
  return [item.name, item.builderName, item.builderEmail, item.category, categoryLabel(item.category), item.ref, item.id].filter(Boolean).join(" ").toLowerCase();
}

function panelPagerHTML(kind, page, pages, label) {
  if (pages <= 1) return "";
  return `
    <nav class="panel-pager" aria-label="${label} pages">
      <button class="sub-btn panel-page-btn" type="button" data-panel-page="${kind}" data-page="${page - 1}"${page <= 1 ? " disabled" : ""}>${icon("arrow-left")}<span>Previous</span></button>
      <span class="panel-pager-label" role="status">Page ${page} of ${pages}</span>
      <button class="sub-btn panel-page-btn" type="button" data-panel-page="${kind}" data-page="${page + 1}"${page >= pages ? " disabled" : ""}><span>Next</span>${icon("arrow-right")}</button>
    </nav>`;
}

function panelPageRange(page, size, count) {
  const start = (page - 1) * size;
  return { start, end: Math.min(count, start + size) };
}

function renderAdminPanelListingList() {
  const box = $("#adminPanelListingList");
  if (!box || !adminPanelData) return;
  const query = adminPanelListingFilter.trim().toLowerCase();
  const all = adminPanelData.live || [];
  const matched = query ? all.filter((item) => listingSearchText(item).includes(query)) : all;
  const pages = Math.max(1, Math.ceil(matched.length / ADMIN_PANEL_LISTING_PAGE_SIZE));
  adminPanelListingPage = Math.min(Math.max(1, adminPanelListingPage), pages);
  const range = panelPageRange(adminPanelListingPage, ADMIN_PANEL_LISTING_PAGE_SIZE, matched.length);
  const shown = matched.slice(range.start, range.end);
  const totalLine = query
    ? `${matched.length} of ${all.length} live listing${all.length === 1 ? "" : "s"} match “${adminPanelListingFilter.trim()}”.`
    : `${all.length} live listing${all.length === 1 ? "" : "s"} in the store, newest first.`;
  const rangeLine = matched.length > ADMIN_PANEL_LISTING_PAGE_SIZE ? ` Showing ${range.start + 1}–${range.end} on page ${adminPanelListingPage} of ${pages}.` : "";
  if (!shown.length) {
    box.innerHTML = `<p class="panel-count-line" role="status">${escapeHTML(totalLine)}</p>
      <div class="admin-empty"><span class="admin-empty-icon" aria-hidden="true">${icon("search")}</span><strong>No live listings match your search</strong><p>Try part of a name, builder, email, category, or ref like TS-…</p></div>`;
    return;
  }
  box.innerHTML = `<p class="panel-count-line" role="status">${escapeHTML(totalLine + rangeLine)}</p>
    <div class="panel-list">${shown.map(panelListingCardHTML).join("")}</div>
    ${panelPagerHTML("listings", adminPanelListingPage, pages, "Live listings")}`;
}

function panelTakenDownCardHTML(item) {
  const id = escapeHTML(item.id);
  const meta = [
    item.builderName ? `${item.builderName}${item.builderEmail ? ` · ${item.builderEmail}` : ""}` : "",
    categoryLabel(item.category),
    item.ref ? `Ref ${item.ref}` : ""
  ].filter(Boolean).join(" · ");
  const when = [
    `Took down ${panelDate(item.takenDownAt)}`,
    item.takenDownBy ? `by ${item.takenDownBy}` : "",
    item.takenDownNote ? `Note: ${item.takenDownNote}` : ""
  ].filter(Boolean).join(" · ");
  return `
    <article class="panel-listing panel-listing--taken" data-panel-taken="${id}">
      <div class="panel-row-top">
        <strong>${escapeHTML(item.name)}</strong>
        <span class="panel-scan-chip panel-scan-chip--bad">${icon("close")}Taken down</span>
      </div>
      <p class="panel-facts-line">${escapeHTML(meta)}</p>
      <p class="panel-facts-line">${escapeHTML(when)}</p>
      <div class="panel-listing-actions">
        <button class="sub-btn sub-btn--approve" type="button" data-panel-restore="${id}" aria-label="Restore ${escapeHTML(item.name)} to the store">${icon("loop")}<span>Restore listing</span></button>
      </div>
    </article>`;
}

function renderAdminPanelTakenDown() {
  const box = $("#adminPanelTakenDown");
  if (!box || !adminPanelData) return;
  const list = Array.isArray(adminPanelData.takenDown) ? adminPanelData.takenDown : [];
  if (!list.length) {
    box.innerHTML = "";
    return;
  }
  box.innerHTML = `<section class="panel-taken" aria-labelledby="panelTakenTitle">
      <div class="panel-taken-head"><h3 id="panelTakenTitle">Taken down <span class="count-pill">${list.length}</span></h3></div>
      <p class="panel-taken-lead">These listings were taken down from the store. <strong>Restore listing</strong> puts one back in the store with the same page, the same ref, and the same saved list entries. The builder gets a notice.</p>
      <div class="panel-list">${list.map(panelTakenDownCardHTML).join("")}</div>
    </section>`;
}

function renderAdminPanelListings() {
  const live = adminPanelData.live || [];
  if (!live.length) {
    return `<div class="admin-empty">
        <span class="admin-empty-icon" aria-hidden="true">${icon("grid")}</span>
        <strong>No live listings yet</strong>
        <p>Approved submissions show here. Open the review queue to approve a waiting submission.</p>
        <button class="btn btn--primary admin-empty-btn" type="button" data-open-admin>${icon("arrow-right")}<span>Open review queue</span></button>
      </div>`;
  }
  return `<p class="panel-lead">${live.length} live listing${live.length === 1 ? "" : "s"} in the store, newest first. <strong>Edit listing</strong> changes the name, category, pitch, link, and showcase files right away. <strong>Take down</strong> removes a listing from the store and sends your note to the builder; a taken-down listing can be restored below. Stats are browser pings and server counts, not verified installs.</p>
    <div class="panel-search">
      ${icon("search")}
      <input id="adminPanelListingSearch" type="search" autocomplete="off" spellcheck="false" placeholder="Search by name, builder, category, or ref" aria-label="Search live listings" value="${escapeHTML(adminPanelListingFilter)}">
    </div>
    <div id="adminPanelListingList"></div>
    <div id="adminPanelTakenDown"></div>`;
}

function panelUserRowHTML(user) {
  const self = Boolean(currentUser && currentUser.id === user.id);
  const isReviewer = user.role === "admin";
  const pending = adminPanelPending && adminPanelPending.id === user.id && adminPanelPending.action === "suspend" && adminPanelPending.until > Date.now();
  const pendingOut = adminPanelPending && adminPanelPending.id === user.id && adminPanelPending.action === "signout" && adminPanelPending.until > Date.now();
  const safeName = escapeHTML(user.name || user.email || "this account");
  const meta = [panelDate(user.createdAt), user.verified ? "Email verified" : "Email not verified", `${user.submissions} submission${user.submissions === 1 ? "" : "s"} (${user.live} live)`, `${user.saved} saved`, `${user.sessions} active session${user.sessions === 1 ? "" : "s"}`];
  const origin = user.origin || { kind: "signup" };
  const who = origin.byEmail ? `${origin.byName || origin.byEmail}${origin.byName && origin.byName !== origin.byEmail ? ` (${origin.byEmail})` : ""}` : "";
  const originText = origin.kind === "invited"
    ? (origin.byDeleted ? `Invited by ${who}, who is no longer on the team` : `Invited by ${who}`)
    : origin.kind === "created"
      ? (origin.byDeleted ? `Account created by ${who}, who is no longer on the team` : `Account created by ${who}`)
      : "Signed up on their own";
  const devices = Array.isArray(user.devices) ? user.devices : [];
  const devicesHTML = devices.length
    ? `<ul class="panel-device-list">${devices.map((item) => {
        const name = escapeHTML(item.device || "Unknown device");
        const place = escapeHTML(sessionPlaceLabel(item));
        const seen = escapeHTML(sessionTimeLabel(item.lastSeenAt));
        return `<li class="panel-device">${icon("monitor")}<span><strong>${name}</strong> · ${place} · last seen ${seen}</span></li>`;
      }).join("")}</ul>`
    : `<p class="panel-facts-line panel-device-empty">No signed-in devices right now.</p>`;
  return `
    <article class="panel-user${user.suspended ? " is-suspended" : ""}" data-panel-user="${escapeHTML(user.id)}">
      <div class="panel-row-top">
        <strong>${escapeHTML(user.name || "Unnamed account")}${self ? ` <span class="panel-tag">You</span>` : ""} <span class="panel-tag panel-tag--${isReviewer ? "admin" : "user"}">${isReviewer ? "Reviewer" : "Member"}</span>${user.suspended ? ` <span class="panel-tag panel-tag--bad">${icon("lock")}Suspended</span>` : ""}</strong>
      </div>
      <p class="panel-facts-line">${escapeHTML(user.email)}</p>
      <p class="panel-facts-line">${escapeHTML(meta.join(" · "))}${user.suspended && user.suspendedAt ? ` · suspended ${panelDate(user.suspendedAt)}` : ""}</p>
      <p class="panel-facts-line panel-origin" data-panel-user-origin="${escapeHTML(origin.kind || "signup")}">${escapeHTML(originText)}</p>
      <div class="panel-devices" data-panel-user-devices="${devices.length}">
        <p class="panel-devices-title">${icon("monitor")}<span>Signed-in devices (${devices.length})</span></p>
        ${devicesHTML}
      </div>
      ${self
        ? `<p class="panel-self-note">This is your account. Another reviewer must change its role or suspend it.</p>`
        : `<div class="panel-user-actions">
            <button class="sub-btn sub-btn--edit" type="button" data-panel-role="${isReviewer ? "user" : "admin"}" data-panel-user-id="${escapeHTML(user.id)}">${icon(isReviewer ? "close" : "shield")}<span>${isReviewer ? "Remove reviewer" : "Make reviewer"}</span></button>
            <button class="sub-btn ${user.suspended ? "sub-btn--edit" : (pending ? "sub-btn--approve panel-armed" : "sub-btn--withdraw")}" type="button" data-panel-suspend="${user.suspended ? "false" : "true"}" data-panel-user-id="${escapeHTML(user.id)}">${icon(user.suspended ? "check" : "lock")}<span>${user.suspended ? "Restore account" : (pending ? "Confirm suspend" : "Suspend")}</span></button>
            <button class="sub-btn sub-btn--edit" type="button" data-panel-reset-password="${escapeHTML(user.id)}" aria-label="Make a password reset link for ${safeName}">${icon("lock")}<span>Reset password</span></button>
            <button class="sub-btn ${pendingOut ? "sub-btn--approve panel-armed" : "sub-btn--withdraw"}" type="button" data-panel-sign-out="${escapeHTML(user.id)}" aria-label="Sign out all sessions for ${safeName}"${user.sessions ? "" : " disabled"}>${icon("arrow-right")}<span>${pendingOut ? "Confirm sign out" : "Sign out sessions"}</span></button>
          </div>`}
    </article>`;
}

function renderAdminPanelUserList() {
  const box = $("#adminPanelUserList");
  if (!box || !adminPanelData) return;
  const query = adminPanelUserFilter.trim().toLowerCase();
  const all = adminPanelData.users || [];
  const signedInOnly = adminPanelUserSessions === "active";
  /* user.sessions counts open sessions that have not expired: an account is signed in on a device right now when it is above zero. */
  const pool = signedInOnly ? all.filter((user) => Number(user.sessions) > 0) : all;
  const matched = query ? pool.filter((user) => `${user.name} ${user.email} ${user.role}${user.suspended ? " suspended" : ""} ${user.origin ? `${user.origin.byName} ${user.origin.byEmail} ${user.origin.kind}` : ""} ${(user.devices || []).map((item) => `${item.device || ""} ${item.place || ""} ${item.timezone || ""}`).join(" ")}`.toLowerCase().includes(query)) : pool;
  const pages = Math.max(1, Math.ceil(matched.length / ADMIN_PANEL_USER_PAGE_SIZE));
  adminPanelUserPage = Math.min(Math.max(1, adminPanelUserPage), pages);
  const range = panelPageRange(adminPanelUserPage, ADMIN_PANEL_USER_PAGE_SIZE, matched.length);
  const shown = matched.slice(range.start, range.end);
  let totalLine;
  if (signedInOnly && query) totalLine = `${matched.length} of ${all.length} account${all.length === 1 ? "" : "s"} match “${adminPanelUserFilter.trim()}” and are signed in on a device right now.`;
  else if (signedInOnly) totalLine = `${matched.length} of ${all.length} account${all.length === 1 ? "" : "s"} ${matched.length === 1 ? "is" : "are"} signed in on a device right now.`;
  else if (query) totalLine = `${matched.length} of ${all.length} account${all.length === 1 ? "" : "s"} match “${adminPanelUserFilter.trim()}”.`;
  else totalLine = `${all.length} account${all.length === 1 ? "" : "s"} in total.`;
  const rangeLine = matched.length > ADMIN_PANEL_USER_PAGE_SIZE ? ` Showing ${range.start + 1}–${range.end} on page ${adminPanelUserPage} of ${pages}.` : "";
  if (!shown.length) {
    const empty = signedInOnly && !query
      ? `<span class="admin-empty-icon" aria-hidden="true">${icon("monitor")}</span><strong>No accounts are signed in right now</strong><p>An account shows here while it is signed in on at least one device. Choose All accounts to see every account.</p>`
      : signedInOnly
        ? `<span class="admin-empty-icon" aria-hidden="true">${icon("search")}</span><strong>No signed-in accounts match your search</strong><p>Try part of a name or email address, or choose All accounts to search every account.</p>`
        : `<span class="admin-empty-icon" aria-hidden="true">${icon("search")}</span><strong>No accounts match your search</strong><p>Try part of a name or email address.</p>`;
    box.innerHTML = `<p class="panel-count-line" role="status">${escapeHTML(totalLine)}</p>
      <div class="admin-empty">${empty}</div>`;
    return;
  }
  box.innerHTML = `<p class="panel-count-line" role="status">${escapeHTML(totalLine + rangeLine)}</p><div class="panel-list">${shown.map(panelUserRowHTML).join("")}</div>${panelPagerHTML("users", adminPanelUserPage, pages, "Accounts")}`;
}

function panelInviteRowHTML(invite) {
  return `<div class="panel-invite-row" data-panel-invite="${escapeHTML(invite.id)}">
      <div class="panel-invite-copy">
        <strong>${escapeHTML(invite.name || invite.email)}${invite.name ? ` <span class="panel-user-email">${escapeHTML(invite.email)}</span>` : ""}</strong>
        <p>Invited by ${escapeHTML(invite.invitedBy || "a reviewer")} · sent ${escapeHTML(panelDate(invite.createdAt))} · expires ${escapeHTML(panelDate(invite.expiresAt))}</p>
      </div>
      <span class="panel-tag">${icon("clock")}Invite pending</span>
      <button class="sub-btn sub-btn--withdraw" type="button" data-panel-invite-revoke="${escapeHTML(invite.id)}">${icon("close")}<span>Revoke</span></button>
    </div>`;
}

function panelReviewerInviteHTML(users, invites) {
  const solo = users.reviewers <= 1;
  const mailOn = Boolean(adminPanelData && adminPanelData.overview && adminPanelData.overview.server && adminPanelData.overview.server.mail);
  let share = "";
  if (adminPanelShare && adminPanelShare.kind === "invite") {
    share = `<div class="panel-share" role="status">
        <div class="panel-share-head"><strong>${icon("send")}Invite link for ${escapeHTML(adminPanelShare.email)}</strong><button class="mini-link" type="button" data-panel-share-dismiss>Dismiss</button></div>
        <p>${adminPanelShare.emailed ? "We emailed this link to them. " : "Email is off on this server, so email was not sent. Copy this link and send it to them yourself. "}It works once and expires in 7 days. The link shows only now, so copy it before you close this panel.</p>
        <div class="panel-share-row">
          <code class="panel-share-code">${escapeHTML(adminPanelShare.url)}</code>
          <button class="btn btn--light panel-share-btn" type="button" data-panel-copy-share>${icon("copy")}<span>Copy link</span></button>
        </div>
      </div>`;
  } else if (adminPanelShare && adminPanelShare.kind === "account") {
    share = `<div class="panel-share" role="status">
        <div class="panel-share-head"><strong>${icon("shield")}Reviewer account created for ${escapeHTML(adminPanelShare.name)}</strong><button class="mini-link" type="button" data-panel-share-dismiss>Dismiss</button></div>
        <p>Send these sign-in details to them by a channel you trust, and ask them to change the password after they sign in. The password shows only now.</p>
        <div class="panel-share-row">
          <code class="panel-share-code">${escapeHTML(adminPanelShare.email)} · ${escapeHTML(adminPanelShare.password)}</code>
          <button class="btn btn--light panel-share-btn" type="button" data-panel-copy-share>${icon("copy")}<span>Copy details</span></button>
        </div>
      </div>`;
  }
  const list = invites.length
    ? `<div class="panel-invite-list">
        <h4>Waiting for an answer (${invites.length})</h4>
        ${invites.map(panelInviteRowHTML).join("")}
      </div>`
    : "";
  return `<section class="panel-invite" aria-labelledby="panelInviteTitle">
      <div class="panel-section-head"><h3 id="panelInviteTitle">Add a reviewer</h3></div>
      <p class="panel-invite-lead">${solo
        ? "You are the only reviewer. Add a second one so the store does not depend on one person."
        : "You have " + users.reviewers + " reviewers. Add another one at any time."}</p>
      ${share}
      <div class="panel-invite-form">
        <label class="panel-field"><span>Their name (optional)</span><input id="panelReviewerName" type="text" maxlength="60" autocomplete="off" spellcheck="false" placeholder="e.g. Sam Rivera"></label>
        <label class="panel-field"><span>Their email</span><input id="panelReviewerEmail" type="email" maxlength="160" autocomplete="off" spellcheck="false" placeholder="reviewer@example.com"></label>
        <label class="panel-field"><span>Password for a new account (8+ characters)</span><input id="panelReviewerPassword" type="password" maxlength="200" autocomplete="new-password" placeholder="For Create account now"></label>
      </div>
      <div class="panel-invite-actions">
        <button class="btn btn--primary panel-btn" type="button" data-panel-invite-submit>${icon("send")}<span>Send invite link</span></button>
        <button class="btn btn--light panel-btn" type="button" data-panel-create-reviewer>${icon("shield")}<span>Create account now</span></button>
      </div>
      <p class="panel-invite-note">${mailOn
        ? "<strong>Send invite link</strong> emails them a one-time link to choose their own name and password. The panel also shows the link, so you can pass it on yourself."
        : "<strong>Email is off on this server</strong>, so <strong>Send invite link</strong> makes a one-time link for you to copy and send yourself. It still works."} <strong>Create account now</strong> needs the password above and makes a ready reviewer account at once, with no email. A reviewer cannot change their own role, so a second reviewer is the only way to remove or replace the first one.</p>
      ${list}
    </section>`;
}

function panelResetShareHTML() {
  if (!adminPanelShare || adminPanelShare.kind !== "reset") return "";
  const title = adminPanelShare.email ? `Password reset link for ${escapeHTML(adminPanelShare.email)}` : "Password reset link";
  return `<div class="panel-share" role="status">
      <div class="panel-share-head"><strong>${icon("lock")}${title}</strong><button class="mini-link" type="button" data-panel-share-dismiss>Dismiss</button></div>
      <p>${adminPanelShare.emailed
        ? "We emailed this reset link to them. It works once and expires in 30 minutes. Their current password still works until they use it."
        : "Email is off on this server, so email was not sent. Copy this link and send it to them yourself. It works once and expires in 30 minutes. Their current password still works until they use it. The link shows only now, so copy it before you close this panel."}</p>
      ${adminPanelShare.url
        ? `<div class="panel-share-row">
            <code class="panel-share-code">${escapeHTML(adminPanelShare.url)}</code>
            <button class="btn btn--light panel-share-btn" type="button" data-panel-copy-share>${icon("copy")}<span>Copy link</span></button>
          </div>`
        : ""}
    </div>`;
}

/* Chips above the account search: all accounts, or only accounts signed in on a device right now. */
function panelUserFiltersHTML(all) {
  const active = adminPanelUserSessions === "active" ? "active" : "all";
  const signedIn = all.filter((user) => Number(user.sessions) > 0).length;
  const items = [["all", "All accounts", all.length], ["active", "Signed in now", signedIn]];
  return `<div class="panel-filters" role="group" aria-label="Show accounts by sign-in status">${items.map(([value, label, n]) => `<button class="chip${value === active ? " is-active" : ""}" type="button" data-panel-user-sessions="${value}" aria-pressed="${value === active}">${label} <span>${Number(n) || 0}</span></button>`).join("")}</div>`;
}

function renderAdminPanelAccounts() {
  const users = adminPanelData.overview.users;
  const invites = adminPanelData.invites || [];
  const all = adminPanelData.users || [];
  return `<p class="panel-lead">${users.total} account${users.total === 1 ? "" : "s"}: ${users.reviewers} reviewer${users.reviewers === 1 ? "" : "s"}, ${users.suspended} suspended, ${users.unverified} unverified${invites.length ? `, ${invites.length} pending invite${invites.length === 1 ? "" : "s"}` : ""}. A reviewer can open this panel, review submissions, and change these settings. Suspending signs the account out on every device and blocks sign-in; its saved list and submissions stay. Use Reset password to make a one-time link for an account when email is off, and Sign out sessions to end every signed-in device for it.</p>
    ${panelReviewerInviteHTML(users, invites)}
    ${panelResetShareHTML()}
    ${panelUserFiltersHTML(all)}
    <div class="panel-search">
      ${icon("search")}
      <input id="adminPanelUserSearch" type="search" autocomplete="off" spellcheck="false" placeholder="Search by name, email, role, or device" aria-label="Search accounts" value="${escapeHTML(adminPanelUserFilter)}">
    </div>
    <div id="adminPanelUserList"></div>`;
}

function reportStatusMeta(status) {
  const value = status === "done" || status === "dismissed" ? status : "open";
  if (value === "done") return { value, label: "Done", tone: "ok", icon: "check" };
  if (value === "dismissed") return { value, label: "Dismissed", tone: "muted", icon: "close" };
  return { value, label: "Open", tone: "warn", icon: "clock" };
}

function panelReportHTML(report) {
  const category = ISSUE_CATEGORY_LABELS[report.category] || report.category || "Other";
  const meta = reportStatusMeta(report.status);
  const facts = [panelDate(report.createdAt)];
  if (report.extensionName) facts.push(report.extensionName);
  if (report.email) facts.push(report.email);
  facts.push(report.signedIn ? "signed in" : "guest");
  const hasMeta = report.metadata && typeof report.metadata === "object" && Object.keys(report.metadata).length > 0;
  const id = escapeHTML(report.id || "");
  const ref = escapeHTML(report.ref || "");
  const action = meta.value === "open"
    ? `<div class="admin-report-actions">
        <label class="sr-only" for="panelReportNote-${id}">Note about report ${ref}</label>
        <input class="admin-note admin-report-note-input" id="panelReportNote-${id}" type="text" maxlength="300" autocomplete="off" placeholder="Note about the outcome (needed to mark done or dismissed)">
        <button class="sub-btn sub-btn--approve" type="button" data-panel-report-id="${id}" data-panel-report-status="done" aria-label="Mark report ${ref} done">${icon("check")}<span>Mark done</span></button>
        <button class="sub-btn sub-btn--withdraw" type="button" data-panel-report-id="${id}" data-panel-report-status="dismissed" aria-label="Dismiss report ${ref}">${icon("close")}<span>Dismiss</span></button>
      </div>`
    : `<p class="admin-report-resolution"><strong>${meta.label}:</strong> ${escapeHTML(report.resolutionNote || "")}</p>
      <p class="admin-report-when">Marked ${meta.value}${report.resolvedBy ? ` by ${escapeHTML(report.resolvedBy)}` : ""}${report.resolvedAt ? ` · ${escapeHTML(panelDate(report.resolvedAt))}` : ""}</p>`;
  return `<article class="admin-report admin-report--${meta.value}" data-report-status="${meta.value}">
      <div class="admin-report-top"><strong>${escapeHTML(category)}</strong><span class="admin-report-top-right"><span class="panel-scan-chip panel-scan-chip--${meta.tone}">${icon(meta.icon)}${meta.label}</span><span class="admin-report-ref">${ref}</span></span></div>
      <p class="admin-report-when">${escapeHTML(facts.join(" · "))}</p>
      <p class="admin-report-what">${escapeHTML(report.whatHappened || "")}</p>
      ${report.steps ? `<p class="admin-report-fact"><strong>Steps:</strong> ${escapeHTML(report.steps)}</p>` : ""}
      ${report.tried ? `<p class="admin-report-fact"><strong>Tried:</strong> ${escapeHTML(report.tried)}</p>` : ""}
      ${hasMeta
        ? `<details class="admin-report-meta"><summary>Attached browser and extension details</summary><dl>${adminReportMetaRows(report.metadata)}</dl></details>`
        : `<p class="admin-report-nometa">No browser or extension details attached.</p>`}
      ${action}
    </article>`;
}

function reportSearchText(report) {
  const category = ISSUE_CATEGORY_LABELS[report.category] || report.category || "";
  const meta = reportStatusMeta(report.status);
  return [report.ref, report.category, category, report.extensionName, report.email, report.whatHappened, report.steps, report.tried, meta.value, report.resolutionNote, report.resolvedBy].filter(Boolean).join(" ").toLowerCase();
}

function panelReportFiltersHTML() {
  const counts = (adminPanelData && adminPanelData.reportCounts) || { open: 0, done: 0, dismissed: 0, total: 0 };
  const hide = adminPanelReportHideResolved === true;
  const active = hide ? "open" : (["open", "done", "dismissed", "all"].includes(adminPanelReportStatus) ? adminPanelReportStatus : "all");
  const items = [
    ["open", "Open", counts.open],
    ["done", "Done", counts.done],
    ["dismissed", "Dismissed", counts.dismissed],
    ["all", "All", counts.total || 0]
  ];
  return `<div class="panel-filters" role="group" aria-label="Show bug reports by status">${items.map(([value, label, n]) => `<button class="chip${value === active ? " is-active" : ""}" type="button" data-panel-report-filter="${value}" aria-pressed="${value === active}">${label} <span>${Number(n) || 0}</span></button>`).join("")}</div>
    <label class="panel-toggle"><input type="checkbox" id="adminPanelReportHideResolved" data-panel-report-hide-resolved${hide ? " checked" : ""}><span class="panel-toggle-track" aria-hidden="true"></span><span class="panel-toggle-label">Hide resolved (done and dismissed)</span></label>`;
}

function renderAdminPanelReportList() {
  const box = $("#adminPanelReportList");
  if (!box || !adminPanelData) return;
  const query = adminPanelReportFilter.trim().toLowerCase();
  const all = adminPanelData.reports || [];
  const hideResolved = adminPanelReportHideResolved === true;
  const status = hideResolved ? "open" : (["open", "done", "dismissed"].includes(adminPanelReportStatus) ? adminPanelReportStatus : "all");
  const byStatus = status === "all" ? all : all.filter((report) => reportStatusMeta(report.status).value === status);
  const shown = query ? byStatus.filter((report) => reportSearchText(report).includes(query)) : byStatus;
  const counts = adminPanelData.reportCounts || { open: 0, done: 0, dismissed: 0, total: 0 };
  const statusLabel = { open: "Open", done: "Done", dismissed: "Dismissed", all: "All" }[status];
  const narrowed = status !== "all" || Boolean(query);
  const countLine = `${Number(counts.open) || 0} open · ${Number(counts.done) || 0} done · ${Number(counts.dismissed) || 0} dismissed${hideResolved ? " · resolved hidden" : ""}${narrowed ? ` · showing ${shown.length} of ${all.length} report${all.length === 1 ? "" : "s"}${status !== "all" ? ` · ${statusLabel} only` : ""}${query ? ` · search “${adminPanelReportFilter.trim()}”` : ""}` : ""}.`;
  if (!shown.length) {
    const title = query ? "No bug reports match your search" : (status !== "all" ? `No ${statusLabel.toLowerCase()} bug reports` : "No bug reports");
    const scopeHint = hideResolved ? ". The Hide resolved toggle is on" : (status !== "all" ? `. The status filter is set to ${statusLabel}; choose All to search every report` : "");
    const hint = query
      ? `Try a report ref like BUG-…, a category, an extension name, an email, or a word from the report or its note${scopeHint}.`
      : (hideResolved ? "No open bug reports right now. Turn off Hide resolved to see done and dismissed reports." : `No reports are marked ${statusLabel.toLowerCase()} right now. Choose another status or All to see the rest.`);
    box.innerHTML = `<p class="panel-count-line" role="status">${escapeHTML(countLine)}</p>
      <div class="admin-empty"><span class="admin-empty-icon" aria-hidden="true">${icon("search")}</span><strong>${escapeHTML(title)}</strong><p>${escapeHTML(hint)}</p></div>`;
    return;
  }
  box.innerHTML = `<p class="panel-count-line" role="status">${escapeHTML(countLine)}</p><div class="admin-report-list">${shown.map(panelReportHTML).join("")}</div>`;
}

async function resolveAdminReport(id, status, button) {
  if (!id || (status !== "done" && status !== "dismissed") || adminPanelBusy) return;
  const input = $(`#panelReportNote-${id}`);
  const note = input ? input.value.trim() : "";
  if (note.length < 3) {
    showToast("Add a short note first (at least 3 characters).");
    if (input) input.focus();
    return;
  }
  adminPanelBusy = true;
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
  }
  try {
    const data = await apiFetch(`admin/reports/${encodeURIComponent(id)}/resolve`, { method: "POST", body: { status, note } });
    adminPanelData = data;
    renderAdminPanel();
    showToast(status === "done" ? "Report marked done." : "Report dismissed.");
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      adminPanelDialog.close();
      handleSessionLost();
      return;
    }
    const message = error.fields ? Object.values(error.fields)[0] : (error.message || "Could not update the report. Try again.");
    showToast(message);
    if (button) {
      button.disabled = false;
      button.classList.remove("is-loading");
    }
  } finally {
    adminPanelBusy = false;
  }
}

function renderAdminPanelReports() {
  const reports = adminPanelData.reports || [];
  const counts = adminPanelData.reportCounts || { open: 0, done: 0, dismissed: 0, total: 0 };
  if (!reports.length && !Number(counts.total)) {
    return `<div class="admin-empty">
        <span class="admin-empty-icon" aria-hidden="true">${icon("bell")}</span>
        <strong>No bug reports</strong>
        <p>Reports from the troubleshooting hub show here, newest first. None have arrived yet.</p>
      </div>`;
  }
  return `<p class="panel-lead">${Number(counts.open) || 0} open, ${Number(counts.done) || 0} done, ${Number(counts.dismissed) || 0} dismissed. Open reports show first, then handled ones, newest first in each group, up to 50. <strong>Hide resolved</strong> is on by default, so only open reports show each time the panel opens. Turn it off, or pick Done, Dismissed, or All, to see handled reports too; search works inside the chosen status and the toggle setting. Browser and extension details appear only when the visitor chose to attach them. To close a report, add a short note and press <strong>Mark done</strong> or <strong>Dismiss</strong>. A signed-in reporter gets the note. Only open reports count on the overview.</p>
    ${panelReportFiltersHTML()}
    <div class="panel-search">
      ${icon("search")}
      <input id="adminPanelReportSearch" type="search" autocomplete="off" spellcheck="false" placeholder="Search by ref, category, extension, email, or text" aria-label="Search bug reports" value="${escapeHTML(adminPanelReportFilter)}">
    </div>
    <div id="adminPanelReportList"></div>`;
}

function panelEngineCheck(key, title, hint, checked) {
  return `<label class="panel-check"><input type="checkbox" data-panel-engine="${key}"${checked ? " checked" : ""}><span><strong>${escapeHTML(title)}</strong><small>${escapeHTML(hint)}</small></span></label>`;
}

function panelEngineField(key, label, value, min, help) {
  return `<label class="panel-field"><span>${escapeHTML(label)}</span><input type="number" inputmode="numeric" step="1" min="${min}" max="100" data-panel-engine="${key}" value="${escapeHTML(String(value))}">${help ? `<small class="panel-field-help">${escapeHTML(help)}</small>` : ""}</label>`;
}

function renderAdminPanelSettings() {
  const e = adminPanelData.engine || {};
  const ov = adminPanelData.overview;
  const ai = e.ai || {};
  const aiHint = !ai.configured
    ? "No AI key is set on the server, so hard cases go to a person. Set GEMINI_API_KEY, or AI_REVIEW_API_KEY and AI_REVIEW_MODEL, then restart the server."
    : `Model: ${ai.model || "not set"}${ai.provider ? ` at ${ai.provider}` : ""}. Only listing text is sent. The model never sees email, account ids, or IP addresses.`;
  const aiThreshold = Number(e.aiMinConfidence) || 80;
  const aiApproveFloor = Number.isFinite(Number(e.aiApproveFloor)) && e.aiApproveFloor !== null && e.aiApproveFloor !== "" ? Number(e.aiApproveFloor) : 80;
  const aiRejectFloor = Number.isFinite(Number(e.aiRejectFloor)) && e.aiRejectFloor !== null && e.aiRejectFloor !== "" ? Number(e.aiRejectFloor) : 85;
  const aiAccept = Math.max(aiThreshold, aiApproveFloor);
  const aiReject = Math.max(aiThreshold, aiRejectFloor);
  return `<div class="panel-setting-group">
      <h3>Auto-review engine</h3>
      <p class="panel-lead">Fixed rules check every new or edited submission (security 50%, performance 25%, efficiency 25%). Changes apply to the next submission or the next <strong>Run auto-review</strong> press. A reviewer can still change any decision in the review queue.</p>
      ${panelEngineCheck("enabled", "Check new submissions automatically", "Turn the engine off to send every submission to a person.", Boolean(e.enabled))}
      ${panelEngineCheck("autoApprove", "Publish listings the rules accept", "When off, accepted listings wait for a person.", Boolean(e.autoApprove))}
      ${panelEngineCheck("autoReject", "Reject listings the rules reject", "Unsafe or very low-scoring listings are rejected with the engine reason.", Boolean(e.autoReject))}
      <div class="panel-fields">
        ${panelEngineField("minScore", "Minimum overall score to accept (50–100)", e.minScore, 50)}
        ${panelEngineField("minSecurity", "Minimum security score to accept (50–100)", e.minSecurity, 50)}
      </div>
      ${panelEngineCheck("aiEnabled", "Use the AI second pass for hard cases", aiHint, Boolean(e.aiEnabled))}
      <div class="panel-fields">
        ${panelEngineField("aiMinConfidence", "AI confidence threshold (50–100)", e.aiMinConfidence, 50, "The lowest confidence the AI check must show before the engine acts on its answer at all. Below this number, the listing waits for a person. It is the base for both trust floors below.")}
        ${panelEngineField("aiApproveFloor", "Accept trust floor (50–100)", e.aiApproveFloor, 50, "How sure the AI check must be before the engine trusts an accept and publishes the listing without a person. An accept needs the higher of this floor and the AI confidence threshold.")}
        ${panelEngineField("aiRejectFloor", "Reject trust floor (50–100)", e.aiRejectFloor, 50, "How sure the AI check must be before the engine trusts a reject and turns the listing away without a person. A reject needs the higher of this floor and the AI confidence threshold. Keep it at or above the accept floor so one unsure answer cannot turn a builder away.")}
      </div>
      <p class="panel-note">With the values above, the AI check can accept a listing at confidence ${aiAccept}+ and reject one at confidence ${aiReject}+. A lower answer goes to a person. An AI accept also needs the rule scores to hold (security 60+, performance 40+, efficiency 40+). The values are clamped to whole numbers from 50 to 100 by the server.</p>
      <div class="panel-shortcuts">
        <button class="btn btn--primary panel-btn" type="button" data-panel-save-engine>${icon("check")}<span>Save engine settings</span></button>
        <button class="btn btn--light panel-btn" type="button" data-panel-tab="overview">${icon("arrow-left")}<span>Back to overview</span></button>
      </div>
      <p class="panel-note" role="status" id="adminPanelSettingsNote">Engine: ${e.enabled ? "on" : "off"} · accepted by the engine: ${Number(e.autoApproved) || 0} · rejected: ${Number(e.autoRejected) || 0} · decided by AI: ${Number(e.aiDecided) || 0} · waiting: ${Number(e.waiting) || 0}.</p>
    </div>
    <div class="panel-setting-group">
      <h3>Store services</h3>
      <p class="panel-lead">These are set by the server's environment variables and cannot be changed here.</p>
      ${panelServerFactsHTML(ov)}
      <p class="panel-note">Compatibility checks and Telegram client changes are recorded in the review queue under <strong>Telegram compatibility watch</strong>.</p>
      <div class="panel-shortcuts">
        <button class="btn btn--light panel-btn" type="button" data-open-admin>${icon("bolt")}<span>Open review queue</span></button>
        <button class="btn btn--light panel-btn" type="button" data-panel-download-backup>${icon("download")}<span>Download backup</span></button>
        <button class="btn btn--light panel-btn" type="button" data-panel-restore-backup>${icon("loop")}<span>Restore backup</span></button>
      </div>
      <p class="panel-note">Download a full backup as a <code>.tar</code> archive with db.json and every file in <code>data/media/</code>, or load one back with <strong>Restore backup</strong> (older .json backups also work). The file holds account records, password hashes, uploads, and reset token hashes, so keep it private. Each change also keeps the previous valid db.json in <code>data/backups/</code>. Uploaded media gets the same rolling backups in <code>data/backups/media/</code> (last ${Number((((ov.server || {}).mediaBackups) || {}).keep) || 20}), and a missing media file comes back from them on its own. A restore replaces all store data with the file, restores the uploaded media from the archive, and keeps the database it replaced in <code>data/backups/</code>.</p>
    </div>`;
}

function panelLogMeta(row) {
  return PANEL_LOG_META[row.action] || { label: row.action || "Action", icon: "list" };
}

function panelLogTypeLabel(action) {
  return action === "all" ? "All actions" : ((PANEL_LOG_META[action] || {}).label || action || "Action");
}

function panelLogSearchText(row) {
  const meta = panelLogMeta(row);
  return [row.action, meta.label, row.text, row.by, row.at].filter(Boolean).join(" ").toLowerCase();
}

/* Action types found in the loaded log, in the server's action order, each with its count. */
function panelLogTypes(log) {
  const counts = new Map();
  log.forEach((row) => {
    const action = row.action || "";
    counts.set(action, (counts.get(action) || 0) + 1);
  });
  const known = Object.keys(PANEL_LOG_META);
  const actions = [
    ...known.filter((action) => counts.has(action)),
    ...Array.from(counts.keys()).filter((action) => !known.includes(action)).sort()
  ];
  return actions.map((action) => ({ action, label: panelLogTypeLabel(action), count: counts.get(action) || 0 }));
}

function renderAdminPanelLog() {
  const log = adminPanelData.log || [];
  if (!log.length) {
    return `<div class="admin-empty">
        <span class="admin-empty-icon" aria-hidden="true">${icon("list")}</span>
        <strong>No actions logged yet</strong>
        <p>Review decisions, engine settings, account changes, and compatibility checks show here as reviewers do them.</p>
      </div>`;
  }
  const types = panelLogTypes(log);
  if (adminPanelLogType !== "all" && !types.some((type) => type.action === adminPanelLogType)) adminPanelLogType = "all";
  const chips = [["all", "All", log.length], ...types.map((type) => [type.action, type.label, type.count])];
  return `<p class="panel-lead">Newest first, last ${log.length} entries loaded (the server keeps the latest 200). Each row shows who did it, what changed, and when. Pick an action type or search to find one entry fast.</p>
    <div class="panel-filters" role="group" aria-label="Show action log entries by action type">${chips.map(([value, label, n]) => `<button class="chip${value === adminPanelLogType ? " is-active" : ""}" type="button" data-panel-log-type="${escapeHTML(value)}" aria-pressed="${value === adminPanelLogType}">${escapeHTML(label)} <span>${Number(n) || 0}</span></button>`).join("")}</div>
    <div class="panel-search">
      ${icon("search")}
      <input id="adminPanelLogSearch" type="search" autocomplete="off" spellcheck="false" placeholder="Search by action, detail, or reviewer email" aria-label="Search action log" value="${escapeHTML(adminPanelLogFilter)}">
    </div>
    <div id="adminPanelLogList"></div>`;
}

function renderAdminPanelLogList() {
  const box = $("#adminPanelLogList");
  if (!box || !adminPanelData) return;
  const all = adminPanelData.log || [];
  const query = adminPanelLogFilter.trim().toLowerCase();
  const type = adminPanelLogType;
  const byType = type === "all" ? all : all.filter((row) => (row.action || "") === type);
  const shown = query ? byType.filter((row) => panelLogSearchText(row).includes(query)) : byType;
  const typeLabel = panelLogTypeLabel(type);
  const narrowed = type !== "all" || Boolean(query);
  const countLine = `${all.length} entr${all.length === 1 ? "y" : "ies"} loaded${narrowed ? ` · showing ${shown.length} of ${all.length}${type !== "all" ? ` · ${typeLabel} only` : ""}${query ? ` · search “${adminPanelLogFilter.trim()}”` : ""}` : ""}.`;
  if (!shown.length) {
    const title = query ? "No action log entries match your search" : `No ${typeLabel} entries yet`;
    const hint = query
      ? `Try a word from the detail, a reviewer email, or an action name${type !== "all" ? `. The type filter is set to ${typeLabel}; choose All to search every entry` : ""}.`
      : "Choose All to see every entry.";
    box.innerHTML = `<p class="panel-count-line" role="status">${escapeHTML(countLine)}</p>
      <div class="admin-empty"><span class="admin-empty-icon" aria-hidden="true">${icon("search")}</span><strong>${escapeHTML(title)}</strong><p>${escapeHTML(hint)}</p></div>`;
    return;
  }
  box.innerHTML = `<p class="panel-count-line" role="status">${escapeHTML(countLine)}</p><ul class="panel-log">${shown.map((row) => {
      const meta = panelLogMeta(row);
      return `<li class="panel-log-row" data-log-action="${escapeHTML(row.action || "")}">
          <span class="panel-log-time">${escapeHTML(formatRelative(row.at))}</span>
          <span class="panel-log-kind">${icon(meta.icon)}<span>${escapeHTML(meta.label)}</span></span>
          <span class="panel-log-text">${escapeHTML(row.text || "")}</span>
          <span class="panel-log-by">${escapeHTML(row.by || "")}</span>
        </li>`;
    }).join("")}</ul>`;
}

function renderAdminPanel() {
  if (!adminPanelBody) return;
  $$("#adminPanelTabs [data-panel-tab]").forEach((tab) => {
    const active = tab.dataset.panelTab === adminPanelTab;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-pressed", String(active));
  });
  const data = adminPanelData;
  if (data && data.overview) {
    $$("#adminPanelDialog [data-panel-count]").forEach((el) => {
      const key = el.dataset.panelCount;
      const value = key === "live" ? (data.live || []).length : key === "users" ? data.overview.users.total : key === "reports" ? data.overview.reports : 0;
      el.textContent = String(value);
    });
  }
  if (!data) {
    adminPanelBody.innerHTML = adminPanelError
      ? `<div class="admin-empty admin-empty--error" role="alert">
          <span class="admin-empty-icon" aria-hidden="true">${icon("bell")}</span>
          <strong>Could not load the admin panel</strong>
          <p>${escapeHTML(adminPanelError)}</p>
          <button class="btn btn--primary admin-empty-btn" type="button" data-panel-refresh>${icon("loop")}<span>Try again</span></button>
        </div>`
      : `<p class="panel-loading" role="status">Loading the admin panel…</p>`;
    return;
  }
  adminPanelBody.removeAttribute("aria-busy");
  let html = "";
  if (adminPanelTab === "listings") html = renderAdminPanelListings();
  else if (adminPanelTab === "users") html = renderAdminPanelAccounts();
  else if (adminPanelTab === "reports") html = renderAdminPanelReports();
  else if (adminPanelTab === "settings") html = renderAdminPanelSettings();
  else if (adminPanelTab === "log") html = renderAdminPanelLog();
  else html = renderAdminPanelOverview();
  adminPanelBody.innerHTML = html;
  if (adminPanelTab === "users") renderAdminPanelUserList();
  else if (adminPanelTab === "listings") {
    renderAdminPanelListingList();
    renderAdminPanelTakenDown();
  } else if (adminPanelTab === "reports") renderAdminPanelReportList();
  else if (adminPanelTab === "log") renderAdminPanelLogList();
}

async function openAdminPanelDialog() {
  closeMobileNav();
  if (!currentUser || currentUser.role !== "admin") {
    showToast("Only reviewers can open the admin panel.");
    return;
  }
  [accountDialog, libraryDialog, formDialog, adminDialog, aiReviewsDialog, adminPanelDialog, panelEditDialog].forEach((dialog) => {
    if (dialog && dialog.open) dialog.close();
  });
  adminPanelTab = "overview";
  adminPanelUserFilter = "";
  adminPanelUserSessions = "all";
  adminPanelListingFilter = "";
  adminPanelUserPage = 1;
  adminPanelListingPage = 1;
  adminPanelReportFilter = "";
  adminPanelReportStatus = "open";
  adminPanelReportHideResolved = true;
  adminPanelLogFilter = "";
  adminPanelLogType = "all";
  adminPanelPending = null;
  adminPanelShare = null;
  adminPanelError = "";
  adminPanelData = null;
  adminPanelLoadedAt = 0;
  panelEditStale = false;
  renderAdminPanel();
  openDialog(adminPanelDialog);
  adminPanelDialog.scrollTop = 0;
  await loadAdminPanel();
  const firstTab = adminPanelDialog.querySelector("[data-panel-tab]");
  if (firstTab) firstTab.focus({ preventScroll: true });
}

/* A refreshed panel must not overwrite an open edit dialog for a listing that is gone. */
function checkPanelEditStillLive(data) {
  if (!panelEditDialog || !panelEditDialog.open || !adminPanelEditId) return;
  if ((data.live || []).some((entry) => entry.id === adminPanelEditId)) return;
  panelEditStale = true;
  const saveBtn = $("#panelListingSave");
  if (saveBtn) saveBtn.disabled = true;
  const errorBox = $("#panelListingError");
  if (errorBox) errorBox.hidden = true;
  setPanelListingError("This listing is no longer live. Another reviewer may have taken it down. Close this dialog to see the latest list.");
}

/*
 * Load the admin panel data. The server returns the whole panel state, so the
 * newest answer replaces the old one. A newer request cancels an older answer.
 * With { focus: true } the reload is quiet: it waits 1 second between tries,
 * skips while an action is in progress, and does not show a toast on failure.
 */
async function loadAdminPanel(options = {}) {
  if (!adminPanelDialog || !adminPanelBody || !adminPanelDialog.open) return;
  const quiet = options.focus === true;
  if (quiet && (adminPanelLoading || adminPanelBusy)) return;
  if (quiet && Date.now() - adminPanelLoadedAt < 1000) return;
  const seq = ++adminPanelRequestSeq;
  adminPanelLoading = true;
  if (adminPanelData) {
    adminPanelBody.setAttribute("aria-busy", "true");
  } else {
    adminPanelError = "";
    renderAdminPanel();
  }
  try {
    const data = await apiFetch("admin/panel");
    if (seq !== adminPanelRequestSeq) return;
    if (!adminPanelDialog.open) return;
    adminPanelData = data;
    adminPanelLoadedAt = Date.now();
    adminPanelError = "";
    renderAdminPanel();
    checkPanelEditStillLive(data);
  } catch (error) {
    if (seq !== adminPanelRequestSeq) return;
    adminPanelBody.removeAttribute("aria-busy");
    if (error.status === 401 || error.status === 403) {
      adminPanelDialog.close();
      handleSessionLost();
      return;
    }
    adminPanelError = error.message || "The admin panel did not load. Check your connection and try again.";
    if (!adminPanelData) renderAdminPanel();
    else if (!quiet) showToast(adminPanelError);
  } finally {
    if (seq === adminPanelRequestSeq) adminPanelLoading = false;
  }
}

function setPanelRoleError(message) {
  if (!panelRoleError) return;
  panelRoleError.textContent = message || "";
  panelRoleError.hidden = !message;
}

function openPanelRoleDialog(button) {
  const userId = button && button.dataset ? button.dataset.panelUserId : "";
  const role = button && button.dataset ? button.dataset.panelRole : "";
  if (!userId || !role || !panelRoleDialog) return;
  const user = ((adminPanelData && adminPanelData.users) || []).find((item) => item.id === userId) || {};
  const name = user.name || user.email || "this account";
  pendingRoleChange = { userId, role, button };
  if (panelRoleLead) {
    panelRoleLead.textContent = role === "admin"
      ? `Make ${name} a reviewer. They can open the admin panel and change the store. Their current sessions end at once.`
      : `Remove reviewer access from ${name}. Their current sessions end at once.`;
  }
  if (panelRolePassword) panelRolePassword.value = "";
  setPanelRoleError("");
  openDialog(panelRoleDialog);
  if (panelRolePassword) panelRolePassword.focus({ preventScroll: true });
}

function closePanelRoleDialog() {
  pendingRoleChange = null;
  panelRoleBusy = false;
  if (panelRoleDialog && panelRoleDialog.open) panelRoleDialog.close();
}

async function setAdminUserRole(userId, role, button, password) {
  if (!userId || !role || adminPanelBusy) return;
  adminPanelBusy = true;
  panelRoleBusy = true;
  const confirmBtn = $("#panelRoleConfirm");
  if (confirmBtn) {
    confirmBtn.disabled = true;
    confirmBtn.classList.add("is-loading");
    confirmBtn.setAttribute("aria-busy", "true");
  }
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
  }
  try {
    const data = await apiFetch(`admin/users/${encodeURIComponent(userId)}/role`, { method: "POST", body: { role, confirmPassword: password } });
    adminPanelPending = null;
    adminPanelData = data;
    closePanelRoleDialog();
    renderAdminPanel();
    showToast(role === "admin" ? "Reviewer access granted. Their sessions ended." : "Reviewer access removed. Their sessions ended.");
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      closePanelRoleDialog();
      adminPanelDialog.close();
      handleSessionLost();
      return;
    }
    const message = error.message || "Could not change the role. Try again.";
    if (panelRoleDialog && panelRoleDialog.open) {
      setPanelRoleError(message);
      if (panelRolePassword && error.fields && error.fields.confirmPassword) {
        panelRolePassword.focus();
        panelRolePassword.select();
      }
    } else {
      showToast(message);
    }
    renderAdminPanel();
  } finally {
    adminPanelBusy = false;
    panelRoleBusy = false;
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.classList.remove("is-loading");
      confirmBtn.removeAttribute("aria-busy");
    }
    if (button) {
      button.disabled = false;
      button.classList.remove("is-loading");
    }
  }
}

async function handleAdminUserSuspend(button) {
  if (!button || adminPanelBusy) return;
  const id = button.dataset.panelUserId || "";
  const suspended = button.dataset.panelSuspend === "true";
  if (!id) return;
  if (suspended) {
    const pending = adminPanelPending;
    if (!pending || pending.id !== id || pending.action !== "suspend" || pending.until < Date.now()) {
      adminPanelPending = { id, action: "suspend", until: Date.now() + 5000 };
      renderAdminPanelUserList();
      return;
    }
  }
  adminPanelPending = null;
  adminPanelBusy = true;
  button.disabled = true;
  button.classList.add("is-loading");
  button.setAttribute("aria-busy", "true");
  try {
    const data = await apiFetch(`admin/users/${encodeURIComponent(id)}/suspend`, { method: "POST", body: { suspended } });
    adminPanelData = data;
    renderAdminPanel();
    showToast(suspended ? "Account suspended and signed out on every device" : "Account restored. The owner can sign in again.");
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      adminPanelDialog.close();
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not change the account. Try again.");
    button.classList.remove("is-loading");
    button.removeAttribute("aria-busy");
    renderAdminPanelUserList();
  } finally {
    adminPanelBusy = false;
  }
}

async function resetAdminUserPassword(button) {
  if (!button || adminPanelBusy) return;
  const id = button.dataset.panelResetPassword || "";
  if (!id) return;
  const target = ((adminPanelData && adminPanelData.users) || []).find((user) => user.id === id);
  adminPanelPending = null;
  adminPanelBusy = true;
  button.disabled = true;
  button.classList.add("is-loading");
  try {
    const data = await apiFetch(`admin/users/${encodeURIComponent(id)}/reset-password`, { method: "POST", body: {} });
    const emailed = Boolean(data.emailed);
    const resetLink = typeof data.resetLink === "string" ? data.resetLink : "";
    delete data.resetLink;
    delete data.emailed;
    adminPanelData = data;
    adminPanelShare = { kind: "reset", email: target ? target.email : "", url: resetLink, emailed };
    renderAdminPanel();
    showToast(emailed ? "Reset link emailed" : "Reset link ready. Copy it and send it to them.");
    const share = adminPanelDialog.querySelector(".panel-share");
    if (share && share.scrollIntoView) share.scrollIntoView({ block: "nearest" });
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      adminPanelDialog.close();
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not make a reset link. Try again.");
    renderAdminPanelUserList();
  } finally {
    adminPanelBusy = false;
  }
}

async function handleAdminUserSignOut(button) {
  if (!button || adminPanelBusy) return;
  const id = button.dataset.panelSignOut || "";
  if (!id) return;
  const pending = adminPanelPending;
  if (!pending || pending.id !== id || pending.action !== "signout" || pending.until < Date.now()) {
    adminPanelPending = { id, action: "signout", until: Date.now() + 5000 };
    renderAdminPanelUserList();
    return;
  }
  adminPanelPending = null;
  adminPanelBusy = true;
  button.disabled = true;
  button.classList.add("is-loading");
  button.setAttribute("aria-busy", "true");
  try {
    const data = await apiFetch(`admin/users/${encodeURIComponent(id)}/sign-out`, { method: "POST", body: {} });
    adminPanelData = data;
    renderAdminPanel();
    showToast("All sessions for that account ended");
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      adminPanelDialog.close();
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not sign out that account. Try again.");
    button.classList.remove("is-loading");
    button.removeAttribute("aria-busy");
    renderAdminPanelUserList();
  } finally {
    adminPanelBusy = false;
  }
}

async function inviteReviewer(button, createNow) {
  if (!button || adminPanelBusy || !adminPanelData) return;
  const nameEl = $("#panelReviewerName");
  const emailEl = $("#panelReviewerEmail");
  const passEl = $("#panelReviewerPassword");
  const name = nameEl ? nameEl.value.trim() : "";
  const email = emailEl ? emailEl.value.trim().toLowerCase() : "";
  const password = passEl ? passEl.value : "";
  const markField = (el, bad) => {
    if (!el) return;
    el.closest(".panel-field")?.classList.toggle("is-invalid", Boolean(bad));
    if (bad) el.setAttribute("aria-invalid", "true");
    else el.removeAttribute("aria-invalid");
  };
  [nameEl, emailEl, passEl].forEach((el) => markField(el, false));
  if (!EMAIL_RE.test(email)) {
    showToast("Enter a valid email address for the new reviewer.");
    markField(emailEl, true);
    if (emailEl) emailEl.focus();
    return;
  }
  if (name && name.length < 2) {
    showToast("Use at least 2 characters for the name, or leave it empty.");
    markField(nameEl, true);
    if (nameEl) nameEl.focus();
    return;
  }
  if (createNow) {
    if (name.length < 2) {
      showToast("Enter their name. A new account needs a name.");
      markField(nameEl, true);
      if (nameEl) nameEl.focus();
      return;
    }
    if (password.length < 8) {
      showToast("Use a password of at least 8 characters for the new account.");
      markField(passEl, true);
      if (passEl) passEl.focus();
      return;
    }
  }
  adminPanelBusy = true;
  button.disabled = true;
  button.classList.add("is-loading");
  try {
    if (createNow) {
      const data = await apiFetch("admin/users", { method: "POST", body: { name, email, password } });
      adminPanelData = data;
      adminPanelShare = { kind: "account", name, email, password };
      renderAdminPanel();
      showToast(`Reviewer account created for ${name}`);
    } else {
      const data = await apiFetch("admin/reviewer-invites", { method: "POST", body: { name, email } });
      const invite = data.invite || {};
      delete data.invite;
      adminPanelData = data;
      adminPanelShare = { kind: "invite", id: invite.id || "", email, url: invite.url || "", emailed: Boolean(invite.emailed) };
      renderAdminPanel();
      showToast(invite.emailed ? `Invite email sent to ${email}` : "Invite link ready. Copy it and send it to them.");
    }
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      adminPanelDialog.close();
      handleSessionLost();
      return;
    }
    if (error.fields) {
      const map = { name: nameEl, email: emailEl, password: passEl };
      const key = Object.keys(error.fields)[0];
      if (map[key]) {
        markField(map[key], true);
        map[key].focus();
      }
    }
    showToast(error.message || (createNow ? "Could not create the account. Try again." : "Could not make the invite. Try again."));
    button.disabled = false;
    button.classList.remove("is-loading");
  } finally {
    adminPanelBusy = false;
  }
}

async function revokeReviewerInvite(button) {
  if (!button || adminPanelBusy) return;
  const id = button.dataset.panelInviteRevoke || "";
  if (!id) return;
  adminPanelBusy = true;
  button.disabled = true;
  button.classList.add("is-loading");
  button.setAttribute("aria-busy", "true");
  try {
    const data = await apiFetch(`admin/reviewer-invites/${encodeURIComponent(id)}/revoke`, { method: "POST", body: {} });
    adminPanelData = data;
    if (adminPanelShare && adminPanelShare.kind === "invite" && adminPanelShare.id === id) adminPanelShare = null;
    renderAdminPanel();
    showToast("Invite cancelled. The link stops working.");
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      adminPanelDialog.close();
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not cancel the invite. Try again.");
    button.classList.remove("is-loading");
    button.removeAttribute("aria-busy");
    await loadAdminPanel();
  } finally {
    adminPanelBusy = false;
  }
}

async function copyPanelShare(button) {
  if (!adminPanelShare) return;
  const urlKind = adminPanelShare.kind === "invite" || adminPanelShare.kind === "reset";
  const text = urlKind ? adminPanelShare.url : `${adminPanelShare.email} · ${adminPanelShare.password}`;
  const copied = await copyText(text);
  if (copied) flashButtonCopied(button, "Copied");
  showToast(copied
    ? (adminPanelShare.kind === "reset" ? "Reset link copied" : adminPanelShare.kind === "invite" ? "Invite link copied" : "Sign-in details copied")
    : "Could not copy. Select the text and copy it.");
}

async function takeDownListing(ref, button) {
  if (!ref || !button || adminPanelBusy) return;
  const id = button.dataset.panelListing || "";
  const input = id ? document.getElementById(`panelNote-${id}`) : null;
  const note = input ? input.value.trim() : "";
  if (note.length < 3) {
    showToast("Add a short note first. The builder gets it with the takedown.");
    if (input) input.focus();
    return;
  }
  adminPanelBusy = true;
  button.disabled = true;
  button.classList.add("is-loading");
  try {
    const data = await apiFetch(`admin/submissions/${encodeURIComponent(ref)}/review`, { method: "POST", body: { action: "reject", note } });
    applyAdminView(data);
    showToast("Listing taken down. The builder got your note.");
    await loadAdminPanel();
    try { await loadPublished(); } catch (error) { /* the panel data is already fresh */ }
    if (typeof route === "function") route();
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      adminPanelDialog.close();
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not take down the listing. Try again.");
    button.disabled = false;
    button.classList.remove("is-loading");
  } finally {
    adminPanelBusy = false;
  }
}

/* ---------- Edit a live listing (admin panel) ---------- */
function fillPanelListingMedia() {
  if (!panelListingMediaList) return;
  renderMediaProgress(panelMediaProgressEl, panelUploadProgress);
  if (!panelListingMedia.length) {
    panelListingMediaList.innerHTML = `<li class="media-empty">No showcase files. The listing page uses its default preview.</li>`;
  } else {
    panelListingMediaList.innerHTML = panelListingMedia.map((item, index) => {
      const url = escapeHTML(item.url);
      const label = item.type === "video" ? "Video" : "Photo";
      const thumb = item.type === "video"
        ? `<video src="${url}" muted playsinline preload="metadata" aria-hidden="true"></video><span class="media-kind">Video</span>`
        : `<img src="${url}" alt="Showcase photo ${index + 1}" loading="lazy" decoding="async">`;
      return `
      <li class="media-item">
        <span class="media-thumb">${thumb}</span>
        <span class="media-meta"><strong>${label} ${index + 1}</strong><small>${escapeHTML(formatBytes(item.size))}</small></span>
        <button class="media-remove" type="button" data-panel-media-remove="${index}" aria-label="Remove ${label.toLowerCase()} ${index + 1}">${icon("close")}</button>
      </li>`;
    }).join("");
  }
  const full = panelListingMedia.length >= MAX_SUBMISSION_MEDIA;
  if (panelListingMediaInput) panelListingMediaInput.disabled = panelListingMediaBusy || full;
  const pickLabel = $("#panelListingMediaPick");
  if (pickLabel) {
    pickLabel.classList.toggle("is-disabled", Boolean(panelListingMediaInput && panelListingMediaInput.disabled));
    pickLabel.classList.toggle("is-loading", panelListingMediaBusy);
    pickLabel.setAttribute("aria-disabled", String(Boolean(panelListingMediaInput && panelListingMediaInput.disabled)));
    pickLabel.setAttribute("aria-busy", String(panelListingMediaBusy));
    const text = pickLabel.querySelector("span");
    if (text) text.textContent = panelListingMediaBusy ? "Uploading…" : "Choose photos or videos";
  }
  const note = $("#panelListingMediaNote");
  if (note) {
    note.textContent = panelListingMediaBusy
      ? "Uploading… This can take a moment for videos."
      : full
        ? `You added ${MAX_SUBMISSION_MEDIA} files. Remove one to add another.`
        : "Up to 6 files. Photos: PNG, JPG, WebP, or GIF, up to 5 MB each. Videos: MP4 or WebM, up to 15 MB each. New files show on the store page as soon as you save.";
  }
}

function setPanelListingError(message, options = {}) {
  const el = $("#panelListingError");
  if (!el) return;
  panelMediaErrorText = message || "";
  el.innerHTML = "";
  el.hidden = !message;
  if (!message) return;
  const text = document.createElement("span");
  text.textContent = message;
  el.appendChild(text);
  if (options.retry && panelMediaFailedFiles.length && !panelListingMediaBusy) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "field-error-retry";
    btn.dataset.panelMediaRetry = "";
    btn.textContent = panelMediaFailedFiles.length === 1 ? "Retry upload" : `Retry ${panelMediaFailedFiles.length} uploads`;
    el.appendChild(btn);
    const hint = document.createElement("span");
    hint.className = "field-error-hint";
    hint.textContent = "The file stays on this device until it uploads. Nothing was added to the showcase.";
    el.appendChild(hint);
  }
}

function openPanelListingEdit(id) {
  if (!adminPanelData || !id || !panelEditDialog) return;
  const item = (adminPanelData.live || []).find((entry) => entry.id === id);
  if (!item) {
    showToast("That listing is not live any more. Refresh the panel.");
    return;
  }
  adminPanelEditId = id;
  panelEditStale = false;
  panelListingMedia = safeMediaList(item.mediaItems || []);
  panelListingMediaBusy = false;
  panelListingSaving = false;
  panelMediaFailedFiles = [];
  panelUploadProgress = [];
  setPanelListingError("");
  const nameEl = $("#panelListingName");
  const catEl = $("#panelListingCategory");
  const pitchEl = $("#panelListingPitch");
  const linkEl = $("#panelListingLink");
  const heading = $("#panelEditName");
  if (heading) heading.textContent = item.name || "this listing";
  if (nameEl) nameEl.value = item.name || "";
  if (catEl) catEl.value = CATEGORIES.some((cat) => cat.id === item.category) ? item.category : "";
  if (pitchEl) pitchEl.value = item.pitch || "";
  if (linkEl) linkEl.value = item.link || "";
  fillPanelListingMedia();
  renderSavedUploadNote();
  const saveBtn = $("#panelListingSave");
  if (saveBtn) saveBtn.disabled = false;
  const saveLabel = $("#panelListingSaveLabel");
  if (saveLabel) saveLabel.textContent = "Save changes";
  [libraryDialog, formDialog, adminDialog, aiReviewsDialog, accountDialog, $("#troubleshootDialog")].forEach((dialog) => {
    if (dialog && dialog.open) dialog.close();
  });
  openDialog(panelEditDialog);
  panelEditDialog.scrollTop = 0;
  if (nameEl) nameEl.focus({ preventScroll: true });
}

async function uploadPanelMediaFiles(files) {
  if (!files.length || panelListingMediaBusy) return;
  panelListingMediaBusy = true;
  panelMediaFailedFiles = [];
  panelUploadProgress = [];
  setPanelListingError("");
  fillPanelListingMedia();
  const skipped = [];
  const failed = [];
  try {
    for (const file of files) {
      if (panelListingMedia.length >= MAX_SUBMISSION_MEDIA) {
        skipped.push(`You can add up to ${MAX_SUBMISSION_MEDIA} photos and videos. Extra files were skipped.`);
        break;
      }
      const mimeType = String(file.type || "").toLowerCase();
      if (!MEDIA_TYPES.has(mimeType)) {
        skipped.push(`${file.name} is not a supported type. Use PNG, JPG, WebP, or GIF photos, or MP4 or WebM videos.`);
        continue;
      }
      const kind = mimeType.startsWith("video/") ? "video" : "image";
      if (file.size > MEDIA_LIMITS[kind]) {
        skipped.push(`${file.name} is too large. The limit is ${kind === "video" ? "15" : "5"} MB for ${kind === "video" ? "videos" : "photos"}.`);
        continue;
      }
      if (!file.size) {
        skipped.push(`${file.name} is empty. Pick another file.`);
        continue;
      }
      fillPanelListingMedia();
      const state = mediaUploadStateFor(file, mimeType, "panel");
      const kept = state.uploadId ? Math.min(state.sent, file.size) : 0;
      const row = { id: `p${(panelProgressSeq += 1)}`, name: file.name || "File", percent: Math.round((kept / Math.max(1, file.size)) * 100), state: "uploading" };
      panelUploadProgress.push(row);
      renderMediaProgress(panelMediaProgressEl, panelUploadProgress);
      try {
        const uploaded = await uploadMediaResumable(file, mimeType, state, (ratio) => {
          row.state = "uploading";
          row.percent = Math.round(Math.max(0, Math.min(1, ratio)) * 100);
          renderMediaProgress(panelMediaProgressEl, panelUploadProgress);
        });
        if (!uploaded || typeof uploaded.url !== "string") throw new Error("The server did not send the file back.");
        panelListingMedia.push({
          url: uploaded.url,
          type: uploaded.type === "video" ? "video" : "image",
          mimeType: uploaded.mimeType || mimeType,
          size: Number(uploaded.size) || file.size
        });
        panelListingMedia = safeMediaList(panelListingMedia);
        row.percent = 100;
        row.state = "done";
        fillPanelListingMedia();
        window.setTimeout(() => {
          if (!panelUploadProgress.includes(row)) return;
          panelUploadProgress = panelUploadProgress.filter((item) => item !== row);
          renderMediaProgress(panelMediaProgressEl, panelUploadProgress);
        }, 1500);
      } catch (error) {
        if (error.status === 401 || error.status === 403) {
          mediaUploadStates.delete(file);
          panelUploadProgress = panelUploadProgress.filter((item) => item !== row);
          renderMediaProgress(panelMediaProgressEl, panelUploadProgress);
          panelEditDialog.close();
          handleSessionLost();
          return;
        }
        if (error.readFailed) {
          mediaUploadStates.delete(file);
          panelUploadProgress = panelUploadProgress.filter((item) => item !== row);
          renderMediaProgress(panelMediaProgressEl, panelUploadProgress);
          skipped.push(mediaUploadErrorText(file, error));
          continue;
        }
        if (error.status === 400 || error.status === 403 || error.status === 404 || error.status === 413) dropMediaUpload(file);
        row.state = "failed";
        row.percent = 0;
        renderMediaProgress(panelMediaProgressEl, panelUploadProgress);
        failed.push({ file, message: mediaUploadErrorText(file, error) });
      }
    }
  } finally {
    panelListingMediaBusy = false;
    panelMediaFailedFiles = failed.map((row) => row.file);
    fillPanelListingMedia();
    const parts = [];
    if (failed.length) {
      const more = failed.length > 1 ? ` (${failed.length - 1} more file${failed.length === 2 ? "" : "s"} also failed)` : "";
      const resumable = failed.some((item) => {
        const info = mediaUploadStates.get(item.file);
        return Boolean(info && info.uploadId && info.sent > 0);
      });
      parts.push(`${failed[0].message}${more} ${resumable ? "Press Retry to continue from where it stopped." : "Press Retry to try again."}`);
    }
    if (skipped.length) {
      const more = skipped.length > 1 ? ` (${skipped.length - 1} more file${skipped.length === 2 ? "" : "s"} skipped)` : "";
      parts.push(skipped[0] + more);
    }
    setPanelListingError(parts.join(" "), { retry: failed.length > 0 });
  }
}

async function handlePanelMediaPick() {
  if (!panelListingMediaInput) return;
  const files = Array.from(panelListingMediaInput.files || []);
  panelListingMediaInput.value = "";
  if (!files.length || !backend.available || !currentUser || panelListingMediaBusy) return;
  await uploadPanelMediaFiles(files);
}

function retryPanelMediaUploads(button) {
  if (panelListingMediaBusy || !panelMediaFailedFiles.length) return;
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
  }
  uploadPanelMediaFiles(panelMediaFailedFiles.slice());
}

async function savePanelListingEdit(event) {
  if (event) event.preventDefault();
  if (!adminPanelEditId || panelListingSaving || panelListingMediaBusy) return;
  if (panelEditStale) {
    setPanelListingError("This listing is no longer live. Another reviewer may have taken it down. Close this dialog to see the latest list.");
    return;
  }
  const nameEl = $("#panelListingName");
  const catEl = $("#panelListingCategory");
  const pitchEl = $("#panelListingPitch");
  const linkEl = $("#panelListingLink");
  const name = nameEl ? nameEl.value.trim() : "";
  const category = catEl ? catEl.value : "";
  const pitch = pitchEl ? pitchEl.value.trim() : "";
  const link = linkEl ? linkEl.value.trim() : "";
  if (name.length < 2 || name.length > 40) {
    setPanelListingError("Enter the extension name, from 2 to 40 characters.");
    if (nameEl) nameEl.focus();
    return;
  }
  if (!category) {
    setPanelListingError("Choose a category.");
    if (catEl) catEl.focus();
    return;
  }
  if (pitch.length < 8 || pitch.length > 90) {
    setPanelListingError("Write a pitch from 8 to 90 characters.");
    if (pitchEl) pitchEl.focus();
    return;
  }
  if (!/^https:\/\/\S+$/i.test(link)) {
    setPanelListingError("Enter a full link that starts with https://.");
    if (linkEl) linkEl.focus();
    return;
  }
  panelListingSaving = true;
  setPanelListingError("");
  const saveBtn = $("#panelListingSave");
  const saveLabel = $("#panelListingSaveLabel");
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.classList.add("is-loading");
    saveBtn.setAttribute("aria-busy", "true");
  }
  if (saveLabel) saveLabel.textContent = "Saving…";
  try {
    const data = await apiFetch(`admin/listings/${encodeURIComponent(adminPanelEditId)}`, {
      method: "PATCH",
      body: { name, category, pitch, link, media: panelListingMedia.map((item) => item.url) }
    });
    adminPanelData = data;
    adminPanelEditId = "";
    if (panelEditDialog.open) panelEditDialog.close();
    renderAdminPanel();
    showToast("Live listing updated.");
    try { await loadPublished(); } catch (error) { /* the panel data is already fresh */ }
    if (typeof route === "function") route();
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      panelEditDialog.close();
      handleSessionLost();
      return;
    }
    const message = error.fields ? Object.values(error.fields)[0] : (error.message || "Could not save the listing. Try again.");
    setPanelListingError(message);
  } finally {
    panelListingSaving = false;
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.classList.remove("is-loading");
      saveBtn.removeAttribute("aria-busy");
    }
    if (saveLabel) saveLabel.textContent = "Save changes";
  }
}

async function restorePanelListing(id, button) {
  if (!id || !button || adminPanelBusy) return;
  adminPanelBusy = true;
  button.disabled = true;
  button.classList.add("is-loading");
  try {
    const data = await apiFetch(`admin/listings/${encodeURIComponent(id)}/restore`, { method: "POST", body: {} });
    adminPanelData = data;
    renderAdminPanel();
    showToast("Listing restored. It is live in the store again.");
    try { await loadPublished(); } catch (error) { /* the panel data is already fresh */ }
    if (typeof route === "function") route();
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      adminPanelDialog.close();
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not restore the listing. Try again.");
    button.disabled = false;
    button.classList.remove("is-loading");
  } finally {
    adminPanelBusy = false;
  }
}

async function savePanelEngineSettings(button) {
  if (!button || adminPanelBusy || !adminPanelData) return;
  const field = (key) => adminPanelBody.querySelector(`[data-panel-engine="${key}"]`);
  const check = (key) => {
    const el = field(key);
    return Boolean(el && el.checked);
  };
  const payload = {
    enabled: check("enabled"),
    autoApprove: check("autoApprove"),
    autoReject: check("autoReject"),
    aiEnabled: check("aiEnabled"),
    minScore: NaN,
    minSecurity: NaN,
    aiMinConfidence: NaN,
    aiApproveFloor: NaN,
    aiRejectFloor: NaN
  };
  for (const key of ["minScore", "minSecurity", "aiMinConfidence", "aiApproveFloor", "aiRejectFloor"]) {
    const el = field(key);
    const value = el ? Number(String(el.value).trim()) : NaN;
    payload[key] = value;
    if (!Number.isFinite(value) || Math.round(value) !== value || value < 50 || value > 100) {
      showToast("Use a whole number from 50 to 100 for each threshold.");
      if (el) el.focus();
      return;
    }
  }
  adminPanelBusy = true;
  button.disabled = true;
  button.classList.add("is-loading");
  try {
    const data = await apiFetch("admin/engine", { method: "POST", body: payload });
    applyAdminView(data);
    adminPanelData.engine = data.engine || adminPanelData.engine;
    if (adminPanelData.overview && data.engine && data.engine.ai) adminPanelData.overview.server.ai = data.engine.ai;
    showToast("Engine settings saved");
    await loadAdminPanel();
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      adminPanelDialog.close();
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not save the settings. Try again.");
    button.disabled = false;
    button.classList.remove("is-loading");
  } finally {
    adminPanelBusy = false;
  }
}

/* ---------- Backend boot ---------- */
function parseTelegramStartParam(raw) {
  const value = String(raw || "").trim();
  const match = /^ext_([a-z0-9][a-z0-9-]{0,39})(?:_([A-Za-z0-9]{12}))?$/.exec(value);
  if (match) return { extId: match[1], ticket: match[2] || "" };
  if (/^[a-z0-9][a-z0-9-]{0,39}$/.test(value)) return { extId: value, ticket: "" };
  return null;
}

function addExtensionFromTelegram(extId) {
  const ext = EXTENSIONS.find((item) => item.id === extId && !item.community);
  if (!ext) return null;
  if (!state.added.has(ext.id)) {
    setAdded(ext.id, true);
    showToast(`${ext.name} added from Telegram`);
  }
  return ext;
}

async function handleTelegramStartParam() {
  const raw = window.location.hash.replace(/^#/, "");
  if (!raw || raw.startsWith("/") || (!raw.includes("tgWebAppStartParam") && !raw.includes("tgWebAppData"))) return;
  let params;
  try {
    params = new URLSearchParams(raw);
  } catch (error) {
    return;
  }
  const initData = params.get("tgWebAppData") || "";
  if (initData) telegramInitData = initData;
  const parsed = parseTelegramStartParam(params.get("tgWebAppStartParam") || "");
  const ext = parsed ? EXTENSIONS.find((item) => item.id === parsed.extId && !item.community) : null;
  if (parsed && !ext) return;

  if (initData) {
    try {
      const result = await apiFetch("telegram/miniapp", { method: "POST", body: { initData } });
      if (result && Array.isArray(result.saved)) applySaved(result.saved);
      if (result && result.linked) {
        if (result.extension && result.extension.newlyConnected) showToast(`${result.extension.name} connected to ${result.user.name}`);
        else if (result.linkedNow) showToast(`Telegram linked to ${result.user.name}`);
      } else if (ext) {
        addExtensionFromTelegram(ext.id);
        showToast("Sign in to TeleForge in your browser, then tap Add again to link Telegram.");
      }
    } catch (error) {
      if (ext) addExtensionFromTelegram(ext.id);
    }
  } else if (ext) {
    addExtensionFromTelegram(ext.id);
  }

  window.history.replaceState(null, "", ext ? `#/extension/${ext.id}` : "#/");
  route();
}

async function retryHomeLoad() {
  if (homeRetryBusy) return;
  homeRetryBusy = true;
  if (typeof setHomeError === "function") setHomeError("");
  if (typeof setHomeLoading === "function") setHomeLoading(true);
  try {
    await initAccount();
  } finally {
    homeRetryBusy = false;
  }
}

async function retryDetailLoad() {
  if (homeRetryBusy) return;
  homeRetryBusy = true;
  detailView.innerHTML = detailSkeletonHTML();
  detailView.setAttribute("aria-busy", "true");
  try {
    if (!backend.available) await initAccount();
    else await loadPublished();
  } finally {
    homeRetryBusy = false;
    route();
  }
}

/* Remove the top loading bar when the first load is done. */
function finishBoot() {
  const root = document.documentElement;
  if (!root.classList.contains("is-booting")) return;
  root.classList.remove("is-booting");
  root.classList.add("is-ready");
}

async function initAccount() {
  /* The home grid and saved list show skeletons until the first server answer arrives. */
  libraryLoading = true;
  if (typeof setHomeLoading === "function") setHomeLoading(true);
  /* Start the first-load requests together, so the page waits for one round trip instead of three. */
  const configPromise = apiFetch("config");
  const mePromise = apiFetch("me");
  const extensionsPromise = apiFetch("extensions");
  /* These may not be awaited on some paths. Keep unused failures quiet. */
  mePromise.catch(() => {});
  extensionsPromise.catch(() => {});
  try {
    const config = await configPromise;
    if (!config || config.auth !== true) {
      const noApi = new Error("No API");
      noApi.noApi = true;
      throw noApi;
    }
    backend.available = true;
    backend.mail = config.mail === true;
    backend.bot = normalizeBotUsername(config.telegram && config.telegram.bot) || "TeleForgeBot";
    backend.mode = config.telegram && config.telegram.mode === "miniapp" ? "miniapp" : "bot";
    backend.app = config.telegram && typeof config.telegram.app === "string" ? config.telegram.app : "";
    backend.botConfigured = Boolean(config.telegram && config.telegram.configured === true);
  } catch (error) {
    backend.available = false;
    backend.mail = false;
    libraryLoading = false;
    const noApi = error.noApi === true || error.status === 404 || error.status === 400;
    if (!noApi) {
      /* The server is expected here but did not answer. Say so and offer a retry. */
      publishedLoadFailed = true;
      if (typeof setHomeError === "function") {
        setHomeError("Could not reach the TeleForge server", "The store could not load its latest listings. Check your connection, then try again. The sample listings below still work.");
      }
    }
  }
  /* The status check can fail before this answer arrives. Render again so the
     status pill and the outage banner know whether a server is expected here. */
  if (typeof renderStatusUI === "function") renderStatusUI();

  if (backend.available) {
    const guestItems = readGuestFlag() ? guestItemsFromStorage() : [];
    try {
      applyMe(await mePromise);
    } catch (error) {
      if (error.status === 401) {
        /* The session ended. Keep the guest list and browser-saved submissions from this browser. */
        currentUser = null;
        submissions = loadSubmissions();
        applySaved(guestItems);
        if (!guestItems.length) clearGuestSaved();
      } else {
        backend.available = false;
        publishedLoadFailed = true;
        if (typeof setHomeError === "function") {
          setHomeError("Could not load your account", "The TeleForge server did not answer. Check your connection, then try again.");
        }
      }
    }
    /* The sign-in check is done. An account dialog that opened during it can show its real view now. */
    authChecked = true;
    refreshAccountDialogCheck();
    libraryLoading = false;
    if (backend.available && currentUser && guestItems.length) {
      try {
        applyMe(await apiFetch("me/saved/merge", { method: "POST", body: { items: guestItems } }));
      } catch (error) {
        /* The account list still loads even if the merge fails. */
      }
      clearGuestSaved();
    } else if (currentUser) {
      clearGuestSaved();
    }
    await refreshTelegramTicket(true);
    window.clearInterval(telegramTicketTimer);
    telegramTicketTimer = window.setInterval(() => {
      if (currentUser) refreshTelegramTicket();
    }, 5 * 60 * 1000);
    await loadPublished(extensionsPromise);
    if (typeof loadLiveFeed === "function") await loadLiveFeed();
  }

  authReady = true;
  authChecked = true;
  initialDataPending = false;
  libraryLoading = false;
  if (typeof setHomeLoading === "function") setHomeLoading(false);
  finishBoot();
  updateAccountUI();
  renderLibrary();
  refreshAccountDialogCheck();
  if (/^#\/extension\//.test(window.location.hash)) route();
  if (backend.available) {
    /* An email reset link opens the form for a new password. */
    let resetParam = "";
    try {
      resetParam = new URLSearchParams(window.location.search).get("reset") || "";
    } catch (error) {
      resetParam = "";
    }
    if (resetParam) openAccountDialog({ mode: "reset", token: resetParam });
    /* A verification link from the sign-up email signs the user in. */
    let verifyParam = "";
    try {
      verifyParam = new URLSearchParams(window.location.search).get("verify") || "";
    } catch (error) {
      verifyParam = "";
    }
    if (verifyParam) await handleVerifyLink(verifyParam);
    /* An invite link from a reviewer opens the form to join as a reviewer. */
    let inviteParam = "";
    try {
      inviteParam = new URLSearchParams(window.location.search).get("invite") || "";
    } catch (error) {
      inviteParam = "";
    }
    if (inviteParam) openAccountDialog({ mode: "invite", token: inviteParam });
    await handleTelegramStartParam();
  }
}

/* ---------- Event wiring ---------- */
/* ---------- Guided setup and pairing wizard ---------- */
function setupEl(selector) {
  return setupDialog ? setupDialog.querySelector(selector) : null;
}

function setupDateLabel(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" });
}

function setupTimeLabel(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" });
}

function setupDateTimeLabel(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return `${setupDateLabel(iso)}, ${setupTimeLabel(iso)}`;
}

function setupSetResult(el, state, text) {
  if (!el) return;
  el.hidden = !text;
  el.className = `setup-result${state ? ` setup-result--${state}` : ""}`;
  el.textContent = text || "";
}

function setupSetWebhookResult(state, title, rows) {
  const box = setupEl("[data-setup-webhook-result]");
  if (!box) return;
  box.hidden = false;
  box.className = `setup-result setup-result--${state}`;
  box.textContent = "";
  const head = document.createElement("strong");
  head.textContent = title;
  box.appendChild(head);
  if (Array.isArray(rows) && rows.length) {
    const list = document.createElement("dl");
    list.className = "setup-result-list";
    rows.forEach(([label, value]) => {
      const row = document.createElement("div");
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      dt.textContent = `${label}: `;
      dd.textContent = value;
      row.append(dt, dd);
      list.appendChild(row);
    });
    box.appendChild(list);
  }
}

function setupSetPill(name, state, text) {
  const pill = setupEl(`[data-setup-pill="${name}"]`);
  if (!pill) return;
  pill.textContent = text;
  pill.dataset.state = state;
}

function setupShowTrack(track) {
  if (!["web", "token", "webhook"].includes(track)) track = "web";
  setupTrack = track;
  if (!setupDialog) return;
  setupDialog.querySelectorAll("[data-setup-track]").forEach((tab) => {
    const active = tab.dataset.setupTrack === track;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-pressed", String(active));
  });
  setupDialog.querySelectorAll("[data-setup-panel]").forEach((panel) => {
    panel.hidden = panel.dataset.setupPanel !== track;
  });
  setupDialog.scrollTop = 0;
}

function openSetupDialog(track = setupTrack) {
  if (!setupDialog) return;
  closeMobileNav();
  const statusDialog = $("#statusDialog");
  if (statusDialog && statusDialog.open) statusDialog.close();
  const troubleshootDialog = $("#troubleshootDialog");
  if (troubleshootDialog && troubleshootDialog.open) troubleshootDialog.close();
  setupShowTrack(track);
  openDialog(setupDialog);
  loadSetupStatus();
  const active = setupDialog.querySelector(`[data-setup-track="${setupTrack}"]`);
  if (active) active.focus({ preventScroll: true });
}

async function loadSetupStatus({ quiet = false } = {}) {
  try {
    setupInfo = await apiFetch("setup/status");
  } catch (error) {
    if (!quiet) {
      setupSetPill("bot", "warn", "Bot: status unavailable");
      setupSetPill("pair", "warn", "Telegram account: status unavailable");
      ["[data-setup-web-state]", "[data-setup-token-state]", "[data-setup-webhook-state]"].forEach((selector) => {
        const box = setupEl(selector);
        if (box) {
          box.dataset.state = "warn";
          box.textContent = error.message || "Cannot reach the server. Try again.";
        }
      });
    }
    return null;
  }
  renderSetup();
  return setupInfo;
}

function renderSetup() {
  const info = setupInfo;
  if (!info || !setupDialog) return;
  const tg = info.telegram || {};
  const pairing = info.pairing || {};
  const bot = `@${tg.bot || backend.bot || "TeleForgeBot"}`;
  const handlerLabels = { off: "bot off", polling: "polling", webhook: "webhook", "no-url": "no webhook URL" };
  const handler = handlerLabels[tg.handler] || "unknown";
  setupSetPill("bot", tg.tokenSet ? (tg.handler === "webhook" || tg.handler === "polling" ? "ok" : "warn") : "off", tg.tokenSet ? `Bot token: set · ${handler}` : "Bot token: not set");
  if (!pairing.signedIn) setupSetPill("pair", "warn", "Telegram account: sign in to pair");
  else if (pairing.linked) setupSetPill("pair", "ok", `Telegram account: linked${pairing.username ? ` as @${pairing.username}` : ""}`);
  else setupSetPill("pair", "warn", "Telegram account: not linked yet");
  renderSetupWeb(tg, pairing, bot);
  renderSetupToken(tg, bot);
  renderSetupWebhook(tg, handler);
}

function renderSetupWeb(tg, pairing, bot) {
  const state = setupEl("[data-setup-web-state]");
  const button = setupEl("[data-setup-get-link]");
  const box = setupEl("[data-setup-pair-box]");
  const signInBox = setupEl("[data-setup-signin-box]");
  const canPair = Boolean(pairing.signedIn && tg.tokenSet && tg.handler !== "off");
  if (signInBox) signInBox.hidden = Boolean(pairing.signedIn);
  if (state) {
    let tone = "info";
    let text = "";
    if (!tg.tokenSet || tg.handler === "off") {
      tone = "warn";
      text = "This server has no bot token yet, so the bot cannot reply. Finish the Bot token path first, then come back here.";
    } else if (!pairing.signedIn) {
      tone = "warn";
      text = "Sign in to TeleForge first. The pairing link is tied to your account.";
    } else if (pairing.linked) {
      tone = "ok";
      const who = [pairing.name || "", pairing.username ? `@${pairing.username}` : ""].filter(Boolean).join(" ");
      const when = pairing.linkedAt ? ` since ${setupDateLabel(pairing.linkedAt)}` : "";
      text = `Linked to ${who || "your Telegram account"}${when}. You can make a new link to replace it.`;
    } else {
      text = `Signed in as ${currentUser ? currentUser.email : "your TeleForge account"}. Ready to make a pairing link for ${bot}.`;
    }
    state.dataset.state = tone;
    state.textContent = text;
  }
  if (button) {
    button.disabled = !canPair;
    button.setAttribute("aria-disabled", String(!canPair));
  }
  if (!canPair) {
    if (box) box.hidden = true;
    setupPairLink = "";
  }
}

function renderSetupToken(tg, bot) {
  const state = setupEl("[data-setup-token-state]");
  if (!state) return;
  let tone = "warn";
  let text = "";
  if (!tg.tokenSet) {
    text = `This server has no bot token yet. Bot username in links: ${bot} (or your TELEGRAM_BOT value).`;
  } else if (tg.handler === "webhook") {
    tone = "ok";
    text = `This server has a bot token and uses a webhook. Bot username in links: ${bot}.`;
  } else if (tg.handler === "polling") {
    tone = "ok";
    text = `This server has a bot token and uses long polling (good for local tests). Bot username in links: ${bot}.`;
  } else {
    text = `This server has a bot token but no webhook URL. Add PUBLIC_URL (https) or set TELEGRAM_POLLING=1, then restart. Bot username in links: ${bot}.`;
  }
  state.dataset.state = tone;
  state.textContent = text;
  const serverBtn = setupEl("[data-setup-check-server-token]");
  if (serverBtn) {
    serverBtn.disabled = !tg.tokenSet;
    serverBtn.setAttribute("aria-disabled", String(!tg.tokenSet));
  }
}

function renderSetupWebhook(tg, handler) {
  const state = setupEl("[data-setup-webhook-state]");
  if (!state) return;
  let tone = "warn";
  let text = "";
  if (!tg.tokenSet) {
    text = "This server has no bot token yet. Finish the Bot token path before you set up a webhook.";
  } else if (handler === "polling") {
    text = "This server uses long polling (TELEGRAM_POLLING=1). Turn polling off to use a webhook.";
  } else if (handler === "no-url") {
    text = "A token is set, but there is no webhook URL yet. Add PUBLIC_URL or TELEGRAM_WEBHOOK_URL, then restart the server.";
  } else if (handler === "webhook") {
    tone = "ok";
    text = `Webhook mode is on. The server registers ${tg.webhookUrl || "/api/telegram/webhook"} at startup.`;
  } else {
    text = "This server is not set up for Telegram yet.";
  }
  state.dataset.state = tone;
  state.textContent = text;
  const checkBtn = setupEl("[data-setup-check-webhook]");
  if (checkBtn) {
    checkBtn.disabled = !tg.tokenSet;
    checkBtn.setAttribute("aria-disabled", String(!tg.tokenSet));
  }
}

async function setupGetPairLink() {
  const button = setupEl("[data-setup-get-link]");
  const result = setupEl("[data-setup-web-result]");
  const info = setupInfo || await loadSetupStatus();
  if (!info) return;
  const tg = info.telegram || {};
  const pairing = info.pairing || {};
  if (!pairing.signedIn) {
    setupSetResult(result, "error", "Sign in to TeleForge first, then make the pairing link.");
    return;
  }
  if (!tg.tokenSet || tg.handler === "off") {
    setupSetResult(result, "error", "This server has no bot token yet. Finish the Bot token path first.");
    return;
  }
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
    button.setAttribute("aria-busy", "true");
    button.textContent = "Making link…";
  }
  try {
    const ticket = await apiFetch("me/telegram/ticket", { method: "POST" });
    const bot = String(tg.bot || backend.bot || "TeleForgeBot").replace(/^@/, "");
    setupPairLink = `https://t.me/${encodeURIComponent(bot)}?start=${encodeURIComponent(`pair_${ticket.ticket}`)}`;
    setupPairExpiresAt = ticket.expiresAt || "";
    const box = setupEl("[data-setup-pair-box]");
    const code = setupEl("[data-setup-pair-link]");
    const open = setupEl("[data-setup-pair-open]");
    const expiry = setupEl("[data-setup-pair-expiry]");
    const copy = setupEl('[data-copy-setup="pair"]');
    if (code) code.textContent = setupPairLink;
    if (open) {
      open.href = setupPairLink;
      open.hidden = false;
    }
    if (expiry) {
      const when = setupTimeLabel(setupPairExpiresAt);
      expiry.textContent = when ? `Works once. Expires at ${when}.` : "Works once and lasts 30 minutes.";
    }
    if (copy) {
      copy.textContent = "Copy";
      copy.classList.remove("is-copied");
    }
    if (box) box.hidden = false;
    setupSetResult(result, "info", "Pairing link ready. Open it in Telegram Web or the Telegram app, then press Start in the bot chat.");
  } catch (error) {
    setupSetResult(result, "error", error.message || "Could not make a pairing link. Try again.");
  } finally {
    if (button) {
      button.textContent = "Get pairing link";
      button.classList.remove("is-loading");
      button.removeAttribute("aria-busy");
      const latest = setupInfo && setupInfo.telegram ? setupInfo.telegram : tg;
      const latestPairing = setupInfo && setupInfo.pairing ? setupInfo.pairing : pairing;
      button.disabled = !(latestPairing.signedIn && latest.tokenSet && latest.handler !== "off");
    }
  }
}

async function setupCheckPair() {
  const button = setupEl("[data-setup-check-pair]");
  const result = setupEl("[data-setup-web-result]");
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
    button.setAttribute("aria-busy", "true");
  }
  try {
    const info = await loadSetupStatus({ quiet: true });
    if (!info) {
      setupSetResult(result, "error", "Cannot reach the server. Check your connection and try again.");
      return;
    }
    const pairing = info.pairing || {};
    if (!pairing.signedIn) {
      setupSetResult(result, "error", "Sign in to TeleForge to check your paired Telegram account.");
      return;
    }
    if (pairing.linked) {
      const who = [pairing.name || "", pairing.username ? `@${pairing.username}` : ""].filter(Boolean).join(" ");
      const when = pairing.linkedAt ? ` Linked ${setupDateLabel(pairing.linkedAt)}.` : "";
      setupSetResult(result, "ok", `Linked to ${who || "your Telegram account"}.${when} The bot will now connect extensions you add.`);
    } else {
      setupSetResult(result, "info", "Not linked yet. Open the pairing link, press Start in the bot chat, then press Check pairing status again. If the link is older than 30 minutes, make a new one.");
    }
  } catch (error) {
    setupSetResult(result, "error", error.message || "Could not check the pairing status. Try again.");
  } finally {
    if (button) {
      button.disabled = false;
      button.classList.remove("is-loading");
      button.removeAttribute("aria-busy");
    }
  }
}

async function setupCheckToken({ token = "", fromServer = false } = {}) {
  const form = setupEl("[data-setup-token-form]");
  const input = setupEl("#setupTokenInput");
  const submit = form ? form.querySelector('button[type="submit"]') : null;
  const pastedResult = setupEl("[data-setup-token-result]");
  const serverResult = setupEl("[data-setup-token-server-result]");
  const serverBtn = setupEl("[data-setup-check-server-token]");
  const resultEl = fromServer ? serverResult : pastedResult;
  if (!fromServer && submit) {
    submit.disabled = true;
    submit.classList.add("is-loading");
    submit.setAttribute("aria-busy", "true");
    submit.textContent = "Checking…";
  }
  if (fromServer && serverBtn) {
    serverBtn.disabled = true;
    serverBtn.classList.add("is-loading");
    serverBtn.setAttribute("aria-busy", "true");
    serverBtn.textContent = "Checking…";
  }
  try {
    const data = await apiFetch("setup/check-token", { method: "POST", body: token ? { token } : {} });
    if (!data.ok) {
      setupSetResult(resultEl, "error", data.error || "Telegram did not accept the token.");
      return data;
    }
    const botUser = data.bot || {};
    const handle = botUser.username ? `@${botUser.username}` : "your bot";
    const name = botUser.name ? ` (${botUser.name})` : "";
    if (fromServer) {
      setupSetResult(resultEl, "ok", `Token works. This server is linked to ${handle}${name}.`);
    } else if (data.matchesServerBot === false) {
      const current = setupInfo && setupInfo.telegram ? setupInfo.telegram.bot : "";
      setupSetResult(resultEl, "info", `Token works for ${handle}${name}. Set TELEGRAM_BOT=${botUser.username || "your_bot_username"} in your server settings${current ? ` (this server uses ${current} now)` : ""}, then restart.`);
    } else {
      setupSetResult(resultEl, "ok", `Token works for ${handle}${name}. Add it to your server settings with TELEGRAM_BOT=${botUser.username || "your_bot_username"}, then restart the server.`);
    }
    if (!fromServer && input) input.value = "";
    await loadSetupStatus({ quiet: true });
    return data;
  } catch (error) {
    setupSetResult(resultEl, "error", error.message || "Could not check the token. Try again.");
    return null;
  } finally {
    if (submit) {
      submit.textContent = "Check token";
      submit.disabled = false;
      submit.classList.remove("is-loading");
      submit.removeAttribute("aria-busy");
    }
    if (serverBtn) {
      serverBtn.textContent = "Check server token";
      serverBtn.classList.remove("is-loading");
      serverBtn.removeAttribute("aria-busy");
      const latest = setupInfo && setupInfo.telegram;
      serverBtn.disabled = Boolean(latest && !latest.tokenSet);
    }
  }
}

async function setupCheckWebhook() {
  const button = setupEl("[data-setup-check-webhook]");
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
    button.setAttribute("aria-busy", "true");
    button.textContent = "Checking…";
  }
  try {
    const data = await apiFetch("setup/webhook/check", { method: "POST", body: {} });
    if (!data.ok) {
      setupSetWebhookResult("error", "Webhook check failed", [["What to do", data.error || "Try again."]]);
      return;
    }
    const hook = data.webhook || {};
    const conf = data.configured || {};
    const rows = [];
    if (!hook.url) rows.push(["What to do", "Add PUBLIC_URL or TELEGRAM_WEBHOOK_URL, restart the server, and press Check webhook again."]);
    else if (conf.url && !conf.matches && !hook.lastErrorMessage) rows.push(["What to do", "Restart the server after changing the URL so it updates the webhook, or run the setWebhook command from step 3."]);
    rows.push(["Registered URL", hook.url || "No webhook is set for this bot."]);
    if (conf.url) rows.push(["Configured URL", conf.url]);
    rows.push(["Status", hook.lastErrorMessage ? `Last error: ${hook.lastErrorMessage}` : "No webhook errors reported."]);
    if (hook.lastErrorDate) rows.push(["Last error time", setupDateTimeLabel(hook.lastErrorDate)]);
    rows.push(["Pending updates", String(hook.pending || 0)]);
    if (hook.allowedUpdates && hook.allowedUpdates.length) rows.push(["Allowed updates", hook.allowedUpdates.join(", ")]);
    if (conf.polling) rows.push(["Polling", "On (TELEGRAM_POLLING=1). Turn it off to use a webhook."]);
    if (!conf.secretSet) rows.push(["Webhook secret", "Using the secret derived from the bot token. Set TELEGRAM_WEBHOOK_SECRET to pick your own."]);
    let state = "ok";
    let title = "Webhook is set.";
    if (!hook.url) {
      state = "warn";
      title = "No webhook is set for this bot.";
    } else if (hook.lastErrorMessage) {
      state = "error";
      title = "Telegram reports a webhook error.";
    } else if (conf.polling) {
      state = "warn";
      title = "A webhook is set while polling is on.";
    } else if (conf.url && !conf.matches) {
      state = "warn";
      title = "The registered URL does not match this server’s settings.";
    } else if (!conf.url) {
      state = "warn";
      title = "A webhook is set, but this server has no webhook URL in its settings.";
    } else if (hook.pending > 0) {
      state = "info";
      title = "Webhook is set. Some updates are waiting.";
    }
    setupSetWebhookResult(state, title, rows);
  } catch (error) {
    setupSetWebhookResult("error", "Webhook check failed", [["What to do", error.message || "Try again."]]);
  } finally {
    if (button) {
      button.textContent = "Check webhook";
      button.classList.remove("is-loading");
      button.removeAttribute("aria-busy");
      const latest = setupInfo && setupInfo.telegram;
      button.disabled = Boolean(latest && !latest.tokenSet);
    }
  }
}

async function setupCopy(button) {
  const key = button.dataset.copySetup || "";
  let text = "";
  if (key === "pair") text = setupPairLink;
  else {
    const code = setupEl(`[data-setup-code="${key}"]`);
    text = code ? code.textContent : "";
  }
  if (!text) return;
  const label = button.dataset.copyLabel || button.textContent;
  button.dataset.copyLabel = label;
  const copied = await copyText(text);
  const status = setupEl("[data-setup-copy-status]");
  if (status) status.textContent = copied ? "Copied to clipboard." : "Could not copy. Select the text and copy it.";
  if (!copied) {
    showToast("Could not copy. Select the text and copy it.");
    return;
  }
  button.textContent = "Copied";
  button.classList.remove("is-copied");
  void button.offsetWidth;
  button.classList.add("is-copied");
  window.clearTimeout(button._setupCopyTimer);
  button._setupCopyTimer = window.setTimeout(() => {
    button.textContent = label;
    button.classList.remove("is-copied");
  }, 1600);
}

/* ---------- Dialog motion ---------- */
/* Dialogs fade out for a moment before they close, in every browser. Close
   buttons, the backdrop, links, and Escape all call close(). If a dialog is
   shown again during the fade, it stays open. */
const DIALOG_CLOSE_MS = 170;

function dialogMotionOff() {
  return Boolean(typeof prefersReducedMotion !== "undefined" && prefersReducedMotion && prefersReducedMotion.matches);
}

function cancelDialogCloseMotion(dialog) {
  if (!dialog || !dialog._closeMotionTimer) return;
  window.clearTimeout(dialog._closeMotionTimer);
  dialog._closeMotionTimer = 0;
  dialog.classList.remove("is-closing");
}

function wireDialogMotion() {
  if (typeof HTMLDialogElement === "undefined" || HTMLDialogElement.prototype.close._telestoreMotion) return;
  const nativeClose = HTMLDialogElement.prototype.close;
  const nativeShowModal = HTMLDialogElement.prototype.showModal;
  const nativeShow = HTMLDialogElement.prototype.show;

  function closeWithMotion() {
    const dialog = this;
    if (!dialog.open) return;
    if (dialog._closeMotionTimer) {
      cancelDialogCloseMotion(dialog);
      return nativeClose.call(dialog);
    }
    if (dialogMotionOff()) return nativeClose.call(dialog);
    dialog.classList.add("is-closing");
    dialog._closeMotionTimer = window.setTimeout(() => {
      dialog._closeMotionTimer = 0;
      dialog.classList.remove("is-closing");
      if (dialog.open) nativeClose.call(dialog);
    }, DIALOG_CLOSE_MS);
  }
  closeWithMotion._telestoreMotion = true;

  function showWithMotion(native) {
    return function showDialog() {
      if (this._closeMotionTimer) {
        cancelDialogCloseMotion(this);
        if (this.open) return;
      }
      return native.apply(this, arguments);
    };
  }
  const showModalWithMotion = showWithMotion(nativeShowModal);
  const showWithMotionOpen = showWithMotion(nativeShow);
  showModalWithMotion._telestoreMotion = true;

  HTMLDialogElement.prototype.close = closeWithMotion;
  HTMLDialogElement.prototype.showModal = showModalWithMotion;
  HTMLDialogElement.prototype.show = showWithMotionOpen;

  /* Escape asks to cancel: stop the instant close and use the same fade. */
  document.addEventListener("cancel", (event) => {
    const dialog = event.target;
    if (!(dialog instanceof HTMLDialogElement) || !dialog.open) return;
    event.preventDefault();
    dialog.close();
  }, true);
}
wireDialogMotion();

/* Opens a dialog that may still be fading out: the fade is cancelled and the
   dialog stays up. */
function openDialog(dialog) {
  if (!dialog) return;
  if (dialog.open) {
    cancelDialogCloseMotion(dialog);
    return;
  }
  dialog.showModal();
}

function wireDialogs() {
  $("#dialogClose").addEventListener("click", () => formDialog.close());
  formDialog.addEventListener("click", (event) => {
    if (event.target === formDialog) formDialog.close();
  });
  formDialog.addEventListener("close", resetBuilderForm);

  $("#libraryClose").addEventListener("click", () => libraryDialog.close());
  libraryDialog.addEventListener("click", (event) => {
    if (event.target === libraryDialog) libraryDialog.close();
  });
  if (notificationsDialog) {
    $("#notificationsClose").addEventListener("click", () => notificationsDialog.close());
    notificationsDialog.addEventListener("click", (event) => {
      if (event.target === notificationsDialog) notificationsDialog.close();
    });
  }

  if (builderTestDialog) {
    builderTestDialog.addEventListener("click", (event) => {
      if (event.target === builderTestDialog) closeBuilderTestDialog();
    });
    builderTestDialog.addEventListener("input", (event) => {
      if (event.target !== builderTestLinkInput) return;
      builderTestLastLink = builderTestLinkInput.value.trim();
      renderBuilderTest();
    });
    builderTestDialog.addEventListener("change", (event) => {
      const check = event.target && event.target.closest ? event.target.closest("[data-builder-checklist-item]") : null;
      if (check) {
        const parsed = parseBuilderTestLink(builderTestLinkInput ? builderTestLinkInput.value : "");
        const key = builderTestKey(parsed);
        const ids = new Set(builderChecklistFor(parsed));
        if (check.checked) ids.add(check.dataset.builderChecklistItem);
        else ids.delete(check.dataset.builderChecklistItem);
        const list = BUILDER_CHECKLIST.map((item) => item.id).filter((id) => ids.has(id));
        if (list.length) builderChecklist[key] = list;
        else delete builderChecklist[key];
        saveBuilderChecklistStore();
        const row = check.closest(".testcheck-item");
        if (row) row.classList.toggle("is-done", check.checked);
        if (builderChecklistProgress) builderChecklistProgress.innerHTML = builderChecklistProgressHTML(parsed);
        persistBuilderChecklist(parsed, list);
        return;
      }
      const clientBox = event.target && event.target.closest ? event.target.closest("[data-builder-client-item]") : null;
      if (clientBox) {
        const parsed = parseBuilderTestLink(builderTestLinkInput ? builderTestLinkInput.value : "");
        const key = builderTestKey(parsed);
        const ids = new Set(builderClientsFor(parsed));
        if (clientBox.checked) ids.add(clientBox.dataset.builderClientItem);
        else ids.delete(clientBox.dataset.builderClientItem);
        const list = BUILDER_TEST_CLIENTS.map((item) => item.id).filter((id) => ids.has(id));
        if (list.length) builderClients[key] = list;
        else delete builderClients[key];
        saveBuilderClientsStore();
        const row = clientBox.closest(".testcheck-item");
        if (row) row.classList.toggle("is-done", clientBox.checked);
        if (builderClientsProgress) builderClientsProgress.innerHTML = builderClientsProgressHTML(parsed);
        persistBuilderClients(parsed, list);
        return;
      }
      const box = event.target && event.target.closest ? event.target.closest("[data-builder-test-mark]") : null;
      if (!box) return;
      const parsed = parseBuilderTestLink(builderTestLinkInput ? builderTestLinkInput.value : "");
      const marks = builderTestMarksFor(parsed);
      const ids = new Set(marks.list);
      if (box.checked) ids.add(box.dataset.builderTestMark);
      else ids.delete(box.dataset.builderTestMark);
      const list = BUILDER_TEST_METHODS.map((method) => method.id).filter((id) => ids.has(id));
      if (list.length) builderTestMarks[marks.key] = list;
      else delete builderTestMarks[marks.key];
      saveBuilderTestMarks();
      const item = box.closest(".testkit-item");
      if (item) item.classList.toggle("is-done", box.checked);
      if (builderTestProgress) builderTestProgress.innerHTML = builderTestProgressHTML(parsed);
      persistBuilderMethods(parsed, list);
    });
  }

  const safetyDialog = safetyDialogEl();
  if (safetyDialog) {
    safetyDialog.addEventListener("click", (event) => {
      if (event.target === safetyDialog) closeInstallSafety();
    });
    safetyDialog.addEventListener("close", () => {
      pendingInstall = null;
    });
  }
  const footprintDialog = footprintEl();
  if (footprintDialog) {
    const fpClose = $("#footprintClose");
    if (fpClose) fpClose.addEventListener("click", () => footprintDialog.close());
    footprintDialog.addEventListener("click", (event) => {
      if (event.target === footprintDialog) footprintDialog.close();
    });
  }

  themeToggle.addEventListener("click", () => {
    closeMobileNav();
    toggleTheme();
  });
}

function wireForm() {
  submitForm.addEventListener("submit", handleSubmit);
  pitchInput.addEventListener("input", updatePitchCount);
  if (mediaInput) mediaInput.addEventListener("change", handleMediaPick);
  Object.keys(fieldConfig).forEach((key) => {
    const field = fieldConfig[key];
    const eventName = field.input.tagName === "SELECT" || field.input.type === "checkbox" ? "change" : "input";
    field.input.addEventListener(eventName, () => {
      if (field.input.getAttribute("aria-invalid") === "true") validateField(key);
    });
  });
  updatePitchCount();
}

/* =========================================================
   Telegram compatibility watch, install safety, and footprint monitor
   ========================================================= */

/* ---------- Telegram compatibility watch ---------- */
const COMPAT_STATE_META = {
  ok: { short: "Compatible", label: "Compatible", tone: "ok", icon: "check" },
  limited: { short: "With limits", label: "Works with limits", tone: "warn", icon: "bolt" },
  outdated: { short: "Needs re-check", label: "Needs re-check", tone: "warn", icon: "clock" },
  broken: { short: "Not compatible", label: "Not compatible", tone: "bad", icon: "bell" },
  unchecked: { short: "Not checked", label: "Not checked yet", tone: "muted", icon: "clock" }
};
const COMPAT_CLIENT_NAMES = ["Telegram Web A", "Telegram Web K", "Telegram Desktop"];
const COMPAT_CLIENT_STATUS = { works: "Works", limited: "Works with limits", broken: "Not compatible", unknown: "Not checked" };
let compatData = null;
let compatLoading = false;
let compatError = "";
let adminCompatData = null;
let adminCompatOpen = false;

function compatMeta(state) {
  return COMPAT_STATE_META[state] || COMPAT_STATE_META.unchecked;
}

function compatChipHTML(compat) {
  if (!compat) return "";
  const meta = compatMeta(compat.state);
  const full = compat.label || meta.label;
  return `<span class="compat-chip compat-chip--${meta.tone}" title="${escapeHTML(full)}">${icon(meta.icon)}<span>${escapeHTML(meta.short)}</span></span>`;
}

async function loadCompat({ quiet = false } = {}) {
  if (!backend.available || compatLoading) return;
  compatLoading = true;
  if (!quiet) compatError = "";
  try {
    compatData = await apiFetch("compat");
    compatError = "";
  } catch (error) {
    compatError = (error && error.message) || "Could not load compatibility checks.";
  } finally {
    compatLoading = false;
    const statusDialog = document.getElementById("statusDialog");
    if (statusDialog && statusDialog.open) renderStatusDialog();
  }
}

/* Used in the Compatibility & status dialog. */
function compatWatchHTML() {
  if (!backend.available) return `<p class="compat-note">Compatibility checks for community listings need the TeleForge server.</p>`;
  if (compatError && !compatData) return `<p class="compat-note">Could not load compatibility checks. ${escapeHTML(compatError)}</p>`;
  if (!compatData) return `<p class="compat-note">Loading compatibility checks…</p>`;
  const summary = compatData.summary || {};
  const listings = Array.isArray(compatData.listings) ? compatData.listings : [];
  const flagged = listings.filter((item) => item.state === "outdated" || item.state === "broken");
  const chips = [
    `<span class="compat-stat compat-stat--ok"><strong>${Number(summary.ok) || 0}</strong> compatible</span>`,
    `<span class="compat-stat compat-stat--warn"><strong>${Number(summary.limited) || 0}</strong> with limits</span>`,
    `<span class="compat-stat compat-stat--warn"><strong>${Number(summary.outdated) || 0}</strong> need re-check</span>`,
    `<span class="compat-stat compat-stat--bad"><strong>${Number(summary.broken) || 0}</strong> not compatible</span>`,
    `<span class="compat-stat compat-stat--muted"><strong>${Number(summary.unchecked) || 0}</strong> not checked</span>`
  ].join("");
  const clientRows = (compatData.clients || []).map((client) => `<li><strong>${escapeHTML(client.name)}</strong> <span>${client.changedAt ? `changed ${escapeHTML(publishedDateLabel(client.changedAt))}${client.note ? ` — ${escapeHTML(client.note)}` : ""}` : "no Telegram change recorded"}</span></li>`).join("");
  const flaggedHTML = flagged.length
    ? `<ul class="compat-flag-list">${flagged.map((item) => {
      const meta = compatMeta(item.state);
      return `<li><span class="compat-chip compat-chip--${meta.tone}">${icon(meta.icon)}<span>${escapeHTML(meta.short)}</span></span><a class="text-link" href="#/extension/${escapeHTML(item.id)}" data-close-status>${escapeHTML(item.name)}</a></li>`;
    }).join("")}</ul>`
    : `<p class="compat-note">${listings.length ? "No checked community listing is flagged right now." : "No live community listings are in the store yet."}</p>`;
  return `
    <div class="compat-summary">${chips}</div>
    <div class="compat-clients"><h4>Recorded Telegram changes</h4><ul>${clientRows}</ul><p class="compat-note">A reviewer records a change when a Telegram client updates. Listings checked before that date show “Needs re-check”. A check older than ${Number(compatData.staleDays) || 120} days also goes out of date.</p></div>
    ${flagged.length ? `<div class="compat-flagged"><h4>Listings that need attention</h4>${flaggedHTML}</div>` : flaggedHTML}
    <p class="compat-note">Community listings only. Built-in listings use the sample release notes above.</p>`;
}

function ownsListing(extId) {
  return Boolean(currentUser && Array.isArray(submissions) && submissions.some((sub) => sub.publishedId === extId));
}

/* Compatibility box on a community listing page. */
function communityCompatHTML(ext) {
  const compat = ext.compat || { state: "unchecked", clients: [], label: "Not checked yet", checkedAt: null, note: "" };
  const meta = compatMeta(compat.state);
  const clients = Array.isArray(compat.clients) ? compat.clients : [];
  const rows = clients.map((client) => {
    const status = client.status || "unknown";
    const tone = status === "works" ? "ok" : status === "limited" ? "warn" : status === "broken" ? "bad" : "muted";
    return `<li class="compat-row" data-compat-client="${escapeHTML(client.name)}" data-compat-status="${escapeHTML(status)}">
      <span class="compat-row-name">${escapeHTML(client.name)}</span>
      <span class="compat-chip compat-chip--${tone}">${escapeHTML(COMPAT_CLIENT_STATUS[status] || "Not checked")}</span>
      ${client.changedAfterCheck ? `<small>${icon("clock")}Telegram changed after this check</small>` : ""}
    </li>`;
  }).join("");
  const changedAfter = clients.filter((client) => client.changedAfterCheck).map((client) => client.name);
  const broken = clients.filter((client) => client.status === "broken").map((client) => client.name);
  let text = "";
  if (!compat.checkedAt) text = "A TeleForge reviewer has not checked this listing in Telegram clients yet. Ask for a re-check before you install it if it looks old.";
  else if (compat.state === "broken") text = `A reviewer found that this listing no longer works in ${broken.join(", ")}.`;
  else if (compat.state === "outdated") text = changedAfter.length ? `A Telegram client changed after the last check (${changedAfter.join(", ")}). This listing may be out of date.` : `The last check is ${Number(compat.ageDays) || 0} days old. Checks expire after ${Number(compat.staleDays) || 120} days.`;
  else if (compat.state === "limited") text = "The listing works, with small limits in the clients marked below.";
  else text = "A reviewer checked this listing and it works in the clients below.";
  const owner = ownsListing(ext.id);
  return `
    <section class="detail-block compat-box" id="compat" aria-labelledby="compatTitle" data-compat-state="${escapeHTML(compat.state || "unchecked")}">
      <div class="compat-box-head">
        <h2 id="compatTitle">Telegram compatibility</h2>
        <span class="compat-chip compat-chip--${meta.tone}" data-compat-label>${icon(meta.icon)}<span>${escapeHTML(meta.short)}</span></span>
      </div>
      <p class="compat-box-lead">${escapeHTML(text)}</p>
      ${rows ? `<ul class="compat-rows">${rows}</ul>` : ""}
      ${compat.note ? `<p class="compat-note">Reviewer note: ${escapeHTML(compat.note)}</p>` : ""}
      <div class="compat-box-foot">
        <small>${compat.checkedAt ? `Checked ${escapeHTML(publishedDateLabel(compat.checkedAt))}${compat.checkedBy ? ` · ${escapeHTML(compat.checkedBy)}` : ""}` : "No reviewer check recorded yet"}</small>
        ${owner && ext.ref ? `<button class="mini-link" type="button" data-compat-request="${escapeHTML(ext.id)}" data-compat-ref="${escapeHTML(ext.ref)}"${compat.recheckRequestedAt ? " disabled" : ""}>${icon("loop")}<span>${compat.recheckRequestedAt ? "Re-check requested" : "Request a re-check"}</span></button>` : ""}
      </div>
      ${compat.recheckRequestedAt ? `<p class="compat-note">Re-check requested ${escapeHTML(formatRelative(compat.recheckRequestedAt))}. A reviewer will check this listing again.</p>` : ""}
    </section>`;
}

async function requestCompatRecheck(button) {
  const ref = button.dataset.compatRef || "";
  if (!ref || button.disabled) return;
  button.disabled = true;
  button.classList.add("is-loading");
  try {
    await apiFetch(`me/submissions/${encodeURIComponent(ref)}/compat-request`, { method: "POST" });
    showToast("Re-check requested. A reviewer will look at it.");
    await loadPublished();
    if (/^#\/extension\//.test(window.location.hash)) route();
  } catch (error) {
    button.disabled = false;
    button.classList.remove("is-loading");
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not send the request. Try again.");
  }
}

/* Reviewer panel inside the review queue. */
function adminCompatHTML(compat) {
  const listings = Array.isArray(compat.listings) ? compat.listings : [];
  const clients = Array.isArray(compat.clients) ? compat.clients : [];
  const clientHTML = clients.map((client) => {
    const slug = client.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    return `<div class="admin-compat-client" data-compat-client-row="${escapeHTML(client.name)}">
      <div class="admin-compat-client-copy">
        <strong>${escapeHTML(client.name)}</strong>
        <small>${client.changedAt ? `Telegram changed ${escapeHTML(publishedDateLabel(client.changedAt))}${client.note ? ` — ${escapeHTML(client.note)}` : ""}` : "No Telegram change recorded"}</small>
      </div>
      <label class="sr-only" for="compatChangeNote-${slug}">What changed in ${escapeHTML(client.name)}</label>
      <input class="admin-note admin-compat-input" id="compatChangeNote-${slug}" type="text" maxlength="200" autocomplete="off" placeholder="What changed (optional)">
      <button class="sub-btn" type="button" data-compat-client-change="${escapeHTML(client.name)}">${icon("bolt")}<span>Record Telegram change</span></button>
    </div>`;
  }).join("");
  const listingHTML = listings.map((item) => {
    const meta = compatMeta(item.state);
    const selects = COMPAT_CLIENT_NAMES.map((name) => {
      const row = (item.clients || []).find((client) => client.name === name) || { status: "unknown" };
      const known = ["works", "limited", "broken"].includes(row.status);
      return `<label class="admin-compat-field"><span>${escapeHTML(name.replace("Telegram ", ""))}</span><select data-compat-select="${escapeHTML(item.id)}" data-compat-for="${escapeHTML(name)}" aria-label="${escapeHTML(name)} status for ${escapeHTML(item.name)}">
        ${["works", "limited", "broken"].map((value) => `<option value="${value}"${row.status === value ? " selected" : ""}>${COMPAT_CLIENT_STATUS[value]}</option>`).join("")}
        <option value=""${known ? "" : " selected"}>Not checked</option>
      </select></label>`;
    }).join("");
    return `<article class="admin-compat-item" data-compat-item="${escapeHTML(item.id)}" data-compat-state="${escapeHTML(item.state)}">
      <div class="admin-compat-item-head">
        <strong>${escapeHTML(item.name)}</strong>
        <span class="compat-chip compat-chip--${meta.tone}">${icon(meta.icon)}<span>${escapeHTML(meta.short)}</span></span>
      </div>
      <p class="admin-compat-meta">${item.checkedAt ? `Last check: ${escapeHTML(publishedDateLabel(item.checkedAt))}${item.checkedBy ? ` by ${escapeHTML(item.checkedBy)}` : ""}` : "No reviewer check recorded yet"}${item.recheckRequestedAt ? ` · <strong>Re-check requested ${escapeHTML(formatRelative(item.recheckRequestedAt))}</strong>` : ""}</p>
      ${item.note ? `<p class="admin-compat-note">Last note: ${escapeHTML(item.note)}</p>` : ""}
      <div class="admin-compat-fields">${selects}</div>
      <div class="admin-compat-actions">
        <label class="sr-only" for="compatNote-${escapeHTML(item.id)}">Reviewer note for ${escapeHTML(item.name)}</label>
        <input class="admin-note admin-compat-input" id="compatNote-${escapeHTML(item.id)}" type="text" maxlength="200" autocomplete="off" placeholder="Reviewer note (optional)">
        <button class="sub-btn sub-btn--approve" type="button" data-compat-save="${escapeHTML(item.id)}">${icon("check")}<span>Save check</span></button>
      </div>
      <a class="mini-link" href="#/extension/${escapeHTML(item.id)}" data-close-admin>View live listing ${icon("arrow-right")}</a>
    </article>`;
  }).join("");
  return `<details class="admin-compat-box" id="adminCompatBox"${adminCompatOpen ? " open" : ""}>
    <summary><span>Telegram compatibility watch</span><span class="count-pill">${listings.length} live</span></summary>
    <p class="admin-compat-lead">Mark how each live community listing works in Telegram clients today. A saved check counts from today. When Telegram changes, record it here: listings checked before the change then show “Needs re-check” in the store.</p>
    <div class="admin-compat-clients">${clientHTML}</div>
    <div class="admin-compat-list">${listings.length ? listingHTML : `<p class="admin-compat-empty">No live community listings yet. Approve a submission first.</p>`}</div>
  </details>`;
}

function renderAdminCompat() {
  const box = document.getElementById("adminCompat");
  if (!box) return;
  if (!adminCompatData) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  box.hidden = false;
  box.innerHTML = adminCompatHTML(adminCompatData);
  const details = box.querySelector("details");
  if (details) details.addEventListener("toggle", () => { adminCompatOpen = details.open; });
}

function adminCompatSetBusy(busy) {
  const box = document.getElementById("adminCompat");
  if (!box) return;
  box.querySelectorAll("button, input, select").forEach((el) => { el.disabled = busy; });
}

async function saveAdminCompatCheck(id, button) {
  if (!id || adminBusy) return;
  const box = document.getElementById("adminCompat");
  if (!box) return;
  const clients = {};
  box.querySelectorAll(`[data-compat-select="${id}"]`).forEach((select) => {
    if (["works", "limited", "broken"].includes(select.value)) clients[select.dataset.compatFor] = select.value;
  });
  if (!Object.keys(clients).length) {
    showToast("Choose a status for at least one Telegram client.");
    return;
  }
  const noteInput = document.getElementById(`compatNote-${id}`);
  const note = noteInput ? noteInput.value.trim() : "";
  adminBusy = true;
  adminCompatSetBusy(true);
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
    button.setAttribute("aria-busy", "true");
  }
  try {
    const data = await apiFetch("admin/compat/check", { method: "POST", body: { id, clients, note } });
    adminBusy = false;
    applyAdminView(data);
    showToast("Compatibility check saved.");
  } catch (error) {
    adminBusy = false;
    adminCompatSetBusy(false);
    if (button) {
      button.classList.remove("is-loading");
      button.removeAttribute("aria-busy");
    }
    if (error.status === 401 || error.status === 403) {
      adminDialog.close();
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not save the check. Try again.");
  }
}

async function recordTelegramChange(client, button) {
  if (!client || adminBusy) return;
  const slug = client.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const noteInput = document.getElementById(`compatChangeNote-${slug}`);
  const note = noteInput ? noteInput.value.trim() : "";
  adminBusy = true;
  adminCompatSetBusy(true);
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
    button.setAttribute("aria-busy", "true");
  }
  try {
    const data = await apiFetch("admin/compat/clients", { method: "POST", body: { client, note } });
    adminBusy = false;
    applyAdminView(data);
    const changed = data.compatChange || {};
    const count = Number(changed.affected) || 0;
    showToast(`Recorded a ${client} change. ${count} listing${count === 1 ? "" : "s"} flagged for review.`);
  } catch (error) {
    adminBusy = false;
    adminCompatSetBusy(false);
    if (button) {
      button.classList.remove("is-loading");
      button.removeAttribute("aria-busy");
    }
    if (error.status === 401 || error.status === 403) {
      adminDialog.close();
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not record the change. Try again.");
  }
}

/* ---------- Install safety check ---------- */
const SAFETY_STORE_HOSTS = {
  /* New store links use /detail/ and the older chrome.google.com links use /webstore/detail/. */
  chrome: { hosts: ["chromewebstore.google.com", "chrome.google.com"], path: /^\/(?:webstore\/detail|detail)\/(?:[^/]+\/)?[a-p]{32}\/?$/, label: "Chrome Web Store" },
  edge: { hosts: ["microsoftedge.microsoft.com"], path: /^\/addons/, label: "Edge Add-ons" },
  firefox: { hosts: ["addons.mozilla.org"], path: /\/firefox\//, label: "Firefox Add-ons" },
  safari: { hosts: ["apps.apple.com"], path: /^\//, label: "Safari extensions" }
};
const SAFETY_TOOL_HOSTS = ["telegram.org", "play.google.com", "apps.apple.com"];
let pendingInstall = null;

function safetyDialogEl() {
  return document.getElementById("installSafetyDialog");
}

/* Every Telegram link is checked before it can open. Store bot links need an ext_ start code. */
function verifyTelegramURL(value) {
  if (typeof value !== "string" || !value.trim()) return { ok: false, reason: "This listing has no Telegram link." };
  let url;
  try {
    url = new URL(value.trim());
  } catch (error) {
    return { ok: false, reason: "Blocked: the link is not a valid web address." };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "Blocked: the link does not use HTTPS." };
  if (url.username || url.password) return { ok: false, reason: "Blocked: the link carries a user name or password." };
  const host = url.hostname.toLowerCase();
  if (!/^(t\.me|telegram\.me|telegram\.dog)$/.test(host)) return { ok: false, reason: `Blocked: the link points to ${host}, not to official Telegram.` };
  const bot = url.pathname.split("/").filter(Boolean)[0] || "";
  if (!/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(bot)) return { ok: false, reason: "Blocked: the link does not name a Telegram bot." };
  const storeBot = normalizeBotUsername(backend.bot) || "TeleForgeBot";
  const isStoreBot = bot.toLowerCase() === storeBot.toLowerCase();
  const start = url.searchParams.get("startapp") || url.searchParams.get("start") || "";
  if (isStoreBot) {
    if (!/^ext_[a-z0-9][a-z0-9-]{0,39}(?:_[A-Za-z0-9]{12})?$/.test(start)) return { ok: false, reason: "Blocked: the start code for this listing is missing or has an unexpected form." };
  } else if (start && !/^[A-Za-z0-9_-]{1,64}$/.test(start)) {
    return { ok: false, reason: "Blocked: the start code in this bot link has an unexpected form." };
  }
  return { ok: true, url: url.href, host, bot, isStoreBot, storeBot, start };
}

/* tg:// deep links are allowed only when they name the same bot and start code as the checked https link. */
function verifyTelegramDeepLink(value) {
  let url;
  try {
    url = new URL(String(value || ""));
  } catch (error) {
    return { ok: false, reason: "Blocked: the Telegram app link is not valid." };
  }
  if (url.protocol !== "tg:" || url.hostname !== "resolve") return { ok: false, reason: "Blocked: the Telegram app link has an unexpected form." };
  const bot = url.searchParams.get("domain") || "";
  const start = url.searchParams.get("startapp") || url.searchParams.get("start") || "";
  if (!/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(bot)) return { ok: false, reason: "Blocked: the Telegram app link does not name a bot." };
  return { ok: true, bot, start };
}

function verifyStoreURL(value, storeId) {
  const spec = SAFETY_STORE_HOSTS[storeId];
  if (!spec) return { ok: false, reason: "Blocked: this install option is not a known add-on store." };
  let url;
  try {
    url = new URL(String(value || ""));
  } catch (error) {
    return { ok: false, reason: "Blocked: the store link is not a valid web address." };
  }
  if (url.protocol !== "https:" || url.username || url.password) return { ok: false, reason: "Blocked: the store link is not a secure HTTPS link." };
  const host = url.hostname.toLowerCase();
  if (!spec.hosts.includes(host) || !spec.path.test(url.pathname)) return { ok: false, reason: `Blocked: the link does not point to the official ${spec.label}.` };
  return { ok: true, url: url.href, host, label: spec.label };
}

function verifyToolURL(value) {
  let url;
  try {
    url = new URL(String(value || ""));
  } catch (error) {
    return { ok: false, reason: "Blocked: the download link is not valid." };
  }
  if (url.protocol !== "https:" || url.username || url.password) return { ok: false, reason: "Blocked: the download link is not secure." };
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (!SAFETY_TOOL_HOSTS.includes(host)) return { ok: false, reason: `Blocked: the download link points to ${host}, not an official Telegram download page.` };
  return { ok: true, url: url.href, host };
}

function safetyRow(tone, label, detail) {
  const iconName = tone === "ok" ? "check" : tone === "warn" ? "bolt" : tone === "bad" ? "close" : "shield";
  return `<li class="safety-row safety-row--${tone}"><span class="safety-row-icon" aria-hidden="true">${icon(iconName)}</span><div><strong>${escapeHTML(label)}</strong><p>${detail}</p></div></li>`;
}

function installSafetyHTML(ext, kind, checkUrl) {
  const rows = [];
  let lead = "";
  let confirmLabel = "Open Telegram";
  if (kind === "store") {
    const check = verifyStoreURL(pendingInstall ? pendingInstall.url : checkUrl, pendingInstall ? pendingInstall.storeId : "");
    lead = "This opens the official add-on store in a new tab. TeleForge does not get access to your browser.";
    rows.push(safetyRow(check.ok ? "ok" : "bad", check.ok ? `Official store: ${check.label}` : "Store link blocked", check.ok ? `This link goes to <strong>${escapeHTML(check.host)}</strong>. Check the add-on name and developer on the store page before you install.` : escapeHTML(check.reason)));
    rows.push(safetyRow("info", "What TeleForge does", "The store opens in a new tab. The add-on asks for its own permissions inside the store window. Read them there before you press Add to browser."));
    confirmLabel = "Open the store";
  } else if (kind === "tool") {
    const check = verifyToolURL(checkUrl);
    lead = "This opens an official Telegram download page in a new tab.";
    rows.push(safetyRow(check.ok ? "ok" : "bad", check.ok ? "Official Telegram page" : "Download link blocked", check.ok ? `This link goes to <strong>${escapeHTML(check.host)}</strong>.` : escapeHTML(check.reason)));
    confirmLabel = "Open the download page";
  } else {
    const check = verifyTelegramURL(checkUrl);
    lead = "Add stays on TeleForge until you press the button below. Nothing opens in Telegram until you confirm.";
    if (check.ok) {
      const target = new URL(check.url);
      const shown = `https://${target.host}${target.pathname}`.replace(/\/+$/, "");
      const miniApp = check.isStoreBot && backend.mode === "miniapp";
      rows.push(safetyRow("ok", "Secure Telegram link", `This opens <strong>${escapeHTML(shown)}</strong> in Telegram. The link uses HTTPS and the official t.me domain.`));
      if (check.isStoreBot && !backend.botConfigured) {
        rows.push(safetyRow("warn", `Default bot name (@${escapeHTML(check.bot)})`, backend.available
          ? `This server has no Telegram bot token yet, so <strong>@${escapeHTML(check.bot)}</strong> cannot answer for TeleForge. The button still opens Telegram. The handoff works after the store owner sets <strong>TELEGRAM_BOT_TOKEN</strong> and <strong>TELEGRAM_BOT</strong>.`
          : `This is the static copy with no TeleForge server, so the link uses the default bot name <strong>@${escapeHTML(check.bot)}</strong>. It is a placeholder until the store owner connects a real bot.`));
      } else {
        rows.push(check.isStoreBot
          ? safetyRow("ok", miniApp ? `TeleForge Mini App (@${escapeHTML(check.bot)})` : `TeleForge store bot (@${escapeHTML(check.bot)})`, miniApp
            ? `The link opens the store's Mini App inside Telegram. The start code <strong>${escapeHTML(check.start)}</strong> tells it which listing to connect.`
            : `The link opens the store's own bot. The start code <strong>${escapeHTML(check.start)}</strong> tells it which listing to connect.`)
          : safetyRow("warn", `Builder's bot (@${escapeHTML(check.bot)})`, `This is <strong>not</strong> the TeleForge bot (@${escapeHTML(check.storeBot)}). A TeleForge reviewer checked this listing, but the builder runs this bot. Check the bot name in Telegram before you press Start.`));
      }
      rows.push(check.start
        ? safetyRow("ok", "Start code checked", `Start code <strong>${escapeHTML(check.start)}</strong> has the expected form.`)
        : safetyRow("info", "No start code", "Telegram opens the bot chat directly and the bot asks you to press Start. Check the bot name before you press Start."));
    } else {
      rows.push(safetyRow("bad", "Telegram link blocked", escapeHTML(check.reason)));
    }
    if (ext.community) {
      const scan = ext.scan;
      if (!scan) {
        rows.push(safetyRow("warn", "Security scan", "No scan result is stored for this listing. A reviewer checked it by hand before publishing."));
      } else if (scan.status === "passed") {
        rows.push(safetyRow("ok", "Security scan passed", `No malware signals were found when the listing was scanned. Risk score ${Number(scan.riskScore) || 0} of 100. Reviewer checks stay manual; they do not prove an extension is safe.`));
      } else if (scan.status === "warning") {
        rows.push(safetyRow("warn", "Security scan found warnings", `The scan found ${Number(scan.findings) || 0} item${Number(scan.findings) === 1 ? "" : "s"} for a reviewer to check (risk score ${Number(scan.riskScore) || 0} of 100). A reviewer still approved the listing.`));
      } else {
        rows.push(safetyRow("bad", "Security scan problem", "The scan flagged this listing. Do not continue unless a reviewer told you it is safe."));
      }
      let builderHost = "";
      try {
        builderHost = new URL(ext.link).hostname.replace(/^www\./, "");
      } catch (error) {
        builderHost = "";
      }
      rows.push(safetyRow("info", "Builder's own link is not opened by Add", builderHost ? `The builder listed <strong>${escapeHTML(builderHost)}</strong>. Add opens only the Telegram link above. Open the builder's link by hand only if you trust it.` : "The builder did not list a working link. Add opens only the Telegram link above."));
      rows.push(safetyRow("info", "Permissions", "The builder did not declare permissions. The bot can ask for what it needs inside the chat. Read what it asks for before you share anything."));
    } else {
      const detail = typeof DETAILS !== "undefined" ? DETAILS[ext.id] : null;
      const perms = detail && Array.isArray(detail.permissions) ? detail.permissions : [];
      rows.push(safetyRow("info", "Declared permissions", perms.length ? `This listing declares: ${perms.map((perm) => `<strong>${escapeHTML(perm.label)}</strong> (${escapeHTML(String(perm.risk || "low"))})`).join(", ")}. The Telegram bot still asks for what it needs in the chat.` : "No permission list is declared for this sample listing."));
      rows.push(safetyRow("info", "Built-in sample listing", "This is sample content in the TeleForge demo. Its demo runs on this page; the link opens the store bot."));
    }
  }
  rows.push(safetyRow("info", "Never share your Telegram login code", "Telegram never asks for your login code or two-step password in a bot chat. TeleForge never asks for them either. If a bot asks, stop and close it."));
  return { lead, rows: rows.join(""), confirmLabel };
}

function openInstallSafety(ext, kind, url) {
  const dialog = safetyDialogEl();
  if (!ext || !dialog) return;
  const safeKind = kind === "store" || kind === "tool" || kind === "app" ? kind : "web";
  const checkUrl = safeKind === "app" ? telegramHandoffURL(ext) : String(url || "");
  pendingInstall = { extId: ext.id, kind: safeKind, url: String(url || ""), checkUrl, storeId: "" };
  const paint = () => {
    const view = installSafetyHTML(ext, safeKind, checkUrl);
    const leadEl = document.getElementById("safetyLead");
    const bodyEl = document.getElementById("safetyBody");
    const confirmBtn = document.getElementById("safetyConfirm");
    if (leadEl) leadEl.textContent = view.lead;
    if (bodyEl) bodyEl.innerHTML = `<ul class="safety-rows">${view.rows}</ul>`;
    if (confirmBtn) confirmBtn.innerHTML = `${icon("shield")}<span>${escapeHTML(view.confirmLabel)}</span>`;
  };
  const view = installSafetyHTML(ext, safeKind, checkUrl);
  const titleEl = document.getElementById("safetyTitle");
  const leadEl = document.getElementById("safetyLead");
  const bodyEl = document.getElementById("safetyBody");
  const errorEl = document.getElementById("safetyError");
  const confirmBtn = document.getElementById("safetyConfirm");
  if (titleEl) {
    const action = safeKind === "store" ? "the store" : safeKind === "tool" ? "the download page" : "Telegram";
    titleEl.innerHTML = `Before you open <em>${action}</em> for ${escapeHTML(ext.name)}.`;
  }
  if (leadEl) leadEl.textContent = view.lead;
  if (bodyEl) bodyEl.innerHTML = `<ul class="safety-rows">${view.rows}</ul>`;
  if (errorEl) {
    errorEl.hidden = true;
    errorEl.textContent = "";
  }
  if (confirmBtn) confirmBtn.innerHTML = `${icon("shield")}<span>${escapeHTML(view.confirmLabel)}</span>`;
  closeMobileNav();
  [libraryDialog, accountDialog, formDialog, adminDialog, aiReviewsDialog, setupDialog, notificationsDialog, $("#backupDialog"), $("#troubleshootDialog"), $("#footprintDialog"), $("#statusDialog"), adminPanelDialog].forEach((item) => {
    if (item && item.open) item.close();
  });
  openDialog(dialog);
  dialog.scrollTop = 0;
  if (confirmBtn) confirmBtn.focus({ preventScroll: true });
  if (!ext.community && typeof DETAILS === "undefined") {
    loadDataScript("detail").then(() => {
      if (dialog.open && pendingInstall && pendingInstall.extId === ext.id) paint();
    }).catch(() => {});
  }
}

function closeInstallSafety() {
  pendingInstall = null;
  const dialog = safetyDialogEl();
  if (dialog && dialog.open) dialog.close();
}

/* Check the target again at the moment of the click. A changed or bad link never opens. */
function confirmPendingInstall() {
  if (!pendingInstall) return;
  const errorEl = document.getElementById("safetyError");
  const dialog = safetyDialogEl();
  const fail = (reason) => {
    if (errorEl) {
      errorEl.textContent = reason || "Blocked: the link did not pass the safety check.";
      errorEl.hidden = false;
    }
  };
  const ext = EXTENSIONS.find((item) => item.id === pendingInstall.extId);
  if (!ext) {
    fail("Blocked: this listing is no longer in the store.");
    return;
  }
  const { kind, url, checkUrl } = pendingInstall;
  if (kind === "store") {
    const check = verifyStoreURL(url, pendingInstall.storeId);
    if (!check.ok) {
      fail(check.reason);
      return;
    }
    window.open(check.url, "_blank", "noopener");
    setAdded(ext.id, true, { silent: true });
    showToast(`Opening ${check.label} to install ${ext.name}…`);
  } else if (kind === "tool") {
    const check = verifyToolURL(checkUrl);
    if (!check.ok) {
      fail(check.reason);
      return;
    }
    window.open(check.url, "_blank", "noopener");
  } else {
    const check = verifyTelegramURL(checkUrl);
    if (!check.ok) {
      fail(check.reason);
      return;
    }
    let openUrl = check.url;
    if (kind === "app") {
      const deep = verifyTelegramDeepLink(url);
      if (!deep.ok || deep.bot.toLowerCase() !== check.bot.toLowerCase() || deep.start !== check.start) {
        fail("Blocked: the Telegram app link does not match this listing. Use Open Telegram Web instead.");
        return;
      }
      openUrl = url;
    }
    /* Save first with keepalive, so the save finishes even when this tab goes to Telegram. */
    setAdded(ext.id, true, { silent: true });
    showToast(`${ext.name} saved. Opening Telegram…`);
    if (kind === "app") openTelegramHandoffURL(openUrl, check.url);
    else openTelegramHandoffURL(openUrl);
  }
  pendingInstall = null;
  if (dialog && dialog.open) dialog.close();
}

/* ---------- Resource and memory footprint monitor ---------- */
const FOOTPRINT_BENCH_KEY = "telestore:bench:v1";
let footprintSampleRunning = false;
let footprintBenchRunning = false;

function footprintEl() {
  return document.getElementById("footprintDialog");
}

function formatFootprintBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

function footprintLiveHTML(metrics) {
  const card = (key, label, value, hint) => `<div class="fp-card" data-fp="${key}"><span class="fp-card-label">${escapeHTML(label)}</span><strong class="fp-card-value">${escapeHTML(value)}</strong><span class="fp-card-hint">${escapeHTML(hint)}</span></div>`;
  return [
    card("load", "Page load", metrics.loadMs == null ? "Not shared" : `${Math.round(metrics.loadMs)} ms`, metrics.loadMs == null ? "This browser does not share load timing." : "From starting to load this page to ready."),
    card("transfer", "Data loaded", metrics.transferBytes ? formatFootprintBytes(metrics.transferBytes) : "Cached", metrics.transferBytes ? "Scripts, styles, fonts, and images for this page." : "The browser did not share transfer sizes, or the files came from cache."),
    card("heap", "JS memory in use", metrics.heapMB == null ? "Not shared" : `${metrics.heapMB.toFixed(1)} MB`, metrics.heapMB == null ? "Only Chrome and Edge share this number." : "JavaScript memory for this tab right now."),
    card("nodes", "Page elements", String(metrics.nodes), "Every element on this page counts."),
    card("fps", "Frame rate (2 s)", `${Math.round(metrics.fps)} fps`, `${metrics.slowFrames} slow frame${metrics.slowFrames === 1 ? "" : "s"} over 50 ms. 60 fps feels smooth.`),
    card("longtasks", "Main-thread stalls (2 s)", String(metrics.longTasks), metrics.longTasks ? `The page blocked input for ${Math.round(metrics.longMs)} ms in total.` : "No task over 50 ms while sampling."),
    card("battery", "Battery (this device)", metrics.battery ? `${metrics.battery.level}%` : "Not shared", metrics.battery ? (metrics.battery.charging ? "Plugged in and charging." : "Running on battery.") : "This browser does not share battery state.")
  ].join("");
}

/* Measure this page in the visitor's browser: load, data, heap, elements, frame rate, long tasks, battery state. */
async function measureFootprint() {
  if (footprintSampleRunning) return;
  const box = document.getElementById("footprintLive");
  if (!box) return;
  footprintSampleRunning = true;
  const dialog = footprintEl();
  const measureBtn = dialog ? dialog.querySelector("[data-footprint-measure]") : null;
  if (measureBtn) measureBtn.disabled = true;
  box.removeAttribute("data-fp-ready");
  box.innerHTML = `<p class="fp-loading"><span class="flight-line" aria-hidden="true"></span><span>Sampling 2 seconds of this page…</span></p>`;
  const metrics = { loadMs: null, transferBytes: 0, heapMB: null, nodes: 0, fps: 0, slowFrames: 0, longTasks: 0, longMs: 0, battery: null };
  try {
    const nav = performance.getEntriesByType ? performance.getEntriesByType("navigation")[0] : null;
    if (nav) {
      const ms = Number(nav.domContentLoadedEventEnd) || Number(nav.loadEventEnd) || Number(nav.responseEnd) || 0;
      if (ms > 0) metrics.loadMs = ms;
    }
    let transfer = Number(nav && nav.transferSize) || 0;
    (performance.getEntriesByType ? performance.getEntriesByType("resource") : []).forEach((entry) => { transfer += Number(entry.transferSize) || 0; });
    metrics.transferBytes = transfer;
    if (performance.memory && Number.isFinite(performance.memory.usedJSHeapSize)) metrics.heapMB = performance.memory.usedJSHeapSize / (1024 * 1024);
    if (navigator.getBattery) {
      try {
        const battery = await navigator.getBattery();
        metrics.battery = { level: Math.round(battery.level * 100), charging: Boolean(battery.charging) };
      } catch (error) {
        metrics.battery = null;
      }
    }
    let observer = null;
    try {
      if (window.PerformanceObserver && PerformanceObserver.supportedEntryTypes && PerformanceObserver.supportedEntryTypes.includes("longtask")) {
        observer = new PerformanceObserver((list) => {
          list.getEntries().forEach((entry) => {
            metrics.longTasks += 1;
            metrics.longMs += entry.duration;
          });
        });
        observer.observe({ entryTypes: ["longtask"] });
      }
    } catch (error) {
      observer = null;
    }
    const frames = [];
    let last = performance.now();
    await new Promise((resolve) => {
      const start = last;
      const tick = (now) => {
        const delta = now - last;
        last = now;
        if (delta > 0) frames.push(delta);
        if (now - start < 2000) window.requestAnimationFrame(tick);
        else resolve();
      };
      window.requestAnimationFrame(tick);
    });
    if (observer) observer.disconnect();
    metrics.slowFrames = frames.filter((delta) => delta > 50).length;
    const total = frames.reduce((sum, delta) => sum + delta, 0);
    metrics.fps = total > 0 ? (frames.length / total) * 1000 : 0;
    metrics.nodes = document.getElementsByTagName("*").length;
  } catch (error) {
    /* Keep the numbers we already have. */
  }
  box.innerHTML = footprintLiveHTML(metrics);
  box.setAttribute("data-fp-ready", "true");
  footprintSampleRunning = false;
  if (measureBtn) measureBtn.disabled = false;
}

function builtInDemoListings() {
  return EXTENSIONS.filter((ext) => !ext.community && typeof DETAILS !== "undefined" && DETAILS[ext.id]);
}

function loadBenchCache() {
  try {
    const raw = JSON.parse(window.localStorage.getItem(FOOTPRINT_BENCH_KEY) || "null");
    return raw && typeof raw === "object" && Array.isArray(raw.rows) ? raw : null;
  } catch (error) {
    return null;
  }
}

function saveBenchCache(data) {
  try {
    window.localStorage.setItem(FOOTPRINT_BENCH_KEY, JSON.stringify(data));
  } catch (error) {
    /* The result still shows for this visit. */
  }
}

function footprintBenchHTML(data) {
  const box = document.getElementById("footprintBench");
  if (!box) return;
  const rows = data && Array.isArray(data.rows) ? data.rows : [];
  if (!rows.length) {
    box.innerHTML = `<p class="fp-note">No benchmark has run on this device yet. Press the button to measure.</p>`;
    return;
  }
  const when = data.measuredAt ? formatStatusDateTime(data.measuredAt) : "";
  box.innerHTML = `
    <div class="fp-bench-table" role="table" aria-label="Demo benchmark results">
      <div class="fp-bench-row fp-bench-row--head" role="row"><span role="columnheader">Listing</span><span role="columnheader">Build time</span><span role="columnheader">Elements added</span><span role="columnheader">Demo markup</span></div>
      ${rows.map((row) => `<div class="fp-bench-row" role="row" data-bench-id="${escapeHTML(row.id)}"><span role="cell"><strong>${escapeHTML(row.name)}</strong></span><span role="cell"><strong data-bench="avg">${Number(row.avgMs).toFixed(1)} ms</strong></span><span role="cell">${escapeHTML(String(row.nodes))}</span><span role="cell">${formatFootprintBytes(row.bytes)}</span></div>`).join("")}
    </div>
    <p class="fp-note">Measured on this device${when ? ` on ${escapeHTML(when)}` : ""}. Kept in this browser only.</p>`;
}

/* Real work on this page: build each built-in listing's demo panel five times in an off-screen box and time it. */
async function runDemoBenchmarks() {
  if (footprintBenchRunning) return;
  footprintBenchRunning = true;
  const dialog = footprintEl();
  const runBtn = dialog ? dialog.querySelector("[data-footprint-run]") : null;
  const box = document.getElementById("footprintBench");
  if (runBtn) runBtn.disabled = true;
  if (box) box.innerHTML = `<p class="fp-loading"><span class="flight-line" aria-hidden="true"></span><span>Measuring all 12 listings on this device…</span></p>`;
  const host = document.createElement("div");
  host.className = "fp-sandbox";
  host.setAttribute("aria-hidden", "true");
  document.body.appendChild(host);
  const rows = [];
  try {
    await Promise.all([
      loadDataScript("detail").catch(() => {}),
      loadDataScript("demo").catch(() => {})
    ]);
    for (const ext of builtInDemoListings()) {
      const html = liveDemoHTML(ext, DETAILS[ext.id]);
      const times = [];
      let nodes = 0;
      let bytes = 0;
      for (let run = 0; run < 5; run += 1) {
        host.innerHTML = "";
        const t0 = performance.now();
        host.innerHTML = html;
        void host.offsetHeight;
        times.push(performance.now() - t0);
        if (run === 0) {
          nodes = host.getElementsByTagName("*").length;
          bytes = new Blob([html]).size;
        }
      }
      host.innerHTML = "";
      const avg = times.reduce((sum, value) => sum + value, 0) / times.length;
      rows.push({ id: ext.id, name: ext.name, avgMs: Math.round(avg * 10) / 10, nodes, bytes });
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    }
  } finally {
    host.remove();
  }
  const data = { measuredAt: new Date().toISOString(), rows };
  saveBenchCache(data);
  footprintBenchRunning = false;
  if (runBtn) runBtn.disabled = false;
  footprintBenchHTML(data);
}

function openFootprintDialog() {
  const dialog = footprintEl();
  if (!dialog) return;
  closeMobileNav();
  [libraryDialog, accountDialog, formDialog, adminDialog, aiReviewsDialog, setupDialog, notificationsDialog, $("#backupDialog"), $("#troubleshootDialog"), $("#statusDialog"), safetyDialogEl(), adminPanelDialog].forEach((item) => {
    if (item && item.open) item.close();
  });
  openDialog(dialog);
  dialog.scrollTop = 0;
  footprintBenchHTML(loadBenchCache());
  measureFootprint();
}

function onDocumentClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  if (target.closest("[data-open-notifications]")) {
    openNotificationsDialog();
    return;
  }

  if (target.closest("[data-close-notifications]")) {
    if (notificationsDialog && notificationsDialog.open) notificationsDialog.close();
    return;
  }

  const notificationOpenBtn = target.closest("[data-notification-open]");
  if (notificationOpenBtn) {
    openNotification(notificationOpenBtn.dataset.notificationOpen || "");
    return;
  }

  if (target.closest("[data-notify-readall]")) {
    markAllNotificationsRead();
    return;
  }

  if (target.closest("[data-notify-retry]")) {
    loadNotifications();
    return;
  }

  const libraryTabBtn = target.closest("[data-library-tab]");
  if (libraryTabBtn) {
    setLibraryTab(libraryTabBtn.dataset.libraryTab || "saved", { focus: true });
    return;
  }

  const statsRangeBtn = target.closest("[data-stats-range]");
  if (statsRangeBtn) {
    const value = Number(statsRangeBtn.dataset.statsRange);
    if (value === 7 || value === 30) {
      statsRange = value;
      renderStats();
    }
    return;
  }

  if (target.closest("[data-stats-retry]")) {
    loadStats(true);
    return;
  }

  if (target.closest("[data-show-submissions]")) {
    setLibraryTab("saved", { focus: true });
    if (librarySubmissions) window.requestAnimationFrame(() => librarySubmissions.scrollIntoView({ behavior: "smooth", block: "start" }));
    return;
  }

  if (target.closest("[data-open-stats-signin]")) {
    openAccountDialog({ mode: "signin", lead: "Sign in to see statistics for your live listings.", after: () => openLibraryDialog() });
    return;
  }

  if (target.closest("[data-open-troubleshoot]")) {
    openTroubleshootDialog();
    return;
  }

  if (target.closest("[data-close-troubleshoot]")) {
    const troubleshootDialog = $("#troubleshootDialog");
    if (troubleshootDialog && troubleshootDialog.open) troubleshootDialog.close();
    return;
  }

  const troubleshootTabBtn = target.closest("[data-troubleshoot-tab]");
  if (troubleshootTabBtn) {
    showTroubleshootTab(troubleshootTabBtn.dataset.troubleshootTab || "fixes");
    return;
  }

  const fixReport = target.closest("[data-fix-report]");
  if (fixReport) {
    startReportFromFix(fixReport.dataset.fixReport || "");
    return;
  }

  if (target.closest("[data-fix-notify]")) {
    runNotificationCheck();
    return;
  }

  if (target.closest("[data-fix-popup]")) {
    runPopupCheck();
    return;
  }

  if (target.closest("[data-fix-status]")) {
    const troubleshootDialog = $("#troubleshootDialog");
    if (troubleshootDialog && troubleshootDialog.open) troubleshootDialog.close();
    openStatusDialog();
    return;
  }

  if (target.closest("[data-fix-clear-open]")) {
    const box = $("[data-fix-clear-box]");
    if (box) {
      box.hidden = false;
      const confirmBtn = box.querySelector("[data-fix-clear-confirm]");
      if (confirmBtn) confirmBtn.focus({ preventScroll: true });
    }
    return;
  }

  if (target.closest("[data-fix-clear-cancel]")) {
    const box = $("[data-fix-clear-box]");
    if (box) box.hidden = true;
    return;
  }

  if (target.closest("[data-fix-clear-confirm]")) {
    clearTeleForgeBrowserData();
    return;
  }

  if (target.closest("[data-fix-reload]")) {
    window.location.reload();
    return;
  }

  if (target.closest("[data-faq-reset]")) {
    faqQuery = "";
    const input = $("[data-faq-search]");
    if (input) {
      input.value = "";
      input.focus({ preventScroll: true });
    }
    renderFaq();
    return;
  }

  if (target.closest("[data-report-reset]") || target.closest("[data-report-new]")) {
    resetTroubleshootReport();
    return;
  }

  if (target.closest("[data-report-copy]")) {
    const text = reportFallbackText || reportTextFromPayload(currentReportPayload());
    copyText(text).then((copied) => showToast(copied ? "Report text copied." : "Could not copy. Select the text and copy it."));
    return;
  }

  if (target.closest("[data-report-copy-ref]")) {
    const refText = troubleshootSent ? troubleshootSent.ref : "";
    if (refText) copyText(refText).then((copied) => showToast(copied ? `Reference ${refText} copied.` : "Could not copy the reference."));
    return;
  }

  if (target.closest("[data-open-status]")) {
    openStatusDialog();
    return;
  }

  if (target.closest("[data-close-status]")) {
    const statusDialog = $("#statusDialog");
    if (statusDialog && statusDialog.open) statusDialog.close();
    return;
  }

  if (target.closest("[data-status-refresh]")) {
    loadStatus({ force: true });
    return;
  }

  if (target.closest("[data-open-backup]")) {
    openBackupDialog();
    return;
  }

  if (target.closest("[data-close-backup]")) {
    const backupDialog = $("#backupDialog");
    if (backupDialog && backupDialog.open) backupDialog.close();
    return;
  }

  if (target.closest("[data-backup-signin]")) {
    const backupDialog = $("#backupDialog");
    if (backupDialog && backupDialog.open) backupDialog.close();
    openAccountDialog({
      mode: "signin",
      lead: "Sign in to save and restore your settings across machines.",
      after: () => openBackupDialog()
    });
    return;
  }

  const shortcutClear = target.closest("[data-shortcut-clear]");
  if (shortcutClear) {
    commitShortcut(shortcutClear.dataset.shortcutClear || "", "");
    return;
  }
  if (target.closest("[data-shortcut-reset]")) {
    resetShortcuts();
    return;
  }
  const backupDownload = target.closest("[data-backup-download]");
  if (backupDownload) {
    downloadBackupFile(backupDownload);
    return;
  }
  const backupCopy = target.closest("[data-backup-copy]");
  if (backupCopy) {
    copyBackupJSON(backupCopy);
    return;
  }
  if (target.closest("[data-backup-check]")) {
    const area = $("[data-backup-text]");
    checkBackupText(area ? area.value : "");
    return;
  }
  if (target.closest("[data-backup-import]")) {
    importBackupFromPreview();
    return;
  }
  const cloudSave = target.closest("[data-backup-cloud-save]");
  if (cloudSave) {
    saveBackupToCloud(cloudSave);
    return;
  }
  const cloudRestore = target.closest("[data-backup-cloud-restore]");
  if (cloudRestore) {
    restoreBackupFromCloud(cloudRestore);
    return;
  }
  if (target.closest("[data-backup-cloud-retry]")) {
    loadBackupCloudInfo();
    return;
  }

  if (target.closest("[data-open-setup]")) {
    const statusDialog = $("#statusDialog");
    if (statusDialog && statusDialog.open) statusDialog.close();
    openSetupDialog();
    return;
  }

  if (target.closest("[data-close-setup]") && setupDialog && setupDialog.open) {
    setupDialog.close();
    return;
  }

  if (target.closest("[data-open-account-from-setup]")) {
    if (setupDialog && setupDialog.open) setupDialog.close();
    openAccountDialog({
      mode: "signin",
      lead: "Sign in to pair your Telegram account with TeleForge.",
      after: () => openSetupDialog("web")
    });
    return;
  }

  const setupTrackButton = target.closest("[data-setup-track]");
  if (setupTrackButton) {
    setupShowTrack(setupTrackButton.dataset.setupTrack || "web");
    return;
  }

  if (target.closest("[data-setup-get-link]")) {
    setupGetPairLink();
    return;
  }

  if (target.closest("[data-setup-check-pair]")) {
    setupCheckPair();
    return;
  }

  if (target.closest("[data-setup-check-server-token]")) {
    setupCheckToken({ fromServer: true });
    return;
  }

  if (target.closest("[data-setup-check-webhook]")) {
    setupCheckWebhook();
    return;
  }

  const setupCopyBtn = target.closest("[data-copy-setup]");
  if (setupCopyBtn) {
    setupCopy(setupCopyBtn);
    return;
  }

  const presetFilterButton = target.closest("[data-preset-filter]");
  if (presetFilterButton) {
    presetFilter = presetFilterButton.dataset.presetFilter || "all";
    renderPresetFilters();
    applyPresetFilter();
    return;
  }

  if (target.closest("[data-preset-reset]")) {
    resetPresetFilters();
    return;
  }

  const presetApplyButton = target.closest("[data-preset-apply]");
  if (presetApplyButton) {
    const preset = presetById(presetApplyButton.dataset.presetApply);
    if (preset) applyPreset(preset);
    return;
  }

  const presetCopyButton = target.closest("[data-preset-copy]");
  if (presetCopyButton) {
    const preset = presetById(presetCopyButton.dataset.presetCopy);
    if (preset) copyPreset(preset, presetCopyButton);
    return;
  }

  const presetDownloadButton = target.closest("[data-preset-download]");
  if (presetDownloadButton) {
    const preset = presetById(presetDownloadButton.dataset.presetDownload);
    if (preset) downloadPreset(preset, presetDownloadButton);
    return;
  }

  const presetRemoveButton = target.closest("[data-preset-remove]");
  if (presetRemoveButton) {
    const preset = presetById(presetRemoveButton.dataset.presetRemove);
    if (preset) removePreset(preset.id);
    return;
  }

  const changelogFilter = target.closest("[data-changelog-filter]");
  if (changelogFilter) {
    const section = changelogFilter.closest("#changelog");
    if (section) {
      section.querySelectorAll("[data-changelog-filter]").forEach((button) => {
        const active = button === changelogFilter;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", String(active));
      });
      applyChangelogControls();
    }
    return;
  }

  if (target.closest("[data-changelog-reset]")) {
    resetChangelogControls();
    return;
  }

  const changelogJump = target.closest("[data-changelog-jump]");
  if (changelogJump) {
    const section = document.getElementById("changelog");
    if (section) {
      section.scrollIntoView({ behavior: prefersReducedMotion.matches ? "auto" : "smooth", block: "start" });
      section.focus({ preventScroll: true });
    }
    return;
  }

  const securityJump = target.closest("[data-security-jump]");
  if (securityJump) {
    const section = document.getElementById("permissions");
    if (section) {
      section.scrollIntoView({ behavior: prefersReducedMotion.matches ? "auto" : "smooth", block: "start" });
      section.focus({ preventScroll: true });
    }
    return;
  }

  const demoControl = target.closest("[data-demo-scene], [data-demo-replay], [data-demo-autoplay], [data-demo-quick-toggle], [data-demo-quick], [data-demo-quick-close], [data-demo-panel-toggle], [data-demo-panel-close], [data-demo-filter], [data-demo-option], [data-demo-check]");
  if (demoControl) {
    handleDemoClick(demoControl);
    return;
  }

  if (target.closest("[data-retry-home]")) {
    retryHomeLoad();
    return;
  }

  if (target.closest("[data-retry-detail]")) {
    retryDetailLoad();
    return;
  }

  if (target.closest("[data-retry-library]")) {
    retryLibraryLoad();
    return;
  }

  const installLink = target.closest("[data-install-link]");
  if (installLink) {
    const ext = EXTENSIONS.find((item) => item.id === installLink.dataset.installExt);
    if (!ext) return;
    const kind = installLink.dataset.installKind || "web";
    const storeId = installLink.dataset.installId || "";
    const url = installLink.getAttribute("href") || "";
    if (kind === "store") {
      const check = verifyStoreURL(url, storeId);
      if (!check.ok) {
        event.preventDefault();
        showToast(check.reason || "This store link was blocked.");
        return;
      }
      /* One click installs: save the listing, then let the store open. */
      setAdded(ext.id, true, { silent: true });
      showToast(`Opening the store to install ${ext.name}…`);
      return;
    }
    event.preventDefault();
    openInstallSafety(ext, kind === "telegram" ? "app" : "web", url);
    return;
  }

  const installTool = target.closest("[data-install-tool]");
  if (installTool) {
    const check = verifyToolURL(installTool.getAttribute("href") || "");
    if (!check.ok) {
      event.preventDefault();
      showToast(check.reason || "This download link was blocked.");
    }
    return;
  }

  const safeTelegram = target.closest("[data-safe-telegram]");
  if (safeTelegram) {
    const ext = EXTENSIONS.find((item) => item.id === safeTelegram.dataset.safeTelegram);
    if (ext) openInstallSafety(ext, "web", telegramHandoffURL(ext));
    return;
  }

  if (target.closest("#safetyConfirm")) {
    confirmPendingInstall();
    return;
  }

  if (target.closest("[data-close-safety]")) {
    closeInstallSafety();
    return;
  }

  const compatRequestBtn = target.closest("[data-compat-request]");
  if (compatRequestBtn) {
    requestCompatRecheck(compatRequestBtn);
    return;
  }

  const compatSaveBtn = target.closest("[data-compat-save]");
  if (compatSaveBtn) {
    saveAdminCompatCheck(compatSaveBtn.dataset.compatSave || "", compatSaveBtn);
    return;
  }

  const compatChangeBtn = target.closest("[data-compat-client-change]");
  if (compatChangeBtn) {
    recordTelegramChange(compatChangeBtn.dataset.compatClientChange || "", compatChangeBtn);
    return;
  }

  if (target.closest("[data-open-footprint]")) {
    openFootprintDialog();
    return;
  }

  if (target.closest("[data-footprint-measure]")) {
    measureFootprint();
    return;
  }

  if (target.closest("[data-footprint-run]")) {
    runDemoBenchmarks();
    return;
  }

  const addButton = target.closest("[data-add]");
  if (addButton && !addButton.closest("#extGrid")) {
    const id = addButton.dataset.add;
    if (EXTENSIONS.some((ext) => ext.id === id)) {
      toggleAdd(id);
    }
    return;
  }

  const modeButton = target.closest("[data-account-mode]");
  if (modeButton) {
    setAccountMode(modeButton.dataset.accountMode);
    accountLead.textContent = accountLeadFor(modeButton.dataset.accountMode);
    return;
  }

  if (target.closest("[data-admin-refresh]")) {
    loadAdmin();
    return;
  }

  const engineToggle = target.closest("[data-engine-toggle]");
  if (engineToggle) {
    setEngineEnabled(engineToggle.dataset.engineToggle === "on", engineToggle);
    return;
  }

  if (target.closest("[data-engine-run-all]")) {
    runAllAutoReview();
    return;
  }

  const rulesSummary = target.closest("[data-engine-rules] > summary");
  if (rulesSummary) {
    // The details element opens or closes itself after this handler runs.
    adminEngineRulesOpen = !rulesSummary.parentElement.open;
    return;
  }

  if (target.closest("[data-engine-rules-cancel]")) {
    adminEngineRulesDraft = null;
    adminEngineRulesOpen = false;
    renderAdminEngine();
    return;
  }

  const aiToggle = target.closest("[data-ai-toggle]");
  if (aiToggle) {
    setAiEnabled(aiToggle.dataset.aiToggle === "on", aiToggle);
    return;
  }

  const adminTab = target.closest("[data-admin-tab]");
  if (adminTab) {
    adminFilter = adminTab.dataset.adminTab || "pending";
    renderAdmin();
    return;
  }

  const dismissNoticeBtn = target.closest("[data-admin-dismiss-notice]");
  if (dismissNoticeBtn) {
    dismissAdminNotice(dismissNoticeBtn.dataset.adminDismissNotice, dismissNoticeBtn);
    return;
  }

  const adminAction = target.closest("[data-admin-action]");
  if (adminAction) {
    if (adminAction.dataset.adminAction === "auto") runAutoReviewAction(adminAction.dataset.ref);
    else reviewSubmission(adminAction.dataset.ref, adminAction.dataset.adminAction);
    return;
  }

  if (target.closest("[data-open-account-from-library]")) {
    openAccountDialog({
      mode: "signin",
      lead: "Sign in to sync your saved list and send submissions.",
      after: () => openLibraryDialog()
    });
    return;
  }

  if (target.closest("[data-open-library-from-account]")) {
    if (accountDialog.open) accountDialog.close();
    openLibraryDialog();
    return;
  }

  if (target.closest("[data-close-account]") && accountDialog.open) {
    accountDialog.close();
    return;
  }

  if (target.closest("[data-open-admin-panel]")) {
    openAdminPanelDialog();
    return;
  }

  if (target.closest("[data-close-admin-panel]") && adminPanelDialog.open) {
    adminPanelDialog.close();
  }

  const panelTabBtn = target.closest("[data-panel-tab]");
  if (panelTabBtn && adminPanelDialog.open && panelTabBtn.closest("#adminPanelDialog")) {
    adminPanelTab = panelTabBtn.dataset.panelTab || "overview";
    adminPanelPending = null;
    renderAdminPanel();
    const tab = adminPanelDialog.querySelector(`#adminPanelTabs [data-panel-tab="${adminPanelTab}"]`);
    if (tab) tab.focus({ preventScroll: true });
    adminPanelDialog.scrollTop = 0;
    /* Show the cached view at once, then fetch the latest panel data for this tab. */
    loadAdminPanel();
    return;
  }

  if (target.closest("[data-panel-refresh]")) {
    loadAdminPanel();
    return;
  }

  if (target.closest("[data-panel-download-backup]")) {
    downloadStoreBackup(target.closest("[data-panel-download-backup]"));
    return;
  }

  if (target.closest("[data-panel-restore-backup]")) {
    if (panelRestoreFile) {
      panelRestoreFile.value = "";
      panelRestoreFile.click();
    }
    return;
  }

  if (target.closest("[data-panel-restore-cancel]")) {
    if (panelRestoreDialog && panelRestoreDialog.open) panelRestoreDialog.close();
    return;
  }

  const panelRoleBtn = target.closest("[data-panel-role]");
  if (panelRoleBtn) {
    openPanelRoleDialog(panelRoleBtn);
    return;
  }

  const panelSuspendBtn = target.closest("[data-panel-suspend]");
  if (panelSuspendBtn) {
    handleAdminUserSuspend(panelSuspendBtn);
    return;
  }

  const panelResetBtn = target.closest("[data-panel-reset-password]");
  if (panelResetBtn) {
    resetAdminUserPassword(panelResetBtn);
    return;
  }

  const panelSignOutBtn = target.closest("[data-panel-sign-out]");
  if (panelSignOutBtn) {
    if (panelSignOutBtn.disabled) return;
    handleAdminUserSignOut(panelSignOutBtn);
    return;
  }

  const panelReportFilterBtn = target.closest("[data-panel-report-filter]");
  if (panelReportFilterBtn && adminPanelDialog.open) {
    const value = panelReportFilterBtn.dataset.panelReportFilter;
    if (["open", "done", "dismissed", "all"].includes(value)) {
      adminPanelReportStatus = value;
      if (value !== "open" && adminPanelReportHideResolved) {
        adminPanelReportHideResolved = false;
        const hideToggle = $("#adminPanelReportHideResolved");
        if (hideToggle) hideToggle.checked = false;
      }
      adminPanelDialog.querySelectorAll("[data-panel-report-filter]").forEach((btn) => {
        const on = btn.dataset.panelReportFilter === value;
        btn.classList.toggle("is-active", on);
        btn.setAttribute("aria-pressed", String(on));
      });
      renderAdminPanelReportList();
    }
    return;
  }

  const panelLogTypeBtn = target.closest("[data-panel-log-type]");
  if (panelLogTypeBtn && adminPanelDialog.open) {
    const value = panelLogTypeBtn.dataset.panelLogType || "all";
    if (value === "all" || PANEL_LOG_META[value]) {
      adminPanelLogType = value;
      adminPanelDialog.querySelectorAll("[data-panel-log-type]").forEach((btn) => {
        const on = btn.dataset.panelLogType === value;
        btn.classList.toggle("is-active", on);
        btn.setAttribute("aria-pressed", String(on));
      });
      renderAdminPanelLogList();
    }
    return;
  }

  const panelUserSessionsBtn = target.closest("[data-panel-user-sessions]");
  if (panelUserSessionsBtn && adminPanelDialog.open) {
    const value = panelUserSessionsBtn.dataset.panelUserSessions;
    if (value === "all" || value === "active") {
      adminPanelUserSessions = value;
      adminPanelUserPage = 1;
      adminPanelDialog.querySelectorAll("[data-panel-user-sessions]").forEach((btn) => {
        const on = btn.dataset.panelUserSessions === value;
        btn.classList.toggle("is-active", on);
        btn.setAttribute("aria-pressed", String(on));
      });
      renderAdminPanelUserList();
    }
    return;
  }

  const panelEditBtn = target.closest("[data-panel-edit]");
  if (panelEditBtn) {
    openPanelListingEdit(panelEditBtn.dataset.panelEdit);
    return;
  }

  const panelRestoreBtn = target.closest("[data-panel-restore]");
  if (panelRestoreBtn) {
    restorePanelListing(panelRestoreBtn.dataset.panelRestore, panelRestoreBtn);
    return;
  }

  const panelPageBtn = target.closest("[data-panel-page]");
  if (panelPageBtn) {
    if (panelPageBtn.disabled) return;
    const kind = panelPageBtn.dataset.panelPage;
    const page = Math.max(1, Number(panelPageBtn.dataset.page) || 1);
    if (kind === "listings") {
      adminPanelListingPage = page;
      renderAdminPanelListingList();
    } else if (kind === "users") {
      adminPanelUserPage = page;
      renderAdminPanelUserList();
    }
    const box = kind === "listings" ? $("#adminPanelListingList") : $("#adminPanelUserList");
    if (box && box.scrollIntoView) box.scrollIntoView({ block: "nearest" });
    return;
  }

  const panelMediaRetry = target.closest("[data-panel-media-retry]");
  if (panelMediaRetry) {
    retryPanelMediaUploads(panelMediaRetry);
    return;
  }

  const panelMediaRemove = target.closest("[data-panel-media-remove]");
  if (panelMediaRemove) {
    panelListingMedia.splice(Number(panelMediaRemove.dataset.panelMediaRemove), 1);
    setPanelListingError(panelMediaFailedFiles.length ? panelMediaErrorText : "", { retry: panelMediaFailedFiles.length > 0 });
    fillPanelListingMedia();
    return;
  }

  if (target.closest("[data-close-panel-edit]") && panelEditDialog && panelEditDialog.open) {
    panelEditDialog.close();
    return;
  }

  const panelReportBtn = target.closest("[data-panel-report-id]");
  if (panelReportBtn) {
    resolveAdminReport(panelReportBtn.dataset.panelReportId, panelReportBtn.dataset.panelReportStatus, panelReportBtn);
    return;
  }

  const panelTakedownBtn = target.closest("[data-panel-takedown]");
  if (panelTakedownBtn) {
    takeDownListing(panelTakedownBtn.dataset.panelTakedown, panelTakedownBtn);
    return;
  }

  if (target.closest("[data-panel-save-engine]")) {
    savePanelEngineSettings(target.closest("[data-panel-save-engine]"));
    return;
  }

  const panelInviteBtn = target.closest("[data-panel-invite-submit]");
  if (panelInviteBtn) {
    inviteReviewer(panelInviteBtn, false);
    return;
  }

  const panelCreateBtn = target.closest("[data-panel-create-reviewer]");
  if (panelCreateBtn) {
    inviteReviewer(panelCreateBtn, true);
    return;
  }

  const panelRevokeBtn = target.closest("[data-panel-invite-revoke]");
  if (panelRevokeBtn) {
    revokeReviewerInvite(panelRevokeBtn);
    return;
  }

  if (target.closest("[data-panel-copy-share]")) {
    copyPanelShare(target.closest("[data-panel-copy-share]"));
    return;
  }

  if (target.closest("[data-panel-share-dismiss]")) {
    adminPanelShare = null;
    renderAdminPanel();
    return;
  }

  if (target.closest("[data-open-admin]")) {
    openAdminDialog();
    return;
  }

  if (target.closest("[data-open-ai-reviews]")) {
    openAiReviewsDialog();
    return;
  }

  if (target.closest("[data-close-ai-reviews]") && aiReviewsDialog.open) {
    aiReviewsDialog.close();
  }

  const aiFilterBtn = target.closest("[data-ai-filter]");
  if (aiFilterBtn) {
    aiReviewFilter = aiFilterBtn.dataset.aiFilter || "all";
    renderAiReviews();
    return;
  }

  if (target.closest("[data-ai-refresh]")) {
    loadAiReviews();
    return;
  }

  if (target.closest("[data-close-admin]") && adminDialog.open) {
    adminDialog.close();
  }

  if (target.closest("[data-open-account]")) {
    openAccountDialog();
    return;
  }

  const removeButton = target.closest("[data-remove]");
  if (removeButton) {
    setAdded(removeButton.dataset.remove, false, { silent: true });
    return;
  }

  const editButton = target.closest("[data-edit-submission]");
  if (editButton) {
    openBuilderDialog({ editRef: editButton.dataset.editSubmission });
    return;
  }

  const editShowcaseButton = target.closest("[data-edit-showcase]");
  if (editShowcaseButton) {
    openBuilderDialog({ showcaseRef: editShowcaseButton.dataset.editShowcase });
    return;
  }

  const sendButton = target.closest("[data-send-submission]");
  if (sendButton) {
    sendLocalSubmission(sendButton.dataset.sendSubmission);
    return;
  }

  const withdrawButton = target.closest("[data-withdraw]");
  if (withdrawButton) {
    withdrawSubmission(withdrawButton.dataset.withdraw);
    return;
  }

  const resumeRetry = target.closest("[data-media-resume-retry]");
  if (resumeRetry) {
    resumeSavedUpload(resumeRetry, resumeRetry.getAttribute("data-media-resume-retry") || "");
    return;
  }

  const panelResumeRetry = target.closest("[data-panel-resume-retry]");
  if (panelResumeRetry) {
    resumeSavedPanelUpload(panelResumeRetry, panelResumeRetry.getAttribute("data-panel-resume-retry") || "");
    return;
  }

  const resumeForget = target.closest("[data-media-resume-forget]");
  if (resumeForget) {
    const id = resumeForget.getAttribute("data-media-resume-forget") || "";
    mediaUploadStates.forEach((state, file) => {
      if (state.uploadId === id) mediaUploadStates.delete(file);
    });
    forgetSavedUpload(id);
    showToast("Unfinished upload forgotten.");
    return;
  }

  const mediaRetry = target.closest("[data-media-retry]");
  if (mediaRetry) {
    retryFormMediaUploads(mediaRetry);
    return;
  }

  const mediaRemove = target.closest("[data-media-remove]");
  if (mediaRemove) {
    formMedia.splice(Number(mediaRemove.dataset.mediaRemove), 1);
    setMediaError(mediaFailedFiles.length ? mediaErrorText : "", { retry: mediaFailedFiles.length > 0 });
    renderFormMedia();
    return;
  }

  const showcaseOpen = target.closest("[data-showcase-open]");
  if (showcaseOpen) {
    showcasePhotos = Array.from(detailView.querySelectorAll("[data-showcase-open] img")).map((img) => img.getAttribute("src") || "").filter(Boolean);
    showShowcasePhoto(Number(showcaseOpen.dataset.showcaseOpen));
    return;
  }

  const showcaseStep = target.closest("[data-showcase-step]");
  if (showcaseStep) {
    showShowcasePhoto(showcaseAt + Number(showcaseStep.dataset.showcaseStep));
    return;
  }

  if (target.closest("[data-showcase-close]")) {
    const lightbox = document.getElementById("showcaseLightbox");
    if (lightbox && lightbox.open) lightbox.close();
    return;
  }

  if (target.id === "showcaseLightbox") {
    target.close();
    return;
  }

  const builderTestBtn = target.closest("[data-open-builder-test]");
  if (builderTestBtn) {
    const hasLink = builderTestBtn.hasAttribute("data-test-link");
    let link = hasLink ? builderTestBtn.getAttribute("data-test-link") || "" : "";
    const inForm = formDialog && formDialog.open && builderFormView && !builderFormView.hidden;
    if (!hasLink) link = inForm ? fieldConfig.link.input.value : builderTestLastLink;
    const subRef = builderTestBtn.getAttribute("data-test-ref") || (inForm ? (editingRef || "") : "");
    const draft = !hasLink && inForm && !showcaseRef && !editingRef;
    openBuilderTestDialog(link, { name: builderTestBtn.getAttribute("data-test-name") || "", subRef, draft });
    return;
  }

  if (target.closest("[data-close-builder-test]")) {
    closeBuilderTestDialog();
    return;
  }

  const builderTestCopyBtn = target.closest("[data-builder-test-copy]");
  if (builderTestCopyBtn) {
    const value = builderTestLinkInput ? builderTestLinkInput.value.trim() : "";
    if (!value) {
      showToast("Paste your t.me link first");
      if (builderTestLinkInput) builderTestLinkInput.focus();
      return;
    }
    copyText(value).then((copied) => {
      showToast(copied ? "Test link copied" : "Could not copy the link");
      if (copied) flashButtonCopied(builderTestCopyBtn, "Copied");
    });
    return;
  }

  if (target.closest("[data-builder-test-reset]")) {
    const parsed = parseBuilderTestLink(builderTestLinkInput ? builderTestLinkInput.value : "");
    delete builderTestMarks[builderTestMarksFor(parsed).key];
    saveBuilderTestMarks();
    renderBuilderTest();
    persistBuilderMethods(parsed, []);
    return;
  }

  if (target.closest("[data-builder-checklist-reset]")) {
    const parsed = parseBuilderTestLink(builderTestLinkInput ? builderTestLinkInput.value : "");
    delete builderChecklist[builderTestKey(parsed)];
    saveBuilderChecklistStore();
    renderBuilderTest();
    persistBuilderChecklist(parsed, []);
    return;
  }

  if (target.closest("[data-builder-clients-reset]")) {
    const parsed = parseBuilderTestLink(builderTestLinkInput ? builderTestLinkInput.value : "");
    delete builderClients[builderTestKey(parsed)];
    saveBuilderClientsStore();
    renderBuilderTest();
    persistBuilderClients(parsed, []);
    return;
  }

  if (target.closest("[data-open-builder]")) {
    openBuilderDialog();
  }

  if (target.closest("[data-open-library]")) {
    openLibraryDialog();
  }

  if (target.closest("[data-close-library]") && libraryDialog.open) {
    libraryDialog.close();
  }

  if (target.closest("[data-cancel-edit]") && formDialog.open) {
    resetBuilderForm();
    formDialog.scrollTop = 0;
    fieldConfig.name.input.focus();
  }

  if (target.closest("[data-close-builder]") && formDialog.open) {
    formDialog.close();
  }

  if (target.closest("[data-submit-another]")) {
    resetBuilderForm();
    formDialog.scrollTop = 0;
    fieldConfig.name.input.focus();
  }

  if (target.closest("[data-view-submissions]")) {
    formDialog.close();
    openLibraryDialog();
  }

  const copyLinkButton = target.closest("[data-copy-link]");
  if (copyLinkButton) {
    copyText(window.location.href).then((copied) => {
      showToast(copied ? "Link copied to clipboard" : "Could not copy the link");
      if (copied) flashButtonCopied(copyLinkButton, "Copied");
    });
  }
}

function wireStorageSync() {
  window.addEventListener("storage", (event) => {
    if (event.key === ADDED_KEY || event.key === ADDED_AT_KEY) {
      state.added = loadSavedAdded();
      addedAt = loadAddedAt();
      syncAddedUI();
    } else if (event.key === PRESET_KEY) {
      appliedPresets = loadAppliedPresets();
      if (typeof PRESETS !== "undefined") PRESETS.forEach((preset) => updatePresetUI(preset.id));
      renderLibrary();
    } else if (event.key === SUBMISSIONS_KEY) {
      const browserSubs = loadSubmissions();
      if (currentUser && backend.available) {
        /* Keep the account submissions and take the browser-saved ones from the other tab. */
        const serverSubs = submissions.filter((item) => !isLocalSubmission(item));
        submissions = browserSubs.concat(serverSubs.filter((sub) => !browserSubs.some((local) => local.ref === sub.ref)));
      } else {
        submissions = browserSubs;
      }
      renderLibrary();
    } else if (event.key === THEME_KEY && (event.newValue === "dark" || event.newValue === "light")) {
      applyTheme(event.newValue);
      if ($("#backupDialog") && $("#backupDialog").open) renderBackupInclude();
    } else if (event.key === SHORTCUTS_KEY) {
      shortcutOverrides = loadShortcutOverrides();
      if ($("#backupDialog") && $("#backupDialog").open) {
        renderShortcutRows();
        renderBackupInclude();
      }
    }
  });
}

function wireAccount() {
  $("#accountClose").addEventListener("click", () => accountDialog.close());
  accountDialog.addEventListener("click", (event) => {
    if (event.target === accountDialog) accountDialog.close();
  });
  accountDialog.addEventListener("close", () => {
    pendingAfterAuth = null;
    pendingReviewerLogin = null;
    if (accountPasswordView && !accountPasswordView.hidden) {
      accountSignedInMain.hidden = false;
      accountPasswordView.hidden = true;
      accountDialog.setAttribute("aria-labelledby", "accountTitleSignedIn");
      resetPasswordForm();
    }
    if (accountDeleteView && !accountDeleteView.hidden) {
      accountSignedInMain.hidden = false;
      accountDeleteView.hidden = true;
      accountDialog.setAttribute("aria-labelledby", "accountTitleSignedIn");
      resetDeleteForm();
    }
    if (accountSessionsView && !accountSessionsView.hidden) {
      accountSignedInMain.hidden = false;
      accountSessionsView.hidden = true;
      accountDialog.setAttribute("aria-labelledby", "accountTitleSignedIn");
      accountSessions = [];
      setSessionsError("");
      setSessionsSuccess("");
    }
    if (accountDevicesList) accountDevicesList.innerHTML = "";
    if (accountDevicesCount) accountDevicesCount.textContent = "";
    setAccountDevicesError("");
    setAccountDevicesSuccess("");
  });
  accountForm.addEventListener("submit", handleAccountSubmit);
  if (verifyResendBtn) verifyResendBtn.addEventListener("click", resendVerificationFromView);
  if (verifyBackBtn) verifyBackBtn.addEventListener("click", () => {
    const email = pendingVerifyEmail;
    setAccountMode("signin");
    accountLead.textContent = ACCOUNT_LEAD_DEFAULT;
    if (email && !accEmail.value.trim()) accEmail.value = email;
    accEmail.focus({ preventScroll: true });
  });
  if (accountResendBtn) accountResendBtn.addEventListener("click", resendVerificationFromForm);
  if (accountCodeResendBtn) {
    accountCodeResendBtn.addEventListener("click", async () => {
      if (!pendingReviewerLogin || !pendingReviewerLogin.challenge || accountCodeResendBtn.disabled) return;
      const challenge = pendingReviewerLogin.challenge;
      accountCodeResendBtn.disabled = true;
      accountCodeResendBtn.classList.add("is-loading");
      setAccountError("");
      try {
        const data = await apiFetch("auth/login/code/resend", { method: "POST", body: { challenge, timezone: browserTimeZone() } });
        pendingReviewerLogin = {
          challenge: data.challenge || challenge,
          message: data.message || "We sent a new code. Check your email."
        };
        setAccountMode("code");
        setAccountSuccess(data.message || "We sent a new code. Check your email.");
        if (accCode) accCode.focus({ preventScroll: true });
      } catch (error) {
        if (error.code === "login_expired") {
          setAccountMode("signin");
          setAccountError(error.message || "Your sign-in expired. Sign in again to get a new code.");
          accEmail.focus();
        } else {
          setAccountError(error.message || "Could not send a new code. Try again.");
        }
      } finally {
        accountCodeResendBtn.disabled = false;
        accountCodeResendBtn.classList.remove("is-loading");
      }
    });
  }
  if (accountChangePasswordBtn) accountChangePasswordBtn.addEventListener("click", () => showPasswordView(true));
  if (passwordCancel) passwordCancel.addEventListener("click", () => showPasswordView(false));
  if (passwordForm) passwordForm.addEventListener("submit", handlePasswordSubmit);
  if (accountSessionsBtn) accountSessionsBtn.addEventListener("click", () => showSessionsView(true));
  if (sessionsBackBtn) sessionsBackBtn.addEventListener("click", () => showSessionsView(false));
  if (sessionsRefreshBtn) sessionsRefreshBtn.addEventListener("click", () => loadAccountSessions());
  if (accountDevicesRefreshBtn) accountDevicesRefreshBtn.addEventListener("click", () => loadAccountDevices());
  [sessionsList, accountDevicesList].forEach((list) => {
    if (!list) return;
    list.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-end-session]");
      if (btn) endOneSession(btn);
    });
  });
  if (accountDeleteBtn) accountDeleteBtn.addEventListener("click", () => showDeleteView(true));
  if (accountDeleteCancel) accountDeleteCancel.addEventListener("click", () => showDeleteView(false));
  if (deleteForm) deleteForm.addEventListener("submit", handleDeleteSubmit);
  if (deletePassword) {
    deletePassword.addEventListener("input", () => {
      if (deleteErrorEl && !deleteErrorEl.hidden) setDeleteError("");
    });
  }
  [pwCurrent, pwNew, pwConfirm].forEach((input) => {
    if (!input) return;
    input.addEventListener("input", () => {
      if (passwordErrorEl && !passwordErrorEl.hidden) setPasswordError("");
    });
  });
  if (accountSignOutOthersBtn) accountSignOutOthersBtn.addEventListener("click", signOutOtherDevices);
  $("#accountSignOut").addEventListener("click", signOutAccount);
  $("#accountForgotBtn").addEventListener("click", () => {
    setAccountMode("forgot");
    accEmail.focus({ preventScroll: true });
  });
  $("#accountBackBtn").addEventListener("click", () => {
    resetToken = "";
    inviteToken = "";
    pendingReviewerLogin = null;
    setAccountMode("signin");
    accountLead.textContent = ACCOUNT_LEAD_DEFAULT;
    accEmail.focus({ preventScroll: true });
  });
  [accName, accEmail, accPassword, accPasswordConfirm, accCode].forEach((input) => {
    if (!input) return;
    input.addEventListener("input", () => {
      setAccountError("");
      if (accountSuccessEl && !accountSuccessEl.hidden && accountMode === "forgot") {
        accountSuccessEl.textContent = "";
        accountSuccessEl.hidden = true;
      }
    });
  });
  $("#adminClose").addEventListener("click", () => adminDialog.close());
  $("#aiReviewsClose").addEventListener("click", () => aiReviewsDialog.close());
  if (adminPanelDialog) {
    const panelClose = $("#adminPanelClose");
    if (panelClose) panelClose.addEventListener("click", () => adminPanelDialog.close());
    adminPanelDialog.addEventListener("click", (event) => {
      if (event.target === adminPanelDialog) adminPanelDialog.close();
    });
    /* Back in this window: fetch the latest panel data, so two reviewers do not act on old state. */
    window.addEventListener("focus", () => {
      if (adminPanelDialog.open) loadAdminPanel({ focus: true });
    });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && adminPanelDialog.open) loadAdminPanel({ focus: true });
    });
    adminPanelDialog.addEventListener("input", (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      if (target.closest("#adminPanelUserSearch")) {
        adminPanelUserFilter = target.value;
        adminPanelUserPage = 1;
        renderAdminPanelUserList();
      } else if (target.closest("#adminPanelListingSearch")) {
        adminPanelListingFilter = target.value;
        adminPanelListingPage = 1;
        renderAdminPanelListingList();
      } else if (target.closest("#adminPanelReportSearch")) {
        adminPanelReportFilter = target.value;
        renderAdminPanelReportList();
      } else if (target.closest("#adminPanelLogSearch")) {
        adminPanelLogFilter = target.value;
        renderAdminPanelLogList();
      }
    });
    adminPanelDialog.addEventListener("change", (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      if (target.closest("#adminPanelReportHideResolved")) {
        adminPanelReportHideResolved = Boolean(target.checked);
        if (adminPanelReportHideResolved) {
          adminPanelReportStatus = "open";
          adminPanelDialog.querySelectorAll("[data-panel-report-filter]").forEach((btn) => {
            const on = btn.dataset.panelReportFilter === "open";
            btn.classList.toggle("is-active", on);
            btn.setAttribute("aria-pressed", String(on));
          });
        }
        renderAdminPanelReportList();
      }
    });
  }
  if (panelEditDialog) {
    const editClose = $("#panelEditClose");
    if (editClose) editClose.addEventListener("click", () => panelEditDialog.close());
    panelEditDialog.addEventListener("click", (event) => {
      if (event.target === panelEditDialog) panelEditDialog.close();
    });
    if (panelListingForm) {
      panelListingForm.addEventListener("submit", savePanelListingEdit);
      panelListingForm.addEventListener("input", () => {
        const errorBox = $("#panelListingError");
        if (errorBox && !errorBox.hidden && !panelEditStale) setPanelListingError("");
      });
    }
    if (panelListingMediaInput) panelListingMediaInput.addEventListener("change", handlePanelMediaPick);
  }
  if (panelRestoreDialog) {
    const restoreClose = $("#panelRestoreClose");
    if (restoreClose) restoreClose.addEventListener("click", () => panelRestoreDialog.close());
    panelRestoreDialog.addEventListener("click", (event) => {
      if (event.target === panelRestoreDialog) panelRestoreDialog.close();
    });
    panelRestoreDialog.addEventListener("close", resetPanelRestore);
    const restoreConfirm = $("#panelRestoreConfirm");
    if (restoreConfirm) restoreConfirm.addEventListener("click", confirmPanelRestore);
    if (panelRestorePassword) {
      panelRestorePassword.addEventListener("input", () => {
        const errorBox = $("#panelRestoreError");
        if (errorBox && !errorBox.hidden) setPanelRestoreError("");
      });
    }
  }
  if (panelRoleDialog) {
    const roleClose = $("#panelRoleClose");
    if (roleClose) roleClose.addEventListener("click", closePanelRoleDialog);
    panelRoleDialog.addEventListener("click", (event) => {
      if (event.target === panelRoleDialog) closePanelRoleDialog();
    });
    panelRoleDialog.addEventListener("close", () => {
      pendingRoleChange = null;
      panelRoleBusy = false;
    });
    panelRoleDialog.querySelectorAll("[data-close-panel-role]").forEach((btn) => {
      btn.addEventListener("click", closePanelRoleDialog);
    });
    if (panelRoleForm) {
      panelRoleForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (!pendingRoleChange || panelRoleBusy) return;
        const password = panelRolePassword ? panelRolePassword.value : "";
        if (!password) {
          setPanelRoleError("Enter your password again to change reviewer access.");
          if (panelRolePassword) panelRolePassword.focus();
          return;
        }
        setPanelRoleError("");
        setAdminUserRole(pendingRoleChange.userId, pendingRoleChange.role, pendingRoleChange.button, password);
      });
    }
    if (panelRolePassword) {
      panelRolePassword.addEventListener("input", () => {
        if (panelRoleError && !panelRoleError.hidden) setPanelRoleError("");
      });
    }
  }
  if (panelRestoreFile) panelRestoreFile.addEventListener("change", handleRestoreFilePick);
  adminDialog.addEventListener("click", (event) => {
    if (event.target === adminDialog) adminDialog.close();
  });
}

function wireSetup() {
  if (!setupDialog) return;
  setupDialog.addEventListener("click", (event) => {
    if (event.target === setupDialog) setupDialog.close();
  });
  const tokenForm = setupEl("[data-setup-token-form]");
  const tokenInput = setupEl("#setupTokenInput");
  if (tokenForm) {
    tokenForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const result = setupEl("[data-setup-token-result]");
      const token = tokenInput ? tokenInput.value.trim() : "";
      if (!token) {
        setupSetResult(result, "error", "Paste a token from BotFather first, then press Check token.");
        if (tokenInput) tokenInput.focus();
        return;
      }
      setupCheckToken({ token, fromServer: false });
    });
  }
  if (tokenInput) {
    tokenInput.addEventListener("input", () => {
      const result = setupEl("[data-setup-token-result]");
      if (result && !result.hidden) setupSetResult(result, "", "");
    });
  }
}

function initFeatures() {
  state.added = loadSavedAdded();
  addedAt = loadAddedAt();
  initTheme();
  wireDialogs();
  wireSetup();
  wireChangelog();
  wirePresets();
  wireBackup();
  wireStatus();
  wireTroubleshoot();
  wireForm();
  wireAccount();
  wireLibraryExtras();
  document.addEventListener("click", onDocumentClick);
  document.addEventListener("input", syncEngineRulesDraft);
  document.addEventListener("change", syncEngineRulesDraft);
  document.addEventListener("submit", (event) => {
    const form = event.target && event.target.closest ? event.target.closest("[data-engine-rules-form]") : null;
    if (!form) return;
    event.preventDefault();
    saveEngineRules(form);
  });
  document.addEventListener("keydown", (event) => {
    const lightbox = document.getElementById("showcaseLightbox");
    if (!lightbox || !lightbox.open || showcasePhotos.length < 2) return;
    if (event.key === "ArrowLeft") showShowcasePhoto(showcaseAt - 1);
    else if (event.key === "ArrowRight") showShowcasePhoto(showcaseAt + 1);
  });
  window.addEventListener("hashchange", route);
  wireStorageSync();
  syncAddedUI();
  initLive();
  route();
  initAccount();
}

initFeatures();
