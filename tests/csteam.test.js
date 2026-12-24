/* What C-store punches say about each person: usual shift, floaters, managers not clocking in. Made-up people only. Run: node --test tests/csteam.test.js */
const test = require("node:test"), assert = require("node:assert");
const T = require("../csteam.js"), S = require("../shifts.js"); globalThis.window = globalThis; require("../floaters.js");
const to = "2026-12-23", from = "2026-11-06";   // a Wednesday; the last full week ends Sunday, December 20
const add = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dow = iso => new Date(iso + "T12:00:00Z").getUTCDay(), days = Array.from({ length: T.DAYS }, (_, i) => add(from, i));
const X = { changes: S.changes, find: globalThis.LMFloat.find, nameOf: c => "Store " + c };
const doc = (store, people, f, map) => ({ store, year: "2026", people, [map || "punches"]: Object.fromEntries(days.map(d => [d.slice(5), Object.keys(people).map(k => f(k, d)).filter(Boolean).join(";")])) });
const on = f => days.map(f).join(""), judge = (o, hours, hired, last) => T.judge({ on: o, h: [50, 50, 50, 50, 50, 50], last: last || "" }, { from, to }, hours || null, hired || "");
const OFF_SUN = [0, 10, 10, 10, 10, 10, 5];

test("an hourly person's usual shift goes by their own store's changeover times", () => {
  const D = doc("A", { a: "Early, Ann", b: "Late, Bo", c: "Both, Cy" }, (k, d) => dow(d) % 2 ? `${k},${k === "b" || (k === "c" && d > "2026-12-01") ? "840,1320" : "360,840"},8,T,h` : "");
  const r = T.csFind([D], to, null, { A: [{ name: "Ann Early" }, { name: "Bo Late" }, { name: "Cy Both" }, { name: "Never Punched" }] }, { ...X, changes: () => [360, 840, 1320] }).A;
  assert.equal(r.sh, null, "too few days to say anything");
  const E = doc("A", { a: "Early, Ann", b: "Late, Bo", c: "Both, Cy" }, (k, d) => `${k},${k === "b" || (k === "c" && d > "2026-12-01") ? "840,1320" : "360,840"},8,T,h`);
  const q = T.csFind([E], to, null, { A: [{ name: "Ann Early" }, { name: "Bo Late" }, { name: "Cy Both" }, { name: "Never Punched" }] }, X).A;
  assert.deepEqual([q.p["ann-early"].u[0], q.p["bo-late"].u[0], q.p["cy-both"].u[0]], [0, 1, -1]); assert.equal(q.p["never-punched"], undefined);
});
test("clock times that look auto-filled get no usual shift", () => {
  const r = T.csFind([doc("A", { a: "Early, Ann" }, k => `${k},360,840,8,T,h`)], to, () => true, { A: [{ name: "Ann Early" }] }, X).A;
  assert.deepEqual(r.p, {});
});
test("floaters: two C-stores back and forth, listed at both, under their main store's Bench Plan id", () => {
  const P = { f: "Floats, Flo" }, r = T.csFind([doc("A", P, (k, d) => dow(d) === 1 || dow(d) === 2 ? k + ",360,840,8,T,h" : ""), doc("B", P, (k, d) => dow(d) === 4 ? k + ",360,840,8,T,h" : "")], to, null, { A: [{ name: "Flo Floats" }] }, X);
  assert.deepEqual([r.A.fl.rows.length, r.B.fl.rows.length], [1, 1]); const x = r.B.fl.rows[0];
  assert.deepEqual([x.e, x.home, x.kind, x.stores.map(s => s.name)], ["cs_A_flo-floats", "A", "floats", ["Store A", "Store B"]]);
});
test("a salaried manager's days, by name or by a changed last name, and never their pay", () => {
  const D = doc("A", { g: "Newname, Gia" }, (k, d) => dow(d) ? k + ",480,1080,10,G,s" : ""), r = T.csFind([D], to, null, { A: [{ name: "Gia Oldname", boss: true, sal: true }, { name: "Max Gone", boss: true, sal: true }, { name: "Hal Hourly", boss: true, sal: false }] }, X).A;
  assert.equal(r.p["gia-oldname"].on, on(d => dow(d) ? "1" : "0")); assert.deepEqual(r.p["gia-oldname"].h, [60, 60, 60, 60, 60, 60]);
  assert.equal(r.p["max-gone"].on, "0".repeat(48)); assert.equal(r.p["hal-hourly"], undefined); assert.deepEqual(Object.keys(r.p["max-gone"]).sort(), ["h", "last", "on"]);
});
test("a punch with a missing time still counts as clocking in", () => {
  const D = doc("A", { g: "Boss, Bea" }, (k, d) => dow(d) === 3 ? k + ",480,,G" : "", "open"), r = T.csFind([D], to, null, { A: [{ name: "Bea Boss", boss: true, sal: true }] }, X).A;
  assert.equal(T.judge(r.p["bea-boss"], r, null, "").kind, "ok");
});
test("not clocking in: 3 weeks or more, the latest one included", () => {
  assert.equal(judge("0".repeat(48)).kind, "out"); assert.equal(judge(on(d => d < "2026-12-01" ? "1" : "0")).kind, "check", "partly worked weeks");
  assert.equal(judge(on(d => d < "2026-11-30" ? "1" : "0")).kind, "out"); assert.equal(judge(on(d => d < "2026-12-07" ? "1" : "0")).kind, "check", "two weeks could be vacation");
  assert.equal(judge(on(d => d >= "2026-12-14" ? "1" : "0")).kind, "ok");
  assert.equal(judge(on(d => d >= "2026-12-21" ? "1" : "0"), null, "", "2026-12-22").kind, "check", "clocked in again since");
});
test("a day with no manager hours in Settings never counts, either way", () => {
  const sundays = on(d => dow(d) ? "0" : "1"); assert.equal(judge(sundays).kind, "ok"); assert.equal(judge(sundays, OFF_SUN).kind, "out", "only ever clocked in on the day off");
  const r = judge(on(d => dow(d) ? "1" : "0"), OFF_SUN); assert.deepEqual([r.kind, r.days], ["ok", [36, 36]]);
});
test("time off and the weeks before someone was hired aren't held against them", () => {
  assert.equal(judge(on(d => d >= "2026-11-30" ? "t" : "1")).kind, "ok"); assert.equal(judge("t".repeat(48)).kind, "check");
  assert.match(judge("0".repeat(48), null, "2026-12-16").why, /New, hired Dec 16/); assert.match(judge("0".repeat(48), null, "2026-12-01").why, /too few/);
});
