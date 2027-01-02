/* =========================================================
   TeleForge — community features
   Reviews, builder pages, collections, compare, feedback,
   questions and answers, release notes, multi-connect,
   analytics CSV, and admin listing reports.
   Loaded after features.js. Adds new views and panels and
   keeps the existing storefront scripts untouched.
   ========================================================= */
(function () {
  "use strict";

  const COMPARE_KEY = "telestore:compare:v1";
  const socialState = {
    compare: new Set(readCompare()),
    multiPick: new Set(),
    multiBusy: false,
    collections: [],
    me: null,
    loadingLibrary: false,
    detailToken: 0,
    builderQuestionsToken: 0
  };

  /* ---------- Small helpers ---------- */
  function readCompare() {
    try {
      const raw = JSON.parse(window.localStorage.getItem(COMPARE_KEY) || "[]");
      return Array.isArray(raw) ? raw.filter((id) => typeof id === "string").slice(0, 3) : [];
    } catch (error) {
      return [];
    }
  }

  function writeCompare() {
    try {
      window.localStorage.setItem(COMPARE_KEY, JSON.stringify(Array.from(socialState.compare).slice(0, 3)));
    } catch (error) {
      /* Compare still works for this visit. */
    }
  }

  function extById(id) {
    return EXTENSIONS.find((item) => item.id === id) || null;
  }

  function shareURL(shareId) {
    return `${window.location.origin}/collection/${encodeURIComponent(shareId)}`;
  }

  function realPathURL(kind, id) {
    return `${window.location.origin}/${kind}/${encodeURIComponent(id)}`;
  }

  function toast(message) {
    if (typeof showToast === "function") showToast(message);
  }

  async function refreshPublishedSoon() {
    if (typeof loadPublished === "function") {
      try { await loadPublished(); } catch (error) { /* The current list stays. */ }
    }
  }

  /* ---------- Detail page: reviews, feedback, questions, releases ---------- */
  function injectDetailExtras(ext) {
    const side = detailView.querySelector(".detail-side .fact-list");
    if (side && ext.owner && ext.owner.id && !side.querySelector("[data-social-builder-link]")) {
      const row = document.createElement("div");
      row.setAttribute("data-social-builder-link", "");
      row.innerHTML = `<dt>Builder</dt><dd><a class="text-link" href="#/builder/${encodeURIComponent(ext.owner.id)}">${escapeHTML(ext.owner.name)}</a></dd>`;
      side.appendChild(row);
    }
    if (side && ext.verified && !side.querySelector("[data-social-verified-row]")) {
      const row = document.createElement("div");
      row.setAttribute("data-social-verified-row", "");
      const botName = ext.botVerified && ext.botVerified.username ? `@${ext.botVerified.username}` : "the bot";
      row.innerHTML = `<dt>Bot owner</dt><dd><span class="verified-badge">${icon("check")} Verified: controls ${escapeHTML(botName)}</span></dd>`;
      side.appendChild(row);
    }
    const actions = detailView.querySelector(".detail-actions");
    if (actions && !actions.querySelector("[data-social-compare-toggle]")) {
      const inList = socialState.compare.has(ext.id);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn btn--light";
      button.setAttribute("data-social-compare-toggle", ext.id);
      button.setAttribute("aria-pressed", String(inList));
      button.innerHTML = `${icon("grid")}<span>${inList ? "In compare" : "Compare"}</span>`;
      actions.appendChild(button);
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "btn btn--light";
      copy.setAttribute("data-social-copy-url", realPathURL("extension", ext.id));
      copy.innerHTML = `${icon("copy")}<span>Copy link</span>`;
      actions.appendChild(copy);
      const link = document.createElement("a");
      link.className = "mini-link social-compare-link";
      link.href = "#/compare";
      link.innerHTML = `Compare list <span data-social-compare-count>${socialState.compare.size}</span>`;
      actions.appendChild(link);
    }
  }

  function updateCompareCount() {
    document.querySelectorAll("[data-social-compare-count]").forEach((node) => {
      node.textContent = String(socialState.compare.size);
    });
  }

  function releasesBlockHTML(ext) {
    const releases = Array.isArray(ext.releases) ? ext.releases : [];
    if (ext.community && releases.length) {
      return `
        <section class="detail-block social-releases" id="socialChangelog" aria-labelledby="socialChangelogTitle">
          <h2 id="socialChangelogTitle">Changelog</h2>
          <p class="social-note">Release notes posted by the builder.</p>
          <div class="release-list">
            ${releases.map((release, index) => `
              <article class="release-card">
                <header class="release-card-head">
                  <strong>v${escapeHTML(release.version)}</strong>
                  <span>${escapeHTML(release.title)}</span>
                  ${index === 0 ? `<span class="badge badge--new"><i aria-hidden="true"></i>Latest</span>` : ""}
                </header>
                <p>${escapeHTML(release.notes)}</p>
                <span class="release-card-meta">${escapeHTML(release.by || "Builder")} · ${escapeHTML(publishedDateLabel(release.publishedAt))}</span>
              </article>`).join("")}
          </div>
        </section>`;
    }
    return "";
  }

  window.renderSocialDetail = function (ext) {
    if (!ext || !ext.id) return;
    const mount = detailView.querySelector("[data-social-detail]");
    if (!mount) return;
    const token = (socialState.detailToken += 1);
    const name = escapeHTML(ext.name);
    mount.innerHTML = `
      ${releasesBlockHTML(ext)}
      <section class="detail-block social-reviews" aria-labelledby="socialReviewsTitle">
        <h2 id="socialReviewsTitle">Community reviews</h2>
        <div data-social-reviews-box="${escapeHTML(ext.id)}">
          <p class="social-note">Loading reviews…</p>
        </div>
      </section>
      <section class="detail-block social-feedback" aria-labelledby="socialFeedbackTitle">
        <h2 id="socialFeedbackTitle">Does it still work?</h2>
        <p class="social-note">Tell other visitors if ${name} works for you, or report a dead link or a bot that does not answer.</p>
        <div data-social-feedback-box="${escapeHTML(ext.id)}">
          <p class="social-note">Loading votes…</p>
        </div>
      </section>
      <section class="detail-block social-qa" aria-labelledby="socialQaTitle">
        <h2 id="socialQaTitle">Questions and answers</h2>
        <div data-social-qa-box="${escapeHTML(ext.id)}">
          <p class="social-note">Loading questions…</p>
        </div>
      </section>`;
    injectDetailExtras(ext);
    updateCompareCount();
    loadSocialReviews(ext, token);
    loadSocialFeedback(ext, token);
    loadSocialQuestions(ext, token);
  };

  /* ----- Reviews ----- */
  function reviewsHTML(extId, data) {
    const ext = extById(extId);
    const name = escapeHTML(ext ? ext.name : "this extension");
    const reviews = Array.isArray(data.reviews) ? data.reviews : [];
    const count = Number(data.count) || 0;
    const average = Number(data.average) || 0;
    const summary = count
      ? `<div class="reviews-summary">
          <strong class="reviews-score">${average.toFixed(1)}</strong>
          <div>${starsHTML(average)}<small>${count} review${count === 1 ? "" : "s"} from TeleForge users</small></div>
        </div>`
      : `<p class="social-note">No reviews from TeleForge users yet. Connect ${name} in Telegram and add the first one.</p>`;
    const list = reviews.length
      ? `<div class="review-list social-review-list">${reviews.map((review) => `
          <article class="review-card">
            ${starsHTML(Number(review.rating) || 0)}
            <p>“${escapeHTML(review.text || "Rated without a comment.")}”</p>
            <div class="review-author">
              <span class="avatar review-initial a1" aria-hidden="true">${escapeHTML(String(review.author || "?").charAt(0).toUpperCase())}</span>
              <div><strong>${escapeHTML(review.author || "Telegram user")}</strong><span>${escapeHTML(formatRelative(review.updatedAt || review.createdAt))}</span></div>
              ${review.id ? `<button class="mini-link social-report-btn" type="button" data-social-report="review" data-social-report-id="${escapeHTML(review.id)}" data-social-report-ext="${escapeHTML(extId)}">Report</button>` : ""}
            </div>
          </article>`).join("")}</div>`
      : "";
    let form = "";
    if (!backend.available) {
      form = `<p class="social-note">Reviews need the TeleForge server.</p>`;
    } else if (!currentUser) {
      form = `<p class="social-note"><button class="text-link" type="button" data-social-signin>Sign in</button> and connect ${name} in Telegram to rate it.</p>`;
    } else if (!telegramConnected.has(extId)) {
      form = `<p class="social-note">Connect ${name} in Telegram first. Press <strong>Add</strong> above, then come back here to rate it.</p>`;
    } else {
      form = `
        <form class="review-form" data-social-review-form="${escapeHTML(extId)}" novalidate>
          <div class="field">
            <label for="socialReviewRating">Your rating</label>
            <select id="socialReviewRating" data-social-review-rating>
              <option value="5">5 stars — great</option>
              <option value="4">4 stars — good</option>
              <option value="3">3 stars — okay</option>
              <option value="2">2 stars — weak</option>
              <option value="1">1 star — not working for me</option>
            </select>
          </div>
          <div class="field">
            <label for="socialReviewText">Your review (optional)</label>
            <textarea id="socialReviewText" data-social-review-text rows="3" maxlength="500" placeholder="What helped you? What did not?"></textarea>
          </div>
          <button class="btn btn--primary" type="submit">Post review</button>
        </form>`;
    }
    return `${summary}${list}${form}`;
  }

  async function loadSocialReviews(ext, token) {
    const box = detailView.querySelector("[data-social-reviews-box]");
    if (!box) return;
    if (!backend.available) {
      box.innerHTML = `<p class="social-note">Reviews need the TeleForge server.</p>`;
      return;
    }
    try {
      const data = await apiFetch(`extensions/${encodeURIComponent(ext.id)}/reviews`);
      if (token !== socialState.detailToken) return;
      box.innerHTML = reviewsHTML(ext.id, data);
    } catch (error) {
      if (token !== socialState.detailToken) return;
      box.innerHTML = `<p class="social-note" role="alert">Could not load reviews. ${escapeHTML(error.message || "")}</p>`;
    }
  }

  /* ----- "Still works" votes and broken-link reports ----- */
  function feedbackHTML(data) {
    const works = Number(data.works) || 0;
    const broken = Number(data.broken) || 0;
    const recent = Array.isArray(data.recentBroken) ? data.recentBroken : [];
    return `
      <p class="feedback-count">${works} ${works === 1 ? "visitor says" : "visitors say"} it still works · ${broken} ${broken === 1 ? "report" : "reports"} a problem</p>
      <div class="feedback-actions">
        <button class="btn btn--light" type="button" data-social-feedback="works">${icon("check")}<span>Still works</span></button>
        <div class="field feedback-note-field">
          <label for="socialFeedbackNote">What is wrong? (shown to a reviewer)</label>
          <input id="socialFeedbackNote" data-social-feedback-note type="text" maxlength="300" placeholder="e.g. The bot link shows “user not found”.">
        </div>
        <button class="btn btn--light" type="button" data-social-feedback="broken">${icon("bell")}<span>Report a problem</span></button>
      </div>
      ${recent.length ? `<ul class="feedback-notes">${recent.map((item) => `<li>${escapeHTML(item.note || "Problem reported.")} <span>${escapeHTML(formatRelative(item.createdAt))}</span></li>`).join("")}</ul>` : ""}`;
  }

  async function loadSocialFeedback(ext, token) {
    const box = detailView.querySelector("[data-social-feedback-box]");
    if (!box) return;
    if (!backend.available) {
      box.innerHTML = `<p class="social-note">Votes need the TeleForge server.</p>`;
      return;
    }
    try {
      const data = await apiFetch(`extensions/${encodeURIComponent(ext.id)}/feedback`);
      if (token !== socialState.detailToken) return;
      box.innerHTML = feedbackHTML(data);
    } catch (error) {
      if (token !== socialState.detailToken) return;
      box.innerHTML = `<p class="social-note" role="alert">Could not load votes. ${escapeHTML(error.message || "")}</p>`;
    }
  }

  /* ----- Questions and answers ----- */
  function questionItemHTML(extId, item, canAnswer) {
    const answered = item.answer && item.answer.text;
    return `
      <li class="qa-item">
        <p class="qa-question"><strong>${escapeHTML(item.name || "A visitor")}</strong> <span>${escapeHTML(formatRelative(item.createdAt))}</span>${item.id ? ` <button class="mini-link social-report-btn" type="button" data-social-report="question" data-social-report-id="${escapeHTML(item.id)}" data-social-report-ext="${escapeHTML(extId)}">Report</button>` : ""}</p>
        <p class="qa-text">${escapeHTML(item.text)}</p>
        ${answered
          ? `<div class="qa-answer"><strong>${escapeHTML(item.answer.by || "Builder")} answered:</strong><p>${escapeHTML(item.answer.text)}</p><button class="mini-link social-report-btn" type="button" data-social-report="answer" data-social-report-id="${escapeHTML(item.id)}" data-social-report-ext="${escapeHTML(extId)}">Report answer</button></div>`
          : canAnswer
            ? `<form class="qa-answer-form" data-social-answer-form="${escapeHTML(item.id)}" novalidate>
                 <label class="sr-only" for="socialAnswer-${escapeHTML(item.id)}">Your answer</label>
                 <textarea id="socialAnswer-${escapeHTML(item.id)}" data-social-answer-text rows="2" maxlength="500" placeholder="Write a public answer…"></textarea>
                 <button class="btn btn--light" type="submit">Post answer</button>
               </form>`
            : `<p class="social-note">No answer yet.</p>`}
      </li>`;
  }

  function questionsHTML(extId, questions) {
    const ext = extById(extId);
    const ownerId = ext && ext.owner && ext.owner.id ? ext.owner.id : "";
    const canAnswer = Boolean(currentUser && (currentUser.role === "admin" || (ownerId && currentUser.id === ownerId)));
    const items = Array.isArray(questions) ? questions : [];
    const list = items.length
      ? `<ul class="qa-list">${items.map((item) => questionItemHTML(extId, item, canAnswer && !(item.answer && item.answer.text))).join("")}</ul>`
      : `<p class="social-note">No questions yet. Ask the builder anything.</p>`;
    const form = backend.available
      ? `<form class="qa-form" data-social-question-form="${escapeHTML(extId)}" novalidate>
           <div class="field">
             <label for="socialQuestionText">Ask the builder a question</label>
             <textarea id="socialQuestionText" data-social-question-text rows="3" maxlength="500" placeholder="What do you want to know before you add it?"></textarea>
           </div>
           ${currentUser ? "" : `<div class="field">
             <label for="socialQuestionName">Your name (optional)</label>
             <input id="socialQuestionName" data-social-question-name type="text" maxlength="60" placeholder="Visitor">
           </div>`}
           <button class="btn btn--light" type="submit">Send question</button>
         </form>`
      : `<p class="social-note">Questions need the TeleForge server.</p>`;
    return `${list}${form}`;
  }

  async function loadSocialQuestions(ext, token) {
    const box = detailView.querySelector("[data-social-qa-box]");
    if (!box) return;
    if (!backend.available) {
      box.innerHTML = questionsHTML(ext.id, []);
      return;
    }
    try {
      const data = await apiFetch(`extensions/${encodeURIComponent(ext.id)}/questions`);
      if (token !== socialState.detailToken) return;
      box.innerHTML = questionsHTML(ext.id, data.questions || []);
    } catch (error) {
      if (token !== socialState.detailToken) return;
      box.innerHTML = `<p class="social-note" role="alert">Could not load questions. ${escapeHTML(error.message || "")}</p>`;
    }
  }

  /* ---------- Public builder page ---------- */
  function builderListingCardHTML(item) {
    const ext = extById(item.id);
    const releases = Array.isArray(item.releases) ? item.releases : [];
    const review = item.review || { average: 0, count: 0 };
    const compatLabel = item.compat && item.compat.label ? item.compat.label : "Not checked yet";
    const adds = Math.max(0, Number(item.adds) || 0);
    return `
      <article class="ext-card builder-listing-card">
        <div class="ext-top">
          <div class="ext-icon tile--${escapeHTML(ext ? ext.icon : "sparkles")}" aria-hidden="true">${icon(ext ? ext.icon : "sparkles")}</div>
          <span class="tag tag--cat">${escapeHTML(categoryLabel(item.category))}</span>
        </div>
        <h3><a class="ext-link" href="#/extension/${escapeHTML(item.id)}">${escapeHTML(item.name)}</a></h3>
        <p class="ext-desc">${escapeHTML(item.pitch || "")}</p>
        <ul class="builder-listing-facts">
          <li>${adds} ${adds === 1 ? "add" : "adds"}</li>
          <li>${review.count ? `${Number(review.average).toFixed(1)} rating (${review.count})` : "No reviews yet"}</li>
          <li>${releases.length} release${releases.length === 1 ? "" : "s"}</li>
          <li>${escapeHTML(compatLabel)}</li>
          ${item.verified ? `<li class="builder-verified">${icon("check")} Bot ownership verified</li>` : ""}
        </ul>
        <div class="ext-foot">
          <div class="ext-actions">
            <a class="ext-more" href="#/extension/${escapeHTML(item.id)}">Details ${icon("arrow-right")}</a>
            ${ext ? addButtonHTML(ext, { labelAdd: "Add", labelAdded: "Added" }) : ""}
          </div>
        </div>
      </article>`;
  }

  async function renderBuilderPage(userId) {
    detailView.innerHTML = `<div class="container"><div class="detail-empty"><span class="detail-empty-icon" aria-hidden="true">${icon("user")}</span><strong>Loading builder…</strong></div></div>`;
    try {
      const data = await apiFetch(`builders/${encodeURIComponent(userId)}`);
      const builder = data.builder || {};
      const listings = Array.isArray(data.listings) ? data.listings : [];
      const initial = String(builder.name || "?").trim().charAt(0).toUpperCase() || "?";
      detailView.innerHTML = `
        <div class="container builder-page">
          <nav class="breadcrumb" aria-label="Breadcrumb">
            <a href="#browse">${icon("arrow-left")}Store</a>
            <span aria-hidden="true">/</span>
            <span>Builder</span>
          </nav>
          <section class="builder-hero" aria-labelledby="builderName">
            <span class="builder-avatar" aria-hidden="true">${escapeHTML(initial)}</span>
            <div class="builder-hero-copy">
              <span class="tag tag--cat">Builder</span>
              <h1 id="builderName">${escapeHTML(builder.name || "Builder")}</h1>
              <p class="builder-bio">${builder.bio ? escapeHTML(builder.bio) : "This builder has not added a bio yet."}</p>
              <p class="builder-meta">${listings.length} live listing${listings.length === 1 ? "" : "s"}${builder.joinedAt ? ` · Joined ${escapeHTML(publishedDateLabel(builder.joinedAt))}` : ""} · <span data-social-follower-count="${escapeHTML(builder.id)}">${Number(builder.followers) || 0} follower${Number(builder.followers) === 1 ? "" : "s"}</span></p>
              <div class="builder-hero-actions">
                <button class="btn btn--light" type="button" data-social-follow="${escapeHTML(builder.id)}" aria-pressed="${data.following ? "true" : "false"}">${icon("user")}<span>${data.following ? "Following" : "Follow"}</span></button>
                <button class="btn btn--light" type="button" data-social-copy-url="${escapeHTML(`${window.location.origin}/builder/${encodeURIComponent(builder.id)}`)}">${icon("copy")}<span>Copy link</span></button>
              </div>
            </div>
          </section>
          <section class="detail-related builder-listings" aria-labelledby="builderListingsTitle">
            <div class="detail-related-head">
              <h2 id="builderListingsTitle">Live listings <em>from this builder</em></h2>
              <a class="text-link" href="#browse">See all ${icon("arrow-right")}</a>
            </div>
            <div class="ext-grid">${listings.map(builderListingCardHTML).join("")}</div>
          </section>
        </div>`;
      document.title = `${builder.name || "Builder"} — TeleForge`;
    } catch (error) {
      detailView.innerHTML = `
        <div class="container">
          <div class="detail-empty">
            <span class="detail-empty-icon" aria-hidden="true">${icon("user")}</span>
            <h1 id="detailTitle">Builder not found</h1>
            <p>${escapeHTML(error.message || "This builder page is not available.")}</p>
            <a class="btn btn--primary" href="#browse">Back to the store ${icon("arrow-right")}</a>
          </div>
        </div>`;
      document.title = "Builder not found — TeleForge";
    }
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  /* ---------- Shared collection page ---------- */
  async function renderCollectionPage(shareId) {
    detailView.innerHTML = `<div class="container"><div class="detail-empty"><span class="detail-empty-icon" aria-hidden="true">${icon("grid")}</span><strong>Loading collection…</strong></div></div>`;
    try {
      const data = await apiFetch(`collections/${encodeURIComponent(shareId)}`);
      const collection = data.collection || {};
      const ids = Array.isArray(collection.extIds) ? collection.extIds : [];
      const exts = ids.map((id) => extById(id)).filter(Boolean);
      const missing = ids.length - exts.length;
      detailView.innerHTML = `
        <div class="container collection-page">
          <nav class="breadcrumb" aria-label="Breadcrumb">
            <a href="#browse">${icon("arrow-left")}Store</a>
            <span aria-hidden="true">/</span>
            <span>Collection</span>
          </nav>
          <section class="builder-hero collection-hero" aria-labelledby="collectionName">
            <span class="builder-avatar" aria-hidden="true">${icon("grid")}</span>
            <div class="builder-hero-copy">
              <span class="tag tag--cat">Shared collection</span>
              <h1 id="collectionName">${escapeHTML(collection.name || "Collection")}</h1>
              <p class="builder-bio">${exts.length} extension${exts.length === 1 ? "" : "s"} picked by ${escapeHTML(collection.ownerName || "a TeleForge user")}.</p>
              <p class="builder-meta">Open a listing and press Add to save it to My extensions.</p>
              <div class="builder-hero-actions">
                <button class="btn btn--light" type="button" data-social-copy-url="${escapeHTML(shareURL(collection.shareId || shareId))}">${icon("copy")}<span>Copy share link</span></button>
              </div>
            </div>
          </section>
          ${exts.length
            ? `<div class="ext-grid collection-grid">${exts.map(cardHTML).join("")}</div>`
            : `<div class="detail-empty"><span class="detail-empty-icon" aria-hidden="true">${icon("grid")}</span><strong>This collection is empty</strong><p>No live extensions are in this collection right now.</p><a class="btn btn--primary" href="#browse">Browse extensions ${icon("arrow-right")}</a></div>`}
          ${missing > 0 ? `<p class="social-note">${missing} listing${missing === 1 ? " is" : "s are"} no longer live and ${missing === 1 ? "is" : "are"} hidden.</p>` : ""}
        </div>`;
      document.title = `${collection.name || "Collection"} — TeleForge`;
    } catch (error) {
      detailView.innerHTML = `
        <div class="container">
          <div class="detail-empty">
            <span class="detail-empty-icon" aria-hidden="true">${icon("grid")}</span>
            <h1 id="detailTitle">Collection not found</h1>
            <p>${escapeHTML(error.message || "This share link is not valid.")}</p>
            <a class="btn btn--primary" href="#browse">Back to the store ${icon("arrow-right")}</a>
          </div>
        </div>`;
      document.title = "Collection not found — TeleForge";
    }
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  /* ---------- Compare page ---------- */
  function compatStatusLabel(status) {
    if (status === "works" || status === "fixed") return "Works";
    if (status === "limited") return "Works with limits";
    if (status === "broken") return "Not compatible";
    return "Not checked";
  }

  function builtInCompatFor(extId, client) {
    const logs = (typeof CHANGELOGS !== "undefined" && Array.isArray(CHANGELOGS[extId])) ? CHANGELOGS[extId] : [];
    for (const release of logs) {
      const notes = Array.isArray(release.web) ? release.web : [];
      const hit = client === "desktop"
        ? notes.find((note) => /desktop/i.test(note.client || "") || /desktop/i.test(note.text || ""))
        : notes.find((note) => note.client === client);
      if (hit) return compatStatusLabel(hit.status);
    }
    if (client === "desktop") {
      for (const release of logs) {
        const changes = Array.isArray(release.changes) ? release.changes : [];
        if (changes.some((change) => /desktop/i.test(change.text || ""))) return "Works";
      }
    }
    return "Not checked";
  }

  function compareData(ext) {
    const builtin = typeof DETAILS !== "undefined" ? DETAILS[ext.id] : null;
    const clients = ext.compat && Array.isArray(ext.compat.clients) ? ext.compat.clients : [];
    const pickClient = (name) => {
      const row = clients.find((item) => item.name === name);
      if (!row) return "Not checked";
      if (row.changedAfterCheck) return "Needs re-check";
      const map = { works: "Works", limited: "Works with limits", broken: "Not compatible", unknown: "Not checked" };
      return map[row.status] || "Not checked";
    };
    const adds = Math.max(0, Number(ext.adds || ext.installs || 0));
    if (builtin) {
      const perms = Array.isArray(builtin.permissions) ? builtin.permissions : [];
      const rank = { low: 0, medium: 1, high: 2 };
      let top = -1;
      perms.forEach((perm) => {
        const value = rank[perm.risk] === undefined ? 0 : rank[perm.risk];
        if (value > top) top = value;
      });
      return {
        category: categoryLabel(ext.category),
        access: top >= 0 ? ["Low", "Medium", "High"][top] : "Low",
        permissions: perms.length ? perms.map((perm) => `${perm.label} (${String(perm.kind || "read").toLowerCase()}, ${perm.risk || "low"} risk)`).join("; ") : "None declared",
        worksIn: (builtin.worksIn || []).join(", ") || "Chats",
        webA: builtInCompatFor(ext.id, "Telegram Web A"),
        webK: builtInCompatFor(ext.id, "Telegram Web K"),
        desktop: builtInCompatFor(ext.id, "desktop"),
        adds: `${Number(ext.installs || 0).toLocaleString("en-US")} adds`,
        rating: `${Number(ext.rating || 0).toFixed(1)} (sample reviews)`
      };
    }
    return {
      category: categoryLabel(ext.category),
      access: "Not declared",
      permissions: "The builder has not declared permissions for this community listing.",
      worksIn: (ext.worksIn && ext.worksIn.length ? ext.worksIn : []).join(", ") || "Not stated",
      webA: pickClient("Telegram Web A"),
      webK: pickClient("Telegram Web K"),
      desktop: pickClient("Telegram Desktop"),
      adds: `${adds.toLocaleString("en-US")} ${adds === 1 ? "add" : "adds"}`,
      rating: ext.reviewCount ? `${Number(ext.rating || 0).toFixed(1)} (${ext.reviewCount} review${ext.reviewCount === 1 ? "" : "s"})` : "No reviews yet"
    };
  }

  function compareRowsHTML(picks) {
    const rows = [
      ["Category", "category"],
      ["Access level", "access"],
      ["Permissions", "permissions"],
      ["Works in", "worksIn"],
      ["Telegram Web A", "webA"],
      ["Telegram Web K", "webK"],
      ["Telegram Desktop", "desktop"],
      ["Adds", "adds"],
      ["Rating", "rating"]
    ];
    const data = picks.map(compareData);
    return rows.map(([label, key]) => `<tr><th scope="row">${label}</th>${data.map((row) => `<td>${escapeHTML(String(row[key]))}</td>`).join("")}</tr>`).join("");
  }

  async function renderComparePage() {
    detailView.innerHTML = `<div class="container"><div class="detail-empty"><span class="detail-empty-icon" aria-hidden="true">${icon("grid")}</span><strong>Loading compare…</strong></div></div>`;
    await Promise.all([
      loadDataScript("detail").catch(() => {}),
      loadDataScript("changelog").catch(() => {})
    ]);
    const ids = Array.from(socialState.compare).slice(0, 3);
    const picks = ids.map((id) => extById(id)).filter(Boolean);
    const optionsHTML = (selected) => `<option value="">Choose an extension…</option>` + EXTENSIONS.map((ext) => `<option value="${escapeHTML(ext.id)}"${ext.id === selected ? " selected" : ""}>${escapeHTML(ext.name)}${ext.community ? " (community)" : ""}</option>`).join("");
    detailView.innerHTML = `
      <div class="container compare-page">
        <nav class="breadcrumb" aria-label="Breadcrumb">
          <a href="#browse">${icon("arrow-left")}Store</a>
          <span aria-hidden="true">/</span>
          <span>Compare</span>
        </nav>
        <section class="compare-head" aria-labelledby="compareTitle">
          <h1 id="compareTitle">Compare <em>extensions</em></h1>
          <p class="detail-desc">Pick two or three extensions. Access, permissions, and Telegram client support come from each listing. Community listings have not declared permissions.</p>
        </section>
        <div class="compare-pickers">
          ${[0, 1, 2].map((index) => `
            <div class="field">
              <label for="comparePick${index}">Extension ${index + 1}</label>
              <select id="comparePick${index}" data-social-compare-pick="${index}">${optionsHTML(ids[index] || "")}</select>
            </div>`).join("")}
          <button class="btn btn--light compare-clear" type="button" data-social-compare-clear>${icon("close")}<span>Clear</span></button>
        </div>
        ${picks.length
          ? `<div class="compare-table-wrap">
               <table class="compare-table">
                 <thead><tr><th scope="col">Detail</th>${picks.map((ext) => `<th scope="col"><a class="text-link" href="#/extension/${escapeHTML(ext.id)}">${escapeHTML(ext.name)}</a></th>`).join("")}</tr></thead>
                 <tbody>${compareRowsHTML(picks)}</tbody>
               </table>
             </div>`
          : `<div class="detail-empty"><span class="detail-empty-icon" aria-hidden="true">${icon("grid")}</span><strong>Nothing to compare yet</strong><p>Pick extensions above, or press Compare on any detail page.</p><a class="btn btn--primary" href="#browse">Browse extensions ${icon("arrow-right")}</a></div>`}
      </div>`;
    document.title = "Compare extensions — TeleForge";
    updateCompareCount();
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  window.socialRoute = function (hash) {
    if (typeof closeMobileNav === "function") closeMobileNav();
    detailView.removeAttribute("aria-busy");
    homeView.hidden = true;
    detailView.hidden = false;
    const builderMatch = hash.match(/^#\/builder\/([^/?#]+)/);
    if (builderMatch) {
      renderBuilderPage(decodeURIComponent(builderMatch[1]));
      return;
    }
    const collectionMatch = hash.match(/^#\/collection\/([^/?#]+)/);
    if (collectionMatch) {
      renderCollectionPage(decodeURIComponent(collectionMatch[1]));
      return;
    }
    if (/^#\/compare/.test(hash)) renderComparePage();
  };

  /* features.js calls this after /api/me answers, so a direct detail link shows the signed-in forms. */
  window.socialRefreshDetail = function () {
    const match = window.location.hash.match(/^#\/extension\/([\w-]+)$/);
    if (!match) return;
    const ext = extById(match[1]);
    const mount = detailView.querySelector("[data-social-detail]");
    if (ext && mount) window.renderSocialDetail(ext);
  };

  /* ---------- My extensions: collections, builder tools, multi-connect ---------- */
  function ensureLibrarySections() {
    const panel = document.getElementById("libraryPanelSaved");
    if (!panel || document.getElementById("socialCollections")) return;
    const note = document.getElementById("libraryNote");
    const collections = document.createElement("div");
    collections.id = "socialCollections";
    collections.className = "library-collections";
    collections.hidden = true;
    const tools = document.createElement("div");
    tools.id = "socialBuilderTools";
    tools.className = "library-builder-tools";
    tools.hidden = true;
    if (note && note.parentNode === panel) {
      panel.insertBefore(tools, note);
      panel.insertBefore(collections, tools);
    } else {
      panel.appendChild(collections);
      panel.appendChild(tools);
    }
  }

  function collectionItemHTML(collection, savedExts) {
    const names = (collection.extIds || []).map((id) => {
      const ext = savedExts.find((item) => item.id === id) || extById(id);
      return { id, name: ext ? ext.name : "Removed listing" };
    });
    const available = savedExts.filter((ext) => !(collection.extIds || []).includes(ext.id));
    return `
      <li class="collection-item" data-collection-id="${escapeHTML(collection.id)}">
        <div class="collection-item-head">
          <strong>${escapeHTML(collection.name)}</strong>
          <div class="collection-item-actions">
            ${collection.shareId ? `<button class="mini-link" type="button" data-social-collection-copy="${escapeHTML(collection.shareId)}">${icon("copy")}<span>Copy share link</span></button>
            <a class="mini-link" href="#/collection/${escapeHTML(collection.shareId)}" data-close-library>Open</a>` : ""}
            <button class="remove-btn" type="button" data-social-collection-delete="${escapeHTML(collection.id)}" aria-label="Delete collection ${escapeHTML(collection.name)}">${icon("close")}<span>Delete</span></button>
          </div>
        </div>
        <div class="collection-chips">
          ${names.length
            ? names.map((item) => `<span class="collection-chip">${escapeHTML(item.name)} <button type="button" data-social-collection-remove="${escapeHTML(item.id)}" data-collection="${escapeHTML(collection.id)}" aria-label="Remove ${escapeHTML(item.name)} from ${escapeHTML(collection.name)}">×</button></span>`).join("")
            : `<span class="social-note">No extensions yet.</span>`}
        </div>
        ${available.length
          ? `<div class="collection-add-row">
               <label class="sr-only" for="socialCollectionAdd-${escapeHTML(collection.id)}">Add a saved extension</label>
               <select id="socialCollectionAdd-${escapeHTML(collection.id)}" data-social-collection-add-select="${escapeHTML(collection.id)}">
                 <option value="">Add a saved extension…</option>
                 ${available.map((ext) => `<option value="${escapeHTML(ext.id)}">${escapeHTML(ext.name)}</option>`).join("")}
               </select>
             </div>`
          : ""}
      </li>`;
  }

  function collectionsHTML(collections) {
    const savedExts = EXTENSIONS.filter((ext) => state.added.has(ext.id));
    return `
      <div class="collections-head">
        <h3>Collections <span class="count-pill">${collections.length}</span></h3>
        <span class="library-sub-lead">Group saved extensions and share the group with a link.</span>
      </div>
      <form class="collection-new-form" data-social-collection-form novalidate>
        <label class="sr-only" for="socialCollectionName">New collection name</label>
        <input id="socialCollectionName" data-social-collection-name type="text" maxlength="40" placeholder="New collection name (e.g. Support team)">
        <button class="btn btn--light" type="submit">Create collection</button>
      </form>
      ${collections.length
        ? `<ul class="collection-list">${collections.map((collection) => collectionItemHTML(collection, savedExts)).join("")}</ul>`
        : `<p class="social-note">No collections yet. Make one, add saved extensions, then copy its share link.</p>`}`;
  }

  function applyCollections(list) {
    socialState.collections = Array.isArray(list) ? list : [];
    const box = document.getElementById("socialCollections");
    if (box && currentUser) {
      box.hidden = false;
      box.innerHTML = collectionsHTML(socialState.collections);
    }
  }

  function multiBarHTML() {
    return `
      <div class="multi-connect" data-social-multi>
        <div class="multi-connect-copy">
          <strong>Connect several in Telegram</strong>
          <span>Tick saved extensions in the list above, then connect them all in one Telegram chat.</span>
        </div>
        <button class="btn btn--light" type="button" data-social-multi-connect disabled>${icon("send")}<span>Connect selected in Telegram</span></button>
        <div class="multi-connect-result" data-social-multi-result role="status" aria-live="polite"></div>
      </div>`;
  }

  function builderToolsHTML(me) {
    const myListings = EXTENSIONS.filter((ext) => ext.community && ext.owner && currentUser && ext.owner.id === currentUser.id);
    const bio = me && me.profile && me.profile.bio ? me.profile.bio : "";
    const releaseForm = myListings.length
      ? `<form class="release-form" data-social-release-form novalidate>
           <div class="field">
             <label for="socialReleaseListing">Listing</label>
             <select id="socialReleaseListing" data-social-release-listing>
               ${myListings.map((ext) => `<option value="${escapeHTML(ext.id)}">${escapeHTML(ext.name)}</option>`).join("")}
             </select>
           </div>
           <div class="field-row">
             <div class="field">
               <label for="socialReleaseVersion">Version</label>
               <input id="socialReleaseVersion" data-social-release-version type="text" maxlength="20" placeholder="1.1.0">
             </div>
             <div class="field">
               <label for="socialReleaseTitle">Title</label>
               <input id="socialReleaseTitle" data-social-release-title type="text" maxlength="60" placeholder="What is new?">
             </div>
           </div>
           <div class="field">
             <label for="socialReleaseNotes">Release notes</label>
             <textarea id="socialReleaseNotes" data-social-release-notes rows="2" maxlength="600" placeholder="Short notes for people who saved your listing."></textarea>
           </div>
           <button class="btn btn--primary" type="submit">Post release note</button>
           <span class="builder-tool-status" data-social-release-status role="status" aria-live="polite"></span>
         </form>`
      : `<p class="social-note">Release notes appear here after one of your listings is live.</p>`;
    return `
      <div class="builder-tools-head">
        <h3>Builder tools</h3>
        <span class="library-sub-lead">Your public profile, release notes, and questions from visitors.</span>
      </div>
      <form class="builder-bio-form" data-social-bio-form novalidate>
        <div class="field">
          <label for="socialBio">Short bio on your public builder page</label>
          <textarea id="socialBio" data-social-bio rows="2" maxlength="280" placeholder="What do you build for Telegram?">${escapeHTML(bio)}</textarea>
        </div>
        <button class="btn btn--light" type="submit">Save bio</button>
        <span class="builder-tool-status" data-social-bio-status role="status" aria-live="polite"></span>
      </form>
      ${releaseForm}
      <div class="builder-extra" data-social-tools-extra></div>
      <div class="builder-questions" data-social-builder-questions></div>`;
  }

  async function loadBuilderQuestions() {
    const box = document.querySelector("[data-social-builder-questions]");
    if (!box || !currentUser) return;
    const token = (socialState.builderQuestionsToken += 1);
    const myListings = EXTENSIONS.filter((ext) => ext.community && ext.owner && ext.owner.id === currentUser.id);
    if (!myListings.length) {
      box.innerHTML = "";
      return;
    }
    box.innerHTML = `<h4>Questions from visitors</h4><p class="social-note">Loading questions…</p>`;
    try {
      const answers = await Promise.all(myListings.map((ext) => apiFetch(`extensions/${encodeURIComponent(ext.id)}/questions`).then((data) => ({ ext, questions: data.questions || [] })).catch(() => ({ ext, questions: [] }))));
      if (token !== socialState.builderQuestionsToken) return;
      const rows = [];
      answers.forEach(({ ext, questions }) => {
        questions.forEach((question) => {
          const answered = question.answer && question.answer.text;
          rows.push(`
            <li class="builder-question${answered ? " is-answered" : ""}">
              <p class="qa-question"><strong>${escapeHTML(ext.name)}</strong> <span>${escapeHTML(question.name || "A visitor")} · ${escapeHTML(formatRelative(question.createdAt))}</span></p>
              <p class="qa-text">${escapeHTML(question.text)}</p>
              ${answered
                ? `<div class="qa-answer"><strong>Your answer:</strong><p>${escapeHTML(question.answer.text)}</p></div>`
                : `<form class="qa-answer-form" data-social-answer-form="${escapeHTML(question.id)}" novalidate>
                     <label class="sr-only" for="builderAnswer-${escapeHTML(question.id)}">Your answer</label>
                     <textarea id="builderAnswer-${escapeHTML(question.id)}" data-social-answer-text rows="2" maxlength="500" placeholder="Write a public answer…"></textarea>
                     <button class="btn btn--light" type="submit">Post answer</button>
                   </form>`}
            </li>`);
        });
      });
      box.innerHTML = `<h4>Questions from visitors</h4>${rows.length ? `<ul class="qa-list">${rows.join("")}</ul>` : `<p class="social-note">No questions yet. Questions from listing pages show here, and the store emails you when email is on.</p>`}`;
    } catch (error) {
      box.innerHTML = `<h4>Questions from visitors</h4><p class="social-note" role="alert">Could not load questions.</p>`;
    }
  }

  function updateMultiBar() {
    const button = document.querySelector("[data-social-multi-connect]");
    if (!button) return;
    const count = socialState.multiPick.size;
    button.disabled = count === 0 || socialState.multiBusy;
    const label = button.querySelector("span");
    if (label) label.textContent = count ? `Connect ${count} selected in Telegram` : "Connect selected in Telegram";
  }

  function decorateLibraryPicks() {
    const list = document.getElementById("libraryList");
    if (!list) return;
    list.querySelectorAll(".library-item").forEach((item) => {
      if (item.classList.contains("library-item--skeleton")) return;
      const removeBtn = item.querySelector("[data-remove]");
      if (!removeBtn) return;
      const extId = removeBtn.getAttribute("data-remove") || "";
      if (!extId) return;
      const existing = item.querySelector("[data-social-multi-pick]");
      if (existing) {
        existing.checked = socialState.multiPick.has(extId);
        return;
      }
      const label = document.createElement("label");
      label.className = "library-pick";
      label.innerHTML = `<input type="checkbox" data-social-multi-pick="${escapeHTML(extId)}"${socialState.multiPick.has(extId) ? " checked" : ""}><span class="sr-only">Select for Telegram connect</span>`;
      item.insertBefore(label, item.firstChild);
    });
  }

  async function socialLoadLibraryData() {
    ensureLibrarySections();
    const collections = document.getElementById("socialCollections");
    const tools = document.getElementById("socialBuilderTools");
    if (!collections || !tools) return;
    if (!backend.available) {
      collections.hidden = false;
      collections.innerHTML = `<div class="collections-head"><h3>Collections</h3></div><p class="social-note">Collections need the TeleForge server.</p>`;
      tools.hidden = true;
      return;
    }
    if (!currentUser) {
      collections.hidden = false;
      collections.innerHTML = `<div class="collections-head"><h3>Collections</h3></div><p class="social-note"><button class="text-link" type="button" data-social-signin>Sign in</button> to group saved extensions into named collections and share them with a link.</p>`;
      tools.hidden = true;
      return;
    }
    if (socialState.loadingLibrary) return;
    socialState.loadingLibrary = true;
    collections.hidden = false;
    collections.innerHTML = `<p class="social-note">Loading collections…</p>`;
    try {
      const me = await apiFetch("me");
      socialState.me = me;
      applyCollections(Array.isArray(me.collections) ? me.collections : []);
      tools.hidden = false;
      tools.innerHTML = multiBarHTML() + builderToolsHTML(me);
      updateMultiBar();
      if (typeof window.socialFillBuilderExtra === "function") window.socialFillBuilderExtra(me);
      loadBuilderQuestions();
    } catch (error) {
      if (error.status === 401) return;
      collections.innerHTML = `<p class="social-note" role="alert">Could not load collections. ${escapeHTML(error.message || "")}</p>`;
    } finally {
      socialState.loadingLibrary = false;
    }
  }

  function socialOnLibraryOpen() {
    ensureLibrarySections();
    socialState.multiPick.clear();
    decorateLibraryPicks();
    updateMultiBar();
    socialLoadLibraryData();
  }

  /* ---------- Admin panel: visitor listing reports ---------- */
  async function injectAdminFeedback() {
    const dialog = document.getElementById("adminPanelDialog");
    const body = document.getElementById("adminPanelBody");
    if (!dialog || !dialog.open || !body) return;
    const activeTab = dialog.querySelector("#adminPanelTabs [data-panel-tab].is-active, #adminPanelTabs [data-panel-tab][aria-pressed=\"true\"]");
    const onReports = Boolean(activeTab && activeTab.getAttribute("data-panel-tab") === "reports");
    if (!onReports) {
      const old = document.getElementById("socialAdminFeedback");
      if (old) old.remove();
      return;
    }
    if (document.getElementById("socialAdminFeedback")) return;
    const holder = document.createElement("section");
    holder.id = "socialAdminFeedback";
    holder.className = "admin-feedback";
    holder.innerHTML = `<h3>Listing reports from visitors</h3><p class="panel-count-line">Loading listing reports…</p>`;
    body.appendChild(holder);
    try {
      const data = await apiFetch("admin/panel");
      if (!document.body.contains(holder)) return;
      const rows = Array.isArray(data.feedback) ? data.feedback : [];
      holder.innerHTML = `
        <h3>Listing reports from visitors <span class="count-pill">${rows.length}</span></h3>
        <p class="panel-count-line">Broken-link reports from listing pages. Run the link check tool (teleforge_store.py check-links) to confirm dead links, then fix or take down the listing.</p>
        ${rows.length
          ? `<ul class="admin-feedback-list">${rows.map((row) => `
              <li>
                <strong>${escapeHTML(row.name)}</strong>
                <span>${escapeHTML(row.userName || "Visitor")} · ${escapeHTML(formatRelative(row.createdAt))}</span>
                <p>${escapeHTML(row.note)}</p>
                <a class="text-link" href="#/extension/${escapeHTML(row.extId)}" data-close-admin-panel>Open listing</a>
              </li>`).join("")}</ul>`
          : `<p class="social-note">No broken-link reports yet. "Still works" votes stay private and only count on the listing.</p>`}`;
    } catch (error) {
      holder.innerHTML = `<h3>Listing reports from visitors</h3><p class="social-note" role="alert">Could not load listing reports.</p>`;
    }
  }

  /* ---------- Actions ---------- */
  async function submitReview(form) {
    const extId = form.getAttribute("data-social-review-form") || "";
    const ratingNode = form.querySelector("[data-social-review-rating]");
    const textNode = form.querySelector("[data-social-review-text]");
    const rating = Number(ratingNode ? ratingNode.value : 0);
    const text = textNode ? textNode.value.trim() : "";
    const button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    try {
      const data = await apiFetch(`extensions/${encodeURIComponent(extId)}/reviews`, { method: "POST", body: { rating, text } });
      const box = form.closest("[data-social-reviews-box]");
      if (box) box.innerHTML = reviewsHTML(extId, data);
      const ext = extById(extId);
      if (ext) {
        ext.rating = Number(data.average) || 0;
        ext.reviewCount = Number(data.count) || 0;
      }
      toast("Review saved. Thank you.");
    } catch (error) {
      toast(error.message || "Could not save the review.");
      if (button) button.disabled = false;
    }
  }

  async function submitQuestion(form) {
    const extId = form.getAttribute("data-social-question-form") || "";
    const textNode = form.querySelector("[data-social-question-text]");
    const nameNode = form.querySelector("[data-social-question-name]");
    const text = textNode ? textNode.value.trim() : "";
    const name = nameNode ? nameNode.value.trim() : "";
    const button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    try {
      const data = await apiFetch(`extensions/${encodeURIComponent(extId)}/questions`, { method: "POST", body: { text, name } });
      const box = form.closest("[data-social-qa-box]");
      if (box) box.innerHTML = questionsHTML(extId, data.questions || []);
      toast("Question sent to the builder.");
    } catch (error) {
      toast(error.message || "Could not send the question.");
      if (button) button.disabled = false;
    }
  }

  async function submitAnswer(form) {
    const questionId = form.getAttribute("data-social-answer-form") || "";
    const textNode = form.querySelector("[data-social-answer-text]");
    const text = textNode ? textNode.value.trim() : "";
    const button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    try {
      await apiFetch(`me/questions/${encodeURIComponent(questionId)}/answer`, { method: "POST", body: { text } });
      const detailBox = form.closest("[data-social-qa-box]");
      if (detailBox) {
        const extId = detailBox.getAttribute("data-social-qa-box") || "";
        const data = await apiFetch(`extensions/${encodeURIComponent(extId)}/questions`).catch(() => null);
        if (data) detailBox.innerHTML = questionsHTML(extId, data.questions || []);
        toast("Answer posted.");
      } else {
        toast("Answer posted.");
        loadBuilderQuestions();
      }
    } catch (error) {
      toast(error.message || "Could not post the answer.");
      if (button) button.disabled = false;
    }
  }

  async function submitBio(form) {
    const bioNode = form.querySelector("[data-social-bio]");
    const status = form.querySelector("[data-social-bio-status]");
    const button = form.querySelector('button[type="submit"]');
    const bio = bioNode ? bioNode.value.trim() : "";
    if (button) button.disabled = true;
    try {
      const data = await apiFetch("me/profile", { method: "PUT", body: { bio } });
      if (status) status.textContent = "Bio saved. It shows on your public builder page.";
      if (socialState.me) socialState.me.profile = data.profile;
      toast("Bio saved.");
    } catch (error) {
      if (status) status.textContent = error.message || "Could not save the bio.";
      else toast(error.message || "Could not save the bio.");
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function submitRelease(form) {
    const select = form.querySelector("[data-social-release-listing]");
    const versionNode = form.querySelector("[data-social-release-version]");
    const titleNode = form.querySelector("[data-social-release-title]");
    const notesNode = form.querySelector("[data-social-release-notes]");
    const status = form.querySelector("[data-social-release-status]");
    const button = form.querySelector('button[type="submit"]');
    const extId = select ? select.value : "";
    const version = versionNode ? versionNode.value.trim() : "";
    const title = titleNode ? titleNode.value.trim() : "";
    const notes = notesNode ? notesNode.value.trim() : "";
    if (button) button.disabled = true;
    try {
      const data = await apiFetch(`me/listings/${encodeURIComponent(extId)}/releases`, { method: "POST", body: { version, title, notes } });
      const ext = extById(extId);
      if (ext) ext.releases = Array.isArray(data.releases) ? data.releases : [];
      if (status) {
        status.textContent = `Release posted.${data.notified ? ` ${data.notified} account${data.notified === 1 ? "" : "s"} that saved this listing got a notice.` : ""}`;
      }
      if (notesNode) notesNode.value = "";
      if (titleNode) titleNode.value = "";
      if (versionNode) versionNode.value = "";
      toast("Release note posted.");
    } catch (error) {
      if (status) status.textContent = error.message || "Could not post the release note.";
      else toast(error.message || "Could not post the release note.");
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function submitCollection(form) {
    const input = form.querySelector("[data-social-collection-name]");
    const name = input ? input.value.trim() : "";
    const button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    try {
      const data = await apiFetch("me/collections", { method: "POST", body: { name } });
      applyCollections(data.collections);
      toast("Collection created.");
    } catch (error) {
      toast(error.message || "Could not create the collection.");
      if (button) button.disabled = false;
    }
  }

  async function collectionAction(collectionId, body, message) {
    try {
      const data = await apiFetch(`me/collections/${encodeURIComponent(collectionId)}`, { method: "PATCH", body });
      applyCollections(data.collections);
      if (message) toast(message);
    } catch (error) {
      toast(error.message || "Could not update the collection.");
    }
  }

  async function postFeedback(extId, kind, note) {
    const box = document.querySelector("[data-social-feedback-box]");
    try {
      const data = await apiFetch(`extensions/${encodeURIComponent(extId)}/feedback`, { method: "POST", body: { kind, note } });
      if (box) box.innerHTML = feedbackHTML(data);
      toast(kind === "works" ? "Thanks. Your vote was counted." : "Report sent to the TeleForge reviewers.");
      return true;
    } catch (error) {
      toast(error.message || "Could not send your vote.");
      return false;
    }
  }

  async function connectSelected() {
    if (socialState.multiBusy) return;
    const extIds = Array.from(socialState.multiPick);
    if (!extIds.length) {
      toast("Tick at least one saved extension first.");
      return;
    }
    socialState.multiBusy = true;
    updateMultiBar();
    try {
      const data = await apiFetch("me/telegram/multi", { method: "POST", body: { extIds } });
      const box = document.querySelector("[data-social-multi-result]");
      if (box) {
        box.innerHTML = `Your link is ready. Open it in Telegram within 30 minutes: <a class="text-link" href="${escapeHTML(data.url)}" target="_blank" rel="noopener noreferrer">${escapeHTML(data.url)}</a> <button class="mini-link" type="button" data-social-copy-multi="${escapeHTML(data.url)}">${icon("copy")}<span>Copy link</span></button>`;
      }
      toast("Telegram link ready. It connects the picked extensions.");
      window.open(data.url, "_blank", "noopener");
    } catch (error) {
      toast(error.message || "Could not make the Telegram connect link.");
    } finally {
      socialState.multiBusy = false;
      updateMultiBar();
    }
  }

  /* ---------- Event wiring ---------- */
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    if (target.closest("[data-social-signin]")) {
      openAccountDialog({ mode: "signin", lead: "Sign in to review extensions, make collections, and ask questions." });
      return;
    }

    const compareToggle = target.closest("[data-social-compare-toggle]");
    if (compareToggle) {
      const extId = compareToggle.getAttribute("data-social-compare-toggle") || "";
      if (!extId) return;
      if (socialState.compare.has(extId)) {
        socialState.compare.delete(extId);
      } else {
        if (socialState.compare.size >= 3) {
          toast("You can compare up to 3 extensions. Remove one first.");
          return;
        }
        socialState.compare.add(extId);
      }
      writeCompare();
      const inList = socialState.compare.has(extId);
      compareToggle.setAttribute("aria-pressed", String(inList));
      const label = compareToggle.querySelector("span");
      if (label) label.textContent = inList ? "In compare" : "Compare";
      updateCompareCount();
      if (inList) toast(socialState.compare.size >= 2 ? "Added to compare. Open Compare when you are ready." : "Added to compare. Pick one more to compare.");
      return;
    }

    if (target.closest("[data-social-compare-clear]")) {
      socialState.compare.clear();
      writeCompare();
      renderComparePage();
      return;
    }

    const feedbackButton = target.closest("[data-social-feedback]");
    if (feedbackButton) {
      const box = feedbackButton.closest("[data-social-feedback-box]");
      const extId = box ? box.getAttribute("data-social-feedback-box") || "" : "";
      if (!extId) return;
      const kind = feedbackButton.getAttribute("data-social-feedback") === "broken" ? "broken" : "works";
      const noteNode = box ? box.querySelector("[data-social-feedback-note]") : null;
      const note = noteNode ? noteNode.value.trim() : "";
      if (kind === "broken" && note.length < 3) {
        toast("Add a short note about the problem first.");
        if (noteNode) noteNode.focus();
        return;
      }
      feedbackButton.disabled = true;
      postFeedback(extId, kind, kind === "broken" ? note : "").then((ok) => {
        if (!ok && document.body.contains(feedbackButton)) feedbackButton.disabled = false;
      });
      return;
    }

    const copyCollection = target.closest("[data-social-collection-copy]");
    if (copyCollection) {
      const shareId = copyCollection.getAttribute("data-social-collection-copy") || "";
      copyText(shareURL(shareId)).then((ok) => toast(ok ? "Share link copied." : "Could not copy the link. Open the collection and copy its address."));
      return;
    }

    const deleteCollection = target.closest("[data-social-collection-delete]");
    if (deleteCollection) {
      const id = deleteCollection.getAttribute("data-social-collection-delete") || "";
      if (!id) return;
      if (!window.confirm("Delete this collection? The saved extensions stay in My extensions.")) return;
      apiFetch(`me/collections/${encodeURIComponent(id)}`, { method: "DELETE" })
        .then((data) => {
          applyCollections(data.collections);
          toast("Collection deleted.");
        })
        .catch((error) => toast(error.message || "Could not delete the collection."));
      return;
    }

    const removeFromCollection = target.closest("[data-social-collection-remove]");
    if (removeFromCollection) {
      const extId = removeFromCollection.getAttribute("data-social-collection-remove") || "";
      const collectionId = removeFromCollection.getAttribute("data-collection") || "";
      collectionAction(collectionId, { remove: extId }, "Removed from collection.");
      return;
    }

    if (target.closest("[data-social-multi-connect]")) {
      connectSelected();
      return;
    }

    const copyMulti = target.closest("[data-social-copy-multi]");
    if (copyMulti) {
      copyText(copyMulti.getAttribute("data-social-copy-multi") || "").then((ok) => toast(ok ? "Telegram link copied." : "Could not copy the link."));
      return;
    }

    if (target.closest("[data-close-admin-panel]")) {
      const dialog = document.getElementById("adminPanelDialog");
      if (dialog && dialog.open) dialog.close();
      return;
    }
  });

  document.addEventListener("submit", (event) => {
    const form = event.target instanceof Element ? event.target : null;
    if (!form) return;
    if (form.matches("[data-social-review-form]")) {
      event.preventDefault();
      submitReview(form);
      return;
    }
    if (form.matches("[data-social-question-form]")) {
      event.preventDefault();
      submitQuestion(form);
      return;
    }
    if (form.matches("[data-social-answer-form]")) {
      event.preventDefault();
      submitAnswer(form);
      return;
    }
    if (form.matches("[data-social-bio-form]")) {
      event.preventDefault();
      submitBio(form);
      return;
    }
    if (form.matches("[data-social-release-form]")) {
      event.preventDefault();
      submitRelease(form);
      return;
    }
    if (form.matches("[data-social-collection-form]")) {
      event.preventDefault();
      submitCollection(form);
      return;
    }
  });

  document.addEventListener("change", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    if (target.matches("[data-social-compare-pick]")) {
      const selects = Array.from(document.querySelectorAll("[data-social-compare-pick]"));
      const next = [];
      selects.forEach((select) => {
        const value = select.value || "";
        if (value && !next.includes(value)) next.push(value);
      });
      socialState.compare = new Set(next.slice(0, 3));
      writeCompare();
      renderComparePage();
      return;
    }

    if (target.matches("[data-social-collection-add-select]")) {
      const collectionId = target.getAttribute("data-social-collection-add-select") || "";
      const value = target.value || "";
      if (!value) return;
      collectionAction(collectionId, { add: value }, "Added to collection.");
      return;
    }

    if (target.matches("[data-social-multi-pick]")) {
      const extId = target.getAttribute("data-social-multi-pick") || "";
      if (!extId) return;
      if (target.checked) socialState.multiPick.add(extId);
      else socialState.multiPick.delete(extId);
      updateMultiBar();
    }
  });

  /* ---------- Observers and start ---------- */
  function startObservers() {
    const libraryDialog = document.getElementById("libraryDialog");
    if (libraryDialog) {
      let wasOpen = libraryDialog.open;
      const dialogObserver = new MutationObserver(() => {
        const open = libraryDialog.open;
        if (open && !wasOpen) socialOnLibraryOpen();
        wasOpen = open;
      });
      dialogObserver.observe(libraryDialog, { attributes: true, attributeFilter: ["open"] });
    }
    const libraryList = document.getElementById("libraryList");
    if (libraryList) {
      const listObserver = new MutationObserver(() => {
        decorateLibraryPicks();
        updateMultiBar();
      });
      listObserver.observe(libraryList, { childList: true, subtree: true });
    }
    const adminPanelDialog = document.getElementById("adminPanelDialog");
    const adminPanelBody = document.getElementById("adminPanelBody");
    if (adminPanelDialog) {
      let wasOpen = adminPanelDialog.open;
      const adminDialogObserver = new MutationObserver(() => {
        const open = adminPanelDialog.open;
        if (open) injectAdminFeedback();
        wasOpen = open;
      });
      adminDialogObserver.observe(adminPanelDialog, { attributes: true, attributeFilter: ["open"] });
    }
    if (adminPanelBody) {
      const adminBodyObserver = new MutationObserver(() => injectAdminFeedback());
      adminBodyObserver.observe(adminPanelBody, { childList: true, subtree: true });
    }
    /* The admin panel can open from a click before any mutation; check it on the next frame. */
    window.setTimeout(() => {
      if (adminPanelDialog && adminPanelDialog.open) injectAdminFeedback();
    }, 300);
  }

  function start() {
    if (typeof window.socialInitExtra === "function") window.socialInitExtra();
    startObservers();
    ensureLibrarySections();
    const hash = window.location.hash;
    if (/^#\/(builder|collection|compare)(\/|\?|$)/.test(hash)) {
      window.socialRoute(hash);
    } else {
      const match = hash.match(/^#\/extension\/([\w-]+)$/);
      const ext = match ? extById(match[1]) : null;
      if (ext && detailView && !detailView.hidden) window.renderSocialDetail(ext);
    }
  }

  start();
})();
