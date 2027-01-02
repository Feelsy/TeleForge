"use strict";
/*
 * Small in-process helpers for the optional AI review pass:
 * - an async limiter that caps active calls and queues the rest;
 * - a TTL cache with a size cap for completed AI results.
 * No dependencies. Env values are read when a limiter or cache is made.
 */

const crypto = require("node:crypto");

const DEFAULT_MAX_ACTIVE = 2;
const MAX_ACTIVE_LIMIT = 16;
const DEFAULT_CACHE_TTL_MS = 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;

function normalizeMaxActive(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_MAX_ACTIVE;
  return Math.max(1, Math.min(MAX_ACTIVE_LIMIT, Math.floor(number)));
}

function cacheTtlMs(env = process.env) {
  const number = Number(env && env.AI_CACHE_TTL_MS);
  if (!Number.isFinite(number) || number <= 0) return DEFAULT_CACHE_TTL_MS;
  return Math.max(1, Math.floor(number));
}

/* Run async tasks with at most maxActive in flight at once. Other callers wait in FIFO order. */
function createLimiter(options = {}) {
  const env = options.env || process.env;
  const maxActive = normalizeMaxActive(options.maxActive !== undefined ? options.maxActive : env && env.AI_MAX_CONCURRENT);
  let active = 0;
  const queue = [];

  function acquire() {
    if (active < maxActive) {
      active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      queue.push(resolve);
    });
  }

  function release() {
    const next = queue.shift();
    if (next) next();
    else active -= 1;
  }

  return {
    get maxActive() { return maxActive; },
    get active() { return active; },
    get pending() { return queue.length; },
    async run(task) {
      await acquire();
      try {
        return await task();
      } finally {
        release();
      }
    }
  };
}

function createTtlCache(options = {}) {
  const env = options.env || process.env;
  const ttlMs = options.ttlMs !== undefined ? Math.max(1, Number(options.ttlMs) || 1) : cacheTtlMs(env);
  const maxEntries = Math.max(1, Number(options.maxEntries) || MAX_CACHE_ENTRIES);
  const now = typeof options.now === "function" ? options.now : Date.now;
  const entries = new Map();

  function pruneExpired() {
    const stamp = now();
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= stamp) entries.delete(key);
    }
  }

  return {
    get size() { return entries.size; },
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt <= now()) {
        entries.delete(key);
        return undefined;
      }
      return entry.value;
    },
    set(key, value) {
      pruneExpired();
      if (entries.has(key)) entries.delete(key);
      entries.set(key, { value, expiresAt: now() + ttlMs });
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    delete(key) { return entries.delete(key); },
    clear() { entries.clear(); }
  };
}

/* Stable JSON for hashing: object keys are sorted so equal inputs get equal keys. */
function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
}

function cacheKey(input) {
  return crypto.createHash("sha256").update(stableStringify(input)).digest("hex");
}

let sharedLimiter = null;
let sharedCache = null;

function getSharedLimiter(env = process.env) {
  if (!sharedLimiter) sharedLimiter = createLimiter({ env });
  return sharedLimiter;
}

function runLimited(task, env = process.env) {
  return getSharedLimiter(env).run(task);
}

function getSharedCache(env = process.env) {
  if (!sharedCache) sharedCache = createTtlCache({ env });
  return sharedCache;
}

/* Test helper: drop the shared limiter and cache so the next call reads the current env again. */
function reset() {
  sharedLimiter = null;
  sharedCache = null;
}

module.exports = {
  DEFAULT_MAX_ACTIVE,
  MAX_ACTIVE_LIMIT,
  DEFAULT_CACHE_TTL_MS,
  MAX_CACHE_ENTRIES,
  normalizeMaxActive,
  cacheTtlMs,
  createLimiter,
  createTtlCache,
  stableStringify,
  cacheKey,
  getSharedLimiter,
  runLimited,
  getSharedCache,
  reset
};
