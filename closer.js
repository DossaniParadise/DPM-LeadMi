/* ============================================================
   LeadMi · Closer to a store that needs them

   "Could work closer to home" on Bench Plan: someone lives at least MIN miles closer to another store of the same
   brand that's short in their job, or (past the 90% cutoff, no seat above them at their own store) has an open seat
   above them there. Their tile says "📍 BK #26924 Corinth might want them"; the store's open seat shows who lives
   closer. No tab: the suggestion sits where people look, and the tile lists everyone at your level.

   Home = center of the home ZIP from the HR report (never a street address).
   Store = its FindMi map position, or the center of its ZIP without one.
   Distances are straight lines, so they are rough. Homes FAR miles or more from their store are kept apart as
   addresses to check (Settings → Home ZIPs, admins only), with the people who have no home ZIP, and get no
   suggestion until an admin confirms the address there (labor_hr/addr_ok, see LMAddr in labor.js).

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
  const FAR = 45;   // miles (the owner's call): few people drive this far to a store job, so someone checks the address first
  const MIN = HOME_MIN_MILES;   // 15 miles (index.html): the owner found 10 too sensitive
  // Miles closer to home, per kind: same job ("side") and a step up ("grow"). Separate so each can be tuned.
  const MILES = { side: MIN };
  // A step up ("grow"): past the 90% cutoff, no open seat above them at their own store. Up to GROW_N stores of the same
  // brand with a real open seat above them, nearest their home first, within GROW miles of home (or no farther than they
  // drive now). Not required to be closer than their store: the point is somewhere to grow (the owner's call).
  const GROW = typeof GROW_MAX_MILES === "number" ? GROW_MAX_MILES : 25, GROW_N = 3;
  const storeLabel = n => String(n.name || "").replace(/\s*·?\s*#\s*\d+\s*$/, "") || "Store";

  // Homes FAR miles or more from the store (far: to check, ok: confirmed) and people with no usable home ZIP
  function build() {
    const far = [], ok = [], noZip = [];
    Object.values(storeIndex).forEach(node => storeEmployees(node).forEach(e => {
      if (e._ghost) return;   // a FindMi manager who isn't on the punches has no HR row to compare
      const h = homeInfo(e), base = { e, node };
      if (!h || h.own == null) { noZip.push(base); return; }
      if (h.own >= FAR) (LMAddr.ok(e.eid, h.zip, node.num) ? ok : far).push(Object.assign(base, { zip: h.zip, own: h.own }));
    }));
    return { far, ok, noZip };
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
    if (!S._sim && typeof isAdmin === "function" && isAdmin()) return isAllAdmin() || canSeePay() ? "admin" : "lead";   // salaries hidden: home ZIPs come with them, so an admin for some stores reads the saved list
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
  const OPEN = { gm: s => s.gm.length ? 0 : 1, agm: s => s.agm.length || s.gm.length >= 2 ? 0 : 1, shift: s => Math.max(0, -s.varShift), tm: s => Math.max(0, -s.varTeam) };
  const SPARE = { gm: () => 0, agm: () => 0, shift: s => Math.max(0, s.varShift), tm: s => Math.max(0, s.varTeam) };
  const ABOVE = { tm: { seat: "shift", one: "shift manager" }, shift: { seat: "agm", one: "AGM" } };
  // A goal nobody typed is LeadMi's count from sales, which loads store by store. Until every store's has loaded, a store can
  // look like it has one to spare (or a seat open) when it doesn't, so nothing is worked out until then.
  const goalSettled = s => { const a = s.T.src.shift, b = s.T.src.team;
    if (a === "loading" || b === "loading" || s.T.counting) return false;
    return true; };   // staffing.js marks a goal "loading" until its store's sales have loaded (LMPeopleGoal)
  function liveRows() {
    if (!root.LMBench || !LMBench.loaded() || !root.LeadMiStaffing || !LeadMiStaffing.promoOf) return null;
    const M = LeadMiStaffing.benchModel(LM), bench = {}; M.stores.forEach(s => bench[s.num] = s);
    if (!M.stores.every(goalSettled)) return null;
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
    const dmOf = num => { const b = bench[num]; return b && !/^No District Manager$/.test(b.dm || "") ? b.dm || "" : ""; };
    const growTo = (home, d1, node, open) => {
      const L = [];
      Object.values(storeIndex).forEach(n => {
        if (n === node || n.brand !== node.brand || !bench[n.num] || bench[n.num].noPunch) return;
        const need = open(bench[n.num]), ll = need && storeLL(n); if (!ll) return;
        const d2 = milesLL(home, ll); if (d2 <= Math.max(GROW, d1)) L.push({ to: n.num, tn: sfull(n.num), d2: Math.round(d2), need, dm: dmOf(n.num) });
      });
      return L.sort((a, b) => a.d2 - b.d2).slice(0, GROW_N);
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
        const d1 = milesLL(home, ownLL); if (d1 >= FAR && !LMAddr.ok(p.eid, r.z, s.num)) return;   // nobody has checked the address yet
        const base = { e: p.eid, n: p.name, p: box, from: s.num, fn: sfull(s.num), d1: Math.round(d1), z: r.z, ...(d1 >= FAR ? { ok: 1 } : {}),
          dm: /^No District Manager$/.test(s.dm || "") ? "" : s.dm || "", dn: s.doName || "", have: s[box].length + (box === "tm" ? s.agm.length : 0), goal: box === "shift" ? s.target : s.T.team };
        const ups = grow.has(p) ? growTo(home, d1, node, OPEN[ABOVE[box].seat]) : [];
        if (ups.length) { const u = ups[0]; rows.push(Object.assign(base, { k: "grow", to: u.to, tn: u.tn, d2: u.d2, need: u.need, opts: ups })); return; }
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
      if (H.src !== "live" || H.key !== k || !H.at) { const L = liveRows(); if (!L) return; H.rows = L; H.src = "live"; H.key = k; H.at = Date.now(); publish(); }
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
      Object.values(docs || {}).forEach(d => [].concat(d.out || [], d.in || []).forEach(r => { const k = r.e + "|" + r.from + "|" + r.to; if (r.gap || (r.k !== "grow" && r.d1 - r.d2 < (MILES[r.k] || MIN)) || (r.k === "grow" && !r.opts) || (r.d1 > FAR && !r.ok)) return; if (!seen.has(k)) { seen.add(k); rows.push(r); } }));   // copies saved before the 15-mile, no-gap and confirmed-address rules
      H.rows = rows; H.src = "saved:" + key; H.loading = "";
      root.dispatchEvent(new Event("leadmi-home"));
    }).catch(e => { console.warn("home copies", e); H.loading = ""; });
  }
  // An all-stores admin's browser keeps labor_home_store up to date, one document per store, rewriting only what changed.
  async function publish() {
    if (!(typeof isAllAdmin === "function" && isAllAdmin()) || !root.FS || !FS.db) return;
    if (H.busy) { H.again = true; return; } H.busy = true;
    try {
      // copies saved before they carried updatedAt can't be seen to change (FSync reads changes by updatedAt): rewrite them all once
      if (!H.pub) { H.pub = {}; const old = await FSync.load("labor_home_store").catch(() => ({})); H.stale = Object.values(old || {}).some(d => d && !d.updatedAt); Object.values(old || {}).forEach(d => { if (d && d.store && d.updatedAt) H.pub[d.store] = d.h || ""; }); }
      const ops = [];
      Object.keys(storeIndex).forEach(num => {
        const out = H.rows.filter(r => r.from === num), inn = H.rows.filter(r => r.to === num || (r.opts || []).some(o => o.to === num)).map(r => { const c = Object.assign({}, r); delete c.z; return c; });
        const body = JSON.stringify([out, inn]); let h = 0; for (let i = 0; i < body.length; i++) h = (h * 31 + body.charCodeAt(i)) | 0;
        const hs = String(h);
        if ((H.pub[num] || "") === hs || (!out.length && !inn.length && H.pub[num] === undefined)) return;
        ops.push([num, { store: num, v: 2, h: hs, out, in: inn, at: Date.now(), updatedAt: Date.now() }]); H.pub[num] = hs;
      });
      for (let i = 0; i < ops.length; i += 200) { const b = FS.writeBatch(FS.db); ops.slice(i, i + 200).forEach(([id, d]) => b.set(FS.doc(FS.db, "labor_home_store", id), d)); await b.commit(); }
      if (H.stale && ops.length) { H.stale = false; await FSync.markDeleted("labor_home_store"); }   // every browser reads the new copies in full once
    } catch (e) { console.warn("home copies", e); H.pub = null; } finally { H.busy = false; if (H.again) { H.again = false; publish(); } }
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
    const spare = [r.have != null && r.goal != null ? `${fromShort(r)} has ${r.have} ${WORD[r.p][r.have === 1 ? 0 : 1]} and needs ${r.goal}${r.spare && r.of > r.spare ? `, so it can spare ${r.spare}, and ${r.of} there could move. Pick who.` : "."}` : r.spare && r.of > r.spare ? `${fromShort(r)} can spare ${r.spare}, and ${r.of} there could move. Pick who.` : ""].filter(Boolean);
    if (r.k === "grow") return growLines(r).join("\n");
    const seat = r.p === "gm" || r.p === "agm";
    return [`Same job, closer to home: ${miles}.`,
      seat ? `${t} has no ${WORD[r.p][0]}.` : `${t} is short ${r.need} ${WORD[r.p][r.need === 1 ? 0 : 1]}.`]
      .concat(spare, [`Ask if they'd like to work closer to home.`]).join("\n");
  }
  // A step up somewhere else: the stores with an open seat above them, nearest their home first, and what their store keeps
  const optsOf = r => r.opts || [{ to: r.to, tn: r.tn, d2: r.d2, need: r.need }];
  function growLines(r) {
    const A = ABOVE[r.p], L = optsOf(r);
    return [`No open ${A.one} seat at ${fromShort(r)}. ${L.length === 1 ? "A store" : "Stores"} with one, nearest their home:`]
      .concat(L.map(o => `• ${o.tn || sfull(o.to)}, ${o.d2 < 1 ? "under a mile" : o.d2 + (o.d2 === 1 ? " mile" : " miles")} from home${o.dm && o.dm !== r.dm ? ` (DM ${o.dm})` : ""}`),
        r.have != null && r.goal != null ? [`${fromShort(r)} has ${r.have} ${WORD[r.p][r.have === 1 ? 0 : 1]} and needs ${r.goal}, so it would keep ${r.have - 1}.${r.spare && r.of > r.spare ? ` It can spare ${r.spare}, and ${r.of} there could move. Pick who.` : ""}`] : [],
        [`They live ${r.d1} miles from ${fromShort(r)} now.`, askWho(r)]);
  }
  function personBadge(eid, name, num) {
    const r = personRow(eid, name, num); if (!r) return "";
    return `<span class="pill ${r.k === "grow" ? "ok" : "warn"} lm-home" tabindex="0" data-tip="${esc(personTip(r))}">${r.k === "grow" ? "⬆" : "📍"} ${esc(badgeText(r))}</span>`;
  }
  // The other side: on a store's open seats, who works elsewhere and lives closer to this store
  const intoBox = r => r.k === "grow" ? ABOVE[r.p].seat : r.p;
  function seatRows(num, box) { refresh(); num = String(num); return H.rows.filter(r => intoBox(r) === box && (r.k === "grow" ? optsOf(r).some(o => o.to === num) : r.to === num)); }
  // Who to ask: the District Manager of the store they work at now (FindMi), or its Director when it has no DM
  const askWho = r => r.dm ? `Ask ${r.dm}, their DM.` : r.dn ? `Ask ${r.dn}, their Director.` : `Ask their District Manager.`;
  function seatPill(num, box) {
    const L = seatRows(num, box); if (!L.length) return "";
    const up = L.some(r => r.k === "grow");
    const tip = [up ? `Work at another store and could fill this seat:` : `Live closer to this store than to where they work now:`]
      .concat(L.slice(0, 6).map(r => `• ${r.n}, ${WORD[r.p][0]} at ${fromName(r)}, ${r.k === "grow" ? `ready to move up, ${(optsOf(r).find(o => o.to === String(num)) || r).d2} mi from home to here` : `about ${r.d1 - r.d2} mi closer to here`}.${r.have != null && r.goal != null ? ` ${fromShort(r)} has ${r.have} and needs ${r.goal}.` : ""} ${askWho(r)}`))
      .concat(L.length > 6 ? [`• and ${L.length - 6} more`] : []).join("\n");
    return `<span class="stf-badge lmhome lm-home" tabindex="0" data-tip="${esc(tip)}">📍 ${L.length} ${up ? "could fill this" : `live${L.length === 1 ? "s" : ""} closer`}</span>`;
  }
  // Everyone with a suggestion, among these stores (where they work now): growth first, then the biggest trips saved
  function listFrom(nums) {
    refresh(); const S = nums instanceof Set ? nums : new Set([].concat(nums).map(String));
    const rank = r => r.k === "grow" ? 0 : 1;
    return H.rows.filter(r => S.has(r.from)).sort((a, b) => rank(a) - rank(b) || (a.d2 - a.d1) - (b.d2 - b.d1) || a.n.localeCompare(b.n));
  }
  root.LMHome = { MIN, MILES, GROW, FAR, growLines, badgeText, who, refresh, personRow, personBadge, personTip, seatPill, seatRows, listFrom, sfull, toName, fromName, WORD, ready: () => H.src !== "" && !H.loading, rows: () => (refresh(), H.rows) };

  /* ---------- Settings → Home ZIPs (admins): addresses to check and people with no home ZIP ---------- */
  const job = e => `<span class="sub">${esc(posLabel(e.pos))}</span>`;
  // Why someone has no usable home ZIP, in words a District Manager or HR can act on
  function zipWhy(e, fix) {
    const r = LMHR.find(e.eid, e.name, e.storeNum);
    if (!r) { const m = fix[e.eid]; return m && m.hr ? `In Paycom as ${m.hr}?` : "Not found in Paycom"; }
    if (!r.z) return "Add their ZIP in Paycom";
    return zipLL(r.z) ? "Store has no address in FindMi" : `Fix ZIP ${r.z} in Paycom`;
  }
  const ui = { last: null, okOpen: false };
  function renderHomePane() {
    const el = $("setPaneHomes"); if (!el) return;
    if (!isAdmin()) { el.innerHTML = ""; return; }
    if (!root.LMHR || !LMHR.loaded() || !Object.keys(LM.people || {}).length) { el.innerHTML = `<div class="empty">Loading people and home ZIP codes. If this stays, import the HR report in Uploads.</div>`; return; }
    if (!zipsReady()) { el.innerHTML = `<div class="empty">Loading ZIP code locations…</div>`; return; }
    const D = build(), fix = {}, can = isAllAdmin() && !SESSION._sim;
    (LMFix.rows() || []).forEach(m => { fix[m.eid] = m; });
    const items = (list, todo) => list.map(r => ({ num: r.node.num, name: r.e.name, e: r.e, zip: r.zip, todo: todo(r) }));
    const card = (head, btn) => xs => `<div class="fixr zip h"><span>Person</span><span>Store</span><span>${head}</span></div>${xs.map(x => `<div class="fixr zip"><span><button class="who" data-person="${esc(x.e.id)}" title="Open in Certifications">${esc(x.name)}</button> ${job(x.e)}</span><span>${esc(x.store)}</span><span>${esc(x.todo)}</span>${btn && can && x.e.eid ? btn(x) : ""}</div>`).join("")}`;
    const yes = x => `<button class="btn xs primary okb" data-ok="${esc(x.e.eid)}" data-z="${esc(x.zip)}" data-s="${esc(x.num)}" data-n="${esc(x.name)}" aria-label="Yes, ${esc(x.name)}'s address is confirmed">Yes, confirmed</button>`;
    const undo = (eid, n) => `<button class="btn xs okb" data-undo="${esc(eid)}" aria-label="Undo for ${esc(n)}">Undo</button>`;
    const part = (title, tip, list, draw, top) => `<div class="sect"${top ? ` style="margin-top:0"` : ""}>${title} (${list.length}) ${root.tipHtml ? tipHtml(tip) : ""}</div>${list.length ? LMFix.board(list, draw) : `<div class="empty">Nobody.</div>`}`;
    const said = r => { const a = LMAddr.info(r.e.eid); return `ZIP ${r.zip}, ${Math.round(r.own)} mi. ${a ? `${a.by || a.email}, ${new Date(a.at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}` : ""}`; };
    const last = ui.last && D.ok.some(r => r.e.eid === ui.last.eid) ? ui.last : null;
    el.innerHTML = `<div class="fixok">${last ? `<div class="fixsaid" role="status"><b>✓ ${esc(last.n)}'s address is confirmed.</b> <button class="btn xs" data-undo="${esc(last.eid)}">Undo</button></div>` : ""}`
      + part("Address to check", `Their home ZIP is ${FAR}+ miles from their store.\nIt may be an old address, or it may be right.\nNo closer-store suggestion until someone confirms it.`, items(D.far, r => `Still at ZIP ${r.zip}? (${Math.round(r.own)} mi)`), card("What to fix", yes), true)
      + (D.ok.length ? `<details class="fixmore"${ui.okOpen ? " open" : ""}><summary>Confirmed (${D.ok.length})</summary>${LMFix.board(items(D.ok, said), card("Confirmed", x => undo(x.e.eid, x.name)))}</details>` : "") + `</div>`
      + part("No home ZIP", "Without one, we can't tell if another store is closer to home.", items(D.noZip, r => zipWhy(r.e, fix)), card("What to fix"));
    const det = el.querySelector(".fixmore"); if (det) det.addEventListener("toggle", () => { ui.okOpen = det.open; });
    const save = async (b, eid, rec, n) => {
      b.disabled = true;
      try { await LMAddr.set(eid, rec); ui.last = rec ? { eid, n } : null; H.at = 0; refresh(); root.dispatchEvent(new Event("leadmi-home")); }
      catch (e) { console.warn("confirm address", e); toast("Couldn't save. Try again."); }
      renderHomePane();
    };
    el.querySelectorAll("[data-ok]").forEach(b => b.addEventListener("click", () => save(b, b.dataset.ok, { z: b.dataset.z, s: b.dataset.s }, b.dataset.n)));
    el.querySelectorAll("[data-undo]").forEach(b => b.addEventListener("click", () => save(b, b.dataset.undo, null)));
    el.querySelectorAll("[data-person]").forEach(b => b.addEventListener("click", () => { closeModal("setModal"); setTab("people"); jumpToEmp(b.dataset.person); }));
  }
  root.renderHomePane = renderHomePane;

  let t = 0;
  const later = () => { clearTimeout(t); t = setTimeout(() => { H.at = 0; if (who()) { const was = JSON.stringify(H.rows); refresh(); if (JSON.stringify(H.rows) !== was) root.dispatchEvent(new Event("leadmi-home")); } if (root.LMSettings && LMSettings.showing("homes")) renderHomePane(); }, 400); };
  ["leadmi-data", "leadmi-bench", "leadmi-tree", "leadmi-scope", "leadmi-goals"].forEach(ev => root.addEventListener(ev, later));
})(window);
