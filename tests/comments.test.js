/* Who reads and writes comments, and where they are kept. Made-up people. Run: node --test tests/comments.test.js */
const test = require("node:test"), assert = require("node:assert");
globalThis.LeadMiStaffing = { samePerson: (a, b) => a.toLowerCase() === b.toLowerCase() };
const C = require("../comments.js");
const crew = { eid: "1", name: "Pat Doe", store: "101" }, gm = { eid: "2", name: "Al Roe", store: "101", gm: true }, S = (role, o) => Object.assign({ role, name: "Someone" }, o);

test("a GM comments on everyone but the GM; District Managers and Directors on everyone but themselves", () => {
  assert.equal(C.writes(crew, S("manager")), true); assert.equal(C.writes(gm, S("manager"), true), false, "not even as an editor");
  for (const r of ["coach", "director"]) { assert.equal(C.writes(gm, S(r)), true); assert.equal(C.writes(crew, S(r, { name: "pat doe" }), true), false); }
});
test("the office only reads unless ticked as an editor, and nobody writes while viewing as someone", () => {
  assert.equal(C.writes(gm, S("viewer")), false); assert.equal(C.writes(gm, S("support"), true), true); assert.equal(C.writes(crew, S("manager", { _sim: true })), false); assert.equal(C.writes(crew, null), false);
});
test("old comment boxes move over, and comments follow people to their new store", () => {
  const who = { 1: { store: "101", gm: false }, 2: { store: "101", gm: true }, "cs_PQS05_a": { store: "PQS05", gm: false } };
  const old = C.plan(who, [], { 1: { comments: " Good ", name: "Pat", at: 5 }, 2: { comments: "Late" }, 9: { comments: "left" }, 3: { code: "R" } }, () => "");
  assert.deepEqual(old.map(j => [j.id, j.bench, j.doc.text, j.doc.store, j.doc.gm]), [["1_5", "1", "Good", "101", false], ["2_0", "2", "Late", "101", true]]);
  const one = o => C.plan(who, [Object.assign({ id: "x", eid: "1", store: "101", text: "t" }, o)], {}, id => id === "cs_PQS09_a" ? "cs_PQS05_a" : "")[0];
  assert.equal(one({}), undefined, "already in place"); assert.equal(one({ eid: "left", store: "103" }), undefined);
  assert.deepEqual([one({ store: "102" }).doc.store, one({ store: "102" }).moved], ["101", true]);
  assert.deepEqual([one({ eid: "cs_PQS09_a", store: "PQS09" }).doc.eid, one({ eid: "cs_PQS09_a", store: "PQS09" }).doc.store], ["cs_PQS05_a", "PQS05"]);
});
