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

function adminListingEditCardHTML(item) {
  const meta = statusMeta(item.status);
  const ref = escapeHTML(item.ref);
  const name = escapeHTML(item.name);
  const noteId = `adminNote-${ref}`;
  const when = item.updatedAt ? `Edited ${formatRelative(item.updatedAt)}` : formatRelative(item.createdAt);
  const previous = item.previous || {};
  const proposed = item.proposed || {};
  const rows = [
    ["Name", "name"], ["Category", "category"], ["Pitch", "pitch"], ["Link", "link"],
    ["Privacy policy", "privacy"], ["Support email", "email"], ["Works in", "worksIn"], ["Notes", "notes"]
  ].map(([label, key]) => {
    const show = (value) => {
      if (Array.isArray(value)) return value.length ? value.join(", ") : "Not stated";
      const text = String(value == null ? "" : value);
      if (!text) return "None";
      return key === "category" ? categoryLabel(text) : text;
    };
    const before = show(previous[key]);
    const after = show(proposed[key]);
    const changed = before !== after;
    return `<div><dt>${label}${changed ? ` <span class="admin-kind">Changed</span>` : ""}</dt><dd>${changed ? `<span class="admin-old">${escapeHTML(before)}</span> → ${escapeHTML(after)}` : escapeHTML(after)}</dd></div>`;
  }).join("");
  return `
    <article class="admin-item admin-item--showcase admin-item--edit">
      <div class="admin-item-top">
        <strong>${name} <span class="admin-kind">Listing edit</span></strong>
        <span class="sub-status sub-status--${meta.cls}"><i aria-hidden="true"></i>${meta.label}</span>
      </div>
      <p class="admin-pitch">The builder wants to change the text or links on this live listing. Approving saves the new details and keeps the photos, videos, releases, reviews, and saved lists. The scan and review engine ran again on the new text.</p>
      ${adminScanHTML(item.scan)}
      <dl class="admin-facts">${rows}</dl>
      ${adminEngineReportHTML(item.engine)}
      <dl class="admin-facts">
        <div><dt>Builder</dt><dd>${escapeHTML(item.builderName || "Unknown")} · ${escapeHTML(item.builderEmail || "")}</dd></div>
        <div><dt>Timing</dt><dd>${escapeHTML(when)} · Ref ${ref}</dd></div>
      </dl>
      ${item.reviewNote ? `<p class="sub-note">${icon("bell")}<span><strong>Last note:</strong> ${escapeHTML(item.reviewNote)}</span></p>` : ""}
      <label class="sr-only" for="${noteId}">Note for the builder about the listing edit for ${name}</label>
      <input class="admin-note" id="${noteId}" type="text" maxlength="300" autocomplete="off" placeholder="Note for the builder (needed for changes or reject)">
      <div class="admin-actions">
        <button class="sub-btn sub-btn--approve" type="button" data-admin-action="approve" data-ref="${ref}">${icon("check")}<span>Approve edit</span></button>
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
    if (item.kind === "edit") return adminListingEditCardHTML(item);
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
  const isEdit = Boolean(queueItem && queueItem.kind === "edit");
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
    } else if (isEdit) {
      showToast(action === "approve" ? "Listing edit approved and live." : action === "changes" ? "Changes requested. The builder sees your note." : "Listing edit rejected. The live listing is unchanged.");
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

let backupDownloadButton = null;

function openBackupDownloadDialog(button) {
  backupDownloadButton = button || null;
  const dialog = $("#panelBackupDialog");
  const input = $("#panelBackupPassword");
  const error = $("#panelBackupError");
  if (error) { error.textContent = ""; error.hidden = true; }
  if (input) input.value = "";
  if (!dialog) return;
  openDialog(dialog);
  if (input) input.focus({ preventScroll: true });
}

function closeBackupDownloadDialog() {
  const dialog = $("#panelBackupDialog");
  if (dialog && dialog.open) dialog.close();
  const input = $("#panelBackupPassword");
  if (input) input.value = "";
  backupDownloadButton = null;
}

function setBackupDownloadError(message) {
  const error = $("#panelBackupError");
  if (!error) return;
  error.textContent = message || "";
  error.hidden = !message;
}

async function confirmBackupDownload() {
  const input = $("#panelBackupPassword");
  const password = input ? input.value : "";
  if (!password) {
    setBackupDownloadError("Enter your password again to download the backup.");
    if (input) input.focus();
    return;
  }
  const confirmBtn = $("#panelBackupConfirm");
  if (confirmBtn) {
    confirmBtn.disabled = true;
    confirmBtn.classList.add("is-loading");
    confirmBtn.setAttribute("aria-busy", "true");
    confirmBtn.textContent = "Checking…";
  }
  setBackupDownloadError("");
  try {
    await downloadStoreBackup(backupDownloadButton, password);
    closeBackupDownloadDialog();
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      closeBackupDownloadDialog();
      if (adminPanelDialog.open) adminPanelDialog.close();
      handleSessionLost();
      return;
    }
    setBackupDownloadError(error.message || "Could not download the backup. Try again.");
    if (input) input.focus();
  } finally {
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.classList.remove("is-loading");
      confirmBtn.removeAttribute("aria-busy");
      confirmBtn.textContent = "Download backup";
    }
  }
}

async function downloadStoreBackup(button, password) {
  if (button && button.dataset.busy === "1") return;
  if (button) button.dataset.busy = "1";
  try {
    const headers = { "X-Requested-With": "telestore", "X-Confirm-Password": String(password || "") };
    if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
    const res = await fetch("/api/admin/backup", { credentials: "same-origin", cache: "no-store", headers });
    if (!res.ok) {
      let parsed = null;
      try { parsed = await res.json(); } catch (parseError) { parsed = null; }
      const error = new Error((parsed && parsed.error) || "Could not download the backup. Try again.");
      error.status = res.status;
      error.fields = parsed && parsed.fields ? parsed.fields : null;
      throw error;
    }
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

/* Send a raw backup archive and read the JSON answer. Used by restore preview and restore. */
async function postRestoreArchive(url, extraHeaders, file) {
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { Accept: "application/json", "Content-Type": "application/x-tar", "X-Requested-With": "telestore", "Idempotency-Key": newRequestKey(), ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}), ...extraHeaders },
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
    const baseMessage = (parsed && parsed.error) || `The server answered with an error (${response.status}).`;
    const reference = parsed && (parsed.reference || parsed.ref) ? String(parsed.reference || parsed.ref) : "";
    const error = new Error(reference ? `${baseMessage} (Ref: ${reference})` : baseMessage);
    error.status = response.status;
    error.fields = parsed && parsed.fields;
    error.reference = reference;
    throw error;
  }
  return parsed || {};
}

async function fetchRestorePreview(file, isArchive, raw) {
  if (!isArchive) return apiFetch("admin/restore/preview", { method: "POST", body: { backup: raw } });
  return postRestoreArchive("/api/admin/restore/preview", {}, file);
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
    const data = panelRestoreArchive
      ? await postRestoreArchive("/api/admin/restore", { "X-Confirm-Password": password }, panelRestoreArchive)
      : await apiFetch("admin/restore", { method: "POST", body: { backup: panelRestoreBackup, confirmPassword: password } });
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
    if (data && data.pendingApproval) {
      showToast(data.message || "Backup restore sent to another reviewer for approval.");
      return;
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
      ${Array.isArray(data.cspReports) && data.cspReports.length ? `<details class="admin-report-meta"><summary>CSP violation reports (${data.cspReports.length} recent)</summary><ul class="restore-preview-list">${data.cspReports.slice(0, 10).map((row) => `<li><strong>${escapeHTML(row.directive || "CSP")}</strong> · blocked ${escapeHTML(row.blocked || "unknown")} · ${escapeHTML(row.document || "")}${row.line ? ` · line ${Number(row.line) || 0}` : ""}</li>`).join("")}</ul></details>` : ""}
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

function panelDateTime(value) {
  if (!value) return "Unknown";
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return "Unknown";
  try {
    return new Date(time).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  } catch (error) {
    return new Date(time).toISOString().slice(0, 16).replace("T", " ");
  }
}

function panelHealthTone(status) {
  if (status === "ok") return "ok";
  if (status === "warn") return "warn";
  if (status === "fail" || status === "issue") return "bad";
  return "muted";
}

function panelHealthLabel(status) {
  if (status === "ok") return "OK";
  if (status === "warn") return "Warn";
  if (status === "fail") return "Failed";
  if (status === "issue") return "Incident";
  return "Waiting";
}

function panelHealthCheckDetail(row) {
  const d = row.details || {};
  if (row.key === "heartbeat") {
    return `HTTP ${d.statusCode || "—"} · v${d.version || (adminPanelData.monitoring && adminPanelData.monitoring.app.version) || "—"} · database ${d.databaseOk ? "OK" : "problem"} · ${Number(d.durationMs) || 0} ms`;
  }
  if (row.key === "responseTimes") {
    const cats = (d.categories && Object.values(d.categories)) || [];
    return cats.map((item) => `${item.label}: ${item.averageMs === null || typeof item.averageMs === "undefined" ? "no data" : `${item.averageMs} ms / ${item.limitMs} ms`}`).join(" · ") || "No samples yet.";
  }
  if (row.key === "telegramLink") {
    if (d.tokenSet === false) return "Bot is off on this server.";
    return `Handler: ${d.handler || "—"} · API: ${d.apiStatus || "—"} · waiting: ${Number(d.pending) || 0}${d.lastError ? ` · ${d.lastError}` : ""}`;
  }
  if (row.key === "database") {
    return `read ${d.readOk ? "OK" : "failed"} · write ${d.writeOk ? "OK" : "failed"} · size ${panelBytes(d.sizeBytes)} · backups ${Number(d.backups) || 0}${d.lastBackupAt ? ` · last ${panelDateTime(d.lastBackupAt)}` : ""}`;
  }
  if (row.key === "installFlow") {
    return `${Number(d.link) || 0} links · ${Number(d.start) || 0} bot starts · ${Number(d.complete) || 0} completed · ${Number(d.fail) || 0} failed (last ${Number(d.windowMinutes) || 60} min)`;
  }
  if (row.key === "scripted") {
    const steps = Array.isArray(d.steps) ? d.steps : [];
    return steps.map((step) => `${step.label}: ${step.ok ? "OK" : step.skipped ? "skipped" : "failed"}`).join(" · ") || "Not run yet.";
  }
  if (row.key === "certificate") {
    if (row.skipped) return row.cause || "No https host configured.";
    const cert = d.cert || {};
    const domain = d.domain || {};
    const certText = cert.daysLeft === null || typeof cert.daysLeft === "undefined" ? (cert.error || "certificate unknown") : `certificate ${cert.daysLeft} day(s)`;
    const domainText = domain.checked ? `domain ${domain.daysLeft} day(s)` : (domain.error || "domain not checked");
    return `${certText} · ${domainText}`;
  }
  if (row.key === "errors") return `${Number(d.recentTypes) || 0} type(s) in the last 5 minutes · ${Number(d.groups) || 0} group(s) tracked`;
  return "";
}

function renderAdminPanelHealth() {
  const data = adminPanelData;
  const m = data && data.monitoring;
  if (!m) return `<p class="panel-loading" role="status">Health data is not available. Press Refresh to load it.</p>`;
  const overall = m.overall || {};
  const app = m.app || {};
  const db = app.database || {};
  const checks = Array.isArray(m.checks) ? m.checks : [];
  const cards = checks.map((row) => {
    const detail = panelHealthCheckDetail(row);
    const tone = panelHealthTone(row.status);
    return `<article class="monitoring-card${tone === "bad" ? " is-bad" : tone === "warn" ? " is-warn" : ""}" data-health-card="${escapeHTML(row.key)}">
      <div class="monitoring-card-top">
        <strong>${escapeHTML(row.label)}</strong>
        <span class="panel-scan-chip panel-scan-chip--${tone}">${escapeHTML(panelHealthLabel(row.status))}</span>
      </div>
      <p class="monitoring-detail">${escapeHTML(detail || "No details yet.")}</p>
      ${row.cause ? `<p class="monitoring-cause">${escapeHTML(row.cause)}</p>` : ""}
      <p class="monitoring-time">${row.checkedAt ? `Checked ${escapeHTML(panelDateTime(row.checkedAt))}` : "Not checked yet"}</p>
    </article>`;
  }).join("");
  const responseCats = Object.values((m.responseTimes && m.responseTimes.categories) || {});
  const responseRows = responseCats.map((item) => {
    const tone = panelHealthTone(item.status);
    return `<article class="monitoring-card" data-health-response="${escapeHTML(item.kind)}">
      <div class="monitoring-card-top"><strong>${escapeHTML(item.label)}</strong><span class="panel-scan-chip panel-scan-chip--${tone}">${escapeHTML(panelHealthLabel(item.status))}</span></div>
      <p class="monitoring-detail">Average ${item.averageMs === null || typeof item.averageMs === "undefined" ? "—" : `${escapeHTML(String(item.averageMs))} ms`} / limit ${escapeHTML(String(item.limitMs))} ms · max ${item.maxMs === null || typeof item.maxMs === "undefined" ? "—" : `${escapeHTML(String(item.maxMs))} ms`}</p>
      <p class="monitoring-time">${Number(item.samples) || 0} samples in ${Number(item.windowSeconds) || 300}s · ${Number(item.slowCount) || 0} slow</p>
    </article>`;
  }).join("");
  const incidents = Array.isArray(m.incidents) ? m.incidents : [];
  const incidentsHTML = incidents.length
    ? `<ul class="monitoring-list">${incidents.slice(0, 20).map((row) => `<li class="monitoring-list-item" data-incident-status="${escapeHTML(row.status)}"><div class="monitoring-card-top"><strong>${escapeHTML(row.title)}</strong><span class="panel-scan-chip panel-scan-chip--${row.status === "open" ? "bad" : "ok"}">${row.status === "open" ? "Open" : "Resolved"}</span></div><p class="monitoring-detail">${escapeHTML(row.cause || "No cause recorded.")}</p><p class="monitoring-time">Start ${escapeHTML(panelDateTime(row.startedAt))}${row.endedAt ? ` · End ${escapeHTML(panelDateTime(row.endedAt))}` : " · End —"} · ${Number(row.durationSeconds) || 0}s</p></li>`).join("")}</ul>`
    : `<p class="panel-clear">${icon("check")}<span>No incidents recorded yet.</span></p>`;
  const errors = Array.isArray(m.errors) ? m.errors : [];
  const errorsHTML = errors.length
    ? `<ul class="monitoring-list">${errors.slice(0, 15).map((row) => `<li class="monitoring-list-item"><div class="monitoring-card-top"><strong>${escapeHTML(row.type || "Error")}</strong><span class="panel-scan-chip panel-scan-chip--warn">${Number(row.count) || 0} total</span></div><p class="monitoring-detail">${escapeHTML(row.context || "server")} · ${Number(row.windowCount) || 0} in the last 5 min · last ${escapeHTML(panelDateTime(row.lastAt))}</p><p class="monitoring-cause">${escapeHTML(row.lastMessage || row.message || "")}</p></li>`).join("")}</ul>`
    : `<p class="panel-clear">${icon("check")}<span>No server errors recorded.</span></p>`;
  const slow = Array.isArray(m.slowRequests) ? m.slowRequests : [];
  const slowHTML = slow.length
    ? `<ul class="monitoring-list">${slow.slice(0, 15).map((row) => `<li class="monitoring-list-item"><div class="monitoring-card-top"><strong>${escapeHTML(row.label || row.kind)}</strong><span class="panel-scan-chip panel-scan-chip--warn">${escapeHTML(String(row.durationMs))} ms</span></div><p class="monitoring-detail">${escapeHTML(row.method || "GET")} ${escapeHTML(row.path || "")} · HTTP ${Number(row.status) || 0} · limit ${escapeHTML(String(row.limitMs))} ms</p><p class="monitoring-time">${escapeHTML(panelDateTime(row.at))}</p></li>`).join("")}</ul>`
    : `<p class="panel-clear">${icon("check")}<span>No slow requests recorded.</span></p>`;
  const maintenance = m.maintenance || {};
  const maintenanceHTML = maintenance.active
    ? `<p class="monitoring-detail">Alerts are paused until <strong>${escapeHTML(panelDateTime(maintenance.until))}</strong>${maintenance.reason ? ` for ${escapeHTML(maintenance.reason)}` : ""}.</p><div class="monitoring-form"><button class="btn btn--light panel-btn" type="button" data-health-maintenance="resume">${icon("loop")}<span>Resume alerts</span></button></div>`
    : `<div class="monitoring-form">
        <label for="healthMaintMinutes">Pause alerts for minutes<input id="healthMaintMinutes" type="number" min="1" max="10080" value="60" inputmode="numeric"></label>
        <label for="healthMaintReason">Reason<input id="healthMaintReason" type="text" maxlength="120" placeholder="Planned maintenance"></label>
        <button class="btn btn--light panel-btn" type="button" data-health-maintenance="start">${icon("shield")}<span>Pause alerts</span></button>
      </div>`;
  const weekly = m.weekly || {};
  const report = weekly.lastReport;
  const weeklyHTML = report
    ? `Uptime ${report.uptimePercent === null || typeof report.uptimePercent === "undefined" ? "no samples" : `${report.uptimePercent}%`} · ${Number(report.slowPeriods) || 0} slow period(s) · ${Number(report.incidents) || 0} incident(s)`
    : `No weekly report sent yet. Next due ${escapeHTML(panelDateTime(weekly.nextDueAt))}.`;
  const alerts = Array.isArray(m.alerts) ? m.alerts : [];
  const alertsHTML = alerts.length
    ? `<ul class="monitoring-list">${alerts.slice(0, 10).map((row) => `<li class="monitoring-list-item"><div class="monitoring-card-top"><strong>${escapeHTML(row.title || "Alert")}</strong><span class="panel-scan-chip panel-scan-chip--${row.sent ? "ok" : "muted"}">${row.sent ? escapeHTML((row.channels || []).join(", ") || "sent") : row.skipped ? "Paused" : "Not sent"}</span></div><p class="monitoring-time">${escapeHTML(panelDateTime(row.at))}</p></li>`).join("")}</ul>`
    : `<p class="panel-clear">${icon("check")}<span>No alerts sent yet.</span></p>`;
  const schedule = m.schedule || {};
  return `
    <div class="monitoring-head">
      <div>
        <span class="panel-scan-chip panel-scan-chip--${panelHealthTone(overall.status)}">${escapeHTML(overall.label || "Health")}</span>
        <p class="panel-lead">Version ${escapeHTML(app.version || "—")} · uptime ${escapeHTML(panelUptime(app.uptimeSeconds))} · database ${panelBytes(db.sizeBytes)} · backup ${db.lastBackupAt ? escapeHTML(panelDateTime(db.lastBackupAt)) : "none"}</p>
      </div>
      <div class="monitoring-actions">
        <button class="btn btn--primary panel-btn" type="button" data-health-check>${icon("monitor")}<span>Run checks now</span></button>
        <button class="mini-link panel-refresh" type="button" data-panel-refresh>${icon("loop")}<span>Refresh</span></button>
      </div>
    </div>
    <p class="panel-note">Last run ${m.lastRunAt ? escapeHTML(panelDateTime(m.lastRunAt)) : "not yet"} · checks every ${Number(schedule.tickSeconds) || 60}s · slow limit home ${Number(((m.responseTimes || {}).categories || {}).home && m.responseTimes.categories.home.limitMs) || 1500} ms, API ${Number(((m.responseTimes || {}).categories || {}).api && m.responseTimes.categories.api.limitMs) || 800} ms, Mini App ${Number(((m.responseTimes || {}).categories || {}).miniapp && m.responseTimes.categories.miniapp.limitMs) || 1500} ms</p>
    <section class="panel-section" aria-labelledby="panelHealthChecksTitle">
      <div class="panel-section-head"><h3 id="panelHealthChecksTitle">Current state</h3><span class="panel-note">${Number(overall.openIncidents) || 0} open incident(s) · ${Number(overall.warnings) || 0} warning(s)</span></div>
      <div class="monitoring-grid">${cards || `<p class="panel-loading">No checks have run yet.</p>`}</div>
    </section>
    <section class="panel-section" aria-labelledby="panelHealthResponseTitle">
      <div class="panel-section-head"><h3 id="panelHealthResponseTitle">Response times</h3></div>
      <div class="monitoring-grid">${responseRows || `<p class="panel-loading">No response samples yet.</p>`}</div>
      <h4 class="monitoring-subhead">Slow requests</h4>
      ${slowHTML}
    </section>
    <section class="panel-section" aria-labelledby="panelHealthErrorsTitle">
      <div class="panel-section-head"><h3 id="panelHealthErrorsTitle">Server errors</h3></div>
      ${errorsHTML}
    </section>
    <section class="panel-section" aria-labelledby="panelHealthIncidentsTitle">
      <div class="panel-section-head"><h3 id="panelHealthIncidentsTitle">Incidents</h3></div>
      ${incidentsHTML}
    </section>
    <section class="panel-section" aria-labelledby="panelHealthMaintenanceTitle">
      <div class="panel-section-head"><h3 id="panelHealthMaintenanceTitle">Planned maintenance</h3><span class="panel-scan-chip panel-scan-chip--${maintenance.active ? "warn" : "muted"}">${maintenance.active ? "Paused" : "Alerts on"}</span></div>
      ${maintenanceHTML}
      <p class="panel-note">Alerts go to linked admin Telegram chats and admin email when configured. During maintenance, alerts are logged as paused instead of sent.</p>
    </section>
    <section class="panel-section" aria-labelledby="panelHealthWeeklyTitle">
      <div class="panel-section-head"><h3 id="panelHealthWeeklyTitle">Weekly report</h3></div>
      <p class="monitoring-detail">${weeklyHTML}</p>
      <p class="panel-note">${weekly.lastSentAt ? `Last sent ${escapeHTML(panelDateTime(weekly.lastSentAt))}.` : "The summary is sent after seven days of monitoring."}</p>
    </section>
    <section class="panel-section" aria-labelledby="panelHealthAlertsTitle">
      <div class="panel-section-head"><h3 id="panelHealthAlertsTitle">Recent alerts</h3></div>
      ${alertsHTML}
    </section>`;
}

async function runAdminPanelHealthCheck(button) {
  if (!button || button.disabled) return;
  const kind = button.dataset.healthCheck || "";
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  try {
    const data = await apiFetch("admin/monitoring/check", { method: "POST", body: kind ? { kinds: [kind] } : {} });
    if (adminPanelData && data && data.monitoring) adminPanelData.monitoring = data.monitoring;
    renderAdminPanel();
    showToast(kind ? "Health check finished." : "Health checks finished.");
  } catch (error) {
    button.disabled = false;
    button.removeAttribute("aria-busy");
    showToast(error.message || "Could not run the health checks.");
  }
}

async function setAdminPanelMaintenance(button, action) {
  if (!button || button.disabled) return;
  let body;
  if (action === "resume") {
    body = { cancel: true };
  } else {
    const minutesEl = $("#healthMaintMinutes");
    const reasonEl = $("#healthMaintReason");
    const minutes = Number(minutesEl && minutesEl.value) || 0;
    if (minutes < 1 || minutes > 10080) {
      showToast("Enter how long alerts should pause, from 1 minute to 7 days.");
      if (minutesEl) minutesEl.focus();
      return;
    }
    body = { minutes, reason: (reasonEl && reasonEl.value) || "Planned maintenance" };
  }
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  try {
    const data = await apiFetch("admin/monitoring/maintenance", { method: "POST", body });
    if (adminPanelData && data && data.monitoring) adminPanelData.monitoring = data.monitoring;
    renderAdminPanel();
    showToast(action === "resume" ? "Health alerts are on again." : "Health alerts are paused for maintenance.");
  } catch (error) {
    button.disabled = false;
    button.removeAttribute("aria-busy");
    showToast(error.message || "Could not change the maintenance pause.");
  }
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

function panelApprovalsHTML() {
  const approvals = (adminPanelData && Array.isArray(adminPanelData.approvals)) ? adminPanelData.approvals : [];
  if (!approvals.length) return "";
  const me = currentUser ? currentUser.id : "";
  const rows = approvals.map((row) => {
    const id = escapeHTML(row.id || "");
    const own = row.requestedBy === me;
    const actions = own
      ? `<span class="panel-count-line">Waiting for another reviewer</span>`
      : `<div class="admin-report-actions"><button class="sub-btn sub-btn--approve" type="button" data-panel-approval-id="${id}" data-panel-approval-action="approve">${icon("check")}<span>Approve</span></button><button class="sub-btn sub-btn--withdraw" type="button" data-panel-approval-id="${id}" data-panel-approval-action="reject">${icon("close")}<span>Reject</span></button></div>`;
    return `<article class="admin-report"><div class="admin-report-top"><strong>${escapeHTML(row.summary || row.action || "Reviewer action")}</strong><span class="admin-report-ref">${escapeHTML(String(row.action || "").toUpperCase())}</span></div><p class="admin-report-when">Requested by ${escapeHTML(row.requestedByName || row.requestedByEmail || "a reviewer")} · ${escapeHTML(panelDate(row.requestedAt))} · expires ${escapeHTML(panelDate(row.expiresAt))}</p>${actions}</article>`;
  }).join("");
  return `<section class="panel-section" aria-labelledby="panelApprovalsTitle"><div class="panel-section-head"><h3 id="panelApprovalsTitle">Waiting for a second reviewer</h3></div><p class="panel-note">Role changes, live listing takedowns, and backup restores need two reviewers when the store has two or more active reviewers. Another reviewer must approve these requests.</p><div class="admin-report-list">${rows}</div></section>`;
}

async function handleAdminApproval(id, action, button) {
  if (!id || !action || adminPanelBusy) return;
  const row = ((adminPanelData && adminPanelData.approvals) || []).find((item) => item.id === id);
  const body = {};
  if (action === "approve" && row && row.action === "restore") {
    const password = window.prompt("Enter your reviewer password to approve the restore.");
    if (!password) return;
    body.confirmPassword = password;
  }
  adminPanelBusy = true;
  if (button) { button.disabled = true; button.classList.add("is-loading"); }
  try {
    const data = await apiFetch(`admin/approvals/${encodeURIComponent(id)}/${action}`, { method: "POST", body });
    adminPanelData = data;
    adminPanelLoadedAt = Date.now();
    adminPanelError = "";
    renderAdminPanel();
    showToast((data.approvalResult && data.approvalResult.message) || (action === "approve" ? "Request approved." : "Request rejected."));
    if (action === "approve" && row && row.action === "restore") { try { await loadPublished(); } catch (error) { /* panel data is fresh */ } }
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      adminPanelDialog.close();
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not update the approval request.");
    if (button) { button.disabled = false; button.classList.remove("is-loading"); }
  } finally {
    adminPanelBusy = false;
  }
}

function renderAdminPanelAccounts() {
  const users = adminPanelData.overview.users;
  const invites = adminPanelData.invites || [];
  const all = adminPanelData.users || [];
  return `<p class="panel-lead">${users.total} account${users.total === 1 ? "" : "s"}: ${users.reviewers} reviewer${users.reviewers === 1 ? "" : "s"}, ${users.suspended} suspended, ${users.unverified} unverified${invites.length ? `, ${invites.length} pending invite${invites.length === 1 ? "" : "s"}` : ""}. A reviewer can open this panel, review submissions, and change these settings. Suspending signs the account out on every device and blocks sign-in; its saved list and submissions stay. Use Reset password to make a one-time link for an account when email is off, and Sign out sessions to end every signed-in device for it.</p>
    ${panelApprovalsHTML()}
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
      const value = key === "live" ? (data.live || []).length : key === "users" ? data.overview.users.total : key === "reports" ? data.overview.reports : key === "community" ? ((data.overview.community && data.overview.community.openReports) || 0) : 0;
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
  else if (adminPanelTab === "community") html = typeof window.socialAdminCommunityHTML === "function" ? window.socialAdminCommunityHTML() : `<p class="panel-loading" role="status">Loading community…</p>`;
  else if (adminPanelTab === "settings") html = renderAdminPanelSettings();
  else if (adminPanelTab === "log") html = renderAdminPanelLog();
  else if (adminPanelTab === "health") html = renderAdminPanelHealth();
  else html = renderAdminPanelOverview();
  adminPanelBody.innerHTML = html;
  if (adminPanelTab === "users") renderAdminPanelUserList();
  else if (adminPanelTab === "listings") {
    renderAdminPanelListingList();
    renderAdminPanelTakenDown();
  } else if (adminPanelTab === "reports") renderAdminPanelReportList();
  else if (adminPanelTab === "community" && typeof window.socialAdminCommunityReady === "function") window.socialAdminCommunityReady();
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
    showToast(data && data.pendingApproval ? (data.message || "Role change sent to another reviewer for approval.") : (role === "admin" ? "Reviewer access granted. Their sessions ended." : "Reviewer access removed. Their sessions ended."));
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
    showToast(data && data.pendingApproval ? (data.message || "Suspension sent to another reviewer for approval.") : (suspended ? "Account suspended and signed out on every device" : "Account restored. The owner can sign in again."));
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
    showToast(data && data.pendingApproval ? (data.message || "Takedown sent to another reviewer for approval.") : "Listing taken down. The builder got your note.");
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
