/* LeadMi: the rows on a Director's card and the company's card. They say how the District Managers are doing, not what each store needs:
   an alert goes up one level only, so open seats, hiring, at risk, promotions and "closer to home" stop at the District Manager who can fix them.

   They're drawn like a District Manager's rows (dmcard.js), so every card on a page reads the same way.

   A District Manager counts when it's a pattern, not one store:
     Poor clock-ins, GM seats open, No manager on shift, Uneven experience   2 or more of their stores, and at least a quarter of them
     High turnover    their stores together lose clearly more people than our usual (the same rule as a store's red turnover badge, turnover.js)
     Short-staffed    their stores need 3 or more people each, on average
   Hovering names them. C-stores have no staffing goals and no GM seat rule yet, so only Burger Kings count for seats and staffing. */
(function (root) {
  "use strict";
  const MANY = 2, SHARE = 0.25, SHORT = 3, MAX = 8;
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // hits of the stores we can judge
  const several = (hits, of) => hits >= MANY && hits / of >= SHARE;

  /* stores: org.js stores ({ num, dm, do, cs }). read: { grade(num): "good"|"fair"|"poor"|"", turnover(stores): { high, rate } or null,
     uneven(num) and lead(num): true or false, seat(num): { gmOpen, short } or null }.
     -> { judged, flags: { clock, turn, lead, gm, hire, uneven } }, each a list of { dm, do, v, t }, worst first */
  function find(stores, read, noDm) {
    const by = {}, flags = { clock: [], turn: [], lead: [], gm: [], hire: [], uneven: [] }; let judged = 0;
    stores.forEach(s => { if (s.dm !== noDm) (by[s.do + "|" + s.dm] = by[s.do + "|" + s.dm] || []).push(s); });
    Object.values(by).forEach(L => {
      const add = (k, v, t) => flags[k].push({ dm: L[0].dm, do: L[0].do, v, t }), some = (k, hits, of) => { if (several(hits, of)) add(k, hits / of, `${hits} of ${of} stores`); };
      const graded = L.map(s => read.grade(s.num)).filter(Boolean), T = read.turnover(L), seats = L.map(s => read.seat(s.num)).filter(Boolean);
      if (graded.length || T || seats.length) judged++;
      some("clock", graded.filter(g => g === "poor").length, graded.length);
      if (T && T.high) add("turn", T.rate, `${Math.round(T.rate * 100)}%`);
      some("gm", seats.filter(x => x.gmOpen).length, seats.length);
      const short = seats.reduce((t, x) => t + x.short, 0); if (seats.length && short / seats.length >= SHORT) add("hire", short / seats.length, `${short} to hire at ${seats.length} store${seats.length === 1 ? "" : "s"}`);
      some("lead", L.filter(s => read.lead(s.num)).length, L.length);
      some("uneven", L.filter(s => read.uneven(s.num)).length, L.length);
    });
    Object.values(flags).forEach(F => F.sort((a, b) => b.v - a.v || a.dm.localeCompare(b.dm)));
    return { judged, flags };
  }
  // which row of the card, what it says after "2 DMs", its color, and the first line on hover
  const SAY = {
    clock: ["clock", "poor", "bad", "District Managers with poor clock-ins at several stores:"],
    turn: ["turn", "high", "bad", "District Managers whose stores lose clearly more people than our usual:"],
    lead: ["shifts", "short on managers", "bad", "District Managers with several stores that keep running a shift with no manager, or managers under their set hours:"],
    gm: ["seats", "without GMs", "bad", "District Managers with no GM at several stores:"],
    hire: ["hire", "short-staffed", "bad", `District Managers whose stores need ${SHORT} or more people each, on average:`],
    uneven: ["shifts", "uneven", "warn", "District Managers with several stores where our longest-serving people mostly work one shift:"],
  };
  // n: a Director or the company (a node from org.js). bench(num): { gmOpen, short, uneven } for a Burger King, from Bench Plan. open: the opened card, a little bigger.
  function rows(n, bench, open) {
    const D = root.LMDmCard, O = root.LMOrg, T = root.LMTurnover, H = root.LMHabits, X = root.LMShift; if (!O || !D) return "";
    const cs = new Set(n.stores.filter(s => s.cs).map(s => s.num)), seat = num => !cs.has(num) && bench ? bench(num) : null;
    const { judged, flags } = find(n.stores, { grade: num => H ? H.gradeOf(num) : "", turnover: L => T ? T.high(L) : null, seat,
      lead: num => !!(root.LMShiftLead && root.LMShiftLead.isFlagged(num)),
      uneven: num => cs.has(num) ? !!(T && X && T.shift(num)) : !!(seat(num) || {}).uneven }, O.NODM);
    if (!judged) return "";
    const R = {};
    Object.entries(SAY).filter(([k]) => flags[k].length).forEach(([k, [row, text, tone, head]]) => { const F = flags[k];
      const lines = F.slice(0, MAX).map(f => `• ${f.dm}${n.kind === "all" && f.do !== O.NODO ? ` (${f.do})` : ""}: ${f.t}`);
      (R[row] = R[row] || []).push({ text: `${F.length} DM${F.length === 1 ? "" : "s"} ${text}`, tone, tip: [head].concat(lines, F.length > MAX ? [`• and ${F.length - MAX} more`] : [], "Open their card to see which stores.").join("\n") }); });
    return D.html(R, [], open) || D.fine("DMs on track", "No District Manager stands out for clock-ins, turnover, manager coverage, open GM seats, staffing or uneven experience.", open);
  }
  root.LMLeaders = { find, rows };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMLeaders;
})(typeof window !== "undefined" ? window : globalThis);
