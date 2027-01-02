/* =========================================================
   TeleForge storefront search
   Typo tolerance, word ranking, filters, and suggestions.
   ========================================================= */
"use strict";

const SUGGEST_IDEAS = [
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

const SUGGEST_STOPWORDS = new Set([
  "about", "after", "again", "also", "and", "any", "are", "because", "been", "before", "but", "can", "could",
  "does", "each", "every", "follow", "for", "from", "get", "has", "have", "helpful", "into", "its", "just", "like",
  "make", "more", "most", "new", "not", "one", "only", "other", "our", "out", "over", "per", "right", "see", "share",
  "should", "some", "such", "than", "that", "the", "their", "them", "then", "there", "these", "they", "thing", "this",
  "those", "through", "too", "under", "use", "very", "via", "want", "way", "well", "what", "when", "where", "which",
  "while", "who", "will", "with", "without", "would", "you", "your"
]);

function normalizeSearchText(value) {
  return String(value == null ? "" : value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function searchWords(text) {
  return normalizeSearchText(text).split(/\s+/).filter(Boolean);
}

/* Damerau-Levenshtein distance capped to max + 1. */
function editDistance(a, b, max = 2) {
  const left = String(a || "");
  const right = String(b || "");
  if (left === right) return 0;
  if (Math.abs(left.length - right.length) > max) return max + 1;
  if (!left.length || !right.length) return left.length || right.length;
  const dp = Array.from({ length: left.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= right.length; j += 1) dp[0][j] = j;
  for (let i = 1; i <= left.length; i += 1) {
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      let value = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && left[i - 1] === right[j - 2] && left[i - 2] === right[j - 1]) {
        value = Math.min(value, dp[i - 2][j - 2] + 1);
      }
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

function fuzzyWordMatch(words, token) {
  const limit = typoLimit(token);
  if (!limit) return false;
  return words.some((word) => {
    if (Math.abs(word.length - token.length) > limit) return false;
    if (word.startsWith(token) || token.startsWith(word)) return true;
    return word.length >= 3 && editDistance(token, word, limit) <= limit;
  });
}

/* Returns null when the field does not match, else { score, typo }. */
function fieldScore(words, token, base) {
  if (!words.length) return null;
  const joined = words.join(" ");
  if (joined === token) return { score: base, typo: false };
  if (words.includes(token)) return { score: base + 4, typo: false };
  if (words.some((word) => word.startsWith(token))) return { score: base + 8, typo: false };
  if (joined.includes(token)) return { score: base + 14, typo: false };
  if (fuzzyWordMatch(words, token)) return { score: base + 22, typo: true };
  return null;
}

function listingFields(ext) {
  return [
    [ext.name || "", 0],
    [ext.categoryLabel || ext.category || "", 30],
    [ext.keywords || "", 40],
    [Array.isArray(ext.worksIn) ? ext.worksIn.join(" ") : (ext.worksIn || ""), 42],
    [ext.pitch || ext.desc || "", 58]
  ];
}

/* Lower score is better. Returns null when any query word is missing. */
function scoreListing(ext, query) {
  const tokens = searchWords(query);
  if (!tokens.length) return { score: 0 };
  const fields = listingFields(ext).map(([value, base]) => [searchWords(value), base]);
  let total = 0;
  for (const token of tokens) {
    let best = null;
    for (const [words, base] of fields) {
      const match = fieldScore(words, token, base);
      if (match && (!best || match.score < best.score)) best = match;
    }
    if (!best) return null;
    total += best.score;
  }
  return { score: total + Math.max(0, tokens.length - 1) * 2 };
}

function matchesQuery(ext, query) {
  return Boolean(scoreListing(ext, query));
}

function filterAndRankListings(list, options = {}) {
  const query = String(options.q || "").trim();
  const category = String(options.category || "all").trim().toLowerCase();
  const context = String(options.context || "").trim().toLowerCase();
  const tab = String(options.tab || "new").trim().toLowerCase();
  const minRating = Number(options.minRating);
  const verifiedOnly = options.verified === true || options.verified === "1" || options.verified === "true";
  let rows = Array.isArray(list) ? list.slice() : [];
  if (category && category !== "all") rows = rows.filter((ext) => String(ext.category || "").toLowerCase() === category);
  if (context && context !== "all") {
    const aliases = { private: "chat", chat: "chat", chats: "chat", group: "group", groups: "group", channel: "channel", channels: "channel", bot: "bot", bots: "bot" };
    const wanted = aliases[context] || context;
    rows = rows.filter((ext) => {
      const places = Array.isArray(ext.worksIn) ? ext.worksIn.map((item) => String(item).toLowerCase()) : [];
      if (!places.length) return wanted === "chat";
      return places.some((place) => place === `${wanted}s` || place === wanted);
    });
  }
  if (Number.isFinite(minRating) && minRating > 0) rows = rows.filter((ext) => Number(ext.rating) >= minRating);
  if (verifiedOnly) rows = rows.filter((ext) => Boolean(ext.verified));

  const scored = [];
  for (const ext of rows) {
    const match = query ? scoreListing(ext, query) : { score: 0 };
    if (match) scored.push({ ext, score: match.score });
  }
  const byTime = (a, b) => {
    const aAdded = Number(a.added);
    const bAdded = Number(b.added);
    if (Number.isFinite(aAdded) && Number.isFinite(bAdded) && aAdded !== bAdded) return bAdded - aAdded;
    return String(b.publishedAt || "").localeCompare(String(a.publishedAt || ""));
  };
  const byRating = (a, b) => (Number(b.rating) || 0) - (Number(a.rating) || 0) || (Number(b.installs) || Number(b.adds) || 0) - (Number(a.installs) || Number(a.adds) || 0);
  const byInstalls = (a, b) => (Number(b.installs) || Number(b.adds) || 0) - (Number(a.installs) || Number(a.adds) || 0);
  scored.sort((a, b) => {
    if (query && a.score !== b.score) return a.score - b.score;
    if (tab === "top") return byRating(a.ext, b.ext) || byTime(a.ext, b.ext);
    if (tab === "trending") return byInstalls(a.ext, b.ext) || byTime(a.ext, b.ext);
    return byTime(a.ext, b.ext) || byInstalls(a.ext, b.ext);
  });
  return scored.map((row) => row.ext);
}

/* ---------- Suggestions ---------- */
const SUGGEST_IDEA_KEYS = new Set(SUGGEST_IDEAS.map(normalizeSearchText));

function suggestionPhrases(list) {
  const seen = new Map();
  const add = (phrase) => {
    const clean = String(phrase || "").replace(/\s+/g, " ").trim();
    if (clean.length < 2) return;
    const key = normalizeSearchText(clean);
    if (!seen.has(key)) seen.set(key, clean);
  };
  SUGGEST_IDEAS.forEach(add);
  (Array.isArray(list) ? list : []).forEach((ext) => {
    add(ext.name);
    add(ext.categoryLabel || ext.category);
    /* Community listings describe themselves in free text, so only their name and category become suggestions. */
    if (ext.community) return;
    searchWords(ext.keywords).forEach((word) => {
      if (word.length >= 4 && !SUGGEST_STOPWORDS.has(word)) add(word);
    });
  });
  return Array.from(seen.values());
}

function phraseStats(list, phrase) {
  const terms = searchWords(phrase);
  if (!terms.length) return { count: 0, installs: 0 };
  let count = 0;
  let installs = 0;
  for (const ext of list) {
    if (scoreListing(ext, phrase)) {
      count += 1;
      installs += Number(ext.installs) || Number(ext.adds) || 0;
    }
  }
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

function suggestListings(list, query, options = {}) {
  const rows = Array.isArray(list) ? list : [];
  const raw = String(query || "").trim();
  const q = normalizeSearchText(raw);
  const phraseLimit = Number(options.phraseLimit) > 0 ? Number(options.phraseLimit) : 5;
  const extensionLimit = Number(options.extensionLimit) > 0 ? Number(options.extensionLimit) : 4;
  const phrases = suggestionPhrases(rows);
  if (!q) {
    const ranked = phrases
      .map((phrase) => ({ phrase, idea: SUGGEST_IDEA_KEYS.has(normalizeSearchText(phrase)) ? 1 : 0, ...phraseStats(rows, phrase) }))
      .filter((row) => row.count > 0)
      .sort((a, b) => b.idea - a.idea || b.count - a.count || b.installs - a.installs || a.phrase.length - b.phrase.length || a.phrase.localeCompare(b.phrase))
      .slice(0, 8);
    return { phrases: ranked, extensions: [] };
  }
  const extMatches = filterAndRankListings(rows, { q: raw, tab: "trending" }).slice(0, extensionLimit);
  const shownNames = new Set(extMatches.map((ext) => normalizeSearchText(ext.name)));
  const ranked = [];
  const seen = new Set();
  for (const phrase of phrases) {
    const key = normalizeSearchText(phrase);
    if (seen.has(key) || shownNames.has(key)) continue;
    const rank = phraseMatchRank(phrase, q);
    if (rank < 0) continue;
    const stats = phraseStats(rows, phrase);
    if (!stats.count) continue;
    seen.add(key);
    ranked.push({ phrase, rank, idea: SUGGEST_IDEA_KEYS.has(key) ? 1 : 0, ...stats });
  }
  ranked.sort((a, b) => a.rank - b.rank || b.idea - a.idea || b.count - a.count || b.installs - a.installs || a.phrase.length - b.phrase.length || a.phrase.localeCompare(b.phrase));
  return {
    phrases: ranked.slice(0, phraseLimit).map(({ phrase, count, installs }) => ({ phrase, count, installs })),
    extensions: extMatches
  };
}

/* Return a corrected query when a query matches nothing even without filters. */
function correctionLimit(token) {
  if (token.length >= 8) return 3;
  if (token.length >= 4) return 2;
  return 0;
}

function suggestQueryCorrection(list, query) {
  const raw = String(query || "").trim();
  if (!raw) return "";
  const rows = Array.isArray(list) ? list : [];
  if (filterAndRankListings(rows, { q: raw, tab: "trending" }).length) return "";
  const candidates = new Set();
  const addFrom = (text) => searchWords(text).forEach((word) => { if (word.length >= 3) candidates.add(word); });
  rows.forEach((ext) => {
    addFrom(ext.name);
    addFrom(ext.keywords);
    addFrom(ext.categoryLabel || ext.category);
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
    /* A failing query can be further from a match than fuzzy search allows, so try a wider limit here. */
    const limit = correctionLimit(token);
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

module.exports = {
  normalizeSearchText,
  searchWords,
  editDistance,
  fuzzyWordMatch,
  scoreListing,
  matchesQuery,
  filterAndRankListings,
  suggestListings,
  suggestQueryCorrection
};
