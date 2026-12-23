/* LeadMi: how well each store clocks in and out. One small badge that says more the further you zoom in:
     a District Manager                    "Clock-ins: 3 poor", with which ones on hover (Directors: leaders.js)
     a store's card                        "Clock-ins: poor", with the reasons on hover
     an opened store                       the same badge, and a list of who and why
     a person                              "5 of 12 not clocked"

   A shift counts against a store when nobody really clocked it. In the latest 30 days:
     missed   no clock-in or no clock-out. Burger Kings: RTI marks it "No Punch". C-stores: the punch is still open in Paycom.
     edited   a manager typed the time in (Burger Kings only, RTI's "Administrative")
     typed    hours with no clock times (C-stores only)
     auto     the clock times look auto-filled (autofill.js)
   "Import Failed" in RTI is the system's fault, so it doesn't count.
   Poor is 15% of shifts or more, fair is 5% or more (or 5 open punches still to fix), good is less. Fewer than 10 shifts: no badge.

   Burger Kings: from LM.punches, already loaded. C-stores: turnover.js works it out while it has the punches open and saves it with the store's
   turnover numbers, so neither adds a database read. District Managers, Directors and admins see it, like "Not clocking in" (clockin.js). */
(function (root) {
  "use strict";
  const DAYS = 30, MIN = 10, POOR = 0.15, FAIR = 0.05, OPEN = 5, KINDS = ["missed", "edited", "typed", "auto"];
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const add = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const day = iso => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const pct = v => Math.round(v * 100) + "%";

  /* shifts: [{ store, who, name, date, kind }], kind one of KINDS or "" for a real clock-in and clock-out.
     -> { store: { from, to, of, bad, missed, edited, typed, auto, people: [{ who, name, of, bad, missed, ... }] } }, people with none left out, worst first. */
  function tally(shifts, from, to) {
    const out = {}, zero = () => ({ of: 0, bad: 0, missed: 0, edited: 0, typed: 0, auto: 0 });
    shifts.forEach(x => {
      const s = out[x.store] || (out[x.store] = Object.assign({ from, to, by: {} }, zero()));
      const p = s.by[x.who] || (s.by[x.who] = Object.assign({ who: x.who, name: x.name }, zero()));
      [s, p].forEach(o => { o.of++; if (x.kind) { o.bad++; o[x.kind]++; } });
    });
    Object.values(out).forEach(s => { s.people = Object.values(s.by).filter(p => p.bad).sort((a, b) => b.bad - a.bad || a.name.localeCompare(b.name)); delete s.by; });
    return out;
  }
  // open: punches still to be fixed, which only C-stores have
  function grade(s, open) {
    if (!s || s.of < MIN) return "";
    const r = s.bad / s.of; return r >= POOR ? "poor" : r >= FAIR || (open && s.missed >= OPEN) ? "fair" : "good";
  }
  const adjKind = adj => /no punch/i.test(adj || "") ? "missed" : /administrative/i.test(adj || "") ? "edited" : "";
  // Burger King punches (LM.punches). auto(empId): what autofill.js found for that person, or null.
  function bkFind(punches, numOf, auto) {
    let lo = "", to = ""; punches.forEach(p => { if (p.date > to) to = p.date; }); if (!to) return {};
    const since = add(to, 1 - DAYS), L = punches.filter(p => p.date >= since); L.forEach(p => { if (!lo || p.date < lo) lo = p.date; });
    return tally(L.map(p => {
      const r = auto(p.empId), t = p.inAt || "", at = +t.slice(11, 13) * 60 + +t.slice(14, 16);
      return { store: numOf(p.store), who: p.empId, name: ((p.last || "") + ", " + (p.first || "")).trim(), kind: adjKind(p.adj) || (r && r.at === at ? "auto" : "") };
    }), lo, to);
  }
  /* C-store punch records (sales.js, csPunchDocs), with what turnover.js and autofill.js found in them.
     The report's last day `to` is left out, because people were still on shift when it was run. */
  function csFind(docs, to, open, auto) {
    const from = add(to, -DAYS), L = [], at = {};
    Object.values(auto || {}).forEach(a => a.people.forEach(p => { at[p.name] = p.at; }));   // null for someone whose hours have no clock times
    docs.forEach(d => Object.entries((d && d.punches) || {}).forEach(([md, s]) => {
      const date = d.year + "-" + md; if (!s || date < from || date >= to) return;
      s.split(";").forEach(x => { const [k, a, , , role] = x.split(","), name = (d.people || {})[k] || ""; if (role === "M") return;   // above the store
        L.push({ store: d.store, who: k, name, kind: a === "" ? "typed" : at[name] === +a ? "auto" : "" }); });
    }));
    Object.entries(open || {}).forEach(([store, list]) => list.forEach(x => { const same = L.find(y => y.name === x.name); L.push({ store, who: same ? same.who : x.name, name: x.name, kind: "missed" }); }));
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
  const gradeOf = num => grade(get(num), isCs(num));
  const TONE = { poor: "bad", fair: "warn", good: "ok" };
  const badge = (text, tone, tip) => `<span class="pill ${tone} tmtip lm-habit" style="text-decoration:none" tabindex="0" data-tip="${esc(tip)}">${text}</span>`;
  const WORDS = { missed: n => `${n} missed a clock-in or clock-out`, edited: n => `${n} typed in by a manager`, typed: n => `${n} with hours but no clock times`, auto: n => `${n} look${n === 1 ? "s" : ""} auto-filled` };
  const reasons = o => KINDS.filter(k => o[k]).map(k => WORDS[k](o[k]));
  const RULE = `Poor is ${pct(POOR)} of shifts or more. Good is under ${pct(FAIR)}.`;
  const sum = s => s.bad ? `${s.bad} of ${s.of} shifts (${pct(s.bad / s.of)}) weren't really clocked, ${day(s.from)} to ${day(s.to)}` : `All ${s.of} shifts were clocked, ${day(s.from)} to ${day(s.to)}`;

  // one store
  function pill(num, opened) {
    const s = get(num), g = grade(s, isCs(num)); if (!g) return "";
    return badge(`Clock-ins: ${g}`, TONE[g], [sum(s) + (s.bad ? ":" : ".")].concat(reasons(s).map(x => "• " + x), RULE, s.bad && !opened ? "Open the store to see who." : "").filter(Boolean).join("\n"));
  }
  // a District Manager, a Director or the company (a node from org.js): how many stores are poor, or fair when none are
  function groupPill(n) {
    if (!canSee() || !root.LMOrg) return "";
    const count = (L, g) => L.filter(s => gradeOf(s.num) === g).length, all = n.stores.filter(s => gradeOf(s.num)).length; if (!all) return "";
    const g = count(n.stores, "poor") ? "poor" : count(n.stores, "fair") ? "fair" : "good";
    if (g === "good") return badge("Clock-ins: good", "ok", `Every store with punches clocks in and out well.\n${RULE}`);
    const one = n.kind === "dm";
    return badge(`Clock-ins: ${count(n.stores, g)} ${g}`, TONE[g], root.LMOrg.tipLines(n, x => {
      const c = count(x.stores, g); if (!c) return null;
      if (!one) return { v: c, t: `${c} store${c === 1 ? "" : "s"}` };
      const s = get(x.stores[0].num); return { v: s.bad / s.of, t: `${s.bad} of ${s.of} shifts` };
    }, one ? `Stores with ${g} clock-ins, by shifts that weren't really clocked:` : `Stores with ${g} clock-ins:`, RULE));
  }
  const nice = name => { const [l, f] = String(name).split(","), n = `${(f || "").trim()} ${l}`.trim(); return root.cleanName ? root.cleanName(n) : n; };
  // the opened store: who, how often and why
  let shown = false;
  function panel(num) {
    const s = get(num); if (!grade(s, isCs(num)) || !s.bad) return "";
    return `<details class="stf-sec lm-habits"${shown ? " open" : ""}><summary>Clock-ins: ${esc(sum(s))}</summary><div class="why">${reasons(s).map(esc).join(" · ")}</div>
      ${s.people.map(p => `<div class="r"><b>${esc(nice(p.name))}</b><span class="n">${p.bad} of ${p.of}</span><span class="w">${esc(reasons(p).join(", "))}</span></div>`).join("")}</details>`;
  }
  // one person's tile. Auto-filled times have a tag of their own (autofill.js), so they aren't counted here.
  function personPill(p) {
    const n = p ? p.missed + p.edited : 0; if (n < 3 || n / p.of < POOR) return "";
    return badge(`${n} of ${p.of} not clocked`, "warn", `Of their last ${p.of} shifts at this store:\n${reasons(Object.assign({}, p, { typed: 0, auto: 0 })).map(x => "• " + x).join("\n")}`);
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
  root.LMHabits = { tally, grade, gradeOf, bkFind, csFind, pill, groupPill, panel, bkPerson, csPerson };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMHabits;
})(typeof window !== "undefined" ? window : globalThis);
