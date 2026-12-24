/* Who works days or nights, and how a store's gap splits. Made-up people. Run: node --test tests/shifts.test.js */
const test = require("node:test"), assert = require("node:assert");
const S = require("../shifts.js");
const D = n => new Date(Date.UTC(2026, 10, n)).toISOString().slice(0, 10);   // n = 1 is Nov 1
const at = (n, h, m) => D(n + Math.floor(h / 24)) + "T" + String(h % 24).padStart(2, "0") + ":" + String(m || 0).padStart(2, "0");
const shift = (empId, n, a, b, role, m) => ({ store: "1", date: D(n), empId, role: role || "Crew", inAt: at(n, a, m), outAt: at(n, b, m) });
const run = (e, days, a, b, role, m) => days.map(n => shift(e, n, a, b, role, m));
const wk = [2, 3, 4, 5, 6, 7], wk8 = [...wk, 8, 9], C = P => S.collect(P, x => x, null);

test("days, nights or both, by hours before and after 4 PM, and a night past midnight stays with its business day", () => {
  const c = C([...run("day", wk8, 8, 16), ...run("night", wk8, 17, 25), ...run("both", wk8, 12, 20), ...run("few", wk, 8, 16)]).by["1"].who;
  assert.deepEqual(["day", "night", "both", "few"].map(e => S.usual(c[e])), ["days", "nights", "both", ""]);
  assert.equal(c.night.d, 0); assert.equal(c.night.n, 8 * 480);
});
test("someone whose clock times look auto-filled gets no label", () => {
  const c = S.collect(run("x", wk, 8, 16), x => x, () => true); assert.equal(S.usual(c.by["1"].who.x), "");
});
test("the split always adds up to Bench Plan's gap", () => {
  for (let gap = 1; gap <= 8; gap++) for (let s = 0; s <= 1; s += 0.05) for (const d of [0, 0.3, 0.5, 0.9, 1]) {
    const x = S.split(10 + gap, s, [{ w: 10, d }], gap); assert.equal(x.d + x.n + x.either, gap); assert.ok(x.d >= 0 && x.n >= 0 && x.either >= 0 && x.either <= 1);
  }
});
test("5 short, nearly all nights; a tie is either; one person too close to call says nothing", () => {
  const x = S.split(16, 0.5, [{ w: 7, d: 1 }, { w: 4, d: 0 }], 5); assert.deepEqual([x.d, x.n, x.either], [1, 4, 0]); assert.equal(S.words(x), "4 for nights, 1 for days");
  assert.equal(S.words(S.split(15, 0.5, [{ w: 5, d: 1 }, { w: 5, d: 0 }], 5)), "2 for days, 2 for nights, 1 for either");
  assert.equal(S.words(S.split(11, 0.5, [{ w: 5, d: 1 }, { w: 5, d: 0 }], 1)), "");
  assert.equal(S.words(S.split(14, 0.5, [{ w: 3, d: 1 }, { w: 7, d: 0 }], 4)), "all for days");
});
test("a full store that's short on one shift says so, and an evenly full one doesn't", () => {
  assert.deepEqual(S.split(14, 0.5, [{ w: 5, d: 1 }, { w: 10, d: 0 }], -1).hidden, [2, 0]);
  assert.equal(S.split(14, 0.5, [{ w: 7, d: 1 }, { w: 7, d: 0 }], 0).hidden, null);
});
test("no split when most people's shifts are unknown, or the need is", () => {
  assert.equal(S.split(10, 0.5, [{ w: 2, d: 1 }, { w: 5, d: null }], 3), null); assert.equal(S.split(10, null, [], 3), null);
  assert.deepEqual((x => [x.d, x.n])(S.split(4, 0.5, [], 4)), [2, 2]);   // nobody there yet: hire by the need
});
test("need by shift: managers come out first, by what the company runs on each shift", () => {
  const hours = new Array(24).fill(0), open = new Array(24).fill(0); for (let h = 8; h < 24; h++) { hours[h] = 28; open[h] = 7; }
  const co = { crew: [25, 25], mgr: [2, 1], shift: [35, 35] };
  const n = S.dayNeed({ hours, open }, co, [90, 0]); assert.equal(n.tm.toFixed(6), "0.400000"); assert.equal(n.shift.toFixed(6), (22 / 78).toFixed(6));
  assert.equal(S.dayNeed(null, co, [0, 0]), null); assert.equal(S.dayNeed({ hours, open }, null, [0, 0]), null);
});
test("experience is lopsided only when it's far apart and both shifts have real hours", () => {
  const p = (name, h, s) => ({ name, h, x: h * s });
  assert.equal(S.lopsided([p("days", 100, 0.6), p("nights", 100, 0.1)], 40).lo.name, "nights");
  assert.equal(S.lopsided([p("days", 100, 0.6), p("nights", 100, 0.4)], 40), null); assert.equal(S.lopsided([p("days", 100, 0.6), p("nights", 20, 0)], 40), null);
});
test("longest-serving is the top quarter of a job, and a job with under 5 people has no cutoff", () => {
  assert.deepEqual(S.cutoffs({ tm: [40, 10, 20, 0, 30], shift: [50, 60, 70, 80] }), { tm: 30, shift: null });
  assert.deepEqual(S.cutoffs(null), { tm: null, shift: null });
});
test("Burger King: each job is held to its own cutoff, and nothing is said until the cutoffs are known", () => {
  const days = Array.from({ length: 30 }, (_, i) => i + 1), P = [], tm = [], shift = [];
  [["a", 8, 16, 20], ["b", 8, 16, 20], ["c", 17, 25, 14], ["d", 17, 25, 14]].forEach(([e, a, b, m]) => { P.push(...run(e, days, a, b)); tm.push({ eid: e, m }); });
  P.push(...run("s", days, 17, 25, "Mgmt Hrly")); shift.push({ eid: "s", m: 20 });
  global.LM = { punches: P }; const s = { num: "1", tm, shift }, of = cut => S.exper(s, p => p.m, cut);
  assert.equal(of(null), null);
  const r = of({ tm: 15, shift: 30 }); assert.deepEqual([r.hi.name, r.hi.s, r.lo.name, r.lo.s, r.cut.tm], ["days", 1, "nights", 0, 15]);
  assert.equal(of({ tm: 13, shift: 13 }), null);     // everyone is past it, on both shifts
  assert.equal(of({ tm: null, shift: 30 }), null);   // too much of the store can't be judged
  delete global.LM;
});
test("a C-store's own changeover times come from when its people clock in and out", () => {
  const L = []; for (let i = 0; i < 42; i++) L.push({ a: 362, b: 845 }, { a: 842, b: 1322 });
  assert.deepEqual(S.changes(L).slice(0, 2), [360, 840]);
});
