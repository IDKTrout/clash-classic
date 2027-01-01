/* The Admin page (#/admin) and the "Your name" and "Your picture" boxes on a player's own profile.
   Nothing here decides who is an admin: the "admin" service in Supabase checks every request,
   including that this login has entered a code from an authenticator app. */
(function () {
  "use strict";
  const S = window.ClashSite;
  const { esc, sb, CFG } = S;

  // ---------- talking to the service ----------
  async function call(action, body = {}) {
    const { data } = await sb.auth.getSession();
    if (!data.session) throw new Error("Your login has run out. Log in with Discord again.");
    let res;
    try {
      res = await fetch(`${CFG.supabaseUrl}/functions/v1/admin`, {
        method: "POST",
        headers: { Authorization: `Bearer ${data.session.access_token}`, apikey: CFG.supabaseKey, "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...body }),
      });
    } catch (e) { throw new Error("Couldn't reach the server. Check your connection and try again."); }
    const out = await res.json().catch(() => ({}));
    if (!res.ok || out.error) throw Object.assign(new Error(out.error || `The server returned an error (${res.status}).`), { need: out.need });
    return out;
  }

  // Shrinks a chosen picture in the browser, which also drops hidden details such as where a photo was taken.
  // wide: for the home page. Anything taller than 5:3 has its top trimmed, so the page isn't pushed too far down.
  async function shrink(file, max, wide) {
    let bmp;
    try { bmp = await createImageBitmap(file); } catch (e) { throw new Error("That file couldn't be opened as a picture. Try a PNG, JPG or WebP."); }
    if (wide && bmp.width < 1000) throw new Error(`That picture is only ${bmp.width} pixels wide, so it would look blurry. Use one at least 1000 wide.`);
    if (wide && bmp.width < bmp.height * 1.2) throw new Error("That picture is too tall for the home page. Use one that's wider than it is tall.");
    const height = wide ? Math.min(bmp.height, Math.round(bmp.width * 0.6)) : bmp.height;
    let scale = Math.min(1, max / Math.max(bmp.width, height));
    for (let i = 0; i < 5; i++, scale *= 0.75) {
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(bmp.width * scale)); c.height = Math.max(1, Math.round(height * scale));
      const ctx = c.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bmp, 0, bmp.height - height, bmp.width, height, 0, 0, c.width, c.height);
      const blob = await new Promise((r) => c.toBlob(r, "image/webp", 0.9));
      if (blob && blob.size < 1.9 * 1024 * 1024) {
        const url = await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); });
        return { url, data: url.split(",")[1] };
      }
    }
    throw new Error("That picture is too big. Try a smaller one.");
  }
  const FILES = 'type="file" accept="image/png,image/jpeg,image/webp,image/gif"';
  const pickButton = (label, attrs = "") => `<label class="btn btn-small file-btn">${esc(label)}<input ${FILES} ${attrs}></label>`;

  // ---------- Admin page ----------
  let D = null;        // everything the service sent
  let root = null;
  let note = null;     // { text, bad } shown once at the top
  let newImage = null; // picture chosen in the open form, not saved yet
  const TABS = [["pictures", "Waiting for approval"], ["staff", "Staff"], ["players", "Players"], ["events", "Events"], ["inductees", "Hall of Fame"], ["home", "Home page"], ["history", "History"], ["admins", "Admins"]];
  const waiting = () => D.requests.length + (D.names || []).length;
  const go = (path) => { if (location.hash === `#/admin/${path}`) draw(); else location.hash = `#/admin/${path}`; };
  const where = () => location.hash.replace(/^#\/admin\/?/, "").split("/").map(decodeURIComponent);

  async function open(el) {
    root = el;
    if (window.top !== window.self) { root.innerHTML = `<p class="muted">Open clashclassic.com in its own tab to use the Admin page.</p>`; return; }
    if (!sb) { root.innerHTML = `<p class="muted">Discord login isn't set up on this site yet.</p>`; return; }
    if (!S.me()) {
      root.innerHTML = `<section class="profile-head"><h1>Admin</h1><p class="muted">Log in with Discord to use the Admin page.</p><div>${S.loginButton("btn btn-primary btn-discord")}</div></section>`;
      return;
    }
    if (D) return draw();
    root.innerHTML = `<div class="loading">Loading the Admin page…</div>`;
    await refresh();
  }
  async function refresh() {
    try { D = await call("load"); } catch (e) {
      D = null;
      if (e.need === "code") return gate(e.message, refresh);
      if (root.isConnected) root.innerHTML = `<section class="profile-head"><h1>Admin</h1><p class="muted">${esc(e.message)}</p></section>`;
      return;
    }
    S.setArt(S.HOME, "", (homePicture() || {}).url || "");
    if (root.isConnected && /^#\/admin/.test(location.hash)) draw();
  }
  function reset() { D = null; newImage = null; note = null; step = null; }

  // ---------- the code from an authenticator app ----------
  let step = null; // { factorId, next } while a code is being asked for
  const gateBox = (inner) => { if (root.isConnected) root.innerHTML = `<section class="section"><h1>Admin</h1><p class="notice bad" id="admin-note" role="status" hidden></p>${inner}</section>`; };
  const codeField = `<div class="field"><label for="f-code">6-digit code</label><input id="f-code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" required></div>`;
  async function gate(message, next) {
    const { data, error } = await sb.auth.mfa.listFactors();
    if (error) return gateBox(`<p class="muted">Couldn't check your login. Reload and try again.</p>`);
    const ready = data.totp.find((f) => f.status === "verified");
    step = { factorId: ready && ready.id, next };
    if (!ready) return gateBox(`<div class="card admin-form"><h2>Protect your admin login</h2>
        <p>Admins need a second step, so a stolen Discord login isn't enough to change the site. You'll need an authenticator app on your phone, such as Google Authenticator, Microsoft Authenticator or Authy.</p>
        <div class="form-actions"><button class="btn btn-primary" type="button" data-admin="setup-code">Set it up</button></div></div>`);
    gateBox(`<form class="card admin-form" data-form="code"><h2>Enter your code</h2><p>${esc(message)}</p>${codeField}
      <div class="form-actions"><button class="btn btn-primary" type="submit">Continue</button></div>
      <span class="hint">Lost your phone? Ask the site owner to reset your code.</span></form>`);
    const input = document.getElementById("f-code"); if (input) input.focus();
  }
  async function setupCode() {
    root.inert = true;
    try {
      const { data: had, error: failed } = await sb.auth.mfa.listFactors();
      if (failed) throw failed;
      // Clear any setup that was started but never finished.
      for (const f of had.all.filter((f) => f.status !== "verified")) await sb.auth.mfa.unenroll({ factorId: f.id });
      const { data, error } = await sb.auth.mfa.enroll({ factorType: "totp", friendlyName: "Clash Admin", issuer: "Clash Classic" });
      if (error) throw error;
      step.factorId = data.id;
      const qr = "data:image/svg+xml," + encodeURIComponent(data.totp.qr_code.replace(/^data:image\/svg\+xml;utf-8,/, ""));
      gateBox(`<form class="card admin-form" data-form="code"><h2>Set up your authenticator app</h2>
        <p>1. In the app, add an account and scan this:</p><img class="code-qr" src="${esc(qr)}" alt="QR code for your authenticator app">
        <p class="hint">Can't scan it? Type this key into the app instead: <code class="code-key">${esc(data.totp.secret)}</code></p>
        <p>2. Enter the 6-digit code the app shows. Don't share the QR code or key with anyone.</p>${codeField}
        <div class="form-actions"><button class="btn btn-primary" type="submit">Finish setup</button></div></form>`);
    } catch (e) { say(`Couldn't start the setup: ${e.message}`, true); }
    finally { root.inert = false; }
  }
  async function checkCode(typed) {
    const { factorId, next } = step;
    root.inert = true;
    try {
      const { error } = await sb.auth.mfa.challengeAndVerify({ factorId, code: typed.replace(/\s/g, "") });
      if (error) { say("That code didn't work. Codes change every 30 seconds, so try the newest one.", true); return; }
      step = null;
      root.innerHTML = `<div class="loading">Loading the Admin page…</div>`;
      await next();
    } finally { root.inert = false; }
  }

  function draw() {
    const [tab = "", key] = where();
    const now = TABS.some(([t]) => t === tab) ? tab : (waiting() ? "pictures" : "staff");
    newImage = null;
    const body = { pictures: drawPictures, staff: () => key ? staffForm(key) : drawStaff(), players: () => key ? playerForm(key) : drawPlayers(), events: () => key ? eventForm(key) : drawEvents(), inductees: () => key ? inducteeForm(key) : drawInductees(), home: drawHome, history: drawHistory, admins: drawAdmins }[now]();
    root.innerHTML = `
      <section class="section">
        <h1>Admin</h1>
        <nav class="tabs" aria-label="Admin sections">${TABS.filter(([t]) => t !== "admins" || D.me.owner).map(([t, label]) =>
          `<a class="tab ${t === now ? "active" : ""}" href="#/admin/${t}">${label}${t === "pictures" && waiting() ? ` (${waiting()})` : ""}</a>`).join("")}</nav>
        ${D.setupNeeded ? `<p class="notice bad">Saving isn't set up yet: the Google key still needs adding in Supabase. Until then the lists here are empty.</p>` : ""}
        <p class="notice ${note && note.bad ? "bad" : ""}" id="admin-note" role="status" ${note ? "" : "hidden"}>${note ? esc(note.text) : ""}</p>
      </section>
      ${body}`;
    note = null;
    S.watchPhotos();
    watchHistory();
    const search = document.getElementById("admin-search");
    if (search) search.addEventListener("input", () => { document.getElementById("admin-players").innerHTML = playerRows(search.value); S.watchPhotos(); });
  }
  function say(text, bad) {
    const el = document.getElementById("admin-note");
    if (!el) return;
    el.textContent = text; el.hidden = false; el.classList.toggle("bad", !!bad);
    el.scrollIntoView({ block: "center" });
  }
  // Runs a save, blocks double clicks, then reloads the lists.
  async function run(work, done, next) {
    root.inert = true;
    try {
      const out = await work();
      const message = { text: typeof done === "function" ? done(out) : done };
      note = message;
      await refresh();
      if (next && D) { note = message; go(next); }
    } catch (e) {
      // Ask for a code, then carry on with the same save.
      if (e.need === "code") gate(e.message, () => run(work, done, next));
      else { if (!document.getElementById("admin-note") && D) draw(); say(e.message, true); }
    } finally { root.inert = false; }
  }
  const SOON = "It shows on the site within a few minutes.";

  function drawPictures() {
    if (!waiting()) return `<p class="muted">Nothing is waiting. When a player asks for a new name or picture, it shows here first.</p>`;
    return `<section class="grid">${(D.names || []).map((r) => `<div class="card request">
        <div class="muted">${r.name !== r.player_name ? "New name" : "Remove names"}</div>
        ${r.name !== r.player_name ? `<div class="request-name">${esc(r.name)}</div>` : ""}
        <div>${r.name !== r.player_name ? "Now: " : ""}<a href="#/player/${encodeURIComponent(r.discord_id)}">${esc((playerOf({ "Discord ID": r.discord_id }) || {})["Display Name"] || r.player_name)}</a></div>
        ${r.remove.length ? `<div>Remove from “Also played as”: <b>${esc(r.remove.join(", "))}</b></div><div class="muted">Not found in any Clash roster or stats.</div>` : ""}
        <div class="muted">Sent ${esc(when(r.created_at))}</div>
        <div class="form-actions"><button class="btn btn-small btn-primary" type="button" data-admin="approve-name" data-id="${r.id}">Approve</button><button class="btn btn-small" type="button" data-admin="decline-name" data-id="${r.id}">Decline</button></div>
      </div>`).join("")}${D.requests.map((r) => {
      const p = D.players.find((x) => x["Discord ID"] === r.discord_id);
      return `<div class="card request">
        <div class="request-pics">
          <figure>${S.photo(r.player_name, p && p.Picture, "players")}<figcaption>Now</figcaption></figure>
          <figure>${S.photo(r.player_name, r.url, "players")}<figcaption>New</figcaption></figure>
        </div>
        <h3><a href="#/player/${encodeURIComponent(r.discord_id)}">${esc(r.player_name)}</a></h3>
        <div class="muted">Sent ${esc(when(r.created_at))} · <a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">See full picture</a></div>
        <div class="form-actions"><button class="btn btn-small btn-primary" type="button" data-admin="approve" data-id="${r.id}">Approve</button><button class="btn btn-small" type="button" data-admin="decline" data-id="${r.id}">Decline</button></div>
      </div>`;
    }).join("")}</section>`;
  }

  const row = (href, name, picture, folder, detail) => `<a class="card admin-row" href="${href}">${folder ? S.photo(name, picture, folder) : ""}<span><b>${esc(name)}</b><span class="muted">${esc(detail)}</span></span></a>`;
  function drawStaff() {
    return `<div class="form-actions"><a class="btn btn-small btn-primary" href="#/admin/staff/new">Add someone</a></div>
      <section class="admin-list">${D.staff.map((s, i) => row(`#/admin/staff/${i}`, s.Name, s.Picture, "staff", s.Role)).join("")}</section>`;
  }
  // Hall of Fame. A player's own name and picture are used unless a different picture is set here.
  const playerOf = (r) => r["Discord ID"] && D.players.find((p) => p["Discord ID"] === r["Discord ID"]);
  const inducteeName = (r) => (playerOf(r) || {})["Display Name"] || r.Name;
  const inducteePicture = (r) => r.Picture || (playerOf(r) || {}).Picture;
  function drawInductees() {
    const list = (D.inductees || []).map((r, i) => ({ r, i })).sort((a, b) => b.r.Year - a.r.Year || inducteeName(a.r).localeCompare(inducteeName(b.r)));
    return `<div class="form-actions"><a class="btn btn-small btn-primary" href="#/admin/inductees/new">Add an inductee</a></div>
      ${list.length ? `<section class="admin-list">${list.map(({ r, i }) => row(`#/admin/inductees/${i}`, inducteeName(r), inducteePicture(r), "players", `Class of ${r.Year}`)).join("")}</section>` : `<p class="muted">Nobody has been inducted yet.</p>`}`;
  }
  // The big picture at the top of the home page.
  const homePicture = () => D.art.find((a) => a.event_code === S.HOME);
  function drawHome() {
    return `<form class="card admin-form" data-form="home"><h2>Home page picture</h2>
      <div class="home-picture" id="home-picture">${S.splash()}</div>
      <span class="hint">Use a wide picture, about 2000 x 1200. If it's taller than that shape, some of the top is trimmed off. What you see here is what visitors will see.</span>
      <div class="form-actions">${pickButton("Choose a picture", 'data-pick="home"')}<button class="btn btn-small btn-primary" type="submit" id="home-save" hidden>Save</button><a class="btn btn-small" href="#/admin/home" data-admin="cancel-home" id="home-cancel" hidden>Cancel</a>${homePicture() ? `<button class="btn btn-small" type="button" data-admin="clear-home">Go back to the original</button>` : ""}</div></form>`;
  }
  function playerRows(q) {
    q = (q || "").trim().toLowerCase();
    const list = D.players.filter((p) => !q || `${p["Display Name"]} ${p["Other Names Used"]}`.toLowerCase().includes(q)).sort((a, b) => a["Display Name"].localeCompare(b["Display Name"]));
    return list.map((p) => row(`#/admin/players/${encodeURIComponent(p["Discord ID"])}`, p["Display Name"], p.Picture, "players", p["Other Names Used"])).join("") || `<p class="muted">No players match that.</p>`;
  }
  const drawPlayers = () => `<div class="controls"><label for="admin-search">Search <input id="admin-search" type="search" placeholder="Name or alias" autocomplete="off"></label></div><section class="admin-list" id="admin-players">${playerRows("")}</section>`;
  const drawEvents = () => `<div class="form-actions"><a class="btn btn-small btn-primary" href="#/admin/events/new">Add an event</a></div>
      <section class="admin-list">${D.events.map((e) => row(`#/admin/events/${encodeURIComponent(e.Code)}`, e.Event, "", "", [e.Game, e.Dates.length ? S.formatDates(e.Dates.map(longDate).join(", ")) : "No dates yet", e.Canceled ? "Canceled" : ""].filter(Boolean).join(" · "))).reverse().join("")}</section>`;
  const longDate = (iso) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
  const when = (t) => new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  // While History is open, it checks for new changes every few seconds.
  const HISTORY_SECONDS = 5;
  let historyTimer = null, historyBusy = false;
  const drawHistory = () => `<div id="admin-history">${historyRows()}</div>`;
  function watchHistory() {
    clearInterval(historyTimer);
    if (!document.getElementById("admin-history")) return;
    historyTimer = setInterval(checkHistory, HISTORY_SECONDS * 1000);
    checkHistory();
  }
  async function checkHistory() {
    if (!document.getElementById("admin-history")) return clearInterval(historyTimer);
    if (document.hidden || root.inert || historyBusy || !D) return;
    const was = D;
    historyBusy = true;
    try {
      const { changes } = await call("history");
      const box = document.getElementById("admin-history");
      // If something was saved or reloaded meanwhile, that list is newer than this one.
      if (!box || D !== was || root.inert || JSON.stringify(changes) === JSON.stringify(D.changes)) return;
      const focused = box.contains(document.activeElement) && document.activeElement.dataset.id;
      D.changes = changes;
      box.innerHTML = historyRows();
      const again = focused && box.querySelector(`[data-id="${focused}"]`); if (again) again.focus();
    } catch (e) {
      if (e.need === "code" && D === was && document.getElementById("admin-history")) { clearInterval(historyTimer); gate(e.message, refresh); }
      // Anything else, such as a dropped connection: try again next time.
    } finally { historyBusy = false; }
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkHistory(); });

  function historyRows() {
    if (!D.changes.length) return `<p class="muted">No changes yet. Everything saved from this page is listed here.</p>`;
    return `<section class="admin-list">${D.changes.map((c) => `<div class="card admin-row"><span><b>${esc(c.target)}</b><span class="muted">${esc(c.summary)} · <strong>${esc(c.admin_name)}</strong>, ${esc(when(c.created_at))}${c.undone_at ? ` · Undone by <strong>${esc(c.undone_by)}</strong>` : ""}</span></span>
      ${c.undone_at || c.kind === "admin" ? "" : `<button class="btn btn-small" type="button" data-admin="undo" data-id="${c.id}" aria-label="Undo: ${esc(c.summary)}, ${esc(c.target)}">Undo</button>`}</div>`).join("")}</section>`;
  }
  function drawAdmins() {
    if (!D.me.owner) return "";
    return `<section class="admin-list">${D.admins.map((a) => `<div class="card admin-row"><span><b>${esc(a.name)}</b><span class="muted">${a.is_owner ? "Owner" : "Admin"} · ${a.has_code ? "Code app set up" : "Code app not set up yet"} · ${esc(a.discord_id)}</span></span>${a.is_owner ? "" : `${a.has_code ? `<button class="btn btn-small" type="button" data-admin="reset-code" data-id="${esc(a.discord_id)}" data-name="${esc(a.name)}">Reset code</button>` : ""}<button class="btn btn-small" type="button" data-admin="remove-admin" data-id="${esc(a.discord_id)}" data-name="${esc(a.name)}">Remove</button>`}</div>`).join("")}</section>
      <form class="card admin-form" data-form="admin"><h2>Add an admin</h2>
        ${field("Name", "name", "", { required: true, max: 60 })}
        ${field("Discord ID", "id", "", { required: true, max: 22, hint: "In Discord: Settings > Advanced > turn on Developer Mode. Then right-click the person and choose Copy User ID." })}
        <div class="form-actions"><button class="btn btn-primary" type="submit">Add admin</button></div></form>`;
  }

  // ---------- forms ----------
  function field(label, name, value, o = {}) {
    const id = `f-${name.replace(/\W+/g, "-")}`;
    const attrs = `id="${id}" name="${esc(name)}" ${o.required ? "required" : ""} ${o.max ? `maxlength="${o.max}"` : ""} ${o.hint ? `aria-describedby="${id}-hint"` : ""}`;
    const input = o.options
      ? `<select ${attrs}><option value="">None</option>${[...new Set([...o.options, value].filter(Boolean))].map((x) => `<option ${x === value ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>`
      : o.rows ? `<textarea ${attrs} rows="${o.rows}">${esc(value)}</textarea>`
      : `<input ${attrs} type="${o.type || "text"}" value="${esc(value)}" autocomplete="off">`;
    return `<div class="field"><label for="${id}">${esc(label)}</label>${input}${o.hint ? `<span class="hint" id="${id}-hint">${esc(o.hint)}</span>` : ""}</div>`;
  }
  const pictureField = (name, picture, folder) => `<div class="field"><span class="field-label">Picture</span><div class="picture-field" id="picture-field" data-folder="${folder}">
      ${S.photo(name, picture, folder)}<div class="form-actions">${pickButton("Choose a picture", 'data-pick="form"')}${picture ? `<button class="btn btn-small" type="button" data-admin="clear-picture">Remove picture</button>` : ""}</div></div>
      <input type="hidden" name="Picture" value="${esc(picture)}"></div>`;
  const actions = (back, extra = "") => `<div class="form-actions"><button class="btn btn-primary" type="submit">Save</button><a class="btn" href="#/admin/${back}">Cancel</a>${extra}</div>`;

  function staffForm(key) {
    const s = key === "new" ? { Name: "", Role: "", Picture: "", Socials: "", Bio: "" } : D.staff[+key];
    if (!s) return `<p class="muted">That person isn't on the list any more.</p>`;
    return `<form class="card admin-form" data-form="staff" data-key="${esc(key)}"><h2>${key === "new" ? "Add someone" : esc(s.Name)}</h2>
      ${field("Name", "Name", s.Name, { required: true, max: 60 })}
      ${field("Role", "Role", s.Role, { max: 200, hint: "More than one? Put a comma between them." })}
      ${pictureField(s.Name, s.Picture, "staff")}
      ${field("Socials", "Socials", s.Socials, { rows: 3, max: 1000, hint: "One link per line." })}
      ${field("Bio", "Bio", s.Bio, { rows: 4, max: 1000 })}
      ${actions("staff", key === "new" ? "" : `<button class="btn btn-danger" type="button" data-admin="remove-staff" data-key="${esc(key)}">Remove from staff</button>`)}</form>`;
  }
  function inducteeForm(key) {
    const isNew = key === "new";
    const r = isNew ? { "Discord ID": "", Name: "", Year: String(new Date().getFullYear()), Reason: "", Picture: "" } : (D.inductees || [])[+key];
    if (!r) return `<p class="muted">That person isn't on the list any more.</p>`;
    const players = [...D.players].sort((a, b) => a["Display Name"].localeCompare(b["Display Name"]));
    const id = r["Discord ID"];
    return `<form class="card admin-form" data-form="inductee" data-key="${esc(key)}"><h2>${isNew ? "Add an inductee" : esc(inducteeName(r))}</h2>
      <div class="field"><label for="f-player">Player</label><select id="f-player" name="Discord ID" aria-describedby="f-player-hint"><option value="">Not a player</option>${id && !playerOf(r) ? `<option value="${esc(id)}" selected>${esc(r.Name)} (not in the Players tab)</option>` : ""}${players.map((p) => `<option value="${esc(p["Discord ID"])}" ${p["Discord ID"] === id ? "selected" : ""}>${esc(p["Display Name"])}</option>`).join("")}</select>
        <span class="hint" id="f-player-hint">Their titles, stats and records fill in by themselves. Pick "Not a player" for someone like a caster or organizer.</span></div>
      <div id="inductee-name" ${id ? "hidden" : ""}>${field("Name", "Name", r.Name, { max: 60 })}</div>
      ${field("Year", "Year", r.Year, { required: true, max: 4, hint: "The class they belong to, like 2026." })}
      ${field("Reason", "Reason", r.Reason, { required: true, rows: 5, max: 1000, hint: "Why they were chosen. Everyone can see this." })}
      ${pictureField(inducteeName(r), r.Picture, "players")}
      <span class="hint">Leave the picture empty to use the one from their player profile.</span>
      ${actions("inductees", isNew ? "" : `<button class="btn btn-danger" type="button" data-admin="remove-inductee" data-key="${esc(key)}">Remove from Hall of Fame</button>`)}</form>`;
  }
  function playerForm(id) {
    const p = D.players.find((x) => x["Discord ID"] === id);
    if (!p) return `<p class="muted">That player isn't in the sheet.</p>`;
    return `<form class="card admin-form" data-form="player" data-key="${esc(id)}"><h2>${esc(p["Display Name"])}</h2>
      ${field("Display name", "Display Name", p["Display Name"], { required: true, max: 60 })}
      ${pictureField(p["Display Name"], p.Picture, "players")}
      ${field("Socials", "Socials", p.Socials, { max: 1000 })}
      ${field("Other names used", "Other Names Used", p["Other Names Used"], { max: 500, hint: "Put a comma between names." })}
      ${actions("players")}</form>`;
  }
  const dateRow = (iso) => `<div class="date-row"><input type="date" name="Dates" value="${esc(iso)}" min="2020-01-01" max="2099-12-31" aria-label="Event date"><button class="btn btn-small" type="button" data-admin="drop-date">Remove</button></div>`;
  function eventForm(code) {
    const isNew = code === "new";
    const e = isNew ? { Code: "", Event: "", Game: "", "Winning Team": "", "Runner Up": "", "Third Place": "", Notes: "", Canceled: false, "Sign Up Link": "", Dates: [] } : D.events.find((x) => x.Code === code);
    if (!e) return `<p class="muted">That event isn't in the sheet.</p>`;
    const teams = D.teams[e.Event] || [];
    const place = (label, name) => field(label, name, e[name], teams.length ? { options: teams } : { max: 80 });
    return `<form class="card admin-form" data-form="event" data-key="${esc(code)}"><h2>${isNew ? "Add an event" : esc(e.Event)}</h2>
      ${isNew ? field("Event name", "Event", "", { required: true, max: 60, hint: "Check the spelling: it can't be changed here later, because the stats use it." }) + field("Short code", "Code", "", { required: true, max: 20, hint: "Like CC11. It's used in the page link." }) : ""}
      ${field("Games", "Game", e.Game, { max: 200, hint: "More than one? Put a comma between them." })}
      <div class="field"><span class="field-label">Dates</span><div id="dates">${e.Dates.map(dateRow).join("")}</div><div><button class="btn btn-small" type="button" data-admin="add-date">Add a day</button></div>
        <span class="hint">The status (Upcoming, Running, Finished) is worked out from these. It says Registration Open once there's a sign-up link.</span></div>
      <label class="check"><input type="checkbox" name="Canceled" ${e.Canceled ? "checked" : ""}> Canceled</label>
      ${field("Sign-up link", "Sign Up Link", e["Sign Up Link"], { type: "url", max: 500, hint: "Adding a link opens sign-ups on the site and in the Discord bot. Leave it empty to keep them closed." })}
      ${isNew ? "" : place("Winning team", "Winning Team") + place("Runner up", "Runner Up") + place("Third place", "Third Place")}
      ${field("Notes", "Notes", e.Notes, { rows: 3, max: 1000, hint: "Shown on the event's page." })}
      ${actions("events")}</form>
      ${isNew ? "" : `<section class="section"><h2>Logos</h2><p class="muted">These save as soon as you choose a picture.</p><div class="grid">
        ${artCard(e, "")}${teams.map((t) => artCard(e, t)).join("")}</div></section>`}`;
  }
  function artCard(e, team) {
    const up = D.art.find((a) => a.event_code === e.Code && a.team === team);
    const src = up ? up.url : S.builtInArt(e.Code, team);
    const attrs = `data-event="${esc(e.Code)}" data-team="${esc(team)}"`;
    return `<div class="card art-card"><div class="art-pic">${src ? `<img src="${esc(src)}" alt="">` : `<span class="muted">No picture</span>`}</div><b>${esc(team || `${e.Event} logo`)}</b>
      <div class="form-actions">${pickButton(src ? "Replace" : "Add", `data-pick="art" ${attrs}`)}${up ? `<button class="btn btn-small" type="button" data-admin="clear-art" ${attrs}>Remove</button>` : ""}</div></div>`;
  }

  async function submit(form) {
    const kind = form.dataset.form, key = form.dataset.key, fd = new FormData(form);
    if (kind === "my-name") return sendName(fd);
    if (kind === "code") return checkCode(fd.get("code"));
    if (kind === "admin") return run(() => call("add-admin", { id: fd.get("id"), name: fd.get("name") }), `${fd.get("name").trim()} is now an admin.`);
    if (kind === "home") {
      if (!newImage) return say("Choose a picture first.", true);
      const image = newImage.data;
      return run(() => call("art", { event: S.HOME, team: "", image }), "Saved. It's on the home page now. Anyone with the site already open sees it after a refresh.");
    }
    const before = key === "new" ? null : kind === "staff" ? D.staff[+key] : kind === "inductee" ? D.inductees[+key] : kind === "player" ? D.players.find((p) => p["Discord ID"] === key) : D.events.find((e) => e.Code === key);
    const after = { ...(before || {}) };
    for (const [k, v] of fd) if (k && k !== "Dates" && typeof v === "string") after[k] = v.replace(/\r\n/g, "\n");
    if (kind === "event") { after.Dates = fd.getAll("Dates").filter(Boolean); after.Canceled = fd.has("Canceled"); }
    if (kind === "inductee" && !after["Discord ID"] && !after.Name.trim()) return say("Pick a player, or type a name.", true);
    const image = newImage ? newImage.data : undefined;
    const back = { staff: "staff", player: "players", event: "events", inductee: "inductees" }[kind];
    return run(() => call("save", { kind, before, after, image }), (out) => out.unchanged ? "Nothing was different, so nothing was saved." : `Saved. ${SOON}`, back);
  }

  document.addEventListener("submit", (ev) => {
    const form = ev.target.closest("[data-form]");
    if (form) { ev.preventDefault(); submit(form); }
  });
  document.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-admin]");
    if (!b) return;
    const id = b.dataset.id;
    switch (b.dataset.admin) {
      case "approve": return run(() => call("decide", { id, approve: true }), `Approved. ${SOON}`);
      case "decline": return run(() => call("decide", { id, approve: false }), "Declined. The player can send a different one.");
      case "approve-name": return run(() => call("decide-name", { id, approve: true }), `Approved. ${SOON}`);
      case "decline-name": return run(() => call("decide-name", { id, approve: false }), "Declined. The player can ask for a different one.");
      case "undo": return run(() => call("undo", { id }), `Undone. ${SOON}`);
      case "setup-code": return setupCode();
      case "reset-code": return confirm(`Reset the code for ${b.dataset.name}? Check it's really them asking first, such as on a voice call.`) && run(() => call("reset-code", { id }), `${b.dataset.name} will set up a new code next time they open the Admin page.`);
      case "remove-admin": return confirm(`Remove ${b.dataset.name} as an admin?`) && run(() => call("remove-admin", { id }), `${b.dataset.name} is no longer an admin.`);
      case "remove-staff": { const s = D.staff[+b.dataset.key]; return confirm(`Remove ${s.Name} from the staff list? You can undo this from History.`) && run(() => call("save", { kind: "staff", before: s, remove: true }), `Removed ${s.Name}. ${SOON}`, "staff"); }
      case "remove-inductee": { const r = D.inductees[+b.dataset.key], name = inducteeName(r); return confirm(`Remove ${name} from the Hall of Fame? You can undo this from History.`) && run(() => call("save", { kind: "inductee", before: r, remove: true }), `Removed ${name}. ${SOON}`, "inductees"); }
      case "clear-art": return run(async () => { await call("art", { event: b.dataset.event, team: b.dataset.team }); S.setArt(b.dataset.event, b.dataset.team, ""); }, "Removed the uploaded picture.");
      case "cancel-home": ev.preventDefault(); return draw();
      case "clear-home": return confirm("Take down the uploaded picture and show the original again? You can undo this from History.") && run(() => call("art", { event: S.HOME, team: "" }), "The original picture is back on the home page.");
      case "clear-picture": {
        newImage = null;
        const box = document.getElementById("picture-field");
        const img = box.querySelector(".photo img"); if (img) img.remove();
        box.parentElement.querySelector('[name="Picture"]').value = ""; b.remove(); return;
      }
      case "add-date": { const box = document.getElementById("dates"); box.insertAdjacentHTML("beforeend", dateRow("")); box.lastElementChild.querySelector("input").focus(); return; }
      case "drop-date": return b.closest(".date-row").remove();
      case "withdraw-name": return name(() => call("withdraw-name"));
      case "withdraw": return mine(() => call("withdraw-picture"));
    }
  });
  document.addEventListener("change", async (ev) => {
    if (ev.target.id === "f-player") { document.getElementById("inductee-name").hidden = !!ev.target.value; return; }
    const input = ev.target.closest("[data-pick]");
    const file = input && input.files[0];
    if (!file) return;
    input.value = "";
    if (input.dataset.pick === "mine") return mine(async () => call("send-picture", { image: (await shrink(file, 600)).data }));
    if (input.dataset.pick === "art") {
      const { event, team } = input.dataset;
      return run(async () => { const out = await call("art", { event, team, image: (await shrink(file, 1000)).data }); S.setArt(event, team, out.url); }, "Saved the picture.");
    }
    if (input.dataset.pick === "home") {
      try {
        const pic = await shrink(file, 2000, true);
        const box = document.getElementById("home-picture");
        if (!box) return;
        newImage = pic;
        box.innerHTML = `<img class="splash uploaded" src="${esc(pic.url)}" alt="The picture you chose">`;
        document.getElementById("home-save").hidden = document.getElementById("home-cancel").hidden = false;
        document.getElementById("admin-note").hidden = true;
      } catch (e) { say(e.message, true); }
      return;
    }
    try {
      newImage = await shrink(file, 600);
      const ph = document.querySelector("#picture-field .photo");
      const old = ph.querySelector("img"); if (old) old.remove();
      const img = new Image(); img.alt = ""; img.src = newImage.url; ph.append(img);
    } catch (e) { say(e.message, true); }
  });

  // ---------- "Your picture" on a player's own profile ----------
  let slot = null;
  function drawMine(r, error) {
    if (!slot || !slot.isConnected) return;
    const text = r.status === "pending" ? "Your new picture is waiting for an admin to approve it. Only you and the admins can see it."
      : r.status === "declined" ? "Your last picture wasn't approved. You can send a different one."
      : "Want a different picture? Send one in, and it goes on your profile once an admin approves it.";
    slot.innerHTML = `<div class="card my-picture">${r.status === "pending" && r.url ? S.photo("", r.url, "players") : ""}
      <div><b>Your picture</b><span class="muted" role="status">${esc(text)}</span>${error ? `<span class="notice bad" role="alert">${esc(error)}</span>` : ""}
      <div class="form-actions">${pickButton(r.status === "pending" ? "Send a different one" : "Choose a picture", 'data-pick="mine"')}${r.status === "pending" ? `<button class="btn btn-small" type="button" data-admin="withdraw">Cancel request</button>` : ""}</div></div></div>`;
    S.watchPhotos();
  }
  let last = { status: null };
  async function mine(work) {
    slot.inert = true;
    try { last = await work(); drawMine(last); } catch (e) { drawMine(last, e.message); }
    finally { slot.inert = false; }
  }
  function myPicture(el) {
    slot = el; last = { status: null };
    // Can't check? Leave the box out rather than show an error on someone's profile.
    call("my-picture").then((r) => { last = r; drawMine(r); }).catch((e) => console.warn("Your picture:", e.message));
  }

  // ---------- "Your name" on a player's own profile ----------
  let nameBox = null, lastName = { status: null };
  const quoted = (list) => list.map((n) => `“${n}”`).join(", ");
  function drawName(r, error, typed = { name: "", remove: [] }) {
    if (!nameBox || !nameBox.isConnected || !r.names) return;
    const waiting = r.status === "pending", renaming = waiting && r.name !== r.current;
    const asked = `You asked to ${[renaming ? `be called “${r.name}”` : "", waiting && r.remove.length ? `remove ${quoted(r.remove)}` : ""].filter(Boolean).join(" and ")}. It's waiting for an admin to approve it.`;
    const free = r.names.filter((n) => !n.used);
    nameBox.innerHTML = `<form class="card my-picture" data-form="my-name"><div><b>Your name</b>
      <span class="muted" role="status">${esc(waiting ? asked : r.status === "declined" ? "Your last request wasn't approved. You can ask for something different."
        : "Want to go by a different name here? Ask for one, and it shows across the site once an admin approves it.")}</span>
      ${error ? `<span class="notice bad" role="alert">${esc(error)}</span>` : ""}
      ${waiting ? `<div class="form-actions"><button class="btn btn-small" type="button" data-admin="withdraw-name">Cancel request</button></div>`
        : `<div class="field"><label for="f-my-name">Preferred name</label><input id="f-my-name" name="name" maxlength="32" autocomplete="nickname" value="${esc(typed.name)}"></div>
      ${free.length ? `<fieldset class="name-list"><legend>Remove from “Also played as”</legend>
        ${free.map((n) => `<label class="check"><input type="checkbox" name="remove" value="${esc(n.name)}" ${typed.remove.includes(n.name) ? "checked" : ""}> ${esc(n.name)}${n.name === r.current ? ' <span class="muted">(once your new name is approved)</span>' : ""}</label>`).join("")}</fieldset>` : ""}
      <span class="hint">Names you've played under in a Clash always stay on your profile.</span>
      <div class="form-actions"><button class="btn btn-small" type="submit">Send request</button></div>`}</div></form>`;
  }
  async function name(work, typed) {
    nameBox.inert = true;
    try { lastName = await work(); drawName(lastName); } catch (e) { drawName(lastName, e.message, typed); }
    finally { nameBox.inert = false; }
  }
  function sendName(fd) {
    const typed = { name: fd.get("name"), remove: fd.getAll("remove") };
    return name(() => call("send-name", typed), typed);
  }
  function myName(el) {
    nameBox = el; lastName = { status: null };
    call("my-name").then((r) => { lastName = r; drawName(r); }).catch((e) => console.warn("Your name:", e.message));
  }

  window.ClashAdmin = { open, reset, myPicture, myName };
})();
