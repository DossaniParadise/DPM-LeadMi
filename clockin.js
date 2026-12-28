/* LeadMi: salaried managers who aren't clocking in.
   Salaried managers are supposed to clock in like everyone else. This finds the ones with no punches in 3 or more of the latest
   6 full weeks (Mon-Sun), the latest one included, so a week or two of vacation isn't an alert and clocking in again clears it.
   With fewer than 4 weeks of punches nobody is flagged. It's for the Bench Plan action item (staffing.js) and the notice an
   all-stores admin sees under the header.

   Who counts as salaried, without reading anyone's pay: every GM in FindMi, and an AGM whose punches are "Mgmt Salary".
   Some AGMs are hourly, so an AGM who has never punched is listed to check and not counted.

   FindMi and the punches often spell a name differently (married name, second surname), so a manager is matched by:
     1. the same person by name at their store
     2. the same first and last name, punching as salaried at another store
     3. a salaried person at their store nobody else matched, who shares part of the name */
(function (root) {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const ASSUMED = 50;      // hours a week a salaried manager is supposed to work, used when there are no punches
  const WEEKS = 6, ENOUGH = 4, MISSED = 3;   // weeks to look at, weeks needed to say anything, weeks without a punch that make an alert
  const add = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const day = iso => new Date(iso + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const salaried = r => /salar/i.test(r || "");

  // The latest full weeks the punches cover, newest first. A file that runs through Saturday counts, as in uploads.js.
  function fullWeeks(from, to) {
    if (!from || !to) return [];
    const dow = (new Date(to + "T12:00:00Z").getUTCDay() + 6) % 7, out = [];   // Mon 0 ... Sun 6
    const end = dow === 6 ? to : dow === 5 ? add(to, 1) : add(to, -dow - 1);
    for (let i = 0; i < WEEKS && add(end, -7 * i - 6) >= from; i++) out.push({ from: add(end, -7 * i - 6), to: add(end, -7 * i) });
    return out;
  }

  /* o: { managers: {store: [{name, title}]}, punches, people, numOf(store), same(a, b), norm(name), hiredOf(name, eid, store) }
     Returns { week, span, stores: {num: { noData, out: [], check: [], ok: [], gm: [], agm: [] }} }. week: the latest full one; span: { from, to, n } of them all.
     out/check/ok entries: { name, title, eid, as, hours, missed, last, why }. hours: a week, on average over the weeks they punched. missed: weeks without a punch. gm/agm: { eid, name, h, role, assumed }, every manager in FindMi. */
  function find(o) {
    const punches = o.punches || [], people = o.people || {};
    let lo = "", hi = ""; punches.forEach(p => { if (!lo || p.date < lo) lo = p.date; if (p.date > hi) hi = p.date; });
    const W = fullWeeks(lo, hi), week = W[0] || null, span = week ? { from: W[W.length - 1].from, to: week.to, n: W.length } : null, res = { week, span, stores: {} };
    if (!week) return res;
    const who = {}, busy = new Set();
    Object.entries(people).forEach(([eid, p]) => { who[eid] = { eid, name: p.name || "", store: o.numOf(p.store), role: p.role || "", sal: salaried(p.role), hours: 0, last: p.lastSeen || "", gone: p.status === "inactive" }; });
    punches.forEach(p => {
      const w = who[p.empId] || (who[p.empId] = { eid: p.empId, name: ((p.first || "") + " " + (p.last || "")).trim(), store: o.numOf(p.store), role: p.role || "", sal: salaried(p.role), hours: 0, last: "" });
      if (p.date > w.last) w.last = p.date;
      if (p.date >= span.from && p.date <= span.to) { const n = o.numOf(p.store), k = W.findIndex(x => p.date >= x.from); w.hours += +p.hours || 0; (w.wks = w.wks || new Set()).add(k); if (!k) { w.in = true; busy.add(n); } (w.at = w.at || {})[n] = (w.at[n] || 0) + (+p.hours || 0); }
    });
    const all = Object.values(who), at = {}; all.forEach(w => (at[w.store] = at[w.store] || []).push(w));
    const words = s => o.norm(s).split(" ").filter(x => x.length >= 3), taken = new Set();
    const best = l => l.sort((a, b) => b.hours - a.hours || (b.last > a.last ? 1 : b.last < a.last ? -1 : 0))[0];   // someone rehired can have two records
    const rows = [];
    Object.entries(o.managers).forEach(([num, list]) => list.forEach(m => rows.push({ num, m, agm: /AGM|ASSIST/i.test(m.title || "") })));
    const claim = (r, w) => { if (w) { r.w = w; taken.add(w.eid); } };
    rows.forEach(r => claim(r, best((at[r.num] || []).filter(w => !taken.has(w.eid) && o.same(w.name, r.m.name)))));
    const ends = s => { const t = o.norm(s).split(" "); return t[0] + " " + t[t.length - 1]; };
    rows.forEach(r => { if (!r.w) claim(r, best(all.filter(w => w.sal && w.store !== r.num && !taken.has(w.eid) && ends(w.name) === ends(r.m.name)))); });
    rows.forEach(r => {
      if (r.w) return; const mine = words(r.m.name);
      claim(r, best((at[r.num] || []).filter(w => w.sal && !w.gone && !taken.has(w.eid) && words(w.name).some(x => mine.includes(x)))));
    });
    Object.keys(o.managers).forEach(num => { res.stores[num] = { noData: !busy.has(num), out: [], check: [], ok: [], gm: [], agm: [] }; });
    rows.forEach(r => {
      const S = res.stores[r.num], w = r.w, e = { name: r.m.name, title: r.agm ? "AGM" : "GM", eid: w ? w.eid : "", as: w && !o.same(w.name, r.m.name) ? w.name : "", store: w ? w.store : r.num, hours: w ? w.hours : 0, last: w ? w.last : "" };
      const ran = w && w.wks ? w.wks.size : 0; if (ran) e.hours = w.hours / ran;
      const hired = o.hiredOf ? o.hiredOf(r.m.name, e.eid, r.num) : "", here = W.filter(x => !hired || x.from >= hired);   // weeks they were here for all of
      e.missed = here.filter(x => !(ran && w.wks.has(W.indexOf(x)))).length;
      // hours for the staffing math: what they punch in an average week, else the 50 they're supposed to work (hourly people have only what they punched)
      const stopped = !(w && w.in) && (!ran || (W.length >= ENOUGH && e.missed >= MISSED)), assumed = stopped && !(w && (w.gone || !w.sal));
      // someone who works two stores counts only the hours punched at this one (all their hours if none are under this store's number)
      const mine = w && w.gone ? 0 : ran && w.at && w.at[r.num] > 0 ? w.at[r.num] / ran : e.hours;
      (r.agm ? S.agm : S.gm).push({ eid: e.eid, name: e.name, h: assumed ? ASSUMED : mine, all: e.hours, role: w ? w.role : "", assumed });
      if (w && !w.sal) return;                       // clocks in as hourly: their hours are already checked like everyone's
      if (w && w.in) { S.ok.push(e); return; }
      if (S.noData) return;
      if (w && w.gone) { e.why = "Marked as left. Still in FindMi."; S.check.push(e); }
      else if (hired && here.length < MISSED) { e.why = `New, hired ${day(hired)}.`; S.check.push(e); }
      else if (w && w.last > week.to) { e.why = `No punches that week. Clocked in again by ${day(w.last)}.`; S.check.push(e); }
      else if (!w && r.agm) { e.why = "Never clocked in. Hourly or salaried?"; S.check.push(e); }
      else if (W.length < ENOUGH) { e.why = `No punches that week. Only ${plural(W.length, "full week")} loaded, too few to say more.`; S.check.push(e); }
      else if (e.missed < MISSED) { e.why = `No punches in the latest ${e.missed === 1 ? "week" : e.missed + " weeks"}. On vacation?`; S.check.push(e); }
      else S.out.push(e);
    });
    return res;
  }

  /* ---------- the app's data ---------- */
  const session = () => { try { return SESSION; } catch (e) { return null; } };
  let memo = {};
  function result() {
    const LM = root.LM || {}, SF = root.LeadMiStaffing; if (!SF || !LM.findmi) return null;
    const docs = root.LMBench ? LMBench.docs() : {}, k = [LM.punches, LM.people, LM.findmi, docs, (LM.hrRows || []).length, session()];
    if (memo.k && k.every((x, i) => x === memo.k[i])) return memo.r;
    const managers = {};
    Object.entries(SF.findmiStores(LM.findmi)).forEach(([num, s]) => { if (SF.inScope(num)) managers[num] = s.managers.filter(m => /^\s*(A?GM|.*general.*|.*assist.*|.*store manager.*)\s*$/i.test(m.title || "")); });
    const hiredOf = (name, eid, num) => {
      const id = eid || SF.ghostId(num, name), d = docs[id]; if (d && d.hired) return d.hired;
      const h = root.LMHR && LMHR.loaded() && LMHR.find(eid, name, num); return h ? h.h || h.n || "" : "";
    };
    memo = { k, r: find({ managers, punches: LM.punches, people: LM.people, numOf: SF.fmNumOf, same: SF.samePerson, norm: SF.normName, hiredOf }) };
    return memo.r;
  }
  const forStore = num => { const r = result(); return (r && r.stores[num]) || null; };
  // District Managers, Directors and admins. A GM's store login doesn't see it, and neither do view-only office logins.
  function canSee() { const S = session(); return !!S && ["admin", "director", "coach"].includes(S.role); }
  const weekText = r => r && r.week ? `${day(r.week.from)} to ${day(r.week.to)}` : "", spanText = r => r && r.span ? `${day(r.span.from)} to ${day(r.span.to)}` : "";
  const WHAT = `a GM or AGM with no punches in ${MISSED} or more of the last ${WEEKS} weeks`;   // after "2 of 8 stores have" (dmcard.js)
  const RULE = `No punches in ${MISSED} or more of the last ${WEEKS} weeks, the latest one included`;
  // "3 GMs", "2 GMs, 1 AGM"
  const kinds = l => ["GM", "AGM"].map(t => { const n = l.filter(e => e.title === t).length; return n ? plural(n, t) : ""; }).filter(Boolean).join(", ");
  const outAt = nums => { const r = result(); return r ? [].concat(...nums.map(n => (r.stores[n] || { out: [] }).out)) : []; };
  const lastTxt = e => e.last ? `Last clocked in ${day(e.last)}. On vacation?` : "No punches on record.";

  /* ---------- Bench Plan: the open list of names ---------- */
  // stores: benchModel stores at the level you're on
  function listHtml(stores) {
    const r = result(), name = t => root.cleanName ? cleanName(t) : t; if (!r || !r.week) return "";
    const get = k => [].concat(...stores.map(s => ((r.stores[s.num] || {})[k] || []).map(e => ({ s, e }))));
    const out = get("out"), check = get("check"), ok = get("ok").sort((a, b) => a.e.hours - b.e.hours), none = stores.filter(s => (r.stores[s.num] || {}).noData);
    const dms = new Set(stores.map(s => s.dm)).size > 1;   // one District Manager's own list doesn't need their name on every row
    const row = ({ s, e }, right) => `<div class="r"><button type="button" class="who" data-goto="${esc(s.num)}|${esc(e.eid || LeadMiStaffing.ghostId(s.num, e.name))}">${esc(name(e.name))}</button> <span class="pill na">${e.title}</span>
      <span class="clk-st">${esc(s.name)} #${esc(s.num)}${dms ? " · " + esc(s.dm) : ""}</span><span class="clk-r">${right}</span></div>`;
    return `<div class="stf-panel stf-plist clk-list">
      <h3>${r.span.n < ENOUGH ? `Only ${plural(r.span.n, "full week")} of punches loaded, too few to flag anyone` : out.length ? `Not clocking in, ${esc(spanText(r))}` : `No salaried manager has stopped clocking in, ${esc(spanText(r))}`}</h3>
      ${out.length ? `<div class="clk-do"><b>Have them clock in and out every shift.</b> ${RULE}.</div>` : ""}
      ${out.map(x => row(x, `${x.e.last ? `${x.e.missed} of ${r.span.n} weeks with no punches. ` : ""}${esc(lastTxt(x.e))} <span class="clk-as" tabindex="0" data-tip="No punches to go by, so the app counts ${ASSUMED} hours a week.">${ASSUMED} hrs assumed</span>`)).join("")}
      ${check.length ? `<h3>Check these</h3>${check.map(x => row(x, esc(x.e.why))).join("")}` : ""}
      ${none.length ? `<details><summary>${plural(none.length, "store")} with no punch data that week</summary><div class="clk-none">${none.map(s => `${esc(s.name)} #${esc(s.num)}`).join(" · ")}</div></details>` : ""}
      ${ok.length ? `<details><summary>${ok.length} clocking in: see their hours</summary>${ok.map(x => row(x, `${x.e.as ? `clocks in as ${esc(name(x.e.as))} · ` : ""}<b>${x.e.hours.toFixed(1)} hrs a week</b>`)).join("")}</details>` : ""}
    </div>`;
  }
  // the pill on one person's tile in the store's bench sheet
  function tilePill(num, p) {
    if (!canSee()) return null;
    const r = result(), S = r && r.stores[num]; if (!S) return null;
    const hit = l => l.find(e => e.eid ? e.eid === p.eid || (p.ghost && e.name === p.fmName) : p.ghost && LeadMiStaffing.ghostId(num, e.name) === p.eid);
    const o = hit(S.out), k = hit(S.ok);
    if (o) return `<span class="pill bad" tabindex="0" data-tip="${esc(`No punches in ${o.missed} of the last ${r.span.n} weeks, ${spanText(r)}.\n${lastTxt(o)}\nThe app counts ${ASSUMED} hours a week until they clock in.`)}">Not clocking in</span>`;
    if (k) return `<span class="pill na" tabindex="0" data-tip="${esc(`Clocked ${k.hours.toFixed(1)} hours a week on average, ${spanText(r)}.${k.missed ? `\nWeeks with no punches aren't in the average: ${k.missed}.` : ""}${k.as ? `\nClocks in as ${root.cleanName ? cleanName(k.as) : k.as}.` : ""}`)}">About ${Math.round(k.hours)} hrs a week</span>`;
    return null;
  }

  /* ---------- the notice for an all-stores admin, when they open LeadMi or upload punches ---------- */
  const KEY = "leadmi-clock-seen";
  function notice() {
    const old = $("clockBanner"), drop = () => { if (old) old.remove(); };
    if (!(typeof root.isAllAdmin === "function" && root.isAllAdmin()) || !canSee() || !root.LMBench) return drop();
    LMBench.start(); if (!LMBench.loaded()) return drop();
    const r = result(); if (!r || !r.week) return drop();
    const nums = LeadMiStaffing.benchModel(root.LM).stores.map(s => s.num), out = outAt(nums);
    const sig = r.week.to + "|" + out.map(e => e.name).sort().join(",");
    let seen = ""; try { seen = localStorage.getItem(KEY) || ""; } catch (e) {}
    if (!out.length || seen === sig) return drop();
    let el = old; if (!el) { const a = $("weeklyBanner") || $("simBanner") || document.querySelector("header"); if (!a) return; el = document.createElement("div"); el.id = "clockBanner"; el.setAttribute("role", "status"); a.after(el); }
    el.innerHTML = `<span class="tag">NOT CLOCKING IN</span><span><b>${esc(kinds(out))}</b> with no punches in ${MISSED} or more of the last ${WEEKS} weeks</span>
      <button type="button" class="btn xs primary" data-see>See who</button><button type="button" class="btn xs" data-hide data-tip="Comes back when new punches show a change.">Hide</button>`;
    el.querySelector("[data-see]").addEventListener("click", () => { if (root.LMBenchList) LMBenchList("clock"); });
    el.querySelector("[data-hide]").addEventListener("click", () => { try { localStorage.setItem(KEY, sig); } catch (e) {} el.remove(); });
  }
  const css = `#clockBanner{display:flex;align-items:center;gap:10px;padding:8px 18px;background:#fef2f2;border-bottom:1px solid #fca5a5;color:#7f1d1d;font-size:.82rem}
    #clockBanner .tag{font-weight:800;letter-spacing:.12em;font-size:.68rem;background:#b91c1c;color:#fff;padding:3px 8px;border-radius:5px;white-space:nowrap}
    #clockBanner .btn.primary{margin-left:auto}
    .stf .clk-list{padding:14px 16px}
    .clk-list .r{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;padding:7px 0;border-bottom:1px solid var(--line,#dee1e8);font-size:.84rem}
    .clk-list h3{margin:12px 0 4px;font-size:.92rem} .clk-list h3:first-child{margin-top:0}
    .clk-list .who{font:inherit;font-weight:700;color:var(--navy,#251d7f);background:none;border:0;padding:0;cursor:pointer;text-decoration:underline;text-underline-offset:3px}
    .clk-list .clk-st,.clk-list .clk-none{color:var(--muted,#64748b)} .clk-list .clk-r{margin-left:auto;text-align:right}
    .clk-list .clk-as{text-decoration:underline dotted;text-underline-offset:3px;cursor:help;color:var(--muted,#64748b);white-space:nowrap;margin-left:6px}
    .clk-list .clk-do{font-size:.84rem;margin-bottom:4px} .clk-list details{margin-top:12px} .clk-list summary{cursor:pointer;font-weight:700;font-size:.84rem}
    @media (max-width:700px){#clockBanner{flex-wrap:wrap;gap:6px 8px;padding:7px 12px;font-size:.76rem}#clockBanner .btn.primary{margin-left:0}#clockBanner .btn{min-height:32px}.clk-list .clk-r{margin-left:0;text-align:left;flex-basis:100%}}`;
  let t; const later = () => { clearTimeout(t); t = setTimeout(notice, 400); };
  if (root.document) { const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st); ["leadmi-data", "leadmi-bench", "leadmi-tree", "leadmi-scope"].forEach(ev => root.addEventListener(ev, () => { memo = {}; later(); })); }
  root.LMClock = { ASSUMED, find, fullWeeks, result, store: forStore, outAt, kinds, canSee, weekText, spanText, RULE, WHAT, lastTxt, listHtml, tilePill, notice };
})(typeof window !== "undefined" ? window : globalThis);
