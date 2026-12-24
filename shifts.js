/* LeadMi: who usually works which shift, and what that says about a store.
   1. Bench Plan's "Hire 5 team members" says how many of the 5 are for days and how many for nights. It's the same gap split in two, so it always adds
      up to Bench Plan's number. A store whose total is fine but is short on one shift gets a note of its own.
   2. A note when our longest-serving people mostly work one shift. Longest-serving is a percentile, not a number of months: the top quarter by time with
      us among our people in the same job in the same business. Burger King and C-stores, team members and shift managers, are each their own group.
   3. "Usually days", "Usually nights" or "Days and nights" on a person's tile.
   It's all from the latest 6 weeks of punches, so it's when people have worked, not when they're available. The words always say "usually".

   Burger Kings: days are before 4 PM and nights after, where one crew hands over to the next. Worked out in the browser from LM.punches, already loaded.
     Need: the average week's labor hours by clock hour (home.js, LMPeopleGoal), less the manager hours the company runs on each shift, turned into people
     by the hours a person works on that shift. Only the proportion is used; the goal itself is always Bench Plan's.
     Have: each person counts by the share of their hours before and after 4 PM, so someone who works both counts part in each.
     The company's averages by shift come from every store's punches, so an all-stores admin's browser saves them with config/hours_avg (home.js).
   C-stores: no hiring goals yet, so only the experience note. turnover.js works it out while it has the punches open and saves it with the store's turnover
     numbers (counts only, no names). Shift times differ by store, so each store's come from when its people clock in and out.
   Left out: people whose clock times look auto-filled (autofill.js), and stores with too few punches to say. */
(function (root) {
  "use strict";
  const DAYS = 42, CUT = 16 * 60, FEW = 8, SIDE = 0.75, KNOWN = 0.6;
  const EXP_PCT = 75, EXP_MIN = 5;   // longest-serving: past this percentile of their own job and business, when at least this many people are in it
  const LEAST = 28;   // days with punches a store needs before it says anything about its shifts
  const EXP = { gap: 0.25, half: 0.5, hours: 40, csHours: 28, people: 2, known: 0.8 };   // when experience counts as "mostly on one shift"
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const add = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const day = iso => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const gapDays = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
  const pct = v => Math.round(v * 100) + "%";
  const min = (date, at) => gapDays(date, at.slice(0, 10)) * 1440 + +at.slice(11, 13) * 60 + +at.slice(14, 16);   // minutes after midnight of the business day
  // a clock hour's place in the business day, which runs 5 AM to 5 AM: true for days
  const isDay = h => h >= 5 && h * 60 < CUT;

  /* punches: [{ store, date, empId, role, inAt, outAt }]; numOf(store); auto(shifts) says whether clock times look filled in.
     -> { from, to, by: { store: { days, slots: [day, night], sal: [d, n], who: { empId: { d, n, shifts, auto, mgr } } } } }: minutes on each side of 4 PM. */
  function collect(punches, numOf, auto) {
    let to = ""; (punches || []).forEach(p => { if (p.date > to) to = p.date; }); if (!to) return null;
    const since = add(to, 1 - DAYS), by = {}, all = {}; let from = to;
    punches.forEach(p => {
      if (p.date < since || !p.inAt || !p.outAt || !p.empId) return;
      const a = min(p.date, p.inAt), b = min(p.date, p.outAt); if (!(b > a) || b - a > 16 * 60) return;
      if (p.date < from) from = p.date;
      const num = numOf(p.store), s = by[num] || (by[num] = { dates: new Set(), hrs: new Set(), sal: [0, 0], who: {} });
      const d = Math.max(0, Math.min(b, CUT) - Math.max(a, 5 * 60)), n = b - a - d;   // before 5 AM is still the night
      s.dates.add(p.date); for (let h = Math.floor(a / 60); h * 60 < b; h++) s.hrs.add(p.date + "|" + h);
      if (/salar|^manager$/i.test(p.role || "")) { s.sal[0] += d; s.sal[1] += n; return; }
      const w = s.who[p.empId] || (s.who[p.empId] = { d: 0, n: 0, mgr: 0, on: new Set() });
      w.d += d; w.n += n; w.on.add(p.date); if (/m(gm|ana)/i.test(p.role || "")) w.mgr += b - a;
      (all[p.empId] = all[p.empId] || []).push({ date: p.date, a, b });
    });
    const fake = {}; Object.entries(all).forEach(([e, L]) => { if (auto && auto(L)) fake[e] = true; });
    const out = {};
    Object.entries(by).forEach(([num, s]) => {
      const slots = [0, 0]; s.hrs.forEach(k => { const h = +k.split("|")[1]; slots[isDay(h) ? 0 : 1]++; });
      const who = {}; Object.entries(s.who).forEach(([e, w]) => { who[e] = { d: w.d, n: w.n, shifts: w.on.size, auto: !!fake[e], mgr: w.mgr > (w.d + w.n) / 2 }; });
      out[num] = { days: s.dates.size, slots, sal: s.sal, who };
    });
    return { from, to, by: out };
  }
  /* The company's averages for each shift, [days, nights]: hours a week a team member (crew) or shift manager (shift) who works that shift puts in, and
     managers on the clock per open hour (mgr). Keys in alphabetical order, the way the database hands them back. */
  function company(C) {
    if (!C) return null;
    const wk = (gapDays(C.from, C.to) + 1) / 7, h = { crew: [0, 0], shift: [0, 0] }, n = { crew: [0, 0], shift: [0, 0] }, m = [0, 0], open = [0, 0];
    Object.values(C.by).forEach(s => {
      [0, 1].forEach(i => { open[i] += s.slots[i]; m[i] += s.sal[i]; });
      Object.values(s.who).forEach(w => { const t = w.d + w.n, k = w.mgr ? "shift" : "crew"; if (!t) return; h[k][0] += w.d; h[k][1] += w.n; n[k][0] += w.d / t; n[k][1] += w.n / t; if (w.mgr) { m[0] += w.d; m[1] += w.n; } });
    });
    const r = x => Math.round(x * 100) / 100, per = k => [0, 1].map(i => n[k][i] ? r(h[k][i] / 60 / wk / n[k][i]) : 0), v = { crew: per("crew"), mgr: [0, 1].map(i => open[i] ? r(m[i] / 60 / open[i]) : 0), shift: per("shift") };
    return v.crew.concat(v.mgr, v.shift).every(x => x > 0) ? v : null;
  }
  /* What share of a store's team members and shift managers its days need, 0 to 1. need: { hours: [24], open: [24] } for the average week by clock hour.
     sal: the GM's and AGM's hours a week on each shift. */
  function dayNeed(need, co, sal) {
    if (!need || !co) return null; const h = [0, 0], o = [0, 0];
    for (let i = 0; i < 24; i++) { const k = isDay(i) ? 0 : 1; h[k] += need.hours[i] || 0; o[k] += need.open[i] || 0; }
    const share = (d, n) => d + n > 0 ? d / (d + n) : null, mgr = [0, 1].map(i => Math.min(h[i], o[i] * co.mgr[i]));
    return { tm: share((h[0] - mgr[0]) / co.crew[0], (h[1] - mgr[1]) / co.crew[1]),
             shift: share(Math.max(0, mgr[0] - sal[0]) / co.shift[0], Math.max(0, mgr[1] - sal[1]) / co.shift[1]) };
  }
  /* One box's gap by shift. goal: people; share: how much of it is days; L: [{ w: how much they count here, d: their day share, or null when unknown }];
     gap: how many Bench Plan says to hire (0 or less when full).
     -> null when too little is known, else { goal: [d, n], have: [d, n], d, n, either, hidden }. d + n + either is always the gap when it's above 0; one
     person too close to call is "either". hidden: [days, nights] short at a store whose total is full. */
  function split(goal, share, L, gap) {
    if (share == null || !(goal > 0)) return null;
    const W = L.reduce((a, x) => a + x.w, 0), K = L.filter(x => x.d != null), kw = K.reduce((a, x) => a + x.w, 0); if (W && kw < KNOWN * W) return null;
    const ds = kw ? K.reduce((a, x) => a + x.w * x.d, 0) / kw : share, have = [W * ds, W * (1 - ds)], need = [goal * share, goal * (1 - share)], sd = need[0] - have[0], sn = need[1] - have[1];
    const out = { goal: need, have, d: 0, n: 0, either: 0, hidden: null };
    if (gap > 0) { const x = Math.max(0, Math.min(gap, sd + (gap - sd - sn) / 2)); out.d = Math.floor(x + 0.3); out.n = Math.floor(gap - x + 0.3); out.either = gap - out.d - out.n; }
    else if (sd >= 1.5 || sn >= 1.5) out.hidden = [sd >= 1.5 ? Math.round(sd) : 0, sn >= 1.5 ? Math.round(sn) : 0];
    return out;
  }
  // "4 for nights, 1 for days"
  function words(x) {
    if (!x) return ""; const t = x.d + x.n + x.either; if (!t || x.either === t) return "";
    if (x.d === t || x.n === t) return `${t > 2 ? "all " : t === 2 ? "both " : ""}for ${x.d ? "days" : "nights"}`;
    return [[x.d, "days"], [x.n, "nights"]].sort((a, b) => b[0] - a[0]).filter(a => a[0]).map(a => `${a[0]} for ${a[1]}`).concat(x.either ? [`${x.either} for either`] : []).join(", ");
  }
  const usual = w => !w || w.auto || w.shifts < FEW ? "" : w.d >= SIDE * (w.d + w.n) ? "days" : w.n >= SIDE * (w.d + w.n) ? "nights" : "both";

  /* How many months with us puts someone in the longest-serving group. by: { tm: [months, one per person], shift: [...] }, all from one business.
     -> { tm, shift } in months, null for a job with too few people to compare */
  function cutoffs(by) {
    const cut = L => { if (!L || L.length < EXP_MIN) return null; const a = L.slice().sort((x, y) => x - y), i = EXP_PCT / 100 * (a.length - 1), lo = Math.floor(i); return Math.floor((a[lo] + (a[Math.ceil(i)] - a[lo]) * (i - lo)) * 10) / 10; };   // rounded down, so whoever sits on the line counts
    return { tm: cut((by || {}).tm), shift: cut((by || {}).shift) };
  }
  const monthsBetween = (a, b) => gapDays(a, b) / 30.44;
  /* Is experience mostly on one shift? P: [{ name, h: hours a week, x: of those, hours by longest-serving people }], enough: hours a week a shift needs.
     -> null, or { hi, lo } (the shifts with the highest and lowest share, each with .s) */
  function lopsided(P, enough) {
    const L = P.filter(p => p.h >= enough).map(p => Object.assign({ s: p.x / p.h }, p)).sort((a, b) => b.s - a.s); if (L.length < 2) return null;
    const hi = L[0], lo = L[L.length - 1]; return hi.s - lo.s >= EXP.gap && lo.s <= EXP.half * hi.s ? { hi, lo } : null;
  }

  /* ---------- C-stores ---------- */
  // A store's changeover times: the half hours in the morning, around midday and late at night when the most people clock in or out.
  function changes(L) {
    const n = new Array(48).fill(0); L.forEach(x => { [x.a, x.b].forEach(m => { n[Math.round((m % 1440) / 30) % 48]++; }); });
    const best = (a, b) => { let k = a, v = -1; for (let i = a; i <= b; i++) { const s = n[i % 48] * 2 + n[(i + 47) % 48] + n[(i + 1) % 48]; if (s > v) { v = s; k = i; } } return k * 30; };
    return [best(8, 16), best(22, 34), best(40, 48)];   // 4–8 AM, 11 AM–5 PM, 8 PM–midnight
  }
  const at = m => { const h = Math.floor(m / 60) % 24, q = m % 60; return h === 0 && !q ? "midnight" : `${h % 12 || 12}${q ? ":" + String(q).padStart(2, "0") : ""} ${h < 12 ? "AM" : "PM"}`; };
  /* C-store punch records (sales.js, csPunchDocs) up to the day `to`; opened: { store: first day of its punches }; auto(shifts) as above.
     -> { store: { hi: { name, from, to, s }, lo: { ... }, cut: { tm, shift }, from, to } } for the stores where it's lopsided. Hourly people only.
     Time with us = since their first punch at any store in these records. Where a store's own punches don't go back as far as a job's cutoff, everyone in that job
     there looks new, so they aren't judged and don't count toward the cutoff. */
  function csFind(docs, to, opened, auto) {
    const since = add(to, 1 - DAYS), first = {}, who = {}, out = {}, st = {};
    docs.forEach(d => { if (!d) return; Object.entries(d.punches || {}).forEach(([md, s]) => { const date = d.year + "-" + md; if (!s || date > to) return;
      s.split(";").forEach(x => { const [k, a, b, , role, pay] = x.split(","); if (!first[k] || date < first[k]) first[k] = date;
        if (date >= since && role !== "M") (who[k] = who[k] || []).push({ store: d.store, date, a: a === "" ? null : +a, b: b === "" ? null : +b, boss: role === "G" || role === "A" || pay === "s", job: role === "S" ? "shift" : role === "T" ? "tm" : "" }); }); }); });
    // each person's job and store: where most of their shifts in these weeks were
    const most = (L, f) => { const n = {}; L.forEach(x => { const v = f(x); n[v] = (n[v] || 0) + 1; }); return Object.keys(n).sort((a, b) => n[b] - n[a])[0]; }, has = {};
    Object.entries(who).forEach(([k, L]) => { has[k] = { job: most(L, x => x.boss ? "" : x.job), store: most(L, x => x.store), m: monthsBetween(first[k], to) }; });
    const age = c => (opened || {})[c] ? monthsBetween(opened[c], to) : 0, cut = {};
    ["tm", "shift"].forEach(job => { let on = Object.keys(opened || {});
      for (;;) {   // leaving out a newer store can raise the cutoff, so look again until no more stores drop out
        cut[job] = cutoffs({ [job]: Object.values(has).filter(p => p.job === job && on.includes(p.store)).map(p => p.m) })[job];
        const keep = on.filter(c => age(c) >= cut[job]); if (cut[job] == null || keep.length === on.length) break; on = keep;
      } });
    const long = k => has[k].m >= cut[has[k].job], judged = (k, c) => cut[has[k].job] != null && age(c) >= cut[has[k].job];
    Object.entries(who).forEach(([k, L]) => { const fake = !!(auto && auto(L)); L.forEach(x => { const s = st[x.store] || (st[x.store] = { all: 0, bad: 0, L: [] }); s.all++; if (fake || x.a == null || x.b == null) s.bad++; else if (!x.boss) s.L.push(Object.assign({ k }, x)); }); });
    Object.entries(st).forEach(([c, s]) => {
      if (new Set(s.L.map(x => x.date)).size < LEAST) return;
      if (!s.L.length || s.bad >= s.all / 2) return;
      const [m, e, n] = changes(s.L), P = [{ name: "mornings", from: m, to: e, h: 0, x: 0 }, { name: "evenings", from: e, to: n, h: 0, x: 0 }, { name: "overnights", from: n, to: m + 1440, h: 0, x: 0 }];
      const J = s.L.filter(x => judged(x.k, c)); if (J.length < EXP.known * s.L.length || new Set(J.filter(x => long(x.k)).map(x => x.k)).size < EXP.people) return;
      J.forEach(x => P.forEach(p => [-1440, 0, 1440].forEach(off => { const v = Math.min(x.b, p.to + off) - Math.max(x.a, p.from + off); if (v > 0) { p.h += v; if (long(x.k)) p.x += v; } })));
      P.forEach(p => { p.h /= 60 * DAYS / 7; p.x /= 60 * DAYS / 7; });
      const r = lopsided(P, EXP.csHours); if (!r) return;
      const keep = p => ({ name: p.name, from: p.from, to: p.to % 1440, s: Math.round(p.s * 100) / 100 }); out[c] = { hi: keep(r.hi), lo: keep(r.lo), cut, from: since, to };
    });
    return out;
  }
  const yrs = m => m >= 12 ? (m / 12).toFixed(1).replace(/\.0$/, "") + " years" : Math.round(m) + " months";
  // "Longest-serving: the top 25% of our C-store people in the same job by time with us. That's 1.3 years for team members, 2.6 years for shift managers."
  const means = (cut, kind) => { const L = [["tm", "team members"], ["shift", "shift managers"]].filter(([k]) => cut && cut[k] != null).map(([k, w]) => `${yrs(cut[k])} for ${w}`);
    return `Longest-serving: the top ${100 - EXP_PCT}% of our ${kind} people in the same job by time with us.${L.length ? ` That's ${L.join(", ")}.` : ""}`; };
  const expTip = (r, when, note, kind) => [`Our longest-serving people work ${pct(r.hi.s)} of the hourly hours on ${r.hi.name}${r.hi.from != null ? ` (${at(r.hi.from)} to ${at(r.hi.to)})` : ""}.`,
    `On ${r.lo.name}${r.lo.from != null ? ` (${at(r.lo.from)} to ${at(r.lo.to)})` : ""} it's ${pct(r.lo.s)}.`, `Try moving someone experienced to ${r.lo.name}, or train someone who already works them.`, means(r.cut, kind), note, `From punches, ${when}.`].join("\n");
  function csPill(code) {
    const r = root.LMTurnover && root.LMTurnover.shift ? root.LMTurnover.shift(code) : null; if (!r) return "";
    return `<span class="pill warn tmtip lm-shift" style="text-decoration:none" tabindex="0" data-tip="${esc(expTip(r, `${day(r.from)} to ${day(r.to)}`, "GMs, AGMs and clock times that look auto-filled aren't counted.", "C-store"))}">Less experience on ${r.lo.name}</span>`;
  }
  // Several stores together (a node from org.js): how many have less experience on one shift, and which. get(num) -> { lo, hi } or null
  function group(n, get) {
    const of = L => L.map(s => get(s.num)).filter(Boolean), k = root.LMOrg ? of(n.stores).length : 0; if (!k) return null;
    const tip = root.LMOrg.tipLines(n, g => { const r = of(g.stores); return r.length ? { v: r.length, t: n.kind === "dm" ? `less on ${r[0].lo.name}` : `${r.length} store${r.length === 1 ? "" : "s"}` } : null; }, "Stores where our longest-serving people mostly work other shifts:",
      [means((of(n.stores)[0] || {}).cut, n.stores[0].cs ? "C-store" : "Burger King"), "Open a store to see its shifts."]);
    return { text: `${k} store${k === 1 ? "" : "s"} uneven`, tone: "warn", tip };
  }

  /* ---------- Burger Kings, in the app ---------- */
  const looksAuto = L => !!(root.LMAuto && root.LMAuto.check(L)), numOf = n => root.LeadMiStaffing ? root.LeadMiStaffing.fmNumOf(n) : String(n);
  let memo = {};
  function data() { const P = (root.LM || {}).punches; if (!P || !P.length) return null; if (memo.P !== P || memo.n !== P.length) memo = { P, n: P.length, C: collect(P, numOf, looksAuto) }; return memo.C; }
  const mine = () => { const C = data(); if (!C) return null; if (memo.co === undefined) memo.co = company(C); return memo.co; };   // only right in a browser that loaded every store (home.js saves it)
  // The experience part alone: { hi, lo, cut }, or null. s, tenure and cut as in store() below.
  function exper(s, tenure, cut) {
    if (!cut) return null; const C = data(), S = C && C.by[s.num]; if (!S || S.days < LEAST || s.noPunch) return null;
    const wk = (gapDays(C.from, C.to) + 1) / 7;
    const P = [{ name: "days", h: 0, x: 0 }, { name: "nights", h: 0, x: 0 }]; let old = 0, all = 0, known = 0;
    ["shift", "tm"].forEach(job => s[job].forEach(p => { const w = S.who[p.eid]; if (!w || w.auto) return; const m = tenure(p), t = w.d + w.n; all += t; if (m == null || cut[job] == null) return; known += t; P[0].h += w.d; P[1].h += w.n; if (m >= cut[job]) { old++; P[0].x += w.d; P[1].x += w.n; } }));
    P.forEach(p => { p.h /= 60 * wk; p.x /= 60 * wk; });
    const r = old >= EXP.people && known >= EXP.known * all ? lopsided(P, EXP.hours) : null; return r && Object.assign(r, { cut });
  }
  // s: a benchModel store; tenure(person): months with us, or null; cut: cutoffs() over every Burger King, or null until it's known. -> { tm, shift, exp, when }, each null when there's nothing to say
  function store(s, tenure, cut) {
    const C = data(), S = C && C.by[s.num], out = { tm: null, shift: null, exp: null, when: C ? `${day(C.from)} to ${day(C.to)}` : "" };
    if (!S || S.days < LEAST || s.noPunch) return out;
    const wk = (gapDays(C.from, C.to) + 1) / 7, goal = root.LMPeopleGoal && !s.T.counting ? root.LMPeopleGoal(s.num) : null, co = root.LMShiftCo ? root.LMShiftCo() : null;
    const sal = S.sal.map(x => x / 60 / wk), F = root.LMFloat;
    s.gm.concat(s.agm).forEach(p => { const w = S.who[p.eid]; if (w) { sal[0] += w.d / 60 / wk; sal[1] += w.n / 60 / wk; } });   // an AGM paid by the hour covers manager hours too
    // a GM who doesn't clock in counts as the hours Bench Plan assumes for them, on days
    if (root.LMClock && root.LMClock.store) { const c = root.LMClock.store(s.num); ((c && c.gm) || []).forEach(x => { if (x.assumed) sal[0] += +x.h || 0; }); }
    const N = goal && !goal.loading && goal.need ? dayNeed(goal.need, co, sal) : null, one = e => { const w = S.who[e]; return w && !w.auto && w.shifts >= 3 ? w.d / (w.d + w.n) : null; };
    if (N) [["tm", s.T.team, -s.varTeam], ["shift", s.target, -s.varShift]].forEach(([k, g, gap]) => {
      const L = s[k].map(p => ({ w: F ? F.share(p.eid, s.num) : 1, d: one(p.eid) })).concat(F ? F.into(s).filter(r => F.boxOf(r, s.num) === k).map(r => ({ w: F.shareOf(r, s.num), d: one(r.e) })) : []);
      out[k] = split(g, N[k], L.filter(x => x.w > 0), gap);
    });
    out.exp = exper(s, tenure, cut);
    return out;
  }
  const n1 = v => String(Math.round(v * 10) / 10), HOW = "Someone who works both counts part in each.\nIt's when people usually work, not when they're available.";
  // The two lines behind a split, for a hover
  const why = (x, when) => x ? [`Days (before 4 PM): goal about ${n1(x.goal[0])}, have about ${n1(x.have[0])}.`, `Nights: goal about ${n1(x.goal[1])}, have about ${n1(x.have[1])}.`, HOW, `From punches, ${when}.`].join("\n") : "";
  // Chips for the top of a store's sheet: short on one shift though the total is full, and experience on one shift
  function chips(R) {
    const out = [];
    [["shift", "shift manager"], ["tm", "team member"]].forEach(([k, w]) => { const x = R[k]; if (!x || !x.hidden) return;
      x.hidden.forEach((v, i) => { if (v) out.push({ text: `Short about ${v} ${w}${v === 1 ? "" : "s"} on ${i ? "nights" : "days"}`, tone: "warn", tip: `The store has enough ${w}s in total, but not on ${i ? "nights" : "days"}.\nAsk if someone on ${i ? "days" : "nights"} can switch before hiring.\n${why(x, R.when)}` }); }); });
    if (R.exp) out.push({ text: `Less experience on ${R.exp.lo.name}`, tone: "warn", tip: expTip(R.exp, R.when, "Days are before 4 PM. GMs and AGMs aren't counted.", "Burger King") });
    return out;
  }
  // on a person's tile
  function tag(eid, num) {
    const C = data(), w = C && C.by[num] && C.by[num].who[eid], u = usual(w); if (!u) return "";
    return `<span class="stf-tp lm-usual" tabindex="0" data-tip="${esc(`${pct(w.d / (w.d + w.n))} of their hours here were before 4 PM, in ${w.shifts} shifts from ${day(C.from)} to ${day(C.to)}.\nIt's when they usually work, not when they're available.`)}">${u === "both" ? "Days and nights" : "Usually " + u}</span>`;
  }
  root.LMShift = { collect, company, dayNeed, split, words, usual, cutoffs, EXP_PCT, lopsided, changes, csFind, csPill, group, exper, mine, store, why, chips, tag };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMShift;
})(typeof window !== "undefined" ? window : globalThis);
