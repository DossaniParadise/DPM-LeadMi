/* Reading a number off a store card, and the order it puts the stores in. Run: node --test tests/cardsort.test.js */
const test = require("node:test"), assert = require("node:assert");
const S = require("../cardsort.js");
const is = (text, key, v) => assert.deepEqual(S.read(text), { key, v }, text);

test("reads the number and what it is", () => {
  is("Inside sales last week $19,837", "inside sale last week", 19837); is("Transactions a day 423", "transaction a day", 423);
  is("−28% vs LY", "v ly", -28); is("+3% vs LY", "v ly", 3); is("This week $1.2M", "thi week", 1.2e6); is("Today $12.5K", "today", 12500); is("45 hrs", "hr", 45); is("Shift managers 3/4", "shift manager", .75);
});
test("the number is the one in bold", () => {
  assert.deepEqual(S.read("2 years ago $30.2k", "$30.2k"), { key: "year ago", v: 30200 }); assert.deepEqual(S.read("−28% vs LY", "−28%"), { key: "v ly", v: -28 }); assert.equal(S.read("Sales –", "–"), null);
});
test("one and many are the same number", () => { assert.equal(S.read("1 person").key, S.read("12 people").key); assert.equal(S.read("1 missing clock time").key, S.read("3 missing clock times").key); });
test("words with no number, and a goal of zero, aren't sortable", () => { assert.equal(S.read("average"), null); assert.equal(S.read("3/0"), null); assert.equal(S.read("3/–").v, 3); });
test("highest first, lowest first, then the usual order", () => {
  const c = [5, null, 9, 5, 0].map((v, i) => ({ v, i })), at = d => S.order(c, d).map(x => x.i);
  assert.deepEqual(at(-1), [2, 0, 3, 4, 1]); assert.deepEqual(at(1), [4, 0, 3, 2, 1]); assert.deepEqual(at(0), [0, 1, 2, 3, 4]);
});
