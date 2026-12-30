// node --test tests/csplan.test.js
const test = require("node:test"), assert = require("node:assert");
const P = require("../csplan.js");
const hrs = ["05am - 6am", "06am - 7am", "07am - 8am", "08am - 9am", "09am - 10am", "10am - 11am", "11am - 12pm", "12pm - 1pm", "01pm - 2pm", "02pm - 3pm", "03pm - 4pm", "04pm - 5pm",
  "05pm - 6pm", "06pm - 7pm", "07pm - 8pm", "08pm - 9pm", "09pm - 10pm", "10pm - 11pm", "11pm - 12am", "12am - 1am", "1am - 2am", "2am - 3am", "3am - 4am", "4am - 5am"];
// a made-up grid in the shape of Rick's files: no real pay
const rows = [["TEST  PQS # 7"], ["", "Kitchen", "Cashier 1", "Cleaning\nstocking", "GM\n", "Weekend Hours", "TOTAL", "Avg.\nPay Rate"]]
  .concat(hrs.map((h, i) => [h, i < 8 ? 1 : "", 1, "", i >= 1 && i <= 10 ? 1 : "", "", "=SUM(B3:E3)", i ? "" : 9.5]))
  .concat([["", "", "", "", "", 2], ["Daily Hours", "", 40], ["Manager's Salary", "", 1000], ["Tax and Benefits", "", 100]]);

test("reads a labor module: positions, hours, the GM as salaried, pay apart", () => {
  const p = P.parse(rows);
  assert.deepStrictEqual(p.pos, [{ n: "Kitchen", s: false }, { n: "Cashier 1", s: false }, { n: "GM", s: true }]);   // empty Cleaning column dropped
  assert.strictEqual(p.grid[0][5], 1); assert.strictEqual(p.grid[0][13], 0); assert.strictEqual(p.grid[1].reduce((a, b) => a + b), 24);
  assert.strictEqual(p.rate, 9.5); assert.strictEqual(p.salary, 1000); assert.strictEqual(p.benefits, 100);
  assert.strictEqual(P.codeOf("PQS7.xlsx"), "PQS07"); assert.strictEqual(P.codeOf("x", "Pittsburg  PQS # 15"), "PQS15");
});
test("a day's hours, hourly hours without salaried, the week against its limit with the manager on both sides", () => {
  const p = P.parse(rows), plan = { pos: p.pos, days: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(d => [d, p.grid])), cap: { h: 200 } };
  const d = P.dayOf(plan, 1); assert.strictEqual(d.hours, 8 + 24 + 10); assert.strictEqual(d.hourly, 32);
  assert.deepStrictEqual(P.vsCap(plan), { h: 200, sal: 70, cap: 270, plan: 294, over: 24 });   // the salaried GM on both sides
  const back = P.toPlan(P.toDoc(Object.assign({ code: "PQS07" }, plan))); assert.deepStrictEqual(back.days[3], p.grid); assert.deepStrictEqual(back.cap, { h: 200 });
});
test("day tabs: Mon–Thu, Fri, Sat, Sun; a saved plan whose Mon–Thu differ is flagged", () => {
  assert.deepStrictEqual(P.GROUPS.map(g => g.n), ["Mon–Thu", "Fri", "Sat", "Sun"]);
  const p = P.parse(rows), plan = { pos: p.pos, days: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(d => [d, p.grid])) };
  assert.strictEqual(P.mixed(plan), false);
  plan.days[3] = p.grid.map(g => g.map(() => 0)); assert.strictEqual(P.mixed(plan), true);
});
test("hours badge: under, at (within 2%) or over the limit", () => {
  assert.deepStrictEqual(P.side(300, 300), { k: "at", d: 0 }); assert.deepStrictEqual(P.side(305, 300), { k: "at", d: 0 });
  assert.deepStrictEqual(P.side(320, 300), { k: "over", d: 20 }); assert.deepStrictEqual(P.side(280, 300), { k: "under", d: 20 });
});
test("salaried seats follow the manager hours: Sunday off, Saturday 5, a later file can't bring them back", () => {
  const p = P.parse(rows), plan = { code: "PQS07", pos: p.pos, days: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(d => [d, p.grid])) };
  const was = global.LMCStore; global.LMCStore = { mgrHours: () => [0, 10, 10, 10, 10, 10, 5] };
  try {
    const f = P.fit(plan, "PQS07"), gm = d => f.days[d][2], sum = g => g.reduce((a, b) => a + b, 0);
    assert.strictEqual(sum(gm(0)), 0); assert.strictEqual(sum(gm(6)), 5); assert.strictEqual(sum(gm(1)), 10);
    assert.deepStrictEqual(gm(6).map((v, h) => v ? h : -1).filter(h => h >= 0), [6, 7, 8, 9, 10]);   // the first 5 hours of the 6am shift
    assert.deepStrictEqual(f.days[0][1], p.grid[1]);   // hourly seats untouched
    assert.strictEqual(P.dayOf(f, 0).hours, 8 + 24);
    assert.strictEqual(P.mgrWords("PQS07"), "Salaried hours follow the manager hours in Settings → Stores: Mon–Fri 10, Sat 5, Sun off.");
    global.LMCStore = { mgrHours: () => null };   // around the clock: the plan as it is
    assert.strictEqual(P.fit(plan, "PQS07"), plan);
  } finally { global.LMCStore = was; }
});
test("a plan with no salaried seat adds nothing to the limit", () => {
  const p = P.parse(rows), pos = p.pos.map(x => Object.assign({}, x, { s: false }));
  const V = P.vsCap({ pos, days: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(d => [d, p.grid])), cap: { h: 300 } });
  assert.deepStrictEqual(V, { h: 300, sal: 0, cap: 300, plan: 294, over: -6 });
});
test("hovering an hour lists who usually works it, most often first, of how many days", () => {
  const was = global.LMTurnover;
  global.LMTurnover = { who: () => ({ from: "2026-11-09", to: "2026-12-20", names: { a: "Ann S.", b: "Bo T." }, by: { 0: { 7: "b:2,a:5" }, 1: { 7: "a:6" }, 2: { 7: "a:5,b:1" } } }) };
  try {
    assert.strictEqual(P.whoTip("PQS09", [0], 7), "Usually on 7am – 8am, Suns, Nov 9 – Dec 20:\nAnn S., 5 of 6\nBo T., 2 of 6");
    assert.ok(P.whoTip("PQS09", [1, 2, 3, 4], 7).includes("Ann S., 11 of 24\nBo T., 1 of 24"));
    assert.ok(P.whoTip("PQS09", [6], 7).endsWith("Nobody punched in this hour."));
  } finally { global.LMTurnover = was; }
});

// a made-up workbook in the shape of Vishal's: one tab per store, a Crew / AGM / GM summary right of TOTAL, a header merged over two columns, a half person
test("a workbook with a tab per store: each tab is its own plan, the summary right of TOTAL isn't a position", () => {
  const tab = (title, extra) => [[title], ["", "Cashier 1", "Stocking\nCleaning/ weekend", "", "GM", "Weekend Hours", "TOTAL", "Avg.\nPay Rate", "", "", "Crew", "AGM", "GM", "Total"]]
    .concat(hrs.map((h, i) => [h, 1, "", i >= 8 && i <= 15 ? 1 : "", i < 10 ? (i === 9 ? extra : 1) : "", "", "", "", "", "Weekday Hours", 40, 0, 0, 40]));
  const sheets = { "P1-Hrly Post": tab("PQS #1", 1), "PCW 1 ": tab("Paradise Car Wash", 1), "Scarborough ": tab("Scarborough Travel Center", 0.5), "7-11 Post": tab("Some Other Store", 1), "New Weekly Hours": [["Store", "Hours"]] };
  const X = { utils: { sheet_to_json: ws => ws } }, wb = { SheetNames: Object.keys(sheets), Sheets: sheets };
  const L = P.fromBooks(X, wb, "Labor Modules 2027.xlsx");
  assert.deepStrictEqual(L.map(p => p.code), ["PQS01", "PCW01", "STS", ""]);   // the last one is picked by hand
  const p = L[0];
  assert.deepStrictEqual(p.pos.map(x => x.n), ["Cashier 1", "Stocking Cleaning/ weekend", "GM"]);   // no Crew / AGM / GM from the summary
  assert.strictEqual(p.grid[1].reduce((a, b) => a + b), 8); assert.strictEqual(p.half, 0);
  assert.strictEqual(L[2].half, 1); assert.strictEqual(L[2].grid[2][14], 1);   // half a person shows as one, and is counted
  assert.strictEqual(P.codeOf("x", "Scarborough Car Wash"), "SCW");
  assert.strictEqual(P.fromBook(X, wb, "x.xlsx").code, "PQS01");
});
