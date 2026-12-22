/* Who counts as "not clocking in". Made-up people. Run: node --test tests/clockin.test.js */
const test = require("node:test"), assert = require("node:assert");
require("../clockin.js");
const C = globalThis.LMClock;
const norm = s => String(s).toLowerCase().replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim();
const same = (a, b) => { const x = norm(a).split(" "), y = norm(b).split(" "); return x[x.length - 1] === y[y.length - 1] && x[0][0] === y[0][0]; };
const P = (store, empId, name, role, date, hours) => ({ store, empId, first: name.split(" ")[0], last: name.split(" ").slice(1).join(" "), role, date, hours });
const SAL = "Mgmt Salary", HR = "Mgmt Hrly", busy = n => P(n, "crew" + n, "Crew Person", "Crew", "2026-12-08", 8);
const span = [P("1", "x", "Edge Case", "Crew", "2026-12-01", 1), P("1", "x", "Edge Case", "Crew", "2026-12-18", 1)];   // Dec 1 to 18: the latest full week is Dec 7 to 13
const run = (managers, punches, o) => C.find(Object.assign({ managers, punches: span.concat(busy("1"), punches), people: {}, numOf: String, same, norm }, o));
const names = l => l.map(e => e.name);

test("the latest full week, Monday to Sunday", () => {
  assert.deepEqual(C.lastWeek("2026-12-01", "2026-12-18"), { from: "2026-12-07", to: "2026-12-13" });
  assert.deepEqual(C.lastWeek("2026-12-01", "2026-12-20"), { from: "2026-12-14", to: "2026-12-20" });
  assert.deepEqual(C.lastWeek("2026-12-01", "2026-12-19"), { from: "2026-12-14", to: "2026-12-20" });   // through Saturday counts
  assert.equal(C.lastWeek("2026-12-09", "2026-12-14"), null);
});

test("a GM with no punches is flagged at an assumed 50 hours; one who punches shows real hours", () => {
  const S = run({ 1: [{ name: "Ann Lee", title: "GM" }, { name: "Bo Park", title: "GM" }] }, [P("1", "b", "Bo Park", SAL, "2026-12-09", 9), P("1", "b", "Bo Park", SAL, "2026-12-10", 10)]).stores[1];
  assert.deepEqual(names(S.out), ["Ann Lee"]);
  assert.deepEqual(S.gm.map(g => [g.name, g.h, g.assumed]), [["Ann Lee", 50, true], ["Bo Park", 19, false]]);
});

test("a different spelling isn't a missing person", () => {
  const S = run({ 1: [{ name: "Cora Rand", title: "GM" }, { name: "Dee Fox", title: "AGM" }] }, [P("1", "c", "Cora Marsh", SAL, "2026-12-09", 9), P("2", "d", "Dee Fox", SAL, "2026-12-09", 7)]).stores[1];
  assert.deepEqual(names(S.out), []);
  assert.deepEqual(S.ok.map(e => [e.name, e.as, e.store, e.hours]), [["Cora Rand", "Cora Marsh", "1", 9], ["Dee Fox", "", "2", 7]]);
});

test("an hourly person who shares a first name doesn't hide a missing GM", () => {
  const S = run({ 1: [{ name: "Tess Ruiz", title: "GM" }] }, [P("1", "t", "Tess Rosa", "Crew", "2026-12-09", 8)]).stores[1];
  assert.deepEqual(names(S.out), ["Tess Ruiz"]);
});

test("AGMs: salaried ones count, hourly ones never, unknown ones are listed to check", () => {
  const S = run({ 1: [{ name: "Sal Ay", title: "AGM" }, { name: "Hal Bee", title: "AGM" }, { name: "Una Cee", title: "AGM" }] },
    [P("1", "s", "Sal Ay", SAL, "2026-12-05", 9), P("1", "h", "Hal Bee", HR, "2026-12-05", 9)]).stores[1];
  assert.deepEqual(names(S.out), ["Sal Ay"]); assert.deepEqual(names(S.check), ["Una Cee"]);
  assert.deepEqual(S.agm.find(a => a.name === "Hal Bee").h, 0);
});

test("not flagged: new, left, back since that week, or a store with no punches", () => {
  const r = run({ 1: [{ name: "New Guy", title: "GM" }, { name: "Gone Gal", title: "GM" }, { name: "Back Now", title: "GM" }], 2: [{ name: "No Data", title: "GM" }] },
    [P("1", "b", "Back Now", SAL, "2026-12-17", 9)],
    { people: { g: { name: "Gone Gal", store: "1", role: SAL, status: "inactive", lastSeen: "2026-11-01" } }, hiredOf: n => n === "New Guy" ? "2026-12-10" : "" });
  assert.deepEqual(names(r.stores[1].out), []); assert.deepEqual(names(r.stores[1].check), ["New Guy", "Gone Gal", "Back Now"]);
  assert.equal(r.stores[2].noData, true); assert.deepEqual(names(r.stores[2].out), []);
});
