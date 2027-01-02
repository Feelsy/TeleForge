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
let builderStep = 1;
let editUndoSnapshot = null;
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
  if (typeof data.csrfToken === "string" && data.csrfToken) csrfToken = data.csrfToken;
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
  if (typeof window.socialRefreshDetail === "function") window.socialRefreshDetail();
  if (typeof window.socialRefreshAccount === "function") window.socialRefreshAccount(data);
  if (typeof window.accountRefreshPasskeys === "function") window.accountRefreshPasskeys();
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

/* Remove a saved tool and keep one Undo action in the toast for a few seconds. */
function removeAddedWithUndo(id) {
  const ext = EXTENSIONS.find((item) => item.id === id);
  if (!ext) return;
  if (state.added.has(id)) {
    setAdded(id, false, { silent: true });
    showToast(`${ext.name} removed from My extensions`, {
      undo: () => {
        setAdded(id, true, { silent: true });
        showToast(`${ext.name} restored to My extensions`);
      }
    });
    return;
  }
  setAdded(id, false, { silent: true });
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
    ["start", "startapp", "startattach", "startgroup", "startchannel"].forEach((key) => {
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
/* Per-session CSRF token for state-changing requests. The server gives a new one at sign-in and password change. */
let csrfToken = "";

function newRequestKey() {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch (error) { /* Older browsers use the fallback below. */ }
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

const activeRequestKeys = new Map();

async function apiFetch(path, { method = "GET", body, keepalive = false, idempotencyKey = "" } = {}) {
  const headers = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const mutating = method !== "GET" && method !== "HEAD";
  const fingerprint = `${method} ${path} ${body === undefined ? "" : JSON.stringify(body)}`;
  let requestKey = idempotencyKey;
  if (mutating) {
    headers["X-Requested-With"] = "telestore";
    if (!requestKey) {
      const active = activeRequestKeys.get(fingerprint);
      if (active) {
        active.count += 1;
        requestKey = active.key;
      } else {
        requestKey = newRequestKey();
        activeRequestKeys.set(fingerprint, { key: requestKey, count: 1 });
      }
    }
    headers["Idempotency-Key"] = requestKey;
    if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
  }
  try {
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
      const baseMessage = (data && data.error) || `The server answered with an error (${response.status}).`;
      const reference = data && (data.reference || data.ref) ? String(data.reference || data.ref) : "";
      const message = reference ? `${baseMessage} (Ref: ${reference})` : baseMessage;
      const error = new Error(message);
      error.status = response.status;
      error.fields = data && data.fields ? data.fields : null;
      error.code = data && data.code ? String(data.code) : "";
      error.reference = reference;
      throw error;
    }
    return data || {};
  } finally {
    if (mutating && !idempotencyKey) {
      const active = activeRequestKeys.get(fingerprint);
      if (active) {
        active.count -= 1;
        if (active.count <= 0) activeRequestKeys.delete(fingerprint);
      }
    }
  }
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
  showToast("Preset removed. Its extensions stay in My extensions.", {
    undo: () => {
      if (!appliedPresets.has(id)) {
        appliedPresets.add(id);
        saveAppliedPresets();
        updatePresetUI(id);
        renderLibrary();
        setPresetStatus(`${preset.name} applied again.`);
        showToast(`${preset.name} restored.`);
      }
    }
  });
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

function submissionSaveFields(item) {
  return {
    name: String(item.name || "").trim(),
    category: String(item.category || ""),
    pitch: String(item.pitch || "").trim(),
    link: String(item.link || "").trim(),
    email: String(item.email || (currentUser && currentUser.email) || "").trim(),
    privacy: String(item.privacy || "").trim(),
    worksIn: Array.isArray(item.worksIn) ? item.worksIn.map(String) : [],
    notes: String(item.notes || "").trim(),
    media: safeMediaList(item.media).map((media) => media.url),
    checklist: Array.isArray(item.checklist) ? item.checklist : [],
    methods: Array.isArray(item.methods) ? item.methods : [],
    clients: Array.isArray(item.clients) ? item.clients : []
  };
}

async function withdrawSubmission(ref) {
  if (withdrawingRef || sendingRef) return;
  const target = submissions.find((item) => item.ref === ref);
  if (target && isLocalSubmission(target)) {
    /* Browser-saved submissions are removed here only; nothing is sent to the server. */
    const index = submissions.findIndex((item) => item.ref === ref);
    const snapshot = target;
    submissions = submissions.filter((item) => item.ref !== ref);
    saveLocalSubmissions();
    renderLibrary();
    showToast(backend.available ? "Removed from this browser" : "Submission withdrawn", {
      undo: () => {
        if (submissions.some((item) => item.ref === snapshot.ref)) return;
        submissions.splice(Math.max(0, index), 0, snapshot);
        saveLocalSubmissions();
        renderLibrary();
        showToast("Submission restored");
      }
    });
    return;
  }
  if (backend.available && currentUser) {
    const snapshot = target ? JSON.parse(JSON.stringify(target)) : null;
    withdrawingRef = ref;
    renderLibrary();
    try {
      applyMe(await apiFetch(`me/submissions/${encodeURIComponent(ref)}`, { method: "DELETE" }));
      showToast("Submission withdrawn", snapshot ? {
        undo: async () => {
          try {
            const result = await apiFetch("me/submissions", { method: "POST", body: submissionSaveFields(snapshot) });
            applyMe(result);
            renderLibrary();
            showToast("Submission restored to the review queue");
          } catch (error) {
            showToast(error.message || "Could not restore the submission. Try again.");
          }
        }
      } : {});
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
    if (typeof ensureExtensionsByIds === "function" && state.added.size) await ensureExtensionsByIds(Array.from(state.added));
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
  if (typeof ensureExtensionsByIds === "function" && state.added.size) {
    ensureExtensionsByIds(Array.from(state.added)).then((changed) => {
      if (changed && libraryDialog.open) renderLibrary();
    }).catch(() => {});
  }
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

          <div data-social-detail="${escapeHTML(ext.id)}"></div>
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

          <div data-social-detail="${escapeHTML(ext.id)}"></div>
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
    owner: pub.owner && pub.owner.id ? { id: String(pub.owner.id), name: String(pub.owner.name || "Builder") } : null,
    releases: Array.isArray(pub.releases) ? pub.releases : [],
    verified: Boolean(pub.verified),
    botVerified: pub.botVerified && typeof pub.botVerified === "object" ? pub.botVerified : null,
    rating: pub.review && Number(pub.review.count) ? Number(pub.review.average) || 0 : 0,
    reviewCount: pub.review && Number(pub.review.count) ? Number(pub.review.count) : 0,
    publishedAt: pub.publishedAt || null,
    handoffUrl: isTelegramURL(pub.link) ? pub.link : ""
  };
}

async function loadPublished(prefetched) {
  if (!backend.available) return;
  try {
    const pageLimit = typeof PAGE_SIZE === "number" ? PAGE_SIZE : 24;
    const data = await (prefetched || apiFetch(`extensions?page=1&limit=${pageLimit}`));
    const list = Array.isArray(data.extensions) ? data.extensions : [];
    const hasPageInfo = typeof data.hasMore === "boolean";
    const fullList = !hasPageInfo || data.hasMore === false;
    let changed = false;
    const liveIds = new Set();
    const mergeRows = (rows) => {
      const valid = [];
      rows.forEach((row) => {
        if (!row || typeof row.id !== "string") return;
        if (row.builtin || row.source === "builtin") {
          valid.push(row);
          return;
        }
        if (!row.name || !CATEGORIES.some((cat) => cat.id === row.category)) return;
        liveIds.add(row.id);
        valid.push(row);
      });
      if (typeof mergeCatalogRows === "function") {
        const merged = mergeCatalogRows(valid);
        if (merged.changed) changed = true;
      }
    };
    mergeRows(list);
    if (!fullList) {
      /* Check known community listings so removals and edits still show without downloading every listing. */
      const knownIds = EXTENSIONS.filter((ext) => ext.community).map((ext) => ext.id);
      for (let index = 0; index < knownIds.length; index += 100) {
        const chunk = knownIds.slice(index, index + 100);
        if (!chunk.length) continue;
        const confirmed = await apiFetch(`extensions?ids=${encodeURIComponent(chunk.join(","))}&page=1&limit=100`);
        mergeRows(Array.isArray(confirmed.extensions) ? confirmed.extensions : []);
      }
    }
    /* A community listing that a reviewer took down leaves the storefront at once. */
    for (let i = EXTENSIONS.length - 1; i >= 0; i -= 1) {
      if (EXTENSIONS[i].community && !liveIds.has(EXTENSIONS[i].id)) {
        EXTENSIONS.splice(i, 1);
        changed = true;
      }
    }
    if (changed && typeof invalidateSuggestionIndex === "function") invalidateSuggestionIndex();
    publishedLoadFailed = false;
    if (typeof setHomeError === "function") setHomeError("");
    if (changed) {
      if (typeof refreshCatalogAfterDataChange === "function") await refreshCatalogAfterDataChange();
      else {
        renderChips();
        render();
      }
      renderLibrary();
      if (/^#\/(extension|builder|collection|compare)(\/|\?|$)/.test(window.location.hash)) route();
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
const builderProgress = $("#builderProgress");
const builderStepCount = $("#builderStepCount");
const builderStepLeft = $("#builderStepLeft");
const builderBackBtn = $("#builderBackBtn");
const builderNextBtn = $("#builderNextBtn");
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
    if (csrfToken) xhr.setRequestHeader("X-CSRF-Token", csrfToken);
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
      const baseMessage = (data && data.error) || `The server answered with an error (${xhr.status}).`;
      const reference = data && (data.reference || data.ref) ? String(data.reference || data.ref) : "";
      const error = new Error(reference ? `${baseMessage} (Ref: ${reference})` : baseMessage);
      error.status = xhr.status;
      error.fields = data && data.fields ? data.fields : null;
      error.reference = reference;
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

const BUILDER_STEP_COUNT = 3;
const BUILDER_STEP_FIELDS = {
  1: ["name", "category", "pitch"],
  2: ["link", "email", "privacy"],
  3: ["confirm"]
};

function syncBuilderSteps() {
  if (!submitForm) return;
  const showcase = Boolean(showcaseRef);
  submitForm.querySelectorAll("[data-form-step]").forEach((element) => {
    element.hidden = !showcase && Number(element.dataset.formStep) !== builderStep;
  });
  if (builderProgress) builderProgress.hidden = showcase;
  submitForm.querySelectorAll("[data-step-indicator]").forEach((indicator) => {
    const step = Number(indicator.dataset.stepIndicator);
    const complete = !showcase && step < builderStep;
    const current = !showcase && step === builderStep;
    indicator.classList.toggle("is-current", current);
    indicator.classList.toggle("is-done", complete);
    indicator.classList.toggle("is-left", !complete && !current);
    if (current) indicator.setAttribute("aria-current", "step");
    else indicator.removeAttribute("aria-current");
    const stateEl = indicator.querySelector("[data-step-state]");
    if (stateEl) stateEl.textContent = complete ? "Done" : current ? "Current" : "Left";
  });
  if (builderStepCount) builderStepCount.textContent = `Step ${builderStep} of ${BUILDER_STEP_COUNT}`;
  if (builderStepLeft) {
    builderStepLeft.textContent = builderStep >= BUILDER_STEP_COUNT
      ? "Final step"
      : `${BUILDER_STEP_COUNT - builderStep} step${BUILDER_STEP_COUNT - builderStep === 1 ? "" : "s"} left`;
  }
  if (builderBackBtn) builderBackBtn.hidden = showcase || builderStep <= 1;
  if (builderNextBtn) builderNextBtn.hidden = showcase || builderStep >= BUILDER_STEP_COUNT;
  const submitBtn = $("#submitBtn");
  if (submitBtn) submitBtn.hidden = !showcase && builderStep < BUILDER_STEP_COUNT;
}

function goBuilderStep(step) {
  builderStep = Math.min(BUILDER_STEP_COUNT, Math.max(1, step));
  syncBuilderSteps();
  if (formDialog) formDialog.scrollTop = 0;
  const panel = submitForm.querySelector(`[data-form-step="${builderStep}"]:not([hidden])`);
  const target = panel && panel.querySelector("input:not([type='file']):not(.sr-only), select, textarea, button");
  if (target) target.focus({ preventScroll: true });
}

function backBuilderStep() {
  if (builderStep > 1) goBuilderStep(builderStep - 1);
}

function nextBuilderStep() {
  const keys = BUILDER_STEP_FIELDS[builderStep] || [];
  let firstInvalid = null;
  keys.forEach((key) => {
    const field = fieldConfig[key];
    if (field && !validateField(key) && !firstInvalid) firstInvalid = field.input;
  });
  if (firstInvalid) {
    firstInvalid.focus();
    return false;
  }
  if (builderStep < BUILDER_STEP_COUNT) {
    goBuilderStep(builderStep + 1);
    return true;
  }
  return false;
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
  syncBuilderSteps();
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
  builderStep = 1;
  editUndoSnapshot = null;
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
      editUndoSnapshot = JSON.parse(JSON.stringify(submission));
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
      const previous = JSON.parse(JSON.stringify(submissions[index]));
      const updated = { ...submissions[index], ...fields, localOnly: true, updatedAt: now };
      submissions[index] = updated;
      saveLocalSubmissions();
      showSubmitSuccess(updated, { edited: true });
      renderLibrary();
      showToast("Changes saved", {
        undo: () => {
          if (submissions[index]) {
            submissions[index] = previous;
            saveLocalSubmissions();
            renderLibrary();
            showToast("Changes undone");
          }
        }
      });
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
  if (!showcaseRef && builderStep < BUILDER_STEP_COUNT) {
    nextBuilderStep();
    return;
  }
  if (mediaBusy) {
    setMediaError("Wait for the upload to finish, then send again.");
    return;
  }
  let firstInvalid = null;
  let firstInvalidStep = 1;
  if (!showcaseRef) {
    Object.keys(fieldConfig).forEach((key) => {
      const valid = validateField(key);
      if (!valid && !firstInvalid) {
        firstInvalid = fieldConfig[key].input;
        firstInvalidStep = Number(firstInvalid.closest("[data-form-step]")?.dataset.formStep || 1) || 1;
      }
    });
  }
  if (firstInvalid) {
    if (!showcaseRef && firstInvalidStep !== builderStep) {
      builderStep = firstInvalidStep;
      syncBuilderSteps();
    }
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
      const snapshot = editUndoSnapshot ? JSON.parse(JSON.stringify(editUndoSnapshot)) : null;
      applyMe(result);
      showSubmitSuccess(updated, { edited: true });
      if (snapshot && snapshot.ref === editingRef) {
        showToast("Changes saved", {
          undo: async () => {
            try {
              const undone = await apiFetch(`me/submissions/${encodeURIComponent(snapshot.ref)}`, { method: "PATCH", body: submissionSaveFields(snapshot) });
              applyMe(undone);
              renderLibrary();
              showToast("Changes undone");
            } catch (error) {
              showToast(error.message || "Could not undo the change. Try again.");
            }
          }
        });
      }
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
let lastHomeHash = "";
const detailLookupTried = new Set();
async function route() {
  const seq = ++routeSeq;
  demoStop();
  const socialHash = window.location.hash;
  if (/^#\/(builder|collection|compare)(\/|\?|$)/.test(socialHash) && typeof window.socialRoute === "function") {
    window.socialRoute(socialHash);
    if (typeof syncBottomBarActive === "function") syncBottomBarActive();
    return;
  }
  const match = window.location.hash.match(/^#\/extension\/([\w-]+)$/);
  if (match) {
    if (!homeView.hidden && typeof captureBrowseSnapshot === "function") {
      const homeHash = typeof window.__teleforgeHomeHash === "string" ? window.__teleforgeHomeHash : lastHomeHash;
      captureBrowseSnapshot(homeHash);
    }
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
    if (!ext && /^c-/i.test(match[1]) && backend.available && !detailLookupTried.has(match[1]) && typeof ensureExtensionsByIds === "function") {
      detailLookupTried.add(match[1]);
      detailView.innerHTML = detailSkeletonHTML();
      detailView.setAttribute("aria-busy", "true");
      document.title = "Loading extension — TeleForge";
      homeView.hidden = true;
      detailView.hidden = false;
      closeMobileNav();
      window.scrollTo({ top: 0, behavior: "instant" });
      await ensureExtensionsByIds([match[1]]);
      if (seq !== routeSeq) return;
      route();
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
    if (ext && typeof window.renderSocialDetail === "function") window.renderSocialDetail(ext);
    if (ext) recordExtensionActivity(ext.id, "view");
    document.title = ext ? `${ext.name} — TeleForge` : "Extension not found — TeleForge";
    homeView.hidden = true;
    detailView.hidden = false;
    closeMobileNav();
    wireDetailBar();
    window.scrollTo({ top: 0, behavior: "instant" });
    if (typeof syncBottomBarActive === "function") syncBottomBarActive();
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
  const restored = typeof restoreBrowseSnapshot === "function" && restoreBrowseSnapshot(window.location.hash || "");
  if (!restored) {
    if (id && id !== "top") {
      window.requestAnimationFrame(() => {
        const target = document.getElementById(id);
        if (target) target.scrollIntoView({ behavior: "instant", block: "start" });
      });
    } else if (id === "top") {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }
  lastHomeHash = window.location.hash || "";
  window.__teleforgeHomeHash = lastHomeHash;
  if (typeof syncBottomBarActive === "function") syncBottomBarActive();
}
