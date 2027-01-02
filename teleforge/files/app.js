/* =========================================================
   TeleForge — storefront interactions
   ========================================================= */

const EXTENSIONS = [
  {
    id: "polaris",
    name: "Polaris AI",
    icon: "sparkles",
    category: "ai",
    worksIn: ["Chats", "Groups", "Channels"],
    rating: 4.9,
    reviews: "8.2k",
    installs: 128000,
    installsLabel: "128k",
    badge: "pick",
    added: 6,
    desc: "Turn long threads into clear answers and next steps — without leaving the chat.",
    keywords: "ai assistant summarize summary thread productivity"
  },
  {
    id: "dayline",
    name: "Dayline",
    icon: "calendar",
    category: "productivity",
    worksIn: ["Chats", "Groups"],
    rating: 4.8,
    reviews: "6.4k",
    installs: 86000,
    installsLabel: "86k",
    badge: "pick",
    added: 5,
    desc: "Plan meetings, set reminders, and share agendas without switching apps.",
    keywords: "calendar scheduling meetings reminders events productivity"
  },
  {
    id: "folio",
    name: "Folio",
    icon: "wallet",
    category: "finance",
    worksIn: ["Chats", "Groups"],
    rating: 4.7,
    reviews: "5.1k",
    installs: 64000,
    installsLabel: "64k",
    badge: "pick",
    added: 3,
    desc: "Split bills, track shared spending, and send payment requests in seconds.",
    keywords: "payments split bills expenses money finance requests"
  },
  {
    id: "lumen",
    name: "Lumen",
    icon: "pen",
    category: "design",
    worksIn: ["Chats", "Groups", "Channels"],
    rating: 4.8,
    reviews: "4.3k",
    installs: 52000,
    installsLabel: "52k",
    badge: "pick",
    added: 7,
    desc: "Create on-brand images, mockups, and social posts right in a conversation.",
    keywords: "design images mockups art creative social posts"
  },
  {
    id: "tally",
    name: "Tally",
    icon: "list",
    category: "productivity",
    worksIn: ["Groups", "Channels"],
    rating: 4.6,
    reviews: "3.2k",
    installs: 41000,
    installsLabel: "41k",
    badge: "",
    added: 4,
    desc: "Polls, sign-ups, and quick forms that actually look good in groups.",
    keywords: "polls forms signups events surveys productivity"
  },
  {
    id: "echo",
    name: "Echo",
    icon: "headphones",
    category: "music",
    worksIn: ["Chats", "Groups", "Channels"],
    rating: 4.7,
    reviews: "3.8k",
    installs: 38000,
    installsLabel: "38k",
    badge: "",
    added: 1,
    desc: "Share clips, build playlists, and let the group vote on the queue.",
    keywords: "music playlist songs audio clips queue"
  },
  {
    id: "passport",
    name: "Passport",
    icon: "plane",
    category: "lifestyle",
    worksIn: ["Chats", "Groups"],
    rating: 4.7,
    reviews: "2.9k",
    installs: 35000,
    installsLabel: "35k",
    badge: "pick",
    added: 8,
    desc: "Keep trip plans, bookings, and your travel crew in one tidy thread.",
    keywords: "travel trips plans bookings flights holiday lifestyle"
  },
  {
    id: "coinwise",
    name: "Coinwise",
    icon: "coins",
    category: "finance",
    worksIn: ["Chats"],
    rating: 4.6,
    reviews: "2.4k",
    installs: 31000,
    installsLabel: "31k",
    badge: "",
    added: 2,
    desc: "See where your subscriptions go and get alerts before renewals hit.",
    keywords: "budget subscriptions spending money finance alerts"
  },
  {
    id: "relay",
    name: "Relay",
    icon: "terminal",
    category: "developer",
    worksIn: ["Chats", "Groups"],
    rating: 4.6,
    reviews: "2.2k",
    installs: 29000,
    installsLabel: "29k",
    badge: "pick",
    added: 9,
    desc: "Get deploy alerts, review pull requests, and ship fixes from your phone.",
    keywords: "developer code deploy alerts pull requests engineering"
  },
  {
    id: "loop",
    name: "Loop",
    icon: "loop",
    category: "developer",
    worksIn: ["Groups", "Channels"],
    rating: 4.6,
    reviews: "1.9k",
    installs: 26000,
    installsLabel: "26k",
    badge: "new",
    added: 12,
    desc: "Turn support messages into tracked tickets without leaving the inbox.",
    keywords: "support tickets helpdesk developer feedback"
  },
  {
    id: "lingo",
    name: "Lingo",
    icon: "globe",
    category: "ai",
    worksIn: ["Chats", "Groups", "Channels"],
    rating: 4.8,
    reviews: "6.8k",
    installs: 73000,
    installsLabel: "73k",
    badge: "new",
    added: 11,
    desc: "Translate messages and whole conversations in 40+ languages, instantly.",
    keywords: "translate translation language ai global"
  },
  {
    id: "nudge",
    name: "Nudge",
    icon: "bell",
    category: "productivity",
    worksIn: ["Chats", "Groups"],
    rating: 4.5,
    reviews: "1.6k",
    installs: 22000,
    installsLabel: "22k",
    badge: "new",
    added: 10,
    desc: "Gentle follow-ups that keep your team moving without the awkwardness.",
    keywords: "reminders follow ups tasks nudges productivity"
  }
];

const CATEGORIES = [
  { id: "all", label: "All" },
  { id: "ai", label: "AI" },
  { id: "productivity", label: "Productivity" },
  { id: "finance", label: "Finance" },
  { id: "design", label: "Design" },
  { id: "music", label: "Music" },
  { id: "lifestyle", label: "Lifestyle" },
  { id: "developer", label: "Developer" }
];

const state = {
  category: "all",
  tab: "trending",
  query: "",
  context: "all",
  minRating: 0,
  verified: false,
  pageSize: 24,
  added: new Set()
};

/* The last search, category, sort, and extra filters stay on this device. */
const SAVED_FILTERS_KEY = "telestore:filters:v1";
const FILTER_PARAM_KEYS = ["q", "category", "tab", "worksIn", "minRating", "verified"];
const FILTER_CONTEXTS = ["all", "chat", "group", "channel"];
const FILTER_TABS = ["trending", "top", "new"];

function normalizeFilterState(raw = {}) {
  const category = CATEGORIES.some((cat) => cat.id === raw.category) ? raw.category : "all";
  const tab = FILTER_TABS.includes(raw.tab) ? raw.tab : "trending";
  const query = typeof raw.query === "string" && raw.query.length <= 90 ? raw.query : "";
  const context = FILTER_CONTEXTS.includes(raw.context) ? raw.context : "all";
  const minRatingRaw = Number(raw.minRating);
  const minRating = Number.isFinite(minRatingRaw) && minRatingRaw > 0 ? Math.min(5, minRatingRaw) : 0;
  const verified = raw.verified === true || raw.verified === "1" || raw.verified === "true";
  return { category, tab, query, context, minRating, verified };
}

function hasUrlFilterParams() {
  try {
    const params = new URLSearchParams(window.location.search);
    return FILTER_PARAM_KEYS.some((key) => params.has(key));
  } catch (error) {
    return false;
  }
}

function parseUrlFilters() {
  try {
    const params = new URLSearchParams(window.location.search);
    return normalizeFilterState({
      query: params.get("q") || "",
      category: params.get("category") || "all",
      tab: params.get("tab") || "trending",
      context: params.get("worksIn") || "all",
      minRating: params.get("minRating") || 0,
      verified: params.get("verified") === "1"
    });
  } catch (error) {
    return normalizeFilterState({});
  }
}

function applyFilterState(raw) {
  const next = normalizeFilterState(raw);
  state.category = next.category;
  state.tab = next.tab;
  state.query = next.query;
  state.context = next.context;
  state.minRating = next.minRating;
  state.verified = next.verified;
  if (searchInput && searchInput.value !== next.query) searchInput.value = next.query;
}

function loadSavedFilters() {
  try {
    if (hasUrlFilterParams()) {
      applyFilterState(parseUrlFilters());
      return;
    }
    const raw = JSON.parse(localStorage.getItem(SAVED_FILTERS_KEY) || "null");
    if (!raw || typeof raw !== "object") return;
    applyFilterState(raw);
  } catch (error) {}
}
function saveFilters() {
  try {
    const isDefault = state.category === "all" && state.tab === "trending" && !state.query.trim() &&
      state.context === "all" && !(state.minRating > 0) && !state.verified;
    if (isDefault) {
      localStorage.removeItem(SAVED_FILTERS_KEY);
      return;
    }
    const data = { category: state.category, tab: state.tab, query: state.query };
    if (state.context !== "all") data.context = state.context;
    if (state.minRating > 0) data.minRating = state.minRating;
    if (state.verified) data.verified = true;
    localStorage.setItem(SAVED_FILTERS_KEY, JSON.stringify(data));
  } catch (error) {}
}
function clearSavedFilters() {
  try {
    localStorage.removeItem(SAVED_FILTERS_KEY);
  } catch (error) {}
}
function currentFilterKey() {
  return [
    state.query.trim().toLowerCase(),
    state.category,
    state.tab,
    state.context,
    state.minRating,
    state.verified ? "1" : "0"
  ].join("|");
}
function filtersAreDefault() {
  return state.category === "all" && state.tab === "trending" && !state.query.trim() &&
    state.context === "all" && !(state.minRating > 0) && !state.verified;
}
function syncFiltersToUrl({ push = false } = {}) {
  try {
    const params = new URLSearchParams(window.location.search);
    FILTER_PARAM_KEYS.forEach((key) => params.delete(key));
    if (state.query.trim()) params.set("q", state.query.trim());
    if (state.category !== "all") params.set("category", state.category);
    if (state.tab !== "trending") params.set("tab", state.tab);
    if (state.context !== "all") params.set("worksIn", state.context);
    if (state.minRating > 0) params.set("minRating", String(state.minRating));
    if (state.verified) params.set("verified", "1");
    const queryString = params.toString();
    const next = `${window.location.pathname}${queryString ? `?${queryString}` : ""}${window.location.hash}`;
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (next === current) return;
    if (push) window.history.pushState({ telestoreFilters: true }, "", next);
    else window.history.replaceState({ telestoreFilters: true }, "", next);
  } catch (error) {}
}

const icon = (name, extraClass = "") =>
  `<svg class="icon${extraClass ? " " + extraClass : ""}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));

const grid = $("#extGrid");
const emptyState = $("#emptyState");
const emptyTitle = $("#emptyTitle");
const emptyIconUse = $("#emptyIconUse");
const emptyCopy = $("#emptyCopy");
const emptyAction = $("#emptyAction");
const emptyClearSearch = $("#emptyClearSearch");
const emptySuggest = $("#emptySuggest");
const emptySuggestTerm = $("#emptySuggestTerm");
const emptyCategories = $("#emptyCategories");
const homeError = $("#homeError");
const homeErrorTitle = $("#homeErrorTitle");
const homeErrorCopy = $("#homeErrorCopy");
const categoryChips = $("#categoryChips");
const tabs = $$(".tab");
const resultCount = $("#resultCount");
const resultRange = $("#resultRange");
const clearFilters = $("#clearFilters");
const activeFilters = $("#activeFilters");
const searchInput = $("#searchInput");
const searchClear = $("#searchClear");
const searchKbd = $("#searchKbd");
const heroSearch = $("#heroSearch");
const siteHeader = $("#siteHeader");
const menuToggle = $("#menuToggle");
const mobileNav = $("#mobileNav");
const builderDialog = $("#builderDialog");
const toast = $("#toast");
const toastText = $("#toastText");
const toastUndo = $("#toastUndo");
const guidePanel = $("#guidePanel");
const guideSkip = $("#guideSkip");
const previewDialog = $("#quickPreviewDialog");
const previewTitle = $("#previewTitle");
const previewPitch = $("#previewPitch");
const previewIcon = $("#previewIcon");
const previewWorksIn = $("#previewWorksIn");
const previewPermissions = $("#previewPermissions");
const previewInstallBtn = $("#previewInstallBtn");
const previewDetailsLink = $("#previewDetailsLink");
const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
let homeLoading = false;
let lastGridSignature = "";

/* ---------- Loading skeleton for the home grid ---------- */
function skeletonCardHTML() {
  return `
    <article class="ext-card ext-card--skeleton" aria-hidden="true">
      <div class="ext-top">
        <span class="skeleton skeleton-tile"></span>
        <span class="skeleton skeleton-pill"></span>
      </div>
      <span class="skeleton skeleton-title"></span>
      <span class="skeleton skeleton-text"></span>
      <span class="skeleton skeleton-text skeleton-text--short"></span>
      <div class="ext-foot ext-foot--skeleton">
        <span class="skeleton skeleton-stat"></span>
        <span class="skeleton skeleton-btn"></span>
      </div>
    </article>`;
}

function setHomeError(title, copy) {
  if (!homeError) return;
  const show = Boolean(title);
  homeError.hidden = !show;
  if (!show) return;
  if (homeErrorTitle) homeErrorTitle.textContent = title;
  if (homeErrorCopy) homeErrorCopy.textContent = copy || "";
}

function renderHomeSkeleton() {
  lastGridSignature = "";
  grid.innerHTML = Array.from({ length: 6 }, skeletonCardHTML).join("") +
    `<p class="sr-only" role="status">Loading extensions…</p>`;
  grid.hidden = false;
  grid.setAttribute("aria-busy", "true");
  emptyState.hidden = true;
  if (homeError) homeError.hidden = true;
  resultCount.textContent = "Loading…";
  clearFilters.hidden = true;
}

function setHomeLoading(loading) {
  homeLoading = Boolean(loading);
  if (homeLoading) {
    renderHomeSkeleton();
    return;
  }
  grid.removeAttribute("aria-busy");
  render();
}

/* ---------- Rendering ---------- */
const PAGE_SIZE = 24;
let loadMoreButton = null;
let loadMoreWrap = null;
let loadMoreListenersBound = false;
let loadMoreCheckQueued = false;
let lastGridFocusId = "";
let browseSnapshot = null;
const searchFieldsCache = new WeakMap();
const CONTEXT_LABELS = { all: "Any", chat: "Chats", group: "Groups", channel: "Channels" };
const catalog = {
  items: [],
  total: 0,
  page: 0,
  limit: PAGE_SIZE,
  hasMore: false,
  server: false,
  loaded: false,
  loading: false,
  key: "",
  suggestion: "",
  categoryCounts: null,
  catalogVersion: "",
  requestSeq: 0,
  error: ""
};

function normalizeSearchText(value) {
  return String(value == null ? "" : value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function queryTokens(query) {
  return normalizeSearchText(query).split(" ").filter(Boolean);
}

function editDistance(a, b, max = 2) {
  const left = String(a || "");
  const right = String(b || "");
  if (left === right) return 0;
  if (Math.abs(left.length - right.length) > max) return max + 1;
  if (!left.length || !right.length) return left.length || right.length;
  const rows = left.length + 1;
  const cols = right.length + 1;
  const dp = Array.from({ length: rows }, () => new Array(cols).fill(0));
  for (let i = 0; i < rows; i += 1) dp[i][0] = i;
  for (let j = 0; j < cols; j += 1) dp[0][j] = j;
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      let value = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && left[i - 1] === right[j - 2] && left[i - 2] === right[j - 1]) value = Math.min(value, dp[i - 2][j - 2] + 1);
      dp[i][j] = value;
    }
  }
  return dp[left.length][right.length];
}

function typoLimit(token) {
  if (token.length >= 8) return 2;
  if (token.length >= 4) return 1;
  return 0;
}

function fuzzyTokenMatch(words, token) {
  const limit = typoLimit(token);
  if (!limit) return false;
  for (const word of words) {
    if (Math.abs(word.length - token.length) > limit) continue;
    if (word.startsWith(token) || token.startsWith(word)) return true;
    if (word.length >= 3 && editDistance(token, word, limit) <= limit) return true;
  }
  return false;
}

function searchFields(ext) {
  let fields = searchFieldsCache.get(ext);
  if (!fields) {
    const category = CATEGORIES.find((c) => c.id === ext.category)?.label || "";
    const normalizeWords = (text) => normalizeSearchText(text).split(" ").filter(Boolean);
    const worksIn = Array.isArray(ext.worksIn) ? ext.worksIn.join(" ") : (ext.worksIn || "");
    fields = {
      name: normalizeWords(ext.name),
      category: normalizeWords(`${ext.category} ${category}`),
      keywords: normalizeWords(ext.keywords),
      worksIn: normalizeWords(worksIn),
      desc: normalizeWords(ext.desc)
    };
    searchFieldsCache.set(ext, fields);
  }
  return fields;
}

function fieldMatchScore(words, token, base) {
  if (!words.length) return null;
  const joined = words.join(" ");
  if (joined === token) return base;
  if (words.some((word) => word === token)) return base + 4;
  if (words.some((word) => word.startsWith(token))) return base + 8;
  if (joined.includes(token)) return base + 14;
  if (fuzzyTokenMatch(words, token)) return base + 22;
  return null;
}

/* Lower score is better. null means the extension does not match the query. */
function searchScore(ext, query) {
  const tokens = queryTokens(query);
  if (!tokens.length) return 0;
  const fields = searchFields(ext);
  let total = 0;
  for (const token of tokens) {
    const scores = [
      fieldMatchScore(fields.name, token, 0),
      fieldMatchScore(fields.category, token, 30),
      fieldMatchScore(fields.keywords, token, 40),
      fieldMatchScore(fields.worksIn, token, 42),
      fieldMatchScore(fields.desc, token, 58)
    ].filter((value) => value !== null);
    if (!scores.length) return null;
    total += Math.min(...scores);
  }
  return total + Math.max(0, tokens.length - 1) * 2;
}

function matchesQuery(ext, terms) {
  const query = Array.isArray(terms) ? terms.join(" ") : String(terms || "");
  if (!query.trim()) return true;
  return searchScore(ext, query) !== null;
}

function matchesContextFilter(ext, context) {
  if (!context || context === "all") return true;
  const aliases = { chat: ["chat", "chats"], group: ["group", "groups"], channel: ["channel", "channels"] };
  const places = Array.isArray(ext.worksIn) ? ext.worksIn.map((item) => String(item).toLowerCase()) : [];
  if (!places.length) return context === "chat";
  return places.some((place) => (aliases[context] || [context]).includes(place));
}

function localBaseExtensions() {
  return EXTENSIONS.filter((ext) => matchesContextFilter(ext, state.context) &&
    (!(state.minRating > 0) || Number(ext.rating) >= state.minRating) &&
    (!state.verified || Boolean(ext.verified) || !ext.community));
}

function localCategoryCounts() {
  const rows = localBaseExtensions();
  const counts = { all: rows.length };
  CATEGORIES.forEach((cat) => { if (cat.id !== "all") counts[cat.id] = 0; });
  rows.forEach((ext) => { if (ext.category) counts[ext.category] = (counts[ext.category] || 0) + 1; });
  return counts;
}

function getVisibleExtensions() {
  const query = state.query.trim();
  const rows = localBaseExtensions()
    .filter((ext) => state.category === "all" || ext.category === state.category)
    .map((ext) => ({ ext, score: query ? searchScore(ext, query) : 0 }))
    .filter((row) => row.score !== null);

  const metric = (a, b) => {
    if (state.tab === "top") return (Number(b.ext.rating) || 0) - (Number(a.ext.rating) || 0) || (Number(b.ext.installs) || 0) - (Number(a.ext.installs) || 0);
    if (state.tab === "new") return (Number(b.ext.added) || 0) - (Number(a.ext.added) || 0);
    return (Number(b.ext.installs) || 0) - (Number(a.ext.installs) || 0);
  };
  rows.sort((a, b) => {
    if (query && a.score !== b.score) return a.score - b.score;
    return metric(a, b);
  });
  return rows.map((row) => row.ext);
}

function serverCatalogAvailable() {
  return typeof backend !== "undefined" && backend.available && typeof apiFetch === "function";
}

function catalogRowToExtension(row) {
  if (!row || typeof row.id !== "string") return { ext: null, changed: false };
  if (row.builtin || row.source === "builtin") {
    const existing = EXTENSIONS.find((item) => item.id === row.id && !item.community);
    if (existing) return { ext: existing, changed: false };
    const ext = {
      id: row.id,
      name: row.name,
      icon: row.icon || "sparkles",
      category: row.category,
      worksIn: Array.isArray(row.worksIn) ? row.worksIn : ["Chats"],
      rating: Number(row.rating) || 0,
      reviews: row.reviews || "0",
      installs: Number(row.installs) || 0,
      installsLabel: row.installsLabel || "0",
      badge: row.badge || "",
      added: Number(row.added) || 0,
      desc: row.desc || row.pitch || "",
      keywords: row.keywords || "",
      verified: true,
      community: false
    };
    EXTENSIONS.push(ext);
    return { ext, changed: true };
  }
  if (typeof publishedToExtension !== "function") return { ext: null, changed: false };
  const mapped = publishedToExtension(row);
  if (!mapped) return { ext: null, changed: false };
  const index = EXTENSIONS.findIndex((item) => item.id === mapped.id);
  if (index === -1) {
    EXTENSIONS.push(mapped);
    return { ext: mapped, changed: true };
  }
  if (EXTENSIONS[index].community) {
    const changed = EXTENSIONS[index] !== mapped;
    EXTENSIONS[index] = mapped;
    return { ext: mapped, changed };
  }
  return { ext: EXTENSIONS[index], changed: false };
}

function mergeCatalogRows(rows) {
  const items = [];
  let changed = false;
  (Array.isArray(rows) ? rows : []).forEach((row) => {
    const mapped = catalogRowToExtension(row);
    if (mapped.changed) changed = true;
    if (mapped.ext) items.push(mapped.ext);
  });
  if (changed) invalidateSuggestionIndex();
  return { items, changed };
}

function catalogRequestPath(page) {
  const params = new URLSearchParams();
  params.set("page", String(page));
  params.set("limit", String(PAGE_SIZE));
  params.set("tab", state.tab);
  if (state.query.trim()) params.set("q", state.query.trim());
  if (state.category !== "all") params.set("category", state.category);
  if (state.context !== "all") params.set("context", state.context);
  if (state.minRating > 0) params.set("minRating", String(state.minRating));
  if (state.verified) params.set("verified", "1");
  return params.toString();
}

async function loadCatalog({ reset = true, initial = false } = {}) {
  if (!serverCatalogAvailable()) {
    catalog.server = false;
    catalog.loaded = true;
    catalog.loading = false;
    if (reset) {
      catalog.suggestion = "";
      catalog.categoryCounts = localCategoryCounts();
      catalog.page = 1;
    }
    render();
    return false;
  }
  if (!reset && (catalog.loading || !catalog.hasMore)) return false;
  const key = currentFilterKey();
  const seq = reset ? ++catalog.requestSeq : catalog.requestSeq;
  const page = reset ? 1 : catalog.page + 1;
  catalog.loading = true;
  if (reset) {
    catalog.key = key;
    catalog.error = "";
    if (!initial) grid.setAttribute("aria-busy", "true");
  }
  try {
    const data = await apiFetch(`extensions?${catalogRequestPath(page)}`);
    if (seq !== catalog.requestSeq || key !== currentFilterKey()) return false;
    const rows = Array.isArray(data.extensions) ? data.extensions : [];
    const merged = mergeCatalogRows(rows);
    if (reset) {
      catalog.items = merged.items;
      catalog.page = Number(data.page) || 1;
      catalog.suggestion = data.suggestion || "";
    } else {
      const seen = new Set(catalog.items.map((item) => item.id));
      merged.items.forEach((item) => {
        if (seen.has(item.id)) return;
        catalog.items.push(item);
        seen.add(item.id);
      });
      catalog.page = Number(data.page) || page;
    }
    catalog.total = Number.isFinite(Number(data.total)) ? Number(data.total) : catalog.items.length;
    catalog.hasMore = Boolean(data.hasMore);
    catalog.categoryCounts = data.categoryCounts && typeof data.categoryCounts === "object" ? data.categoryCounts : null;
    if (data.catalogVersion && data.catalogVersion !== catalog.catalogVersion) {
      const changedVersion = Boolean(catalog.catalogVersion);
      catalog.catalogVersion = data.catalogVersion;
      invalidateSuggestionIndex();
      if (changedVersion) clearSuggestionCache();
    }
    catalog.server = true;
    catalog.loaded = true;
    catalog.loading = false;
    catalog.error = "";
    render();
    return true;
  } catch (error) {
    if (seq !== catalog.requestSeq) return false;
    catalog.loading = false;
    if (reset) {
      catalog.error = error && error.message ? error.message : "Could not load listings.";
      catalog.server = false;
      catalog.loaded = true;
      catalog.page = 1;
      catalog.items = getVisibleExtensions().slice(0, Math.max(PAGE_SIZE, state.pageSize));
      catalog.total = getVisibleExtensions().length;
      catalog.hasMore = false;
      catalog.categoryCounts = localCategoryCounts();
      catalog.suggestion = "";
      setHomeError("Some listings did not load", "We could not load listings from the server. Check your connection, then try again. The sample listings below still work.");
    } else if (typeof showToast === "function") {
      showToast("Could not load more extensions. Check your connection, then try again.");
    } else {
      setHomeError("Could not load more extensions", "Check your connection, then try again.");
    }
    render();
    return false;
  }
}

async function ensureExtensionsByIds(ids) {
  if (!serverCatalogAvailable()) return false;
  const wanted = Array.from(new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === "string" && id)));
  const missing = wanted.filter((id) => !EXTENSIONS.some((ext) => ext.id === id));
  if (!missing.length) return false;
  try {
    const data = await apiFetch(`extensions?ids=${encodeURIComponent(missing.slice(0, 100).join(","))}`);
    const merged = mergeCatalogRows(Array.isArray(data.extensions) ? data.extensions : []);
    return merged.changed;
  } catch (error) {
    return false;
  }
}

async function refreshCatalogAfterDataChange() {
  if (serverCatalogAvailable()) await loadCatalog({ reset: true });
  else render();
}

function focusFirstNewCard(index) {
  const cards = grid.querySelectorAll(".ext-card:not(.ext-card--skeleton)");
  const card = cards[index];
  if (!card) return;
  const target = card.querySelector(".ext-link") || card.querySelector("button, a");
  if (target && typeof target.focus === "function") target.focus({ preventScroll: false });
}

async function loadMoreCatalog({ focusNew = false } = {}) {
  if (catalog.loading) return;
  const before = catalog.items.length;
  if (!catalog.server) {
    state.pageSize += PAGE_SIZE;
    render();
    if (focusNew) focusFirstNewCard(before);
    return;
  }
  if (!catalog.hasMore) return;
  if (loadMoreButton) {
    loadMoreButton.disabled = true;
    loadMoreButton.setAttribute("aria-busy", "true");
    loadMoreButton.textContent = "Loading more…";
  }
  const ok = await loadCatalog({ reset: false });
  if (loadMoreButton) {
    loadMoreButton.disabled = false;
    loadMoreButton.removeAttribute("aria-busy");
  }
  if (ok && focusNew) focusFirstNewCard(before);
}

function autoLoadMoreIfNeeded() {
  if (!loadMoreButton || loadMoreButton.hidden || catalog.loading || !catalog.hasMore) return;
  const active = document.activeElement;
  if (active && (grid.contains(active) || loadMoreWrap.contains(active))) return;
  const rect = loadMoreWrap.getBoundingClientRect();
  if (rect.top <= window.innerHeight + 240) loadMoreCatalog({ focusNew: false });
}

function scheduleAutoLoadCheck() {
  if (loadMoreCheckQueued) return;
  loadMoreCheckQueued = true;
  window.requestAnimationFrame(() => {
    loadMoreCheckQueued = false;
    autoLoadMoreIfNeeded();
  });
}

function ensureLoadMore() {
  if (loadMoreWrap || !grid || !grid.parentNode) return loadMoreWrap;
  loadMoreWrap = document.createElement("div");
  loadMoreWrap.className = "load-more-wrap";
  loadMoreWrap.style.cssText = "display:flex;justify-content:center;margin:24px 0 8px;";
  loadMoreButton = document.createElement("button");
  loadMoreButton.id = "loadMore";
  loadMoreButton.type = "button";
  loadMoreButton.className = "btn btn--light";
  loadMoreButton.hidden = true;
  loadMoreButton.addEventListener("click", (event) => {
    loadMoreCatalog({ focusNew: event.detail === 0 });
  });
  loadMoreWrap.appendChild(loadMoreButton);
  grid.insertAdjacentElement("afterend", loadMoreWrap);
  if (typeof IntersectionObserver === "function") {
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      autoLoadMoreIfNeeded();
    }, { rootMargin: "240px 0px" });
    observer.observe(loadMoreWrap);
  }
  if (!loadMoreListenersBound) {
    loadMoreListenersBound = true;
    window.addEventListener("scroll", scheduleAutoLoadCheck, { passive: true });
    window.addEventListener("resize", scheduleAutoLoadCheck);
  }
  return loadMoreWrap;
}

/* Escape text that comes from user submissions before it goes into HTML. */
function esc(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[ch]));
}

function badgeHTML(ext) {
  if (ext.badge === "new") return `<span class="badge badge--new"><i aria-hidden="true"></i>New</span>`;
  if (ext.badge === "pick") return `<span class="badge badge--pick">Editor’s pick</span>`;
  return "";
}

function cardHTML(ext) {
  const isAdded = state.added.has(ext.id);
  const id = esc(ext.id);
  const name = esc(ext.name);
  const desc = esc(ext.desc);
  const addsCount = Math.max(0, Math.floor(Number(ext.adds) || 0));
  return `
    <article class="ext-card" data-ext-id="${id}">
      <div class="ext-top">
        <div class="ext-icon tile--${id}" aria-hidden="true">${icon(ext.icon)}</div>
        ${badgeHTML(ext)}
      </div>
      <div class="ext-title">
        <h3><a class="ext-link" href="#/extension/${id}">${name}</a></h3>
        <span class="verified" title="Verified by TeleForge" aria-label="Verified by TeleForge">${icon("check")}</span>
      </div>
      <p class="ext-desc">${desc}</p>
      <div class="ext-foot">
        <div class="ext-stats">
          ${ext.community
            ? `<span class="ext-rating">${icon("sparkles", "star")}<strong>New</strong></span>
          <span class="stats-dot" aria-hidden="true">·</span>
          <span>${ext.compat && typeof compatChipHTML === "function" ? compatChipHTML(ext.compat) : "Just published"}</span>
          <span class="stats-dot" aria-hidden="true">·</span>
          <span class="ext-adds" data-adds-for="${id}">${addsCount} ${addsCount === 1 ? "add" : "adds"}</span>`
            : `<span class="ext-rating">${icon("star", "star")}<strong>${Number(ext.rating).toFixed(1)}</strong><small>(${esc(ext.reviews)})</small></span>
          <span class="stats-dot" aria-hidden="true">·</span>
          <span class="ext-adds" data-adds-for="${id}">${esc(ext.installsLabel)} adds</span>`}
        </div>
        <div class="ext-actions">
          <button class="ext-more ext-preview" type="button" data-preview="${id}" aria-label="Quick preview ${name}">Preview</button>
          <a class="ext-more" href="#/extension/${id}" aria-label="View details for ${name}">Details ${icon("arrow-right")}</a>
          <button class="add-btn${isAdded ? " is-added" : ""}" type="button" data-add="${id}" data-label-add="Add" data-label-added="Added" aria-pressed="${isAdded}" aria-label="${isAdded ? "Remove" : "Add"} ${name}">
            ${icon(isAdded ? "check" : "plus")}<span>${isAdded ? "Added" : "Add"}</span>
          </button>
        </div>
      </div>
    </article>
  `;
}

function renderChips() {
  const counts = catalog.server && catalog.categoryCounts ? catalog.categoryCounts : localCategoryCounts();
  let chips = categoryChips.querySelectorAll("[data-category]");
  const signature = CATEGORIES.map((cat) => cat.id).join(",");
  if (!chips.length || categoryChips.dataset.signature !== signature) {
    categoryChips.innerHTML = CATEGORIES.map((cat) =>
      `<button class="chip" type="button" data-category="${cat.id}" aria-pressed="false">${cat.label}<span></span></button>`).join("");
    categoryChips.dataset.signature = signature;
    chips = categoryChips.querySelectorAll("[data-category]");
  }
  chips.forEach((chip) => {
    const count = Number(counts[chip.dataset.category]);
    const span = chip.querySelector("span");
    if (span) span.textContent = String(Number.isFinite(count) ? count : 0);
  });
}

function renderActiveFilters() {
  if (!activeFilters) return;
  const chips = [];
  if (state.context !== "all") chips.push({ key: "context", label: `Works in: ${CONTEXT_LABELS[state.context] || state.context}` });
  if (state.minRating > 0) chips.push({ key: "minRating", label: `Rating: ${state.minRating}+` });
  if (state.verified) chips.push({ key: "verified", label: "Verified only" });
  activeFilters.hidden = chips.length === 0;
  activeFilters.innerHTML = chips.map((chip) =>
    `<button class="active-filter-chip" type="button" data-clear-filter="${chip.key}" aria-label="Remove filter: ${esc(chip.label)}">${esc(chip.label)} ${icon("close")}</button>`).join("");
}

function syncControls() {
  categoryChips.querySelectorAll("[data-category]").forEach((chip) => {
    const active = chip.dataset.category === state.category;
    chip.classList.toggle("is-active", active);
    chip.setAttribute("aria-pressed", String(active));
  });
  tabs.forEach((tab) => {
    const active = tab.dataset.tab === state.tab;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-pressed", String(active));
  });
  const extraWrap = $("#extraFilters");
  if (extraWrap) {
    extraWrap.querySelectorAll("[data-context-filter]").forEach((button) => {
      const active = button.dataset.contextFilter === state.context;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    extraWrap.querySelectorAll("[data-rating-filter]").forEach((button) => {
      const active = Math.abs(Number(button.dataset.ratingFilter) - state.minRating) < 0.001;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    extraWrap.querySelectorAll("[data-verified-filter]").forEach((button) => {
      button.classList.toggle("is-active", state.verified);
      button.setAttribute("aria-pressed", String(state.verified));
    });
  }
  searchClear.hidden = searchInput.value.length === 0;
  searchKbd.hidden = searchInput.value.length > 0;
  clearFilters.hidden = filtersAreDefault();
  renderActiveFilters();
}

function suggestLocalCorrection(query) {
  const raw = String(query || "").trim();
  if (!raw) return "";
  if (EXTENSIONS.some((ext) => matchesQuery(ext, raw))) return "";
  const candidates = new Set();
  const addFrom = (text) => queryTokens(text).forEach((word) => { if (word.length >= 3) candidates.add(word); });
  EXTENSIONS.forEach((ext) => {
    addFrom(ext.name);
    addFrom(ext.keywords);
    const category = CATEGORIES.find((cat) => cat.id === ext.category);
    if (category) addFrom(category.label);
  });
  const tokens = raw.split(/\s+/).filter(Boolean);
  const out = [];
  let changed = false;
  for (const tokenRaw of tokens) {
    const token = normalizeSearchText(tokenRaw);
    if (!token || candidates.has(token)) {
      out.push(tokenRaw);
      continue;
    }
    const limit = token.length >= 8 ? 3 : token.length >= 4 ? 2 : 0;
    if (!limit) {
      out.push(tokenRaw);
      continue;
    }
    let best = "";
    let bestScore = Infinity;
    for (const cand of candidates) {
      if (Math.abs(cand.length - token.length) > limit) continue;
      const distance = editDistance(token, cand, limit);
      if (distance > limit) continue;
      let pos = 0;
      for (const ch of cand) {
        if (pos < token.length && ch === token[pos]) pos += 1;
      }
      const subseq = pos === token.length;
      const score = distance + Math.abs(cand.length - token.length) * 0.05 - (subseq ? 0.2 : 0);
      if (score < bestScore || (score === bestScore && cand.localeCompare(best) < 0)) {
        bestScore = score;
        best = cand;
      }
    }
    if (best && best !== token) {
      changed = true;
      out.push(best);
    } else {
      out.push(tokenRaw);
    }
  }
  if (!changed) return "";
  const corrected = out.join(" ");
  return normalizeSearchText(corrected) === normalizeSearchText(raw) ? "" : corrected;
}

function render() {
  if (homeLoading) {
    renderHomeSkeleton();
    return;
  }
  grid.removeAttribute("aria-busy");
  const query = state.query.trim();
  let items;
  let total;
  let hasMore;
  let suggestion = "";
  if (catalog.server) {
    items = catalog.items;
    total = catalog.total;
    hasMore = catalog.hasMore;
    suggestion = catalog.suggestion || "";
  } else {
    const allVisible = getVisibleExtensions();
    const shown = allVisible.slice(0, Math.max(PAGE_SIZE, state.pageSize));
    items = shown;
    total = allVisible.length;
    hasMore = shown.length < allVisible.length;
    suggestion = query && total === 0 ? suggestLocalCorrection(query) : "";
  }
  const visible = items;

  /* Skip rebuilding the card markup when the same cards are already on screen. */
  const signature = visible.map((ext) => `${ext.id}:${state.added.has(ext.id) ? 1 : 0}`).join("|");
  if (signature !== lastGridSignature) {
    lastGridSignature = signature;
    grid.innerHTML = visible.map(cardHTML).join("");
  }
  grid.hidden = visible.length === 0;
  emptyState.hidden = visible.length !== 0;
  if (total > 0) {
    ensureLoadMore();
    if (loadMoreButton) {
      loadMoreButton.hidden = !hasMore;
      loadMoreButton.textContent = `Load more extensions (${visible.length} of ${total})`;
      loadMoreButton.setAttribute("aria-label", `Load more extensions, ${visible.length} of ${total} shown`);
    }
  } else if (loadMoreButton) {
    loadMoreButton.hidden = true;
  }
  if (resultRange) {
    if (visible.length > 0 && total > 0) {
      resultRange.textContent = `Showing ${visible.length} of ${total} extension${total === 1 ? "" : "s"}`;
      resultRange.hidden = false;
    } else {
      resultRange.textContent = "";
      resultRange.hidden = true;
    }
  }
  const hasOtherFilters = state.category !== "all" || state.tab !== "trending" ||
    state.context !== "all" || state.minRating > 0 || state.verified;
  if (emptyTitle) {
    const shown = query.length > 32 ? `${query.slice(0, 32).trim()}…` : query;
    emptyTitle.textContent = query ? `No matches for “${shown}”` : "No tools in this category yet";
  }
  if (emptyIconUse) emptyIconUse.setAttribute("href", query ? "#i-search" : "#i-grid");
  emptyCopy.textContent = query
    ? (hasOtherFilters
      ? "No tools match this search with the current filter. Show all tools to clear the search and filter."
      : "Check the spelling, try a shorter word, or show all extensions to see what is in the store.")
    : "There are no tools in this category yet. Show all tools to keep browsing.";
  if (emptyAction) emptyAction.textContent = query && !hasOtherFilters ? "Clear search" : "Show all tools";
  if (emptyClearSearch) emptyClearSearch.hidden = true;
  if (emptySuggest) {
    if (visible.length === 0 && suggestion) {
      emptySuggest.hidden = false;
      if (emptySuggestTerm) {
        emptySuggestTerm.textContent = suggestion;
        emptySuggestTerm.setAttribute("aria-label", `Search for ${suggestion} instead`);
      }
    } else {
      emptySuggest.hidden = true;
    }
  }
  if (emptyCategories) {
    if (visible.length === 0) {
      const counts = catalog.server && catalog.categoryCounts ? catalog.categoryCounts : localCategoryCounts();
      const nearby = CATEGORIES
        .filter((cat) => cat.id !== "all" && cat.id !== state.category && Number(counts[cat.id]) > 0)
        .sort((a, b) => Number(counts[b.id]) - Number(counts[a.id]))
        .slice(0, 4);
      emptyCategories.hidden = nearby.length === 0;
      emptyCategories.innerHTML = nearby.length
        ? `<span class="empty-categories-label">Try a nearby category</span>${nearby.map((cat) => `<button class="empty-category-btn" type="button" data-nearby-category="${cat.id}">${esc(cat.label)} <span aria-hidden="true">${Number(counts[cat.id])}</span></button>`).join("")}`
        : "";
    } else {
      emptyCategories.hidden = true;
      emptyCategories.innerHTML = "";
    }
  }

  resultCount.textContent = query
    ? `${total} result${total === 1 ? "" : "s"} for “${query}”`
    : `${total} extension${total === 1 ? "" : "s"}`;

  clearFilters.hidden = filtersAreDefault();
  renderChips();
  syncControls();
  saveFilters();
}

function scrollToBrowse() {
  const target = $("#browse");
  if (!target) return;
  if (location.hash !== "#browse") {
    history.replaceState(null, "", "#browse");
  }
  window.__teleforgeHomeHash = "#browse";
  target.scrollIntoView({
    behavior: prefersReducedMotion.matches ? "auto" : "smooth",
    block: "start"
  });
}

function setSearch(value) {
  searchInput.value = value;
  state.query = value;
  syncControls();
  if (suggestState.open) renderSuggest();
}

function applyFiltersChange({ push = false, resetPage = true, scroll = false } = {}) {
  window.clearTimeout(searchRenderTimer);
  searchRenderTimer = 0;
  if (resetPage) state.pageSize = PAGE_SIZE;
  saveFilters();
  syncFiltersToUrl({ push });
  if (scroll) scrollToBrowse();
  return loadCatalog({ reset: resetPage });
}

function resetFilters({ scroll = false, keepQuery = false } = {}) {
  window.clearTimeout(searchRenderTimer);
  searchRenderTimer = 0;
  state.category = "all";
  state.tab = "trending";
  state.context = "all";
  state.minRating = 0;
  state.verified = false;
  if (!keepQuery) setSearch("");
  clearSavedFilters();
  state.pageSize = PAGE_SIZE;
  saveFilters();
  syncFiltersToUrl({ push: false });
  loadCatalog({ reset: true });
  if (scroll) scrollToBrowse();
}

function captureBrowseSnapshot(hash) {
  const hashValue = typeof hash === "string" ? hash : (window.location.hash || "");
  let focusId = lastGridFocusId;
  const active = document.activeElement;
  const activeCard = active && active.closest ? active.closest("#extGrid .ext-card") : null;
  if (activeCard && activeCard.dataset.extId) focusId = activeCard.dataset.extId;
  browseSnapshot = {
    hash: hashValue,
    scrollY: window.scrollY,
    filterKey: currentFilterKey(),
    focusId,
    page: catalog.page,
    pageSize: state.pageSize
  };
  return browseSnapshot;
}

function restoreBrowseSnapshot(targetHash) {
  if (!browseSnapshot) return false;
  const snap = browseSnapshot;
  const target = typeof targetHash === "string" ? targetHash : "";
  if (snap.hash !== target) {
    browseSnapshot = null;
    return false;
  }
  browseSnapshot = null;
  if (snap.filterKey !== currentFilterKey()) return false;
  if (!catalog.server && snap.pageSize) state.pageSize = Math.max(PAGE_SIZE, snap.pageSize);
  render();
  window.requestAnimationFrame(() => {
    window.scrollTo({ top: snap.scrollY, behavior: "instant" });
    if (!snap.focusId) return;
    const card = Array.from(grid.querySelectorAll(".ext-card")).find((el) => el.dataset.extId === snap.focusId);
    const focusTarget = card && (card.querySelector(".ext-link") || card.querySelector("button, a"));
    if (focusTarget) focusTarget.focus({ preventScroll: true });
  });
  return true;
}

function syncBottomBarActive() {
  const bar = document.getElementById("mobileBottomBar");
  const links = {
    home: bar && bar.querySelector("[data-bottom-home]"),
    search: bar && bar.querySelector("[data-bottom-search]"),
    library: bar && bar.querySelector("[data-open-library]"),
    account: bar && bar.querySelector("[data-open-account]")
  };
  const set = (key) => {
    Object.entries(links).forEach(([name, element]) => {
      if (!element) return;
      const active = name === key;
      element.classList.toggle("is-active", active);
      if (active) element.setAttribute("aria-current", name === "home" ? "page" : "true");
      else element.removeAttribute("aria-current");
    });
  };
  const libraryDialogEl = document.getElementById("libraryDialog");
  const accountDialogEl = document.getElementById("accountDialog");
  if (libraryDialogEl && libraryDialogEl.open) return set("library");
  if (accountDialogEl && accountDialogEl.open) return set("account");
  if (document.activeElement === searchInput || suggestState.open) return set("search");
  const homeEl = document.getElementById("homeView");
  if (homeEl && !homeEl.hidden) return set("home");
  return set("");
}

/* ---------- Toast ---------- */
let toastTimer;
let toastUndoHandler = null;
function hideToast() {
  window.clearTimeout(toastTimer);
  toast.classList.remove("is-visible", "has-undo");
  if (toastUndo) toastUndo.hidden = true;
  toastUndoHandler = null;
  try {
    if (typeof toast.hidePopover === "function" && toast.matches(":popover-open")) toast.hidePopover();
  } catch (error) {}
  if (toast.parentElement !== document.body) document.body.appendChild(toast);
}
function showToast(message, options = {}) {
  const undo = typeof options.undo === "function" ? options.undo : null;
  /* A modal dialog makes the page behind it inert. Keep the toast reachable by moving it into that dialog while it is open. */
  const openDialogEl = Array.from(document.querySelectorAll("dialog[open]"))
    .filter((dialog) => !dialog.classList.contains("is-closing"))
    .pop();
  const host = openDialogEl || document.body;
  if (toast.parentElement !== host) host.appendChild(toast);
  toastText.textContent = message;
  toastUndoHandler = undo;
  if (toastUndo) {
    toastUndo.hidden = !undo;
    toastUndo.disabled = false;
  }
  /* Restart the small entrance and tick pop even when a toast is already up. */
  toast.classList.remove("is-visible");
  toast.classList.toggle("has-undo", Boolean(undo));
  try {
    if (typeof toast.showPopover === "function" && !toast.matches(":popover-open")) toast.showPopover();
  } catch (error) {}
  void toast.offsetWidth;
  toast.classList.add("is-visible");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(hideToast, undo ? 6000 : 2600);
  if (undo) {
    window.setTimeout(() => {
      /* If a removed control left focus on the page body, put it on Undo for keyboard users. */
      if (toastUndoHandler === undo && document.activeElement === document.body) {
        toastUndo.focus({ preventScroll: true });
      }
    }, 0);
  }
}
if (toastUndo) {
  toastUndo.addEventListener("click", async () => {
    const handler = toastUndoHandler;
    if (!handler) return;
    hideToast();
    try {
      await handler();
    } catch (error) {}
  });
}

/* ---------- Search suggestions (autocomplete) ---------- */
const searchWrap = $("#heroSearchWrap");
const searchSuggest = $("#searchSuggest");
const RECENT_SEARCH_KEY = "telestore:recentsearches:v1";
const RECENT_SEARCH_OFF_KEY = "telestore:recentsearchesoff:v1";
const RECENT_SEARCH_MAX = 5;
const SUGGEST_PHRASE_LIMIT = 5;
const SUGGEST_EXT_LIMIT = 4;
const suggestState = { open: false, items: [], active: -1 };

/* Recent searches stay in this browser only. The off switch lives next to them, so no settings window is needed. */
function recentSearchesOff() {
  try {
    return localStorage.getItem(RECENT_SEARCH_OFF_KEY) === "1";
  } catch (error) {
    return false;
  }
}

function setRecentSearchesOff(off) {
  try {
    if (off) {
      localStorage.setItem(RECENT_SEARCH_OFF_KEY, "1");
      localStorage.removeItem(RECENT_SEARCH_KEY);
    } else {
      localStorage.removeItem(RECENT_SEARCH_OFF_KEY);
    }
  } catch (error) {}
}

function readRecentSearches() {
  if (recentSearchesOff()) return [];
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_SEARCH_KEY) || "[]");
    return Array.isArray(raw)
      ? raw.filter((item) => typeof item === "string" && item.trim()).slice(0, RECENT_SEARCH_MAX)
      : [];
  } catch (error) {
    return [];
  }
}

function recordRecentSearch(term) {
  const clean = String(term || "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!clean || recentSearchesOff()) return;
  const next = [clean, ...readRecentSearches().filter((item) => item.toLowerCase() !== clean.toLowerCase())].slice(0, RECENT_SEARCH_MAX);
  try {
    localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(next));
  } catch (error) {}
}

function clearRecentSearches() {
  try {
    localStorage.removeItem(RECENT_SEARCH_KEY);
  } catch (error) {}
}

/* Task phrases people type, checked against the live catalogue: a phrase with no matching extension is never shown. */
const SEARCH_SUGGEST_IDEAS = [
  "AI assistant",
  "summarize threads",
  "translate messages",
  "schedule meetings",
  "meeting reminders",
  "team reminders",
  "split bills",
  "split expenses",
  "shared spending",
  "payment requests",
  "design images",
  "group polls",
  "music playlist",
  "travel plans",
  "deploy alerts",
  "pull requests",
  "support tickets"
];
const SEARCH_SUGGEST_STOPWORDS = new Set([
  "about", "after", "again", "also", "and", "any", "are", "because", "been", "before", "but", "can", "could",
  "does", "each", "every", "follow", "for", "from", "get", "has", "have", "helpful", "into", "its", "just", "like",
  "make", "more", "most", "new", "not", "one", "only", "other", "our", "out", "over", "per", "right", "see", "share",
  "should", "some", "such", "than", "that", "the", "their", "them", "then", "there", "these", "they", "thing", "this",
  "those", "through", "too", "under", "use", "very", "via", "want", "way", "well", "what", "when", "where", "which",
  "while", "who", "will", "with", "without", "would", "you", "your"
]);

/* The suggestion index is built once when listings change, so typing does not scan every listing. */
let suggestionIndexCache = null;
let remoteSuggestCache = new Map();
let remoteSuggest = { query: null, data: null };
let suggestFetchTimer = 0;
let suggestFetchSeq = 0;

function invalidateSuggestionIndex() {
  suggestionIndexCache = null;
}

function clearSuggestionCache() {
  remoteSuggestCache.clear();
  remoteSuggest = { query: null, data: null };
}

function buildPhraseList(list) {
  const seen = new Map();
  const add = (phrase) => {
    const clean = String(phrase || "").replace(/\s+/g, " ").trim();
    if (clean.length < 2) return;
    const key = normalizeSearchText(clean);
    if (!seen.has(key)) seen.set(key, clean);
  };
  SEARCH_SUGGEST_IDEAS.forEach(add);
  list.forEach((ext) => {
    add(ext.name);
    const category = CATEGORIES.find((cat) => cat.id === ext.category);
    if (category) add(category.label);
    /* Community listings describe themselves in free text, so only their name and category become suggestions. */
    if (ext.community) return;
    normalizeSearchText(ext.keywords).split(/[^a-z0-9]+/).forEach((word) => {
      if (word.length >= 4 && !SEARCH_SUGGEST_STOPWORDS.has(word)) add(word);
    });
  });
  return Array.from(seen.values());
}

function computePhraseStats(phrase, list) {
  const terms = normalizeSearchText(phrase).split(" ").filter(Boolean);
  let count = 0;
  let installs = 0;
  list.forEach((ext) => {
    if (matchesQuery(ext, terms)) {
      count += 1;
      installs += Number(ext.installs) || 0;
    }
  });
  return { count, installs };
}

function buildSuggestionIndex() {
  const list = EXTENSIONS.slice();
  const phrases = buildPhraseList(list);
  const stats = new Map();
  phrases.forEach((phrase) => stats.set(phrase, computePhraseStats(phrase, list)));
  return {
    list,
    phrases,
    stats,
    names: new Set(list.map((ext) => normalizeSearchText(ext.name)))
  };
}

function getSuggestionIndex() {
  if (!suggestionIndexCache) suggestionIndexCache = buildSuggestionIndex();
  return suggestionIndexCache;
}

function suggestPhrases() {
  return getSuggestionIndex().phrases;
}

const SEARCH_SUGGEST_IDEA_KEYS = new Set(SEARCH_SUGGEST_IDEAS.map(normalizeSearchText));

function phraseStats(phrase) {
  const index = getSuggestionIndex();
  if (index.stats.has(phrase)) return index.stats.get(phrase);
  return computePhraseStats(phrase, index.list);
}

function phraseMatchRank(phrase, query) {
  const text = normalizeSearchText(phrase);
  const q = normalizeSearchText(query);
  if (!q) return -1;
  if (text.startsWith(q)) return 0;
  if ((` ${text}`).includes(` ${q}`)) return 1;
  return -1;
}

function extRelevance(ext, query) {
  const q = normalizeSearchText(query);
  const name = normalizeSearchText(ext.name);
  if (name === q) return 0;
  if (name.startsWith(q)) return 1;
  if (name.includes(` ${q}`)) return 2;
  if (name.includes(q)) return 3;
  const keywords = normalizeSearchText(ext.keywords);
  if ((` ${keywords}`).includes(` ${q}`)) return 4;
  return 5;
}

function suggestHighlight(text, query) {
  const raw = String(text || "");
  const q = normalizeSearchText(query);
  if (!q) return esc(raw);
  const lower = raw.toLowerCase();
  let start = lower.indexOf(q);
  let length = q.length;
  if (start < 0) {
    q.split(" ").forEach((token) => {
      if (start >= 0) return;
      const at = lower.indexOf(token);
      if (at >= 0 && (at === 0 || lower[at - 1] === " ")) {
        start = at;
        length = token.length;
      }
    });
  }
  if (start < 0) return esc(raw);
  return `${esc(raw.slice(0, start))}<mark>${esc(raw.slice(start, start + length))}</mark>${esc(raw.slice(start + length))}`;
}

/* ---------- Store commands (settings and help in the same search box) ---------- */
function triggerControl(selector) {
  const control = document.querySelector(selector);
  if (!control) return false;
  control.click();
  return true;
}
const STORE_COMMANDS = [
  {
    id: "settings",
    label: "Open settings",
    meta: "Backup, shortcuts, and theme",
    keywords: "settings preferences options theme dark light shortcuts backup sync",
    icon: "bolt",
    kind: "Settings",
    run() {
      if (triggerControl("[data-open-backup]")) return;
      if (typeof openBackupDialog === "function") openBackupDialog();
    }
  },
  {
    id: "help",
    label: "Open help and troubleshooting",
    meta: "FAQ, setup help, and service status",
    keywords: "help faq support troubleshooting problem status outage setup wizard",
    icon: "headphones",
    kind: "Help",
    run() { triggerControl("[data-open-troubleshoot]"); }
  },
  {
    id: "theme",
    label: "Switch light or dark theme",
    meta: "Change how the store looks",
    keywords: "theme light dark mode appearance settings",
    icon: "moon",
    kind: "Settings",
    run() { triggerControl("#themeToggle"); }
  },
  {
    id: "account",
    label: "Open account",
    meta: "Sign in, password, and sessions",
    keywords: "account sign in login profile password sessions",
    icon: "user",
    kind: "Account",
    run() { triggerControl("[data-open-account]"); }
  },
  {
    id: "library",
    label: "Open My extensions",
    meta: "Saved tools and submissions",
    keywords: "library saved added my extensions submissions",
    icon: "grid",
    kind: "Tools",
    run() { triggerControl("[data-open-library]"); }
  },
  {
    id: "status",
    label: "Check service status",
    meta: "See if TeleForge services are up",
    keywords: "status service health outage down help",
    icon: "clock",
    kind: "Help",
    run() { triggerControl("[data-open-status]"); }
  },
  {
    id: "builder",
    label: "Submit an extension",
    meta: "Open the builder form",
    keywords: "submit builder publish developer extension form",
    icon: "plus",
    kind: "Tools",
    run() { triggerControl("[data-open-builder]"); }
  }
];

function buildCommandRows(query) {
  const q = normalizeSearchText(query);
  const list = q
    ? STORE_COMMANDS.filter((command) => {
      const haystack = normalizeSearchText(`${command.label} ${command.meta} ${command.keywords}`);
      return q.split(" ").filter(Boolean).every((term) => haystack.includes(term));
    }).slice(0, 4)
    : STORE_COMMANDS.filter((command) => ["settings", "help", "account"].includes(command.id));
  return list.map((command) => ({
    type: "command",
    commandId: command.id,
    command,
    icon: command.icon,
    label: command.label,
    meta: command.meta,
    kind: command.kind
  }));
}

function suggestRowHTML(row, index, query) {
  const isExtension = row.type === "extension";
  const isCommand = row.type === "command";
  const iconName = isExtension ? row.icon : isCommand ? (row.icon || "bolt") : row.type === "recent" ? "clock" : "search";
  const glyph = isExtension
    ? `<span class="ext-icon ext-icon--xs search-suggest-icon tile--${esc(row.extId || "")}" aria-hidden="true">${icon(iconName)}</span>`
    : `<span class="search-suggest-glyph${isCommand ? " search-suggest-glyph--command" : ""}" aria-hidden="true">${icon(iconName)}</span>`;
  const kind = isExtension ? "Extension" : isCommand ? (row.kind || "Action") : row.type === "recent" ? "Recent" : "Search";
  return `<div class="search-suggest-row" role="option" id="search-suggest-${index}" data-suggest-index="${index}" aria-selected="false">
    ${glyph}
    <span class="search-suggest-copy">
      <span class="search-suggest-label">${suggestHighlight(row.label, query)}</span>
      <span class="search-suggest-meta">${esc(row.meta)}</span>
    </span>
    <span class="search-suggest-kind">${kind}</span>
  </div>`;
}

function extensionSuggestionRow(ext) {
  const category = CATEGORIES.find((cat) => cat.id === ext.category);
  const label = category ? category.label : ext.category;
  return {
    type: "extension",
    extId: ext.id,
    ext,
    icon: ext.icon || "sparkles",
    label: ext.name,
    meta: ext.community ? `${label} · Community listing` : `${label} · ${ext.installsLabel} adds`
  };
}

function buildSuggestions(query, remote = null) {
  const raw = String(query || "").trim();
  const q = normalizeSearchText(raw);
  const recent = readRecentSearches();
  const groups = [];
  const commandRows = buildCommandRows(q);
  const remoteData = remote && typeof remote === "object" ? remote : null;
  if (commandRows.length) {
    groups.push({
      id: "commands",
      label: q ? "Settings and help" : "Quick actions",
      rows: commandRows
    });
  }

  if (!q) {
    if (recentSearchesOff()) {
      groups.push({
        id: "recent-off",
        label: "Recent searches",
        toggle: "on",
        note: "Recent searches are off. Searches you run are not saved in this browser.",
        rows: []
      });
    } else {
      /* The header stays so both controls (Clear and Turn off) are always in the list. */
      groups.push({
        id: "recent",
        label: "Recent searches",
        toggle: "off",
        clearable: recent.length > 0,
        note: recent.length ? "" : "No recent searches yet. Searches you run show up here, in this browser only.",
        rows: recent.map((term) => ({ type: "recent", label: term, meta: "Search again", phrase: term }))
      });
    }
    const recentKeys = new Set(recent.map(normalizeSearchText));
    const names = new Set(EXTENSIONS.map((ext) => normalizeSearchText(ext.name)));
    let sourceRows;
    if (remoteData && Array.isArray(remoteData.phrases) && remoteData.phrases.length) {
      sourceRows = remoteData.phrases.map((row) => ({
        phrase: row.phrase,
        count: Number(row.count) || 0,
        installs: Number(row.installs) || 0,
        idea: SEARCH_SUGGEST_IDEA_KEYS.has(normalizeSearchText(row.phrase)) ? 1 : 0
      }));
    } else {
      sourceRows = suggestPhrases().map((phrase) => ({
        phrase,
        idea: SEARCH_SUGGEST_IDEA_KEYS.has(normalizeSearchText(phrase)) ? 1 : 0,
        ...phraseStats(phrase)
      }));
    }
    const popular = sourceRows
      .filter((row) => row.count > 0 && !recentKeys.has(normalizeSearchText(row.phrase)) && !names.has(normalizeSearchText(row.phrase)))
      .sort((a, b) => b.idea - a.idea || b.count - a.count || b.installs - a.installs || a.phrase.localeCompare(b.phrase))
      .slice(0, 5)
      .map((row) => ({ type: "phrase", label: row.phrase, meta: `${row.count} extension${row.count === 1 ? "" : "s"}`, phrase: row.phrase }));
    if (popular.length) groups.push({ id: "popular", label: "Recommended searches", rows: popular });
    return { groups, query: "" };
  }

  let extMatches;
  if (remoteData && Array.isArray(remoteData.extensions)) {
    extMatches = mergeCatalogRows(remoteData.extensions).items.slice(0, SUGGEST_EXT_LIMIT).map(extensionSuggestionRow);
  } else {
    const terms = q.split(" ").filter(Boolean);
    extMatches = EXTENSIONS
      .filter((ext) => matchesQuery(ext, terms))
      .map((ext) => ({ ext, rank: extRelevance(ext, q) }))
      .sort((a, b) => a.rank - b.rank || (Number(b.ext.rating) || 0) - (Number(a.ext.rating) || 0) || (Number(b.ext.installs) || 0) - (Number(a.ext.installs) || 0) || a.ext.name.localeCompare(b.ext.name))
      .slice(0, SUGGEST_EXT_LIMIT)
      .map(({ ext }) => extensionSuggestionRow(ext));
  }

  let phraseRows;
  if (remoteData && Array.isArray(remoteData.phrases)) {
    phraseRows = remoteData.phrases
      .filter((row) => row && row.phrase && Number(row.count) > 0)
      .slice(0, SUGGEST_PHRASE_LIMIT)
      .map((row) => ({
        type: "phrase",
        label: row.phrase,
        meta: `${Number(row.count)} extension${Number(row.count) === 1 ? "" : "s"}`,
        phrase: row.phrase
      }));
  } else {
    const shownNames = new Set(extMatches.map((row) => normalizeSearchText(row.label)));
    const ranked = [];
    const seenPhrases = new Set();
    suggestPhrases().forEach((phrase) => {
      const key = normalizeSearchText(phrase);
      if (seenPhrases.has(key) || shownNames.has(key)) return;
      const rank = phraseMatchRank(phrase, q);
      if (rank < 0) return;
      const stats = phraseStats(phrase);
      if (!stats.count) return;
      seenPhrases.add(key);
      ranked.push({ phrase, rank, idea: SEARCH_SUGGEST_IDEA_KEYS.has(key) ? 1 : 0, ...stats });
    });
    ranked.sort((a, b) => a.rank - b.rank || b.idea - a.idea || b.count - a.count || b.installs - a.installs || a.phrase.length - b.phrase.length || a.phrase.localeCompare(b.phrase));
    phraseRows = ranked.slice(0, SUGGEST_PHRASE_LIMIT).map((row) => ({
      type: "phrase",
      label: row.phrase,
      meta: `${row.count} extension${row.count === 1 ? "" : "s"}`,
      phrase: row.phrase
    }));
  }

  if (phraseRows.length) groups.push({ id: "searches", label: "Suggested searches", rows: phraseRows });
  if (extMatches.length) groups.push({ id: "extensions", label: "Extensions", rows: extMatches });
  return { groups, query: raw };
}

function remoteSuggestKey(query) {
  return `${catalog.catalogVersion}|${query}`;
}

function getCachedRemoteSuggestions(query) {
  return remoteSuggestCache.get(remoteSuggestKey(query)) || null;
}

function scheduleSuggestFetch() {
  window.clearTimeout(suggestFetchTimer);
  const query = searchInput.value.trim();
  const seq = ++suggestFetchSeq;
  const cached = getCachedRemoteSuggestions(query);
  if (cached) {
    remoteSuggest = { query, data: cached };
    renderSuggest({ preserveActive: true });
    return;
  }
  if (!serverCatalogAvailable()) return;
  suggestFetchTimer = window.setTimeout(async () => {
    if (!suggestState.open) return;
    try {
      const data = await apiFetch(`search/suggestions?q=${encodeURIComponent(query)}`);
      if (seq !== suggestFetchSeq || !suggestState.open || searchInput.value.trim() !== query) return;
      if (data && data.catalogVersion && data.catalogVersion !== catalog.catalogVersion) {
        const changedVersion = Boolean(catalog.catalogVersion);
        catalog.catalogVersion = data.catalogVersion;
        invalidateSuggestionIndex();
        if (changedVersion) remoteSuggestCache.clear();
      }
      remoteSuggestCache.set(remoteSuggestKey(query), data);
      remoteSuggest = { query, data };
      renderSuggest({ preserveActive: true });
    } catch (error) { /* Keep the local suggestions. */ }
  }, 160);
}

/* The list is fixed to the viewport and placed under the search box, so the hero's overflow clip never cuts it off. */
function positionSuggest() {
  if (!searchSuggest || !suggestState.open) return;
  const rect = heroSearch.getBoundingClientRect();
  const gutter = 8;
  const width = Math.max(200, Math.min(rect.width, window.innerWidth - gutter * 2));
  const left = Math.max(gutter, Math.min(rect.left, window.innerWidth - width - gutter));
  const top = rect.bottom + gutter;
  const room = window.innerHeight - top - gutter - 4;
  searchSuggest.style.left = `${Math.round(left)}px`;
  searchSuggest.style.top = `${Math.round(top)}px`;
  searchSuggest.style.width = `${Math.round(width)}px`;
  searchSuggest.style.maxHeight = `${Math.max(140, Math.min(430, room))}px`;
}

function renderSuggest(options = {}) {
  if (!searchSuggest || !suggestState.open) return;
  const query = searchInput.value.trim();
  const remote = remoteSuggest && remoteSuggest.query === query ? remoteSuggest.data : null;
  const data = buildSuggestions(query, remote);
  const rows = [];
  let html = "";
  data.groups.forEach((group) => {
    let actions = "";
    if (group.toggle) {
      actions = `<span class="search-suggest-head-actions">
        ${group.clearable ? `<button class="search-suggest-clear" type="button" tabindex="-1" data-suggest-clear-recent>Clear</button>` : ""}
        <button class="search-suggest-clear" type="button" tabindex="-1" data-suggest-toggle-recent>${group.toggle === "off" ? "Turn off" : "Turn on"}</button>
      </span>`;
    }
    html += `<div class="search-suggest-head" role="presentation"><span>${esc(group.label)}</span>${actions}</div>`;
    if (group.note) html += `<p class="search-suggest-note">${icon(group.id === "recent-off" ? "clock" : "search")}<span>${esc(group.note)}</span></p>`;
    group.rows.forEach((row) => {
      const index = rows.length;
      rows.push(row);
      html += suggestRowHTML(row, index, query);
    });
  });
  if (!rows.length) {
    html = query
      ? `<p class="search-suggest-empty">${icon("search")}<span>No suggestions for “${esc(query)}”. Try a shorter word, or press Enter to search.</span></p>`
      : `<p class="search-suggest-empty">${icon("search")}<span>Start typing a tool, setting, or help topic. Try “Lingo”, “settings”, or “help”.</span></p>`;
  } else if (query) {
    html += `<p class="search-suggest-hint" role="presentation">Press Enter to see all results for “${esc(query)}”</p>`;
  }
  const previousActive = options.preserveActive ? suggestState.active : -1;
  suggestState.items = rows;
  suggestState.active = previousActive >= 0 && previousActive < rows.length ? previousActive : -1;
  searchSuggest.innerHTML = html;
  searchSuggest.hidden = false;
  if (!options.preserveActive) searchSuggest.scrollTop = 0;
  positionSuggest();
  searchInput.setAttribute("aria-expanded", "true");
  if (suggestState.active >= 0) setSuggestActive(suggestState.active);
  else searchInput.removeAttribute("aria-activedescendant");
}

function setSuggestActive(index) {
  if (!searchSuggest) return;
  const options = $$("#searchSuggest [role='option']");
  suggestState.active = index;
  options.forEach((option, i) => {
    const on = i === index;
    option.classList.toggle("is-active", on);
    option.setAttribute("aria-selected", String(on));
    if (on) {
      const top = option.offsetTop;
      const bottom = top + option.offsetHeight;
      if (top < searchSuggest.scrollTop) searchSuggest.scrollTop = Math.max(0, top - 6);
      else if (bottom > searchSuggest.scrollTop + searchSuggest.clientHeight) searchSuggest.scrollTop = bottom - searchSuggest.clientHeight + 6;
    }
  });
  if (index >= 0 && options[index]) searchInput.setAttribute("aria-activedescendant", options[index].id);
  else searchInput.removeAttribute("aria-activedescendant");
}

function openSuggest() {
  if (!searchSuggest) return;
  suggestState.open = true;
  renderSuggest();
  scheduleSuggestFetch();
  syncBottomBarActive();
}

function closeSuggest() {
  if (!searchSuggest) return;
  window.clearTimeout(suggestFetchTimer);
  suggestFetchSeq += 1;
  suggestState.open = false;
  suggestState.active = -1;
  suggestState.items = [];
  searchSuggest.hidden = true;
  searchSuggest.innerHTML = "";
  searchInput.setAttribute("aria-expanded", "false");
  searchInput.removeAttribute("aria-activedescendant");
  syncBottomBarActive();
}

/* Run a suggested search: fill the box, show the results, remember the term, and close the list. */
function runSuggestedSearch(term) {
  const clean = String(term || "").replace(/\s+/g, " ").trim();
  if (!clean) return;
  closeSuggest();
  state.category = "all";
  state.context = "all";
  state.minRating = 0;
  state.verified = false;
  searchInput.value = clean;
  state.query = clean;
  syncControls();
  applyFiltersChange({ push: true, resetPage: true });
  recordRecentSearch(clean);
  scrollToBrowse();
  searchInput.blur();
}

function pickSuggestion(index) {
  const row = suggestState.items[index];
  if (!row) return;
  if (row.type === "command") {
    closeSuggest();
    searchInput.blur();
    if (row.command && typeof row.command.run === "function") row.command.run();
    return;
  }
  if (row.type === "extension") {
    closeSuggest();
    searchInput.blur();
    location.hash = `#/extension/${row.extId}`;
    return;
  }
  runSuggestedSearch(row.phrase || row.label);
}

/* ---------- Search ---------- */
let searchRenderTimer = 0;
function scheduleSearchRender() {
  window.clearTimeout(searchRenderTimer);
  searchRenderTimer = window.setTimeout(() => {
    searchRenderTimer = 0;
    applyFiltersChange({ push: false, resetPage: true });
  }, 180);
}
searchInput.addEventListener("input", () => {
  state.query = searchInput.value;
  syncControls();
  if (document.activeElement === searchInput) openSuggest();
  scheduleSearchRender();
});

searchInput.addEventListener("focus", () => {
  openSuggest();
  syncBottomBarActive();
});

searchInput.addEventListener("blur", () => {
  window.setTimeout(() => {
    if (document.activeElement !== searchInput) closeSuggest();
    syncBottomBarActive();
  }, 0);
});

heroSearch.addEventListener("submit", (event) => {
  event.preventDefault();
  window.clearTimeout(searchRenderTimer);
  searchRenderTimer = 0;
  closeSuggest();
  state.query = searchInput.value.trim();
  state.category = "all";
  applyFiltersChange({ push: true, resetPage: true });
  if (state.query) {
    recordRecentSearch(state.query);
    searchInput.blur();
  }
  scrollToBrowse();
});

if (searchSuggest) {
  /* Keep focus in the search box while a suggestion is picked, so a click acts like a tap on the option. */
  searchSuggest.addEventListener("mousedown", (event) => {
    event.preventDefault();
  });
  searchSuggest.addEventListener("click", (event) => {
    if (event.target.closest("[data-suggest-clear-recent]")) {
      clearRecentSearches();
      renderSuggest();
      showToast("Recent searches cleared from this browser.");
      return;
    }
    if (event.target.closest("[data-suggest-toggle-recent]")) {
      const turnOff = !recentSearchesOff();
      setRecentSearchesOff(turnOff);
      renderSuggest();
      showToast(turnOff ? "Recent searches turned off." : "Recent searches turned on.");
      return;
    }
    const option = event.target.closest("[role='option']");
    if (!option) return;
    pickSuggestion(Number(option.dataset.suggestIndex));
  });
  searchSuggest.addEventListener("mouseover", (event) => {
    const option = event.target.closest("[role='option']");
    if (!option) return;
    const index = Number(option.dataset.suggestIndex);
    if (index !== suggestState.active) setSuggestActive(index);
  });
  document.addEventListener("pointerdown", (event) => {
    if (!suggestState.open) return;
    if (searchWrap && searchWrap.contains(event.target)) return;
    if (searchSuggest.contains(event.target)) return;
    closeSuggest();
  });
  window.addEventListener("scroll", positionSuggest, { passive: true });
  window.addEventListener("resize", positionSuggest);
  if (window.visualViewport) window.visualViewport.addEventListener("resize", positionSuggest);
}

searchClear.addEventListener("click", () => {
  window.clearTimeout(searchRenderTimer);
  searchRenderTimer = 0;
  setSearch("");
  applyFiltersChange({ push: false, resetPage: true });
  searchInput.focus();
});

searchInput.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    if (!searchSuggest) return;
    event.preventDefault();
    if (!suggestState.open) openSuggest();
    const count = suggestState.items.length;
    if (!count) return;
    if (event.key === "ArrowDown") setSuggestActive(suggestState.active >= count - 1 ? 0 : suggestState.active + 1);
    else setSuggestActive(suggestState.active <= 0 ? count - 1 : suggestState.active - 1);
    return;
  }
  if (event.key === "Enter" && suggestState.open && suggestState.active >= 0) {
    event.preventDefault();
    pickSuggestion(suggestState.active);
    return;
  }
  if (event.key === "Tab" && suggestState.open) {
    closeSuggest();
    return;
  }
  if (event.key === "Escape") {
    if (suggestState.open) {
      event.preventDefault();
      closeSuggest();
      return;
    }
    if (searchInput.value) {
      event.preventDefault();
      window.clearTimeout(searchRenderTimer);
      searchRenderTimer = 0;
      setSearch("");
      applyFiltersChange({ push: false, resetPage: true });
    }
  }
});

document.addEventListener("keydown", (event) => {
  const target = event.target;
  const isTyping = target instanceof HTMLElement && (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
  if (event.key === "/" && !isTyping && !document.querySelector("dialog[open]")) {
    event.preventDefault();
    searchInput.focus();
    searchInput.select();
  }
  if (event.key === "Escape" && !mobileNav.hidden) {
    closeMobileNav();
    menuToggle.focus();
  }
});

/* ---------- Trending searches ---------- */
$$(".trend-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    const term = chip.dataset.trend || "";
    state.category = "all";
    setSearch(term);
    applyFiltersChange({ push: true, resetPage: true });
    recordRecentSearch(term);
    closeSuggest();
    scrollToBrowse();
  });
});

/* ---------- Category chips ---------- */
categoryChips.addEventListener("click", (event) => {
  const chip = event.target.closest("[data-category]");
  if (!chip) return;
  state.category = chip.dataset.category;
  applyFiltersChange({ push: true, resetPage: true });
});

/* ---------- Sort tabs ---------- */
tabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    state.tab = tab.dataset.tab;
    applyFiltersChange({ push: true, resetPage: true });
  });
});

/* ---------- Extra filters ---------- */
const extraFilterRow = $("#extraFilters");
if (extraFilterRow) {
  extraFilterRow.addEventListener("click", (event) => {
    const contextBtn = event.target.closest("[data-context-filter]");
    if (contextBtn) {
      state.context = contextBtn.dataset.contextFilter;
      applyFiltersChange({ push: true, resetPage: true });
      return;
    }
    const ratingBtn = event.target.closest("[data-rating-filter]");
    if (ratingBtn) {
      state.minRating = Number(ratingBtn.dataset.ratingFilter) || 0;
      applyFiltersChange({ push: true, resetPage: true });
      return;
    }
    const verifiedBtn = event.target.closest("[data-verified-filter]");
    if (verifiedBtn) {
      state.verified = !state.verified;
      applyFiltersChange({ push: true, resetPage: true });
    }
  });
}
if (activeFilters) {
  activeFilters.addEventListener("click", (event) => {
    const clearBtn = event.target.closest("[data-clear-filter]");
    if (!clearBtn) return;
    if (clearBtn.dataset.clearFilter === "context") state.context = "all";
    else if (clearBtn.dataset.clearFilter === "minRating") state.minRating = 0;
    else if (clearBtn.dataset.clearFilter === "verified") state.verified = false;
    applyFiltersChange({ push: true, resetPage: true });
  });
}

/* ---------- Add / remove (saved state and Telegram handoff live in features.js) ---------- */
grid.addEventListener("click", (event) => {
  const button = event.target.closest("[data-add]");
  if (!button) return;
  const id = button.dataset.add;
  if (!EXTENSIONS.some((item) => item.id === id)) return;
  toggleAdd(id);
});

/* ---------- First-visit guide ---------- */
const GUIDE_KEY = "telestore:guide:v1";
function guideDismissed() {
  try {
    return localStorage.getItem(GUIDE_KEY) === "1";
  } catch (error) {
    return false;
  }
}
function initGuide() {
  if (!guidePanel) return;
  if (guideDismissed()) {
    guidePanel.hidden = true;
    return;
  }
  guidePanel.hidden = false;
  if (guideSkip) {
    guideSkip.addEventListener("click", () => {
      try {
        localStorage.setItem(GUIDE_KEY, "1");
      } catch (error) {}
      guidePanel.hidden = true;
      if (searchInput) searchInput.focus({ preventScroll: true });
      showToast("Guide hidden. You can open the search to start.");
    });
  }
}

/* ---------- Quick preview card ---------- */
let previewExtId = "";
let previewSeq = 0;
const PREVIEW_FALLBACK_PERMISSIONS = [
  { label: "Read the messages you send it", kind: "Read", why: "Uses the commands and messages you send to the tool." },
  { label: "Send replies in the chat", kind: "Write", why: "Posts answers in the chat where you add it." }
];

function quickPreviewWorksIn(detail, ext, installInfo) {
  if (detail && Array.isArray(detail.worksIn) && detail.worksIn.length) return detail.worksIn;
  if (installInfo && installInfo.compatibility && Array.isArray(installInfo.compatibility.worksIn) && installInfo.compatibility.worksIn.length) {
    return installInfo.compatibility.worksIn;
  }
  if (ext && Array.isArray(ext.worksIn) && ext.worksIn.length) return ext.worksIn;
  return ["Chats"];
}

function quickPreviewPermissionsHTML(permissions) {
  const list = Array.isArray(permissions) && permissions.length ? permissions : PREVIEW_FALLBACK_PERMISSIONS;
  return list.map((item) => {
    const label = item.label || item.why || item.id || "Permission";
    const kind = item.kind || (item.id === "groups" ? "Access" : "");
    const note = item.why || item.data || "";
    return `<li class="quick-preview-perm">
      <div><strong>${esc(label)}</strong>${kind ? `<span class="quick-preview-perm-kind">${esc(kind)}</span>` : ""}</div>
      ${note ? `<p>${esc(note)}</p>` : ""}
    </li>`;
  }).join("");
}

function updateQuickPreviewInstall() {
  if (!previewInstallBtn || !previewExtId) return;
  const added = state.added.has(previewExtId);
  previewInstallBtn.textContent = added ? "Added to My extensions" : "Add to Telegram";
  previewInstallBtn.classList.toggle("is-added", added);
  previewInstallBtn.setAttribute("aria-pressed", String(added));
}

async function openQuickPreview(id) {
  const ext = EXTENSIONS.find((item) => item.id === id);
  if (!ext || !previewDialog) return;
  previewExtId = id;
  const seq = ++previewSeq;
  previewTitle.textContent = ext.name;
  previewPitch.textContent = ext.desc || "";
  previewIcon.className = `ext-icon quick-preview-icon tile--${id}`;
  previewIcon.innerHTML = icon(ext.icon || "sparkles");
  previewWorksIn.textContent = Array.isArray(ext.worksIn) && ext.worksIn.length ? ext.worksIn.join(" · ") : "Chats";
  previewPermissions.innerHTML = `<li class="quick-preview-perm"><p>Loading permissions…</p></li>`;
  previewDetailsLink.href = `#/extension/${encodeURIComponent(id)}`;
  updateQuickPreviewInstall();
  if (!previewDialog.open) previewDialog.showModal();

  let detail = null;
  if (typeof DETAILS !== "undefined") detail = DETAILS[id] || null;
  if (!detail && !ext.community) {
    try {
      if (typeof loadDataScript === "function") await loadDataScript("detail");
      if (typeof DETAILS !== "undefined") detail = DETAILS[id] || null;
    } catch (error) {}
  }
  let installInfo = null;
  if (!detail && ext.community && typeof apiFetch === "function") {
    try {
      installInfo = await apiFetch(`extensions/${encodeURIComponent(id)}/install`);
    } catch (error) {
      installInfo = null;
    }
  }
  if (seq !== previewSeq) return;
  const worksIn = quickPreviewWorksIn(detail, ext, installInfo);
  previewWorksIn.textContent = worksIn.join(" · ");
  const permissions = detail && Array.isArray(detail.permissions) && detail.permissions.length
    ? detail.permissions
    : (ext.community && installInfo && Array.isArray(installInfo.permissions) ? installInfo.permissions : []);
  previewPermissions.innerHTML = quickPreviewPermissionsHTML(permissions);
  updateQuickPreviewInstall();
}

document.addEventListener("click", (event) => {
  const previewBtn = event.target.closest("[data-preview]");
  if (previewBtn) {
    event.preventDefault();
    openQuickPreview(previewBtn.dataset.preview);
    return;
  }
  if (event.target.closest("[data-preview-close]")) {
    if (previewDialog && previewDialog.open) previewDialog.close();
    return;
  }
  if (event.target === previewDialog) {
    previewDialog.close();
    return;
  }
  if (event.target.closest("#previewDetailsLink")) {
    if (previewDialog && previewDialog.open) previewDialog.close();
    return;
  }
  if (event.target.closest("#previewInstallBtn") && previewExtId) {
    const id = previewExtId;
    if (previewDialog && previewDialog.open) previewDialog.close();
    if (typeof toggleAdd === "function") toggleAdd(id);
  }
});

/* ---------- Phone bottom bar search ---------- */
$$("[data-bottom-search]").forEach((button) => {
  button.addEventListener("click", () => {
    if (suggestState.open) closeSuggest();
    const focusSearch = () => {
      if (!searchInput) return;
      if (heroSearch) heroSearch.scrollIntoView({ behavior: prefersReducedMotion.matches ? "auto" : "smooth", block: "center" });
      searchInput.focus({ preventScroll: true });
      searchInput.select();
    };
    if (homeView && homeView.hidden) {
      location.hash = "#browse";
      window.setTimeout(focusSearch, 120);
      return;
    }
    focusSearch();
  });
});

/* ---------- Reset buttons ---------- */
clearFilters.addEventListener("click", () => resetFilters());

$$("[data-reset-filters]").forEach((button) => {
  button.addEventListener("click", () => {
    const refocusSearch = button.id === "emptyAction" && state.query.trim().length > 0 && filtersAreDefault();
    resetFilters({ scroll: true });
    if (refocusSearch) searchInput.focus({ preventScroll: true });
  });
});

if (emptyClearSearch) {
  emptyClearSearch.addEventListener("click", () => {
    window.clearTimeout(searchRenderTimer);
    searchRenderTimer = 0;
    setSearch("");
    applyFiltersChange({ push: false, resetPage: true });
    searchInput.focus({ preventScroll: true });
  });
}

if (emptySuggestTerm) {
  emptySuggestTerm.addEventListener("click", () => {
    runSuggestedSearch(emptySuggestTerm.textContent || "");
  });
}

if (emptyCategories) {
  emptyCategories.addEventListener("click", (event) => {
    const button = event.target.closest("[data-nearby-category]");
    if (!button) return;
    state.category = button.dataset.nearbyCategory;
    setSearch("");
    applyFiltersChange({ push: true, resetPage: true });
  });
}

/* ---------- Announcement + footer shortcuts ---------- */
$$("[data-tab-link]").forEach((link) => {
  link.addEventListener("click", () => {
    state.tab = link.dataset.tabLink;
    state.category = "all";
    state.context = "all";
    state.minRating = 0;
    state.verified = false;
    setSearch("");
    applyFiltersChange({ push: false, resetPage: true });
  });
});

$$("[data-cat-link]").forEach((link) => {
  link.addEventListener("click", () => {
    state.category = link.dataset.catLink;
    state.context = "all";
    state.minRating = 0;
    state.verified = false;
    setSearch("");
    if (state.tab === "new") state.tab = "trending";
    applyFiltersChange({ push: false, resetPage: true });
  });
});

/* ---------- Header ---------- */
let mobileNavCloseTimer;

function closeMobileNav() {
  siteHeader.classList.remove("nav-open");
  menuToggle.setAttribute("aria-expanded", "false");
  menuToggle.setAttribute("aria-label", "Open menu");
  window.clearTimeout(mobileNavCloseTimer);
  if (mobileNav.hidden) return;
  const finish = () => {
    mobileNav.classList.remove("is-closing");
    if (siteHeader.classList.contains("nav-open")) return;
    mobileNav.hidden = true;
  };
  /* With reduced motion the menu hides at once. */
  if (prefersReducedMotion && prefersReducedMotion.matches) {
    finish();
    return;
  }
  mobileNav.classList.add("is-closing");
  mobileNavCloseTimer = window.setTimeout(finish, 170);
}

function openMobileNav() {
  window.clearTimeout(mobileNavCloseTimer);
  mobileNav.classList.remove("is-closing");
  mobileNav.hidden = false;
  siteHeader.classList.add("nav-open");
  menuToggle.setAttribute("aria-expanded", "true");
  menuToggle.setAttribute("aria-label", "Close menu");
}

menuToggle.addEventListener("click", () => {
  if (mobileNav.hidden) openMobileNav();
  else closeMobileNav();
});

mobileNav.querySelectorAll("a, button").forEach((item) => {
  item.addEventListener("click", closeMobileNav);
});

let headerScrolled = false;
const onScroll = () => {
  const scrolled = window.scrollY > 8;
  /* Fill the thin bar under the header as the page scrolls. */
  const max = document.documentElement.scrollHeight - window.innerHeight;
  const progress = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
  siteHeader.style.setProperty("--scroll-progress", progress.toFixed(4));
  if (scrolled === headerScrolled) return;
  headerScrolled = scrolled;
  siteHeader.classList.toggle("is-scrolled", scrolled);
};
window.addEventListener("scroll", onScroll, { passive: true });
onScroll();

window.addEventListener("resize", () => {
  if (window.innerWidth > 900 && !mobileNav.hidden) closeMobileNav();
  onScroll();
});

/* ---------- Reactive feedback: card spotlight and button ripple ---------- */
let spotCard = null;
let spotFrame = 0;
let spotX = 0;
let spotY = 0;

function applySpotlight() {
  spotFrame = 0;
  if (!spotCard) return;
  const rect = spotCard.getBoundingClientRect();
  spotCard.style.setProperty("--mx", `${Math.round(spotX - rect.left)}px`);
  spotCard.style.setProperty("--my", `${Math.round(spotY - rect.top)}px`);
}

document.addEventListener("pointermove", (event) => {
  if (event.pointerType === "touch" || prefersReducedMotion.matches) return;
  const card = event.target instanceof Element
    ? event.target.closest(".ext-card:not(.ext-card--skeleton), .preset-card:not(.preset-card--skeleton)")
    : null;
  if (card !== spotCard) {
    if (spotCard) {
      spotCard.style.removeProperty("--mx");
      spotCard.style.removeProperty("--my");
    }
    spotCard = card;
  }
  if (!card) return;
  spotX = event.clientX;
  spotY = event.clientY;
  if (!spotFrame) spotFrame = window.requestAnimationFrame(applySpotlight);
}, { passive: true });

const RIPPLE_TARGETS = ".btn, .add-btn, .chip, .tab, .preset-filter, .search-submit";
document.addEventListener("pointerdown", (event) => {
  if (event.button > 0 || prefersReducedMotion.matches) return;
  const target = event.target instanceof Element ? event.target.closest(RIPPLE_TARGETS) : null;
  if (!target || target.disabled || target.getAttribute("aria-disabled") === "true") return;
  const rect = target.getBoundingClientRect();
  const size = Math.max(rect.width, rect.height) * 2;
  const ripple = document.createElement("span");
  ripple.className = "ripple";
  ripple.setAttribute("aria-hidden", "true");
  ripple.style.setProperty("--ripple-x", `${Math.round(event.clientX - rect.left)}px`);
  ripple.style.setProperty("--ripple-y", `${Math.round(event.clientY - rect.top)}px`);
  ripple.style.setProperty("--ripple-size", `${Math.round(size)}px`);
  ripple.addEventListener("animationend", () => ripple.remove(), { once: true });
  target.appendChild(ripple);
});

/* Builder form, library, detail page, theme and routing live in features.js. */

function applyUrlFiltersFromHistory() {
  const previous = currentFilterKey();
  applyFilterState(parseUrlFilters());
  if (previous !== currentFilterKey()) {
    state.pageSize = PAGE_SIZE;
    saveFilters();
    syncControls();
    loadCatalog({ reset: true });
  } else {
    syncControls();
  }
}

window.addEventListener("popstate", () => {
  applyUrlFiltersFromHistory();
  syncBottomBarActive();
});

["libraryDialog", "accountDialog"].forEach((id) => {
  const dialog = document.getElementById(id);
  if (!dialog) return;
  dialog.addEventListener("toggle", syncBottomBarActive);
  dialog.addEventListener("close", syncBottomBarActive);
});

document.addEventListener("focusin", (event) => {
  const card = event.target && event.target.closest ? event.target.closest("#extGrid .ext-card") : null;
  if (card && card.dataset.extId) lastGridFocusId = card.dataset.extId;
  syncBottomBarActive();
});
document.addEventListener("focusout", () => window.setTimeout(syncBottomBarActive, 0));

if ("scrollRestoration" in history) history.scrollRestoration = "manual";

/* ---------- Boot ---------- */
loadSavedFilters();
syncFiltersToUrl({ push: false });
renderChips();
render();
initGuide();
syncBottomBarActive();
