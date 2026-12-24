/* LeadMi: floaters, people who clock in at more than one store.
   LeadMi keeps each person at one store (the one with the most hours lately), and only that store counts them. This finds
   their other stores from the last 6 weeks of punches, for the "Floats" badge, their tile among the people at every other
   store they work at (in the box for the job they do there), the Floaters tile and list, and the warning when their hours at all stores together pass 40 in a week.
   How a floater counts (share): one person, split by their hours at each store over those 6 weeks, so the parts add up to 1.
   Only hourly people who go back and forth are split. Someone who may have switched stores counts whole at the newer store;
   everyone else (one-shift cover, salaried managers, a number to check) counts whole at their main store.

   People are matched by employee number (hashed), never by name: two people can share a name.
     floats  2 or more shifts at each of two stores, going back and forth
     moved   2 or more shifts at each, but one store ended before the other began: they may have switched stores
     once    only a single shift away from their usual store
     check   one employee number with so many hours, or two stores at the same time, that it may be two people

   Who sees it: anyone who can open the store, for the people who work there. A District Manager, Director or store login
   can't read other stores' punches, so an all-stores admin's browser saves each store's floaters on that store's newest
   labor_days document as fl: { from, to, rows }. Hours and store names only, never pay. */
(function (root) {
  "use strict";
  const DAYS = 42, OVER = 40, TOO_MANY = 80, MIN_SHIFTS = 3, TWICE = 2;   // TWICE: once can be a fluke, so an alert needs it in 2 weeks (or on 2 days)
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const add = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const monday = iso => add(iso, -((new Date(iso + "T12:00:00Z").getUTCDay() + 6) % 7));
  const day = iso => new Date(iso + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const r1 = h => Math.round(h * 10) / 10;

  /* o: { punches, people, numOf(store), nameOf(num) }
     Returns { from, to, rows: [{ e, n, sal, home, kind, stores: [{ num, name, h, shifts, first, last, box }], weeks: [{ from, h, stores }] }] }.
     stores: most hours first. box: the job they clock in as at that store, "shift" (any manager) or "tm". weeks: only the weeks they worked at more than one store. */
  function find(o) {
    const all = o.punches || [], people = o.people || {};
    let to = ""; all.forEach(p => { if (p.date > to) to = p.date; });
    if (!to) return { from: "", to: "", rows: [] };
    const start = add(to, -(DAYS - 1)), who = {}; let from = to;
    all.forEach(p => {
      if (p.date < start) return;
      if (p.date < from) from = p.date;
      const h = +p.hours || 0; if (!p.empId || h <= 0) return;
      const w = who[p.empId] || (who[p.empId] = { stores: {}, weeks: {}, sal: 0, h: 0, name: "", at: "", times: [] }), num = o.numOf(p.store);
      const s = w.stores[num] || (w.stores[num] = { num, h: 0, days: new Set(), first: p.date, last: p.date, mgr: 0 });
      s.h += h; if (/m(gm|ana)/i.test(p.role || "")) s.mgr += h; s.days.add(p.date); if (p.date < s.first) s.first = p.date; if (p.date > s.last) s.last = p.date;
      const m = monday(p.date), k = w.weeks[m] || (w.weeks[m] = {}); k[num] = (k[num] || 0) + h;
      w.h += h; if (/salar/i.test(p.role || "")) w.sal += h;
      if (p.date >= w.at) { w.at = p.date; w.name = ((p.first || "") + " " + (p.last || "")).trim(); }
      if (p.inAt && p.outAt) w.times.push([p.inAt, p.outAt, num]);
    });
    const rows = [];
    Object.entries(who).forEach(([e, w]) => {
      const st = Object.values(w.stores); if (st.length < 2) return;
      const P = people[e] || {}; if (P.status === "inactive") return;
      const stores = st.sort((a, b) => b.h - a.h).map(s => ({ num: s.num, name: o.nameOf(s.num), h: r1(s.h), shifts: s.days.size, first: s.first, last: s.last, box: s.mgr > s.h / 2 ? "shift" : "tm" }));
      const weeks = Object.entries(w.weeks).filter(([, k]) => Object.keys(k).length > 1)
        .map(([f, k]) => ({ from: f, h: r1(Object.values(k).reduce((a, b) => a + b, 0)), stores: Object.keys(k).length })).sort((a, b) => a.from < b.from ? -1 : 1);
      // on the clock at two stores at once: a real minute of overlap, not one punch ending as the next begins
      w.times.sort((a, b) => a[0] < b[0] ? -1 : 1);
      const both = new Set(); let end = null;
      w.times.forEach(t => { if (end && t[0] < end[1] && t[2] !== end[2]) both.add(t[0].slice(0, 10)); if (!end || t[1] > end[1]) end = t; });
      const clash = both.size >= TWICE, often = stores.filter(s => s.shifts >= MIN_SHIFTS), byDay = often.slice().sort((a, b) => a.first < b.first ? -1 : 1);
      const kind = clash || weeks.filter(k => k.h >= TOO_MANY).length >= TWICE ? "check" : often.length < 2 ? "once"
        : byDay.every((s, i) => !i || byDay[i - 1].last < s.first) ? "moved" : "floats";
      const home = P.store ? o.numOf(P.store) : stores[0].num;
      rows.push({ e, n: P.name || w.name, sal: w.sal > w.h / 2, home, kind, clash, stores, weeks });
    });
    rows.sort((a, b) => a.n.localeCompare(b.n));
    return { from, to, rows };
  }
  // The busiest week past 40 hours, all stores together, and how many there were (n), when it's more than one. Salaried people have no overtime.
  function over(r) { const L = r.sal ? [] : r.weeks.filter(k => k.h > OVER).sort((a, b) => b.h - a.h); return L.length >= TWICE ? Object.assign({ n: L.length }, L[0]) : null; }

  /* ---------- the app's data ---------- */
  const session = () => { try { return SESSION; } catch (e) { return null; } };
  const isGm = () => { const S = session(); return !!S && S.role === "manager"; };
  const nice = n => root.cleanName ? cleanName(n) : n;
  function nameOf(num) {
    const s = ((root.LM || {}).stores || {})[num];
    return String((s && s.name) || "").replace(/\s*·?\s*#\s*\d+\s*$/, "").trim() || "Store";
  }
  const isCs = num => /^[A-Z]/.test(String(num)), label = s => isCs(s.num) ? s.name : `${s.name} #${s.num}`;   // C-stores go by name
  let memo = null;
  function result() {
    if (memo) return memo;
    const LM = root.LM || {}, SF = root.LeadMiStaffing; if (!SF || !LM.dayDocs) return { from: "", to: "", rows: [] };
    if (LM.dayScope() == null) return (memo = find({ punches: (LM._all && LM._all.punches) || LM.punches, people: (LM._all && LM._all.people) || LM.people, numOf: SF.fmNumOf, nameOf }));
    // limited to some stores: what was saved for them. A store's newest copy wins, and one from an older import is ignored.
    const docs = Object.values(LM.dayDocs()).filter(d => d.fl && d.fl.to), to = docs.reduce((m, d) => d.fl.to > m ? d.fl.to : m, ""), seen = {};
    const now = docs.filter(d => d.fl.to === to);
    now.forEach(d => (d.fl.rows || []).forEach(r => { seen[r.e] = r; }));
    return (memo = { from: now.length ? now[0].fl.from : "", to, rows: Object.values(seen).sort((a, b) => a.n.localeCompare(b.n)) });
  }
  // C-stores' floaters, from their own punches (csteam.js). Their employee number here is their Bench Plan id.
  const csRows = () => root.LMCsTeam && root.LMCStore ? root.LMCsTeam.floats(root.LMCStore.rows().map(r => r.code)) : [];
  // everyone who works at one of these stores and somewhere else too
  const at = nums => { const S = new Set(nums); return (nums.some(isCs) ? csRows() : result().rows).filter(r => r.stores.some(s => S.has(s.num))); };
  const one = eid => (/^cs_/.test(eid) ? csRows() : result().rows).find(r => r.e === eid) || null;
  const latest = r => r.stores.filter(s => s.shifts >= MIN_SHIFTS).sort((a, b) => a.last < b.last ? 1 : -1)[0] || r.stores[0];
  const splits = r => r.kind === "floats" && !r.sal;
  // how much of this person store num counts, 0 to 1. own: num is where LeadMi keeps them.
  function shareOf(r, num, own) {
    const s = r.stores.find(x => x.num === num); if (!s) return own ? 1 : 0;
    if (splits(r)) return s.h / r.stores.reduce((a, x) => a + x.h, 0);
    if (r.kind === "moved") return latest(r).num === num ? 1 : 0;
    return own ? 1 : 0;
  }
  const share = (eid, num) => { const r = one(eid); return r ? shareOf(r, num, true) : 1; };   // for someone LeadMi keeps at num
  const counted = r => r.kind === "floats" || r.kind === "check";

  /* An all-stores admin's browser saves each store's floaters for its District Manager, Director and store login. One write per
     store, only when it changed (in practice, after an import). Everyone already re-reads those documents after an import. */
  let saving = false;
  async function publish() {
    const S = session(), LM = root.LM || {};
    if (saving || !S || S._sim || !(typeof isAllAdmin === "function" && isAllAdmin()) || !root.FS || !FS.db || !LM.dayDocs || LM.dayScope() != null) return;
    if (!root.LM_TREE_READY || !Object.keys(LM.people || {}).length) return;   // store names and home stores aren't here yet
    const res = result(); if (!res.to) return;
    const newest = {}, num = root.LeadMiStaffing.fmNumOf;
    Object.entries(LM.dayDocs()).forEach(([id, d]) => { if (!newest[d.store] || d.month > newest[d.store].d.month) newest[d.store] = { id, d }; });
    const ops = [];
    Object.values(newest).forEach(({ id, d }) => {
      const fl = { from: res.from, to: res.to, rows: res.rows.filter(r => r.stores.some(s => s.num === num(d.store))) };
      if (same(fl, d.fl)) return;
      ops.push([id, d, fl]);
    });
    if (!ops.length) return;
    saving = true;
    try {
      const b = FS.writeBatch(FS.db);
      ops.forEach(([id, , fl]) => b.set(FS.doc(FS.db, "labor_days", id), { fl, updatedAt: Date.now() }, { merge: true }));
      await b.commit(); ops.forEach(([, d, fl]) => { d.fl = fl; });
      console.info("LeadMi: saved floaters for " + plural(ops.length, "store"));
    } catch (e) { console.warn("floaters", e); } finally { saving = false; }
  }
  // the database hands keys back in its own order, so compare with the keys sorted
  const flat = v => Array.isArray(v) ? "[" + v.map(flat).join() + "]" : v && typeof v === "object" ? "{" + Object.keys(v).sort().map(k => k + ":" + flat(v[k])).join() + "}" : JSON.stringify(v);
  const same = (a, b) => !!b && flat(a) === flat(b);

  /* ---------- badges ---------- */
  const span = r => { const R = r && r.cs ? r : result(); return R.to ? `${day(R.from)} to ${day(R.to)}` : ""; };
  function tip(r) {
    const top = r.weeks.slice().sort((a, b) => b.h - a.h)[0];
    return [`Worked at ${plural(r.stores.length, "store")}, ${span(r)}:`]
      .concat(r.stores.map(s => `• ${label(s)}: ${plural(Math.round(s.h), "hour")}, ${plural(s.shifts, "shift")}${splits(r) && !r.cs ? `. Counts as ${shareOf(r, s.num).toFixed(1)}` : ""}`))
      .concat(top ? [`Busiest week split between stores: ${Math.round(top.h)} hours in all.`] : []).join("\n");
  }
  const P = (cls, text, t) => `<span class="pill ${cls} stf-tp" tabindex="0" data-tip="${esc(t)}">${text}</span>`;
  function overPill(r) {
    const o = over(r); if (!o) return "";
    return P("bad", `⚠ Over ${OVER} hrs in ${o.n} weeks`, `Over ${OVER} hours in ${o.n} weeks, ${span(r)}.\nThe most: ${r1(o.h)} hours at ${plural(o.stores, "store")} the week of ${day(o.from)}.\nOvertime starts at ${OVER}, all stores together.\nCheck with the other store before adding shifts.`);
  }
  function checkPill(r) {
    if (r.kind !== "check" || isGm()) return "";
    const top = r.weeks.slice().sort((a, b) => b.h - a.h)[0];
    return P("warn", "Check employee number", [r.clash ? "One employee number was on the clock at two stores at the same time, on 2 or more days." : `One employee number has ${Math.round(top.h)} hours at ${plural(top.stores, "store")} the week of ${day(top.from)}.`,
      "It could be one person working both, or two people sharing a number.", "Ask both stores who is clocking in."].join("\n"));
  }
  const floatPill = r => counted(r) ? P("lmfloat", "⇄ Floats", tip(r)) : "";
  // on a person's tile in the store that counts them
  function badge(eid, p, num) {
    // a manager FindMi lists at a store that counts them elsewhere has a tile here with no employee number: go by name at this store
    const r = one(eid) || (p && p.ghost ? at([num]).find(x => root.LeadMiStaffing.samePerson(x.n, p.fmName || p.name)) : null); return r ? floatPill(r) + (r.kind === "moved" && latest(r).num !== num ? P("info", "May have switched stores", movedTip(r) + `\nCounted at ${latest(r).name}, not here.`) : "") + overPill(r) + checkPill(r) : "";
  }

  /* ---------- the other stores they work at ----------
     A person belongs to one store, so every other store's boxes have to be told about them: these tiles sit right after the
     store's own people, in the box for the job they do there. Each counts here by their share, and they can't be dragged. */
  // Who floats into a store (s: a benchModel store). Leaves out anyone already on its sheet, including a manager FindMi lists here.
  function into(s) {
    const mine = new Set(s.people.map(p => p.eid)), SF = root.LeadMiStaffing;
    return at([s.num]).filter(r => !mine.has(r.e) && (r.kind !== "once" || over(r)) && (r.kind !== "moved" || latest(r).num === s.num) && !s.people.some(p => p.ghost && SF.samePerson(r.n, p.fmName || p.name)));
  }
  const boxOf = (r, num) => r.stores.find(x => x.num === num).box || (r.sal ? "shift" : "tm");
  // { shift, tm }: how much the people floating in add to each box
  function adds(s) { const o = { shift: 0, tm: 0 }; into(s).forEach(r => { o[boxOf(r, s.num)] += shareOf(r, s.num); }); return o; }
  // Why a box's count has a decimal: each split person's part here
  function splitTip(s, box) {
    const L = s[box].map(p => one(p.eid)).filter(r => r && splits(r)).concat(into(s).filter(r => splits(r) && boxOf(r, s.num) === box));
    return { n: L.length, tip: L.length ? ["Floaters count by their share of hours at each store:"].concat(L.map(r => `• ${nice(r.n)}: ${shareOf(r, s.num).toFixed(1)}`), ["More than half a person short counts as 1 to hire."]).join("\n") : "" };
  }
  // box: "shift" or "tm". Returns { n, html }. canOpen(num): the person's main store is one this viewer can open.
  function tiles(s, box, canOpen) {
    const L = into(s).filter(r => boxOf(r, s.num) === box);
    return { n: L.length, html: L.map(r => {
      const h = r.stores.find(x => x.num === s.num), own = r.stores.find(x => x.num === r.home) || r.stores.find(x => x.num !== s.num);
      return `<div class="fl-tile" data-fl="${esc(r.e)}"><div class="nm">${who(r, canOpen)}</div><div class="sub">Main store: ${esc(label(own))}</div><div class="sub">${plural(Math.round(h.h), "hour")} here, ${plural(h.shifts, "shift")}</div><div class="sub">${splits(r) && !r.cs ? `Counts as ${shareOf(r, s.num).toFixed(1)} here` : shareOf(r, s.num) ? "Counted here" : "Counted at their main store"}</div>
        <div class="sub">${r.kind === "moved" ? P("info", "May have switched stores", movedTip(r)) : r.kind === "once" ? P("lmfloat", "⇄ Covered a shift or two", tip(r)) : floatPill(r)}${overPill(r)}${checkPill(r)}</div></div>`; }).join("") };
  }
  const who = (r, canOpen) => canOpen(r.home) ? `<button type="button" class="who" data-goto="${esc(r.home + "|" + r.e)}">${esc(nice(r.n))}</button>` : `<b>${esc(nice(r.n))}</b>`;
  const movedTo = r => { const s = r.stores.slice().sort((a, b) => a.first < b.first ? 1 : -1)[0]; return `At ${s.name} since ${day(s.first)}`; };
  function movedTip(r) {
    const s = r.stores.slice().sort((a, b) => a.first < b.first ? -1 : 1);
    return s.map((x, i) => i < s.length - 1 ? `• ${label(x)} until ${day(x.last)}` : `• ${label(x)} since ${day(x.first)}`).join("\n");
  }

  /* ---------- the tile on Bench Plan and the list behind it ---------- */
  function summary(nums) { const L = at(nums); return { n: L.filter(counted).length, over: L.filter(over).length, any: L.length }; }
  function listHtml(nums, canOpen) {
    const L = at(nums), get = k => L.filter(r => r.kind === k).sort((a, b) => ((over(b) || {}).h || 0) - ((over(a) || {}).h || 0) || a.n.localeCompare(b.n));
    const row = r => `<div class="r">${who(r, canOpen)}<span class="sub">${r.stores.map(s => `${esc(label(s))} <b>${Math.round(s.h)} hrs</b>`).join(" · ")}</span>${overPill(r)}${checkPill(r)}${r.kind === "moved" ? `<span class="pill info">${esc(movedTo(r))}</span>` : ""}</div>`;
    const part = (k, h) => { const x = get(k); return x.length ? `<h3>${h} (${x.length})</h3>${x.map(row).join("")}` : ""; };
    const one = get("once"), oneOver = one.filter(over);
    return `<div class="stf-panel stf-plist fl-list" role="region" aria-label="Floaters">
      <h3>Hours at each store, ${esc(span(L[0]))}</h3>
      ${L.length ? "" : `<div class="stf-empty">Nobody worked at more than one store.</div>`}
      ${part("check", "Check these employee numbers")}${part("floats", "Float between stores")}${part("moved", "May have switched stores")}
      ${one.length ? `<details${oneOver.length ? " open" : ""}><summary>Covered a shift or two at another store (${one.length})</summary>${one.map(row).join("")}</details>` : ""}</div>`;
  }

  const css = `.stf .pill.lmfloat{background:#e6f0ff;color:#1d4f91}
    .stf .fl-tile{width:200px;border:1px dashed var(--navy,#251d7f);border-radius:9px;padding:8px 10px;background:var(--surface-2,#f7f8fb);display:grid;gap:4px;align-content:start;min-width:0}
    .stf .fl-tile .nm{font-weight:700} .stf .fl-tile .sub{display:flex;flex-wrap:wrap;gap:2px 8px;font-size:.76rem;color:var(--muted,#64748b)}
    .stf .fl-tile .who{font:inherit;font-weight:700;color:var(--navy,#251d7f);background:none;border:0;padding:0;cursor:pointer;text-align:left} .stf .fl-tile .who:hover{text-decoration:underline}
    @media (max-width:700px){.stf .fl-tile{width:calc(50% - 5px)}}
    .stf .fl-list summary{cursor:pointer;font-weight:700;font-size:.8rem;padding:8px 12px;color:var(--muted,#64748b)}`;
  if (root.document) {
    const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st);
    let t; const later = () => { memo = null; clearTimeout(t); t = setTimeout(publish, 3000); };
    ["leadmi-data", "leadmi-tree", "leadmi-scope"].forEach(ev => root.addEventListener(ev, later));
  }
  root.LMFloat = { find, over, result, at, one, counted, badge, share, shareOf, boxOf, adds, splitTip, into, tiles, summary, listHtml, publish };
})(typeof window !== "undefined" ? window : globalThis);
