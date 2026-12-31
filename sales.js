/* ============================================================
   LeadMi · Sales history import (Settings → Sales history)

   Admins load sales history here so LeadMi can suggest labor from it.
   Two kinds of file, recognized by their columns:
     - Hourly sales (RTI "Hourlysales.csv", one row per store × date ×
       quarter-hour × channel). Plain .csv or gzip-compressed .csv.gz.
       Read as a stream, so a multi-GB file never sits in memory whole.
     - Daily sales (RTI cash sheet .xlsx/.csv: one row per store × day).
     - BK Labor Variance report (.csv: one row per store × day with
       projected and actual sales plus standard, scheduled, ideal and
       actual labor hours and dollars).
     - C-store daily sales (.csv: one row per C-store × day with inside
       sales, lottery and money orders, from CStorePro). A file only ever
       holds one business: a Burger King file with no fast food stores in
       it, or a C-store file with none of ours, is stopped before saving.

   Storage (Firestore, built to stay inside its limits):
     sales_hourly/{store}_{YYYY-MM}  one doc per store per month; each day
                                     holds 96 quarter-hour sales and customer
                                     counts plus an hourly channel split,
                                     packed as short strings (~40 KB a doc)
     sales_daily/{store}_{YYYY}      one doc per store per year, a map of days
                                     C-stores use the same place under their
                                     codes (PQS05_2026), marked cs, with their
                                     own columns (csDailyDocs). Nothing for BK
                                     reads them; cstore-sales.js does
     labor_variance/{store}_{YYYY-MM} one doc per store per month: each day's
                                     projected/actual sales and standard,
                                     scheduled, ideal and actual labor
                                     (store totals only, no people)
     sales_imports/{timestamp}       import log
     config/sales_index              what's loaded, for the preview

   Duplicate protection: doc IDs are fixed (store + month / year) and each
   day is written whole, so loading the same file again replaces those days
   instead of adding them twice. Duplicate rows inside a file are counted and
   only the last one is kept. Writes go out in small batches (≤ 100 docs and
   ≤ 4 MB each); if the upload stops, "Resume" continues with the batches
   not yet saved.

   Depends on the core page: $, esc, toast, isAdmin, sessionName, storeIndex,
   fsErrorText, FS, XLSX.
   ============================================================ */
(function (root) {
  "use strict";

  /* ---------- pure helpers (also used by the Node test) ---------- */
  const QH = 96;
  const UNTIMED_QH = 48;                 // 12:00 PM: where untimed daily totals get dumped
  const UNTIMED_SHARE = 0.5;             // a day with over half its sales in that one block has no real hourly detail
  const norm = s => String(s == null ? "" : s).replace(/^\uFEFF/, "").replace(/\s+/g, " ").trim().toLowerCase();
  function isoDate(v) {
    if (v instanceof Date && !isNaN(v)) return v.getFullYear() + "-" + String(v.getMonth() + 1).padStart(2, "0") + "-" + String(v.getDate()).padStart(2, "0");
    const s = String(v == null ? "" : v).trim();
    let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (m) return m[3] + "-" + m[1].padStart(2, "0") + "-" + m[2].padStart(2, "0");
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return m[1] + "-" + m[2] + "-" + m[3];
    return "";
  }
  function channelGroup(name) {
    const n = String(name || "").toLowerCase();
    if (/drive ?thru|drivethru|drive-thru/.test(n)) return 0;                       // drive-thru
    if (/pick ?up/.test(n)) return 1;                                                // 3rd-party pickup = counter
    if (/deliver|doordash|door dash|uber|grub/.test(n)) return 2;                    // delivery
    return 1;                                                                        // dine in, take out, kiosk, front counter
  }
  const CH = ["dt", "ct", "dl"];
  function splitCSVLine(line) {
    if (line.indexOf('"') < 0) return line.split(",");
    const out = []; let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
      else if (c === '"') q = true; else if (c === ",") { out.push(cur); cur = ""; } else cur += c;
    }
    out.push(cur); return out;
  }
  function hourlyColumns(header) {
    const h = header.map(norm), find = (...names) => { for (const n of names) { const i = h.indexOf(n); if (i >= 0) return i; } return -1; };
    const c = { store: find("store number", "store #", "store"), date: find("business date"), ch: find("point of purchasename", "point of purchase name"), qh: find("quarterhourid", "quarter hour id"), sales: find("sales"), cust: find("customercounts", "customer counts") };
    return Object.values(c).every(i => i >= 0) ? c : null;
  }
  // Streams an hourly CSV (string chunks) into per store-day arrays.
  function makeHourlyAggregator() {
    const days = new Map();        // "store|iso" -> Float64Array(QH*2 + 24*3)
    const seen = new Map();        // duplicate guard: "store|iso" -> one 32-bit mask per quarter-hour (a bit per channel)
    const chId = new Map();
    let cols = null, buf = "", rows = 0, dupes = 0, bad = 0, header = null;
    const W = QH * 2 + 24 * 3;
    function line(l) {
      if (!l) return;
      const f = splitCSVLine(l);
      if (!cols) { header = f; cols = hourlyColumns(f); if (!cols) throw new Error("columns don't look like hourly sales (need Store Number, Business Date, Point Of PurchaseName, QuarterHourID, Sales, CustomerCounts)"); return; }
      const store = String(f[cols.store] || "").replace(/\D/g, ""), iso = isoDate(f[cols.date]), qh = +f[cols.qh], s = +f[cols.sales] || 0, c = +f[cols.cust] || 0, chName = f[cols.ch];
      if (!store || !iso || !(qh >= 0 && qh < QH)) { bad++; return; }
      rows++;
      if (s === 0 && c === 0) return;
      const k = store + "|" + iso;
      let a = days.get(k); if (!a) { a = new Float64Array(W); days.set(k, a); seen.set(k, new Uint32Array(QH)); }
      let ci = chId.get(chName); if (ci === undefined) { ci = chId.size; chId.set(chName, ci); }
      if (ci < 32) { const m = seen.get(k), bit = 1 << ci; if (m[qh] & bit) { dupes++; return; } m[qh] |= bit; }   // keep the first copy of a repeated row
      a[qh] += s; a[QH + qh] += c; a[QH * 2 + channelGroup(chName) * 24 + (qh >> 2)] += s;
    }
    return {
      push(text) { buf += text; let i; while ((i = buf.indexOf("\n")) >= 0) { line(buf.slice(0, i).replace(/\r$/, "")); buf = buf.slice(i + 1); } },
      end() { if (buf) line(buf.replace(/\r$/, "")); buf = ""; seen.clear(); return { days, rows, dupes, bad }; }
    };
  }
  const r2 = v => Math.round(v * 100) / 100;
  const packArr = (a, from, n, dp) => { let s = ""; for (let i = 0; i < n; i++) { const v = a[from + i]; s += (i ? "," : "") + (v ? (dp ? String(r2(v)) : String(Math.round(v))) : ""); } return s; };
  // Do these sheets (arrays of rows; the top of a file is enough) hold anything this import reads? Only the column names are looked at.
  const isSales = sheets => sheets.some(rows => rows.some(r => {
    const h = (r || []).map(norm), has = (...L) => L.every(x => h.includes(x));
    return !!hourlyColumns(h) || isTraffic(h) || isDayHours(h) || isPunches(h) || has("ideal labor hours", "business date")
      || (has("business date") && (has("store #") || has("store number")) && (has("net sales amount") || has("true net sales amount")))
      || (has("store") && (Object.values(EXPORTS).some(x => has(...Object.values(x))) || (has("date") && h.some(x => /^inside sales/.test(x)))));
  }));
  // Turns aggregated store-days into {docId: {store, month, days:{DD:{...}}}} plus a summary.
  function hourlyDocs(days) {
    const docs = {}, untimed = {}, stores = new Set(); let from = "", to = "";
    days.forEach((a, k) => {
      const [store, iso] = k.split("|"); let t = 0, c = 0;
      for (let i = 0; i < QH; i++) { t += a[i]; c += a[QH + i]; }
      if (t <= 0 && c <= 0) return;
      const u = t > 0 && a[UNTIMED_QH] / t > UNTIMED_SHARE ? 1 : 0;
      if (u) (untimed[store] = untimed[store] || []).push(iso);
      const id = store + "_" + iso.slice(0, 7);
      const d = docs[id] || (docs[id] = { store, month: iso.slice(0, 7), days: {} });
      d.days[iso.slice(8)] = { t: r2(t), c: Math.round(c), u, q: packArr(a, 0, QH, true), k: packArr(a, QH, QH, false),
                               dt: packArr(a, QH * 2, 24, true), ct: packArr(a, QH * 2 + 24, 24, true), dl: packArr(a, QH * 2 + 48, 24, true) };
      stores.add(store); if (!from || iso < from) from = iso; if (!to || iso > to) to = iso;
    });
    return { docs, untimed, stores: [...stores], from, to };
  }
  // Daily cash sheet rows (array of arrays, header first) -> {docId: {store, year, days:{MM-DD:{...}}}}
  function dailyDocs(rows) {
    let hi = rows.findIndex(r => (r || []).some(v => norm(v) === "business date") && (r || []).some(v => /^store ?#?$|^store number$/.test(norm(v))));
    if (hi < 0) return null;
    const h = rows[hi].map(norm), find = (...names) => { for (const n of names) { const i = h.indexOf(n); if (i >= 0) return i; } return -1; };
    const c = { store: find("store #", "store number"), name: find("store description"), date: find("business date"), net: find("net sales amount"), tnet: find("true net sales amount"),
                tx: find("transactions amount"), dlv: find("delivery sales amount"), dtx: find("drive thru # amount"), disc: find("discount total amount"), kiosk: find("kiosk sales$ amount") };
    if (c.store < 0 || c.date < 0 || (c.net < 0 && c.tnet < 0)) return null;
    const num = v => { const x = typeof v === "number" ? v : parseFloat(String(v == null ? "" : v).replace(/[$,\s]/g, "")); return isFinite(x) ? x : null; };
    const docs = {}, names = {}, blank = [], stores = new Set(), seen = new Map(), repeats = []; let from = "", to = "", dupes = 0;
    for (let i = hi + 1; i < rows.length; i++) {
      const r = rows[i] || []; const store = String(r[c.store] == null ? "" : r[c.store]).replace(/\D/g, ""), iso = isoDate(r[c.date]);
      if (!store || !iso) continue;
      const net = num(r[c.net]), tnet = c.tnet >= 0 ? num(r[c.tnet]) : null, sales = net || tnet;
      if (c.name >= 0 && r[c.name]) names[store] = String(r[c.name]).trim();
      if (!sales || sales <= 0) { blank.push(store + " " + iso); continue; }   // closed, or no data yet: not a slow day
      const id = store + "_" + iso.slice(0, 4), key = store + "|" + iso;
      if (seen.has(key)) dupes++;
      seen.set(key, sales);
      const d = docs[id] || (docs[id] = { store, year: iso.slice(0, 4), days: {} });
      d.days[iso.slice(5)] = { n: net, tn: tnet, x: num(r[c.tx]), d: num(r[c.dlv]), dt: num(r[c.dtx]), dc: num(r[c.disc]), k: num(r[c.kiosk]) };
      stores.add(store); if (!from || iso < from) from = iso; if (!to || iso > to) to = iso;
    }
    // the same sales to the cent as the day before is usually a re-polled day, flag it
    Object.values(docs).forEach(d => { const ks = Object.keys(d.days).sort(); for (let i = 1; i < ks.length; i++) { const a = d.days[ks[i - 1]], b = d.days[ks[i]]; if (a.n != null && a.n === b.n && a.d === b.d) repeats.push(d.store + " " + d.year + "-" + ks[i]); } });
    return { docs, names, blank, repeats, dupes, stores: [...stores], from, to };
  }
  // BK Labor Variance report rows (header first) -> {docId: {store, month, days:{DD:{...}}}}
  function varianceDocs(rows) {
    const hi = rows.findIndex(r => (r || []).some(v => norm(v) === "ideal labor hours") && (r || []).some(v => norm(v) === "business date"));
    if (hi < 0) return null;
    const h = rows[hi].map(norm), f = n => h.indexOf(n);
    const c = { store: f("storenumber") >= 0 ? f("storenumber") : f("store number"), date: f("business date"), p: f("projected daily sales"), s: f("actual daily sales"),
                sh: f("standard labor hours"), ch: f("scheduled labor hours"), ih: f("ideal labor hours"), ah: f("actual labor hours"),
                sd: f("standard labor $"), cd: f("scheduled labor $"), id: f("ideal labor $"), ad: f("actual labor $") };
    if (c.store < 0 || c.date < 0 || c.ih < 0 || c.ah < 0) return null;
    const num = v => { const x = parseFloat(String(v == null ? "" : v).replace(/[$,\s]/g, "")); return isFinite(x) ? Math.round(x * 100) / 100 : 0; };
    const docs = {}, stores = new Set(), seen = new Set(), blank = []; let from = "", to = "", dupes = 0;
    for (let i = hi + 1; i < rows.length; i++) {
      const r = rows[i] || []; const store = String(r[c.store] == null ? "" : r[c.store]).replace(/\D/g, "").replace(/^0+/, ""), iso = isoDate(r[c.date]);
      if (!store || !iso) continue;
      const x = {}; ["p", "s", "sh", "ch", "ih", "ah", "sd", "cd", "id", "ad"].forEach(k => { if (c[k] >= 0) x[k] = num(r[c[k]]); });
      if (!(x.s > 0) && !(x.ah > 0)) { blank.push(store + " " + iso); continue; }   // closed that day
      const key = store + "|" + iso; if (seen.has(key)) dupes++; seen.add(key);
      const id = store + "_" + iso.slice(0, 7);
      (docs[id] || (docs[id] = { store, month: iso.slice(0, 7), days: {} })).days[iso.slice(8)] = x;
      stores.add(store); if (!from || iso < from) from = iso; if (!to || iso > to) to = iso;
    }
    return { docs, blank, dupes, stores: [...stores], from, to };
  }
  // Right after a missed day, a day far above the store's usual (the middle day of the four weeks each side) holds more than one day: s = "c".
  // saved: { code: { iso: day } } already in the database. It helps judge the new days and isn't changed. Returns how many were marked.
  function markCatchUps(docs, saved) {
    const by = {}, T = iso => Date.parse(iso + "T12:00:00Z") / 864e5; let marked = 0;
    Object.values(docs).forEach(d => { const m = by[d.store] = by[d.store] || new Map(Object.entries(saved[d.store] || {}).filter(([, x]) => x.i != null).map(([iso, x]) => [iso, [x, false]])); Object.entries(d.days).forEach(([md, x]) => { if (x.i != null) m.set(d.year + "-" + md, [x, true]); }); });
    Object.values(by).forEach(m => { const L = [...m].sort((a, b) => a[0] < b[0] ? -1 : 1); L.forEach(([iso, [x, fresh]], n) => {
      const p = L[n - 1]; if (!fresh || x.s || !p || !(p[1][0].s === "z" || p[1][0].s === "n") || T(iso) - T(p[0]) !== 1) return;
      const near = L.slice(Math.max(0, n - 28), n + 29).filter(([d, [y]]) => d !== iso && !y.s && Math.abs(T(d) - T(iso)) <= 28).map(([, [y]]) => y.i).sort((a, b) => a - b);
      if (near.length >= 7 && x.i > CATCH_UP * near[near.length >> 1]) { x.s = "c"; marked++; }
    }); });
    return marked;
  }
  /* A CStorePro report exactly as it downloads -> { part, rows: [{ code, iso, ... }], strangers }, or null when it isn't one. The title rows
     above the header and the Totals row below are skipped. "sales" is Sales and Services Activity (its Grocery column is TXBL + NonTXBL);
     "lottery" and "money" are the two optional reports. */
  const EXPORTS = {
    sales: { i: "grocery" },
    lottery: { lo: "online sales", li: "instant sales" },
    money: { mc: "items sold", ma: "amount sold", mf: "fees" }
  };
  function csExport(rows, codeOf) {
    let part = "", hi = -1;
    rows.slice(0, 15).some((r, k) => { const h = (r || []).map(norm); if (!h.includes("store")) return false; part = Object.keys(EXPORTS).find(p => Object.values(EXPORTS[p]).every(x => h.includes(x))) || ""; if (part) hi = k; return !!part; });
    if (!part) return null;
    const h = rows[hi].map(norm), store = h.indexOf("store"), date = h.indexOf("date"), notes = h.indexOf("notes"), cols = Object.entries(EXPORTS[part]).map(([k, x]) => [k, h.indexOf(x)]);
    if (date < 0) throw new Error("this CStorePro report has no Date column. Run it again with Group by set to By date");
    const num = v => { const x = typeof v === "number" ? v : parseFloat(String(v == null ? "" : v).replace(/[$,\s]/g, "")); return isFinite(x) ? Math.round(x * 100) / 100 : 0; };
    const out = [], strangers = new Set(); let bad = 0;
    rows.slice(hi + 1).forEach(r => {
      const name = String((r || [])[store] == null ? "" : r[store]).trim(); if (!name || /^totals?$/i.test(name)) return;
      const iso = isoDate(r[date]); if (!iso) { bad++; return; }
      const code = codeOf(name); if (!code) { if (code !== null) strangers.add(name); return; }
      const x = { code, iso }; cols.forEach(([k, j]) => x[k] = num(r[j]));
      if (part === "sales") x.entered = !/not entered/i.test(String(notes < 0 || r[notes] == null ? "" : r[notes]));
      out.push(x);
    });
    return { part, rows: out, strangers: [...strangers], bad };
  }
  /* CStorePro reports dropped together, plus the days already saved -> the same records csDailyDocs makes. A record holds only the columns
     the reports have, so saving it leaves the others as they were. A store's days before its first sale are left out, and so are lottery
     and money orders for a day with no sales row, in the drop or saved. */
  function csJoin(parts, saved) {
    const days = {}, at = (c, d) => (days[c] || (days[c] = {}))[d], flagged = { z: 0, n: 0, c: 0 }, stores = new Set(), docs = {}; let dupes = 0, before = 0, alone = 0, from = "", to = "";
    const sales = parts.filter(p => p.part === "sales"), other = parts.filter(p => p.part !== "sales"), first = {}, seen = new Set();
    Object.entries(saved).forEach(([c, D]) => Object.entries(D).forEach(([d, x]) => { if (x.i > 0 && (!first[c] || d < first[c])) first[c] = d; }));
    sales.forEach(p => p.rows.forEach(x => { if (x.i > 0 && (!first[x.code] || x.iso < first[x.code])) first[x.code] = x.iso; }));
    sales.forEach(p => p.rows.forEach(x => {
      if (at(x.code, x.iso)) dupes++;
      if (!first[x.code] || x.iso < first[x.code]) { before++; return; }
      days[x.code][x.iso] = { i: x.i, s: x.i > 0 ? "" : x.entered ? "z" : "n" };
    }));
    other.forEach(p => p.rows.forEach(({ code, iso, ...v }) => {
      const k = p.part + code + iso; if (seen.has(k)) dupes++; seen.add(k);
      if (!at(code, iso)) { if (((saved[code] || {})[iso] || {}).i == null) { alone++; return; } days[code][iso] = {}; }
      Object.assign(days[code][iso], v);
    }));
    Object.entries(days).forEach(([code, D]) => Object.entries(D).forEach(([iso, x]) => {
      if (x.s) flagged[x.s]++;
      const id = code + "_" + iso.slice(0, 4); (docs[id] || (docs[id] = { store: code, year: iso.slice(0, 4), cs: true, days: {} })).days[iso.slice(5)] = x; stores.add(code);
      if (x.i > 0 || x.i == null) { if (!from || iso < from) from = iso; if (!to || iso > to) to = iso; }   // days nobody has entered yet don't move the last day loaded
    }));
    flagged.c = markCatchUps(docs, saved);
    return { docs, stores: [...stores], strangers: [...new Set(parts.flatMap(p => p.strangers))], flagged, before, alone, bad: parts.reduce((a, p) => a + p.bad, 0), dupes, from, to, counted: false, parts: [...new Set(parts.map(p => p.part))] };
  }
  /* C-store daily sales rows (header first) -> {docId: {store, year, cs, days:{MM-DD:{t,i,lo,li,mc,ma,mf,s}}}}
     t transactions, only on days the file has a count for (never 0, so a file without counts doesn't wipe saved ones). i inside sales (TXBL + NonTXBL), lo / li lottery online / instant, mc / ma / mf money orders sold / amount / fees.
     s: "" a normal day, "z" no inside sales, "n" not entered, "c" a catch-up day holding the days missed just before it. Only "" days count in totals and averages; days before a store's
     first sale are left out. codeOf(name) gives a store's code, or "" when it isn't one of our C-stores. */
  const CATCH_UP = 1.6;
  function csDailyDocs(rows, codeOf) {
    const hi = rows.slice(0, 10).findIndex(r => (r || []).some(v => /^inside sales/.test(norm(v))) && (r || []).some(v => norm(v) === "store") && (r || []).some(v => norm(v) === "date"));
    if (hi < 0) return null;
    const h = rows[hi].map(norm), f = re => h.findIndex(x => re.test(x));
    const c = { store: f(/^store$/), date: f(/^date$/), i: f(/^inside sales/), lo: f(/^lottery online/), li: f(/^lottery instant/), mc: f(/^money orders sold/), ma: f(/^money order amount/), mf: f(/^money order fees/), t: f(/^(transactions|transaction count|customers|customer count)\b/), st: f(/^status$/) };
    const missing = [["lo", "Lottery online"], ["li", "Lottery instant"], ["mc", "Money orders sold"], ["ma", "Money order amount"], ["mf", "Money order fees"]].filter(([k]) => c[k] < 0).map(x => x[1]);
    if (missing.length) throw new Error("this looks like C-store sales, but these columns are missing: " + missing.join(", "));
    const num = v => { const x = parseFloat(String(v == null ? "" : v).replace(/[$,\s]/g, "")); return isFinite(x) ? Math.round(x * 100) / 100 : 0; };
    const docs = {}, stores = new Set(), seen = new Set(), strangers = new Set(), flagged = { z: 0, n: 0, c: 0 }; let from = "", to = "", dupes = 0, before = 0, bad = 0;
    for (let k = hi + 1; k < rows.length; k++) {
      const r = rows[k] || [], name = String(r[c.store] == null ? "" : r[c.store]).trim(), iso = isoDate(r[c.date]);
      if (!name && !iso) continue;
      if (!name || !iso) { bad++; continue; }
      const code = codeOf(name); if (!code) { if (code !== null) strangers.add(name); continue; }
      const st = c.st < 0 ? "" : norm(r[c.st]);
      if (st === "before first sale") { before++; continue; }
      const x = {}; ["i", "lo", "li", "mc", "ma", "mf"].forEach(j => x[j] = num(r[c[j]]));
      const count = c.t < 0 ? 0 : Math.round(num(r[c.t])); if (count > 0) x.t = count;
      x.s = st === "not entered" ? "n" : x.i > 0 ? "" : "z"; if (x.s) flagged[x.s]++;
      const key = code + "|" + iso; if (seen.has(key)) dupes++; seen.add(key);
      const id = code + "_" + iso.slice(0, 4);
      (docs[id] || (docs[id] = { store: code, year: iso.slice(0, 4), cs: true, days: {} })).days[iso.slice(5)] = x;
      stores.add(code); if (!from || iso < from) from = iso; if (!to || iso > to) to = iso;
    }
    flagged.c = markCatchUps(docs, {});
    return { docs, stores: [...stores], strangers: [...strangers], flagged, before, bad, dupes, from, to, counted: c.t >= 0 };
  }
  /* C-store traffic: transactions by hour of the day, added up over a whole period (header first: Store, From, To, Hour, Transactions)
     -> {docId: {store, cs, traffic: {"2026-06-23_2026-12-22": {from, to, h: [24 totals]}}}}. These are totals, never daily counts:
     a day's own count is `t` in csDailyDocs. Periods that overlap are kept side by side and never added together. */
  const isTraffic = h => ["store", "from", "to", "hour", "transactions"].every(x => h.includes(x));
  function csTrafficDocs(rows, codeOf) {
    const hi = rows.slice(0, 10).findIndex(r => isTraffic((r || []).map(norm))); if (hi < 0) return null;
    const h = rows[hi].map(norm), c = { store: h.indexOf("store"), from: h.indexOf("from"), to: h.indexOf("to"), hour: h.indexOf("hour"), n: h.indexOf("transactions") };
    const docs = {}, seen = new Set(), strangers = new Set(); let from = "", to = "", dupes = 0, bad = 0, total = 0;
    for (let k = hi + 1; k < rows.length; k++) {
      const r = rows[k] || [], cell = j => String(r[c[j]] == null ? "" : r[c[j]]).trim(); if (r.every(v => !String(v == null ? "" : v).trim())) continue;
      const name = cell("store"), a = isoDate(r[c.from]), b = isoDate(r[c.to]), hour = cell("hour"), n = cell("n").replace(/,/g, "");
      if (!name || !a || !b || a > b || !/^([01]?\d|2[0-3])$/.test(hour) || !/^\d+(\.0+)?$/.test(n)) { bad++; continue; }
      const code = codeOf(name); if (!code) { if (code !== null) strangers.add(name); continue; }
      const p = a + "_" + b, key = code + "|" + p + "|" + +hour; if (seen.has(key)) { dupes++; continue; } seen.add(key);
      const d = docs[code + "_traffic"] || (docs[code + "_traffic"] = { store: code, cs: true, traffic: {} });
      (d.traffic[p] || (d.traffic[p] = { from: a, to: b, h: Array(24).fill(0) })).h[+hour] = +n; total += +n;
      if (!from || a < from) from = a; if (!to || b > to) to = b;
    }
    const periods = [...new Set(Object.values(docs).flatMap(d => Object.keys(d.traffic)))].sort();
    const short = Object.values(docs).filter(d => Object.keys(d.traffic).some(p => Array.from({ length: 24 }, (_, x) => x).some(x => !seen.has(d.store + "|" + p + "|" + x)))).map(d => d.store);
    return { docs, stores: Object.values(docs).map(d => d.store), strangers: [...strangers], periods, short, bad, dupes, from, to, total };
  }
  /* C-store transactions for each hour of each day (header first: Store, Date, Hour starting, Transactions; "Hour starting" is 12AM to 11PM or 0 to 23)
     -> {docId: ...}, two records per store per year:
       {code}_{year}_hours: {hours: {"MM-DD": "5,2,,1,..."}}: that day's 24 counts from midnight on, blank for none
       {code}_{year}: only `t`, the day's total, which joins that day's sales (csDailyDocs) whichever was loaded first
     A blank count means nobody was rung up that hour. A day needs a row for all 24 hours: with some missing, or nothing all day, it's left out rather than counted low.
     Register data can also have a hole in it: blank hours in the middle of a day that are normally busy. A day is left out when its blanks would usually
     have brought GAP or more customers, going by the middle count for each hour on the store's other days in the file. With under 3 other days to go by,
     each blank hour stands for the quieter of the two hours beside the hole. A slow night hour or an early close stays. */
  const GAP = 10;
  function csHole(H, others) {   // -> the blank hours that make up a hole, [] when there's none
    const busy = H.flatMap((v, h) => v ? [h] : []), out = [];
    for (let k = 1; k < busy.length; k++) {
      const a = busy[k - 1], b = busy[k]; let lost = 0;
      for (let h = a + 1; h < b; h++) { const v = others.map(o => o[h]).sort((x, y) => x - y), m = v.length >> 1; lost += v.length < 3 ? Math.min(H[a], H[b]) : v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; }
      if (lost >= GAP) for (let h = a + 1; h < b; h++) out.push(h);
    }
    return out;
  }
  /* A day with a hole is still counted when most of it is there: each blank hour gets the store's usual count for that hour (the middle one of its complete days,
     the same weekday when it has 3), and the day is marked with how much of it is a guess. It's left out when the guess would be more than what was counted, or
     when the day still comes out under 70% of a usual one, since then more than the blank hours is missing.
     On a day that's slow at every store, like Christmas, a usual one is as slow as the middle store with a complete day (pace). */
  const LOW = 0.7;
  const mid = a => { a.sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; }, sum = A => A.reduce((a, v) => a + v, 0);
  // the store's days to go by, the same weekday when it has 3. days: [[iso, hours]], the store's complete days
  const alike = (iso, days) => { const wd = d => new Date(d + "T12:00:00Z").getUTCDay(), same = days.filter(([d]) => wd(d) === wd(iso)); return (same.length >= 3 ? same : days).map(x => x[1]); };
  function pace(iso, good) {
    const R = Object.values(good).flatMap(days => { const x = days.find(([d]) => d === iso), L = alike(iso, days); return x && L.length >= 3 ? [sum(x[1]) / mid(L.map(sum))] : []; });
    return R.length >= 5 ? Math.min(1, mid(R)) : 1;
  }
  function csFill(H, hole, iso, days, slow) {   // slow: that day's pace
    const L = alike(iso, days); if (L.length < 3) return null;
    const got = sum(H), e = Math.round(hole.reduce((a, h) => a + mid(L.map(o => o[h])), 0));
    return e <= got && got + e >= LOW * slow * mid(L.map(sum)) ? e : null;
  }
  const isDayHours = h => ["store", "date", "hour starting", "transactions"].every(x => h.includes(x));
  function csDayHours(rows, codeOf) {
    const hi = rows.slice(0, 10).findIndex(r => isDayHours((r || []).map(norm))); if (hi < 0) return null;
    const h = rows[hi].map(norm), c = { store: h.indexOf("store"), date: h.indexOf("date"), hour: h.indexOf("hour starting"), n: h.indexOf("transactions") };
    const hourOf = v => { const m = v.match(/^(\d{1,2})(?::00)?\s*([ap])m$/i); return m ? (+m[1] >= 1 && +m[1] <= 12 ? +m[1] % 12 + (/p/i.test(m[2]) ? 12 : 0) : -1) : /^([01]?\d|2[0-3])$/.test(v) ? +v : -1; };
    const by = new Map(), strangers = new Set(), docs = {}, spans = {}, stores = new Set(), left = { partial: 0, empty: 0, holes: [] }, filled = []; let bad = 0, dupes = 0, total = 0, days = 0, from = "", to = "";
    for (let k = hi + 1; k < rows.length; k++) {
      const r = rows[k] || [], cell = j => String(r[c[j]] == null ? "" : r[c[j]]).trim(); if (r.every(v => !String(v == null ? "" : v).trim())) continue;
      const name = cell("store"), iso = isoDate(r[c.date]), hour = hourOf(cell("hour")), n = cell("n").replace(/,/g, "");
      if (!name || !iso || hour < 0 || !/^(\d+(\.0+)?)?$/.test(n)) { bad++; continue; }
      const code = codeOf(name); if (!code) { if (code !== null) strangers.add(name); continue; }
      const id = code + "|" + iso, H = by.get(id) || by.set(id, Array(24).fill(null)).get(id); if (H[hour] != null) dupes++; H[hour] = +n || 0;
    }
    const full = {}; by.forEach((H, id) => { if (!H.includes(null) && H.some(v => v)) (full[id.split("|")[0]] = full[id.split("|")[0]] || []).push(H); });
    const holes = new Map(), good = {};
    by.forEach((H, id) => { const [code, iso] = id.split("|"); if (H.includes(null) || !H.some(v => v)) return; const x = csHole(H, full[code].filter(o => o !== H)); if (x.length) holes.set(id, x); else (good[code] = good[code] || []).push([iso, H]); });
    by.forEach((H, id) => {
      const [code, iso] = id.split("|"), y = iso.slice(0, 4), md = iso.slice(5), t = H.reduce((a, v) => a + (v || 0), 0);
      if (H.includes(null)) { left.partial++; return; } if (!t) { left.empty++; return; }
      const e = holes.has(id) ? csFill(H, holes.get(id), iso, good[code] || [], pace(iso, good)) : 0; if (e == null) { left.holes.push({ code, iso }); return; }
      if (e) filled.push({ code, iso, e });
      const put = (key, what) => docs[key] || (docs[key] = Object.assign({ store: code, year: y, cs: true }, what));
      put(code + "_" + y, { days: {} }).days[md] = { t: t + e, e };   // e: always there, so loading a corrected day clears an old guess
      if (!e) put(code + "_" + y + "_hours", { hours: {} }).hours[md] = H.map(v => v || "").join(",");
      const s = spans[code] || (spans[code] = { from: iso, to: iso }); if (iso < s.from) s.from = iso; if (iso > s.to) s.to = iso;
      stores.add(code); total += t; days++; if (!from || iso < from) from = iso; if (!to || iso > to) to = iso;
    });
    return { docs, stores: [...stores], strangers: [...strangers], spans, left, filled, bad, dupes, total, days, from, to };
  }
  /* Paycom's Time Detail Report, one row per C-store punch, as it downloads
     -> {docId: {store, year, cs, people: {key: "Last, First"}, punches: {"MM-DD": "key,in,out,hours,role,pay;..."}}}, one record per store per year.
     Hours belong to the store where they were worked (Dist Store), on the day the punch started. in and out are minutes after that day's midnight, so
     a shift that runs past midnight ends above 1440; both are blank for regular hours typed in without clock times. role: G general manager, A assistant,
     S shift manager, T team member, M above the store, U unknown. pay: s salaried, h hourly. A day that's "" was loaded and nobody worked.
     Paycom codes, badge numbers, approvals and tax profiles are never kept; key comes from the name. Rows with no hours and future dates are left out and counted.
     Two kinds of row aren't hours worked and are kept apart:
       open: {"MM-DD": "key,in,out,role;..."} in the same record: punches with no clock-in or no clock-out (that one is blank).
       timeoff_{code}_{year}: {off: {"MM-DD": "key,hours,earn code,role,pay;..."}}: any earn code but regular (R or blank) and overtime (O). HR hasn't said what each
       code means, and some may be sick leave, so these have records of their own, which the rules only let people who see every store read.
     savedFrom: { code: first day already saved }, so a day someone cleared in Paycom is cleared here too.
     extra: {cs_extra_{code}_{year}: {...}} -> what no page uses yet, for admins of all stores only (saved in labor_hr, not with the punches):
       {rows: {"MM-DD": "key,in,employee approved,supervisor approved,home store;..."}}. Approvals are days after the shift, blank when not approved; the approver's
       code and name aren't kept. The home store is only there when it isn't the store worked at. Rows with none of these are left out. */
  const PUNCH_COLS = { last: "lastname", first: "firstname", pay: "pay class", a: "inpunchtime", b: "outpunchtime", code: "earncode", hrs: "earnhours", role: "dist department desc", store: "dist store desc" };
  const EXTRA_COLS = { emp: "employee approved", sup: "supervisor approved", home: "home store desc" };   // a lighter copy of the report may not have them
  const isPunches = h => Object.values(PUNCH_COLS).every(x => h.includes(x));
  function csPunchDocs(rows, codeOf, today, savedFrom) {
    const hi = rows.slice(0, 15).findIndex(r => isPunches((r || []).map(norm))); if (hi < 0) return null;
    const h = rows[hi].map(norm), c = Object.fromEntries(Object.entries(Object.assign({}, PUNCH_COLS, EXTRA_COLS)).map(([k, x]) => [k, h.indexOf(x)])), more = Object.keys(EXTRA_COLS).some(k => c[k] >= 0);
    const clock = v => { const m = String(v == null ? "" : v).match(/^(\d{4}-\d{2}-\d{2}) (\d{1,2}):(\d{2}) ([AP])M$/i); return m && m[1] > "0001" ? { d: m[1], m: (m[2] % 12 + (/p/i.test(m[4]) ? 12 : 0)) * 60 + +m[3] } : null; };
    const T = iso => Date.parse(iso + "T12:00:00Z") / 864e5, next = iso => new Date((T(iso) + 1) * 864e5).toISOString().slice(0, 10);
    const keyOf = n => { let x = 5381, y = 52711; for (const ch of n.toLowerCase()) { x = (x * 33 ^ ch.charCodeAt(0)) >>> 0; y = (y * 31 + ch.charCodeAt(0)) >>> 0; } return (x.toString(36) + y.toString(36)).slice(-8); };
    const roleOf = v => ({ "general manager": "G", "assistant general manager": "A", "shift manager": "S", "team member": "T" })[norm(v)] || (/area coach|leader|operations/.test(norm(v)) ? "M" : "U");
    const by = {}, seen = new Set(), strangers = {}, people = new Set(), left = { off: 0, open: 0, today: 0, future: 0, bad: 0, dupes: 0 }; let from = "", to = "", n = 0, hours = 0, typed = 0;
    for (let k = hi + 1; k < rows.length; k++) {
      const R = rows[k] || [], cell = j => String(R[c[j]] == null ? "" : R[c[j]]).trim(), place = cell("store"); if (!place && !cell("last")) continue;
      const code = codeOf(place); if (!code) { if (code !== null) strangers[place || "no store"] = (strangers[place || "no store"] || 0) + 1; continue; }
      const a = clock(cell("a")), b = clock(cell("b")), kind = cell("code").toUpperCase(), hrs = Math.round((parseFloat(cell("hrs")) || 0) * 100) / 100;
      if (a && a.d > today) { left.future++; continue; }
      if (a) { if (!from || a.d < from) from = a.d; if (!to || a.d > to) to = a.d; }
      const name = (cell("last") + ", " + cell("first")).replace(/\s+/g, " "), key = keyOf(name), role = roleOf(cell("role")), pay = /^sal/i.test(cell("pay")) ? "s" : "h";
      const put = (map, d, item) => {   // false: the same row is already in the file
        const once = code + map + d + item; if (seen.has(once)) { left.dupes++; return false; } seen.add(once);
        const S = by[code] || (by[code] = { days: {}, open: {}, off: {}, extra: {}, names: {}, offNames: {} }), N = map === "off" ? S.offNames : S.names, y = d.slice(0, 4);
        (S[map][d] || (S[map][d] = [])).push(item); (N[y] || (N[y] = {}))[key] = name;
        const after = k => { const m = cell(k).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? T(`${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`) - T(d) : ""; };
        const home = cell("home"), x = [after("emp"), after("sup"), home && codeOf(home) !== code ? codeOf(home) || home.replace(/[,;]/g, " ") : ""];
        if (x.some(v => v !== "")) (S.extra[d] || (S.extra[d] = [])).push([key, a && a.d === d ? a.m : "", ...x].join(",")); return true;
      };
      if (kind && kind !== "R" && kind !== "O") { const d = (a || b || {}).d; if (d && hrs > 0) { if (put("off", d, [key, hrs, kind.replace(/[^A-Z0-9]/g, ""), role, pay].join(","))) left.off++; } else left.bad++; continue; }
      if (!a || !b) { const d = (a || b || {}).d; if (!d || d > today) left.bad++; else if (put("open", d, [key, a ? a.m : "", b ? b.m : "", role].join(","))) { left.open++; if (d === today) left.today++; } continue; }
      const len = (T(b.d) - T(a.d)) * 1440 + b.m - a.m;
      if (!(hrs > 0) || len < 0 || hrs > 24) { left.bad++; continue; }
      if (!put("days", a.d, [key, len ? a.m : "", len ? a.m + len : "", hrs, role, pay].join(","))) continue;
      people.add(key); n++; hours += hrs; if (!len) typed++;
    }
    const docs = {}, extra = {}, spans = {};
    Object.entries(by).forEach(([code, S]) => {
      const all = Object.keys(Object.assign({}, S.days, S.open, S.off)).sort(), D = Object.keys(S.days).sort(), was = (savedFrom || {})[code]; spans[code] = { from: D[0] || all[0], to };
      for (let d = was && was <= from ? from : all[0]; d <= to; d = next(d)) {
        const y = d.slice(0, 4), md = d.slice(5), id = code + "_" + y + "_punches", doc = docs[id] || (docs[id] = { store: code, year: y, cs: true, people: S.names[y] || {}, punches: {}, open: {} });
        const oid = "timeoff_" + code + "_" + y, away = docs[oid] || (docs[oid] = { store: code, year: y, cs: true, people: S.offNames[y] || {}, off: {} }), day = m => (m[d] || []).sort().join(";");
        doc.punches[md] = day(S.days); doc.open[md] = day(S.open); away.off[md] = day(S.off);
        if (more) { const e = "cs_extra_" + code + "_" + y; (extra[e] || (extra[e] = { store: code, year: y, cs: true, rows: {} })).rows[md] = day(S.extra); }
      }
    });
    return { docs, extra, stores: Object.keys(by), strangers: Object.keys(strangers), strange: strangers, spans, left, people: people.size, n, hours, typed, from, to };
  }
  // One workbook with C-store daily sales, traffic by hour and counts by day and hour on sheets of their own -> an import for each. Other sheets are skipped.
  function csSheets(sheets, codeOf) {
    return sheets.flatMap(rows => { const t = csTrafficDocs(rows, codeOf); if (t) return [Object.assign({ kind: "cstoreTraffic" }, t)]; const n = csDayHours(rows, codeOf); if (n) return [Object.assign({ kind: "cstoreHours" }, n)]; const d = csDailyDocs(rows, codeOf); return d ? [Object.assign({ kind: "cstore" }, d)] : []; });
  }
  // Splits [id, doc] pairs into batches under Firestore's per-commit limits.
  function batchesOf(ops, maxDocs = 100, maxBytes = 4e6) {
    const out = []; let cur = [], bytes = 0;
    ops.forEach(op => { const sz = JSON.stringify(op[2]).length + 200; if (cur.length && (cur.length >= maxDocs || bytes + sz > maxBytes)) { out.push(cur); cur = []; bytes = 0; } cur.push(op); bytes += sz; });
    if (cur.length) out.push(cur); return out;
  }
  /* ---------- opening a file: the same steps run in the background (LMReader) or, if that can't start, on the page ---------- */
  // A workbook's sheets as lists of rows. top: only the first rows. plain: a big table with nothing merged, which opens in half the time and memory.
  function openBook(X, buf, top, plain) {
    const wb = X.read(buf, Object.assign({ type: "array", cellDates: true }, top ? { sheetRows: 20 } : {}, plain ? { dense: true } : {}));
    return wb.SheetNames.map(n => X.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: "" }));
  }
  // What a daily sales, CStorePro or Paycom file holds, or null when its columns aren't known. o: { today, saved } for csPunchDocs.
  function organize(sheets, book, codeOf, o) {
    const all = book ? csSheets(sheets, codeOf) : []; if (all.length) return all;
    const rows = sheets[0] || [], exp = csExport(rows, codeOf); if (exp) return { kind: "cstoreExport", exp };
    if (rows.slice(0, 15).some(r => isPunches((r || []).map(norm)))) return Object.assign({ kind: "cstorePunches" }, csPunchDocs(rows, codeOf, o.today, o.saved));
    const res = dailyDocs(rows); return res && Object.assign({ kind: "daily" }, res);
  }
  const isBook = file => /\.xlsx?$/i.test(file.name);
  // job: { file, top } gives the first rows of each sheet; { file, book, today, saved } gives organize()'s answer. step(name) says what's happening.
  async function runJob(X, job, finder, step) {
    const f = job.file, bk = isBook(f), wait = () => new Promise(r => setTimeout(r));
    step("open"); await wait();
    if (job.top) return openBook(X, await f.arrayBuffer(), true);
    let sheets;
    if (bk) { const buf = await f.arrayBuffer(); sheets = openBook(X, buf, false, f.size > 2e6 && ((openBook(X, buf, true)[0] || []).some(r => isPunches((r || []).map(norm))))); }
    else sheets = [(await f.text()).split(/\r?\n/).map(splitCSVLine)];
    step("sort"); await wait();
    return organize(sheets, bk, finder(job.book), job);
  }

  const core = { PUNCH_COLS, openBook, organize, runJob, isSales, csSheets, csPunchDocs, csExport, csJoin, csDailyDocs, csTrafficDocs, csDayHours, varianceDocs, makeHourlyAggregator, hourlyDocs, dailyDocs, batchesOf, channelGroup, isoDate, splitCSVLine };
  if (typeof module !== "undefined" && module.exports) { module.exports = core; return; }
  root.SalesCore = core;

  /* ---------- browser UI ---------- */
  const SIDX = () => (typeof storeIndex !== "undefined" && storeIndex) || {};   // page-level let, not on window
  const nf0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
  const usd = v => "$" + nf0.format(v);
  const fsReady = () => root.FS && FS.db && FS.writeBatch;
  const storeName = (n, fallback) => { const s = SIDX()[n]; return s && s.name ? s.name : (fallback || "Store " + n); };
  const dLabel = iso => iso ? new Date(iso + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "";
  const errText = e => (root.fsErrorText ? fsErrorText(e) : e.message);

  const css = `
  .simp-bar { height: 8px; background: var(--surface-2); border-radius: 6px; overflow: hidden; margin-top: 8px; }
  .simp-bar i { display: block; height: 100%; width: 0; background: var(--navy); transition: width .2s; }
  .simp-file { display: flex; gap: 8px; align-items: flex-start; padding: 8px 0; border-bottom: 1px solid var(--line); font-size: .8rem; line-height: 1.45; }
  .simp-file .k { font-weight: 800; color: var(--navy); min-width: 90px; }
  .simp-warn { color: var(--warn); font-size: .76rem; margin-top: 4px; }`;
  const modal = `
  <div class="backdrop" id="salesImpModal">
    <div class="modal">
      <div class="mh"><h3>Import sales history</h3><button class="x" onclick="closeModal('salesImpModal')">×</button></div>
      <div class="mb">
        <p style="font-size:.78rem;color:var(--muted);line-height:1.5;margin-bottom:10px;">
          Drop <b>hourly sales</b> (Hourlysales.csv, or the same file gzip-compressed as .csv.gz) or <b>daily sales</b> (the RTI cash sheet .xlsx), or <b>C-store</b> files: CStorePro's Sales and Services Activity report and Paycom's Time Detail Report, both just as they download, or the C-store sales and traffic history file. You can drop several files at once. C-store files are kept apart from Burger King's. Each file is recognized by its columns, and a labor file dropped here opens in the labor import.
          Days already saved are <b>replaced, never doubled</b>, so loading the same file twice is safe. Large files are read in pieces. A 2 GB hourly file takes a few minutes and should stay in this tab.
          <b>Nothing is saved until you press Apply.</b>
        </p>
        <div class="drop" id="salesImpDrop"><div style="font-size:1.6rem;">📈</div><div style="font-weight:700;margin-top:4px;">Drop sales files here, or click to choose</div><input type="file" id="salesImpInput" multiple accept=".csv,.gz,.xlsx,.xls,text/csv" style="display:none;"></div>
        <div id="salesImpProg" style="display:none;margin-top:10px;font-size:.78rem;"><span id="salesImpProgTxt"></span><div class="simp-bar"><i id="salesImpProgBar"></i></div></div>
        <div id="salesImpList" style="margin-top:10px;"></div>
        <div class="err" id="salesImpErr"></div>
      </div>
      <div class="mf"><button class="btn" onclick="closeModal('salesImpModal')">Cancel</button><button class="btn ok" id="salesImpApply" disabled>Apply to database</button></div>
    </div>
  </div>`;
  let INDEX = null, pending = null, written = 0;
  async function loadIndex() {
    if (!fsReady()) return null;
    try { const s = await FS.getDoc(FS.doc(FS.db, "config", "sales_index")); if (s.exists()) INDEX = s.data(); root.LeadMiSalesIndex = INDEX; }
    catch (e) { console.warn("sales index", e); }
    return INDEX;
  }
  // Settings → Sales history: what's loaded, kind by kind
  function statusHTML() {
    const I = INDEX; if (!I) return `<p class="set-note">No sales history loaded yet.</p>`;
    const row = ([label, r]) => r && r.from ? `<tr><td><b>${label}</b></td><td>${nf0.format(Object.keys(r.stores || {}).length)}</td><td>${dLabel(r.from)}</td><td>${dLabel(r.to)}</td></tr>` : `<tr><td><b>${label}</b></td><td colspan="3" class="muted">None yet</td></tr>`;
    return `<table class="set-table"><thead><tr><th>Data</th><th>Stores</th><th>From</th><th>Through</th></tr></thead><tbody>${[["Hourly", I.hourly], ["Daily", I.daily], ["BK Labor Variance", I.variance], ["C-store daily", I.cstore], ["C-store traffic", I.cstoreTraffic], ["C-store counts by day and hour", I.cstoreHours], ["C-store punches", I.cstorePunches]].map(row).join("")}</tbody></table>`
      + (I.lastImport ? `<p class="set-note" style="margin-top:10px">Last import ${new Date(I.lastImport.at).toLocaleString()} by ${esc(I.lastImport.by || "")}: ${esc(I.lastImport.file || "")}</p>` : "");
  }
  async function renderSalesPane() {
    await loadIndex();
    $("setPaneSales").innerHTML = LMSettings.block("Sales history", "Hourly and daily sales that LeadMi learns from to suggest labor, and BK's Labor Variance report (ideal vs actual labor).\nLoad the full history once, then add the latest week whenever you like.\nRe-loading a day replaces it.", statusHTML(),
      { right: `<button class="btn xs primary" onclick="openSalesImport()">⬆ Import sales data</button>` });
  }
  root.renderSalesPane = renderSalesPane;

  function progress(txt, frac) { $("salesImpProg").style.display = ""; $("salesImpProgTxt").textContent = txt; $("salesImpProgBar").style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + "%"; }
  root.openSalesImport = function () {
    if (typeof isAllAdmin === "function" && !isAllAdmin()) { toast("Only admins for all stores can import sales"); return; }
    pending = null; written = 0; taking++; LMUploads.clear();
    $("salesImpList").innerHTML = ""; $("salesImpErr").textContent = ""; $("salesImpProg").style.display = "none";
    const b = $("salesImpApply"); b.disabled = true; b.textContent = "Apply to database"; $("salesImpInput").value = "";
    $("salesImpModal").classList.add("active");
    loadIndex();
  };

  async function readHourly(file) {
    const agg = makeHourlyAggregator();
    let read = 0; const total = file.size, gz = /\.gz$/i.test(file.name);
    const counter = new TransformStream({ transform(chunk, ctl) { read += chunk.byteLength; ctl.enqueue(chunk); } });
    let stream = file.stream().pipeThrough(counter);
    if (gz) { if (typeof DecompressionStream === "undefined") throw new Error("this browser can't open .gz files; use Chrome or Edge, or unzip it first"); stream = stream.pipeThrough(new DecompressionStream("gzip")); }
    const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
    let last = 0;
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      agg.push(value);
      const now = Date.now(); if (now - last > 250) { last = now; progress(`Reading ${file.name}… ${Math.round(read / total * 100)}%`, read / total); await new Promise(r => setTimeout(r)); }
    }
    progress("Organizing by store and month…", 1); await new Promise(r => setTimeout(r));
    const res = agg.end();
    return Object.assign({ kind: "hourly", file: file.name, rows: res.rows, dupes: res.dupes, bad: res.bad }, hourlyDocs(res.days));
  }
  const needCStores = () => { if (!(root.LMCStore && LMCStore.known())) throw new Error("the C-store list from FindMi isn't loaded yet. Reload the page and try again"); };
  // CStorePro reports dropped together become one import. The days already saved around them are read first (browsers keep them, so this is rarely more than a few reads).
  async function joinExports(L) {
    const rows = L.flatMap(x => x.exp.rows), file = L.map(x => x.file).join(", "), codes = [...new Set(rows.map(x => x.code))];
    if (!codes.length) throw new Error("none of the stores in this CStorePro report are C-stores in FindMi");
    const isos = rows.map(x => x.iso).sort(), start = new Date(Date.parse(isos[0] + "T12:00:00Z") - 28 * 864e5).getUTCFullYear(), years = Array.from({ length: +isos[isos.length - 1].slice(0, 4) - start + 1 }, (_, k) => String(start + k));
    const P = Object.assign({ kind: "cstore", file }, csJoin(L.map(x => x.exp), await LMCSales.load(codes, years)));
    if (!P.from) throw new Error(P.parts.includes("sales") ? "no store has sales entered for these dates yet" : "there are no sales saved for these days yet. Add the Sales and Services Activity report for the same dates");
    return P;
  }
  /* Opening a big spreadsheet takes long enough to freeze the page, so it happens in a background worker, one per file, which is closed
     when it's done or no longer wanted. It loads this same file for the reading code. */
  const LMReader = (() => {
    let stopNow = null;
    const abs = u => new URL(u, document.baseURI).href, own = n => { const s = [...document.scripts].find(x => (x.getAttribute("src") || "").startsWith(n)); return s && s.src; };
    const code = L => `let C, S; try { importScripts(${JSON.stringify(L[0])}); self.module = { exports: {} }; importScripts(${JSON.stringify(L[1])}); C = module.exports; module.exports = {}; importScripts(${JSON.stringify(L[2])}); S = module.exports; postMessage({ up: !!(self.XLSX && S.runJob && C.finder) }); } catch (e) { postMessage({ up: false }); }
      onmessage = async e => { try { postMessage({ out: await S.runJob(XLSX, e.data, C.finder, s => postMessage({ step: s })) }); } catch (x) { postMessage({ err: String(x && x.message || x) }); } };`;
    async function here(job, step) {
      if (isBook(job.file) && !(await lmLib("XLSX"))) throw new Error("the spreadsheet reader didn't load");
      return runJob(root.XLSX, job, LMCStore.finder, step);
    }
    function run(job, step = () => {}) {
      stop();
      return new Promise((ok, no) => {
        let w, url, on = true; const end = () => { if (!on) return false; on = false; if (stopNow === quit) stopNow = null; if (w) w.terminate(); if (url) URL.revokeObjectURL(url); return true; };
        const quit = () => { if (end()) no(new Error("stopped")); }, page = () => { if (end()) here(job, step).then(ok, no); };
        try { url = URL.createObjectURL(new Blob([code([abs(lmLib.URLS.XLSX), own("cstore.js"), own("sales.js")])], { type: "text/javascript" })); w = new Worker(url); } catch (e) { return page(); }
        stopNow = quit; let up = false;
        w.onerror = e => { e.preventDefault(); if (!up) page(); else if (end()) no(new Error("the file couldn't be opened. It may be too big for this computer's memory")); };
        w.onmessage = ({ data: m }) => {
          if ("up" in m) { up = m.up; if (up) w.postMessage(job); else page(); }
          else if (m.step) step(m.step); else if (end()) "err" in m ? no(new Error(m.err)) : ok(m.out);
        };
      });
    }
    function stop() { if (stopNow) stopNow(); }
    return { run, stop, top: file => run({ file, top: true }) };
  })();
  root.LMReader = LMReader;
  async function readDaily(file) {
    const t0 = performance.now(), now = new Date(), me = taking; let at = "open";
    const show = () => { const s = Math.round((performance.now() - t0) / 1000); progress(`Reading ${file.name} in the background. Step ${at === "open" ? "1 of 2: opening the file" : "2 of 2: organizing by store"}…${s > 2 ? ` ${s} seconds` : ""}`, at === "open" ? 0.3 : 0.8); };
    const tick = setInterval(() => { if (me !== taking || !$("salesImpModal").classList.contains("active")) { taking += me === taking ? 1 : 0; LMReader.stop(); } else show(); }, 1000);
    show();
    let res;
    try {
      const saved = Object.fromEntries(Object.entries(((INDEX || {}).cstorePunches || {}).stores || {}).map(([k, x]) => [k, x.from]));
      res = await LMReader.run({ file, book: root.LMCStore ? LMCStore.book() : { codes: [], byName: {} }, today: isoDate(now), saved }, s => { at = s; show(); });
    } finally { clearInterval(tick); }
    if (!res) return null;
    if ([].concat(res).some(x => /^cstore/.test(x.kind))) needCStores();
    [].concat(res).forEach(x => x.file = file.name); return res;
  }
  async function readVariance(file, text) {
    progress(`Reading ${file.name}…`, 0.5); await new Promise(r => setTimeout(r));
    const res = varianceDocs(text.split(/\r?\n/).map(splitCSVLine)); if (!res) return null;
    return Object.assign({ kind: "variance", file: file.name }, res);
  }
  async function readCStore(file) {
    needCStores();
    progress(`Reading ${file.name}…`, 0.5); await new Promise(r => setTimeout(r));
    const rows = (await file.text()).split(/\r?\n/).map(splitCSVLine), res = csSheets([rows], LMCStore.codeByName)[0]; if (!res) return null;
    return Object.assign(res, { file: file.name });
  }
  const isCs = P => P.kind === "cstore" || P.kind === "cstoreTraffic" || P.kind === "cstoreHours" || P.kind === "cstorePunches";
  // Why a file can't go in, when it belongs to the other business
  function wrongBusiness(P) {
    if (isCs(P)) return P.stores.length ? "" : `this is a C-store file, but none of its stores are C-stores in FindMi (${P.strangers.slice(0, 4).join(", ")}).`;
    return P.stores.length && Object.keys(SIDX()).length && !P.stores.some(s => SIDX()[s]) ? "none of the stores in this file are Burger Kings or Subways in FindMi, so it doesn't belong with their sales." : "";
  }
  // One file -> what it holds, or null when its columns aren't known
  async function readFile(file) {
    let res = null;
    if (/\.(xlsx|xls)$/i.test(file.name)) res = await readDaily(file);
    else {
      // peek at the header to tell hourly from daily
      let head = "";
      if (/\.gz$/i.test(file.name)) { const rd = file.slice(0, 65536).stream().pipeThrough(new DecompressionStream("gzip")).pipeThrough(new TextDecoderStream()).getReader(); try { const { value } = await rd.read(); head = value || ""; } catch (e) {} rd.cancel().catch(() => {}); }
      else head = await file.slice(0, 4096).text();
      const first = splitCSVLine(head.split(/\r?\n/)[0] || "").map(norm);
      if (!/\.gz$/i.test(file.name) && first.some(x => /^inside sales/.test(x))) res = await readCStore(file);
      else if (!/\.gz$/i.test(file.name) && (isTraffic(first) || isDayHours(first))) res = await readCStore(file);
      else if (!/\.gz$/i.test(file.name) && first.includes("ideal labor hours")) res = await readVariance(file, await file.text());
      else res = hourlyColumns(splitCSVLine(head.split(/\r?\n/)[0] || "")) ? await readHourly(file) : await readDaily(file);
    }
    return res;
  }
  // Everything dropped together is read first. If one file can't go in, none do, so what was saved is never in doubt.
  let taking = 0;
  async function takeFiles(files) {
    let L = [...files]; const me = ++taking, plan = [], reports = []; if (!L.length) return;
    const btn = $("salesImpApply"), was = btn.disabled; btn.disabled = true;
    const mine = await LMUploads.sort(L, "sales", !!pending); if (me !== taking) return;
    if (!mine.length) { btn.disabled = was; return; }   // they belong to the labor import, which opens with them now or after this one
    L = mine;
    $("salesImpErr").textContent = ""; $("salesImpList").innerHTML = ""; $("salesImpApply").disabled = true; $("salesImpApply").textContent = "Apply to database"; pending = null; written = 0;
    const fail = (name, why) => { $("salesImpErr").textContent = `${name}: ${why}${L.length > 1 ? " Leave that file out and drop the others again." : ""}`; $("salesImpProg").style.display = "none"; };
    let name = "";
    try {
      for (const file of L) {
        name = file.name; const res = await readFile(file); if (me !== taking) return;
        if (!res) return fail(name, "LeadMi doesn't know these columns. " + LMUploads.KNOWN + " Nothing was saved.");
        if (res.kind === "cstoreExport") { reports.push(res); continue; }
        for (const P of [].concat(res)) { const stop = wrongBusiness(P); if (stop) return fail(name, stop + " Nothing was saved."); plan.push(P); }
      }
      if (reports.length) { name = reports.map(x => x.file).join(", "); plan.push(await joinExports(reports)); if (me !== taking) return; }
      pending = plan; ready(plan.map(planHTML).join(""));
    } catch (e) { console.warn("sales read", e); if (me === taking) fail(name, e.message + (/[.!?]$/.test(e.message) ? "" : ".") + " Nothing was saved."); }
  }
  function ready(html) {
    $("salesImpList").innerHTML = html;
    $("salesImpProg").style.display = "none";
    $("salesImpApply").disabled = false;
  }
  function trafficHTML(P) {
    const ids = Object.keys(P.docs), warn = [], per = p => { const [a, b] = p.split("_"); return `${dLabel(a)} – ${dLabel(b)}`; };
    if (P.strangers.length) warn.push(`Left out, because they aren't C-stores in FindMi: ${esc(P.strangers.join(", "))}.`);
    if (P.bad) warn.push(`${nf0.format(P.bad)} rows had no store, dates, hour or count and were skipped.`);
    if (P.dupes) warn.push(`${nf0.format(P.dupes)} repeated rows in the file were skipped, so only one copy was kept.`);
    if (P.short.length) warn.push(`These stores don't have all 24 hours, so their totals may be low: ${esc(P.short.join(", "))}.`);
    return (`<div class="simp-file"><span class="k">C-store traffic</span><span>${esc(P.file)}<br>
      <b>${nf0.format(P.stores.length)} stores · ${P.periods.length === 1 ? per(P.periods[0]) : `${P.periods.length} periods, ${dLabel(P.from)} – ${dLabel(P.to)}`}</b> · ${nf0.format(P.total)} transactions, by hour of the day<br>
      Saves as ${nf0.format(ids.length)} records (one per store). These are totals for the whole period, not counts for each day. Loading the same period again replaces it.</span></div>` + warn.map(w => `<div class="simp-warn">⚠ ${w}</div>`).join(""));
  }
  function hoursHTML(P) {
    const warn = [], n = v => nf0.format(v);
    if (P.strangers.length) warn.push(`Left out, because they aren't C-stores in FindMi: ${esc(P.strangers.join(", "))}.`);
    if (P.left.partial) warn.push(`${n(P.left.partial)} store-days don't have all 24 hours and were left out, so no day counts too low.`);
    if (P.left.empty) warn.push(`${n(P.left.empty)} store-days have no transactions at all and were left out.`);
    if (P.filled.length) warn.push(`${n(P.filled.length)} ${P.filled.length === 1 ? "store-day is" : "store-days are"} missing an hour or more in CStorePro. Those hours use the store's usual count, about ${n(P.filled.reduce((a, x) => a + x.e, 0))} transactions in all, and weeks with them say "About".`);
    if (P.left.holes.length) warn.push(`<details><summary>${n(P.left.holes.length)} ${P.left.holes.length === 1 ? "store-day has" : "store-days have"} too many hours missing to fill in. ${P.left.holes.length === 1 ? "It was" : "They were"} left out, so no day counts too low.</summary><div style="padding:4px 0 0 14px;">${P.left.holes.slice(0, 30).map(x => esc(storeName(x.code)) + " · " + dLabel(x.iso)).join("<br>")}${P.left.holes.length > 30 ? "<br>and " + n(P.left.holes.length - 30) + " more" : ""}</div></details>`);
    if (P.bad) warn.push(`${n(P.bad)} rows had no store, date or hour, or a count that isn't a number, and were skipped.`);
    if (P.dupes) warn.push(`${n(P.dupes)} repeated rows in the file were skipped, so only one copy was kept.`);
    return `<div class="simp-file"><span class="k">C-store counts</span><span>${esc(P.file)}<br>
      <b>${n(P.stores.length)} stores · ${dLabel(P.from)} – ${dLabel(P.to)}</b> · ${n(P.days)} store-days · ${n(P.total)} transactions, for each day and hour<br>
      Saves as ${n(Object.keys(P.docs).length)} records. Days in this file replace the same days already saved, and other days stay. Nothing gets counted twice.</span></div>` + warn.map(w => `<div class="simp-warn">⚠ ${w}</div>`).join("");
  }
  function punchHTML(P) {
    const L = P.left, warn = [], n = v => nf0.format(v), odd = Object.entries(P.strange);
    if (odd.length) warn.push(`Left out, because they weren't worked at a C-store in FindMi: ${esc(odd.map(([s, k]) => `${s} (${n(k)})`).join(", "))}. If one is a store's old name, pick today's store for it in Settings → Stores, then drop the file again.`);
    if (L.open) warn.push(`${n(L.open)} punches have no clock-in or no clock-out. They're saved as missing, not as hours${L.today ? `. ${n(L.today)} are from today, so those people may still be on shift` : ""}. Once they're fixed in Paycom, the next report replaces them.`);
    if (L.off) warn.push(`${n(L.off)} rows are time off or unpaid time. They're saved apart from hours worked, and only people who see every store can read them.`);
    if (P.typed) warn.push(`${n(P.typed)} rows are regular hours typed in without clock times. They're saved, but can't show which hours of the day were worked.`);
    if (L.bad || L.dupes || L.future) warn.push([L.bad && `${n(L.bad)} rows with no hours`, L.dupes && `${n(L.dupes)} repeated rows`, L.future && `${n(L.future)} rows dated in the future`].filter(Boolean).join(", ") + " were left out.");
    return `<div class="simp-file"><span class="k">C-store punches</span><span>${esc(P.file)}<br>
      <b>${n(P.stores.length)} stores · ${dLabel(P.from)} – ${dLabel(P.to)}</b> · ${n(P.n)} punches by ${n(P.people)} people · ${n(P.hours)} hours<br>
      Saves as ${n(Object.keys(P.docs).length)} records (hours and time off, one of each per store per year), at the store where each shift was worked. Days in this file replace the same days already saved. Paycom codes and badge numbers aren't saved.</span></div>` + warn.map(w => `<div class="simp-warn">⚠ ${w}</div>`).join("");
  }
  function planHTML(P) {
    if (P.kind === "cstorePunches") return punchHTML(P);
    if (P.kind === "cstoreTraffic") return trafficHTML(P);
    if (P.kind === "cstoreHours") return hoursHTML(P);
    const ids = Object.keys(P.docs), prev = (INDEX || {})[P.kind] || {};
    const overlapFrom = prev.from && P.from <= prev.to && P.to >= prev.from ? (P.from > prev.from ? P.from : prev.from) : "";
    const overlapTo = overlapFrom ? (P.to < prev.to ? P.to : prev.to) : "";
    const names = P.names || {};
    const total = Object.values(P.docs).reduce((a, d) => a + Object.values(d.days).reduce((b, x) => b + (x.i != null ? x.i : x.t != null ? x.t : x.s != null ? x.s : (x.n || x.tn || 0)), 0), 0);
    const csDays = P.kind === "cstore" ? Object.values(P.docs).flatMap(d => Object.values(d.days)) : [], sumT = csDays.reduce((a, x) => a + (x.t || 0), 0), noT = csDays.filter(x => !x.t).length;
    const KIND = { hourly: ["Hourly sales", "month"], daily: ["Daily sales", "year"], variance: ["BK Labor Variance", "month"], cstore: ["C-store sales", "year"] }[P.kind];
    const dayCount = Object.values(P.docs).reduce((a, d) => a + Object.keys(d.days).length, 0);
    let h = `<div class="simp-file"><span class="k">${KIND[0]}</span><span>${esc(P.file)}<br>
      <b>${nf0.format(P.stores.length)} stores · ${dLabel(P.from)} – ${dLabel(P.to)}</b> · ${nf0.format(dayCount)} store-days · ${usd(total)} in ${P.kind === "cstore" ? "inside sales" : "sales"}${P.counted ? ` · ${nf0.format(sumT)} transactions` : ""}<br>
      Saves as ${nf0.format(ids.length)} records (one per store per ${KIND[1]}).
      ${overlapFrom ? `<br>Replaces what's already saved for these stores between ${dLabel(overlapFrom)} and ${dLabel(overlapTo)}. Nothing gets counted twice.` : ""}${P.parts && P.parts.length < 3 ? `<br>${[["sales", "Inside sales"], ["lottery", "Lottery"], ["money", "Money orders"]].filter(([k]) => !P.parts.includes(k)).map(x => x[1]).join(" and ").replace(/ (Lottery|Money)/g, x => x.toLowerCase())} not in this drop, so anything saved for ${3 - P.parts.length > 1 ? "them" : "it"} stays.` : ""}</span></div>`;
    const warn = [];
    if (P.dupes) warn.push(`${nf0.format(P.dupes)} repeated rows in the file were skipped, so only one copy was kept.`);
    if (P.bad) warn.push(`${nf0.format(P.bad)} rows had no store, date or time and were skipped.`);
    if (P.untimed && Object.keys(P.untimed).length) {
      const list = Object.entries(P.untimed).map(([s, ds]) => { ds.sort(); return `${esc(storeName(s))} (${nf0.format(ds.length)} days, ${dLabel(ds[0])} – ${dLabel(ds[ds.length - 1])})`; });
      warn.push(`<details><summary>${list.length} stores have days with no real hourly detail (the whole day is in the 12:00 PM block). Those days are saved, but only their daily totals are used.</summary><div style="max-height:160px;overflow:auto;padding:4px 0 0 14px;">${list.join("<br>")}</div></details>`);
    }
    if (P.blank && P.blank.length) warn.push(`${nf0.format(P.blank.length)} store-days with $0 or blank sales were left out (closed, or no data yet). They don't count as slow days.`);
    if (P.repeats && P.repeats.length) warn.push(`<details><summary>${P.repeats.length === 1 ? "1 day has" : P.repeats.length + " days have"} exactly the same sales as the day before, to the cent. ${P.repeats.length === 1 ? "It may be a re-polled day, so check it" : "They may be re-polled days, so check them"} in RTI.</summary><div style="padding:4px 0 0 14px;">${P.repeats.slice(0, 30).map(x => { const [s, d] = x.split(" "); return esc(storeName(s, names[s])) + " · " + dLabel(d); }).join("<br>")}</div></details>`);
    if (P.kind === "cstore") {
      if (P.parts) { if (P.alone) warn.push(`${nf0.format(P.alone)} lottery or money order rows were left out, because those days have no sales.`); }
      else if (!P.counted && !(INDEX || {}).cstoreTraffic && !(INDEX || {}).cstoreHours) warn.push("This file has sales but no daily transaction counts. Load the C-store traffic file too, so the pages can show traffic. Counts already saved stay as they are.");
      else if (P.counted && noT) warn.push(`${nf0.format(noT)} store-days have no transaction count. They count as missing, not as slow days.`);
      if (P.strangers.length) warn.push(`Left out, because they aren't C-stores in FindMi: ${esc(P.strangers.join(", "))}.`);
      if (P.flagged.z || P.flagged.n) warn.push(`${nf0.format(P.flagged.z)} store-days with no inside sales and ${nf0.format(P.flagged.n)} not entered are saved but marked, so they never count as slow days.`);
      if (P.flagged.c) warn.push(`${nf0.format(P.flagged.c)} days look like catch-ups: far above normal, right after a missed day. They're marked too, so they never count as busy days.`);
      if (P.before) warn.push(`${nf0.format(P.before)} days before a store's first sale were left out.`);
    }
    const unknown = P.kind === "cstore" ? [] : P.stores.filter(s => !SIDX()[s]);
    if (unknown.length && SIDX() && Object.keys(SIDX()).length) warn.push(`${unknown.length} store numbers aren't in FindMi yet (${esc(unknown.slice(0, 8).map(s => names[s] ? names[s] + " " + s : s).join(", "))}${unknown.length > 8 ? "…" : ""}). Their sales are saved anyway.`);
    h += warn.map(w => `<div class="simp-warn">⚠ ${w}</div>`).join("");
    return h;
  }
  /* sales_index.monthAt: { hourly: {at, base, m: {"2026-12": ms}}, variance: {...} } says when each month last changed, so
     browsers read again only the months in the newest file (monthStamp in home.js). at: the import that wrote it, so an
     import by an older LeadMi, which doesn't write this, is noticed. base: the stamp of every month not in m. */
  function monthStamps(I, kind, months, now) {
    const out = Object.assign({}, I.monthAt), k = kind === "variance" ? "variance" : "hourly", last = (k === "variance" ? I.varianceImport : I.lastImport) || {};
    const was = out[k] && out[k].at === last.at ? out[k] : { base: last.at || 0, m: {} }, m = Object.assign({}, was.m);
    if (kind !== "daily") months.forEach(x => m[x] = now);   // daily totals share the hourly stamp but aren't what browsers keep
    out[k] = { at: now, base: was.base, m };
    return out;
  }
  async function apply() {
    if (!pending || !pending.length) return; if (!fsReady()) { toast("Database not connected"); return; }
    $("salesImpApply").disabled = true; const done = [], span = P => `${dLabel(P.from)} – ${dLabel(P.to)}`;
    while (pending.length) { if (!(await save(pending[0]))) return; done.push(pending.shift()); written = 0; }
    progress("Saved", 1);
    toast(done.length > 1 ? `${done.length} files saved` : `${done[0].kind === "variance" ? "Labor variance" : done[0].kind === "cstoreTraffic" ? "C-store traffic" : done[0].kind === "cstoreHours" ? "C-store counts" : done[0].kind === "cstorePunches" ? "C-store punches" : "Sales"} saved: ${span(done[0])}`);
    $("salesImpModal").classList.remove("active"); pending = null;
    LMUploads.next();   // labor files from the same drop
    renderSalesPane();
    if (done.some(isCs)) root.dispatchEvent(new CustomEvent("leadmi-cs-sales"));   // C-store sales don't touch BK's forecasts
    if (done.some(P => !isCs(P))) root.dispatchEvent(new CustomEvent("leadmi-sales"));
  }
  // Saves one file's records, then its dates in the index. false: it stopped partway, and Resume carries on from there.
  async function save(P) {
    const btn = $("salesImpApply");
    const col = { hourly: "sales_hourly", cstore: "sales_daily", cstoreTraffic: "sales_daily", cstoreHours: "sales_daily", cstorePunches: "sales_daily", daily: "sales_daily", variance: "labor_variance" }[P.kind], now = Date.now(), who = typeof sessionName === "function" ? sessionName() : "admin";
    const at = (c, docs) => Object.entries(docs || {}).map(([id, d]) => [c, id, Object.assign({}, d, { updatedAt: now })]), ops = at(col, P.docs).concat(at("labor_hr", P.extra));   // labor_hr: only admins of all stores can read it
    const batches = isCs(P) ? batchesOf(ops, 25, 1e6) : batchesOf(ops);   // a year of punches is a big record, so C-stores go in smaller pieces
    try {
      for (let i = written; i < batches.length; i++) {
        progress(`Saving ${nf0.format(i * 100 / batches.length | 0)}% (${nf0.format(i)} of ${nf0.format(batches.length)} batches)`, i / batches.length);
        const b = FS.writeBatch(FS.db);
        // merge: days in this file replace those days; other days in the same month/year stay
        batches[i].forEach(([c, id, d]) => b.set(FS.doc(FS.db, c, id), d, { merge: true }));
        await b.commit(); written = i + 1;
        await new Promise(r => setTimeout(r, 150));   // pace writes
      }
      // index + log
      const I = INDEX || { kind: "sales_index" }, R = I[P.kind] || { stores: {} };
      R.stores = R.stores || {};
      P.stores.forEach(s => { const o = R.stores[s] || {}, p = (P.spans || {})[s] || P; R.stores[s] = { from: !o.from || p.from < o.from ? p.from : o.from, to: !o.to || p.to > o.to ? p.to : o.to }; });
      R.from = !R.from || P.from < R.from ? P.from : R.from; R.to = !R.to || P.to > R.to ? P.to : R.to;
      if (P.kind === "cstore" || P.kind === "cstorePunches") R.unknown = P.strangers.filter(x => !/^(default|no store)$/i.test(x)).slice(0, 20);   // Settings → Stores asks which store they are now
      I[P.kind] = R; I.kind = "sales_index";
      // the Today tab re-reads cached sales only when lastImport changes, so the variance report and C-stores keep their own stamps
      if (P.kind === "cstore") { R.yearAt = Object.assign({}, R.yearAt); Object.values(P.docs).forEach(d => R.yearAt[d.year] = now); I.cstoreImport = { at: now, by: who, file: P.file }; }
      else if (isCs(P)) { R.at = now; R.by = who; R.file = P.file; const years = Object.fromEntries(Object.values(P.docs).map(d => [d.year, now]));
        if (P.kind === "cstorePunches" || P.kind === "cstoreHours") R.yearAt = Object.assign({}, R.yearAt, years);
        if (P.kind === "cstoreHours") I.cstore = Object.assign({}, I.cstore, { yearAt: Object.assign({}, (I.cstore || {}).yearAt, years) }); }   // the day totals went into the daily sales records
      else I.monthAt = monthStamps(I, P.kind, Object.values(P.docs).map(d => d.month), now);
      if (isCs(P)) { /* stamped above */ }
      else if (P.kind === "variance") I.varianceImport = { at: now, by: who, file: P.file }; else I.lastImport = { at: now, by: who, file: P.file, kind: P.kind };
      const b = FS.writeBatch(FS.db);
      if (P.kind === "cstore") b.set(FS.doc(FS.db, "config", "sales_index"), { kind: "sales_index", cstore: R, cstoreImport: I.cstoreImport }, { merge: true });   // BK's part stays as it is
      else if (isCs(P)) b.set(FS.doc(FS.db, "config", "sales_index"), Object.assign({ kind: "sales_index", [P.kind]: R }, P.kind === "cstoreHours" ? { cstore: { yearAt: I.cstore.yearAt } } : {}), { merge: true });
      else b.set(FS.doc(FS.db, "config", "sales_index"), I);
      b.set(FS.doc(FS.db, "sales_imports", String(now)), { at: now, by: who, kind: P.kind, file: P.file, from: P.from, to: P.to, stores: P.stores.length, docs: ops.length, dupes: P.dupes || 0,
        untimedDays: Object.values(P.untimed || {}).reduce((a, x) => a + x.length, 0), blankDays: P.flagged && P.flagged.z != null ? P.flagged.z + P.flagged.n : (P.blank || []).length });
      await b.commit();
      INDEX = I; root.LeadMiSalesIndex = I; if (root.labWeeklyPrompt) root.labWeeklyPrompt();
      return true;
    } catch (e) {
      console.warn("sales save", e);
      $("salesImpErr").textContent = `${P.file}: stopped after ${written} of ${batches.length} batches: ${errText(e)}. Press Resume to continue. Batches already saved won't be written again.`;
      btn.textContent = "Resume"; btn.disabled = false; return false;
    }
  }

  function init() {
    const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st);
    document.body.insertAdjacentHTML("beforeend", modal);
    const dz = $("salesImpDrop"), inp = $("salesImpInput");
    dz.addEventListener("click", () => inp.click());
    inp.addEventListener("change", () => { takeFiles(inp.files); inp.value = ""; });
    dz.addEventListener("dragover", e => { e.preventDefault(); dz.style.borderColor = "var(--navy)"; });
    dz.addEventListener("dragleave", () => { dz.style.borderColor = ""; });
    dz.addEventListener("drop", e => { e.preventDefault(); dz.style.borderColor = ""; takeFiles(e.dataTransfer.files); });
    $("salesImpApply").addEventListener("click", apply);
    root.LMUploads.importer("sales", { name: "sales import", modal: "salesImpModal", list: "salesImpList", open: root.openSalesImport, take: takeFiles, reads: isSales });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})(typeof window !== "undefined" ? window : globalThis);
