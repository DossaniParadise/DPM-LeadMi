/* C-stores in the tree: who sees them, whose people they are, and what's left out of the copies. Run: node --test tests/cstore.test.js */
const test = require("node:test"), assert = require("node:assert");
globalThis.window = globalThis;
require("../cstore.js"); require("../org.js");
const C = globalThis.LMCStore, codes = S => C.rows(S).map(r => r.code);
const M = {
  directors: { d1: { name: "Dee" }, d2: { name: "Dan" } },
  areaCoaches: { a: { name: "Ann", assignedDirectorId: "d1" }, b: { name: "Bob", assignedDirectorId: "" } },
  restaurants: [
    { division: "cstore", storeName: "Paradise Quick Stop #05", storeNumber: "#05", assignedAreaCoachIds: ["a"], assignedDirectorId: "d1" },
    { division: "cstore", storeName: "Scarborough Travel Stop", storeNumber: "#STS", assignedAreaCoachIds: ["b"] },
    { division: "cstore", storeName: "Nashville Store", storeNumber: "NVS", assignedDirectorId: "d1" },
    { division: "carwash", storeName: "Paradise Car Wash #1", storeNumber: "#01", assignedAreaCoachIds: ["b"] }, { division: "bk", storeName: "Burger King", storeNumber: "#101" }],
};
C.build(M);
const office = { role: "support", scope: "all" };
test("only C-stores and car washes, by code, under FindMi's Director and District Manager", () => {
  assert.deepEqual(C.rows(office).map(r => [r.code, r.do, r.dm]), [["PQS05", "Dee", "Ann"], ["STS", "", "Bob"], ["NVS", "Dee", ""], ["PCW01", "", "Bob"]]);
});
test("each person sees only their own", () => {
  assert.deepEqual(codes({ role: "director", scope: "stores", refId: "fm_d1" }), ["PQS05", "NVS"]);
  assert.deepEqual(codes({ role: "director", scope: "stores", refId: "fm_d2" }), []);
  assert.deepEqual(codes({ role: "coach", scope: "stores", refId: "fm_b" }), ["STS", "PCW01"]);
  assert.deepEqual(codes({ role: "manager", scope: "stores", refId: "store_101" }), []);
  assert.deepEqual(codes({ role: "manager", scope: "stores", refId: "store_PQS05", stores: new Set(["PQS05"]) }), ["PQS05"]);
  assert.equal(codes({ role: "admin", scope: "stores", adminScope: "cstore" }).length, 4);
  assert.deepEqual(codes({ role: "admin", scope: "stores", adminScope: "bk" }), []);
  assert.deepEqual(codes(null), []);
});
test("copies hold no pay or home ZIP, and no one from another business or above store level", () => {
  const hr = [{ f: "A", l: "One", s: "Paradise Quick Stop 05", d: "Team Member", h: "2025-01-01", n: "2024-01-01", y: 50000, r: 12.5, z: "75001" },
    { f: "B", l: "Two", s: "Paradise Car Wash 1", d: "Team Member" }, { f: "C", l: "Three", s: "Burger King Paris", d: "Team Member" }, { f: "D", l: "Four", s: "Scarborough Travel Stop", d: "Above Store Leader" }];
  assert.deepEqual(C.copies(hr), { PQS05: [{ l: "One", f: "A", d: "Team Member", h: "2025-01-01", n: "2024-01-01" }], PCW01: [{ l: "Two", f: "B", d: "Team Member", h: "", n: "" }] });
});
test("BK numbers are handed BK stores only", () => {
  globalThis.LM = { stores: { 101: { num: "101", name: "Paris", dmName: "Ann", doName: "Dee" } }, people: {} };
  globalThis.SESSION = office; const seen = [];
  const html = LMOrg.chart({ card: n => { seen.push(...n.stores.map(s => s.num)); return ""; }, focus: n => { seen.push(...n.stores.map(s => s.num)); return ""; } });
  assert.deepEqual([...new Set(seen)], ["101"]);
  assert.match(html, /1 Director of Operations · 1 store · 4 C-stores/);
});
test("a District Manager with no Director stands beside the Directors, with no empty Director over them", () => {
  globalThis.PLACE = {};
  assert.deepEqual(LMOrg.at().kids.map(k => [k.kind, k.name]), [["do", "Dee"], ["dm", "Bob"]]);
  globalThis.PLACE = { dm: "Bob" };
  const A = LMOrg.at(); assert.deepEqual([A.focus.name, A.above.map(n => n.name)], ["Bob", ["All Directors"]]);
  assert.doesNotMatch(LMOrg.chart({}).replace(/<[^>]*>/g, " "), /No Director/); assert.match(LMOrg.chart({}), /Up one level, to All Directors/);
  globalThis.PLACE = { store: "STS" }; assert.doesNotMatch(LMOrg.chart({}).replace(/<[^>]*>/g, " "), /No Director/);
});
test("the toggle shows one kind of store at a time, and only to someone with both", () => {
  globalThis.PLACE = {}; const nums = () => LMOrg.stores().map(s => s.num).sort();
  assert.match(LMOrg.chart({}), /data-orgshow="ff"/); assert.equal(nums().length, 5);
  LMOrg.setShow("ff"); assert.deepEqual(nums(), ["101"]); assert.equal(LMOrg.atCs(), false); assert.doesNotMatch(LMOrg.chart({}), /C-stores?, not in/);
  LMOrg.setShow("cs"); assert.deepEqual(nums(), ["NVS", "PCW01", "PQS05", "STS"]); assert.equal(LMOrg.atCs(), true);
  LMOrg.go({ store: "101" }); assert.equal(nums().length, 5, "opening a hidden store goes back to All");
  LMOrg.setShow("cs"); globalThis.SESSION = { role: "admin", scope: "stores", adminScope: "bk", stores: new Set(["101"]) };
  assert.deepEqual(nums(), ["101"]); assert.doesNotMatch(LMOrg.chart({}), /data-orgshow/);
  LMOrg.setShow("all"); globalThis.SESSION = office;
});
test("an opened C-store uses Bench Plan's boxes and cards, with no goals or open seats", () => {
  globalThis.LM = { stores: {}, people: {}, hrRows: [{ f: "A", l: "One", s: "Paradise Quick Stop 05", d: "Team Member", n: "2024-01-01", y: 50000, z: "75001" }] };
  const h = C.panel({ kind: "store", num: "PQS05", stores: [{ num: "PQS05", cs: true }] });
  assert.equal((h.match(/class="stf-bk /g) || []).length, 4); assert.equal((h.match(/class="stf-tile"/g) || []).length, 1);
  assert.match(h, /A One/); assert.doesNotMatch(h, /goal \d|Hire|Open seat|extra|50000|75001/);
});
test("stores with no District Manager stay under their own Director", () => {
  globalThis.LM = { stores: { 102: { num: "102", name: "Lakeside", dmName: "No District Manager", doName: "Abe" } }, people: {} };
  for (const [d, num] of [["Dee", "NVS"], ["Abe", "102"]]) {
    globalThis.PLACE = { do: d, dm: "No District Manager" }; const A = LMOrg.at();
    assert.deepEqual([A.place.do, A.kids.map(k => k.num)], [d, [num]]);
  }
});
test("pay shows only when canSeePay says so: hourly as a rate, salaried on hover", () => {
  const hourly = { r: 12.5 }, salaried = { y: 52000 };
  assert.deepEqual([C.payOf(hourly), C.payOf(salaried)], ["", ""]);
  global.canSeePay = () => false; assert.deepEqual([C.payOf(hourly), C.payOf(salaried)], ["", ""]);
  global.canSeePay = () => true; assert.match(C.payOf(hourly), />\$12\.50</); assert.match(C.payOf(salaried), /\$52,000 a year">salary</); assert.equal(C.payOf({}), "");
  delete global.canSeePay;
});
