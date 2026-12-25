/* =========================================================
   TeleForge — storefront interactions
   ========================================================= */

const EXTENSIONS = [
  {
    id: "polaris",
    name: "Polaris AI",
    icon: "sparkles",
    category: "ai",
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
  added: new Set()
};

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
const homeError = $("#homeError");
const homeErrorTitle = $("#homeErrorTitle");
const homeErrorCopy = $("#homeErrorCopy");
const categoryChips = $("#categoryChips");
const tabs = $$(".tab");
const resultCount = $("#resultCount");
const clearFilters = $("#clearFilters");
const searchInput = $("#searchInput");
const searchClear = $("#searchClear");
const searchKbd = $("#searchKbd");
const heroSearch = $("#heroSearch");
const searchForm = $("#heroSearch");
const siteHeader = $("#siteHeader");
const menuToggle = $("#menuToggle");
const mobileNav = $("#mobileNav");
const builderDialog = $("#builderDialog");
const toast = $("#toast");
const toastText = $("#toastText");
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
/* The lowercased search text for each extension is built once and reused on every keystroke. */
const searchHaystacks = new WeakMap();

function searchHaystack(ext) {
  let text = searchHaystacks.get(ext);
  if (!text) {
    text = [
      ext.name,
      ext.category,
      CATEGORIES.find((c) => c.id === ext.category)?.label || "",
      ext.desc,
      ext.keywords
    ].join(" ").toLowerCase();
    searchHaystacks.set(ext, text);
  }
  return text;
}

function matchesQuery(ext, terms) {
  if (!terms.length) return true;
  const haystack = searchHaystack(ext);
  return terms.every((term) => haystack.includes(term));
}

function getVisibleExtensions() {
  const query = state.query.trim();
  const terms = query ? query.toLowerCase().split(/\s+/).filter(Boolean) : [];
  const list = EXTENSIONS.filter((ext) => {
    const inCategory = state.category === "all" || ext.category === state.category;
    return inCategory && matchesQuery(ext, terms);
  });

  if (state.tab === "top") {
    list.sort((a, b) => b.rating - a.rating || b.installs - a.installs);
  } else if (state.tab === "new") {
    list.sort((a, b) => b.added - a.added);
  } else {
    list.sort((a, b) => b.installs - a.installs);
  }
  return list;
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
    <article class="ext-card">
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
  categoryChips.innerHTML = CATEGORIES.map((cat) => {
    const count = cat.id === "all"
      ? EXTENSIONS.length
      : EXTENSIONS.filter((ext) => ext.category === cat.id).length;
    return `<button class="chip" type="button" data-category="${cat.id}" aria-pressed="false">${cat.label}<span>${count}</span></button>`;
  }).join("");
}

function syncControls() {
  categoryChips.querySelectorAll(".chip").forEach((chip) => {
    const active = chip.dataset.category === state.category;
    chip.classList.toggle("is-active", active);
    chip.setAttribute("aria-pressed", String(active));
  });
  tabs.forEach((tab) => {
    const active = tab.dataset.tab === state.tab;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-pressed", String(active));
  });
  searchClear.hidden = searchInput.value.length === 0;
  searchKbd.hidden = searchInput.value.length > 0;
}

function render() {
  if (homeLoading) {
    renderHomeSkeleton();
    return;
  }
  grid.removeAttribute("aria-busy");
  const visible = getVisibleExtensions();
  const query = state.query.trim();

  /* Skip rebuilding the card markup when the same cards are already on screen. */
  const signature = visible.map((ext) => `${ext.id}:${state.added.has(ext.id) ? 1 : 0}`).join("|");
  if (signature !== lastGridSignature) {
    lastGridSignature = signature;
    grid.innerHTML = visible.map(cardHTML).join("");
  }
  grid.hidden = visible.length === 0;
  emptyState.hidden = visible.length !== 0;
  const hasOtherFilters = state.category !== "all" || state.tab !== "trending";
  if (emptyTitle) {
    const shown = query.length > 32 ? `${query.slice(0, 32).trim()}…` : query;
    emptyTitle.textContent = query ? `No matches for “${shown}”` : "Nothing in this category yet";
  }
  if (emptyIconUse) emptyIconUse.setAttribute("href", query ? "#i-search" : "#i-grid");
  emptyCopy.textContent = query
    ? "Check the spelling, try a shorter word, or show all extensions to see what is in the store."
    : "There are no extensions in this category yet. Show all extensions to keep browsing.";
  if (emptyAction) emptyAction.textContent = query && !hasOtherFilters ? "Clear search" : "Show all extensions";
  if (emptyClearSearch) emptyClearSearch.hidden = !(query && hasOtherFilters);

  resultCount.textContent = query
    ? `${visible.length} result${visible.length === 1 ? "" : "s"} for “${query}”`
    : `${visible.length} extension${visible.length === 1 ? "" : "s"}`;

  const isFiltered = state.category !== "all" || state.tab !== "trending" || query.length > 0;
  clearFilters.hidden = !isFiltered;
  syncControls();
}

function scrollToBrowse() {
  const target = $("#browse");
  if (!target) return;
  if (location.hash !== "#browse") {
    history.replaceState(null, "", "#browse");
  }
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

function resetFilters({ scroll = false, keepQuery = false } = {}) {
  state.category = "all";
  state.tab = "trending";
  if (!keepQuery) setSearch("");
  render();
  if (scroll) scrollToBrowse();
}

/* ---------- Toast ---------- */
let toastTimer;
function showToast(message) {
  toastText.textContent = message;
  /* Restart the small entrance and tick pop even when a toast is already up. */
  toast.classList.remove("is-visible");
  void toast.offsetWidth;
  toast.classList.add("is-visible");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("is-visible"), 2600);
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

function normalizeSearchText(value) {
  return String(value == null ? "" : value).toLowerCase().replace(/\s+/g, " ").trim();
}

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

/* Phrases come from the store data: curated task phrases, extension names, categories, and curated keyword words. */
function suggestPhrases() {
  const seen = new Map();
  const add = (phrase) => {
    const clean = String(phrase || "").replace(/\s+/g, " ").trim();
    if (clean.length < 2) return;
    const key = normalizeSearchText(clean);
    if (!seen.has(key)) seen.set(key, clean);
  };
  SEARCH_SUGGEST_IDEAS.forEach(add);
  EXTENSIONS.forEach((ext) => {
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

const SEARCH_SUGGEST_IDEA_KEYS = new Set(SEARCH_SUGGEST_IDEAS.map(normalizeSearchText));

function phraseStats(phrase) {
  const terms = normalizeSearchText(phrase).split(" ").filter(Boolean);
  let count = 0;
  let installs = 0;
  EXTENSIONS.forEach((ext) => {
    if (matchesQuery(ext, terms)) {
      count += 1;
      installs += Number(ext.installs) || 0;
    }
  });
  return { count, installs };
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

function suggestRowHTML(row, index, query) {
  const isExtension = row.type === "extension";
  const iconName = isExtension ? row.icon : row.type === "recent" ? "clock" : "search";
  const glyph = isExtension
    ? `<span class="ext-icon ext-icon--xs search-suggest-icon tile--${esc(row.extId || "")}" aria-hidden="true">${icon(iconName)}</span>`
    : `<span class="search-suggest-glyph" aria-hidden="true">${icon(iconName)}</span>`;
  const kind = isExtension ? "Extension" : row.type === "recent" ? "Recent" : "Search";
  return `<div class="search-suggest-row" role="option" id="search-suggest-${index}" data-suggest-index="${index}" aria-selected="false">
    ${glyph}
    <span class="search-suggest-copy">
      <span class="search-suggest-label">${suggestHighlight(row.label, query)}</span>
      <span class="search-suggest-meta">${esc(row.meta)}</span>
    </span>
    <span class="search-suggest-kind">${kind}</span>
  </div>`;
}

function buildSuggestions(query) {
  const raw = String(query || "").trim();
  const q = normalizeSearchText(raw);
  const phrases = suggestPhrases();
  const recent = readRecentSearches();
  const groups = [];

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
    const popular = phrases
      .filter((phrase) => !recentKeys.has(normalizeSearchText(phrase)) && !names.has(normalizeSearchText(phrase)))
      .map((phrase) => ({ phrase, idea: SEARCH_SUGGEST_IDEA_KEYS.has(normalizeSearchText(phrase)) ? 1 : 0, ...phraseStats(phrase) }))
      .filter((row) => row.count > 0)
      .sort((a, b) => b.idea - a.idea || b.count - a.count || b.installs - a.installs || a.phrase.localeCompare(b.phrase))
      .slice(0, 5)
      .map((row) => ({ type: "phrase", label: row.phrase, meta: `${row.count} extension${row.count === 1 ? "" : "s"}`, phrase: row.phrase }));
    if (popular.length) groups.push({ id: "popular", label: "Recommended searches", rows: popular });
    return { groups, query: "" };
  }

  const terms = q.split(" ").filter(Boolean);
  const extMatches = EXTENSIONS
    .filter((ext) => matchesQuery(ext, terms))
    .map((ext) => ({ ext, rank: extRelevance(ext, q) }))
    .sort((a, b) => a.rank - b.rank || (Number(b.ext.rating) || 0) - (Number(a.ext.rating) || 0) || (Number(b.ext.installs) || 0) - (Number(a.ext.installs) || 0) || a.ext.name.localeCompare(b.ext.name))
    .slice(0, SUGGEST_EXT_LIMIT)
    .map(({ ext }) => {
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
    });

  const shownNames = new Set(extMatches.map((row) => normalizeSearchText(row.label)));
  const ranked = [];
  const seenPhrases = new Set();
  phrases.forEach((phrase) => {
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
  const phraseRows = ranked.slice(0, SUGGEST_PHRASE_LIMIT).map((row) => ({
    type: "phrase",
    label: row.phrase,
    meta: `${row.count} extension${row.count === 1 ? "" : "s"}`,
    phrase: row.phrase
  }));

  if (phraseRows.length) groups.push({ id: "searches", label: "Suggested searches", rows: phraseRows });
  if (extMatches.length) groups.push({ id: "extensions", label: "Extensions", rows: extMatches });
  return { groups, query: raw };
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

function renderSuggest() {
  if (!searchSuggest || !suggestState.open) return;
  const query = searchInput.value.trim();
  const data = buildSuggestions(query);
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
      : `<p class="search-suggest-empty">${icon("search")}<span>Start typing a name or a task, like “polls” or “translation”.</span></p>`;
  } else if (query) {
    html += `<p class="search-suggest-hint" role="presentation">Press Enter to see all results for “${esc(query)}”</p>`;
  }
  suggestState.items = rows;
  suggestState.active = -1;
  searchSuggest.innerHTML = html;
  searchSuggest.hidden = false;
  searchSuggest.scrollTop = 0;
  positionSuggest();
  searchInput.setAttribute("aria-expanded", "true");
  searchInput.removeAttribute("aria-activedescendant");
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
}

function closeSuggest() {
  if (!searchSuggest) return;
  suggestState.open = false;
  suggestState.active = -1;
  suggestState.items = [];
  searchSuggest.hidden = true;
  searchSuggest.innerHTML = "";
  searchInput.setAttribute("aria-expanded", "false");
  searchInput.removeAttribute("aria-activedescendant");
}

/* Run a suggested search: fill the box, show the results, remember the term, and close the list. */
function runSuggestedSearch(term) {
  const clean = String(term || "").replace(/\s+/g, " ").trim();
  if (!clean) return;
  closeSuggest();
  state.category = "all";
  searchInput.value = clean;
  state.query = clean;
  syncControls();
  render();
  recordRecentSearch(clean);
  scrollToBrowse();
  searchInput.blur();
}

function pickSuggestion(index) {
  const row = suggestState.items[index];
  if (!row) return;
  if (row.type === "extension") {
    closeSuggest();
    searchInput.blur();
    location.hash = `#/extension/${row.extId}`;
    return;
  }
  runSuggestedSearch(row.phrase || row.label);
}

/* ---------- Search ---------- */
searchInput.addEventListener("input", () => {
  state.query = searchInput.value;
  syncControls();
  render();
  if (document.activeElement === searchInput) openSuggest();
});

searchInput.addEventListener("focus", () => {
  openSuggest();
});

searchInput.addEventListener("blur", () => {
  window.setTimeout(() => {
    if (document.activeElement !== searchInput) closeSuggest();
  }, 0);
});

heroSearch.addEventListener("submit", (event) => {
  event.preventDefault();
  closeSuggest();
  state.query = searchInput.value.trim();
  state.category = "all";
  render();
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
  setSearch("");
  render();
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
      setSearch("");
      render();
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
    render();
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
  render();
});

/* ---------- Sort tabs ---------- */
tabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    state.tab = tab.dataset.tab;
    render();
  });
});

/* ---------- Add / remove (saved state and Telegram handoff live in features.js) ---------- */
grid.addEventListener("click", (event) => {
  const button = event.target.closest("[data-add]");
  if (!button) return;
  const id = button.dataset.add;
  if (!EXTENSIONS.some((item) => item.id === id)) return;
  toggleAdd(id);
});

/* ---------- Reset buttons ---------- */
clearFilters.addEventListener("click", () => resetFilters());

$$("[data-reset-filters]").forEach((button) => {
  button.addEventListener("click", () => {
    const refocusSearch = button.id === "emptyAction" && state.query.trim().length > 0 && state.category === "all" && state.tab === "trending";
    resetFilters({ scroll: true });
    if (refocusSearch) searchInput.focus({ preventScroll: true });
  });
});

if (emptyClearSearch) {
  emptyClearSearch.addEventListener("click", () => {
    setSearch("");
    render();
    searchInput.focus({ preventScroll: true });
  });
}

/* ---------- Announcement + footer shortcuts ---------- */
$$("[data-tab-link]").forEach((link) => {
  link.addEventListener("click", () => {
    state.tab = link.dataset.tabLink;
    state.category = "all";
    setSearch("");
    render();
  });
});

$$("[data-cat-link]").forEach((link) => {
  link.addEventListener("click", () => {
    state.category = link.dataset.catLink;
    setSearch("");
    if (state.tab === "new") state.tab = "trending";
    render();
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

/* ---------- Boot ---------- */
renderChips();
render();
