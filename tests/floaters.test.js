/* Who counts as a floater. Made-up people. Run: node --test tests/floaters.test.js */
const test = require("node:test"), assert = require("node:assert");
require("../floaters.js");
const F = globalThis.LMFloat;
const P = (store, empId, date, hours, o) => Object.assign({ store, empId, first: "Pat", last: empId, role: "Crew", date, hours }, o);
const run = (punches, people) => F.find({ punches, people: people || {}, numOf: n => ({ 99: "1" }[n] || n), nameOf: n => "Store " + n }).rows;
const D = n => "2026-12-" + String(n).padStart(2, "0");

test("two shifts at each store, back and forth, is a floater", () => {
  const [r] = run([P("1", "a", D(1), 8), P("2", "a", D(2), 5), P("1", "a", D(3), 8), P("2", "a", D(9), 5)]);
  assert.equal(r.kind, "floats"); assert.equal(r.home, "1");
  assert.deepEqual(r.stores.map(s => [s.num, s.h, s.shifts]), [["1", 16, 2], ["2", 10, 2]]);
});
test("one shift elsewhere is cover, and a split shift is one shift", () => {
  assert.equal(run([P("1", "a", D(1), 8), P("1", "a", D(3), 8), P("2", "a", D(2), 3), P("2", "a", D(2), 3)])[0].kind, "once");
});
test("one store ending before the other begins may be a switch", () => {
  assert.equal(run([P("1", "a", D(1), 8), P("1", "a", D(2), 8), P("2", "a", D(8), 8), P("2", "a", D(9), 8)])[0].kind, "moved");
});
test("over 40 counts all stores together, in a Monday to Sunday week, and never for salaried people", () => {
  const w = [P("1", "a", D(7), 21), P("2", "a", D(13), 20)];
  assert.deepEqual(F.over(run(w)[0]), { from: D(7), h: 41, stores: 2 });
  assert.equal(F.over(run([P("1", "a", D(6), 21), P("2", "a", D(7), 20)])[0]), null);
  assert.equal(F.over(run(w.map(p => Object.assign({}, p, { role: "Mgmt Salary" })))[0]), null);
});
test("80 hours in a week, or two stores at once, asks for a check", () => {
  assert.equal(run([P("1", "a", D(7), 45), P("2", "a", D(8), 40)])[0].kind, "check");
  const at = (s, i, o) => P(s, "a", D(7), 4, { inAt: D(7) + "T" + i, outAt: D(7) + "T" + o });
  assert.equal(run([at("1", "08:00", "12:00"), at("2", "11:00", "15:00")])[0].kind, "check");
  assert.equal(run([at("1", "08:00", "12:00"), at("2", "12:00", "16:00")])[0].kind, "once");
});
test("same name with different numbers, a store alias, people who left and old punches aren't floaters", () => {
  assert.deepEqual(run([P("1", "a", D(1), 8, { last: "Lee" }), P("2", "b", D(1), 8, { last: "Lee" })]), []);
  assert.deepEqual(run([P("1", "a", D(1), 8), P("99", "a", D(2), 8)]), []);
  assert.deepEqual(run([P("1", "a", D(1), 8), P("2", "a", D(2), 8)], { a: { status: "inactive", store: "1" } }), []);
  assert.deepEqual(run([P("2", "a", "2026-11-01", 8), P("1", "a", D(18), 8)]), []);
});
test("each store keeps the job they do there", () => {
  const [r] = run([P("1", "a", D(1), 8, { role: "Mgmt Hrly" }), P("1", "a", D(3), 8, { role: "Mgmt Hrly" }), P("2", "a", D(2), 5), P("2", "a", D(4), 5)]);
  assert.deepEqual(r.stores.map(s => [s.num, s.box]), [["1", "shift"], ["2", "tm"]]);
});
test("a floater is one person split by hours; everyone else counts whole at one store", () => {
  const S = r => ["1", "2"].map(n => Math.round(F.shareOf(r, n, r.home === n) * 100) / 100);
  const back = [P("1", "a", D(1), 10), P("2", "a", D(2), 3), P("1", "a", D(3), 5), P("2", "a", D(9), 2)];
  assert.deepEqual(S(run(back)[0]), [0.75, 0.25]);
  assert.deepEqual(S(run(back.map(p => Object.assign({}, p, { role: "Mgmt Salary" })))[0]), [1, 0]);
  assert.deepEqual(S(run([P("1", "a", D(1), 8), P("1", "a", D(2), 8), P("2", "a", D(3), 3)])[0]), [1, 0]);               // covered a shift
  assert.deepEqual(S(run([P("1", "a", D(1), 9), P("1", "a", D(2), 9), P("2", "a", D(8), 8), P("2", "a", D(9), 8)])[0]), [0, 1]);   // switched
  assert.deepEqual(S(run([P("1", "a", D(7), 45), P("2", "a", D(8), 40), P("1", "a", D(9), 1), P("2", "a", D(10), 1)])[0]), [1, 0]);   // a number to check
});
