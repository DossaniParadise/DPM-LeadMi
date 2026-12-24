/* Who counts as a floater. Made-up people. Run: node --test tests/floaters.test.js */
const test = require("node:test"), assert = require("node:assert");
require("../floaters.js");
const F = globalThis.LMFloat;
const P = (store, empId, date, hours, o) => Object.assign({ store, empId, first: "Pat", last: empId, role: "Crew", date, hours }, o);
const run = (punches, people) => F.find({ punches, people: people || {}, numOf: n => ({ 99: "1" }[n] || n), nameOf: n => "Store " + n }).rows;
const D = n => "2026-12-" + String(n).padStart(2, "0");

test("three shifts at each store, back and forth, is a floater", () => {
  const [r] = run([P("1", "a", D(1), 6), P("2", "a", D(2), 4), P("1", "a", D(3), 5), P("2", "a", D(9), 3), P("1", "a", D(10), 5), P("2", "a", D(11), 3)]);
  assert.equal(r.kind, "floats"); assert.equal(r.home, "1");
  assert.deepEqual(r.stores.map(s => [s.num, s.h, s.shifts]), [["1", 16, 3], ["2", 10, 3]]);
});
test("a shift or two elsewhere is cover, and a split shift is one shift", () => {
  assert.equal(run([P("1", "a", D(1), 8), P("1", "a", D(3), 8), P("1", "a", D(4), 8), P("2", "a", D(2), 3), P("2", "a", D(2), 3), P("2", "a", D(5), 3)])[0].kind, "once");
});
test("one store ending before the other begins may be a switch", () => {
  assert.equal(run([1, 2, 3, 8, 9, 10].map(d => P(d < 5 ? "1" : "2", "a", D(d), 8)))[0].kind, "moved");
});
test("over 40 counts all stores together, in a Monday to Sunday week, and never for salaried people", () => {
  const w = [P("1", "a", D(7), 21), P("2", "a", D(13), 20), P("1", "a", D(14), 21), P("2", "a", D(20), 22)];
  assert.deepEqual(F.over(run(w)[0]), { n: 2, from: D(14), h: 43, stores: 2 });
  assert.equal(F.over(run(w.slice(0, 2))[0]), null);   // one week over isn't an alert
  assert.equal(F.over(run([P("1", "a", D(6), 21), P("2", "a", D(7), 20), P("1", "a", D(13), 1), P("2", "a", D(14), 21)])[0]), null);
  assert.equal(F.over(run(w.map(p => Object.assign({}, p, { role: "Mgmt Salary" })))[0]), null);
});
test("80 hours in two weeks, or two stores at once on two days, asks for a check", () => {
  const big = d => [P("1", "a", D(d), 45), P("2", "a", D(d + 1), 40)]; assert.deepEqual([run(big(7))[0].kind, run([...big(7), ...big(14)])[0].kind], ["once", "check"]);
  const at = (s, i, o, d) => P(s, "a", D(d), 4, { inAt: D(d) + "T" + i, outAt: D(d) + "T" + o }), both = d => [at("1", "08:00", "12:00", d), at("2", "11:00", "15:00", d)], turn = d => [at("1", "08:00", "12:00", d), at("2", "12:00", "16:00", d)];
  assert.deepEqual([run(both(7))[0].kind, run([...both(7), ...both(9)])[0].kind, run([...turn(7), ...turn(9)])[0].kind], ["once", "check", "once"]);
});
test("same name with different numbers, a store alias, people who left and old punches aren't floaters", () => {
  assert.deepEqual(run([P("1", "a", D(1), 8, { last: "Lee" }), P("2", "b", D(1), 8, { last: "Lee" })]), []);
  assert.deepEqual(run([P("1", "a", D(1), 8), P("99", "a", D(2), 8)]), []);
  assert.deepEqual(run([P("1", "a", D(1), 8), P("2", "a", D(2), 8)], { a: { status: "inactive", store: "1" } }), []);
  assert.deepEqual(run([P("2", "a", "2026-11-06", 8), P("1", "a", D(18), 8)]), []);
});
test("each store keeps the job they do there", () => {
  const [r] = run([P("1", "a", D(1), 8, { role: "Mgmt Hrly" }), P("1", "a", D(3), 8, { role: "Mgmt Hrly" }), P("2", "a", D(2), 5), P("2", "a", D(4), 5)]);
  assert.deepEqual(r.stores.map(s => [s.num, s.box]), [["1", "shift"], ["2", "tm"]]);
});
test("a floater is one person split by hours; everyone else counts whole at one store", () => {
  const S = r => ["1", "2"].map(n => Math.round(F.shareOf(r, n, r.home === n) * 100) / 100);
  const back = [P("1", "a", D(1), 5), P("2", "a", D(2), 1), P("1", "a", D(3), 5), P("2", "a", D(9), 2), P("1", "a", D(10), 5), P("2", "a", D(11), 2)];
  assert.deepEqual(S(run(back)[0]), [0.75, 0.25]);
  assert.deepEqual(S(run(back.map(p => Object.assign({}, p, { role: "Mgmt Salary" })))[0]), [1, 0]);
  assert.deepEqual(S(run([P("1", "a", D(1), 8), P("1", "a", D(2), 8), P("2", "a", D(3), 3)])[0]), [1, 0]);               // covered a shift
  assert.deepEqual(S(run([...[1, 2, 3].map(d => P("1", "a", D(d), 9)), ...[8, 9, 10].map(d => P("2", "a", D(d), 8))])[0]), [0, 1]);   // switched
  assert.deepEqual(S(run([P("1", "a", D(7), 45), P("2", "a", D(8), 40), P("1", "a", D(14), 45), P("2", "a", D(15), 40)])[0]), [1, 0]);   // a number to check
});
