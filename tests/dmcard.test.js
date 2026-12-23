/* What a District Manager's card leaves out. Run: node --test tests/dmcard.test.js */
const test = require("node:test"), assert = require("node:assert");
const D = require("../dmcard.js"), p = (text, tone) => ({ text, tone, tip: "" });
const words = h => h.replace(/<[^>]+>/g, "|").split("|").map(x => x.trim()).filter(Boolean);
const rows = { turn: [p("17%", "ok")], hire: [p("13 people", "bad"), null], clock: [p("2 fair stores", "")], shifts: [p("1 store uneven", "warn")] };

test("only what needs action, in the same order every time", () => assert.deepEqual(words(D.html(rows, [p("2 closer to home", "")])), ["Hire", "13 people", "Shifts", "1 store uneven", "2 closer to home"]));
test("the opened District Manager shows all of it", () => assert.deepEqual(words(D.html(rows, [], true)), ["Hire", "13 people", "Clock-ins", "2 fair stores", "Turnover", "17%", "Shifts", "1 store uneven"]));
test("says so when nothing needs action, and nothing at all without data", () => {
  assert.deepEqual(words(D.html({ turn: [p("17%", "ok")] })), ["✓ Nothing needs action"]); assert.equal(D.html({ turn: [null] }), "");
});
test("text from other files is escaped", () => assert.match(D.html({ hire: [p("<b>", "bad")] }), /&lt;b&gt;/));
