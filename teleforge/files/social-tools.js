/* =========================================================
   TeleForge — builder tools, follow, reports, alerts, and
   community moderation.
   Loaded after features.js and before social.js. Uses the
   shared page helpers and the existing API client.
   ========================================================= */
(function () {
  "use strict";

  const toolState = {
    me: null,
    edits: [],
    notify: { updates: true, questions: true, decisions: true },
    pushCount: 0,
    community: { data: null, loading: false, error: "", filter: "all", token: 0, loadedAt: 0 }
  };

  const WORK_OPTIONS = ["Chats", "Groups", "Channels"];

  function toast(message) {
    if (typeof showToast === "function") showToast(message);
  }

  /* ---------- Follow a builder and copy share links ---------- */
  function updateFollowUI(builderId, following, followers) {
    document.querySelectorAll(`[data-social-follow="${CSS.escape(builderId)}"]`).forEach((button) => {
      button.setAttribute("aria-pressed", String(following));
      const label = button.querySelector("span");
      if (label) label.textContent = following ? "Following" : "Follow";
    });
    document.querySelectorAll(`[data-social-follower-count="${CSS.escape(builderId)}"]`).forEach((node) => {
      const count = Number(followers) || 0;
      node.textContent = `${count} follower${count === 1 ? "" : "s"}`;
    });
  }

  async function toggleFollow(button) {
    const builderId = button.getAttribute("data-social-follow") || "";
    if (!builderId) return;
    if (!currentUser) {
      if (typeof openAccountDialog === "function") openAccountDialog({ mode: "signin", lead: "Sign in to follow builders and hear about their new listings." });
      return;
    }
    const following = button.getAttribute("aria-pressed") === "true";
    button.disabled = true;
    try {
      const data = await apiFetch(`me/builders/${encodeURIComponent(builderId)}/follow`, { method: following ? "DELETE" : "POST" });
      updateFollowUI(builderId, Boolean(data.following), data.followers);
      toast(data.following ? "You follow this builder. New listings and releases send you a notice." : "You no longer follow this builder.");
    } catch (error) {
      toast(error.message || "Could not change the follow.");
    } finally {
      button.disabled = false;
    }
  }

  async function copyRealLink(button) {
    const url = button.getAttribute("data-social-copy-url") || "";
    if (!url) return;
    const isLink = /^https?:\/\//.test(url);
    try {
      const ok = await copyText(url);
      toast(ok ? (isLink ? "Link copied. It shows a preview in chat apps." : "Token copied. Keep it private.") : "Could not copy the value. Copy it by hand.");
    } catch (error) {
      toast("Could not copy the value. Copy it by hand.");
    }
  }

  /* ---------- Report a review, question, or answer ---------- */
  async function reportContent(button) {
    const targetType = button.getAttribute("data-social-report") || "";
    const targetId = button.getAttribute("data-social-report-id") || "";
    const extId = button.getAttribute("data-social-report-ext") || "";
    if (!targetType || !targetId || !extId) return;
    button.disabled = true;
    try {
      const data = await apiFetch(`extensions/${encodeURIComponent(extId)}/reports`, {
        method: "POST",
        body: { targetType, targetId, note: "" }
      });
      toast(data.message || "Report sent to the TeleForge reviewers.");
      button.textContent = "Reported";
    } catch (error) {
      toast(error.message || "Could not send the report.");
      button.disabled = false;
    }
  }

  /* ---------- Builder extras in My extensions: edit text, verify bot, API token ---------- */
  function listingOptions(myListings) {
    return myListings.map((ext) => `<option value="${escapeHTML(ext.id)}">${escapeHTML(ext.name)}</option>`).join("");
  }

  function myLiveListings() {
    return EXTENSIONS.filter((ext) => ext.community && ext.owner && currentUser && ext.owner.id === currentUser.id);
  }

  function submissionForExt(extId) {
    const subs = toolState.me && Array.isArray(toolState.me.submissions) ? toolState.me.submissions : [];
    return subs.find((sub) => `c-${String(sub.ref || "").toLowerCase()}` === extId) || null;
  }

  function latestEditFor(extId) {
    return toolState.edits.find((edit) => edit.listingId === extId) || null;
  }

  function editStatusText(extId) {
    const edit = latestEditFor(extId);
    if (!edit) return "No edit requests for this listing yet.";
    const label = edit.status === "pending" ? "Waiting for review" : edit.status === "changes_requested" ? "Changes requested" : edit.status === "rejected" ? "Not accepted" : "Approved";
    const score = edit.engine ? ` Engine score ${Number(edit.engine.score) || 0}/100.` : "";
    const note = edit.reviewNote ? ` Reviewer note: ${edit.reviewNote}` : "";
    return `${label} · Ref ${edit.ref}.${score}${note}`;
  }

  function builderExtraHTML() {
    const myListings = myLiveListings();
    if (!myListings.length) return "";
    const options = listingOptions(myListings);
    return `
      <section class="builder-extra-block" aria-labelledby="socialEditHeading">
        <h4 id="socialEditHeading">Edit listing text</h4>
        <p class="social-note">Change the name, pitch, links, or notes of a live listing. A reviewer checks the edit first and the scan and review engine run again. Photos, videos, releases, and saved lists stay as they are.</p>
        <form class="edit-listing-form" data-social-edit-form novalidate>
          <div class="field">
            <label for="socialEditListing">Listing</label>
            <select id="socialEditListing" data-social-edit-listing>${options}</select>
          </div>
          <div class="field-row">
            <div class="field">
              <label for="socialEditName">Name</label>
              <input id="socialEditName" data-social-edit-name type="text" maxlength="40" autocomplete="off">
            </div>
            <div class="field">
              <label for="socialEditCategory">Category</label>
              <select id="socialEditCategory" data-social-edit-category>
                ${CATEGORIES.map((cat) => `<option value="${escapeHTML(cat.id)}">${escapeHTML(cat.label || categoryLabel(cat.id))}</option>`).join("")}
              </select>
            </div>
          </div>
          <div class="field">
            <label for="socialEditPitch">Short pitch</label>
            <input id="socialEditPitch" data-social-edit-pitch type="text" maxlength="90" autocomplete="off">
          </div>
          <div class="field-row">
            <div class="field">
              <label for="socialEditLink">Telegram link</label>
              <input id="socialEditLink" data-social-edit-link type="url" maxlength="400" autocomplete="off" placeholder="https://t.me/your_bot">
            </div>
            <div class="field">
              <label for="socialEditPrivacy">Privacy policy link</label>
              <input id="socialEditPrivacy" data-social-edit-privacy type="url" maxlength="400" autocomplete="off" placeholder="https://example.com/privacy">
            </div>
          </div>
          <div class="field">
            <label for="socialEditEmail">Support email</label>
            <input id="socialEditEmail" data-social-edit-email type="email" maxlength="160" autocomplete="off">
          </div>
          <fieldset class="field edit-works">
            <legend>Works in</legend>
            ${WORK_OPTIONS.map((item) => `<label class="notify-check"><input type="checkbox" data-social-edit-works value="${escapeHTML(item)}"> ${escapeHTML(item)}</label>`).join("")}
          </fieldset>
          <div class="field">
            <label for="socialEditNotes">Notes for reviewers and visitors (optional)</label>
            <textarea id="socialEditNotes" data-social-edit-notes rows="2" maxlength="300"></textarea>
          </div>
          <button class="btn btn--primary" type="submit">Send edit for review</button>
          <span class="builder-tool-status" data-social-edit-status role="status" aria-live="polite"></span>
        </form>
      </section>

      <section class="builder-extra-block" aria-labelledby="socialVerifyHeading">
        <h4 id="socialVerifyHeading">Verify bot ownership</h4>
        <p class="social-note">Prove you control the bot in your listing link. Paste a temporary token from BotFather. TeleForge calls Telegram once to check the bot name, then forgets the token. A verified badge shows on your listing.</p>
        <form class="verify-bot-form" data-social-verify-form novalidate>
          <div class="field">
            <label for="socialVerifyListing">Listing</label>
            <select id="socialVerifyListing" data-social-verify-listing>${options}</select>
          </div>
          <div class="field">
            <label for="socialVerifyToken">Temporary bot token</label>
            <input id="socialVerifyToken" data-social-verify-token type="password" maxlength="200" autocomplete="off" placeholder="123456:ABC…">
          </div>
          <button class="btn btn--light" type="submit">${icon("shield")}<span>Verify bot ownership</span></button>
          <span class="builder-tool-status" data-social-verify-status role="status" aria-live="polite"></span>
        </form>
      </section>

      <section class="builder-extra-block" aria-labelledby="socialTokenHeading">
        <h4 id="socialTokenHeading">Builder API token</h4>
        <p class="social-note">Use your token in a deploy script to post release notes and read unanswered questions. Send it as <code>Authorization: Bearer &lt;token&gt;</code> to <code>POST /api/builder/releases</code> or <code>GET /api/builder/questions</code>.</p>
        <div class="api-token-box" data-social-token-box>${apiTokenHTML()}</div>
        <div class="api-token-out" data-social-token-out hidden></div>
        <span class="builder-tool-status" data-social-token-status role="status" aria-live="polite"></span>
      </section>`;
  }

  function apiTokenHTML() {
    const info = (toolState.me && toolState.me.apiToken) || { hasToken: false, tokens: [] };
    const tokens = Array.isArray(info.tokens) ? info.tokens : [];
    const scopes = Array.isArray(info.scopes) && info.scopes.length
      ? info.scopes
      : [{ id: "releases:write", label: "Post release notes" }, { id: "questions:read", label: "Read listing questions" }, { id: "questions:write", label: "Answer listing questions" }];
    const createForm = `
      <div class="api-token-create">
        <label class="field-hint" for="socialTokenLabel">Token name</label>
        <input id="socialTokenLabel" class="admin-note" type="text" maxlength="40" autocomplete="off" placeholder="Deploy script" data-social-token-label>
        <fieldset class="notify-checks">
          <legend class="field-hint">Scopes</legend>
          ${scopes.map((scope) => `<label class="notify-check"><input type="checkbox" value="${escapeHTML(scope.id)}" checked data-social-token-scope> ${escapeHTML(scope.label)}</label>`).join("")}
        </fieldset>
        <label class="field-hint" for="socialTokenExpiry">Expires</label>
        <select id="socialTokenExpiry" data-social-token-expiry>
          <option value="30">30 days</option>
          <option value="90" selected>90 days</option>
          <option value="180">180 days</option>
          <option value="365">1 year</option>
        </select>
        <button class="btn btn--light" type="button" data-social-token-generate>${icon("plus")}<span>Create API token</span></button>
      </div>`;
    const list = tokens.length
      ? `<ul class="session-list">${tokens.map((item) => `<li class="session-item"><div class="session-copy"><strong class="session-device">${escapeHTML(item.label || "API token")} <code>${escapeHTML(item.prefix || "tf_")}…</code>${item.expired ? " <span class=\"session-current\">Expired</span>" : ""}</strong><span class="session-meta"><strong>Scopes:</strong> ${escapeHTML((item.scopes || []).join(", "))}</span><span class="session-meta"><strong>Expires:</strong> ${escapeHTML(item.expiresAt ? formatRelative(item.expiresAt) : "Never")}</span><span class="session-meta"><strong>Last used:</strong> ${escapeHTML(item.lastUsedAt ? formatRelative(item.lastUsedAt) : "Not used yet")}${item.lastIp ? ` · ${escapeHTML(item.lastIp)}` : ""}</span></div>${item.expired ? "" : `<button class="btn btn--light session-end" type="button" data-social-token-revoke-id="${escapeHTML(item.id || "")}">Revoke</button>`}</li>`).join("")}</ul>`
      : `<p class="social-note">No API tokens yet.</p>`;
    return `${createForm}${list}${tokens.length ? `<button class="btn btn--light" type="button" data-social-token-revoke>${icon("close")}<span>Revoke all tokens</span></button>` : ""}`;
  }

  function fillEditForm(extId) {
    const form = document.querySelector("[data-social-edit-form]");
    if (!form) return;
    const ext = EXTENSIONS.find((item) => item.id === extId);
    const sub = submissionForExt(extId);
    const valueOf = (key, fallback) => (sub && sub[key] !== undefined && sub[key] !== null ? sub[key] : fallback);
    const set = (selector, value) => {
      const input = form.querySelector(selector);
      if (input) input.value = value == null ? "" : String(value);
    };
    set("[data-social-edit-name]", valueOf("name", ext ? ext.name : ""));
    set("[data-social-edit-category]", valueOf("category", ext ? ext.category : "productivity"));
    set("[data-social-edit-pitch]", valueOf("pitch", ext ? ext.desc : ""));
    set("[data-social-edit-link]", valueOf("link", ext ? ext.link : ""));
    set("[data-social-edit-privacy]", valueOf("privacy", ext ? ext.privacy : ""));
    set("[data-social-edit-email]", valueOf("email", currentUser ? currentUser.email : ""));
    set("[data-social-edit-notes]", valueOf("notes", ""));
    const works = Array.isArray(sub && sub.worksIn) ? sub.worksIn : (ext && Array.isArray(ext.worksIn) ? ext.worksIn : []);
    form.querySelectorAll("[data-social-edit-works]").forEach((box) => { box.checked = works.includes(box.value); });
    const status = form.querySelector("[data-social-edit-status]");
    if (status) status.textContent = editStatusText(extId);
    const verifySelect = document.querySelector("[data-social-verify-listing]");
    if (verifySelect) verifySelect.value = extId;
  }

  function fillVerifyStatus(extId) {
    const form = document.querySelector("[data-social-verify-form]");
    if (!form) return;
    const status = form.querySelector("[data-social-verify-status]");
    if (!status) return;
    const ext = EXTENSIONS.find((item) => item.id === extId);
    status.textContent = ext && ext.verified
      ? `Verified: this account controls @${(ext.botVerified && ext.botVerified.username) || "the bot"}.`
      : "Not verified yet.";
  }

  window.socialFillBuilderExtra = function (me) {
    toolState.me = me || null;
    toolState.edits = me && Array.isArray(me.listingEdits) ? me.listingEdits : [];
    const holder = document.querySelector("[data-social-tools-extra]");
    if (!holder) return;
    holder.innerHTML = builderExtraHTML();
    const editSelect = holder.querySelector("[data-social-edit-listing]");
    if (editSelect) fillEditForm(editSelect.value);
    const verifySelect = holder.querySelector("[data-social-verify-listing]");
    if (verifySelect) fillVerifyStatus(verifySelect.value);
  };

  async function submitListingEdit(form) {
    const select = form.querySelector("[data-social-edit-listing]");
    const status = form.querySelector("[data-social-edit-status]");
    const button = form.querySelector('button[type="submit"]');
    const extId = select ? select.value : "";
    const worksIn = Array.from(form.querySelectorAll("[data-social-edit-works]:checked")).map((box) => box.value);
    const pick = (selector) => {
      const node = form.querySelector(selector);
      return node ? node.value.trim() : "";
    };
    if (button) button.disabled = true;
    try {
      const data = await apiFetch(`me/listings/${encodeURIComponent(extId)}/edit`, {
        method: "POST",
        body: {
          name: pick("[data-social-edit-name]"),
          category: pick("[data-social-edit-category]"),
          pitch: pick("[data-social-edit-pitch]"),
          link: pick("[data-social-edit-link]"),
          privacy: pick("[data-social-edit-privacy]"),
          email: pick("[data-social-edit-email]"),
          notes: pick("[data-social-edit-notes]"),
          worksIn
        }
      });
      toolState.edits = Array.isArray(data.listingEdits) ? data.listingEdits : toolState.edits;
      if (status) status.textContent = `Sent to the review queue. ${editStatusText(extId)}`;
      toast("Edit sent to the review queue.");
    } catch (error) {
      if (status) status.textContent = error.message || "Could not send the edit.";
      else toast(error.message || "Could not send the edit.");
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function submitBotVerification(form) {
    const select = form.querySelector("[data-social-verify-listing]");
    const tokenNode = form.querySelector("[data-social-verify-token]");
    const status = form.querySelector("[data-social-verify-status]");
    const button = form.querySelector('button[type="submit"]');
    const extId = select ? select.value : "";
    const token = tokenNode ? tokenNode.value.trim() : "";
    if (!token) {
      if (status) status.textContent = "Paste a bot token from BotFather first.";
      if (tokenNode) tokenNode.focus();
      return;
    }
    if (button) button.disabled = true;
    try {
      const data = await apiFetch(`me/listings/${encodeURIComponent(extId)}/verify-bot`, { method: "POST", body: { token } });
      if (tokenNode) tokenNode.value = "";
      const ext = EXTENSIONS.find((item) => item.id === extId);
      if (ext) {
        ext.verified = true;
        ext.botVerified = data.botVerified || null;
      }
      if (status) status.textContent = `Verified: this account controls @${(data.botVerified && data.botVerified.username) || "the bot"}. The token was not saved.`;
      toast("Bot ownership verified.");
    } catch (error) {
      if (status) status.textContent = error.message || "Could not verify the bot.";
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function createApiToken() {
    const status = document.querySelector("[data-social-token-status]");
    const scopes = Array.from(document.querySelectorAll("[data-social-token-scope]:checked")).map((box) => box.value);
    if (!scopes.length) {
      if (status) status.textContent = "Choose at least one scope.";
      return;
    }
    const labelNode = document.querySelector("[data-social-token-label]");
    const expiryNode = document.querySelector("[data-social-token-expiry]");
    try {
      const data = await apiFetch("me/api-token", { method: "POST", body: { label: labelNode ? labelNode.value.trim() : "", scopes, expiresInDays: Number(expiryNode ? expiryNode.value : 90) } });
      const { token, ...statusInfo } = data;
      if (toolState.me) toolState.me.apiToken = statusInfo;
      const box = document.querySelector("[data-social-token-box]");
      if (box) box.innerHTML = apiTokenHTML();
      const out = document.querySelector("[data-social-token-out]");
      if (out) {
        out.hidden = false;
        out.innerHTML = `<p class="form-note">Copy this token now. It is shown once and never again.</p><div class="api-token-value"><code>${escapeHTML(token)}</code><button class="mini-link" type="button" data-social-copy-url="${escapeHTML(token)}">${icon("copy")}<span>Copy token</span></button></div>`;
      }
      if (status) status.textContent = "New API token created. Copy it now.";
      toast("API token created.");
    } catch (error) {
      if (status) status.textContent = error.message || "Could not create the token.";
    }
  }

  async function revokeApiToken(id, button) {
    const label = id ? "this builder API token" : "all builder API tokens";
    if (!window.confirm(`Revoke ${label}? Scripts that use ${id ? "it" : "them"} stop working at once.`)) return;
    const status = document.querySelector("[data-social-token-status]");
    if (button) button.disabled = true;
    try {
      const path = id ? `me/api-tokens/${encodeURIComponent(id)}` : "me/api-token";
      const data = await apiFetch(path, { method: "DELETE" });
      if (toolState.me) toolState.me.apiToken = data;
      const box = document.querySelector("[data-social-token-box]");
      if (box) box.innerHTML = apiTokenHTML();
      const out = document.querySelector("[data-social-token-out]");
      if (out) { out.hidden = true; out.innerHTML = ""; }
      if (status) status.textContent = id ? "API token revoked." : "All API tokens revoked.";
      toast(id ? "API token revoked." : "All API tokens revoked.");
    } catch (error) {
      if (status) status.textContent = error.message || "Could not revoke the token.";
      if (button) button.disabled = false;
    }
  }

  /* ---------- Email and phone alert settings in the account dialog ---------- */
  function pushSupported() {
    return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  }

  function notifySettingsHTML() {
    const settings = toolState.notify || { updates: true, questions: true, decisions: true };
    const check = (key, label) => `<label class="notify-check"><input type="checkbox" data-social-notify="${key}"${settings[key] !== false ? " checked" : ""}> ${label}</label>`;
    const supported = pushSupported();
    return `
      <h3 id="socialNotifyHeading">Email and phone alerts</h3>
      <p class="form-note">Choose what TeleForge sends to your email address and phone. Notices in the bell menu always show.</p>
      <form class="notify-settings-form" data-social-notify-form novalidate>
        ${check("updates", "Listing updates: new releases, compatibility changes, and new listings from builders I follow")}
        ${check("questions", "Questions: new questions on my listings, and answers to my own questions")}
        ${check("decisions", "Review decisions: submissions and listing edits I send to the review team")}
        <div class="notify-actions">
          <button class="btn btn--light" type="submit">Save alert settings</button>
          <span class="builder-tool-status" data-social-notify-status role="status" aria-live="polite"></span>
        </div>
      </form>
      <div class="push-settings" data-social-push>
        <strong>Phone alerts</strong>
        <p class="form-note">${supported
          ? "Get a phone alert for the notices you turn on above. Turn this on for each browser or device you use."
          : "This browser does not support phone alerts. Use email alerts or check the bell menu."}</p>
        <div class="push-actions">
          ${supported ? `<button class="btn btn--light" type="button" data-social-push-enable>${icon("bell")}<span>Turn on phone alerts</span></button>
          <button class="btn btn--light" type="button" data-social-push-disable>Turn off on this device</button>` : ""}
          <span class="builder-tool-status" data-social-push-status role="status" aria-live="polite">${toolState.pushCount ? `${toolState.pushCount} device${toolState.pushCount === 1 ? "" : "s"} set up for phone alerts.` : "No devices set up yet."}</span>
        </div>
      </div>`;
  }

  function renderNotifySettings() {
    const main = document.getElementById("accountSignedInMain");
    if (!main) return;
    let section = document.getElementById("socialNotifySettings");
    if (!section) {
      section = document.createElement("section");
      section.id = "socialNotifySettings";
      section.className = "account-notify";
      section.setAttribute("aria-labelledby", "socialNotifyHeading");
      const row = main.querySelector(".account-delete-row");
      if (row && row.parentNode === main) main.insertBefore(section, row);
      else main.appendChild(section);
    }
    section.innerHTML = notifySettingsHTML();
  }

  window.socialRefreshAccount = function (data) {
    if (!data || !data.user) return;
    if (data.notifySettings && typeof data.notifySettings === "object") toolState.notify = { ...toolState.notify, ...data.notifySettings };
    if (typeof data.pushSubscriptions === "number") toolState.pushCount = data.pushSubscriptions;
    renderNotifySettings();
  };

  async function submitNotifyForm(form) {
    const status = form.querySelector("[data-social-notify-status]");
    const button = form.querySelector('button[type="submit"]');
    const next = {};
    form.querySelectorAll("[data-social-notify]").forEach((box) => { next[box.getAttribute("data-social-notify")] = box.checked; });
    if (button) button.disabled = true;
    try {
      const data = await apiFetch("me/notification-settings", { method: "PUT", body: next });
      toolState.notify = { ...toolState.notify, ...(data.settings || next) };
      if (status) status.textContent = "Saved. These alert settings apply to email and phone alerts.";
      toast("Alert settings saved.");
    } catch (error) {
      if (status) status.textContent = error.message || "Could not save the settings.";
    } finally {
      if (button) button.disabled = false;
    }
  }

  function urlBase64ToUint8Array(value) {
    const padding = "=".repeat((4 - (value.length % 4)) % 4);
    const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
    const raw = window.atob(base64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
    return out;
  }

  async function enablePush() {
    const status = document.querySelector("[data-social-push-status]");
    if (!pushSupported()) {
      if (status) status.textContent = "This browser does not support phone alerts.";
      return;
    }
    if (!currentUser) return;
    try {
      if (Notification.permission === "denied") {
        if (status) status.textContent = "Phone alerts are blocked in this browser. Allow notifications in the browser settings.";
        return;
      }
      const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
      if (permission !== "granted") {
        if (status) status.textContent = "Phone alerts need your permission.";
        return;
      }
      if (status) status.textContent = "Setting up phone alerts…";
      const registration = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const keyData = await apiFetch("push/key");
      if (!keyData || !keyData.publicKey) throw new Error("Phone alerts are not set up on this server yet.");
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(keyData.publicKey)
        });
      }
      const json = subscription.toJSON();
      const data = await apiFetch("me/push/subscribe", {
        method: "POST",
        body: { subscription: { endpoint: json.endpoint, keys: json.keys } }
      });
      toolState.pushCount = Number(data.pushSubscriptions) || toolState.pushCount;
      if (status) status.textContent = `Phone alerts are on for this browser. ${toolState.pushCount} device${toolState.pushCount === 1 ? "" : "s"} set up.`;
      toast("Phone alerts are on for this browser.");
    } catch (error) {
      if (status) status.textContent = error.message || "Could not turn on phone alerts.";
    }
  }

  async function disablePush() {
    const status = document.querySelector("[data-social-push-status]");
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = registration ? await registration.pushManager.getSubscription() : null;
      const endpoint = subscription ? subscription.endpoint : "";
      if (subscription) await subscription.unsubscribe();
      const data = await apiFetch("me/push/unsubscribe", { method: "POST", body: { endpoint } });
      toolState.pushCount = Number(data.pushSubscriptions) || 0;
      if (status) status.textContent = `Phone alerts are off for this browser. ${toolState.pushCount} device${toolState.pushCount === 1 ? "" : "s"} still set up.`;
      toast("Phone alerts are off for this browser.");
    } catch (error) {
      if (status) status.textContent = error.message || "Could not turn off phone alerts.";
    }
  }

  /* ---------- Admin panel: Community moderation tab ---------- */
  function statusPill(status) {
    return `<span class="mod-pill mod-pill--${escapeHTML(status)}">${escapeHTML(status)}</span>`;
  }

  function modButtons(targetType, targetId, status) {
    const target = `${targetType}:${targetId}`;
    if (status === "visible") {
      return `<button class="sub-btn" type="button" data-social-mod-target="${escapeHTML(target)}" data-social-mod-action="hide">${icon("close")}<span>Hide</span></button>
              <button class="sub-btn sub-btn--withdraw" type="button" data-social-mod-target="${escapeHTML(target)}" data-social-mod-action="remove">${icon("close")}<span>Remove</span></button>`;
    }
    return `<button class="sub-btn sub-btn--approve" type="button" data-social-mod-target="${escapeHTML(target)}" data-social-mod-action="restore">${icon("check")}<span>Restore</span></button>`;
  }

  function modMeta(row) {
    if (!row || !row.moderation) return "";
    return `<p class="mod-meta">${escapeHTML(row.moderation.action)} by ${escapeHTML(row.moderation.by || "reviewer")}${row.moderation.note ? `: “${escapeHTML(row.moderation.note)}”` : ""}</p>`;
  }

  function noteInput() {
    return `<input class="admin-note" data-social-mod-note type="text" maxlength="300" autocomplete="off" aria-label="Note to the author (optional)" placeholder="Note to the author (optional, shown with the notice)">`;
  }

  function communityBodyHTML() {
    const state = toolState.community;
    if (state.loading && !state.data) return `<p class="panel-loading" role="status">Loading community content…</p>`;
    if (state.error && !state.data) {
      return `<div class="admin-empty admin-empty--error" role="alert"><span class="admin-empty-icon" aria-hidden="true">${icon("bell")}</span><strong>Could not load community content</strong><p>${escapeHTML(state.error)}</p><button class="btn btn--primary admin-empty-btn" type="button" data-social-community-retry>${icon("loop")}<span>Try again</span></button></div>`;
    }
    const data = state.data || { counts: {}, reports: [], reviews: [], questions: [], feedback: [] };
    const filter = state.filter;
    const openReports = (data.reports || []).filter((row) => row.status === "open");
    const reports = filter === "reports" ? (data.reports || []) : openReports;
    const reviews = (data.reviews || []).filter((row) => filter === "all" || filter === "reviews" ? true : filter === "hidden" ? row.status !== "visible" : false);
    const questions = (data.questions || []).filter((row) => filter === "all" || filter === "questions" ? true : filter === "hidden" ? row.status !== "visible" || (row.answer && row.answer.status !== "visible") : false);
    const feedback = (data.feedback || []).filter((row) => filter === "all" || filter === "feedback" ? true : filter === "hidden" ? row.status !== "visible" : false);
    const showReports = filter === "all" || filter === "reports";
    const showReviews = filter === "all" || filter === "reviews" || filter === "hidden";
    const showQuestions = filter === "all" || filter === "questions" || filter === "hidden";
    const showFeedback = filter === "all" || filter === "feedback" || filter === "hidden";
    const reportsHTML = showReports && reports.length
      ? `<h4>Visitor reports <span class="count-pill">${reports.length}</span></h4>
         <ul class="community-list">${reports.map((row) => `
           <li class="social-mod-item community-row">
             <div class="community-row-head"><strong>${escapeHTML(row.listingName)}</strong> ${statusPill(row.status)} <span class="community-meta">${escapeHTML(row.targetType)} · reported by ${escapeHTML(row.reporterName || "Visitor")} · ${escapeHTML(formatRelative(row.createdAt))}</span></div>
             ${row.note ? `<p class="community-text">“${escapeHTML(row.note)}”</p>` : "<p class=\"social-note\">No note with the report.</p>"}
             <div class="community-row-actions">
               <a class="mini-link" href="#/extension/${escapeHTML(row.extId)}" data-close-admin-panel>Open listing</a>
               ${row.status === "open" ? `<button class="sub-btn" type="button" data-social-mod-report="${escapeHTML(row.id)}">${icon("check")}<span>Dismiss report</span></button>` : ""}
             </div>
           </li>`).join("")}</ul>`
      : showReports ? `<p class="social-note">No visitor reports ${filter === "reports" ? "yet" : "waiting"}. Reviewers still see everything below.</p>` : "";
    const reviewsHTML = showReviews && reviews.length
      ? `<h4>Reviews <span class="count-pill">${reviews.length}</span></h4>
         <ul class="community-list">${reviews.map((row) => `
           <li class="social-mod-item community-row">
             <div class="community-row-head"><strong>${escapeHTML(row.author)}</strong> <span>${Number(row.rating) || 0}★</span> ${statusPill(row.status)} <span class="community-meta">${escapeHTML(row.listingName)} · ${escapeHTML(formatRelative(row.createdAt))}</span></div>
             ${row.text ? `<p class="community-text">“${escapeHTML(row.text)}”</p>` : `<p class="social-note">Rating only, no text.</p>`}
             ${modMeta(row)}
             ${noteInput()}
             <div class="community-row-actions">${modButtons("review", row.id, row.status)}<a class="mini-link" href="#/extension/${escapeHTML(row.extId)}" data-close-admin-panel>Open listing</a></div>
           </li>`).join("")}</ul>`
      : showReviews ? `<p class="social-note">No reviews ${filter === "hidden" ? "are hidden or removed" : "yet"}.</p>` : "";
    const questionsHTML = showQuestions && questions.length
      ? `<h4>Questions and answers <span class="count-pill">${questions.length}</span></h4>
         <ul class="community-list">${questions.map((row) => `
           <li class="social-mod-item community-row">
             <div class="community-row-head"><strong>${escapeHTML(row.name)}</strong> ${statusPill(row.status)} <span class="community-meta">${escapeHTML(row.listingName)} · ${escapeHTML(formatRelative(row.createdAt))}</span></div>
             <p class="community-text">${escapeHTML(row.text)}</p>
             ${modMeta(row)}
             ${row.answer ? `<div class="qa-answer community-answer"><strong>${escapeHTML(row.answer.by || "Builder")} answered:</strong> ${statusPill(row.answer.status)}<p>${escapeHTML(row.answer.text)}</p>${modMeta(row.answer)}</div>` : `<p class="social-note">No answer yet.</p>`}
             ${noteInput()}
             <div class="community-row-actions">
               ${modButtons("question", row.id, row.status)}
               ${row.answer ? modButtons("answer", row.id, row.answer.status) : ""}
               <a class="mini-link" href="#/extension/${escapeHTML(row.extId)}" data-close-admin-panel>Open listing</a>
             </div>
           </li>`).join("")}</ul>`
      : showQuestions ? `<p class="social-note">No questions ${filter === "hidden" ? "are hidden or removed" : "yet"}.</p>` : "";
    const feedbackHTML = showFeedback && feedback.length
      ? `<h4>“Still works” votes and reports <span class="count-pill">${feedback.length}</span></h4>
         <ul class="community-list">${feedback.map((row) => `
           <li class="social-mod-item community-row">
             <div class="community-row-head"><strong>${row.kind === "broken" ? "Broken-link report" : "Still works vote"}</strong> ${statusPill(row.status)} <span class="community-meta">${escapeHTML(row.listingName)} · ${escapeHTML(row.userName || "Visitor")} · ${escapeHTML(formatRelative(row.createdAt))}</span></div>
             ${row.note ? `<p class="community-text">“${escapeHTML(row.note)}”</p>` : ""}
             ${modMeta(row)}
             ${noteInput()}
             <div class="community-row-actions">${modButtons("feedback", row.id, row.status)}<a class="mini-link" href="#/extension/${escapeHTML(row.extId)}" data-close-admin-panel>Open listing</a></div>
           </li>`).join("")}</ul>`
      : showFeedback ? `<p class="social-note">No votes or reports ${filter === "hidden" ? "are hidden or removed" : "yet"}.</p>` : "";
    return reportsHTML + reviewsHTML + questionsHTML + feedbackHTML;
  }

  function communityInnerHTML() {
    const data = toolState.community.data;
    const counts = data && data.counts ? data.counts : {};
    const filter = toolState.community.filter;
    const filters = [["all", "All"], ["reports", `Reports (${counts.openReports || 0})`], ["reviews", "Reviews"], ["questions", "Questions"], ["feedback", "Votes"], ["hidden", `Hidden or removed (${(Number(counts.hidden) || 0) + (Number(counts.removed) || 0)})`]];
    return `
      <p class="panel-count-line">Reviews, questions and answers, “Still works” votes, and visitor reports in one place. Hide takes an item off the listing but keeps it for reviewers. Remove takes it off and tells the author. Hiding or removing a reported item also closes its open reports.</p>
      <div class="community-filters" role="group" aria-label="Filter community content">
        ${filters.map(([value, label]) => `<button class="sub-btn community-filter${filter === value ? " is-active" : ""}" type="button" data-social-community-filter="${value}" aria-pressed="${filter === value}">${escapeHTML(label)}</button>`).join("")}
        <button class="sub-btn" type="button" data-social-community-reload>${icon("loop")}<span>Refresh</span></button>
      </div>
      <div id="socialAdminCommunityBody">${communityBodyHTML()}</div>`;
  }

  function renderCommunity() {
    const root = document.getElementById("socialAdminCommunity");
    if (!root) return;
    root.innerHTML = communityInnerHTML();
  }

  window.socialAdminCommunityHTML = function () {
    return `<div id="socialAdminCommunity" class="admin-community">${communityInnerHTML()}</div>`;
  };

  async function loadCommunity(force) {
    const state = toolState.community;
    if (state.loading) return;
    state.loading = true;
    state.error = "";
    if (!state.data || force) {
      const body = document.getElementById("socialAdminCommunityBody");
      if (body && !state.data) body.innerHTML = communityBodyHTML();
    }
    const token = (state.token += 1);
    try {
      const data = await apiFetch("admin/community");
      if (token !== state.token) return;
      state.data = data;
      state.error = "";
      state.loadedAt = Date.now();
    } catch (error) {
      if (token !== state.token) return;
      state.error = error.message || "Could not load community content.";
    } finally {
      state.loading = false;
    }
    if (token === state.token) renderCommunity();
  }

  window.socialAdminCommunityReady = function () {
    const root = document.getElementById("socialAdminCommunity");
    if (!root) return;
    root.innerHTML = communityInnerHTML();
    if (!toolState.community.data || Date.now() - toolState.community.loadedAt > 4000) loadCommunity(true);
  };

  async function moderateCommunity(button) {
    const root = document.getElementById("socialAdminCommunity");
    if (!root) return;
    const reportId = button.getAttribute("data-social-mod-report");
    const target = button.getAttribute("data-social-mod-target") || "";
    const action = button.getAttribute("data-social-mod-action") || "";
    const row = button.closest(".social-mod-item");
    const noteNode = row ? row.querySelector("[data-social-mod-note]") : null;
    const note = noteNode ? noteNode.value.trim() : "";
    let body;
    if (reportId) body = { targetType: "report", targetId: reportId, action: "dismiss", note };
    else {
      const [targetType, ...rest] = target.split(":");
      body = { targetType, targetId: rest.join(":"), action, note };
    }
    button.disabled = true;
    try {
      const data = await apiFetch("admin/community/moderate", { method: "POST", body });
      toolState.community.data = data;
      toolState.community.error = "";
      toolState.community.loadedAt = Date.now();
      renderCommunity();
      const countNode = document.querySelector('#adminPanelTabs [data-panel-count="community"]');
      if (countNode && data.counts) countNode.textContent = String(data.counts.openReports || 0);
      toast(reportId ? "Report dismissed." : action === "restore" ? "Content restored." : action === "hide" ? "Content hidden. The author got a notice with your note." : "Content removed. The author got a notice with your note.");
    } catch (error) {
      toast(error.message || "Could not save the moderation action.");
      button.disabled = false;
    }
  }

  /* ---------- Event wiring ---------- */
  window.socialInitExtra = function () {
    document.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;

      const followBtn = target.closest("[data-social-follow]");
      if (followBtn) {
        toggleFollow(followBtn);
        return;
      }

      const copyBtn = target.closest("[data-social-copy-url]");
      if (copyBtn) {
        copyRealLink(copyBtn);
        return;
      }

      const reportBtn = target.closest("[data-social-report]");
      if (reportBtn) {
        reportContent(reportBtn);
        return;
      }

      if (target.closest("[data-social-token-generate]")) {
        createApiToken();
        return;
      }
      const revokeOneBtn = target.closest("[data-social-token-revoke-id]");
      if (revokeOneBtn) {
        revokeApiToken(revokeOneBtn.getAttribute("data-social-token-revoke-id"), revokeOneBtn);
        return;
      }
      const revokeAllBtn = target.closest("[data-social-token-revoke]");
      if (revokeAllBtn) {
        revokeApiToken("", revokeAllBtn);
        return;
      }
      if (target.closest("[data-social-push-enable]")) {
        enablePush();
        return;
      }
      if (target.closest("[data-social-push-disable]")) {
        disablePush();
        return;
      }

      const filterBtn = target.closest("[data-social-community-filter]");
      if (filterBtn) {
        toolState.community.filter = filterBtn.getAttribute("data-social-community-filter") || "all";
        renderCommunity();
        return;
      }
      if (target.closest("[data-social-community-reload]")) {
        loadCommunity(true);
        return;
      }
      if (target.closest("[data-social-community-retry]")) {
        loadCommunity(true);
        return;
      }
      const modReport = target.closest("[data-social-mod-report]");
      if (modReport) {
        moderateCommunity(modReport);
        return;
      }
      const modBtn = target.closest("[data-social-mod-target]");
      if (modBtn) {
        moderateCommunity(modBtn);
      }
    });

    document.addEventListener("submit", (event) => {
      const form = event.target instanceof Element ? event.target : null;
      if (!form) return;
      if (form.matches("[data-social-edit-form]")) {
        event.preventDefault();
        submitListingEdit(form);
        return;
      }
      if (form.matches("[data-social-verify-form]")) {
        event.preventDefault();
        submitBotVerification(form);
        return;
      }
      if (form.matches("[data-social-notify-form]")) {
        event.preventDefault();
        submitNotifyForm(form);
      }
    });

    document.addEventListener("change", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (target.matches("[data-social-edit-listing]")) {
        fillEditForm(target.value);
        return;
      }
      if (target.matches("[data-social-verify-listing]")) {
        fillVerifyStatus(target.value);
      }
    });
  };
})();
