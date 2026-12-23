/* Which shifts count against a store's clock-in badge. Made-up people. Run: node --test tests/habits.test.js */
const test = require("node:test"), assert = require("node:assert");
const H = require("../habits.js"), T = require("../turnover.js");
const bk = (n, adj, o) => Array.from({ length: n }, (_, i) => Object.assign({ store: "1", empId: "a", first: "Ann", last: "Lee", date: "2026-12-" + String(1 + i % 18).padStart(2, "0"), inAt: "2026-12-01T08:03", outAt: "2026-12-01T16:01", adj }, o));
const find = L => H.bkFind(L, x => x, () => null)["1"];

test("missed and typed-in Burger King punches count, a failed import doesn't", () => {
  const s = find([...bk(16, ""), ...bk(2, "No Punch Out"), ...bk(1, "Administrative / Administrative"), ...bk(1, "No Punch In / Administrative"), ...bk(5, "Import Failed / Import Failed")]);
  assert.deepEqual([s.of, s.bad, s.missed, s.edited], [25, 4, 3, 1]); assert.equal(H.grade(s), "poor");
  assert.deepEqual(s.people.map(p => [p.name, p.bad, p.of]), [["Lee, Ann", 4, 25]]);
});
test("only the latest 30 days count", () => assert.equal(find([...bk(12, ""), ...bk(9, "No Punch In", { date: "2026-11-10" })]).bad, 0));
test("auto-filled times count only on the shifts that fit the pattern", () => {
  const s = H.bkFind([...bk(9, "", { inAt: "2026-12-01T08:00" }), ...bk(1, "")], x => x, () => ({ kind: "clock", at: 480 }))["1"];
  assert.deepEqual([s.auto, s.bad, s.of], [9, 9, 10]);
});
test("good, fair and poor, and nothing for a store with too few shifts", () => {
  const g = (bad, of, open, missed) => H.grade({ bad, of, missed: missed || 0 }, open);
  assert.deepEqual([g(4, 100), g(5, 100), g(14, 100), g(15, 100), g(9, 9)], ["good", "fair", "fair", "poor", ""]);
  assert.deepEqual([g(5, 200, true, 5), g(5, 200, false, 5)], ["fair", "good"]);
});
test("C-stores: open punches, hours with no times and auto-filled ones, without people who may still be on shift", () => {
  const d = { store: "PQS01", year: "2026", people: { k: "Lee, Ann", m: "Boss, Al", z: "Roe, Bo" },
    punches: { "12-01": "k,480,960,8,T,h;m,480,960,8,M,s", "12-02": "k,,,8,T,h", "12-03": "z,540,1020,8,T,h", "12-20": "k,480,960,8,T,h" },
    open: { "12-05": "k,500,,T", "12-19": "k,1320,,T;z,600,,T", "12-20": "z,600,,T" } };
  const open = T.csOpen([d], "2026-12-20"), s = H.csFind([d], "2026-12-20", open, { PQS01: { people: [{ name: "Roe, Bo", at: 540 }] } }).PQS01;
  assert.deepEqual([s.of, s.missed, s.typed, s.auto, s.bad], [5, 2, 1, 1, 4]); assert.deepEqual([s.from, s.to], ["2026-11-20", "2026-12-19"]);
  assert.deepEqual(s.people.map(p => [p.name, p.bad, p.of]), [["Lee, Ann", 2, 3], ["Roe, Bo", 2, 2]]);
});
