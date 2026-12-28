/* Red or green for "vs Ideal" and "vs last year". Run: node --test tests/tone.test.js */
const test = require("node:test"), assert = require("node:assert");
globalThis.window = globalThis;
require("../org.js");
const T = globalThis.LMTone;
test("vs Ideal is red past 3% over or 10% under, green in between", () => {
  assert.deepEqual([0.04, 0.03, 0, -0.1, -0.11, -0.29].map(T.ideal), ["bad", "ok", "ok", "ok", "bad", "bad"]);
});
test("the color follows the rounded number on screen", () => {
  assert.deepEqual([0.034, 0.036, -0.104, -0.106].map(T.ideal), ["ok", "bad", "ok", "bad"]);
});
test("vs last year is green when level or up, red when down", () => {
  assert.deepEqual([0.09, 0, -0.004, -0.01].map(T.ly), ["ok", "ok", "ok", "bad"]);
});
test("nothing to judge has no color", () => { assert.deepEqual([T.ideal(null), T.ly(undefined), T.ideal(NaN)], ["", "", ""]); });
test("the words say which way is wrong", () => {
  assert.match(T.idealWhy(0.08), /Too many hours/); assert.match(T.idealWhy(-0.17), /Short on hours/); assert.match(T.idealWhy(-0.05), /fit/);
});
test("store numbers on a hover, in order; a C-store without a number goes by its name", () => {
  const cs = name => ({ cs: true, name });
  assert.equal(globalThis.LMOrg.nums([{ num: "1205", name: "Main St" }, { num: "310", name: "Oak" }]), "#310, #1205");
  assert.equal(globalThis.LMOrg.nums([cs("Sample Car Wash"), cs("Paradise Quick Stop #17"), cs("Paradise Quick Stop #04")]), "#04, #17, Sample Car Wash");
});
