/* ============================================================
   LeadMi · Settings (all-stores admins only)
   The Settings window: the menu down the side, its panes, and what Save writes.

   PANES is the list of what's in it. To add a pane, add a row there and its markup in BODY (or leave the body empty and
   give it a draw function). What a pane needs to know:
     save   the pane has fields that wait for Save settings, so the bar at the bottom shows; the text says what waits
     full   the pane gets the whole screen: these lists are made to be screenshotted, one District Manager's card at a time
     draw   runs each time the pane is opened
   Uploads, Sales history, Home ZIPs and Name spelling are drawn by uploads.js, sales.js, closer.js and labor.js.

   Save settings writes config/app in one go, from every pane that has fields. Admins (config/admins) and Salaries
   (config/pay) save as soon as they're changed. Who is an admin, and what that allows, is decided in index.html.
   ============================================================ */
(function (root) {
  "use strict";
  const $ = id => document.getElementById(id);
  const all = sel => [...document.querySelectorAll("#setModal " + sel)];
  const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many || one + "s"}`;

  /* ---------- what's in the window ---------- */
  const PANES = [
    { group: "Set up", key: "access", label: "People & access", save: "<b>Who can edit</b> waits for Save settings. Admins and Salaries save right away." },
    { group: "Set up", key: "stores", label: "Stores", save: "Changes wait for Save settings." },
    { group: "Set up", key: "certs", label: "Certificates", save: "Changes wait for Save settings." },
    { group: "Data", key: "uploads", label: "Uploads", draw: () => root.LMUploads && LMUploads.pane() },
    { group: "Data", key: "sales", label: "Sales history" },
    { group: "Lists to fix", key: "homes", label: "Home ZIPs", full: true, draw: () => root.renderHomePane && renderHomePane() },
    { group: "Lists to fix", key: "spell", label: "Name spelling", full: true, draw: () => root.renderSpellPane && renderSpellPane() }
  ];
  // Labor formulas open in windows of their own
  const TOOLS = [
    { group: "Labor formulas", key: "tune", label: "Tune people formula", open: () => root.LMOpenTuner && LMOpenTuner() },
    { group: "Labor formulas", key: "cstune", label: "Tune C-store labor", open: () => root.LMCLabor && LMCLabor.open() },
    { group: "Labor formulas", key: "csplans", label: "C-store coverage plans", open: () => root.LMCsPlan && LMCsPlan.open() }
  ];
  const GROUPS = [...new Set(PANES.concat(TOOLS).map(x => x.group))].map(g => [g, PANES.concat(TOOLS).filter(x => x.group === g)]);
  let now = "access";

  // One block of settings: a title, what it means behind the "i", something on the right, and the fields
  const block = (title, tip, body, o = {}) => `<section class="set-block ${o.cls || ""}"${o.id ? ` id="${o.id}"` : ""}>
    <div class="set-h"><h4>${title}</h4>${tip ? tipHtml(tip) : ""}${o.right ? `<span class="r">${o.right}</span>` : ""}</div>${body}</section>`;
  const field = (label, control, o = {}) => `<div class="fg"${o.id ? ` id="${o.id}" hidden` : ""}><label for="${o.for}"${o.labelId ? ` id="${o.labelId}"` : ""}>${label}</label>${control}</div>`;
  const pwField = (label, id) => field(label, `<input type="password" id="${id}" autocomplete="new-password">`, { for: id });

  const BODY = {
    access: () => `<div class="set-cols">
      <div class="set-stack">
        ${block("Admins", "Admins see home ZIPs, and pay if it's on below, and can edit, for the stores you pick.\nOnly all-stores admins can upload files, sync FindMi or open Settings.\nUntick someone to end their admin access. They go back to their FindMi role.\nChanges save right away.",
          `<div id="admList" class="set-list"></div>
          <div class="set-add"><select id="admPick" aria-label="Person to make an admin"></select><select id="admScope" aria-label="Stores they are admin for"></select><button class="btn xs" id="admAdd">+ Make admin</button></div>
          <div class="err" id="admErr"></div>`)}
        ${block("Salaries", "Only admins ever see what someone earns, at Burger Kings and C-stores alike.\nOff hides salaries and hourly rates from every admin except IT Support.\nOnly IT Support can change this. It saves right away.",
          `<div class="set-list"><label class="set-row"><input type="checkbox" id="paySwitch"><span class="pn">Admins can see salaries<small>Salaries and hourly rates, in both divisions</small></span><span class="tagx" id="payTag"></span></label></div>
          <div class="err" id="payErr"></div>`)}
        ${block("Who sets C-store hours limits", "Each C-store's coverage plan has a weekly limit of hourly hours.\nAdmins can always change it. Tick anyone else who should, like a VP or a Director.\nEveryone else with the store sees the limit but can't change it.\nChanges save right away.",
          `<input type="search" id="limSearch" placeholder="Search people" aria-label="Search people"><div id="limList" class="set-list"></div><div class="err" id="limErr"></div>`, { right: `<span id="limCount"></span>` })}
        ${block("Employee phones, emails and Paycom codes", "Only admins can see them.\nNames, stores, certificates and notes stay.\nSign-in isn't affected: it uses FindMi's own contacts.", `<div id="contactPane"></div>`)}
      </div>
      ${block("Who can edit", "Everyone is view only unless you tick them here. Admins can always edit.\nEditors can change certificates, talent notes and bench plans for their own stores.\nClick Save settings to apply.",
        `<input type="search" id="edSearch" placeholder="Search people or stores" aria-label="Search people or stores"><div id="edList" class="set-list"></div>`, { cls: "fill", right: `<span id="edCount"></span>` })}
    </div>
    ${block("Sign-in passwords", "Change a role's password here when FixMi's changes.\nLeave a box blank to keep it.\nOnly a scrambled copy (hash) is saved.",
      `<div class="set-fields">${pwField("Overwatch (admin)", "spAdmin")}${pwField("Director", "spDirector")}${pwField("District Manager", "spCoach")}${pwField("Support", "spSupport")}${pwField("Viewer", "spViewer")}
        ${field("Store password prefix / suffix", `<div class="set-pair"><input id="spPre" autocomplete="off"><input id="spSuf" autocomplete="off" aria-label="Store password suffix"></div>`, { for: "spPre" })}</div>
      <div class="err" id="spErr"></div><button class="btn xs" id="spSave">Update sign-in passwords</button>`, { id: "pwSection" })}
    ${block("Email someone their login", "Pick anyone in FindMi.\nLeadMi writes the app link and how they sign in.\nThen it opens the message in your email app, or copies it.",
      `<div class="set-cols login"><div>
        ${field("Who", `<select id="lgWho"></select>`, { for: "lgWho" })}
        ${field("Role password", `<input type="password" id="lgPw" autocomplete="off" placeholder="Type it once; it isn't saved">`, { for: "lgPw", id: "lgPwBox", labelId: "lgPwLabel" })}
        ${field("To", `<input id="lgTo" autocomplete="off">`, { for: "lgTo" })}
        ${field("Subject", `<input id="lgSubj" autocomplete="off">`, { for: "lgSubj" })}
        <p class="set-note" id="lgInfo"></p>
        <button class="btn xs primary" id="lgSend">✉ Open in email</button> <button class="btn xs" id="lgCopy">Copy message</button>
      </div>${field("Message", `<textarea id="lgBody"></textarea>`, { for: "lgBody" })}</div>`)}`,

    stores: () => `<div class="set-cols">
      ${block("Store number aliases", "Use this when payroll's store number is different from FindMi's.\nMatches by name are made for you and listed below. Check them.\nFor stores that didn't match, pick the FindMi store.",
        `<div class="set-edit h alias"><span>Payroll number</span><span>FindMi store</span></div><div id="aliasRows"></div><button class="btn xs" id="aliasAdd">+ Add alias</button>`)}
      <div class="set-stack">
        ${block("Manager hours at C-stores", `How long a manager should be on the clock each day.\nEvery C-store starts at 10 hours Monday to Friday, 5 on Saturday and Sunday off.\nEvery "no manager" alert and every coverage plan's salaried hours follow this.\nAround the clock: the alert looks at every shift.\nSet hours: a day counts as short when managers worked under 80% of its hours. A day set to 0 never alerts.\nOpen Stores that differ to give one store its own hours.`,
          `<div id="csMgrRows"></div>`)}
        ${block("Old C-store names", "Files can still use a name a C-store had before.\nType that name, pick today's store and save. Then load the file again.\nNames from the last upload that no store matched are listed for you.",
          `<div class="set-edit h"><span>Name in the file</span><span>Today's store</span></div><div id="csNameRows"></div><button class="btn xs" id="csNameAdd">+ Add old name</button>`)}
      </div>
    </div>`,

    certs: () => `<div class="set-cols narrow">
      <div class="set-stack">
        ${block("Certificate catalog", `Give each certificate a name and how many months it stays valid.\nLeave months blank if it never expires.\nDeleting one removes the requirement. Files already uploaded stay under "Other certificates".`,
          `<div class="set-edit h ct"><span>Certificate</span><span>Months valid</span></div><div id="certRows"></div><button class="btn xs" id="certAdd">+ Add certificate</button>`)}
        ${block("Compliance thresholds", "", `<div class="set-lines">
          <label>Expiring soon, within <span><input id="sWarnDays" type="number"> days</span></label>
          <label>Green at or above <span><input id="sGreen" type="number"> %</span></label>
          <label>Amber at or above <span><input id="sAmber" type="number"> %</span></label></div>`)}
      </div>
      ${block("Required by position", "Tick the certificates each position must hold.\nPeople in training follow their position's row, unless you tick the trainee row differently.", `<div id="reqGrid"></div>
        <p class="set-note">A trainee row with nothing ticked means trainees follow the main row.</p>`)}
    </div>`
  };
  const PANE_ID = { uploads: "setPaneUploads", sales: "setPaneSales", homes: "setPaneHomes", spell: "setPaneSpell" };

  function build() {
    const st = document.createElement("style"); st.textContent = CSS; document.head.appendChild(st);
    const item = x => `<button type="button" data-go="${x.key}">${esc(x.label)}${x.open ? '<span aria-hidden="true">↗</span>' : ""}</button>`;
    document.body.insertAdjacentHTML("beforeend", `<div class="backdrop" id="setModal"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="setTitle">
      <div class="mh"><h3 id="setTitle">Settings</h3><select id="setJump" aria-label="Settings section">${GROUPS.map(([g, L]) => `<optgroup label="${esc(g)}">${L.map(x => `<option value="${x.key}">${esc(x.label)}</option>`).join("")}</optgroup>`).join("")}</select><button class="x" data-close aria-label="Close">×</button></div>
      <div class="set-main">
        <nav class="set-nav" aria-label="Settings sections">${GROUPS.map(([g, L]) => `<h4>${esc(g)}</h4>${L.map(item).join("")}`).join("")}</nav>
        <div class="mb">${PANES.map(p => `<div class="set-pane" data-pane="${p.key}"${PANE_ID[p.key] ? ` id="${PANE_ID[p.key]}"` : ""}>${BODY[p.key] ? BODY[p.key]() : ""}</div>`).join("")}</div>
      </div>
      <div class="mf"><span class="set-wait" id="setWait"></span><span class="err" id="setErr" role="alert"></span><button class="btn" data-close>Cancel</button><button class="btn primary" id="setSave">Save settings</button></div>
    </div></div>`);
    const on = (id, ev, fn) => $(id).addEventListener(ev, fn);
    $("setModal").addEventListener("click", e => {
      const go = e.target.closest("[data-go]"); if (go) return show(go.dataset.go);
      if (e.target.closest("[data-close]")) return closeModal("setModal");
      const rm = e.target.closest("[data-remove]"); if (rm) { const row = rm.parentNode, cert = row.parentNode.id === "certRows"; row.remove(); if (cert) drawReqs(); }
    });
    on("setJump", "change", e => show(e.target.value));
    on("setSave", "click", save);
    on("admList", "change", e => { const t = e.target; t.disabled = true; saveAdmin(t.dataset.email, t.type === "checkbox" ? t.checked : true, t.type === "checkbox" ? scopeOf(t.dataset.email) : t.value); });
    on("admAdd", "click", addAdmin);
    on("paySwitch", "change", savePay);
    on("edSearch", "input", filterEditors);
    on("limSearch", "input", () => { const q = $("limSearch").value.toLowerCase().trim(); all("#limList .set-row").forEach(r => { r.hidden = !r.dataset.s.includes(q); }); });
    on("limList", "change", e => saveLimiter(e.target));
    on("edList", "change", e => tickEditor(e.target));
    on("spSave", "click", () => saveAuthSetup("sp"));
    on("lgWho", "change", pickLogin); on("lgPw", "input", composeLogin); on("lgSend", "click", sendLogin); on("lgCopy", "click", copyLogin);
    on("aliasAdd", "click", () => addAlias()); on("csNameAdd", "click", () => addCsName());
    on("certAdd", "click", () => { addCert(); drawReqs(); $("certRows").lastChild.querySelector("input").focus(); });
    on("certRows", "input", e => { if (e.target.classList.contains("ck-label")) drawReqs(); });
    on("csMgrRows", "change", e => { if (e.target.classList.contains("cm-how")) e.target.closest(".cm-row").classList.toggle("set", e.target.value === "set"); });
  }

  /* ---------- opening it and moving around ---------- */
  const isOpen = () => $("setModal").classList.contains("active");
  function open() {
    if (!isAllAdmin()) return;
    if (!unlocked) { openPw(); return; }
    drawContacts(); drawAdmins(); drawEditors(); drawLogins(); drawLimiters();
    $("pwSection").hidden = CODE_MODE === true;   // no passwords while sign-in is by emailed code
    $("spPre").placeholder = (AUTH && AUTH.storePrefix) || "prefix"; $("spSuf").placeholder = (AUTH && AUTH.storeSuffix) || "suffix";
    drawAliases(); drawCsNames(); drawCsMgr();
    reqs = null; $("reqGrid").innerHTML = ""; $("certRows").innerHTML = "";
    Object.entries(config.certs).forEach(([k, c]) => addCert(k, c)); drawReqs();
    $("sWarnDays").value = config.warnDays || 30; $("sGreen").value = config.greenPct || 90; $("sAmber").value = config.amberPct || 70;
    if (root.renderSalesPane) renderSalesPane();
    $("setErr").textContent = "";
    show(now);
    $("setModal").classList.add("active");
  }
  function show(key) {
    const tool = TOOLS.find(x => x.key === key);
    if (tool) { $("setJump").value = now; closeModal("setModal"); return tool.open(); }
    const p = PANES.find(x => x.key === key), moved = now !== key; now = key;
    all(".set-pane").forEach(el => el.classList.toggle("on", el.dataset.pane === key));
    all("[data-go]").forEach(b => { if (b.dataset.go === key) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
    $("setJump").value = key;
    $("setModal").querySelector(".modal").classList.toggle("full", !!p.full);
    $("setModal").querySelector(".mf").hidden = !p.save; $("setWait").innerHTML = p.save || "";
    if (moved) $("setModal").querySelector(".mb").scrollTop = 0;
    if (p.draw) p.draw();
  }

  /* ---------- rows of fields: a list of { inputs, × } that Save reads back ---------- */
  function addRow(box, cls, html, key) {
    const d = document.createElement("div"); d.className = "set-edit " + cls; if (key) d.dataset.key = key;
    d.innerHTML = html + `<button type="button" class="x" title="Remove" aria-label="Remove" data-remove>×</button>`;
    $(box).appendChild(d);
  }
  const rowsOf = box => all(`#${box} .set-edit`);
  const options = (list, on) => list.map(([v, t]) => `<option value="${esc(v)}"${v === on ? " selected" : ""}>${esc(t)}</option>`).join("");

  /* ---------- Stores ---------- */
  function drawAliases() {
    $("aliasRows").innerHTML = "";
    const saved = config.storeAliases || {}, seen = new Set(Object.keys(saved)), found = {};
    Object.keys(saved).forEach(k => addAlias(k, saved[k]));
    // payroll stores FindMi doesn't have: matched by name (to confirm), or not matched (to pick)
    Object.values(employees).forEach(e => {
      const n = e.status !== "T" && e.storeNum ? digits(e.storeNum) : ""; if (!n || storeIndex[n] || seen.has(n)) return;
      (found[n] = found[n] || { desc: e.storeDesc || "", n: 0, hit: resolveStore(e) }).n++;
    });
    Object.keys(found).sort().forEach(n => { const f = found[n];
      addAlias(n, f.hit ? f.hit.num : "", `${esc(f.desc)} · ${plural(f.n, "person", "people")} ${f.hit ? '<span class="pill info">matched by name, save to confirm</span>' : '<span class="pill warn">no match</span>'}`); });
  }
  function addAlias(payroll, store, hint) {
    const stores = Object.values(storeIndex).sort((a, b) => a.name.localeCompare(b.name)).map(s => [s.num, s.name]);
    addRow("aliasRows", "alias", `<input class="al-pay" placeholder="Payroll #" aria-label="Payroll store number" value="${esc(payroll || "")}"><select class="al-fm" aria-label="FindMi store">${options([["", "Not a restaurant, skip"]].concat(stores), digits(store || ""))}</select>${hint ? `<small>${hint}</small>` : ""}`);
  }
  function readAliases() { const o = {}; rowsOf("aliasRows").forEach(r => { const p = digits(r.querySelector(".al-pay").value), f = r.querySelector(".al-fm").value; if (p && f) o[p] = f; }); return o; }

  function drawCsNames() {
    $("csNameRows").innerHTML = "";
    const saved = LMCStore.oldNames();
    Object.keys(saved).sort().forEach(n => addCsName(n, saved[n]));
    LMCSales.whole().then(W => {   // names in the last upload that no store matched
      const I = root.LeadMiSalesIndex || W, have = new Set(all("#csNameRows .cn-old").map(x => x.value));
      [...new Set(["cstore", "cstorePunches"].flatMap(k => (I[k] || {}).unknown || []))].filter(n => !have.has(n) && LMCStore.codeByName(n) === "").forEach(n => addCsName(n, "", true));
    }).catch(e => console.warn("old C-store names", e));
  }
  function addCsName(name, code, found) {
    addRow("csNameRows", "", `<input class="cn-old" placeholder="Name in the file" aria-label="Name in the file" value="${esc(name || "")}"><select class="cn-now" aria-label="Today's store">${options([["", "Pick today's store"]].concat(LMCStore.all().map(s => [s.code, s.name])), code)}</select>${found ? '<small>In the last upload <span class="pill warn">no store matched</span></small>' : ""}`);
  }
  function readCsNames() { const o = {}; rowsOf("csNameRows").forEach(r => { const n = r.querySelector(".cn-old").value.replace(/\s+/g, " ").trim(), c = r.querySelector(".cn-now").value; if (n && c) o[n] = c; }); return o; }

  // Manager hours: one row per Director over C-stores, or per District Manager where there's no Director, and under it each store that differs (cstore.js, mgrLeads)
  const MGR_DAYS = [["Mon to Fri", 1], ["Sat", 6], ["Sun", 0]], MGR_USUAL = [0, 10, 10, 10, 10, 10, 5], MGR_HOW = [["always", "Around the clock"], ["set", "Set hours"]];
  function mgrStart(codes) {
    const L = root.LMShiftLead, s = L && L.gmStarts ? L.gmStarts(codes) : null; if (!s) return "";
    return (codes.length > 1 ? "GMs usually start " : "GM usually starts ") + (s.from === s.to ? "at " + s.from : `from ${s.from} to ${s.to}`);
  }
  function mgrRow(id, name, sub, how, hours, picks) {
    return `<div class="cm-row${how === "set" ? " set" : ""}" data-id="${esc(id)}"><div class="pn">${esc(name)}<small>${esc(sub)}</small></div>
      <select class="cm-how" aria-label="Manager hours for ${esc(name)}">${options(picks, how)}</select>
      <div class="cm-hrs">${MGR_DAYS.map(([t, d]) => `<label>${t} <input type="number" min="0" max="24" step="0.5" data-d="${d}" value="${hours[d]}"> hours</label>`).join("")}</div></div>`;
  }
  function drawCsMgr() {
    $("csMgrRows").innerHTML = LMCStore.mgrLeads().map(x => {
      const own = x.stores.filter(s => s.own).length, sub = [plural(x.stores.length, "C-store"), mgrStart(x.stores.map(s => s.code))].filter(Boolean).join(". ");
      const store = s => mgrRow(s.code, s.name, mgrStart([s.code]), s.own ? (s.hours ? "set" : "always") : "", s.hours || x.hours || MGR_USUAL, [["", "Same as " + x.name]].concat(MGR_HOW));
      return mgrRow(x.id, x.name, sub, x.hours ? "set" : "always", x.hours || MGR_USUAL, MGR_HOW)
        + `<details class="cm-own"${own ? " open" : ""}><summary>Stores that differ${own ? ` (${own})` : ""}</summary>${x.stores.map(store).join("")}</details>`;
    }).join("") || '<p class="set-note">No C-stores loaded from FindMi yet.</p>';
  }
  function readCsMgr() {   // whoever isn't listed right now keeps what was saved for them
    const o = Object.assign({}, LMCStore.mgrBook());
    all("#csMgrRows .cm-row").forEach(r => {
      const how = r.querySelector(".cm-how").value, h = d => Math.min(24, Math.max(0, Number(r.querySelector(`[data-d="${d}"]`).value) || 0)), w = h(1);
      if (!how) delete o[r.dataset.id]; else o[r.dataset.id] = how === "set" ? [h(0), w, w, w, w, w, h(6)] : [];
    });
    return o;
  }

  /* ---------- Certificates ---------- */
  let reqs = null;   // ticks not saved yet: { r: { position: [certificate] }, t: the same for trainees }
  function addCert(key, c) {
    addRow("certRows", "ct", `<input class="ck-label" placeholder="Certificate name" aria-label="Certificate name" value="${esc(c ? c.label : "")}"><input class="ck-months" type="number" min="0" placeholder="Never" aria-label="Months valid" value="${c && c.months ? c.months : ""}">`, key || "cert_" + Date.now().toString(36));
  }
  function readCerts() { const o = {}; rowsOf("certRows").forEach(r => { const label = r.querySelector(".ck-label").value.trim(); if (label) o[r.dataset.key] = { label, months: Number(r.querySelector(".ck-months").value) || 0 }; }); return o; }
  function keepTicks() {   // from the screen into reqs, before the table is drawn again or saved
    if (!reqs) reqs = JSON.parse(JSON.stringify({ r: config.requirements || {}, t: config.trainingRequirements || {} }));
    all("#reqGrid input").forEach(cb => { const { pos, cert, kind } = cb.dataset, had = (reqs[kind][pos] || []).filter(x => x !== cert); reqs[kind][pos] = cb.checked ? had.concat(cert) : had; });
  }
  function drawReqs() {
    keepTicks();
    const certs = readCerts(), keys = Object.keys(certs);
    const row = (p, kind) => `<tr class="${kind}"><th scope="row">${kind === "t" ? "Trainee" : esc(p.label)}</th>${keys.map(k => `<td><label><input type="checkbox" data-pos="${p.key}" data-cert="${esc(k)}" data-kind="${kind}" aria-label="${esc(p.label + (kind === "t" ? " trainee" : "") + ": " + certs[k].label)}"${(reqs[kind][p.key] || []).includes(k) ? " checked" : ""}></label></td>`).join("")}</tr>`;
    $("reqGrid").innerHTML = `<table class="set-grid"><thead><tr><td></td>${keys.map(k => `<th scope="col">${esc(certs[k].label)}</th>`).join("")}</tr></thead><tbody>${POSITIONS.map(p => row(p, "r") + row(p, "t")).join("")}</tbody></table>`;
  }

  /* ---------- Save settings: config/app ---------- */
  async function save() {
    keepTicks();
    const certs = readCerts();
    const clean = bag => { const o = {}; Object.keys(bag).forEach(p => { const a = (bag[p] || []).filter(k => certs[k]); if (a.length) o[p] = a; }); return o; };
    const next = {
      certs, requirements: clean(reqs.r), trainingRequirements: clean(reqs.t),
      warnDays: Number($("sWarnDays").value) || 30, greenPct: Number($("sGreen").value) || 90, amberPct: Number($("sAmber").value) || 70,
      storeAliases: readAliases(), cstoreNames: readCsNames(), cstoreMgrHours: readCsMgr(), editors: Object.assign({}, editors),
      viewCode: config.viewCode, editPassword: config.editPassword,   // this replaces the whole record, so what isn't on screen is carried over
      updatedAt: Date.now()
    };
    try { await FS.setDoc(FS.doc(FS.db, "config", "app"), next); config = Object.assign({}, config, next); applyEditAccess(); closeModal("setModal"); toast("Settings saved"); }
    catch (e) { $("setErr").textContent = "Couldn't save: " + e.message; }
  }

  /* ---------- Admins: each change saves at once to config/admins. The sign-in server, firestore.rules and watchAdmins (index.html) all read it. ---------- */
  function adminRows() {
    const rows = new Map(), dir = {}; loginDirectory().forEach(p => { dir[p.email] = p; });
    ADMIN_EMAILS.concat(Object.keys(ADMIN_TICKS)).forEach(e => {
      e = String(e || "").trim().toLowerCase();
      if (e && !rows.has(e)) rows.set(e, { email: e, name: fullName(e) || e, on: !!dir[e] && dir[e].role === "admin", role: dir[e] && dir[e].role });
    });
    return [...rows.values()];
  }
  const scopes = on => options(Object.entries(SCOPE_NAME), on);
  const personRow = (p, right, o = {}) => `<label class="set-row"${o.find ? ` data-s="${esc((p.name + " " + p.email).toLowerCase())}"` : ""}><input type="checkbox" data-email="${esc(p.email)}"${o.on ? " checked" : ""}${o.fixed ? " disabled" : ""}><span class="pn">${esc(p.name)}<small>${esc(p.email)}</small></span>${right}</label>`;
  const tag = t => `<span class="tagx">${esc(t)}</span>`;
  function drawAdmins() {
    drawPay();
    const me = String((REAL_SESSION || SESSION || {}).email || "").toLowerCase(), rows = adminRows(), listed = new Set(rows.map(r => r.email));
    $("admList").innerHTML = rows.map(r => {
      const fixed = r.email === OWNER_EMAIL ? "All stores · always admin" : r.email === me ? SCOPE_NAME[scopeOf(r.email)] + " · you" : "";
      const right = fixed ? tag(fixed) : r.on ? `<select data-email="${esc(r.email)}" aria-label="Stores ${esc(r.name)} is admin for">${scopes(scopeOf(r.email))}</select>` : tag(r.role ? "Off, now " + ROLE_NAME[r.role] : "Off, can't sign in");
      return personRow(r, right, { on: r.on, fixed: !!fixed });
    }).join("");
    if (!$("admScope").options.length) $("admScope").innerHTML = scopes("bk");
    const people = loginDirectory().filter(p => p.role !== "admin" && p.role !== "manager" && !listed.has(p.email));   // not store logins: a whole store shares those
    $("admPick").innerHTML = options([["", "Pick someone from FindMi"]].concat(people.map(p => [p.email, `${p.name} · ${ROLE_NAME[p.role]}`])));
  }
  async function saveAdmin(email, on, scope) {   // the stores are always written out, so the list says what each tick gives
    $("admErr").textContent = "";
    try {
      await FS.setDoc(FS.doc(FS.db, "config", "admins"), { on: { [email]: on }, scope: { [email]: scope }, updatedAt: Date.now(), updatedBy: sessionName() }, { merge: true });
      ADMIN_TICKS = Object.assign({}, ADMIN_TICKS, { [email]: on });
      ADMIN_SCOPE_SAVED = Object.assign({}, ADMIN_SCOPE_SAVED, { [email]: scope });
      toast(on ? "Admin for " + (scope === "all" ? "all stores" : "the " + SCOPE_NAME[scope]) : "Admin access is off");
    } catch (e) { $("admErr").textContent = "Couldn't save: " + e.message; }
    drawAdmins(); drawEditors(editors); if (!$("lgWho").value) drawLogins();
  }
  async function addAdmin() {
    const e = $("admPick").value;
    if (!e) { $("admErr").textContent = "Pick someone first."; return; }
    $("admAdd").disabled = true;
    try { await saveAdmin(e, true, $("admScope").value); } finally { $("admAdd").disabled = false; }
  }

  /* ---------- Salaries: config/pay, saved at once ---------- */
  function drawPay() {
    const cb = $("paySwitch"), on = PAY_ON === true, owner = !!SESSION && SESSION.email === OWNER_EMAIL;
    cb.checked = on; cb.disabled = !owner || PAY_ON === null;
    $("payTag").textContent = PAY_ON === null ? "Loading…" : (on ? "On" : "Off") + (owner ? "" : " · set by IT Support");
  }
  async function savePay() {
    const cb = $("paySwitch"), on = cb.checked; cb.disabled = true; $("payErr").textContent = "";
    try {
      await FS.setDoc(FS.doc(FS.db, "config", "pay"), { admins: on, updatedAt: Date.now(), updatedBy: sessionName() });
      PAY_ON = on; toast(on ? "Admins can see salaries" : "Salaries are hidden from other admins");
    } catch (e) { $("payErr").textContent = "Couldn't save: " + e.message; }
    drawPay();
  }

  /* ---------- Who can edit: config/app editors { email: true }, saved with Save settings ---------- */
  let editors = {};
  const editorTag = on => on ? "Editor" : "View only";
  function drawEditors(draft) {   // draft: keep ticks not saved yet
    editors = Object.assign({}, draft || config.editors || {});
    const people = loginDirectory();
    $("edList").innerHTML = [["director", "Directors"], ["coach", "District Managers"], ["manager", "Stores (General Manager)"], ["support", "Support staff"], ["viewer", "Viewers"]].map(([role, title]) => {
      const rows = people.filter(p => p.role === role);
      return rows.length ? `<h5>${esc(title)}</h5>` + rows.map(p => personRow(p, tag(editorTag(editors[p.email])), { on: editors[p.email], find: true })).join("") : "";
    }).join("") || `<div class="empty">FindMi hasn't loaded yet.</div>`;
    $("edSearch").value = ""; countEditors();
  }
  function tickEditor(cb) {
    if (cb.checked) editors[cb.dataset.email] = true; else delete editors[cb.dataset.email];
    cb.parentNode.querySelector(".tagx").textContent = editorTag(cb.checked); countEditors();
  }
  function countEditors() { const n = Object.keys(editors).length; $("edCount").textContent = n ? `${plural(n, "editor")} (plus admins)` : "Everyone is view only (except admins)"; }
  function filterEditors() { const q = $("edSearch").value.toLowerCase().trim(); all("#edList .set-row").forEach(r => { r.hidden = !r.dataset.s.includes(q); }); }

  /* ---------- Who sets C-store hours limits: config/cs_limits { setters: { email: true } }, saved at once. csplan.js and firestore.rules read it. ---------- */
  let limiters = null;
  async function drawLimiters() {
    const box = $("limList");
    if (limiters === null) { box.innerHTML = `<p class="set-note">Loading…</p>`; try { const d = await FS.getDoc(FS.doc(FS.db, "config", "cs_limits")); limiters = Object.assign({}, (d.exists() && d.data().setters) || {}); } catch (e) { box.innerHTML = `<p class="set-note">Couldn't load: ${esc(e.message)}</p>`; return; } }
    const people = loginDirectory();
    box.innerHTML = [["support", "Support staff and VPs"], ["director", "Directors"], ["coach", "District Managers"], ["viewer", "Viewers"]].map(([role, title]) => {
      const rows = people.filter(p => p.role === role);
      return rows.length ? `<h5>${esc(title)}</h5>` + rows.map(p => personRow(p, tag(limiters[p.email] ? "Sets limits" : "Sees them"), { on: !!limiters[p.email], find: true })).join("") : "";
    }).join("") || `<div class="empty">FindMi hasn't loaded yet.</div>`;
    const n = Object.values(limiters).filter(Boolean).length; $("limCount").textContent = n ? `${plural(n, "person", "people")} (plus admins)` : "Admins only";
  }
  async function saveLimiter(cb) {
    const e = cb.dataset.email, on = cb.checked; cb.disabled = true; $("limErr").textContent = "";
    try {
      await FS.setDoc(FS.doc(FS.db, "config", "cs_limits"), { setters: { [e]: on }, updatedAt: Date.now(), updatedBy: sessionName() }, { merge: true });
      limiters[e] = on; if (root.LMCsPlan && LMCsPlan.limitersChanged) LMCsPlan.limitersChanged();
      toast(on ? "Can set C-store hours limits" : "Can no longer set C-store hours limits");
    } catch (x) { $("limErr").textContent = "Couldn't save: " + x.message; }
    drawLimiters();
  }

  /* ---------- Employee phones, emails and Paycom codes: what's saved, and the button that deletes it (deleteAllContacts, index.html) ---------- */
  function drawContacts() {
    const box = $("contactPane");
    if (!isAllAdmin()) { box.innerHTML = ""; return; }
    if (!contactDocs || contactsOff === null) { box.innerHTML = `<p class="set-note">Loading…</p>`; return; }
    const { n, codes } = personalCounts(), by = contactsBy;
    box.innerHTML = contactsOff && !n && !codes && !Object.keys(contactDocs).length
      ? `<p class="set-note">Deleted${by.at ? " on " + new Date(by.at).toLocaleDateString() : ""}${by.by ? " by " + esc(by.by) : ""}. LeadMi doesn't store employee phone numbers, emails or Paycom codes.</p>`
      : `<p class="set-note">Saved: contacts for <b>${plural(n, "person", "people")}</b>, Paycom codes for <b>${plural(codes, "person", "people")}</b>.</p>
        <p class="set-note c-bad"><b>Deleting removes them for good</b>, and LeadMi won't save them again.</p>
        <button class="btn xs danger" id="contactDel" onclick="deleteAllContacts()">Delete phones, emails and Paycom codes</button><div class="err" id="contactErr"></div>`;
  }

  /* ---------- Email someone their login ----------
     Username = the email FindMi has for them. Password:
       emailed codes on (CODE_MODE) -> there's no password to send
       passwords not switched on yet (no config/auth) -> email alone signs in
       store (GM)   -> computed from the store-password prefix/suffix, like FixMi
       role people  -> only a hash is saved, so the admin types the role password once; it's checked
                       against the hash and kept only in this tab (never saved). */
  const typed = {};   // role -> password typed this session, in memory only
  let logins = [];
  const picked = () => logins[$("lgWho").value];
  const roleName = p => ROLE_NAME[p.role] || p.role;
  const SEES = { admin: "every store, with full admin access", support: "every store (view only)", viewer: "every store (view only)", director: "the stores in your region", coach: "the stores in your district", manager: "your store" };
  function drawLogins() {
    logins = loginDirectory();
    $("lgWho").innerHTML = `<option value="">Pick a person or store</option>` + [["admin", "Overwatch (admin)"], ["support", "Support"], ["viewer", "Viewer"], ["director", "Directors"], ["coach", "District Managers"], ["manager", "Stores (General Manager)"]].map(([role, title]) => {
      const rows = logins.map((p, i) => [String(i), `${p.name} · ${p.email}`]).filter(([i]) => logins[i].role === role);
      return rows.length ? `<optgroup label="${esc(title)}">${options(rows)}</optgroup>` : "";
    }).join("");
    ["lgTo", "lgSubj", "lgBody", "lgPw"].forEach(id => $(id).value = "");
    $("lgPwBox").hidden = true; $("lgInfo").innerHTML = "";
  }
  function pickLogin() { const p = picked(); $("lgPw").value = (p && typed[p.role]) || ""; composeLogin(); }
  // The password to put in the email, and what to tell the admin about it
  async function passwordFor(p) {
    const role = esc(roleName(p));
    if (p.role === "manager") { const pw = storePassword(p.store) || "";
      return { pw, required: !!pw, note: pw ? "Store password: the FixMi store password (prefix + store number + suffix)." : "Store passwords aren't switched on yet, so this store signs in with its email alone. Set the store prefix / suffix under Sign-in passwords above." }; }
    if (!AUTH || !AUTH[p.role]) return { pw: "", required: false, note: `The ${role} password isn't switched on yet, so they sign in with their email alone. Set it under Sign-in passwords above.` };
    const v = $("lgPw").value, ask = { pw: "", required: true, ask: true };
    if (!v) return Object.assign(ask, { note: `Only a hash of the ${role} password is saved, so type it once (it's the same as FixMi's). LeadMi checks it and doesn't save it.` });
    if ((await sha(v)) !== AUTH[p.role]) return Object.assign(ask, { note: `<span class="c-bad">That doesn't match the saved ${role} password.</span>` });
    typed[p.role] = v; return Object.assign(ask, { pw: v, note: `<span class="c-ok">✓ That's the ${role} password.</span>` });
  }
  async function composeLogin() {
    const p = picked();
    if (!p) { $("lgPwBox").hidden = true; $("lgInfo").innerHTML = ""; return; }
    const P = CODE_MODE ? { note: "They sign in with their email and a code LeadMi emails them, so there's no password to send." } : await passwordFor(p);
    if (picked() !== p) return;   // picker changed while checking the password
    $("lgPwBox").hidden = !P.ask; $("lgPwLabel").textContent = roleName(p) + " password";
    $("lgInfo").innerHTML = `<b>${esc(roleName(p))}</b>${p.role === "manager" ? "" : " · " + esc(p.name)}. ${P.note}`;
    const first = p.role === "manager" ? "" : " " + String(personName(p.name) || "").split(/\s+/)[0], link = location.origin + location.pathname.replace(/index\.html$/, "");
    const how = CODE_MODE
      ? `Email: ${p.email}\n\nTo sign in, open the link, enter your email and click "Email me a code". We'll email you a 6-digit code; type it in and you're in. There's no password to remember, and you'll stay signed in on that device.`
      : `Username: ${p.email}\nPassword: ${P.pw || (P.required ? "[password]" : "none needed for now, just sign in with your email")}`;
    $("lgTo").value = p.email;
    $("lgSubj").value = "Your DPM LeadMi login";
    $("lgBody").value = [`Hi${first},`, `You now have access to DPM LeadMi. It shows staffing, labor and certifications for ${SEES[p.role]}.`, `Link: ${link}\n${how}`,
      "Bookmark the link so it's easy to find. If you have trouble signing in, reply to this email.", `Thanks,\n${(SESSION && SESSION.name) || "IT Support"}`].join("\n\n");
  }
  function sendLogin() {
    const to = $("lgTo").value.trim(); if (!to) { toast("Pick someone first"); return; }
    if (/\[password\]/.test($("lgBody").value)) { toast("Fill in the password first"); return; }
    location.href = "mailto:" + encodeURI(to) + "?subject=" + encodeURIComponent($("lgSubj").value) + "&body=" + encodeURIComponent($("lgBody").value);
  }
  function copyLogin() {
    if (!$("lgTo").value.trim()) { toast("Pick someone first"); return; }
    const t = "To: " + $("lgTo").value + "\nSubject: " + $("lgSubj").value + "\n\n" + $("lgBody").value;
    (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => toast("Copied"), () => toast("Couldn't copy. Select the message and copy it."));
  }

  /* ---------- how it looks: colors, fonts and buttons come from index.html ---------- */
  const CSS = `
  #setModal { align-items: flex-start; }   /* the top stays put while panes of different heights come and go */
  #setModal .modal { max-width: 1180px; min-height: min(560px, calc(100dvh - 24px)); }
  #setModal .modal.full { max-width: none; height: calc(100dvh - 24px); }
  #setModal .mh { gap: 10px; } #setModal .mh .x { margin-left: auto; } #setJump { display: none; }
  .set-main { flex: 1 1 auto; min-height: 0; display: flex; }
  #setModal .mb { flex: 1 1 auto; min-width: 0; padding: 16px 18px; }
  .set-nav { flex: 0 0 188px; padding: 6px 8px 12px; background: var(--surface-2); border-right: 1px solid var(--line); overflow-y: auto; }
  .set-nav h4 { font-size: .68rem; font-weight: 700; color: var(--muted); margin: 12px 8px 3px; }
  .set-nav button { display: flex; justify-content: space-between; gap: 6px; width: 100%; padding: 6px 8px; border: 0; border-radius: 6px; background: none; font-size: .8rem; font-weight: 600; color: var(--ink-2); text-align: left; cursor: pointer; }
  .set-nav button:hover { background: var(--tint); } .set-nav button[aria-current] { background: var(--navy); color: #fff; }
  .set-nav button span { color: var(--faint); }
  .set-pane { display: none; } .set-pane.on { display: block; }
  #setModal [hidden] { display: none !important; }
  .set-cols { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 22px 28px; } .set-cols.narrow { grid-template-columns: minmax(0, 320px) minmax(0, 1fr); } .set-cols.login { gap: 0 28px; }
  .set-stack { display: grid; grid-template-columns: minmax(0, 1fr); gap: 22px; align-content: start; }
  .set-cols + .set-block { margin-top: 22px; } .set-block + .set-block:not(.set-stack > *) { margin-top: 22px; }
  .set-h { display: flex; align-items: center; min-height: 24px; padding-bottom: 6px; margin-bottom: 8px; border-bottom: 1px solid var(--line-2); }
  .set-h h4 { font-size: .88rem; font-weight: 800; color: var(--navy); } .set-h .r { margin-left: auto; font-size: .74rem; color: var(--muted); }
  .set-block .err { min-height: 0; } .set-block .err:empty { display: none; }
  .set-note { font-size: .78rem; line-height: 1.4; color: var(--ink-2); margin: 0 0 8px; } .set-note:empty { display: none; } .set-note.c-bad { color: var(--bad); }
  #reqGrid + .set-note { margin: 8px 0 0; color: var(--muted); }
  .set-list { border: 1px solid var(--line-2); border-radius: 8px; overflow: hidden auto; }
  .set-list h5 { position: sticky; top: 0; z-index: 1; background: var(--tint); font-size: .72rem; font-weight: 700; color: var(--ink-2); padding: 5px 10px; }
  .set-row { display: flex; align-items: center; gap: 10px; padding: 6px 10px; cursor: pointer; } .set-row + .set-row { border-top: 1px solid var(--line); }
  .set-row input { width: 16px; height: 16px; flex: none; accent-color: var(--navy); }
  .set-row select { flex: none; font-size: .74rem; padding: 4px 6px; }
  .pn { flex: 1; min-width: 0; font-size: .8rem; font-weight: 600; } .pn small { display: block; font-size: .7rem; font-weight: 400; color: var(--muted); overflow: hidden; text-overflow: ellipsis; }
  .tagx { font-size: .7rem; font-weight: 700; color: var(--muted); } .set-row input:checked ~ .tagx { color: var(--ok); }
  .set-add { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; } #admPick { flex: 1 1 160px; min-width: 0; }
  .set-block.fill { display: flex; flex-direction: column; } .set-block.fill #edSearch { width: 100%; margin-bottom: 8px; } .set-block.fill .set-list { flex: 1 1 0; min-height: 300px; height: 0; }   /* as tall as the column beside it */
  .set-fields { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0 12px; } .set-pair { display: flex; gap: 6px; }
  .login > .fg { display: flex; flex-direction: column; } #lgBody { flex: 1; width: 100%; min-height: 210px; resize: vertical; font-size: .8rem; line-height: 1.45; }
  .set-edit { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 28px; gap: 2px 8px; align-items: center; margin-bottom: 6px; } .set-edit.alias { grid-template-columns: 104px minmax(0, 1fr) 28px; } .set-edit.ct { grid-template-columns: minmax(0, 1fr) 84px 28px; }
  .set-edit.h { font-size: .7rem; font-weight: 700; color: var(--muted); margin-bottom: 3px; }
  .set-edit input, .set-edit select { width: 100%; min-width: 0; } .set-edit small { grid-row: 2; grid-column: 1 / -1; font-size: .7rem; color: var(--muted); margin-bottom: 4px; }
  .cm-row { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; padding: 6px 0; } .cm-own + .cm-row { border-top: 1px solid var(--line); }
  .cm-row select { padding: 5px 6px; max-width: 50%; } .cm-hrs { display: none; flex: 1 1 100%; flex-wrap: wrap; gap: 6px 14px; font-size: .78rem; } .cm-row.set .cm-hrs { display: flex; } .cm-hrs input { width: 60px; padding: 4px 6px; }
  .cm-own { margin: 0 0 8px; font-size: .78rem; } .cm-own summary { cursor: pointer; padding: 2px 0; color: var(--muted); } .cm-own .cm-row { margin-left: 14px; }
  .set-lines label { display: flex; align-items: center; justify-content: space-between; font-size: .8rem; padding: 3px 0; } .set-lines input { width: 64px; padding: 4px 6px; } .set-lines span { display: grid; grid-template-columns: 64px 32px; gap: 6px; align-items: center; color: var(--muted); }
  #reqGrid { overflow-x: auto; } #reqGrid table { width: 100%; border-collapse: collapse; font-size: .8rem; }
  #reqGrid th[scope=col] { font-size: .72rem; line-height: 1.2; font-weight: 700; color: var(--ink-2); padding: 0 4px 6px; min-width: 66px; vertical-align: bottom; }
  #reqGrid th[scope=row] { text-align: left; font-weight: 600; white-space: nowrap; padding: 0 8px 0 0; } #reqGrid .t th[scope=row] { font-weight: 400; color: var(--muted); padding-left: 14px; }
  #reqGrid .r { border-top: 1px solid var(--line); } #reqGrid td { text-align: center; padding: 0; } #reqGrid td label { display: block; padding: 4px 0; cursor: pointer; } #reqGrid td label:hover { background: var(--tint); }
  #reqGrid input { width: 16px; height: 16px; display: block; margin: 0 auto; accent-color: var(--navy); }
  .set-table { width: 100%; border-collapse: collapse; font-size: .8rem; font-variant-numeric: tabular-nums; } .set-table th, #setModal .upl th { font-size: .7rem; font-weight: 700; color: var(--muted); letter-spacing: 0; text-transform: none; } .set-table th, .set-table td { text-align: left; padding: 7px 8px 7px 0; border-bottom: 1px solid var(--line); }
  #setModal .mf { align-items: center; } .set-wait { margin-right: auto; font-size: .78rem; color: var(--ink-2); } #setModal .mf .err { margin: 0; }
  @media (max-width: 760px) {
    #setModal { align-items: flex-end; } #setModal .modal, #setModal .modal.full { height: 94dvh; min-height: 0; }
    .set-nav { display: none; } #setJump { display: block; flex: 1; min-width: 0; }
    #setModal .mb { padding: 12px; }
    .set-cols, .set-cols.narrow { grid-template-columns: minmax(0, 1fr); } .set-fields { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .set-block.fill .set-list { flex: none; height: 46vh; }
    #reqGrid th[scope=row] { white-space: normal; min-width: 96px; position: sticky; left: 0; background: var(--surface); } #reqGrid td label { padding: 8px 0; }
    .set-row select { max-width: 40%; } .set-wait { flex: 1 1 100%; }
  }`;

  build();
  root.openSettings = open;
  root.setPane = show;
  root.renderContactPane = drawContacts;   // index.html, when the saved contacts change
  root.LMSettings = {
    block,                                                   // for the panes other files draw
    showing: key => isOpen() && now === key,
    refreshPay: () => { if (isOpen()) drawPay(); },          // index.html, when another admin changes one of these
    refreshAdmins: () => { if (isOpen()) drawAdmins(); }
  };
})(window);
