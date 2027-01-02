"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const limiter = require("../lib/ai-limiter");
const { checkWithAI } = require("../lib/ai-reviewer");

const ENV_BASE = {
  AI_REVIEW_API_KEY: "test-key",
  AI_REVIEW_MODEL: "test-model",
  AI_REVIEW_BASE_URL: "https://ai.example/v1",
  AI_CACHE_TTL_MS: "60000"
};

function submission(name, pitch) {
  return {
    name,
    category: "productivity",
    pitch,
    link: "https://t.me/examplebot",
    privacy: "https://example.com/privacy",
    notes: "",
    worksIn: ["Chats"],
    media: []
  };
}

const REPORT = { decision: "human", score: 61, security: 80, performance: 55, efficiency: 60, checks: [{ id: "links", label: "Links", status: "warn", detail: "Check link" }] };

function goodFetch(counter, delayMs = 0) {
  return async () => {
    counter.calls += 1;
    counter.active += 1;
    counter.maxActive = Math.max(counter.maxActive, counter.active);
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    counter.active -= 1;
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          choices: [{
            message: {
              content: JSON.stringify({ decision: "approve", confidence: 95, security: 92, performance: 86, efficiency: 88, summary: "Looks good", reasons: ["Clear listing"] })
            }
          }]
        };
      }
    };
  };
}

test.beforeEach(() => limiter.reset());

test("limiter queues callers and never exceeds the configured maximum", async () => {
  const env = { ...ENV_BASE, AI_MAX_CONCURRENT: "3" };
  const counter = { calls: 0, active: 0, maxActive: 0 };
  const fetchImpl = goodFetch(counter, 25);
  const runs = Array.from({ length: 10 }, (_, index) => checkWithAI(submission(`Bot ${index}`, `Listing number ${index}`), REPORT, {
    env,
    fetchImpl,
    minConfidence: 80
  }));
  const results = await Promise.all(runs);
  assert.equal(results.length, 10);
  assert.equal(counter.calls, 10, "each unique listing reaches the network");
  assert.ok(results.every((result) => result && result.status === "ok"), "all queued calls resolve with an answer");
  assert.ok(counter.maxActive <= 3, `expected at most 3 active calls, saw ${counter.maxActive}`);
  assert.equal(counter.active, 0);
});

test("completed AI results are cached by content and settings", async () => {
  const env = { ...ENV_BASE };
  const counter = { calls: 0, active: 0, maxActive: 0 };
  const fetchImpl = goodFetch(counter);
  const sub = submission("Cache Bot", "A listing for the cache test.");
  const first = await checkWithAI(sub, REPORT, { env, fetchImpl, minConfidence: 80 });
  const second = await checkWithAI(sub, REPORT, { env, fetchImpl, minConfidence: 80 });
  assert.equal(first.status, "ok");
  assert.deepEqual(second, first);
  assert.equal(counter.calls, 1, "the second equal request must come from the cache");

  const changed = await checkWithAI(submission("Cache Bot", "A different pitch."), REPORT, { env, fetchImpl, minConfidence: 80 });
  assert.equal(changed.status, "ok");
  assert.equal(counter.calls, 2, "changed listing text must miss the cache");

  const changedSetting = await checkWithAI(sub, REPORT, { env, fetchImpl, minConfidence: 90 });
  assert.equal(changedSetting.status, "ok");
  assert.equal(counter.calls, 3, "changed thresholds must miss the cache");
});

test("failed AI calls are not cached", async () => {
  const env = { ...ENV_BASE };
  const counter = { calls: 0, active: 0, maxActive: 0 };
  const fetchImpl = async () => {
    counter.calls += 1;
    return { ok: false, status: 503, async json() { return {}; } };
  };
  const sub = submission("Error Bot", "This request fails every time.");
  const first = await checkWithAI(sub, REPORT, { env, fetchImpl });
  const second = await checkWithAI(sub, REPORT, { env, fetchImpl });
  assert.equal(first.status, "error");
  assert.equal(second.status, "error");
  assert.equal(counter.calls, 2, "errors must be retried, not cached");
});

test("limiter reads and clamps env settings, and cache expires entries", async () => {
  const env = { ...ENV_BASE, AI_MAX_CONCURRENT: "99", AI_CACHE_TTL_MS: "50" };
  limiter.reset();
  const shared = limiter.getSharedLimiter(env);
  assert.equal(shared.maxActive, 16);
  const cache = limiter.createTtlCache({ ttlMs: 25 });
  cache.set("a", 1);
  assert.equal(cache.get("a"), 1);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(cache.get("a"), undefined, "expired cache entries must be removed");
});
