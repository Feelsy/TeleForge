/* =========================================================
   TeleForge — install hub: one-tap links, permissions,
   compatibility, demo, updates, rollback, and install center.
   Loaded after social.js. Uses shared page helpers.
   ========================================================= */
(function () {
  "use strict";

  const detailView = document.getElementById("detailView");
  const state = {
    extId: "",
    data: null,
    loading: false,
    error: "",
    loadSeq: 0,
    renderVersion: 0,
    context: "private",
    selectedOptional: null,
    compatibility: null,
    compatSeq: 0,
    linkBusy: false,
    linkResult: null,
    qrShown: false,
    demo: null,
    demoOpen: false,
    demoBusy: false,
    installed: [],
    busies: {},
    confirmRemoveId: "",
    centerLoaded: false,
    centerLoading: false,
    centerConfirmRemoveId: "",
    centerError: "",
    centerInstalls: [],
    centerSeq: 0,
    builderBusy: false,
    builderMessage: ""
  };

  function toast(message) {
    if (typeof showToast === "function") showToast(message);
  }

  function extById(id) {
    return EXTENSIONS.find((item) => item.id === id) || null;
  }

  function contextLabel(context) {
    return context === "group" ? "Group" : context === "channel" ? "Channel" : "Private chat";
  }

  function currentDetailExt() {
    const match = window.location.hash.match(/^#\/extension\/([\w-]+)$/);
    return match ? extById(match[1]) : null;
  }

  function detectTelegramClient() {
    const webApp = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
    const ua = String((navigator && navigator.userAgent) || "");
    let platform = "";
    let version = "";
    try {
      if (webApp) {
        platform = String(webApp.platform || "");
        version = String(webApp.version || "");
      }
    } catch (error) {
      platform = "";
      version = "";
    }
    if (!version) {
      const match = ua.match(/Telegram[\/ ]([0-9.]+)/i);
      if (match) version = match[1];
    }
    const lower = platform.toLowerCase();
    let client = "";
    if (lower === "ios") client = "Telegram iOS";
    else if (lower === "android") client = "Telegram Android";
    else if (lower === "web") client = "Telegram Web";
    else if (lower === "tdesktop" || lower === "macos" || lower === "unix") client = "Telegram Desktop";
    else if (/TelegramBot/i.test(ua)) client = "Telegram Web";
    else if (/Telegram/i.test(ua)) client = "Telegram app";
    if (!platform) {
      if (/Android/i.test(ua)) platform = "android";
      else if (/iPhone|iPad|iPod/i.test(ua)) platform = "ios";
      else if (/Windows|Macintosh|Linux|CrOS/i.test(ua)) platform = "desktop";
      else if (/Telegram/i.test(ua)) platform = "web";
    }
    return { client: client || "Web browser", version, platform };
  }

  function ensureDetailContainer(ext) {
    if (!detailView) return null;
    const existing = detailView.querySelector("[data-install-hub]");
    if (existing && existing.getAttribute("data-install-hub") === ext.id) return existing;
    const layout = detailView.querySelector(".detail-layout");
    if (!layout || !layout.parentNode) return null;
    const section = document.createElement("section");
    section.className = "install-hub";
    section.id = "installHub";
    section.setAttribute("data-install-hub", ext.id);
    section.setAttribute("aria-label", `Install ${ext.name} in Telegram`);
    layout.parentNode.insertBefore(section, layout);
    return section;
  }

  function compatibilityHTML() {
    const check = state.compatibility;
    if (!check) {
      return `<div class="install-compat install-compat--loading" data-hub-compat role="status">${icon("loop")}<span>Checking your Telegram client…</span></div>`;
    }
    const tone = check.supported ? (check.warnings && check.warnings.length ? "warn" : "ok") : "bad";
    const detected = check.detected && check.detected.found
      ? [check.detected.client, check.detected.version, check.detected.platform].filter(Boolean).join(" · ")
      : "No Telegram client detected";
    const warnings = Array.isArray(check.warnings) && check.warnings.length
      ? `<ul class="install-warnings">${check.warnings.map((item) => `<li>${escapeHTML(item)}</li>`).join("")}</ul>`
      : "";
    return `<div class="install-compat install-compat--${tone}" data-hub-compat role="status">
        <span class="install-compat-icon" aria-hidden="true">${icon(tone === "ok" ? "check" : tone === "warn" ? "bolt" : "close")}</span>
        <div><strong>${escapeHTML(check.label || "Compatibility checked")}</strong><span>${escapeHTML(detected)}</span>${warnings}</div>
      </div>`;
  }

  function permissionsHTML(data) {
    const selected = state.selectedOptional || new Set();
    const rows = (Array.isArray(data.permissions) ? data.permissions : []).map((permission) => {
      const contextRequired = permission.required || (permission.id === "groups" && state.context !== "private");
      const checked = contextRequired || selected.has(permission.id);
      const tag = contextRequired ? "Required" : "Optional";
      return `<li class="install-perm${contextRequired ? " install-perm--required" : ""}">
          <label class="notify-check">
            <input type="checkbox" data-hub-perm="${escapeHTML(permission.id)}"${checked ? " checked" : ""}${contextRequired ? " disabled" : ""}>
            <span><strong>${escapeHTML(permission.label)}</strong> <em class="install-perm-tag${contextRequired ? "" : " install-perm-tag--optional"}">${tag}</em></span>
          </label>
          <p class="form-note">${escapeHTML(permission.why || "")}${permission.id === "groups" && state.context !== "private" ? " This permission is required for groups and channels." : ""}</p>
        </li>`;
    }).join("");
    return rows ? `<ul class="install-perm-list">${rows}</ul>` : `<p class="form-note">This tool asks for no extra permissions.</p>`;
  }

  function bundleHTML(data) {
    const items = Array.isArray(data.bundle) ? data.bundle : [];
    if (!items.length) return "";
    return `<div class="install-bundle"><h3>Included in this install</h3><ul class="install-bundle-list">${items.map((item) => `
        <li class="install-bundle-item"><span class="install-bundle-type">${escapeHTML(item.type)}</span><div><strong>${escapeHTML(item.label)}</strong><span>${escapeHTML(item.detail || "")}</span></div></li>`).join("")}</ul></div>`;
  }

  function linkResultHTML(data) {
    const result = state.linkResult;
    if (!result) return "";
    const url = result.links && result.links[state.context] ? result.links[state.context] : "";
    if (!url) return "";
    const qr = state.qrShown && result.qrSvg ? `<div class="install-qr" data-hub-qr-box>${result.qrSvg}<p class="form-note">Scan this code with your phone camera to open Telegram. It works once and expires in 30 minutes.</p></div>` : "";
    return `<div class="install-link-result" data-hub-link-result role="status">
        <p class="form-note"><strong>Install link ready.</strong> Open Telegram, press Start, and choose the permissions. The link works once and expires in 30 minutes.</p>
        <div class="install-link-actions">
          <a class="btn btn--primary" href="${escapeHTML(url)}" target="_blank" rel="noopener noreferrer" data-hub-open>${icon("send")}<span>Open Telegram</span></a>
          <button class="btn btn--light" type="button" data-hub-copy-link>${icon("copy")}<span>Copy link</span></button>
        </div>
        ${qr}
      </div>`;
  }

  function installedHTML(data) {
    const rows = Array.isArray(data.installed) ? data.installed : [];
    if (!rows.length) return "";
    return `<div class="install-owned" data-hub-owned>
        <h3>Your installed copies</h3>
        ${rows.map((item) => {
          const update = item.pendingUpdate;
          const updateHTML = update ? `
            <div class="install-update-card">
              <div><span class="verified-badge">${icon("check")} ${update.verified ? "Verified builder" : "Builder"}: ${escapeHTML(update.builder && update.builder.name ? update.builder.name : "Builder")}</span>
              <strong>Update v${escapeHTML(update.version)}: ${escapeHTML(update.title)}</strong></div>
              ${Array.isArray(update.changes) && update.changes.length ? `<ul>${update.changes.map((change) => `<li>${escapeHTML(change)}</li>`).join("")}</ul>` : ""}
              ${update.notes ? `<p class="form-note">${escapeHTML(update.notes)}</p>` : ""}
              <button class="btn btn--light" type="button" data-hub-update="${escapeHTML(item.id)}"${state.busies[item.id] ? " disabled" : ""}>${icon("arrow-right")}<span>Approve update v${escapeHTML(update.version)}</span></button>
            </div>` : "";
          const rollbackHTML = item.previous ? `<button class="btn btn--light" type="button" data-hub-rollback="${escapeHTML(item.id)}"${state.busies[item.id] ? " disabled" : ""}>${icon("loop")}<span>Roll back to v${escapeHTML(item.previous.version)}</span></button>` : "";
          const removeLabel = state.confirmRemoveId === item.id ? "Confirm remove and delete data" : "Remove";
          return `<div class="install-owned-row">
              <div class="install-owned-head">
                <strong>${contextLabel(item.context)} · v${escapeHTML(item.version)}</strong>
                <span>${escapeHTML(item.chatTitle || "Your chat")} · ${item.permissions.filter((p) => p.granted).length} of ${item.permissions.length} permissions</span>
              </div>
              ${updateHTML}
              <div class="install-owned-actions">
                ${rollbackHTML}
                <button class="btn btn--light install-remove-btn${state.confirmRemoveId === item.id ? " is-confirming" : ""}" type="button" data-hub-remove="${escapeHTML(item.id)}"${state.busies[item.id] ? " disabled" : ""}>${icon("close")}<span>${removeLabel}</span></button>
              </div>
            </div>`;
        }).join("")}
      </div>`;
  }

  function demoHTML(data) {
    if (!state.demoOpen) return "";
    if (state.demoBusy) return `<div class="install-demo" data-hub-demo role="status"><p class="form-note">Loading demo…</p></div>`;
    const demo = state.demo || data.demo;
    if (!demo) return "";
    const messages = Array.isArray(demo.messages) ? demo.messages : [];
    return `<div class="install-demo" data-hub-demo aria-label="${escapeHTML(demo.title || "Demo")}">
        <div class="install-demo-head"><strong>${escapeHTML(demo.title || "Try a demo")}</strong><span>Sample data only · no account or chat is used</span></div>
        <div class="install-demo-chat">${messages.map((message) => `<div class="install-demo-bubble install-demo-bubble--${message.from === "user" ? "user" : "bot"}"><small>${message.from === "user" ? "You" : escapeHTML(data.name || "Tool")}</small><p>${escapeHTML(message.text)}</p></div>`).join("")}</div>
        <p class="form-note">Nothing you type here is sent. Install the tool to use it with real chats.</p>
      </div>`;
  }

  function installHubHTML(ext, data) {
    const incompatible = Boolean(state.compatibility && state.compatibility.supported === false);
    const disabled = state.loading || state.linkBusy || incompatible;
    const contextNote = incompatible
      ? `This tool does not work in ${contextLabel(state.context).toLowerCase()}s. Pick another chat type or check the listing details.`
      : state.context === "private"
        ? "Open in your private chat with the TeleForge bot."
        : state.context === "group"
          ? "Only a group admin can add this tool. Telegram will ask you to pick a group and approve admin rights."
          : "Only a channel admin can add this tool. Telegram will ask you to pick a channel and approve admin rights.";
    const addLabel = state.linkBusy ? "Making link…" : "Add to Telegram";
    return `<div class="install-hub-card">
        <div class="install-hub-head">
          <div>
            <span class="eyebrow"><span class="eyebrow-line" aria-hidden="true"></span>Install hub</span>
            <h2>Install <em>${escapeHTML(data.name)}</em> without copy and paste.</h2>
            <p class="install-hint">Pick a chat, check what the tool can access, and open Telegram. The bot walks you through the rest.</p>
          </div>
          ${compatibilityHTML()}
        </div>
        <div class="install-context" role="group" aria-label="Where to install">
          ${["private", "group", "channel"].map((context) => `<button class="install-context-btn${state.context === context ? " is-active" : ""}" type="button" data-hub-context="${context}" aria-pressed="${state.context === context}">${contextLabel(context)}</button>`).join("")}
        </div>
        <p class="form-note" data-hub-context-note>${contextNote}</p>
        <fieldset class="install-perms"><legend>What this tool can access</legend>
          <p class="form-note">Required permissions stay on. You can turn off any optional permission before you install.</p>
          ${permissionsHTML(data)}
        </fieldset>
        ${bundleHTML(data)}
        <div class="install-hub-actions">
          <button class="btn btn--primary" type="button" data-hub-add${disabled ? " disabled" : ""}>${icon("send")}<span>${addLabel}</span></button>
          <button class="btn btn--light" type="button" data-hub-qr${disabled ? " disabled" : ""}>${icon("grid")}<span>Show QR code</span></button>
          <button class="btn btn--light" type="button" data-hub-demo-toggle>${icon("sparkles")}<span>${state.demoOpen ? "Hide demo" : "Try demo"}</span></button>
        </div>
        <p class="form-note" data-hub-setup-note>One link saves this tool's setup: menu button, commands, and message delivery. It expires in 30 minutes.</p>
        ${linkResultHTML(data)}
        ${demoHTML(data)}
        ${installedHTML(data)}
        <div class="install-hub-error" data-hub-error role="alert"${state.error ? "" : " hidden"}>${escapeHTML(state.error || "")}</div>
      </div>`;
  }

  function renderDetail(ext, container) {
    if (!container) return;
    container.dataset.renderVersion = String(state.renderVersion);
    if (state.loading && !state.data) {
      container.innerHTML = `<div class="install-hub-card install-hub-card--loading" role="status"><p class="form-note">Checking install options for ${escapeHTML(ext.name)}…</p></div>`;
      return;
    }
    if (state.error && !state.data) {
      container.innerHTML = `<div class="install-hub-card"><p class="form-note" role="alert">${escapeHTML(state.error)}</p><button class="btn btn--light" type="button" data-hub-retry>${icon("loop")}<span>Try again</span></button></div>`;
      return;
    }
    if (state.data) container.innerHTML = installHubHTML(ext, state.data);
  }

  function renderCurrent() {
    const ext = currentDetailExt();
    if (!ext) return;
    const container = ensureDetailContainer(ext);
    if (container) renderDetail(ext, container);
  }

  function resetForExt(extId) {
    state.extId = extId;
    state.data = null;
    state.loading = false;
    state.error = "";
    state.context = "private";
    state.selectedOptional = null;
    state.compatibility = null;
    state.linkResult = null;
    state.qrShown = false;
    state.demo = null;
    state.demoOpen = false;
    state.demoBusy = false;
    state.busies = {};
    state.confirmRemoveId = "";
    state.renderVersion += 1;
  }

  async function loadCompatibility(extId, context) {
    const seq = (state.compatSeq += 1);
    const detected = detectTelegramClient();
    try {
      const data = await apiFetch(`extensions/${encodeURIComponent(extId)}/compatibility`, {
        method: "POST",
        body: { ...detected, context }
      });
      if (seq !== state.compatSeq || state.extId !== extId) return;
      state.compatibility = data;
      state.renderVersion += 1;
      renderCurrent();
    } catch (error) {
      if (seq !== state.compatSeq || state.extId !== extId) return;
      state.compatibility = {
        supported: true,
        label: "Could not check this Telegram client",
        warnings: [error.message || "Check the listing details before you install."],
        detected: { found: true, ...detected }
      };
      state.renderVersion += 1;
      renderCurrent();
    }
  }

  async function loadHub(extId, { force = false } = {}) {
    if (!force && state.loading && state.extId === extId) return;
    const seq = (state.loadSeq += 1);
    if (state.extId !== extId) resetForExt(extId);
    state.loading = true;
    state.error = "";
    state.renderVersion += 1;
    renderCurrent();
    try {
      const data = await apiFetch(`extensions/${encodeURIComponent(extId)}/install?context=${encodeURIComponent(state.context)}`);
      if (seq !== state.loadSeq || state.extId !== extId) return;
      state.data = data;
      state.loading = false;
      if (!state.selectedOptional) {
        state.selectedOptional = new Set((Array.isArray(data.permissions) ? data.permissions : []).filter((p) => !p.required).map((p) => p.id));
      }
      state.renderVersion += 1;
      renderCurrent();
      await loadCompatibility(extId, state.context);
    } catch (error) {
      if (seq !== state.loadSeq || state.extId !== extId) return;
      state.loading = false;
      state.error = error.message || "Could not load install options. Try again.";
      state.renderVersion += 1;
      renderCurrent();
    }
  }

  function refreshDetail() {
    const ext = currentDetailExt();
    if (!ext || !detailView || detailView.hidden) return;
    const container = ensureDetailContainer(ext);
    if (!container) return;
    if (state.extId !== ext.id) {
      resetForExt(ext.id);
      loadHub(ext.id, { force: true });
      return;
    }
    if (!state.data && !state.loading && !state.error) {
      loadHub(ext.id);
      return;
    }
    if (container.dataset.renderVersion !== String(state.renderVersion)) {
      renderDetail(ext, container);
    }
  }

  async function makeInstallLink({ showQr = false, open = false } = {}) {
    const ext = currentDetailExt();
    const data = state.data;
    if (!ext || !data || state.linkBusy) return;
    if (state.compatibility && state.compatibility.supported === false) {
      toast(`This tool does not work in ${contextLabel(state.context).toLowerCase()}s. Choose another chat type.`);
      return;
    }
    const user = typeof currentUser !== "undefined" ? currentUser : null;
    if (!user) {
      toast("Sign in to add this tool in one tap.");
      if (typeof openAccountDialog === "function") {
        openAccountDialog({ mode: "signin", lead: "Sign in to add this tool to Telegram and keep your installed tools on every device." });
      }
      return;
    }
    state.linkBusy = true;
    state.error = "";
    state.linkResult = null;
    state.qrShown = showQr;
    state.renderVersion += 1;
    renderCurrent();
    try {
      const result = await apiFetch(`extensions/${encodeURIComponent(ext.id)}/install/link`, {
        method: "POST",
        body: {
          context: state.context,
          optionalPermissions: Array.from(state.selectedOptional || [])
        }
      });
      state.linkBusy = false;
      state.linkResult = result;
      state.qrShown = showQr;
      state.renderVersion += 1;
      renderCurrent();
      toast(showQr ? "QR code ready. Scan it with your phone camera." : "Install link ready. Open Telegram to finish.");
      if (open && !showQr) {
        const url = result.links && result.links[state.context];
        if (url && typeof openTelegramHandoffURL === "function") {
          window.setTimeout(() => openTelegramHandoffURL(url, url, false), 60);
        }
      }
    } catch (error) {
      state.linkBusy = false;
      state.linkResult = null;
      state.error = error.message || "Could not make the install link. Try again.";
      state.renderVersion += 1;
      renderCurrent();
    }
  }

  async function toggleDemo() {
    const ext = currentDetailExt();
    if (!ext || !state.data) return;
    state.demoOpen = !state.demoOpen;
    state.renderVersion += 1;
    renderCurrent();
    if (!state.demoOpen || state.demo) return;
    state.demoBusy = true;
    state.renderVersion += 1;
    renderCurrent();
    try {
      state.demo = await apiFetch(`extensions/${encodeURIComponent(ext.id)}/demo`);
    } catch (error) {
      state.demo = null;
      toast(error.message || "Could not load the demo.");
    } finally {
      state.demoBusy = false;
      state.renderVersion += 1;
      renderCurrent();
    }
  }

  function replaceInstall(install) {
    if (!state.data) return;
    const rows = Array.isArray(state.data.installed) ? state.data.installed.slice() : [];
    const index = rows.findIndex((row) => row.id === install.id);
    if (index === -1) rows.push(install);
    else rows[index] = install;
    state.data.installed = rows;
  }

  async function updateInstall(id) {
    if (!id || state.busies[id]) return;
    state.busies[id] = true;
    state.renderVersion += 1;
    renderCurrent();
    try {
      const result = await apiFetch(`installs/${encodeURIComponent(id)}/update`, { method: "POST", body: {} });
      replaceInstall(result.install);
      state.centerLoaded = false;
      toast(`Updated to v${result.install.version}.`);
    } catch (error) {
      toast(error.message || "Could not apply this update.");
    } finally {
      delete state.busies[id];
      state.renderVersion += 1;
      renderCurrent();
      renderCenter();
    }
  }

  async function rollbackInstall(id) {
    if (!id || state.busies[id]) return;
    state.busies[id] = true;
    state.renderVersion += 1;
    renderCurrent();
    try {
      const result = await apiFetch(`installs/${encodeURIComponent(id)}/rollback`, { method: "POST", body: {} });
      replaceInstall(result.install);
      state.centerLoaded = false;
      toast(`Rolled back to v${result.install.version}.`);
    } catch (error) {
      toast(error.message || "Could not roll back this tool.");
    } finally {
      delete state.busies[id];
      state.renderVersion += 1;
      renderCurrent();
      renderCenter();
    }
  }

  async function removeInstall(id, button) {
    if (!id || state.busies[id]) return;
    if (state.confirmRemoveId !== id) {
      state.confirmRemoveId = id;
      state.centerConfirmRemoveId = id;
      state.renderVersion += 1;
      renderCurrent();
      renderCenter();
      return;
    }
    state.busies[id] = true;
    state.renderVersion += 1;
    renderCurrent();
    renderCenter();
    try {
      const result = await apiFetch(`installs/${encodeURIComponent(id)}`, { method: "DELETE" });
      state.data.installed = (state.data.installed || []).filter((row) => row.id !== id);
      state.centerInstalls = result.installs || [];
      state.confirmRemoveId = "";
      state.centerConfirmRemoveId = "";
      state.centerLoaded = true;
      toast(result.message || "Tool removed and saved data deleted.");
    } catch (error) {
      toast(error.message || "Could not remove this tool.");
    } finally {
      delete state.busies[id];
      state.renderVersion += 1;
      renderCenter();
      renderCurrent();
    }
  }

  /* ---------- Install center in My extensions ---------- */
  function centerHTML() {
    const user = typeof currentUser !== "undefined" ? currentUser : null;
    if (!user) {
      return `<section class="install-center" data-install-center><h3>Installed tools</h3><p class="form-note">Sign in to see tools you installed in Telegram. Remove a tool and delete its data from there.</p></section>`;
    }
    const rows = Array.isArray(state.centerInstalls) ? state.centerInstalls : [];
    const list = state.centerLoading
      ? `<p class="form-note" role="status">Loading installed tools…</p>`
      : state.centerError
        ? `<p class="form-note" role="alert">${escapeHTML(state.centerError)}</p><button class="btn btn--light" type="button" data-hub-center-retry>${icon("loop")}<span>Try again</span></button>`
        : rows.length
          ? `<ul class="install-center-list">${rows.map((item) => {
            const update = item.pendingUpdate;
            const updateHTML = update ? `<div class="install-update-card">
                <span class="verified-badge">${icon("check")} ${update.verified ? "Verified builder" : "Builder"}: ${escapeHTML(update.builder && update.builder.name ? update.builder.name : "Builder")}</span>
                <strong>Update v${escapeHTML(update.version)}: ${escapeHTML(update.title)}</strong>
                ${Array.isArray(update.changes) && update.changes.length ? `<ul>${update.changes.map((change) => `<li>${escapeHTML(change)}</li>`).join("")}</ul>` : ""}
                <div class="install-owned-actions"><button class="btn btn--light" type="button" data-hub-center-update="${escapeHTML(item.id)}"${state.busies[item.id] ? " disabled" : ""}>${icon("arrow-right")}<span>Approve update v${escapeHTML(update.version)}</span></button></div>
              </div>` : "";
            const rollbackHTML = item.previous ? `<button class="btn btn--light" type="button" data-hub-center-rollback="${escapeHTML(item.id)}"${state.busies[item.id] ? " disabled" : ""}>${icon("loop")}<span>Roll back to v${escapeHTML(item.previous.version)}</span></button>` : "";
            const confirming = state.centerConfirmRemoveId === item.id;
            return `<li class="install-center-item">
                <div class="install-center-head"><div><strong>${escapeHTML(item.name)} <small>v${escapeHTML(item.version)}</small></strong><span>${contextLabel(item.context)} · ${escapeHTML(item.chatTitle || "Your chat")} · ${item.permissions.filter((p) => p.granted).length} of ${item.permissions.length} permissions</span></div><a class="mini-link" href="#/extension/${escapeHTML(item.extId)}" data-close-library>Open listing</a></div>
                <p class="form-note">Allowed: ${escapeHTML(item.permissions.filter((p) => p.granted).map((p) => p.label).join(", ") || "Automatically connected")}. Data stored: version, permissions, chat label, and setup choices.</p>
                ${updateHTML}
                <div class="install-owned-actions">
                  ${rollbackHTML}
                  <button class="btn btn--light install-remove-btn${confirming ? " is-confirming" : ""}" type="button" data-hub-center-remove="${escapeHTML(item.id)}"${state.busies[item.id] ? " disabled" : ""}>${icon("close")}<span>${confirming ? "Confirm remove and delete data" : "Remove and delete data"}</span></button>
                </div>
              </li>`;
          }).join("")}</ul>`
          : `<p class="form-note">No tools installed yet. Open any listing and press <strong>Add to Telegram</strong> to install it in a chat, group, or channel.</p>`;
    const myListings = EXTENSIONS.filter((ext) => ext.community && ext.owner && currentUser && ext.owner.id === currentUser.id);
    const builderForm = myListings.length ? `<form class="install-update-form" data-hub-builder-form novalidate>
          <h4>Publish a verified update</h4>
          <p class="form-note">Installed users see the change summary and your builder name. They can approve the update or roll back.</p>
          <div class="field"><label for="hubBuilderListing">Listing</label><select id="hubBuilderListing" data-hub-builder-listing>${myListings.map((ext) => `<option value="${escapeHTML(ext.id)}">${escapeHTML(ext.name)}</option>`).join("")}</select></div>
          <div class="field-row"><div class="field"><label for="hubBuilderVersion">New version</label><input id="hubBuilderVersion" data-hub-builder-version type="text" maxlength="20" placeholder="1.1.0" autocomplete="off"></div><div class="field"><label for="hubBuilderTitle">Title</label><input id="hubBuilderTitle" data-hub-builder-title type="text" maxlength="80" placeholder="Faster replies" autocomplete="off"></div></div>
          <div class="field"><label for="hubBuilderChanges">Changes (one per line)</label><textarea id="hubBuilderChanges" data-hub-builder-changes rows="2" maxlength="800" placeholder="New permission: read channel posts&#10;Faster start command"></textarea></div>
          <div class="field-row"><div class="field"><label for="hubBuilderMenu">Menu button label (optional)</label><input id="hubBuilderMenu" data-hub-builder-menu type="text" maxlength="32" placeholder="Keep current" autocomplete="off"></div><div class="field"><label for="hubBuilderDelivery">Message delivery</label><select id="hubBuilderDelivery" data-hub-builder-delivery><option value="">Keep current</option><option value="chat">Chat</option><option value="webhook">Webhook</option><option value="polling">Polling</option></select></div></div>
          <button class="btn btn--light" type="submit"${state.builderBusy ? " disabled" : ""}>${icon("arrow-right")}<span>${state.builderBusy ? "Publishing…" : "Publish update"}</span></button>
          ${state.builderMessage ? `<p class="form-note" role="status">${escapeHTML(state.builderMessage)}</p>` : ""}
        </form>` : "";
    return `<section class="install-center" data-install-center aria-labelledby="installCenterTitle">
        <div class="install-center-top"><div><h3 id="installCenterTitle">Installed tools <span class="count-pill">${rows.length}</span></h3><p class="form-note">Tools you installed in Telegram. Remove one to delete its saved data here.</p></div><button class="mini-link" type="button" data-hub-center-refresh>${icon("loop")}<span>Refresh</span></button></div>
        ${list}${builderForm}
      </section>`;
  }

  function ensureCenter() {
    const panel = document.getElementById("libraryPanelSaved");
    if (!panel) return null;
    let section = panel.querySelector("[data-install-center]");
    if (!section) {
      section = document.createElement("section");
      section.className = "install-center";
      section.setAttribute("data-install-center", "");
      const note = document.getElementById("libraryNote");
      if (note && note.parentNode === panel) panel.insertBefore(section, note);
      else panel.appendChild(section);
    }
    return section;
  }

  function renderCenter() {
    const section = ensureCenter();
    if (!section) return;
    section.outerHTML = centerHTML();
  }

  async function loadCenter() {
    const user = typeof currentUser !== "undefined" ? currentUser : null;
    if (!user || !backend.available) { state.centerInstalls = []; state.centerLoading = false; state.centerError = ""; renderCenter(); return; }
    const seq = (state.centerSeq += 1);
    state.centerLoading = true;
    state.centerError = "";
    renderCenter();
    try {
      const data = await apiFetch("me/installs");
      if (seq !== state.centerSeq) return;
      state.centerInstalls = Array.isArray(data.installs) ? data.installs : [];
      state.centerLoaded = true;
      state.centerLoading = false;
      renderCenter();
    } catch (error) {
      if (seq !== state.centerSeq) return;
      state.centerLoading = false;
      state.centerError = error.message || "Could not load installed tools. Try again.";
      renderCenter();
    }
  }

  async function centerInstallAction(id, action) {
    if (!id || state.busies[id]) return;
    if (action === "remove" && state.centerConfirmRemoveId !== id) {
      state.centerConfirmRemoveId = id;
      state.confirmRemoveId = id;
      renderCenter();
      renderCurrent();
      return;
    }
    state.busies[id] = true;
    renderCenter();
    try {
      if (action === "remove") {
        const result = await apiFetch(`installs/${encodeURIComponent(id)}`, { method: "DELETE" });
        state.centerInstalls = result.installs || [];
        state.centerConfirmRemoveId = "";
        state.confirmRemoveId = "";
        if (state.data) state.data.installed = (state.data.installed || []).filter((row) => row.id !== id);
        toast(result.message || "Tool removed and saved data deleted.");
      } else {
        const result = await apiFetch(`installs/${encodeURIComponent(id)}/${action}`, { method: "POST", body: {} });
        state.centerInstalls = state.centerInstalls.map((row) => row.id === id ? result.install : row);
        if (state.data) replaceInstall(result.install);
        toast(action === "update" ? `Updated to v${result.install.version}.` : `Rolled back to v${result.install.version}.`);
      }
    } catch (error) {
      toast(error.message || "Could not change this installed tool.");
    } finally {
      delete state.busies[id];
      renderCenter();
      renderCurrent();
    }
  }

  async function submitBuilderForm(form) {
    if (state.builderBusy) return;
    const listing = form.querySelector("[data-hub-builder-listing]");
    const version = form.querySelector("[data-hub-builder-version]");
    const title = form.querySelector("[data-hub-builder-title]");
    const changes = form.querySelector("[data-hub-builder-changes]");
    const menu = form.querySelector("[data-hub-builder-menu]");
    const delivery = form.querySelector("[data-hub-builder-delivery]");
    const extId = listing ? listing.value : "";
    if (!extId) return;
    const setup = {};
    if (menu && menu.value.trim()) setup.menuLabel = menu.value.trim();
    if (delivery && delivery.value) setup.delivery = delivery.value;
    state.builderBusy = true;
    state.builderMessage = "";
    renderCenter();
    try {
      const result = await apiFetch(`me/listings/${encodeURIComponent(extId)}/install-updates`, {
        method: "POST",
        body: {
          version: version ? version.value : "",
          title: title ? title.value : "",
          changes: changes ? changes.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : [],
          ...(Object.keys(setup).length ? { setup } : {})
        }
      });
      state.builderBusy = false;
      state.builderMessage = `${result.message || "Update published."} Installed users can approve it or keep their version.`;
      state.centerLoaded = false;
      toast(result.message || "Update published.");
      loadCenter();
    } catch (error) {
      state.builderBusy = false;
      state.builderMessage = error.message || "Could not publish the update.";
      renderCenter();
    }
  }

  /* ---------- Events ---------- */
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const contextButton = target.closest("[data-hub-context]");
    if (contextButton) {
      const next = contextButton.getAttribute("data-hub-context") || "private";
      if (INSTALL_CONTEXTS.includes(next) && next !== state.context) {
        state.context = next;
        state.linkResult = null;
        state.qrShown = false;
        state.renderVersion += 1;
        renderCurrent();
        if (state.extId) loadCompatibility(state.extId, state.context);
      }
      return;
    }
    if (target.closest("[data-hub-add]")) {
      makeInstallLink({ showQr: false, open: true });
      return;
    }
    if (target.closest("[data-hub-qr]")) {
      makeInstallLink({ showQr: true, open: false });
      return;
    }
    if (target.closest("[data-hub-demo-toggle]")) {
      toggleDemo();
      return;
    }
    if (target.closest("[data-hub-copy-link]")) {
      const url = state.linkResult && state.linkResult.links ? state.linkResult.links[state.context] : "";
      if (!url) return;
      copyText(url).then((ok) => toast(ok ? "Install link copied." : "Could not copy the link."));
      return;
    }
    if (target.closest("[data-hub-retry]")) {
      if (state.extId) loadHub(state.extId, { force: true });
      return;
    }
    const updateBtn = target.closest("[data-hub-update]");
    if (updateBtn) { updateInstall(updateBtn.getAttribute("data-hub-update") || ""); return; }
    const rollbackBtn = target.closest("[data-hub-rollback]");
    if (rollbackBtn) { rollbackInstall(rollbackBtn.getAttribute("data-hub-rollback") || ""); return; }
    const removeBtn = target.closest("[data-hub-remove]");
    if (removeBtn) { removeInstall(removeBtn.getAttribute("data-hub-remove") || "", removeBtn); return; }
    const centerUpdate = target.closest("[data-hub-center-update]");
    if (centerUpdate) { centerInstallAction(centerUpdate.getAttribute("data-hub-center-update") || "", "update"); return; }
    const centerRollback = target.closest("[data-hub-center-rollback]");
    if (centerRollback) { centerInstallAction(centerRollback.getAttribute("data-hub-center-rollback") || "", "rollback"); return; }
    const centerRemove = target.closest("[data-hub-center-remove]");
    if (centerRemove) { centerInstallAction(centerRemove.getAttribute("data-hub-center-remove") || "", "remove"); return; }
    if (target.closest("[data-hub-center-refresh]")) { loadCenter(); return; }
    if (target.closest("[data-hub-center-retry]")) { loadCenter(); return; }
  });

  document.addEventListener("change", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || !target.matches("[data-hub-perm]")) return;
    const id = target.getAttribute("data-hub-perm") || "";
    if (!id) return;
    if (!state.selectedOptional) state.selectedOptional = new Set();
    if (target.checked) state.selectedOptional.add(id);
    else state.selectedOptional.delete(id);
    if (state.linkResult) {
      state.linkResult = null;
      state.qrShown = false;
      state.error = "";
      state.renderVersion += 1;
      renderCurrent();
      toast("Permission choice changed. Make a new install link.");
    }
  });

  document.addEventListener("submit", (event) => {
    const form = event.target instanceof Element ? event.target.closest("[data-hub-builder-form]") : null;
    if (!form) return;
    event.preventDefault();
    submitBuilderForm(form);
  });

  /* ---------- Observers and start ---------- */
  const INSTALL_CONTEXTS = ["private", "group", "channel"];

  function observeDetail() {
    if (!detailView) return;
    const observer = new MutationObserver(() => {
      window.clearTimeout(observer._timer);
      observer._timer = window.setTimeout(refreshDetail, 0);
    });
    observer.observe(detailView, { childList: true, subtree: true });
  }

  function observeLibrary() {
    const dialog = document.getElementById("libraryDialog");
    if (!dialog) return;
    let wasOpen = dialog.open;
    const observer = new MutationObserver(() => {
      const open = dialog.open;
      if (open && !wasOpen) {
        renderCenter();
        if (typeof currentUser !== "undefined" && currentUser) loadCenter();
        else renderCenter();
      }
      wasOpen = open;
    });
    observer.observe(dialog, { attributes: true, attributeFilter: ["open"] });
    if (dialog.open) renderCenter();
  }

  window.installHubRefresh = function () {
    refreshDetail();
    renderCenter();
  };

  function start() {
    observeDetail();
    observeLibrary();
    refreshDetail();
    renderCenter();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
