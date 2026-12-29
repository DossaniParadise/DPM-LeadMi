/* Who reads and writes comments, and where they are kept. Made-up people. Run: node --test tests/comments.test.js */
const test = require("node:test"), assert = require("node:assert");
globalThis.LeadMiStaffing = { normName: s => s.toLowerCase() };
globalThis.findmi = { directors: { d: { name: "Dee Orr" } }, areaCoaches: { a: { name: "Dana Dunn" }, b: { name: "Drew Doyle" } } };
globalThis.LMCStore = { find: c => c === "PQS05" ? { managers: [{ name: "Grace Gill", title: "GM" }, { name: "Abe Ames", title: "Assistant General Manager" }] } : null };
const C = require("../comments.js");
const crew = { eid: "1", name: "Pat Doe", store: "101" }, gm = { eid: "2", name: "Al Roe", store: "101", gm: true }, dm = { eid: "3", name: "dana dunn", store: "101", gm: true }, dir = { eid: "4", name: "Dee Orr", store: "101" };
const S = (role, o) => Object.assign({ role, name: "Someone" }, o);

test("each role sees and leaves comments only on people below it", () => {
  const can = role => [crew, gm, dm, dir].map(p => { assert.equal(C.sees(p, S(role)), C.writes(p, S(role))); return C.sees(p, S(role)); });
  assert.deepEqual(can("manager"), [true, false, false, false]); assert.deepEqual(can("coach"), [true, true, false, false]); assert.deepEqual(can("director"), [true, true, true, false]);
  assert.equal(C.sees(gm, S("manager"), true), false, "not even as an editor");
  assert.equal(C.sees({ name: "Grace Gill", store: "PQS05" }, S("manager")), false, "the C-store GM FindMi lists, whatever the HR report calls them");
  assert.equal(C.sees({ name: "Don Dunn", store: "101" }, S("manager")), true, "a District Manager's last name isn't enough");
  assert.equal(C.sees({ name: "Abe Ames", store: "PQS05" }, S("manager")), true, "an AGM is below the GM");
});
test("the office sees all, writes only when ticked as an editor, and nobody writes while viewing as someone", () => {
  assert.equal(C.sees(dir, S("viewer")), true); assert.equal(C.writes(gm, S("viewer")), false); assert.equal(C.writes(dir, S("admin"), true), true); assert.equal(C.writes(crew, S("manager", { _sim: true })), false); assert.equal(C.sees(crew, null), false);
});
test("comments sit at the level of the person they're about, and follow people up and to their new store", () => {
  const who = { 1: crew, 2: gm, 3: dm, "cs_PQS05_a": { store: "PQS05", name: "A" } };
  const old = C.plan(who, [], { 1: { comments: " Good ", name: "Pat", at: 5 }, 2: { comments: "Late" }, 9: { comments: "left" }, 3: { code: "R" } }, () => "");
  assert.deepEqual(old.map(j => [j.id, j.col, j.bench, j.doc.text, j.doc.store]), [["1_5", "comments", "1", "Good", "101"], ["2_0", "comments_gm", "2", "Late", "101"]]);
  const one = o => C.plan(who, [Object.assign({ id: "x", col: "comments", eid: "1", store: "101", text: "t" }, o)], {}, id => id === "cs_PQS09_a" ? "cs_PQS05_a" : "")[0];
  assert.equal(one({}), undefined, "already in place"); assert.equal(one({ eid: "left", store: "103" }), undefined);
  assert.equal(one({ eid: "2", gm: true }).col, "comments_gm"); assert.equal("gm" in one({ eid: "2", gm: true }).doc, false); assert.equal(one({ eid: "3" }).col, "comments_dm");
  const left = one({ eid: "left", store: "103", gm: true }); assert.deepEqual([left.col, left.doc.eid, left.doc.store], ["comments_gm", "left", "103"], "a GM who left");
  assert.equal(one({ col: "comments_gm" }), undefined, "stepped down: stays with the District Manager");
  assert.deepEqual([one({ store: "102" }).doc.store, one({ store: "102" }).moved], ["101", true]);
  assert.deepEqual([one({ eid: "cs_PQS09_a", store: "PQS09" }).doc.eid, one({ eid: "cs_PQS09_a", store: "PQS09" }).doc.store], ["cs_PQS05_a", "PQS05"]);
});
