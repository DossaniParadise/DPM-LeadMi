/* The page a C-store GM sees. Made-up people. Run: node --test tests/gmview.test.js */
const test = require("node:test"), assert = require("node:assert");
const G = require("../gmview.js"), text = h => h.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
test("only a C-store's own login gets it", () => {
  assert.equal(G.on({ role: "manager", refId: "store_PQS05" }), true);
  assert.equal(G.on({ role: "manager", refId: "store_101" }), false, "a Burger King GM keeps the tabs");
  for (const role of ["coach", "director", "admin", "support", "viewer"]) assert.equal(G.on({ role, refId: "fm_a" }), false);
  assert.equal(G.on(null), false);
});
test("a week with a missing day shows no total, and no change without last year", () => {
  const w = { n: 1, t: 900, tgaps: 0, i: 5000, gaps: 0, tvs: -0.06, vs: null };
  assert.match(text(G.week(w, "Dec 14 to Dec 20")), /Transactions 900 6% less than the same week last year/);
  assert.doesNotMatch(text(G.week(w)), /5,000 \d+%/);
  assert.doesNotMatch(G.week(Object.assign({}, w, { gaps: 1 })), /Inside sales/);
  assert.match(G.week(Object.assign({}, w, { gaps: 1, tgaps: 2 })), /aren't all in yet/);
});
test("money orders sold and turnover show, small counts without a percent", () => {
  const w = { n: 1, t: 0, tgaps: 7, i: 5000, gaps: 0, vs: null, nom: 0, mc: 98, mcompared: 1, mnow: 98, mwas: 92 };
  assert.match(text(G.week(w)), /Money orders sold 98 7% more/);
  assert.match(text(G.week(Object.assign({}, w, { mwas: 3 }))), /98 3 the same week last year/);
  assert.doesNotMatch(G.week(Object.assign({}, w, { nom: 2 })), /Money orders/);
  const h = text(G.turnover({ turnover: { left: 3, avg: 10, days: 133, rate: 0.3, quick: 1 }, pace: 0.0015 }));
  assert.match(h, /Over 19 weeks 30% 3 hourly people left, of about 10. 1 left within a month of starting Average for our C-stores: 20%/);
  assert.match(G.turnover(null), /Not enough punches/);
});
test("punches to fix: none, some, and not loaded are told apart; names are escaped", () => {
  assert.match(G.fix(null), /No clock times loaded/); assert.match(G.fix({ open: [] }), /No missing clock times/);
  const h = G.fix({ open: Array.from({ length: 10 }, () => ({ name: "<b>Pat", when: "Dec 1", what: "in at 2:00 PM, no clock-out" })) });
  assert.match(h, /10 missing clock times/); assert.match(h, /Show 2 more/); assert.doesNotMatch(h, /<b><b>Pat/);
});
test("the team by job, with time with us", () => {
  const h = text(G.team([{ job: "Shift Manager", list: [{ f: "Pat", l: "Doe", n: "2024-01-01" }, { f: "Al", l: "Roe", n: "" }] }], []));
  assert.match(h, /Your team: 2 people Shift Managers Al Roe Pat Doe/);
  assert.equal(G.since("2026-12-01", Date.parse("2026-12-20")), "New"); assert.equal(G.since("2025-10-01", Date.parse("2026-12-20")), "1 year");
  assert.match(text(G.team([], [{ name: "Pat Doe", title: "GM" }])), /Pat Doe GM/);
});
