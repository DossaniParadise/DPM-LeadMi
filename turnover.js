/* LeadMi: the turnover badge on each store, worked out from punches alone.
   Someone counts as gone after 6 weeks with no punches at any of our stores, and they left on their last punch. So nobody who
   stopped in the latest 6 weeks can be counted yet, and the period ends there. It starts a year before that, or where the punches start.
   Turnover = people who left ÷ how many the store usually has (the average of a weekly count over the same period).

   Not counted: salaried managers (some don't clock in), someone who moved to another of our stores, someone who came back,
   and someone a GM marked "still employed". Only a person's first and last punch matter, so weeks missing from the punches in
   between don't make anyone look gone. A store with no punches in the latest 2 weeks, fewer than 4 weeks to go by, or fewer than 4 people gets no badge.

   Burger Kings: LM.people, which every sign-in already has, so it costs no database reads. Someone who sees only some stores
   reads the company's average from config/turnover_avg.
   C-stores: an all-stores admin's browser works it out from the saved punches once per punch upload, and saves each store's
   numbers in sales_daily/{code}_turnover, with the people whose clock times look auto-filled (autofill.js) whether experience sits on one shift (shifts.js), how well they clock in and out (habits.js), and hours with no manager (shiftlead.js). Everyone else reads that,
   for their own stores only. The same record lists the store's punches from the last 30 days with no clock-in or no clock-out.
   A day of paid or unpaid time off (timeoff_{code}_{year}) counts like a punch here, so someone on leave isn't taken for gone.
   Each kind of store is compared only with its own kind, over the same period: that kind's whole period (a year, or as far back as its punches go).
   A store whose punches start later is scaled up to it, so every card shows the same average. */
(function (root) {
  "use strict";
  const GONE = 42, YEAR = 364, SETTLE = 14, QUICK = 30, MIN_DAYS = 28, MIN_PEOPLE = 4, OPEN_DAYS = 30, LATE = 18 * 60, V = 16;   // V: raise it when the math changes, so C-stores are worked out again
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const add = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const gap = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
  const day = iso => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const span = (a, b) => { const y = a.slice(0, 4) === b.slice(0, 4) ? () => "" : d => ", " + d.slice(0, 4); return `${day(a)}${y(a)} to ${day(b)}${y(b)}`; };
  const pct = v => Math.round(v * 100) + "%";

  // o: { from, to } the punches cover -> the period turnover is counted over
  function period(o) { const end = add(o.to, -GONE), year = add(end, -YEAR), start = o.from > year ? o.from : year; return { start, end, days: gap(start, end) + 1 }; }
  const scaled = (s, days) => s.rate * days / s.days;   // a store's rate over that many days
  const wksOf = days => Math.round(days / 7), over = days => wksOf(days) >= 52 ? "a year" : `${wksOf(days)} wks`;

  /* people: [{ store, first, last, sal, here }], one per person, at the store they work at (or last did). here: a GM said they still work there.
     o: { from, to, opened: {store: its first day of punches} }, the dates the punches cover.
     Returns { by: {store: { from, to, days, left, quick, avg, rate }}, pace, days }. days: the whole period's, or one store's own. pace: the share of people who leave per day, over all these stores. */
  function calc(people, o) {
    const out = { by: {}, pace: null }; if (!o || !o.from || !o.to) return out;
    const { start, end, days } = period(o), at = {}; out.days = days;
    people.forEach(p => { if (p.store && p.first && p.last) (at[p.store] = at[p.store] || []).push(p); });
    let left = 0, personDays = 0;
    Object.entries(at).forEach(([num, all]) => {
      if (!all.some(p => p.last >= add(o.to, -SETTLE))) return;   // closed, or its punches stopped coming
      const L = all.filter(p => !p.sal), open = (o.opened || {})[num] || all.reduce((m, p) => p.first < m ? p.first : m, all[0].first);
      const from = open > start ? open : start, days = gap(from, end) + 1; if (days < MIN_DAYS) return;
      // Where the punches begin, someone off that week hasn't shown up yet, so the count of people waits 2 weeks.
      let n = 0, sum = 0; for (let d = add(open, SETTLE) > from ? add(open, SETTLE) : from; d <= end; d = add(d, 7)) { n++; sum += L.filter(p => p.first <= d && (p.last >= d || p.here)).length; }
      const avg = n ? sum / n : 0; if (avg < MIN_PEOPLE) return;
      const gone = L.filter(p => !p.here && p.last >= from && p.last <= end);
      out.by[num] = { from, to: end, days, left: gone.length, quick: gone.filter(p => p.first > add(open, SETTLE) && gap(p.first, p.last) < QUICK).length, avg: Math.round(avg * 10) / 10, rate: gone.length / avg };
      left += gone.length; personDays += avg * days;
    });
    if (personDays) out.pace = left / personDays;
    return out;
  }
  // C-store punch records (sales.js, csPunchDocs) -> the people calc() takes. Their store is where they worked the most hours in their last 2 weeks.
  function csPeople(docs) {
    const who = {}, add1 = (d, md, k, h, role, pay) => { if (role !== "M") (who[k] = who[k] || []).push({ date: d.year + "-" + md, store: d.store, h: +h || 0, sal: pay === "s" }); };   // M: above the store
    docs.forEach(d => { if (!d) return;
      Object.entries(d.punches || {}).forEach(([md, s]) => { if (s) s.split(";").forEach(x => { const [k, , , h, role, pay] = x.split(","); add1(d, md, k, h, role, pay); }); });
      Object.entries(d.off || {}).forEach(([md, s]) => { if (s) s.split(";").forEach(x => { const [k, , , role, pay] = x.split(","); add1(d, md, k, 0, role, pay); }); });
    });
    return Object.values(who).map(L => {
      L.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
      const z = L[L.length - 1], since = add(z.date, -13), hrs = {}; L.forEach(x => { if (x.date >= since) hrs[x.store] = (hrs[x.store] || 0) + x.h; });
      return { store: Object.entries(hrs).sort((a, b) => b[1] - a[1])[0][0], first: L[0].date, last: z.date, sal: z.sal };
    });
  }
  /* Punches with no clock-in or no clock-out in the 30 days (or `days`) before the report's last day `to` -> { store: [{ name, date, a, b }] }, newest first; a or b is
     null, whichever is missing. That last day is left out, because people were still on shift when the report was run, and so is a clock-in after 6 PM the
     evening before with no clock-out, because a night shift may not have ended yet. */
  function csOpen(docs, to, days) {
    const out = {}, since = add(to, -(days || OPEN_DAYS)), eve = add(to, -1);
    docs.forEach(d => Object.entries((d && d.open) || {}).forEach(([md, s]) => {
      const date = d.year + "-" + md; if (!s || date < since || date >= to) return;
      s.split(";").forEach(x => { const [k, a, b] = x.split(","); if (date === eve && b === "" && +a >= LATE) return; (out[d.store] = out[d.store] || []).push({ name: (d.people || {})[k] || "", date, a: a === "" ? null : +a, b: b === "" ? null : +b }); });
    }));
    Object.values(out).forEach(L => L.sort((x, y) => x.date < y.date ? 1 : x.date > y.date ? -1 : x.name.localeCompare(y.name)));
    return out;
  }
  const clock = m => `${Math.floor(m / 60) % 12 || 12}:${String(m % 60).padStart(2, "0")} ${m % 1440 < 720 ? "AM" : "PM"}`;
  const niceName = s => { const [l, f] = s.split(","), n = `${(f || "").trim()} ${l}`.trim(); return root.cleanName ? root.cleanName(n) : n; };
  const missed = x => x.a == null ? `out at ${clock(x.b)}, no clock-in` : `in at ${clock(x.a)}, no clock-out`;
  // For a GM's page: { to, open: [{ name, when, what }], turnover: this store's numbers or null, pace: our C-stores' average }, or null when it hasn't been worked out
  async function fixes(code) {
    const A = await average(); if (!A.csAt) return null;
    const [d, I] = await Promise.all([root.LMCSales.readDoc(code + "_fix", A.csAt + "." + A.csV), root.LMCSales.whole()]), P = I.cstorePunches; if (!d) return null;
    return { to: d.to, open: (d.open || []).map(x => ({ name: niceName(x.name), when: day(x.date), what: missed(x) })), turnover: d.turnover || null, pace: d.pace || null, days: P && P.to ? period(P).days : 0 };
  }
  // District Managers, Directors and admins see it, so they can get the times fixed.
  function openPill(code) {
    csStart(); const L = CS && (CS.open || {})[code]; if (!L || !L.length || !(root.LMClock && root.LMClock.canSee())) return "";
    const tip = ["Punches from the last 30 days with a clock time missing, so their hours aren't counted:"].concat(L.slice(0, 12).map(x => `• ${niceName(x.name)}, ${day(x.date)}: ${missed(x)}`), L.length > 12 ? [`and ${L.length - 12} more`] : [], "Fix them in Paycom. They clear here with the next punch upload.");
    return `<span class="pill warn tmtip lm-open" data-rank="open" data-rank0 style="text-decoration:none" tabindex="0" data-tip="${esc(tip.join("\n"))}">${L.length} missing clock time${L.length === 1 ? "" : "s"}</span>`;
  }
  /* How turnover is graded, everywhere: how far it's over the average of the same kind of store over the same period. Up to `good` (or under the average) is
     good, up to `medium` is medium, more is poor. Points on the number: with a 36% average, up to 41% is good and up to 44% is medium. */
  const LIMIT = { good: 5, medium: 8 };
  const above = (rate, usual) => Math.round((rate - usual) * 1000) / 10;
  const tone1 = (rate, usual) => { const o = above(rate, usual); return o <= LIMIT.good ? "ok" : o <= LIMIT.medium ? "warn" : "bad"; };
  const tone = (s, pace, days) => pace ? tone1(scaled(s, days), pace * days) : "na";
  // "Medium: 42% left, 6 points over our C-store average of 36%."
  function why(rate, usual, kind) {
    const o = above(rate, usual);
    return `${{ ok: "Good", warn: "Medium", bad: "Poor" }[tone1(rate, usual)]}: ${pct(rate)} left, ${o ? `${Math.abs(o)} point${Math.abs(o) === 1 ? "" : "s"} ${o > 0 ? "over" : "under"}` : "the same as"} our ${kind} average of ${pct(usual)}.\nGood is up to ${LIMIT.good} points over, medium up to ${LIMIT.medium}, poor more.`;
  }
  // "" unless its punches cover less than the whole period
  const stretched = (s, days) => wksOf(s.days) < wksOf(days) ? `That's ${pct(s.left / s.avg)} in the ${wksOf(s.days)} weeks we have punches for, or ${pct(s.left / s.avg * days / s.days)} in ${over(days).replace("wks", "weeks")}.` : "";
  function pill(s, pace, days, kind, auto) {   // auto: how many people there have clock times that look auto-filled
    if (!s) return "";
    const rate = scaled(s, days), t = tone(s, pace, days);
    const tip = [`${s.left} hourly ${s.left === 1 ? "person" : "people"} left, ${span(s.from, s.to)}. The store usually has about ${Math.round(s.avg)}.`,
      stretched(s, days),
      s.quick ? `${s.quick} of them left within ${QUICK} days of starting.` : "",
      pace ? why(rate, pace * days, kind) : "",
      `Left means no punches at any store for 6 weeks, so anyone who stopped after ${day(s.to)} isn't counted yet.`, "Salaried managers aren't counted.",
      auto ? `${auto === 1 ? "1 person's clock times look" : auto + " people's clock times look"} auto-filled. If they leave, their hours may keep coming and they won't count as left.` : ""].filter(Boolean).join("\n");
    const word = { ok: "Good", warn: "Medium", bad: "Poor" }[t];
    return `<span class="pill ${t} tmtip lm-turn" data-rank="turnover" data-rankv="${rate}" style="text-decoration:none" tabindex="0" data-tip="${esc(tip)}">Turnover ${word ? `<b>${word}</b> ` : ""}${pct(rate)} in ${over(days)}</span>`;
  }

  /* ---------- the app's data ---------- */
  const full = () => typeof root.LeadMiReadScope === "function" && root.LeadMiReadScope() === null;
  const S = () => { try { return SESSION; } catch (e) { return null; } };
  const saver = () => { const s = S(); return full() && !!s && !s._sim && typeof root.isAllAdmin === "function" && root.isAllAdmin(); };
  const redraw = () => root.dispatchEvent(new Event("leadmi-goals"));   // Bench Plan redraws, then tells the other tabs
  let AVG = null, avgAsked = null, B = null, CS = null, csAsked = false, run = 0;
  function average() { return AVG ? Promise.resolve(AVG) : avgAsked || (avgAsked = FS.getDoc(FS.doc(FS.db, "config", "turnover_avg")).then(d => AVG = d.exists() ? d.data() : {})); }
  const saveAvg = x => { AVG = Object.assign({}, AVG, x); return FS.setDoc(FS.doc(FS.db, "config", "turnover_avg"), Object.assign({}, x, { updatedAt: Date.now() }), { merge: true }); };
  function bkResult() {
    const LM = root.LM || {}, F = root.LeadMiStaffing, all = (LM._all && LM._all.people) || LM.people, av = LM.available; if (!all || !av || !F) return null;
    if (B && B.all === all && B.to === av.to && B.from === av.from) return B;
    const still = p => { const e = (p.events || [])[(p.events || []).length - 1]; return !!e && e.t === "leave"; };
    const r = calc(Object.values(all).map(p => ({ store: F.fmNumOf(p.store), first: p.firstSeen, last: p.lastSeen, sal: /salar/i.test(p.role || ""), here: still(p) })), av);
    B = { all, from: av.from, to: av.to, r };
    if (!root.FS || !FS.db) return B;
    const me = run;
    if (!full()) { if (!AVG) average().then(() => { if (me === run) redraw(); }).catch(e => console.warn("turnover average", e)); }
    else if (saver() && r.pace) average().then(a => { const p = +r.pace.toFixed(6); if (me === run && a.bk !== p) return saveAvg({ bk: p }); }).catch(e => console.warn("turnover average", e));
    return B;
  }
  function bk(num) { const x = bkResult(); return x ? pill(x.r.by[num], full() ? x.r.pace : (AVG || {}).bk, x.r.days, "Burger King") : ""; }

  /* Punched hours in an average full week (Monday to Sunday), the latest 6 full weeks of the report: { store: { from, to, n, wk, sal, miss } }.
     wk: hourly people; sal: salaried (pay "s"). People above the store are in neither. csplan.js counts both against the weekly limit plus the manager's hours. */
  function csHours(docs, to) {
    const end = add(to, -new Date(to + "T12:00:00Z").getUTCDay()), from = add(end, -41), sum = {}, sal = {};   // end: the last Sunday on or before the report's last day
    docs.forEach(d => Object.entries((d && d.punches) || {}).forEach(([md, x]) => { const date = d.year + "-" + md; if (!x || date < from || date > end) return;
      x.split(";").forEach(p => { const [, , , h, role, pay] = p.split(","); if (!(+h > 0) || role === "M") return; const k = pay === "s" ? sal : sum; k[d.store] = (k[d.store] || 0) + +h; }); }));   // M: above the store, in neither
    const miss = {};   // shifts with no clock-in or no clock-out: saved apart as "open", not as hours, so the hours read low by them
    docs.forEach(d => Object.entries((d && d.open) || {}).forEach(([md, x]) => { const date = d.year + "-" + md; if (!x || date < from || date > end) return;
      x.split(";").forEach(p => { if (p && p.split(",")[3] !== "M") miss[d.store] = (miss[d.store] || 0) + 1; }); }));
    const wk = h => Math.round((h || 0) / 6 * 10) / 10;
    return Object.fromEntries(Object.entries(sum).map(([c, h]) => [c, { from, to: end, n: 6, wk: wk(h), sal: wk(sal[c]), miss: miss[c] || 0 }]));
  }
  /* Who usually works each hour, for hovering a C-store coverage plan (csplan.js): the same 6 full weeks as csHours, by the calendar day an
     hour falls on (after midnight is the next day). Someone is on an hour they were clocked in for at least 30 minutes of. Names only, never
     pay; people above the store are left out. -> { store: { from, to, names: { k: "First L." }, full: { k: "First Last" }, by: { dow: { hour: "k:days,k:days" } } } } */
  function csWho(docs, to) {
    const end = add(to, -new Date(to + "T12:00:00Z").getUTCDay()), from = add(end, -41), out = {};
    const fl = n => { const t = String(n || "").trim(); if (!t.includes(",")) return t; const [l, f] = t.split(","); return (f.trim() + " " + l.trim()).trim(); };   // payroll writes "Last, First"
    const short = n => { const w = fl(n).split(/\s+/).filter(Boolean); return w.length > 1 ? `${w[0]} ${w[w.length - 1][0]}.` : w[0] || ""; };
    docs.forEach(d => { if (!d || !d.punches) return; const S = out[d.store] = out[d.store] || { from, to: end, names: {}, full: {}, seen: {} };
      Object.entries(d.punches).forEach(([md, x]) => { const date = d.year + "-" + md; if (!x || date < add(from, -1) || date > end) return;
        x.split(";").forEach(p => { const [k, a, b, , role] = p.split(","); if (role === "M" || a === "" || b === "" || a == null || b == null || !(+b > +a)) return;
          for (let h = Math.floor(+a / 60); h * 60 < +b; h++) { if (Math.min(+b, h * 60 + 60) - Math.max(+a, h * 60) < 30) continue;
            const cal = add(date, Math.floor(h / 24)); if (cal < from || cal > end) continue;
            const key = new Date(cal + "T12:00:00Z").getUTCDay() + "|" + (h % 24) + "|" + k; (S.seen[key] = S.seen[key] || new Set()).add(cal); }
          if (!S.names[k]) { S.names[k] = short((d.people || {})[k]); S.full[k] = fl((d.people || {})[k]); } }); }); });
    Object.values(out).forEach(S => { const by = {}, used = new Set();
      Object.entries(S.seen).forEach(([key, set]) => { const [dw, h, k] = key.split("|"); if (!S.names[k]) return; used.add(k); ((by[dw] = by[dw] || {})[h] = by[dw][h] || []).push(k + ":" + set.size); });
      Object.values(by).forEach(H => Object.keys(H).forEach(h => { H[h] = H[h].join(","); }));
      S.by = by; S.names = Object.fromEntries([...used].map(k => [k, S.names[k]])); S.full = Object.fromEntries([...used].map(k => [k, S.full[k]])); delete S.seen; });
    return out;
  }
  async function loadCs() {
    const me = run, X = root.LMCSales, P = (await X.whole()).cstorePunches; if (!P || !P.to) return null;
    const A = await average(), by = {}, codes = root.LMCStore.rows().map(r => r.code).filter(c => (P.stores || {})[c]); if (me !== run) return null;
    if (saver() && (A.csAt !== P.at || A.csV !== V)) {
      if (root.LMCsTeam && !((root.LM || {}).hrRows || []).length) { csAsked = false; return null; }   // csteam.js goes by the HR report's names: try again when it's in
      const from = add(P.to, -GONE - YEAR - 60), jobs = [];   // a little before the period, so people hired just before it aren't taken for new
      Object.entries(P.stores).forEach(([c, s]) => { for (let y = +from.slice(0, 4); y <= +P.to.slice(0, 4); y++) if (y >= +s.from.slice(0, 4) && y <= +s.to.slice(0, 4)) jobs.push(X.readDoc(c + "_" + y + "_punches", (P.yearAt || {})[y] || 0), X.readDoc("timeoff_" + c + "_" + y, (P.yearAt || {})[y] || 0)); });
      const docs = await Promise.all(jobs), hrs = csHours(docs, P.to), who = csWho(docs, P.to), auto = root.LMAuto ? root.LMAuto.csFind(docs, P.to) : {}, open = csOpen(docs, P.to), opened = Object.fromEntries(Object.entries(P.stores).map(([c, s]) => [c, s.from]));
      const r = calc(csPeople(docs), { from: P.from, to: P.to, opened });
      const clock = root.LMHabits ? root.LMHabits.csFind(docs, P.to, csOpen(docs, P.to, root.LMHabits.DAYS), auto) : {};   // how well people clock in and out
      const managers = Object.fromEntries(root.LMCStore.all().map(r => [r.code, r.managers.map(m => m.name)]));
      const lead = root.LMShiftLead && root.LMShift ? root.LMShiftLead.csFind(docs, P.to, L => !!(root.LMAuto && root.LMAuto.check(L)), root.LMShift.changes, managers) : {};   // hours and shifts with no manager
      const X2 = root.LMCsTeam, staff = Object.fromEntries(root.LMCStore.all().map(r => [r.code, root.LMCStore.roster(r.code).filter(x => !/-\d$/.test(x.id)).map(x => ({ name: `${x.row.f} ${x.row.l}`, boss: /general manager/i.test(x.job), sal: x.row.y > 0 && !(x.row.r > 0) }))]));
      const team = X2 ? X2.csFind(docs, P.to, L => !!(root.LMAuto && root.LMAuto.check(L)), staff, { changes: root.LMShift && root.LMShift.changes, find: root.LMFloat && root.LMFloat.find, nameOf: c => (root.LMCStore.find(c) || {}).name || c }) : {};   // usual shifts, floaters, managers not clocking in
      if (me !== run) return null;
      const b = FS.writeBatch(FS.db), pace = r.pace ? +r.pace.toFixed(6) : null;
      Object.keys(P.stores).forEach(c => b.set(FS.doc(FS.db, "sales_daily", c + "_turnover"), { store: c, cs: true, turnover: r.by[c] || null, auto: auto[c] || null, open: open[c] || null, clock: clock[c] || null, lead: lead[c] || null, team: team[c] || null, hrs: hrs[c] || null, who: who[c] || null, updatedAt: Date.now() }));
      Object.keys(P.stores).forEach(c => b.set(FS.doc(FS.db, "sales_daily", c + "_fix"), { store: c, cs: true, to: P.to, open: open[c] || [], turnover: r.by[c] || null, pace, updatedAt: Date.now() }));   // all a store's own login may read of this
      b.set(FS.doc(FS.db, "config", "turnover_avg"), { cs: pace, csAt: P.at, csV: V, updatedAt: Date.now() }, { merge: true });
      b.commit().then(() => { AVG = Object.assign({}, AVG, { cs: pace, csAt: P.at, csV: V }); }).catch(e => console.warn("C-store turnover save", e));
      return { by: r.by, pace, days: r.days, auto, open, clock, lead, team, hrs, who };
    }
    if (!A.csAt) return null;
    const auto = {}, open = {}, clock = {}, lead = {}, team = {}, hrs = {}, who = {};
    await Promise.all(codes.map(async c => { const d = await X.readDoc(c + "_turnover", A.csAt + "." + A.csV); if (d && d.turnover) by[c] = d.turnover; if (d && d.auto) auto[c] = d.auto; if (d && d.open) open[c] = d.open; if (d && d.clock) clock[c] = d.clock; if (d && d.lead) lead[c] = d.lead; if (d && d.team) team[c] = d.team; if (d && d.hrs) hrs[c] = d.hrs; if (d && d.who) who[c] = d.who; }));
    return me === run ? { by, pace: A.cs, days: period(P).days, auto, open, clock, lead, team, hrs, who } : null;
  }
  function csStart() {
    if (!csAsked && root.LMCSales && root.FS && FS.db && S()) {
      csAsked = true; const me = run;
      loadCs().then(r => { if (me === run && r) { CS = r; redraw(); } }).catch(e => console.warn("C-store turnover", e));
    }
  }
  const auto = code => { csStart(); return (CS && CS.auto[code]) || null; };
  const clockOf = code => { csStart(); return (CS && (CS.clock || {})[code]) || null; };   // for habits.js
  const lead = code => { csStart(); return (CS && (CS.lead || {})[code]) || null; };   // for shiftlead.js
  const whoOf = code => { csStart(); return (CS && (CS.who || {})[code]) || null; };   // for csplan.js: who usually works each hour
  const hrsOf = code => { csStart(); return (CS && (CS.hrs || {})[code]) || null; };   // for csplan.js: hours worked a week, hourly and salaried
  const teamOf = code => { csStart(); return (CS && (CS.team || {})[code]) || null; };   // for csteam.js
  function cs(code) { const a = auto(code); return CS ? pill(CS.by[code], CS.pace, CS.days, "C-store", a && root.LMClock && root.LMClock.canSee() ? a.people.length : 0) : ""; }
  // Several stores of one kind together: everyone who left ÷ how many people those stores usually have, scaled to `full` days.
  function together(L, full) {
    const avg = L.reduce((t, s) => t + s.avg, 0); if (!avg) return null;
    const left = L.reduce((t, s) => t + s.left, 0), days = L.reduce((t, s) => t + s.days * s.avg, 0) / avg;
    return { left, avg, days, rate: left / avg * full / days };
  }
  // one kind of store's numbers: { by, pace, days }, or null while they load
  function numbers(isCs) { if (isCs) { csStart(); return CS; } const x = bkResult(); return x ? { by: x.r.by, pace: full() ? x.r.pace : (AVG || {}).bk, days: x.r.days } : null; }
  // n: a node from org.js, for a card's Turnover line (dmcard.js). Each kind of store is held to its own average.
  function group(n) {
    if (!n.stores.length || !root.LMOrg) return null;
    const N = { true: null, false: null }; n.stores.forEach(s => { N[!!s.cs] = N[!!s.cs] || numbers(!!s.cs); });
    // Each kind over its own period. A card with both weighs them by how many people they have.
    const of = L => {
      const K = [true, false].filter(k => N[k]).map(k => { const M = N[k], x = together(L.filter(s => !!s.cs === k).map(s => M.by[s.num]).filter(Boolean), M.days); return x && Object.assign(x, { full: M.days, usual: M.pace ? M.pace * M.days : NaN }); }).filter(Boolean);
      const avg = K.reduce((t, x) => t + x.avg, 0), mean = f => K.reduce((t, x) => t + x[f] * x.avg, 0) / avg;
      return avg ? { left: K.reduce((t, x) => t + x.left, 0), avg, days: mean("days"), full: mean("full"), rate: mean("rate"), usual: mean("usual") } : null;
    };
    const s = of(n.stores); if (!s || !s.usual) return null;
    const tip = root.LMOrg.tipLines(n, g => { const x = of(g.stores); return x && x.left ? { v: x.rate, t: `${pct(x.rate)}, ${x.left} of about ${Math.round(x.avg)} left${wksOf(x.days) < wksOf(x.full) ? ` in ${wksOf(x.days)} weeks` : ""}` } : null; },
      [`${s.left} hourly ${s.left === 1 ? "person" : "people"} left. These stores usually have about ${Math.round(s.avg)}.`, stretched(s, s.full)], ["Left means no punches at any store for 6 weeks. Salaried managers aren't counted."]);
    const kind = !N.false ? "C-store" : !N.true ? "Burger King" : "fast food and C-store";
    return { grade: { ok: "good", warn: "medium", bad: "poor" }[tone1(s.rate, s.usual)], why: why(s.rate, s.usual, kind), note: `${pct(s.rate)} in ${over(s.full)}`, v: s.rate, tip };
  }
  if (root.addEventListener) {
    // An all-stores admin's browser keeps the saved numbers current whatever page it's on, so nobody else waits for an admin to open a store.
    let t = 0; root.addEventListener("leadmi-data", () => { B = null; clearTimeout(t); t = setTimeout(() => { if (!saver()) return; bkResult(); if (root.LMCStore && root.LMCStore.known()) cs(""); }, 3000); });
    root.addEventListener("leadmi-cs-sales", () => { run++; AVG = avgAsked = CS = null; csAsked = false; });   // C-store files were just loaded
    root.addEventListener("leadmi-scope", () => { run++; AVG = avgAsked = B = CS = null; csAsked = false; });   // someone else signed in, or their stores changed
  }
  root.LMTurnover = { calc, csPeople, csOpen, fixes, openPill, tone, tone1, pill, bk, cs, together, group, auto, clock: clockOf, lead, team: teamOf, hrs: hrsOf, who: whoOf, csWho };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMTurnover;
})(typeof window !== "undefined" ? window : globalThis);
