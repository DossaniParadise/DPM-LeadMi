/* ============================================================
   LeadMi · Closer to a store that needs them

   "Could work closer to home" on Bench Plan: someone lives at least MIN miles closer to another store of the same
   brand that's short in their job, or (past the 90% cutoff, no seat above them at their own store) has an open seat
   above them there. Their tile says "📍 BK #26924 Corinth might want them"; the store's open seat shows who lives
   closer. No tab: the suggestion sits where people look, and the tile lists everyone at your level.

   Home = center of the home ZIP from the HR report (never a street address).
   Store = its FindMi map position, or the center of its ZIP without one.
   Distances are straight lines, so they are rough. Homes FAR miles or more from their store are kept apart as
   addresses to check (Settings → Home ZIPs, admins only), with the people who have no home ZIP.

   Who sees it: admins, District Managers and Directors (the owner OK'd DMs and Directors seeing the home ZIP of
   people at their own stores). Admins work it out in the browser (zips.js, nothing leaves the browser). An
   all-stores admin's browser also saves one document per store, labor_home_store/{store}:
     out: people who work there and could work closer to home (with their home ZIP)
     in:  people at other stores who live closer to this one (name, position, store, distances; no ZIP)
   which the rules let only that store's admins, District Manager and Director read. GMs see none of it.
   Suggestions only: nothing here moves anyone.

   Depends on (index.html): $, esc, isAdmin, isAllAdmin, storeIndex, storeEmployees, homeInfo, zipsReady,
   HOME_MIN_MILES, posLabel, setTab, jumpToEmp, SESSION. LM / LMHR (labor.js), LMBench / LeadMiStaffing (staffing.js).
   ============================================================ */
(function (root) {
  "use strict";
  const PAGE = 100;
  const FAR = 60;   // few people drive this far to a store job: more likely the HR report has an old address
  const MIN = HOME_MIN_MILES;   // 15 miles (index.html): the owner found 10 too sensitive
  // Miles closer to home, per kind: same job ("side") and a step up ("grow"). Separate so each can be tuned.
  const MILES = { side: MIN, grow: MIN };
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
  // How short their own store would be in that role if they moved (null = not known)
  function leftBy(s, pos) {
    if (!s) return null;
    if (pos === "GM" || pos === "AGM") return 1;
    return Math.max(0, 1 - (pos === "SL" ? s.varShift : s.varTeam));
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
      rows.push(Object.assign(base, { zip: h.zip, own: h.own, to, toD: h.closer.d, save: h.own - h.closer.d, need: shortBy(bench[to.num], e.pos), left: leftBy(bench[node.num], e.pos) }));
    }));
    rows.sort((a, b) => b.save - a.save || a.e.name.localeCompare(b.e.name));
    noZip.sort((a, b) => a.node.name.localeCompare(b.node.name) || a.e.name.localeCompare(b.e.name));
    return { rows, noZip, known, bench: Object.keys(bench).length > 0 };
  }


  /* ---------- the suggestions, for whoever may see them ---------- */
  const SEC = pos => pos === "GM" ? "gm" : pos === "AGM" ? "agm" : pos === "SL" ? "shift" : "tm";
  const ROLE = { gm: ["GM", "GMs"], agm: ["AGM", "AGMs"], shift: ["shift manager", "shift managers"], tm: ["team member", "team members"] };
  const roleW = (sec, n) => ROLE[sec][n === 1 ? 0 : 1];
  const nameKey = (num, name) => String(num) + "|" + String(name || "").toLowerCase().replace(/[^a-z]/g, "");
  const sname = num => { const n = storeIndex[num]; return n ? storeLabel(n) : "Store " + num; };
  // "BK #26924 Corinth": brand, number, name (c-stores use their own brand name)
  const brandWord = b => { b = String(b || "bk").toLowerCase(); return b === "bk" ? "BK" : b === "subway" ? "Subway" : b.replace(/\b\w/g, c => c.toUpperCase()); };
  const sfull = num => { const n = storeIndex[num]; return `${brandWord(n && n.brand)} #${num} ${sname(num)}`; };
  const H = { rows: [], src: "", key: "", loading: "", saved: null, pub: null, pubAt: 0 };
  function who() {
    const S = root.SESSION || (typeof SESSION !== "undefined" ? SESSION : null);
    if (!S) return "";
    if (!S._sim && typeof isAdmin === "function" && isAdmin()) return "admin";
    return S.role === "coach" || S.role === "director" ? "lead" : "";
  }
  /* One row per suggestion, two kinds:
       k "side": same position at a store of the same brand that's short in it, at least MIN miles closer to home
       k "grow": past the 90% cutoff (Consider Promoting?, not No Promotion now), no open seat above them at their own
                 store, and an open seat above them at a store of the same brand at least MIN miles closer to home
     { k, e: punch id, n: name, p: their box now (gm, agm, shift, tm), from, to, d1: miles from home to their store,
       d2: to the other store, z: home ZIP, need: open seats there, spare: how many their store can spare in their box,
       of: how many at their store and box have a suggestion }
     Never when moving would leave their own store short (the owner's rule): only stores over their goal in that box,
     so a GM or AGM never shows. The nearest store that fits wins. Someone with both kinds gets the growth one. */
  const BOX = ["gm", "agm", "shift", "tm"];
  const OPEN = { gm: s => s.gm.length ? 0 : 1, agm: s => s.agm.length ? 0 : 1, shift: s => Math.max(0, -s.varShift), tm: s => Math.max(0, -s.varTeam) };
  const SPARE = { gm: () => 0, agm: () => 0, shift: s => Math.max(0, s.varShift), tm: s => Math.max(0, s.varTeam) };
  const ABOVE = { tm: { seat: "shift", one: "shift manager" }, shift: { seat: "agm", one: "AGM" } };
  function liveRows() {
    if (!root.LMBench || !LMBench.loaded() || !root.LeadMiStaffing || !LeadMiStaffing.promoOf) return [];
    const M = LeadMiStaffing.benchModel(LM), bench = {}; M.stores.forEach(s => bench[s.num] = s);
    const rows = [];
    const nearest = (home, d1, node, open, min) => {
      let best = null;
      Object.values(storeIndex).forEach(n => {
        if (n === node || n.brand !== node.brand || !bench[n.num] || bench[n.num].noPunch) return;   // no punches: can't tell it's short
        const need = open(bench[n.num]), ll = need && storeLL(n); if (!ll) return;
        const d2 = milesLL(home, ll); if (d1 - d2 >= min && (!best || d2 < best.d2)) best = { to: n.num, d2, need };
      });
      return best;
    };
    M.stores.forEach(s => {
      const node = storeIndex[s.num], ownLL = node && storeLL(node); if (!ownLL || s.noPunch) return;
      const grow = new Set();
      Object.keys(ABOVE).forEach(role => {
        const seat = ABOVE[role].seat;
        if (OPEN[seat](s)) return;   // a seat above them at their own store: Consider Promoting covers that
        LeadMiStaffing.promoOf(s, false, role).forEach(p => grow.add(p));
      });
      BOX.forEach(box => SPARE[box](s) > 0 && s[box].forEach(p => {
        const r = LMHR.find(p.eid, p.name, s.num), home = r && r.z && zipLL(r.z); if (!home) return;
        const d1 = milesLL(home, ownLL); if (d1 >= FAR) return;   // likely an old address
        const base = { e: p.eid, n: p.name, p: box, from: s.num, fn: sfull(s.num), d1: Math.round(d1), z: r.z };
        const up = grow.has(p) && nearest(home, d1, node, OPEN[ABOVE[box].seat], MILES.grow);
        if (up) { rows.push(Object.assign(base, { k: "grow", to: up.to, tn: sfull(up.to), d2: Math.round(up.d2), need: up.need })); return; }
        const side = nearest(home, d1, node, OPEN[box], MILES.side);
        if (side) rows.push(Object.assign(base, { k: "side", to: side.to, tn: sfull(side.to), d2: Math.round(side.d2), need: side.need }));
      }));
      // the store can spare only so many: say so when more people there have a suggestion
      BOX.forEach(box => { const L = rows.filter(r => r.from === s.num && r.p === box); L.forEach(r => { r.spare = SPARE[box](s); r.of = L.length; }); });
    });
    return rows;
  }
  function refresh() {
    const w = who();
    if (!w) { H.rows = []; H.src = ""; return; }
    if (w === "admin") {
      if (!root.LMHR || !LMHR.loaded() || !zipsReady() || !root.LMBench || !LMBench.loaded()) return;
      // Worked out again when people, the bench or the stores change (later(), below) or the cutoff arrives
      const P = root.LeadMiStaffing ? LeadMiStaffing.promo() : {}, k = JSON.stringify(P.live || P.saved || {});
      if (H.src !== "live" || H.key !== k || !H.at) { H.rows = liveRows(); H.src = "live"; H.key = k; H.at = Date.now(); publish(); }
      return;
    }
    // District Managers and Directors (and View as): the saved copies for their own stores
    const sc = (root.LeadMiReadScope && LeadMiReadScope()) || Object.keys(storeIndex);
    if (!sc.length || !root.FSync || !root.FS || !FS.db) { H.rows = []; return; }
    const key = sc.join(",");
    if (H.loading === key || H.src === "saved:" + key) return;
    H.loading = key; H.rows = [];
    const spec = { field: "store", values: sc };
    FSync.keepOnly("labor_home_store", spec).catch(() => {}).then(() => FSync.load("labor_home_store", spec)).then(docs => {
      const rows = [], seen = new Set();
      Object.values(docs || {}).forEach(d => [].concat(d.out || [], d.in || []).forEach(r => { const k = r.e + "|" + r.from + "|" + r.to; if (r.gap || r.d1 - r.d2 < (MILES[r.k] || MIN)) return; if (!seen.has(k)) { seen.add(k); rows.push(r); } }));   // copies saved before the 15-mile, no-gap rules
      H.rows = rows; H.src = "saved:" + key; H.loading = "";
      root.dispatchEvent(new Event("leadmi-home"));
    }).catch(e => { console.warn("home copies", e); H.loading = ""; });
  }
  // An all-stores admin's browser keeps labor_home_store up to date, one document per store, rewriting only what changed.
  async function publish() {
    if (!(typeof isAllAdmin === "function" && isAllAdmin()) || !root.FS || !FS.db) return;
    if (H.busy) return; H.busy = true;
    try {
      if (!H.pub) { H.pub = {}; const old = await FSync.load("labor_home_store").catch(() => ({})); Object.values(old || {}).forEach(d => { if (d && d.store) H.pub[d.store] = d.h || ""; }); }
      const ops = [];
      Object.keys(storeIndex).forEach(num => {
        const out = H.rows.filter(r => r.from === num), inn = H.rows.filter(r => r.to === num).map(r => { const c = Object.assign({}, r); delete c.z; return c; });
        const body = JSON.stringify([out, inn]); let h = 0; for (let i = 0; i < body.length; i++) h = (h * 31 + body.charCodeAt(i)) | 0;
        const hs = String(h);
        if ((H.pub[num] || "") === hs || (!out.length && !inn.length && H.pub[num] === undefined)) return;
        ops.push([num, { store: num, v: 2, h: hs, out, in: inn, at: Date.now() }]); H.pub[num] = hs;
      });
      for (let i = 0; i < ops.length; i += 200) { const b = FS.writeBatch(FS.db); ops.slice(i, i + 200).forEach(([id, d]) => b.set(FS.doc(FS.db, "labor_home_store", id), d)); await b.commit(); }
    } catch (e) { console.warn("home copies", e); H.pub = null; } finally { H.busy = false; }
  }
  const WORD = { gm: ["GM", "GMs"], agm: ["AGM", "AGMs"], shift: ["shift manager", "shift managers"], tm: ["team member", "team members"] };
  const mi = d => d < 1 ? "under 1" : d;
  // Store names travel with the row: a District Manager's browser doesn't know stores outside their district
  const toName = r => r.tn || sfull(r.to), toShort = r => toName(r).replace(/^\S+ #\d+ /, ""), fromName = r => r.fn || sfull(r.from), fromShort = r => fromName(r).replace(/^\S+ #\d+ /, "");
  function personRow(eid, name, num) {
    refresh();
    return H.rows.find(r => r.from === String(num) && ((eid && r.e === eid) || nameKey(r.from, r.n) === nameKey(num, name))) || null;
  }
    // Two kinds, two badges and two hovers: the same job closer to home, or a step up closer to home
  const badgeText = r => `${toName(r)} ${r.k === "grow" ? "could promote them" : "might want them"}`;
  function personTip(r) {
    const t = toShort(r), miles = `${r.d2 < 1 ? "under a mile" : r.d2 + (r.d2 === 1 ? " mile" : " miles")} from home instead of ${r.d1}`;
    const spare = r.spare && r.of > r.spare ? [`${fromShort(r)} can spare ${r.spare}, and ${r.of} there could move. Pick who.`] : [];
    if (r.k === "grow") {
      const A = ABOVE[r.p];
      return [`They've been here longer than 90% of ${WORD[r.p][1]}.`,
        `Their store has no open ${A.one} seat. ${t} has ${r.need}, and it's ${miles}.`]
        .concat(spare, [`Ask if they'd like to step up there.`]).join("\n");
    }
    const seat = r.p === "gm" || r.p === "agm";
    return [`Same job, closer to home: ${miles}.`,
      seat ? `${t} has no ${WORD[r.p][0]}.` : `${t} is short ${r.need} ${WORD[r.p][r.need === 1 ? 0 : 1]}.`]
      .concat(spare, [`Ask if they'd like to work closer to home.`]).join("\n");
  }
  function personBadge(eid, name, num) {
    const r = personRow(eid, name, num); if (!r) return "";
    return `<span class="pill ${r.k === "grow" ? "ok" : "warn"} lm-home" tabindex="0" data-tip="${esc(personTip(r))}">${r.k === "grow" ? "⬆" : "📍"} ${esc(badgeText(r))}</span>`;
  }
  // The other side: on a store's open seats, who works elsewhere and lives closer to this store
  const intoBox = r => r.k === "grow" ? ABOVE[r.p].seat : r.p;
  function seatRows(num, box) { refresh(); return H.rows.filter(r => r.to === String(num) && intoBox(r) === box); }
  function seatPill(num, box) {
    const L = seatRows(num, box); if (!L.length) return "";
    const tip = [`Live closer to this store than to where they work now:`]
      .concat(L.slice(0, 6).map(r => `• ${r.n}, ${WORD[r.p][0]} at ${fromName(r)}, about ${r.d1 - r.d2} mi closer to here${r.k === "grow" ? " (ready to move up)" : ""}`))
      .concat(L.length > 6 ? [`• and ${L.length - 6} more`] : [], ["Ask their District Manager."]).join("\n");
    return `<span class="stf-badge lmhome lm-home" tabindex="0" data-tip="${esc(tip)}">📍 ${L.length} live${L.length === 1 ? "s" : ""} closer</span>`;
  }
  // Everyone with a suggestion, among these stores (where they work now): growth first, then the biggest trips saved
  function listFrom(nums) {
    refresh(); const S = nums instanceof Set ? nums : new Set([].concat(nums).map(String));
    const rank = r => r.k === "grow" ? 0 : 1;
    return H.rows.filter(r => S.has(r.from)).sort((a, b) => rank(a) - rank(b) || (a.d2 - a.d1) - (b.d2 - b.d1) || a.n.localeCompare(b.n));
  }
  root.LMHome = { MIN, MILES, badgeText, who, refresh, personRow, personBadge, personTip, seatPill, seatRows, listFrom, sfull, toName, fromName, WORD, ready: () => H.src !== "" && !H.loading, rows: () => (refresh(), H.rows) };

  /* ---------- Settings → Home ZIPs (admins): addresses to check and people with no home ZIP ---------- */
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

  const person = e => `<button class="who" data-person="${esc(e.id)}" title="Open in Certifications">${esc(e.name)}</button><span class="sub">${esc(posLabel(e.pos))}</span>`;
  const store = (n, sub) => `${esc(storeLabel(n))} #${esc(n.num)}<span class="sub">${sub}</span>`;
  const ui = { all: false };
  function renderHomePane() {
    const el = $("setPaneHomes"); if (!el) return;
    if (!isAdmin()) { el.innerHTML = ""; return; }
    if (!$("closerCss")) { const st = document.createElement("style"); st.id = "closerCss"; st.textContent = css; document.head.appendChild(st); }
    if (!root.LMHR || !LMHR.loaded() || !Object.keys(LM.people || {}).length) { el.innerHTML = `<div class="empty">Loading people and home ZIP codes. If this stays, import the HR report in Uploads.</div>`; return; }
    if (!zipsReady()) { el.innerHTML = `<div class="empty">Loading ZIP code locations…</div>`; return; }
    const D = build(), far = D.rows.filter(r => r.own >= FAR), noZip = D.noZip;
    const L = (list, cols, row) => list.length ? `<div class="box"><table><thead><tr>${cols.map(c => `<th>${c}</th>`).join("")}</tr></thead><tbody>${(ui.all ? list : list.slice(0, PAGE)).map(row).join("")}</tbody></table>${!ui.all && list.length > PAGE ? `<div class="more"><button class="btn" data-all>Show all ${list.length}</button></div>` : ""}</div>` : `<div class="empty">Nobody.</div>`;
    el.innerHTML = `<div class="cls"><p class="lead">Home ZIPs come from the HR report. A badge on a person's tile shows when they live at least ${MIN} miles closer to another store that's short in their position. These two lists are for fixing the data behind it.</p>
      <div class="sect">Address to check (${far.length}) ${root.tipHtml ? tipHtml(`Their home ZIP is ${FAR}+ miles from their store.\nIt may be an old address. Check it in HR.`) : ""}</div>
      ${L(far, ["Person", "Works at", "Home ZIP"], r => `<tr><td>${person(r.e)}</td><td>${store(r.node, `${miles(r.own)} from home · ${esc(r.dm)}`)}</td><td>${esc(r.zip)}</td></tr>`)}
      <div class="sect" style="margin-top:14px">No home ZIP (${noZip.length}) ${root.tipHtml ? tipHtml("No home ZIP found for them, so they can't be checked.\nImport the HR report in Uploads.") : ""}</div>
      ${L(noZip, ["Person", "Works at"], r => `<tr><td>${person(r.e)}</td><td>${store(r.node, esc(r.dm))}</td></tr>`)}</div>`;
    el.querySelectorAll("[data-person]").forEach(b => b.addEventListener("click", () => { closeModal("setModal"); setTab("people"); jumpToEmp(b.dataset.person); }));
    el.querySelectorAll("[data-all]").forEach(b => b.addEventListener("click", () => { ui.all = true; renderHomePane(); }));
  }
  root.renderHomePane = renderHomePane;

  let t = 0;
  const later = () => { clearTimeout(t); t = setTimeout(() => { H.at = 0; if (who()) { refresh(); root.dispatchEvent(new Event("leadmi-home")); } const p = $("setPaneHomes"); if (p && p.classList.contains("on")) renderHomePane(); }, 400); };
  ["leadmi-data", "leadmi-bench", "leadmi-tree", "leadmi-scope"].forEach(ev => root.addEventListener(ev, later));
})(window);
