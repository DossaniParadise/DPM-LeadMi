/* Which shifts count against a store's clock-in badge. Made-up people. Run: node --test tests/habits.test.js */
const test = require("node:test"), assert = require("node:assert");
require("../shiftlead.js"); const H = require("../habits.js"), T = require("../turnover.js");
const bk = (n, adj, o) => Array.from({ length: n }, (_, i) => Object.assign({ store: "1", empId: "a", first: "Ann", last: "Lee", date: "2026-12-" + String(1 + i % 18).padStart(2, "0"), inAt: "2026-12-01T08:03", outAt: "2026-12-01T16:01", adj }, o));
// four full weeks, Nov 23 to Dec 20, n shifts a day
const day = i => new Date(Date.parse("2026-11-23T12:00:00Z") + i * 864e5).toISOString().slice(0, 10), weeks = (n, o) => Array.from({ length: 28 * n }, (_, i) => bk(1, "", Object.assign({ date: day(i % 28) }, o))[0]);
const find = L => H.bkFind(L, x => x, () => null)["1"];

test("missed and typed-in Burger King punches count, a failed import doesn't", () => {
  const on = { date: "2026-12-15" }, s = find([...weeks(1), ...bk(5, "No Punch Out", on), ...bk(1, "Administrative / Administrative", on), ...bk(1, "No Punch In / Administrative", on), ...bk(5, "Import Failed / Import Failed", on)]);
  assert.deepEqual([s.of, s.bad, s.missed, s.edited, s.weeks], [40, 7, 6, 1, 4]); assert.equal(H.grade(s), "poor");
  assert.deepEqual(s.people.map(p => [p.name, p.bad, p.of]), [["Lee, Ann", 7, 40]]);
});
test("only the latest 6 full weeks count", () => assert.deepEqual(["2026-11-08", "2026-11-09", "2026-12-21"].map(date => find([...weeks(1), ...bk(1, "", { date: "2026-11-01" }), ...bk(9, "No Punch In", { date })]).bad), [0, 9, 0]));
test("auto-filled times count only on the shifts that fit the pattern", () => {
  const s = H.bkFind([...weeks(1), ...bk(9, "", { inAt: "2026-12-01T08:00", date: "2026-12-10" })], x => x, () => ({ kind: "clock", at: 480 }))["1"];
  assert.deepEqual([s.auto, s.bad, s.of], [9, 9, 37]);
});
test("good, fair and poor, and nothing for a store with too few shifts", () => {
  const g = (bad, of, week, weeks) => H.grade({ bad, of, week: week || { of: 20, bad: 5 }, weeks: weeks || 6 });
  assert.deepEqual([g(4, 100), g(5, 100), g(14, 100), g(15, 100), g(19, 19), g(50, 100, null, 3)], ["good", "fair", "fair", "poor", "", ""]);
  assert.deepEqual([g(50, 100, { of: 20, bad: 0 }), g(50, 100, { of: 9, bad: 0 }), g(50, 100, { of: 20, bad: 1 })], ["good", "poor", "poor"]);   // a good latest week, one with too few shifts, one that isn't good
});
test("C-stores: open punches, hours with no times and auto-filled ones, without people who may still be on shift", () => {
  const d = { store: "PQS01", year: "2026", people: { k: "Lee, Ann", m: "Boss, Al", z: "Roe, Bo" },
    punches: { "12-01": "k,480,960,8,T,h;m,480,960,8,M,s", "12-02": "k,,,8,T,h", "12-03": "z,540,1020,8,T,h", "12-20": "k,480,960,8,T,h" },
    open: { "12-05": "k,500,,T", "12-19": "k,1320,,T;z,600,,T", "12-20": "z,600,,T" } };
  const open = T.csOpen([d], "2026-12-20"), s = H.csFind([d], "2026-12-20", open, { PQS01: { people: [{ name: "Roe, Bo", at: 540 }] } }).PQS01;
  assert.deepEqual([s.of, s.missed, s.typed, s.auto, s.bad], [5, 2, 1, 1, 4]); assert.deepEqual([s.from, s.to], ["2026-11-09", "2026-12-20"]);
  assert.deepEqual(s.people.map(p => [p.name, p.bad, p.of]), [["Lee, Ann", 2, 3], ["Roe, Bo", 2, 2]]);
});
