/* Stepping the Sales tab through weeks, and a week beside past years. Made-up numbers. Run: node --test tests/saleswhen.test.js */
const test = require("node:test"), assert = require("node:assert");
const W = require("../saleswhen.js"), C = require("../cstore-sales.js");
const none = () => "", at = D => iso => D[iso] || 0, fill = (D, mon, v) => { for (let k = 0; k < 7; k++) D[W.add(mon, k)] = v; return D; };

test("steps by a week and a year, Sunday to Sunday", () => {
  assert.deepEqual(W.steps("2026-12-20", "2023-12-31", "2026-12-20"), { backYear: "2025-12-21", back: "2026-12-13", next: "2026-12-27", nextYear: "2027-12-19" });
  assert.equal(W.weekOf("2026-12-26"), "2026-12-20"); assert.equal(W.weekOf("2026-12-20"), "2026-12-20");
});
test("stops where the loaded sales start, and a year ahead", () => {
  assert.deepEqual(W.steps("2024-01-07", "2024-01-02", "2026-12-20"), { backYear: "", back: "2023-12-31", next: "2024-01-14", nextYear: "2025-01-05" });
  assert.equal(W.steps("2023-12-31", "2024-01-02", "2026-12-20").back, "");
  const far = W.steps("2027-12-19", "2023-12-31", "2026-12-20"); assert.deepEqual([far.next, far.nextYear, far.back], ["", "", "2027-12-12"]);
  assert.equal(W.steps("2026-12-27", "2023-12-31", "2026-12-20").nextYear, "2027-12-19", "the year button stops at the end");
  assert.equal(W.steps("2026-12-20", "", "2026-12-20").back, "", "nothing loaded, nowhere to go back to");
});
test("the week and how far away it is, in words", () => {
  assert.deepEqual(["2026-12-14", "2026-11-30", "2026-12-28"].map(W.span), ["Dec 14 – 20, 2026", "Nov 30 – Dec 6, 2026", "Dec 28, 2026 – Jan 3, 2027"]);
  assert.deepEqual([0, -1, 1, -2, 5, -52, 52, -104].map(W.away), ["This week", "Last week", "Next week", "2 weeks ago", "5 weeks ahead", "1 year ago", "1 year ahead", "2 years ago"]);
});
test("a week to come is blank, with last year and two years ago filled in", () => {
  const w = W.compare(at(fill(fill({}, "2026-01-05", 100), "2025-01-06", 90)), "2027-01-04", none);
  assert.deepEqual([w.v, w.l, w.l2, W.change(w)], [0, 700, 630, null]);
});
test("the change skips missing days and holidays on either side; totals keep them", () => {
  const D = fill(fill({}, "2026-12-14", 110), "2025-12-15", 100); delete D["2026-12-20"]; D["2025-12-16"] = 10;
  const w = W.compare(at(D), "2026-12-14", iso => iso === "2025-12-16" ? "Holiday" : "");
  assert.deepEqual([w.v, w.l, w.cmp, w.cmpL], [660, 610, 550, 500]); assert.equal(Math.round(W.change(w) * 100), 10);
});
test("a store with no last year adds to sales but not to the change", () => {
  const a = W.compare(at(fill(fill({}, "2026-12-14", 120), "2025-12-15", 100)), "2026-12-14", none), b = W.compare(at(fill({}, "2026-12-14", 500)), "2026-12-14", none), t = W.sum([a, b]);
  assert.deepEqual([t.v, t.l, t.n, t.compared, t.nl, t.nl2, Math.round(W.change(t) * 100), t.days[0].v], [4340, 700, 2, 1, 1, 0, 20, 620]);
  assert.deepEqual([W.sum([]).n, W.change(W.sum([]))], [0, null]);
});
test("a C-store week still going is compared over the days loaded so far", () => {
  const day = i => ({ i, t: i / 10, s: "" }), D = { A: {} };
  for (let k = 0; k < 7; k++) { D.A[W.add("2025-12-22", k)] = day(100); if (k < 2) D.A[W.add("2026-12-21", k)] = day(150); }
  const t = C.together(D, ["A"], "2026-12-21", 2);
  assert.deepEqual([t.gaps, t.i, t.now, t.was, t.vs, t.tvs], [0, 300, 300, 200, 0.5, 0.5]);
  assert.equal(C.together(D, ["A"], "2026-12-21").vs, null, "a full week needs all seven days");
});

test("C-stores switch between a week and a month, each opening on what's on screen", () => {
  const was = globalThis.document; globalThis.document = { getElementById: () => true };
  const go = (step, h) => { const m = h.match(new RegExp(`data-step="${step}"(?: data-unit="(\\w+)")? data-when="([^"]*)"`)); W.click({ target: { closest: () => ({ dataset: { step, unit: m[1], when: m[2] } }) } }); return [W.week(), W.month()]; };
  const bar = () => W.traffic("2025-06-22", "2026-12-20", "2026-12-29");
  try {
    W.set(null); assert.deepEqual(go("month", bar()), [null, "2026-12-01"]); assert.match(bar(), /December 2026/); assert.match(bar(), /data-step="next"[^>]* disabled/, "no month after the newest");
    assert.deepEqual(go("back", bar()), [null, "2026-11-01"]); assert.deepEqual(go("week", bar()), ["2026-11-22", null], "a month's last full week");
    assert.deepEqual(go("month", bar()), ["2026-11-22", "2026-11-01"]); assert.deepEqual(go("backYear", bar()), ["2026-11-22", "2025-11-01"]);
    assert.deepEqual(go("nextYear", bar()), ["2026-11-22", "2026-11-01"]); assert.deepEqual(go("now", bar()), ["2026-11-22", "2026-12-01"]); assert.deepEqual(go("week", bar()), [null, null], "the latest week again");
    W.set(null, "2025-06-01"); assert.match(bar(), /data-step="back"[^>]* disabled/, "nothing older loaded");
    W.set("2027-03-07"); assert.deepEqual(go("month", bar()), ["2027-03-07", "2026-12-01"], "a week to come opens the newest month");
  } finally { W.set(null); globalThis.document = was; }
});
