/* =========================================================
   TeleForge background worker
   Slow work (email delivery, listing scans, push notices)
   runs in a separate worker thread so request handlers stay free.
   ========================================================= */
"use strict";

const { Worker, isMainThread, parentPort } = require("node:worker_threads");

const JOB_TIMEOUT_MS = { mail: 60000, scan: 15000, push: 20000 };
const MAX_QUEUE = 500;

if (!isMainThread && parentPort) {
  let mailer = null;
  let scanner = null;
  let webPush = null;
  let retry = null;

  function loadModules() {
    if (!retry) retry = require("./retry");
    if (!mailer) mailer = require("./mailer");
    if (!scanner) scanner = require("./security-scanner");
    if (!webPush) webPush = require("./web-push");
  }

  async function runJob(type, payload) {
    loadModules();
    if (type === "mail") {
      const mail = payload && payload.mail;
      if (!mail || typeof mail !== "object") throw new Error("Mail job is missing its message.");
      return retry.withRetry(() => mailer.sendMail(mail), {
        attempts: payload.attempts,
        baseDelayMs: payload.baseDelayMs,
        shouldRetry: retry.isRetryableMailError
      });
    }
    if (type === "scan") return scanner.scanListing(payload && typeof payload === "object" ? payload : {});
    if (type === "push") {
      const { row, message, options } = payload || {};
      const result = await webPush.sendPush(row, message, options || {});
      return { status: Number(result && result.status) || 0 };
    }
    throw new Error(`Unknown background job type: ${type}`);
  }

  parentPort.on("message", (message) => {
    if (!message || typeof message !== "object") return;
    const { id, type, payload } = message;
    Promise.resolve()
      .then(() => runJob(type, payload))
      .then((result) => parentPort.postMessage({ id, ok: true, result }))
      .catch((error) => parentPort.postMessage({
        id,
        ok: false,
        error: {
          message: String((error && error.message) || "Background job failed."),
          name: String((error && error.name) || "Error"),
          status: Number(error && error.status) || 0
        }
      }));
  });
}

function createWorkerQueue() {
  let worker = null;
  let nextId = 1;
  let closed = false;
  const pending = new Map();

  function rejectAll(error) {
    for (const job of pending.values()) {
      clearTimeout(job.timer);
      job.reject(error);
    }
    pending.clear();
  }

  function ensureWorker() {
    if (worker || closed) return worker;
    worker = new Worker(__filename, { name: "teleforge-background" });
    if (typeof worker.unref === "function") worker.unref();
    worker.on("message", (message) => {
      if (!message || typeof message !== "object") return;
      const job = pending.get(message.id);
      if (!job) return;
      pending.delete(message.id);
      clearTimeout(job.timer);
      if (message.ok) {
        job.resolve(message.result);
        return;
      }
      const info = message.error || {};
      const error = new Error(info.message || "Background job failed.");
      if (info.status) error.status = info.status;
      job.reject(error);
    });
    worker.on("error", (error) => {
      rejectAll(error instanceof Error ? error : new Error(String(error)));
      worker = null;
      if (!closed) console.warn("Background worker stopped with an error:", error && error.message ? error.message : error);
    });
    worker.on("exit", (code) => {
      if (!worker) return;
      worker = null;
      if (!closed) rejectAll(new Error(`Background worker exited with code ${code}.`));
    });
    return worker;
  }

  function run(type, payload) {
    if (closed) return Promise.reject(new Error("Background worker is closed."));
    if (!JOB_TIMEOUT_MS[type]) return Promise.reject(new Error(`Unknown background job type: ${type}`));
    if (pending.size >= MAX_QUEUE) return Promise.reject(new Error("Background work queue is full. Try again shortly."));
    const target = ensureWorker();
    return new Promise((resolve, reject) => {
      const id = nextId;
      nextId += 1;
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        const error = new Error(`Background job ${type} timed out.`);
        error.retryable = true;
        reject(error);
      }, JOB_TIMEOUT_MS[type]);
      if (typeof timer.unref === "function") timer.unref();
      pending.set(id, { resolve, reject, timer });
      try {
        target.postMessage({ id, type, payload });
      } catch (error) {
        pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  async function close() {
    closed = true;
    rejectAll(new Error("Background worker is closing."));
    if (worker) {
      const target = worker;
      worker = null;
      try { await target.terminate(); } catch (error) { /* Already stopped. */ }
    }
  }

  return { run, close };
}

module.exports = { createWorkerQueue };
