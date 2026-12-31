/* ============================================================
   LeadMi · Today (home tab)

   What a manager needs at a glance: the sales forecast for today and the
   week, suggested staffing by hour, how last week went, and heads-ups
   (sales spikes, under/over-staffed hours, overtime risk). Every tile opens
   its detail. Suggestions only: nothing here changes a schedule.

   Forecast (per store, per day), from sales_hourly (Settings → Sales history):
     A = same weekday last year (364 days back) × the store's recent trend
         (last 8 weeks vs the same 8 weeks a year earlier)
     B = weighted average of the last 4 same weekdays (40/30/20/10)
     forecast = blend of A and B. B gets 50% when sales are fresh and fades
         to 20% as the latest loaded sales get older, because last year
         carries the seasonality once recent weeks are stale.
     Holidays use the same holiday last year × trend (Thanksgiving to
     Thanksgiving, Christmas to Christmas). A holiday the store was closed
     last year is shown as closed.
   Hour-by-hour shape = average of the last 8 same weekdays with real
   hourly detail (days whose sales all sit in one block are skipped).
   Days that look unusual (under 60% of the same weekday in the 3 weeks
   before: snow, storms, closures) are left out of the trend, the recent
   average and the last-year match. Super Bowl Sunday counts as a holiday.
   Backtested one week ahead: 9.9% average daily error on 2025 (the company
   sales plan in the Daily Sales Comparison workbook was 12.2% on the same
   store-days), and 11.5% on Oct 24 – Dec 18, 2026. No bias.

   Staffing guide: sales per hour, tuned by admins in Settings → Tune people formula.
     a day's labor hours = that day's sales ÷ target SPMH,
       but never less than the minimum people for every hour the store is open
       (open hours from FindMi).
     Target sales per hour is one number for every store; an admin can give a store its own.
     Hours are spread over the open hours: the minimum in every hour, the rest
     in proportion to each hour's forecast sales.
   Reference (BK Labor Variance, Sep 1 – Dec 20 2026, 54 stores): stores ran at
   $56 actual SPMH; BK's Ideal hours work out to $47. Default target $55, 2 people.

   Depends on: $, esc, toast, storeIndex, SESSION, seesAll, isAdmin, FS
   (getDoc), LM (punches from labor.js), setTab, openLaborStore.
   ============================================================ */
(function (root) {
  "use strict";

  /* ---------- pure forecast core (also run by the Node test) ---------- */
  const QH = 96, DAY = 864e5;
  const isoOf = d => d.toISOString().slice(0, 10);
  // One forecast asks for thousands of dates, mostly the same ones for every store, so each answer is kept.
  const ADDED = new Map(), DOWOF = new Map();
  const addDays = (iso, n) => {
    let m = ADDED.get(n); if (!m) ADDED.set(n, m = new Map());
    let v = m.get(iso); if (v === undefined) m.set(iso, v = isoOf(new Date(Date.parse(iso + "T00:00:00Z") + n * DAY)));
    return v;
  };
  const dowOf = iso => { let v = DOWOF.get(iso); if (v === undefined) DOWOF.set(iso, v = new Date(iso + "T00:00:00Z").getUTCDay()); return v; };
  const unpack = (s, n) => { const a = new Float64Array(n); if (!s) return a; const p = s.split(","); for (let i = 0; i < n && i < p.length; i++) a[i] = +p[i] || 0; return a; };

  // US holidays that move sales (rule-based so they line up year to year)
  function nthDow(y, m, dow, n) { const d = new Date(Date.UTC(y, m, 1)); const off = (dow - d.getUTCDay() + 7) % 7; return isoOf(new Date(Date.UTC(y, m, 1 + off + (n - 1) * 7))); }
  function lastDow(y, m, dow) { const d = new Date(Date.UTC(y, m + 1, 0)); const off = (d.getUTCDay() - dow + 7) % 7; return isoOf(new Date(Date.UTC(y, m + 1, -off))); }
  function easter(y) { const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1; return isoOf(new Date(Date.UTC(y, mo - 1, da))); }
  const HCACHE = {};
  function holidays(y) {
    if (HCACHE[y]) return HCACHE[y];
    const p = (m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const tg = nthDow(y, 10, 4, 4);
    const list = { [p(1, 1)]: "New Year's Day", [easter(y)]: "Easter", [lastDow(y, 4, 1)]: "Memorial Day", [p(7, 4)]: "July 4th", [nthDow(y, 8, 1, 1)]: "Labor Day",
                   [nthDow(y, 1, 0, 2)]: "Super Bowl Sunday", [tg]: "Thanksgiving", [addDays(tg, 1)]: "Day after Thanksgiving", [p(12, 24)]: "Christmas Eve", [p(12, 25)]: "Christmas", [p(12, 31)]: "New Year's Eve" };
    return (HCACHE[y] = list);
  }
  const holidayOf = iso => holidays(+iso.slice(0, 4))[iso] || "";
  function holidayLastYear(iso) { const name = holidayOf(iso); if (!name) return ""; const h = holidays(+iso.slice(0, 4) - 1); return Object.keys(h).find(k => h[k] === name) || ""; }

  // docs: [{days:{DD:{t,c,u,q,...}}, month:"YYYY-MM"}] -> Map iso -> {t, c, u, q()}
  function seriesFrom(docs) {
    const S = new Map();
    docs.forEach(d => Object.entries(d.days || {}).forEach(([dd, x]) => {
      const iso = d.month + "-" + dd; let q = null;
      S.set(iso, { t: +x.t || 0, c: +x.c || 0, u: +x.u || 0, q: () => q || (q = unpack(x.q, QH)), k: () => unpack(x.k, QH), ch: () => ({ dt: unpack(x.dt, 24), ct: unpack(x.ct, 24), dl: unpack(x.dl, 24) }) });
    }));
    return S;
  }
  const lastDate = S => { let m = ""; S.forEach((v, k) => { if (v.t > 0 && k > m) m = k; }); return m; };
  const tot = (S, iso) => { const x = S.get(iso); return x && x.t > 0 ? x.t : 0; };

  // An unusual day (snow, storm, a closure) shouldn't set the baseline. A day is unusual if Ops marked
  // it (S.skip, from the Daily Sales Comparison notes) or its sales fell under 60% of the same
  // weekday in the 3 weeks before. Only earlier days are compared, so a forecast never peeks ahead.
  const ODD_SHARE = 0.6;
  function odd(S, d) {
    if (S.skip && S.skip.has(d)) return true;
    const memo = S._odd || (S._odd = new Map()); if (memo.has(d)) return memo.get(d);
    const x = tot(S, d); let r = false;
    if (x) { const n = [-7, -14, -21].map(k => tot(S, addDays(d, k))).filter(Boolean); if (n.length >= 2) r = x < ODD_SHARE * n.reduce((a, v) => a + v, 0) / n.length; }
    memo.set(d, r); return r;
  }
  // the store's recent trend: last 8 weeks vs the same weeks a year earlier (both days present, no holidays)
  function trendAt(S, asOf) {   // kept with the store's sales, like odd(): a store's picture asks for the same few dates 20+ times
    const memo = S._trend || (S._trend = new Map()); if (!memo.has(asOf)) memo.set(asOf, trendOf(S, asOf));
    return memo.get(asOf);
  }
  function trendOf(S, asOf) {
    let a = 0, b = 0, n = 0;
    for (let i = 0; i < 56; i++) { const d = addDays(asOf, -i); if (holidayOf(d) || odd(S, d) || odd(S, addDays(d, -364))) continue; const x = tot(S, d), y = tot(S, addDays(d, -364)); if (x && y) { a += x; b += y; n++; } }
    return n >= 21 ? Math.min(1.6, Math.max(0.6, a / b)) : null;
  }
  // weighted average of the last 4 same weekdays on or before asOf (skips holidays and closed days)
  function recentAt(S, iso, asOf) {
    const W = [0.4, 0.3, 0.2, 0.1]; let d = iso, k = 0, s = 0, w = 0, guard = 0;
    while (addDays(d, 0) > asOf) d = addDays(d, -7);
    while (k < 4 && guard++ < 12) { const x = tot(S, d); if (x && !holidayOf(d) && !odd(S, d)) { s += x * W[k]; w += W[k]; k++; } d = addDays(d, -7); }
    return k >= 2 ? s / w : null;
  }
  // average share of the day in each quarter-hour, from the last 8 same weekdays with real hourly detail
  function shapeAt(S, iso, asOf, holidayRef) {
    const acc = new Float64Array(QH); let n = 0;
    const add = d => { const x = S.get(d); if (!x || !(x.t > 0) || x.u) return false; const q = x.q(); for (let i = 0; i < QH; i++) acc[i] += q[i] / x.t; n++; return true; };
    if (holidayRef && add(holidayRef)) return acc;
    let d = iso, guard = 0; while (d > asOf) d = addDays(d, -7);
    while (n < 8 && guard++ < 16) { if (!holidayOf(d)) add(d); d = addDays(d, -7); }
    if (!n) add(addDays(iso, -364));
    if (!n) return null;
    for (let i = 0; i < QH; i++) acc[i] /= n;
    return acc;
  }
  // one day's forecast as of a date (asOf = the last day of sales the model may use)
  function forecastDay(S, iso, asOf) {
    asOf = asOf || lastDate(S);
    const trend = trendAt(S, asOf), hol = holidayOf(iso), gap = Math.max(0, (Date.parse(iso) - Date.parse(asOf)) / DAY);
    const out = { iso, holiday: hol, trend, asOf, closed: false, total: 0, typical: recentAt(S, iso, asOf), method: "" };
    if (hol) {
      const ref = holidayLastYear(iso), ly = ref ? tot(S, ref) : 0, norm = ref ? recentAt(S, ref, addDays(ref, -1)) : null;
      const around = ref && (tot(S, addDays(ref, -1)) || tot(S, addDays(ref, -2))) && (tot(S, addDays(ref, 1)) || tot(S, addDays(ref, 2)));
      if (ref && ((S.has(ref) && norm && ly < norm * 0.15) || (!ly && around))) { out.closed = true; out.method = "closed on " + hol + " last year"; return out; }
      if (ref && !ly && /^(Christmas|Thanksgiving)$/.test(hol)) { out.closed = true; out.method = "no sales here last " + hol + ", and our stores close on " + hol; return out; }
      if (ly) { out.total = ly * (trend || 1); out.method = hol + " last year × trend"; out.shape = shapeAt(S, iso, asOf, ref); return out; }
    }
    // same weekday last year; if that day was a holiday, use the same weekday a week either side instead
    let ly = tot(S, addDays(iso, -364));
    if (holidayOf(addDays(iso, -364)) || odd(S, addDays(iso, -364))) { const alt = [-371, -357].map(k => addDays(iso, k)).filter(d => !holidayOf(d) && !odd(S, d)).map(d => tot(S, d)).filter(Boolean); ly = alt.length ? alt.reduce((x, y) => x + y, 0) / alt.length : 0; }
    const A = ly && trend ? ly * trend : null, B = out.typical;
    const wB = Math.max(0.2, 0.5 - 0.3 * Math.min(1, gap / 56));
    if (A != null && B != null) { out.total = A * (1 - wB) + B * wB; out.method = "last year × trend, blended with recent weeks"; }
    else if (A != null) { out.total = A; out.method = "last year × trend"; }
    else if (B != null) { out.total = B; out.method = "recent weeks"; }
    else { out.method = "not enough history"; return out; }
    out.ly = ly || null; out.A = A; out.B = B;
    out.shape = shapeAt(S, iso, asOf);
    return out;
  }
  // forecast sales per clock hour (index 0 = midnight) from a day forecast
  function hourly(f) { const h = new Float64Array(24); if (!f || !f.shape) return h; for (let i = 0; i < QH; i++) h[i >> 2] += f.shape[i] * f.total; return h; }
  const DEFAULT_GUIDE = { min: 2, base: 2.2, per: 200, open: 15, spmh: 55, adj: {}, mix: 100, salesPct: 0, fixed: 0, rush: 0, expPct: 0, newPct: 0, perTM: 0, crewHrs: 0, mgrRatio: 0, expW: { gm: 25, agm: 15, shift: 20, team: 40 } };
  // open: true/false from the store's FindMi hours; undefined = unknown, so go by sales
  function staffFor(sales, G, open) { G = G || DEFAULT_GUIDE; if (open === false || (open === undefined && sales < G.open)) return 0; return Math.max(G.min, Math.round(G.base + sales / G.per)); }
  // SPMH: the store's target sales per man hour (company target + the store's own +/− $)
  function spmhFor(G, num) { G = G || DEFAULT_GUIDE; const o = num != null && (G.own || {})[num]; if (+o > 0) return Math.max(10, +o); return Math.max(10, (+G.spmh || DEFAULT_GUIDE.spmh) + (+((G.adj || {})[num]) || 0)); }
  // A day's suggested labor hours, from several factors that add up (all set by admins):
  //   sales outlook  expected sales up or down by a %, before anything else
  //   SPMH           (sales ÷ target sales per man hour) ...
  //   minimum        ... but never under the minimum people for every open hour
  //   fixed hours    + set hours a day for opening, closing and prep
  //   rush help      + extra people in the lunch (11a–1p) and dinner (5p–7p) hours the store is open
  //   experience     sales hours + expPct % for each year the store's crew is newer than the company average
  //                  (− for a more experienced crew). G._exp = {store: years newer than average}
  //   new hires      sales hours + newPct % for each 10 points more of the crew under 90 days than the company
  //                  (− for fewer). G._new = {store: share under 90 days − company share}. The two together are capped at ±30%
  const RUSH = [11, 12, 17, 18];
  function planDay(sales, open, G, num) {
    G = G || DEFAULT_GUIDE; const openH = open.filter(Boolean).length, sp = spmhFor(G, num);
    const z = { total: 0, openH, sales: sales || 0, adjSales: 0, spmh: sp, fromSales: 0, floor: openH * G.min, floorTop: 0, fixed: 0, rush: 0, rushH: 0, atFloor: false };
    if (!(sales > 0) || !openH) return z;
    const adjSales = sales * (1 + (+G.salesPct || 0) / 100), raw = adjSales / sp;
    const d1 = (+G.expPct || 0) / 100 * (+((G._exp || {})[num]) || 0), d2 = (+G.newPct || 0) / 100 * 10 * (+((G._new || {})[num]) || 0);
    const cap = Math.abs(d1 + d2) > 0.3 ? 0.3 / Math.abs(d1 + d2) : 1, exp = raw * d1 * cap, newh = raw * d2 * cap, fromSales = raw + exp + newh;
    const floor = openH * G.min, base = Math.max(floor, fromSales);
    const fixed = Math.max(0, +G.fixed || 0), rushH = RUSH.filter(h => open[h]).length, rush = Math.max(0, +G.rush || 0) * rushH;
    return Object.assign(z, { total: base + fixed + rush, adjSales, fromSales, raw, exp, newh, floor, floorTop: base - fromSales, fixed, rush, rushH, atFloor: fromSales < floor });
  }
  // people each clock hour (index = clock hour): minimum when open, the rest by that hour's share of sales
  function spreadHours(total, hrs, open, min) {
    const on = HOURS.filter(h => open[h]), extra = Math.max(0, total - on.length * min), s = on.reduce((a, h) => a + hrs[h], 0);
    const out = new Array(24).fill(0); on.forEach(h => { out[h] = min + (s ? extra * hrs[h] / s : extra / on.length); });
    return out;
  }
  // FindMi hoursDetail: 7 strings Mon..Sun like "06:00 - 01:00". Returns open flags for clock hours 0..23 of that business day
  function openHours(hd, iso) {
    if (!hd) return null;
    const i = (dowOf(iso) + 6) % 7, span = { o: 1e9, c: -1 };
    ["driveThru", "dining", "store"].forEach(k => { const v = (hd[k] || [])[i]; const m = String(v || "").match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/); if (!m) return; const o = +m[1] * 60 + +m[2]; let c = +m[3] * 60 + +m[4]; if (c <= o) c += 1440; span.o = Math.min(span.o, o); span.c = Math.max(span.c, c); });
    if (span.c < 0) return null;
    const open = new Array(24).fill(false);
    for (let h = 0; h < 30; h++) { const s = h * 60, e = s + 60; if (e > span.o && s < span.c) open[h % 24] = true; }
    open.label = fmtHM(span.o) + "–" + fmtHM(span.c % 1440);
    return open;
  }
  const fmtHM = m => { const h = Math.floor(m / 60) % 24, mm = m % 60; return (h % 12 || 12) + (mm ? ":" + String(mm).padStart(2, "0") : "") + (h < 12 ? "a" : "p"); };
  // business-day hour order: 5 AM through 4 AM
  const HOURS = Array.from({ length: 24 }, (_, i) => (i + 5) % 24);

  const core = { seriesFrom, forecastDay, hourly, staffFor, spmhFor, planDay, spreadHours, openHours, trendAt, recentAt, odd, holidayOf, holidayLastYear, lastDate, addDays, HOURS, DEFAULT_GUIDE };
  if (typeof module !== "undefined" && module.exports) { module.exports = core; return; }
  root.Forecast = core;

  /* ---------- browser: data ---------- */
  const SIDX = () => (typeof storeIndex !== "undefined" && storeIndex) || {};   // page-level let, not on window
  const nf0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
  const usd = v => "$" + nf0.format(Math.round(v || 0));
  const usdK = v => v >= 10000 ? "$" + (v / 1000).toFixed(v >= 100000 ? 0 : 1) + "k" : usd(v);
  // big dollar amounts, short: $42k, $166k, $1.2M (the exact figure goes on hover); under $10,000 stays exact
  const usdS = v => Math.abs(v) >= 1e6 ? "$" + (v / 1e6).toFixed(1) + "M" : Math.abs(v) >= 10000 ? "$" + Math.round(v / 1000) + "k" : usd(v);
  const usdT = v => Math.abs(v) >= 10000 ? `<span class="tmtip" tabindex="0" data-tip="${usd(v)}">${usdS(v)}</span>` : usd(v);
  // "42k", "$41,830", "1.2m" -> a number
  function parseMoney(t) { const m = String(t || "").replace(/[$,\s]/g, "").toLowerCase().match(/^(\d*\.?\d+)([km]?)$/); return m ? +m[1] * (m[2] === "k" ? 1e3 : m[2] === "m" ? 1e6 : 1) : 0; }
  const pctS = v => (v >= 0 ? "+" : "") + Math.round(v * 100) + "%";
  const pct0 = v => v == null ? "–" : v > 0 && v < 0.1 ? (v * 100).toFixed(1) + "%" : Math.round(v * 100) + "%";
  const DOWS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const dlab = (iso, o) => new Date(iso + "T12:00:00").toLocaleDateString("en-US", o || { weekday: "short", month: "short", day: "numeric" });
  const hlab = h => h === 0 ? "12a" : h < 12 ? h + "a" : h === 12 ? "12p" : (h - 12) + "p";
  const todayIso = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  const fsOK = () => root.FS && FS.db && FS.getDoc;
  const monthsSpan = (a, b) => { const out = []; let [y, m] = a.split("-").map(Number); const [ty, tm] = b.split("-").map(Number); while (y < ty || (y === ty && m <= tm)) { out.push(y + "-" + String(m).padStart(2, "0")); if (++m > 12) { m = 1; y++; } } return out; };

  let GUIDE = Object.assign({}, DEFAULT_GUIDE), INDEX = null;
  /* Each store's tune. config/labor_guide holds the company default at the top and, under stores, each store's own
     tune: { spmh, min, salesPct, fixed, rush, expPct, newPct, expW, adj, by, byName, at }. Whoever saves last for a
     store wins: a save writes every store in that person's purview, replacing what was there. adj (the store's own
     +/− $ SPMH) belongs to the store: a group save keeps it, and only "Save for this store" changes it.
     Stores nobody has tuned yet follow the company default and its old per-store adj. */
  function guideFor(num) {
    const top = Object.assign({}, DEFAULT_GUIDE, GUIDE); delete top.stores;
    const e = num != null && GUIDE.stores && GUIDE.stores[num];
    const adj = e && e.adj != null ? +e.adj || 0 : +((GUIDE.adj || {})[num]) || 0, g = Object.assign(top, e || {});
    if (num == null) return Object.assign(g, { adj: Object.assign({}, GUIDE.adj || {}), own: {} });
    // a store's own target is an absolute $; an older +/− $ is read as the absolute number it gives today
    const own = e && +e.own > 0 ? +e.own : adj ? Math.max(10, (+g.spmh || DEFAULT_GUIDE.spmh) + adj) : null;
    return Object.assign(g, { adj: { [num]: 0 }, own: { [num]: own } });
  }
  const ownOf = num => guideFor(num).own[num];   // the store's saved own target, or null when it follows the company
  const cache = {};   // store -> {S, asOf, loadedAt}
  async function loadMeta() {
    if (!fsOK()) return;
    try {
      const [g, i] = await Promise.all([FS.getDoc(FS.doc(FS.db, "config", "labor_guide")), FS.getDoc(FS.doc(FS.db, "config", "sales_index"))]);
      if (g.exists()) GUIDE = Object.assign({}, DEFAULT_GUIDE, g.data());
      if (i.exists()) { INDEX = i.data(); root.LeadMiSalesIndex = INDEX; if (root.labWeeklyPrompt) root.labWeeklyPrompt(); }
    } catch (e) { console.warn("home meta", e); }
  }
  /* Sales history only changes when an admin imports, so each browser keeps the
     sales_hourly docs it has read in IndexedDB, stamped with the import that last changed that month
     (sales_index.monthAt, see monthStamps in sales.js). A stamp that still matches costs no Firestore
     read; a new import refreshes only the months in its file. */
  let idbP = null;
  const idb = () => idbP || (idbP = new Promise(res => {
    try {
      const r = indexedDB.open("leadmi-sales", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("docs");
      r.onsuccess = () => res(r.result); r.onerror = () => res(null);
    } catch (e) { res(null); }
  }));
  const idbGet = async id => { const db = await idb(); if (!db) return undefined; return new Promise(res => { try { const q = db.transaction("docs").objectStore("docs").get(id); q.onsuccess = () => res(q.result); q.onerror = () => res(undefined); } catch (e) { res(undefined); } }); };
  const idbPut = async (id, v) => { const db = await idb(); if (!db) return; try { db.transaction("docs", "readwrite").objectStore("docs").put(v, id); } catch (e) {} };
  const stamp = () => String(((INDEX || {}).lastImport || {}).at || "");
  const vstamp = () => String(((INDEX || {}).varianceImport || {}).at || "");
  // when month m of kind (hourly or variance) last changed; the last import's own stamp when an older LeadMi did it
  function monthStamp(kind, m) {
    const M = ((INDEX || {}).monthAt || {})[kind], last = kind === "variance" ? vstamp() : stamp();
    return M && String(M.at) === last ? String((M.m || {})[m] || M.base || "0") : last;
  }
  // Bench Plan and the forecasts ask for the same documents at the same moment: the second one waits for the first's read.
  const reading = {}, lost = new Set();   // lost: records that couldn't be read, so a week never passes them off as no sales
  function cachedDoc(col, id, st) {
    const k = col + "/" + id + "|" + st;
    return reading[k] || (reading[k] = readDoc(col, id, st).finally(() => { delete reading[k]; }));
  }
  async function readDoc(col, id, st) {
    const key = col === "sales_hourly" ? id : col + "/" + id, hit = await idbGet(key);
    if (hit && st && hit.at === st) return hit.data;
    try {
      const s = await FS.getDoc(FS.doc(FS.db, col, id)), data = s.exists() ? s.data() : null;
      if (st) idbPut(key, { at: st, data });
      lost.delete(col + "/" + id); return data;
    } catch (e) { if (!hit) lost.add(col + "/" + id); return hit ? hit.data : null; }
  }
  const hourlyDoc = id => cachedDoc("sales_hourly", id, monthStamp("hourly", id.split("_")[1]));
  // BK Labor Variance days for a store (last ~4 months loaded), as a Map iso -> {p,s,sh,ch,ih,ah,sd,cd,id,ad}
  const vcache = {};
  async function loadVariance(num) {
    if (vcache[num]) return vcache[num];
    const last = (((INDEX || {}).variance || {}).stores || {})[num];
    if (!last) return (vcache[num] = null);
    const docs = (await Promise.all(monthsSpan(addDays(last.to, -120).slice(0, 7), last.to.slice(0, 7)).map(m => cachedDoc("labor_variance", num + "_" + m, monthStamp("variance", m))))).filter(Boolean);
    const V = new Map(); docs.forEach(d => Object.entries(d.days || {}).forEach(([dd, x]) => V.set(d.month + "-" + dd, x)));
    return (vcache[num] = V.size ? V : null);
  }
  async function loadStore(num) {
    if (cache[num]) return cache[num];
    const last = (((INDEX || {}).hourly || {}).stores || {})[num];
    if (!last) return (cache[num] = { S: new Map(), none: true });
    const to = last.to, today = todayIso(), end = addDays(today > to ? today : to, 45);   // through the month and pay period ahead
    const need = new Set(monthsSpan(addDays(to, -100).slice(0, 7), to.slice(0, 7)).concat(monthsSpan(addDays(to, -70 - 364).slice(0, 7), addDays(end, -364 + 7).slice(0, 7))));
    // holidays last year inside the window
    [today, end].forEach(d => { const r = holidayLastYear(d); if (r) need.add(r.slice(0, 7)); });
    const [docs, V] = await Promise.all([Promise.all([...need].map(m => hourlyDoc(num + "_" + m))).then(a => a.filter(Boolean)), loadVariance(num).catch(() => null)]);
    const S = seriesFrom(docs);
    // The weekly Labor Variance report carries each day's actual sales, so days after the hourly
    // history still count as sales. They have no hourly detail (u = 1), so hourly shapes come from older days.
    if (V) { const z = () => new Float64Array(QH); V.forEach((x, d) => { if (d > to && x.s > 0 && !S.has(d)) S.set(d, { t: +x.s, c: 0, u: 1, q: z, k: z, ch: () => ({ dt: new Float64Array(24), ct: new Float64Array(24), dl: new Float64Array(24) }) }); }); }
    return (cache[num] = { S, asOf: lastDate(S) || to });
  }

  /* ---------- browser: labor from punches (labor.js) ---------- */
  // Each store's punches, sorted out once per load of punches instead of looking through every store's for each one
  let PBY = { P: null, n: -1, by: {} };
  function punchesAt(store) {
    const P = (root.LM || {}).punches || [];
    if (PBY.P !== P || PBY.n !== P.length) { const by = {}; P.forEach(p => { (by[p.store] = by[p.store] || []).push(p); }); PBY = { P, n: P.length, by }; }
    return PBY.by[store] || [];
  }
  function onClockByHour(store, iso, list) {   // list: that day's punches, when the caller has them sorted out
    const a = new Float64Array(24); let any = false;
    (list || punchesAt(store)).forEach(p => {
      if (p.store !== store || p.date !== iso || !p.inAt || !p.outAt) return; any = true;
      const t0 = Date.parse(p.inAt + ":00Z"), t1 = Date.parse(p.outAt + ":00Z"), base = Date.parse(iso + "T00:00:00Z");
      for (let h = 0; h < 30; h++) { const s = base + h * 36e5, e = s + 36e5, ov = Math.min(e, t1) - Math.max(s, t0); if (ov > 0) a[h % 24] += ov / 36e5; }
    });
    return any ? a : null;
  }
  function punchRange(store) { let lo = "", hi = ""; punchesAt(store).forEach(p => { if (p.store !== store) return; if (!lo || p.date < lo) lo = p.date; if (!hi || p.date > hi) hi = p.date; }); return hi ? { from: lo, to: hi } : null; }
  function weekHoursByPerson(store, from, to) {
    const m = {}; punchesAt(store).forEach(p => { if (p.store !== store || p.date < from || p.date > to) return; const e = m[p.empId] || (m[p.empId] = { name: (root.cleanName || (x => x))([p.first, p.last].filter(Boolean).join(" ")), hours: 0, role: p.role }); e.hours += p.hours; });
    return Object.values(m);
  }

  /* ---------- browser: one store's picture ---------- */
  function findmiStore(num) {
    const M = typeof findmi !== "undefined" ? findmi : null; if (!M || !M.restaurants) return null;
    return Object.values(M.restaurants).find(r => String(r.storeNumber || "").replace(/\D/g, "") === num || new RegExp("#" + num + "\\b").test(r.storeName || "")) || null;
  }
  /* Crew experience per store, from the HR report's seniority dates (labor.js LMHR), weighted toward leadership:
     the store's score is a fixed share from each group's average (GM, AGM, shift managers, team members), so
     two dozen team members can't swamp the GM. Shares are admin-set (GUIDE.expW, default 25/15/20/40). An empty
     seat, or a group with no start dates, has its share spread over the others (and is listed in .gone).
     GM / AGM come from FindMi (the source of truth for store managers), else the store's salaried people.
     Shift managers = hourly management (role Mgmt Hrly). Team = everyone else hourly. The company average
     uses the same shares on company-wide group averages. People with no start date are left out and counted.
     .fresh = started in the last 90 days, .newShare = fresh ÷ people with a date (a plain headcount share). */
  let expC = null;
  const NEW_YRS = 90 / 365.25, EXP_GROUPS = ["gm", "agm", "shift", "team"];
  const EXP_W = { gm: 25, agm: 15, shift: 20, team: 40 }, EXP_LAB = { gm: "GM", agm: "AGM", shift: "Shift", team: "Team" };
  const normName = n => String(n || "").toLowerCase().replace(/[^a-z ]/g, " ").split(/\s+/).filter(Boolean);
  const sameName = (a, b) => { const x = normName(a), y = normName(b); return x.length && y.length && x[0] === y[0] && x[x.length - 1] === y[y.length - 1]; };
  function storeMgrs(num) {   // FindMi GM / AGM names for a store
    const r = findmiStore(num); if (!r) return null;
    let m = Array.isArray(r.managers) ? r.managers.filter(x => (x.name || "").trim()) : [];
    if (!m.length) { if ((r.storeManager || "").trim()) m.push({ name: r.storeManager, title: "GM" }); if ((r.assistantManager || "").trim()) m.push({ name: r.assistantManager, title: "AGM" }); }
    return m.length ? m.map(x => ({ name: x.name, g: /AGM|ASSIST/i.test(x.title || "") ? "agm" : "gm" })) : null;
  }
  function expWeights(W) { W = Object.assign({}, EXP_W, W || (GUIDE && GUIDE.expW) || {}); EXP_GROUPS.forEach(k => W[k] = Math.max(0, +W[k] || 0)); return W; }
  function blendExp(G, W) {   // G = {group: {sum, n}} → weighted average, and which groups had nothing to count
    let t = 0, w = 0; const gone = [];
    EXP_GROUPS.forEach(k => { const g = G[k]; if (g && g.n) { t += W[k] * g.sum / g.n; w += W[k]; } else if (W[k]) gone.push(k); });
    return { avg: w ? t / w : null, gone };
  }
  function crewExp(W) {
    const LMx = root.LM || {}, H = root.LMHR, P = LMx.people;
    if (!H || !H.loaded() || !P) return null;
    W = expWeights(W); const key = JSON.stringify(W);
    if (expC && expC.P === P && expC.key === key) return expC;
    const by = {}, co = {}; let n = 0, fresh = 0;
    const add = (s, grp, y, nm) => { s.ppl.push({ nm: nm || "", g: grp, y }); [s.g, co].forEach(G => { const x = G[grp] || (G[grp] = { sum: 0, n: 0 }); x.sum += y; x.n++; }); s.n++; n++; if (y < NEW_YRS) { s.fresh++; fresh++; } };
    const st = k => by[k] || (by[k] = { g: {}, n: 0, missing: 0, fresh: 0, seats: {}, ppl: [] });
    const yrsOf = (eid, name, store) => { const r = H.find(eid, name, store), y = r && r.n ? H.years(r.n) : null; return y == null || y < 0 ? null : y; };
    const people = Object.entries(P).filter(([, p]) => !p.status || /^(active|check)$/.test(p.status));
    const stores = new Set(people.map(([, p]) => p.store));
    stores.forEach(num => {
      const mine = people.filter(([, p]) => p.store === num), s = st(num), M = storeMgrs(num), used = new Set();
      const sal = mine.filter(([, p]) => /salary/i.test(p.payRole || p.role || ""));
      const seats = M ? M : sal.map(([, p], i) => ({ name: p.name, g: i ? "agm" : "gm" }));
      seats.forEach(m => {
        const hit = mine.find(([, p]) => sameName(p.name, m.name)); if (hit) used.add(hit[0]);
        s.seats[m.g] = (s.seats[m.g] || 0) + 1;
        const y = yrsOf(hit && hit[0], m.name, num); if (y == null) { s.missing++; return; } add(s, m.g, y, m.name);
      });
      mine.forEach(([eid, p]) => {
        if (used.has(eid) || /salary/i.test(p.payRole || p.role || "")) return;
        const grp = /hr|hourly/i.test(p.role || "") && /mg|man/i.test(p.role || "") ? "shift" : "team";
        const y = yrsOf(eid, p.name, num); if (y == null) { s.missing++; return; } add(s, grp, y, p.name);
      });
    });
    Object.values(by).forEach(s => { const b = blendExp(s.g, W); s.avg = s.n ? b.avg : null; s.gone = b.gone; s.newShare = s.n ? s.fresh / s.n : null; });
    // The company average must be the same whoever looks, or a Director tuning their stores would see other numbers
    // than an admin. Only a browser that loaded every store knows it: it saves the group averages (no names, no dates)
    // to config/crew_avg, and everyone limited to some stores compares against that saved average.
    let C = { co, newShare: n ? fresh / n : null, n };
    if (fullView()) saveCrewCo(C); else if (CREW_CO && CREW_CO.co) C = { co: CREW_CO.co, newShare: CREW_CO.newShare, n: CREW_CO.n, saved: CREW_CO.at || true };
    const cb = blendExp(C.co, W);
    return (expC = { P, key, W, by, co: C.co, avg: C.n ? cb.avg : null, newShare: C.newShare, n: C.n, coSaved: C.saved || null, coMissing: !fullView() && !C.saved });
  }
  let CREW_CO = null, crewSig = null;
  const fullView = () => typeof root.LeadMiReadScope === "function" && root.LeadMiReadScope() === null;
  function loadCrewCo() {
    if (CREW_CO || fullView()) return Promise.resolve();
    return FS.getDoc(FS.doc(FS.db, "config", "crew_avg")).then(d => { CREW_CO = d.exists() ? d.data() : {}; expC = null; }).catch(() => { CREW_CO = {}; });
  }
  function saveCrewCo(C) {   // only an all-stores admin's browser, and only when the numbers changed
    const S = typeof SESSION !== "undefined" ? SESSION : null;
    if (!S || S.role !== "admin" || S._sim || !C.n || (typeof adminStores === "function" && adminStores())) return;
    const round = x => Math.round(x * 1000) / 1000, co = {};
    EXP_GROUPS.forEach(k => { const g = C.co[k]; if (g && g.n) co[k] = { sum: round(g.sum), n: g.n }; });
    const doc = { co, newShare: round(C.newShare || 0), n: C.n }, sig = JSON.stringify(doc);
    if (sig === crewSig) return; crewSig = sig;
    FS.getDoc(FS.doc(FS.db, "config", "crew_avg")).then(d => {
      const o = d.exists() ? d.data() : null;
      if (o && JSON.stringify({ co: o.co, newShare: o.newShare, n: o.n }) === sig) return;
      return FS.setDoc(FS.doc(FS.db, "config", "crew_avg"), Object.assign(doc, { at: Date.now() }));
    }).catch(e => console.warn("crew average", e));
  }
  const expShare = (W, k) => { W = expWeights(W); const t = EXP_GROUPS.reduce((a, x) => a + W[x], 0); return t ? 100 * W[k] / t : 0; };
  function expBreakdown(s) {   // "GM 4.2 yrs · AGM 2.1 yrs · Shift 1.5 yrs (6) · Team 9 mo (18)"
    return EXP_GROUPS.filter(k => s.g[k] && s.g[k].n).map(k => `${EXP_LAB[k]} ${expLabel(s.g[k].sum / s.g[k].n)}${k === "shift" || k === "team" ? ` (${s.g[k].n})` : ""}`).join(" · ");
  }
  // hover text for a store's Team Exp: each person by group, the weighting, and how it compares with the company
  function expTip(num, G) {
    const E = crewExp(G.expW), s = E && E.by[num]; if (!s || !s.n) return "";
    const W = expWeights(G.expW), L = { gm: "GM", agm: "AGM", shift: "Shift managers", team: "Team members" }, lines = [], d = E.avg != null ? E.avg - s.avg : null;
    lines.push(d == null ? `Team Exp: ${expLabel(s.avg)}.` : Math.abs(d) < 0.1 ? `Team Exp ${expLabel(s.avg)}, about the same as the company.` : `Team Exp ${expLabel(s.avg)}, ${expLabel(Math.abs(d))} ${d > 0 ? "newer" : "more experienced"} than the company (${expLabel(E.avg)}).`);
    if (+G.expPct && d != null) { const te = Math.max(-0.3, Math.min(0.3, +G.expPct / 100 * d)); if (Math.round(Math.abs(te) * 100)) lines.push(`At ${STEP_NAMES[stepIdx(+G.expPct)]}, that ${te > 0 ? "adds" : "takes off"} ${Math.round(Math.abs(te) * 100)}% of hours and team members.`); }
    EXP_GROUPS.forEach(k => { const ps = s.ppl.filter(x => x.g === k).sort((a, b) => b.y - a.y); if (!ps.length) return;
      lines.push(`${L[k]} (counts ${Math.round(expShare(W, k))}%): ${ps.map(x => `${x.nm || "?"} ${expLabel(x.y)}`).join(", ")}`); });
    if (s.gone.length) lines.push(`No ${s.gone.map(k => EXP_LAB[k]).join(" or ")} counted: that share goes to the others.`);
    if (s.missing) lines.push(`${s.missing} ${s.missing === 1 ? "person has" : "people have"} no start date and ${s.missing === 1 ? "is" : "are"} left out.`);
    return lines.join("\n");
  }
  function withExp(G) {
    if ((!+G.expPct && !+G.newPct) || G._exp) return G;
    const E = crewExp(G.expW); if (!E || E.avg == null) return G;
    const d = {}, nw = {}; Object.entries(E.by).forEach(([k, s]) => { if (s.avg != null && s.n >= 3) { d[k] = E.avg - s.avg; nw[k] = s.newShare - E.newShare; } });
    return Object.assign({}, G, { _exp: d, _new: nw });
  }
  // open flags (clock hours) for a store-day: FindMi hours, else any hour with forecast sales over $15
  function openFlags(num, iso, hrs) {
    const r = findmiStore(num), oh = r && !r.open24 ? openHours(r.hoursDetail, iso) : null;
    const open = r && r.open24 ? new Array(24).fill(true) : oh ? oh.slice() : Array.from({ length: 24 }, (_, h) => (hrs ? hrs[h] : 0) >= GUIDE.open);
    open.label = r && r.open24 ? "open 24 hours" : oh ? oh.label : ""; open.fromFindMi = !!(r && (r.open24 || oh));
    return open;
  }
  // suggested people per hour (in HOURS order) for a day's hourly sales. .hours = the day's labor hours (unrounded)
  function staffPlan(num, iso, hrs, G) {
    G = withExp(G || guideFor(num));
    const open = openFlags(num, iso, hrs), sales = HOURS.reduce((a, h) => a + hrs[h], 0), P = planDay(sales, open, G, num);
    const per = spreadHours(P.total - P.fixed - P.rush, hrs, open, G.min);
    if (P.total) {
      RUSH.forEach(h => { if (open[h]) per[h] += +G.rush || 0; });
      const on = HOURS.filter(h => open[h]); if (on.length && P.fixed) { per[on[0]] += P.fixed / 2; per[on[on.length - 1]] += P.fixed / 2; }   // opening and closing
    }
    const st = HOURS.map(h => Math.round(per[h]));
    Object.assign(st, P, { hours: P.total, hoursLabel: open.label });
    return st;
  }

  // the math behind one day's suggestion, in words
  function spmhWords(st, num) {
    if (!st || !st.hours) return "";
    const G = guideFor(num), out = [];
    out.push(`${usd(st.sales)} in sales${st.adjSales !== st.sales ? ` (${(G.salesPct > 0 ? "+" : "") + G.salesPct}% outlook = ${usd(st.adjSales)})` : ""} ÷ ${usd(st.spmh)} sales per hour = ${nf1(st.raw)} hours`);
    if (Math.abs(st.exp) > 0.05) out.push(`${st.exp > 0 ? "+" : "−"}${nf1(Math.abs(st.exp))} for Team Exp`);
    if (st.floorTop > 0.05) out.push(`+${nf1(st.floorTop)} to reach the minimum of ${G.min} people × ${st.openH} open hours`);
    if (st.fixed) out.push(`+${nf1(st.fixed)} fixed hours for opening, closing and prep`);
    if (st.rush) out.push(`+${nf1(st.rush)} for rush help (${+G.rush} more people × ${st.rushH} rush hours)`);
    return `Suggested labor: ${nf1(st.hours)} hours${st.hoursLabel ? `, open ${st.hoursLabel}` : ""}.\n${out.join("\n")}`;
  }

  const nf1 = v => (Math.round(v * 10) / 10).toLocaleString("en-US");
  function storeName(num) { const s = SIDX()[num]; return s ? (s.name || "#" + num) : "#" + num; }
  function mondayOf(iso) { const d = dowOf(iso); return addDays(iso, -((d + 6) % 7)); }
  const LV_ENOUGH = 4;   // full weeks of Labor Variance needed before a store is called over or under
  function ratios(w) { w.pct = w.ih ? w.ah / w.ih - 1 : null; w.dh = w.ah - w.ih; w.dd = w.ad - w.id; w.schPct = w.ih ? w.ch / w.ih - 1 : null; w.vsSch = w.ch ? w.ah / w.ch - 1 : null; return w; }
  // The BK Labor Variance report's last full week (last) and an average week of its last 6 (long): ideal vs scheduled vs actual, and the store's
  // own ideal-hours line (ideal ≈ a + b × sales) so this week's forecast gets a BK target too.
  function variancePicture(V) {
    if (!V) return null;
    const ds = [...V.keys()].sort(), vto = ds[ds.length - 1];
    const end = dowOf(vto) === 0 ? vto : addDays(mondayOf(vto), -1), sumWeek = e => {
      const w = { from: addDays(e, -6), to: e, s: 0, p: 0, ih: 0, ch: 0, ah: 0, id: 0, cd: 0, ad: 0, days: [] };
      for (let i = 0; i < 7; i++) { const d = addDays(w.from, i), x = V.get(d); if (!x) continue; w.days.push(Object.assign({ iso: d }, x)); ["s", "p", "ih", "ch", "ah", "id", "cd", "ad"].forEach(k => w[k] += +x[k] || 0); }
      return ratios(w);
    };
    const last = sumWeek(end), prior = [1, 2, 3, 4, 5].map(k => sumWeek(addDays(end, -7 * k))).filter(w => w.days.length >= 5), whole = [last].concat(prior).filter(w => w.days.length >= 5);
    // What the verdicts and colors go by: an average week of the last 6 full ones. One odd week isn't an alert, so with fewer than 4 there's none.
    let long = null;
    if (whole.length >= LV_ENOUGH) {
      long = { from: whole[whole.length - 1].from, to: whole[0].to, n: whole.length }; ["s", "p", "ih", "ch", "ah", "id", "cd", "ad"].forEach(k => long[k] = whole.reduce((a, w) => a + w[k], 0) / whole.length);
      ratios(long); if (!long.ih) long = null;
    }
    // ideal hours vs sales, least squares over the loaded days
    let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0; V.forEach(x => { if (x.s > 0 && x.ih > 0) { n++; sx += x.s; sy += x.ih; sxx += x.s * x.s; sxy += x.s * x.ih; } });
    const b = n >= 14 && n * sxx - sx * sx > 0 ? (n * sxy - sx * sy) / (n * sxx - sx * sx) : null, a = b != null ? (sy - b * sx) / n : null;
    let hrs = 0, dol = 0; V.forEach(x => { if (x.ah > 0 && x.ad > 0) { hrs += x.ah; dol += x.ad; } });
    return { V, to: vto, last: last.days.length >= 5 ? last : null, long, prior, idealFor: b != null ? sales => sales > 0 ? Math.max(0, a + b * sales) : 0 : null, a, per: b ? 1 / b : null, wage: hrs ? dol / hrs : null };
  }
  // BK's projected sales vs LeadMi's forecast (made a week ahead) on the same days, last 8 weeks
  function projAccuracy(p) {
    const L = p.lv; if (!L) return null; let e1 = 0, e2 = 0, a = 0, n = 0;
    L.V.forEach((x, d) => { if (d < addDays(L.to, -56) || !(x.p > 0) || !(x.s > 0) || holidayOf(d)) return; const f = forecastDay(p.S, d, addDays(d, -7)); if (!f.total) return; e1 += Math.abs(x.s - x.p); e2 += Math.abs(x.s - f.total); a += x.s; n++; });
    return n >= 14 ? { bk: e1 / a, lm: e2 / a, n } : null;
  }
  async function storePicture(num) {
    const [D, Vr] = await Promise.all([loadStore(num), loadVariance(num).catch(() => null)]); if (D.none || !D.S.size) return { num, none: true };
    const lv = variancePicture(Vr);
    const S = D.S, asOf = D.asOf, today = todayIso();
    const fc = iso => forecastDay(S, iso, asOf);
    const days = Array.from({ length: 7 }, (_, i) => addDays(today, i)).map(fc);
    const t = days[0];
    const hrs = hourly(t), staff = staffPlan(num, t.iso, hrs);
    // this week (Sunday to Saturday, saleswhen.js): actual where loaded, forecast for the rest
    const wk = W().weekOf(today), week = Array.from({ length: 7 }, (_, i) => addDays(wk, i)).map(d => { const a = d <= asOf ? tot(S, d) : 0; const f = a ? null : fc(d); return { iso: d, actual: a, f, val: a || (f && !f.closed ? f.total : 0) }; });
    const weekVal = week.reduce((a, x) => a + x.val, 0);
    // suggested staffing for each day of this week: forecast days use the forecast; days already
    // loaded use the actual sales spread over the usual hourly shape
    week.forEach(x => {
      const f = x.f || fc(x.iso), g = x.actual ? Object.assign({}, f, { total: x.actual, closed: false }) : f;
      const st = g.closed || !g.shape ? HOURS.map(() => 0) : staffPlan(num, x.iso, hourly(g));
      x.closed = !x.actual && f.closed; x.st = st; x.shapeF = f; x.hours = st.hours || 0; x.ideal = lv && lv.idealFor && !x.closed ? lv.idealFor(x.val) : null; x.peak = Math.max(0, ...st); x.open = st.openH || 0; x.holiday = holidayOf(x.iso);
    });
    // vs last year: only days that have a last-year number (new or acquired stores have none)
    // holidays fall on different weekdays each year, so they're left out of the comparison on both sides
    let weekCmp = 0, weekLY = 0; week.forEach(x => { const ly = addDays(x.iso, -364), l = tot(S, ly); if (l && !holidayOf(x.iso) && !holidayOf(ly)) { weekLY += l; weekCmp += x.val; } });
    // last full week of loaded sales, vs same week last year
    const lwEnd = addDays(W().weekOf(asOf), dowOf(asOf) === 6 ? 6 : -1), lwStart = addDays(lwEnd, -6);
    let lw = 0, lwLY = 0, lwCmp = 0, lwDays = 0; for (let i = 0; i < 7; i++) { const d = addDays(lwStart, i), x = tot(S, d); if (x) { lw += x; lwDays++; const ly = addDays(d, -364), l = tot(S, ly); if (l && !holidayOf(d) && !holidayOf(ly)) { lwLY += l; lwCmp += x; } } }
    // spikes in the last 6 loaded weeks: actual vs what the model expected a week before
    const spikes = [];
    for (let i = 0; i < 42; i++) { const d = addDays(asOf, -i), x = tot(S, d); if (!x || holidayOf(d)) continue; const f = forecastDay(S, d, addDays(d, -7)); if (f.total && (x / f.total - 1) >= 0.2) spikes.push({ iso: d, actual: x, exp: f.total, up: x / f.total - 1 }); }
    // labor: an average day over the last 6 weeks that have both punches and sales, n of them
    const pr = punchRange(num); let lab = null;
    if (pr) {
      const lastFull = addDays(pr.to, -1), end = lastFull < asOf ? lastFull : asOf;   // the newest punch day is often a partial export
      const T = { n: 0, sales: 0, sugHours: 0, act: HOURS.map(() => 0), sug: HOURS.map(() => 0) }, on = {}; punchesAt(num).forEach(p => { (on[p.date] = on[p.date] || []).push(p); });
      for (let d = end, g = 0; g < 42 && d >= pr.from; d = addDays(d, -1), g++) {
        const oc = on[d] ? onClockByHour(num, d, on[d]) : null, x = S.get(d); if (!oc || !x || !(x.t > 0) || x.u) continue;
        const q = x.q(), hs = new Float64Array(24); for (let i = 0; i < QH; i++) hs[i >> 2] += q[i];
        const s = staffPlan(num, d, hs); T.n++; T.sales += x.t; T.sugHours += s.hours || 0; T.from = d; T.to = T.to || d; HOURS.forEach((h, i) => { T.act[i] += oc[h]; T.sug[i] += s[i]; });
      }
      if (T.n) {
        const act = T.act.map(v => v / T.n), sug = T.sug.map(v => v / T.n), over = [], under = [];
        HOURS.forEach((h, i) => { const diff = act[i] - sug[i], o = { h, diff, act: act[i], sug: sug[i] }; if (diff >= 1.5) over.push(o); if (diff <= -1.5) under.push(o); });
        lab = { from: T.from, to: T.to, n: T.n, sales: T.sales / T.n, hours: act.reduce((a, v) => a + v, 0), sugHours: T.sugHours / T.n, act, sug, over, under };
      }
    }
    // overtime watch: this pay week's hours so far from punches
    let ot = [];
    if (pr) { const ws = mondayOf(pr.to); ot = weekHoursByPerson(num, ws, pr.to).filter(e => e.role !== "Mgmt Salary" && e.hours >= 32).sort((a, b) => b.hours - a.hours); ot.weekStart = ws; ot.through = pr.to; }
    return { fc, num, S, asOf, today, days, t, hrs, staff, week, weekVal, weekLY, weekCmp, wk, lw: { from: lwStart, to: lwEnd, sales: lw, ly: lwLY, cmp: lwCmp, days: lwDays }, spikes, lab, ot, pr, lv };
  }

  /* ---------- browser: render ---------- */
  const css = `
  .home { width: 100%; }
  .home .hhead { display: flex; align-items: center; gap: 10px; flex-wrap: nowrap; margin: 0 0 12px; }
  .home .hhead .btn { margin-left: auto; }
  .home .hhead h2 { font-family: var(--font-display); color: var(--navy); font-size: 1.15rem; letter-spacing: .04em; }
  .home .hhead .hsub { color: var(--muted); font-size: .8rem; }
  .home .hhead select { margin-left: auto; padding: 6px 8px; font-size: .85rem; }
  .home .hvitals { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; margin-bottom: 14px; }
  .home .hvt { background: var(--surface); border: 1px solid var(--line); border-top: 3px solid var(--navy); border-radius: 10px; padding: 10px 12px; box-shadow: var(--shadow-sm); cursor: pointer; text-align: left; font: inherit; color: inherit; }
  .home .hvt:hover { border-color: var(--navy); background: var(--tint); }
  .home .hvt.ok { border-top-color: var(--ok); } .home .hvt.warn { border-top-color: #f59e0b; } .home .hvt.bad { border-top-color: var(--red); }
  .home .hvt .hk { font-size: .64rem; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; color: var(--muted); }
  .home .hvt .hv { font-size: 1.45rem; font-weight: 800; color: var(--ink); margin-top: 2px; font-variant-numeric: tabular-nums; }
  .home .hvt .hvq { font-size: .85rem; font-weight: 600; color: var(--ink-2); }
  .home .hvt .hs { font-size: .76rem; color: var(--ink-2); margin-top: 2px; line-height: 1.4; }
  .home .hcard { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--shadow-sm); padding: 12px 14px; margin-bottom: 14px; min-width: 0; }
  .home .hcard h3 { font-size: .74rem; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; color: var(--navy); margin-bottom: 8px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .home .hcard h3 .hr { margin-left: auto; text-transform: none; letter-spacing: 0; font-weight: 600; color: var(--muted); font-size: .74rem; }
  .home .hgrid2 { display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr); gap: 14px; }
  @media (max-width: 900px) { .home .hgrid2 { grid-template-columns: minmax(0, 1fr); } }
  .home svg { display: block; width: 100%; height: auto; overflow: visible; }
  .home .hax { font-size: 10px; fill: var(--muted); }
  .home .halerts { display: flex; flex-direction: column; gap: 8px; }
  .home .hal { display: block; padding: 8px 10px; border-radius: 8px; background: var(--surface-2); border-left: 3px solid var(--line-2); font-size: .8rem; line-height: 1.45; cursor: pointer; }
  .home .hal:hover { background: var(--tint); }
  .home .hal.up { border-left-color: #f59e0b; } .home .hal.bad { border-left-color: var(--red); } .home .hal.ok { border-left-color: var(--ok); }
  .home .hal b { color: var(--ink); }
  .home .hdays { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 6px; }
  @media (max-width: 700px) { .home .hdays { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
  .home .hdy { border: 1px solid var(--line); border-radius: 8px; padding: 7px 8px; font-size: .74rem; cursor: pointer; background: var(--surface); }
  .home .hdy:hover, .home .hdy.on { border-color: var(--navy); background: var(--tint); }
  .home .hdy .hdd { font-weight: 800; color: var(--navy); }
  .home .hdy .hdm { font-size: .95rem; font-weight: 800; margin-top: 2px; font-variant-numeric: tabular-nums; }
  .home .hdy .hdx { color: var(--muted); }
  .home table.hst { width: 100%; border-collapse: collapse; font-size: .8rem; font-variant-numeric: tabular-nums; }
  @media (min-width: 761px) { .home table.hfix { table-layout: fixed; min-width: 820px; } }   /* columns stay put as the numbers change */
  .home table.hst th { text-align: right; font-size: .64rem; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); padding: 6px 8px; border-bottom: 1px solid var(--line); white-space: nowrap; }
  .home table.hst th:first-child, .home table.hst td:first-child { text-align: left; }
  .home table.hst td { text-align: right; padding: 7px 8px; border-bottom: 1px solid var(--line); white-space: nowrap; }
  .home table.hst tr.row { cursor: pointer; } .home table.hst tr.row:hover td { background: var(--tint); }
  .home table.hst tr.hgrp { cursor: pointer; } .home table.hst tr.hgrp td { background: var(--tint); font-weight: 700; color: var(--navy); }
  .home table.hst tr.hgrp:hover td, .home table.hst tr.hgrp:focus-visible td { background: #e2e5f7; } .home table.hst tr.hgrp:focus-visible { outline: 2px solid var(--navy); outline-offset: -2px; }
  .home table.hst .car { display: inline-block; width: 1.1em; } .home table.hst tr.hgrp .hmuted { font-weight: 600; margin-left: 4px; }
  .home .hmuted { color: var(--muted); }
  .home .hplan > .seg { margin-bottom: 10px; }
  .home .wbars { display: flex; gap: 10px; } .home .wbd { flex: 1; min-width: 0; } .home .wbp { height: 170px; display: flex; align-items: flex-end; justify-content: center; gap: 2px; border-bottom: 1px solid var(--line-2); }
  .home .wbp i { flex: 0 1 34px; border-radius: 4px 4px 0 0; box-sizing: border-box; } .home .wbl { text-align: center; font-size: .74rem; margin-top: 5px; } .home .wbl b, .home .wbl span { display: block; white-space: nowrap; } .home .wbl span { color: var(--ink-2); font-variant-numeric: tabular-nums; }
  .home i.ly { background: #aab2ea; } .home i.ty { background: var(--navy); } .home i.fc { background: repeating-linear-gradient(135deg, var(--navy) 0 2px, var(--surface) 2px 6px); border: 1.5px solid var(--navy); } .home .wbp i[style="height:0.0%"] { border: 0; }
  .home .wbkey { display: flex; gap: 14px; font-size: .74rem; color: var(--ink-2); margin-bottom: 8px; } .home .wbkey i { display: inline-block; width: 11px; height: 11px; border-radius: 3px; margin-right: 5px; vertical-align: -1px; box-sizing: border-box; }
  @media (max-width: 620px) { .home .wbars { gap: 4px; } .home .wbp { height: 130px; } .home .wbl { font-size: .66rem; } }
  .home table.hdayt td { vertical-align: top; } .home table.hdayt td div.hmuted { font-size: .7rem; } .home table.hst tr.htot td { border-top: 2px solid var(--line-2); border-bottom: 0; }
  .home .hnote { font-size: .74rem; color: var(--muted); line-height: 1.5; }
  .home .hhtab { width: 100%; border-collapse: collapse; font-size: .74rem; margin-top: 8px; font-variant-numeric: tabular-nums; }
  .home .hhtab td, .home .hhtab th { padding: 3px 4px; text-align: center; border-bottom: 1px solid var(--line); }
  .home .hhtab th { color: var(--muted); font-weight: 700; }
  .home .hwk td, .home .hwk th { padding: 5px 6px; } .home .hwk tr > th:first-child { text-align: left; }
  .home .hwk th.htoday { color: var(--ink, inherit); border-bottom: 2px solid var(--accent, #3b3bb3); }
  .home .hverdict { margin-top: 12px; padding: 10px 12px; border-radius: 10px; border-left: 4px solid var(--line); background: var(--bg, #f6f6fa); }
  .home .hverdict.warn { border-left-color: #d97706; background: #fff7ed; } .home .hverdict.ok { border-left-color: #16a34a; background: #f0fdf4; } .home .hverdict.bad { border-left-color: var(--red, #dc2626); background: #fef2f2; }
  .home .hwhere { display: grid; gap: 6px; } .home .hwhere .row { display: flex; gap: 10px; align-items: baseline; padding: 7px 10px; border-radius: 8px; background: var(--tint, #f6f6fa); cursor: pointer; } .home .hwhere .row:hover { outline: 1px solid var(--navy); }
  .home .hwhere .row b { min-width: 150px; } .home .hwhere .row .hmuted { margin-left: auto; white-space: nowrap; }
  .home .hverdict .hvh { font-weight: 700; font-size: 1.02rem; } .home .hverdict .hvs { color: var(--muted); font-size: .85rem; margin-top: 2px; }
  .home .hwhy { margin-top: 6px; font-size: .85rem; } .home .hwhy summary { cursor: pointer; color: var(--muted); font-weight: 600; }
  .home .hneed { max-width: 560px; margin-top: 8px; } .home .hneed th.hlead { color: var(--navy); text-decoration: underline; text-underline-offset: 3px; } .home .hwayrow { margin-top: 8px; } .home .hneed td:first-child, .home .hneed th:first-child { text-align: left; }
  .home .hwhy .hwk { max-width: 460px; } .home .hwhy .hwk td:first-child { text-align: left; }
  .home .hhtab td:first-child, .home .hhtab th:first-child { text-align: left; color: var(--muted); font-weight: 700; white-space: nowrap; }
  .home .htbl { overflow-x: auto; }
  .tmback { position: fixed; inset: 0; background: rgba(15,18,40,.45); z-index: 9000; display: flex; align-items: flex-start; justify-content: center; padding: 3vh 2vw; overflow: auto; }
  .tmbox { background: var(--surface, #fff); border-radius: 14px; box-shadow: 0 20px 50px rgba(0,0,0,.3); width: min(1280px, 100%); padding: 14px 18px 18px; }
  .tm2 { display: grid; grid-template-columns: minmax(0, 1fr) minmax(220px, 280px) minmax(0, 1.25fr); gap: 14px; margin: 10px 0 6px; align-items: start; }
  @media (max-width: 900px) { .tm2 { grid-template-columns: minmax(0, 1fr); } }
  .tmway { border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; } .tmwh { font-weight: 800; color: var(--navy); font-size: .9rem; } .tmwh .hmuted { font-weight: 500; font-size: .76rem; }
  .tmbox .tm2 .htsl { display: flex; align-items: center; gap: 8px; font-size: .8rem; } .tmbox .tm2 .htsl input[type=range] { flex: 1; width: auto; min-width: 80px; } .tmbox .tm2 .htsl b { font-size: 1.1rem; min-width: 2.6em; } .tm2 .tmctl { margin: 2px 0; }
  .tmwt { font-size: .8rem; border-top: 1px solid var(--line); padding-top: 6px; margin-top: auto; }
  .tmmid { background: var(--navy-soft, #eef1fb); border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 6px; text-align: center; } .tmmid input[type=range] { width: 100%; accent-color: var(--navy); }
  .tmmixl { display: flex; justify-content: space-between; font-size: .72rem; color: var(--muted); } .tmmixv { font-weight: 800; color: var(--navy); } .tmtot { font-size: .84rem; } .tmtot b { font-size: 1.3rem; color: var(--navy); } .tmshared { border-top: 1px solid var(--line); padding-top: 6px; }
  .tmtop { display: flex; align-items: center; justify-content: space-between; } .tmtop h3 { font-size: .8rem; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; color: var(--navy); }
  .tmctl { display: flex; gap: 10px 16px; align-items: center; flex-wrap: wrap; margin: 10px 0 4px; font-size: .82rem; } .tmctl .grow { flex: 1; }
  .tmctl label, .tmcol label { display: inline-flex; gap: 6px; align-items: center; font-size: .8rem; }
  .tmbox .htsl input[type=range] { width: 320px; accent-color: var(--navy); } .tmbox .htsl b { font-size: 1.3rem; color: var(--navy); min-width: 3.2em; }
  .tmbox .hnote { font-size: .76rem; color: var(--muted); line-height: 1.5; margin: 4px 0; }
  .tmcols { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); grid-template-rows: repeat(8, auto); column-gap: 12px; margin-top: 10px; }
  .tmcol { grid-row: span 8; display: grid; grid-template-rows: subgrid; row-gap: 8px; border: 1px solid var(--line); border-radius: 12px; padding: 10px 12px; min-width: 0; align-content: start; }
  @media (max-width: 900px) { .tmcols { grid-template-columns: minmax(0, 1fr); grid-template-rows: none; row-gap: 12px; } .tmcol { grid-row: auto; grid-template-rows: none; } }
  .tmviews { display: flex; gap: 6px; align-items: center; font-size: .78rem; color: var(--muted); margin-top: 8px; }
  .tmopen { font-size: .78rem; line-height: 1.45; }
  .tmtiles { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
  .tmtile { border: 1px solid var(--line); border-radius: 8px; padding: 6px 7px; font-size: .76rem; cursor: pointer; min-width: 0; }
  .tmtile.on { border-color: var(--navy); background: var(--tint, #eef0fb); } .tmtile .hk { font-size: .6rem; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; color: var(--navy); }
  .tmtile .tmdates { color: var(--muted); font-size: .68rem; } .tmtile b { font-size: 1rem; }
  .tmtile .tmsales { display: flex; gap: 3px; margin: 3px 0; } .tmtile .tmsales input { width: 100%; min-width: 0; padding: 3px 5px; font-size: .8rem; }
  .tmnote { font-size: .74rem; color: var(--muted); margin-top: 4px; }
  .tmhead select { width: 100%; padding: 6px 8px; font-weight: 700; font-size: .9rem; }
  .tmadj { margin-top: 6px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 10px; display: flex; flex-direction: column; gap: 6px; font-size: .84rem; }
  .tmbox .tmadj .htsl input[type=range] { flex: 1; min-width: 0; width: auto; } .tmbox .tmadj .htsl b { font-size: 1.05rem; min-width: 2.6em; } .tmadj .htsl { min-width: 0; } .tmadj .htsl { display: flex; align-items: center; gap: 8px; } .tmadjb { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .tmtarget { font-size: .82rem; margin: 2px 0 4px; }
  .tmsec { font-size: .64rem; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; color: var(--navy); margin-top: 8px; }
  .tmbox table.tmtab { width: 100%; border-collapse: collapse; font-size: .8rem; font-variant-numeric: tabular-nums; margin-top: 4px; }
  .tmbox table.tmtab td, .tmbox table.tmtab th { padding: 4px 6px; border-bottom: 1px solid var(--line); text-align: right; } .tmbox table.tmtab td:first-child, .tmbox table.tmtab th:first-child { text-align: left; }
  .tmbox table.tmtab th { font-size: .64rem; color: var(--muted); text-transform: uppercase; letter-spacing: .06em; }
  .tmbox .tmdays td { padding: 3px 6px; }
  .tmverdict { margin-top: 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding: 6px 10px; border-radius: 8px; font-weight: 700; font-size: .82rem; border-left: 4px solid var(--line); background: var(--surface-2, #f6f6fa); }
  .tmneed { background: #eef2ff; border-radius: 10px; padding: 8px 10px; }
  .tmbox .tmbig { display: flex; align-items: baseline; gap: 10px; } .tmbox .tmbig b { font-size: 2.4rem; line-height: 1.05; color: var(--navy); min-width: 0; } .tmbox .tmbig span { font-weight: 600; }
  .tmcmp { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; margin-top: 4px; } .tmc .hk { font-size: .6rem; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
  .tmc.alt > b { font-size: 1.35rem; color: var(--muted); } .tmc.alt .hk { opacity: .8; } .wayt { display: inline-flex; gap: 4px; align-items: center; font-size: .8rem; } .wayt .btn { padding: 3px 10px; }
  .tmc > b { display: inline-block; font-size: 2rem; line-height: 1.1; color: var(--navy); } .tmc.has > b { color: var(--ink); } .tmc.main > b { font-size: 2.4rem; } .tmcs { font-size: .74rem; color: var(--ink-2); }
  .tmgaps { margin-top: 4px; font-size: .86rem; } .tmmatch { font-size: .78rem; margin-top: 2px; width: fit-content; } .tmact { margin-top: 4px; font-size: .95rem; }
  .tmhave { margin-top: 2px; } .tmgap { font-weight: 700; } .tmgap.ok { color: #15803d; } .tmgap.short { color: #b91c1c; } .tmgap.over { color: #b45309; }
  .tmbox .tmstep input[type=range] { width: 140px; } .tmbox .tmstep b { font-size: 1rem; min-width: 4.6em; } .tmbox .tmstep span.hmuted { font-size: .72rem; min-width: 13em; }
  .tmtiles2 { grid-template-columns: repeat(2, minmax(0, 1fr)); } .tmavg b { font-size: 1.15rem; }
  .tmsmall { margin-top: 6px; } .tmsmall .tmtile { padding: 4px 6px; font-size: .74rem; } .tmsmall .tmtile b { font-size: .9rem; }
  .tmtip { text-decoration: underline dotted; cursor: help; }
  .tmwho { font-size: .74rem; color: var(--muted); } .tmout { color: #b45309; font-weight: 600; }
  .tmhelp { font-size: .84rem; margin: 2px 0 6px; }
  .tmchk { margin: 6px 0 10px; } .tmchk summary { cursor: pointer; font-weight: 700; font-size: .85rem; color: var(--accent, #2a2a86); }
  .tmcheck { margin-top: 6px; } .tmcheck { max-width: 1100px; } .tmbox table.tmcheck td, .tmbox table.tmcheck th { vertical-align: top; text-align: left; } .tmbox table.tmcheck td:last-child, .tmbox table.tmcheck th:last-child { text-align: right; } .tmcheck td:first-child { width: 30%; } .tmcheck td:nth-child(2) { width: 16%; }
  .tmverdict.ok { border-left-color: #16a34a; background: #f0fdf4; } .tmverdict.warn { border-left-color: #d97706; background: #fff7ed; } .tmverdict.up { border-left-color: #2563eb; background: #eff6ff; }
  .tmbig { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-top: 4px; } .tmbig b { font-size: 1.15rem; } .tmbig .hk { font-size: .62rem; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; color: var(--muted); }
  .tmwk { margin-top: 8px; } .tmback1 { align-self: flex-start; }
  .home .htune { border-top: 3px solid var(--navy); }
  .home .htctl { display: flex; gap: 10px 14px; flex-wrap: wrap; align-items: center; font-size: .8rem; margin: 4px 0 8px; }
  .home .htctl label { display: inline-flex; gap: 6px; align-items: center; } .home .htctl input[type=number] { padding: 4px 6px; }
  .home .htsl input[type=range] { width: 260px; accent-color: var(--navy); } .home .htsl b { font-size: 1.1rem; color: var(--navy); min-width: 3.2em; }`;

  let ui = { store: null, day: 0, open: new Set() }, renderSeq = 0;   // open = District Manager groups unfolded in the Stores table
  // stores with sales history that this person may see: everyone below an all-stores role sees only their own
  function myStoreSet() {
    const S = typeof SESSION !== "undefined" ? SESSION : null;
    if (!S || S.scope === "all" || !S.stores) return null;
    const ok = new Set([...S.stores].map(String)), al = (typeof config !== "undefined" && config && config.storeAliases) || {};
    Object.entries(al).forEach(([k, v]) => { if (ok.has(String(v).replace(/\D/g, "").replace(/^0+/, ""))) { ok.add(String(k)); ok.add(String(k).replace(/\D/g, "").replace(/^0+/, "")); } });
    return ok;
  }
  function visibleStores() { const mine = myStoreSet(); return Object.keys(SIDX()).filter(n => ((((INDEX || {}).hourly || {}).stores || {})[n]) && (!mine || mine.has(n))); }

  function chart(p, dayIdx) {
    const f = p.days[dayIdx], hrs = hourly(f), st = f.closed ? HOURS.map(() => 0) : staffPlan(p.num, f.iso, hrs);
    const live = HOURS.map((h, i) => hrs[h] > 1 || st[i]); let a = live.indexOf(true), b = live.lastIndexOf(true); if (a < 0) { a = 0; b = 23; }
    const idx = HOURS.slice(a, b + 1), W = 680, H = 190, L = 34, R = 26, T = 10, B = 22, n = idx.length, bw = (W - L - R) / n;
    const maxS = Math.max(50, ...idx.map(h => hrs[h])) * 1.1, maxP = Math.max(4, ...st) + 1;
    const y = v => T + (H - T - B) * (1 - v / maxS), yp = v => T + (H - T - B) * (1 - v / maxP);
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Forecast sales and suggested people by hour">`;
    for (let g = 0; g <= 3; g++) { const v = maxS * g / 3, yy = y(v); s += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" stroke="var(--line)"/><text class="hax" x="${L - 4}" y="${yy + 3}" text-anchor="end">${usdK(v)}</text>`; }
    idx.forEach((h, i) => { const x = L + i * bw, v = hrs[h]; s += `<rect x="${x + 2}" y="${y(v)}" width="${bw - 4}" height="${Math.max(0, H - B - y(v))}" rx="3" fill="#c7cdf5"><title>${hlab(h)}: ${usd(v)} forecast · ${st[HOURS.indexOf(h)]} people suggested</title></rect>`; if (i % (n > 16 ? 2 : 1) === 0) s += `<text class="hax" x="${x + bw / 2}" y="${H - 6}" text-anchor="middle">${hlab(h)}</text>`; });
    let path = ""; idx.forEach((h, i) => { const v = st[HOURS.indexOf(h)], x0 = L + i * bw, x1 = x0 + bw; path += (i ? "L" : "M") + x0 + "," + yp(v) + "L" + x1 + "," + yp(v); });
    s += `<path d="${path}" fill="none" stroke="var(--navy)" stroke-width="2.2"/>`;
    idx.forEach((h, i) => { const v = st[HOURS.indexOf(h)]; if (v) s += `<text x="${L + i * bw + bw / 2}" y="${yp(v) - 4}" text-anchor="middle" style="font-size:10px;font-weight:800;fill:var(--navy)">${v}</text>`; });
    s += `</svg>`;
    return s;
  }
  function hourTable(p, dayIdx) {
    const f = p.days[dayIdx], hrs = hourly(f), st = f.closed ? HOURS.map(() => 0) : staffPlan(p.num, f.iso, hrs);
    const live = HOURS.map((h, i) => hrs[h] > 1 || st[i]); const a = live.indexOf(true), b = live.lastIndexOf(true); if (a < 0) return "";
    const idx = HOURS.slice(a, b + 1);
    return `<div class="htbl"><table class="hhtab"><tr><th></th>${idx.map(h => `<th>${hlab(h)}</th>`).join("")}</tr>
      <tr><td>Sales</td>${idx.map(h => `<td>${usdK(hrs[h])}</td>`).join("")}</tr>
      <tr><td>People</td>${idx.map(h => `<td><b>${st[HOURS.indexOf(h)]}</b></td>`).join("")}</tr></table></div>`;
  }
  const SPIKES = 3, LAB_ENOUGH = 28;   // one busy day isn't an alert, and neither is labor on fewer than 4 weeks of days
  const labSpan = L => `${dlab(L.from, { month: "short", day: "numeric" })} – ${dlab(L.to, { month: "short", day: "numeric" })}`;
  function alertsFor(p) {
    const A = [];
    p.days.forEach((f, i) => {
      if (f.closed) A.push({ c: "ok", i, hol: 1, t: `<b>${dlab(f.iso)}: likely closed</b> (${esc(f.method)}).` });
      else if (f.holiday) A.push({ c: "up", i, hol: 1, t: `<b>${dlab(f.iso)} is ${esc(f.holiday)}.</b> Forecast ${usd(f.total)}, based on the same holiday last year.` });
      else if (f.A && f.typical && f.total / f.typical - 1 >= 0.12) A.push({ c: "up", i, t: `<b>${dlab(f.iso)} looks busy:</b> ${usd(f.total)} forecast, ${pctS(f.total / f.typical - 1)} vs a normal ${DOWS[dowOf(f.iso)]}. Consider an extra person at the peak.` });
      else if (f.A && f.typical && f.total / f.typical - 1 <= -0.15) A.push({ c: "bad", slow: 1, i, t: `<b>${dlab(f.iso)} looks slow:</b> ${usd(f.total)} forecast, ${pctS(f.total / f.typical - 1)} vs a normal ${DOWS[dowOf(f.iso)]}.` });
    });
    if (p.spikes.length >= SPIKES) A.push({ c: "up", t: `<b class="tmtip" tabindex="0" data-tip="If these were promos or events, tell your District Manager.\nThen the forecast can plan for the next one.">Sales ran 20% or more over what was expected on ${p.spikes.length} days in the last 6 weeks:</b> ${p.spikes.slice(0, 5).map(s => `${dlab(s.iso)} ${pctS(s.up)}`).join(", ")}${p.spikes.length > 5 ? ` and ${p.spikes.length - 5} more` : ""}.` });
    if (p.lab && p.lab.n >= LAB_ENOUGH) {
      const L = p.lab;
      if (L.over.length) A.push({ c: "bad", lab: 1, t: `<b>Usually heavier than the guide in ${L.over.length} hour${L.over.length === 1 ? "" : "s"} of the day</b> (${L.over.slice(0, 4).map(o => `${hlab(o.h)} ${o.act.toFixed(1)} on vs ${o.sug.toFixed(1)}`).join(", ")}). An average day, ${labSpan(L)}: ${nf0.format(L.hours)} hours worked vs ${nf0.format(L.sugHours)} suggested for ${usd(L.sales)} in sales.` });
      if (L.under.length) A.push({ c: "up", lab: 1, t: `<b>Usually lighter than the guide in ${L.under.length} hour${L.under.length === 1 ? "" : "s"} of the day</b> (${L.under.slice(0, 4).map(o => `${hlab(o.h)} ${o.act.toFixed(1)} on vs ${o.sug.toFixed(1)}`).join(", ")}). An average day, ${labSpan(L)}. Check speed of service at those hours.` });
      if (!L.over.length && !L.under.length) A.push({ c: "ok", lab: 1, t: `<b>Staffing usually matches the guide.</b> An average day, ${labSpan(L)}: ${nf0.format(L.hours)} hours worked vs ${nf0.format(L.sugHours)} suggested.` });
    }
    if (p.ot && p.ot.length) A.push({ c: p.ot.some(e => e.hours >= 40) ? "bad" : "up", lab: 1, t: `<b>Overtime watch (payroll week from Monday, ${dlab(p.ot.weekStart, { month: "short", day: "numeric" })}, punches through ${dlab(p.ot.through, { month: "short", day: "numeric" })}):</b> ${p.ot.slice(0, 5).map(e => `${esc(e.name)} ${e.hours.toFixed(1)} h`).join(", ")}${p.ot.length > 5 ? ` and ${p.ot.length - 5} more` : ""}.` });
    return A;
  }
  // People the store needs this week, from the week's suggested hours. Managers on the clock per open
  // hour come from punches (company average; 1.5 until punches are loaded); the GM and AGM cover their usual hours,
  // shift managers the rest; crew cover the remaining hours. Hours per person come from the store's
  // punches, else 35 per shift manager and 25 per crew member.
  let rosterCache = { at: 0, rows: null };
  function rosterRow(num) {
    const SM = root.LeadMiStaffing; if (!SM || !SM.compute || !root.LM) return null;
    if (!rosterCache.rows || Date.now() - rosterCache.at > 60e3) { try { rosterCache = { at: Date.now(), rows: SM.compute(root.LM).rows }; } catch (e) { rosterCache = { at: Date.now(), rows: [] }; } }
    return rosterCache.rows.find(r => r.num === num) || null;
  }
  // Who the store has now, exactly as Bench Plan counts them (a floater counts by their share of hours at each store), so
  // Tune's "Has now" and Bench Plan agree. Rebuilt only when the punches or people change.
  let benchC = { key: "", by: null };
  function benchHave(num) {
    const SM = root.LeadMiStaffing, LMx = root.LM; if (!SM || !SM.benchModel || !LMx || !LMx.ready) return null;
    const P = LMx.punches || [], key = [LMx.ready, P.length, P.length ? P[0].date + P[P.length - 1].date : "", Object.keys(LMx.people || {}).length, Object.keys(SIDX()).length].join("|");
    if (benchC.key !== key) { benchC = { key, by: {} }; try { (SM.benchModel(LMx).stores || []).forEach(s => { benchC.by[s.num] = { crew: s.have.team, shift: s.have.shift, gm: s.gm.length, agm: s.agm.length }; }); } catch (e) { benchC.by = {}; } }
    return benchC.by[num] || null;
  }
  // who the store has now from the punch roster (labor.js), when the roster tab hasn't been built: shift = hourly managers, crew = other hourly
  function haveFrom(num) {
    const P = (root.LM || {}).people; if (!P) return null; let crew = 0, shift = 0;
    Object.values(P).forEach(p => { if (p.store !== num || (p.status && !/^(active|check)$/.test(p.status))) return; const r = p.payRole || p.role || "";
      if (/salary/i.test(r)) return; if (/hr|hourly/i.test(r) && /mg|man/i.test(r)) shift++; else crew++; });
    return crew + shift ? { crew, shift } : null;
  }
  /* People needed for a week: BK's roster rule of thumb.
     Team members: one for every $1,200 of the week's sales at a store under $1.2M a year, one for every $1,500 at
     $1.5M or more, sliding evenly in between (so no store jumps at a line). Team Exp moves that count by the Team Exp
     slider's percentage for each year the store's crew is newer than the company average (fewer when more experienced),
     capped at 30%. Shift managers: 2 under $1.5M a year, 3 from $1.5M, plus 1 for a store open 24 hours.
     A year of sales = the last 52 weeks loaded; with less history, the weeks there are scaled up to a year (and said so).
     AGMs count as team members (staffing.js, have.team). The GM isn't counted: the store has one either way. Hours (SPMH and the sliders) don't change this. */
  const LOW = 1.2e6, HIGH = 1.5e6, DIV_LOW = 1200, DIV_HIGH = 1500;
  function yearSales(S, asOf) {
    if (!S || !asOf) return null;
    const memo = S._year || (S._year = new Map()); if (memo.has(asOf)) return memo.get(asOf);
    let t = 0, n = 0;
    for (let i = 0; i < 364; i++) { const x = tot(S, addDays(asOf, -i)); if (x) { t += x; n++; } }
    const r = n >= 28 ? { v: n >= 350 ? t : t * 364 / n, days: n, full: n >= 350 } : null;
    memo.set(asOf, r); return r;
  }
  function perTM(A, G) {   // sales per team member: BK's $1,200 under $1.2M a year, $1,500 from $1.5M; Tune can move both (small stores stay at 80%)
    const hi = +((G || {}).perTM) > 0 ? +G.perTM : DIV_HIGH, lo = hi * DIV_LOW / DIV_HIGH;
    return A < LOW ? lo : A >= HIGH ? hi : lo + (hi - lo) * (A - LOW) / (HIGH - LOW);
  }
  // A store's people count, the same on every screen: the average week (last 6 full weeks), never this week's forecast.
  // Falls back to this week only when there's no full week of sales yet, and says so (N.thisWeek).
  function avgNeed(p) {
    if (!p || p.none) return null; const G = guideFor(p.num); let A = null;
    try { A = avgWeek(p, G, mondayOf(p.today)); } catch (e) { A = null; }
    if (A) return weekNeed({ num: p.num, week: A.D, S: p.S, asOf: p.asOf, G, avg: A });
    const N = p.week ? weekNeed(p) : null; if (N) N.thisWeek = true; return N;
  }
  function weekNeed(p) {
    const hours = p.week.reduce((a, x) => a + (x.hours || 0), 0), open = p.week.reduce((a, x) => a + (x.open || 0), 0);
    const sales = p.week.reduce((a, x) => a + (+(x.val != null ? x.val : x.sales) || 0), 0);
    if (!(sales > 0)) return null;
    const Y = yearSales(p.S, p.asOf), A = Y ? Y.v : sales * 52;
    const G = withExp(p.G || guideFor(p.num)), div = perTM(A, G), base = sales / div, d = (+G.expPct || 0) / 100 * (+((G._exp || {})[p.num]) || 0), te = Math.max(-0.3, Math.min(0.3, d));
    const open24 = !!(findmiStore(p.num) || {}).open24, shift = (A >= HIGH ? 3 : 2) + (open24 ? 1 : 0), crew = Math.max(0, Math.round(base * (1 + te)));
    const R = p.goal ? null : rosterRow(p.num), E = crewExp(G.expW), es = E && E.by[p.num], bh = p.goal ? null : benchHave(p.num), hf = bh || R || p.goal ? null : haveFrom(p.num);
    const sp = hours ? spmhNeed(hours, open, R, spmhFor(G, p.num), G, p.num) : null;
    if (sp) Object.assign(sp, { sales, min: +G.min || DEFAULT_GUIDE.min, avgW: p.avg ? { from: p.avg.per.from, to: p.avg.per.to, n: p.avg.n } : null,
      parts: p.avg ? { raw: p.avg.raw, exp: p.avg.exp, newh: p.avg.newh, floor: p.avg.floorTop, fixed: p.avg.fixed, rush: p.avg.rush, salesPct: +G.expPct || +G.newPct || +G.salesPct ? +G.salesPct || 0 : 0,
        expYrs: es && es.n ? es.avg : null, coYrs: E ? E.avg : null } : null });
    return { mix: mixOf(G.mix), sp, hours, open, sales, year: A, expYrs: es && es.n ? es.avg : null, coYrs: E ? E.avg : null, expPct: +G.expPct || 0, yearFull: Y ? Y.full : false, yearDays: Y ? Y.days : 0, div, base, te, expOn: !!+G.expPct && !!G._exp && G._exp[p.num] != null, open24, shift, crew,
             have: bh || (R ? { crew: R.crew.length + R.agm.length, shift: R.shift.length, gm: R.gm.length, agm: R.agm.length } : hf) };
  }
  /* The other way to count people, from hours: the week's suggested hours (sales ÷ the SPMH target, with the tuner's
     other settings, Team Exp included) turned into people. Managers on the clock per open hour, and hours a week per
     shift manager and per crew member, come from the store's punches when the roster is built, else 1.5, 35 and 25.
     The GM and AGM cover about 45 hours each, so shift managers fill the rest of the manager hours. */
  // The one count the app uses, everywhere and for everyone: the two counts blended by the store's saved mix
  // (0 = all weekly sales, what the app always used; 100 = all hours). way "sales" or "hours" asks for one count on its own.
  function peopleBy(N, way) {
    if (!N) return null; const Q = N.sp, m = way === "sales" ? 0 : way === "hours" ? 100 : Math.max(0, Math.min(100, +N.mix || 0));
    if (!Q || m === 0) return { crew: N.crew, shift: N.shift, why: needWhy(N), label: "by weekly sales", way: "sales", mix: 0 };
    if (m === 100) return { crew: Q.crew, shift: Q.shift, why: spmhWhy(Q), label: "by Sales by Man Hour", way: "hours", mix: 100 };
    const f = m / 100, crew = Math.round(N.crew * (1 - f) + Q.crew * f), shift = Math.round(N.shift * (1 - f) + Q.shift * f);
    return { crew, shift, label: mixLabel(m), way: "mix", mix: m,
      why: [`Goal: ${crew} team members and ${shift} shift managers. (AGMs count as team members. GM not counted)`, `LeadMi blends its two counts: ${mixLabel(m)}.`,
        `Team members: ${N.crew} by weekly sales, ${Q.crew} by Sales by Man Hour, so ${crew}.`, `Shift managers: ${N.shift} by weekly sales, ${Q.shift} by Sales by Man Hour, so ${shift}.`].join("\n") };
  }
  const mixOf = v => v == null || v === "" || isNaN(+v) ? 100 : Math.max(0, Math.min(100, +v));
  // A count shown against who the store has now: "+10", "−2", or "Full" (absolute when there's no roster to compare)
  // whole people: a floater split across stores makes "has" fractional; a gap rounds like Bench Plan does (exactly half isn't a hire)
  const whole = v => Math.sign(v) * Math.floor(Math.abs(v) + 0.4999) || 0, gapOf = (goal, have) => whole(goal - have), hasN = v => v == null ? v : Math.round(v * 10) / 10;
  const vsHave = (n, hv) => { if (n == null) return "–"; if (hv == null) return String(n); const d = gapOf(n, hv); return d === 0 ? "Full" : d > 0 ? `+${d}` : `−${-d}`; };
  const vsHaveT = (n, hv) => { const t = vsHave(n, hv); return /^\+/.test(t) ? toned("bad", t) : t; };   // short is red everywhere
  const needLine = (crew, shift, hv) => `Needs ${crew + shift}: ${crew} team member${crew === 1 ? "" : "s"} and ${shift} shift manager${shift === 1 ? "" : "s"}.${hv == null ? "" : ` Has ${hasN(hv)}.`}`;
  const mixLabel = m => m <= 0 ? "all weekly sales" : m >= 100 ? "all Sales by Man Hour" : `${100 - m}% weekly sales, ${m}% Sales by Man Hour`;
  /* Hours a week per person, from punches: the last 6 full weeks (Mon–Sun) of punches loaded, per role (Crew, Mgmt Hrly).
     A person's first week (when they started inside the punch history) and last week (when they stopped) are left out,
     since a part week would pull the average down. Kept per store and for every store of the same brand. */
  const PH_WEEKS = 6, PH_MIN = 12;   // fewer than 12 person-weeks at a store: too few to trust
  let PH = { key: "", v: null };
  function punchHours() {
    const P = (root.LM && root.LM.punches) || [], key = P.length + "|" + (P.length ? P[0].date + P[P.length - 1].date : "");
    if (PH.key === key) return PH.v;
    let lo = "9999", hi = ""; const first = {}, last = {};
    P.forEach(p => { if (!p.date || !p.empId) return; if (p.date < lo) lo = p.date; if (p.date > hi) hi = p.date;
      if (!first[p.empId] || p.date < first[p.empId]) first[p.empId] = p.date; if (!last[p.empId] || p.date > last[p.empId]) last[p.empId] = p.date; });
    if (!hi) { PH = { key, v: null }; return null; }
    const to = dowOf(hi) === 0 ? hi : addDays(mondayOf(hi), -1), from = addDays(mondayOf(to), -7 * (PH_WEEKS - 1)), ew = {};
    P.forEach(p => { if (p.date < from || p.date > to || (p.role !== "Crew" && p.role !== "Mgmt Hrly")) return;
      const wk = mondayOf(p.date), k = p.empId + "|" + wk, e = ew[k] || (ew[k] = { store: p.store, role: p.role === "Crew" ? "crew" : "shift", h: 0, wk, emp: p.empId }); e.h += +p.hours || 0; });
    const by = {}, br = {}, add = (o, k, role, h) => { const x = o[k] || (o[k] = { crew: { h: 0, n: 0 }, shift: { h: 0, n: 0 } }); x[role].h += h; x[role].n++; };
    Object.values(ew).forEach(e => {
      if (first[e.emp] > lo && mondayOf(first[e.emp]) === e.wk) return;        // started that week
      if (last[e.emp] < addDays(hi, -7) && mondayOf(last[e.emp]) === e.wk) return;  // stopped that week
      add(by, e.store, e.role, e.h); add(br, (SIDX()[e.store] || {}).brand || "bk", e.role, e.h); });
    PH = { key, v: { from, to, by, br } }; saveHoursCo(); return PH.v;
  }
  // { crew, shift } average hours a week, for the store and for its brand; n = person-weeks behind each
  function hoursPer(num) {
    const V = punchHours(); if (!V) return null;
    const bk = (SIDX()[num] || {}).brand || "bk", sv = !fullView() && HOURS_CO && HOURS_CO.br ? HOURS_CO.br[bk] : null;
    const avg = x => x && x.n ? { v: x.h / x.n, n: x.n } : null, s = V.by[num], b = sv || V.br[bk];
    return { from: V.from, to: V.to, store: { crew: avg(s && s.crew), shift: avg(s && s.shift) }, co: { crew: avg(b && b.crew), shift: avg(b && b.shift) } };
  }
  // The store's punch history (managers per open hour, salaried hours), straight from Bench Plan's punch summary. Read
  // directly, not through the roster: building the roster asks LMPeopleGoal for goals, which counts people, which would build the roster.
  function histOf(num) {
    const SM = root.LeadMiStaffing; if (num == null || !SM || !SM.history || !root.LM) return null;
    let h = null; try { h = SM.history(root.LM)[num] || null; } catch (e) { return null; }
    // managers per open hour is a company number: someone who sees only some stores uses the one an all-stores admin saved
    if (h && !fullView() && HOURS_CO && +HOURS_CO.ratio > 0 && h.ratio !== +HOURS_CO.ratio) h = Object.assign({}, h, { ratio: +HOURS_CO.ratio });
    return h;
  }
  /* Company hours a week per person (by brand) and managers per open hour, the same whoever looks. Only a browser that
     loaded every store's punches knows them: an all-stores admin's saves them to config/hours_avg (averages only: no
     names, no pay), and everyone limited to some stores uses that, so a DM's goals match an admin's. */
  let HOURS_CO = null, hoursSig = null, hoursLoading = null;
  function loadHoursCo() {
    if (HOURS_CO || fullView() || !fsOK()) return Promise.resolve();
    return hoursLoading || (hoursLoading = FS.getDoc(FS.doc(FS.db, "config", "hours_avg")).then(d => { HOURS_CO = d.exists() ? d.data() : {}; }).catch(() => { HOURS_CO = {}; })
      .then(() => { PH.key = ""; root.dispatchEvent(new Event("leadmi-goals")); }));
  }
  // Company averages by day and night (shifts.js): this browser's own when it loaded every store, else the saved ones
  root.LMShiftCo = () => fullView() ? root.LMShift.mine() : (HOURS_CO && HOURS_CO.sh) || null;
  function saveHoursCo() {
    const S = typeof SESSION !== "undefined" ? SESSION : null, V = PH.v;
    if (!fullView() || !V || !S || S.role !== "admin" || S._sim || (typeof adminStores === "function" && adminStores()) || !fsOK()) return;
    let ratio = 0; try { const H = root.LeadMiStaffing && LeadMiStaffing.history(root.LM); ratio = +((Object.values(H || {})[0] || {}).ratio) || 0; } catch (e) {}
    const r1 = x => Math.round(x * 10) / 10, br = {};
    Object.entries(V.br).forEach(([b, x]) => { br[b] = { crew: { h: r1(x.crew.h), n: x.crew.n }, shift: { h: r1(x.shift.h), n: x.shift.n } }; });
    if (!Object.keys(br).length) return;
    const sh = (root.LMShift && root.LMShift.mine()) || null, doc = { br, ratio, from: V.from, to: V.to, sh }, sig = JSON.stringify(doc);   // sh: the averages by day and night (shifts.js) if (sig === hoursSig) return; hoursSig = sig;
    FS.getDoc(FS.doc(FS.db, "config", "hours_avg")).then(d => {
      const o = d.exists() ? d.data() : null; if (o && JSON.stringify({ br: o.br, ratio: o.ratio, from: o.from, to: o.to, sh: o.sh || null }) === sig) return;
      return FS.setDoc(FS.doc(FS.db, "config", "hours_avg"), Object.assign(doc, { at: Date.now() }));
    }).catch(e => console.warn("hours average", e));
  }
  function spmhNeed(hours, open, R, spmh, G, num) {
    const H = histOf(num), g = G || {}, P = num != null ? hoursPer(num) : null;
    // hours per person: the Tune slider if set, else every store of the brand (a short-staffed store's own long weeks would hide its shortage)
    const pick = role => +((P && P.co[role]) || {}).v || 0, own = role => P && P.store[role] && P.store[role].n >= PH_MIN ? P.store[role].v : null;
    const avgCrew = +g.crewHrs > 0 ? +g.crewHrs : pick("crew") || 25, avgShift = pick("shift") || 35, ratio = +g.mgrRatio > 0 ? +g.mgrRatio : (H && H.ratio) || 1.5;
    // GM and AGM hours: LMClock (clockin.js) gives each one's punched hours for the latest full week, or 50 for a GM who
    // doesn't clock in (assumed). Labor Variance, and so sales per hour, holds every punched hour, salaried too, so the
    // managers' punched hours come out of this week's hours; a GM's assumed 50 was never in there, so it doesn't.
    const C = root.LMClock && root.LMClock.store ? (() => { try { return root.LMClock.store(num); } catch (e) { return null; } })() : null, useC = !!(C && !C.noData);
    const sumH = (a, f) => (a || []).reduce((t, x) => t + (f ? f(x) : +x.h || 0), 0), gmA = useC ? sumH(C.gm, x => x.assumed ? +x.h || 0 : 0) : 0;
    const sal = useC ? sumH(C.gm) + sumH(C.agm) : H && H.sal ? H.sal : (R ? R.gm.length + R.agm.length : 2) * 45, mgr = Math.min(hours + gmA, open * ratio), crewH = Math.max(0, hours - (mgr - gmA));
    return { hours, open, spmh, ratio, avgShift, avgCrew, sal, mgr, crewH, shift: Math.max(0, Math.round((mgr - sal) / avgShift)), crew: Math.round(crewH / avgCrew),
             punches: !!pick("crew"), ownCrew: own("crew"), ownShift: own("shift"), ownN: P && P.store.crew ? P.store.crew.n : 0, pFrom: P && P.from, pTo: P && P.to,
             salFromPunches: useC || !!(H && H.sal), gmA, gmAsk: useC ? (C.gm || []).filter(x => x.assumed).length : 0, ratioFromPunches: !!(H && H.ratio), setCrew: +g.crewHrs > 0, setRatio: +g.mgrRatio > 0 };
  }
  // Labor hours, one step at a time: sales ÷ $ per hour, then each Tune setting that moves it, so the sum adds up on screen
  function hoursSteps(Q) {
    const X = Q.parts, h = v => nf0.format(Math.abs(v)), sg = v => v < 0 ? "−" : "+", st = [];
    st.push(`Labor hours: $${nf0.format(Q.sales)}${X.salesPct ? ` with the ${X.salesPct > 0 ? "+" : ""}${X.salesPct}% sales outlook` : ""} ÷ ${usd(Q.spmh)} per hour = ${nf0.format(X.raw)} hours.`);
    if (Math.round(X.exp)) st.push(`Team Exp ${sg(X.exp)}${h(X.exp)}: ${X.expYrs != null && X.coYrs != null ? `the crew averages ${expLabel(X.expYrs)}, the company ${expLabel(X.coYrs)}, so ${X.exp < 0 ? "fewer" : "more"} hours` : "set in Tune"}.`);
    if (Math.round(X.newh)) st.push(`New hires ${sg(X.newh)}${h(X.newh)}: ${X.newh > 0 ? "more" : "fewer"} people under 90 days than the company.`);
    if (Math.round(X.floor)) st.push(`Minimum people +${h(X.floor)}: never fewer than ${Q.min || 2} people each open hour.`);
    if (Math.round(X.fixed)) st.push(`Fixed hours +${h(X.fixed)}.`);
    if (Math.round(X.rush)) st.push(`Rush help +${h(X.rush)}.`);
    if (st.length > 1) st.push(`= ${nf0.format(Q.hours)} labor hours for the week.`);
    return st.join("\n");
  }
  function spmhWhy(Q) {
    return [`Goal: ${Q.crew} team members and ${Q.shift} shift managers. (AGMs count as team members. GM not counted)`,
      Q.avgW ? `Average week: $${nf0.format(Q.sales)} in sales, from the ${Q.avgW.n} full week${Q.avgW.n === 1 ? "" : "s"} ${dlab(Q.avgW.from, { month: "short", day: "numeric" })} – ${dlab(Q.avgW.to, { month: "short", day: "numeric" })}.` : "",
      Q.parts ? hoursSteps(Q) : `This week needs ${nf0.format(Q.hours)} labor hours: sales ÷ ${usd(Q.spmh)} per hour, plus the other Tune settings.`,
      `Salaried managers first: the GM and AGM work about ${nf0.format(Q.sal)} hours a week${Q.gmAsk ? ` (the GM doesn't clock in, so counted as ${nf0.format(Q.gmA)})` : Q.salFromPunches ? ", from their punches" : " (a guess until punches load)"}.`,
      `Hourly people fill the rest. A manager is needed on the clock ${Q.ratio} per open hour${Q.setRatio ? " (set in Tune)" : Q.ratioFromPunches ? " (the company average from punches)" : ""}, so ${nf0.format(Q.open)} open hours need ${nf0.format(Q.mgr)} manager hours. The salaried hours cover ${nf0.format(Math.min(Q.sal, Q.mgr))}; shift managers cover the other ${nf0.format(Math.max(0, Q.mgr - Q.sal))} ÷ ${nf1(Q.avgShift)} hours each = ${Q.shift} shift managers.`,
      Q.gmA ? `Team members cover what's left: ${nf0.format(Q.hours)} hours less ${nf0.format(Q.mgr - Q.gmA)} punched manager hours leaves ${nf0.format(Q.crewH)} ÷ ${nf1(Q.avgCrew)} hours each = ${Q.crew} team members. (The assumed GM hours aren't in sales per hour.)` : `Team members cover what's left: ${nf0.format(Q.crewH)} hours ÷ ${nf1(Q.avgCrew)} hours each = ${Q.crew} team members.`,
      Q.setCrew ? `${nf1(Q.avgCrew)} hours per team member is set in Tune.` : Q.punches ? `Hours per person: what team members and shift managers at every store worked a week, ${dlab(Q.pFrom, { month: "short", day: "numeric" })} – ${dlab(Q.pTo, { month: "short", day: "numeric" })}.` : "No punches loaded: using 25 and 35 hours a week until they are.",
      Q.ownCrew != null ? `This store's own team members work ${nf1(Q.ownCrew)} hours a week${Q.ownShift != null ? `, shift managers ${nf1(Q.ownShift)}` : ""}.` : Q.punches ? "Too few punches at this store to show its own hours." : "",
      Q.setRatio || Q.ratioFromPunches ? "" : "1.5 managers per open hour is a guess until punches load."].filter(Boolean).join("\n");
  }
  const attr = t => esc(t).replace(/"/g, "&quot;");
  const toLookAt = a => a.c !== "ok" && !a.hol && !a.slow;   // what the "heads up" counts count: a holiday or a slow day is news, not a problem to fix
  // vs BK Ideal and vs last year are colored by LMTone (org.js), the same everywhere
  const idealPct = (v, t, after) => v == null ? "" : `<span class="pill ${LMTone.ideal(v)}" data-rank="ideal"${t ? ` tabindex="0" data-tip="${attr(t)}"` : ""}>${pctS(v)}${after || ""}</span>`;
  const lyPct = (v, t, after) => v == null ? "" : `<span class="pill ${LMTone.ly(v)}"${t ? ` tabindex="0" data-tip="${attr(t)}"` : ""}>${pctS(v)}${after || ""}</span>`;
  const toned = (cls, t) => `<b class="c-${cls || "na"}">${t}</b>`;
  function needWhy(N) {   // the working, one plain point a line (shown on hover or tap)
    const M = v => "$" + (v / 1e6).toFixed(2) + "M", L = [`Goal: ${N.crew} team members and ${N.shift} shift managers. (AGMs count as team members. GM not counted)`];
    L.push(`This store sells about ${M(N.year)} a year, so plan 1 team member for every ${usd(N.div)} of weekly sales.`);
    if (N.year > LOW && N.year < HIGH) L.push(`Stores between $1.2M and $1.5M slide from $1,200 to $1,500; this one lands on ${usd(N.div)}.`);
    L.push(`${usd(N.sales)} a week ÷ ${usd(N.div)} = ${nf1(N.base)} team members.`);
    if (N.expYrs != null && N.coYrs != null && N.expPct) {
      const d = N.coYrs - N.expYrs, pc = Math.round(Math.abs(N.te) * 100);
      L.push(Math.abs(d) < 0.1 || !pc ? `Team Exp matches the company (${expLabel(N.expYrs)}), so no change.` : d > 0 ? `This crew is ${expLabel(d)} newer than the company (${expLabel(N.expYrs)} vs ${expLabel(N.coYrs)}), so add ${pc}%: ${N.crew}.` : `This crew is ${expLabel(-d)} more experienced than the company (${expLabel(N.expYrs)} vs ${expLabel(N.coYrs)}), so take off ${pc}%: ${N.crew}.`);
    } else if (N.expYrs == null) L.push("No start dates for this crew, so Team Exp makes no change.");
    L.push(`${N.shift} shift managers, because sales are ${N.year >= HIGH ? "$1.5M a year or more" : "under $1.5M a year"}${N.open24 ? ` (${N.shift - 1}) and the store is open 24 hours (+1)` : ""}.`);
    if (!N.yearFull) L.push(N.yearDays ? `Yearly sales come from ${Math.round(N.yearDays / 7)} weeks, scaled up to a year.` : "No sales history yet, so the year is this week × 52.");
    return L.join("\n");
  }
  // "You should have 2 more shift managers. (Have 2, goal 4)": one line per role, for the top of a tip
  function gapLines(goal, have) {
    if (!have) return [];
    const one = (n, a, b) => n === 1 ? a : b, L = [];
    [["shift", "shift manager", "shift managers"], ["crew", "team member", "team members"]].forEach(([k, a, b]) => { const g = goal[k], h = hasN(have[k]), d = gapOf(g, have[k]);
      L.push(d > 0 ? `You should have ${d} more ${one(d, a, b)}. (Have ${h}, goal ${g})` : d < 0 ? `You have ${-d} extra ${one(-d, a, b)}. (Have ${h}, goal ${g})` : `${b[0].toUpperCase() + b.slice(1)} are right on goal. (Have ${h}, goal ${g})`); });
    return L;
  }
  const tipFor = (N, M) => gapLines(M, N.have).concat(N.have ? [""] : [], [M.why]).join("\n");   // what to do first, then the math
  // plain verdict a manager can act on: who's short, who's fine
  function verdict(N0) {
    if (!N0) return null; const N = Object.assign({}, N0, peopleBy(N0));
    const hv = N.have, plural = (n, a, b) => n === 1 ? a : b;
    if (!hv) return { cls: "", head: `Plan for ${N.crew} crew and ${N.shift} shift ${plural(N.shift, "manager", "managers")}`, sub: "No roster loaded for this store yet, so there's nothing to compare.", items: [] };
    const items = [];
    if (hv.gm === 0) items.push({ c: "bad", t: "No GM on the roster" });
    const gs = gapOf(N.shift, hv.shift), gc = gapOf(N.crew, hv.crew);
    if (gs > 0) items.push({ c: "bad", t: `Short ${gs} shift ${plural(gs, "manager", "managers")}` });
    if (gc > 0) items.push({ c: "bad", t: `Short ${gc} team member${gc === 1 ? "" : "s"}` });
    const ok = [];
    if (gs <= 0) ok.push("shift managers");
    if (gc <= 0) ok.push("team members");
    const short = items.length;
    const head = short ? items.map(x => x.t).join(" · ") : "Fully staffed";
    const sub = ok.length ? `${ok.join(" and ").replace(/^./, c => c.toUpperCase())} ${ok.length > 1 ? "are" : "is"} covered.` : "";
    return { cls: short ? "bad" : "ok", head, sub, short };
  }
  // plain verdict on an average week of the BK Labor Variance report
  function idealVerdict(w) {
    const pct = w.pct, h = Math.abs(Math.round(w.dh)), d = Math.abs(w.dd);
    const cls = LMTone.ideal(pct), p = Math.round(pct * 100), lean = cls === "bad" && p < 0;   // lean = red for too few hours
    let head, sub;
    if (p > 3) { head = `Over BK Ideal by ${nf0.format(h)} hrs a week`; sub = `About ${usd(d)} a week more labor than BK's standard for the sales you did (${pctS(pct)}).`; }
    else if (p < -3) { head = `Under BK Ideal by ${nf0.format(h)} hrs a week`; sub = `About ${usd(d)} a week less labor than BK's standard (${pctS(pct)}).${lean ? " That's short on hours: check speed of service, that each shift was covered, and that everyone clocks in at this store." : ""}`; }
    else { head = "On BK Ideal"; sub = `Within ${Math.abs(p)}% of BK's standard for the sales you did.`; }
    const sch = ` (Schedule ${pctS(w.schPct)} vs Ideal)`;
    const why = w.vsSch == null ? "" : Math.abs(w.vsSch) < 0.03 ? `${cls === "bad" ? "Fix the schedule: " : ""}the store worked to its schedule.${sch}`
      : w.vsSch < 0 ? `The store worked ${Math.round(-w.vsSch * 100)}% fewer hours than it scheduled.${sch}`
      : lean ? `Schedule more hours: the store worked ${Math.round(w.vsSch * 100)}% more than it scheduled and still ran short.${sch}`
      : `Hold shifts to the schedule: the store worked ${Math.round(w.vsSch * 100)}% more hours than it scheduled.${sch}`;
    return { cls, head, sub, why };
  }
  function idealCard(p) {
    const L = p.lv; if (!L || !L.last) return "";
    const w = L.last, G = L.long, V = G && idealVerdict(G), acc = projAccuracy(p), rng = x => `${dlab(x.from, { month: "short", day: "numeric" })} – ${dlab(x.to, { month: "short", day: "numeric" })}`;
    return `<div class="hcard hideal"><h3>Labor vs BK Ideal<span class="hr">${G ? `average of ${G.n} weeks · ${rng(G)}` : ""}</span></h3>
      ${!V ? `<div class="hnote">Fewer than ${LV_ENOUGH} full weeks loaded, too few to judge.</div>` : `<div class="hverdict ${V.cls}"><div class="hvh">${esc(V.head)}</div><div class="hvs">${V.why ? `<span class="tmtip" tabindex="0" data-tip="${attr(V.why)}">${esc(V.sub)}</span>` : esc(V.sub)}</div></div>`}
      <details class="hwhy"><summary>Show the latest week, ${rng(w)}</summary>
        <div class="htbl"><table class="hhtab hwk"><tr><th>Day</th><th>Sales</th><th>BK projected</th><th>Ideal hrs</th><th>Scheduled</th><th>Worked</th><th class="tmtip" tabindex="0" data-tip="Hours worked vs BK Ideal hours.\n${attr(LMTone.idealRule)}\nRed over: too many hours. Red under: short on hours.">vs Ideal</th></tr>
        ${w.days.map(x => `<tr><td>${DOWS[dowOf(x.iso)]} ${x.iso.slice(5).replace("-", "/")}</td><td>${usd(x.s)}</td><td>${x.p ? usd(x.p) : "–"}</td><td>${nf0.format(x.ih)}</td><td>${nf0.format(x.ch)}</td><td>${nf0.format(x.ah)}</td><td>${x.ih ? idealPct(x.ah / x.ih - 1) : ""}</td></tr>`).join("")}
        <tr><td><b>Week</b></td><td><b>${usd(w.s)}</b></td><td>${w.p ? usd(w.p) : "–"}</td><td><b>${nf0.format(w.ih)}</b></td><td><b>${nf0.format(w.ch)}</b></td><td><b>${nf0.format(w.ah)}</b></td><td>${idealPct(w.pct)}</td></tr></table></div>
        ${L.prior.length ? `<div class="hnote">Weeks before: ${L.prior.map(x => `${dlab(x.from, { month: "short", day: "numeric" })} ${pctS(x.pct)}`).join(" · ")}</div>` : ""}
        <div class="hnote">Ideal hours are BK's labor standard for the sales the store actually did. Scheduled and worked hours come from the same report.${L.per ? ` At this store, Ideal works out to about ${nf0.format(L.a)} hours a day plus 1 hour per ${usd(L.per)} in sales.` : ""}</div>
        ${acc ? `<div class="hnote">Sales forecasts, last 8 weeks: BK's projected sales were off ${Math.round(acc.bk * 100)}% a day here; LeadMi's forecast (made a week ahead) was off ${Math.round(acc.lm * 100)}%.</div>` : ""}
      </details></div>`;
  }
  function weekCard(p, N, NW) {
    const LY = p.week.map(x => tot(p.S, addDays(x.iso, -364)));
    return weekCardOf(p, N, NW, LY);
  }
  function weekCardOf(p, N, NW, LY) {
    const W = p.week, tot = W.reduce((a, x) => a + x.val, 0), hrs = W.reduce((a, x) => a + x.hours, 0);
    const cell = (x, v) => x.closed ? `<td class="hmuted">Closed</td>` : `<td>${v}</td>`;
    const day = x => `<th${x.iso === p.today ? ' class="htoday"' : ""}>${DOWS[dowOf(x.iso)]} ${x.iso.slice(8).replace(/^0/, "")}${x.holiday ? `<div class="hmuted" style="font-weight:500">${esc(x.holiday)}</div>` : ""}</th>`;
    const lwChg = p.lw.ly ? p.lw.cmp / p.lw.ly - 1 : null;
    let h = `<div class="hcard hweek"><h3>This week<span class="hr">${dlab(p.wk, { month: "short", day: "numeric" })} – ${dlab(addDays(p.wk, 6), { month: "short", day: "numeric" })}</span></h3>
      <div class="htbl"><table class="hhtab hwk"><tr><th></th>${W.map(day).join("")}<th>Week</th></tr>
      <tr><th>Sales</th>${W.map(x => cell(x, `<span title="${attr(x.actual ? "Actual sales from the last import." : x.f ? `Forecast: ${x.f.method}.` : "")}">${usdK(x.val)}</span>${x.actual ? '<div class="hmuted">actual</div>' : ""}`)).join("")}<td><b>${usdK(tot)}</b></td></tr>
      ${LY.some(Boolean) ? `<tr><th>Last year</th>${LY.map(v => `<td>${v ? usdK(v) : `<span class="hmuted">–</span>`}</td>`).join("")}<td><b>${usdK(LY.reduce((a, v) => a + v, 0))}</b></td></tr>` : ""}
      <tr><th>Labor hrs</th>${W.map(x => cell(x, `<span${x.st ? ` data-tip="${attr(spmhWords(x.st, x.num || p.num))}"` : ""}>${nf0.format(x.hours)}</span>`)).join("")}<td><b>${nf0.format(hrs)}</b></td></tr>
      <tr><th>Peak people</th>${W.map(x => cell(x, x.peak)).join("")}<td>${Math.max(0, ...W.map(x => x.peak))}</td></tr>
      ${W.some(x => x.ideal) ? `<tr><th class="tmtip" tabindex="0" data-tip="BK's Ideal labor hours for that day's sales.\nLeadMi counts only people on the floor during open hours, so it runs lower.">BK Ideal hrs</th>${W.map(x => cell(x, x.ideal ? nf0.format(x.ideal) : "–")).join("")}<td><b>${nf0.format(W.reduce((a, x) => a + (x.ideal || 0), 0))}</b></td></tr>` : ""}</table></div>`;
    if (N) {
      const V = verdict(N), hv = N.have, Q = N.sp, M = peopleBy(N), ws = attr(tipFor(N, peopleBy(N, "sales"))), wq = Q ? attr(tipFor(N, peopleBy(N, "hours"))) : "", wm = attr(tipFor(N, M));
      const row = (lab, need, q, use, have) => `<tr><td>${lab}</td><td>${have == null ? "–" : hasN(have)}</td><td><span class="tmtip" tabindex="0" data-tip="${ws}">${vsHaveT(need, have)}</span></td><td>${q == null ? "–" : `<span class="tmtip" tabindex="0" data-tip="${wq}">${vsHaveT(q, have)}</span>`}</td><td><b class="tmtip" tabindex="0" data-tip="${wm}">${vsHaveT(use, have)}</b></td></tr>`;
      h += `<div class="hverdict ${V.cls}"><div class="hvh"${V.sub ? ` data-tip="${attr(V.sub)}"` : ""}>${esc(V.head)}</div></div>
        <div class="hnote" style="margin-top:6px;">People needed: ${esc(NW)}. The days above are this week's forecast; hiring goals use the average week.</div>
        <table class="hhtab hwk hneed"><tr><th>People</th><th>Has now</th><th>By weekly sales</th><th>Sales by Man Hour</th><th class="hlead tmtip" tabindex="0" data-tip="${attr(`The number LeadMi uses: ${mixLabel(M.mix)}.\nAdmins set the blend in Tune.\nEach count is shown against who the store has now.`)}">LeadMi asks for</th></tr>
        ${row("Shift managers", N.shift, Q && Q.shift, M.shift, hv && hv.shift)}${row("Team members", N.crew, Q && Q.crew, M.crew, hv && hv.crew)}${row("<b>Total</b>", N.crew + N.shift, Q && Q.crew + Q.shift, M.crew + M.shift, hv && hv.crew + hv.shift)}</table>`;
    }
    h += `<div class="hnote" style="margin-top:4px;">Last week (${dlab(p.lw.from, { month: "short", day: "numeric" })} – ${dlab(p.lw.to, { month: "short", day: "numeric" })}): ${usdT(p.lw.sales)}${lwChg == null ? "" : `, ${toned(LMTone.ly(lwChg), `${pctS(lwChg)} vs last year`)}`}.</div></div>`;
    return h;
  }
  /* ---------- Tune people formula (admins only; Settings → Tune people formula) ----------
     One SPMH target for every store, plus an optional +/− $ for a store. Moving the slider or typing
     sales only previews here; "Save" writes config/labor_guide and every suggestion in LeadMi follows. */
  /* The last n full weeks (Mon–Sun) of the Labor Variance report, summed. Long enough that a holiday week
     barely moves it. Weeks with fewer than 5 days in the report are left out; .weeks says how many counted. */
  const LV_WEEKS = 6;   // same 6 weeks as the average week
  function lvWindow(L, n) {
    if (!L || !L.V) return null;
    const end = L.last ? L.last.to : dowOf(L.to) === 0 ? L.to : addDays(mondayOf(L.to), -1), W = [];
    for (let i = 0; i < n; i++) {
      const to = addDays(end, -7 * i), from = addDays(to, -6), w = { from, to, s: 0, ah: 0, ch: 0, ih: 0, ad: 0, sa: 0, days: [] };
      for (let j = 0; j < 7; j++) { const d = addDays(from, j), x = L.V.get(d); if (!x) continue; w.days.push(Object.assign({ iso: d }, x)); w.s += +x.s || 0; w.ah += +x.ah || 0; w.ch += +x.ch || 0; w.ih += +x.ih || 0; if (+x.ad > 0) { w.ad += +x.ad; w.sa += +x.s || 0; } }
      if (w.days.length >= 5) W.push(w);
    }
    if (!W.length) return null;
    const t = W.reduce((a, w) => ({ s: a.s + w.s, ah: a.ah + w.ah, ch: a.ch + w.ch, ih: a.ih + w.ih, ad: a.ad + w.ad, sa: a.sa + w.sa }), { s: 0, ah: 0, ch: 0, ih: 0, ad: 0, sa: 0 });
    return Object.assign(t, { W, weeks: W.length, from: W[W.length - 1].from, to: W[0].to });
  }
  function spmhRef(L) {
    const t = lvWindow(L, LV_WEEKS); if (!t) return null;
    return { weeks: t.weeks, from: t.from, to: t.to, s: t.s, ah: t.ah, act: t.ah ? t.s / t.ah : null, sch: t.ch ? t.s / t.ch : null, ideal: t.ih ? t.s / t.ih : null, last: t.W[0] };
  }
  let chainRefP = null;   // every store's last 6 weeks of Labor Variance, for "where stores are today"
  function chainRef() {
    const ck = vstamp() + "|" + [...(myStoreSet() || [])].join(","); if (chainRefP && chainRefP.v === ck) return chainRefP.p;
    const vs = ((INDEX || {}).variance || {}).stores || {};
    const mine = myStoreSet(), p = Promise.all(Object.keys(vs).filter(n => !mine || mine.has(n)).map(n => loadVariance(n).then(V => { const r = spmhRef(variancePicture(V)); return r && r.act ? { num: n, act: r.act, ideal: r.ideal } : null; }).catch(() => null)))
      .then(a => { a = a.filter(Boolean).sort((x, y) => x.act - y.act); if (!a.length) return null; const q = f => a[Math.min(a.length - 1, Math.floor(f * a.length))].act; return { list: a, n: a.length, p25: q(0.25), med: q(0.5), p75: q(0.75) }; });
    chainRefP = { v: ck, p }; return p;
  }
  /* Pop-out (admins): the company's suggestion factors on top, three stores side by side below.
     Pick any store in each column; the factors stay put, so they can be checked against store after store.
     Everything is a preview until "Save for all stores" writes config/labor_guide. A store's own +/− $
     sits folded at the bottom of its column. Each column has the same sections in the same order, and the
     columns share rows (CSS subgrid), so the same section lines up across all three. */
  const TM = { open: false, view: "avg", stores: [], adj: {}, k: {}, pics: {}, g: null };
  // perTM, crewHrs and mgrRatio turn sales and hours into people; 0 = not set (BK's $1,200–$1,500, and each store's own punch numbers)
  const FACTORS = ["spmh", "min", "salesPct", "fixed", "rush", "expPct", "newPct", "perTM", "crewHrs", "mgrRatio", "mix"];
  const expLabel = y => y >= 1 ? nf1(y) + " yrs" : Math.round(y * 12) + " mo";
  // crew factors as 5 named steps; the % behind each step shows in small text
  const STEPS = [0, 5, 10, 15, 20], STEP_NAMES = ["None", "Low", "Medium", "High", "Very high"];
  const stepIdx = v => STEPS.reduce((b, x, i) => Math.abs(x - v) < Math.abs(STEPS[b] - v) ? i : b, 0);
  const stepNote = (id, v) => !v ? "no effect" : id === "tmExp" ? `+${v}% hrs per year newer` : `+${v}% hrs per 10 pts more new hires`;
  function stepCtl(id, label, v, tip) {
    const i = stepIdx(+v || 0);
    return `<label class="htsl tmstep"><span class="tmtip" tabindex="0" data-tip="${tip}">${label}</span> <input id="${id}" type="range" min="0" max="4" step="1" value="${i}"><b id="${id}V">${STEP_NAMES[i]}</b><span class="hmuted" id="${id}S">${stepNote(id, +v || 0)}</span></label>`;
  }
  const tmDirty = (G, saved) => FACTORS.some(k => +G[k] !== +saved[k]) || EXP_GROUPS.some(k => expWeights(G.expW)[k] !== expWeights(saved.expW)[k]);
  /* Who may tune which stores. null = every store, [] = none, else store numbers.
     Admins: every store, unless Settings → Admins gives them a set of stores (LeadMiAdminStores, from the admins page).
     Only admins tune (ITSupport's call): Directors no longer do, and config/tuners isn't read any more.
     firestore.rules checks the same on every save. Nobody tunes while viewing as someone else. */
  function tunePurview() {
    const S = typeof SESSION !== "undefined" ? SESSION : null; if (!S || S._sim) return [];
    if (S.role === "admin") { const a = typeof adminStores === "function" ? adminStores() : null; return a ? visibleStores().filter(n => a.has(n)) : null; }   // adminStores(): index.html, null = every store
    return [];
  }
  function directorsList() { const M = typeof findmi !== "undefined" && findmi ? findmi : {}; return Object.values(M.directors || {}).filter(d => d && d.email).map(d => ({ name: String(d.name || d.email), email: String(d.email).toLowerCase() })).sort((a, b) => a.name.localeCompare(b.name)); }
  // Stores whose latest saved tune came from a Director (before only admins could tune): shown in Tune so an admin
  // decides whether to keep it. Saving for all stores replaces it.
  function directorTunes() {
    const D = {}, out = {}; directorsList().forEach(d => D[d.email] = d.name);
    Object.entries(GUIDE.stores || {}).forEach(([n, e]) => { const em = String((e && e.by) || "").toLowerCase(); if (D[em] && canTune(n)) (out[em] = out[em] || { name: D[em], stores: [], at: 0 }).stores.push(n), out[em].at = Math.max(out[em].at, +e.at || 0); });
    return Object.values(out);
  }
  const canTune = num => { const P = tunePurview(); return P === null || P.includes(num); };
  const tuneAll = () => tunePurview() === null;
  function tuneTargets() { const P = tunePurview(); return P === null ? visibleStores() : P; }
  // a column's numbers: its store's saved tune, with the sliders on top once moved (only for stores this person tunes)
  function tmGuideFor(num) {
    const g = guideFor(num); if (TM.touched && canTune(num)) FACTORS.concat(["expW"]).forEach(k => g[k] = TM.g[k]);
    if (num in TM.adj) g.own = { [num]: TM.adj[num] };
    return g;
  }
  function tmGuide() { return Object.assign({}, guideFor(TM.stores[0]), TM.g); }
  // the pay period holding today: two weeks from the latest payroll period LeadMi has, else two weeks from this Monday
  function payPeriod(today) {
    const P = ((root.LM || {}).payrollPeriods || []).map(x => x.from).filter(Boolean).sort();
    let from = mondayOf(today), known = false;
    if (P.length) { const a = P[P.length - 1], n = Math.floor((Date.parse(today) - Date.parse(a)) / (14 * DAY)); from = addDays(a, n * 14); known = true; }
    return { from, to: addDays(from, 13), known };
  }
  function periodsFor(today) {
    const pp = payPeriod(today), m0 = today.slice(0, 8) + "01", m1 = addDays(addDays(m0, 32).slice(0, 8) + "01", -1), wk = root.LMSalesWhen.weekOf(today);   // the same week as the Sales tab
    return { week: { key: "week", label: "This week", from: wk, to: addDays(wk, 6) },
             pay: { key: "pay", label: pp.known ? "Pay period" : "2 weeks", from: pp.from, to: pp.to },
             month: { key: "month", label: dlab(m0, { month: "long" }), from: m0, to: m1 } };
  }
  const daysIn = (a, b) => { const o = []; for (let d = a; d <= b; d = addDays(d, 1)) o.push(d); return o; };
  // one store-day: sales (actual if loaded, else forecast, × the store's typed-sales factor) and the plan for it
  function tmDay(p, iso, G) {
    const f = p.fc(iso), act = iso <= p.asOf ? tot(p.S, iso) : 0, k = TM.k[p.num] != null ? TM.k[p.num] : 1;
    const base = act || (f.closed ? 0 : f.total || 0), sales = base * k;
    const hrs = f.shape ? hourly(Object.assign({}, f, { total: sales })) : new Float64Array(24);
    const st = staffPlan(p.num, iso, hrs, G);
    if (!f.shape && sales > 0) { const P = planDay(sales, openFlags(p.num, iso, null), withExp(G), p.num); Object.assign(st, P, { hours: P.total }); }
    return { iso, base, sales, actual: !!act, st, hours: st.hours || 0, open: openFlags(p.num, iso, f.shape ? hrs : null).filter(Boolean).length, peak: Math.max(0, ...st) };
  }
  function tmPeriod(p, per, G) {
    const D = daysIn(per.from, per.to).map(d => tmDay(p, d, G)), sum = k => D.reduce((a, x) => a + (+x[k] || 0), 0), part = k => D.reduce((a, x) => a + (+x.st[k] || 0), 0);
    return { per, D, base: sum("base"), sales: sum("sales"), hours: sum("hours"), open: sum("open"), fromSales: part("fromSales"), floorTop: part("floorTop"), fixed: part("fixed"), rush: part("rush"), exp: part("exp"), newh: part("newh") };
  }
  /* Averages that holidays can't swing much: the typical week from the last 6 full weeks of actual sales
     (each weekday averaged on its own), and the typical month from the last 3 full months. A week or month
     with days missing from the sales history is left out; .n says how many counted. Typed sales (TM.k) scale
     these too. */
  const AVG_WEEKS = 6, AVG_MONTHS = 3;   // the average week: the last 6 full weeks of sales
  const kOf = num => TM.k[num] != null ? TM.k[num] : 1;
  function planFor(p, iso, sales, G, openIso) {   // one day's plan from a sales figure, with that weekday's open hours
    const f = p.fc(openIso || iso), hrs = f.shape ? hourly(Object.assign({}, f, { total: sales })) : null;
    const open = openFlags(p.num, openIso || iso, hrs), P = planDay(sales, open, withExp(G), p.num);
    return { P, open: open.filter(Boolean).length, on: open, hrs };
  }
  function avgWeek(p, G, wk) {
    const end = dowOf(p.asOf) === 0 ? p.asOf : addDays(mondayOf(p.asOf), -1), W = [];
    for (let i = 0; i < AVG_WEEKS; i++) { const to = addDays(end, -7 * i), from = addDays(to, -6); if (daysIn(from, to).filter(d => tot(p.S, d) > 0).length >= 6) W.push(from); }
    if (!W.length) return null;
    const k = kOf(p.num);
    const D = [0, 1, 2, 3, 4, 5, 6].map(i => {
      const base = W.reduce((a, f) => a + tot(p.S, addDays(f, i)), 0) / W.length, sales = base * k, rep = addDays(wk, i), r = planFor(p, rep, sales, G);
      return { iso: rep, base, sales, hours: sales > 0 ? r.P.total : 0, open: r.open, st: r.P, avg: true, on: r.on, hrs: r.hrs };
    });
    const sum = q => D.reduce((a, x) => a + (+x[q] || 0), 0), part = q => D.reduce((a, x) => a + (+x.st[q] || 0), 0);
    return { per: { key: "avg", label: "Average week", from: W[W.length - 1], to: addDays(W[0], 6) }, n: W.length, D, base: sum("base"), sales: sum("sales"), hours: sum("hours"), open: sum("open"),
             raw: part("raw"), fromSales: part("fromSales"), floorTop: part("floorTop"), fixed: part("fixed"), rush: part("rush"), exp: part("exp"), newh: part("newh") };
  }
  // The average week by clock hour, for Bench Plan's day and night split (shifts.js): labor hours, and how many days a week the store is open that hour
  function weekByHour(A, G) {
    const hours = new Array(24).fill(0), open = new Array(24).fill(0), D = A.D.filter(x => x.hrs && x.sales > 0 && x.open); if (D.length < 4) return null;   // a closed holiday this week has no hours; only the shape matters
    D.forEach(x => { const P = x.st, h = spreadHours(P.total - P.fixed - P.rush, x.hrs, x.on, G.min);
      const on = HOURS.filter(i => x.on[i]); on.forEach(i => { open[i]++; hours[i] += h[i] + (P.rushH && RUSH.includes(i) ? P.rush / P.rushH : 0); });
      hours[on[0]] += P.fixed / 2; hours[on[on.length - 1]] += P.fixed / 2; });   // opening and closing
    return { hours, open };
  }
  function avgMonth(p, G) {
    let m = addDays(p.asOf, 1).slice(0, 7) !== p.asOf.slice(0, 7) ? p.asOf.slice(0, 8) + "01" : addDays(p.asOf.slice(0, 8) + "01", -1).slice(0, 8) + "01";
    const M = []; const k = kOf(p.num);
    for (let i = 0; i < AVG_MONTHS; i++) {
      const last = addDays(addDays(m, 32).slice(0, 8) + "01", -1), ds = daysIn(m, last);
      if (ds.filter(d => tot(p.S, d) > 0).length >= ds.length - 2) { let base = 0, hours = 0, open = 0; ds.forEach(d => { const b = tot(p.S, d); base += b; if (b > 0) { const r = planFor(p, d, b * k, G); hours += r.P.total; open += r.open; } }); M.push({ from: m, to: last, base, hours, open }); }
      m = addDays(m, -1).slice(0, 8) + "01";
    }
    if (!M.length) return null;
    const avg = q => M.reduce((a, x) => a + x[q], 0) / M.length;
    return { per: { key: "avgm", label: "Average month", from: M[M.length - 1].from, to: M[0].to }, n: M.length, base: avg("base"), sales: avg("base") * k, hours: avg("hours"), open: avg("open") };
  }
  // open hours in words: "Mon–Thu 6a–12a · Fri–Sat 6a–1a · Sun 7a–12a"
  function hoursText(num, wk) {
    const g = []; daysIn(wk, addDays(wk, 6)).forEach(d => { const o = openFlags(num, d, null), lab = o.fromFindMi ? o.label + " (" + o.filter(Boolean).length + ")" : "not in FindMi"; const l = g[g.length - 1]; if (l && l.lab === lab) l.to = d; else g.push({ from: d, to: d, lab }); });
    return g.map(x => `${DOWS[dowOf(x.from)]}${x.to !== x.from ? "–" + DOWS[dowOf(x.to)] : ""} ${x.lab}`).join(" · ");
  }
  function tmSections(num) {
    const p = TM.pics[num], blank = t => ({ need: "", info: t, lw: "", tiles: "", why: "", detail: "" });
    if (!p) return blank(`<div class="hnote">Loading…</div>`);
    if (p.none) return blank(`<div class="hnote">No sales history loaded for this store.</div>`);
    const G = tmGuideFor(num), sp = spmhFor(G, num), own = G.own[num], PS = periodsFor(p.today);
    const R = { week: tmPeriod(p, PS.week, G), pay: tmPeriod(p, PS.pay, G), month: tmPeriod(p, PS.month, G), avg: avgWeek(p, G, mondayOf(p.today)), avgm: avgMonth(p, G) };
    const V = R[TM.view] || R.week, A = R.avg || R.week;
    const out = {};
    const e0 = GUIDE.stores && GUIDE.stores[num];
    out.info = `<div class="tmwho">${e0 && e0.at ? `Last tuned by <b>${esc(e0.byName || e0.by || "someone")}</b>, ${esc(new Date(e0.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))}` : "Never tuned: follows the company default"}${canTune(num) ? "" : ` · <span class="tmout">not one of your stores, so your changes don't apply here</span>`}</div>
      <div class="tmtarget">Target here: <b>${usd(sp)}</b> <span class="hmuted">sales per hour${own ? ` · own target (company ${usd(G.spmh)})` : ""}</span></div>
      <div class="tmopen"><b class="tmtip" tabindex="0" data-tip="${attr(hoursText(num, PS.week.from))}">Open ${nf0.format(R.week.open)} hrs this week</b></div>
      <div class="tmopen">${(() => { const E = crewExp(G.expW), s = E && E.by[num]; if (!E) return `<span class="hmuted">Team Exp: ${typeof isAdmin === "function" && isAdmin() ? "load the HR report to see it" : "no start dates loaded yet"}</span>`;
        if (!s || !s.n) return `<span class="hmuted">Team Exp: no start dates for this store's crew</span>`;
        const d = E.avg - s.avg, more = `${s.fresh} hired in the last 90 days. (${pct0(s.newShare)} of the crew, company ${pct0(E.newShare)})`;
          return `<b class="tmtip" tabindex="0" data-tip="${attr(expTip(num, G) + "\n" + more)}">Team Exp ${expLabel(s.avg)}</b> <span class="hmuted">${E.coMissing ? "(company average not saved yet)" : `vs company ${expLabel(E.avg)}`}${Math.abs(d) >= 0.1 ? ` · ${expLabel(Math.abs(d))} ${d > 0 ? "newer" : "more experienced"}` : ""}</span>${s.fresh ? ` · <b>${s.fresh} new in 90 days</b>` : ""}`; })()}</div>`;
    // people: the number they judge by. An average week's need (12-week average) next to who the store has now
    const N = weekNeed({ num, week: A.D, S: p.S, asOf: p.asOf, G, avg: A }), E0 = crewExp(G.expW), s0 = E0 && E0.by[num];
    if (N) {
      const H = N.have, need = N.crew + N.shift, Q = N.sp, needH = Q ? Q.crew + Q.shift : null, M = peopleBy(N), use = M.crew + M.shift, hv = H ? H.crew + H.shift : s0 ? s0.n + s0.missing : null;
      const pl = (n, a, b) => `${n} ${n === 1 ? a : b}`, gapT = (want, w) => { if (hv == null || want == null) return ""; const g = gapOf(want, hv);
        return Math.abs(g) <= 1 ? `<span class="tmgap ok">about right by ${w}</span>` : g > 0 ? `<b class="tmgap short">${g} short by ${w}</b>` : `<span class="tmgap over">${-g} over by ${w}</span>`; };
      const cell = (k, n, sub, tip, main, cls) => `<div class="tmc${main ? " main" : main === false ? " alt" : ""}${cls ? " " + cls : ""}"><div class="hk">${k}</div><b${tip ? ` class="tmtip" tabindex="0" data-tip="${attr(tip)}"` : ""}>${n == null ? "–" : n}</b><div class="tmcs">${sub}</div></div>`;
      const act = H ? (() => { const dc = gapOf(M.crew, H.crew), ds = gapOf(M.shift, H.shift), A = [];
        if (ds > 0) A.push(`<b class="tmgap short">Needs ${pl(ds, "more shift manager", "more shift managers")}</b>`); if (dc > 1) A.push(`<b class="tmgap short">Needs ${pl(dc, "more team member", "more team members")}</b>`);
        if (ds < 0) A.push(`<span class="tmgap over">${pl(-ds, "shift manager", "shift managers")} over</span>`); if (dc < -1) A.push(`<span class="tmgap over">${pl(-dc, "team member", "team members")} over</span>`);
        return A.length ? `<div class="tmact tmtip" tabindex="0" data-tip="${attr(gapLines(M, H).join("\n"))}">${A.join(" · ")}</div>` : `<div class="tmact"><span class="tmgap ok">Staffed right</span></div>`; })() : "";
      const tipN = (c, sh, M2) => needLine(c, sh, hv) + "\n\n" + tipFor(N, M2);
      out.need = `<div class="tmneed"><div class="tmsec">People needed · ${R.avg ? `average of ${R.avg.n === 1 ? "1 week" : R.avg.n + " weeks"}, ${dlab(R.avg.per.from, { month: "short", day: "numeric" })} – ${dlab(R.avg.per.to, { month: "short", day: "numeric" })}` : "this week"}</div>
        <div class="tmcmp">${cell("Has now", hasN(hv), H ? `${pl(hasN(H.crew), "team member", "team members")} · ${hasN(H.shift)} shift` : hv == null ? "roster not loaded" : "people on file", "", undefined, "has")}${cell("By weekly sales", vsHaveT(need, hv), `needs ${need}`, tipN(N.crew, N.shift, peopleBy(N, "sales")), false)}${cell(`Sales by Man Hour · ${usd(sp)}`, Q ? vsHaveT(needH, hv) : null, Q ? `needs ${needH}` : "no hours", Q && tipN(Q.crew, Q.shift, peopleBy(N, "hours")), false)}${cell("LeadMi asks for", vsHaveT(use, hv), `needs ${use} · ${esc(M.label)}`, tipN(M.crew, M.shift, M), true)}</div>
        ${act}${(() => { if (!Q || !N.crew || !Q.crew) return "";   // what would make the two counts agree
          const hrs = Q.crewH / N.crew, dv = N.sales * (1 + N.te) / Q.crew, rt = Q.open ? (Q.sal + N.shift * Q.avgShift) / Q.open : 0;
          const L = [`Team members match at about ${nf1(hrs)} hours a week each (now ${nf1(Q.avgCrew)}), or ${usd(Math.round(dv / 10) * 10)} of weekly sales per team member (now ${usd(Math.round(N.div / 10) * 10)}).`];
          if (Q.shift !== N.shift && rt > 0) L.push(`Shift managers match at about ${nf1(rt)} managers per open hour (now ${Q.ratio}).`);
          L.push("Move those sliders in Tune to close the gap.");
          return Math.abs(need - needH) > 1 ? `<div class="tmmatch hmuted tmtip" tabindex="0" data-tip="${attr(L.join("\n"))}">Counts match at ~${nf1(hrs)} hrs per team member</div>` : ""; })()}</div>`;
    } else out.need = `<div class="tmsec">People needed</div><div class="hnote">No sales history to plan from yet.</div>`;
    // the last 6 weeks of the Labor Variance report, per average week: what these settings would have suggested vs what happened
    const lw = lvWindow(p.lv, LV_WEEKS);
    if (lw) {
      const GX = withExp(G), n = lw.weeks, sug = lw.W.reduce((a, w) => a + w.days.reduce((b, x) => b + planDay(x.s, openFlags(num, x.iso, null), GX, num).total, 0), 0) / n;
      const s1 = lw.s / n, ah = lw.ah / n, ih = lw.ih / n, d = sug - ah, near = Math.abs(d) < 0.03 * ah;
      out.lw = `<div class="tmsec">Last ${n} weeks, per week · ${dlab(lw.from, { month: "short", day: "numeric" })} – ${dlab(lw.to, { month: "short", day: "numeric" })} · sales ${usdT(s1)}</div>
        <table class="hhtab tmtab"><tr><th></th><th>Hours</th><th class="tmtip" tabindex="0" data-tip="Sales per hour worked: sales ÷ hours.">Sales/hr</th></tr>
        <tr><td>Suggested</td><td><b>${nf0.format(sug)}</b></td><td>${sug ? usd(s1 / sug) : "–"}</td></tr>
        <tr><td>Worked</td><td>${nf0.format(ah)}</td><td>${ah ? usd(s1 / ah) : "–"}</td></tr>
        <tr><td>BK Ideal</td><td>${nf0.format(ih)}</td><td>${ih ? usd(s1 / ih) : "–"}</td></tr></table>
        <div class="tmverdict ${near ? "ok" : d < 0 ? "warn" : "up"}">${near ? "About what the store worked" : d < 0 ? `${nf0.format(-d)} hours a week fewer than worked` : `${nf0.format(d)} hours a week more than worked`}</div>`;
    } else out.lw = `<div class="tmsec">Last ${LV_WEEKS} weeks</div><div class="hnote">No Labor Variance weeks loaded for this store yet.</div>`;
    // week, pay period and month side by side; each sales box can be typed in, and the others follow
    const avgTile = k => { const r = R[k]; if (!r) return `<div class="tmtile"><div class="hk">${k === "avg" ? "Average week" : "Average month"}</div><div class="hnote">Not enough sales history</div></div>`;
      const full = k === "avg" ? AVG_WEEKS : AVG_MONTHS, unit = k === "avg" ? "weeks" : "months";
      return `<div class="tmtile tmavg ${TM.view === k ? "on" : ""}" ${k === "avg" ? 'data-tmview="avg"' : ""}>
        <div class="hk tmtip" tabindex="0" data-tip="Averages use actual sales.\nThis week, pay period and month use the forecast for days not sold yet.\nType a sales number to see the hours it needs.">${k === "avg" ? "Average week" : "Average month"}</div><div class="tmdates">last ${r.n} full ${unit}${r.n < full ? " (all there is)" : ""} · ${dlab(r.per.from, { month: "short", day: "numeric" })} – ${dlab(r.per.to, { month: "short", day: "numeric" })}</div>
        <label class="tmsales"><input type="text" title="${attr(usd(r.sales))} · click to type a number" inputmode="decimal" data-tmsales="${k}" data-num="${esc(num)}" data-full="${Math.round(r.sales)}" value="${usdS(r.sales)}" aria-label="Sales"></label>
        <div><b>${nf0.format(r.hours)}</b> hrs</div><div class="hmuted">${nf0.format(r.open)} open hrs · ${r.open ? nf1(r.hours / r.open) : "–"} avg on floor</div></div>`; };
    out.tiles = `<div class="tmtiles tmtiles2">${avgTile("avg")}${avgTile("avgm")}</div>
      <div class="tmtiles tmsmall">${["week", "pay", "month"].map(k => { const r = R[k]; return `<div class="tmtile ${TM.view === k ? "on" : ""}" data-tmview="${k}">
        <div class="hk">${esc(r.per.label)}</div><div class="tmdates">${dlab(r.per.from, { month: "short", day: "numeric" })} – ${dlab(r.per.to, { month: "short", day: "numeric" })}</div>
        <label class="tmsales"><input type="text" title="${attr(usd(r.sales))} · click to type a number" inputmode="decimal" data-tmsales="${k}" data-num="${esc(num)}" data-full="${Math.round(r.sales)}" value="${usdS(r.sales)}" aria-label="Sales"></label>
        <div><b>${nf0.format(r.hours)}</b> hrs</div><div class="hmuted">${nf0.format(r.open)} open hrs · ${r.open ? nf1(r.hours / r.open) : "–"} avg on floor</div></div>`; }).join("")}</div>
      ${TM.k[num] != null ? `<div class="tmnote"><b>Sales typed: ${pctS(TM.k[num] - 1)}</b> vs history · <a href="#" data-tmfc="${esc(num)}">back to actual</a></div>` : ""}`;
    // where the chosen period's hours come from, factor by factor
    const parts = [[`Sales ÷ ${usd(sp)}`, V.fromSales - V.exp - V.newh], ["Team Exp", V.exp, true], ["New hires", V.newh, true], [`Minimum ${G.min} people`, V.floorTop], ["Fixed open/close/prep", V.fixed], ["Rush help", V.rush]];
    out.why = `<div class="tmsec">Where the ${nf0.format(V.hours)} hours come from · ${esc(V.per.label)}</div>
      <table class="hhtab tmtab">${parts.map(([l, v, sg]) => `<tr><td>${l}</td><td>${Math.abs(v) > 0.5 ? (v > 0 ? "+" : "−") + nf0.format(Math.abs(v)) : "–"}</td></tr>`).join("")}<tr><td><b>Suggested</b></td><td><b>${nf0.format(V.hours)}</b></td></tr></table>
`;
    // the days (week or pay period) or the weeks (month)
    const rows = TM.view === "month" ? (() => { const W = []; V.D.forEach(x => { const k = root.LMSalesWhen.weekOf(x.iso), l = W[W.length - 1]; if (l && l.k === k) { l.sales += x.sales; l.hours += x.hours; l.open += x.open; l.to = x.iso; } else W.push({ k, from: x.iso, to: x.iso, sales: x.sales, hours: x.hours, open: x.open }); });
        return W.map(x => `<tr><td>${dlab(x.from, { month: "short", day: "numeric" })}–${x.to.slice(8).replace(/^0/, "")}</td><td>${usdK(x.sales)}</td><td><b>${nf0.format(x.hours)}</b></td><td class="hmuted">${x.open}</td></tr>`); })()
      : V.D.map(x => `<tr><td>${DOWS[dowOf(x.iso)]}${x.avg ? "" : " " + x.iso.slice(5).replace("-", "/")}</td><td>${x.sales ? usdK(x.sales) : "Closed"}${x.actual ? '<span class="hmuted"> a</span>' : ""}</td><td><b>${x.hours ? nf1(x.hours) : ""}</b></td><td class="hmuted">${x.open || ""}</td></tr>`);
    out.detail = `<table class="hhtab tmtab tmdays"><tr><th>${TM.view === "month" ? "Week" : "Day"}</th><th>Sales</th><th>Hours</th><th>Open</th></tr>${rows.join("")}</table>`;
    return out;
  }
  const SECS = ["need", "info", "lw", "tiles", "why", "detail"];
  function tmColHead(num, i) {
    const all = visibleStores().map(n => [n, storeName(n)]).sort((a, b) => a[1].localeCompare(b[1]));
    return `<select data-tmstore="${i}">${all.map(([n, nm]) => `<option value="${esc(n)}" ${n === num ? "selected" : ""}>${esc(nm)}</option>`).join("")}</select>`;
  }
  function tmAdj(num) {   // the store's own target: an absolute $, or the company's number
    const G = tmGuideFor(num), co = Math.max(10, +G.spmh || DEFAULT_GUIDE.spmh), own = G.own[num], v = own || co, mine = canTune(num);
    return `<div class="tmadj"><div class="tmadjh"><b>This store's target</b> ${own ? `<span class="pill warn">own target</span> <span class="hmuted">company ${usd(co)}</span>` : `<span class="hmuted">follows the company</span>`}</div>
        <label class="htsl">Sales per hour <input type="range" min="25" max="100" step="1" data-tmadj="${esc(num)}" value="${v}"${mine ? "" : " disabled"}><b id="tmOwnV${esc(num)}">${usd(v)}</b></label>
        ${mine ? `<div class="tmadjb">${own ? `<button class="btn" data-tmusecompany="${esc(num)}">Use company ${usd(co)}</button>` : ""}<button class="btn primary" data-tmsaveadj="${esc(num)}">Save for this store</button><span id="tmOwnC${esc(num)}" class="hmuted" hidden>not saved yet</span></div>` : ""}</div>`;
  }
  const TM_HELP = "Team Exp and New hires move a store's hours from None to Very high.\nAt Medium, a crew 1 year newer than the company gets 10% more hours. (1 year more experienced: 10% fewer)\nAt Medium, a store with 10 points more of its crew hired in the last 90 days gets 10% more hours.\nTogether they never move a store more than 30%.\nDrag and watch the people counts. Nothing changes until you press Save.";
  function tmWords(G) {
    const w = [`Each day's hours = sales${G.salesPct ? ` ${G.salesPct > 0 ? "+" : ""}${G.salesPct}%` : ""} ÷ ${usd(G.spmh)} per hour.`, `Never fewer than ${G.min} people any open hour.`];
    if (G.expPct) w.push(`Team Exp: ${G.expPct}% more hours for each year a crew is newer than the company, fewer when more experienced.`);
    if (G.newPct) w.push(`New hires: ${G.newPct}% more hours for each 10 points more of the crew hired in the last 90 days.`);
    if (G.fixed) w.push(`Plus ${G.fixed} hours a day to open, close and prep.`); if (G.rush) w.push(`Plus ${G.rush} ${G.rush === 1 ? "person" : "people"} at lunch (11a–1p) and dinner (5p–7p).`);
    w.push("Store hours come from FindMi.", "Nothing changes until you press Save.");
    return w.join("\n");
  }
  /* Every store this person tunes, counted three ways with the saved tune ("now") and with the sliders ("after Save"),
     so a save holds no surprises. Each store's picture loads once (a few at a time) and is kept for the session. */
  const ALLP = {}; let allBusy = false;
  function tmLoadAll() {
    if (allBusy) return; const todo = tuneTargets().filter(n => !(n in ALLP)); if (!todo.length) return; allBusy = true;
    let i = 0; const next = () => { if (i >= todo.length) return Promise.resolve(); const n = todo[i++];
      return (TM.pics[n] ? Promise.resolve(TM.pics[n]) : storePicture(n)).then(p => { ALLP[n] = p; }, () => { ALLP[n] = { none: true }; }).then(() => { if (TM.open && i % 6 === 0) tmTotals(); return next(); }); };
    Promise.all([next(), next(), next(), next()]).then(() => { allBusy = false; if (TM.open) tmTotals(); });
  }
  function needOf(n, G) {
    const p = ALLP[n] || TM.pics[n]; if (!p || p.none) return null;
    const A = avgWeek(p, G, mondayOf(p.today)); if (!A) return null;
    const N = weekNeed({ num: n, week: A.D, S: p.S, asOf: p.asOf, G, avg: A }); if (!N) return null;
    const M = peopleBy(N), Q = N.sp;
    return { s: N.crew + N.shift, sc: N.crew, ss: N.shift, h: Q ? Q.crew + Q.shift : N.crew + N.shift, hc: Q ? Q.crew : N.crew, hs: Q ? Q.shift : N.shift, m: M.crew + M.shift };
  }
  function tmTotals() {
    const el = $("tmTot"); if (!el) return; tmLoadAll();
    const T = tuneTargets(), done = T.filter(n => n in ALLP || TM.pics[n]), z = () => ({ s: 0, sc: 0, ss: 0, h: 0, hc: 0, hs: 0, m: 0, n: 0 }), now = z(), aft = z();
    done.forEach(n => { const a = needOf(n, guideFor(n)), b = needOf(n, tmGuideFor(n)); if (!a || !b) return; [[now, a], [aft, b]].forEach(([t, x]) => { Object.keys(x).forEach(k => t[k] += x[k]); t.n++; }); });
    const fmt = v => nf0.format(v), chg = (a, b) => a === b ? "" : ` <span class="hmuted">(now ${fmt(a)})</span>`;
    const left = done.length < T.length ? ` <span class="hmuted">· counting ${done.length} of ${T.length}…</span>` : "";
    el.innerHTML = aft.n ? `Across ${aft.n === T.length ? "your " : ""}${aft.n} ${aft.n === 1 ? "store" : "stores"}, LeadMi asks for <b>${fmt(aft.m)}</b> people${chg(now.m, aft.m)}${left}` : `Counting your stores…${left}`;
    const sh = (id, c, s, c0, s0) => { const e = $(id); if (e) e.innerHTML = aft.n ? `<b>${fmt(c + s)}</b> people across ${aft.n} stores: ${fmt(c)} team members, ${fmt(s)} shift managers${c + s !== c0 + s0 ? ` <span class="hmuted">(now ${fmt(c0 + s0)})</span>` : ""}` : ""; };
    sh("tmTotS", aft.sc, aft.ss, now.sc, now.ss); sh("tmTotH", aft.hc, aft.hs, now.hc, now.hs);
  }
  function tmRender() {
    let m = $("tmModal");
    if (!m) { m = document.createElement("div"); m.id = "tmModal"; m.className = "tmback"; document.body.appendChild(m); m.addEventListener("click", tmClick); m.addEventListener("input", tmInput); m.addEventListener("change", tmChange);
      m.addEventListener("focusin", e => { const t = e.target; if (t.dataset && t.dataset.tmsales) { t.value = nf0.format(+t.dataset.full || 0); t.select(); } });   // full number to edit
      m.addEventListener("focusout", e => { const t = e.target; if (t.dataset && t.dataset.tmsales) t.value = usdS(+t.dataset.full || 0); }); }
    const G = tmGuide(), saved = guideFor(TM.stores[0]), dirty = !!TM.touched;
    const S = TM.stores.map(n => tmSections(n));
    m.innerHTML = `<div class="tmbox" role="dialog" aria-label="Tune people formula">
      <div class="tmtop"><h3>Tune people formula</h3> <span class="hnote" id="tmSaved">${esc(storeName(TM.stores[0]))} is saved at: ${usd(saved.spmh)} sales per hour, ${saved.min} people${saved.salesPct ? `, sales ${pctS(saved.salesPct / 100)}` : ""}${saved.fixed ? `, +${saved.fixed} fixed hrs` : ""}${saved.rush ? `, +${saved.rush} at rush` : ""}${saved.expPct ? `, experience ${saved.expPct}%/yr` : ""}${saved.newPct ? `, new hires ${saved.newPct}%` : ""}</span><button class="btn" data-tmclose>Close</button></div>
      <div class="tm2">
        <div class="tmway"><div class="tmwh">By weekly sales</div>
          <div class="hnote">Weekly sales ÷ $1,200 to $1,500 = team members. 2 shift managers, 3 from $1.5M a year, +1 open 24 hours.</div>
          <label class="htsl"><span class="tmtip" tabindex="0" data-tip="Weekly sales per team member.\nBK's rule: $1,500 at $1.5M a year or more, $1,200 under $1.2M, sliding in between.\nHigher = fewer people by weekly sales.">Sales per team member</span> <input id="tmPer" type="range" min="900" max="2100" step="50" value="${+G.perTM || 1500}"><b id="tmPerV">${usd(+G.perTM || 1500)}</b></label>
          <div class="hmuted" id="tmPerS">${+G.perTM ? `small stores ${usd(Math.round(G.perTM * 0.8))}` : ""}</div>
          <div class="tmwt" id="tmTotS"></div></div>
        <div class="tmmid"><div class="tmwh">LeadMi uses</div>
          <input id="tmMix" type="range" min="0" max="100" step="10" value="${mixOf(G.mix)}" aria-label="Blend of the two counts">
          <div class="tmmixl"><span>Weekly sales</span><span>Sales by Man Hour</span></div>
          <div class="tmmixv" id="tmMixV">${mixLabel(mixOf(G.mix))}</div>
          <div class="tmtot" id="tmTot">Counting your stores…</div>
          <button class="btn primary" data-tmsave ${dirty ? "" : "disabled"}>${tuneAll() ? `Save for all ${tuneTargets().length} stores` : `Save for my ${tuneTargets().length} ${tuneTargets().length === 1 ? "store" : "stores"}`}</button></div>
        <div class="tmway"><div class="tmwh">Sales by Man Hour</div>
          <label class="htsl"><span class="tmtip" tabindex="0" data-tip="Sales per hour worked.\nEach day's hours = sales ÷ this number.\nStores with their own target keep it.">Sales per hour</span> <input id="tmSp" type="range" min="25" max="100" step="1" value="${G.spmh}"><b id="tmSpV">${usd(G.spmh)}</b></label>
          ${(() => { const P = hoursPer(TM.stores[0]), coC = P && P.co.crew ? Math.round(P.co.crew.v) : 25, H0 = histOf(TM.stores[0]), r0 = (H0 && H0.ratio) || 1.5;
            return `<label class="htsl"><span class="tmtip" tabindex="0" data-tip="Hours a week per team member.\nStarts at what team members at every store worked in the last 6 weeks of punches.\nLower = more people by Sales by Man Hour.">Hours per team member</span> <input id="tmCrewH" type="range" min="12" max="40" step="1" value="${+G.crewHrs || coC}"><b id="tmCrewHV">${+G.crewHrs || coC}</b><span class="hmuted" id="tmCrewHS">${+G.crewHrs ? `<a href="#" data-tmreset="crewHrs">use punches</a>` : P ? "from punches" : "no punches: 25"}</span></label>
            <label class="htsl"><span class="tmtip" tabindex="0" data-tip="Managers on the clock each open hour, GM included.\nStarts at the company average from punches.\nLower = fewer shift managers and more team members by Sales by Man Hour.">Managers per open hour</span> <input id="tmRatio" type="range" min="1" max="2.5" step="0.1" value="${+G.mgrRatio || r0}"><b id="tmRatioV">${+G.mgrRatio || r0}</b><span class="hmuted" id="tmRatioS">${+G.mgrRatio ? `<a href="#" data-tmreset="mgrRatio">use punches</a>` : H0 ? "from punches" : "guess"}</span></label>`; })()}
          <label class="htsl">Sales outlook <input id="tmPct" type="range" min="-20" max="20" step="1" value="${G.salesPct}"><b id="tmPctV">${G.salesPct > 0 ? "+" : ""}${G.salesPct}%</b></label>
          ${stepCtl("tmNew", "New hires", G.newPct, "More hours for a store with more of its crew hired in the last 90 days.\nFewer with less.")}
          <div class="tmctl"><label>Minimum people each open hour <input id="tmMin" type="number" min="1" max="6" step="1" value="${G.min}" style="width:52px"></label>
          <label>Fixed hrs a day <input id="tmFix" type="number" min="0" max="24" step="0.5" value="${G.fixed}" style="width:60px"></label>
          <label>Rush help, people <input id="tmRush" type="number" min="0" max="4" step="1" value="${G.rush}" style="width:52px"></label></div>
          <div class="tmwt" id="tmTotH"></div></div>
      </div>
      ${directorTunes().map(d => `<div class="hnote tmwarn">${esc(d.name)}'s saved tune still sets ${d.stores.length} ${d.stores.length === 1 ? "store" : "stores"} (saved ${esc(new Date(d.at).toLocaleDateString("en-US", { month: "short", day: "numeric" }))}). Only admins tune now. Saving here replaces it.</div>`).join("")}
      <div class="tmctl tmshared"><span class="hmuted">Moves both counts:</span> ${stepCtl("tmExp", "Team Exp", G.expPct, "More people for a crew newer than the company average.\nFewer for a more experienced one.")}</div>
      <details class="tmchk" id="tmW"${TM.wOpen ? " open" : ""}><summary title="How much each group counts toward a store's Team Exp.&#10;A long-serving GM counts for more than any one team member.&#10;An empty seat's share goes to the others.">Team Exp weighting: ${EXP_GROUPS.map(k => `${EXP_LAB[k]} ${Math.round(expShare(G.expW, k))}%`).join(" · ")}</summary>
        <div class="tmctl">${EXP_GROUPS.map(k => `<label>${EXP_LAB[k] === "Shift" ? "Shift managers" : EXP_LAB[k] === "Team" ? "Team members" : EXP_LAB[k]} <input type="number" min="0" max="100" step="5" data-tmw="${k}" value="${expWeights(G.expW)[k]}" style="width:60px"> %</label>`).join("")}</div>
</details>
      <div class="tmhelp"><span id="tmChain"></span> <span class="hmuted">· <span class="tmtip tmmath" tabindex="0" data-tip="${attr(tmWords(G))}">How hours are figured</span> · <span class="tmtip" tabindex="0" data-tip="${attr(TM_HELP)}">How Team Exp and New hires work</span></span></div>
      <details class="tmchk" id="tmChk" ${TM.chk ? "open" : ""}><summary>Which store numbers go with sales per hour?</summary><div id="tmChkBody" class="hnote">Checking…</div></details>
      <div class="tmviews">Show: ${[["avg", "Average week by day"], ["week", "This week by day"], ["pay", "Pay period by day"], ["month", "Month by week"]].map(([k, l]) => `<button class="btn ${TM.view === k ? "primary" : ""}" data-tmview="${k}">${l}</button>`).join("")}</div>
      <div class="tmcols">${TM.stores.map((n, i) => `<div class="tmcol"><div class="tmhead">${tmColHead(n, i)}</div>${SECS.map(k => `<div class="tms" data-tms="${k}" data-num="${esc(n)}">${S[i][k]}</div>`).join("")}<div class="tms">${tmAdj(n)}</div></div>`).join("")}</div></div>`;
    tmChainLine(); tmTotals();
    const wd = $("tmW"); wd.addEventListener("toggle", () => TM.wOpen = wd.open);
    const ck = $("tmChk"), fill = () => { TM.chk = ck.open; if (ck.open) metricCheck().then(h => { const b = $("tmChkBody"); if (b) b.innerHTML = h; }); };
    ck.addEventListener("toggle", fill); if (ck.open) fill();
    TM.stores.forEach(n => { if (!TM.pics[n]) storePicture(n).then(p => { TM.pics[n] = p; if (TM.open) tmRender(); }).catch(() => { TM.pics[n] = { none: true }; if (TM.open) tmRender(); }); });
  }
  /* "Which store numbers go with sales per hour?" (admins). For every store with Labor Variance weeks,
     line its last-6-week sales per hour worked up against what LeadMi knows about its crew, and rank-correlate
     (Spearman: does the store that's higher on one tend to be higher on the other?). In plain words, with the
     store count, and saying so when the link is weak or there are too few stores to tell. */
  const MIN_STORES = 8;
  function rankOf(a) { const o = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]), r = new Array(a.length); let i = 0;
    while (i < o.length) { let j = i; while (j + 1 < o.length && o[j + 1][0] === o[i][0]) j++; for (let k = i; k <= j; k++) r[o[k][1]] = (i + j) / 2 + 1; i = j + 1; } return r; }
  function spearman(x, y) { const a = rankOf(x), b = rankOf(y), n = a.length, m = (n + 1) / 2; let sab = 0, saa = 0, sbb = 0;
    for (let i = 0; i < n; i++) { sab += (a[i] - m) * (b[i] - m); saa += (a[i] - m) ** 2; sbb += (b[i] - m) ** 2; } return saa && sbb ? sab / Math.sqrt(saa * sbb) : 0; }
  function storeMetrics() {   // {metric: {store: value}} from what's loaded: HR dates, the people list, the latest payroll
    const LMx = root.LM || {}, E = crewExp(tmGuide().expW), M = { exp: {}, fresh: {}, ot: {}, turn: {} };
    if (E) Object.entries(E.by).forEach(([k, s]) => { if (s.n >= 3) { M.exp[k] = s.avg; M.fresh[k] = s.newShare; } });
    const ot = {}; (LMx.payroll || []).forEach(r => { if (/salary/i.test(r.role || "")) return; const o = ot[r.store] || (ot[r.store] = { ot: 0, h: 0 }); o.ot += +r.ot || 0; o.h += (+r.reg || 0) + (+r.ot || 0); });
    Object.entries(ot).forEach(([k, o]) => { if (o.h > 100) M.ot[k] = o.ot / o.h; });
    const since = addDays(new Date().toISOString().slice(0, 10), -90), tn = {};
    Object.values(LMx.people || {}).forEach(p => { if (/salary/i.test(p.payRole || p.role || "")) return; const t = tn[p.store] || (tn[p.store] = { on: 0, left: 0 });
      if (!p.status || /^(active|check)$/.test(p.status)) t.on++; else if (p.status === "inactive" && (p.lastSeen || "") >= since) t.left++; });
    Object.entries(tn).forEach(([k, t]) => { if (t.on >= 5) M.turn[k] = t.left / (t.on + t.left); });
    return M;
  }
  const METRICS = [
    { k: "exp", name: "Team Exp", hi: "more experienced crews", fmt: v => expLabel(v) },
    { k: "fresh", name: "New hires (last 90 days)", hi: "more new hires", fmt: pct0 },
    { k: "ot", name: "Overtime", hi: "more overtime", fmt: v => (v * 100).toFixed(1) + "%", src: "latest payroll" },
    { k: "turn", name: "Turnover (last 90 days)", hi: "more people leaving", fmt: pct0 },
  ];
  function strength(r, n) {
    if (n < MIN_STORES) return { w: "Too few stores to tell", c: "na" };
    const a = Math.abs(r), chance = a < 1.96 / Math.sqrt(n - 1);
    if (a < 0.2 || chance) return { w: a < 0.2 ? "No clear link" : "Weak, could be chance", c: "na" };
    return a >= 0.6 ? { w: "Strong link", c: "ok" } : a >= 0.4 ? { w: "Moderate link", c: "ok" } : { w: "Weak link", c: "warn" };
  }
  function metricCheck() {
    return chainRef().then(c => {
      if (!c) return `<div class="hnote">Load Labor Variance weeks first: the check compares each store's sales per hour worked.</div>`;
      const act = {}, M = storeMetrics(); c.list.forEach(x => act[x.num] = x.act);
      const rows = METRICS.map(m => {
        const ks = Object.keys(act).filter(k => M[m.k][k] != null), n = ks.length;
        if (n < 3) return `<tr><td>${m.name}</td><td colspan="2" class="hmuted">${m.k === "ot" ? "Load a payroll file to include it" : m.k === "turn" ? "Needs more punch history" : "Load the HR report to include it"}</td><td class="hmuted">${n}</td></tr>`;
        const vals = ks.map(k => M[m.k][k]).sort((a, b) => a - b);
        if (vals[0] === vals[vals.length - 1]) return `<tr><td>${m.name}<div class="hmuted">every store ${m.fmt(vals[0])}</div></td><td><span class="pill na">Nothing to compare yet</span></td><td>Every store has the same number so far.</td><td class="hmuted">${n}</td></tr>`;
        const r = spearman(ks.map(k => M[m.k][k]), ks.map(k => act[k])), S = strength(r, n);
        const say = S.c === "na" ? (n < MIN_STORES ? `Need at least ${MIN_STORES} stores with this number.` : "Stores don't line up on this one.")
          : `Stores with ${m.hi} tend to do <b>${r > 0 ? "more" : "less"}</b> sales per hour worked.`;
        return `<tr><td>${m.name}<div class="hmuted">stores range ${m.fmt(vals[0])} to ${m.fmt(vals[vals.length - 1])}</div></td><td><span class="pill ${S.c}">${S.w}</span></td><td>${say}</td><td class="hmuted">${n}</td></tr>`;
      });
      rows.push(`<tr><td>Hours without a manager, shift managers vs goal</td><td colspan="2" class="hmuted">Shown in Coverage; not in this check yet</td><td></td></tr>`);
      return `<table class="hhtab tmtab tmcheck"><tr><th>Number</th><th>Link</th><th>What it means</th><th>Stores</th></tr>${rows.join("")}</table>
        <div class="hnote">Each store's last 6 weeks of sales per hour worked (Labor Variance), lined up against the number. A link only means the two move together, not that one causes the other. Only a strong or moderate link is worth a control in the tuner.</div>`;
    });
  }
  function tmChainLine() {
    chainRef().then(c => { const el = $("tmChain"); if (!el || !c) return; const sp = tmGuide().spmh, k = c.list.filter(x => x.act < sp).length;
      el.innerHTML = `<b class="tmtip" tabindex="0" data-tip="${attr(`${k} of ${c.n} stores sell under ${usd(sp)} per hour worked: this target cuts their hours.\nThe other ${c.n - k} would get more hours.\nThe middle store does ${usd(c.med)} per hour worked. (Half are ${usd(c.p25)} to ${usd(c.p75)})\nFrom the last ${LV_WEEKS} weeks of Labor Variance.`)}">${usd(sp)} trims hours at ${k} of ${c.n} stores</b>`; });
  }
  function tmRefresh(skip) {   // numbers moved: redraw the sections, but leave the box being typed in alone
    const G = tmGuide(), saved = Object.assign({}, DEFAULT_GUIDE, GUIDE);
    const set = (id, t) => { const e = $(id); if (e) e.textContent = t; };
    set("tmSpV", usd(G.spmh)); [["tmExp", G.expPct], ["tmNew", G.newPct]].forEach(([id, v]) => { set(id + "V", STEP_NAMES[stepIdx(+v || 0)]); set(id + "S", stepNote(id, +v || 0)); }); set("tmPctV", (G.salesPct > 0 ? "+" : "") + G.salesPct + "%");
    const mm = document.querySelector(".tmmath"); if (mm) mm.setAttribute("data-tip", tmWords(G));
    const b = document.querySelector("[data-tmsave]"); if (b) b.disabled = !TM.touched;
    const cache = {};
    document.querySelectorAll("[data-tms][data-num]").forEach(el => {
      const n = el.dataset.num, S = cache[n] || (cache[n] = tmSections(n));
      if (skip && el.contains(skip)) {   // keep focus: update the other tiles' sales and numbers only
        const tmp = document.createElement("div"); tmp.innerHTML = S[el.dataset.tms];
        el.querySelectorAll(".tmtile").forEach((t, i) => { const nt = tmp.querySelectorAll(".tmtile")[i]; if (!nt) return; [...t.children].forEach((c, j) => { if (c.contains(skip)) return; c.outerHTML = nt.children[j].outerHTML; }); });
        const nn = el.querySelector(".tmnote"), tn = tmp.querySelector(".tmnote"); if (nn && tn) nn.innerHTML = tn.innerHTML; else if (tn) el.appendChild(tn); else if (nn) nn.remove();
      } else el.innerHTML = S[el.dataset.tms];
    });
    tmChainLine(); tmTotals();
    if (TM.chk) metricCheck().then(h => { const b = $("tmChkBody"); if (b) b.innerHTML = h; });
  }
  function tmInput(e) {
    const t = e.target, g = TM.g;
    if (/^tm(Sp|Pct|Min|Fix|Rush|Exp|New|Per|CrewH|Ratio|Mix)$/.test(t.id) || t.dataset.tmw) TM.touched = true;
    if (t.id === "tmSp") g.spmh = +t.value || g.spmh;
    else if (t.id === "tmPct") g.salesPct = +t.value || 0;
    else if (t.id === "tmMin") g.min = Math.max(1, +t.value || 1);
    else if (t.id === "tmFix") g.fixed = Math.max(0, +t.value || 0);
    else if (t.id === "tmRush") g.rush = Math.max(0, Math.round(+t.value || 0));
    else if (t.id === "tmPer") { g.perTM = +t.value || 0; const b = $("tmPerV"); if (b) b.textContent = usd(g.perTM); const n = $("tmPerS"); if (n) n.textContent = `small stores ${usd(Math.round(g.perTM * 0.8))}`; }
    else if (t.id === "tmCrewH") { g.crewHrs = +t.value || 0; const b = $("tmCrewHV"); if (b) b.textContent = g.crewHrs; const n = $("tmCrewHS"); if (n) n.innerHTML = `<a href="#" data-tmreset="crewHrs">use punches</a>`; }
    else if (t.id === "tmRatio") { g.mgrRatio = +t.value || 0; const b = $("tmRatioV"); if (b) b.textContent = g.mgrRatio; const n = $("tmRatioS"); if (n) n.innerHTML = `<a href="#" data-tmreset="mgrRatio">use punches</a>`; }
    else if (t.id === "tmMix") { g.mix = Math.max(0, Math.min(100, Math.round(+t.value || 0))); const b = $("tmMixV"); if (b) b.textContent = mixLabel(g.mix); }
    else if (t.id === "tmExp") g.expPct = STEPS[+t.value] || 0;
    else if (t.dataset.tmw) { g.expW = Object.assign({}, expWeights(g.expW), { [t.dataset.tmw]: Math.max(0, +t.value || 0) }); const sm = document.querySelector("#tmW summary"); if (sm) sm.textContent = "Team Exp weighting: " + EXP_GROUPS.map(k => `${EXP_LAB[k]} ${Math.round(expShare(g.expW, k))}%`).join(" · "); }
    else if (t.id === "tmNew") g.newPct = STEPS[+t.value] || 0;
    else if (t.dataset.tmadj) { const n = t.dataset.tmadj, v = Math.round(+t.value) || null; TM.adj[n] = v; const b = $("tmOwnV" + n); if (b) b.textContent = usd(v); const c = $("tmOwnC" + n); if (c) c.hidden = false; }
    else if (t.dataset.tmsales) {   // typed sales for one period: the store's whole forecast scales to match
      const n = t.dataset.num, p = TM.pics[n]; if (!p || p.none) return;
      const key = t.dataset.tmsales, keep = TM.k[n]; delete TM.k[n]; const G0 = tmGuide();
      const r = key === "avg" ? avgWeek(p, G0, mondayOf(p.today)) : key === "avgm" ? avgMonth(p, G0) : tmPeriod(p, periodsFor(p.today)[key], G0), base = r ? r.base : 0; const v = parseMoney(t.value); t.dataset.full = Math.round(v); TM.k[n] = base ? Math.max(0, v) / base : keep;
      return tmRefresh(t);
    } else return;
    tmRefresh();
  }
  function tmChange(e) { const t = e.target; if (t.dataset.tmstore == null) return; TM.stores[+t.dataset.tmstore] = t.value; tmRender(); }
  // writes only the given stores' tunes (and the company default, for an all-stores save); the rules refuse anything else
  async function tmSave(stores, top, msg) {
    const S = typeof SESSION !== "undefined" ? SESSION : {}, who = { by: String(S.email || ""), byName: String(S.name || ""), at: Date.now() };
    const patch = Object.assign({}, top || {}, { stores: {} });
    Object.entries(stores).forEach(([n, e]) => patch.stores[n] = Object.assign({}, e, who));
    try {
      await FS.setDoc(FS.doc(FS.db, "config", "labor_guide"), patch, { merge: true });
      const st = Object.assign({}, GUIDE.stores || {}); Object.entries(patch.stores).forEach(([n, e]) => st[n] = e);
      GUIDE = Object.assign({}, GUIDE, top || {}, { stores: st });
      Object.keys(cache).forEach(k => delete cache[k]); TM.touched = false; toast(msg); tmRender(); if (homeVisible()) renderHome();
    } catch (e) { toast("Couldn't save: " + (root.fsErrorText ? fsErrorText(e) : e.message)); }
  }
  function tmSaveAll() {
    const T = tuneTargets(), f = {}; FACTORS.forEach(k => f[k] = +TM.g[k]); f.expW = expWeights(TM.g.expW);
    const stores = {}; T.forEach(n => { const e = GUIDE.stores && GUIDE.stores[n]; stores[n] = Object.assign({}, f, { own: ownOf(n), adj: 0 }); });
    const top = tuneAll() ? Object.assign({}, f, { updatedAt: Date.now() }) : null;
    return tmSave(stores, top, `Saved for ${tuneAll() ? "all " + T.length + " stores" : "your " + T.length + " " + (T.length === 1 ? "store" : "stores")}: ${usd(f.spmh)} sales per hour, ${f.min} people minimum${f.salesPct ? `, sales ${pctS(f.salesPct / 100)}` : ""}${f.fixed ? `, +${f.fixed} fixed hrs` : ""}${f.rush ? `, +${f.rush} at rush` : ""}`);
  }
  function tmClick(e) {
    const t = e.target;
    if (t === $("tmModal") || t.closest("[data-tmclose]")) { TM.open = false; $("tmModal").remove(); return; }
    const rs = t.closest("[data-tmreset]"); if (rs) { e.preventDefault(); TM.g[rs.dataset.tmreset] = 0; TM.touched = tmDirty(TM.g, guideFor(TM.stores[0])); tmRender(); return; }
    if (t.closest("input,select,summary,label")) return;
    if (t.closest("[data-tmsave]")) return tmSaveAll();
    const sa = t.closest("[data-tmsaveadj]");
    if (sa) { const n = sa.dataset.tmsaveadj; if (!canTune(n)) return; const cur = guideFor(n), v = n in TM.adj ? TM.adj[n] : cur.own[n]; delete TM.adj[n];
      const e = {}; FACTORS.forEach(k => e[k] = +cur[k]); e.expW = expWeights(cur.expW); e.own = v; e.adj = 0;
      return tmSave({ [n]: e }, null, v ? `${storeName(n)} saved at ${usd(v)} sales per hour` : `${storeName(n)} follows the company target`); }
    const uc = t.closest("[data-tmusecompany]"); if (uc) { TM.adj[uc.dataset.tmusecompany] = null; tmRefresh(); const d = document.querySelector(`[data-tmadj="${uc.dataset.tmusecompany}"]`); if (d) d.closest(".tms").innerHTML = tmAdj(uc.dataset.tmusecompany); return; }
    const fc = t.closest("[data-tmfc]"); if (fc) { e.preventDefault(); delete TM.k[fc.dataset.tmfc]; tmRender(); return; }
    const v = t.closest("[data-tmview]"); if (v) { TM.view = v.dataset.tmview; tmRender(); }
  }
  /* The store plan's Daily / Weekly switch: Daily is the day by hour, Weekly is the week by day beside last year.
     This browser remembers the last pick. rows: [{ iso, v, l, fc }], fc: v is a forecast; v 0 is blank. */
  const PLAN_KEY = "leadmi_bk_chart";
  const planView = () => { try { return localStorage.getItem(PLAN_KEY) === "week" ? "week" : "day"; } catch (e) { return "day"; } };
  const setPlan = v => { try { localStorage.setItem(PLAN_KEY, v); } catch (e) {} };
  const planSeg = () => `<div class="seg" role="group" aria-label="Plan by day or week">${[["day", "Daily"], ["week", "Weekly"]].map(([v, l]) => `<button type="button" data-plan="${v}" class="${v === planView() ? "on" : ""}" aria-pressed="${v === planView()}">${l}</button>`).join("")}</div>`;
  function weekBars(rows) {
    const top = Math.max(1, ...rows.flatMap(d => [d.v, d.l])), any = f => rows.some(f);
    const bar = (v, cls) => `<i class="${cls}" style="height:${(v / top * 100).toFixed(1)}%"></i>`;
    const words = d => [`${dlab(d.iso)}${holidayOf(d.iso) ? " (" + holidayOf(d.iso) + ")" : ""}`, d.v ? `${d.fc ? "Forecast" : "Sales"}: ${usd(d.v)}` : "", `Last year, ${dlab(addDays(d.iso, -364), { month: "short", day: "numeric" })}: ${d.l ? usd(d.l) : "none"}`].filter(Boolean).join("\n");
    const key = (cls, l) => `<span><i class="${cls}"></i>${l}</span>`;
    return `<div class="wbkey">${any(d => d.l) ? key("ly", "Last year") : ""}${any(d => d.v && !d.fc) ? key("ty", "Sales") : ""}${any(d => d.v && d.fc) ? key("fc", "Forecast") : ""}</div>
      <div class="wbars">${rows.map(d => `<div class="wbd" tabindex="0" role="img" aria-label="${attr(words(d).replace(/\n/g, ". "))}" data-tip="${attr(words(d))}"><div class="wbp">${bar(d.l, "ly")}${bar(d.v, d.fc ? "fc" : "ty")}</div><div class="wbl"><b>${DOWS[dowOf(d.iso)]} ${+d.iso.slice(8)}</b><span>${d.v ? usdK(d.v) : "–"}</span></div></div>`).join("")}</div>`;
  }
  async function openTuner(first) {
    if (root.LM && !root.LM.ready) return toast("Still loading punches and people. Try again in a moment.");
    await loadCrewCo(); await loadHoursCo();
    if (!tunePurview() || tunePurview().length) {} else return toast("Only admins tune.");
    const all = visibleStores().map(n => [n, storeName(n)]).sort((a, b) => a[1].localeCompare(b[1])).map(x => x[0]);
    const mine = tuneTargets();
    const pick = [first].concat(TM.stores, all.filter(n => mine.includes(n)), all).filter((n, i, a) => n && all.includes(n) && a.indexOf(n) === i).slice(0, 3);
    const saved = guideFor(pick[0]), g = {}; FACTORS.forEach(k => g[k] = +saved[k] || 0); g.spmh = +saved.spmh || DEFAULT_GUIDE.spmh; g.min = saved.min; g.expW = expWeights(saved.expW);
    Object.assign(TM, { open: true, g, adj: {}, k: {}, stores: pick, touched: false });
    tmRender();
  }
  function storeView(p) {
    const f = p.days[ui.day] || p.days[0], t = p.days[0], st = t.closed ? HOURS.map(() => 0) : staffPlan(p.num, t.iso, hourly(t));
    const peak = Math.max(0, ...st), todayHours = st.hours || 0;
    const wkChg = p.weekLY ? p.weekCmp / p.weekLY - 1 : null, wkCls = LMTone.ly(wkChg);
    const N = avgNeed(p), NW = N ? (N.thisWeek ? "this week's forecast" : N.sp && N.sp.avgW ? `average week, ${dlab(N.sp.avgW.from, { month: "short", day: "numeric" })} – ${dlab(N.sp.avgW.to, { month: "short", day: "numeric" })}` : "average week") : "";
    const L = p.lab, labCls = L && L.n >= LAB_ENOUGH ? (L.hours - L.sugHours > 4 ? "bad" : L.hours - L.sugHours < -4 ? "warn" : "ok") : "";
    const stale = Math.round((Date.parse(p.today) - Date.parse(p.asOf)) / DAY);
    const A = alertsFor(p);
    let h = `<div class="hvitals">
      <button class="hvt" data-go="day0"><div class="hk">Today · ${DOWS[dowOf(t.iso)]}</div><div class="hv">${t.closed ? "Closed" : usd(t.total)}</div><div class="hs">${t.closed ? esc(t.method) : `forecast sales${t.typical && t.A ? ` · ${pctS(t.total / t.typical - 1)} vs a normal ${DOWS[dowOf(t.iso)]}` : ""}`}</div></button>
      <button class="hvt" data-go="day0"><div class="hk">Suggested labor today</div><div class="hv">${nf0.format(todayHours)} hrs</div><div class="hs">peak ${peak} people · ${t.total && todayHours ? usd(t.total / todayHours) + " sales per labor hour" : ""}</div></button>
      <button class="hvt ${wkCls}" data-go="week"><div class="hk">This week</div><div class="hv">${usdT(p.weekVal)}</div><div class="hs">${wkChg != null ? toned(wkCls, `${pctS(wkChg)} vs same week last year`) : "no last-year sales to compare"}${p.week.some(x => x.actual) ? " · includes actual days" : " · forecast"}</div></button>
      ${(() => { const V = verdict(N), M = peopleBy(N), Q = N && N.sp, H = N && N.have, hv = H ? H.crew + H.shift : null;
        const O = M && Q ? [{ n: N.crew + N.shift, c: N.crew, s: N.shift, l: "by sales", m: peopleBy(N, "sales") }, { n: Q.crew + Q.shift, c: Q.crew, s: Q.shift, l: "by Sales by Man Hour", m: peopleBy(N, "hours") }] : [];
        const tp = (c, sh, m) => attr(needLine(c, sh, hv) + "\n\n" + tipFor(N, m));
        return `<button class="hvt ${V ? V.cls : ""}" data-go="week"><div class="hk tmtip" tabindex="0" data-tip="${attr(`People for ${NW}, so it matches Bench Plan and Tune.${N && !N.thisWeek ? "\nThis week's forecast changes the hours on the schedule, not the hiring goal." : ""}`)}">People needed · ${N && N.thisWeek ? "this week" : "average week"}${M && M.way !== "mix" ? " · " + M.label : ""}</div><div class="hv">${hv != null ? `<span class="hvq">has ${hasN(hv)}</span> ` : ""}<span${M ? ` class="tmtip" tabindex="0" data-tip="${tp(M.crew, M.shift, M)}"` : ""}>${M ? vsHaveT(M.crew + M.shift, hv) : "–"}</span>${O.map(o => ` <span class="hvq tmtip" tabindex="0" data-tip="${tp(o.c, o.s, o.m)}">${vsHaveT(o.n, hv)} ${o.l}</span>`).join("")}</div><div class="hs">${!V ? "no forecast yet" : N.have ? `<b>${esc(V.head)}</b>` : "roster not loaded"}</div></button>`; })()}
      ${p.lv && p.lv.long ? (() => { const w = p.lv.long, V = idealVerdict(w); return `<button class="hvt ${V.cls}" data-go="ideal"><div class="hk">Last ${w.n} weeks vs BK Ideal</div><div class="hv">${toned(V.cls, pctS(w.pct))}</div><div class="hs">${esc(V.head)} · ~${usd(Math.abs(w.dd))} a week</div></button>`; })() : `<button class="hvt ${labCls}" data-go="labor"><div class="hk">Labor vs guide${L ? " · average day" : ""}</div><div class="hv">${L ? (L.hours - L.sugHours >= 0 ? "+" : "") + nf0.format(L.hours - L.sugHours) + " hrs" : "–"}</div><div class="hs">${L ? `${nf0.format(L.hours)} worked vs ${nf0.format(L.sugHours)} suggested, ${labSpan(L)}` : "Load time punches to compare"}</div></button>`}
    </div>`;
    h += `<div class="hgrid2"><div>
      <div class="hcard hplan">${planSeg()}${planView() === "week" ? `<h3>This week's sales<span class="hr">each day beside the same weekday last year</span></h3>${weekBars(p.week.map(x => ({ iso: x.iso, v: x.val, l: tot(p.S, addDays(x.iso, -364)), fc: !x.actual })))}</div>` : `<h3>${f.iso === p.today ? "Today's plan" : dlab(f.iso, { weekday: "long", month: "short", day: "numeric" }) + " plan"}<span class="hr">bars = forecast sales · line = suggested people</span></h3>${f.closed ? `<div class="hnote">Likely closed: ${esc(f.method)}.</div>` : f.shape ? chart(p, ui.day) + hourTable(p, ui.day) : `<div class="hnote">Not enough hourly history yet for this day.</div>`}
        ${f.closed ? "" : `<div class="hnote" style="margin-top:6px;"><span class="tmtip" tabindex="0" data-tip="${attr(`Forecast ${usd(f.total)}: ${f.method}.${f.trend ? `\nThis store is running ${pctS(f.trend - 1)} vs last year.` : ""}\n${spmhWords(staffPlan(p.num, f.iso, hourly(f)), p.num)}\nA guide, not a schedule.`)}">How this is figured</span></div>`}</div>`}
      ${weekCard(p, N, NW)}
      ${idealCard(p)}
      <div class="hcard"><h3>Next 7 days</h3><div class="hdays">${p.days.map((d, i) => { const hs = d.closed ? 0 : staffPlan(p.num, d.iso, hourly(d)).hours || 0; return `<div class="hdy ${i === ui.day ? "on" : ""}" data-day="${i}"><div class="hdd">${i ? DOWS[dowOf(d.iso)] + " " + d.iso.slice(8).replace(/^0/, "") : "Today"}</div><div class="hdm">${d.closed ? "Closed" : usdK(d.total)}</div><div class="hdx">${d.closed ? "" : nf0.format(hs) + " hrs"}${d.holiday ? " · " + esc(d.holiday) : d.typical && d.A && !d.closed ? " · " + pctS(d.total / d.typical - 1) : ""}</div></div>`; }).join("")}</div></div>
    </div><div>
      <div class="hcard"><h3>Heads up<span class="hr">${A.length} item${A.length === 1 ? "" : "s"}</span></h3><div class="halerts">${A.length ? A.map(a => `<div class="hal ${a.c}" ${a.i != null ? `data-day="${a.i}"` : a.lab ? `data-go="labor"` : ""}>${a.t}</div>`).join("") : `<div class="hnote">Nothing unusual coming up.</div>`}</div></div>
      <div class="hnote"><span class="tmtip" tabindex="0" data-tip="${attr(`${stale > 10 ? `Load new sales: these are ${stale} days old, so forecasts lean on last year.\n` : ""}Forecasts were within about 12% a day in testing. (Oct 24 – Dec 18, 2026)`)}">Sales through ${dlab(p.asOf, { month: "short", day: "numeric" })}</span>${stale > 10 ? ` <b class="tmgap over">(${stale} days old)</b>` : ""} · ${p.pr ? `punches through ${dlab(p.pr.to, { month: "short", day: "numeric" })}` : "no punches loaded"}</div>
    </div></div>`;
    return h;
  }
  /* The all-stores table only changes when the date, the sales history, the punches, the staffing
     guide or the store list changes. Its last result is kept in this browser, shown at once on the
     next visit, and only rebuilt when one of those changes. */
  const MV_KEY = "leadmi-home-multi";
  function inputsKey(nums) {
    const P = (root.LM && root.LM.punches) || []; let last = "";
    for (let i = 0; i < P.length; i++) if (P[i].date > last) last = P[i].date;
    const idx = typeof storeIndex !== "undefined" && storeIndex ? Object.keys(storeIndex).length : 0;
    return [todayIso(), stamp(), vstamp(), JSON.stringify(GUIDE), P.length, last, idx, nums.join(",")].join("|");
  }
  let mvShown = "";
  async function multiView(nums, seq) {
    const out = $("homeBody"), key = inputsKey(nums);
    let saved = null; try { saved = JSON.parse(localStorage.getItem(MV_KEY) || "null"); } catch (e) {}
    if (saved && saved.key === key) { if (mvShown !== key || !out.querySelector(".hvitals")) out.innerHTML = saved.html; mvShown = key; return; }
    if (saved && saved.nums === nums.join(",")) out.innerHTML = saved.html.replace('<div class="hvitals">', `<div class="hnote hupd">Updating with the latest sales and punches…</div><div class="hvitals">`);
    else out.innerHTML = `<div class="hcard"><div class="hnote hupd">Building forecasts for ${nums.length} stores…</div></div>`;
    const rows = [];
    for (let i = 0; i < nums.length; i += 6) {
      const part = await Promise.all(nums.slice(i, i + 6).map(n => storePicture(n).catch(e => ({ num: n, err: e.message }))));
      if (seq !== renderSeq) return; rows.push(...part);
      const note = out.querySelector(".hupd"); if (note && !saved) note.textContent = `Building forecasts… ${Math.min(nums.length, i + 6)} of ${nums.length} stores`;
    }
    const ok = rows.filter(r => !r.none && !r.err);
    const sum = (f) => ok.reduce((a, r) => a + (f(r) || 0), 0);
    const tToday = sum(r => r.days[0].closed ? 0 : r.days[0].total), tHrs = sum(r => r.staff.hours || 0), tWeek = sum(r => r.weekVal), tWeekLY = sum(r => r.weekLY), tWeekCmp = sum(r => r.weekCmp);
    const labRows = ok.filter(r => r.lab && r.lab.n >= LAB_ENOUGH), over = labRows.reduce((a, r) => a + Math.max(0, r.lab.hours - r.lab.sugHours), 0);
    const spikes = ok.filter(r => r.spikes.length >= SPIKES).length, otN = ok.reduce((a, r) => a + (r.ot || []).filter(e => e.hours >= 40).length, 0);
    rows.sort((a, b) => (b.days ? b.days[0].total : 0) - (a.days ? a.days[0].total : 0));
    // BK Labor Variance: chain total for an average week of the last 6, and the stores furthest from Ideal
    const lvRows = ok.filter(r => r.lv && r.lv.long), lvW = { ih: 0, ah: 0, ch: 0, id: 0, ad: 0 };
    lvRows.forEach(r => ["ih", "ah", "ch", "id", "ad"].forEach(k => lvW[k] += r.lv.long[k]));
    lvW.pct = lvW.ih ? lvW.ah / lvW.ih - 1 : 0; lvW.dh = lvW.ah - lvW.ih; lvW.dd = lvW.ad - lvW.id; lvW.schPct = lvW.ih ? lvW.ch / lvW.ih - 1 : null; lvW.vsSch = lvW.ch ? lvW.ah / lvW.ch - 1 : null;
    // "furthest off" is judged against the chain's own pace, so a store running like everyone else isn't flagged
    const where = lvRows.map(r => ({ r, off: r.lv.long.pct - lvW.pct })).filter(x => Math.abs(x.off) >= 0.08).sort((a, b) => Math.abs(b.off) - Math.abs(a.off)).slice(0, 6);
    let h = `<div class="hvitals">
      <div class="hvt"><div class="hk">Today · ${ok.length} stores</div><div class="hv">${usdT(tToday)}</div><div class="hs">forecast sales</div></div>
      <div class="hvt"><div class="hk">Suggested labor today</div><div class="hv">${nf0.format(tHrs)} hrs</div><div class="hs">${tHrs ? usd(tToday / tHrs) + " sales per labor hour" : ""}</div></div>
      <div class="hvt ${tWeekLY ? LMTone.ly(tWeekCmp / tWeekLY - 1) : ""}"><div class="hk">This week</div><div class="hv">${usdT(tWeek)}</div><div class="hs">${tWeekLY ? toned(LMTone.ly(tWeekCmp / tWeekLY - 1), `${pctS(tWeekCmp / tWeekLY - 1)} vs same week last year`) + " (stores open both years)" : ""}</div></div>
      ${lvRows.length ? (() => { const V = idealVerdict(lvW); return `<div class="hvt ${V.cls}"><div class="hk">Last 6 weeks vs BK Ideal</div><div class="hv">${toned(V.cls, pctS(lvW.pct))}</div><div class="hs">${nf0.format(Math.abs(Math.round(lvW.dh)))} hrs a week ${lvW.dh > 0 ? "over" : "under"} across ${lvRows.length} stores · ~${usd(Math.abs(lvW.dd))}</div></div>`; })() : `<div class="hvt ${over > 20 ? "bad" : "ok"}"><div class="hk">Hours over the guide</div><div class="hv">${nf0.format(over)} hrs</div><div class="hs">an average day of the last 6 weeks, ${labRows.length} stores with enough punches</div></div>`}
      <div class="hvt ${otN ? "bad" : spikes ? "warn" : "ok"}"><div class="hk">Heads up</div><div class="hv">${spikes + otN}</div><div class="hs">${spikes} store${spikes === 1 ? "" : "s"} with repeated sales spikes · ${otN} people at 40+ hrs in the payroll week, from Monday</div></div>
    </div>
    ${where.length ? `<div class="hcard"><h3>Where to look<span class="hr">last 6 weeks vs BK Ideal, compared with the chain's ${pctS(lvW.pct)}</span></h3><div class="hwhere">${where.map(({ r, off }) => { const w = r.lv.long, V = idealVerdict(w); return `<div class="row" data-store="${esc(r.num)}"><b>${esc(storeName(r.num))}</b><span>${off > 0 ? `${idealPct(w.pct)} ${esc(V.head)}, ${Math.round(off * 100)} points heavier than the chain` : `${idealPct(w.pct)} ${esc(V.head)}, ${Math.round(-off * 100)} points leaner than the chain${w.vsSch != null && w.vsSch < -0.1 ? `; worked ${Math.round(-w.vsSch * 100)}% under its own schedule` : ""}`}</span><span class="hmuted">~${usd(Math.abs(w.dd))} a week</span></div>`; }).join("")}</div></div>` : ""}
    <div class="hcard"><h3>Stores<span class="hr">click a store for its plan</span></h3><div class="htbl"><table class="hst"><tr><th>Store</th><th>Today</th><th>vs normal</th><th>Suggested hrs</th><th>Peak people</th><th>This week</th><th>vs last year</th><th>${lvRows.length ? "vs BK Ideal" : "Labor vs guide"}</th><th>Heads up</th></tr>
    ${(() => {
      const one = (r, g) => {
      if (r.none || r.err) return `<tr${g}><td>${esc(storeName(r.num))}</td><td colspan="8" class="hmuted">${r.err ? "Couldn't load: " + esc(r.err) : "No sales history loaded"}</td></tr>`;
      const d = r.days[0], hrsT = r.staff.hours || 0, L = r.lab, n = alertsFor(r).filter(toLookAt).length;
      return `<tr class="row" data-store="${esc(r.num)}"${g}><td><b>${esc(storeName(r.num))}</b></td><td>${d.closed ? "Closed" : usd(d.total)}</td><td>${d.typical && d.A && !d.closed ? pctS(d.total / d.typical - 1) : ""}</td><td>${nf0.format(hrsT)}</td><td>${Math.max(0, ...r.staff)}</td><td>${usd(r.weekVal)}</td><td>${r.weekLY ? lyPct(r.weekCmp / r.weekLY - 1) : `<span class="hmuted">new</span>`}</td><td>${lvRows.length ? (r.lv && r.lv.long ? idealPct(r.lv.long.pct) : `<span class="hmuted">–</span>`) : (L && L.n >= LAB_ENOUGH ? `<span class="pill ${L.hours - L.sugHours > 4 ? "bad" : L.hours - L.sugHours < -4 ? "warn" : "ok"}">${(L.hours - L.sugHours >= 0 ? "+" : "") + nf0.format(L.hours - L.sugHours)} h</span>` : `<span class="hmuted">–</span>`)}</td><td>${n ? `<span class="pill warn">${n}</span>` : ""}</td></tr>`;
          };
      // With more than one District Manager, each one's stores fold under a summary row; click it to open them in place.
      const dmOf = r => ((root.LM && root.LM.stores || {})[r.num] || {}).dmName || "No District Manager";
      const groups = [...new Set(rows.map(dmOf))].sort((a, b) => (a === "No District Manager") - (b === "No District Manager") || a.localeCompare(b));
      if (groups.length < 2) return rows.map(r => one(r, "")).join("");
      return groups.map(dm => {
        const list = rows.filter(r => dmOf(r) === dm), okL = list.filter(r => !r.none && !r.err), open = ui.open.has(dm), S = f => okL.reduce((a, r) => a + (f(r) || 0), 0);
        const ly = S(r => r.weekLY), cmp = S(r => r.weekCmp), heads = S(r => alertsFor(r).filter(toLookAt).length);
        return `<tr class="hgrp" data-grp="${esc(dm)}" tabindex="0" role="button" aria-expanded="${open}"><td><span class="car">${open ? "▾" : "▸"}</span>${esc(dm)} <span class="hmuted">${list.length} store${list.length === 1 ? "" : "s"}</span></td><td>${usd(S(r => r.days[0].closed ? 0 : r.days[0].total))}</td><td></td><td>${nf0.format(S(r => r.staff.reduce((a, v) => a + v, 0)))}</td><td></td><td>${usd(S(r => r.weekVal))}</td><td>${ly ? lyPct(cmp / ly - 1) : ""}</td><td></td><td>${heads ? `<span class="pill warn">${heads}</span>` : ""}</td></tr>`
          + list.map(r => one(r, ` data-g="${esc(dm)}"${open ? "" : " hidden"}`)).join("");
      }).join("");
    })()}</table></div></div>`;
    out.innerHTML = h; mvShown = key;
    try { localStorage.setItem(MV_KEY, JSON.stringify({ key, nums: nums.join(","), html: h })); } catch (e) {}
  }
  let building = 0;
  async function renderHome() {
    building++; lmWait("sales", true, root.LMOrg && LMOrg.atCs() ? "Loading traffic…" : W().week() ? "Loading sales…" : "Building sales forecasts…");
    try { return await drawHome(); } finally { if (!--building) lmWait("sales", false); }
  }
  async function drawHome() {
    const el = $("homeView"); if (!el) return;
    const seq = ++renderSeq;
    if (root.LMOrg && LMOrg.stores().length && LMOrg.atCs()) {   // C-stores: their own traffic (cstore-sales.js), and none of BK's forecasts
      LMOrg.on("home", () => renderHome());
      el.innerHTML = `<div class="home"><div class="hhead lm-thead"><h2>${esc(LMOrg.at().here.name)}</h2></div><div class="lm-tools" id="homeTools"></div><div id="homeOrg"></div></div>`; LMOrg.csView($("homeOrg"));
      LMCSales.whole().then(I => { const to = LMCSales.through(I); if (seq !== renderSeq || !to) return; const latest = LMCSales.lastWeek(to), from = LMCSales.firstCount(I, LMOrg.at().here.stores.map(s => s.num));
        if (from) W().show(el, W().bar(W().week() || latest, from, latest, "traffic")); if ($("homeTools") && !$("homeTools").innerHTML) $("homeTools").remove(); }).catch(() => {}); return;
    }
    if (!fsOK()) { el.innerHTML = `<div class="home"><div class="hcard"><div class="hnote">Connecting…</div></div></div>`; return; }
    if (!INDEX) await loadMeta();
    if (seq !== renderSeq) return;
    const other = W().week(), seen = other && other !== W().thisWeek() && INDEX ? visibleStores() : [];   // another week needs only sales, not punches or people
    if (seen.length) return drawWeek(el, seen, seq, other);
    await loadCrewCo();   // the company crew average, for anyone who sees only some stores
    await loadHoursCo();  // and the company hours per person and managers per open hour
    if (seq !== renderSeq) return;
    // people counts need this sign-in's punches, people and HR: until they're in, say so rather than show a stand-in (labor.js fires leadmi-data when they land)
    if (root.LM && !root.LM.ready) { el.innerHTML = `<div class="home"><div class="hcard"><div class="hnote">Counting… loading punches and people.</div></div></div>`; return; }
    const nums = visibleStores();
    if (!INDEX || !nums.length) { el.innerHTML = `<div class="home"><div class="hcard"><h3>No sales history yet</h3><div class="hnote">${typeof isAllAdmin === "function" && isAllAdmin() ? "Load hourly sales in Settings → Sales history and forecasts will show up here." : "Forecasts show up here once an admin loads sales history."}</div></div></div>`; return; }
    if (root.LMOrg && LMOrg.stores().length && nums.length > 1) return orgHome(el, nums, seq);
    if (ui.store && !nums.includes(ui.store)) ui.store = null;
    const single = nums.length === 1 ? nums[0] : ui.store;
    const opts = nums.length > 1 ? `<select id="homeStore"><option value="">All my stores (${nums.length})</option>${nums.map(n => [n, storeName(n)]).sort((a, b) => a[1].localeCompare(b[1])).map(([n, nm]) => `<option value="${esc(n)}" ${n === single ? "selected" : ""}>${esc(nm)}</option>`).join("")}</select>` : "";
    el.innerHTML = `<div class="home"><div class="hhead"><h2>${single ? esc(storeName(single)) : "Today"}</h2><span class="hsub">${dlab(todayIso(), { weekday: "long", month: "long", day: "numeric" })}</span>${opts}${(() => { const P = tunePurview(); return P === null || P.length ? `<button class="btn primary" data-tuner>Tune</button>` : ""; })()}</div><div class="lm-tools" id="homeTools"></div><div id="homeBody"><div class="hcard"><div class="hnote">Building the forecast…</div></div></div></div>`;
    showWhen((single ? [single] : nums).map(num => ({ num })), null);
    const sel = $("homeStore"); if (sel) sel.addEventListener("change", () => { ui.store = sel.value || null; ui.day = 0; renderHome(); });
    try {
      if (single) { const p = await storePicture(single); if (seq !== renderSeq) return; $("homeBody").innerHTML = p.none ? `<div class="hcard"><div class="hnote">No sales history loaded for this store yet.</div></div>` : storeView(p); ui.lastPic = p; }
      else await multiView(nums, seq);
    } catch (e) { console.warn("home", e); $("homeBody").innerHTML = `<div class="hcard"><div class="hnote">Couldn't build the forecast: ${esc(root.fsErrorText ? fsErrorText(e) : e.message)}</div></div>`; }
  }
  /* ---------- another week (the controls are in saleswhen.js) ----------
     A week already sold shows its sales beside the same week last year and two years ago. A week still to come has its
     own sales blank and the past years filled in. Nothing here is a forecast. Daily totals come from sales_hourly, and
     from the Labor Variance report for days after it, as in loadStore. */
  const W = () => root.LMSalesWhen, DAYTOTALS = {};   // "num|month" -> { "2026-12-14": sales }
  const spanOf = (kind, num) => ((((INDEX || {})[kind] || {}).stores || {})[num]) || null;
  const firstSale = list => list.map(s => (spanOf(s.cs ? "cstore" : "hourly", s.num) || {}).from).filter(Boolean).sort()[0] || "";
  const lastSale = nums => nums.map(n => [(spanOf("hourly", n) || {}).to, (spanOf("variance", n) || {}).to]).flat().filter(Boolean).sort().pop() || "";
  function monthTotals(num, m) {
    const k = num + "|" + m; return DAYTOTALS[k] || (DAYTOTALS[k] = (async () => {
      const h = spanOf("hourly", num), v = spanOf("variance", num), out = {}, inside = x => !!x && m <= x.to.slice(0, 7) && (!x.from || m >= x.from.slice(0, 7));
      const [H, V] = await Promise.all([inside(h) ? hourlyDoc(num + "_" + m) : null, inside(v) && (!h || m >= h.to.slice(0, 7)) ? cachedDoc("labor_variance", num + "_" + m, monthStamp("variance", m)) : null]);
      Object.entries((V && V.days) || {}).forEach(([dd, x]) => { const iso = m + "-" + dd; if (x.s > 0 && (!h || iso > h.to)) out[iso] = +x.s; });
      Object.entries((H && H.days) || {}).forEach(([dd, x]) => { if (x.t > 0) out[m + "-" + dd] = +x.t; });
      if (lost.has("sales_hourly/" + num + "_" + m) || lost.has("labor_variance/" + num + "_" + m)) { delete DAYTOTALS[k]; throw new Error("not read"); }
      return out;
    })().catch(e => { delete DAYTOTALS[k]; throw e; }));
  }
  async function storeWeek(num, mon) {
    const months = [...new Set([0, -364, -728].flatMap(n => monthsSpan(addDays(mon, n).slice(0, 7), addDays(mon, n + 6).slice(0, 7))))];
    const T = Object.assign({}, ...await Promise.all(months.map(m => monthTotals(num, m))));
    return Object.assign(W().compare(iso => T[iso] || 0, mon, holidayOf), { num });
  }
  /* One store's extras for another week, by day: hours worked and BK Ideal hours where the Labor Variance report covers it, and for
     a week to come LeadMi's forecast and suggested labor. The forecast needs last year's sales around it, which loadStore reads 45 days ahead. */
  async function storeExtras(num, mon) {
    const X = {}, end = addDays(mon, 6), v = spanOf("variance", num);
    if (mon > todayIso()) {
      if (end > addDays(todayIso(), 45)) return X;
      await loadCrewCo(); const D = await loadStore(num); if (D.none || !D.S.size) return X;
      const labor = !root.LM || !!root.LM.ready;   // the hours lean on who's on the crew, so not before people are in
      for (let k = 0; k < 7; k++) { const iso = addDays(mon, k), f = forecastDay(D.S, iso, D.asOf), st = labor && !f.closed && f.shape ? staffPlan(num, iso, hourly(f)) : null;
        X[iso] = { fc: f.closed ? 0 : f.total || 0, closed: f.closed, hrs: st ? st.hours || 0 : null, peak: st ? Math.max(0, ...st) : null }; }
      return X;
    }
    if (!v) return X;
    await Promise.all(monthsSpan(mon.slice(0, 7), end.slice(0, 7)).filter(m => m <= v.to.slice(0, 7) && (!v.from || m >= v.from.slice(0, 7))).map(async m => { const d = await cachedDoc("labor_variance", num + "_" + m, monthStamp("variance", m));
      Object.entries((d && d.days) || {}).forEach(([dd, x]) => { const iso = m + "-" + dd; if (iso >= mon && iso <= end && (x.ah > 0 || x.ih > 0)) X[iso] = { ah: +x.ah || 0, ih: +x.ih || 0 }; }); }));
    return X;
  }
  const CMP_TIP = "Compares days with sales in both years.\nHolidays are left out, because they fall on different weekdays each year.";
  const blankT = t => `<span class="hmuted">${t || "–"}</span>`, money = v => v > 0 ? usd(v) : blankT();
  // why a day has no sales: still to come, not loaded, before the store's first sales, or closed. num: "" for several stores together
  function noSales(num, iso, last) {
    const h = num && spanOf("hourly", num);
    if (iso > todayIso()) return blankT(); if (iso > last) return blankT("Not loaded"); if (h && h.from && iso < h.from) return blankT();
    return blankT(/^(Christmas|Thanksgiving)$/.test(holidayOf(iso)) ? "Closed" : num ? "No sales" : "");
  }
  function weekTiles(t, mon, last, X) {
    const fc = Object.values(X || {}).reduce((a, x) => a + (x.fc || 0), 0);
    const ahead = mon > todayIso(), c = W().change(t), end = addDays(mon, 6), lyEnd = addDays(end, -364), md = iso => dlab(iso, { month: "short", day: "numeric" });
    const tile = (k, v, s, cls) => `<div class="hvt ${cls || ""}" style="cursor:default"><div class="hk">${k}</div><div class="hv">${v}</div><div class="hs">${s}</div></div>`;
    const stores = `${t.n} ${t.n === 1 ? "store" : "stores"}`, had = (n, words) => n < t.n ? `${n} of ${stores}` : words;   // a total from fewer stores says so
    return `${tile("Sales", t.v ? usdT(t.v) : "–", ahead ? "still to come" : last < end ? (last < mon ? "not loaded yet" : `loaded through ${md(last)}`) : stores)}
      ${fc ? tile("Forecast", usdT(fc), "LeadMi's guess, not sales") : ""}${ahead ? "" : tile(`<span class="tmtip" tabindex="0" data-tip="${attr(CMP_TIP)}">vs last year</span>`, c == null ? "–" : toned(LMTone.ly(c), pctS(c)), c == null ? "nothing to compare" : t.n > 1 ? `${t.compared} of ${stores}` : `${t.days.filter(d => d.cmpL).length} of 7 days`, LMTone.ly(c))}
      ${tile("Last year", t.l ? usdT(t.l) : "–", !t.l ? "no sales loaded" : lyEnd > last ? `so far, through ${md(last)}` : had(t.nl, W().span(addDays(mon, -364))))}
      ${tile("2 years ago", t.l2 ? usdT(t.l2) : "–", t.l2 ? had(t.nl2, W().span(addDays(mon, -728))) : "no sales loaded")}`;
  }
  /* Day by day has the same columns every week, with a dash where there's no number, so nothing moves as weeks change. A store has three more:
     the forecast's for a week still to come, hours worked for one that's past. */
  function weekDays(t, mon, num, last, X) {
    X = X || {}; const has = j => Object.values(X).some(x => x[j] > 0), sumX = j => Object.values(X).reduce((a, x) => a + (x[j] || 0), 0);
    const next = has("fc") || (num && mon > todayIso()), was = has("ah") || has("ih") || (num && !next), more = [next && ["Forecast", x => x.closed ? blankT("Closed") : usd(x.fc), () => money(sumX("fc"))], next && ["Suggested hrs", x => x.hrs ? nf0.format(x.hrs) : blankT(), () => sumX("hrs") ? nf0.format(sumX("hrs")) : blankT()], next && ["Peak people", x => x.peak || blankT(), () => Math.max(0, ...Object.values(X).map(x => x.peak || 0)) || blankT()],
      was && ["Hours worked", x => x.ah ? nf0.format(x.ah) : blankT(), () => sumX("ah") ? nf0.format(sumX("ah")) : blankT()], was && ["BK Ideal hrs", x => x.ih ? nf0.format(x.ih) : blankT(), () => sumX("ih") ? nf0.format(sumX("ih")) : blankT()], was && ["vs Ideal", x => x.ih && x.ah ? idealPct(x.ah / x.ih - 1) : blankT(), () => sumX("ah") && sumX("ih") ? idealPct(sumX("ah") / sumX("ih") - 1) : blankT()]].filter(Boolean);
    const heads = more.map(c => `<th>${c[0]}</th>`).join(""), cells = iso => more.map(c => `<td>${X[iso] ? c[1](X[iso]) : blankT()}</td>`).join("");
    const plan = t.v || t.l || has("fc") ? `<div class="hcard"><h3>The week by day<span class="hr">each day beside the same weekday last year</span></h3>${weekBars(t.days.map(d => ({ iso: d.iso, v: d.v || (X[d.iso] || {}).fc || 0, l: d.l, fc: !d.v })))}${num && mon > todayIso() && !has("fc") ? `<div class="hnote" style="margin-top:8px">Forecasts start about 6 weeks before.</div>` : ""}</div>` : "";
    const ahead = mon > todayIso(), c = W().change(t);
    const past = (v, iso) => `<td>${v > 0 ? usd(v) : noSales(num, iso, last)}${holidayOf(iso) ? `<div class="hmuted">${esc(holidayOf(iso))}</div>` : ""}</td>`;
    return `${plan}<div class="hcard"><h3>Day by day<span class="hr">${ahead ? "past years for a week still to come" : "beside the same weekday in past years"}</span></h3>${t.n > 1 && t.l && t.nl < t.n ? `<div class="hnote">Last year has sales for ${t.nl} of these ${t.n} stores.${ahead ? "" : " The change compares only stores and days with both years."}</div>` : ""}<div class="htbl"><table class="hst hdayt hfix"><tr><th>Day</th><th>Sales</th><th>vs last year</th><th>Last year</th><th>2 years ago</th>${heads}</tr>
      ${t.days.map(d => { const hol = holidayOf(d.iso) || holidayOf(addDays(d.iso, -364)); return `<tr><td><b>${DOWS[dowOf(d.iso)]}</b> ${dlab(d.iso, { month: "short", day: "numeric" })}${holidayOf(d.iso) ? `<div class="hmuted">${esc(holidayOf(d.iso))}</div>` : ""}</td><td>${d.v > 0 ? usd(d.v) : noSales(num, d.iso, last)}</td><td>${d.cmpL ? lyPct(d.cmp / d.cmpL - 1) : hol && d.v && d.l ? `<span class="hmuted" tabindex="0" data-tip="${attr(CMP_TIP)}">holiday</span>` : blankT()}</td>${past(d.l, addDays(d.iso, -364))}${past(d.l2, addDays(d.iso, -728))}${cells(d.iso)}</tr>`; }).join("")}
      <tr class="htot"><td><b>Week</b></td><td><b>${money(t.v)}</b></td><td>${c == null ? blankT() : lyPct(c, CMP_TIP)}</td><td><b>${money(t.l)}</b></td><td><b>${money(t.l2)}</b></td>${more.map(c => `<td><b>${c[2]()}</b></td>`).join("")}</tr></table></div></div>`;
  }
  function weekStores(L, mon) {
    return `<div class="hcard"><h3>Stores<span class="hr">click a store to open it</span></h3><div class="htbl"><table class="hst hfix"><tr><th>Store</th><th>Sales</th><th>vs last year</th><th>Last year</th><th>2 years ago</th></tr>
      ${L.slice().sort((a, b) => b.v - a.v || b.l - a.l || b.l2 - a.l2).map(w => { const c = W().change(w); return `<tr class="row" data-store="${esc(w.num)}"><td><b>${esc(storeName(w.num))}</b></td><td>${money(w.v)}</td><td>${c == null ? (w.v && !w.l ? blankT("new") : blankT()) : lyPct(c)}</td><td>${money(w.l)}</td><td>${money(w.l2)}</td></tr>`; }).join("")}</table></div></div>`;
  }
  async function drawWeek(el, nums, seq, mon) {
    const org = !!(root.LMOrg && LMOrg.stores().length && nums.length > 1), have = new Set(nums), P = org ? LMOrg.place() : null, A = org ? LMOrg.at(P) : null;
    if (org) LMOrg.on("home", () => renderHome());
    if (!org && ui.store && !have.has(ui.store)) ui.store = null;
    const one = org ? P.store : nums.length === 1 ? nums[0] : ui.store || "", scope = org ? A.here.stores : (one ? [one] : nums).map(num => ({ num }));
    const want = org ? [...new Set(A.focus.stores.concat(A.here.stores).map(s => s.num))].filter(n => have.has(n)) : scope.map(s => s.num);
    const title = org ? (A.here.kind === "all" ? "All stores" : A.here.name) : one ? storeName(one) : "All my stores";
    const frame = body => { W().hold(el); el.innerHTML = `<div class="home"><div class="hhead lm-thead"><h2>${esc(title)}</h2></div><div class="lm-sum" id="homeSum"></div><div class="lm-tools" id="homeTools"></div>${body}</div>`; if (!org || P.level !== "store" || !body.includes("homeOrg")) showWhen(scope, mon); };
    if (el.querySelector(".when")) { showWhen(scope, mon); el.querySelectorAll("#homeSum, .focus .fm, .leaf, .hcard").forEach(x => { x.style.opacity = .45; }); }   // the week moves at once, so quick clicks all count; the old numbers dim until the new ones are in
    const slow = setTimeout(() => { if (seq === renderSeq && !el.querySelector(".when")) frame(`<div class="hcard"><div class="hnote hupd">Loading sales for ${esc(W().span(mon))}…</div></div>`); }, 200);   // quick ones never flash
    const by = {}, missed = [];
    for (let i = 0; i < want.length; i += 6) {
      await Promise.all(want.slice(i, i + 6).map(n => storeWeek(n, mon).then(w => { by[n] = w; }, () => { missed.push(n); })));
      if (seq !== renderSeq) { clearTimeout(slow); return; }
    }
    const X = one && by[one] ? await storeExtras(one, mon).catch(e => { console.warn("week extras", e); return {}; }) : {};
    clearTimeout(slow); if (seq !== renderSeq) return;
    const listOf = stores => stores.map(s => by[s.num]).filter(Boolean), t = W().sum(listOf(scope)), last = lastSale(scope.map(s => s.num)), ahead = mon > todayIso();
    const oops = missed.length ? `<div class="hcard"><div class="hnote"><b class="c-bad">Couldn't load sales for ${missed.length === 1 ? esc(storeName(missed[0])) : missed.length + " stores"}.</b> ${missed.length === want.length ? "" : "The totals leave them out. "}Reload to try again.</div></div>` : "";
    const days = (w, num) => w ? weekDays(w, mon, num, last, num ? X : null) : "";
    if (!org) { frame(oops + (t.n ? days(t, one) + (one ? "" : weekStores(listOf(scope), mon)) : "")); $("homeSum").innerHTML = t.n ? weekTiles(t, mon, last, X) : ""; return; }
    const sums = {}, agg = n => { const k = n.stores.map(s => s.num).join(); return sums[k] || (sums[k] = W().sum(listOf(n.stores))); };
    const tip = t => t ? ` class="tmtip" tabindex="0" data-tip="${attr(t)}"` : "";
    const brk = (n, f, head) => n.kind === "store" ? "" : LMOrg.tipLines(n, g => { const a = agg(g); return a.n ? f(a) : null; }, head, "");
    const body = n => {
      const a = agg(n), c = W().change(a); if (!a.n) return `<div class="foot"><span class="hmuted">${n.stores.some(s => missed.includes(s.num)) ? "Couldn't load sales" : "No sales history loaded"}</span></div>`;
      const cmp = c == null ? (a.v && !a.l ? blankT("no sales last year") : "") : lyPct(c, brk(n, b => b.cmpL ? { v: b.cmpL - b.cmp, t: pctS(b.cmp / b.cmpL - 1) } : null, "Vs last year, furthest behind first:") || CMP_TIP, " vs LY");
      return `<div class="foot"><span${a.v ? tip(brk(n, b => ({ v: b.v, t: usdK(b.v) }), "Sales that week:")) : ""}>Sales <b>${a.v ? usdK(a.v) : "–"}</b></span><span>${ahead ? blankT("still to come") : cmp}</span></div>
        <div class="foot"><span${a.l ? tip(brk(n, b => b.l ? { v: b.l, t: usdK(b.l) } : null, "The same week last year:")) : ""}>Last year <b>${a.l ? usdK(a.l) : "–"}</b>${a.l && a.nl < a.n ? ` ${blankT(`${a.nl} of ${a.n} stores`)}` : ""}</span><span>${a.l2 ? `2 years ago <b>${usdK(a.l2)}</b>` : ""}</span></div>`;
    };
    const panel = n => `<div class="org-ph"><span class="kind store">Store</span><span class="ttl">${esc(n.name)} <span class="org-num">#${esc(n.num)}</span></span><span class="sub">${esc(n.row.dm)}</span></div><div data-whenrow></div>${oops}${by[n.num] ? days(by[n.num], n.num) : missed.includes(n.num) ? "" : `<div class="hnote">No sales history loaded for this store yet.</div>`}`;
    ui.store = P.store || null; ui.lastPic = null;
    frame(`<div id="homeOrg"></div>`);
    $("homeOrg").innerHTML = LMOrg.chart({ card: body, focus: n => `<div class="fm" style="display:block">${body(n)}</div>`, panel,
      chip: n => { const a = agg(n), c = W().change(a); return c == null ? "" : `<span class="c-${LMTone.ly(c)}" data-tip="${attr("Vs the same week last year.\n" + CMP_TIP)}">${pctS(c)}</span>`; },
      below: t.n ? `<div style="margin-top:14px">${oops}${days(t, "")}${weekStores(listOf(scope), mon)}</div>` : oops });
    if (P.level === "store") showWhen(scope, mon);
    LMOrg.bind($("homeOrg"));
    $("homeSum").innerHTML = t.n ? weekTiles(t, mon, last, X) : "";
  }
  // the week controls, in the tools row. mon: the week on screen, or null for this week
  const showWhen = (stores, mon) => W().show($("homeView"), W().bar(mon || W().thisWeek(), firstSale(stores), W().thisWeek()));

  /* Sales on the shared ladder (org.js): the same levels, cards and order as Bench Plan, Certifications and Closer stores.
     Each card: this week's sales vs last year, last week vs BK Ideal, and people needed (from storePicture and weekNeed,
     so they match the store's own page). An opened store shows its plan right under the row of stores. */
  async function orgHome(el, nums, seq) {
    LMOrg.on("home", () => renderHome());
    const P = LMOrg.place(), A = LMOrg.at(P), have = new Set(nums);
    const tuneBtn = (() => { const T = tunePurview(); return T && T.length ? `<button class="btn primary" data-tuner>Tune</button>` : ""; })();   // all-stores admins tune from Settings
    el.innerHTML = `<div class="home"><div class="hhead lm-thead"><h2>${esc(A.here.kind === "all" ? "Today" : A.here.name)}</h2><span class="hsub">${dlab(todayIso(), { weekday: "long", month: "long", day: "numeric" })}</span>${tuneBtn}</div>
      <div class="lm-sum" id="homeSum"></div><div class="lm-tools" id="homeTools"></div>
      <div id="homeOrg"><div class="hcard"><div class="hnote hupd">Building forecasts…</div></div></div>${P.level === "store" ? "" : `<details class="hcard hmore" style="margin-top:14px"${ui.more ? " open" : ""}><summary><b>Store table and where to look</b></summary><div id="homeBody" style="margin-top:8px"></div></details>`}</div>`;
    if (P.level !== "store") showWhen(A.here.stores, null);
    const more = el.querySelector(".hmore"); if (more) more.addEventListener("toggle", () => { ui.more = more.open; });
    // pictures for every store on a card (or in the row above an opened store)
    const want = [...new Set(A.focus.stores.map(x => x.num).concat(P.store ? [P.store] : []))].filter(n => have.has(n)), pics = {};
    for (let i = 0; i < want.length; i += 6) {
      const part = await Promise.all(want.slice(i, i + 6).map(n => storePicture(n).catch(() => ({ num: n, none: true }))));
      if (seq !== renderSeq) return;
      part.forEach(p => { if (!p.none) pics[p.num] = p; });
      const note = el.querySelector(".hupd"); if (note) note.textContent = `Building forecasts… ${Math.min(want.length, i + 6)} of ${want.length} stores`;
    }
    // A card, its hover tips and the card above it all add up the same stores, so each store and each group is added up once
    const needs = new Map(), needAt = p => { if (!needs.has(p)) { const N = avgNeed(p), M = peopleBy(N); needs.set(p, M ? Object.assign({}, N, { crew: M.crew, shift: M.shift }) : null); } return needs.get(p); }, sums = {};
    const agg = n => { const k = n.stores.map(x => x.num).join(); return sums[k] || (sums[k] = addUp(n)); };
    const addUp = n => {
      const L = n.stores.map(x => pics[x.num]).filter(Boolean), S = f => L.reduce((a, p) => a + (f(p) || 0), 0);
      const lv = L.filter(p => p.lv && p.lv.long), ih = lv.reduce((a, p) => a + p.lv.long.ih, 0), ah = lv.reduce((a, p) => a + p.lv.long.ah, 0);
      const need = L.map(needAt).filter(Boolean);   // same count as Bench Plan and Tune
      const short = need.filter(N => N.have).reduce((a, N) => a + Math.max(0, gapOf(N.crew, N.have.crew)) + Math.max(0, gapOf(N.shift, N.have.shift)), 0);
      return { n: L.length, today: S(p => p.days[0].closed ? 0 : p.days[0].total), hrs: S(p => p.staff.hours || 0), week: S(p => p.weekVal), ly: S(p => p.weekLY), cmp: S(p => p.weekCmp), lv: ih ? ah / ih - 1 : null, ppl: need.reduce((a, N) => a + N.crew + N.shift, 0), short, hasNeed: need.length > 0, hasHave: need.some(N => N.have) };
    };
    // Hover tips: each number on a District Manager's, Director's or the company's card, broken down one level, worst first.
    const brk = (n, f, head, foot) => n.kind === "store" ? [head, foot].filter(Boolean).join("\n") : LMOrg.tipLines(n, g => { const a = agg(g); return a.n ? f(a) : null; }, head, foot);
    const tipA = t => t ? ` tabindex="0" data-tip="${attr(t)}"` : "";
    const body = n => {
      const a = agg(n);
      if (!a.n) return `<div class="foot"><span class="hmuted">No sales history loaded</span></div>`;
      const T = {
        today: brk(n, b => ({ v: b.today, t: usdK(b.today) }), n.kind === "store" ? "Sales forecast for today." : "Today's sales forecast:", ""),
        hrs: brk(n, b => ({ v: b.hrs, t: `${nf0.format(b.hrs)} hrs` }), n.kind === "store" ? "Suggested labor hours for today, from the sales forecast." : "Suggested labor hours today:", ""),
        ly: a.ly ? brk(n, b => b.ly ? { v: b.ly - b.cmp, t: pctS(b.cmp / b.ly - 1) } : null, n.kind === "store" ? "This week so far vs the same days last year." : "Vs last year, furthest behind first:", "") : "",
        short: brk(n, b => b.hasHave && b.short ? { v: b.short, t: String(b.short) } : null, n.kind === "store" || !a.short ? (a.short ? `You should have ${a.short} more ${a.short === 1 ? "person" : "people"} for an average week's sales. (Need ${a.ppl})` : `You have enough people for an average week's sales. (Need ${a.ppl})`) : "Short for an average week's sales (same as Bench Plan):", ""),
        lv: a.lv == null ? "" : brk(n, b => b.lv == null ? null : { v: Math.abs(b.lv), t: pctS(b.lv) }, n.kind === "store" ? "Last 6 weeks: hours worked vs BK Ideal hours." : "Last 6 weeks vs BK Ideal hours, furthest off first:", `${n.kind === "store" ? "" : "All together: "}${LMTone.idealWhy(a.lv)}\n${LMTone.idealRule}`),
      };
      return `<div class="foot"><span class="tmtip"${tipA(T.today)}>Today <b>${usdK(a.today)}</b></span><span><span class="tmtip"${tipA(T.hrs)}>${nf0.format(a.hrs)} hrs</span></span></div>
        <div class="foot"><span>This week <b>${usdK(a.week)}</b></span><span>${a.ly ? lyPct(a.cmp / a.ly - 1, T.ly, " vs LY") : ""}</span></div>
        <div class="foot"><span>${a.hasHave ? (a.short ? `<b class="c-bad tmtip" data-rank="short" data-rankv="${a.short}"${tipA(T.short)}>${a.short} short</b>` : `<span class="c-ok tmtip" data-rank="short" data-rankv="0"${tipA(T.short)}>✓ Staffed</span>`) : a.hasNeed ? `<span class="tmtip" tabindex="0" data-tip="An average week's sales call for ${a.ppl} team members and shift managers.\nLoad the roster to compare with who you have.">${a.ppl} people needed</span>` : ""}</span><span>${idealPct(a.lv, T.lv, " vs Ideal")}</span></div>`;
    };
    const panel = n => {
      const p = pics[n.num];
      const head = `<div class="org-ph"><span class="kind store">Store</span><span class="ttl">${esc(n.name)} <span class="org-num">#${esc(n.num)}</span></span><span class="sub">${esc(n.row.dm)}</span></div><div data-whenrow></div>`;
      if (!p) return head + `<div class="hnote">No sales history loaded for this store yet.</div>`;
      const N = avgNeed(p), V = verdict(N), w = p.lv && p.lv.long, IV = w ? idealVerdict(w) : null, al = alertsFor(p).filter(toLookAt).length;
      return head + LMOrg.lines([
        ["People", [V && N.have ? { text: esc(V.head), tone: V.cls === "ok" ? "ok" : "bad", tip: "People needed for this week's sales, against who's on the roster.\nHire to close the gap." } : null]],
        ["BK Ideal", [IV ? { text: esc(IV.head), tone: IV.cls, tip: IV.sub } : null]],
        ["Heads up", [al ? { text: `${al} heads up`, tone: "warn", tip: "Sales spikes, overtime and other things to look at this week.\nSee Heads up below." } : null], "✓ None"],
      ]) + `<div id="homeBody" style="margin-top:10px">${storeView(p)}</div>`;
    };
    if (P.store) { ui.store = P.store; ui.day = 0; ui.lastPic = pics[P.store] || null; } else { ui.store = null; ui.lastPic = null; }
    $("homeOrg").innerHTML = LMOrg.chart({ card: body, focus: n => `<div class="fm" style="display:block">${body(n)}</div>`, panel,
      chip: n => { const a = agg(n); return a.n && a.lv != null ? `<span class="c-${LMTone.ideal(a.lv)}" data-tip="${attr(`Last 6 weeks: hours worked vs BK Ideal hours.\n${LMTone.idealWhy(a.lv)}\n${LMTone.idealRule}`)}">${pctS(a.lv)}</span>` : ""; } });
    if (P.level === "store") showWhen(A.here.stores, null);
    LMOrg.bind($("homeOrg"));
    // the numbers go in the fixed summary row at every level: a store's own, or the sum of the stores at this level
    const toSum = v => { const S = $("homeSum"); if (v && S) { S.replaceChildren(...v.children); v.remove(); } };
    if (P.level === "store") toSum($("homeOrg").querySelector(".hvitals"));
    else { const list = A.here.stores.map(x => x.num).filter(n => have.has(n)); if (list.length) { await multiView(list, seq); if (seq !== renderSeq) return; toSum($("homeBody") && $("homeBody").querySelector(".hvitals")); } else $("homeBody").innerHTML = ""; }
  }
  function toggleGrp(t) {
    const dm = t.dataset.grp, open = !ui.open.has(dm);
    if (open) ui.open.add(dm); else ui.open.delete(dm);
    t.setAttribute("aria-expanded", open); const c = t.querySelector(".car"); if (c) c.textContent = open ? "▾" : "▸";
    t.parentNode.querySelectorAll("tr[data-g]").forEach(r => { if (r.dataset.g === dm) r.hidden = !open; });
  }
  // on the ladder the vitals already sit in the summary row, so a redrawn store doesn't show them twice
  const dropSum = () => { const S = $("homeSum"), v = $("homeBody").querySelector(".hvitals"); if (S && v) { S.replaceChildren(...v.children); v.remove(); } };
  function onClick(e) {
    if (W().click(e)) {   // the page stays where it is while it redraws: never shorter than what's on screen, and no scrolling to follow what moved
      const v = $("homeView"); v.style.minHeight = innerHeight - v.getBoundingClientRect().top + "px"; v.style.overflowAnchor = "none"; renderHome(); return;
    }
    const pv = e.target.closest("[data-plan]"); if (pv) { setPlan(pv.dataset.plan); if (ui.lastPic) { $("homeBody").innerHTML = storeView(ui.lastPic); dropSum(); const b = $("homeBody").querySelector(`[data-plan="${pv.dataset.plan}"]`); if (b) b.focus({ preventScroll: true }); } return; }
    const t = e.target.closest("tr.hgrp[data-grp]"); if (t) { toggleGrp(t); return; }
    const r = e.target.closest(".row[data-store]"); if (r) { if (root.LMOrg && LMOrg.stores().length) { LMOrg.go({ store: r.dataset.store }); LMOrg.reveal(); return; } ui.store = r.dataset.store; ui.day = 0; renderHome(); root.scrollTo({ top: 0 }); return; }
    const d = e.target.closest("[data-day]"); if (d && ui.lastPic) { ui.day = +d.dataset.day; setPlan("day"); $("homeBody").innerHTML = storeView(ui.lastPic); dropSum(); return; }
    if (e.target.closest("[data-tuner]")) { openTuner(ui.store); return; }
    const g = e.target.closest("[data-go]"); if (!g) return;
    const go = g.dataset.go, num = ui.lastPic && ui.lastPic.num;
    if (go === "day0" && ui.lastPic) { ui.day = 0; setPlan("day"); $("homeBody").innerHTML = storeView(ui.lastPic); dropSum(); }
    else if (go === "labor") { if (num && root.openLaborStore) openLaborStore(num); else if (root.setTab) setTab("labor"); }
    else if (go === "ideal") { const c = $("homeBody").querySelector(".hideal"); if (c) { const d = c.querySelector("details"); if (d) d.open = true; c.scrollIntoView({ behavior: "smooth", block: "center" }); } }
    else if (go === "week" && ui.lastPic) { const c = $("homeBody").querySelector(".hweek"); if (c) c.scrollIntoView({ behavior: "smooth", block: "center" }); }
  }

  function init() {
    const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st);
    const v = $("homeView"); if (v) { v.addEventListener("click", onClick); v.addEventListener("keydown", e => { const t = (e.key === "Enter" || e.key === " ") && e.target.closest("tr.hgrp[data-grp]"); if (t) { e.preventDefault(); toggleGrp(t); } }); }
    // Sales per hour and the minimum people each open hour are set in Tune (Settings → Tune people formula); Settings never writes the tune
    root.addEventListener("leadmi-sales", () => { INDEX = null; Object.keys(cache).forEach(k => delete cache[k]); Object.keys(DAYTOTALS).forEach(k => delete DAYTOTALS[k]); Object.keys(vcache).forEach(k => delete vcache[k]); if (homeVisible()) renderHome(); });
    let t = 0; root.addEventListener("leadmi-data", () => { clearTimeout(t); t = setTimeout(() => { if (homeVisible()) renderHome(); root.dispatchEvent(new Event("leadmi-goals")); }, 400); });   // punches loaded or changed: goals may be ready now
  }
  root.renderHome = renderHome;
  root.LMOpenTuner = () => openTuner(ui.store);   // Settings → Tune people formula
  /* LeadMi's one people count for a store (the saved blend of weekly sales and hours), for Bench Plan's suggested goals
     and Hire badges. Returns { crew, shift, label, why } or null while the store's sales load; "leadmi-goals" fires as
     stores finish loading, so the caller redraws. Goals a manager typed in stay theirs: the caller only uses this
     where nothing was typed. */
  const GOALS = { key: "", v: {} }, GOALQ = new Set(); let goalBusy = false;
  function goalLoad(num) {
    if (ALLP[num] || TM.pics[num] || GOALQ.has(num) || !fsOK()) return; GOALQ.add(num); if (goalBusy) return; goalBusy = true;
    const run = async () => { lmWait("goals", true, "Counting each store's goals…"); if (!INDEX) await loadMeta(); let told = Date.now();
      while (GOALQ.size) { const batch = [...GOALQ].slice(0, 4); await Promise.all(batch.map(n => storePicture(n).then(p => { ALLP[n] = p; }, () => { ALLP[n] = { none: true }; }).then(() => GOALQ.delete(n))));
        if (!GOALQ.size || Date.now() - told > 5000) { told = Date.now(); root.dispatchEvent(new Event("leadmi-goals")); } }   // once, when they are all in; every 5 seconds on a slow connection
      goalBusy = false; lmWait("goals", false); };
    setTimeout(run, 0);
  }
  // true once a store's sales picture has loaded (or is known to be missing), so its LeadMi goal won't change under the caller
  root.LMPeopleGoalReady = num => { num = String(num || ""); return !!(ALLP[num] || TM.pics[num]); };
  // Everything a store's count reads, settled: FindMi's stores, and this sign-in's punches, people and HR (labor.js sets LM.ready
  // once they're all in). Until then LMPeopleGoal says loading, so nobody sees a stand-in number that changes on its own.
  let inputsNow = null;   // asked once per store on every redraw; the answer can't change until the redraw is over
  function goalInputs() {
    const L = root.LM || {}, m = inputsNow;
    if (m && m.G === GUIDE && m.P === L.punches && m.W === L.people && m.r === L.ready && m.s === SIDX()) return m.v;
    if (!m) Promise.resolve().then(() => { inputsNow = null; });
    return (inputsNow = { G: GUIDE, P: L.punches, W: L.people, r: L.ready, s: SIDX(), v: readInputs() }).v;
  }
  function readInputs() {
    const LMx = root.LM, P = (LMx && LMx.punches) || [], idx = Object.keys(SIDX()).length;
    if (!fsOK() || !idx || (LMx && !LMx.ready)) return null;
    if (!fullView() && !HOURS_CO) { loadHoursCo(); return null; }
    return [JSON.stringify(GUIDE.updatedAt || 0), Object.keys(GUIDE.stores || {}).map(n => n + ":" + ((GUIDE.stores[n] || {}).at || 0)).join(","), idx,
      LMx ? LMx.ready : "-", fullView() ? "all" : (HOURS_CO && HOURS_CO.at) || 0, P.length, P.length ? P[0].date + P[P.length - 1].date : "", Object.keys((LMx && LMx.people) || {}).length, root.LMHR && LMHR.loaded() ? 1 : 0].join("|");
  }
  const GOAL_WAIT = { loading: true };
  root.LMPeopleGoal = function (num) {
    num = String(num || ""); if (!num) return null;
    const key = goalInputs(); if (!key) return GOAL_WAIT;
    if (GOALS.key !== key) GOALS.key = key, GOALS.v = {};
    if (num in GOALS.v) return GOALS.v[num];
    const p = ALLP[num] || TM.pics[num]; if (!p) { goalLoad(num); return GOAL_WAIT; }
    let out = null;
    try { const G = guideFor(num), A = !p.none && avgWeek(p, G, mondayOf(p.today)), N = A && weekNeed({ num, week: A.D, S: p.S, asOf: p.asOf, G, goal: true, avg: A }), M = N && peopleBy(N);
      if (M) out = { crew: M.crew, shift: M.shift, label: M.label, why: M.why, from: A.per.from, to: A.per.to, need: weekByHour(A, withExp(G)) }; } catch (e) { out = null; }
    return (GOALS.v[num] = out);
  };
  // Where you are, shared with the other tabs (index.html setTab): a store opens that store, a District Manager unfolds their stores.
  root.LMSalesPlace = {
    get org() { return !!(root.LMOrg && LMOrg.stores().length); },   // on the shared ladder, PLACE is already where you are
    get: () => ({ store: ui.store || "" }),
    set(p) { ui.store = p.store || null; ui.day = 0; if (p.dm) ui.open = new Set([p.dm]); }
  };
  // An average week of the last 6 vs BK Ideal for each store, for the bench page. Reads only the two or three months those weeks fall in.
  const icache = {};
  root.LMIdealWeek = async function (nums) {
    if (!fsOK()) return {};
    if (!INDEX) await loadMeta();
    const vs = ((INDEX || {}).variance || {}).stores || {}, out = {};
    await Promise.all(nums.map(async num => {
      const last = vs[num]; if (!last) return;
      const key = num + "|" + vstamp();
      if (!(key in icache)) icache[key] = (async () => {
        const docs = (await Promise.all(monthsSpan(addDays(last.to, -48).slice(0, 7), last.to.slice(0, 7)).map(m => cachedDoc("labor_variance", num + "_" + m, monthStamp("variance", m))))).filter(Boolean);
        const V = new Map(); docs.forEach(d => Object.entries(d.days || {}).forEach(([dd, x]) => V.set(d.month + "-" + dd, x)));
        const P = V.size ? variancePicture(V) : null, w = P && P.long;
        return w && w.ih ? { from: w.from, to: w.to, pct: w.pct, ih: w.ih, ah: w.ah, dh: w.dh, dd: w.dd } : null;
      })().catch(() => null);
      const w = await icache[key]; if (w) out[num] = w;
    }));
    return out;
  };
  const homeVisible = () => $("homeView") && $("homeView").style.display !== "none";
  root.addEventListener("firebase-ready", () => { if (homeVisible()) renderHome(); });
  root.addEventListener("leadmi-tree", () => { if (homeVisible()) renderHome(); });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})(typeof window !== "undefined" ? window : globalThis);
