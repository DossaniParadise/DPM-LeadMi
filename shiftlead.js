/* LeadMi: hours and shifts with nobody in leadership on the clock. Every store should have a manager on for as long as it's open, around the clock at a
   24-hour C-store. Managers here are GMs, AGMs and shift managers. At a C-store, someone above the store (Paycom's "Above Store Leader") counts while
   they're clocked in there.

   One count for both kinds of store and for every place that shows it: Coverage (staffing.js), the store's flag and the District Manager's card.
     An hour has no manager when crew worked 30 minutes or more in it and managers under 30.
     A shift has no manager when that's so for half of its hours or more.
     Can't tell: it looks that way, but a manager might have been there. That day a manager's hours have no clock times, a clock-in or clock-out is
     missing, or the times look auto-filled (autofill.js); or a manager in FindMi has no punches at all (clockin.js).
   Burger King shifts are the ones in BK below. A C-store's day, afternoon and night change over when its own people usually clock in and out (shifts.js,
   changes), to the nearest hour. An hour after midnight belongs to the day its shift started. A shift the store runs on fewer than half as many days as
   its others isn't counted, so a store that closes at night has no night shift.

   Everything goes by the latest 6 full weeks, Monday to Sunday, so a bad day or two never makes an alert. A store is flagged for a shift with no manager on
   a quarter of its days or more, once there are 4 weeks to go by. New files are loaded on Mondays: one clean latest week clears the flag, so a fix shows
   right away. A week that has a "can't tell" isn't clean. Coverage shows hours for an average week, red from 5% of the hours the store has people on.

   Burger Kings: from LM.punches, already loaded. C-stores: turnover.js works out the hours while it has the punches open and saves them with the store's
   turnover numbers (minutes by hour, no names), so neither adds a database read. */
(function (root) {
  "use strict";
  const DAYS = 49, WEEKS = 6, ENOUGH = 4, SHARE = 0.25, RED = 0.5, HOURS = 0.05, HALF = 30, MAX = 16 * 60, LATE = 18 * 60, LEAST = { bk: 1, cs: 2 };   // LEAST: hours someone must be on for a shift to count
  const BK = [["Breakfast", 5, 11], ["Lunch", 11, 14], ["Snack", 14, 17], ["Dinner", 17, 21], ["Late night", 21, 29]].map(([name, a, b]) => ({ name, a, b }));   // hours; past 24 is after midnight
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = iso => Math.round(Date.parse(iso + "T12:00:00Z") / 864e5 - 0.5), iso = n => new Date((n + 0.5) * 864e5).toISOString().slice(0, 10), add = (d, n) => iso(num(d) + n);
  const day = d => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const at = h => h % 24 === 0 ? "midnight" : h === 12 ? "noon" : `${h % 12 || 12} ${h % 24 < 12 ? "AM" : "PM"}`;
  const dow = d => new Date(d + "T12:00:00Z").getUTCDay(), plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  // The latest full weeks, Monday to Sunday, newest first. Data that ends on a Saturday counts as a full week, as in clockin.js.
  function weeks(from, to, n) {
    const d = (dow(to) + 6) % 7, end = d === 6 ? to : d === 5 ? add(to, 1) : add(to, -d - 1), out = [];
    for (let i = 0; i < (n || WEEKS); i++) { const e = add(end, -7 * i), s = add(e, -6); if (i ? e < from : s < from) break; out.push({ from: s, to: e }); }
    return out;
  }

  /* shifts: one store's [{ date, a, b, lead, auto, lost }]: a and b in minutes after that date's midnight, null when unknown; lead: a manager's;
     auto: the times look auto-filled; lost: a clock-in or clock-out was missed. parts: [{ name, a, b }] in hours. away: a manager has no punches at all.
     -> { from, to, away, least, parts, days: { date: { u: can't tell that day, h: { hour: [crew, manager, auto-filled manager] minutes } } } }.
     Hours run from the first shift's start to the same time the next day. */
  function hours(shifts, parts, from, to, least, away) {
    const days = {}, start = parts[0].a, at = d => days[d] || (days[d] = { u: false, h: {} });
    shifts.forEach(s => {
      if (s.lead && (s.a == null || s.b == null || s.auto || s.lost) && s.date >= from && s.date <= to) at(s.date).u = true;
      if (s.a == null || s.b == null || !(s.b > s.a) || s.b - s.a > MAX) return;
      const n = num(s.date), k = !s.lead ? 0 : s.auto ? 2 : 1;
      for (let h = Math.floor(s.a / 60); h * 60 < s.b; h++) {
        const off = Math.floor((h - start) / 24), d = iso(n + off); if (d < from || d > to) continue;
        const H = at(d).h, x = h - off * 24, c = H[x] || (H[x] = [0, 0, 0]); c[k] += Math.min(s.b, h * 60 + 60) - Math.max(s.a, h * 60);
      }
    });
    return Object.keys(days).length ? { from, to, away: !!away, least, parts, days } : null;
  }
  // One hour: is anyone on, and is a manager missing? -> { on, bare, maybe }
  const judge = (c, unsure) => { const bare = c[0] >= HALF && c[1] < HALF; return { on: c[0] + c[1] + c[2] >= HALF, bare, maybe: bare && (unsure || c[2] >= HALF) }; };

  /* The hours between two days, for Coverage: how many have no manager (gap), how many can't tell (maybe), and the week's grid, by calendar day */
  function sum(r, from, to) {
    const grid = () => Array.from({ length: 7 }, () => Array(24).fill(0)), out = { from, to, gap: 0, maybe: 0, open: 0, byDowHour: {}, heat: { mgr: grid(), crew: grid(), gap: grid(), n: Array(7).fill(0) } }, H = out.heat;
    if (!r || !from || !to) return out;
    for (let d = from; d <= to; d = add(d, 1)) { H.n[dow(d)]++; const D = r.days[d]; if (!D) continue;
      Object.entries(D.h).forEach(([k, c]) => { const w = (dow(d) + (k >= 24 ? 1 : 0)) % 7, h = k % 24, j = judge(c, D.u || r.away);
        H.crew[w][h] += c[0] / 60; H.mgr[w][h] += (c[1] + c[2]) / 60; if (j.on) out.open++;
        if (j.maybe) out.maybe++; else if (j.bare) { out.gap++; H.gap[w][h]++; out.byDowHour[w + "|" + h] = (out.byDowHour[w + "|" + h] || 0) + 1; } }); }
    for (let d = 0; d < 7; d++) for (let h = 0; h < 24; h++) { const n = H.n[d] || 1; H.mgr[d][h] /= n; H.crew[d][h] /= n; }
    return out;
  }
  // The shifts, week by week -> [{ name, a, b, weeks: [{ from, to, of, none: [dates], maybe }] }], newest week first
  function byShift(r) {
    if (!r) return []; if (r._s) return r._s;
    const W = weeks(r.from, r.to), out = r.parts.map(p => Object.assign({}, p, { weeks: W.map(w => {
      const x = { from: w.from, to: w.to, of: 0, none: [], maybe: 0 };
      for (let d = w.from; d <= w.to; d = add(d, 1)) { const D = r.days[d]; if (!D) continue; let on = 0, bare = 0;
        for (let h = p.a; h < p.b; h++) { const c = D.h[h]; if (!c) continue; const j = judge(c, D.u || r.away); if (j.on) on++; if (j.bare) bare++; }
        if (on < r.least) continue; x.of++; if (!bare || bare * 2 < on) continue; if (D.u || r.away) x.maybe++; else x.none.push(d); }
      return x; }) }));
    const days = p => p.weeks.reduce((t, w) => t + w.of, 0), most = Math.max(0, ...out.map(days)), L = out.filter(p => days(p) && days(p) >= most / 2);
    try { Object.defineProperty(r, "_s", { value: L }); } catch (e) {}
    return L;
  }
  const clean = w => w.of > 0 && !w.none.length && !w.maybe;
  // a shift's weeks added up -> { of, none: [dates], maybe, n: weeks it ran, from, to }
  function whole(p) {
    const R = p.weeks.filter(w => w.of), t = { of: 0, none: [], maybe: 0, n: R.length, from: R.length ? R[R.length - 1].from : "", to: R.length ? R[0].to : "" };
    R.forEach(w => { t.of += w.of; t.none = t.none.concat(w.none); t.maybe += w.maybe; }); return t;
  }
  const often = t => t.n >= ENOUGH && t.none.length / t.of >= SHARE;
  // The shifts to flag, worst first, each with .all (its 6 weeks together)
  function flagged(r) {
    return byShift(r).map(p => Object.assign({ all: whole(p) }, p)).filter(p => p.weeks[0] && p.weeks[0].of && !clean(p.weeks[0]) && often(p.all))
      .sort((x, y) => y.all.none.length / y.all.of - x.all.none.length / x.all.of);
  }
  const toneOf = L => L.some(p => p.all.none.length / p.all.of >= RED) ? "bad" : "warn";
  const names = L => L.map(p => p.name.toLowerCase()).join(", ");

  // Every Burger King's hours. punches: LM.punches; auto(shifts) says whether one person's clock times look filled in; away(store): a manager there has no punches.
  function bkFind(punches, numOf, auto, away) {
    let to = "", lo = ""; punches.forEach(p => { if (p.date > to) to = p.date; if (!lo || p.date < lo) lo = p.date; }); if (!to) return {};
    const by = {}, who = {}, recent = add(to, -41), min = (d, t) => t ? (num(t.slice(0, 10)) - num(d)) * 1440 + +t.slice(11, 13) * 60 + +t.slice(14, 16) : null;
    punches.forEach(p => {
      const x = { date: p.date, a: min(p.date, p.inAt), b: min(p.date, p.outAt), lead: /m(gm|ana)/i.test(p.role || ""), lost: /no punch/i.test(p.adj || "") }, n = numOf(p.store);
      if (x.b - x.a > MAX) x.b = null;   // nobody clocked out
      (by[n] = by[n] || []).push(x); if (x.lead) (who[p.empId] = who[p.empId] || []).push(x); });
    Object.values(who).forEach(L => { if (auto && auto(L.filter(x => x.date >= recent))) L.forEach(x => { x.auto = true; }); });
    return Object.fromEntries(Object.entries(by).map(([n, L]) => [n, hours(L, BK, lo, to, LEAST.bk, away && away(n))]).filter(x => x[1]));
  }
  const words = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z]+/).filter(x => x.length >= 3);
  /* C-store punch records (sales.js, csPunchDocs) up to the day `to`, which is left out because people were still on shift when the report was run.
     changes(shifts): a store's three changeover times (shifts.js). managers: { store: [names in FindMi] }. -> { store: its hours, packed to save } */
  function csFind(docs, to, auto, changes, managers) {
    const end = add(to, -1), since = add(end, 1 - DAYS), by = {}, who = {}, seen = new Set(), n = v => v === "" || v == null ? null : +v;
    const put = (store, k, x) => { (by[store] = by[store] || []).push(x); if (x.lead) (who[k] = who[k] || []).push(x); };
    docs.forEach(d => { if (!d) return; const each = (map, f) => Object.entries(d[map] || {}).forEach(([md, s]) => { const date = d.year + "-" + md; if (s && date >= add(since, -1) && date <= to) s.split(";").forEach(x => f(date, x.split(","))); });
      const lead = (role, k) => { const y = /^[GASM]$/.test(role); if (y) words((d.people || {})[k]).forEach(w => seen.add(w)); return y; };
      each("punches", (date, [k, a, b, , role]) => put(d.store, k, { date, a: n(a), b: n(b), lead: lead(role, k) }));
      each("open", (date, [k, a, b, role]) => { const x = { date, a: n(a), b: n(b), lead: lead(role, k), lost: true };
        if (x.b == null && x.a != null && (date === to || (date === end && x.a >= LATE))) { x.b = x.a + 480; x.lost = false; x.still = true; }   // still on shift when the report was run
        put(d.store, k, x); }); });
    Object.values(who).forEach(L => { const K = L.filter(x => !x.lost && !x.still); if (auto && auto(K)) K.forEach(x => { x.auto = true; }); });
    const out = {};
    Object.entries(by).forEach(([store, L]) => {
      const real = L.filter(x => x.a != null && x.b != null && !x.still); if (!real.length) return;
      const [m, e, l] = changes(real).map(x => Math.round(x / 60)), away = ((managers || {})[store] || []).some(x => words(x).length && !words(x).some(w => seen.has(w)));
      const r = hours(L, [{ name: "Day", a: m, b: e }, { name: "Afternoon", a: e, b: l }, { name: "Night", a: l, b: m + 24 }], since, end, LEAST.cs, away); if (r) out[store] = pack(r);
    });
    return out;
  }
  // Saved as one short line per day: "u" when that day can't tell, then hour:crew/manager/auto-filled
  const pack = r => Object.assign({}, r, { days: Object.fromEntries(Object.entries(r.days).map(([d, D]) => [d, (D.u ? "u" : "") + "|" + Object.entries(D.h).map(([h, c]) => h + ":" + c.join("/")).join(",")])) });
  const unpack = r => !r || !r.days ? null : Object.assign({}, r, { days: Object.fromEntries(Object.entries(r.days).map(([d, s]) => { const [u, h] = s.split("|"); return [d, { u: u === "u", h: Object.fromEntries(h ? h.split(",").map(x => { const [k, c] = x.split(":"); return [k, c.split("/").map(Number)]; }) : []) }]; })) });

  /* ---------- the app's data ---------- */
  let memo = {}, open = new WeakMap();
  const isCs = n => /^[A-Z]/.test(String(n));
  function bk(n) {
    const P = (root.LM || {}).punches, F = root.LeadMiStaffing; if (!P || !P.length || !F) return null;
    if (memo.P !== P || memo.n !== P.length) memo = { P, n: P.length, by: bkFind(P, F.fmNumOf, L => !!(root.LMAuto && root.LMAuto.check(L)), s => { const c = root.LMClock && root.LMClock.store(s); return !!c && c.gm.concat(c.agm).some(x => x.assumed); }) };
    return memo.by[n] || null;
  }
  function cs(n) { const s = root.LMTurnover && root.LMTurnover.lead ? root.LMTurnover.lead(n) : null; if (!s) return null; if (!open.has(s)) open.set(s, unpack(s)); return open.get(s); }
  const get = n => isCs(n) ? cs(n) : bk(n);
  // the latest 6 full weeks, as far back as there's data -> { from, to, n: how many } or null
  const spanOf = W => W.length ? { from: W[W.length - 1].from, to: W[0].to, n: W.length } : null;
  // one store's own: weeks before it opened don't count
  const ownSpan = r => r ? spanOf(weeks(r.from, r.to).filter(w => Object.keys(r.days).some(d => d >= w.from && d <= w.to))) : null;
  function bkSpan() { const P = (root.LM || {}).punches || []; if (!P.length) return null; let lo = P[0].date, to = lo; P.forEach(p => { if (p.date < lo) lo = p.date; if (p.date > to) to = p.date; }); return spanOf(weeks(lo, to)); }
  /* A store's hours for Coverage. Without dates: an average week of its latest 6, with byDowHour and heat over all of them, and weeks: how many there are.
     red: enough weeks to go by, and hours with no manager are 5% or more of the hours it has people on. */
  function cover(n, from, to) {
    const r = get(n), w = from ? { from, to, n: (num(to) - num(from) + 1) / 7 } : ownSpan(r); if (!r || !w) return null;
    const x = sum(r, w.from, w.to), red = w.n >= ENOUGH && x.gap >= HOURS * x.open, avg = v => v ? Math.max(1, Math.round(v / w.n)) : 0;
    return Object.assign(x, { red, few: w.n < ENOUGH }, from ? {} : { gap: avg(x.gap), maybe: avg(x.maybe), weeks: w.n });
  }
  const isFlagged = n => flagged(get(n)).length > 0;

  const when = p => `${at(p.a)} to ${at(p.b)}`, of = w => [w.none.length ? `none ${w.none.length} of ${w.of} days` : "", w.maybe ? `can't tell ${w.maybe} of ${w.of} days` : ""].filter(Boolean).join(", ") || (w.of ? "covered every day" : "not run");
  const byWeek = p => p.weeks.map(w => w.of ? String(w.none.length) + (w.maybe ? "+" + w.maybe + "?" : "") : "–");
  const WHO = "Managers are GMs, AGMs and shift managers.", CLEAR = "One full week with a manager on every shift clears this.", FEW = `Fewer than ${ENOUGH} full weeks of punches, too few to judge.`;
  const badge = (text, tone, tip) => `<span class="pill ${tone} tmtip lm-nolead" style="text-decoration:none" tabindex="0" data-tip="${esc(tip)}">${esc(text)}</span>`;
  const unsure = r => r.away ? "a manager listed in FindMi has no punches." : "a manager's clock times that day are missing or look auto-filled.";
  // one store: on its card, and opened
  function pill(n, opened) {
    const r = get(n), L = flagged(r); if (!L.length) return "";
    return badge(`No manager: ${names(L)}`, toneOf(L), [`${day(L[0].all.from)} to ${day(L[0].all.to)}, ${L[0].all.n} weeks:`].concat(L.map(p => `• ${p.name} (${when(p)}): ${of(p.all)}`),
      L.some(p => p.all.maybe) ? "Can't tell: " + unsure(r) : "", WHO, CLEAR, opened ? "" : "Open the store to see which days.").filter(Boolean).join("\n"));
  }
  // a District Manager's Burger Kings or C-stores (a node from org.js), for the card (dmcard.js) -> { text, tone, tip } in plain text, or null
  function group(n) {
    const S = n.stores.map(s => flagged(get(s.num))).filter(L => L.length); if (!S.length || !root.LMOrg) return null;
    return { text: `${plural(S.length, "store")} no manager`, tone: S.some(L => toneOf(L) === "bad") ? "bad" : "warn",
      tip: root.LMOrg.tipLines(n, g => { const F = g.stores.map(s => flagged(get(s.num))).filter(L => L.length); if (!F.length) return null; const L = F[0];
        return { v: L.reduce((t, p) => t + p.all.none.length / p.all.of, 0), t: L.map(p => `${p.name.toLowerCase()} ${of(p.all).replace("none ", "")}`).join(", ") }; }, `Shifts with no GM, AGM or shift manager, ${day(S[0][0].all.from)} to ${day(S[0][0].all.to)}:`, CLEAR) };
  }
  // hours with no manager in an average week at several C-stores together, for their cards in Coverage
  function hoursPill(stores) {
    const L = stores.map(s => ({ name: s.name, x: cover(s.num) })).filter(y => y.x), gap = L.reduce((t, y) => t + y.x.gap, 0), maybe = L.reduce((t, y) => t + y.x.maybe, 0), red = L.some(y => y.x.red); if (!L.length) return "";
    const tip = [`An average week, ${day(L[0].x.from)} to ${day(L[0].x.to)}. Hours when crew were on the clock and no manager was.`].concat(L.length > 1 ? L.filter(y => y.x.gap).sort((a, b) => b.x.gap - a.x.gap).slice(0, 8).map(y => `• ${y.name}: ${y.x.gap}`) : [], L.every(y => y.x.few) ? [FEW] : []).join("\n");
    return (gap ? badge(`${gap.toLocaleString("en-US")} hrs a week no manager`, red ? "bad" : "na", tip) : maybe ? "" : badge("✓ Always a manager", "ok", tip)) + (maybe ? badge(`${maybe.toLocaleString("en-US")} hrs a week can't tell`, "na", "It looks like no manager was on, but one may have been: clock times are missing or look auto-filled, or a manager in FindMi has no punches.") : "");
  }
  // inside Coverage's detail for one store: every shift over the 6 weeks, the weekdays it's usually without a manager, and each week's count
  function table(n) {
    const r = get(n), S = byShift(r); if (!S.length || !S[0].weeks.length) return ""; const T = S.map(whole), a = T.reduce((x, y) => y.n > x.n ? y : x), past = a.n > 1;
    // weekdays with no manager on half of them or more, and at least twice
    const usual = t => [1, 2, 3, 4, 5, 6, 0].filter(d => { const k = t.none.filter(x => dow(x) === d).length; return k >= 2 && k * 2 >= t.n; }).map(d => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d]);
    const days = t => { const U = usual(t); return U.length === 7 ? "Every day of the week" : U.length ? "Mostly " + U.join(", ") : ""; };
    return `<div class="stf-sec lm-leads"><h4><span>Managers by shift, ${esc(day(a.from))} to ${esc(day(a.to))} (${plural(a.n, "week")})</span></h4>
      ${S.map((p, i) => { const x = T[i]; return `<div class="r"><b>${esc(p.name)}</b><span class="n">${esc(when(p))}</span><span class="${often(x) ? "c-bad" : x.none.length || x.maybe || !x.of ? "n" : "c-ok"}">${x.none.length || x.maybe ? esc([x.none.length ? `No manager ${x.none.length} of ${x.of} days` : "", x.maybe ? `${x.none.length ? "c" : "C"}an't tell ${x.maybe} of ${x.of} days` : ""].filter(Boolean).join(", ")) : x.of ? "✓ Every day" : "Not run"}</span>
        <span class="d">${esc(days(x))}</span>${past ? `<span class="w">By week, latest first: ${esc(byWeek(p).join(", "))}</span>` : ""}</div>`; }).join("")}
      <div class="why">${WHO} A shift has no manager when half its hours or more had crew and no manager. Red is a quarter of the days or more.${a.n < ENOUGH ? " " + FEW : ""}${S.some(p => p.weeks.some(x => x.maybe)) ? ` Can't tell${past ? ' ("?")' : ""}: ${esc(unsure(r))}` : ""}</div></div>`;
  }
  if (root.document) {
    const st = root.document.createElement("style");
    st.textContent = `.lm-leads .why{color:var(--muted,#64748b);font-size:.8rem;margin:6px 0}
      .lm-leads .r{display:grid;grid-template-columns:90px 130px minmax(190px,auto) 1fr auto;gap:2px 10px;padding:6px 0;border-top:1px solid var(--line,#dee1e8);font-size:.84rem} .lm-leads .n,.lm-leads .d,.lm-leads .w{color:var(--muted,#64748b)}
      @media (max-width:700px){.lm-leads .r{grid-template-columns:90px 1fr} .lm-leads .r>:nth-child(n+3){grid-column:1/-1}}`;
    root.document.head.appendChild(st);
    ["leadmi-data", "leadmi-scope", "leadmi-tree"].forEach(ev => root.addEventListener(ev, () => { memo = {}; }));
  }
  root.LMShiftLead = { weeks, hours, sum, byShift, flagged, bkFind, csFind, pack, unpack, cover, bkSpan, ENOUGH, isFlagged, pill, group, hoursPill, table };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMShiftLead;
})(typeof window !== "undefined" ? window : globalThis);
