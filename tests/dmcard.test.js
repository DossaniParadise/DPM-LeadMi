/* What a District Manager's or Director's card says. Made-up people. Run: node --test tests/dmcard.test.js */
const test = require("node:test"), assert = require("node:assert");
const D = require("../dmcard.js");
const words = h => h.replace(/<[^>]+>/g, "|").split("|").map(x => x.trim()).filter(Boolean);

test("every line shows, in the same order, good ones and ones with no data too", () => assert.deepEqual(
  words(D.html({ shifts: { grade: "medium", note: "1 no manager" }, turn: null, clock: { grade: "good" }, hire: { grade: "poor", note: "22 people" } }, [{ text: "2 closer to home" }, null])),
  ["Hire", "Poor", "22 people", "Team punches", "Good", "Turnover", "No data yet", "Shifts", "Medium", "1 no manager", "2 closer to home"]));
test("by stores: none is good, one is medium, 2 or more and a quarter of them is poor", () =>
  assert.deepEqual([[0, 6], [1, 2], [2, 8], [2, 9], [3, 10]].map(x => D.byStores(...x)), ["good", "medium", "poor", "medium", "poor"]));
test("hiring: 3 or more a store on average is poor", () => assert.deepEqual([[0, 6], [15, 6], [18, 6]].map(x => D.byHire(...x)), ["good", "medium", "poor"]));
test("a line sorts by its word first, then by the number behind it", () => {
  const v = x => +/data-rankv="([^"]+)"/.exec(D.html({ hire: x }))[1];
  const L = [{ grade: "poor", v: 16 }, { grade: "good" }, { grade: "medium", v: 40 }, { grade: "poor", v: 23 }, { grade: "medium", v: 13 }];
  assert.deepEqual(L.map(x => [v(x), x.v || 0]).sort((a, b) => b[0] - a[0]).map(x => x[1]), [23, 16, 40, 13, 0]);
  assert.doesNotMatch(D.html({ hire: null }), /data-rank/);
});
test("shift managers: a badge with no word, fewest against the goal first", () => assert.match(D.html({ staff: { note: "9/12", v: .75 } }), /pill na".*data-rank="shift" data-rankv="0.75" data-low.*>9\/12</));
test("text from other files is escaped", () => assert.match(D.html({ hire: { grade: "poor", note: "<b>" } }), /&lt;b&gt;/));

test("shifts: uneven experience only matters where it's asked for, and never makes a line poor", () => {
  global.LMShiftLead = { group: () => ({ grade: "good", tip: "" }) }; global.LMShift = { group: () => ({ note: "2 uneven", v: 2, tip: "x" }) };
  assert.equal(D.shared({}).shifts.grade, "good");                      // C-stores
  assert.deepEqual([D.shared({}, () => 1).shifts.grade, D.shared({}, () => 1).shifts.note], ["medium", "2 uneven"]);
  // both lists: the one that sets the grade first, and the other says it doesn't
  global.LMShiftLead = { group: () => ({ grade: "poor", note: "2 of 8 no manager", why: "Poor: y.", tip: "• A: #1" }) }; global.LMShift = { group: () => ({ note: "1 uneven", v: 1, what: "z", tip: "• B: #2" }) };
  const s = D.shared({}, () => 1).shifts; assert.deepEqual([s.grade, s.why, s.tip], ["poor", "Poor: y.", "• A: #1\nNot part of the grade: 1 store has z.\n• B: #2"]);
  delete global.LMShiftLead; delete global.LMShift;
});

test("the hover says why a line has its word, first", () => {
  assert.equal(D.why(2, 8, "an open seat"), "Poor: 2 of 8 stores have an open seat."); assert.equal(D.why(1, 11, "an open seat"), "Medium: 1 of 11 stores has an open seat."); assert.equal(D.why(0, 5, "x"), "");
  assert.match(D.html({ shifts: { grade: "poor", note: "2 of 8 no manager", why: "Poor: x.", tip: "Stores:" } }), /data-tip="Poor: x\.\nStores:"/);
});
test("a store's card: every line stays, in the order given, even with nothing to say", () =>
  assert.deepEqual(words(D.lines([["Turnover", D.badge("Good", "ok", "x", "turnover", 0)], ["Shifts", ""]])), ["Turnover", "Good", "Shifts", "No data yet"]));
