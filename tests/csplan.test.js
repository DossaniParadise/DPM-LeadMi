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
test("a day's hours, hourly hours without salaried, the week against its limit", () => {
  const p = P.parse(rows), plan = { pos: p.pos, days: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(d => [d, p.grid])), cap: { h: 200 } };
  const d = P.dayOf(plan, 1); assert.strictEqual(d.hours, 8 + 24 + 10); assert.strictEqual(d.hourly, 32);
  assert.deepStrictEqual(P.vsCap(plan), { cap: 200, plan: 224, over: 24 });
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
