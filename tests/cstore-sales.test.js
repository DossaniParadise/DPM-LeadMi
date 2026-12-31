/* C-store sales: reading the file, marking gaps and catch-ups, and the weekly numbers. Made-up numbers only. Run: node --test tests/cstore-sales.test.js */
const test = require("node:test"), assert = require("node:assert");
const S = require("../sales.js"), C = require("../cstore.js"), V = require("../cstore-sales.js");
C.build({ restaurants: [{ division: "cstore", storeName: "Paradise Quick Stop #05", storeNumber: "#05", latitude: "33.1", longitude: "-94.2" }, { division: "cstore", storeName: "Scarborough Travel Stop", storeNumber: "#STS" }, { division: "bk", storeName: "Burger King Hope", storeNumber: "#104" }] });
const HEAD = ["Store", "Date", "Inside sales (TXBL + NonTXBL)", "Lottery online", "Lottery instant", "Money orders sold (count)", "Money order amount", "Money order fees", "Status"];
const add = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const row = (s, d, i, st) => [s, d, String(i), "10.00", "20.00", "2", "300.00", "1.50", st || "OK"];
const read = rows => S.csDailyDocs([HEAD].concat(rows), C.codeByName);

test("stores are matched by number or FindMi name, and strangers are named", () => {
  assert.deepEqual(["PQS #05 - Hope", "PQS #5-Hope", "PQS #05 Hope", "Scarborough Travel Stop", "PQS #55 - X", "Burger King Hope", ""].map(C.codeByName), ["PQS05", "PQS05", "PQS05", "STS", "", "", ""]);
  const r = read([row("PQS #05 - Hope", "2026-01-02", 1000), row("Burger King Hope", "2026-01-02", 5), row("Nashville Store", "2026-01-02", 7)]);
  assert.deepEqual([r.stores, r.strangers], [["PQS05"], ["Burger King Hope"]]);
  assert.deepEqual([C.find("PQS05").storeNumber, C.find("PQS05").ll], ["#05", [33.1, -94.2]]);
});
test("one record per store per year, every column on its own", () => {
  const r = read([row("PQS #05 - Hope", "2025-12-31", 900), row("PQS #05 - Hope", "2026-01-01", 1000)]);
  assert.deepEqual(Object.keys(r.docs).sort(), ["PQS05_2025", "PQS05_2026"]);
  assert.deepEqual(r.docs.PQS05_2026, { store: "PQS05", year: "2026", cs: true, days: { "01-01": { i: 1000, lo: 10, li: 20, mc: 2, ma: 300, mf: 1.5, s: "" } } });
});
test("gaps and catch-up days are marked; days before the first sale are left out", () => {
  const L = Array.from({ length: 30 }, (_, k) => row("PQS #05 - Hope", add("2026-03-01", k), 1000));
  L[9][2] = "0"; L[9][8] = "Zero inside sales"; L[10][2] = "2100"; L[20][2] = "2100"; L[25][2] = "0"; L[25][8] = "Not entered";
  const r = read([row("PQS #05 - Hope", "2026-02-28", 0, "Before first sale")].concat(L)), d = r.docs.PQS05_2026.days;
  assert.deepEqual([d["03-10"].s, d["03-11"].s, d["03-21"].s, d["03-26"].s, d["03-27"].s, d["02-28"]], ["z", "c", "", "n", "", undefined]);
  assert.deepEqual([r.flagged, r.before], [{ z: 1, n: 1, c: 1 }, 1]);
});
test("transactions are read when the file has them, and a day without a count is missing, not zero", () => {
  const r = S.csDailyDocs([HEAD.concat("Transactions"), row("PQS #05 - Hope", "2026-01-05", 1000).concat("1,234"), row("PQS #05 - Hope", "2026-01-06", 1000).concat(""), row("PQS #05 - Hope", "2026-01-07", 0, "Not entered").concat("310")], C.codeByName), d = r.docs.PQS05_2026.days;
  assert.deepEqual([r.counted, d["01-05"].t, "t" in d["01-06"], d["01-07"].t, d["01-07"].s], [true, 1234, false, 310, "n"]);
  assert.equal(read([row("PQS #05 - Hope", "2026-01-05", 1000)]).counted, false);
  const wk = (mon, t) => Object.fromEntries(Array.from({ length: 7 }, (_, k) => [add(mon, k), { t, i: 1, s: "" }]));
  const D = { A: Object.assign(wk("2026-12-14", 120), wk("2025-12-15", 100)), B: Object.assign(wk("2026-12-14", 50), wk("2025-12-15", 100)) };
  delete D.B["2026-12-16"].t;
  const t = V.together(D, ["A", "B"], "2026-12-14");
  assert.deepEqual([t.t, t.tgaps, t.tcompared, Math.round(t.tvs * 100), t.gaps, t.compared], [1140, 1, 1, 20, 0, 2]);
});
test("traffic by hour is saved as period totals, apart from daily counts, and becomes an average day", () => {
  const H = ["Store", "From", "To", "Hour", "Transactions"], hrs = (s, a, b, n) => Array.from({ length: 24 }, (_, h) => [s, a, b, String(h), String(n)]);
  const r = S.csTrafficDocs([H].concat(hrs("PQS #05 - Hope", "2026-06-23", "2026-07-02", 20), hrs("PQS #05 - Hope", "2026-06-28", "2026-07-02", 50), hrs("Burger King Hope", "2026-06-23", "2026-07-02", 9), [["PQS #05 - Hope", "2026-06-23", "2026-07-02", "24", "5"], ["PQS #05 - Hope", "2026-06-23", "2026-07-02", "3", "99"], ["Scarborough Travel Stop", "2026-06-23", "2026-07-02", "8", "1,000"]]), C.codeByName);
  assert.deepEqual([Object.keys(r.docs).sort(), r.strangers, r.bad, r.dupes, r.short, r.periods.length], [["PQS05_traffic", "STS_traffic"], ["Burger King Hope"], 1, 1, ["STS"], 2]);
  const t = V.typical(r.docs.PQS05_traffic);
  assert.deepEqual([t.from, t.days, t.day, t.h[3]], ["2026-06-23", 10, 48, 2], "the longest of the periods that end last, never both added");
  assert.deepEqual([V.typical(r.docs.PQS05_traffic, "2026-06-28").days, V.typical(r.docs.PQS05_traffic, "2025-01-01").days, V.typical(null)], [5, 10, null], "a store that opened partway through");
  assert.equal(S.csTrafficDocs([["Store", "Week start", "Week end", "Inside sales", "Estimated transactions"], ["PQS #05", "2026-06-29", "2026-07-05", "5", "5"]], C.codeByName), null);
  assert.equal(S.csDailyDocs([["Store", "Week start", "Week end", "Inside sales", "Estimated transactions"], ["PQS #05", "2026-06-29", "2026-07-05", "5", "5"]], C.codeByName), null);
});
test("other files aren't taken for C-store sales, and a missing column stops it", () => {
  assert.equal(S.csDailyDocs([["Store #", "Business Date", "Net Sales Amount"], ["2390", "2026-01-01", "5"]], C.codeByName), null);
  assert.throws(() => S.csDailyDocs([["Store", "Date", "Inside sales"], ["PQS #05", "2026-01-01", "5"]], C.codeByName), /Money order fees/);
});
test("weeks run Sunday to Saturday, against the same week last year, only when both are complete", () => {
  assert.deepEqual(["2026-12-19", "2026-12-21", "2026-12-25"].map(V.lastWeek), ["2026-12-13", "2026-12-13", "2026-12-13"]);
  assert.equal(V.lastYear("2026-12-13"), "2025-12-14");
  const fill = (mon, i) => Object.fromEntries(Array.from({ length: 7 }, (_, k) => [add(mon, k), { i, lo: 1, li: 1, mc: 1, ma: 10, mf: 1, s: "" }]));
  const D = { A: Object.assign(fill("2026-12-13", 110), fill("2025-12-14", 100)), B: Object.assign(fill("2026-12-13", 500), fill("2025-12-14", 100)), N: {} };
  D.B["2025-12-15"].s = "z";
  const t = V.together(D, ["A", "B", "N"], "2026-12-13");
  assert.deepEqual([t.n, t.i, t.compared, Math.round(t.vs * 100), t.gaps], [2, 4270, 1, 10, 0]);
  const s = (d, v) => { D.A["2026-12-" + d].s = v; }, w = () => { const x = V.week(D.A, "2026-12-13"); return [x.gaps, x.late]; };
  s(15, "z"); assert.deepEqual(w(), [1, 0]); assert.equal(V.together(D, ["A"], "2026-12-13").vs, null);
  s(16, "c"); assert.deepEqual(w(), [0, 0], "the missed day's sales came in the next day");
  s(15, ""); s(16, ""); s(13, "c"); assert.deepEqual(w(), [0, 1], "holds last week's sales");
});

/* CStorePro reports exactly as they download: title rows, header, Totals row */
const TOP = [["Tank monitoring reports"], [""], ["Report Date is 01/05/2026 - 01/11/2026"], []];
const SALES = [...TOP, ["Store", "Date", "Grocery", "Gas Amount", "Gas Vol", "Other Services", "Total Sales", "Total Collections", "Short/Over", "Notes"]], LOTTERY = [...TOP, ["Store", "Date", "Day of week", "Online sales", "Online cashes", "Instant sales"]], MONEY = [...TOP, ["Store", "Date", "Day of week", "Items sold", "Amount sold", "Fees", "Total"]];
const sold = (d, v, note) => ["PQS #05 - Hope", new Date(d + "T00:00:00"), v, 9, 9, 9, 9, 9, 0, note || ""], exp = rows => S.csExport(rows, C.codeByName);
test("CStorePro's sales report is read as it downloads", () => {
  const e = exp([...SALES, sold("2026-01-05", 1000), sold("2026-01-06", 0, "Day report not entered at this store for this date."), sold("2026-01-07", 0), ["Nowhere", new Date("2026-01-05T00:00:00"), 5], ["Totals", "", "$1,000.00"]]);
  assert.deepEqual([e.part, e.rows.length, e.strangers, e.bad], ["sales", 3, ["Nowhere"], 0]);
  const r = S.csJoin([e], { PQS05: { "2026-01-04": { i: 900, s: "" } } }), d = r.docs.PQS05_2026.days;
  assert.deepEqual(d, { "01-05": { i: 1000, s: "" }, "01-06": { i: 0, s: "n" }, "01-07": { i: 0, s: "z" } }, "no lottery or money order fields, so saved ones stay");
  assert.deepEqual([r.from, r.to, r.flagged], ["2026-01-05", "2026-01-05", { z: 1, n: 1, c: 0 }]);
  assert.throws(() => exp([...TOP, ["Store", "Grocery", "Total Sales"], ["PQS #05 - Hope", 5, 5]]), /By date/);
  assert.equal(exp([["Store #", "Business Date", "Net Sales Amount"]]), null);
});
test("days before a store opens are left out, and saved days help spot a catch-up", () => {
  assert.equal(S.csJoin([exp([...SALES, sold("2026-01-05", 0), sold("2026-01-06", 700)])], {}).before, 1);
  const saved = Object.fromEntries(Array.from({ length: 20 }, (_, k) => [add("2025-12-16", k), { i: 1000, s: "" }])); saved["2026-01-04"] = { i: 0, s: "z" };
  const r = S.csJoin([exp([...SALES, sold("2026-01-05", 2100), sold("2026-01-06", 2100)])], { PQS05: saved });
  assert.deepEqual([r.docs.PQS05_2026.days["01-05"].s, r.docs.PQS05_2026.days["01-06"].s, r.flagged.c], ["c", "", 1]);
});
test("lottery and money orders join the same days, and never make a day of their own", () => {
  const d = x => new Date(x + "T00:00:00"), lot = exp([...LOTTERY, ["PQS #05 - Hope", d("2026-01-05"), "Monday", 10, 3, 20], ["PQS #05 - Hope", d("2026-01-09"), "Friday", 1, 0, 1]]), mo = exp([...MONEY, ["PQS #05 - Hope", d("2026-01-05"), "Monday", 2, 300, 1.5, 301.5]]);
  const r = S.csJoin([exp([...SALES, sold("2026-01-05", 1000)]), lot, mo], {});
  assert.deepEqual([r.docs.PQS05_2026.days, r.alone, r.parts], [{ "01-05": { i: 1000, s: "", lo: 10, li: 20, mc: 2, ma: 300, mf: 1.5 } }, 1, ["sales", "lottery", "money"]]);
  assert.deepEqual(S.csJoin([lot], { PQS05: { "2026-01-05": { i: 5, s: "" } } }).docs.PQS05_2026.days, { "01-05": { lo: 10, li: 20 } });
});
test("a week without lottery or money orders loaded says so instead of showing zero", () => {
  const wk = x => Object.fromEntries(Array.from({ length: 7 }, (_, k) => [add("2026-12-14", k), Object.assign({ i: 5, s: "" }, x)]));
  assert.deepEqual([V.week(wk({}), "2026-12-14").nol, V.week(wk({ lo: 0, li: 0, mc: 0, ma: 0, mf: 0 }), "2026-12-14").nol, V.week({ "2026-12-14": { lo: 1 } }, "2026-12-14").gaps], [7, 0, 7]);
});

test("money orders compare how many were sold, over stores with both weeks complete", () => {
  const wk = (mon, mc) => Object.fromEntries(Array.from({ length: 7 }, (_, k) => [add(mon, k), { i: 5, s: "", mc, ma: mc * 100 }]));
  const D = { A: Object.assign(wk("2026-12-14", 3), wk("2025-12-15", 4)), B: Object.assign(wk("2026-12-14", 9), wk("2025-12-15", 1)), N: wk("2026-12-14", 2) };
  delete D.B["2025-12-17"].ma;
  const t = V.together(D, ["A", "B", "N"], "2026-12-14"), one = V.together(D, ["N"], "2026-12-14");
  assert.deepEqual([t.mc, t.mnow, t.mwas, t.mcompared], [98, 21, 28, 1], "a last year with a day not loaded isn't compared");
  assert.equal(V.ordersVs(t, " vs LY", true).replace(/<[^>]+>/g, ""), "−25% vs LY");
  assert.equal(V.ordersVs({ nom: 0, n: 1, mcompared: 1, mnow: 3, mwas: 1 }, " vs LY", true), "1 LY", "too few for a percent");
  assert.equal(V.ordersVs({ nom: 0, n: 2, mcompared: 1, mnow: 3, mwas: 1 }, " vs LY", true), "3 vs 1 LY");
  assert.equal(V.ordersVs(one, " vs LY", true), "");
});

test("last year's week total stands in when its days aren't loaded, and an old Monday to Sunday total never does", () => {
  const h = n => Array(24).fill(n), doc = { traffic: { a: { from: "2025-12-14", to: "2025-12-20", h: h(10) }, b: { from: "2025-12-15", to: "2025-12-21", h: h(9) }, c: { from: "2025-06-22", to: "2025-12-20", h: h(99) } } };
  assert.deepEqual(V.weekTotals(doc), { "2025-12-14": 240 }); assert.deepEqual(V.weekTotals(null), {});
  const now = Object.fromEntries(Array.from({ length: 7 }, (_, k) => [add("2026-12-13", k), { t: 40, i: 5, s: "" }])), D = { A: now, B: now }, t = V.together(D, ["A", "B"], "2026-12-13", 7, { A: V.weekTotals(doc) });
  assert.deepEqual([t.tnow, t.twas, t.tcompared, t.t], [280, 240, 1, 560], "only the store with a last year is compared");
  assert.equal(V.together(D, ["A", "B"], "2026-12-13").tvs, null);
});

test("Paycom's Time Detail Report becomes punches by store and day, without codes or badge numbers", () => {
  const H = ["EECode", "Lastname", "Firstname", "Pay Class", "Badge", "InPunchTime", "OutPunchTime", "EarnCode", "EarnHours", "Home Store Desc", "Dist Department Desc", "Dist Store Desc"];
  const p = (l, a, b, hrs, x) => { const o = Object.assign({ pay: "HOU", code: "", role: "Team Member", store: "Paradise Quick Stop 05" }, x); return ["ZZ99", l, "Pat", o.pay, "77777", a, b, o.code, hrs, "Scarborough Travel Stop", o.role, o.store]; };
  const rows = [H, p("Doe", "2026-03-02 9:00 AM", "2026-03-02 5:30 PM", 8.5), p("Roe", "2026-03-02 10:00 PM", "2026-03-03 6:00 AM", 8, { role: "General Manager", pay: "SAL" }), p("Doe", "2026-03-04 12:00 AM", "2026-03-04 12:00 AM", 8, { code: "R" }),
    p("Doe", "2026-03-04 12:00 AM", "2026-03-04 12:00 AM", 8, { code: "PCM" }), p("Doe", "2026-03-04 9:00 AM", "0000-00-00 00:00:00", 0), p("Doe", "0000-00-00 00:00:00", "2026-03-04 9:00 AM", 0), p("Doe", "2026-03-20 9:00 AM", "2026-03-20 5:00 PM", 8), p("Doe", "2026-03-02 9:00 AM", "2026-03-02 5:30 PM", 8.5), p("Doe", "2026-03-04 9:00 AM", "2026-03-04 5:00 PM", 8, { store: "Burger King Hope" })];
  const r = S.csPunchDocs(rows, C.codeByName, "2026-03-05", {}), d = r.docs.PQS05_2026_punches, doe = Object.keys(d.people).find(k => d.people[k] === "Doe, Pat"), roe = Object.keys(d.people).find(k => d.people[k] === "Roe, Pat");
  assert.deepEqual(d.punches, { "03-02": [`${doe},540,1050,8.5,T,h`, `${roe},1320,1800,8,G,s`].sort().join(";"), "03-03": "", "03-04": `${doe},,,8,T,h` });
  assert.deepEqual([r.left, r.strangers, r.n, r.hours, r.typed], [{ off: 1, open: 2, today: 0, future: 1, bad: 0, dupes: 1 }, ["Burger King Hope"], 3, 24.5, 1]);
  assert.deepEqual(d.open, { "03-02": "", "03-03": "", "03-04": [`${doe},540,,T`, `${doe},,540,T`].sort().join(";") }, "a missing clock-in or clock-out is kept apart");
  assert.deepEqual([r.docs.timeoff_PQS05_2026.off, r.docs.timeoff_PQS05_2026.people], [{ "03-02": "", "03-03": "", "03-04": `${doe},8,PCM,T,h` }, { [doe]: "Doe, Pat" }]);
  assert.ok(!/PCM/.test(JSON.stringify(d)), "time off codes never reach the record stores can read");
  const ot = S.csPunchDocs([H, p("Doe", "2026-03-02 9:00 AM", "2026-03-02 5:30 PM", 8.5, { code: "O" })], C.codeByName, "2026-03-05", {}); assert.deepEqual([ot.n, ot.hours, ot.left.off], [1, 8.5, 0], "overtime is worked time");
  assert.ok(!/ZZ99|77777/.test(JSON.stringify(r)));
  const week = [H, p("Doe", "2026-03-03 9:00 AM", "2026-03-03 5:00 PM", 8), p("Doe", "2026-03-02 9:00 AM", "2026-03-02 5:00 PM", 8, { store: "Scarborough Travel Stop" })];
  assert.equal(S.csPunchDocs(week, C.codeByName, "2026-03-05", { PQS05: "2026-01-01" }).docs.PQS05_2026_punches.punches["03-02"], "", "a punch removed in Paycom is removed here");
  assert.equal(S.csPunchDocs(week, C.codeByName, "2026-03-05", {}).docs.PQS05_2026_punches.punches["03-02"], undefined);
  assert.equal(S.csPunchDocs([["Store", "Date"]], C.codeByName, "2026-03-05"), null);
});

test("one workbook can hold daily sales and traffic on two sheets", () => {
  const r = S.csSheets([[["About this file"]], [HEAD, row("PQS #05 - Hope", "2026-01-02", 1000)], [["Store", "From", "To", "Hour", "Transactions"], ["PQS #05 - Hope", "2026-01-01", "2026-01-31", 8, 90]]], C.codeByName);
  assert.deepEqual(r.map(x => [x.kind, Object.keys(x.docs)]), [["cstore", ["PQS05_2026"]], ["cstoreTraffic", ["PQS05_traffic"]]]);
  assert.deepEqual(S.csSheets([[["Store #", "Business Date", "Net Sales Amount"]]], C.codeByName), []);
});
test("the sales import knows its files by their column names, and leaves the labor import's alone", () => {
  const yes = { hourly: ["Store Number", "Business Date", "Point Of PurchaseName", "QuarterHourID", "Sales", "CustomerCounts"], daily: ["Store #", "Store Description", "Business Date", "Net Sales Amount"], variance: ["StoreNumber", "Business Date", "Ideal Labor Hours", "Actual Labor Hours"],
    cstore: HEAD, traffic: ["Store", "From", "To", "Hour", "Transactions"], export: ["Store", "Date", "Grocery", "Notes"], lottery: ["Store", "Date", "Online Sales", "Instant Sales"],
    punches: ["LastName", "FirstName", "Pay Class", "InPunchTime", "OutPunchTime", "EarnCode", "EarnHours", "Dist Department Desc", "Dist Store Desc"] };
  const no = { punches: ["Store Number", " Business Date", " Punch In Date", " Punch In Time", " Hours"], payroll: ["Store", "EmployeeID", "PayRate", "RegularHours"], hr: ["Legal_Lastname", "Legal_Firstname", "Hire_Date", "Seniority_Date", "Store_Desc"], other: ["Store", "Date", "Notes"] };
  Object.entries(yes).forEach(([k, h]) => assert.equal(S.isSales([[["A title"], [], h]]), true, k));
  Object.entries(no).forEach(([k, h]) => assert.equal(S.isSales([[h]]), false, k));
  assert.equal(S.isSales([[["Notes"]], [HEAD]]), true);
});
test("a store's old name counts as today's store once it's set in Settings", () => {
  assert.equal(C.codeByName("Corner Mart 1234 Main St"), "");
  global.config = { cstoreNames: { "Corner Mart 1234 Main St": "PQS05", "Gone Mart": "PQS77", "Scarborough Travel Stop": "PQS05" } };
  assert.deepEqual(["Corner Mart 1234 Main St", "corner mart 1234 main st.", "Gone Mart", "Scarborough Travel Stop"].map(C.codeByName), ["PQS05", "PQS05", "", "STS"]);
  assert.equal(C.finder(C.book())("Corner Mart 1234 Main St"), "PQS05");
  delete global.config;
});
test("counts by day and hour join the daily sales, and a day with hours missing is left out", () => {
  const AP = Array.from({ length: 24 }, (_, h) => (h % 12 || 12) + (h < 12 ? "AM" : "PM")), H = ["Store", "Date", "Day", "Hour starting", "Transactions"];
  const day = (d, f, s) => AP.map((x, h) => [s || "PQS #05 - Hope", d, "", x, f(h)]), rows = [H].concat(day("2026-01-05", h => h < 5 ? "" : "10"), day("2026-01-06", () => "1").slice(1), day("2026-01-07", () => ""), day("2026-01-08", () => 2, "Burger King Hope"), [["PQS #05 - Hope", "2026-01-05", "", "25PM", "3"]]);
  const r = S.csDayHours(rows, C.codeByName);
  assert.deepEqual(r.docs, { PQS05_2026: { store: "PQS05", year: "2026", cs: true, days: { "01-05": { t: 190, e: 0 } } }, PQS05_2026_hours: { store: "PQS05", year: "2026", cs: true, hours: { "01-05": ",,,,," + Array(19).fill(10).join(",") } } });
  assert.deepEqual([r.left, r.bad, r.strangers, r.days, r.total], [{ partial: 1, empty: 1, holes: [] }, 1, ["Burger King Hope"], 1, 190]);
  assert.equal(S.isSales([[H]]), true); assert.deepEqual(S.csSheets([[HEAD, row("PQS #05 - Hope", "2026-01-05", 1000)], rows], C.codeByName).map(x => x.kind), ["cstore", "cstoreHours"]);
});
test("a week shows its transactions only when nearly every store-day has a count", () => {
  const wk = n => Object.fromEntries(Array.from({ length: 7 }, (_, k) => [add("2026-01-05", k), k < n ? { i: 100, s: "", t: 50 } : { i: 100, s: "" }]));
  assert.deepEqual([[7, 7], [7, 6], [7, 0], [1, 0]].map(([a, b]) => V.together({ A: wk(a), B: wk(b) }, ["A", "B"], "2026-01-05").counted), [true, true, false, false]);
});
test("a day with a hole in its busy hours is filled in and marked, or left out when too much is gone; slow nights and early closes stay", () => {
  const rows = [["Store", "Date", "Hour starting", "Transactions"]], put = (d, f, s) => { for (let h = 0; h < 24; h++) rows.push([s || "PQS #05 - Hope", d, h, f(h) || ""]); };
  const usual = h => h < 5 ? 2 : 20;
  for (let k = 5; k < 10; k++) put("2026-01-0" + k, usual);
  put("2026-01-10", h => h > 6 && h < 12 ? 0 : usual(h)); put("2026-01-11", h => h === 8 ? 0 : usual(h)); put("2026-01-12", h => h > 0 && h < 5 ? 0 : usual(h)); put("2026-01-13", h => h > 17 ? 0 : usual(h));
  put("2026-01-10", h => h > 6 && h < 12 ? 0 : 20, "Scarborough Travel Stop");
  const r = S.csDayHours(rows, C.codeByName);
  assert.deepEqual([r.left.holes, r.filled], [[{ code: "STS", iso: "2026-01-10" }], [{ code: "PQS05", iso: "2026-01-10", e: 100 }, { code: "PQS05", iso: "2026-01-11", e: 20 }]]);
  assert.deepEqual([r.docs.PQS05_2026.days["01-10"], r.docs.PQS05_2026.days["01-11"], r.docs.PQS05_2026.days["01-12"].e], [{ t: 390, e: 100 }, { t: 390, e: 20 }, 0]);
  put("2026-01-14", h => h > 6 && h < 20 ? 0 : usual(h)); put("2026-01-15", h => h === 8 ? 0 : usual(h) / 2);
  assert.deepEqual(S.csDayHours(rows, C.codeByName).left.holes.filter(x => x.code === "PQS05").map(x => x.iso), ["2026-01-14", "2026-01-15"], "more guess than count, and a day that's low in its other hours too");
  assert.deepEqual(Object.keys(r.docs.PQS05_2026_hours.hours), ["01-05", "01-06", "01-07", "01-08", "01-09", "01-12", "01-13"], "the hour-by-hour record keeps complete days only"); assert.equal(r.docs.STS_2026, undefined);
});
test("approvals and a different home store are kept apart from the punches, without approver names or codes", () => {
  const H = ["Lastname", "Firstname", "Pay Class", "InPunchTime", "OutPunchTime", "EarnCode", "EarnHours", "Employee Approved", "Supervisor Approved", "Home Store Desc", "Dist Department Desc", "Dist Store Desc"];
  const p = (l, d, e, s, home) => [l, "Pat", "Hourly", d + " 9:00 AM", d + " 5:00 PM", "R", 8, e, s, home, "Team Member", "Paradise Quick Stop 05"];
  const rows = [H, p("Doe", "2026-03-02", "0AB1C2D3E(03/03/2026)", "JaneB(03/16/2026)", "Paradise Quick Stop 05"), p("Roe", "2026-03-02", "No", "No", "Scarborough Travel Stop"), p("Poe", "2026-03-03", "No", "No", "Paradise Quick Stop 05")];
  const r = S.csPunchDocs(rows, C.codeByName, "2026-03-05", {}), k = Object.fromEntries(Object.entries(r.docs.PQS05_2026_punches.people).map(([a, n]) => [n.slice(0, 3), a]));
  assert.deepEqual(r.extra, { cs_extra_PQS05_2026: { store: "PQS05", year: "2026", cs: true, rows: { "03-02": [`${k.Doe},540,1,14,`, `${k.Roe},540,,,STS`].sort().join(";"), "03-03": "" } } });
  assert.doesNotMatch(JSON.stringify([r.docs, r.extra]), /0AB1C2D3E|JaneB/);
  assert.deepEqual(S.csPunchDocs(rows.map(x => x.filter((_, i) => ![7, 8, 9].includes(i))), C.codeByName, "2026-03-05", {}).extra, {}, "a lighter copy without those columns leaves what was saved alone");
});
test("an average week averages each weekday over its counted days only, store by store", () => {
  const run = (mon, n, f) => Object.fromEntries(Array.from({ length: n }, (_, k) => [add(mon, k), { t: f(k) }]));
  const A = Object.assign(run("2026-07-12", 7, () => 100), run("2026-12-13", 7, k => k === 4 ? 300 : 100)); delete A["2026-12-13"].t; A["2026-05-31"] = { t: 9999 };
  const w = V.weekly({ A, B: run("2026-12-13", 7, () => 50), C: run("2026-12-13", 3, () => 70) }, ["A", "B", "C"], "2026-06-22", "2026-12-21");
  assert.deepEqual([w.h, w.week, w.n, w.least, w.most, w.from, w.to], [[150, 150, 150, 150, 250, 150, 150], 1150, 2, 7, 13, "2026-07-12", "2026-12-19"]);
  assert.equal(V.weekly({ A: {} }, ["A"], "2026-06-22", "2026-12-21"), null);
  const t = { from: "2026-06-22", to: "2026-12-21", h: Array(24).fill(5) };
  assert.match(V.chart(t, w, ["A", "B", "C"]), /Based on 7 to 13 counted days per store between Jul 12 and Dec 19; the other days aren't loaded\. From 2 of 3 stores/);
  assert.doesNotMatch(V.chart(t, null, ["A"]), /data-cschart/, "no button until there are daily counts");
});
test("C-stores show transactions, and dollars only for lottery, never on a GM's page, and say so when a week has no counts", async () => {
  const add2 = (iso, n) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10), docs = { PQS05_2026: { store: "PQS05", days: {}, traffic: {} } };
  for (let k = 0; k < 7; k++) { docs.PQS05_2026.days[add2("2026-11-02", k).slice(5)] = { t: 300, i: 4321, lo: 50, li: 60, mc: 1, ma: 200, mf: 1, s: "" }; docs.PQS05_2026.days[add2("2026-08-03", k).slice(5)] = { i: 4321, lo: 50, li: 60, mc: 1, ma: 200, mf: 1, s: "" }; }
  const I = { cstore: { to: "2026-12-27", stores: { PQS05: { from: "2024-01-01", to: "2026-12-27" } }, yearAt: {} }, cstoreHours: { to: "2026-12-20", stores: { PQS05: { from: "2026-06-23", to: "2026-12-20" } } }, cstoreTraffic: { stores: { PQS05: { from: "2025-10-27", to: "2025-12-21" } } } };
  assert.deepEqual([V.through(I), V.through({ cstore: { to: "2026-12-27" } }), V.firstCount(I, ["PQS05"])], ["2026-12-20", "2026-12-27", "2025-10-27"], "newer sales without counts don't move Traffic on");
  require("../saleswhen.js"); globalThis.LeadMiSalesIndex = I; const was = globalThis.FS; globalThis.FS = { db: 1, doc: (_, a, id) => id, getDoc: async id => ({ exists: () => !!docs[id], data: () => docs[id] }) };
  try {
    const seen = await Promise.all([["card", "2026-11-02"], ["panel", "2026-11-02"], ["card", "2026-08-03"], ["panel", "2026-08-03"]].map(([kind, mon]) => V.weekHtml(kind, ["PQS05"], I.cstore, mon, V.through(I))));
    assert.match(seen[0], />\$770</); assert.match(seen[1], /Lottery<\/div><div class="v">\$770</);
    seen.forEach(h => assert.doesNotMatch(h.replaceAll(">$770<", ""), /\$|\bsales\b|4,321|30,247/i));
    assert.match(seen[0], /class="pill info tmtip"[^>]*data-rank="transactions" data-rankv="2100"[^>]*>2,100</, "a badge that sorts by the week's total"); assert.match(seen[1], /2,100/); assert.match(seen[2], /No transaction counts for this week/); assert.match(seen[3], /no count for this week/);
    globalThis.LMGm = { on: () => true }; assert.doesNotMatch(await V.weekHtml("panel", ["PQS05"], I.cstore, "2026-11-02", V.through(I)), /\$|>Lottery</); delete globalThis.LMGm;
  } finally { globalThis.FS = was; delete globalThis.LeadMiSalesIndex; }
});
test("a store's card sorts by its counted days plus an average day when a day is missing, and money orders by how many more or fewer than last year", async () => {
  const shift = (iso, n) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10), days = (mon, t, mc, skip) => Object.fromEntries(Array.from({ length: 7 }, (_, k) => [shift(mon, k).slice(5), Object.assign({ i: 100, lo: 1, li: 1, mc, ma: 5, mf: 1, s: "" }, k === skip ? {} : { t })]));
  const docs = { PQS01_2026: { days: days("2026-12-13", 100, 1) }, PQS01_2025: { days: days("2025-12-14", 125, 2) }, PQS02_2026: { days: days("2026-12-13", 90, 6, 3) }, PQS02_2025: { days: days("2025-12-14", 90, 4) }, PQS02_traffic: { traffic: { a: { from: "2026-06-22", to: "2026-12-19", h: Array(24).fill(181 * 5) } } } };
  const span = { from: "2024-12-31", to: "2026-12-19" }, stores = { PQS01: span, PQS02: span }, was = globalThis.FS;
  globalThis.LeadMiSalesIndex = { cstore: { to: "2026-12-19", stores, yearAt: { 2025: 7, 2026: 7 } }, cstoreHours: { to: "2026-12-19", stores }, cstoreTraffic: { at: 7, stores: { PQS02: span } } };
  globalThis.FS = { db: 1, doc: (_, a, id) => id, getDoc: async id => ({ exists: () => !!docs[id], data: () => docs[id] }) };
  delete require.cache[require.resolve("../cstore-sales.js")]; const F = require("../cstore-sales.js");
  const out = {}; const card = code => new Promise(res => { const s = { dataset: { cssales: "card", codes: code }, closest: () => null, set innerHTML(h) { res(h); } }; F.fill({ querySelectorAll: () => [s] }); });
  try { for (const c of Object.keys(stores)) out[c] = [...(await card(c)).matchAll(/class="pill (\w+)[^>]*?data-rank="([^"]+)" data-rankv="([^"]+)"[^>]*>([^<]+)</g)].map(m => m.slice(1)); }
  finally { globalThis.FS = was; delete globalThis.LeadMiSalesIndex; }
  assert.deepEqual(out.PQS01.map(x => x.slice(1)), [["transactions", "700", "700"], ["transactions vs ly", "-20", "−20%"], ["orders", "7", "7"], ["orders vs ly", "-7", "−7"], ["lottery", "14", "$14"], ["lottery vs ly", "0", "0%"]]);
  assert.deepEqual(out.PQS02.map(x => x.slice(1)), [["transactions", "660", "About 660"], ["orders", "42", "42"], ["orders vs ly", "14", "+14"], ["lottery", "14", "$14"], ["lottery vs ly", "0", "0%"]]);
});
test("a store with no past weeks at all doesn't blank the others' week, but one missing week out of a few does", async () => {
  const shift = (iso, n) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10), mon = "2026-02-01", codes = ["PQS01", "PQS02", "PQS03"], docs = {}, span = { from: "2025-06-22", to: "2026-12-19" }, stores = Object.fromEntries(codes.map(c => [c, span]));
  codes.forEach(c => { docs[c + "_2026"] = { days: Object.fromEntries(Array.from({ length: 7 }, (_, k) => [shift(mon, k).slice(5), { i: 100, mc: 0, ma: 0, s: "" }])) }; });
  const weeks = (...M) => ({ traffic: Object.fromEntries(M.map(m => [m, { from: m, to: shift(m, 6), h: Array(24).fill(10) }])) });
  Object.assign(docs, { PQS01_traffic: weeks(mon, "2026-02-08"), PQS02_traffic: weeks(mon, "2026-02-08") });
  const I = { cstore: { to: "2026-12-19", stores, yearAt: {} }, cstoreHours: { to: "2026-12-19", stores }, cstoreTraffic: { at: 1, stores: { PQS01: span, PQS02: span } } }, was = globalThis.FS;
  globalThis.LeadMiSalesIndex = I; globalThis.FS = { db: 1, doc: (_, a, id) => id, getDoc: async id => ({ exists: () => !!docs[id], data: () => docs[id] }) };
  const fresh = () => { delete require.cache[require.resolve("../cstore-sales.js")]; return require("../cstore-sales.js").weekHtml("card", codes, I.cstore, mon, "2026-12-19"); };
  try {
    const h = await fresh(); assert.match(h, /480/); assert.match(h, /7 days of transactions missing/);
    docs.PQS02_traffic = weeks("2026-02-08"); assert.match(await fresh(), /No transaction counts for this week/);
  } finally { globalThis.FS = was; delete globalThis.LeadMiSalesIndex; }
});
test("a day missing an hour counts when every store was that slow, like Christmas, and not when only this one was", () => {
  const fill = slow => { const rows = [["Store", "Date", "Day", "Hour starting", "Transactions"]];
    for (let s = 1; s <= 7; s++) for (let w = 0; w < 5; w++) for (let h = 0; h < 24; h++) { const iso = add("2026-11-27", w * 7), low = w === 4 && (slow || s === 1); rows.push(["PQS #0" + s, iso, "", String(h), w === 4 && s === 1 && h === 8 ? "" : low ? 11 : 20]); }
    const r = S.csDayHours(rows, n => n.replace("PQS #", "PQS")); return [r.filled, r.left.holes]; };
  assert.deepEqual(fill(true), [[{ code: "PQS01", iso: "2026-12-25", e: 20 }], []]);
  assert.deepEqual(fill(false), [[], [{ code: "PQS01", iso: "2026-12-25" }]]);
});
test("lottery is compared only at stores with both weeks complete, and not at all when a day's lottery isn't loaded", () => {
  const wk = (mon, lo, li) => Object.fromEntries(Array.from({ length: 7 }, (_, k) => [add(mon, k), { i: 5, s: "", lo, li }])), L = D => { const t = V.together(D, Object.keys(D), "2026-12-13"); return [t.lo + t.li, t.lnow, t.lwas, t.lcompared, t.nol]; };
  const D = { A: Object.assign(wk("2026-12-13", 10, 20), wk("2025-12-14", 15, 25)), N: wk("2026-12-13", 1, 1) };
  assert.deepEqual(L(D), [224, 210, 280, 1, 0]); delete D.A["2026-12-14"].lo; assert.deepEqual(L(D).slice(1), [0, 0, 0, 1]);
});
test("a filled-in day says About, and a blank that's there for good says why", async () => {
  const shift = (iso, n) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10), wk = (mon, f) => Object.fromEntries(Array.from({ length: 7 }, (_, k) => [shift(mon, k).slice(5), Object.assign({ i: 100, mc: 0, ma: 0, s: "" }, f(k))]));
  const docs = { PQS01_2026: { days: wk("2026-12-13", k => k ? { t: 100, e: 0 } : { t: 100, e: 10 }) }, PQS01_2025: { days: wk("2025-12-14", () => ({ t: 140 })) }, PQS02_2026: { days: wk("2026-12-13", () => ({ t: 50 })) }, PQS03_2026: { days: wk("2026-12-13", () => ({ t: 60 })) }, PQS03_2025: { days: wk("2025-12-14", k => k === 6 ? { s: "z", i: 0 } : {}) } };
  const span = { from: "2023-12-31", to: "2026-12-19" }, stores = { PQS01: span, PQS02: { from: "2026-07-06", to: "2026-12-19" }, PQS03: span }, was = globalThis.FS;
  globalThis.LeadMiSalesIndex = { cstore: { to: "2026-12-19", stores, yearAt: {} }, cstoreHours: { to: "2026-12-19", stores } }; globalThis.FS = { db: 1, doc: (_, a, id) => id, getDoc: async id => ({ exists: () => !!docs[id], data: () => docs[id] }) };
  delete require.cache[require.resolve("../cstore-sales.js")]; const F = require("../cstore-sales.js"), card = code => new Promise(res => F.fill({ querySelectorAll: () => [{ dataset: { cssales: "card", codes: code }, closest: () => null, set innerHTML(h) { res(h); } }] }));
  try {
    const [a, b, c, d] = await Promise.all(["PQS01", "PQS02", "PQS03", "PCW01"].map(card));
    assert.match(a, />About 700</); assert.match(a, /About 10 of this is the usual count/); assert.match(a, />−29%</); assert.match(a, />Same</, "none sold either year is still a count"); assert.doesNotMatch(a, /missing<|avg/);
    assert.equal(b.match(/>Not open then</g).length, 3); assert.match(c, />No counts then</); assert.match(c, />Days missing then</); assert.match(d, /CStorePro has no traffic for this location/);
    assert.doesNotMatch([b, c].join().replace(/data-tip="[^"]*"/g, "").match(/<span class="tmtip"[^>]*>[^<]*/g).join(), /"[^"]*"[^>]*>[^<]*\d/, "no digits, or the card would sort by them");
    const W = globalThis.LMSalesWhen, now = W.thisWeek;
    try {
      W.thisWeek = () => "2026-12-20"; assert.match(await card("PQS01"), />Last week, Dec 13 to Dec 19</);
      W.thisWeek = () => "2026-12-27"; assert.match(await card("PQS01"), />Newest full week loaded, Dec 13 to Dec 19\. Counts stop at Dec 19</, "older counts aren't called last week");
    } finally { W.thisWeek = now; }
  } finally { globalThis.FS = was; delete globalThis.LeadMiSalesIndex; }
});

test("a week's count is split over its days for the months: exact inside a month, marked as an estimate across two", () => {
  const wk = (sun, i) => Object.fromEntries(i.map((v, k) => [add(sun, k), { i: v, s: "" }])), sum = (o, a, b) => Object.keys(o).filter(d => d >= a && d <= b).reduce((s, d) => s + (o[d].t || 0), 0);
  const D = { A: Object.assign(wk("2025-10-26", [100, 100, 100, 100, 100, 200, 300]), wk("2025-11-02", [1, 2, 3, 4, 5, 6, 7]), wk("2025-11-09", [1, 0, 1, 1, 1, 1, 1]), { "2025-11-16": { i: 5, t: 50, s: "" } }) };
  const o = V.byDay(D, { A: { "2025-10-26": 1000, "2025-11-02": 280, "2025-11-09": 70, "2025-11-16": 999 } }).A;
  assert.deepEqual([sum(o, "2025-10-26", "2025-10-31"), sum(o, "2025-11-01", "2025-11-01"), o["2025-11-01"].e], [700, 300, 300]);
  assert.deepEqual([Math.round(sum(o, "2025-11-02", "2025-11-08")), o["2025-11-02"].e, o["2025-11-10"].t], [280, 0, 10]);
  assert.equal(o["2025-11-16"].t, 50, "a week with daily counts keeps them"); assert.equal(D.A["2025-11-02"].t, undefined, "the loaded days aren't changed");
});
test("a month missing a day in either year is compared without that date, and not at all with too many missing", () => {
  const month = (m, n, t) => Object.fromEntries(Array.from({ length: n }, (_, k) => [add(m, k), { i: 5, s: "", t, lo: 10, li: 0, mc: 1, ma: 1 }]));
  const D = { A: Object.assign(month("2026-11-01", 30, 90), month("2025-11-01", 30, 100)) }, run = () => { const t = V.together(D, ["A"], "2026-11-01", 30, null, { from: "2025-11-01", len: 30 }); return [t.tnow, t.twas, t.lnow, t.lwas, t.mcompared]; };
  assert.deepEqual(run(), [2700, 3000, 300, 300, 1]);
  delete D.A["2026-11-10"]; delete D.A["2025-11-20"]; assert.deepEqual(run(), [2520, 2800, 280, 280, 1]);
  D.A["2025-11-10"].s = "c"; assert.deepEqual(run().slice(2), [0, 0, 0], "a catch-up day holds other days' money");
  for (let k = 0; k < 3; k++) delete D.A[add("2026-11-01", k)]; assert.deepEqual(run(), [0, 0, 0, 0, 0]);
});
