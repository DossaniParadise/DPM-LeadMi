/* C-store transactions forecast and the NOAA reader behind it. Made-up numbers only. Run: node --test tests/cstore-forecast.test.js */
const test = require("node:test"), assert = require("node:assert");
const C = require("../cstore-forecast.js"), W = require("../api/weather.js")._t;
const add = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const flat = (from, n, t) => Object.fromEntries(Array.from({ length: n }, (_, k) => [add(from, k), { t, i: t * 10, s: "" }]));
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} should be ${b}`);

test("rain and cold lower a day; warmth and ice alone don't", () => {
  near(C.effect([50, 0, 0]), 0.95); near(C.effect([0, -10, 0]), 0.95); near(C.effect([0, -40, 1]), 0.925); near(C.effect([0, 12, 0]), 1); near(C.effect(null), 1);
});
test("weather changes only the first 3 days", () => {
  const today = "2026-10-05", wx = Object.fromEntries(Array.from({ length: 7 }, (_, k) => [add(today, k), [100, 0, 0]]));
  const r = C.forecast(flat("2026-08-20", 46, 200), wx, today);
  assert.deepEqual([r.asOf, r.days.map(d => Math.round(d.t))], ["2026-10-04", [180, 180, 180, 200, 200, 200, 200]]);
});
test("a wet past day doesn't pull down a dry one", () => {
  const D = flat("2026-08-20", 46, 200), wx = { "2026-10-05": [0, 0, 0] };
  ["2026-09-28", "2026-09-21", "2026-09-14", "2026-08-31"].forEach(d => { D[d].t = 180; wx[d] = [100, 0, 0]; });
  assert.equal(Math.round(C.forecast(D, wx, "2026-10-05").days[0].t), 200);
});
test("no counts, old counts and too few counts say so", () => {
  assert.equal(C.forecast({ "2026-10-01": { i: 5 } }, {}, "2026-10-05").why, "none");
  assert.equal(C.forecast(flat("2026-08-01", 30, 200), {}, "2026-10-05").why, "old");
  assert.equal(C.forecast(flat("2026-10-01", 3, 200), {}, "2026-10-05").why, "few");
  assert.equal(C.view({ why: "none" }), "");
});
test("a holiday moves as sales moved last year, and a missed day last year says nothing", () => {
  const D = Object.assign(flat("2025-09-15", 80, 100), flat("2026-10-10", 44, 200)); D["2025-11-27"].i = 500;
  near(C.lift(D, "2026-11-26").v, 0.5); assert.equal(C.lift(D, "2026-11-18"), null);
  assert.equal(Math.round(C.forecast(D, {}, "2026-11-23").days[3].t), 100);
  D["2025-11-27"].s = "c"; assert.equal(C.lift(D, "2026-11-26"), null);
});
test("hours: the labor rule on the day's transactions, usual open hours kept", () => {
  const h = Array(24).fill(0).fill(10, 6, 16); near(C.hours(h, 100, { min: 1, per: 20 }), 15); near(C.hours(h, 200, { min: 1, per: 20 }), 20); assert.equal(C.hours(h, null, { min: 1, per: 20 }), null);
});
test("each day takes the newest run, at the nearest airport, and none when it's far", () => {
  const d = v => [[v, 0, 0], [v, 0, 0], [v, 0, 0]], runs = { "2026-10-04": { A: { ll: [33, -94], d: d(10) }, B: { ll: [32, -97], d: d(90) } }, "2026-10-05": { A: { ll: [33, -94], d: d(20) } } };
  assert.deepEqual(Object.entries(C.near(runs, [33.1, -94.1])).map(([k, w]) => [k, w[0]]), [["2026-10-05", 10], ["2026-10-06", 20], ["2026-10-07", 20], ["2026-10-08", 20]]);
  assert.deepEqual(C.near(runs, [40, -80]), {});
});
const row = (k, v) => " " + k + " " + v;
const TXN = "   14| 21   7| 26   7| 36  15| 39  19| 41  24| 35  19| 36  20  36 57", P12 = "   99| 49   4|  0   0| 30   0|  0   1|  5  13| 14   7|  2   0  21 11", S12 = "    7|  1   0|  0   0|  0   0|  0   0|  0   1|  3   2|  1   0       ", I12 = "    9|  0   0|  0   0|  0   0|  0   0|  0   0|  0   1|  0   0       ";
test("NOAA's block: day columns, high against normal, ice from the night before", () => {
  assert.deepEqual(W.readBlock([row("TXN", TXN), row("P12", P12), row("S12", S12), row("I12", I12)].join("\n")), [[49, -36, 1], [0, -31, 0], [30, -21, 0]]);
  assert.equal(W.readBlock(row("TXN", TXN)), null);
});
test("the file is read airport by airport, old header or new", () => {
  const b = (k, v) => ` ${k}    NBM ${v} NBE GUIDANCE    1/24/2026  1200 UTC\n${row("TXN", TXN)}\n${row("P12", P12)}\n   \n`;
  assert.deepEqual(Object.keys(W.parse("1\n   \n" + b("KTXK", "V4.2") + b("KZZZ", "V4.2") + b("KGVT", ""))).sort(), ["KGVT", "KTXK"]);
  assert.deepEqual([W.isDay("2026-12-24"), W.isDay("2026-02-31"), W.isDay("x")], [true, false, false]);
});
