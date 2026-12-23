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
    { division: "carwash", storeName: "Paradise Car Wash #1", storeNumber: "#01" }, { division: "bk", storeName: "Burger King", storeNumber: "#101" }],
};
C.build(M);
const office = { role: "support", scope: "all" };
test("only C-stores, by code, under FindMi's Director and District Manager", () => {
  assert.deepEqual(C.rows(office).map(r => [r.code, r.do, r.dm]), [["PQS05", "Dee", "Ann"], ["STS", "", "Bob"], ["NVS", "Dee", ""]]);
});
test("each person sees only their own", () => {
  assert.deepEqual(codes({ role: "director", scope: "stores", refId: "fm_d1" }), ["PQS05", "NVS"]);
  assert.deepEqual(codes({ role: "director", scope: "stores", refId: "fm_d2" }), []);
  assert.deepEqual(codes({ role: "coach", scope: "stores", refId: "fm_b" }), ["STS"]);
  assert.deepEqual(codes({ role: "manager", scope: "stores", refId: "store_101" }), []);
  assert.equal(codes({ role: "admin", scope: "stores", adminScope: "cstore" }).length, 3);
  assert.deepEqual(codes({ role: "admin", scope: "stores", adminScope: "bk" }), []);
  assert.deepEqual(codes(null), []);
});
test("copies hold no pay or home ZIP, and no one from another business or above store level", () => {
  const hr = [{ f: "A", l: "One", s: "Paradise Quick Stop 05", d: "Team Member", h: "2025-01-01", n: "2024-01-01", y: 50000, z: "75001" },
    { f: "B", l: "Two", s: "Paradise Car Wash 1", d: "Team Member" }, { f: "C", l: "Three", s: "Burger King Paris", d: "Team Member" }, { f: "D", l: "Four", s: "Scarborough Travel Stop", d: "Above Store Leader" }];
  assert.deepEqual(C.copies(hr), { PQS05: [{ l: "One", f: "A", d: "Team Member", h: "2025-01-01", n: "2024-01-01" }] });
});
test("BK numbers are handed BK stores only", () => {
  globalThis.LM = { stores: { 101: { num: "101", name: "Paris", dmName: "Ann", doName: "Dee" } }, people: {} };
  globalThis.SESSION = office; const seen = [];
  const html = LMOrg.chart({ card: n => { seen.push(...n.stores.map(s => s.num)); return ""; }, focus: n => { seen.push(...n.stores.map(s => s.num)); return ""; } });
  assert.deepEqual([...new Set(seen)], ["101"]);
  assert.match(html, /1 Director of Operations · 1 store · 3 C-stores/);
});
test("a District Manager with no Director stands beside the Directors, with no empty Director over them", () => {
  globalThis.PLACE = {};
  assert.deepEqual(LMOrg.at().kids.map(k => [k.kind, k.name]), [["do", "Dee"], ["dm", "Bob"]]);
  globalThis.PLACE = { dm: "Bob" };
  const A = LMOrg.at(); assert.deepEqual([A.focus.name, A.above.map(n => n.name)], ["Bob", ["All Directors"]]);
  assert.doesNotMatch(LMOrg.chart({}).replace(/<[^>]*>/g, " "), /No Director/); assert.match(LMOrg.chart({}), /Up one level, to All Directors/);
  globalThis.PLACE = { store: "STS" }; assert.doesNotMatch(LMOrg.chart({}).replace(/<[^>]*>/g, " "), /No Director/);
});
