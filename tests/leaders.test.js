/* Which District Managers a Director's badges count. Made-up people. Run: node --test tests/leaders.test.js */
const test = require("node:test"), assert = require("node:assert");
const L = require("../leaders.js");
const st = (dm, n, o) => Array.from({ length: n }, (_, i) => Object.assign({ num: dm + i, dm, do: "D" }, o));
const none = { grade: () => "good", turnover: () => null, uneven: () => false, lead: () => false, seat: () => null };
const find = (stores, read) => L.find(stores, Object.assign({}, none, read), "None");

test("a pattern counts, one store doesn't", () => {
  const poor = new Set(["A0", "A1", "B0", "C0", "C1"]), f = find([...st("A", 6), ...st("B", 3), ...st("C", 9)], { grade: n => poor.has(n) ? "poor" : "good" });
  assert.deepEqual(f.flags.clock.map(x => [x.dm, x.t]), [["A", "2 of 6 stores"]]); assert.equal(f.judged, 3);
});
test("stores with too few punches aren't in the share", () => assert.equal(find(st("A", 9), { grade: n => n < "A2" ? "poor" : n < "A5" ? "good" : "" }).flags.clock[0].t, "2 of 5 stores"));
test("staffing counts on the average store, worst first; stores with no District Manager are left out", () => {
  const f = find([...st("A", 2), ...st("B", 2), ...st("C", 2), ...st("None", 2)], { seat: n => ({ gmOpen: n[0] === "B", short: { A: 3, B: 5, C: 2, N: 9 }[n[0]] }) });
  assert.deepEqual(f.flags.hire.map(x => x.dm), ["B", "A"]); assert.deepEqual(f.flags.gm.map(x => x.dm), ["B"]);
});
test("a Director's card uses the same labelled rows as a District Manager's", () => {
  global.LMDmCard = require("../dmcard.js"); global.LMOrg = { NODM: "None", NODO: "No DO" };
  const words = seat => L.rows({ kind: "do", stores: st("A", 2) }, seat).replace(/<[^>]+>/g, "|").split("|").map(x => x.trim()).filter(Boolean);
  assert.deepEqual(words(() => ({ gmOpen: true, short: 4, uneven: true })), ["Hire", "1 DM short-staffed", "Open seats", "1 DM without GMs", "Shifts", "1 DM uneven"]);
  assert.deepEqual(words(() => ({ gmOpen: false, short: 0 })), ["✓ DMs on track"]);
  delete global.LMDmCard; delete global.LMOrg;
});
