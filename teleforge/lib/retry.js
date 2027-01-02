/* =========================================================
   TeleForge retry helper
   Runs a failed task a few times with a longer wait between
   tries. A successful result is never run again.
   ========================================================= */
"use strict";

const DEFAULT_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 250;
const MAX_DELAY_MS = 8000;

function retryDelay(attempt, baseDelayMs = DEFAULT_BASE_DELAY_MS) {
  const base = Number(baseDelayMs) >= 0 ? Number(baseDelayMs) : DEFAULT_BASE_DELAY_MS;
  return Math.min(MAX_DELAY_MS, Math.round(base * Math.pow(3, Math.max(0, attempt - 1))));
}

function errorText(error) {
  return String((error && error.message) || error || "");
}

/* True when a failure is likely temporary. Permanent 4xx answers and bad input are not retried. */
function isRetryableError(error) {
  if (!error) return false;
  if (error.retryable === false) return false;
  if (error.retryable === true) return true;
  const status = Number(error.status || error.statusCode);
  if (Number.isFinite(status) && status > 0) {
    return status === 408 || status === 425 || status === 429 || status >= 500;
  }
  const message = errorText(error);
  const smtp = /\bSMTP\b[^\n]*?\((\d{3})\)/.exec(message);
  if (smtp) return Number(smtp[1]) < 500;
  if (/valid (sender|recipient)|MAIL_HOST is not set|does not offer STARTTLS|not valid|unauthorized|forbidden|not found|bad request/i.test(message)) return false;
  return /timeout|timed out|aborted|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|socket hang up|closed the connection|connection (closed|reset|error)|network|fetch failed|temporar|try again|rate.?limit/i.test(message);
}

/* A mail error after the server accepted the body must not be sent twice. */
function isRetryableMailError(error) {
  if (!error || error.accepted === true) return false;
  return isRetryableError(error);
}

/* Run task until it succeeds, up to `attempts` times. */
async function withRetry(task, options = {}) {
  if (typeof task !== "function") throw new Error("withRetry needs a task function.");
  const requested = Number(options.attempts);
  const attempts = Number.isFinite(requested) && requested > 0 ? Math.min(8, Math.floor(requested)) : DEFAULT_ATTEMPTS;
  const shouldRetry = typeof options.shouldRetry === "function" ? options.shouldRetry : isRetryableError;
  const sleep = typeof options.sleep === "function" ? options.sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await task();
    } catch (error) {
      if (attempt >= attempts || !shouldRetry(error)) throw error;
      await sleep(retryDelay(attempt, options.baseDelayMs));
    }
  }
}

module.exports = { retryDelay, isRetryableError, isRetryableMailError, withRetry };
