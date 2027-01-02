/* ---------- Account dialog ---------- */
function readGuestFlag() {
  try {
    return window.localStorage.getItem(GUEST_KEY) === "1";
  } catch (error) {
    return false;
  }
}

function initialsOf(name) {
  const text = String(name || "").trim();
  return text ? text.charAt(0).toUpperCase() : "?";
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const ACCOUNT_LEAD_DEFAULT = "Keep your saved list on every device. Track your submissions and their review status.";
const ACCOUNT_COPY = {
  signin: { title: "Sign in to <em>TeleForge.</em>", submit: "Sign in", busy: "Signing in…" },
  signup: { title: "Create your <em>account.</em>", submit: "Create account", busy: "Creating account…" },
  forgot: { title: "Reset your <em>password.</em>", lead: "Enter the email for your account. We will send you a link to choose a new password.", submit: "Send reset link", busy: "Sending…" },
  reset: { title: "Choose a new <em>password.</em>", lead: "Your reset link works once and expires 30 minutes after we send it.", submit: "Set new password", busy: "Saving…" },
  invite: { title: "Join as a <em>reviewer.</em>", lead: "A reviewer invited you to help run the store. Choose a name and password to finish. You can then open the admin panel and review listings.", submit: "Create reviewer account", busy: "Creating account…" },
  code: { title: "Enter your <em>one-time code.</em>", lead: "Enter the 6-digit code we sent you to finish signing in.", submit: "Verify code", busy: "Checking code…" },
  passkey: { title: "Use your <em>passkey.</em>", lead: "Use your passkey or security key to finish signing in.", submit: "Use passkey", busy: "Waiting for passkey…" }
};

function accountLeadFor(mode) {
  if (mode === "signup" && !backend.mail) {
    return "Sign-up needs email verification. Email is not set up on this server yet, so new accounts are paused. Existing accounts can still sign in.";
  }
  return ACCOUNT_LEAD_DEFAULT;
}

function updateAccountNote() {
  if (!accountNoteEl) return;
  if (accountMode === "code") {
    accountNoteEl.textContent = "Reviewer accounts use a second step at sign-in. The 6-digit code works once and expires in 10 minutes. If you did not try to sign in, change your password.";
    return;
  }
  if (accountMode === "passkey") {
    accountNoteEl.textContent = "Reviewer accounts use a second step at sign-in. A passkey or security key cannot be phished like a code. If you lost your key, ask for an email code instead.";
    return;
  }
  if (accountMode === "invite") {
    accountNoteEl.textContent = backend.mail
      ? "This invite link works once. Your name and password are all you need. You can change your password later from this window, or reset it by email if you forget it."
      : "This invite link works once. Your name and password are all you need. Email is not set up on this server yet, so keep your password safe.";
    return;
  }
  accountNoteEl.textContent = backend.mail
    ? "Saved extensions and submissions follow your account on every device. New accounts must verify their email before sign-in. You can reset your password by email if you forget it."
    : "Saved extensions and submissions follow your account on every device. Email is not set up on this server yet, so sign-up and password reset by email are paused. Keep your password safe.";
}

function setAccountError(message, fields) {
  accountErrorEl.textContent = message || "";
  accountErrorEl.hidden = !message;
  if (message && accountSuccessEl) {
    accountSuccessEl.textContent = "";
    accountSuccessEl.hidden = true;
  }
  [[accName, "name"], [accEmail, "email"], [accPassword, "password"], [accPasswordConfirm, "confirm"], [accCode, "code"]].forEach(([input, key]) => {
    if (!input) return;
    const invalid = Boolean(fields && fields[key]);
    if (invalid) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
    input.closest(".field")?.classList.toggle("is-invalid", invalid);
  });
  if (message && fields) accountErrorEl.focus({ preventScroll: true });
}

function setAccountSuccess(message) {
  if (!accountSuccessEl) return;
  accountSuccessEl.textContent = message || "";
  accountSuccessEl.hidden = !message;
  if (message) {
    accountErrorEl.textContent = "";
    accountErrorEl.hidden = true;
  }
}

function ensureAccountPasskeyBox() {
  const form = document.getElementById("accountForm");
  if (!form) return null;
  let box = document.getElementById("accountPasskeyBox");
  if (!box) {
    box = document.createElement("div");
    box.id = "accountPasskeyBox";
    box.className = "account-passkey-box";
    box.hidden = true;
    form.appendChild(box);
  }
  return box;
}

function setAccountMode(mode, token) {
  const nextMode = ["signup", "forgot", "reset", "verify", "invite", "code", "passkey"].includes(mode) ? mode : "signin";
  if (nextMode !== "code" && nextMode !== "passkey") pendingReviewerLogin = null;
  accountMode = nextMode;
  if (nextMode === "reset" && token) resetToken = String(token);
  if (nextMode === "invite" && token) inviteToken = String(token);
  const verify = nextMode === "verify";
  const signup = nextMode === "signup";
  const forgot = nextMode === "forgot";
  const reset = nextMode === "reset";
  const invite = nextMode === "invite";
  const codeStep = nextMode === "code";
  const passkeyStep = nextMode === "passkey";
  const tabs = nextMode === "signin" || signup;
  const copy = ACCOUNT_COPY[nextMode];
  accountAuthEyebrow.hidden = verify;
  accountTitle.hidden = verify;
  accountLead.hidden = verify;
  accountForm.hidden = verify;
  accountVerifyView.hidden = !verify;
  accountVerifyRow.hidden = true;
  accountDialog.setAttribute("aria-labelledby", verify ? "accountVerifyTitle" : "accountTitle");
  if (verify) {
    accountTabs.hidden = true;
    setAccountError("");
    setAccountSuccess("");
    return;
  }
  accountTabs.hidden = !tabs;
  accountNameField.hidden = !(signup || invite);
  accountEmailField.hidden = reset || invite || codeStep || passkeyStep;
  accountPasswordField.hidden = forgot || codeStep || passkeyStep;
  accountConfirmField.hidden = !(reset || invite);
  if (accountCodeField) accountCodeField.hidden = !codeStep;
  if (accCode) accCode.value = "";
  const passkeyBox = ensureAccountPasskeyBox();
  if (passkeyBox) {
    passkeyBox.hidden = !passkeyStep;
    if (passkeyStep) {
      passkeyBox.innerHTML = `<p class="field-hint">Use a passkey or security key on this device.</p>
        <button class="btn btn--primary" type="button" data-account-passkey-login>${icon("lock")}<span>Use passkey or security key</span></button>
        <p class="account-forgot-row"><button class="link-btn" type="button" data-account-passkey-email>Send an email code instead</button></p>`;
    } else {
      passkeyBox.innerHTML = "";
    }
  }
  accountSubmit.hidden = passkeyStep;
  accountBackRow.hidden = tabs || passkeyStep;
  accountForgotRow.hidden = nextMode !== "signin" || !backend.mail;
  accountTabSignin.classList.toggle("is-active", nextMode === "signin");
  accountTabSignup.classList.toggle("is-active", signup);
  accountTabSignin.setAttribute("aria-pressed", String(nextMode === "signin"));
  accountTabSignup.setAttribute("aria-pressed", String(signup));
  accountTitle.innerHTML = copy.title;
  if (codeStep || passkeyStep) accountLead.textContent = (pendingReviewerLogin && pendingReviewerLogin.message) || copy.lead;
  else if (!tabs) accountLead.textContent = copy.lead;
  accountSubmitLabel.textContent = copy.submit;
  accPasswordLabel.textContent = reset ? "New password" : "Password";
  accPasswordHint.textContent = reset ? "Use 8 characters or more. Pick a password you do not use on other sites." : "Use 8 characters or more.";
  accPassword.setAttribute("autocomplete", signup || reset || invite ? "new-password" : "current-password");
  accPasswordConfirm.value = "";
  setAccountError("");
  setAccountSuccess("");
  updateAccountNote();
}

function setAccountBusy(busy) {
  const copy = ACCOUNT_COPY[accountMode] || ACCOUNT_COPY.signin;
  accountSubmit.disabled = busy;
  accountSubmit.classList.toggle("is-loading", busy);
  accountSubmit.setAttribute("aria-busy", String(busy));
  accountSubmitLabel.textContent = busy ? copy.busy : copy.submit;
  if (accountTabs) {
    accountTabs.querySelectorAll("button").forEach((btn) => { btn.disabled = busy; });
  }
  ["#accountForgotBtn", "#accountBackBtn", "#accountCodeResendBtn"].forEach((selector) => {
    const btn = $(selector);
    if (btn) btn.disabled = busy;
  });
  document.querySelectorAll("[data-account-passkey-login], [data-account-passkey-email]").forEach((btn) => { btn.disabled = busy; });
  if (accCode) accCode.disabled = busy;
}

function setPasswordError(message, field) {
  if (!passwordErrorEl) return;
  passwordErrorEl.textContent = message || "";
  passwordErrorEl.hidden = !message;
  [pwCurrent, pwNew, pwConfirm].forEach((input) => {
    if (!input) return;
    const invalid = Boolean(field) && input === field;
    if (invalid) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
    input.closest(".field")?.classList.toggle("is-invalid", invalid);
  });
  if (message && field) passwordErrorEl.focus({ preventScroll: true });
}

function setPasswordSuccess(message) {
  if (!passwordSuccessEl) return;
  passwordSuccessEl.textContent = message || "";
  passwordSuccessEl.hidden = !message;
  if (message) {
    if (passwordErrorEl) {
      passwordErrorEl.textContent = "";
      passwordErrorEl.hidden = true;
    }
  }
}

function setPasswordBusy(busy) {
  if (!passwordSubmit) return;
  passwordSubmit.disabled = busy;
  passwordSubmit.classList.toggle("is-loading", busy);
  passwordSubmit.setAttribute("aria-busy", String(busy));
  if (passwordSubmitLabel) passwordSubmitLabel.textContent = busy ? "Saving…" : "Update password";
  if (passwordCancel) passwordCancel.disabled = busy;
  [pwCurrent, pwNew, pwConfirm].forEach((input) => { if (input) input.disabled = busy; });
}

function resetPasswordForm() {
  if (passwordForm) passwordForm.reset();
  setPasswordError("");
  setPasswordSuccess("");
  setPasswordBusy(false);
}

function showPasswordView(show) {
  if (!accountSignedInMain || !accountPasswordView) return;
  accountSignedInMain.hidden = show;
  accountPasswordView.hidden = !show;
  if (accountSessionsView) accountSessionsView.hidden = true;
  accountDialog.setAttribute("aria-labelledby", show ? "accountPasswordTitle" : "accountTitleSignedIn");
  accountDialog.scrollTop = 0;
  resetPasswordForm();
  if (show) {
    if (pwCurrent) pwCurrent.focus({ preventScroll: true });
  } else if (accountChangePasswordBtn) {
    accountChangePasswordBtn.focus({ preventScroll: true });
  }
}

async function handlePasswordSubmit(event) {
  event.preventDefault();
  if (!passwordSubmit || passwordSubmit.disabled) return;
  const current = pwCurrent.value;
  const next = pwNew.value;
  const confirm = pwConfirm.value;
  if (!current) {
    setPasswordError("Enter your current password.", pwCurrent);
    pwCurrent.focus();
    return;
  }
  if (next.length < 8) {
    setPasswordError("Use a password of at least 8 characters.", pwNew);
    pwNew.focus();
    return;
  }
  if (next.length > 200) {
    setPasswordError("Keep your password to 200 characters or fewer.", pwNew);
    pwNew.focus();
    return;
  }
  if (next === current) {
    setPasswordError("Choose a password that is different from your current one.", pwNew);
    pwNew.focus();
    return;
  }
  if (confirm !== next) {
    setPasswordError("The two new passwords do not match.", pwConfirm);
    pwConfirm.focus();
    return;
  }
  setPasswordError("");
  setPasswordSuccess("");
  setPasswordBusy(true);
  try {
    const data = await apiFetch("auth/password", { method: "POST", body: { currentPassword: current, newPassword: next } });
    applyMe(data);
    if (passwordForm) passwordForm.reset();
    setPasswordSuccess(data.message || "Password updated. You are still signed in on this device.");
    showToast("Password updated");
  } catch (error) {
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    const field = error.fields && error.fields.currentPassword ? pwCurrent : (error.fields && error.fields.newPassword ? pwNew : null);
    setPasswordError(error.message || "Could not update your password. Try again.", field);
    if (field) field.focus();
  } finally {
    setPasswordBusy(false);
  }
}

function setDeleteError(message, field) {
  if (!deleteErrorEl) return;
  deleteErrorEl.textContent = message || "";
  deleteErrorEl.hidden = !message;
  if (deletePassword) {
    const invalid = Boolean(field) && field === deletePassword;
    if (invalid) deletePassword.setAttribute("aria-invalid", "true");
    else deletePassword.removeAttribute("aria-invalid");
    deletePassword.closest(".field")?.classList.toggle("is-invalid", invalid);
  }
  if (message) deleteErrorEl.focus({ preventScroll: true });
}

function setDeleteBusy(busy) {
  if (!accountDeleteConfirm) return;
  accountDeleteConfirm.disabled = busy;
  accountDeleteConfirm.classList.toggle("is-loading", busy);
  accountDeleteConfirm.setAttribute("aria-busy", String(busy));
  if (deleteConfirmLabel) deleteConfirmLabel.textContent = busy ? "Deleting…" : "Delete my account";
  if (accountDeleteCancel) accountDeleteCancel.disabled = busy;
  if (deletePassword) deletePassword.disabled = busy;
}

function resetDeleteForm() {
  if (deleteForm) deleteForm.reset();
  setDeleteError("");
  setDeleteBusy(false);
}

function showDeleteView(show) {
  if (!accountSignedInMain || !accountDeleteView) return;
  accountSignedInMain.hidden = show;
  accountDeleteView.hidden = !show;
  if (accountPasswordView) accountPasswordView.hidden = true;
  if (accountSessionsView) accountSessionsView.hidden = true;
  accountDialog.setAttribute("aria-labelledby", show ? "accountDeleteTitle" : "accountTitleSignedIn");
  accountDialog.scrollTop = 0;
  resetDeleteForm();
  if (show) {
    if (deletePassword) deletePassword.focus({ preventScroll: true });
    else if (accountDeleteConfirm) accountDeleteConfirm.focus({ preventScroll: true });
  } else if (accountDeleteBtn) {
    accountDeleteBtn.focus({ preventScroll: true });
  }
}

async function handleDeleteSubmit(event) {
  event.preventDefault();
  if (!accountDeleteConfirm || accountDeleteConfirm.disabled) return;
  const password = deletePassword ? deletePassword.value : "";
  if (!password) {
    setDeleteError("Enter your password to delete your account.", deletePassword);
    if (deletePassword) deletePassword.focus();
    return;
  }
  setDeleteError("");
  setDeleteBusy(true);
  try {
    const data = await apiFetch("auth/delete", { method: "POST", body: { confirm: true, currentPassword: password } });
    clearSignedInState();
    showToast(data.message || "Your account was deleted");
  } catch (error) {
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    const badPassword = Boolean(error.fields && error.fields.currentPassword);
    /* Enable the field first so it can take focus and select the text for a retry. */
    setDeleteBusy(false);
    setDeleteError(error.message || "Could not delete your account. Try again.", badPassword ? deletePassword : null);
    if (badPassword && deletePassword) {
      deletePassword.focus();
      deletePassword.select();
    }
  } finally {
    setDeleteBusy(false);
  }
}

/* ---------- Signed-in devices ---------- */
function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch (error) {
    return "";
  }
}

function sessionTimeLabel(iso) {
  if (!iso) return "Not known";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "Not known";
  const abs = date.toLocaleString("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return `${abs} · ${formatRelative(iso)}`;
}

function sessionPlaceLabel(session) {
  return session.place || "Not known";
}

function setSessionsError(message) {
  if (!sessionsErrorEl) return;
  sessionsErrorEl.textContent = message || "";
  sessionsErrorEl.hidden = !message;
  if (message && sessionsSuccessEl) {
    sessionsSuccessEl.textContent = "";
    sessionsSuccessEl.hidden = true;
  }
  if (message) sessionsErrorEl.focus({ preventScroll: true });
}

function setSessionsSuccess(message) {
  if (!sessionsSuccessEl) return;
  sessionsSuccessEl.textContent = message || "";
  sessionsSuccessEl.hidden = !message;
  if (message && sessionsErrorEl) {
    sessionsErrorEl.textContent = "";
    sessionsErrorEl.hidden = true;
  }
}

function sessionItemHTML(session) {
  const id = escapeHTML(session.id || "");
  const device = escapeHTML(session.device || "Unknown device");
  const place = escapeHTML(sessionPlaceLabel(session));
  const lastSeen = escapeHTML(sessionTimeLabel(session.lastSeenAt));
  const signedIn = session.createdAt ? escapeHTML(sessionTimeLabel(session.createdAt)) : "";
  const address = session.ip ? `<span class="session-meta"><strong>Address:</strong> ${escapeHTML(session.ip)}</span>` : "";
  return `
      <li class="session-item${session.current ? " is-current" : ""}">
        <span class="session-icon" aria-hidden="true"><svg class="icon"><use href="#i-monitor"></use></svg></span>
        <div class="session-copy">
          <strong class="session-device">${device}${session.current ? ` <span class="session-current">This device</span>` : ""}</strong>
          <span class="session-meta"><strong>Place:</strong> ${place}</span>
          ${address}
          <span class="session-meta"><strong>Last seen:</strong> ${lastSeen}</span>
          ${signedIn ? `<span class="session-meta session-meta--dim"><strong>Signed in:</strong> ${signedIn}</span>` : ""}
        </div>
        ${session.current ? "" : `<button class="btn btn--light session-end" type="button" data-end-session="${id}" data-session-device="${device}">Sign out</button>`}
      </li>`;
}

function renderSessionsInto(list) {
  if (!list) return;
  if (!accountSessions.length) {
    list.innerHTML = `<li class="session-empty">No signed-in devices found. Refresh to check again.</li>`;
    return;
  }
  list.innerHTML = accountSessions.map(sessionItemHTML).join("");
}

function setAccountDevicesError(message) {
  if (!accountDevicesErrorEl) return;
  accountDevicesErrorEl.textContent = message || "";
  accountDevicesErrorEl.hidden = !message;
  if (message && accountDevicesSuccessEl) {
    accountDevicesSuccessEl.textContent = "";
    accountDevicesSuccessEl.hidden = true;
  }
}

function setAccountDevicesSuccess(message) {
  if (!accountDevicesSuccessEl) return;
  accountDevicesSuccessEl.textContent = message || "";
  accountDevicesSuccessEl.hidden = !message;
  if (message && accountDevicesErrorEl) {
    accountDevicesErrorEl.textContent = "";
    accountDevicesErrorEl.hidden = true;
  }
}

/* The short device list that sits right in the signed-in account view. */
function renderAccountDevices() {
  if (!accountDevicesList) return;
  const count = accountSessions.length;
  if (accountDevicesCount) accountDevicesCount.textContent = count ? `(${count} device${count === 1 ? "" : "s"})` : "";
  renderSessionsInto(accountDevicesList);
}

function renderAccountSessions() {
  renderSessionsInto(sessionsList);
  renderAccountDevices();
}

async function loadAccountDevices(options = {}) {
  if (!accountDevicesList || accountDevicesBusy) return;
  const quiet = options.quiet === true;
  accountDevicesBusy = true;
  setAccountDevicesError("");
  if (!quiet) setAccountDevicesSuccess("");
  if (!quiet || !accountSessions.length) accountDevicesList.innerHTML = `<li class="session-empty">Loading devices…</li>`;
  if (accountDevicesRefreshBtn) {
    accountDevicesRefreshBtn.disabled = true;
    accountDevicesRefreshBtn.classList.add("is-loading");
    accountDevicesRefreshBtn.setAttribute("aria-busy", "true");
  }
  try {
    const data = await apiFetch("me/sessions");
    accountSessions = Array.isArray(data.sessions) ? data.sessions : [];
    renderAccountSessions();
  } catch (error) {
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    accountDevicesList.innerHTML = `<li class="session-empty">Could not load your devices.</li>`;
    if (accountDevicesCount) accountDevicesCount.textContent = "";
    setAccountDevicesError(error.message || "Could not load your signed-in devices. Try again.");
  } finally {
    accountDevicesBusy = false;
    if (accountDevicesRefreshBtn) {
      accountDevicesRefreshBtn.disabled = false;
      accountDevicesRefreshBtn.classList.remove("is-loading");
      accountDevicesRefreshBtn.removeAttribute("aria-busy");
    }
  }
}

async function loadAccountSessions() {
  if (sessionsBusy) return;
  sessionsBusy = true;
  setSessionsError("");
  if (sessionsList) sessionsList.innerHTML = `<li class="session-empty">Loading devices…</li>`;
  if (sessionsRefreshBtn) {
    sessionsRefreshBtn.disabled = true;
    sessionsRefreshBtn.classList.add("is-loading");
    sessionsRefreshBtn.setAttribute("aria-busy", "true");
  }
  try {
    const data = await apiFetch("me/sessions");
    accountSessions = Array.isArray(data.sessions) ? data.sessions : [];
    renderAccountSessions();
  } catch (error) {
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    accountSessions = [];
    if (sessionsList) sessionsList.innerHTML = `<li class="session-empty">Could not load your devices.</li>`;
    setSessionsError(error.message || "Could not load your signed-in devices. Try again.");
  } finally {
    sessionsBusy = false;
    if (sessionsRefreshBtn) {
      sessionsRefreshBtn.disabled = false;
      sessionsRefreshBtn.classList.remove("is-loading");
      sessionsRefreshBtn.removeAttribute("aria-busy");
    }
  }
}

function showSessionsView(show) {
  if (!accountSignedInMain || !accountSessionsView) return;
  accountSignedInMain.hidden = show;
  accountSessionsView.hidden = !show;
  if (accountPasswordView) accountPasswordView.hidden = true;
  if (accountDeleteView) accountDeleteView.hidden = true;
  accountDialog.setAttribute("aria-labelledby", show ? "accountSessionsTitle" : "accountTitleSignedIn");
  accountDialog.scrollTop = 0;
  setSessionsError("");
  setSessionsSuccess("");
  if (show) {
    loadAccountSessions();
    if (sessionsBackBtn) sessionsBackBtn.focus({ preventScroll: true });
  } else if (accountSessionsBtn) {
    accountSessionsBtn.focus({ preventScroll: true });
  }
}

async function endOneSession(button) {
  if (!button || button.disabled) return;
  const id = button.getAttribute("data-end-session") || "";
  if (!id) return;
  const device = button.getAttribute("data-session-device") || "this device";
  const label = button.textContent;
  button.disabled = true;
  button.classList.add("is-loading");
  button.setAttribute("aria-busy", "true");
  button.textContent = "Signing out…";
  setSessionsError("");
  setSessionsSuccess("");
  try {
    const data = await apiFetch(`me/sessions/${encodeURIComponent(id)}/end`, { method: "POST" });
    if (data.signedOutCurrent) {
      clearSignedInState();
      showToast(data.message || "Signed out of this device.");
      return;
    }
    accountSessions = accountSessions.filter((session) => session.id !== id);
    renderAccountSessions();
    setSessionsSuccess(data.message || `Signed out of ${device}.`);
    setAccountDevicesSuccess(data.message || `Signed out of ${device}.`);
    showToast(data.message || `Signed out of ${device}.`);
  } catch (error) {
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    if (error.status === 404) {
      accountSessions = accountSessions.filter((session) => session.id !== id);
      renderAccountSessions();
      setSessionsSuccess(error.message || "That device is already signed out.");
      setAccountDevicesSuccess(error.message || "That device is already signed out.");
      return;
    }
    button.disabled = false;
    button.classList.remove("is-loading");
    button.removeAttribute("aria-busy");
    button.textContent = label;
    setSessionsError(error.message || "Could not sign out that device. Try again.");
    setAccountDevicesError(error.message || "Could not sign out that device. Try again.");
  }
}

function fillAccountCard() {
  if (!currentUser) return;
  const big = $("#accountBigAvatar");
  if (big) big.textContent = initialsOf(currentUser.name);
  const name = $("#accountCardName");
  if (name) name.textContent = currentUser.name;
  const email = $("#accountCardEmail");
  if (email) email.textContent = currentUser.email;
  const role = $("#accountRole");
  if (role) {
    role.textContent = currentUser.role === "admin" ? "Reviewer · can approve listings" : "Builder account";
    role.classList.toggle("is-admin", currentUser.role === "admin");
  }
  const lead = $("#accountSignedLead");
  if (lead) {
    lead.textContent = currentUser.role === "admin"
      ? "Your saved list and submissions are tied to this account. You can also open the review queue."
      : "Your saved list and submissions are tied to this account.";
  }
}

function updateAccountUI() {
  const available = backend.available;
  const signedIn = Boolean(currentUser);
  if (accountBtn) {
    accountBtn.hidden = !available;
    accountBtn.classList.toggle("is-signed-in", signedIn);
    if (signedIn) {
      const first = String(currentUser.name || "Account").split(/\s+/)[0];
      accountAvatar.textContent = initialsOf(currentUser.name);
      accountLabel.textContent = first;
      accountBtn.setAttribute("aria-label", `Account: ${currentUser.name}, ${currentUser.email}`);
    } else {
      accountAvatar.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#i-user"></use></svg>`;
      accountLabel.textContent = "Sign in";
      accountBtn.setAttribute("aria-label", "Sign in to TeleForge");
    }
  }
  const mobileLabel = $("#mobileAccountLabel");
  if (mobileLabel) {
    mobileLabel.textContent = signedIn ? `${String(currentUser.name || "Account").split(/\s+/)[0]} · Account` : "Sign in or create account";
  }
  const mobileAccountBtn = $("#mobileAccountBtn");
  if (mobileAccountBtn) mobileAccountBtn.hidden = !available;
  const isAdmin = signedIn && currentUser.role === "admin";
  ["#mobileAdminPanelBtn", "#accountAdminPanelBtn", "#mobileAdminBtn", "#accountAdminBtn", "#mobileAiReviewsBtn", "#accountAiReviewsBtn"].forEach((selector) => {
    const el = $(selector);
    if (el) el.hidden = !isAdmin;
  });
  if (signedIn) fillAccountCard();
  updateAccountNote();
  updateNotificationsUI();
  document.body.classList.toggle("has-account", available);
}

function clearSignedInState() {
  currentUser = null;
  csrfToken = "";
  accountPasskeys = [];
  renderAccountPasskeys();
  submissions = loadSubmissions();
  telegramTicket = "";
  telegramTicketAt = 0;
  telegramConnected.clear();
  state.added = new Set();
  addedAt = {};
  writeJSON(ADDED_KEY, []);
  writeJSON(ADDED_AT_KEY, {});
  clearGuestSaved();
  adminSubmissions = [];
  adminNotices = [];
  adminReports = [];
  renderAdminNotices();
  renderAdminReports();
  notifications = [];
  notificationsUnread = 0;
  notificationsTotal = 0;
  notificationsLoading = false;
  notificationsError = "";
  notificationsBusy = false;
  statsListings = [];
  statsSelectedId = "";
  statsLoaded = false;
  statsLoading = false;
  statsError = "";
  statsLoadToken += 1;
  if (notificationsDialog && notificationsDialog.open) notificationsDialog.close();
  if (accountDialog && accountDialog.open) accountDialog.close();
  updateAccountUI();
  syncAddedUI();
}

function handleSessionLost() {
  clearSignedInState();
  showToast("Your session ended. Sign in again.");
}

function showVerifyView(email) {
  pendingVerifyEmail = email || "";
  if (accountVerifyEmail) accountVerifyEmail.textContent = pendingVerifyEmail;
  if (verifyErrorEl) {
    verifyErrorEl.textContent = "";
    verifyErrorEl.hidden = true;
  }
  if (verifySuccessEl) {
    verifySuccessEl.textContent = "";
    verifySuccessEl.hidden = true;
  }
  accountAuthView.hidden = false;
  accountSignedInView.hidden = true;
  setAccountMode("verify");
  accountDialog.scrollTop = 0;
  if (verifyResendBtn) verifyResendBtn.focus({ preventScroll: true });
}

async function resendVerificationFromView() {
  if (!verifyResendBtn || verifyResendBtn.disabled) return;
  const email = pendingVerifyEmail || accEmail.value.trim();
  if (verifyErrorEl) {
    verifyErrorEl.textContent = "";
    verifyErrorEl.hidden = true;
  }
  if (verifySuccessEl) {
    verifySuccessEl.textContent = "";
    verifySuccessEl.hidden = true;
  }
  verifyResendBtn.disabled = true;
  verifyResendBtn.classList.add("is-loading");
  verifyResendBtn.setAttribute("aria-busy", "true");
  if (verifyResendLabel) verifyResendLabel.textContent = "Sending…";
  try {
    const data = await apiFetch("auth/verify/resend", { method: "POST", body: { email } });
    if (verifySuccessEl) {
      verifySuccessEl.textContent = data.message || "If an account needs verification, we sent a new link. Check your inbox and spam folder.";
      verifySuccessEl.hidden = false;
    }
  } catch (error) {
    if (verifyErrorEl) {
      verifyErrorEl.textContent = error.message || "Could not send the email. Try again.";
      verifyErrorEl.hidden = false;
      verifyErrorEl.focus({ preventScroll: true });
    }
  } finally {
    verifyResendBtn.disabled = false;
    verifyResendBtn.classList.remove("is-loading");
    verifyResendBtn.removeAttribute("aria-busy");
    if (verifyResendLabel) verifyResendLabel.textContent = "Send a new link";
  }
}

async function resendVerificationFromForm() {
  if (!accountResendBtn || accountResendBtn.disabled) return;
  const email = accEmail.value.trim();
  if (!EMAIL_RE.test(email)) {
    setAccountError("Enter the email for your account, then try again.", { email: "Enter a valid email address." });
    accEmail.focus();
    return;
  }
  accountResendBtn.disabled = true;
  accountResendBtn.classList.add("is-loading");
  accountResendBtn.textContent = "Sending…";
  try {
    const data = await apiFetch("auth/verify/resend", { method: "POST", body: { email } });
    if (accountVerifyRow) accountVerifyRow.hidden = true;
    setAccountSuccess(data.message || "If an account needs verification, we sent a new link. Check your inbox and spam folder.");
  } catch (error) {
    setAccountError(error.message || "Could not send the email. Try again.", error.fields);
  } finally {
    accountResendBtn.disabled = false;
    accountResendBtn.classList.remove("is-loading");
    accountResendBtn.textContent = "Resend verification email";
  }
}

function showReviewerCodeStep(data, prefix = "") {
  pendingReviewerLogin = {
    challenge: data && data.challenge ? String(data.challenge) : "",
    message: `${prefix}${(data && data.message) || "Enter the 6-digit one-time code to finish signing in."}`
  };
  if (accountDialog && accountDialog.open) {
    setAccountMode("code");
    if (accCode) accCode.focus({ preventScroll: true });
  } else {
    openAccountDialog({ mode: "code" });
  }
}

function showReviewerPasskeyStep(data, prefix = "") {
  pendingReviewerLogin = {
    challenge: data && data.challenge ? String(data.challenge) : "",
    publicKey: data && data.publicKey ? data.publicKey : null,
    message: `${prefix}${(data && data.message) || "Use your passkey or security key to finish signing in."}`
  };
  if (accountDialog && accountDialog.open) {
    setAccountMode("passkey");
  } else {
    openAccountDialog({ mode: "passkey" });
  }
  const btn = document.querySelector("[data-account-passkey-login]");
  if (btn) btn.focus({ preventScroll: true });
}

function b64urlToBuffer(value) {
  const text = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = text + "=".repeat((4 - (text.length % 4)) % 4);
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function bufferToB64url(value) {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value || []);
  let raw = "";
  for (let i = 0; i < bytes.length; i += 1) raw += String.fromCharCode(bytes[i]);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function signInWithPasskey(button) {
  if (!pendingReviewerLogin || !pendingReviewerLogin.challenge) {
    setAccountMode("signin");
    setAccountError("Your sign-in expired. Sign in again.");
    return;
  }
  if (!navigator.credentials || typeof navigator.credentials.get !== "function") {
    setAccountError("This browser cannot use passkeys. Ask for an email code instead.");
    return;
  }
  const pk = pendingReviewerLogin.publicKey || {};
  setAccountError("");
  if (button) { button.disabled = true; button.classList.add("is-loading"); }
  try {
    const credential = await navigator.credentials.get({
      publicKey: {
        challenge: b64urlToBuffer(pk.challenge || pendingReviewerLogin.challenge),
        rpId: pk.rpId,
        timeout: pk.timeout || 60000,
        userVerification: pk.userVerification || "preferred",
        allowCredentials: Array.isArray(pk.allowCredentials)
          ? pk.allowCredentials.map((item) => ({ type: "public-key", id: b64urlToBuffer(item.id) }))
          : []
      }
    });
    if (!credential || !credential.response) throw new Error("No passkey was returned.");
    const response = credential.response;
    const data = await apiFetch("auth/login/passkey", {
      method: "POST",
      body: {
        challenge: pendingReviewerLogin.challenge,
        credentialId: bufferToB64url(credential.rawId),
        authenticatorData: bufferToB64url(response.authenticatorData),
        clientDataJSON: bufferToB64url(response.clientDataJSON),
        signature: bufferToB64url(response.signature),
        timezone: browserTimeZone()
      }
    });
    pendingReviewerLogin = null;
    await finishSignIn(data, "signin");
  } catch (error) {
    if (error && error.code === "login_expired") {
      setAccountMode("signin");
      setAccountError(error.message || "Your sign-in expired. Sign in again.");
      accEmail.focus();
      return;
    }
    const message = error && error.name === "NotAllowedError"
      ? "Passkey sign-in was cancelled or timed out."
      : (error && error.message) || "Passkey sign-in failed. Try again.";
    setAccountError(message);
  } finally {
    if (button) { button.disabled = false; button.classList.remove("is-loading"); }
  }
}

async function switchPasskeyToEmail(button) {
  if (!pendingReviewerLogin || !pendingReviewerLogin.challenge) return;
  if (button) { button.disabled = true; button.classList.add("is-loading"); }
  try {
    const challenge = pendingReviewerLogin.challenge;
    const data = await apiFetch("auth/login/code/resend", { method: "POST", body: { challenge, timezone: browserTimeZone() } });
    showReviewerCodeStep({ ...data, challenge });
  } catch (error) {
    if (error && error.code === "login_expired") {
      setAccountMode("signin");
      setAccountError(error.message || "This sign-in expired. Sign in again.");
    } else {
      setAccountError((error && error.message) || "Could not send an email code. Try again.");
    }
  } finally {
    if (button) { button.disabled = false; button.classList.remove("is-loading"); }
  }
}

/* ---------- Reviewer passkeys in the account dialog ---------- */
let accountPasskeys = [];
let accountPasskeysBusy = false;

function passkeySectionHTML() {
  const rows = accountPasskeys.length
    ? `<ul class="session-list">${accountPasskeys.map((item) => `<li class="session-item"><div class="session-copy"><strong class="session-device">${escapeHTML(item.label || "Passkey")}</strong><span class="session-meta"><strong>Added:</strong> ${escapeHTML(sessionTimeLabel(item.createdAt))}</span>${item.lastUsedAt ? `<span class="session-meta"><strong>Last used:</strong> ${escapeHTML(sessionTimeLabel(item.lastUsedAt))}</span>` : `<span class="session-meta"><strong>Last used:</strong> Never</span>`}</div><button class="btn btn--light session-end" type="button" data-account-passkey-remove="${escapeHTML(item.id || "")}">Remove</button></li>`).join("")}</ul>`
    : `<p class="social-note">No passkeys yet. After you add one, reviewer sign-in asks for it instead of an email code.</p>`;
  return `<div id="accountPasskeySection" class="builder-extra-block">
    <h4>Passkeys and security keys</h4>
    <p class="social-note">A passkey or security key cannot be phished. Only reviewer accounts can add one.</p>
    ${rows}
    <div class="field">
      <label for="accountPasskeyLabel">Passkey name</label>
      <input id="accountPasskeyLabel" name="passkeyLabel" type="text" maxlength="40" autocomplete="off" placeholder="For example: Work laptop">
    </div>
    <div class="field">
      <label for="accountPasskeyPassword">Reviewer password</label>
      <input id="accountPasskeyPassword" name="passkeyPassword" type="password" maxlength="200" autocomplete="current-password" placeholder="Enter your password">
      <p class="field-hint">Enter your password to add or remove a passkey.</p>
    </div>
    <button class="btn btn--light" type="button" data-account-passkey-add${accountPasskeysBusy ? " disabled" : ""}>${icon("plus")}<span>Add passkey</span></button>
    <p class="builder-tool-status" data-account-passkey-status role="status" aria-live="polite"></p>
  </div>`;
}

function renderAccountPasskeys() {
  const main = document.getElementById("accountSignedInMain");
  let section = document.getElementById("accountPasskeySection");
  if (!main || !currentUser || currentUser.role !== "admin") {
    if (section) section.remove();
    return;
  }
  if (!section) {
    section = document.createElement("div");
    section.id = "accountPasskeySection";
    main.appendChild(section);
  }
  section.outerHTML = passkeySectionHTML();
}

async function refreshAccountPasskeys() {
  if (!currentUser || currentUser.role !== "admin" || !backend.available) {
    accountPasskeys = [];
    renderAccountPasskeys();
    return;
  }
  try {
    const data = await apiFetch("me/passkeys");
    accountPasskeys = Array.isArray(data.passkeys) ? data.passkeys : [];
  } catch (error) {
    if (error.status === 401) return;
    accountPasskeys = [];
  }
  renderAccountPasskeys();
}

async function addAccountPasskey(button) {
  if (accountPasskeysBusy) return;
  if (!navigator.credentials || typeof navigator.credentials.create !== "function") {
    showToast("This browser cannot add a passkey.");
    return;
  }
  const labelInput = document.getElementById("accountPasskeyLabel");
  const passwordInput = document.getElementById("accountPasskeyPassword");
  const label = (labelInput && labelInput.value.trim()) || "Passkey";
  const password = passwordInput ? passwordInput.value : "";
  if (!password) {
    showToast("Enter your reviewer password to add a passkey.");
    if (passwordInput) passwordInput.focus();
    return;
  }
  accountPasskeysBusy = true;
  if (button) { button.disabled = true; button.classList.add("is-loading"); }
  try {
    const options = await apiFetch("me/passkeys/options", { method: "POST", body: {} });
    const pk = options.publicKey || {};
    const credential = await navigator.credentials.create({
      publicKey: {
        challenge: b64urlToBuffer(pk.challenge),
        rp: pk.rp || { name: "TeleForge", id: pk.rpId },
        user: { id: b64urlToBuffer(pk.user && pk.user.id), name: (pk.user && pk.user.name) || (currentUser && currentUser.email) || "reviewer", displayName: (pk.user && pk.user.displayName) || (currentUser && currentUser.name) || "Reviewer" },
        pubKeyCredParams: Array.isArray(pk.pubKeyCredParams) ? pk.pubKeyCredParams : [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
        timeout: pk.timeout || 60000,
        attestation: pk.attestation || "none",
        userVerification: pk.userVerification || "preferred",
        excludeCredentials: Array.isArray(pk.excludeCredentials) ? pk.excludeCredentials.map((item) => ({ type: "public-key", id: b64urlToBuffer(item.id) })) : []
      }
    });
    if (!credential || !credential.response) throw new Error("No passkey was created.");
    const response = credential.response;
    const data = await apiFetch("me/passkeys", {
      method: "POST",
      body: {
        label,
        confirmPassword: password,
        attestationObject: bufferToB64url(response.attestationObject),
        clientDataJSON: bufferToB64url(response.clientDataJSON)
      }
    });
    accountPasskeys = Array.isArray(data.passkeys) ? data.passkeys : accountPasskeys;
    renderAccountPasskeys();
    showToast("Passkey added. Use it the next time you sign in as a reviewer.");
  } catch (error) {
    showToast(error && error.name === "NotAllowedError" ? "Passkey setup was cancelled or timed out." : ((error && error.message) || "Could not add the passkey."));
  } finally {
    accountPasskeysBusy = false;
    const addBtn = document.querySelector("[data-account-passkey-add]");
    if (addBtn) addBtn.disabled = false;
  }
}

async function removeAccountPasskey(id, button) {
  if (!id || accountPasskeysBusy) return;
  const passwordInput = document.getElementById("accountPasskeyPassword");
  const password = passwordInput ? passwordInput.value : "";
  if (!password) {
    showToast("Enter your reviewer password to remove a passkey.");
    if (passwordInput) passwordInput.focus();
    return;
  }
  accountPasskeysBusy = true;
  if (button) { button.disabled = true; button.classList.add("is-loading"); }
  try {
    const data = await apiFetch(`me/passkeys/${encodeURIComponent(id)}`, { method: "DELETE", body: { confirmPassword: password } });
    accountPasskeys = Array.isArray(data.passkeys) ? data.passkeys : accountPasskeys.filter((item) => item.id !== id);
    renderAccountPasskeys();
    showToast("Passkey removed.");
  } catch (error) {
    showToast((error && error.message) || "Could not remove the passkey.");
  } finally {
    accountPasskeysBusy = false;
    const addBtn = document.querySelector("[data-account-passkey-add]");
    if (addBtn) addBtn.disabled = false;
  }
}

window.accountRefreshPasskeys = refreshAccountPasskeys;

function openAccountDialog({ mode = "signin", after = null, lead = "", token = "" } = {}) {
  closeMobileNav();
  if (!backend.available) {
    showToast("Accounts are not available right now. Try again in a moment.");
    return;
  }
  pendingAfterAuth = after || null;
  pendingAccountMode = mode;
  pendingAccountLead = lead || "";
  pendingAccountToken = token || "";
  [libraryDialog, formDialog, adminDialog, aiReviewsDialog, $("#troubleshootDialog"), adminPanelDialog].forEach((dialog) => {
    if (dialog && dialog.open) dialog.close();
  });
  const resetView = mode === "reset" || mode === "invite";
  const showSignedIn = Boolean(currentUser) && !resetView;
  /* The first sign-in check can still be running. Show a skeleton until it answers, so nobody sees the wrong view. */
  const checking = Boolean(backend.available) && !authChecked && !currentUser && !resetView;
  if (accountLoadingView) accountLoadingView.hidden = !checking;
  accountDialog.classList.toggle("is-checking", checking);
  if (checking) accountDialog.setAttribute("aria-busy", "true");
  else accountDialog.removeAttribute("aria-busy");
  if (checking) {
    accountAuthView.hidden = true;
    accountSignedInView.hidden = true;
  } else if (showSignedIn) {
    fillAccountCard();
    accountAuthView.hidden = true;
    accountSignedInView.hidden = false;
    if (accountSignedInMain) accountSignedInMain.hidden = false;
    if (accountPasswordView) accountPasswordView.hidden = true;
    if (accountDeleteView) accountDeleteView.hidden = true;
    if (accountSessionsView) accountSessionsView.hidden = true;
    resetPasswordForm();
    resetDeleteForm();
    setAccountDevicesError("");
    setAccountDevicesSuccess("");
    loadAccountDevices();
    refreshAccountPasskeys();
  } else {
    setAccountMode(mode, token);
    if (!resetView && mode !== "forgot" && mode !== "verify" && mode !== "code") accountLead.textContent = lead || accountLeadFor(mode);
    accountAuthView.hidden = false;
    accountSignedInView.hidden = true;
  }
  accountDialog.setAttribute("aria-labelledby", checking ? "accountLoadingTitle" : showSignedIn ? "accountTitleSignedIn" : "accountTitle");
  openDialog(accountDialog);
  accountDialog.scrollTop = 0;
  if (checking) {
    const closeBtn = $("#accountClose");
    if (closeBtn) closeBtn.focus({ preventScroll: true });
    return;
  }
  if (showSignedIn) $("#accountSignOut").focus({ preventScroll: true });
  else if (mode === "code" && accCode) accCode.focus({ preventScroll: true });
  else if (mode === "invite") accName.focus({ preventScroll: true });
  else if (mode === "reset") accPassword.focus({ preventScroll: true });
  else if (mode === "forgot") accEmail.focus({ preventScroll: true });
  else (accountMode === "signup" ? accName : accEmail).focus({ preventScroll: true });
}

/* The first sign-in check has answered. If the account dialog is waiting on it, show the real view now. */
function refreshAccountDialogCheck() {
  if (!accountDialog || !accountDialog.open) return;
  if (!accountLoadingView || accountLoadingView.hidden) return;
  accountLoadingView.hidden = true;
  accountDialog.classList.remove("is-checking");
  accountDialog.removeAttribute("aria-busy");
  const mode = pendingAccountMode || "signin";
  const resetView = mode === "reset" || mode === "invite";
  if (currentUser && !resetView && backend.available) {
    fillAccountCard();
    accountAuthView.hidden = true;
    accountSignedInView.hidden = false;
    if (accountSignedInMain) accountSignedInMain.hidden = false;
    if (accountPasswordView) accountPasswordView.hidden = true;
    if (accountDeleteView) accountDeleteView.hidden = true;
    if (accountSessionsView) accountSessionsView.hidden = true;
    resetPasswordForm();
    resetDeleteForm();
    setAccountDevicesError("");
    setAccountDevicesSuccess("");
    loadAccountDevices();
    refreshAccountPasskeys();
    accountDialog.setAttribute("aria-labelledby", "accountTitleSignedIn");
    accountDialog.scrollTop = 0;
    const signOutBtn = $("#accountSignOut");
    if (signOutBtn) signOutBtn.focus({ preventScroll: true });
    return;
  }
  setAccountMode(mode, pendingAccountToken || "");
  if (!resetView && mode !== "forgot" && mode !== "verify" && mode !== "code") accountLead.textContent = pendingAccountLead || accountLeadFor(mode);
  accountAuthView.hidden = false;
  accountSignedInView.hidden = true;
  accountDialog.scrollTop = 0;
  let focusEl = accountMode === "signup" ? accName : accEmail;
  if (mode === "invite") focusEl = accName;
  else if (mode === "reset") focusEl = accPassword;
  else if (mode === "forgot") focusEl = accEmail;
  else if (mode === "code") focusEl = accCode;
  if (focusEl) focusEl.focus({ preventScroll: true });
}

function clearResetQuery() {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("reset")) return;
    url.searchParams.delete("reset");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  } catch (error) {
    /* Keep the address as it is. */
  }
}

function clearInviteQuery() {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("invite")) return;
    url.searchParams.delete("invite");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  } catch (error) {
    /* Keep the address as it is. */
  }
}

function clearVerifyQuery() {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("verify")) return;
    url.searchParams.delete("verify");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  } catch (error) {
    /* Keep the address as it is. */
  }
}

/* The verification link signs the user in and clears the token from the address bar. */
async function handleVerifyLink(token) {
  clearVerifyQuery();
  try {
    const data =     await apiFetch("auth/verify", { method: "POST", body: { token, timezone: browserTimeZone() } });
    if (data && data.secondStep === "email") {
      showReviewerCodeStep(data, "Email verified. ");
      return;
    }
    await finishSignIn(data, "verify");
  } catch (error) {
    const message = error.message || "This verification link is invalid or has expired. Sign in and ask for a new link.";
    if (currentUser) {
      showToast(message);
      return;
    }
    openAccountDialog({ mode: "signin" });
    setAccountError(message);
  }
}

async function finishSignIn(data, mode) {
  const guestItems = guestItemsFromStorage();
  let me = data;
  if (guestItems.length && data && data.user) {
    try {
      me = await apiFetch("me/saved/merge", { method: "POST", body: { items: guestItems } });
    } catch (error) {
      me = data;
    }
  }
  clearGuestSaved();
  const next = pendingAfterAuth;
  pendingAfterAuth = null;
  accPassword.value = "";
  if (accPasswordConfirm) accPasswordConfirm.value = "";
  if (accountDialog.open) accountDialog.close();
  currentUser = (me && me.user) || (data && data.user) || null;
  applyMe(me);
  if (!currentUser) return;
  await refreshTelegramTicket(true);
  if (mode === "reset") {
    resetToken = "";
    clearResetQuery();
    showToast("Password updated. You are signed in.");
  } else if (mode === "verify") {
    showToast(`Email verified. Welcome, ${currentUser.name}.`);
  } else if (mode === "invite") {
    inviteToken = "";
    clearInviteQuery();
    showToast(`You are now a reviewer. Welcome, ${currentUser.name}.`);
  } else {
    showToast(mode === "signup" ? `Welcome, ${currentUser.name}. Your account is ready.` : `Welcome back, ${currentUser.name}.`);
  }
  if (typeof next === "function") next();
}

async function handleAccountSubmit(event) {
  event.preventDefault();
  if (accountSubmit.disabled) return;
  const mode = accountMode;
  const email = accEmail.value.trim();
  const password = accPassword.value;
  const fields = {};

  if (mode === "forgot") {
    if (!EMAIL_RE.test(email)) fields.email = "Enter a valid email address.";
    if (Object.keys(fields).length) {
      setAccountError(Object.values(fields)[0], fields);
      accEmail.focus();
      return;
    }
    setAccountError("");
    setAccountSuccess("");
    setAccountBusy(true);
    try {
      const data = await apiFetch("auth/forgot", { method: "POST", body: { email } });
      setAccountSuccess(data.message || "If an account exists for this email, we sent a reset link. Check your inbox and spam folder.");
    } catch (error) {
      setAccountError(error.message || "Could not send the reset email. Try again.", error.fields);
    } finally {
      setAccountBusy(false);
    }
    return;
  }

  if (mode === "code") {
    const challenge = pendingReviewerLogin && pendingReviewerLogin.challenge;
    const code = (accCode ? accCode.value : "").replace(/\D+/g, "");
    if (!challenge) {
      setAccountMode("signin");
      setAccountError("Your sign-in expired. Sign in again to get a new code.");
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      setAccountError("Enter the 6-digit code from your email.", { code: "Enter the 6-digit code." });
      if (accCode) accCode.focus();
      return;
    }
    setAccountError("");
    setAccountBusy(true);
    try {
      const data = await apiFetch("auth/login/code", { method: "POST", body: { challenge, code, timezone: browserTimeZone() } });
      pendingReviewerLogin = null;
      await finishSignIn(data, "signin");
    } catch (error) {
      if (error.code === "login_expired") {
        setAccountMode("signin");
        setAccountError(error.message || "Your sign-in code expired. Sign in again to get a new code.");
        accEmail.focus();
      } else {
        setAccountError(error.message || "That code is not correct. Try again.", error.fields);
      }
    } finally {
      setAccountBusy(false);
    }
    return;
  }

  if (mode === "invite") {
    const inviteName = accName.value.trim();
    if (inviteName.length < 2) fields.name = "Enter your name.";
    if (password.length < 8) fields.password = "Use a password of at least 8 characters.";
    else if (password.length > 200) fields.password = "Keep your password to 200 characters or fewer.";
    if (!fields.password && accPasswordConfirm.value !== password) fields.confirm = "The two passwords do not match.";
    if (Object.keys(fields).length) {
      setAccountError(Object.values(fields)[0], fields);
      ({ name: accName, confirm: accPasswordConfirm, password: accPassword }[Object.keys(fields)[0]]).focus();
      return;
    }
    setAccountError("");
    setAccountBusy(true);
    try {
      const data = await apiFetch("auth/invite/accept", { method: "POST", body: { token: inviteToken, name: inviteName, password, timezone: browserTimeZone() } });
      if (data && data.secondStep === "email") {
        inviteToken = "";
        clearInviteQuery();
        accPassword.value = "";
        if (accPasswordConfirm) accPasswordConfirm.value = "";
        showReviewerCodeStep(data, "Your reviewer account is ready. ");
        return;
      }
      await finishSignIn(data, "invite");
    } catch (error) {
      setAccountError(error.message || "Could not use this invite. Ask a reviewer for a new link.", error.fields);
    } finally {
      setAccountBusy(false);
    }
    return;
  }

  if (mode === "reset") {
    if (password.length < 8) fields.password = "Use a password of at least 8 characters.";
    else if (password.length > 200) fields.password = "Keep your password to 200 characters or fewer.";
    if (!fields.password && accPasswordConfirm.value !== password) fields.confirm = "The two passwords do not match.";
    if (Object.keys(fields).length) {
      setAccountError(Object.values(fields)[0], fields);
      (fields.confirm ? accPasswordConfirm : accPassword).focus();
      return;
    }
    setAccountError("");
    setAccountBusy(true);
    try {
      const data = await apiFetch("auth/reset", { method: "POST", body: { token: resetToken, password, timezone: browserTimeZone() } });
      if (data && data.secondStep === "email") {
        resetToken = "";
        clearResetQuery();
        accPassword.value = "";
        if (accPasswordConfirm) accPasswordConfirm.value = "";
        showReviewerCodeStep(data);
        return;
      }
      await finishSignIn(data, "reset");
    } catch (error) {
      setAccountError(error.message || "Could not set your new password. Try again.", error.fields);
    } finally {
      setAccountBusy(false);
    }
    return;
  }

  const signup = mode === "signup";
  const name = accName.value.trim();
  if (signup && name.length < 2) fields.name = "Enter your name.";
  if (!EMAIL_RE.test(email)) fields.email = "Enter a valid email address.";
  if (password.length < 8) fields.password = "Use a password of at least 8 characters.";
  if (Object.keys(fields).length) {
    setAccountError(Object.values(fields)[0], fields);
    const firstKey = Object.keys(fields)[0];
    ({ name: accName, email: accEmail, password: accPassword }[firstKey]).focus();
    return;
  }
  setAccountError("");
  setAccountBusy(true);
  try {
    const data = await apiFetch(signup ? "auth/register" : "auth/login", { method: "POST", body: { name, email, password, timezone: browserTimeZone() } });
    if (signup && data && data.verificationRequired) {
      accPassword.value = "";
      if (accPasswordConfirm) accPasswordConfirm.value = "";
      showVerifyView(data.email || email);
      return;
    }
    if (!signup && data && data.secondStep === "passkey") {
      accPassword.value = "";
      if (accPasswordConfirm) accPasswordConfirm.value = "";
      showReviewerPasskeyStep(data);
      return;
    }
    if (!signup && data && data.secondStep === "email") {
      accPassword.value = "";
      if (accPasswordConfirm) accPasswordConfirm.value = "";
      showReviewerCodeStep(data);
      return;
    }
    await finishSignIn(data, accountMode);
  } catch (error) {
    setAccountError(error.message || "Could not sign you in. Try again.", error.fields);
    if (!signup && error.code === "email_unverified" && accountVerifyRow) accountVerifyRow.hidden = false;
  } finally {
    setAccountBusy(false);
  }
}

async function signOutOtherDevices() {
  const btn = accountSignOutOthersBtn;
  if (btn && btn.disabled) return;
  if (btn) {
    btn.disabled = true;
    btn.classList.add("is-loading");
    btn.setAttribute("aria-busy", "true");
    btn.textContent = "Signing out other devices…";
  }
  try {
    const data = await apiFetch("auth/sessions/end-others", { method: "POST" });
    applyMe(data);
    showToast(data.message || "Other devices were signed out");
    if (accountSessionsView && !accountSessionsView.hidden) loadAccountSessions();
    if (accountDialog && accountDialog.open && accountSignedInMain && !accountSignedInMain.hidden) loadAccountDevices({ quiet: true });
  } catch (error) {
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not sign out other devices. Try again.");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove("is-loading");
      btn.removeAttribute("aria-busy");
      btn.textContent = "Sign out of other devices";
    }
  }
}

async function signOutAccount() {
  const btn = $("#accountSignOut");
  if (btn && btn.disabled) return;
  if (btn) {
    btn.disabled = true;
    btn.classList.add("is-loading");
    btn.setAttribute("aria-busy", "true");
    btn.textContent = "Signing out…";
  }
  try {
    await apiFetch("auth/logout", { method: "POST" });
  } catch (error) {
    /* Local state still clears, so the device stops showing account data. */
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove("is-loading");
      btn.removeAttribute("aria-busy");
      btn.textContent = "Sign out";
    }
  }
  clearSignedInState();
  showToast("Signed out");
}

/* ---------- Notifications ---------- */
const NOTIFY_ICONS = { review: "shield", submission: "list", listing: "grid", security: "lock", telegram: "send", account: "user", showcase: "sparkles", update: "bell", report: "bell" };

function updateNotificationsUI() {
  const signedIn = Boolean(currentUser) && backend.available;
  if (notifyBtn) {
    notifyBtn.hidden = !signedIn;
    if (signedIn) {
      const unread = Math.max(0, Number(notificationsUnread) || 0);
      const label = unread ? `${unread} unread notification${unread === 1 ? "" : "s"}` : "No unread notifications";
      notifyBtn.setAttribute("aria-label", `Notifications, ${label}`);
      notifyBtn.classList.toggle("has-unread", unread > 0);
      if (notifyBadge) {
        notifyBadge.hidden = unread === 0;
        notifyBadge.textContent = unread > 99 ? "99+" : String(unread);
      }
    }
  }
  if (mobileNotifyBtn) {
    mobileNotifyBtn.hidden = !signedIn;
    if (mobileNotifyLabel) mobileNotifyLabel.textContent = signedIn && notificationsUnread > 0 ? `Notifications (${notificationsUnread} unread)` : "Notifications";
  }
}

function setNotificationsUnread(count) {
  notificationsUnread = Math.max(0, Number(count) || 0);
  updateNotificationsUI();
}

function renderNotifications() {
  if (!notifyList) return;
  if (notifyCount) {
    notifyCount.textContent = notificationsLoading
      ? "Loading…"
      : notificationsError
        ? "Could not load notifications"
        : notifications.length === 0
          ? "No notifications yet"
          : `${notificationsUnread > 0 ? `${notificationsUnread} unread · ` : ""}Showing ${notifications.length} of ${notificationsTotal}`;
  }
  if (notifyReadAll) {
    notifyReadAll.hidden = notificationsLoading || Boolean(notificationsError) || notificationsUnread === 0;
    notifyReadAll.disabled = notificationsBusy;
    notifyReadAll.classList.toggle("is-loading", notificationsBusy);
  }
  if (notificationsLoading) {
    notifyList.innerHTML = Array.from({ length: 3 }, () => `
      <li class="notify-item notify-item--skeleton" aria-hidden="true">
        <span class="skeleton skeleton-avatar"></span>
        <div class="notify-copy"><span class="skeleton skeleton-line skeleton-line--65"></span><span class="skeleton skeleton-line skeleton-line--85 skeleton-row"></span></div>
      </li>`).join("") + `<li class="sr-only" role="status">Loading notifications…</li>`;
    return;
  }
  if (notificationsError) {
    notifyList.innerHTML = `
      <li class="notify-empty notify-empty--error" role="alert">
        <span class="notify-empty-icon" aria-hidden="true">${icon("bell")}</span>
        <strong>Could not load your notifications</strong>
        <p>${escapeHTML(notificationsError)}</p>
        <button class="btn btn--light" type="button" data-notify-retry>${icon("loop")}<span>Try again</span></button>
      </li>`;
    return;
  }
  if (!notifications.length) {
    notifyList.innerHTML = `
      <li class="notify-empty">
        <span class="notify-empty-icon" aria-hidden="true">${icon("bell")}</span>
        <strong>Nothing new yet</strong>
        <p>When a reviewer answers your submission, your password changes, a listing you saved is updated or removed, or a Telegram account links, a note appears here.</p>
      </li>`;
    return;
  }
  notifyList.innerHTML = notifications.map((item) => {
    const unread = !item.read;
    const title = escapeHTML(item.title || "Update");
    return `
      <li class="notify-item${unread ? " is-unread" : ""}">
        <button class="notify-open" type="button" data-notification-open="${escapeHTML(item.id)}"${unread ? ` aria-label="${title} (unread)"` : ""}>
          <span class="notify-icon" aria-hidden="true">${icon(NOTIFY_ICONS[item.kind] || "bell")}</span>
          <span class="notify-copy">
            <strong>${title}</strong>
            ${item.body ? `<span class="notify-body">${escapeHTML(item.body)}</span>` : ""}
            <span class="notify-time">${unread ? `<i class="notify-dot" aria-hidden="true"></i>` : ""}${escapeHTML(formatRelative(item.createdAt))}${item.href ? " · Open" : ""}</span>
          </span>
        </button>
      </li>`;
  }).join("");
}

async function loadNotifications() {
  if (!backend.available || !currentUser) return;
  notificationsLoading = true;
  notificationsError = "";
  renderNotifications();
  try {
    const data = await apiFetch("me/notifications");
    notifications = Array.isArray(data.notifications) ? data.notifications : [];
    notificationsTotal = Number(data.total) || notifications.length;
    setNotificationsUnread(Number(data.unread) || 0);
  } catch (error) {
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    notificationsError = error.message || "The TeleForge server did not answer. Check your connection, then try again.";
  } finally {
    notificationsLoading = false;
    renderNotifications();
  }
}

function openNotificationsDialog() {
  closeMobileNav();
  if (!backend.available || !currentUser) {
    openAccountDialog({ mode: "signin", lead: "Sign in to see your notifications." });
    return;
  }
  [libraryDialog, formDialog, adminDialog, aiReviewsDialog, accountDialog, $("#troubleshootDialog"), adminPanelDialog].forEach((dialog) => {
    if (dialog && dialog.open) dialog.close();
  });
  notifications = [];
  notificationsTotal = 0;
  notificationsError = "";
  openDialog(notificationsDialog);
  notificationsDialog.scrollTop = 0;
  loadNotifications();
}

async function markNotificationRead(id) {
  const item = notifications.find((row) => row.id === id);
  if (!item || item.read) return;
  item.read = true;
  setNotificationsUnread(notificationsUnread - 1);
  renderNotifications();
  try {
    const data = await apiFetch(`me/notifications/${encodeURIComponent(id)}/read`, { method: "POST" });
    if (typeof data.unread === "number") setNotificationsUnread(data.unread);
  } catch (error) {
    if (error.status === 401) handleSessionLost();
    /* A failed mark-read does not block the link. The count catches up on the next refresh. */
  }
}

function followNotificationHref(href) {
  if (!href) return;
  if (href === "#library") {
    openLibraryDialog();
    return;
  }
  if (href === "#account") {
    openAccountDialog();
    return;
  }
  if (href === "#admin") {
    openAdminDialog();
    return;
  }
  if (href === "#troubleshoot") {
    openTroubleshootDialog();
    return;
  }
  const panelTab = /^#admin-panel-(reports|community)$/.exec(href);
  if (panelTab) {
    openAdminPanelDialog().then(() => {
      if (!adminPanelDialog || !adminPanelDialog.open) return;
      adminPanelTab = panelTab[1];
      renderAdminPanel();
      const tab = adminPanelDialog.querySelector(`#adminPanelTabs [data-panel-tab="${adminPanelTab}"]`);
      if (tab) tab.focus({ preventScroll: true });
      adminPanelDialog.scrollTop = 0;
    });
    return;
  }
  if (window.location.hash === href) {
    if (href.startsWith("#/extension/")) route();
    else {
      const target = document.getElementById(href.slice(1));
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    return;
  }
  window.location.hash = href.slice(1);
}

async function openNotification(id) {
  const item = notifications.find((row) => row.id === id);
  if (!item) return;
  if (!item.read) await markNotificationRead(id);
  if (!currentUser) return;
  if (notificationsDialog.open) notificationsDialog.close();
  followNotificationHref(item.href);
}

async function markAllNotificationsRead() {
  if (notificationsBusy || notificationsUnread === 0) return;
  notificationsBusy = true;
  renderNotifications();
  try {
    await apiFetch("me/notifications/read-all", { method: "POST" });
    notifications = notifications.map((item) => ({ ...item, read: true }));
    setNotificationsUnread(0);
    showToast("All notifications marked as read");
  } catch (error) {
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    showToast(error.message || "Could not mark notifications as read. Try again.");
  } finally {
    notificationsBusy = false;
    renderNotifications();
  }
}

/* ---------- My extensions tabs and developer statistics ---------- */
const STATS_RANGE_OPTIONS = [7, 30];
const LIBRARY_TITLE_SAVED = "Saved for <em>your chats.</em>";
const LIBRARY_LEAD_STATS = "Views and Add presses for the listings you published. Pick a listing and a time range.";

function setLibraryTab(tab = "saved", { focus = false } = {}) {
  libraryTab = tab === "stats" ? "stats" : "saved";
  const onStats = libraryTab === "stats";
  if (libraryPanelSaved) libraryPanelSaved.hidden = onStats;
  if (libraryPanelStats) libraryPanelStats.hidden = !onStats;
  libraryTabButtons.forEach((button) => {
    const active = (button.dataset.libraryTab === "stats") === onStats;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
    if (active && focus) button.focus({ preventScroll: true });
  });
  if (libraryTitleEl) libraryTitleEl.innerHTML = onStats ? "Numbers for <em>your listings.</em>" : LIBRARY_TITLE_SAVED;
  if (onStats) {
    if (libraryLead) libraryLead.textContent = LIBRARY_LEAD_STATS;
    ensureStatsLoaded();
  } else {
    renderLibrary();
  }
  if (libraryDialog) libraryDialog.scrollTop = 0;
}

function dayLabel(isoDate, { long = false } = {}) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return String(isoDate || "");
  return date.toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC", ...(long ? { year: "numeric" } : {}) });
}

function formatStatNumber(value) {
  return Math.max(0, Number(value) || 0).toLocaleString("en-US");
}

function statsRangeData(listing) {
  const days = Array.isArray(listing.daily) ? listing.daily.slice(-statsRange) : [];
  return {
    days,
    views: days.reduce((sum, day) => sum + (Number(day.views) || 0), 0),
    adds: days.reduce((sum, day) => sum + (Number(day.adds) || 0), 0)
  };
}

function statsLoadingHTML() {
  return `
    <div class="stats-skeleton" aria-hidden="true">
      <span class="skeleton skeleton-line skeleton-line--35"></span>
      <div class="stats-cards">${Array.from({ length: 4 }, () => `<div class="stat-card"><span class="skeleton skeleton-line skeleton-line--45"></span><span class="skeleton skeleton-line skeleton-line--65 skeleton-row"></span><span class="skeleton skeleton-line skeleton-line--85"></span></div>`).join("")}</div>
      <span class="skeleton skeleton-line skeleton-line--25"></span>
      <span class="skeleton skeleton-chart"></span>
    </div>
    <p class="sr-only" role="status">Loading statistics…</p>`;
}

function renderStats() {
  if (!statsContent) return;
  if (!backend.available) {
    statsContent.innerHTML = `
      <div class="stats-empty">
        <span class="stats-empty-icon" aria-hidden="true">${icon("chart")}</span>
        <strong>Statistics need the TeleForge server</strong>
        <p>This copy has no server, so it cannot record views or Add presses.</p>
      </div>`;
    return;
  }
  if (!currentUser) {
    statsContent.innerHTML = `
      <div class="stats-empty">
        <span class="stats-empty-icon" aria-hidden="true">${icon("chart")}</span>
        <strong>Sign in to see your statistics</strong>
        <p>Statistics are for builders. Sign in to see numbers for listings you published.</p>
        <button class="btn btn--primary" type="button" data-open-stats-signin>Sign in</button>
      </div>`;
    return;
  }
  if (statsLoading) {
    statsContent.innerHTML = statsLoadingHTML();
    return;
  }
  if (statsError) {
    statsContent.innerHTML = `
      <div class="stats-empty stats-empty--error" role="alert">
        <span class="stats-empty-icon" aria-hidden="true">${icon("chart")}</span>
        <strong>Could not load your statistics</strong>
        <p>${escapeHTML(statsError)}</p>
        <button class="btn btn--light" type="button" data-stats-retry>${icon("loop")}<span>Try again</span></button>
      </div>`;
    return;
  }
  if (!statsListings.length) {
    statsContent.innerHTML = `
      <div class="stats-empty">
        <span class="stats-empty-icon" aria-hidden="true">${icon("chart")}</span>
        <strong>No live listings yet</strong>
        <p>Statistics appear here after a reviewer approves one of your submissions. You can follow the review under Saved &amp; submissions.</p>
        <button class="btn btn--primary" type="button" data-show-submissions>${icon("list")}<span>View your submissions</span></button>
      </div>`;
    return;
  }
  const listing = statsListings.find((item) => item.id === statsSelectedId) || statsListings[0];
  statsSelectedId = listing.id;
  const { days, views, adds } = statsRangeData(listing);
  const connectsInRange = days.reduce((sum, day) => sum + (Number(day.connects) || 0), 0);
  const max = Math.max(1, ...days.map((day) => Math.max(Number(day.views) || 0, Number(day.adds) || 0, Number(day.connects) || 0)));
  const columns = days.map((day) => {
    const dayViews = Math.max(0, Number(day.views) || 0);
    const dayAdds = Math.max(0, Number(day.adds) || 0);
    const dayConnects = Math.max(0, Number(day.connects) || 0);
    const label = dayLabel(day.date);
    return `
      <li class="stats-col">
        <span class="stats-bars" aria-hidden="true">
          <span class="stats-bar stats-bar--views" data-bar-height="${Math.round((dayViews / max) * 100)}"></span>
          <span class="stats-bar stats-bar--adds" data-bar-height="${Math.round((dayAdds / max) * 100)}"></span>
          <span class="stats-bar stats-bar--connects" data-bar-height="${Math.round((dayConnects / max) * 100)}"></span>
        </span>
        <span class="stats-day" aria-hidden="true">${escapeHTML(label)}</span>
        <span class="sr-only">${escapeHTML(label)}: ${dayViews} view${dayViews === 1 ? "" : "s"}, ${dayAdds} add${dayAdds === 1 ? "" : "s"}, ${dayConnects} connect${dayConnects === 1 ? "" : "s"}</span>
      </li>`;
  }).join("");
  const rows = days.slice().reverse().map((day) => `
    <tr><th scope="row">${escapeHTML(dayLabel(day.date))}</th><td>${formatStatNumber(day.views)}</td><td>${formatStatNumber(day.adds)}</td><td>${formatStatNumber(day.connects)}</td></tr>`).join("");
  const liveSince = listing.publishedAt ? dayLabel(String(listing.publishedAt).slice(0, 10), { long: true }) : "";
  const picker = statsListings.length > 1
    ? `<label for="statsListing">Listing</label>
       <select id="statsListing" data-stats-listing>
         ${statsListings.map((item) => `<option value="${escapeHTML(item.id)}"${item.id === listing.id ? " selected" : ""}>${escapeHTML(item.name)}</option>`).join("")}
       </select>`
    : `<span class="stats-picker-label">Listing</span>
       <strong class="stats-single-name">${escapeHTML(listing.name)}</strong>`;
  statsContent.innerHTML = `
    <div class="stats-head">
      <div class="stats-picker">${picker}</div>
      <div class="stats-range" role="group" aria-label="Time range">
        ${STATS_RANGE_OPTIONS.map((value) => `<button class="stats-range-btn${value === statsRange ? " is-active" : ""}" type="button" data-stats-range="${value}" aria-pressed="${value === statsRange}">${value} days</button>`).join("")}
      </div>
    </div>
    <div class="stats-meta">
      <span>${icon("clock")}${liveSince ? `Live since ${escapeHTML(liveSince)}` : "Live now"}</span>
      <span class="stats-meta-links">
        <a class="mini-link" href="/api/me/stats.csv" download>${icon("download")}Download CSV</a>
        <a class="mini-link" href="#/extension/${escapeHTML(listing.id)}" data-close-library>View in store ${icon("arrow-up-right")}</a>
      </span>
    </div>
    <div class="stats-cards">
      <div class="stat-card">
        <span class="stat-card-label">Detail views</span>
        <strong class="stat-card-value" data-stat="views-range">${formatStatNumber(views)}</strong>
        <span class="stat-card-sub">Last ${statsRange} days · All time ${formatStatNumber(listing.totals.views)}</span>
      </div>
      <div class="stat-card">
        <span class="stat-card-label">Add presses</span>
        <strong class="stat-card-value" data-stat="adds-range">${formatStatNumber(adds)}</strong>
        <span class="stat-card-sub">Last ${statsRange} days · All time ${formatStatNumber(listing.totals.adds)}</span>
      </div>
      <div class="stat-card">
        <span class="stat-card-label">Telegram connects</span>
        <strong class="stat-card-value" data-stat="connects">${formatStatNumber(listing.totals.connects)}</strong>
        <span class="stat-card-sub">Last ${statsRange} days ${formatStatNumber(connectsInRange)} · All time ${formatStatNumber(listing.totals.connects)} · ${formatStatNumber(listing.current.connected)} connected now</span>
      </div>
      <div class="stat-card">
        <span class="stat-card-label">Saved by accounts</span>
        <strong class="stat-card-value" data-stat="saved">${formatStatNumber(listing.current.saved)}</strong>
        <span class="stat-card-sub">Right now · guests are not counted</span>
      </div>
    </div>
    <div class="stats-chart-card">
      <div class="stats-chart-head">
        <h3>Daily activity</h3>
        <span class="stats-legend"><i class="stats-legend-dot stats-legend-dot--views" aria-hidden="true"></i>Views <i class="stats-legend-dot stats-legend-dot--adds" aria-hidden="true"></i>Adds <i class="stats-legend-dot stats-legend-dot--connects" aria-hidden="true"></i>Connects</span>
      </div>
      <ol class="stats-chart" aria-label="Daily views, adds, and connects for the last ${statsRange} days">
        ${columns}
      </ol>
      ${statsRange > 7 ? '<p class="stats-scroll-hint">The newest day is on the right. Scroll sideways inside the chart for older days.</p>' : ""}
      <details class="stats-table">
        <summary>Show daily numbers</summary>
        <div class="stats-table-wrap">
          <table>
            <thead><tr><th scope="col">Day</th><th scope="col">Views</th><th scope="col">Adds</th><th scope="col">Connects</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </details>
    </div>
    <p class="stats-note">${icon("bell")}<span>Views count detail pages opened in a browser, and Add presses count presses of Add. This site records both from browser pings, so repeat visits, bots, or blocked scripts can change them. They are not verified installs. Telegram connects count linked accounts that started this listing through the bot or Mini App. Daily history keeps 30 days.</span></p>`;
  applyBarSizes(statsContent);
  const chart = statsContent.querySelector(".stats-chart");
  if (chart && statsRange > 7) chart.scrollLeft = chart.scrollWidth;
}

async function loadStats(force = false) {
  if (!backend.available || !currentUser) {
    renderStats();
    return;
  }
  if (statsLoaded && !force) {
    renderStats();
    return;
  }
  const token = (statsLoadToken += 1);
  statsLoading = true;
  statsError = "";
  renderStats();
  try {
    const data = await apiFetch("me/stats");
    if (token !== statsLoadToken) return;
    statsListings = Array.isArray(data.listings) ? data.listings : [];
    if (!statsListings.some((item) => item.id === statsSelectedId)) statsSelectedId = statsListings.length ? statsListings[0].id : "";
    statsLoaded = true;
  } catch (error) {
    if (token !== statsLoadToken) return;
    if (error.status === 401) {
      handleSessionLost();
      return;
    }
    statsError = error.message || "The TeleForge server did not answer. Check your connection, then try again.";
  } finally {
    if (token === statsLoadToken) {
      statsLoading = false;
      renderStats();
    }
  }
}

function ensureStatsLoaded() {
  if (!backend.available) {
    renderStats();
    return;
  }
  if (!currentUser) {
    statsListings = [];
    statsLoaded = false;
    renderStats();
    return;
  }
  loadStats(false);
}

function wireLibraryExtras() {
  libraryTabButtons.forEach((button) => {
    button.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      setLibraryTab(libraryTab === "stats" ? "saved" : "stats", { focus: true });
    });
  });
  if (statsContent) {
    statsContent.addEventListener("change", (event) => {
      const select = event.target instanceof Element ? event.target.closest("[data-stats-listing]") : null;
      if (!select) return;
      statsSelectedId = select.value;
      renderStats();
    });
  }
}
