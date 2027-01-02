/* ---------- Edit a live listing (admin panel) ---------- */
function fillPanelListingMedia() {
  if (!panelListingMediaList) return;
  renderMediaProgress(panelMediaProgressEl, panelUploadProgress);
  if (!panelListingMedia.length) {
    panelListingMediaList.innerHTML = `<li class="media-empty">No showcase files. The listing page uses its default preview.</li>`;
  } else {
    panelListingMediaList.innerHTML = panelListingMedia.map((item, index) => {
      const url = escapeHTML(item.url);
      const label = item.type === "video" ? "Video" : "Photo";
      const thumb = item.type === "video"
        ? `<video src="${url}" muted playsinline preload="metadata" aria-hidden="true"></video><span class="media-kind">Video</span>`
        : `<img src="${url}" alt="Showcase photo ${index + 1}" loading="lazy" decoding="async">`;
      return `
      <li class="media-item">
        <span class="media-thumb">${thumb}</span>
        <span class="media-meta"><strong>${label} ${index + 1}</strong><small>${escapeHTML(formatBytes(item.size))}</small></span>
        <button class="media-remove" type="button" data-panel-media-remove="${index}" aria-label="Remove ${label.toLowerCase()} ${index + 1}">${icon("close")}</button>
      </li>`;
    }).join("");
  }
  const full = panelListingMedia.length >= MAX_SUBMISSION_MEDIA;
  if (panelListingMediaInput) panelListingMediaInput.disabled = panelListingMediaBusy || full;
  const pickLabel = $("#panelListingMediaPick");
  if (pickLabel) {
    pickLabel.classList.toggle("is-disabled", Boolean(panelListingMediaInput && panelListingMediaInput.disabled));
    pickLabel.classList.toggle("is-loading", panelListingMediaBusy);
    pickLabel.setAttribute("aria-disabled", String(Boolean(panelListingMediaInput && panelListingMediaInput.disabled)));
    pickLabel.setAttribute("aria-busy", String(panelListingMediaBusy));
    const text = pickLabel.querySelector("span");
    if (text) text.textContent = panelListingMediaBusy ? "Uploading…" : "Choose photos or videos";
  }
  const note = $("#panelListingMediaNote");
  if (note) {
    note.textContent = panelListingMediaBusy
      ? "Uploading… This can take a moment for videos."
      : full
        ? `You added ${MAX_SUBMISSION_MEDIA} files. Remove one to add another.`
        : "Up to 6 files. Photos: PNG, JPG, WebP, or GIF, up to 5 MB each. Videos: MP4 or WebM, up to 15 MB each. New files show on the store page as soon as you save.";
  }
}

function setPanelListingError(message, options = {}) {
  const el = $("#panelListingError");
  if (!el) return;
  panelMediaErrorText = message || "";
  el.innerHTML = "";
  el.hidden = !message;
  if (!message) return;
  const text = document.createElement("span");
  text.textContent = message;
  el.appendChild(text);
  if (options.retry && panelMediaFailedFiles.length && !panelListingMediaBusy) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "field-error-retry";
    btn.dataset.panelMediaRetry = "";
    btn.textContent = panelMediaFailedFiles.length === 1 ? "Retry upload" : `Retry ${panelMediaFailedFiles.length} uploads`;
    el.appendChild(btn);
    const hint = document.createElement("span");
    hint.className = "field-error-hint";
    hint.textContent = "The file stays on this device until it uploads. Nothing was added to the showcase.";
    el.appendChild(hint);
  }
}

function openPanelListingEdit(id) {
  if (!adminPanelData || !id || !panelEditDialog) return;
  const item = (adminPanelData.live || []).find((entry) => entry.id === id);
  if (!item) {
    showToast("That listing is not live any more. Refresh the panel.");
    return;
  }
  adminPanelEditId = id;
  panelEditStale = false;
  panelListingMedia = safeMediaList(item.mediaItems || []);
  panelListingMediaBusy = false;
  panelListingSaving = false;
  panelMediaFailedFiles = [];
  panelUploadProgress = [];
  setPanelListingError("");
  const nameEl = $("#panelListingName");
  const catEl = $("#panelListingCategory");
  const pitchEl = $("#panelListingPitch");
  const linkEl = $("#panelListingLink");
  const heading = $("#panelEditName");
  if (heading) heading.textContent = item.name || "this listing";
  if (nameEl) nameEl.value = item.name || "";
  if (catEl) catEl.value = CATEGORIES.some((cat) => cat.id === item.category) ? item.category : "";
  if (pitchEl) pitchEl.value = item.pitch || "";
  if (linkEl) linkEl.value = item.link || "";
  fillPanelListingMedia();
  renderSavedUploadNote();
  const saveBtn = $("#panelListingSave");
  if (saveBtn) saveBtn.disabled = false;
  const saveLabel = $("#panelListingSaveLabel");
  if (saveLabel) saveLabel.textContent = "Save changes";
  [libraryDialog, formDialog, adminDialog, aiReviewsDialog, accountDialog, $("#troubleshootDialog")].forEach((dialog) => {
    if (dialog && dialog.open) dialog.close();
  });
  openDialog(panelEditDialog);
  panelEditDialog.scrollTop = 0;
  if (nameEl) nameEl.focus({ preventScroll: true });
}

async function uploadPanelMediaFiles(files) {
  if (!files.length || panelListingMediaBusy) return;
  panelListingMediaBusy = true;
  panelMediaFailedFiles = [];
  panelUploadProgress = [];
  setPanelListingError("");
  fillPanelListingMedia();
  const skipped = [];
  const failed = [];
  try {
    for (const file of files) {
      if (panelListingMedia.length >= MAX_SUBMISSION_MEDIA) {
        skipped.push(`You can add up to ${MAX_SUBMISSION_MEDIA} photos and videos. Extra files were skipped.`);
        break;
      }
      const mimeType = String(file.type || "").toLowerCase();
      if (!MEDIA_TYPES.has(mimeType)) {
        skipped.push(`${file.name} is not a supported type. Use PNG, JPG, WebP, or GIF photos, or MP4 or WebM videos.`);
        continue;
      }
      const kind = mimeType.startsWith("video/") ? "video" : "image";
      if (file.size > MEDIA_LIMITS[kind]) {
        skipped.push(`${file.name} is too large. The limit is ${kind === "video" ? "15" : "5"} MB for ${kind === "video" ? "videos" : "photos"}.`);
        continue;
      }
      if (!file.size) {
        skipped.push(`${file.name} is empty. Pick another file.`);
        continue;
      }
      fillPanelListingMedia();
      const state = mediaUploadStateFor(file, mimeType, "panel");
      const kept = state.uploadId ? Math.min(state.sent, file.size) : 0;
      const row = { id: `p${(panelProgressSeq += 1)}`, name: file.name || "File", percent: Math.round((kept / Math.max(1, file.size)) * 100), state: "uploading" };
      panelUploadProgress.push(row);
      renderMediaProgress(panelMediaProgressEl, panelUploadProgress);
      try {
        const uploaded = await uploadMediaResumable(file, mimeType, state, (ratio) => {
          row.state = "uploading";
          row.percent = Math.round(Math.max(0, Math.min(1, ratio)) * 100);
          renderMediaProgress(panelMediaProgressEl, panelUploadProgress);
        });
        if (!uploaded || typeof uploaded.url !== "string") throw new Error("The server did not send the file back.");
        panelListingMedia.push({
          url: uploaded.url,
          type: uploaded.type === "video" ? "video" : "image",
          mimeType: uploaded.mimeType || mimeType,
          size: Number(uploaded.size) || file.size
        });
        panelListingMedia = safeMediaList(panelListingMedia);
        row.percent = 100;
        row.state = "done";
        fillPanelListingMedia();
        window.setTimeout(() => {
          if (!panelUploadProgress.includes(row)) return;
          panelUploadProgress = panelUploadProgress.filter((item) => item !== row);
          renderMediaProgress(panelMediaProgressEl, panelUploadProgress);
        }, 1500);
      } catch (error) {
        if (error.status === 401 || error.status === 403) {
          mediaUploadStates.delete(file);
          panelUploadProgress = panelUploadProgress.filter((item) => item !== row);
          renderMediaProgress(panelMediaProgressEl, panelUploadProgress);
          panelEditDialog.close();
          handleSessionLost();
          return;
        }
        if (error.readFailed) {
          mediaUploadStates.delete(file);
          panelUploadProgress = panelUploadProgress.filter((item) => item !== row);
          renderMediaProgress(panelMediaProgressEl, panelUploadProgress);
          skipped.push(mediaUploadErrorText(file, error));
          continue;
        }
        if (error.status === 400 || error.status === 403 || error.status === 404 || error.status === 413) dropMediaUpload(file);
        row.state = "failed";
        row.percent = 0;
        renderMediaProgress(panelMediaProgressEl, panelUploadProgress);
        failed.push({ file, message: mediaUploadErrorText(file, error) });
      }
    }
  } finally {
    panelListingMediaBusy = false;
    panelMediaFailedFiles = failed.map((row) => row.file);
    fillPanelListingMedia();
    const parts = [];
    if (failed.length) {
      const more = failed.length > 1 ? ` (${failed.length - 1} more file${failed.length === 2 ? "" : "s"} also failed)` : "";
      const resumable = failed.some((item) => {
        const info = mediaUploadStates.get(item.file);
        return Boolean(info && info.uploadId && info.sent > 0);
      });
      parts.push(`${failed[0].message}${more} ${resumable ? "Press Retry to continue from where it stopped." : "Press Retry to try again."}`);
    }
    if (skipped.length) {
      const more = skipped.length > 1 ? ` (${skipped.length - 1} more file${skipped.length === 2 ? "" : "s"} skipped)` : "";
      parts.push(skipped[0] + more);
    }
    setPanelListingError(parts.join(" "), { retry: failed.length > 0 });
  }
}

async function handlePanelMediaPick() {
  if (!panelListingMediaInput) return;
  const files = Array.from(panelListingMediaInput.files || []);
  panelListingMediaInput.value = "";
  if (!files.length || !backend.available || !currentUser || panelListingMediaBusy) return;
  await uploadPanelMediaFiles(files);
}

function retryPanelMediaUploads(button) {
  if (panelListingMediaBusy || !panelMediaFailedFiles.length) return;
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
  }
  uploadPanelMediaFiles(panelMediaFailedFiles.slice());
}

async function savePanelListingEdit(event) {
  if (event) event.preventDefault();
  if (!adminPanelEditId || panelListingSaving || panelListingMediaBusy) return;
  if (panelEditStale) {
    setPanelListingError("This listing is no longer live. Another reviewer may have taken it down. Close this dialog to see the latest list.");
    return;
  }
  const nameEl = $("#panelListingName");
  const catEl = $("#panelListingCategory");
  const pitchEl = $("#panelListingPitch");
  const linkEl = $("#panelListingLink");
  const name = nameEl ? nameEl.value.trim() : "";
  const category = catEl ? catEl.value : "";
  const pitch = pitchEl ? pitchEl.value.trim() : "";
  const link = linkEl ? linkEl.value.trim() : "";
  if (name.length < 2 || name.length > 40) {
    setPanelListingError("Enter the extension name, from 2 to 40 characters.");
    if (nameEl) nameEl.focus();
    return;
  }
  if (!category) {
    setPanelListingError("Choose a category.");
    if (catEl) catEl.focus();
    return;
  }
  if (pitch.length < 8 || pitch.length > 90) {
    setPanelListingError("Write a pitch from 8 to 90 characters.");
    if (pitchEl) pitchEl.focus();
    return;
  }
  if (!/^https:\/\/\S+$/i.test(link)) {
    setPanelListingError("Enter a full link that starts with https://.");
    if (linkEl) linkEl.focus();
    return;
  }
  panelListingSaving = true;
  setPanelListingError("");
  const saveBtn = $("#panelListingSave");
  const saveLabel = $("#panelListingSaveLabel");
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.classList.add("is-loading");
    saveBtn.setAttribute("aria-busy", "true");
  }
  if (saveLabel) saveLabel.textContent = "Saving…";
  try {
    const data = await apiFetch(`admin/listings/${encodeURIComponent(adminPanelEditId)}`, {
      method: "PATCH",
      body: { name, category, pitch, link, media: panelListingMedia.map((item) => item.url) }
    });
    adminPanelData = data;
    adminPanelEditId = "";
    if (panelEditDialog.open) panelEditDialog.close();
    renderAdminPanel();
    showToast("Live listing updated.");
    try { await loadPublished(); } catch (error) { /* the panel data is already fresh */ }
    if (typeof route === "function") route();
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      panelEditDialog.close();
      handleSessionLost();
      return;
    }
    const message = error.fields ? Object.values(error.fields)[0] : (error.message || "Could not save the listing. Try again.");
    setPanelListingError(message);
  } finally {
    panelListingSaving = false;
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.classList.remove("is-loading");
      saveBtn.removeAttribute("aria-busy");
    }
    if (saveLabel) saveLabel.textContent = "Save changes";
  }
}

async function restorePanelListing(id, button) {
  if (!id || !button || adminPanelBusy) return;
  adminPanelBusy = true;
  button.disabled = true;
  button.classList.add("is-loading");
  try {
    const data = await apiFetch(`admin/listings/${encodeURIComponent(id)}/restore`, { method: "POST", body: {} });
    adminPanelData = data;
    renderAdminPanel();
    showToast("Listing restored. It is live in the store again.");
    try { await loadPublished(); } catch (error) { /* the panel data is already fresh */ }
    if (typeof route === "function") route();
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      adminPanelDialog.close();
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not restore the listing. Try again.");
    button.disabled = false;
    button.classList.remove("is-loading");
  } finally {
    adminPanelBusy = false;
  }
}

async function savePanelEngineSettings(button) {
  if (!button || adminPanelBusy || !adminPanelData) return;
  const field = (key) => adminPanelBody.querySelector(`[data-panel-engine="${key}"]`);
  const check = (key) => {
    const el = field(key);
    return Boolean(el && el.checked);
  };
  const payload = {
    enabled: check("enabled"),
    autoApprove: check("autoApprove"),
    autoReject: check("autoReject"),
    aiEnabled: check("aiEnabled"),
    minScore: NaN,
    minSecurity: NaN,
    aiMinConfidence: NaN,
    aiApproveFloor: NaN,
    aiRejectFloor: NaN
  };
  for (const key of ["minScore", "minSecurity", "aiMinConfidence", "aiApproveFloor", "aiRejectFloor"]) {
    const el = field(key);
    const value = el ? Number(String(el.value).trim()) : NaN;
    payload[key] = value;
    if (!Number.isFinite(value) || Math.round(value) !== value || value < 50 || value > 100) {
      showToast("Use a whole number from 50 to 100 for each threshold.");
      if (el) el.focus();
      return;
    }
  }
  adminPanelBusy = true;
  button.disabled = true;
  button.classList.add("is-loading");
  try {
    const data = await apiFetch("admin/engine", { method: "POST", body: payload });
    applyAdminView(data);
    adminPanelData.engine = data.engine || adminPanelData.engine;
    if (adminPanelData.overview && data.engine && data.engine.ai) adminPanelData.overview.server.ai = data.engine.ai;
    showToast("Engine settings saved");
    await loadAdminPanel();
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      adminPanelDialog.close();
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not save the settings. Try again.");
    button.disabled = false;
    button.classList.remove("is-loading");
  } finally {
    adminPanelBusy = false;
  }
}

/* ---------- Backend boot ---------- */
function parseTelegramStartParam(raw) {
  const value = String(raw || "").trim();
  const match = /^ext_([a-z0-9][a-z0-9-]{0,39})(?:_([A-Za-z0-9]{12}))?$/.exec(value);
  if (match) return { extId: match[1], ticket: match[2] || "" };
  if (/^[a-z0-9][a-z0-9-]{0,39}$/.test(value)) return { extId: value, ticket: "" };
  return null;
}

function addExtensionFromTelegram(extId) {
  const ext = EXTENSIONS.find((item) => item.id === extId && !item.community);
  if (!ext) return null;
  if (!state.added.has(ext.id)) {
    setAdded(ext.id, true);
    showToast(`${ext.name} added from Telegram`);
  }
  return ext;
}

async function handleTelegramStartParam() {
  const raw = window.location.hash.replace(/^#/, "");
  if (!raw || raw.startsWith("/") || (!raw.includes("tgWebAppStartParam") && !raw.includes("tgWebAppData"))) return;
  let params;
  try {
    params = new URLSearchParams(raw);
  } catch (error) {
    return;
  }
  const initData = params.get("tgWebAppData") || "";
  if (initData) telegramInitData = initData;
  const parsed = parseTelegramStartParam(params.get("tgWebAppStartParam") || "");
  const ext = parsed ? EXTENSIONS.find((item) => item.id === parsed.extId && !item.community) : null;
  if (parsed && !ext) return;

  if (initData) {
    try {
      const result = await apiFetch("telegram/miniapp", { method: "POST", body: { initData } });
      if (result && Array.isArray(result.saved)) applySaved(result.saved);
      if (result && result.linked) {
        if (result.extension && result.extension.newlyConnected) showToast(`${result.extension.name} connected to ${result.user.name}`);
        else if (result.linkedNow) showToast(`Telegram linked to ${result.user.name}`);
      } else if (ext) {
        addExtensionFromTelegram(ext.id);
        showToast("Sign in to TeleForge in your browser, then tap Add again to link Telegram.");
      }
    } catch (error) {
      if (ext) addExtensionFromTelegram(ext.id);
    }
  } else if (ext) {
    addExtensionFromTelegram(ext.id);
  }

  window.history.replaceState(null, "", ext ? `#/extension/${ext.id}` : "#/");
  route();
}

async function retryHomeLoad() {
  if (homeRetryBusy) return;
  homeRetryBusy = true;
  if (typeof setHomeError === "function") setHomeError("");
  if (typeof setHomeLoading === "function") setHomeLoading(true);
  try {
    await initAccount();
  } finally {
    homeRetryBusy = false;
  }
}

async function retryDetailLoad() {
  if (homeRetryBusy) return;
  homeRetryBusy = true;
  detailView.innerHTML = detailSkeletonHTML();
  detailView.setAttribute("aria-busy", "true");
  try {
    if (!backend.available) await initAccount();
    else await loadPublished();
  } finally {
    homeRetryBusy = false;
    route();
  }
}

/* Remove the top loading bar when the first load is done. */
function finishBoot() {
  const root = document.documentElement;
  if (!root.classList.contains("is-booting")) return;
  root.classList.remove("is-booting");
  root.classList.add("is-ready");
}

async function initAccount() {
  /* The home grid and saved list show skeletons until the first server answer arrives. */
  libraryLoading = true;
  if (typeof setHomeLoading === "function") setHomeLoading(true);
  /* Start the first-load requests together, so the page waits for one round trip instead of three. */
  const configPromise = apiFetch("config");
  const mePromise = apiFetch("me");
  /* This may not be awaited on some paths. Keep unused failures quiet. */
  mePromise.catch(() => {});
  let catalogPromise = Promise.resolve(false);
  try {
    const config = await configPromise;
    if (!config || config.auth !== true) {
      const noApi = new Error("No API");
      noApi.noApi = true;
      throw noApi;
    }
    backend.available = true;
    backend.mail = config.mail === true;
    backend.bot = normalizeBotUsername(config.telegram && config.telegram.bot) || "TeleForgeBot";
    backend.mode = config.telegram && config.telegram.mode === "miniapp" ? "miniapp" : "bot";
    backend.app = config.telegram && typeof config.telegram.app === "string" ? config.telegram.app : "";
    backend.botConfigured = Boolean(config.telegram && config.telegram.configured === true);
    if (typeof loadCatalog === "function") catalogPromise = loadCatalog({ reset: true, initial: true });
  } catch (error) {
    backend.available = false;
    backend.mail = false;
    libraryLoading = false;
    const noApi = error.noApi === true || error.status === 404 || error.status === 400;
    if (!noApi) {
      /* The server is expected here but did not answer. Say so and offer a retry. */
      publishedLoadFailed = true;
      if (typeof setHomeError === "function") {
        setHomeError("Could not reach the TeleForge server", "The store could not load its latest listings. Check your connection, then try again. The sample listings below still work.");
      }
    }
  }
  /* The status check can fail before this answer arrives. Render again so the
     status pill and the outage banner know whether a server is expected here. */
  if (typeof renderStatusUI === "function") renderStatusUI();

  if (backend.available) {
    const guestItems = readGuestFlag() ? guestItemsFromStorage() : [];
    try {
      applyMe(await mePromise);
    } catch (error) {
      if (error.status === 401) {
        /* The session ended. Keep the guest list and browser-saved submissions from this browser. */
        currentUser = null;
        submissions = loadSubmissions();
        applySaved(guestItems);
        if (!guestItems.length) clearGuestSaved();
      } else {
        backend.available = false;
        publishedLoadFailed = true;
        if (typeof setHomeError === "function") {
          setHomeError("Could not load your account", "The TeleForge server did not answer. Check your connection, then try again.");
        }
      }
    }
    /* The sign-in check is done. An account dialog that opened during it can show its real view now. */
    authChecked = true;
    refreshAccountDialogCheck();
    libraryLoading = false;
    if (backend.available && currentUser && guestItems.length) {
      try {
        applyMe(await apiFetch("me/saved/merge", { method: "POST", body: { items: guestItems } }));
      } catch (error) {
        /* The account list still loads even if the merge fails. */
      }
      clearGuestSaved();
    } else if (currentUser) {
      clearGuestSaved();
    }
    await refreshTelegramTicket(true);
    window.clearInterval(telegramTicketTimer);
    telegramTicketTimer = window.setInterval(() => {
      if (currentUser) refreshTelegramTicket();
    }, 5 * 60 * 1000);
    const catalogLoaded = await catalogPromise;
    if (!catalogLoaded && backend.available) publishedLoadFailed = true;
    if (typeof ensureExtensionsByIds === "function" && state.added.size) await ensureExtensionsByIds(Array.from(state.added));
    if (typeof loadLiveFeed === "function") await loadLiveFeed();
  }

  authReady = true;
  authChecked = true;
  initialDataPending = false;
  libraryLoading = false;
  if (typeof setHomeLoading === "function") setHomeLoading(false);
  finishBoot();
  updateAccountUI();
  renderLibrary();
  refreshAccountDialogCheck();
  if (/^#\/extension\//.test(window.location.hash)) route();
  if (backend.available) {
    /* An email reset link opens the form for a new password. */
    let resetParam = "";
    try {
      resetParam = new URLSearchParams(window.location.search).get("reset") || "";
    } catch (error) {
      resetParam = "";
    }
    if (resetParam) openAccountDialog({ mode: "reset", token: resetParam });
    /* A verification link from the sign-up email signs the user in. */
    let verifyParam = "";
    try {
      verifyParam = new URLSearchParams(window.location.search).get("verify") || "";
    } catch (error) {
      verifyParam = "";
    }
    if (verifyParam) await handleVerifyLink(verifyParam);
    /* An invite link from a reviewer opens the form to join as a reviewer. */
    let inviteParam = "";
    try {
      inviteParam = new URLSearchParams(window.location.search).get("invite") || "";
    } catch (error) {
      inviteParam = "";
    }
    if (inviteParam) openAccountDialog({ mode: "invite", token: inviteParam });
    await handleTelegramStartParam();
  }
}

/* ---------- Event wiring ---------- */
/* ---------- Guided setup and pairing wizard ---------- */
function setupEl(selector) {
  return setupDialog ? setupDialog.querySelector(selector) : null;
}

function setupDateLabel(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" });
}

function setupTimeLabel(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" });
}

function setupDateTimeLabel(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return `${setupDateLabel(iso)}, ${setupTimeLabel(iso)}`;
}

function setupSetResult(el, state, text) {
  if (!el) return;
  el.hidden = !text;
  el.className = `setup-result${state ? ` setup-result--${state}` : ""}`;
  el.textContent = text || "";
}

function setupSetWebhookResult(state, title, rows) {
  const box = setupEl("[data-setup-webhook-result]");
  if (!box) return;
  box.hidden = false;
  box.className = `setup-result setup-result--${state}`;
  box.textContent = "";
  const head = document.createElement("strong");
  head.textContent = title;
  box.appendChild(head);
  if (Array.isArray(rows) && rows.length) {
    const list = document.createElement("dl");
    list.className = "setup-result-list";
    rows.forEach(([label, value]) => {
      const row = document.createElement("div");
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      dt.textContent = `${label}: `;
      dd.textContent = value;
      row.append(dt, dd);
      list.appendChild(row);
    });
    box.appendChild(list);
  }
}

function setupSetPill(name, state, text) {
  const pill = setupEl(`[data-setup-pill="${name}"]`);
  if (!pill) return;
  pill.textContent = text;
  pill.dataset.state = state;
}

function setupShowTrack(track) {
  if (!["web", "token", "webhook"].includes(track)) track = "web";
  setupTrack = track;
  if (!setupDialog) return;
  setupDialog.querySelectorAll("[data-setup-track]").forEach((tab) => {
    const active = tab.dataset.setupTrack === track;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-pressed", String(active));
  });
  setupDialog.querySelectorAll("[data-setup-panel]").forEach((panel) => {
    panel.hidden = panel.dataset.setupPanel !== track;
  });
  setupDialog.scrollTop = 0;
}

function openSetupDialog(track = setupTrack) {
  if (!setupDialog) return;
  closeMobileNav();
  const statusDialog = $("#statusDialog");
  if (statusDialog && statusDialog.open) statusDialog.close();
  const troubleshootDialog = $("#troubleshootDialog");
  if (troubleshootDialog && troubleshootDialog.open) troubleshootDialog.close();
  setupShowTrack(track);
  openDialog(setupDialog);
  loadSetupStatus();
  const active = setupDialog.querySelector(`[data-setup-track="${setupTrack}"]`);
  if (active) active.focus({ preventScroll: true });
}

async function loadSetupStatus({ quiet = false } = {}) {
  try {
    setupInfo = await apiFetch("setup/status");
  } catch (error) {
    if (!quiet) {
      setupSetPill("bot", "warn", "Bot: status unavailable");
      setupSetPill("pair", "warn", "Telegram account: status unavailable");
      ["[data-setup-web-state]", "[data-setup-token-state]", "[data-setup-webhook-state]"].forEach((selector) => {
        const box = setupEl(selector);
        if (box) {
          box.dataset.state = "warn";
          box.textContent = error.message || "Cannot reach the server. Try again.";
        }
      });
    }
    return null;
  }
  renderSetup();
  return setupInfo;
}

function renderSetup() {
  const info = setupInfo;
  if (!info || !setupDialog) return;
  const tg = info.telegram || {};
  const pairing = info.pairing || {};
  const bot = `@${tg.bot || backend.bot || "TeleForgeBot"}`;
  const handlerLabels = { off: "bot off", polling: "polling", webhook: "webhook", "no-url": "no webhook URL" };
  const handler = handlerLabels[tg.handler] || "unknown";
  setupSetPill("bot", tg.tokenSet ? (tg.handler === "webhook" || tg.handler === "polling" ? "ok" : "warn") : "off", tg.tokenSet ? `Bot token: set · ${handler}` : "Bot token: not set");
  if (!pairing.signedIn) setupSetPill("pair", "warn", "Telegram account: sign in to pair");
  else if (pairing.linked) setupSetPill("pair", "ok", `Telegram account: linked${pairing.username ? ` as @${pairing.username}` : ""}`);
  else setupSetPill("pair", "warn", "Telegram account: not linked yet");
  renderSetupWeb(tg, pairing, bot);
  renderSetupToken(tg, bot);
  renderSetupWebhook(tg, handler);
}

function renderSetupWeb(tg, pairing, bot) {
  const state = setupEl("[data-setup-web-state]");
  const button = setupEl("[data-setup-get-link]");
  const box = setupEl("[data-setup-pair-box]");
  const signInBox = setupEl("[data-setup-signin-box]");
  const canPair = Boolean(pairing.signedIn && tg.tokenSet && tg.handler !== "off");
  if (signInBox) signInBox.hidden = Boolean(pairing.signedIn);
  if (state) {
    let tone = "info";
    let text = "";
    if (!tg.tokenSet || tg.handler === "off") {
      tone = "warn";
      text = "This server has no bot token yet, so the bot cannot reply. Finish the Bot token path first, then come back here.";
    } else if (!pairing.signedIn) {
      tone = "warn";
      text = "Sign in to TeleForge first. The pairing link is tied to your account.";
    } else if (pairing.linked) {
      tone = "ok";
      const who = [pairing.name || "", pairing.username ? `@${pairing.username}` : ""].filter(Boolean).join(" ");
      const when = pairing.linkedAt ? ` since ${setupDateLabel(pairing.linkedAt)}` : "";
      text = `Linked to ${who || "your Telegram account"}${when}. You can make a new link to replace it.`;
    } else {
      text = `Signed in as ${currentUser ? currentUser.email : "your TeleForge account"}. Ready to make a pairing link for ${bot}.`;
    }
    state.dataset.state = tone;
    state.textContent = text;
  }
  if (button) {
    button.disabled = !canPair;
    button.setAttribute("aria-disabled", String(!canPair));
  }
  if (!canPair) {
    if (box) box.hidden = true;
    setupPairLink = "";
  }
}

function renderSetupToken(tg, bot) {
  const state = setupEl("[data-setup-token-state]");
  if (!state) return;
  let tone = "warn";
  let text = "";
  if (!tg.tokenSet) {
    text = `This server has no bot token yet. Bot username in links: ${bot} (or your TELEGRAM_BOT value).`;
  } else if (tg.handler === "webhook") {
    tone = "ok";
    text = `This server has a bot token and uses a webhook. Bot username in links: ${bot}.`;
  } else if (tg.handler === "polling") {
    tone = "ok";
    text = `This server has a bot token and uses long polling (good for local tests). Bot username in links: ${bot}.`;
  } else {
    text = `This server has a bot token but no webhook URL. Add PUBLIC_URL (https) or set TELEGRAM_POLLING=1, then restart. Bot username in links: ${bot}.`;
  }
  state.dataset.state = tone;
  state.textContent = text;
  const serverBtn = setupEl("[data-setup-check-server-token]");
  if (serverBtn) {
    serverBtn.disabled = !tg.tokenSet;
    serverBtn.setAttribute("aria-disabled", String(!tg.tokenSet));
  }
}

function renderSetupWebhook(tg, handler) {
  const state = setupEl("[data-setup-webhook-state]");
  if (!state) return;
  let tone = "warn";
  let text = "";
  if (!tg.tokenSet) {
    text = "This server has no bot token yet. Finish the Bot token path before you set up a webhook.";
  } else if (handler === "polling") {
    text = "This server uses long polling (TELEGRAM_POLLING=1). Turn polling off to use a webhook.";
  } else if (handler === "no-url") {
    text = "A token is set, but there is no webhook URL yet. Add PUBLIC_URL or TELEGRAM_WEBHOOK_URL, then restart the server.";
  } else if (handler === "webhook") {
    tone = "ok";
    text = `Webhook mode is on. The server registers ${tg.webhookUrl || "/api/telegram/webhook"} at startup.`;
  } else {
    text = "This server is not set up for Telegram yet.";
  }
  state.dataset.state = tone;
  state.textContent = text;
  const checkBtn = setupEl("[data-setup-check-webhook]");
  if (checkBtn) {
    checkBtn.disabled = !tg.tokenSet;
    checkBtn.setAttribute("aria-disabled", String(!tg.tokenSet));
  }
}

async function setupGetPairLink() {
  const button = setupEl("[data-setup-get-link]");
  const result = setupEl("[data-setup-web-result]");
  const info = setupInfo || await loadSetupStatus();
  if (!info) return;
  const tg = info.telegram || {};
  const pairing = info.pairing || {};
  if (!pairing.signedIn) {
    setupSetResult(result, "error", "Sign in to TeleForge first, then make the pairing link.");
    return;
  }
  if (!tg.tokenSet || tg.handler === "off") {
    setupSetResult(result, "error", "This server has no bot token yet. Finish the Bot token path first.");
    return;
  }
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
    button.setAttribute("aria-busy", "true");
    button.textContent = "Making link…";
  }
  try {
    const ticket = await apiFetch("me/telegram/ticket", { method: "POST" });
    const bot = String(tg.bot || backend.bot || "TeleForgeBot").replace(/^@/, "");
    setupPairLink = `https://t.me/${encodeURIComponent(bot)}?start=${encodeURIComponent(`pair_${ticket.ticket}`)}`;
    setupPairExpiresAt = ticket.expiresAt || "";
    const box = setupEl("[data-setup-pair-box]");
    const code = setupEl("[data-setup-pair-link]");
    const open = setupEl("[data-setup-pair-open]");
    const expiry = setupEl("[data-setup-pair-expiry]");
    const copy = setupEl('[data-copy-setup="pair"]');
    if (code) code.textContent = setupPairLink;
    if (open) {
      open.href = setupPairLink;
      open.hidden = false;
    }
    if (expiry) {
      const when = setupTimeLabel(setupPairExpiresAt);
      expiry.textContent = when ? `Works once. Expires at ${when}.` : "Works once and lasts 30 minutes.";
    }
    if (copy) {
      copy.textContent = "Copy";
      copy.classList.remove("is-copied");
    }
    if (box) box.hidden = false;
    setupSetResult(result, "info", "Pairing link ready. Open it in Telegram Web or the Telegram app, then press Start in the bot chat.");
  } catch (error) {
    setupSetResult(result, "error", error.message || "Could not make a pairing link. Try again.");
  } finally {
    if (button) {
      button.textContent = "Get pairing link";
      button.classList.remove("is-loading");
      button.removeAttribute("aria-busy");
      const latest = setupInfo && setupInfo.telegram ? setupInfo.telegram : tg;
      const latestPairing = setupInfo && setupInfo.pairing ? setupInfo.pairing : pairing;
      button.disabled = !(latestPairing.signedIn && latest.tokenSet && latest.handler !== "off");
    }
  }
}

async function setupCheckPair() {
  const button = setupEl("[data-setup-check-pair]");
  const result = setupEl("[data-setup-web-result]");
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
    button.setAttribute("aria-busy", "true");
  }
  try {
    const info = await loadSetupStatus({ quiet: true });
    if (!info) {
      setupSetResult(result, "error", "Cannot reach the server. Check your connection and try again.");
      return;
    }
    const pairing = info.pairing || {};
    if (!pairing.signedIn) {
      setupSetResult(result, "error", "Sign in to TeleForge to check your paired Telegram account.");
      return;
    }
    if (pairing.linked) {
      const who = [pairing.name || "", pairing.username ? `@${pairing.username}` : ""].filter(Boolean).join(" ");
      const when = pairing.linkedAt ? ` Linked ${setupDateLabel(pairing.linkedAt)}.` : "";
      setupSetResult(result, "ok", `Linked to ${who || "your Telegram account"}.${when} The bot will now connect extensions you add.`);
    } else {
      setupSetResult(result, "info", "Not linked yet. Open the pairing link, press Start in the bot chat, then press Check pairing status again. If the link is older than 30 minutes, make a new one.");
    }
  } catch (error) {
    setupSetResult(result, "error", error.message || "Could not check the pairing status. Try again.");
  } finally {
    if (button) {
      button.disabled = false;
      button.classList.remove("is-loading");
      button.removeAttribute("aria-busy");
    }
  }
}

async function setupCheckToken({ token = "", fromServer = false } = {}) {
  const form = setupEl("[data-setup-token-form]");
  const input = setupEl("#setupTokenInput");
  const submit = form ? form.querySelector('button[type="submit"]') : null;
  const pastedResult = setupEl("[data-setup-token-result]");
  const serverResult = setupEl("[data-setup-token-server-result]");
  const serverBtn = setupEl("[data-setup-check-server-token]");
  const resultEl = fromServer ? serverResult : pastedResult;
  if (!fromServer && submit) {
    submit.disabled = true;
    submit.classList.add("is-loading");
    submit.setAttribute("aria-busy", "true");
    submit.textContent = "Checking…";
  }
  if (fromServer && serverBtn) {
    serverBtn.disabled = true;
    serverBtn.classList.add("is-loading");
    serverBtn.setAttribute("aria-busy", "true");
    serverBtn.textContent = "Checking…";
  }
  try {
    const data = await apiFetch("setup/check-token", { method: "POST", body: token ? { token } : {} });
    if (!data.ok) {
      setupSetResult(resultEl, "error", data.error || "Telegram did not accept the token.");
      return data;
    }
    const botUser = data.bot || {};
    const handle = botUser.username ? `@${botUser.username}` : "your bot";
    const name = botUser.name ? ` (${botUser.name})` : "";
    if (fromServer) {
      setupSetResult(resultEl, "ok", `Token works. This server is linked to ${handle}${name}.`);
    } else if (data.matchesServerBot === false) {
      const current = setupInfo && setupInfo.telegram ? setupInfo.telegram.bot : "";
      setupSetResult(resultEl, "info", `Token works for ${handle}${name}. Set TELEGRAM_BOT=${botUser.username || "your_bot_username"} in your server settings${current ? ` (this server uses ${current} now)` : ""}, then restart.`);
    } else {
      setupSetResult(resultEl, "ok", `Token works for ${handle}${name}. Add it to your server settings with TELEGRAM_BOT=${botUser.username || "your_bot_username"}, then restart the server.`);
    }
    if (!fromServer && input) input.value = "";
    await loadSetupStatus({ quiet: true });
    return data;
  } catch (error) {
    setupSetResult(resultEl, "error", error.message || "Could not check the token. Try again.");
    return null;
  } finally {
    if (submit) {
      submit.textContent = "Check token";
      submit.disabled = false;
      submit.classList.remove("is-loading");
      submit.removeAttribute("aria-busy");
    }
    if (serverBtn) {
      serverBtn.textContent = "Check server token";
      serverBtn.classList.remove("is-loading");
      serverBtn.removeAttribute("aria-busy");
      const latest = setupInfo && setupInfo.telegram;
      serverBtn.disabled = Boolean(latest && !latest.tokenSet);
    }
  }
}

async function setupCheckWebhook() {
  const button = setupEl("[data-setup-check-webhook]");
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
    button.setAttribute("aria-busy", "true");
    button.textContent = "Checking…";
  }
  try {
    const data = await apiFetch("setup/webhook/check", { method: "POST", body: {} });
    if (!data.ok) {
      setupSetWebhookResult("error", "Webhook check failed", [["What to do", data.error || "Try again."]]);
      return;
    }
    const hook = data.webhook || {};
    const conf = data.configured || {};
    const rows = [];
    if (!hook.url) rows.push(["What to do", "Add PUBLIC_URL or TELEGRAM_WEBHOOK_URL, restart the server, and press Check webhook again."]);
    else if (conf.url && !conf.matches && !hook.lastErrorMessage) rows.push(["What to do", "Restart the server after changing the URL so it updates the webhook, or run the setWebhook command from step 3."]);
    rows.push(["Registered URL", hook.url || "No webhook is set for this bot."]);
    if (conf.url) rows.push(["Configured URL", conf.url]);
    rows.push(["Status", hook.lastErrorMessage ? `Last error: ${hook.lastErrorMessage}` : "No webhook errors reported."]);
    if (hook.lastErrorDate) rows.push(["Last error time", setupDateTimeLabel(hook.lastErrorDate)]);
    rows.push(["Pending updates", String(hook.pending || 0)]);
    if (hook.allowedUpdates && hook.allowedUpdates.length) rows.push(["Allowed updates", hook.allowedUpdates.join(", ")]);
    if (conf.polling) rows.push(["Polling", "On (TELEGRAM_POLLING=1). Turn it off to use a webhook."]);
    if (!conf.secretSet) rows.push(["Webhook secret", "Using the secret derived from the bot token. Set TELEGRAM_WEBHOOK_SECRET to pick your own."]);
    let state = "ok";
    let title = "Webhook is set.";
    if (!hook.url) {
      state = "warn";
      title = "No webhook is set for this bot.";
    } else if (hook.lastErrorMessage) {
      state = "error";
      title = "Telegram reports a webhook error.";
    } else if (conf.polling) {
      state = "warn";
      title = "A webhook is set while polling is on.";
    } else if (conf.url && !conf.matches) {
      state = "warn";
      title = "The registered URL does not match this server’s settings.";
    } else if (!conf.url) {
      state = "warn";
      title = "A webhook is set, but this server has no webhook URL in its settings.";
    } else if (hook.pending > 0) {
      state = "info";
      title = "Webhook is set. Some updates are waiting.";
    }
    setupSetWebhookResult(state, title, rows);
  } catch (error) {
    setupSetWebhookResult("error", "Webhook check failed", [["What to do", error.message || "Try again."]]);
  } finally {
    if (button) {
      button.textContent = "Check webhook";
      button.classList.remove("is-loading");
      button.removeAttribute("aria-busy");
      const latest = setupInfo && setupInfo.telegram;
      button.disabled = Boolean(latest && !latest.tokenSet);
    }
  }
}

async function setupCopy(button) {
  const key = button.dataset.copySetup || "";
  let text = "";
  if (key === "pair") text = setupPairLink;
  else {
    const code = setupEl(`[data-setup-code="${key}"]`);
    text = code ? code.textContent : "";
  }
  if (!text) return;
  const label = button.dataset.copyLabel || button.textContent;
  button.dataset.copyLabel = label;
  const copied = await copyText(text);
  const status = setupEl("[data-setup-copy-status]");
  if (status) status.textContent = copied ? "Copied to clipboard." : "Could not copy. Select the text and copy it.";
  if (!copied) {
    showToast("Could not copy. Select the text and copy it.");
    return;
  }
  button.textContent = "Copied";
  button.classList.remove("is-copied");
  void button.offsetWidth;
  button.classList.add("is-copied");
  window.clearTimeout(button._setupCopyTimer);
  button._setupCopyTimer = window.setTimeout(() => {
    button.textContent = label;
    button.classList.remove("is-copied");
  }, 1600);
}

/* ---------- Dialog motion ---------- */
/* Dialogs fade out for a moment before they close, in every browser. Close
   buttons, the backdrop, links, and Escape all call close(). If a dialog is
   shown again during the fade, it stays open. */
const DIALOG_CLOSE_MS = 170;

function dialogMotionOff() {
  return Boolean(typeof prefersReducedMotion !== "undefined" && prefersReducedMotion && prefersReducedMotion.matches);
}

function cancelDialogCloseMotion(dialog) {
  if (!dialog || !dialog._closeMotionTimer) return;
  window.clearTimeout(dialog._closeMotionTimer);
  dialog._closeMotionTimer = 0;
  dialog.classList.remove("is-closing");
}

function wireDialogMotion() {
  if (typeof HTMLDialogElement === "undefined" || HTMLDialogElement.prototype.close._telestoreMotion) return;
  const nativeClose = HTMLDialogElement.prototype.close;
  const nativeShowModal = HTMLDialogElement.prototype.showModal;
  const nativeShow = HTMLDialogElement.prototype.show;

  function closeWithMotion() {
    const dialog = this;
    if (!dialog.open) return;
    if (dialog._closeMotionTimer) {
      cancelDialogCloseMotion(dialog);
      return nativeClose.call(dialog);
    }
    if (dialogMotionOff()) return nativeClose.call(dialog);
    dialog.classList.add("is-closing");
    dialog._closeMotionTimer = window.setTimeout(() => {
      dialog._closeMotionTimer = 0;
      dialog.classList.remove("is-closing");
      if (dialog.open) nativeClose.call(dialog);
    }, DIALOG_CLOSE_MS);
  }
  closeWithMotion._telestoreMotion = true;

  function showWithMotion(native) {
    return function showDialog() {
      if (this._closeMotionTimer) {
        cancelDialogCloseMotion(this);
        if (this.open) return;
      }
      return native.apply(this, arguments);
    };
  }
  const showModalWithMotion = showWithMotion(nativeShowModal);
  const showWithMotionOpen = showWithMotion(nativeShow);
  showModalWithMotion._telestoreMotion = true;

  HTMLDialogElement.prototype.close = closeWithMotion;
  HTMLDialogElement.prototype.showModal = showModalWithMotion;
  HTMLDialogElement.prototype.show = showWithMotionOpen;

  /* Escape asks to cancel: stop the instant close and use the same fade. */
  document.addEventListener("cancel", (event) => {
    const dialog = event.target;
    if (!(dialog instanceof HTMLDialogElement) || !dialog.open) return;
    event.preventDefault();
    dialog.close();
  }, true);
}
wireDialogMotion();

/* Opens a dialog that may still be fading out: the fade is cancelled and the
   dialog stays up. */
function openDialog(dialog) {
  if (!dialog) return;
  if (dialog.open) {
    cancelDialogCloseMotion(dialog);
    return;
  }
  dialog.showModal();
}

function wireDialogs() {
  $("#dialogClose").addEventListener("click", () => formDialog.close());
  formDialog.addEventListener("click", (event) => {
    if (event.target === formDialog) formDialog.close();
  });
  formDialog.addEventListener("close", resetBuilderForm);

  $("#libraryClose").addEventListener("click", () => libraryDialog.close());
  libraryDialog.addEventListener("click", (event) => {
    if (event.target === libraryDialog) libraryDialog.close();
  });
  if (notificationsDialog) {
    $("#notificationsClose").addEventListener("click", () => notificationsDialog.close());
    notificationsDialog.addEventListener("click", (event) => {
      if (event.target === notificationsDialog) notificationsDialog.close();
    });
  }

  if (builderTestDialog) {
    builderTestDialog.addEventListener("click", (event) => {
      if (event.target === builderTestDialog) closeBuilderTestDialog();
    });
    builderTestDialog.addEventListener("input", (event) => {
      if (event.target !== builderTestLinkInput) return;
      builderTestLastLink = builderTestLinkInput.value.trim();
      renderBuilderTest();
    });
    builderTestDialog.addEventListener("change", (event) => {
      const check = event.target && event.target.closest ? event.target.closest("[data-builder-checklist-item]") : null;
      if (check) {
        const parsed = parseBuilderTestLink(builderTestLinkInput ? builderTestLinkInput.value : "");
        const key = builderTestKey(parsed);
        const ids = new Set(builderChecklistFor(parsed));
        if (check.checked) ids.add(check.dataset.builderChecklistItem);
        else ids.delete(check.dataset.builderChecklistItem);
        const list = BUILDER_CHECKLIST.map((item) => item.id).filter((id) => ids.has(id));
        if (list.length) builderChecklist[key] = list;
        else delete builderChecklist[key];
        saveBuilderChecklistStore();
        const row = check.closest(".testcheck-item");
        if (row) row.classList.toggle("is-done", check.checked);
        if (builderChecklistProgress) builderChecklistProgress.innerHTML = builderChecklistProgressHTML(parsed);
        persistBuilderChecklist(parsed, list);
        return;
      }
      const clientBox = event.target && event.target.closest ? event.target.closest("[data-builder-client-item]") : null;
      if (clientBox) {
        const parsed = parseBuilderTestLink(builderTestLinkInput ? builderTestLinkInput.value : "");
        const key = builderTestKey(parsed);
        const ids = new Set(builderClientsFor(parsed));
        if (clientBox.checked) ids.add(clientBox.dataset.builderClientItem);
        else ids.delete(clientBox.dataset.builderClientItem);
        const list = BUILDER_TEST_CLIENTS.map((item) => item.id).filter((id) => ids.has(id));
        if (list.length) builderClients[key] = list;
        else delete builderClients[key];
        saveBuilderClientsStore();
        const row = clientBox.closest(".testcheck-item");
        if (row) row.classList.toggle("is-done", clientBox.checked);
        if (builderClientsProgress) builderClientsProgress.innerHTML = builderClientsProgressHTML(parsed);
        persistBuilderClients(parsed, list);
        return;
      }
      const box = event.target && event.target.closest ? event.target.closest("[data-builder-test-mark]") : null;
      if (!box) return;
      const parsed = parseBuilderTestLink(builderTestLinkInput ? builderTestLinkInput.value : "");
      const marks = builderTestMarksFor(parsed);
      const ids = new Set(marks.list);
      if (box.checked) ids.add(box.dataset.builderTestMark);
      else ids.delete(box.dataset.builderTestMark);
      const list = BUILDER_TEST_METHODS.map((method) => method.id).filter((id) => ids.has(id));
      if (list.length) builderTestMarks[marks.key] = list;
      else delete builderTestMarks[marks.key];
      saveBuilderTestMarks();
      const item = box.closest(".testkit-item");
      if (item) item.classList.toggle("is-done", box.checked);
      if (builderTestProgress) builderTestProgress.innerHTML = builderTestProgressHTML(parsed);
      persistBuilderMethods(parsed, list);
    });
  }

  const safetyDialog = safetyDialogEl();
  if (safetyDialog) {
    safetyDialog.addEventListener("click", (event) => {
      if (event.target === safetyDialog) closeInstallSafety();
    });
    safetyDialog.addEventListener("close", () => {
      pendingInstall = null;
    });
  }
  const footprintDialog = footprintEl();
  if (footprintDialog) {
    const fpClose = $("#footprintClose");
    if (fpClose) fpClose.addEventListener("click", () => footprintDialog.close());
    footprintDialog.addEventListener("click", (event) => {
      if (event.target === footprintDialog) footprintDialog.close();
    });
  }

  themeToggle.addEventListener("click", () => {
    closeMobileNav();
    toggleTheme();
  });
}

function wireForm() {
  submitForm.addEventListener("submit", handleSubmit);
  if (builderNextBtn) builderNextBtn.addEventListener("click", nextBuilderStep);
  if (builderBackBtn) builderBackBtn.addEventListener("click", backBuilderStep);
  pitchInput.addEventListener("input", updatePitchCount);
  if (mediaInput) mediaInput.addEventListener("change", handleMediaPick);
  Object.keys(fieldConfig).forEach((key) => {
    const field = fieldConfig[key];
    const eventName = field.input.tagName === "SELECT" || field.input.type === "checkbox" ? "change" : "input";
    field.input.addEventListener(eventName, () => {
      if (field.input.getAttribute("aria-invalid") === "true") validateField(key);
    });
  });
  updatePitchCount();
}

/* =========================================================
   Telegram compatibility watch, install safety, and footprint monitor
   ========================================================= */

/* ---------- Telegram compatibility watch ---------- */
const COMPAT_STATE_META = {
  ok: { short: "Compatible", label: "Compatible", tone: "ok", icon: "check" },
  limited: { short: "With limits", label: "Works with limits", tone: "warn", icon: "bolt" },
  outdated: { short: "Needs re-check", label: "Needs re-check", tone: "warn", icon: "clock" },
  broken: { short: "Not compatible", label: "Not compatible", tone: "bad", icon: "bell" },
  unchecked: { short: "Not checked", label: "Not checked yet", tone: "muted", icon: "clock" }
};
const COMPAT_CLIENT_NAMES = ["Telegram Web A", "Telegram Web K", "Telegram Desktop"];
const COMPAT_CLIENT_STATUS = { works: "Works", limited: "Works with limits", broken: "Not compatible", unknown: "Not checked" };
let compatData = null;
let compatLoading = false;
let compatError = "";
let adminCompatData = null;
let adminCompatOpen = false;

function compatMeta(state) {
  return COMPAT_STATE_META[state] || COMPAT_STATE_META.unchecked;
}

function compatChipHTML(compat) {
  if (!compat) return "";
  const meta = compatMeta(compat.state);
  const full = compat.label || meta.label;
  return `<span class="compat-chip compat-chip--${meta.tone}" title="${escapeHTML(full)}">${icon(meta.icon)}<span>${escapeHTML(meta.short)}</span></span>`;
}

async function loadCompat({ quiet = false } = {}) {
  if (!backend.available || compatLoading) return;
  compatLoading = true;
  if (!quiet) compatError = "";
  try {
    compatData = await apiFetch("compat");
    compatError = "";
  } catch (error) {
    compatError = (error && error.message) || "Could not load compatibility checks.";
  } finally {
    compatLoading = false;
    const statusDialog = document.getElementById("statusDialog");
    if (statusDialog && statusDialog.open) renderStatusDialog();
  }
}

/* Used in the Compatibility & status dialog. */
function compatWatchHTML() {
  if (!backend.available) return `<p class="compat-note">Compatibility checks for community listings need the TeleForge server.</p>`;
  if (compatError && !compatData) return `<p class="compat-note">Could not load compatibility checks. ${escapeHTML(compatError)}</p>`;
  if (!compatData) return `<p class="compat-note">Loading compatibility checks…</p>`;
  const summary = compatData.summary || {};
  const listings = Array.isArray(compatData.listings) ? compatData.listings : [];
  const flagged = listings.filter((item) => item.state === "outdated" || item.state === "broken");
  const chips = [
    `<span class="compat-stat compat-stat--ok"><strong>${Number(summary.ok) || 0}</strong> compatible</span>`,
    `<span class="compat-stat compat-stat--warn"><strong>${Number(summary.limited) || 0}</strong> with limits</span>`,
    `<span class="compat-stat compat-stat--warn"><strong>${Number(summary.outdated) || 0}</strong> need re-check</span>`,
    `<span class="compat-stat compat-stat--bad"><strong>${Number(summary.broken) || 0}</strong> not compatible</span>`,
    `<span class="compat-stat compat-stat--muted"><strong>${Number(summary.unchecked) || 0}</strong> not checked</span>`
  ].join("");
  const clientRows = (compatData.clients || []).map((client) => `<li><strong>${escapeHTML(client.name)}</strong> <span>${client.changedAt ? `changed ${escapeHTML(publishedDateLabel(client.changedAt))}${client.note ? ` — ${escapeHTML(client.note)}` : ""}` : "no Telegram change recorded"}</span></li>`).join("");
  const flaggedHTML = flagged.length
    ? `<ul class="compat-flag-list">${flagged.map((item) => {
      const meta = compatMeta(item.state);
      return `<li><span class="compat-chip compat-chip--${meta.tone}">${icon(meta.icon)}<span>${escapeHTML(meta.short)}</span></span><a class="text-link" href="#/extension/${escapeHTML(item.id)}" data-close-status>${escapeHTML(item.name)}</a></li>`;
    }).join("")}</ul>`
    : `<p class="compat-note">${listings.length ? "No checked community listing is flagged right now." : "No live community listings are in the store yet."}</p>`;
  return `
    <div class="compat-summary">${chips}</div>
    <div class="compat-clients"><h4>Recorded Telegram changes</h4><ul>${clientRows}</ul><p class="compat-note">A reviewer records a change when a Telegram client updates. Listings checked before that date show “Needs re-check”. A check older than ${Number(compatData.staleDays) || 120} days also goes out of date.</p></div>
    ${flagged.length ? `<div class="compat-flagged"><h4>Listings that need attention</h4>${flaggedHTML}</div>` : flaggedHTML}
    <p class="compat-note">Community listings only. Built-in listings use the sample release notes above.</p>`;
}

function ownsListing(extId) {
  return Boolean(currentUser && Array.isArray(submissions) && submissions.some((sub) => sub.publishedId === extId));
}

/* Compatibility box on a community listing page. */
function communityCompatHTML(ext) {
  const compat = ext.compat || { state: "unchecked", clients: [], label: "Not checked yet", checkedAt: null, note: "" };
  const meta = compatMeta(compat.state);
  const clients = Array.isArray(compat.clients) ? compat.clients : [];
  const rows = clients.map((client) => {
    const status = client.status || "unknown";
    const tone = status === "works" ? "ok" : status === "limited" ? "warn" : status === "broken" ? "bad" : "muted";
    return `<li class="compat-row" data-compat-client="${escapeHTML(client.name)}" data-compat-status="${escapeHTML(status)}">
      <span class="compat-row-name">${escapeHTML(client.name)}</span>
      <span class="compat-chip compat-chip--${tone}">${escapeHTML(COMPAT_CLIENT_STATUS[status] || "Not checked")}</span>
      ${client.changedAfterCheck ? `<small>${icon("clock")}Telegram changed after this check</small>` : ""}
    </li>`;
  }).join("");
  const changedAfter = clients.filter((client) => client.changedAfterCheck).map((client) => client.name);
  const broken = clients.filter((client) => client.status === "broken").map((client) => client.name);
  let text = "";
  if (!compat.checkedAt) text = "A TeleForge reviewer has not checked this listing in Telegram clients yet. Ask for a re-check before you install it if it looks old.";
  else if (compat.state === "broken") text = `A reviewer found that this listing no longer works in ${broken.join(", ")}.`;
  else if (compat.state === "outdated") text = changedAfter.length ? `A Telegram client changed after the last check (${changedAfter.join(", ")}). This listing may be out of date.` : `The last check is ${Number(compat.ageDays) || 0} days old. Checks expire after ${Number(compat.staleDays) || 120} days.`;
  else if (compat.state === "limited") text = "The listing works, with small limits in the clients marked below.";
  else text = "A reviewer checked this listing and it works in the clients below.";
  const owner = ownsListing(ext.id);
  return `
    <section class="detail-block compat-box" id="compat" aria-labelledby="compatTitle" data-compat-state="${escapeHTML(compat.state || "unchecked")}">
      <div class="compat-box-head">
        <h2 id="compatTitle">Telegram compatibility</h2>
        <span class="compat-chip compat-chip--${meta.tone}" data-compat-label>${icon(meta.icon)}<span>${escapeHTML(meta.short)}</span></span>
      </div>
      <p class="compat-box-lead">${escapeHTML(text)}</p>
      ${rows ? `<ul class="compat-rows">${rows}</ul>` : ""}
      ${compat.note ? `<p class="compat-note">Reviewer note: ${escapeHTML(compat.note)}</p>` : ""}
      <div class="compat-box-foot">
        <small>${compat.checkedAt ? `Checked ${escapeHTML(publishedDateLabel(compat.checkedAt))}${compat.checkedBy ? ` · ${escapeHTML(compat.checkedBy)}` : ""}` : "No reviewer check recorded yet"}</small>
        ${owner && ext.ref ? `<button class="mini-link" type="button" data-compat-request="${escapeHTML(ext.id)}" data-compat-ref="${escapeHTML(ext.ref)}"${compat.recheckRequestedAt ? " disabled" : ""}>${icon("loop")}<span>${compat.recheckRequestedAt ? "Re-check requested" : "Request a re-check"}</span></button>` : ""}
      </div>
      ${compat.recheckRequestedAt ? `<p class="compat-note">Re-check requested ${escapeHTML(formatRelative(compat.recheckRequestedAt))}. A reviewer will check this listing again.</p>` : ""}
    </section>`;
}

async function requestCompatRecheck(button) {
  const ref = button.dataset.compatRef || "";
  if (!ref || button.disabled) return;
  button.disabled = true;
  button.classList.add("is-loading");
  try {
    await apiFetch(`me/submissions/${encodeURIComponent(ref)}/compat-request`, { method: "POST" });
    showToast("Re-check requested. A reviewer will look at it.");
    await loadPublished();
    if (/^#\/extension\//.test(window.location.hash)) route();
  } catch (error) {
    button.disabled = false;
    button.classList.remove("is-loading");
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not send the request. Try again.");
  }
}

/* Reviewer panel inside the review queue. */
function adminCompatHTML(compat) {
  const listings = Array.isArray(compat.listings) ? compat.listings : [];
  const clients = Array.isArray(compat.clients) ? compat.clients : [];
  const clientHTML = clients.map((client) => {
    const slug = client.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    return `<div class="admin-compat-client" data-compat-client-row="${escapeHTML(client.name)}">
      <div class="admin-compat-client-copy">
        <strong>${escapeHTML(client.name)}</strong>
        <small>${client.changedAt ? `Telegram changed ${escapeHTML(publishedDateLabel(client.changedAt))}${client.note ? ` — ${escapeHTML(client.note)}` : ""}` : "No Telegram change recorded"}</small>
      </div>
      <label class="sr-only" for="compatChangeNote-${slug}">What changed in ${escapeHTML(client.name)}</label>
      <input class="admin-note admin-compat-input" id="compatChangeNote-${slug}" type="text" maxlength="200" autocomplete="off" placeholder="What changed (optional)">
      <button class="sub-btn" type="button" data-compat-client-change="${escapeHTML(client.name)}">${icon("bolt")}<span>Record Telegram change</span></button>
    </div>`;
  }).join("");
  const listingHTML = listings.map((item) => {
    const meta = compatMeta(item.state);
    const selects = COMPAT_CLIENT_NAMES.map((name) => {
      const row = (item.clients || []).find((client) => client.name === name) || { status: "unknown" };
      const known = ["works", "limited", "broken"].includes(row.status);
      return `<label class="admin-compat-field"><span>${escapeHTML(name.replace("Telegram ", ""))}</span><select data-compat-select="${escapeHTML(item.id)}" data-compat-for="${escapeHTML(name)}" aria-label="${escapeHTML(name)} status for ${escapeHTML(item.name)}">
        ${["works", "limited", "broken"].map((value) => `<option value="${value}"${row.status === value ? " selected" : ""}>${COMPAT_CLIENT_STATUS[value]}</option>`).join("")}
        <option value=""${known ? "" : " selected"}>Not checked</option>
      </select></label>`;
    }).join("");
    return `<article class="admin-compat-item" data-compat-item="${escapeHTML(item.id)}" data-compat-state="${escapeHTML(item.state)}">
      <div class="admin-compat-item-head">
        <strong>${escapeHTML(item.name)}</strong>
        <span class="compat-chip compat-chip--${meta.tone}">${icon(meta.icon)}<span>${escapeHTML(meta.short)}</span></span>
      </div>
      <p class="admin-compat-meta">${item.checkedAt ? `Last check: ${escapeHTML(publishedDateLabel(item.checkedAt))}${item.checkedBy ? ` by ${escapeHTML(item.checkedBy)}` : ""}` : "No reviewer check recorded yet"}${item.recheckRequestedAt ? ` · <strong>Re-check requested ${escapeHTML(formatRelative(item.recheckRequestedAt))}</strong>` : ""}</p>
      ${item.note ? `<p class="admin-compat-note">Last note: ${escapeHTML(item.note)}</p>` : ""}
      <div class="admin-compat-fields">${selects}</div>
      <div class="admin-compat-actions">
        <label class="sr-only" for="compatNote-${escapeHTML(item.id)}">Reviewer note for ${escapeHTML(item.name)}</label>
        <input class="admin-note admin-compat-input" id="compatNote-${escapeHTML(item.id)}" type="text" maxlength="200" autocomplete="off" placeholder="Reviewer note (optional)">
        <button class="sub-btn sub-btn--approve" type="button" data-compat-save="${escapeHTML(item.id)}">${icon("check")}<span>Save check</span></button>
      </div>
      <a class="mini-link" href="#/extension/${escapeHTML(item.id)}" data-close-admin>View live listing ${icon("arrow-right")}</a>
    </article>`;
  }).join("");
  return `<details class="admin-compat-box" id="adminCompatBox"${adminCompatOpen ? " open" : ""}>
    <summary><span>Telegram compatibility watch</span><span class="count-pill">${listings.length} live</span></summary>
    <p class="admin-compat-lead">Mark how each live community listing works in Telegram clients today. A saved check counts from today. When Telegram changes, record it here: listings checked before the change then show “Needs re-check” in the store.</p>
    <div class="admin-compat-clients">${clientHTML}</div>
    <div class="admin-compat-list">${listings.length ? listingHTML : `<p class="admin-compat-empty">No live community listings yet. Approve a submission first.</p>`}</div>
  </details>`;
}

function renderAdminCompat() {
  const box = document.getElementById("adminCompat");
  if (!box) return;
  if (!adminCompatData) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  box.hidden = false;
  box.innerHTML = adminCompatHTML(adminCompatData);
  const details = box.querySelector("details");
  if (details) details.addEventListener("toggle", () => { adminCompatOpen = details.open; });
}

function adminCompatSetBusy(busy) {
  const box = document.getElementById("adminCompat");
  if (!box) return;
  box.querySelectorAll("button, input, select").forEach((el) => { el.disabled = busy; });
}

async function saveAdminCompatCheck(id, button) {
  if (!id || adminBusy) return;
  const box = document.getElementById("adminCompat");
  if (!box) return;
  const clients = {};
  box.querySelectorAll(`[data-compat-select="${id}"]`).forEach((select) => {
    if (["works", "limited", "broken"].includes(select.value)) clients[select.dataset.compatFor] = select.value;
  });
  if (!Object.keys(clients).length) {
    showToast("Choose a status for at least one Telegram client.");
    return;
  }
  const noteInput = document.getElementById(`compatNote-${id}`);
  const note = noteInput ? noteInput.value.trim() : "";
  adminBusy = true;
  adminCompatSetBusy(true);
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
    button.setAttribute("aria-busy", "true");
  }
  try {
    const data = await apiFetch("admin/compat/check", { method: "POST", body: { id, clients, note } });
    adminBusy = false;
    applyAdminView(data);
    showToast("Compatibility check saved.");
  } catch (error) {
    adminBusy = false;
    adminCompatSetBusy(false);
    if (button) {
      button.classList.remove("is-loading");
      button.removeAttribute("aria-busy");
    }
    if (error.status === 401 || error.status === 403) {
      adminDialog.close();
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not save the check. Try again.");
  }
}

async function recordTelegramChange(client, button) {
  if (!client || adminBusy) return;
  const slug = client.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const noteInput = document.getElementById(`compatChangeNote-${slug}`);
  const note = noteInput ? noteInput.value.trim() : "";
  adminBusy = true;
  adminCompatSetBusy(true);
  if (button) {
    button.disabled = true;
    button.classList.add("is-loading");
    button.setAttribute("aria-busy", "true");
  }
  try {
    const data = await apiFetch("admin/compat/clients", { method: "POST", body: { client, note } });
    adminBusy = false;
    applyAdminView(data);
    const changed = data.compatChange || {};
    const count = Number(changed.affected) || 0;
    showToast(`Recorded a ${client} change. ${count} listing${count === 1 ? "" : "s"} flagged for review.`);
  } catch (error) {
    adminBusy = false;
    adminCompatSetBusy(false);
    if (button) {
      button.classList.remove("is-loading");
      button.removeAttribute("aria-busy");
    }
    if (error.status === 401 || error.status === 403) {
      adminDialog.close();
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not record the change. Try again.");
  }
}

/* ---------- Install safety check ---------- */
const SAFETY_STORE_HOSTS = {
  /* New store links use /detail/ and the older chrome.google.com links use /webstore/detail/. */
  chrome: { hosts: ["chromewebstore.google.com", "chrome.google.com"], path: /^\/(?:webstore\/detail|detail)\/(?:[^/]+\/)?[a-p]{32}\/?$/, label: "Chrome Web Store" },
  edge: { hosts: ["microsoftedge.microsoft.com"], path: /^\/addons/, label: "Edge Add-ons" },
  firefox: { hosts: ["addons.mozilla.org"], path: /\/firefox\//, label: "Firefox Add-ons" },
  safari: { hosts: ["apps.apple.com"], path: /^\//, label: "Safari extensions" }
};
const SAFETY_TOOL_HOSTS = ["telegram.org", "play.google.com", "apps.apple.com"];
let pendingInstall = null;

function safetyDialogEl() {
  return document.getElementById("installSafetyDialog");
}

/* Every Telegram link is checked before it can open. Store bot links need an ext_ start code. */
function verifyTelegramURL(value) {
  if (typeof value !== "string" || !value.trim()) return { ok: false, reason: "This listing has no Telegram link." };
  let url;
  try {
    url = new URL(value.trim());
  } catch (error) {
    return { ok: false, reason: "Blocked: the link is not a valid web address." };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "Blocked: the link does not use HTTPS." };
  if (url.username || url.password) return { ok: false, reason: "Blocked: the link carries a user name or password." };
  const host = url.hostname.toLowerCase();
  if (!/^(t\.me|telegram\.me|telegram\.dog)$/.test(host)) return { ok: false, reason: `Blocked: the link points to ${host}, not to official Telegram.` };
  const bot = url.pathname.split("/").filter(Boolean)[0] || "";
  if (!/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(bot)) return { ok: false, reason: "Blocked: the link does not name a Telegram bot." };
  const storeBot = normalizeBotUsername(backend.bot) || "TeleForgeBot";
  const isStoreBot = bot.toLowerCase() === storeBot.toLowerCase();
  const start = url.searchParams.get("startapp") || url.searchParams.get("start") || "";
  if (isStoreBot) {
    if (!/^ext_[a-z0-9][a-z0-9-]{0,39}(?:_[A-Za-z0-9]{12})?$/.test(start)) return { ok: false, reason: "Blocked: the start code for this listing is missing or has an unexpected form." };
  } else if (start && !/^[A-Za-z0-9_-]{1,64}$/.test(start)) {
    return { ok: false, reason: "Blocked: the start code in this bot link has an unexpected form." };
  }
  return { ok: true, url: url.href, host, bot, isStoreBot, storeBot, start };
}

/* tg:// deep links are allowed only when they name the same bot and start code as the checked https link. */
function verifyTelegramDeepLink(value) {
  let url;
  try {
    url = new URL(String(value || ""));
  } catch (error) {
    return { ok: false, reason: "Blocked: the Telegram app link is not valid." };
  }
  if (url.protocol !== "tg:" || url.hostname !== "resolve") return { ok: false, reason: "Blocked: the Telegram app link has an unexpected form." };
  const bot = url.searchParams.get("domain") || "";
  const start = url.searchParams.get("startapp") || url.searchParams.get("start") || "";
  if (!/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(bot)) return { ok: false, reason: "Blocked: the Telegram app link does not name a bot." };
  return { ok: true, bot, start };
}

function verifyStoreURL(value, storeId) {
  const spec = SAFETY_STORE_HOSTS[storeId];
  if (!spec) return { ok: false, reason: "Blocked: this install option is not a known add-on store." };
  let url;
  try {
    url = new URL(String(value || ""));
  } catch (error) {
    return { ok: false, reason: "Blocked: the store link is not a valid web address." };
  }
  if (url.protocol !== "https:" || url.username || url.password) return { ok: false, reason: "Blocked: the store link is not a secure HTTPS link." };
  const host = url.hostname.toLowerCase();
  if (!spec.hosts.includes(host) || !spec.path.test(url.pathname)) return { ok: false, reason: `Blocked: the link does not point to the official ${spec.label}.` };
  return { ok: true, url: url.href, host, label: spec.label };
}

function verifyToolURL(value) {
  let url;
  try {
    url = new URL(String(value || ""));
  } catch (error) {
    return { ok: false, reason: "Blocked: the download link is not valid." };
  }
  if (url.protocol !== "https:" || url.username || url.password) return { ok: false, reason: "Blocked: the download link is not secure." };
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (!SAFETY_TOOL_HOSTS.includes(host)) return { ok: false, reason: `Blocked: the download link points to ${host}, not an official Telegram download page.` };
  return { ok: true, url: url.href, host };
}

function safetyRow(tone, label, detail) {
  const iconName = tone === "ok" ? "check" : tone === "warn" ? "bolt" : tone === "bad" ? "close" : "shield";
  return `<li class="safety-row safety-row--${tone}"><span class="safety-row-icon" aria-hidden="true">${icon(iconName)}</span><div><strong>${escapeHTML(label)}</strong><p>${detail}</p></div></li>`;
}

function installSafetyHTML(ext, kind, checkUrl) {
  const rows = [];
  let lead = "";
  let confirmLabel = "Open Telegram";
  if (kind === "store") {
    const check = verifyStoreURL(pendingInstall ? pendingInstall.url : checkUrl, pendingInstall ? pendingInstall.storeId : "");
    lead = "This opens the official add-on store in a new tab. TeleForge does not get access to your browser.";
    rows.push(safetyRow(check.ok ? "ok" : "bad", check.ok ? `Official store: ${check.label}` : "Store link blocked", check.ok ? `This link goes to <strong>${escapeHTML(check.host)}</strong>. Check the add-on name and developer on the store page before you install.` : escapeHTML(check.reason)));
    rows.push(safetyRow("info", "What TeleForge does", "The store opens in a new tab. The add-on asks for its own permissions inside the store window. Read them there before you press Add to browser."));
    confirmLabel = "Open the store";
  } else if (kind === "tool") {
    const check = verifyToolURL(checkUrl);
    lead = "This opens an official Telegram download page in a new tab.";
    rows.push(safetyRow(check.ok ? "ok" : "bad", check.ok ? "Official Telegram page" : "Download link blocked", check.ok ? `This link goes to <strong>${escapeHTML(check.host)}</strong>.` : escapeHTML(check.reason)));
    confirmLabel = "Open the download page";
  } else {
    const check = verifyTelegramURL(checkUrl);
    lead = "Add stays on TeleForge until you press the button below. Nothing opens in Telegram until you confirm.";
    if (check.ok) {
      const target = new URL(check.url);
      const shown = `https://${target.host}${target.pathname}`.replace(/\/+$/, "");
      const miniApp = check.isStoreBot && backend.mode === "miniapp";
      rows.push(safetyRow("ok", "Secure Telegram link", `This opens <strong>${escapeHTML(shown)}</strong> in Telegram. The link uses HTTPS and the official t.me domain.`));
      if (check.isStoreBot && !backend.botConfigured) {
        rows.push(safetyRow("warn", `Default bot name (@${escapeHTML(check.bot)})`, backend.available
          ? `This server has no Telegram bot token yet, so <strong>@${escapeHTML(check.bot)}</strong> cannot answer for TeleForge. The button still opens Telegram. The handoff works after the store owner sets <strong>TELEGRAM_BOT_TOKEN</strong> and <strong>TELEGRAM_BOT</strong>.`
          : `This is the static copy with no TeleForge server, so the link uses the default bot name <strong>@${escapeHTML(check.bot)}</strong>. It is a placeholder until the store owner connects a real bot.`));
      } else {
        rows.push(check.isStoreBot
          ? safetyRow("ok", miniApp ? `TeleForge Mini App (@${escapeHTML(check.bot)})` : `TeleForge store bot (@${escapeHTML(check.bot)})`, miniApp
            ? `The link opens the store's Mini App inside Telegram. The start code <strong>${escapeHTML(check.start)}</strong> tells it which listing to connect.`
            : `The link opens the store's own bot. The start code <strong>${escapeHTML(check.start)}</strong> tells it which listing to connect.`)
          : safetyRow("warn", `Builder's bot (@${escapeHTML(check.bot)})`, `This is <strong>not</strong> the TeleForge bot (@${escapeHTML(check.storeBot)}). A TeleForge reviewer checked this listing, but the builder runs this bot. Check the bot name in Telegram before you press Start.`));
      }
      rows.push(check.start
        ? safetyRow("ok", "Start code checked", `Start code <strong>${escapeHTML(check.start)}</strong> has the expected form.`)
        : safetyRow("info", "No start code", "Telegram opens the bot chat directly and the bot asks you to press Start. Check the bot name before you press Start."));
    } else {
      rows.push(safetyRow("bad", "Telegram link blocked", escapeHTML(check.reason)));
    }
    if (ext.community) {
      const scan = ext.scan;
      if (!scan) {
        rows.push(safetyRow("warn", "Security scan", "No scan result is stored for this listing. A reviewer checked it by hand before publishing."));
      } else if (scan.status === "passed") {
        rows.push(safetyRow("ok", "Security scan passed", `No malware signals were found when the listing was scanned. Risk score ${Number(scan.riskScore) || 0} of 100. Reviewer checks stay manual; they do not prove an extension is safe.`));
      } else if (scan.status === "warning") {
        rows.push(safetyRow("warn", "Security scan found warnings", `The scan found ${Number(scan.findings) || 0} item${Number(scan.findings) === 1 ? "" : "s"} for a reviewer to check (risk score ${Number(scan.riskScore) || 0} of 100). A reviewer still approved the listing.`));
      } else {
        rows.push(safetyRow("bad", "Security scan problem", "The scan flagged this listing. Do not continue unless a reviewer told you it is safe."));
      }
      let builderHost = "";
      try {
        builderHost = new URL(ext.link).hostname.replace(/^www\./, "");
      } catch (error) {
        builderHost = "";
      }
      rows.push(safetyRow("info", "Builder's own link is not opened by Add", builderHost ? `The builder listed <strong>${escapeHTML(builderHost)}</strong>. Add opens only the Telegram link above. Open the builder's link by hand only if you trust it.` : "The builder did not list a working link. Add opens only the Telegram link above."));
      rows.push(safetyRow("info", "Permissions", "The builder did not declare permissions. The bot can ask for what it needs inside the chat. Read what it asks for before you share anything."));
    } else {
      const detail = typeof DETAILS !== "undefined" ? DETAILS[ext.id] : null;
      const perms = detail && Array.isArray(detail.permissions) ? detail.permissions : [];
      rows.push(safetyRow("info", "Declared permissions", perms.length ? `This listing declares: ${perms.map((perm) => `<strong>${escapeHTML(perm.label)}</strong> (${escapeHTML(String(perm.risk || "low"))})`).join(", ")}. The Telegram bot still asks for what it needs in the chat.` : "No permission list is declared for this sample listing."));
      rows.push(safetyRow("info", "Built-in sample listing", "This is sample content in the TeleForge demo. Its demo runs on this page; the link opens the store bot."));
    }
  }
  rows.push(safetyRow("info", "Never share your Telegram login code", "Telegram never asks for your login code or two-step password in a bot chat. TeleForge never asks for them either. If a bot asks, stop and close it."));
  return { lead, rows: rows.join(""), confirmLabel };
}

function openInstallSafety(ext, kind, url) {
  const dialog = safetyDialogEl();
  if (!ext || !dialog) return;
  const safeKind = kind === "store" || kind === "tool" || kind === "app" ? kind : "web";
  const checkUrl = safeKind === "app" ? telegramHandoffURL(ext) : String(url || "");
  pendingInstall = { extId: ext.id, kind: safeKind, url: String(url || ""), checkUrl, storeId: "" };
  const paint = () => {
    const view = installSafetyHTML(ext, safeKind, checkUrl);
    const leadEl = document.getElementById("safetyLead");
    const bodyEl = document.getElementById("safetyBody");
    const confirmBtn = document.getElementById("safetyConfirm");
    if (leadEl) leadEl.textContent = view.lead;
    if (bodyEl) bodyEl.innerHTML = `<ul class="safety-rows">${view.rows}</ul>`;
    if (confirmBtn) confirmBtn.innerHTML = `${icon("shield")}<span>${escapeHTML(view.confirmLabel)}</span>`;
  };
  const view = installSafetyHTML(ext, safeKind, checkUrl);
  const titleEl = document.getElementById("safetyTitle");
  const leadEl = document.getElementById("safetyLead");
  const bodyEl = document.getElementById("safetyBody");
  const errorEl = document.getElementById("safetyError");
  const confirmBtn = document.getElementById("safetyConfirm");
  if (titleEl) {
    const action = safeKind === "store" ? "the store" : safeKind === "tool" ? "the download page" : "Telegram";
    titleEl.innerHTML = `Before you open <em>${action}</em> for ${escapeHTML(ext.name)}.`;
  }
  if (leadEl) leadEl.textContent = view.lead;
  if (bodyEl) bodyEl.innerHTML = `<ul class="safety-rows">${view.rows}</ul>`;
  if (errorEl) {
    errorEl.hidden = true;
    errorEl.textContent = "";
  }
  if (confirmBtn) confirmBtn.innerHTML = `${icon("shield")}<span>${escapeHTML(view.confirmLabel)}</span>`;
  closeMobileNav();
  [libraryDialog, accountDialog, formDialog, adminDialog, aiReviewsDialog, setupDialog, notificationsDialog, $("#backupDialog"), $("#troubleshootDialog"), $("#footprintDialog"), $("#statusDialog"), adminPanelDialog].forEach((item) => {
    if (item && item.open) item.close();
  });
  openDialog(dialog);
  dialog.scrollTop = 0;
  if (confirmBtn) confirmBtn.focus({ preventScroll: true });
  if (!ext.community && typeof DETAILS === "undefined") {
    loadDataScript("detail").then(() => {
      if (dialog.open && pendingInstall && pendingInstall.extId === ext.id) paint();
    }).catch(() => {});
  }
}

function closeInstallSafety() {
  pendingInstall = null;
  const dialog = safetyDialogEl();
  if (dialog && dialog.open) dialog.close();
}

/* Check the target again at the moment of the click. A changed or bad link never opens. */
function confirmPendingInstall() {
  if (!pendingInstall) return;
  const errorEl = document.getElementById("safetyError");
  const dialog = safetyDialogEl();
  const fail = (reason) => {
    if (errorEl) {
      errorEl.textContent = reason || "Blocked: the link did not pass the safety check.";
      errorEl.hidden = false;
    }
  };
  const ext = EXTENSIONS.find((item) => item.id === pendingInstall.extId);
  if (!ext) {
    fail("Blocked: this listing is no longer in the store.");
    return;
  }
  const { kind, url, checkUrl } = pendingInstall;
  if (kind === "store") {
    const check = verifyStoreURL(url, pendingInstall.storeId);
    if (!check.ok) {
      fail(check.reason);
      return;
    }
    window.open(check.url, "_blank", "noopener");
    setAdded(ext.id, true, { silent: true });
    showToast(`Opening ${check.label} to install ${ext.name}…`);
  } else if (kind === "tool") {
    const check = verifyToolURL(checkUrl);
    if (!check.ok) {
      fail(check.reason);
      return;
    }
    window.open(check.url, "_blank", "noopener");
  } else {
    const check = verifyTelegramURL(checkUrl);
    if (!check.ok) {
      fail(check.reason);
      return;
    }
    let openUrl = check.url;
    if (kind === "app") {
      const deep = verifyTelegramDeepLink(url);
      if (!deep.ok || deep.bot.toLowerCase() !== check.bot.toLowerCase() || deep.start !== check.start) {
        fail("Blocked: the Telegram app link does not match this listing. Use Open Telegram Web instead.");
        return;
      }
      openUrl = url;
    }
    /* Save first with keepalive, so the save finishes even when this tab goes to Telegram. */
    setAdded(ext.id, true, { silent: true });
    showToast(`${ext.name} saved. Opening Telegram…`);
    if (kind === "app") openTelegramHandoffURL(openUrl, check.url);
    else openTelegramHandoffURL(openUrl);
  }
  pendingInstall = null;
  if (dialog && dialog.open) dialog.close();
}

/* ---------- Resource and memory footprint monitor ---------- */
const FOOTPRINT_BENCH_KEY = "telestore:bench:v1";
let footprintSampleRunning = false;
let footprintBenchRunning = false;

function footprintEl() {
  return document.getElementById("footprintDialog");
}

function formatFootprintBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

function footprintLiveHTML(metrics) {
  const card = (key, label, value, hint) => `<div class="fp-card" data-fp="${key}"><span class="fp-card-label">${escapeHTML(label)}</span><strong class="fp-card-value">${escapeHTML(value)}</strong><span class="fp-card-hint">${escapeHTML(hint)}</span></div>`;
  return [
    card("load", "Page load", metrics.loadMs == null ? "Not shared" : `${Math.round(metrics.loadMs)} ms`, metrics.loadMs == null ? "This browser does not share load timing." : "From starting to load this page to ready."),
    card("transfer", "Data loaded", metrics.transferBytes ? formatFootprintBytes(metrics.transferBytes) : "Cached", metrics.transferBytes ? "Scripts, styles, fonts, and images for this page." : "The browser did not share transfer sizes, or the files came from cache."),
    card("heap", "JS memory in use", metrics.heapMB == null ? "Not shared" : `${metrics.heapMB.toFixed(1)} MB`, metrics.heapMB == null ? "Only Chrome and Edge share this number." : "JavaScript memory for this tab right now."),
    card("nodes", "Page elements", String(metrics.nodes), "Every element on this page counts."),
    card("fps", "Frame rate (2 s)", `${Math.round(metrics.fps)} fps`, `${metrics.slowFrames} slow frame${metrics.slowFrames === 1 ? "" : "s"} over 50 ms. 60 fps feels smooth.`),
    card("longtasks", "Main-thread stalls (2 s)", String(metrics.longTasks), metrics.longTasks ? `The page blocked input for ${Math.round(metrics.longMs)} ms in total.` : "No task over 50 ms while sampling."),
    card("battery", "Battery (this device)", metrics.battery ? `${metrics.battery.level}%` : "Not shared", metrics.battery ? (metrics.battery.charging ? "Plugged in and charging." : "Running on battery.") : "This browser does not share battery state.")
  ].join("");
}

/* Measure this page in the visitor's browser: load, data, heap, elements, frame rate, long tasks, battery state. */
async function measureFootprint() {
  if (footprintSampleRunning) return;
  const box = document.getElementById("footprintLive");
  if (!box) return;
  footprintSampleRunning = true;
  const dialog = footprintEl();
  const measureBtn = dialog ? dialog.querySelector("[data-footprint-measure]") : null;
  if (measureBtn) measureBtn.disabled = true;
  box.removeAttribute("data-fp-ready");
  box.innerHTML = `<p class="fp-loading"><span class="flight-line" aria-hidden="true"></span><span>Sampling 2 seconds of this page…</span></p>`;
  const metrics = { loadMs: null, transferBytes: 0, heapMB: null, nodes: 0, fps: 0, slowFrames: 0, longTasks: 0, longMs: 0, battery: null };
  try {
    const nav = performance.getEntriesByType ? performance.getEntriesByType("navigation")[0] : null;
    if (nav) {
      const ms = Number(nav.domContentLoadedEventEnd) || Number(nav.loadEventEnd) || Number(nav.responseEnd) || 0;
      if (ms > 0) metrics.loadMs = ms;
    }
    let transfer = Number(nav && nav.transferSize) || 0;
    (performance.getEntriesByType ? performance.getEntriesByType("resource") : []).forEach((entry) => { transfer += Number(entry.transferSize) || 0; });
    metrics.transferBytes = transfer;
    if (performance.memory && Number.isFinite(performance.memory.usedJSHeapSize)) metrics.heapMB = performance.memory.usedJSHeapSize / (1024 * 1024);
    if (navigator.getBattery) {
      try {
        const battery = await navigator.getBattery();
        metrics.battery = { level: Math.round(battery.level * 100), charging: Boolean(battery.charging) };
      } catch (error) {
        metrics.battery = null;
      }
    }
    let observer = null;
    try {
      if (window.PerformanceObserver && PerformanceObserver.supportedEntryTypes && PerformanceObserver.supportedEntryTypes.includes("longtask")) {
        observer = new PerformanceObserver((list) => {
          list.getEntries().forEach((entry) => {
            metrics.longTasks += 1;
            metrics.longMs += entry.duration;
          });
        });
        observer.observe({ entryTypes: ["longtask"] });
      }
    } catch (error) {
      observer = null;
    }
    const frames = [];
    let last = performance.now();
    await new Promise((resolve) => {
      const start = last;
      const tick = (now) => {
        const delta = now - last;
        last = now;
        if (delta > 0) frames.push(delta);
        if (now - start < 2000) window.requestAnimationFrame(tick);
        else resolve();
      };
      window.requestAnimationFrame(tick);
    });
    if (observer) observer.disconnect();
    metrics.slowFrames = frames.filter((delta) => delta > 50).length;
    const total = frames.reduce((sum, delta) => sum + delta, 0);
    metrics.fps = total > 0 ? (frames.length / total) * 1000 : 0;
    metrics.nodes = document.getElementsByTagName("*").length;
  } catch (error) {
    /* Keep the numbers we already have. */
  }
  box.innerHTML = footprintLiveHTML(metrics);
  box.setAttribute("data-fp-ready", "true");
  footprintSampleRunning = false;
  if (measureBtn) measureBtn.disabled = false;
}

function builtInDemoListings() {
  return EXTENSIONS.filter((ext) => !ext.community && typeof DETAILS !== "undefined" && DETAILS[ext.id]);
}

function loadBenchCache() {
  try {
    const raw = JSON.parse(window.localStorage.getItem(FOOTPRINT_BENCH_KEY) || "null");
    return raw && typeof raw === "object" && Array.isArray(raw.rows) ? raw : null;
  } catch (error) {
    return null;
  }
}

function saveBenchCache(data) {
  try {
    window.localStorage.setItem(FOOTPRINT_BENCH_KEY, JSON.stringify(data));
  } catch (error) {
    /* The result still shows for this visit. */
  }
}

function footprintBenchHTML(data) {
  const box = document.getElementById("footprintBench");
  if (!box) return;
  const rows = data && Array.isArray(data.rows) ? data.rows : [];
  if (!rows.length) {
    box.innerHTML = `<p class="fp-note">No benchmark has run on this device yet. Press the button to measure.</p>`;
    return;
  }
  const when = data.measuredAt ? formatStatusDateTime(data.measuredAt) : "";
  box.innerHTML = `
    <div class="fp-bench-table" role="table" aria-label="Demo benchmark results">
      <div class="fp-bench-row fp-bench-row--head" role="row"><span role="columnheader">Listing</span><span role="columnheader">Build time</span><span role="columnheader">Elements added</span><span role="columnheader">Demo markup</span></div>
      ${rows.map((row) => `<div class="fp-bench-row" role="row" data-bench-id="${escapeHTML(row.id)}"><span role="cell"><strong>${escapeHTML(row.name)}</strong></span><span role="cell"><strong data-bench="avg">${Number(row.avgMs).toFixed(1)} ms</strong></span><span role="cell">${escapeHTML(String(row.nodes))}</span><span role="cell">${formatFootprintBytes(row.bytes)}</span></div>`).join("")}
    </div>
    <p class="fp-note">Measured on this device${when ? ` on ${escapeHTML(when)}` : ""}. Kept in this browser only.</p>`;
}

/* Real work on this page: build each built-in listing's demo panel five times in an off-screen box and time it. */
async function runDemoBenchmarks() {
  if (footprintBenchRunning) return;
  footprintBenchRunning = true;
  const dialog = footprintEl();
  const runBtn = dialog ? dialog.querySelector("[data-footprint-run]") : null;
  const box = document.getElementById("footprintBench");
  if (runBtn) runBtn.disabled = true;
  if (box) box.innerHTML = `<p class="fp-loading"><span class="flight-line" aria-hidden="true"></span><span>Measuring all 12 listings on this device…</span></p>`;
  const host = document.createElement("div");
  host.className = "fp-sandbox";
  host.setAttribute("aria-hidden", "true");
  document.body.appendChild(host);
  const rows = [];
  try {
    await Promise.all([
      loadDataScript("detail").catch(() => {}),
      loadDataScript("demo").catch(() => {})
    ]);
    for (const ext of builtInDemoListings()) {
      const html = liveDemoHTML(ext, DETAILS[ext.id]);
      const times = [];
      let nodes = 0;
      let bytes = 0;
      for (let run = 0; run < 5; run += 1) {
        host.innerHTML = "";
        const t0 = performance.now();
        host.innerHTML = html;
        void host.offsetHeight;
        times.push(performance.now() - t0);
        if (run === 0) {
          nodes = host.getElementsByTagName("*").length;
          bytes = new Blob([html]).size;
        }
      }
      host.innerHTML = "";
      const avg = times.reduce((sum, value) => sum + value, 0) / times.length;
      rows.push({ id: ext.id, name: ext.name, avgMs: Math.round(avg * 10) / 10, nodes, bytes });
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    }
  } finally {
    host.remove();
  }
  const data = { measuredAt: new Date().toISOString(), rows };
  saveBenchCache(data);
  footprintBenchRunning = false;
  if (runBtn) runBtn.disabled = false;
  footprintBenchHTML(data);
}

function openFootprintDialog() {
  const dialog = footprintEl();
  if (!dialog) return;
  closeMobileNav();
  [libraryDialog, accountDialog, formDialog, adminDialog, aiReviewsDialog, setupDialog, notificationsDialog, $("#backupDialog"), $("#troubleshootDialog"), $("#statusDialog"), safetyDialogEl(), adminPanelDialog].forEach((item) => {
    if (item && item.open) item.close();
  });
  openDialog(dialog);
  dialog.scrollTop = 0;
  footprintBenchHTML(loadBenchCache());
  measureFootprint();
}

function onDocumentClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  if (target.closest("[data-open-notifications]")) {
    openNotificationsDialog();
    return;
  }

  if (target.closest("[data-close-notifications]")) {
    if (notificationsDialog && notificationsDialog.open) notificationsDialog.close();
    return;
  }

  const notificationOpenBtn = target.closest("[data-notification-open]");
  if (notificationOpenBtn) {
    openNotification(notificationOpenBtn.dataset.notificationOpen || "");
    return;
  }

  if (target.closest("[data-notify-readall]")) {
    markAllNotificationsRead();
    return;
  }

  if (target.closest("[data-notify-retry]")) {
    loadNotifications();
    return;
  }

  const libraryTabBtn = target.closest("[data-library-tab]");
  if (libraryTabBtn) {
    setLibraryTab(libraryTabBtn.dataset.libraryTab || "saved", { focus: true });
    return;
  }

  const statsRangeBtn = target.closest("[data-stats-range]");
  if (statsRangeBtn) {
    const value = Number(statsRangeBtn.dataset.statsRange);
    if (value === 7 || value === 30) {
      statsRange = value;
      renderStats();
    }
    return;
  }

  if (target.closest("[data-stats-retry]")) {
    loadStats(true);
    return;
  }

  if (target.closest("[data-show-submissions]")) {
    setLibraryTab("saved", { focus: true });
    if (librarySubmissions) window.requestAnimationFrame(() => librarySubmissions.scrollIntoView({ behavior: "smooth", block: "start" }));
    return;
  }

  if (target.closest("[data-open-stats-signin]")) {
    openAccountDialog({ mode: "signin", lead: "Sign in to see statistics for your live listings.", after: () => openLibraryDialog() });
    return;
  }

  if (target.closest("[data-open-troubleshoot]")) {
    openTroubleshootDialog();
    return;
  }

  if (target.closest("[data-close-troubleshoot]")) {
    const troubleshootDialog = $("#troubleshootDialog");
    if (troubleshootDialog && troubleshootDialog.open) troubleshootDialog.close();
    return;
  }

  const troubleshootTabBtn = target.closest("[data-troubleshoot-tab]");
  if (troubleshootTabBtn) {
    showTroubleshootTab(troubleshootTabBtn.dataset.troubleshootTab || "fixes");
    return;
  }

  const fixReport = target.closest("[data-fix-report]");
  if (fixReport) {
    startReportFromFix(fixReport.dataset.fixReport || "");
    return;
  }

  if (target.closest("[data-fix-notify]")) {
    runNotificationCheck();
    return;
  }

  if (target.closest("[data-fix-popup]")) {
    runPopupCheck();
    return;
  }

  if (target.closest("[data-fix-status]")) {
    const troubleshootDialog = $("#troubleshootDialog");
    if (troubleshootDialog && troubleshootDialog.open) troubleshootDialog.close();
    openStatusDialog();
    return;
  }

  if (target.closest("[data-fix-clear-open]")) {
    const box = $("[data-fix-clear-box]");
    if (box) {
      box.hidden = false;
      const confirmBtn = box.querySelector("[data-fix-clear-confirm]");
      if (confirmBtn) confirmBtn.focus({ preventScroll: true });
    }
    return;
  }

  if (target.closest("[data-fix-clear-cancel]")) {
    const box = $("[data-fix-clear-box]");
    if (box) box.hidden = true;
    return;
  }

  if (target.closest("[data-fix-clear-confirm]")) {
    clearTeleForgeBrowserData();
    return;
  }

  if (target.closest("[data-fix-reload]")) {
    window.location.reload();
    return;
  }

  if (target.closest("[data-faq-reset]")) {
    faqQuery = "";
    const input = $("[data-faq-search]");
    if (input) {
      input.value = "";
      input.focus({ preventScroll: true });
    }
    renderFaq();
    return;
  }

  if (target.closest("[data-report-reset]") || target.closest("[data-report-new]")) {
    resetTroubleshootReport();
    return;
  }

  if (target.closest("[data-report-copy]")) {
    const text = reportFallbackText || reportTextFromPayload(currentReportPayload());
    copyText(text).then((copied) => showToast(copied ? "Report text copied." : "Could not copy. Select the text and copy it."));
    return;
  }

  if (target.closest("[data-report-copy-ref]")) {
    const refText = troubleshootSent ? troubleshootSent.ref : "";
    if (refText) copyText(refText).then((copied) => showToast(copied ? `Reference ${refText} copied.` : "Could not copy the reference."));
    return;
  }

  if (target.closest("[data-open-status]")) {
    openStatusDialog();
    return;
  }

  if (target.closest("[data-close-status]")) {
    const statusDialog = $("#statusDialog");
    if (statusDialog && statusDialog.open) statusDialog.close();
    return;
  }

  if (target.closest("[data-status-refresh]")) {
    loadStatus({ force: true });
    return;
  }

  if (target.closest("[data-open-backup]")) {
    openBackupDialog();
    return;
  }

  if (target.closest("[data-close-backup]")) {
    const backupDialog = $("#backupDialog");
    if (backupDialog && backupDialog.open) backupDialog.close();
    return;
  }

  if (target.closest("[data-backup-signin]")) {
    const backupDialog = $("#backupDialog");
    if (backupDialog && backupDialog.open) backupDialog.close();
    openAccountDialog({
      mode: "signin",
      lead: "Sign in to save and restore your settings across machines.",
      after: () => openBackupDialog()
    });
    return;
  }

  const shortcutClear = target.closest("[data-shortcut-clear]");
  if (shortcutClear) {
    commitShortcut(shortcutClear.dataset.shortcutClear || "", "");
    return;
  }
  if (target.closest("[data-shortcut-reset]")) {
    resetShortcuts();
    return;
  }
  const backupDownload = target.closest("[data-backup-download]");
  if (backupDownload) {
    downloadBackupFile(backupDownload);
    return;
  }
  const backupCopy = target.closest("[data-backup-copy]");
  if (backupCopy) {
    copyBackupJSON(backupCopy);
    return;
  }
  if (target.closest("[data-backup-check]")) {
    const area = $("[data-backup-text]");
    checkBackupText(area ? area.value : "");
    return;
  }
  if (target.closest("[data-backup-import]")) {
    importBackupFromPreview();
    return;
  }
  const cloudSave = target.closest("[data-backup-cloud-save]");
  if (cloudSave) {
    saveBackupToCloud(cloudSave);
    return;
  }
  const cloudRestore = target.closest("[data-backup-cloud-restore]");
  if (cloudRestore) {
    restoreBackupFromCloud(cloudRestore);
    return;
  }
  if (target.closest("[data-backup-cloud-retry]")) {
    loadBackupCloudInfo();
    return;
  }

  if (target.closest("[data-open-setup]")) {
    const statusDialog = $("#statusDialog");
    if (statusDialog && statusDialog.open) statusDialog.close();
    openSetupDialog();
    return;
  }

  if (target.closest("[data-close-setup]") && setupDialog && setupDialog.open) {
    setupDialog.close();
    return;
  }

  if (target.closest("[data-open-account-from-setup]")) {
    if (setupDialog && setupDialog.open) setupDialog.close();
    openAccountDialog({
      mode: "signin",
      lead: "Sign in to pair your Telegram account with TeleForge.",
      after: () => openSetupDialog("web")
    });
    return;
  }

  const setupTrackButton = target.closest("[data-setup-track]");
  if (setupTrackButton) {
    setupShowTrack(setupTrackButton.dataset.setupTrack || "web");
    return;
  }

  if (target.closest("[data-setup-get-link]")) {
    setupGetPairLink();
    return;
  }

  if (target.closest("[data-setup-check-pair]")) {
    setupCheckPair();
    return;
  }

  if (target.closest("[data-setup-check-server-token]")) {
    setupCheckToken({ fromServer: true });
    return;
  }

  if (target.closest("[data-setup-check-webhook]")) {
    setupCheckWebhook();
    return;
  }

  const setupCopyBtn = target.closest("[data-copy-setup]");
  if (setupCopyBtn) {
    setupCopy(setupCopyBtn);
    return;
  }

  const presetFilterButton = target.closest("[data-preset-filter]");
  if (presetFilterButton) {
    presetFilter = presetFilterButton.dataset.presetFilter || "all";
    renderPresetFilters();
    applyPresetFilter();
    return;
  }

  if (target.closest("[data-preset-reset]")) {
    resetPresetFilters();
    return;
  }

  const presetApplyButton = target.closest("[data-preset-apply]");
  if (presetApplyButton) {
    const preset = presetById(presetApplyButton.dataset.presetApply);
    if (preset) applyPreset(preset);
    return;
  }

  const presetCopyButton = target.closest("[data-preset-copy]");
  if (presetCopyButton) {
    const preset = presetById(presetCopyButton.dataset.presetCopy);
    if (preset) copyPreset(preset, presetCopyButton);
    return;
  }

  const presetDownloadButton = target.closest("[data-preset-download]");
  if (presetDownloadButton) {
    const preset = presetById(presetDownloadButton.dataset.presetDownload);
    if (preset) downloadPreset(preset, presetDownloadButton);
    return;
  }

  const presetRemoveButton = target.closest("[data-preset-remove]");
  if (presetRemoveButton) {
    const preset = presetById(presetRemoveButton.dataset.presetRemove);
    if (preset) removePreset(preset.id);
    return;
  }

  const changelogFilter = target.closest("[data-changelog-filter]");
  if (changelogFilter) {
    const section = changelogFilter.closest("#changelog");
    if (section) {
      section.querySelectorAll("[data-changelog-filter]").forEach((button) => {
        const active = button === changelogFilter;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", String(active));
      });
      applyChangelogControls();
    }
    return;
  }

  if (target.closest("[data-changelog-reset]")) {
    resetChangelogControls();
    return;
  }

  const changelogJump = target.closest("[data-changelog-jump]");
  if (changelogJump) {
    const section = document.getElementById("changelog");
    if (section) {
      section.scrollIntoView({ behavior: prefersReducedMotion.matches ? "auto" : "smooth", block: "start" });
      section.focus({ preventScroll: true });
    }
    return;
  }

  const securityJump = target.closest("[data-security-jump]");
  if (securityJump) {
    const section = document.getElementById("permissions");
    if (section) {
      section.scrollIntoView({ behavior: prefersReducedMotion.matches ? "auto" : "smooth", block: "start" });
      section.focus({ preventScroll: true });
    }
    return;
  }

  const demoControl = target.closest("[data-demo-scene], [data-demo-replay], [data-demo-autoplay], [data-demo-quick-toggle], [data-demo-quick], [data-demo-quick-close], [data-demo-panel-toggle], [data-demo-panel-close], [data-demo-filter], [data-demo-option], [data-demo-check]");
  if (demoControl) {
    handleDemoClick(demoControl);
    return;
  }

  if (target.closest("[data-retry-home]")) {
    retryHomeLoad();
    return;
  }

  if (target.closest("[data-retry-detail]")) {
    retryDetailLoad();
    return;
  }

  if (target.closest("[data-retry-library]")) {
    retryLibraryLoad();
    return;
  }

  const installLink = target.closest("[data-install-link]");
  if (installLink) {
    const ext = EXTENSIONS.find((item) => item.id === installLink.dataset.installExt);
    if (!ext) return;
    const kind = installLink.dataset.installKind || "web";
    const storeId = installLink.dataset.installId || "";
    const url = installLink.getAttribute("href") || "";
    if (kind === "store") {
      const check = verifyStoreURL(url, storeId);
      if (!check.ok) {
        event.preventDefault();
        showToast(check.reason || "This store link was blocked.");
        return;
      }
      /* One click installs: save the listing, then let the store open. */
      setAdded(ext.id, true, { silent: true });
      showToast(`Opening the store to install ${ext.name}…`);
      return;
    }
    event.preventDefault();
    openInstallSafety(ext, kind === "telegram" ? "app" : "web", url);
    return;
  }

  const installTool = target.closest("[data-install-tool]");
  if (installTool) {
    const check = verifyToolURL(installTool.getAttribute("href") || "");
    if (!check.ok) {
      event.preventDefault();
      showToast(check.reason || "This download link was blocked.");
    }
    return;
  }

  const safeTelegram = target.closest("[data-safe-telegram]");
  if (safeTelegram) {
    const ext = EXTENSIONS.find((item) => item.id === safeTelegram.dataset.safeTelegram);
    if (ext) openInstallSafety(ext, "web", telegramHandoffURL(ext));
    return;
  }

  if (target.closest("#safetyConfirm")) {
    confirmPendingInstall();
    return;
  }

  if (target.closest("[data-close-safety]")) {
    closeInstallSafety();
    return;
  }

  const compatRequestBtn = target.closest("[data-compat-request]");
  if (compatRequestBtn) {
    requestCompatRecheck(compatRequestBtn);
    return;
  }

  const compatSaveBtn = target.closest("[data-compat-save]");
  if (compatSaveBtn) {
    saveAdminCompatCheck(compatSaveBtn.dataset.compatSave || "", compatSaveBtn);
    return;
  }

  const compatChangeBtn = target.closest("[data-compat-client-change]");
  if (compatChangeBtn) {
    recordTelegramChange(compatChangeBtn.dataset.compatClientChange || "", compatChangeBtn);
    return;
  }

  if (target.closest("[data-open-footprint]")) {
    openFootprintDialog();
    return;
  }

  if (target.closest("[data-footprint-measure]")) {
    measureFootprint();
    return;
  }

  if (target.closest("[data-footprint-run]")) {
    runDemoBenchmarks();
    return;
  }

  const addButton = target.closest("[data-add]");
  if (addButton && !addButton.closest("#extGrid")) {
    const id = addButton.dataset.add;
    if (EXTENSIONS.some((ext) => ext.id === id)) {
      toggleAdd(id);
    }
    return;
  }

  const modeButton = target.closest("[data-account-mode]");
  if (modeButton) {
    setAccountMode(modeButton.dataset.accountMode);
    accountLead.textContent = accountLeadFor(modeButton.dataset.accountMode);
    return;
  }

  if (target.closest("[data-admin-refresh]")) {
    loadAdmin();
    return;
  }

  const engineToggle = target.closest("[data-engine-toggle]");
  if (engineToggle) {
    setEngineEnabled(engineToggle.dataset.engineToggle === "on", engineToggle);
    return;
  }

  if (target.closest("[data-engine-run-all]")) {
    runAllAutoReview();
    return;
  }

  const rulesSummary = target.closest("[data-engine-rules] > summary");
  if (rulesSummary) {
    // The details element opens or closes itself after this handler runs.
    adminEngineRulesOpen = !rulesSummary.parentElement.open;
    return;
  }

  if (target.closest("[data-engine-rules-cancel]")) {
    adminEngineRulesDraft = null;
    adminEngineRulesOpen = false;
    renderAdminEngine();
    return;
  }

  const aiToggle = target.closest("[data-ai-toggle]");
  if (aiToggle) {
    setAiEnabled(aiToggle.dataset.aiToggle === "on", aiToggle);
    return;
  }

  const adminTab = target.closest("[data-admin-tab]");
  if (adminTab) {
    adminFilter = adminTab.dataset.adminTab || "pending";
    renderAdmin();
    return;
  }

  const dismissNoticeBtn = target.closest("[data-admin-dismiss-notice]");
  if (dismissNoticeBtn) {
    dismissAdminNotice(dismissNoticeBtn.dataset.adminDismissNotice, dismissNoticeBtn);
    return;
  }

  const adminAction = target.closest("[data-admin-action]");
  if (adminAction) {
    if (adminAction.dataset.adminAction === "auto") runAutoReviewAction(adminAction.dataset.ref);
    else reviewSubmission(adminAction.dataset.ref, adminAction.dataset.adminAction);
    return;
  }

  if (target.closest("[data-open-account-from-library]")) {
    openAccountDialog({
      mode: "signin",
      lead: "Sign in to sync your saved list and send submissions.",
      after: () => openLibraryDialog()
    });
    return;
  }

  if (target.closest("[data-open-library-from-account]")) {
    if (accountDialog.open) accountDialog.close();
    openLibraryDialog();
    return;
  }

  if (target.closest("[data-close-account]") && accountDialog.open) {
    accountDialog.close();
    return;
  }

  if (target.closest("[data-open-admin-panel]")) {
    openAdminPanelDialog();
    return;
  }

  if (target.closest("[data-close-admin-panel]") && adminPanelDialog.open) {
    adminPanelDialog.close();
  }

  const panelTabBtn = target.closest("[data-panel-tab]");
  if (panelTabBtn && adminPanelDialog.open && panelTabBtn.closest("#adminPanelDialog")) {
    adminPanelTab = panelTabBtn.dataset.panelTab || "overview";
    adminPanelPending = null;
    renderAdminPanel();
    const tab = adminPanelDialog.querySelector(`#adminPanelTabs [data-panel-tab="${adminPanelTab}"]`);
    if (tab) tab.focus({ preventScroll: true });
    adminPanelDialog.scrollTop = 0;
    /* Show the cached view at once, then fetch the latest panel data for this tab. */
    loadAdminPanel();
    return;
  }

  if (target.closest("[data-panel-refresh]")) {
    loadAdminPanel();
    return;
  }

  const healthCheckBtn = target.closest("[data-health-check]");
  if (healthCheckBtn && adminPanelDialog.open) {
    runAdminPanelHealthCheck(healthCheckBtn);
    return;
  }

  const maintenanceBtn = target.closest("[data-health-maintenance]");
  if (maintenanceBtn && adminPanelDialog.open) {
    setAdminPanelMaintenance(maintenanceBtn, maintenanceBtn.dataset.healthMaintenance || "start");
    return;
  }

  if (target.closest("[data-panel-download-backup]")) {
    openBackupDownloadDialog(target.closest("[data-panel-download-backup]"));
    return;
  }

  if (target.closest("[data-panel-backup-confirm]")) {
    confirmBackupDownload();
    return;
  }

  if (target.closest("[data-panel-backup-cancel]")) {
    closeBackupDownloadDialog();
    return;
  }

  const approvalBtn = target.closest("[data-panel-approval-id]");
  if (approvalBtn) {
    handleAdminApproval(approvalBtn.dataset.panelApprovalId, approvalBtn.dataset.panelApprovalAction, approvalBtn);
    return;
  }

  const passkeyLoginBtn = target.closest("[data-account-passkey-login]");
  if (passkeyLoginBtn) {
    signInWithPasskey(passkeyLoginBtn);
    return;
  }

  const passkeyEmailBtn = target.closest("[data-account-passkey-email]");
  if (passkeyEmailBtn) {
    switchPasskeyToEmail(passkeyEmailBtn);
    return;
  }

  const passkeyAddBtn = target.closest("[data-account-passkey-add]");
  if (passkeyAddBtn) {
    addAccountPasskey(passkeyAddBtn);
    return;
  }

  const passkeyRemoveBtn = target.closest("[data-account-passkey-remove]");
  if (passkeyRemoveBtn) {
    removeAccountPasskey(passkeyRemoveBtn.dataset.accountPasskeyRemove || "", passkeyRemoveBtn);
    return;
  }

  if (target.closest("[data-panel-restore-backup]")) {
    if (panelRestoreFile) {
      panelRestoreFile.value = "";
      panelRestoreFile.click();
    }
    return;
  }

  if (target.closest("[data-panel-restore-cancel]")) {
    if (panelRestoreDialog && panelRestoreDialog.open) panelRestoreDialog.close();
    return;
  }

  const panelRoleBtn = target.closest("[data-panel-role]");
  if (panelRoleBtn) {
    openPanelRoleDialog(panelRoleBtn);
    return;
  }

  const panelSuspendBtn = target.closest("[data-panel-suspend]");
  if (panelSuspendBtn) {
    handleAdminUserSuspend(panelSuspendBtn);
    return;
  }

  const panelResetBtn = target.closest("[data-panel-reset-password]");
  if (panelResetBtn) {
    resetAdminUserPassword(panelResetBtn);
    return;
  }

  const panelSignOutBtn = target.closest("[data-panel-sign-out]");
  if (panelSignOutBtn) {
    if (panelSignOutBtn.disabled) return;
    handleAdminUserSignOut(panelSignOutBtn);
    return;
  }

  const panelReportFilterBtn = target.closest("[data-panel-report-filter]");
  if (panelReportFilterBtn && adminPanelDialog.open) {
    const value = panelReportFilterBtn.dataset.panelReportFilter;
    if (["open", "done", "dismissed", "all"].includes(value)) {
      adminPanelReportStatus = value;
      if (value !== "open" && adminPanelReportHideResolved) {
        adminPanelReportHideResolved = false;
        const hideToggle = $("#adminPanelReportHideResolved");
        if (hideToggle) hideToggle.checked = false;
      }
      adminPanelDialog.querySelectorAll("[data-panel-report-filter]").forEach((btn) => {
        const on = btn.dataset.panelReportFilter === value;
        btn.classList.toggle("is-active", on);
        btn.setAttribute("aria-pressed", String(on));
      });
      renderAdminPanelReportList();
    }
    return;
  }

  const panelLogTypeBtn = target.closest("[data-panel-log-type]");
  if (panelLogTypeBtn && adminPanelDialog.open) {
    const value = panelLogTypeBtn.dataset.panelLogType || "all";
    if (value === "all" || PANEL_LOG_META[value]) {
      adminPanelLogType = value;
      adminPanelDialog.querySelectorAll("[data-panel-log-type]").forEach((btn) => {
        const on = btn.dataset.panelLogType === value;
        btn.classList.toggle("is-active", on);
        btn.setAttribute("aria-pressed", String(on));
      });
      renderAdminPanelLogList();
    }
    return;
  }

  const panelUserSessionsBtn = target.closest("[data-panel-user-sessions]");
  if (panelUserSessionsBtn && adminPanelDialog.open) {
    const value = panelUserSessionsBtn.dataset.panelUserSessions;
    if (value === "all" || value === "active") {
      adminPanelUserSessions = value;
      adminPanelUserPage = 1;
      adminPanelDialog.querySelectorAll("[data-panel-user-sessions]").forEach((btn) => {
        const on = btn.dataset.panelUserSessions === value;
        btn.classList.toggle("is-active", on);
        btn.setAttribute("aria-pressed", String(on));
      });
      renderAdminPanelUserList();
    }
    return;
  }

  const panelEditBtn = target.closest("[data-panel-edit]");
  if (panelEditBtn) {
    openPanelListingEdit(panelEditBtn.dataset.panelEdit);
    return;
  }

  const panelRestoreBtn = target.closest("[data-panel-restore]");
  if (panelRestoreBtn) {
    restorePanelListing(panelRestoreBtn.dataset.panelRestore, panelRestoreBtn);
    return;
  }

  const panelPageBtn = target.closest("[data-panel-page]");
  if (panelPageBtn) {
    if (panelPageBtn.disabled) return;
    const kind = panelPageBtn.dataset.panelPage;
    const page = Math.max(1, Number(panelPageBtn.dataset.page) || 1);
    if (kind === "listings") {
      adminPanelListingPage = page;
      renderAdminPanelListingList();
    } else if (kind === "users") {
      adminPanelUserPage = page;
      renderAdminPanelUserList();
    }
    const box = kind === "listings" ? $("#adminPanelListingList") : $("#adminPanelUserList");
    if (box && box.scrollIntoView) box.scrollIntoView({ block: "nearest" });
    return;
  }

  const panelMediaRetry = target.closest("[data-panel-media-retry]");
  if (panelMediaRetry) {
    retryPanelMediaUploads(panelMediaRetry);
    return;
  }

  const panelMediaRemove = target.closest("[data-panel-media-remove]");
  if (panelMediaRemove) {
    panelListingMedia.splice(Number(panelMediaRemove.dataset.panelMediaRemove), 1);
    setPanelListingError(panelMediaFailedFiles.length ? panelMediaErrorText : "", { retry: panelMediaFailedFiles.length > 0 });
    fillPanelListingMedia();
    return;
  }

  if (target.closest("[data-close-panel-edit]") && panelEditDialog && panelEditDialog.open) {
    panelEditDialog.close();
    return;
  }

  const panelReportBtn = target.closest("[data-panel-report-id]");
  if (panelReportBtn) {
    resolveAdminReport(panelReportBtn.dataset.panelReportId, panelReportBtn.dataset.panelReportStatus, panelReportBtn);
    return;
  }

  const panelTakedownBtn = target.closest("[data-panel-takedown]");
  if (panelTakedownBtn) {
    takeDownListing(panelTakedownBtn.dataset.panelTakedown, panelTakedownBtn);
    return;
  }

  if (target.closest("[data-panel-save-engine]")) {
    savePanelEngineSettings(target.closest("[data-panel-save-engine]"));
    return;
  }

  const panelInviteBtn = target.closest("[data-panel-invite-submit]");
  if (panelInviteBtn) {
    inviteReviewer(panelInviteBtn, false);
    return;
  }

  const panelCreateBtn = target.closest("[data-panel-create-reviewer]");
  if (panelCreateBtn) {
    inviteReviewer(panelCreateBtn, true);
    return;
  }

  const panelRevokeBtn = target.closest("[data-panel-invite-revoke]");
  if (panelRevokeBtn) {
    revokeReviewerInvite(panelRevokeBtn);
    return;
  }

  if (target.closest("[data-panel-copy-share]")) {
    copyPanelShare(target.closest("[data-panel-copy-share]"));
    return;
  }

  if (target.closest("[data-panel-share-dismiss]")) {
    adminPanelShare = null;
    renderAdminPanel();
    return;
  }

  if (target.closest("[data-open-admin]")) {
    openAdminDialog();
    return;
  }

  if (target.closest("[data-open-ai-reviews]")) {
    openAiReviewsDialog();
    return;
  }

  if (target.closest("[data-close-ai-reviews]") && aiReviewsDialog.open) {
    aiReviewsDialog.close();
  }

  const aiFilterBtn = target.closest("[data-ai-filter]");
  if (aiFilterBtn) {
    aiReviewFilter = aiFilterBtn.dataset.aiFilter || "all";
    renderAiReviews();
    return;
  }

  if (target.closest("[data-ai-refresh]")) {
    loadAiReviews();
    return;
  }

  if (target.closest("[data-close-admin]") && adminDialog.open) {
    adminDialog.close();
  }

  if (target.closest("[data-open-account]")) {
    openAccountDialog();
    return;
  }

  const removeButton = target.closest("[data-remove]");
  if (removeButton) {
    removeAddedWithUndo(removeButton.dataset.remove);
    return;
  }

  const editButton = target.closest("[data-edit-submission]");
  if (editButton) {
    openBuilderDialog({ editRef: editButton.dataset.editSubmission });
    return;
  }

  const editShowcaseButton = target.closest("[data-edit-showcase]");
  if (editShowcaseButton) {
    openBuilderDialog({ showcaseRef: editShowcaseButton.dataset.editShowcase });
    return;
  }

  const sendButton = target.closest("[data-send-submission]");
  if (sendButton) {
    sendLocalSubmission(sendButton.dataset.sendSubmission);
    return;
  }

  const withdrawButton = target.closest("[data-withdraw]");
  if (withdrawButton) {
    withdrawSubmission(withdrawButton.dataset.withdraw);
    return;
  }

  const resumeRetry = target.closest("[data-media-resume-retry]");
  if (resumeRetry) {
    resumeSavedUpload(resumeRetry, resumeRetry.getAttribute("data-media-resume-retry") || "");
    return;
  }

  const panelResumeRetry = target.closest("[data-panel-resume-retry]");
  if (panelResumeRetry) {
    resumeSavedPanelUpload(panelResumeRetry, panelResumeRetry.getAttribute("data-panel-resume-retry") || "");
    return;
  }

  const resumeForget = target.closest("[data-media-resume-forget]");
  if (resumeForget) {
    const id = resumeForget.getAttribute("data-media-resume-forget") || "";
    mediaUploadStates.forEach((state, file) => {
      if (state.uploadId === id) mediaUploadStates.delete(file);
    });
    forgetSavedUpload(id);
    showToast("Unfinished upload forgotten.");
    return;
  }

  const mediaRetry = target.closest("[data-media-retry]");
  if (mediaRetry) {
    retryFormMediaUploads(mediaRetry);
    return;
  }

  const mediaRemove = target.closest("[data-media-remove]");
  if (mediaRemove) {
    formMedia.splice(Number(mediaRemove.dataset.mediaRemove), 1);
    setMediaError(mediaFailedFiles.length ? mediaErrorText : "", { retry: mediaFailedFiles.length > 0 });
    renderFormMedia();
    return;
  }

  const showcaseOpen = target.closest("[data-showcase-open]");
  if (showcaseOpen) {
    showcasePhotos = Array.from(detailView.querySelectorAll("[data-showcase-open] img")).map((img) => img.getAttribute("src") || "").filter(Boolean);
    showShowcasePhoto(Number(showcaseOpen.dataset.showcaseOpen));
    return;
  }

  const showcaseStep = target.closest("[data-showcase-step]");
  if (showcaseStep) {
    showShowcasePhoto(showcaseAt + Number(showcaseStep.dataset.showcaseStep));
    return;
  }

  if (target.closest("[data-showcase-close]")) {
    const lightbox = document.getElementById("showcaseLightbox");
    if (lightbox && lightbox.open) lightbox.close();
    return;
  }

  if (target.id === "showcaseLightbox") {
    target.close();
    return;
  }

  const builderTestBtn = target.closest("[data-open-builder-test]");
  if (builderTestBtn) {
    const hasLink = builderTestBtn.hasAttribute("data-test-link");
    let link = hasLink ? builderTestBtn.getAttribute("data-test-link") || "" : "";
    const inForm = formDialog && formDialog.open && builderFormView && !builderFormView.hidden;
    if (!hasLink) link = inForm ? fieldConfig.link.input.value : builderTestLastLink;
    const subRef = builderTestBtn.getAttribute("data-test-ref") || (inForm ? (editingRef || "") : "");
    const draft = !hasLink && inForm && !showcaseRef && !editingRef;
    openBuilderTestDialog(link, { name: builderTestBtn.getAttribute("data-test-name") || "", subRef, draft });
    return;
  }

  if (target.closest("[data-close-builder-test]")) {
    closeBuilderTestDialog();
    return;
  }

  const builderTestCopyBtn = target.closest("[data-builder-test-copy]");
  if (builderTestCopyBtn) {
    const value = builderTestLinkInput ? builderTestLinkInput.value.trim() : "";
    if (!value) {
      showToast("Paste your t.me link first");
      if (builderTestLinkInput) builderTestLinkInput.focus();
      return;
    }
    copyText(value).then((copied) => {
      showToast(copied ? "Test link copied" : "Could not copy the link");
      if (copied) flashButtonCopied(builderTestCopyBtn, "Copied");
    });
    return;
  }

  if (target.closest("[data-builder-test-reset]")) {
    const parsed = parseBuilderTestLink(builderTestLinkInput ? builderTestLinkInput.value : "");
    delete builderTestMarks[builderTestMarksFor(parsed).key];
    saveBuilderTestMarks();
    renderBuilderTest();
    persistBuilderMethods(parsed, []);
    return;
  }

  if (target.closest("[data-builder-checklist-reset]")) {
    const parsed = parseBuilderTestLink(builderTestLinkInput ? builderTestLinkInput.value : "");
    delete builderChecklist[builderTestKey(parsed)];
    saveBuilderChecklistStore();
    renderBuilderTest();
    persistBuilderChecklist(parsed, []);
    return;
  }

  if (target.closest("[data-builder-clients-reset]")) {
    const parsed = parseBuilderTestLink(builderTestLinkInput ? builderTestLinkInput.value : "");
    delete builderClients[builderTestKey(parsed)];
    saveBuilderClientsStore();
    renderBuilderTest();
    persistBuilderClients(parsed, []);
    return;
  }

  if (target.closest("[data-open-builder]")) {
    openBuilderDialog();
  }

  if (target.closest("[data-open-library]")) {
    openLibraryDialog();
  }

  if (target.closest("[data-close-library]") && libraryDialog.open) {
    libraryDialog.close();
  }

  if (target.closest("[data-cancel-edit]") && formDialog.open) {
    resetBuilderForm();
    formDialog.scrollTop = 0;
    fieldConfig.name.input.focus();
  }

  if (target.closest("[data-close-builder]") && formDialog.open) {
    formDialog.close();
  }

  if (target.closest("[data-submit-another]")) {
    resetBuilderForm();
    formDialog.scrollTop = 0;
    fieldConfig.name.input.focus();
  }

  if (target.closest("[data-view-submissions]")) {
    formDialog.close();
    openLibraryDialog();
  }

  const copyLinkButton = target.closest("[data-copy-link]");
  if (copyLinkButton) {
    copyText(window.location.href).then((copied) => {
      showToast(copied ? "Link copied to clipboard" : "Could not copy the link");
      if (copied) flashButtonCopied(copyLinkButton, "Copied");
    });
  }
}

function wireStorageSync() {
  window.addEventListener("storage", (event) => {
    if (event.key === ADDED_KEY || event.key === ADDED_AT_KEY) {
      state.added = loadSavedAdded();
      addedAt = loadAddedAt();
      syncAddedUI();
    } else if (event.key === PRESET_KEY) {
      appliedPresets = loadAppliedPresets();
      if (typeof PRESETS !== "undefined") PRESETS.forEach((preset) => updatePresetUI(preset.id));
      renderLibrary();
    } else if (event.key === SUBMISSIONS_KEY) {
      const browserSubs = loadSubmissions();
      if (currentUser && backend.available) {
        /* Keep the account submissions and take the browser-saved ones from the other tab. */
        const serverSubs = submissions.filter((item) => !isLocalSubmission(item));
        submissions = browserSubs.concat(serverSubs.filter((sub) => !browserSubs.some((local) => local.ref === sub.ref)));
      } else {
        submissions = browserSubs;
      }
      renderLibrary();
    } else if (event.key === THEME_KEY && (event.newValue === "dark" || event.newValue === "light")) {
      applyTheme(event.newValue);
      if ($("#backupDialog") && $("#backupDialog").open) renderBackupInclude();
    } else if (event.key === SHORTCUTS_KEY) {
      shortcutOverrides = loadShortcutOverrides();
      if ($("#backupDialog") && $("#backupDialog").open) {
        renderShortcutRows();
        renderBackupInclude();
      }
    }
  });
}

function wireAccount() {
  $("#accountClose").addEventListener("click", () => accountDialog.close());
  accountDialog.addEventListener("click", (event) => {
    if (event.target === accountDialog) accountDialog.close();
  });
  accountDialog.addEventListener("close", () => {
    pendingAfterAuth = null;
    pendingReviewerLogin = null;
    if (accountPasswordView && !accountPasswordView.hidden) {
      accountSignedInMain.hidden = false;
      accountPasswordView.hidden = true;
      accountDialog.setAttribute("aria-labelledby", "accountTitleSignedIn");
      resetPasswordForm();
    }
    if (accountDeleteView && !accountDeleteView.hidden) {
      accountSignedInMain.hidden = false;
      accountDeleteView.hidden = true;
      accountDialog.setAttribute("aria-labelledby", "accountTitleSignedIn");
      resetDeleteForm();
    }
    if (accountSessionsView && !accountSessionsView.hidden) {
      accountSignedInMain.hidden = false;
      accountSessionsView.hidden = true;
      accountDialog.setAttribute("aria-labelledby", "accountTitleSignedIn");
      accountSessions = [];
      setSessionsError("");
      setSessionsSuccess("");
    }
    if (accountDevicesList) accountDevicesList.innerHTML = "";
    if (accountDevicesCount) accountDevicesCount.textContent = "";
    setAccountDevicesError("");
    setAccountDevicesSuccess("");
  });
  accountForm.addEventListener("submit", handleAccountSubmit);
  if (verifyResendBtn) verifyResendBtn.addEventListener("click", resendVerificationFromView);
  if (verifyBackBtn) verifyBackBtn.addEventListener("click", () => {
    const email = pendingVerifyEmail;
    setAccountMode("signin");
    accountLead.textContent = ACCOUNT_LEAD_DEFAULT;
    if (email && !accEmail.value.trim()) accEmail.value = email;
    accEmail.focus({ preventScroll: true });
  });
  if (accountResendBtn) accountResendBtn.addEventListener("click", resendVerificationFromForm);
  if (accountCodeResendBtn) {
    accountCodeResendBtn.addEventListener("click", async () => {
      if (!pendingReviewerLogin || !pendingReviewerLogin.challenge || accountCodeResendBtn.disabled) return;
      const challenge = pendingReviewerLogin.challenge;
      accountCodeResendBtn.disabled = true;
      accountCodeResendBtn.classList.add("is-loading");
      setAccountError("");
      try {
        const data = await apiFetch("auth/login/code/resend", { method: "POST", body: { challenge, timezone: browserTimeZone() } });
        pendingReviewerLogin = {
          challenge: data.challenge || challenge,
          message: data.message || "We sent a new code. Check your email."
        };
        setAccountMode("code");
        setAccountSuccess(data.message || "We sent a new code. Check your email.");
        if (accCode) accCode.focus({ preventScroll: true });
      } catch (error) {
        if (error.code === "login_expired") {
          setAccountMode("signin");
          setAccountError(error.message || "Your sign-in expired. Sign in again to get a new code.");
          accEmail.focus();
        } else {
          setAccountError(error.message || "Could not send a new code. Try again.");
        }
      } finally {
        accountCodeResendBtn.disabled = false;
        accountCodeResendBtn.classList.remove("is-loading");
      }
    });
  }
  if (accountChangePasswordBtn) accountChangePasswordBtn.addEventListener("click", () => showPasswordView(true));
  if (passwordCancel) passwordCancel.addEventListener("click", () => showPasswordView(false));
  if (passwordForm) passwordForm.addEventListener("submit", handlePasswordSubmit);
  if (accountSessionsBtn) accountSessionsBtn.addEventListener("click", () => showSessionsView(true));
  if (sessionsBackBtn) sessionsBackBtn.addEventListener("click", () => showSessionsView(false));
  if (sessionsRefreshBtn) sessionsRefreshBtn.addEventListener("click", () => loadAccountSessions());
  if (accountDevicesRefreshBtn) accountDevicesRefreshBtn.addEventListener("click", () => loadAccountDevices());
  [sessionsList, accountDevicesList].forEach((list) => {
    if (!list) return;
    list.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-end-session]");
      if (btn) endOneSession(btn);
    });
  });
  if (accountDeleteBtn) accountDeleteBtn.addEventListener("click", () => showDeleteView(true));
  if (accountDeleteCancel) accountDeleteCancel.addEventListener("click", () => showDeleteView(false));
  if (deleteForm) deleteForm.addEventListener("submit", handleDeleteSubmit);
  if (deletePassword) {
    deletePassword.addEventListener("input", () => {
      if (deleteErrorEl && !deleteErrorEl.hidden) setDeleteError("");
    });
  }
  [pwCurrent, pwNew, pwConfirm].forEach((input) => {
    if (!input) return;
    input.addEventListener("input", () => {
      if (passwordErrorEl && !passwordErrorEl.hidden) setPasswordError("");
    });
  });
  if (accountSignOutOthersBtn) accountSignOutOthersBtn.addEventListener("click", signOutOtherDevices);
  $("#accountSignOut").addEventListener("click", signOutAccount);
  $("#accountForgotBtn").addEventListener("click", () => {
    setAccountMode("forgot");
    accEmail.focus({ preventScroll: true });
  });
  $("#accountBackBtn").addEventListener("click", () => {
    resetToken = "";
    inviteToken = "";
    pendingReviewerLogin = null;
    setAccountMode("signin");
    accountLead.textContent = ACCOUNT_LEAD_DEFAULT;
    accEmail.focus({ preventScroll: true });
  });
  [accName, accEmail, accPassword, accPasswordConfirm, accCode].forEach((input) => {
    if (!input) return;
    input.addEventListener("input", () => {
      setAccountError("");
      if (accountSuccessEl && !accountSuccessEl.hidden && accountMode === "forgot") {
        accountSuccessEl.textContent = "";
        accountSuccessEl.hidden = true;
      }
    });
  });
  $("#adminClose").addEventListener("click", () => adminDialog.close());
  $("#aiReviewsClose").addEventListener("click", () => aiReviewsDialog.close());
  if (adminPanelDialog) {
    const panelClose = $("#adminPanelClose");
    if (panelClose) panelClose.addEventListener("click", () => adminPanelDialog.close());
    adminPanelDialog.addEventListener("click", (event) => {
      if (event.target === adminPanelDialog) adminPanelDialog.close();
    });
    /* Back in this window: fetch the latest panel data, so two reviewers do not act on old state. */
    window.addEventListener("focus", () => {
      if (adminPanelDialog.open) loadAdminPanel({ focus: true });
    });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && adminPanelDialog.open) loadAdminPanel({ focus: true });
    });
    adminPanelDialog.addEventListener("input", (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      if (target.closest("#adminPanelUserSearch")) {
        adminPanelUserFilter = target.value;
        adminPanelUserPage = 1;
        renderAdminPanelUserList();
      } else if (target.closest("#adminPanelListingSearch")) {
        adminPanelListingFilter = target.value;
        adminPanelListingPage = 1;
        renderAdminPanelListingList();
      } else if (target.closest("#adminPanelReportSearch")) {
        adminPanelReportFilter = target.value;
        renderAdminPanelReportList();
      } else if (target.closest("#adminPanelLogSearch")) {
        adminPanelLogFilter = target.value;
        renderAdminPanelLogList();
      }
    });
    adminPanelDialog.addEventListener("change", (event) => {
      const target = event.target;
      if (!target || !target.closest) return;
      if (target.closest("#adminPanelReportHideResolved")) {
        adminPanelReportHideResolved = Boolean(target.checked);
        if (adminPanelReportHideResolved) {
          adminPanelReportStatus = "open";
          adminPanelDialog.querySelectorAll("[data-panel-report-filter]").forEach((btn) => {
            const on = btn.dataset.panelReportFilter === "open";
            btn.classList.toggle("is-active", on);
            btn.setAttribute("aria-pressed", String(on));
          });
        }
        renderAdminPanelReportList();
      }
    });
  }
  if (panelEditDialog) {
    const editClose = $("#panelEditClose");
    if (editClose) editClose.addEventListener("click", () => panelEditDialog.close());
    panelEditDialog.addEventListener("click", (event) => {
      if (event.target === panelEditDialog) panelEditDialog.close();
    });
    if (panelListingForm) {
      panelListingForm.addEventListener("submit", savePanelListingEdit);
      panelListingForm.addEventListener("input", () => {
        const errorBox = $("#panelListingError");
        if (errorBox && !errorBox.hidden && !panelEditStale) setPanelListingError("");
      });
    }
    if (panelListingMediaInput) panelListingMediaInput.addEventListener("change", handlePanelMediaPick);
  }
  if (panelRestoreDialog) {
    const restoreClose = $("#panelRestoreClose");
    if (restoreClose) restoreClose.addEventListener("click", () => panelRestoreDialog.close());
    panelRestoreDialog.addEventListener("click", (event) => {
      if (event.target === panelRestoreDialog) panelRestoreDialog.close();
    });
    panelRestoreDialog.addEventListener("close", resetPanelRestore);
    const restoreConfirm = $("#panelRestoreConfirm");
    if (restoreConfirm) restoreConfirm.addEventListener("click", confirmPanelRestore);
    if (panelRestorePassword) {
      panelRestorePassword.addEventListener("input", () => {
        const errorBox = $("#panelRestoreError");
        if (errorBox && !errorBox.hidden) setPanelRestoreError("");
      });
    }
  }
  if (panelRoleDialog) {
    const roleClose = $("#panelRoleClose");
    if (roleClose) roleClose.addEventListener("click", closePanelRoleDialog);
    panelRoleDialog.addEventListener("click", (event) => {
      if (event.target === panelRoleDialog) closePanelRoleDialog();
    });
    panelRoleDialog.addEventListener("close", () => {
      pendingRoleChange = null;
      panelRoleBusy = false;
    });
    panelRoleDialog.querySelectorAll("[data-close-panel-role]").forEach((btn) => {
      btn.addEventListener("click", closePanelRoleDialog);
    });
    if (panelRoleForm) {
      panelRoleForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (!pendingRoleChange || panelRoleBusy) return;
        const password = panelRolePassword ? panelRolePassword.value : "";
        if (!password) {
          setPanelRoleError("Enter your password again to change reviewer access.");
          if (panelRolePassword) panelRolePassword.focus();
          return;
        }
        setPanelRoleError("");
        setAdminUserRole(pendingRoleChange.userId, pendingRoleChange.role, pendingRoleChange.button, password);
      });
    }
    if (panelRolePassword) {
      panelRolePassword.addEventListener("input", () => {
        if (panelRoleError && !panelRoleError.hidden) setPanelRoleError("");
      });
    }
  }
  if (panelRestoreFile) panelRestoreFile.addEventListener("change", handleRestoreFilePick);
  adminDialog.addEventListener("click", (event) => {
    if (event.target === adminDialog) adminDialog.close();
  });
}

function wireSetup() {
  if (!setupDialog) return;
  setupDialog.addEventListener("click", (event) => {
    if (event.target === setupDialog) setupDialog.close();
  });
  const tokenForm = setupEl("[data-setup-token-form]");
  const tokenInput = setupEl("#setupTokenInput");
  if (tokenForm) {
    tokenForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const result = setupEl("[data-setup-token-result]");
      const token = tokenInput ? tokenInput.value.trim() : "";
      if (!token) {
        setupSetResult(result, "error", "Paste a token from BotFather first, then press Check token.");
        if (tokenInput) tokenInput.focus();
        return;
      }
      setupCheckToken({ token, fromServer: false });
    });
  }
  if (tokenInput) {
    tokenInput.addEventListener("input", () => {
      const result = setupEl("[data-setup-token-result]");
      if (result && !result.hidden) setupSetResult(result, "", "");
    });
  }
}

function initFeatures() {
  state.added = loadSavedAdded();
  addedAt = loadAddedAt();
  initTheme();
  wireDialogs();
  wireSetup();
  wireChangelog();
  wirePresets();
  wireBackup();
  wireStatus();
  wireTroubleshoot();
  wireForm();
  wireAccount();
  wireLibraryExtras();
  document.addEventListener("click", onDocumentClick);
  document.addEventListener("input", syncEngineRulesDraft);
  document.addEventListener("change", syncEngineRulesDraft);
  document.addEventListener("submit", (event) => {
    const form = event.target && event.target.closest ? event.target.closest("[data-engine-rules-form]") : null;
    if (!form) return;
    event.preventDefault();
    saveEngineRules(form);
  });
  document.addEventListener("keydown", (event) => {
    const lightbox = document.getElementById("showcaseLightbox");
    if (!lightbox || !lightbox.open || showcasePhotos.length < 2) return;
    if (event.key === "ArrowLeft") showShowcasePhoto(showcaseAt - 1);
    else if (event.key === "ArrowRight") showShowcasePhoto(showcaseAt + 1);
  });
  window.addEventListener("hashchange", route);
  wireStorageSync();
  syncAddedUI();
  initLive();
  route();
  initAccount();
}

initFeatures();
