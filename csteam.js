/* LeadMi: what C-store punches say about each person on Bench Plan, the way Burger King's do:
     Usually mornings, evenings or overnights   on an hourly person's card (Burger King: shifts.js)
     Floats                                     people who work at more than one C-store (the rules and the words are floaters.js)
     Not clocking in                            salaried GMs and AGMs with no punches in 3 or more of the latest 6 full weeks (Burger King: clockin.js)

   turnover.js has a store's punches open once per punch upload, in an all-stores admin's browser. csFind() runs then, and its result is saved with the
   store's turnover numbers (sales_daily/{code}_turnover, `team`), so nobody else reads punches. No pay is saved.

   Not clocking in goes by the manager hours in Settings (cstore.js, mgrHours): a weekday set to 0 hours, such as Sunday, never counts. Settings are applied
   when the page is drawn, so changing them needs no new upload. Weeks before someone was hired, and weeks they had time off and no punches, don't count either.
   Punches with a missing clock-in or clock-out do count: they did use the clock. */
(function (root) {
  "use strict";
  const DAYS = 48, ENOUGH = 4, MISSED = 3, FEW = 8, SIDE = 0.75, LEAST = 28;   // DAYS: 6 full weeks, whatever weekday the punches end on
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const add = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const gap = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5), dow = iso => new Date(iso + "T12:00:00Z").getUTCDay();
  const day = iso => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const slug = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");   // the same as in cstore.js
  const flip = n => { const [l, f] = String(n || "").split(","); return `${(f || "").trim()} ${(l || "").trim()}`.trim(); };   // "Last, First" -> "First Last"
  const SHIFTS = ["mornings", "evenings", "overnights"];

  /* ---------- once per punch upload ----------
     docs: C-store punch and time-off records (sales.js, csPunchDocs) up to the day `to`. auto(shifts): do the clock times look auto-filled?
     staff: { store: [{ name, boss, sal }] } from the HR report; boss: GM or AGM. X: { changes (shifts.js), find (floaters.js), nameOf(code) }
     -> { store: { from, to, sh: [m, e, n] or null, p: { slug: { u: [shift 0-2 or -1 for no usual one, share, shifts], on, h, last } }, fl: { from, to, rows } } }
     on: a salaried manager's days, one letter each from `from`: 1 clocked in, t time off, 0 neither. h: hours in each full week, newest first. */
  function csFind(docs, to, auto, staff, X) {
    const from = add(to, 1 - DAYS), since = add(to, -41), who = {}, st = {}, out = {}, end = add(to, -dow(to)), weekOf = d => d > end ? -1 : Math.floor(gap(d, end) / 7);   // end: the last Sunday
    const get = (d, k) => who[k] || (who[k] = { k, name: (d.people || {})[k] || "", L: [], on: {}, off: {}, last: "", boss: 0, sal: false });
    const each = (d, map, f) => Object.entries((d && d[map]) || {}).forEach(([md, s]) => { const date = d.year + "-" + md; if (s && date <= to) s.split(";").forEach(x => f(date, x.split(","))); });
    docs.forEach(d => {
      each(d, "punches", (date, [k, a, b, h, role, pay]) => {
        if (role === "M") return; const w = get(d, k); if (date > w.last) w.last = date;
        if (date < from) return; w.on[date] = 1; if (pay === "s") w.sal = true; if (role === "G" || role === "A") w.boss++;
        w.L.push({ store: d.store, date, a: a === "" ? null : +a, b: b === "" ? null : +b, h: +h || 0, role, pay });
      });
      each(d, "open", (date, [k, , , role]) => { if (role === "M") return; const w = get(d, k); if (date > w.last) w.last = date; if (date >= from) w.on[date] = 1; });
      each(d, "off", (date, [k, , , role]) => { if (role !== "M" && date >= from) get(d, k).off[date] = 1; });
    });
    // whose punches are whose: by name; then a salaried manager's by part of the name, at their own store, when nobody else has it (a married name)
    const all = Object.values(who).sort((a, b) => b.L.length - a.L.length), bySlug = {}, home = {}, id = {}, taken = new Set(), left = [];
    all.forEach(w => { const s = slug(flip(w.name)); if (s && !bySlug[s]) bySlug[s] = w; });
    Object.entries(staff || {}).forEach(([c, P]) => P.forEach(p => { const s = slug(p.name), w = bySlug[s]; if (w) { taken.add(w.k); id[w.k] = s; if (!home[s]) home[s] = c; } else if (p.boss) left.push([c, p, s]); }));
    const words = s => slug(s).split("-").filter(x => x.length >= 3);
    left.forEach(([c, p, s]) => { const mine = words(p.name), w = all.find(w => !taken.has(w.k) && w.boss && w.sal && w.L.some(x => x.store === c) && words(w.name).some(x => mine.includes(x))); if (w) { taken.add(w.k); id[w.k] = s; home[s] = c; bySlug[s] = w; } });

    all.forEach(w => { w.fake = !!(auto && auto(w.L.filter(x => x.date >= since))); w.L.forEach(x => { const s = st[x.store] || (st[x.store] = []); if (x.date >= since && x.a != null && x.b != null && !w.fake) s.push(x); }); });
    const fl = X && X.find ? X.find({ punches: all.flatMap(w => w.L.filter(x => x.date >= since).map(x => ({ store: x.store, date: x.date, empId: w.k, hours: x.h, first: flip(w.name), last: "", role: x.pay === "s" ? "Mgmt Salary" : /[GAS]/.test(x.role) ? "Mgmt Hrly" : "Crew",
      inAt: x.a == null ? "" : at(x.date, x.a), outAt: x.b == null ? "" : at(x.date, x.b) }))), people: Object.fromEntries(all.filter(w => id[w.k]).map(w => [w.k, { store: home[id[w.k]], name: flip(w.name) }])), numOf: String, nameOf: X.nameOf }) : { from: "", to: "", rows: [] };
    fl.rows.forEach(r => { r.e = `cs_${r.home}_${id[r.e] || slug(r.n)}`; });

    new Set(Object.keys(st).concat(Object.keys(staff || {}))).forEach(c => {
      const S = st[c] || [], sh = X && X.changes && new Set(S.map(x => x.date)).size >= LEAST ? X.changes(S.filter(x => x.pay !== "s")) : null, p = {};
      const parts = sh && [[sh[0], sh[1]], [sh[1], sh[2]], [sh[2], sh[0] + 1440]];
      ((staff || {})[c] || []).forEach(x => {
        const s = slug(x.name), w = bySlug[s], e = {}; if (p[s]) return;
        const salaried = x.boss && (w && w.L.length ? w.sal : x.sal);
        if (salaried) {
          e.on = Array.from({ length: DAYS }, (_, i) => { const d = add(from, i); return w && w.on[d] ? "1" : w && w.off[d] ? "t" : "0"; }).join(""); e.last = w ? w.last : "";
          e.h = [0, 0, 0, 0, 0, 0]; if (w) w.L.forEach(y => { const k = weekOf(y.date); if (k >= 0 && k < 6) e.h[k] += y.h; }); e.h = e.h.map(v => Math.round(v * 10) / 10);
        } else if (w && !w.fake && parts) {
          const L = w.L.filter(y => y.store === c && y.date >= since && y.a != null && y.b != null), t = [0, 0, 0];
          L.forEach(y => parts.forEach(([a, b], i) => [-1440, 0, 1440].forEach(o => { t[i] += Math.max(0, Math.min(y.b, b + o) - Math.max(y.a, a + o)); })));
          const sum = t[0] + t[1] + t[2], n = new Set(L.map(y => y.date)).size, i = t.indexOf(Math.max(...t));
          if (n >= FEW && sum) e.u = [t[i] >= SIDE * sum ? i : -1, Math.round(t[i] / sum * 100), n, i];
        }
        if (Object.keys(e).length) p[s] = e;
      });
      out[c] = { from, to, sh, p, fl: { from: fl.from, to: fl.to, rows: fl.rows.filter(r => r.stores.some(s => s.num === c)) } };
    });
    return out;
  }
  const at = (date, m) => `${add(date, Math.floor(m / 1440))}T${String(Math.floor(m % 1440 / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

  /* ---------- not clocking in ----------
     e: a salaried manager's entry above; T: { from, to }; hours: the store's manager hours by weekday, Sunday first, or null; hired: a date or "".
     -> { kind: "ok" | "check" | "out", missed, n: weeks that count, days: [clocked in, counted], h: hours a week, why } or null when there's no full week yet */
  function judge(e, T, hours, hired) {
    const end = add(T.to, -dow(T.to)), W = [], counted = d => !hours || hours[dow(d)] > 0; let did = 0, of = 0;
    for (let i = 0; i < 6 && add(end, -7 * i - 6) >= T.from; i++) {
      const mon = add(end, -7 * i - 6); if (hired && mon < hired) break;
      const D = Array.from({ length: 7 }, (_, k) => add(mon, k)).filter(counted).map(d => e.on[gap(T.from, d)]), on = D.filter(x => x === "1").length, away = D.filter(x => x === "t").length;
      if (!D.length || (!on && away)) continue;   // nothing to work, or away that week
      did += on; of += D.length - away; W.push({ i, on });
    }
    const missed = W.filter(w => !w.on).length, ran = W.filter(w => w.on), h = ran.length ? ran.reduce((a, w) => a + e.h[w.i], 0) / ran.length : 0, r = { missed, n: W.length, days: [did, of], h, last: e.last || "" }, K = (kind, why) => Object.assign(r, { kind, why: why || "" });
    if (!W.length) return hired && add(end, -6) < hired ? K("check", `New, hired ${day(hired)}.`) : K("check", "Away, or not scheduled, in every full week.");
    if (W[0].on) return K("ok");
    if (e.last > add(end, -7 * W[0].i)) return K("check", `No punches that week. Clocked in again by ${day(e.last)}.`);
    if (W.length < ENOUGH) return K("check", `No punches in the latest week. Only ${W.length} full week${W.length === 1 ? "" : "s"} to go by, too few to say more.`);
    if (missed < MISSED) return K("check", `No punches in the latest ${missed === 1 ? "week" : missed + " weeks"}. On vacation?`);
    return K("out");
  }

  /* ---------- the app's data ---------- */
  const team = code => root.LMTurnover && root.LMTurnover.team ? root.LMTurnover.team(code) : null;
  const entry = (code, p) => { const T = team(code); return T && !/-\d$/.test(p.eid) ? T.p[slug(`${p.hr.f} ${p.hr.l}`)] || null : null; };
  const clockTime = m => { const h = Math.floor(m / 60) % 24, q = m % 60; return h === 0 && !q ? "midnight" : `${h % 12 || 12}${q ? ":" + String(q).padStart(2, "0") : ""} ${h < 12 ? "AM" : "PM"}`; };
  function shiftTag(code, p) {
    const T = team(code), e = entry(code, p); if (!e || !e.u || !T.sh) return ""; const [i, share, n, top] = e.u, a = T.sh[top], b = T.sh[(top + 1) % 3];
    return `<span class="stf-tp lm-usual" tabindex="0" data-tip="${esc(`${share}% of their hours here were on ${SHIFTS[top]} (${clockTime(a)} to ${clockTime(b)} at this store), in ${n} shifts from ${day(add(T.to, -41))} to ${day(T.to)}.\nIt's when they usually work, not when they're available.`)}">${i < 0 ? "Different shifts" : "Usually " + SHIFTS[i]}</span>`;
  }
  // People who float, from every store's record this person can read. Someone at two of them is listed once.
  let memo = {};
  function floats(codes) {
    const L = codes.map(team).filter(T => T && T.fl), key = L.map(T => T.fl); if (memo.key && key.length === memo.key.length && key.every((x, i) => x === memo.key[i])) return memo.rows;
    const by = {}; L.forEach(T => T.fl.rows.forEach(r => { by[r.e] = Object.assign({ cs: true, from: T.fl.from, to: T.fl.to }, r); })); memo = { key, rows: Object.values(by).sort((a, b) => a.n.localeCompare(b.n)) }; return memo.rows;
  }
  const canSee = () => !!(root.LMClock && root.LMClock.canSee());
  // s: a C-store from staffing.js (csModel) -> a salaried manager's result, or null
  function clock(s, p) {
    if (!canSee()) return null; const T = team(s.num), e = entry(s.num, p); if (!e || !e.on) return null;
    const hired = p.doc.hired || p.hr.h || p.hr.n || "", r = judge(e, T, root.LMCStore.mgrHours(s.num), hired); return r && Object.assign(r, { p, s, title: s.gm.includes(p) ? "GM" : "AGM" });
  }
  const clocks = L => L.flatMap(s => s.gm.concat(s.agm).map(p => clock(s, p)).filter(Boolean));
  const kinds = L => root.LMClock.kinds(L);
  const lastTxt = r => r.last ? `Last clocked in ${day(r.last)}. On vacation?` : "No punches on record.";
  const rule = s => { const h = root.LMCStore.mgrHours(s.num), off = h ? ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].filter((_, i) => !(h[i] > 0)) : []; return off.length ? `${off.join(" and ")} ${off.length === 1 ? "doesn't" : "don't"} count (Settings → Stores, manager hours).` : ""; };
  // days clocked in out of the days with manager hours: only for a GM, and only where hours are set (an AGM shares them, and elsewhere nobody works every day)
  const planned = r => r.title === "GM" && r.days[1] > 0 && !!root.LMCStore.mgrHours(r.s.num);
  function clockPill(s, p) {
    const r = clock(s, p); if (!r) return "";
    const days = planned(r) ? `Clocked in on ${r.days[0]} of the ${r.days[1]} days with manager hours, in ${r.n} full week${r.n === 1 ? "" : "s"}.` : "";
    if (r.kind === "out") return `<span class="pill bad stf-tp" tabindex="0" data-tip="${esc([`No punches in ${r.missed} of the last ${r.n} weeks that count.`, lastTxt(r), rule(s), "Time off in Paycom isn't held against them."].filter(Boolean).join("\n"))}">Not clocking in</span>`;
    return r.kind === "ok" ? `<span class="pill na stf-tp" tabindex="0" data-tip="${esc([`Clocked ${r.h.toFixed(1)} hours a week on average.`, days, rule(s), r.missed ? `Weeks with no punches aren't in the average: ${r.missed}.` : ""].filter(Boolean).join("\n"))}">About ${Math.round(r.h)} hrs a week</span>` : "";
  }
  const RULE = `No punches in ${MISSED} or more of the last 6 weeks, the latest one included`;
  // Bench Plan's open list of names. L: C-stores (csModel) at the level you're on
  function listHtml(L) {
    const all = clocks(L), get = k => all.filter(r => r.kind === k), out = get("out"), check = get("check"), ok = get("ok").sort((a, b) => a.h - b.h), dms = new Set(L.map(s => s.dm)).size > 1;
    const row = (r, right) => `<div class="r"><button type="button" class="who" data-goto="${esc(r.s.num + "|" + r.p.eid)}">${esc(r.p.name)}</button> <span class="pill na">${r.title}</span><span class="clk-st">${esc(r.s.name)}${dms ? " · " + esc(r.s.dm) : ""}</span><span class="clk-r">${right}</span></div>`;
    return `<div class="stf-panel stf-plist clk-list" role="region" aria-label="Not clocking in">
      <h3>${out.length ? "Not clocking in" : "No salaried manager has stopped clocking in"}</h3>
      ${out.length ? `<div class="clk-do"><b>Have them clock in and out every shift.</b> ${RULE}. Days off in Settings and time off don't count.</div>` : ""}
      ${out.map(r => row(r, `${r.last ? `${r.missed} of ${r.n} weeks with no punches. ` : ""}${esc(lastTxt(r))}`)).join("")}
      ${check.length ? `<h3>Check these</h3>${check.map(r => row(r, esc(r.why))).join("")}` : ""}
      ${ok.length ? `<details><summary>${ok.length} clocking in: see their hours</summary>${ok.map(r => row(r, `${planned(r) ? `${r.days[0]} of ${r.days[1]} days · ` : ""}<b>${r.h.toFixed(1)} hrs a week</b>`)).join("")}</details>` : ""}</div>`;
  }
  root.LMCsTeam = { DAYS, csFind, judge, shiftTag, floats, clock, clocks, clockPill, kinds, RULE, listHtml };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMCsTeam;
})(typeof window !== "undefined" ? window : globalThis);
