/* Who counts as gone, and which stores get a turnover badge. Made-up people. Run: node --test tests/turnover.test.js */
const test = require("node:test"), assert = require("node:assert");
const T = require("../turnover.js");
const span = { from: "2026-09-01", to: "2026-12-20" };   // six weeks before the end is Nov 8
const p = (first, last, o) => Object.assign({ store: "1", first, last }, o);
const crew = n => Array.from({ length: n }, () => p("2026-09-01", "2026-12-20"));
const one = (extra, o) => T.calc(crew(10).concat(extra), Object.assign({}, span, o)).by["1"];

test("gone means 6 full weeks without a punch, dated by the last punch", () => {
  const s = one([p("2026-09-01", "2026-11-08"), p("2026-09-01", "2026-11-09")]);
  assert.equal(s.left, 1); assert.deepEqual([s.from, s.to, s.days], ["2026-09-01", "2026-11-08", 69]);
  assert.equal(s.avg, 12); assert.equal(s.rate.toFixed(3), (1 / 12).toFixed(3));
});
test("salaried managers and people a GM says still work there aren't counted as gone", () => {
  const s = one([p("2026-09-01", "2026-10-01", { sal: true }), p("2026-09-01", "2026-10-01", { here: true })]);
  assert.equal(s.left, 0); assert.equal(s.avg, 11);
});
test("new people who quit within a month are counted apart, but not people already there when the punches start", () => {
  assert.equal(one([p("2026-10-01", "2026-10-12"), p("2026-09-02", "2026-09-10")]).quick, 1);
});
test("no more than a year, and a new store starts at its own first day", () => {
  const s = T.calc(crew(5).map(x => p("2023-01-01", x.last)).concat(p("2025-01-01", "2025-06-01")), { from: "2023-01-01", to: "2026-12-20" }).by["1"];
  assert.deepEqual([s.from, s.days, s.left], ["2025-11-09", 365, 0]);
  assert.equal(one([], { opened: { 1: "2026-10-01" } }).from, "2026-10-01");
});
test("no badge for a tiny store, a closed one, or too few weeks", () => {
  assert.deepEqual(T.calc(crew(3), span).by, {});
  assert.deepEqual(T.calc(crew(8).map(() => p("2026-09-01", "2026-12-01")), span).by, {});
  assert.deepEqual(T.calc(crew(8), { from: "2026-12-01", to: "2026-12-20" }).by, {});
});
test("C-store punches: the store is where they worked last, moving isn't leaving, and a missing stretch isn't either", () => {
  const d = (store, punches) => ({ store, year: "2026", punches });
  const L = T.csPeople([d("PQS05", { "01-05": "a,1,2,8,T,h;m,1,2,8,M,s", "04-01": "b,1,2,8,T,h", "07-01": "b,1,2,8,T,h", "08-01": "g,1,2,8,G,s" }), d("PQS06", { "06-01": "a,1,2,8,T,h" })]);
  assert.deepEqual(L.map(x => [x.store, x.first, x.last, x.sal]), [["PQS06", "2026-01-05", "2026-06-01", false], ["PQS05", "2026-04-01", "2026-07-01", false], ["PQS05", "2026-08-01", "2026-08-01", true]]);
});
test("good is up to 5 over the average for the same time, or under it; medium up to 8; poor is more", () => {
  const at = r => T.tone1(r, .36);
  assert.deepEqual([.10, .36, .41, .411, .44, .441].map(r => at(r)), ["ok", "ok", "ok", "warn", "warn", "bad"]);
  const pace = .004; assert.deepEqual([100, 200].map(days => T.tone({ rate: .5, days }, pace)), ["bad", "ok"]);                 // each against its own period
  assert.equal(T.tone({ rate: .9, days: 100 }, null), "na");
});
test("C-stores: a day off counts like a punch, and missing clock times are listed, but not from the report's last day", () => {
  const L = T.csPeople([{ store: "PQS05", year: "2026", punches: { "01-05": "a,1,2,8,T,h" } }, { store: "PQS05", year: "2026", off: { "03-01": "a,8,XX,T,h", "03-02": "m,8,XX,M,s" } }, null]);
  assert.deepEqual(L.map(x => [x.store, x.first, x.last]), [["PQS05", "2026-01-05", "2026-03-01"]]);
  const o = T.csOpen([{ store: "PQS05", year: "2026", people: { a: "Doe, Pat" }, open: { "10-01": "a,1,,T", "12-10": "a,905,,T", "12-20": "a,,300,T", "12-22": "a,540,,T" } }, null], "2026-12-22");
  assert.deepEqual(o, { PQS05: [{ name: "Doe, Pat", date: "2026-12-20", a: null, b: 300 }, { name: "Doe, Pat", date: "2026-12-10", a: 905, b: null }] });
});

test("several stores together: everyone who left over everyone they usually have", () => {
  const s = T.together([{ left: 6, avg: 10, days: 364 }, { left: 0, avg: 30, days: 182 }]);
  assert.deepEqual([s.left, s.avg, s.rate, s.days], [6, 40, 0.15, 227.5]); assert.equal(T.together([]), null);
});
test("who usually works each C-store hour: 6 full weeks, 30 minutes or more, after midnight on the next day, names only", () => {
  const T = require("../turnover.js");
  // 2026-12-20 is a Sunday; the report runs to the 22nd, so the window is Nov 9 – Dec 20
  const docs = [{ store: "PQS09", year: 2026, people: { a: "Sample, Ann", b: "Bo Test", m: "Area Boss" },
    punches: { "12-20": "a,420,1020,10,T,;b,1320,1530,3.5,T,;m,420,600,3,M,", "12-13": "a,440,1020,9.6,T,", "11-01": "a,420,1020,10,T," } }];
  const W = T.csWho(docs, "2026-12-22").PQS09;
  assert.deepStrictEqual([W.from, W.to], ["2026-11-09", "2026-12-20"]);
  assert.deepStrictEqual(W.names, { a: "Ann S.", b: "Bo T." });   // above the store left out; payroll's "Last, First" turned round
  assert.deepStrictEqual(W.full, { a: "Ann Sample", b: "Bo Test" });
  assert.strictEqual(W.by[0][7], "a:2");   // 7am Sundays: both Sundays in the window (7:20 start still has 40 minutes)
  assert.strictEqual(W.by[0][22], "b:1");
  assert.ok(!W.by[1] || !W.by[1][1]);   // after midnight Dec 20 is Monday Dec 21, past the window
});
