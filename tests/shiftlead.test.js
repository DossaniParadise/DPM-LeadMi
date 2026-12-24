/* Which hours and shifts count as having no manager, and when the flag clears. Made-up people. Run: node --test tests/shiftlead.test.js */
const test = require("node:test"), assert = require("node:assert");
const S = require("../shiftlead.js"), { changes } = require("../shifts.js"), A = require("../autofill.js"), H = require("../habits.js");
const add = (d, n) => new Date(Date.parse(d + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10), D = Array.from({ length: 42 }, (_, i) => add("2026-11-09", i));   // six full weeks, Monday Nov 9 to Sunday Dec 20
const t = (d, m) => new Date(Date.parse(d + "T00:00:00Z") + m * 6e4).toISOString().slice(0, 16);
const p = (date, empId, role, a, b, o) => Object.assign({ store: "1", date, empId, role, inAt: a == null ? "" : t(date, a), outAt: b == null ? "" : t(date, b), adj: "" }, o);
const crew = D.flatMap(d => [p(d, "c", "Crew", 300, 900), p(d, "e", "Crew", 900, 1500)]), bk = (L, away) => S.bkFind([...crew, ...L], x => x, A.check, away)["1"];
const days = (r, k) => Object.fromEntries(S.byShift(r).map(x => [x.name, x.weeks[0][k].length ?? x.weeks[0][k]])), flags = r => S.flagged(r).map(x => x.name);
const mgr = (from, to, skip) => D.filter((d, i) => !(skip || []).includes(i)).map((d, i) => p(d, "m", "Mgmt Hrly", from + i % 9, to + i % 9));   // a different minute each day, so it doesn't look auto-filled

test("Coverage's hours and the shifts come from the same count", () => {
  const r = bk(mgr(303, 1140)), w = S.sum(r, "2026-12-14", "2026-12-20");   // to about 7 PM
  assert.deepEqual(days(r, "none"), { Breakfast: 0, Lunch: 0, Snack: 0, Dinner: 7, "Late night": 7 }); assert.deepEqual(flags(r), ["Dinner", "Late night"]);
  assert.deepEqual([w.gap, w.maybe], [42, 0]);   // 7 PM to 1 AM, seven days
  assert.deepEqual([w.byDowHour["6|0"], w.byDowHour["0|0"], w.byDowHour["1|0"]], [1, 1, 1]);   // midnight belongs to the next day on the grid
});
test("two managers can cover a shift between them, and only hours with crew count", () => assert.deepEqual(flags(bk([...mgr(303, 900), ...D.map((d, i) => p(d, "n", "Mgmt Hrly", 890 + i, 1400 + i))])), []));
const late = skip => bk([...mgr(303, 1250), ...D.flatMap((d, i) => skip.includes(i) ? [] : [p(d, "n", "Mgmt Hrly", 1000 + i, 1490)])]), five = Array.from({ length: 35 }, (_, i) => i);
test("one clean full week clears the flag, whatever came before", () => {
  assert.deepEqual(flags(late([...five, 36])), ["Late night"]); assert.deepEqual(flags(late(five)), []);
});
test("a bad week isn't a flag: it takes a quarter of the days over 6 weeks, and 4 weeks to go by", () => {
  assert.deepEqual(flags(late([35, 36, 37, 38, 39, 40, 41])), []); assert.deepEqual(flags(late([0, 5, 9, 12, 16, 20, 24, 28, 32, 36])), []);   // 7 and 10 of 42 days
  const r = late([0, 5, 9, 12, 16, 20, 24, 28, 32, 36, 40]); assert.deepEqual(flags(r), ["Late night"]); assert.deepEqual([S.flagged(r)[0].all.none.length, S.flagged(r)[0].all.of, S.flagged(r)[0].all.n], [11, 42, 6]);
  const since = i => S.bkFind([...crew, ...mgr(303, 1140)].filter(p => p.date >= D[i]), x => x, A.check)["1"]; assert.deepEqual([flags(since(21)), flags(since(14))], [[], ["Dinner", "Late night"]]);   // 3 weeks, 4 weeks
});
test("can't tell: a missed punch that day, auto-filled times, or a manager with no punches. Such a week isn't clean", () => {
  const lost = i => p(D[i], "z", "Mgmt Hrly", 600, null), L = [...mgr(303, 1250), ...D.slice(0, 35).filter((d, i) => i > 21).map((d, i) => p(d, "n", "Mgmt Hrly", 1000 + i, 1490))];
  const all = bk([...mgr(303, 1250), ...[35, 36, 37, 38, 39, 40, 41].map(lost)]); assert.deepEqual([days(all, "none")["Late night"], days(all, "maybe")["Late night"]], [0, 7]); assert.deepEqual(flags(all), ["Late night"]);
  assert.deepEqual(S.sum(all, "2026-12-14", "2026-12-20").gap, 0); assert.ok(S.sum(all, "2026-12-14", "2026-12-20").maybe > 0);
  const auto = bk(D.map(d => p(d, "g", "Mgmt Salary", 480, 1080))); assert.deepEqual([days(auto, "none").Lunch, days(auto, "maybe").Lunch], [0, 7]);
  assert.deepEqual(flags(bk(mgr(303, 1140), () => true)), []);
});
test("weeks run Monday to Sunday, and days after the last full week wait for the next upload", () => {
  assert.deepEqual(S.weeks("2026-12-01", "2026-12-18").map(w => w.from + " " + w.to), ["2026-12-07 2026-12-13", "2026-11-30 2026-12-06"]);
  assert.equal(S.weeks("2026-12-01", "2026-12-19")[0].to, "2026-12-20"); assert.deepEqual(S.weeks("2026-12-16", "2026-12-20"), []);
});
const cs = (extra, o) => { const punches = {}, open = {}; D.concat("2026-12-21").forEach((d, i) => { punches[d.slice(5)] = [`g,${361 + i % 9},${845 + i % 9},8,G,s`, "a,360,840,8,T,h", "b,840,1320,8,T,h", "c,1320,1800,8,T,h", extra(i)].filter(Boolean).join(";"); });
  return S.csFind([Object.assign({ store: "PQS01", year: "2026", people: { g: "Lee, Ann" }, punches, open }, o)], "2026-12-21", A.check, changes, { PQS01: ["Ann Lee-Roe"] }).PQS01; };
test("C-stores: around the clock, saved and read back the same, with hours after midnight on the day the shift started", () => {
  const r = S.unpack(JSON.parse(JSON.stringify(cs(i => i === 36 ? "s,1450,1790,6,S,h" : "")))), n = S.byShift(r);
  assert.deepEqual(n.map(x => [x.name, x.a, x.b]), [["Day", 6, 14], ["Afternoon", 14, 22], ["Night", 22, 30]]);
  assert.deepEqual(days(r, "none"), { Day: 0, Afternoon: 7, Night: 6 }); assert.ok(!n[2].weeks[0].none.includes("2026-12-15"));
});
test("a night manager still on shift when the report was run counts as there", () => {
  const on = i => i < 41 ? `s,${1318 + i % 9},${1795 + i % 9},8,S,h;t,${838 + i % 9},${1322 + i % 9},8,S,h` : `t,${838 + i % 9},${1322 + i % 9},8,S,h`;
  const r = S.unpack(cs(on, { open: { "12-20": "s,1321,,S" } })); assert.deepEqual([days(r, "none").Night, days(r, "maybe").Night], [0, 0]);
});
test("a store that closes at night has no night shift", () => {
  const punches = {}; D.forEach(d => { punches[d.slice(5)] = "a,480,900,7,T,h;b,900,1260,6,T,h;g,,,8,G,s"; });
  const r = S.unpack(S.csFind([{ store: "PQS02", year: "2026", people: { g: "Lee, Ann" }, punches }], "2026-12-21", A.check, changes, {}).PQS02);
  assert.ok(!S.byShift(r).some(x => x.name === "Night")); assert.equal(flags(r).length, 0); assert.equal(days(r, "maybe").Day, 7);
});
test("Coverage shows an average week, red from 5% of the hours, and never on a few weeks", () => {
  const LM = P => { globalThis.LM = { punches: P }; globalThis.LeadMiStaffing = { fmNumOf: x => x }; return S.cover("1"); };
  try {
    const x = LM([...crew, ...mgr(303, 1140)]); assert.deepEqual([x.gap, x.weeks, x.from, x.to, x.red, x.few], [42, 6, "2026-11-09", "2026-12-20", true, false]);
    const few = LM([...crew, ...mgr(303, 1140)].filter(p => p.date >= D[21])); assert.deepEqual([few.gap, few.weeks, few.red, few.few], [42, 3, false, true]);
    const once = LM([...crew, ...mgr(303, 1500, [36])]); assert.deepEqual([once.gap > 0, once.red], [true, false]);
  } finally { delete globalThis.LM; delete globalThis.LeadMiStaffing; }
});
test("the clock-in badge goes by 6 weeks, and one good week brings it back", () => {
  const f = (bad, n) => H.bkFind(D.slice(n || 0).flatMap((d, i) => ["m", "n"].map(e => p(d, e, "Crew", 480 + i, 960, { adj: bad(i + (n || 0)) ? "No Punch Out" : "" }))), x => x, () => null)["1"];
  const was = f(i => i < 35), now = f(i => i > 38), often = f(i => i % 5 === 0); assert.deepEqual([H.grade(was), was.bad, was.week.bad, was.before.length], ["good", 70, 0, 5]);
  assert.deepEqual([H.grade(now), now.bad, now.of, now.week.bad, now.week.of], ["fair", 6, 84, 6, 14]); assert.equal(H.grade(often), "poor");   // a bad latest week alone isn't poor
  assert.equal(H.grade(f(i => i % 5 === 0, 21)), "");   // 3 weeks is too few
});
const setTo = (r, sched) => Object.assign(r, { sched });
test("set manager hours: judged by hours worked on those weekdays, and nothing outside them alerts", () => {
  const week = [0, 10, 10, 10, 10, 10, 5], wd = i => new Date(D[i] + "T12:00:00Z").getUTCDay();
  const g = (len, skip) => D.flatMap((d, i) => wd(i) === 0 || (skip || []).includes(i) ? [] : [p(d, "m", "Mgmt Hrly", 303 + i % 9, 303 + i % 9 + (wd(i) === 6 ? 5 : len) * 60)]), r = (len, skip, away) => setTo(bk(g(len, skip), away), week);
  const ok = r(10); assert.equal(S.flagged(ok).length, 0); assert.deepEqual([S.byShift(ok)[0].weeks[0].of, S.byShift(ok)[0].weeks[0].none.length], [6, 0]); assert.deepEqual([S.sum(ok, D[35], D[41]).gap, S.sum(ok, D[35], D[41]).open], [0, 55]);
  assert.equal(S.flagged(r(8)).length, 0); const low = r(7); assert.deepEqual([S.flagged(low)[0].all.none.length, S.flagged(low)[0].all.of], [30, 36]); assert.equal(S.sum(low, D[35], D[41]).gap, 15);   // 80% is enough, 70% isn't
  assert.equal(S.flagged(r(10, [0, 1, 2, 3, 4, 5])).length, 0);   // a week off isn't a pattern
  const off = [0, 7, 14, 21, 28, 35, 1, 8, 15]; assert.equal(S.flagged(r(10, off)).length, 1); assert.equal(S.flagged(r(10, off, () => true)).length, 0);   // 9 of 36 days; can't tell with no punches
  assert.equal(S.flagged(r(10, [0, 7, 14, 21, 1, 8, 15, 22, 2, 9])).length, 0);   // a clean latest week clears it
  assert.ok(S.flagged(bk(g(10))).length > 0);   // the same store around the clock
});
test("two managers at once count once, and hours after midnight go to their own day", () => {
  const two = setTo(bk(D.flatMap((d, i) => [p(d, "m", "Mgmt Hrly", 303 + i % 9, 603), p(d, "n", "Mgmt Hrly", 303 + i % 7, 603)])), [0, 10, 0, 0, 0, 0, 0]); assert.equal(S.byShift(two)[0].weeks[0].none.length, 1);
  const late = setTo(bk(D.flatMap((d, i) => [p(d, "m", "Mgmt Hrly", 1080, 1740 + i % 9)])), [0, 10, 0, 0, 0, 0, 0]); assert.equal(S.byShift(late)[0].weeks[0].none.length, 0);
});
test("when the GM usually starts comes from their own punches", () => {
  const r = cs(i => "s,100,300,3,S,h"); assert.equal(r.gm.sat != null && r.gm.wk >= 361 && r.gm.wk <= 370, true); assert.deepEqual(S.unpack(r).gm, r.gm);
});
test("manager hours are set per Director, or per District Manager with no Director; anyone unlisted gets Mon–Fri 10, Sat 5, Sun off", () => {
  const C = require("../cstore.js"), M = { directors: { d1: { name: "Dee Sample" } }, areaCoaches: { c1: { name: "Al Sample", assignedDirectorId: "d1" }, c2: { name: "Bea Sample" } },
    restaurants: { a: { storeNumber: "5", storeName: "Paradise Quick Stop 05", division: "cstore", assignedAreaCoachId: "c1" }, b: { storeNumber: "6", storeName: "Paradise Quick Stop 06", division: "cstore", assignedAreaCoachId: "c2" } } };
  C.build(M); globalThis.config = { cstoreMgrHours: { d1: [0, 10, 10, 10, 10, 10, 5] } };
  try { assert.deepEqual([C.mgrHours("PQS05"), C.mgrHours("PQS06")], [[0, 10, 10, 10, 10, 10, 5], [0, 10, 10, 10, 10, 10, 5]]); assert.deepEqual(C.mgrLeads().map(x => [x.name, x.stores.length, !!x.hours]), [["Bea Sample", 1, true], ["Dee Sample", 1, true]]); }
  finally { delete globalThis.config; }
  globalThis.config = { cstoreMgrHours: { c2: [], PQS05: [], PQS06: [0, 8, 8, 8, 8, 8, 0] } };   // one store's own beats its leader's
  try { assert.deepEqual([C.mgrHours("PQS05"), C.mgrHours("PQS06")], [null, [0, 8, 8, 8, 8, 8, 0]]); } finally { delete globalThis.config; }
});
