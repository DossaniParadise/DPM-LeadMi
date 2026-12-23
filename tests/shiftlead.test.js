/* Which shifts count as having no leader. Made-up people. Run: node --test tests/shiftlead.test.js */
const test = require("node:test"), assert = require("node:assert");
const S = require("../shiftlead.js"), { changes } = require("../shifts.js"), A = require("../autofill.js");
const D = Array.from({ length: 14 }, (_, i) => "2026-12-" + String(i + 1).padStart(2, "0"));
const t = (d, m) => { const x = new Date(Date.parse(d + "T00:00:00Z") + m * 6e4).toISOString(); return x.slice(0, 16); };
const p = (date, empId, role, a, b, o) => Object.assign({ store: "1", date, empId, role, inAt: a == null ? "" : t(date, a), outAt: b == null ? "" : t(date, b), adj: "" }, o);
const crew = D.flatMap(d => [p(d, "c", "Crew", 300, 900), p(d, "e", "Crew", 900, 1500)]), bk = (L, away) => S.bkFind([...crew, ...L], x => x, A.check, away)["1"];
const none = r => Object.fromEntries(r.parts.map(x => [x.name, x.none.length])), maybe = r => Object.fromEntries(r.parts.map(x => [x.name, x.maybe]));

test("a shift counts as covered only when a leader is on for more than half of it", () => {
  const r = bk(D.map((d, i) => p(d, "m", "Mgmt Hrly", 303 + i, 1100 + i)));   // to about 6:20 PM
  assert.deepEqual(none(r), { Breakfast: 0, Lunch: 0, Snack: 0, Dinner: 14, "Late night": 14 }); assert.deepEqual(S.flagged(r).map(x => x.name), ["Dinner", "Late night"]);
});
test("two leaders can cover a shift between them, and it's the time the store was staffed that counts", () => {
  const r = bk(D.flatMap((d, i) => [p(d, "m", "Mgmt Salary", 303 + i, 900 + i), p(d, "n", "Mgmt Hrly", 890 + i, 1400 + i)]));
  assert.equal(S.flagged(r).length, 0); assert.equal(none(r)["Late night"], 0);   // on to 11:20 PM, crew to 1 AM
});
test("flagged at about once a week and 3 times or more", () => {
  const f = n => S.flagged({ parts: [{ name: "Lunch", of: 18, none: D.slice(0, n), maybe: 0 }] }).length;
  assert.deepEqual([f(2), f(3)], [0, 1]); assert.equal(S.flagged({ parts: [{ of: 28, none: D.slice(0, 3) }] }).length, 0);
});
test("can't tell: a missed punch that day, auto-filled times, or a manager with no punches", () => {
  const day = D.map((d, i) => p(d, "m", "Mgmt Hrly", 303 + i, 1262 + i));
  assert.deepEqual([none(bk(day))["Late night"], maybe(bk(day))["Late night"]], [14, 0]);
  const lost = bk([...day, p(D[2], "n", "Mgmt Hrly", 1000, null)]); assert.deepEqual([none(lost)["Late night"], maybe(lost)["Late night"]], [13, 1]);
  const auto = bk(D.slice(0, 10).map(d => p(d, "g", "Mgmt Salary", 480, 1080))); assert.deepEqual([none(auto).Lunch, maybe(auto).Lunch], [4, 10]);
  const away = bk(day, () => true); assert.deepEqual([none(away)["Late night"], maybe(away)["Late night"]], [0, 14]);
});
test("C-stores: around the clock, with the night after midnight counted on the day it started", () => {
  const punches = {}, open = {}; D.forEach((d, i) => { punches[d.slice(5)] = [`g,${361 + i},${845 + i},8,G,s`, "a,360,840,8,T,h", "b,840,1320,8,T,h", i % 2 ? "c,1320,1800,8,T,h" : "c,1320,1439,2,T,h", i % 2 ? "" : "x,1440,1800,6,T,h", i === 5 ? "g,1450,1790,6,S,h" : ""].filter(Boolean).join(";"); });
  const docs = [{ store: "PQS01", year: "2026", people: { g: "Lee, Ann" }, punches, open }], run = m => S.csFind(docs, "2026-12-14", A.check, changes, m).PQS01, r = run({ PQS01: ["Ann Lee-Roe"] });
  assert.deepEqual(r.parts.map(x => [x.name, x.a, x.b]), [["Day", 360, 840], ["Afternoon", 840, 1320], ["Night", 1320, 1800]]);
  assert.deepEqual(none(r), { Day: 0, Afternoon: 13, Night: 12 }); assert.equal(r.to, "2026-12-13"); assert.ok(!r.parts[2].none.includes("2026-12-06"));
  assert.deepEqual(none(run({ PQS01: ["Bo Diaz"] })), { Day: 0, Afternoon: 0, Night: 0 });
});
test("a store that closes at night has no night shift, and hours with no clock times can't tell", () => {
  const punches = {}; D.forEach(d => { punches[d.slice(5)] = "a,480,900,7,T,h;b,900,1260,6,T,h;g,,,8,G,s"; });
  const r = S.csFind([{ store: "PQS02", year: "2026", people: { g: "Lee, Ann" }, punches }], "2026-12-14", A.check, changes, {}).PQS02;
  assert.ok(!r.parts.some(x => x.name === "Night")); assert.equal(S.flagged(r).length, 0); assert.equal(maybe(r).Day, 13);
});
