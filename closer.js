/* ============================================================
   LeadMi · Closer stores (admins only)

   Everyone whose home is closer to another store of the same brand than
   to the store they work at, longest trip saved first, and whether that
   closer store is short on people in their role.

   Home = center of the home ZIP from the HR report (never a street address).
   Store = its FindMi map position, or the center of its ZIP without one.
   Distances are straight lines, so they are rough; homeInfo() in index.html
   leaves out anything under HOME_MIN_MILES. Homes FAR miles or more from the
   current store are kept apart as addresses to check. Nothing leaves the browser:
   the ZIP positions come from zips.js.

   Only stores in storeIndex are listed or suggested, so an admin limited to
   some stores sees only those. Suggestions only: nothing here moves anyone.

   Depends on (index.html): $, esc, jsq, isAdmin, storeIndex, storeEmployees,
   homeInfo, HOME_MIN_MILES, posLabel, setTab, jumpToEmp. LM / LMHR (labor.js),
   LMBench / LeadMiStaffing (staffing.js).
   ============================================================ */
(function (root) {
  "use strict";
  const PAGE = 100;
  const FAR = 60;   // few people drive this far to a store job: more likely the HR report has an old address
  const ui = { tile: "all", dm: "", min: Math.max(10, HOME_MIN_MILES), all: false };   // 10 miles to start: a ZIP code is only its center, so smaller gaps say little
  const miles = d => d < 1 ? "under 1 mi" : "about " + Math.round(d) + " mi";
  const plural = (n, one, many) => n + " " + (n === 1 ? one : many || one + "s");
  const dmName = num => ((LM.stores || {})[num] || {}).dmName || "No District Manager";
  const storeLabel = n => String(n.name || "").replace(/\s*·?\s*#\s*\d+\s*$/, "") || "Store";

  // How many people a store is missing in one role, from the bench plan (null = not known yet)
  function shortBy(s, pos) {
    if (!s) return null;
    if (pos === "GM") return s.gm.length ? 0 : 1;
    if (pos === "AGM") return s.agm.length ? 0 : 1;
    return Math.max(0, -(pos === "SL" ? s.varShift : s.varTeam));
  }
  function shortText(n, pos) {
    if (pos === "GM" || pos === "AGM") return pos + " seat open";
    return "Short " + plural(n, pos === "SL" ? "shift manager" : "team member");
  }

  function build() {
    const bench = {};
    if (root.LMBench && LMBench.loaded() && root.LeadMiStaffing) LeadMiStaffing.benchModel(LM).stores.forEach(s => bench[s.num] = s);
    const rows = [], noZip = []; let known = 0;
    Object.values(storeIndex).forEach(node => storeEmployees(node).forEach(e => {
      if (e._ghost) return;   // a FindMi manager who isn't on the punches has no HR row to compare
      const h = homeInfo(e), base = { e, node, dm: dmName(node.num) };
      if (!h || h.own == null) { noZip.push(base); return; }
      known++;
      if (!h.closer) return;
      const to = h.closer.n;
      rows.push(Object.assign(base, { zip: h.zip, own: h.own, to, toD: h.closer.d, save: h.own - h.closer.d, need: shortBy(bench[to.num], e.pos), here: shortBy(bench[node.num], e.pos) }));
    }));
    rows.sort((a, b) => b.save - a.save || a.e.name.localeCompare(b.e.name));
    noZip.sort((a, b) => a.node.name.localeCompare(b.node.name) || a.e.name.localeCompare(b.e.name));
    return { rows, noZip, known, bench: Object.keys(bench).length > 0 };
  }

  const css = `
  .cls h2 { font-size: 1.05rem; color: var(--navy); } .cls .lead { color: var(--muted); font-size: .82rem; margin: 2px 0 12px; max-width: 860px; }
  .cls button.stat { font: inherit; text-align: left; display: flex; flex-direction: column; justify-content: flex-start; cursor: pointer; color: inherit; }
  .cls button.stat:hover { background: var(--tint); } .cls button.stat[aria-pressed="true"] { background: var(--tint-2); box-shadow: inset 0 0 0 2px var(--navy); }
  .cls .bar { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; margin-bottom: 10px; }
  .cls .bar label { display: block; font-size: .68rem; font-weight: 700; color: var(--muted); margin-bottom: 2px; } .cls .bar .n { margin-left: auto; font-size: .8rem; color: var(--muted); }
  .cls .box { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--shadow-sm); overflow: hidden; }
  .cls table { width: 100%; border-collapse: collapse; font-size: .84rem; } .cls th { text-align: left; font-size: .68rem; color: var(--muted); padding: 9px 12px; border-bottom: 1px solid var(--line); background: var(--surface-2); }
  .cls td { padding: 9px 12px; border-bottom: 1px solid var(--line); vertical-align: top; } .cls tr:last-child td { border-bottom: 0; }
  .cls td .sub { display: block; font-size: .74rem; color: var(--muted); } .cls td.save b { font-size: 1rem; color: var(--navy); white-space: nowrap; }
  .cls .who { background: none; border: 0; padding: 0; font: inherit; font-weight: 700; color: var(--navy); text-align: left; } .cls .who:hover { text-decoration: underline; }
  .cls .more { padding: 10px; text-align: center; }
  @media (max-width: 760px) { .cls .bar > div { flex: 1 1 45%; } .cls .bar select { width: 100%; } .cls .bar .n { flex: 1 1 100%; margin: 0; } .cls .who { min-height: 32px; font-size: .95rem; } .cls .stat .s { display: block; } .cls .strip { grid-template-columns: 1fr 1fr; } }`;

  function shell(el) {
    if (el.querySelector(".cls")) return;
    if (!$("closerCss")) { const st = document.createElement("style"); st.id = "closerCss"; st.textContent = css; document.head.appendChild(st); }
    el.innerHTML = `<div class="cls"><h2>Employees who live closer to another store ${root.tipHtml ? tipHtml(`Only stores of the same brand are compared. Distances are estimates: a straight line from the middle of the person's home ZIP code to each store. Differences under ${HOME_MIN_MILES} miles are left out because a ZIP code can't show them reliably.`) : ""}</h2>
      <div class="strip" id="clsTiles"></div>
      <div id="clsOrg"></div>
      <div class="bar" id="clsBar"><div id="clsDmBox"><label for="clsDm">District Manager (current store)</label><select id="clsDm"></select></div>
        <div><label for="clsMin">Closer by at least</label><select id="clsMin">${[HOME_MIN_MILES, 10, 20, 30].map(m => `<option value="${m}">${m} miles</option>`).join("")}</select></div><span class="n" id="clsN" aria-live="polite"></span></div>
      <div class="box" id="clsList"></div></div>`;
    $("clsDm").addEventListener("change", e => { ui.dm = e.target.value; ui.all = false; renderCloser(); });
    $("clsMin").addEventListener("change", e => { ui.min = +e.target.value; ui.all = false; renderCloser(); });
    $("clsMin").value = ui.min;
    el.querySelector(".cls").addEventListener("click", e => {
      const t = e.target.closest("[data-tile]"), p = e.target.closest("[data-person]");
      if (t) { ui.tile = ui.tile === t.dataset.tile ? "all" : t.dataset.tile; ui.all = false; renderCloser(); const b = el.querySelector(`[data-tile="${t.dataset.tile}"]`); if (b) b.focus({ preventScroll: true }); }
      else if (p) { setTab("people"); jumpToEmp(p.dataset.person); }
      else if (e.target.closest("[data-all]")) { ui.all = true; renderCloser(); }
    });
  }

  function needCell(r, bench) {
    if (!bench || r.need == null) return `<span class="sub">Not known yet</span>`;
    const here = r.here ? `<span class="sub">Current store: ${esc(shortText(r.here, r.e.pos).toLowerCase().replace(/^(a?gm)/, m => m.toUpperCase()))}</span>` : "";
    return (r.need ? `<span class="pill warn">${esc(shortText(r.need, r.e.pos))}</span>` : `<span class="pill na">Full in this role</span>`) + here;
  }
  const person = e => `<button class="who" data-person="${esc(e.id)}" title="Open in Certifications">${esc(e.name)}</button><span class="sub">${esc(posLabel(e.pos))}</span>`;
  const store = (n, sub) => `${esc(storeLabel(n))} #${esc(n.num)}<span class="sub">${sub}</span>`;

  function renderCloser() {
    const el = $("closerView"); if (!el) return;
    if (!isAdmin()) { el.innerHTML = ""; return; }   // nothing about home ZIPs stays on the page for anyone else
    if (!root.LMHR || !LMHR.loaded() || !Object.keys(LM.people || {}).length) {
      el.innerHTML = `<div class="empty">Loading people and home ZIP codes. If this stays, import the HR report in Settings → Uploads.</div>`; return;
    }
    if (!zipsReady()) { el.innerHTML = `<div class="empty">Loading ZIP code locations…</div>`; return; }
    shell(el);
    const D = build(), P = root.LMOrg && LMOrg.stores().length ? LMOrg.place() : null;
    if (P) LMOrg.on("closer", () => { ui.all = false; renderCloser(); });
    const hereN = P ? new Set(LMOrg.here().map(x => x.num)) : null, numOf = r => String(r.node.num).replace(/^0+(?=\d)/, "");
    const inDm = r => hereN ? hereN.has(numOf(r)) : !ui.dm || r.dm === ui.dm;
    $("clsDmBox").style.display = P ? "none" : "";
    const dms = [...new Set(D.rows.concat(D.noZip).map(r => r.dm))].sort();
    if (ui.dm && !dms.includes(ui.dm)) ui.dm = "";
    $("clsDm").innerHTML = `<option value="">All District Managers</option>` + dms.map(d => `<option${d === ui.dm ? " selected" : ""}>${esc(d)}</option>`).join("");
    const match = D.rows.filter(r => inDm(r) && r.save >= ui.min), rows = match.filter(r => r.own < FAR), far = match.filter(r => r.own >= FAR), fill = rows.filter(r => r.need > 0), noZip = D.noZip.filter(inDm);
    const tile = (k, cls, label, n, sub) => `<button type="button" class="stat ${cls}" data-tile="${k}" aria-pressed="${ui.tile === k}"><div class="l">${label}</div><div class="v">${n}</div><div class="s">${sub}</div></button>`;
    $("clsTiles").innerHTML = tile("all", "", "Closer to another store", rows.length, P ? (P.level === "all" ? `of ${D.known} people with a home ZIP` : `at ${P.level === "store" ? "this store" : P.level === "dm" ? "this District Manager's stores" : "this Director's stores"}`) : ui.dm ? "in this district" : `of ${D.known} people with a home ZIP`)
      + tile("fill", "warn", "Closer store is short", D.bench ? fill.length : "…", "on people in their role")
      + tile("far", "", "Address to check", far.length, `<b class="tmtip" tabindex="0" data-tip="Home ZIP is ${FAR}+ miles from their store.\nIt may be an old address. Check it in HR.">Check address</b>`)
      + tile("nozip", "", "Can't be checked", noZip.length, `<span class="tmtip" tabindex="0" data-tip="No home ZIP found for them.\nImport the HR report in Settings → Uploads.">No home ZIP</span>`);
    if (ui.tile === "fill" && !D.bench) ui.tile = "all";
    const list = { fill, far, nozip: noZip }[ui.tile] || rows, shown = ui.all ? list : list.slice(0, PAGE);
    $("clsN").textContent = plural(list.length, "person", "people");
    const more = shown.length < list.length ? `<div class="more"><button class="btn" data-all>Show all ${list.length}</button></div>` : "";
    let html;
    if (!list.length) html = `<div class="empty">${ui.tile === "nozip" ? "Everyone here has a home ZIP." : "Nobody matches these filters."}</div>`;
    else if (ui.tile === "nozip") html = `<table><thead><tr><th>Person</th><th>Works at</th></tr></thead><tbody>${shown.map(r => `<tr><td>${person(r.e)}</td><td>${store(r.node, esc(r.dm))}</td></tr>`).join("")}</tbody></table>${more}`;
    else html = `<table><thead><tr><th>Person</th><th>Works at</th><th>Closer store</th><th>Closer by</th><th>Closer store's staffing</th></tr></thead><tbody>${shown.map(r => `<tr>
        <td>${person(r.e)}<span class="sub">Home ZIP ${esc(r.zip)}</span></td><td>${store(r.node, `${miles(r.own)} from home<br>${esc(r.dm)}`)}</td><td>${store(r.to, `${miles(r.toD)} from home<br>${esc(dmName(r.to.num))}`)}</td>
        <td class="save"><b class="tmtip" tabindex="0" data-tip="About this many miles closer, each way.">${Math.round(r.save)} mi</b></td><td>${needCell(r, D.bench)}</td></tr>`).join("")}</tbody></table>${more}`;
    if (!P) { $("clsOrg").innerHTML = ""; $("clsList").innerHTML = html; return; }
    // the shared ladder: what each card says is how many people there live closer to another store
    const near = D.rows.filter(r => r.save >= ui.min && r.own < FAR);
    const count = n => { const ns = n.nums || new Set(n.stores.map(x => x.num)); return { c: near.filter(r => ns.has(numOf(r))).length, f: near.filter(r => ns.has(numOf(r)) && r.need > 0).length, z: D.noZip.filter(r => ns.has(numOf(r))).length }; };
    // hover tips: each number broken down one level (by store, District Manager or Director), most first
    const brk = (n, key, head, foot) => n.kind === "store" ? [head, foot].filter(Boolean).join("\n") : LMOrg.tipLines(n, g => { const v = count(g)[key]; return v ? { v, t: String(v) } : null; }, head, foot);
    const tp = t => ` class="tmtip" tabindex="0" data-tip="${esc(t)}"`;
    const body = n => { const k = count(n);
      const T = { c: brk(n, "c", `Live at least ${ui.min} miles closer to another store. Ask if they'd like to move${n.kind === "store" ? "." : ":"}`, ""),
        f: brk(n, "f", `The closer store is short in their role${n.kind === "store" ? "." : ":"}`, ""),
        z: brk(n, "z", n.kind === "store" ? "" : "No home ZIP, so they can't be checked:", "Import the HR report in Settings → Uploads.") };
      return `<div class="foot"><span>${k.c ? `<span${tp(T.c)}><b class="c-warn">${plural(k.c, "person", "people")}</b> live closer to another store</span>` : "✓ Nobody closer elsewhere"}</span></div>${k.f || k.z ? `<div class="foot"><span>${k.f ? `<span${tp(T.f)}>${k.f} could fill a short store</span>` : ""}</span><span>${k.z ? `<span${tp(T.z)}>${k.z} no home ZIP</span>` : ""}</span></div>` : ""}`; };
    const atStore = P.level === "store";
    $("clsOrg").innerHTML = LMOrg.chart({ card: body, focus: n => `<div class="fm">${body(n)}</div>`,
      chip: n => { const k = count(n); return k.c ? `<span class="c-warn">${k.c}</span>` : '<span class="c-ok">✓</span>'; },
      panel: n => { const k = count(n); return `<div class="org-ph"><span class="kind store">Store</span><span class="ttl">${esc(n.name)} <span class="org-num">#${esc(n.num)}</span></span><span class="sub">${esc(n.row.dm)}</span><span class="grow"></span>${P.floor !== "store" ? `<button class="btn xs" data-orgp="${esc(JSON.stringify({ do: n.row.do, dm: n.row.dm, store: "" }))}">Close</button>` : ""}</div>
        ${LMOrg.actions([k.c ? { text: `${plural(k.c, "person", "people")} closer to another store`, tone: "warn", tip: `Their home ZIP is at least ${ui.min} miles closer to another store of the same brand.\nAsk if they\'d like to move there.` } : null, k.f ? { text: `${k.f} could fill a short store`, tip: "The closer store is short on people in their role.\nMoving them helps both of you." } : null, k.z ? { text: `${k.z} without a home ZIP`, tone: "info", tip: "We can\'t check them without a home ZIP.\nImport the HR report in Settings → Uploads." } : null], "✓ Everyone lives closest to this store")}
        <div class="box" style="margin-top:8px">${html}</div>`; } });
    LMOrg.bind($("clsOrg"));
    $("clsList").innerHTML = atStore ? "" : html;
    $("clsList").style.display = atStore ? "none" : "";
  }
  root.renderCloser = renderCloser;
  // Where you are, shared with the other tabs (index.html setTab): this list goes down to a District Manager.
  root.LMCloserPlace = { get: () => ({ dm: ui.dm }), set(p) { ui.dm = p.dm || ""; ui.all = false; } };   // only used before the shared ladder (org.js) has stores

  let t = 0;
  const later = () => { clearTimeout(t); t = setTimeout(() => { if ($("closerView").style.display !== "none") renderCloser(); }, 300); };
  ["leadmi-data", "leadmi-bench", "leadmi-tree"].forEach(ev => root.addEventListener(ev, later));
})(window);
