/* LeadMi: shifts with nobody in leadership on the clock. Every store should have a leader on for as long as it's open, around the clock at a 24-hour C-store.
   Leaders: GM, AGM and shift manager. At a C-store, someone above the store (Paycom's "Above Store Leader") counts while they're clocked in there.

   Burger King shifts are the ones in BK below. A C-store's day, afternoon and night change over when its own people usually clock in and out (shifts.js, changes).
   From the latest 28 days of punches, each shift of each day is one of:
     covered     a leader was clocked in for more than half of the time anyone was
     no leader   they weren't
     can't tell  they weren't, but a leader might have been: that day a leader's hours have no clock times, a clock-in or clock-out is missing, or the
                 times look auto-filled (autofill.js); or a manager in FindMi has no punches at all (clockin.js). Also a shift only auto-filled times cover.
   A shift with hardly anyone clocked in isn't counted, and neither is a shift the store runs on fewer than half as many days as its others, so a store that closes at night has no night shift.
   A store is flagged for a shift with no leader about once a week or more (and 3 times or more). Red is half the days or more.

   Burger Kings: from LM.punches, already loaded. C-stores: turnover.js works it out while it has the punches open and saves it with the store's turnover
   numbers (dates and counts, no names), so neither adds a database read.
   It shows on the store and on its District Manager's card (group). A Director's card counts District Managers with several such stores (leaders.js). */
(function (root) {
  "use strict";
  const DAYS = 28, WEEKLY = 1 / 7, MIN = 3, RED = 0.5, COVER = 0.5, LEAST = { bk: 60, cs: 120 };   // LEAST: minutes someone must be clocked in for a shift to count
  const BK = [["Breakfast", 300, 630], ["Lunch", 630, 840], ["Snack", 840, 1020], ["Dinner", 1020, 1260], ["Late night", 1260, 1740]];   // minutes after midnight; the business day ends at 5 AM
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = iso => Math.round(Date.parse(iso + "T12:00:00Z") / 864e5 - 0.5), iso = n => new Date((n + 0.5) * 864e5).toISOString().slice(0, 10), add = (d, n) => iso(num(d) + n);
  const day = d => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const at = m => { const h = Math.floor(m / 60) % 24, q = m % 60; return h === 0 && !q ? "midnight" : `${h % 12 || 12}${q ? ":" + String(q).padStart(2, "0") : ""} ${h < 12 ? "AM" : "PM"}`; };
  // Minutes between x and y that at least one of L ([start, end]) covers
  function covered(L, x, y) {
    let sum = 0, end = x; L.slice().sort((p, q) => p[0] - q[0]).forEach(([a, b]) => { const s = Math.max(a, end), e = Math.min(b, y); if (e > s) { sum += e - s; end = e; } });
    return sum;
  }
  /* shifts: one store's [{ date, a, b, lead, auto, lost }]: a and b in minutes after that date's midnight, null when unknown; lead: a leader's;
     auto: the times look auto-filled; lost: a clock-in or clock-out was missed. parts: [[name, from, to]]. away: a manager has no punches at all.
     -> { from, to, away, parts: [{ name, a, b, of, none: [dates], maybe }] }, or null with nothing to go by */
  function find(shifts, parts, from, to, least, away) {
    const on = {}, put = (d, k, v) => { ((on[d] || (on[d] = { all: [], sure: [], unsure: false }))[k]).push(v); };
    shifts.forEach(s => {
      const n = num(s.date); if (s.lead && (s.a == null || s.b == null || s.auto || s.lost)) (on[n] || (on[n] = { all: [], sure: [], unsure: false })).unsure = true;
      if (s.a == null || s.b == null || !(s.b > s.a)) return; const x = [n * 1440 + s.a, n * 1440 + s.b];
      [n - 1, n, n + 1].forEach(d => { put(d, "all", x); if (s.lead && !s.auto) put(d, "sure", x); });   // a shift can reach into the day before (after midnight) or the day after
    });
    const out = parts.map(([name, a, b]) => ({ name, a, b, of: 0, none: [], maybe: 0 }));
    for (let n = num(from); n <= num(to); n++) { const d = on[n]; if (!d) continue;
      out.forEach(p => { const x = n * 1440 + p.a, y = n * 1440 + p.b, open = covered(d.all, x, y); if (open < least) return;
        p.of++; if (covered(d.sure, x, y) > COVER * open) return;
        if (d.unsure || away) p.maybe++; else p.none.push(iso(n)); });
    }
    const most = Math.max(...out.map(p => p.of)), L = out.filter(p => p.of && p.of >= most / 2); return L.length ? { from, to, away: !!away, parts: L } : null;
  }
  // The shifts of one store to flag, worst first
  const flagged = r => !r ? [] : r.parts.filter(p => p.none.length >= MIN && p.none.length / p.of >= WEEKLY).sort((x, y) => y.none.length / y.of - x.none.length / x.of);
  const toneOf = L => L.some(p => p.none.length / p.of >= RED) ? "bad" : "warn";
  const names = L => L.map(p => p.name.toLowerCase()).join(", ");

  /* Burger Kings. punches: LM.punches; auto(shifts) says whether one person's clock times look filled in; away(store): a manager there has no punches. */
  function bkFind(punches, numOf, auto, away) {
    let to = "", lo = ""; punches.forEach(p => { if (p.date > to) to = p.date; }); if (!to) return {};
    const since = add(to, 1 - DAYS), by = {}, who = {}, min = (d, t) => t ? (num(t.slice(0, 10)) - num(d)) * 1440 + +t.slice(11, 13) * 60 + +t.slice(14, 16) : null;
    punches.forEach(p => { if (p.date < since) return; if (!lo || p.date < lo) lo = p.date;
      const x = { date: p.date, a: min(p.date, p.inAt), b: min(p.date, p.outAt), lead: /m(gm|ana)/i.test(p.role || ""), lost: /no punch/i.test(p.adj || "") }, n = numOf(p.store);
      if (x.b != null && x.a != null && x.b - x.a > 16 * 60) { x.b = null; }   // nobody clocked out
      (by[n] = by[n] || []).push(x); if (x.lead) (who[p.empId] = who[p.empId] || []).push(x); });
    Object.values(who).forEach(L => { if (auto && auto(L)) L.forEach(x => { x.auto = true; }); });
    return Object.fromEntries(Object.entries(by).map(([n, L]) => [n, find(L, BK, lo, to, LEAST.bk, away && away(n))]).filter(x => x[1]));
  }
  const words = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z]+/).filter(x => x.length >= 3);
  /* C-store punch records (sales.js, csPunchDocs) up to the day `to`, which is left out because people were still on shift when the report was run.
     changes(shifts): a store's three changeover times (shifts.js). managers: { store: [names in FindMi] }. */
  function csFind(docs, to, auto, changes, managers) {
    const end = add(to, -1), since = add(end, 1 - DAYS), by = {}, who = {}, seen = new Set();
    const put = (store, k, x) => { (by[store] = by[store] || []).push(x); if (x.lead) (who[k] = who[k] || []).push(x); };
    docs.forEach(d => { if (!d) return; const each = (map, f) => Object.entries(d[map] || {}).forEach(([md, s]) => { const date = d.year + "-" + md; if (s && date >= add(since, -1) && date <= to) s.split(";").forEach(x => f(date, x.split(","))); });
      const n = v => v === "" || v == null ? null : +v, lead = (role, k) => { const y = /^[GASM]$/.test(role); if (y) words((d.people || {})[k]).forEach(w => seen.add(w)); return y; };
      each("punches", (date, [k, a, b, , role]) => put(d.store, k, { date, a: n(a), b: n(b), lead: lead(role, k) }));
      each("open", (date, [k, a, b, role]) => put(d.store, k, { date, a: n(a), b: n(b), lead: lead(role, k), lost: true })); });
    Object.values(who).forEach(L => { const K = L.filter(x => !x.lost); if (auto && auto(K)) K.forEach(x => { x.auto = true; }); });
    const out = {};
    Object.entries(by).forEach(([store, L]) => {
      const real = L.filter(x => x.a != null && x.b != null); if (!real.length) return;
      const [m, e, n] = changes(real), away = ((managers || {})[store] || []).some(x => words(x).length && !words(x).some(w => seen.has(w)));
      const r = find(L, [["Day", m, e], ["Afternoon", e, n], ["Night", n, m + 1440]], since, end, LEAST.cs, away); if (r) out[store] = r;
    });
    return out;
  }

  /* ---------- the app's data ---------- */
  let memo = {};
  const isCs = n => /^[A-Z]/.test(String(n));
  function bk(n) {
    const P = (root.LM || {}).punches, F = root.LeadMiStaffing; if (!P || !P.length || !F) return null;
    if (memo.P !== P || memo.n !== P.length) memo = { P, n: P.length, by: bkFind(P, F.fmNumOf, L => !!(root.LMAuto && root.LMAuto.check(L)), s => { const c = root.LMClock && root.LMClock.store(s); return !!c && c.gm.concat(c.agm).some(x => x.assumed); }) };
    return memo.by[n] || null;
  }
  const get = n => isCs(n) ? (root.LMTurnover && root.LMTurnover.lead ? root.LMTurnover.lead(n) : null) : bk(n);
  const isFlagged = n => flagged(get(n)).length > 0;
  const when = p => `${at(p.a)} to ${at(p.b)}`, line = p => `${p.name} (${when(p)}): no leader ${p.none.length} of ${p.of} days`;
  const WHO = "Leaders are GMs, AGMs and shift managers.";
  const badge = (text, tone, tip) => `<span class="pill ${tone} tmtip lm-nolead" style="text-decoration:none" tabindex="0" data-tip="${esc(tip)}">${esc(text)}</span>`;
  // one store: on its card, and opened
  function pill(n, opened) {
    const r = get(n), L = flagged(r);
    if (L.length) return badge(`No leader: ${names(L)}`, toneOf(L), [`From punches, ${day(r.from)} to ${day(r.to)}:`].concat(L.map(p => "• " + line(p)), WHO, opened ? "" : "Open the store to see which days.").filter(Boolean).join("\n"));
    const M = opened && r ? r.parts.filter(p => p.maybe / p.of >= RED) : []; if (!M.length) return "";
    return badge(`Leader on shift: can't tell for ${names(M)}`, "na", "No leader shows on the clock, but one may have been there.\n" + unsure(r));
  }
  const unsure = r => r.away ? "A manager listed in FindMi has no punches." : "A leader's clock times that day are missing or look auto-filled.";
  // a District Manager's Burger Kings or C-stores (a node from org.js), for the card (dmcard.js) -> { text, tone, tip } in plain text, or null
  function group(n) {
    const S = n.stores.map(s => flagged(get(s.num))).filter(L => L.length); if (!S.length || !root.LMOrg) return null;
    return { text: `${S.length} store${S.length === 1 ? "" : "s"} no leader`, tone: S.some(L => toneOf(L) === "bad") ? "bad" : "warn",
      tip: root.LMOrg.tipLines(n, g => { const F = g.stores.map(s => flagged(get(s.num))).filter(L => L.length); if (!F.length) return null; const L = F[0];
        return { v: L.reduce((t, p) => t + p.none.length / p.of, 0), t: L.map(p => `${p.name.toLowerCase()} ${p.none.length} of ${p.of} days`).join(", ") }; }, "Shifts with no GM, AGM or shift manager clocked in:", "Open a store to see which days.") };
  }
  // the opened store: every shift, and the days it had no leader
  let shown = false;
  function panel(n) {
    const r = get(n); if (!r || !r.parts.some(p => p.none.length || p.maybe)) return ""; const L = flagged(r), any = r.parts.some(p => p.none.length);
    const dates = p => { const D = p.none.slice().reverse(); return D.slice(0, 7).map(day).join(", ") + (D.length > 7 ? ` and ${D.length - 7} more` : ""); };
    return `<details class="stf-sec lm-leads"${shown ? " open" : ""}><summary>Leaders on shift: ${L.length ? `often none for ${esc(names(L))}` : any ? "a few shifts had none" : "can't tell for some shifts"}, ${esc(day(r.from))} to ${esc(day(r.to))}</summary>
      <div class="why">${WHO} A shift counts as covered when one is clocked in for more than half of it.</div>
      ${r.parts.map(p => `<div class="r"><b>${esc(p.name)}</b><span class="n">${esc(when(p))}</span><span>${p.none.length ? `No leader ${p.none.length} of ${p.of} days` : p.maybe ? "" : `Covered all ${p.of} days`}${p.maybe ? `${p.none.length ? " · " : ""}Can't tell ${p.maybe} of ${p.of} days` : ""}</span><span class="w">${esc(dates(p))}</span></div>`).join("")}
      ${r.parts.some(p => p.maybe) ? `<div class="why">Can't tell: ${esc(unsure(r))}</div>` : ""}</details>`;
  }
  if (root.document) {
    const st = root.document.createElement("style");
    st.textContent = `.lm-leads summary{cursor:pointer;font-weight:700;font-size:.84rem} .lm-leads .why{color:var(--muted,#64748b);font-size:.8rem;margin:6px 0}
      .lm-leads .r{display:flex;flex-wrap:wrap;gap:2px 10px;padding:6px 0;border-top:1px solid var(--line,#dee1e8);font-size:.84rem} .lm-leads .n,.lm-leads .w{color:var(--muted,#64748b)} .lm-leads .w{margin-left:auto}
      @media (max-width:700px){.lm-leads .w{margin-left:0;flex-basis:100%}}`;
    root.document.head.appendChild(st);
    root.document.addEventListener("toggle", e => { if (e.target.classList && e.target.classList.contains("lm-leads")) shown = e.target.open; }, true);   // stays open when the page redraws
    ["leadmi-data", "leadmi-scope", "leadmi-tree"].forEach(ev => root.addEventListener(ev, () => { memo = {}; }));
  }
  root.LMShiftLead = { find, flagged, bkFind, csFind, isFlagged, pill, group, panel };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMShiftLead;
})(typeof window !== "undefined" ? window : globalThis);
