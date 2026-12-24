/* C-stores in the tree: who sees them, whose people they are, and what's left out of the copies. Run: node --test tests/cstore.test.js */
const test = require("node:test"), assert = require("node:assert");
globalThis.window = globalThis; globalThis.addEventListener = () => {}; globalThis.dispatchEvent = () => {};
require("../cstore.js"); require("../org.js");
const C = globalThis.LMCStore, codes = S => C.rows(S).map(r => r.code);
const M = {
  directors: { d1: { name: "Dee" }, d2: { name: "Dan" } },
  areaCoaches: { a: { name: "Ann", assignedDirectorId: "d1" }, b: { name: "Bob", assignedDirectorId: "" } },
  restaurants: [
    { division: "cstore", storeName: "Paradise Quick Stop #05", storeNumber: "#05", assignedAreaCoachIds: ["a"], assignedDirectorId: "d1" },
    { division: "cstore", storeName: "Scarborough Travel Stop", storeNumber: "#STS", assignedAreaCoachIds: ["b"] },
    { division: "cstore", storeName: "Lakeview Store", storeNumber: "LVS", assignedDirectorId: "d1" },
    { division: "cstore", storeName: "Nashville Store", storeNumber: "NVS", assignedDirectorId: "d1" },   // never in LeadMi
    { division: "carwash", storeName: "Paradise Car Wash #1", storeNumber: "#01", assignedAreaCoachIds: ["b"] }, { division: "bk", storeName: "Burger King", storeNumber: "#101" }],
};
C.build(M);
const office = { role: "support", scope: "all" };
test("only C-stores and car washes, by code, under FindMi's Director and District Manager", () => {
  assert.deepEqual(C.rows(office).map(r => [r.code, r.do, r.dm]), [["PQS05", "Dee", "Ann"], ["STS", "", "Bob"], ["LVS", "Dee", ""], ["PCW01", "", "Bob"]]);
});
test("the Nashville store is never in LeadMi, and files that still have it skip it without a word", () => {
  assert.equal(C.find("NVS"), null); assert.deepEqual(["Nashville Store", "NVS", "Somewhere Else"].map(C.codeByName), [null, null, ""]);
});
test("each person sees only their own", () => {
  assert.deepEqual(codes({ role: "director", scope: "stores", refId: "fm_d1" }), ["PQS05", "LVS"]);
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
  LMOrg.setShow("cs"); assert.deepEqual(nums(), ["LVS", "PCW01", "PQS05", "STS"]); assert.equal(LMOrg.atCs(), true);
  LMOrg.go({ store: "101" }); assert.equal(nums().length, 5, "opening a hidden store goes back to All");
  LMOrg.setShow("cs"); globalThis.SESSION = { role: "admin", scope: "stores", adminScope: "bk", stores: new Set(["101"]) };
  assert.deepEqual(nums(), ["101"]); assert.doesNotMatch(LMOrg.chart({}), /data-orgshow/);
  LMOrg.setShow("all"); globalThis.SESSION = office;
});
const css = () => { globalThis.LMComments = require("../comments.js"); require("../staffing.js"); globalThis.LeadMiStaffing.css = () => {}; globalThis.LeadMiStaffing._bench.unsub = () => {}; return globalThis.LeadMiStaffing; };
const person = (f, l, s, d, n) => ({ f, l, s, d, n: n || "2024-01-01", h: "", y: 50000, z: "75001" }), P5 = "Paradise Quick Stop 05";
const opened = num => C.panel({ kind: "store", num, stores: [{ num, cs: true }] });
test("an opened C-store uses Bench Plan's boxes and cards, High Potential included, with no goals or open seats", () => {
  css(); globalThis.PLACE = {}; globalThis.LM = { stores: {}, people: {}, hrRows: [person("A", "One", P5, "Team Member")] };
  const h = opened("PQS05");
  assert.equal((h.match(/class="stf-bk /g) || []).length, 5); assert.equal((h.match(/class="stf-tile /g) || []).length, 1); assert.match(h, /data-bk="hipo"/);
  assert.match(h, /A One/); assert.match(h, /data-eid="cs_PQS05_a-one"/); assert.doesNotMatch(h, /goal \d|Hire|Open seat|extra|50000|75001/);
});
test("notes, the high potential flag and codes show on a C-store person's card", () => {
  const B = css()._bench; B.docs = { "cs_PQS05_a-one": { fmStore: "PQS05", comments: "Great with customers", hipo: true, code: "AR" } };
  const h = opened("PQS05"); assert.match(h, /Great with customers/); assert.equal((h.match(/data-eid="cs_PQS05_a-one"/g) || []).length, 2, "in Team Members and in High Potential");
  assert.match(h, /1 at risk/); B.docs = {};
});
test("a C-store with two GMs and no AGM doesn't claim a GM covers the AGM seat: nobody has said C-stores need one", () => {
  css(); globalThis.LM = { hrRows: [person("G", "One", P5, "General Manager"), person("H", "Two", P5, "General Manager")] }; assert.doesNotMatch(opened("PQS05"), /Covered by/);
});
test("two people with one name at a store have their own notes, whatever order the report lists them in", () => {
  const a = person("Jo", "Lee", P5, "Team Member", "2020-01-01"), b = person("Jo", "Lee", P5, "Shift Manager", "2023-01-01");
  const ids = L => { globalThis.LM = { hrRows: L }; return Object.fromEntries(C.roster("PQS05").map(x => [x.row.n, x.id])); };
  assert.deepEqual(ids([a, b]), { "2020-01-01": "cs_PQS05_jo-lee", "2023-01-01": "cs_PQS05_jo-lee-2" }); assert.deepEqual(ids([b, a]), ids([a, b]));
});
test("notes follow someone to their new C-store, and only when it's clear where they went", () => {
  const docs = { "cs_PQS05_a-one": { comments: "x" }, target_101: {}, 12345: {} }, STS = "Scarborough Travel Stop";
  globalThis.LM = { hrRows: [person("A", "One", STS, "Team Member")] };
  assert.deepEqual(C.moves(docs), [{ from: "cs_PQS05_a-one", to: "cs_STS_a-one", code: "STS" }]);
  assert.deepEqual(C.moves({ ...docs, "cs_STS_a-one": {} }), [], "already has notes there");
  globalThis.LM = { hrRows: [person("A", "One", STS, "Team Member"), person("A", "One", P5, "Team Member")] }; assert.deepEqual(C.moves(docs), [], "still at the old store");
  globalThis.LM = { hrRows: [person("B", "Two", STS, "Team Member")] }; assert.deepEqual(C.moves(docs), [], "no longer listed anywhere");
});
test("Consider Promoting? compares C-store people with C-store people in the same job", () => {
  const S = css(), yrs = y => new Date(Date.now() - y * 365.25 * 864e5).toISOString().slice(0, 10);
  globalThis.LM = { hrRows: [...Array.from({ length: 20 }, (_, i) => person("T" + i, "Crew", P5, "Team Member", yrs(i / 10))), person("Old", "Lead", P5, "Shift Manager", yrs(15))] };
  S.promo().saved = { brands: { bk: { m: 1 }, cstore: { m: 20 } }, shift: {} };
  const h = opened("PQS05"); assert.equal((h.match(/Consider Promoting\?/g) || []).length, 3, "past 20 months, not Burger King's 1, and no cutoff for a handful of shift managers");
  assert.match(h, /longer than 90% of C-store team members/); S.promo().saved = null; globalThis.LM = { stores: {}, people: {}, hrRows: [] };
});
test("stores with no District Manager stay under their own Director", () => {
  globalThis.LM = { stores: { 102: { num: "102", name: "Lakeside", dmName: "No District Manager", doName: "Abe" } }, people: {} };
  for (const [d, num] of [["Dee", "LVS"], ["Abe", "102"]]) {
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
