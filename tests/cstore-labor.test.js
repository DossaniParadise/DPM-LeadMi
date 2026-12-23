// node --test tests/cstore-labor.test.js
const test = require("node:test"), assert = require("node:assert");
const L = require("../cstore-labor.js");
const day = (lo, hi) => Array.from({ length: 24 }, (_, i) => i < 6 ? lo : hi);

test("hours a week: minimum plus transactions per person, open hours only", () => {
  const h = day(0.5, 20);                      // closed midnight to 6, 20 transactions an hour after
  assert.strictEqual(L.openHours(h), 18);
  assert.strictEqual(L.need(h, { min: 1, per: 20 }), 7 * 18 * 2);
});
test("auto-tune finds the transactions per person the well-run stores work at", () => {
  const a = { h: day(2, 30) }, b = { h: day(0, 12) };
  a.wk = L.need(a.h, { min: 1, per: 15 }); b.wk = L.need(b.h, { min: 1, per: 15 });
  assert.strictEqual(L.fit([a, b], 1), 15);
  assert.strictEqual(L.fit([{ h: day(1, 1), wk: 10 }], 1), null);   // works less than one person per open hour
});
test("hours worked: days with punches, managers above the store left out", () => {
  const doc = { year: "2026", punches: { "12-01": "a,360,840,8,T,h;b,0,480,8,M,s", "12-02": "a,,,8,T,h", "12-03": "", "11-30": "a,1,2,9,T,h" } };
  const w = L.worked([doc], "2026-12-01", "2026-12-04");
  assert.strictEqual(w.days, 2); assert.strictEqual(w.wk, 8 * 7); assert.strictEqual(w.span, 4);
});
test("flags: thin, short of open hours, auto-filled", () => {
  const k = st => L.flags(st).map(f => f.k).join();
  assert.strictEqual(k({ open: 24, p: null, auto: 0 }), "none");
  assert.strictEqual(k({ open: 24, p: { days: 100, span: 180, cover: 0.55, wk: 100 }, auto: 0.5 }), "thin,short,auto");
  assert.strictEqual(k({ open: 18, p: { days: 180, span: 180, cover: 1, wk: 300 }, auto: 0 }), "");
});
