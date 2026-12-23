/* Whose clock times look auto-filled. Made-up people. Run: node --test tests/autofill.test.js */
const test = require("node:test"), assert = require("node:assert");
const A = require("../autofill.js");
const days = n => Array.from({ length: n }, (_, i) => `2026-12-${String(i + 1).padStart(2, "0")}`);
const shifts = (n, f) => days(n).map((date, i) => Object.assign({ date }, f(i)));

test("the same start every day, on the quarter hour at both ends, is flagged", () => {
  assert.deepEqual(A.check(shifts(10, i => ({ a: 480, b: i % 2 ? 960 : 1080 }))), { kind: "clock", at: 480, n: 10, of: 10, from: "2026-12-01", to: "2026-12-10" });
  assert.equal(A.check(shifts(10, i => ({ a: i ? 480 : 495, b: 960 }))).n, 9);
});
test("punctual people, rounded times and people with few shifts are not", () => {
  assert.equal(A.check(shifts(20, i => ({ a: 480, b: 960 + i % 7 }))), null);
  assert.equal(A.check(shifts(20, i => ({ a: 480 + 15 * (i % 3), b: 960 }))), null);
  assert.equal(A.check(shifts(7, () => ({ a: 480, b: 960 }))), null);
});
test("hours with no clock times are flagged as typed in", () => {
  assert.deepEqual([A.check(shifts(9, () => ({ a: null, b: null })))].map(r => [r.kind, r.n]), [["typed", 9]]);
});
test("C-stores: the latest 6 weeks only, nobody above the store, and the share of the store's hours", () => {
  const P = {}; days(10).forEach((d, i) => { P[d.slice(5)] = `x,480,960,8,T,h;m,480,960,8,M,s;y,${481 + i},${900 + i},8,T,h`; }); P["10-01"] = "x,333,777,8,T,h";
  const r = A.csFind([{ store: "PQS99", year: "2026", people: { x: "Doe, Pat", y: "Roe, Sam", m: "Boss, Big" }, punches: P }, null], "2026-12-10");
  assert.deepEqual(r, { PQS99: { share: 0.5, people: [{ name: "Doe, Pat", kind: "clock", at: 480, n: 10, of: 10, from: "2026-12-01", to: "2026-12-10" }] } });
});
test("the hover says what was seen, and store logins don't get it", () => {
  assert.match(A.pill(A.check(shifts(10, () => ({ a: 480, b: 960 })))), /10 of 10 shifts start at exactly 8:00 AM, Dec 1 to Dec 10/);
  const auto = () => ({ share: 0.9, people: [{ name: "Doe, Pat", kind: "clock", at: 780, n: 9, of: 9, from: "2026-12-01", to: "2026-12-09" }] });
  let see = true; globalThis.LMClock = { canSee: () => see }; globalThis.LMTurnover = { auto };
  assert.match(A.csPill("PQS99", "DOE", "PAT J"), /1:00 PM/); assert.equal(A.csPill("PQS99", "DOE", "SAM"), "");
  assert.match(A.csStore("PQS99"), /90% of this store/);
  see = false; assert.equal(A.csPill("PQS99", "DOE", "PAT"), ""); assert.equal(A.csStore("PQS99"), "");
});
test("Burger Kings: from the punches already loaded, open punches ignored", () => {
  const L = days(12).flatMap(date => [{ date, empId: "a", inAt: date + "T08:00", outAt: date + "T16:00" }, { date, empId: "b", inAt: date + "T08:00", outAt: date + "T16:07" }, { date, empId: "c", inAt: "", outAt: "" }]);
  globalThis.LMClock = { canSee: () => true }; globalThis.LM = { punches: L };
  assert.match(A.bkPill("a"), /12 of 12 shifts start at exactly 8:00 AM/); assert.equal(A.bkPill("b") + A.bkPill("c") + A.bkPill("zz"), "");
});
