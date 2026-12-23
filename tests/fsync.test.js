/* Counts what fsync.js and the sales month stamps read, with a made-up database and several browsers. Never touches the live database.
   node --test tests/fsync.test.js */
const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), path = require("path"), vm = require("vm");
const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8"), SRC = read("fsync.js");
const copy = x => structuredClone(x), DEL = { del: true };

function world() {
  let now = 1.8e12, reads = {}; const db = {}, subs = new Set(), disks = {}, open = {};
  const ok = (d, w) => w.every(({ f, op, v }) => op === "==" ? d[f] === v : op === "in" ? v.includes(d[f]) : d[f] > v);
  const count = (who, n) => reads[who] = (reads[who] || 0) + n;
  const snap = L => ({ forEach: f => L.forEach(([id, d]) => f({ id, data: () => copy(d) })), docChanges: () => L.map(([id, d]) => ({ type: "added", doc: { id, data: () => copy(d) } })) });
  const run = q => Object.entries(db[q.c] || {}).filter(([, d]) => ok(d, q.w));
  const merge = (a, b) => { for (const k in b) if (b[k] === DEL) delete a[k]; else if (b[k] && typeof b[k] === "object") a[k] = merge(a[k] || {}, b[k]); else a[k] = b[k]; return a; };
  const FS = who => ({
    db: {}, collection: (d, c) => ({ c, w: [] }), doc: (d, c, id) => ({ c, id }), where: (f, op, v) => ({ f, op, v }), query: (r, ...w) => ({ c: r.c, w: r.w.concat(w) }), deleteField: () => DEL,
    getDoc: async r => { count(who, 1); const d = (db[r.c] || {})[r.id]; return { exists: () => !!d, data: () => copy(d) }; },
    getDocs: async q => { const L = run(q); count(who, Math.max(1, L.length)); return snap(L); },
    count: () => "n", sum: f => f,
    getAggregateFromServer: async q => { const L = run(q); count(who, Math.max(1, Math.ceil(L.length / 1000))); return { data: () => ({ n: L.length, sum: L.reduce((a, [, d]) => a + d.updatedAt, 0) }) }; },
    onSnapshot: (q, cb) => { const L = run(q), s = { q, who, cb }; count(who, Math.max(1, L.length)); subs.add(s); setTimeout(() => cb(snap(L))); return () => subs.delete(s); },
    setDoc: async (r, d) => { db[r.c] = db[r.c] || {}; db[r.c][r.id] = merge(db[r.c][r.id] || {}, d); }
  });
  const disk = data => ({ open: () => { const r = {}; setTimeout(() => { r.result = { transaction: () => { const t = { objectStore: () => ({ get: k => { const q = {}; setTimeout(() => { q.result = copy(data[k]); q.onsuccess(); }); return q; }, put: (v, k) => { data[k] = copy(v); setTimeout(() => t.oncomplete()); } }) }; return t; } }; r.onsuccess(); }); return r; } });
  class Clock extends Date { static now() { return now; } }
  const rest = () => new Promise(r => setTimeout(r, 40));
  return {
    db, rest, wait: ms => { now += ms; }, now: () => now,
    // (re)open the page in browser `who`, watching employees
    async visit(who, scope) {
      if (open[who]) open[who].stop(); disks[who] = disks[who] || {};
      const g = { indexedDB: disk(disks[who]), setTimeout, clearTimeout, console: { warn() {} }, Date: Clock, FS: FS(who) }; g.window = g; vm.runInNewContext(SRC, g);
      const b = open[who] = { F: g.FSync, docs: {} }; b.stop = g.FSync.watch("employees", d => { b.docs = d; }, null, scope); await rest(); return b;
    },
    write(docs, gone = []) {
      db.employees = db.employees || {}; Object.assign(db.employees, copy(docs)); gone.forEach(id => delete db.employees[id]);
      subs.forEach(s => { const L = Object.entries(docs).filter(([, d]) => ok(d, s.q.w)); if (s.q.c === "employees" && L.length) { count(s.who, L.length); s.cb(snap(L)); } });
    },
    reads(who) { const n = reads[who] || 0; reads[who] = 0; return n; },
    same(b) { assert.deepStrictEqual(JSON.parse(JSON.stringify(b.docs)), JSON.parse(JSON.stringify(db.employees))); }
  };
}
const many = (w, n, p = "e", x = {}) => Object.fromEntries([...Array(n)].map((_, i) => [p + i, { storeNum: String(i % 5), updatedAt: w.now(), ...x }]));
async function start(n = 500) { const w = world(); w.write(many(w, n)); w.wait(36e5); await w.visit("a"); await w.visit("b"); w.wait(36e5); w.reads("a"); w.reads("b"); return w; }

test("a return visit with nothing new reads next to nothing", async () => {
  const w = await start(), b = await w.visit("a"); assert.ok(w.reads("a") <= 4); w.same(b);
});
test("after a bulk change, refreshing doesn't read every document again", async () => {
  const w = await start(); await w.visit("a"); w.write(many(w, 500, "e", { x: 1 })); assert.ok(w.reads("a") <= 510, "the open page gets each change once");
  for (let i = 0; i < 3; i++) { w.wait(18e4); const b = await w.visit("a"); assert.ok(w.reads("a") <= 6); w.same(b); }
  w.wait(6e4); const b = await w.visit("b"); assert.ok(w.reads("b") <= 510, "a browser that was away reads it once"); w.same(b);
});
test("the first visit right after a bulk change reads everyone once, not twice", async () => {
  const w = world(); w.write(many(w, 500)); w.wait(6e4); const b = await w.visit("new"); assert.ok(w.reads("new") <= 505); w.same(b);
});
test("changes saved by a computer whose clock runs behind are still found", async () => {
  const w = await start(); w.write(many(w, 300, "e", { x: 1 })); w.wait(6e4); await w.visit("a");
  w.db.employees.e400 = { storeNum: "0", late: true, updatedAt: w.now() - 5 * 6e4 };   // not seen live
  w.wait(6e4); w.same(await w.visit("a"));
});
test("a bulk change caught half way is finished on the next visit", async () => {
  const w = await start(), all = many(w, 400, "e", { x: 1 }), part = Object.fromEntries(Object.entries(all).slice(0, 200));
  w.write(part); w.wait(1000); await w.visit("a"); Object.assign(w.db.employees, all); w.wait(1000); w.same(await w.visit("a"));
});
test("one deleted person is dropped everywhere without reading everyone again", async () => {
  const w = await start(), a = await w.visit("a"); delete w.db.employees.e7; await a.F.markDeleted("employees", ["e7"]); assert.ok(!a.docs.e7); w.reads("a"); w.reads("b");
  w.wait(36e5); w.same(await w.visit("b")); assert.ok(w.reads("b") <= 4); w.same(await w.visit("a"));
  w.write({ e7: { storeNum: "1", again: 1, updatedAt: w.now() } }); w.wait(36e5); w.same(await w.visit("b"));   // saved again later: stays
});
test("only this week's deletions stay listed; without ids everyone reloads", async () => {
  const w = await start(), a = await w.visit("a"); await a.F.markDeleted("employees", ["e1"]); w.wait(8 * 864e5); await a.F.markDeleted("employees", ["e2"]);
  assert.deepStrictEqual(Object.keys(w.db.config.sync.gone.employees), ["e2"]);
  delete w.db.employees.e1; delete w.db.employees.e2; delete w.db.employees.e3; await a.F.markDeleted("employees"); w.wait(1000); w.same(await w.visit("b"));
});
test("someone limited to some stores: same, for their stores only", async () => {
  const w = await start(), sc = { field: "storeNum", values: ["1", "2"] }; await w.visit("gm", sc); w.write(many(w, 500, "e", { x: 1 })); w.wait(6e4); w.reads("gm");
  const b = await w.visit("gm", sc); assert.ok(w.reads("gm") <= 6); assert.strictEqual(Object.keys(b.docs).length, 200); assert.ok(Object.values(b.docs).every(d => d.x));
});

test("a sales import re-reads only the months in its file", () => {
  const cut = (f, a, b) => { const s = read(f), i = s.indexOf(a); return s.slice(i, s.indexOf(b, i)); }, g = {};
  vm.runInNewContext(cut("sales.js", "  function monthStamps(", "  async function apply()") + "\nlet INDEX; const stamp = () => String(((INDEX || {}).lastImport || {}).at || ''), vstamp = () => String(((INDEX || {}).varianceImport || {}).at || '');\n"
    + cut("home.js", "  function monthStamp(", "  // Bench Plan and the forecasts") + "\nout.save = (I, k, m, now) => { I.monthAt = monthStamps(I, k, m, now); I[k === 'variance' ? 'varianceImport' : 'lastImport'] = { at: now }; }; out.at = (I, k, m) => { INDEX = I; return monthStamp(k, m); };", { out: g, String, Object });
  const I = { lastImport: { at: 100 }, varianceImport: { at: 150 } };
  assert.strictEqual(g.at(I, "hourly", "2026-11"), "100");
  g.save(I, "hourly", ["2026-12"], 200); assert.strictEqual(g.at(I, "hourly", "2026-11"), "100"); assert.strictEqual(g.at(I, "hourly", "2026-12"), "200"); assert.strictEqual(g.at(I, "variance", "2026-12"), "150");
  g.save(I, "daily", [undefined], 300); assert.strictEqual(g.at(I, "hourly", "2026-12"), "200"); assert.strictEqual(g.at(I, "hourly", "2026-11"), "100");
  g.save(I, "variance", ["2026-12"], 400); assert.strictEqual(g.at(I, "variance", "2026-11"), "150"); assert.strictEqual(g.at(I, "variance", "2026-12"), "400");
  I.lastImport = { at: 500 }; assert.strictEqual(g.at(I, "hourly", "2026-11"), "500", "an import by an older LeadMi refreshes every month");
  g.save(I, "hourly", ["2027-01"], 600); assert.strictEqual(g.at(I, "hourly", "2026-12"), "500"); assert.strictEqual(g.at(I, "hourly", "2027-01"), "600");
});
