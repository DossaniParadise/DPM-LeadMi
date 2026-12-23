/* LeadMi: people whose clock times look filled in by the payroll system instead of punched.
   HR can have Paycom put in the same shift every day for certain people. Those hours may be right, but the times aren't real clock-ins.

   Someone is flagged on their latest 6 weeks, with 8 shifts or more, when at least 9 in 10 either
     - start at the same exact minute AND begin and end on a quarter hour ("clock"). Someone punctual still clocks out at 4:02 or 4:07,
       and someone whose times are rounded still starts at different times, so neither is flagged, or
     - have hours but no clock times at all ("typed", C-stores only).
   It's a guess from the pattern, so the wording is always "look".

   C-stores: turnover.js finds them while it has the punches open, and saves them with each store's turnover numbers, so this adds no reads.
   Burger Kings: worked out from LM.punches, which is already loaded.
   District Managers, Directors and admins see it, like "Not clocking in" (clockin.js). */
(function (root) {
  "use strict";
  const DAYS = 42, MIN = 8, SHARE = 0.9;
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const add = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const day = iso => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const clock = m => `${Math.floor(m / 60) % 12 || 12}:${String(m % 60).padStart(2, "0")} ${m % 1440 < 720 ? "AM" : "PM"}`;

  /* One person's shifts: [{ date, a, b }], a and b in minutes after midnight, null when there's no clock time.
     Returns null, or { kind, at, n, of, from, to }: n of their shifts fit the pattern; at is the start minute. */
  function check(shifts) {
    const of = shifts.length; if (of < MIN) return null;
    const dates = shifts.map(s => s.date).sort(), out = (kind, n, at) => ({ kind, at, n, of, from: dates[0], to: dates[of - 1] });
    const typed = shifts.filter(s => s.a == null).length; if (typed >= SHARE * of) return out("typed", typed, null);
    const c = {}; shifts.forEach(s => { if (s.a != null && s.b != null && s.a % 15 === 0 && s.b % 15 === 0) c[s.a] = (c[s.a] || 0) + 1; });
    const top = Object.entries(c).sort((x, y) => y[1] - x[1])[0];
    return top && top[1] >= SHARE * of ? out("clock", top[1], +top[0]) : null;
  }
  /* C-store punch records (sales.js, csPunchDocs) up to the day `to`
     -> { store: { share, people: [{ name, kind, at, n, of, from, to }] } }, each person at the store where they worked the most hours.
     share: how much of the store's hours came from flagged people. */
  function csFind(docs, to) {
    const since = add(to, 1 - DAYS), who = {}, names = {}, hours = {}, out = {};
    docs.forEach(d => { if (!d) return; Object.assign(names, d.people); Object.entries(d.punches || {}).forEach(([md, s]) => {
      const date = d.year + "-" + md; if (!s || date < since || date > to) return;
      s.split(";").forEach(x => {
        const [k, a, b, h, role] = x.split(","); if (role === "M") return;   // above the store
        const w = who[k] || (who[k] = { L: [], at: {} }), n = +h || 0;
        w.L.push({ date, a: a === "" ? null : +a, b: b === "" ? null : +b }); w.at[d.store] = (w.at[d.store] || 0) + n; hours[d.store] = (hours[d.store] || 0) + n;
      });
    }); });
    const flagged = {};
    Object.entries(who).forEach(([k, w]) => {
      const r = check(w.L); if (!r) return;
      const store = Object.entries(w.at).sort((x, y) => y[1] - x[1])[0][0];
      (out[store] = out[store] || { share: 0, people: [] }).people.push(Object.assign({ name: names[k] || "" }, r));
      Object.entries(w.at).forEach(([s, h]) => { flagged[s] = (flagged[s] || 0) + h; });
    });
    Object.entries(out).forEach(([s, o]) => { o.share = hours[s] ? Math.round(flagged[s] / hours[s] * 100) / 100 : 0; o.people.sort((x, y) => x.name.localeCompare(y.name)); });
    return out;
  }
  const what = r => r.kind === "typed" ? `${r.n} of ${r.of} shifts have hours but no clock times` : `${r.n} of ${r.of} shifts start at exactly ${clock(r.at)}`;
  const WHY = "HR can have the payroll system fill these in, so they may not be real clock-ins. Ask HR.";
  const canSee = () => !!(root.LMClock && root.LMClock.canSee());
  const tag = (text, tip) => `<span class="pill warn tmtip lm-auto" style="text-decoration:none" tabindex="0" data-tip="${esc(tip)}">${text}</span>`;
  const pill = r => r ? tag("Auto-filled?", `Clock times look auto-filled: ${what(r)}, ${day(r.from)} to ${day(r.to)}.\n${WHY}`) : "";

  /* ---------- C-stores ---------- */
  const saved = code => canSee() && root.LMTurnover ? root.LMTurnover.auto(code) : null;
  const words = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z ]/g, "").trim().split(/\s+/);
  // the pill on a person's card. Paycom's punches and the HR report can differ on a middle name, so the first word of the first name decides.
  function csPill(code, last, first) {
    const S = saved(code); if (!S) return "";
    return pill(S.people.find(p => { const [l, f] = p.name.split(","); return words(l).join(" ") === words(last).join(" ") && words(f)[0] === words(first)[0]; }));
  }
  // the pill on the store, only when half its hours or more look filled in
  function csStore(code) {
    const S = saved(code); if (!S || S.share < 0.5) return "";
    const nice = p => { const [l, f] = p.name.split(","), n = `${(f || "").trim()} ${l}`.trim(); return root.cleanName ? root.cleanName(n) : n; };
    return tag("Hours look auto-filled", [`${Math.round(S.share * 100)}% of this store's hours look auto-filled, not clocked:`].concat(S.people.map(p => `• ${nice(p)}: ${what(p)}`), WHY).join("\n"));
  }

  /* ---------- Burger Kings ---------- */
  let memo = {};
  function bkCheck(eid) {
    const L = (root.LM || {}).punches; if (!canSee() || !L || !L.length) return null;
    if (memo.L !== L) {
      const to = L.reduce((m, p) => p.date > m ? p.date : m, ""), since = add(to, 1 - DAYS), who = {}, min = t => +t.slice(11, 13) * 60 + +t.slice(14, 16);
      L.forEach(p => { if (p.date >= since && p.inAt && p.outAt) (who[p.empId] = who[p.empId] || []).push({ date: p.date, a: min(p.inAt), b: min(p.outAt) }); });
      memo = { L, by: Object.fromEntries(Object.entries(who).map(([k, x]) => [k, check(x)]).filter(x => x[1])) };
    }
    return memo.by[eid] || null;
  }
  const bkPill = eid => pill(bkCheck(eid));
  root.LMAuto = { check, csFind, pill, csPill, csStore, bkCheck, bkPill };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMAuto;
})(typeof window !== "undefined" ? window : globalThis);
