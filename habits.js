/* LeadMi: how well each store clocks in and out. One small badge that says more the further you zoom in:
     a District Manager                    good, medium or poor on their card, with which stores on hover (dmcard.js)
     a store's card                        "Team punches: poor", with the reasons on hover
     an opened store                       the same badge, and a list of who and why
     a person                              "5 of 12 not clocked"

   The grade goes by the latest 6 full weeks, Monday to Sunday, once there are 4 weeks and 20 shifts to go by, so a few bad punches never make an alert.
   New files are loaded on Mondays: a good latest week (10 shifts or more) brings a store back to good, so a fix shows right away.

   A shift counts against a store when nobody really clocked it:
     missed   no clock-in or no clock-out. Burger Kings: RTI marks it "No Punch". C-stores: the punch is still open in Paycom.
     edited   a manager typed the time in (Burger Kings only, RTI's "Administrative")
     typed    hours with no clock times (C-stores only)
     auto     the clock times look auto-filled (autofill.js)
   "Import Failed" in RTI is the system's fault, so it doesn't count.
   Poor is 15% of shifts or more, fair is 5% or more, good is less.

   Burger Kings: from LM.punches, already loaded. C-stores: turnover.js works it out while it has the punches open and saves it with the store's
   turnover numbers, so neither adds a database read. District Managers, Directors and admins see it, like "Not clocking in" (clockin.js). */
(function (root) {
  "use strict";
  const DAYS = 49, WEEKS = 4, MIN = 20, WEEK_MIN = 10, POOR = 0.15, FAIR = 0.05, KINDS = ["missed", "edited", "typed", "auto"];
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const add = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const day = iso => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const pct = v => Math.round(v * 100) + "%";

  /* shifts: [{ store, who, name, date, kind }], kind one of KINDS or "" for a real clock-in and clock-out.
     Only the latest 6 full weeks between from and to count.
     -> { store: { from, to, of, bad, missed, edited, typed, auto, weeks: how many have shifts, people: [{ who, name, of, bad, missed, week, ... }],
        week: the same counts for the latest full week, with its dates, before: [{ from, to, of, bad }] for the weeks before it } }, people with none left out, worst first. */
  function tally(shifts, from, to) {
    const out = {}, zero = () => ({ of: 0, bad: 0, missed: 0, edited: 0, typed: 0, auto: 0 }), W = root.LMShiftLead && from && to ? root.LMShiftLead.weeks(from, to) : [], w = W[0]; if (!w) return out; from = W[W.length - 1].from; to = w.to;
    shifts.forEach(x => {
      if (x.date < from || x.date > to) return;
      const s = out[x.store] || (out[x.store] = Object.assign({ from, to, by: {}, week: Object.assign({}, w, zero()), before: W.slice(1).map(x => ({ from: x.from, to: x.to, of: 0, bad: 0 })) }, zero()));
      const p = s.by[x.who] || (s.by[x.who] = Object.assign({ who: x.who, name: x.name, week: zero() }, zero()));
      const last = x.date >= w.from, old = s.before.find(y => x.date >= y.from && x.date <= y.to); if (old) { old.of++; if (x.kind) old.bad++; }
      [s, p].concat(last ? [s.week, p.week] : []).forEach(o => { o.of++; if (x.kind) { o.bad++; o[x.kind]++; } });
    });
    Object.values(out).forEach(s => { s.weeks = [s.week].concat(s.before).filter(y => y.of).length; s.people = Object.values(s.by).filter(p => p.bad).sort((a, b) => b.bad - a.bad || a.name.localeCompare(b.name)); delete s.by; });
    return out;
  }
  const fixed = s => s.bad / s.of >= FAIR && s.week.of >= WEEK_MIN && s.week.bad / s.week.of < FAIR;   // was a problem, and the latest week is good
  function grade(s) {
    if (!s || !s.week || s.of < MIN || !(s.weeks >= WEEKS)) return "";
    const r = s.bad / s.of; return r < FAIR || fixed(s) ? "good" : r >= POOR ? "poor" : "fair";
  }
  const adjKind = adj => /no punch/i.test(adj || "") ? "missed" : /administrative/i.test(adj || "") ? "edited" : "";
  // Burger King punches (LM.punches). auto(empId): what autofill.js found for that person, or null.
  function bkFind(punches, numOf, auto) {
    let lo = "", to = ""; punches.forEach(p => { if (p.date > to) to = p.date; }); if (!to) return {};
    const since = add(to, 1 - DAYS), L = punches.filter(p => p.date >= since); L.forEach(p => { if (!lo || p.date < lo) lo = p.date; });
    return tally(L.map(p => {
      const r = auto(p.empId), t = p.inAt || "", at = +t.slice(11, 13) * 60 + +t.slice(14, 16);
      return { store: numOf(p.store), who: p.empId, date: p.date, name: ((p.last || "") + ", " + (p.first || "")).trim(), kind: adjKind(p.adj) || (r && r.at === at ? "auto" : "") };
    }), lo, to);
  }
  /* C-store punch records (sales.js, csPunchDocs), with what turnover.js and autofill.js found in them.
     The report's last day `to` is left out, because people were still on shift when it was run. */
  function csFind(docs, to, open, auto) {
    const from = add(to, -DAYS), L = [], at = {};   // a few days more than 6 weeks, so 6 full ones fit
    Object.values(auto || {}).forEach(a => a.people.forEach(p => { at[p.name] = p.at; }));   // null for someone whose hours have no clock times
    docs.forEach(d => Object.entries((d && d.punches) || {}).forEach(([md, s]) => {
      const date = d.year + "-" + md; if (!s || date < from || date >= to) return;
      s.split(";").forEach(x => { const [k, a, , , role] = x.split(","), name = (d.people || {})[k] || ""; if (role === "M") return;   // above the store
        L.push({ store: d.store, who: k, name, date, kind: a === "" ? "typed" : at[name] === +a ? "auto" : "" }); });
    }));
    Object.entries(open || {}).forEach(([store, list]) => list.forEach(x => { const same = L.find(y => y.name === x.name); L.push({ store, who: same ? same.who : x.name, name: x.name, date: x.date, kind: "missed" }); }));
    return tally(L, from, add(to, -1));
  }

  /* ---------- the app's data ---------- */
  const canSee = () => !!(root.LMClock && root.LMClock.canSee());
  let memo = {};
  function bk(num) {
    const L = (root.LM || {}).punches, F = root.LeadMiStaffing; if (!L || !L.length || !F) return null;
    if (memo.L !== L) memo = { L, by: bkFind(L, F.fmNumOf, id => root.LMAuto ? root.LMAuto.bkCheck(id) : null) };
    return memo.by[num] || null;
  }
  const isCs = num => /^[A-Z]/.test(String(num));
  const get = num => !canSee() ? null : isCs(num) ? (root.LMTurnover ? root.LMTurnover.clock(num) : null) : bk(num);
  const gradeOf = num => grade(get(num));
  const TONE = { poor: "bad", fair: "warn", good: "ok" };
  const badge = (text, tone, tip, v) => `<span class="pill ${tone} tmtip lm-habit"${v == null ? "" : ` data-rank="habit" data-rankv="${v}"`} style="text-decoration:none" tabindex="0" data-tip="${esc(tip)}">${text}</span>`;
  const WORDS = { missed: n => `${n} missed a clock-in or clock-out`, edited: n => `${n} typed in by a manager`, typed: n => `${n} with hours but no clock times`, auto: n => `${n} look${n === 1 ? "s" : ""} auto-filled` };
  const reasons = o => KINDS.filter(k => o[k]).map(k => WORDS[k](o[k]));
  const WHO = "Everyone's shifts at the store count, managers too.";
  const RULE = `Poor is ${pct(POOR)} of shifts or more. Good is under ${pct(FAIR)}.`;
  const sum = s => s.bad ? `${s.bad} of ${s.of} shifts (${pct(s.bad / s.of)}) weren't really clocked, ${day(s.from)} to ${day(s.to)}` : `All ${s.of} shifts were clocked, ${day(s.from)} to ${day(s.to)}`;

  // each week's share, on hover
  const past = s => { const L = [s.week].concat(s.before).filter(w => w.of); return L.length > 1 && s.bad ? `By week, latest first: ${L.map(w => pct(w.bad / w.of)).join(", ")}.` : ""; };
  // one store
  function pill(num, opened) {
    const s = get(num), g = grade(s); if (!g) return "";
    return badge(`Team punches: ${g}`, TONE[g], [sum(s) + (s.bad ? ":" : ".")].concat(reasons(s).map(x => "• " + x), past(s), WHO, RULE, g !== "good" ? "One good week brings it back to good." : fixed(s) ? "The latest week was good, so the store is back to good." : "", s.bad && !opened ? "Open the store to see who." : "").filter(Boolean).join("\n"), s.of ? s.bad / s.of : null);
  }
  // one store's Team punches line on its card (dmcard.js): the same badge without the label
  const bare = num => root.LMOrg.bare(pill(num), "Team punches: ");
  // several stores together (a node from org.js), for a card's Team punches line (dmcard.js)
  function group(n) {
    if (!canSee() || !root.LMOrg) return null;
    const of = (L, g) => L.filter(s => gradeOf(s.num) === g).length, all = n.stores.filter(s => gradeOf(s.num)).length; if (!all) return null;
    const poor = of(n.stores, "poor"), fair = of(n.stores, "fair"), hits = poor || fair, g = poor ? "poor" : "fair";
    if (!hits) return { grade: "good", tip: "Every store with punches clocks in and out well." };
    return { grade: poor ? root.LMDmCard.byStores(poor, all) : "medium", note: `${hits} of ${all} miss ${poor ? "a lot" : "some"}`, v: hits / all,
      why: `${poor ? root.LMDmCard.why(poor, all, "poor team punches") : `Medium: ${fair} of ${all} stores ${fair === 1 ? "has" : "have"} fair team punches.`}\n${poor ? `${pct(POOR)} of shifts or more` : `${pct(FAIR)} to ${pct(POOR)} of shifts`} were missed, typed in by a manager or auto-filled. Managers' shifts count too.`, tip: root.LMOrg.tipLines(n, x => {
      const k = of(x.stores, g); if (!k) return null; if (n.kind !== "dm") return { v: k, t: root.LMOrg.nums(x.stores.filter(s => gradeOf(s.num) === g)) };
      const s = get(x.stores[0].num); return { v: s.bad / s.of, t: `${s.bad} of ${s.of} shifts` };
    }) };
  }
  const nice = name => { const [l, f] = String(name).split(","), n = `${(f || "").trim()} ${l}`.trim(); return root.cleanName ? root.cleanName(n) : n; };
  // the opened store: who, how often and why
  let shown = false;
  function panel(num) {
    const s = get(num); if (!grade(s) || !s.bad) return "";
    return `<details class="stf-sec lm-habits"${shown ? " open" : ""}><summary>Team punches: ${esc(sum(s))}</summary><div class="why">${esc([reasons(s).join(" · "), past(s)].filter(Boolean).join(" · "))}</div>
      ${s.people.map(p => `<div class="r"><b>${esc(nice(p.name))}</b><span class="n">${p.bad} of ${p.of} shifts, ${p.week.of ? `${p.week.bad} of ${p.week.of} in the latest week` : "none in the latest week"}</span><span class="w">${esc(reasons(p).join(", "))}</span></div>`).join("")}</details>`;
  }
  // one person's tile. Auto-filled times have a tag of their own (autofill.js), so they aren't counted here. One clean week clears it.
  function personPill(p) {
    const n = p ? p.missed + p.edited : 0; if (n < 3 || p.of < WEEK_MIN || n / p.of < POOR || (p.week.of && !(p.week.missed + p.week.edited))) return "";
    return badge(`${n} of ${p.of} not clocked`, "warn", `Of their ${p.of} shifts at this store in the last 6 weeks:\n${reasons(Object.assign({}, p, { typed: 0, auto: 0 })).map(x => "• " + x).join("\n")}`);
  }
  const bkPerson = (num, eid) => { const s = get(num); return s ? personPill(s.people.find(p => p.who === eid)) : ""; };
  const words = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z ]/g, "").trim().split(/\s+/);
  const csPerson = (num, last, first) => { const s = get(num); return s ? personPill(s.people.find(p => { const [l, f] = p.name.split(","); return words(l).join(" ") === words(last).join(" ") && words(f)[0] === words(first)[0]; })) : ""; };
  if (root.document) {
    const st = root.document.createElement("style");
    st.textContent = `.lm-habits summary{cursor:pointer;font-weight:700;font-size:.84rem} .lm-habits .why{color:var(--muted,#64748b);font-size:.8rem;margin:6px 0}
      .lm-habits .r{display:flex;flex-wrap:wrap;gap:2px 10px;padding:6px 0;border-top:1px solid var(--line,#dee1e8);font-size:.84rem} .lm-habits .n{font-variant-numeric:tabular-nums} .lm-habits .w{margin-left:auto;color:var(--muted,#64748b)}
      @media (max-width:700px){.lm-habits .w{margin-left:0;flex-basis:100%}}`;
    root.document.head.appendChild(st);
    root.document.addEventListener("toggle", e => { if (e.target.classList && e.target.classList.contains("lm-habits")) shown = e.target.open; }, true);   // stays open when the page redraws
    ["leadmi-data", "leadmi-scope"].forEach(ev => root.addEventListener(ev, () => { memo = {}; }));
  }
  root.LMHabits = { DAYS, tally, grade, gradeOf, bkFind, csFind, pill, bare, group, panel, bkPerson, csPerson };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMHabits;
})(typeof window !== "undefined" ? window : globalThis);
