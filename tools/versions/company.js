// The made-up company that new versions are pictured with (picture.js). No real store, person, sale or pay is in here.
// The same every time, so two versions differ only where LeadMi changed. company(sales): sales is LeadMi's own sales.js, which packs the sales records.
module.exports = C => {
const crypto = require("crypto");
let S = 7; const R = () => (S = (S * 16807) % 2147483647) / 2147483647, pick = a => a[Math.floor(R() * a.length)], int = (a, b) => a + Math.floor(R() * (b - a + 1));
const NOW = Date.parse("2026-12-24T12:00:00-06:00"), iso = t => new Date(t).toISOString().slice(0, 10), add = (d, n) => iso(Date.parse(d + "T12:00:00Z") + n * 864e5);
const F = "Avery Blake Casey Drew Ellis Finley Gray Harper Indigo Jules Kendall Lane Morgan Noel Oakley Parker Quinn Reese Sage Tatum Val Wren Zion Rowan Skyler Emery Hollis Marlowe".split(" ");
const L = "Ashdale Birchwood Copperly Dunmore Elmhurst Fernway Glenrock Hartwell Ironside Juniper Kestrel Larkmoor Millbrook Northgate Oakhurst Pinecrest Quarry Ridgeley Stonebridge Thornbury Underhill Valemont Westbrook Yarrow".split(" ");
const used = new Set(), name = () => { for (;;) { const n = [pick(F), pick(L)]; if (!used.has(n.join())) { used.add(n.join()); return n; } } };
const STORES = [["9001", "Maple Grove", "c1"], ["9002", "Cedar Point", "c1"], ["9003", "Willow Creek", "c1"], ["9004", "Aspen Hill", "c2"], ["9005", "Birch Lane", "c2"], ["9006", "Juniper Park", "c3"], ["9007", "Magnolia", "c3"], ["9008", "Sycamore", "c4"]];
const CS = [["91", "Paradise Quick Stop 91", "c2"], ["92", "Paradise Quick Stop 92", "c4"]];
const mail = s => s + "@example.com";
const findmi = { directors: { d1: { id: "d1", name: "Robin Demo", email: mail("d1"), phone: "" }, d2: { id: "d2", name: "Jamie Sample", email: mail("d2"), phone: "" } },
  areaCoaches: { c1: { id: "c1", name: "Taylor Example", assignedDirectorId: "d1" }, c2: { id: "c2", name: "Jordan Placeholder", assignedDirectorId: "d1" }, c3: { id: "c3", name: "Cameron Mockup", assignedDirectorId: "d2" }, c4: { id: "c4", name: "Riley Pretend", assignedDirectorId: "d2" } },
  vps: { v1: { id: "v1", name: "Pat Madeup", email: "sam@dossaniparadise.com" } }, admins: {}, viewers: {}, supportStaff: {}, restaurants: {} };
Object.values(findmi.areaCoaches).forEach(c => { c.email = mail(c.id); c.phone = ""; });
const db = {}, put = (c, id, d) => { (db[c] = db[c] || {})[id] = Object.assign({ updatedAt: NOW - 864e5 }, d); };
const hash = raw => crypto.createHash("sha256").update("leadmi:" + raw).digest("hex").slice(0, 16);
const from = "2026-10-12", to = "2026-12-20", people = [], hr = [], pay = [];
let eno = 100;
STORES.forEach(([num, nm, dm], si) => {
  const gm = si === 3 ? null : name(), agm = si % 3 === 1 ? null : name(), n = 1 + int(2, 4), crew = int(11, 18);
  const mgrs = []; if (gm) mgrs.push({ name: gm.join(" "), title: "GM" }); if (agm) mgrs.push({ name: agm.join(" "), title: "AGM" });
  findmi.restaurants["r" + num] = { id: "r" + num, storeNumber: num, storeName: "Burger King #" + num + " " + nm, division: "bk", email: mail("s" + num), address: "", assignedAreaCoachIds: [dm], assignedDirectorId: findmi.areaCoaches[dm].assignedDirectorId, managers: mgrs, latitude: 32.7 + si * .12, longitude: -97 - si * .1 };
  const add1 = (nm2, role, days, start, len, rate) => { const p = { id: hash("E" + eno++), f: nm2[0], l: nm2[1], role, days, start, len, rate, store: num, first: R() < .16 ? add(to, -int(6, 40)) : from }; people.push(p); };
  if (gm) add1(gm, "Mgmt Salary", [1, 2, 3, 4, 5], 7, 10, 0); if (agm) add1(agm, "Mgmt Salary", [0, 2, 3, 4, 6], 13, 10, 0);
  for (let i = 0; i < n; i++) add1(name(), "Mgmt Hrly", [0, 1, 2, 3, 4, 5, 6].filter(d => (d + i) % 7 < 5), i % 2 ? 14 : 6, 8.5, 15 + int(0, 3));
  for (let i = 0; i < crew; i++) add1(name(), "Crew", [0, 1, 2, 3, 4, 5, 6].filter(d => (d * 3 + i) % 7 < 4), [7, 10, 11, 16, 17][i % 5], 5 + int(0, 3), 11 + int(0, 3));
});
const days = {}; for (let d = from; d <= to; d = add(d, 1)) { const wd = new Date(d + "T12:00:00Z").getUTCDay();
  people.forEach(p => { if (d < p.first || !p.days.includes(wd) || R() < .05) return; const m = int(0, 14), h = p.len + (R() - .5), i = d + "T" + String(p.start).padStart(2, "0") + ":" + String(m).padStart(2, "0"), o = new Date(Date.parse(i + ":00Z") + h * 36e5).toISOString().slice(0, 16);
    const id = p.store + "_" + d.slice(0, 7), D = days[id] = days[id] || { store: p.store, month: d.slice(0, 7), group: "", punches: [] }; D.punches.push({ d, e: p.id, f: p.f, l: p.l, r: p.role, i, o, h: +h.toFixed(2), a: "", tc: "" }); p.last = d; p.tot = (p.tot || 0) + (d > "2026-12-06" ? h : 0); }); }
Object.entries(days).forEach(([id, d]) => put("labor_days", id, d));
people.forEach(p => { put("labor_people", p.id, { name: p.f + " " + p.l, store: p.store, role: p.role, firstSeen: p.first, lastSeen: p.last, status: "active", events: p.first > from ? [{ t: "hire", d: p.first, store: p.store, role: p.role }] : [] });
  const start = p.first > from ? p.first : add(to, -int(80, 2200)), st = findmi.restaurants["r" + p.store].storeName;
  hr.push({ l: p.l, f: p.f, s: st, d: p.role === "Mgmt Salary" ? "General Manager" : p.role === "Mgmt Hrly" ? "Shift Manager" : "Team Member", h: start, n: start, y: p.role === "Mgmt Salary" ? 50000 : 0, r: p.rate });
  const t = +(p.tot || 0).toFixed(2); pay.push({ store: p.store, e: p.id, tc: "", n: p.l + ", " + p.f, r: p.role, rate: p.rate, reg: Math.min(80, t), ot: +Math.max(0, t - 80).toFixed(2), prem: 0, tot: t }); });
CS.forEach(([n, nm, dm]) => { const g = name(); findmi.restaurants["q" + n] = { id: "q" + n, storeNumber: n, storeName: nm, division: "cstore", email: mail("q" + n), address: "", assignedAreaCoachIds: [dm], assignedDirectorId: findmi.areaCoaches[dm].assignedDirectorId, managers: [{ name: g.join(" "), title: "GM" }] };
  for (let i = 0; i < 9; i++) { const x = i ? name() : g; hr.push({ l: x[1], f: x[0], s: nm, d: i === 0 ? "General Manager" : i < 3 ? "Shift Manager" : "Cashier", h: add(to, -int(60, 1500)), n: "", y: i ? 0 : 45000, r: i ? 12 : 0 }); } });
put("labor_payroll", "2026-12-07_2026-12-20", { from: "2026-12-07", to: "2026-12-20", rows: pay, importedAt: NOW - 864e5, by: "demo", file: "demo.csv" });
put("labor_hr", "roster", { rows: hr, at: NOW - 864e5, by: "demo", file: "demo.xlsx" });
put("labor_imports", String(NOW - 864e5), { at: NOW - 864e5, by: "demo", from, to, files: ["demo.csv"], counts: { punches: 1, people: people.length, hires: 0, rehires: 0, transfers: 0, checks: 0, terms: 0 } });
const SHAPE = [0, 0, 0, 0, 0, 0, 1, 2, 3, 3, 4, 8, 10, 8, 5, 5, 6, 9, 9, 7, 5, 4, 3, 1], tot = SHAPE.reduce((a, b) => a + b);
[["2026-06-01", "2026-12-22"], ["2025-09-01", "2026-01-15"]].forEach(([a, b]) => { const m = new Map();
  for (let d = a; d <= b; d = add(d, 1)) { if (/-12-25$/.test(d)) continue; const wd = new Date(d + "T12:00:00Z").getUTCDay(); STORES.forEach(([s], i) => { const day = (4200 + i * 420) * [1, .88, .9, .94, 1, 1.18, 1.14][wd] * (.94 + R() * .12) * (d < "2026-02" ? .97 : 1), x = new Float64Array(264);
    SHAPE.forEach((w, h) => { const v = day * w / tot; for (let q = 0; q < 4; q++) { x[h * 4 + q] = v / 4; x[96 + h * 4 + q] = v / 44; } x[192 + h] = v * .6; x[216 + h] = v * .3; x[240 + h] = v * .1; }); m.set(s + "|" + d, x); }); }
  Object.entries(C.hourlyDocs(m).docs).forEach(([id, d]) => put("sales_hourly", id, { ...d, days: { ...((db.sales_hourly || {})[id] || {}).days, ...d.days } })); });
const V = [["StoreNumber", "Business Date", "Projected Daily Sales", "Actual Daily Sales", "Standard Labor Hours", "Scheduled Labor Hours", "Ideal Labor Hours", "Actual Labor Hours", "Standard Labor $", "Scheduled Labor $", "Ideal Labor $", "Actual Labor $"]];
for (let d = "2026-09-01"; d <= to; d = add(d, 1)) STORES.forEach(([s], i) => { const sale = 4200 + i * 420, ih = sale / 52, ah = ih * [1.02, .93, 1.09, .98, 1.12, 1.01, .95, 1.05][i] * (.96 + R() * .08); V.push([s, d, sale, sale, ih, ih, ih, ah, ih * 13, ih * 13, ih * 13, ah * 13]); });
Object.entries(C.varianceDocs(V).docs).forEach(([id, d]) => put("labor_variance", id, d));
const nums = STORES.map(s => s[0]), span = (f, t) => ({ from: f, to: t, stores: Object.fromEntries(nums.map(n => [n, { from: f, to: t }])) });
// C-stores: sales and transactions a day, and transactions by hour
const CSALE = [["Store", "Date", "Inside sales", "Lottery online", "Lottery instant", "Money orders sold", "Money order amount", "Money order fees"]], CHOUR = [["Store", "Date", "Hour starting", "Transactions"]], code = n => "PQS" + n.slice(-2), codes = CS.map(c => code(c[0])), AT = NOW - 864e5;
for (let d = "2025-09-01"; d <= "2026-12-22"; d = add(d, 1)) CS.forEach(([, nm], i) => { CSALE.push([nm, d, 2600 + i * 500 + int(0, 300), 120, 340, int(3, 9), 900, 8]); if (d >= "2026-09-01" || d < "2026-01-15") SHAPE.forEach((w, h) => CHOUR.push([nm, d, h, 4 + w * (3 + i) + int(0, 4)])); });
// a coverage plan (csplan.js) and the punches beside it: the manager on weekday mornings, three seats around the clock
const seat = (a, b) => Array.from({ length: 24 }, (_, h) => h >= a && h < b ? "1" : "0").join(""), SEATS = [["Manager", 6, 16], ["Morning", 6, 14], ["Evening", 14, 22], ["Midday", 10, 18]];
const PUNCH = [Object.values(C.PUNCH_COLS)], stampOf = (d, m) => d + " " + (Math.floor(m / 60) % 12 || 12) + ":" + String(m % 60).padStart(2, "0") + (m >= 720 ? " PM" : " AM");
CS.forEach(([, nm], i) => {
  put("cs_plans", codes[i], { code: codes[i], pos: SEATS.map(([n], k) => ({ n, s: !k })), days: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(d => [d, SEATS.map(([, a, b], k) => k || (d > 0 && d < 6) ? seat(a, b) : seat(0, 0))])), cap: { h: 168 + i * 10, at: AT, by: "demo" }, file: "", at: AT, by: "demo" });
  const crew = hr.filter(x => x.s === nm); for (let d = "2026-10-12"; d <= to; d = add(d, 1)) { const wd = new Date(d + "T12:00:00Z").getUTCDay(); SEATS.forEach(([, a, b], k) => { if (!k && (wd === 0 || wd === 6)) return; const w = crew[k ? k + (wd % 2 ? 3 : 0) : 0], x = a * 60 + int(-8, 12), y = b * 60 + int(-20, 15);
    const row = { store: nm, last: w.l, first: w.f, role: k ? w.d : "General Manager", pay: k ? "Hourly" : "Salary", a: stampOf(d, x), b: stampOf(d, y), hrs: ((y - x) / 60).toFixed(2), code: "" }; PUNCH.push(Object.keys(C.PUNCH_COLS).map(c => row[c] == null ? "" : row[c])); }); }
});
const fold = (a, b) => { Object.entries(b).forEach(([k, v]) => { if (v && typeof v === "object" && !Array.isArray(v) && a[k]) fold(a[k], v); else a[k] = v; }); return a; };
[C.csDailyDocs(CSALE, code), C.csDayHours(CHOUR, code), C.csPunchDocs(PUNCH, code, "2026-12-24", {})].forEach(P => Object.entries(P.docs).forEach(([id, d]) => put("sales_daily", id, fold((db.sales_daily || {})[id] || {}, d))));
const years = { 2025: AT, 2026: AT }, cspan = f => ({ from: f, to: "2026-12-22", at: AT, yearAt: years, stores: Object.fromEntries(codes.map(c => [c, { from: f, to: "2026-12-22" }])) });
put("config", "sales_index", { kind: "sales_index", cstore: cspan("2025-09-01"), cstoreHours: cspan("2025-09-01"), cstorePunches: cspan("2026-10-12"), cstoreImport: { at: AT, by: "demo" }, hourly: span("2025-09-01", "2026-12-22"), variance: span("2026-09-01", to), lastImport: { at: NOW - 864e5, by: "demo", from: "2025-09-01", to: "2026-12-22", stores: 8 }, varianceImport: { at: NOW - 864e5, by: "demo", from: "2026-09-01", to, stores: 8 } });
put("config", "admins", { on: {}, scope: {} });
return { findmi, db, NOW };
};
