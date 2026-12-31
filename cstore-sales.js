/* LeadMi: C-store traffic, on the tab that reads Traffic when only C-stores are on screen.
   Traffic is the number of transactions. Inside sales dollars aren't shown anywhere: they are saved, and only used to spot missing days and holidays.
   Saved by the sales import (sales.js, csDailyDocs) as sales_daily/{code}_{YYYY}, one record per C-store per year.
   Traffic is what C-store labor goes by. A week without counts says so.
   Money orders show how many were sold, not dollars. CStorePro's lottery report has dollars only, so lottery (online and
   instant together) shows in dollars, except on a GM's page; lottery rung up at a register is already in the transactions. Money order dollars are still saved.
   A day with no inside sales, or one nobody entered, is a gap, not a slow day. A catch-up day holds the
   missed days before it, so a week with both is whole. A week still missing a day, or holding last week's, isn't compared with last year.
   Each browser keeps the years it has read and reads one again only after an import that changed that year (sales_index.cstore.yearAt). */
(function (root) {
  "use strict";
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const add = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const day = iso => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const nf = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
  const WEEKS = 8, MONTHS = 12, KEYS = ["t", "i", "lo", "li", "mc", "ma", "mf"];

  /* ---------- working it out (also used by the tests) ---------- */
  // the last full week, Sunday to Saturday, in history that ends on `to`: its Sunday (called `mon` below)
  const lastWeek = to => { const dow = new Date(to + "T12:00:00Z").getUTCDay(); return add(to, -((dow + 1) % 7) - 6); };
  const lastYear = mon => add(mon, -364);   // the same week last year, Sunday against Sunday
  // one store's week. days: { "2026-12-14": {t, i, lo, li, mc, ma, mf, s} }
  // nol, nom: days with sales but no lottery or money order report loaded.
  // tgaps counts days without a transaction count. It's separate from the dollar gaps: a day can have one without the other.
  function week(days, mon, len = 7) {   // len: only the first so many days, for a week still going
    const w = { t: 0, e: 0, tgaps: 0, nol: 0, nom: 0, i: 0, lo: 0, li: 0, mc: 0, ma: 0, mf: 0, gaps: 0, late: 0, out: [], tout: [] };   // out, tout: which days are missing
    const at = k => (days || {})[add(mon, k)], missed = x => !!x && (x.s === "z" || x.s === "n");
    for (let k = 0; k < len; k++) {
      const x = at(k);
      if (!x || x.i == null || missed(x)) { w.gaps++; w.out.push(k); }
      else if (x.s === "c") { let b = k - 1; while (missed(at(b))) b--; if (b < -1 || k === 0) w.late++; else { w.gaps -= k - 1 - b; w.out = w.out.filter(d => d <= b); } }   // the missed days' money is in this week after all, unless some were last week's
      if (!x || !x.t) { w.tgaps++; w.tout.push(k); } else w.e += +x.e || 0;   // e: how much of the day's count fills in hours CStorePro is missing (sales.js, csFill)
      if (x && x.i != null) { if (x.lo == null) w.nol++; if (x.ma == null) w.nom++; }
      if (x) KEYS.forEach(j => w[j] += +x[j] || 0);
    }
    return w;
  }
  // several stores' week together, and the change from last year over the stores with both weeks complete
  // W: { code: { Sunday: transactions } }, a whole week's count, used for last year's week when its days aren't loaded
  // Y: only for a month, the same month last year as { from, len }
  function together(byCode, codes, mon, len = 7, W, Y) {
    const t = { t: 0, e: 0, tgaps: 0, nol: 0, nom: 0, i: 0, lo: 0, li: 0, mc: 0, ma: 0, mf: 0, gaps: 0, n: 0, now: 0, was: 0, compared: 0, tnow: 0, twas: 0, tcompared: 0, mnow: 0, mwas: 0, mcompared: 0, lnow: 0, lwas: 0, lcompared: 0 };   // mnow, mwas: money orders sold. lnow, lwas: lottery dollars
    codes.forEach(c => {
      const w = week(byCode[c], mon, len); if (w.gaps === len && w.tgaps === len) return;
      const y = week(byCode[c], Y ? Y.from : lastYear(mon), Y ? Y.len : len); t.n++; t.e += w.e; t.gaps += w.gaps; t.tgaps += w.tgaps; t.nol += w.nol; t.nom += w.nom; KEYS.forEach(j => t[j] += w[j]);
      if (Y) return monthly(t, byCode[c], mon, len, Y, w, y);
      if (!w.gaps && !w.late && !y.gaps && !y.late) { t.now += w.i; t.was += y.i; t.compared++; if (!w.nom && !y.nom) { t.mnow += w.mc; t.mwas += y.mc; t.mcompared++; } if (!w.nol && !y.nol) { t.lnow += w.lo + w.li; t.lwas += y.lo + y.li; t.lcompared++; } }
      const was = y.tgaps ? len === 7 && ((W || {})[c] || {})[lastYear(mon)] : y.t;
      if (!w.tgaps && was > 0) { t.tnow += w.t; t.twas += was; t.tcompared++; }
    });
    t.vs = t.was > 0 ? t.now / t.was - 1 : null; t.tvs = t.twas > 0 ? t.tnow / t.twas - 1 : null;
    // A few missing days show as missing. With more than a tenth of the days gone the total would only look like a drop, so it isn't shown.
    t.counted = t.t > 0 && t.tgaps <= 0.1 * len * t.n;
    return t;
  }

  // One store's month against last year, added to t. A month with a few days missing in either year is compared without them:
  // the same dates are taken out of both. With more than a tenth of the days gone it isn't compared.
  function monthly(t, days, mon, len, Y, w, y) {
    const day = (from, k) => days[add(from, k)] || {}, less = (from, L, j) => L.reduce((s, k) => s + (+day(from, k)[j] || 0), 0), few = L => L.length <= 0.1 * len;
    const T = [...new Set([...w.tout, ...y.tout])], O = [...new Set([...w.out, ...y.out])], net = (x, from, L, j) => x[j] - less(from, L, j);
    if (few(T) && net(y, Y.from, T, "t") > 0) { t.tnow += net(w, mon, T, "t"); t.twas += net(y, Y.from, T, "t"); t.tcompared++; }
    const odd = O.some(k => day(mon, k).s === "c" || day(Y.from, k).s === "c");   // a catch-up day holds other days' money too, so it can't be taken out
    if (!few(O) || odd || w.late || y.late) return;
    if (!w.nom && !y.nom) { t.mnow += net(w, mon, O, "mc"); t.mwas += net(y, Y.from, O, "mc"); t.mcompared++; }
    if (!w.nol && !y.nol) { ["lo", "li"].forEach(j => { t.lnow += net(w, mon, O, j); t.lwas += net(y, Y.from, O, j); }); t.lcompared++; }
  }
  /* Days for the months. Before June 2026 LeadMi has transactions by the week only, so a week without daily counts is split over its days by each
     day's inside sales (evenly if a day has none). Inside a month that changes nothing: the days add back up to the week. A week that crosses
     two months is an estimate, so its days are marked (e) and the month says About. Tested on July to November 2026, where the real days
     are known, with every week split: a store's month was off by 0.3% on average, 1.3% at most. */
  function byDay(D, W) {
    const out = {};
    Object.keys(D).forEach(c => {
      const o = out[c] = Object.assign({}, D[c]);
      Object.entries((W || {})[c] || {}).forEach(([sun, v]) => {
        const L = Array.from({ length: 7 }, (_, k) => add(sun, k)); if (!(v > 0) || L.some(d => (o[d] || {}).t > 0)) return;
        const i = L.map(d => +(o[d] || {}).i || 0), all = i.reduce((a, b) => a + b, 0), split = i.every(x => x > 0), cross = L[0].slice(0, 7) !== L[6].slice(0, 7);
        L.forEach((d, k) => { const t = split ? v * i[k] / all : v / 7; o[d] = Object.assign({}, o[d], { t, e: cross ? t : 0 }); });
      });
    });
    return out;
  }

  // Traffic totals for a whole period -> what an average day looks like. first: the store's first day in the daily sales, when it opened partway through.
  // The newest period wins; of periods ending the same day, the longest. They can overlap, so they're never added together.
  function typical(doc, first) {
    const p = Object.values((doc && doc.traffic) || {}).sort((a, b) => a.to < b.to ? 1 : a.to > b.to ? -1 : a.from < b.from ? -1 : 1)[0]; if (!p) return null;
    const from = first && first > p.from && first <= p.to ? first : p.from, days = Math.round((Date.parse(p.to) - Date.parse(from)) / 864e5) + 1, h = p.h.map(v => v / days);
    return { from, to: p.to, days, h, day: h.reduce((a, b) => a + b, 0) };
  }

  // Daily counts -> an average week: each weekday averaged on its own, store by store, then added up. Only counted days
  // are averaged, so a day without a count is left out, never a zero. A store with no count for some weekday is left out whole.
  function weekly(byCode, codes, from, to) {
    const h = Array(7).fill(0), dates = [], per = [];   // h: Sunday first
    codes.forEach(c => {
      const sum = Array(7).fill(0), n = Array(7).fill(0), mine = [];
      Object.entries((byCode || {})[c] || {}).forEach(([iso, x]) => { if (!(x.t > 0) || x.e || iso < from || iso > to) return; const k = new Date(iso + "T12:00:00Z").getUTCDay(); sum[k] += +x.t; n[k]++; mine.push(iso); });
      if (n.some(v => !v)) return;
      sum.forEach((v, k) => h[k] += v / n[k]); per.push(mine.length); dates.push(...mine);
    });
    if (!per.length) return null;
    dates.sort(); const a = dates[0], b = dates[dates.length - 1];
    return { n: per.length, from: a, to: b, span: Math.round((Date.parse(b) - Date.parse(a)) / 864e5) + 1, least: Math.min(...per), most: Math.max(...per), h, week: h.reduce((x, y) => x + y, 0) };
  }

  /* ---------- reading it ---------- */
  let idx = null, asked = null, mem = {}, dbp = null;
  const idb = () => dbp || (dbp = new Promise(res => { try { const r = indexedDB.open("leadmi-cs-sales", 1); r.onupgradeneeded = () => r.result.createObjectStore("docs"); r.onsuccess = () => res(r.result); r.onerror = () => res(null); } catch (e) { res(null); } }));
  const kept = async id => { const d = await idb(); if (!d) return null; return new Promise(res => { try { const q = d.transaction("docs").objectStore("docs").get(id); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); } catch (e) { res(null); } }); };
  const keep = async (id, v) => { const d = await idb(); if (d) try { d.transaction("docs", "readwrite").objectStore("docs").put(v, id); } catch (e) {} };
  function whole() {
    if (idx) return Promise.resolve(idx);
    const I = root.LeadMiSalesIndex; if (I) return Promise.resolve(idx = I);
    return asked || (asked = FS.getDoc(FS.doc(FS.db, "config", "sales_index")).then(s => idx = (s.exists() && s.data()) || {}).finally(() => { asked = null; }));
  }
  const index = () => whole().then(I => I.cstore || {});
  // the last day with transaction counts, and the first day any of these stores has one
  const through = W => (W.cstoreHours || W.cstore || {}).to || "";
  const firstCount = (W, codes) => [W.cstoreHours, W.cstoreTraffic].flatMap(x => codes.map(c => (((x || {}).stores || {})[c] || {}).from)).filter(Boolean).sort()[0] || "";
  async function readYear(id, at) {
    const hit = await kept(id); if (hit && hit.at === at) return hit.data;
    const s = await FS.getDoc(FS.doc(FS.db, "sales_daily", id)), data = s.exists() ? s.data() : null; keep(id, { at, data }); return data;
  }
  // { code: { iso: day } } for these C-stores and years. Only years the import has for a store are asked for.
  async function load(codes, years) {
    const I = await index(), out = {};
    await Promise.all(codes.map(async c => {
      const has = (I.stores || {})[c]; out[c] = {}; if (!has) return;
      await Promise.all([...new Set(years)].filter(y => y >= has.from.slice(0, 4) && y <= has.to.slice(0, 4)).map(async y => {
        const id = c + "_" + y, at = (I.yearAt || {})[y] || 0, k = id + "|" + at;
        const d = await (mem[k] || (mem[k] = readYear(id, at).catch(e => { delete mem[k]; throw e; })));
        Object.entries((d && d.days) || {}).forEach(([md, x]) => out[c][y + "-" + md] = x);
      }));
    }));
    return out;
  }

  const readTraffic = (c, at) => { const id = c + "_traffic", k = id + "|" + at; return mem[k] || (mem[k] = readYear(id, at).catch(e => { delete mem[k]; throw e; })); };
  // the traffic periods that are exactly one week, Sunday to Saturday -> { Sunday: transactions }. Older Monday to Sunday ones are skipped, never mixed in
  const weekTotals = doc => Object.fromEntries(Object.values((doc && doc.traffic) || {}).filter(p => add(p.from, 6) === p.to && new Date(p.from + "T12:00:00Z").getUTCDay() === 0).map(p => [p.from, p.h.reduce((a, v) => a + v, 0)]));
  async function weekCounts(codes) {
    const X = (await whole()).cstoreTraffic || {}, out = {};
    await Promise.all(codes.filter(c => (X.stores || {})[c]).map(async c => { out[c] = weekTotals(await readTraffic(c, X.at)); }));
    return out;
  }
  // { code: typical day } for the C-stores with traffic loaded. D: their daily sales, if loaded, for the day a store opened
  async function traffic(codes, D) {
    const W = await whole(), X = W.cstoreTraffic || {}, I = W.cstore || {}, out = {};
    await Promise.all(codes.filter(c => (X.stores || {})[c]).map(async c => {
      const d = await readTraffic(c, X.at);
      const days = Object.entries((D || {})[c] || {}).filter(([, x]) => x.i > 0).map(x => x[0]).sort(), has = (I.stores || {})[c], t = typical(d, days.length && has && days[0] > has.from ? days[0] : ""); if (t) out[c] = t;
    }));
    return out;
  }
  // several stores' typical days added up
  function addUp(X) {
    const L = Object.values(X); if (!L.length) return null;
    const from = L.map(t => t.from).sort()[0], to = L.map(t => t.to).sort().pop();
    return { n: L.length, from, to, day: L.reduce((a, t) => a + t.day, 0), h: Array.from({ length: 24 }, (_, k) => L.reduce((a, t) => a + t.h[k], 0)) };
  }

  /* ---------- showing it ---------- */
  const pct = v => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(Math.round(v * 100)) + "%";
  const vs = (v, words) => v == null ? "" : `<b class="c-${root.LMTone ? root.LMTone.ly(v) : ""}">${pct(v)}</b>${words}`;
  // a week with only some of its money orders loaded shows none of them, since a part would look like a drop
  const orders = t => t.nom ? "–" : nf.format(t.mc);
  // Money orders against last year. With only a handful last year a percent swings wildly (1 to 3 is +200%), so the two counts are given instead.
  const FEW = 20;
  const ordersVs = (t, words, short) => t.nom || !t.mcompared ? "" : t.mwas >= FEW ? vs(t.mnow / t.mwas - 1, words) : t.mcompared === t.n ? `${nf.format(t.mwas)} ${short ? "LY" : "last year"}` : `${nf.format(t.mnow)} vs ${nf.format(t.mwas)} ${short ? "LY" : "last year"}`;
  const missing = n => n ? `${n} ${n === 1 ? "day" : "days"} missing` : "";
  const missingLine = (n, what) => n ? `<div class="foot"><span>${n} ${n === 1 ? "day" : "days"} of ${what} missing</span></div>` : "";
  const span = mon => `${day(mon)} to ${day(add(mon, 6))}`;
  const yearsFor = mons => mons.flatMap(m => [m, add(m, 6), lastYear(m), add(lastYear(m), 6)]).map(d => d.slice(0, 4));
  const NONE = `<div class="foot"><span>No traffic loaded yet</span></div>`, NOCOUNT = `<div class="foot"><span>No transaction counts for this week</span></div>`;
  const tile = (l, v, s) => `<div class="stat"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${s}</div></div>`;
  const avgTile = t => tile("Transactions a day", nf.format(t.day), `average, ${day(t.from)} to ${day(t.to)}`);
  /* Badges on the cards, like Bench Plan's. rank: what cardsort.js sorts a District Manager's stores by, v: the number.
     A store with a day missing shows an estimate, its counted days plus its average day for each missing one, so its number and its place line up with the stores that have a full week. */
  const badge = (text, tone, tip, rank, v) => `<span class="pill ${tone} tmtip" style="text-decoration:none" tabindex="0"${rank ? ` data-rank="${rank}" data-rankv="${v}"` : ""} data-tip="${esc(tip)}">${text}</span>`;
  const about = t => (t.e ? "About " : "") + nf.format(t.t), guess = t => t.e ? `\nCStorePro is missing some hours. About ${nf.format(t.e)} of this is the usual count for those hours.` : "";
  const countBadge = (n, tip, rank, text) => badge(text || nf.format(n), "info", tip, rank, n);
  // Why a store's line is blank, when it won't fill in by itself. No digits in the words: cardsort.js would sort by them.
  const says = (text, tip) => `<span class="tmtip" tabindex="0" data-tip="${esc(tip)}">${text}</span>`;
  function why(what, t, codes, D, I, mon, P = { unit: "week", len: 7, ly: lastYear(mon), lyLen: 7 }) {
    if (codes.length !== 1 || !t.n) return ""; const c = codes[0], from = Object.keys(D[c] || {}).sort()[0] || "", ly = P.ly, u = P.unit, days = n => `${n} ${n === 1 ? "day" : "days"}`;
    if (from > add(ly, P.lyLen - 1) && ly >= (I.from || "")) return says("Not open then", `This store's first day in CStorePro is ${day(from)}, ${from.slice(0, 4)}, so there's no last year to compare with yet.`);
    if (what === "t") return t.tgaps ? says("Days missing", `CStorePro has too little for ${days(t.tgaps)} of this ${u}, so it can't be compared fairly.`) : says("No counts then", `CStorePro has no complete transaction count for this store for the same ${u} last year.`);
    const was = week(D[c], ly, P.lyLen); return t.gaps ? says("Days missing", `${days(t.gaps)} of this ${u} aren't entered in CStorePro, so it can't be compared fairly.`) : was.gaps ? says("Days missing then", `CStorePro has nothing for ${days(was.gaps)} of the same ${u} last year, so it can't be compared fairly.`) : was.late || week(D[c], mon, P.len).late ? says("Can't compare", `One of these two ${u}s includes a day from the ${u} before, entered late in CStorePro.`) : "";
  }
  const unentered = t => t.gaps ? `\n${t.gaps} ${t.gaps === 1 ? "day isn't" : "days aren't"} entered in CStorePro, so this may be low.` : "";
  // a store the CStorePro files don't cover, like the car washes
  const absent = I => Object.keys(I.stores || {}).length ? `<div class="foot"><span>CStorePro has no traffic for this location</span></div>` : NONE;
  const lyBadge = (v, tip, rank) => badge(pct(v), root.LMTone ? root.LMTone.ly(v) : "na", tip, rank, Math.round(v * 100));
  // One store sells too few money orders for a percent, so its badge is how many more or fewer than last year. It gets a color only from FEW up.
  function ordersBadge(t, tip) {
    if (t.nom || !t.mcompared) return ""; const d = t.mnow - t.mwas;
    if (t.n === 1) return badge(d ? `${d > 0 ? "+" : "−"}${nf.format(Math.abs(d))}` : "Same", t.mwas >= FEW && root.LMTone ? root.LMTone.ly(d / t.mwas) : "na", `${nf.format(t.mwas)} sold the same week last year.\n${tip}`, "orders vs ly", d);
    return t.mwas >= FEW ? lyBadge(t.mnow / t.mwas - 1, tip, "orders vs ly") : badge(ordersVs(t, "", true), "na", tip);
  }
  // Lottery, on the cards and an opened store. A week with only some of its lottery loaded shows none of it, like money orders.
  const LOTTERY = "Lottery sold, online and instant together, in dollars. CStorePro doesn't count tickets.";
  const lotteryOf = t => t.n && !t.nol && t.gaps < 7 * t.n ? "$" + nf.format(t.lo + t.li) : "–";
  const lotteryBadge = (t, when) => lotteryOf(t) === "–" ? "" : badge(lotteryOf(t), "info", `${when}.\n${LOTTERY}${unentered(t)}`, "lottery", Math.round(t.lo + t.li));
  const lotteryLy = (t, tip) => t.nol || !(t.lwas > 0) ? "" : lyBadge(t.lnow / t.lwas - 1, tip, "lottery vs ly");
  const lotteryVs = (t, words) => t.nol || !(t.lwas > 0) ? "" : vs(t.lnow / t.lwas - 1, words);
  const lotteryOn = () => !(root.LMGm && root.LMGm.on());   // a GM's page shows no dollars
  // a card's lines, always these six: a count and how it compares with last year (dmcard.js)
  const lines = (tx, txLy, mo, moLy, lo, loLy) => root.LMDmCard ? root.LMDmCard.lines([["Transactions", tx], ["vs last year", txLy], ["Money orders", mo], ["vs last year", moLy], ["Lottery", lo], ["vs last year", loLy]], "far") : [tx, txLy, mo, moLy, lo, loLy].join(" ");
  const avgBadge = (t, codes) => (badge(`About ${nf.format(t.day * 7)}`, "info", `An estimate for a week, not a count: the average day (${nf.format(t.day)}, ${day(t.from)} to ${day(t.to)}) times 7.\n${COVERS}${t.n < codes.length ? `\nFrom ${t.n} of ${codes.length} stores.` : ""}`, "transactions", t.day * 7));
  const partBadge = (t, avg) => { const v = t.t + avg.day * t.tgaps; return badge(`About ${nf.format(v)}`, "info", `An estimate: ${nf.format(t.t)} counted, plus the store's average day (${nf.format(avg.day)}) for each of the ${t.tgaps} missing.\n${COVERS}`, "transactions", v); };
  const COVERS = "Counts purchases with something other than gas in them. Lottery is included. Pay-at-the-pump and gas-only customers aren't counted.";
  const hour = h => (h % 12 || 12) + (h < 12 ? "am" : "pm");
  const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"], VIEW = "leadmi_cs_chart";
  const view = () => { try { return localStorage.getItem(VIEW) === "week" ? "week" : "day"; } catch (e) { return "day"; } };
  const few = v => v < 10 ? String(Math.round(v * 10) / 10) : nf.format(v);
  // one bar per value, the busiest one darker. name, tip: what a bar is called and what its hover says
  const bars = (L, name, tip) => { const top = Math.max(...L, 0.1), peak = L.indexOf(Math.max(...L)); return `<div style="display:flex;gap:2px;align-items:flex-end;height:120px;border-bottom:1px solid var(--line)">${L.map((v, k) => `<div tabindex="0" role="img" aria-label="${name(k)}: ${few(v)} transactions" data-tip="${tip(k)}: about ${few(v)} transactions" style="flex:1;height:100%;display:flex;align-items:flex-end"><div style="width:100%;height:${(v / top * 100).toFixed(1)}%;background:var(--navy);opacity:${k === peak ? 1 : .55};border-radius:4px 4px 0 0"></div></div>`).join("")}</div>`; };
  // The traffic chart: an average day by hour, or an average week by day once daily counts are loaded. t: the typical day, w: the average week or null.
  // Both are drawn and one is hidden, so switching is instant. This browser remembers the last pick.
  function chart(t, w, codes) {
    const now = w ? view() : "day", peak = L => L.indexOf(Math.max(...L));
    const part = (v, title, sub, body) => `<div data-csview="${v}"${v === now ? "" : " hidden"}><div class="l" style="font-weight:700;margin-bottom:2px">${title}</div><div class="sub" style="margin-bottom:10px">${sub}</div>${body}</div>`;
    const daily = part("day", "Average transactions by hour", `Busiest at ${hour(peak(t.h))}, about ${few(t.h[peak(t.h)])} an hour. Average day, ${day(t.from)} to ${day(t.to)}. ${COVERS}`,
      bars(t.h, hour, h => `${hour(h)} to ${hour((h + 1) % 24)}`) + `<div class="sub" aria-hidden="true" style="display:flex;margin-top:4px">${[0, 3, 6, 9, 12, 15, 18, 21].map(h => `<span style="flex:1">${hour(h)}</span>`).join("")}</div>`);
    if (!w) return `<div style="margin:0 0 16px">${daily}</div>`;
    const days = w.least === w.most ? w.most : `${w.least} to ${w.most}`, each = w.n > 1 ? " per store" : "";
    const based = w.least < w.span ? `Based on ${days} counted days${each} between ${day(w.from)} and ${day(w.to)}; the other days aren't loaded.` : `Average week, ${day(w.from)} to ${day(w.to)}.`;
    const weekly = part("week", "Average transactions by day", `Busiest on ${DAYS[peak(w.h)]}, about ${few(w.h[peak(w.h)])}. About ${few(w.week)} a week. ${based}${w.n < codes.length ? ` From ${w.n} of ${codes.length} stores.` : ""} ${COVERS}`,
      bars(w.h, k => DAYS[k], k => DAYS[k]) + `<div class="sub" aria-hidden="true" style="display:flex;gap:2px;margin-top:4px;text-align:center">${w.h.map((v, k) => `<span style="flex:1">${DAYS[k].slice(0, 3)}<br><b>${few(v)}</b></span>`).join("")}</div>`);
    return `<div style="margin:0 0 16px"><div class="seg" role="group" aria-label="Transactions chart" style="margin-bottom:8px">${[["day", "Daily"], ["week", "Weekly"]].map(([v, l]) => `<button type="button" data-cschart="${v}" class="${v === now ? "on" : ""}" aria-pressed="${v === now}">${l}</button>`).join("")}</div>${daily}${weekly}</div>`;
  }
  function pick(v) {
    try { localStorage.setItem(VIEW, v); } catch (e) {}
    document.querySelectorAll("[data-cschart]").forEach(b => { const on = b.dataset.cschart === v; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on);
      if (on) b.parentElement.parentElement.querySelectorAll("[data-csview]").forEach(p => { p.hidden = p.dataset.csview !== v; }); });
  }
  /* A week picked with the back and forward buttons (saleswhen.js), beside the same week in past years. A week still going is
     compared over the days loaded so far; a week still to come is blank, with the past years filled in. */
  async function weekHtml(kind, codes, I, mon, to) {
    const mine = codes.filter(c => (I.stores || {})[c]); if (!mine.length) return absent(I);
    const ly = lastYear(mon), ly2 = lastYear(ly), D = await load(mine, [mon, ly, ly2].flatMap(m => [m, add(m, 6)]).map(d => d.slice(0, 4)));
    const len = Math.max(0, Math.min(7, Math.round((Date.parse(to) - Date.parse(mon)) / 864e5) + 1)), now = root.LMSalesWhen.thisWeek(), ahead = mon > now;
    const lyLen = Math.max(0, Math.min(7, Math.round((Date.parse(to) - Date.parse(ly)) / 864e5) + 1));   // a year ahead, "last year" is a week still going
    const none = together({}, [], mon), W = await weekCounts(mine), a = len ? together(D, mine, mon, len, W) : none, b = lyLen ? together(D, mine, ly, lyLen) : none, c = together(D, mine, ly2);
    // a whole week whose days aren't loaded: its week totals, when nearly every store open that week has one. A store CStorePro has no past
    // weeks for at all (Riverfront) doesn't hold back the others, but still counts as days missing.
    [[a, mon, len], [b, ly, lyLen], [c, ly2, 7]].forEach(([t, m, n]) => {
      if (n < 7 || t.counted) return; const L = mine.filter(x => week(D[x], m).gaps < 7), have = L.map(x => (W[x] || {})[m]).filter(v => v > 0);
      const late = L.filter(x => Object.keys(W[x] || {}).length); if (have.length && late.length - have.length <= 0.1 * late.length) { t.t = have.reduce((x, v) => x + v, 0); t.e = 0; t.tgaps = 7 * (L.length - have.length); t.counted = true; }
    });
    const dash = "–", T = t => t.counted ? about(t) : dash, when = m => root.LMSalesWhen.span(m);
    const M = t => t.n && !t.nom && t.gaps < 7 * t.n ? nf.format(t.mc) : dash, mo = a.mwas > 0 ? a.mnow / a.mwas - 1 : null;   // traffic, so how many were sold, not how much
    const state = ahead ? "still to come" : !len ? "not loaded yet" : len < 7 ? `loaded through ${day(to)}` : "", soFar = lyLen && lyLen < 7 ? `, through ${day(to)}` : "";
    const some = n => n < codes.length ? `\nCompared at ${n} of ${codes.length} stores, the ones with ${len < 7 ? "the same days" : "both weeks"} complete.` : "", seen = a.counted || b.counted || c.counted;
    if (kind === "card") {
      const tip = (l, f, n) => `${l} vs the same week last year, ${when(ly)}${soFar}.${b.n && f(b) !== dash ? `\n${f(b)} last year.` : ""}${c.n && f(c) !== dash ? `\n${f(c)} two years ago.` : ""}${some(n)}`;
      const past = (f, v, rank) => b.n && f(b) !== dash ? badge(`${f(b)} last year`, "na", `${when(ly)}${soFar}.`, rank, v) : "";
      const L = lines(a.counted ? countBadge(a.t, `${when(mon)}.\n${COVERS}${guess(a)}`, "transactions", about(a)) : "", a.counted && a.tvs != null ? lyBadge(a.tvs, tip("Transactions", T, a.tcompared), "transactions vs ly") : past(T, b.t, "transactions last year") || why("t", a, codes, D, I, mon),
        a.n && M(a) !== dash ? countBadge(a.mc, `${when(mon)}.\nHow many money orders were sold.${unentered(a)}`, "orders") : "", (M(a) !== dash && ordersBadge(a, tip("Money orders", M, a.mcompared))) || past(M, b.mc, "orders last year") || why("m", a, codes, D, I, mon),
        lotteryBadge(a, when(mon)), lotteryLy(a, tip("Lottery", lotteryOf, a.lcompared)) || past(lotteryOf, Math.round(b.lo + b.li), "lottery last year") || why("l", a, codes, D, I, mon));
      return L + (seen ? missingLine(a.n ? a.tgaps : 0, "transactions") : NOCOUNT) + (state && !ahead ? `<div class="foot"><span>${state[0].toUpperCase() + state.slice(1)}</span></div>` : "");
    }
    const sub = (v, n) => [vs(v, " vs last year"), missing(n)].filter(Boolean).join(" · ") || state || "&nbsp;", Y = t => t.n ? t : null;
    const past = (f, t) => Y(t) ? f(t) : dash;
    const rows = [seen && ["Transactions", T, a.counted ? a.tvs : null], ["Money orders sold", M, mo], lotteryOn() && ["Lottery", lotteryOf, a.lwas > 0 && !a.nol ? a.lnow / a.lwas - 1 : null]].filter(Boolean);
    const table = `<div class="htbl"><table class="hst cs-weeks hfix"><thead><tr><th class="l">${ahead ? "Week to come" : "Compared with past years"}</th><th>${day(mon)} to ${day(add(mon, 6))}</th><th>vs last year</th><th>Last year</th><th>2 years ago</th></tr></thead><tbody>${rows.map(([l, f, ch]) => `<tr><td class="l">${l}</td><td>${past(f, a)}</td><td>${vs(ch, "") || dash}</td><td>${past(f, b)}</td><td>${past(f, c)}</td></tr>`).join("")}</tbody></table></div>`;
    // day by day, beside the same weekday last year where last year's days are loaded
    const at = (m, k) => mine.reduce((s, x) => { const d = D[x][add(m, k)] || {}; return d.t > 0 ? { t: (s ? s.t : 0) + +d.t, e: (s ? s.e : 0) + (+d.e || 0) } : s; }, null), cell = v => v == null ? dash : about(v);
    const col = [[mon, "Transactions"], [ly, "Last year"], [ly2, "2 years ago"]];   // the same columns every week, so nothing moves
    const daily = col.some(([m]) => DAYS.some((n, k) => at(m, k) != null)) ? `<div class="htbl" style="margin-top:12px"><table class="hst cs-weeks hfix"><thead><tr><th class="l">Day</th>${col.map(x => `<th>${x[1]}</th>`).join("")}</tr></thead><tbody>${DAYS.map((n, k) => `<tr><td class="l">${n.slice(0, 3)} ${day(add(mon, k))}</td>${col.map(([m]) => `<td>${cell(at(m, k))}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : "";
    const older = (l, t, m, more) => tile("Transactions " + l, past(T, t), past(T, t) !== dash ? when(m) + more : "no count loaded");
    const tiles = [tile("Transactions", past(T, a), a.counted || state ? sub(a.counted ? a.tvs : null, a.n ? a.tgaps : 0) : "no count for this week"), older("last year", b, ly, soFar), older("2 years ago", c, ly2, ""), tile("Money orders sold", past(M, a), vs(mo, " vs last year") || state || "&nbsp;")].concat(lotteryOn() ? tile("Lottery", lotteryOf(a), lotteryVs(a, " vs last year") || state || "&nbsp;") : []);
    return `<div class="strip" style="margin-top:10px">${tiles.join("")}</div>
      <div class="sub" style="margin:0 0 10px">${when(mon)}${state ? ", " + state : ""}.${len && len < 7 ? " Compared with the same days last year." : ""} ${COVERS}${b.n && soFar ? ` Last year is loaded through ${day(to)}.` : ""}${b.n && b.nom ? " Last year's money orders aren't loaded in full." : ""}</div>${table}${daily}`;
  }
  // "Last week" only when it is: with older counts it's the newest full week loaded, and says where they stop
  const newest = (mon, to) => !root.LMSalesWhen || mon >= add(root.LMSalesWhen.thisWeek(), -7) ? `Last week, ${span(mon)}` : `Newest full week loaded, ${span(mon)}. Counts stop at ${day(to)}`;
  const MONTHNOTE = " About means part of a count is an estimate: hours missing in CStorePro, or a week that crosses two months. Counts before June 2026 come by the week, so that week is split by each day's sales (usually within 1%), in last year's numbers too. A day missing in either year is left out of both when they're compared.";
  async function html(kind, codes) {
    const steps = root.LMSalesWhen && !(root.LMGm && root.LMGm.on()) ? root.LMSalesWhen : null, at = steps && steps.week();   // a GM's page has no week buttons
    const I = await index(), to = through(await whole()); const month = to && steps ? steps.month() : null; if (!month && at && to && at !== lastWeek(to)) return weekHtml(kind, codes, I, at, to);
    const mine = codes.filter(c => (I.stores || {})[c]);
    if (!mine.length) {
      const t = addUp(await traffic(codes)); if (!t) return absent(I);
      return kind === "card" ? lines(avgBadge(t, codes)) + `<div class="foot"><span>An average week</span></div>` : `<div class="strip" style="margin-top:10px">${avgTile(t)}</div>${chart(t, null, codes)}`;
    }
    // the newest full week and the ones before it, or a picked month and the ones before it, in the same layout
    const when = root.LMSalesWhen, M = !!month, unit = M ? "month" : "week", mon = month || lastWeek(to);
    const days = m => Math.round((Date.parse(when.addMonths(m, 1)) - Date.parse(m)) / 864e5), len = M ? m => Math.max(0, Math.min(days(m), Math.round((Date.parse(to) - Date.parse(m)) / 864e5) + 1)) : () => 7;
    const past = M ? m => { const from = when.addMonths(m, -12); return { from, len: len(m) === days(m) ? days(from) : len(m) }; } : () => null;
    const name = M ? m => when.monthName(m) + (len(m) < days(m) ? `, through ${day(to)}` : "") : span, title = M ? name(mon) : newest(mon, to);
    const years = L => M ? L.flatMap(m => [m, when.addMonths(m, -12)]).flatMap(m => [add(m, -6), add(m, 37)]).map(d => d.slice(0, 4)) : yearsFor(L);   // a month's first and last week reach into its neighbors
    const read = async L => { const D = await load(mine, years(L)), W = await weekCounts(mine), X = M ? byDay(D, W) : D; return { D, tot: m => together(X, mine, m, len(m), M ? null : W, past(m)) }; };
    const hint = t => M && t.e ? "\nAn estimate: a week that crosses two months, or hours missing in CStorePro, had to be worked out." : guess(t);
    if (kind === "card") {
      const { D, tot } = await read([mon]), t = tot(mon), avg = addUp(await traffic(codes, D)); if (!t.n && !avg) return NONE;
      const some = n => n < codes.length ? `\nCompared with last year at ${n} of ${codes.length} stores, the ones with ${M ? "enough days" : "both weeks complete"}.` : "", vsTip = l => `${l} vs the same ${unit} last year.`;
      const P = M ? { unit, len: len(mon), ly: past(mon).from, lyLen: past(mon).len } : undefined, blank = w => why(w, t, codes, D, I, mon, P);
      const wk = `<div class="foot"><span>${title}</span></div>`;
      const mo = t.n && !t.nom;
      return wk + lines(t.counted ? countBadge(t.t, `${name(mon)}.\n${COVERS}${hint(t)}`, "transactions", about(t)) : avg && !M ? (codes.length === 1 && t.t ? partBadge(t, avg) : avgBadge(avg, codes)) : "",
        t.counted && t.tvs != null ? lyBadge(t.tvs, vsTip("Transactions") + some(t.tcompared), "transactions vs ly") : blank("t"),
        mo ? countBadge(t.mc, `${name(mon)}.\nHow many money orders were sold.${unentered(t)}`, "orders") : "", mo ? ordersBadge(t, vsTip("Money orders") + some(t.mcompared)) || blank("m") : "",
        lotteryBadge(t, name(mon)), lotteryLy(t, vsTip("Lottery") + some(t.lcompared)) || blank("l")) + missingLine(t.n && t.t ? t.tgaps : 0, "transactions");
    }
    const mons = Array.from({ length: M ? MONTHS : WEEKS }, (_, k) => M ? when.addMonths(mon, -k) : add(mon, -7 * k)), { D, tot } = await read(mons), T = mons.map(m => Object.assign({ mon: m }, tot(m))), a = T[0], avg = addUp(await traffic(codes, D));
    // the average week covers the same dates as the average day, which can reach back past the weeks in the table
    const back = avg ? Array.from({ length: +avg.to.slice(0, 4) - +avg.from.slice(0, 4) + 1 }, (_, k) => String(+avg.from.slice(0, 4) + k)) : [];
    const wk = avg ? weekly(await load(mine, back), mine, avg.from, avg.to) : null;
    const lot = lotteryOn(), change = (v, n, none) => [vs(v, " vs last year") || none, missing(n)].filter(Boolean).join(" · ") || "&nbsp;";
    return `<div class="strip" style="margin-top:10px">${a.counted ? tile("Transactions", about(a), change(a.tvs, a.tgaps, "no count from last year yet")) : M ? tile("Transactions", "–", a.t ? missing(a.tgaps) : "no counts") : avg ? avgTile(avg) : ""}${tile("Money orders sold", a.n ? orders(a) : "–", a.nom ? `not loaded for this ${unit}` : ordersVs(a, " vs last year") || "&nbsp;")}${lot ? tile("Lottery", lotteryOf(a), a.nol ? `not loaded for this ${unit}` : lotteryVs(a, " vs last year") || "&nbsp;") : ""}</div>
      <div class="sub" style="margin:0 0 10px">${title}.${a.counted ? "" : a.t ? ` That ${unit} is ${missing(a.tgaps)}, so its total isn't shown.` : ` No transaction counts for that ${unit}.`}${M ? MONTHNOTE : ""}</div>${avg ? chart(avg, wk, codes) : ""}
      ${when && lot ? `<div style="margin:0 0 8px">${when.units(to, lastWeek(to))}</div>` : ""}<div class="htbl"><table class="hst cs-weeks hfix"><thead><tr><th class="l">${M ? "Month" : "Week"}</th><th>Transactions</th><th>vs last year</th><th>Money orders sold</th><th>vs last year</th>${lot ? "<th>Lottery</th><th>vs last year</th>" : ""}</tr></thead><tbody>${T.filter(t => t.n).map(t => `<tr><td class="l">${name(t.mon)}${t.tgaps ? `<div class="sub">${t.t ? missing(t.tgaps) : "no counts"}</div>` : ""}</td><td>${t.counted ? about(t) : "–"}</td><td>${(t.counted && vs(t.tvs, "")) || "–"}</td><td>${orders(t)}</td><td>${ordersVs(t, "") || "–"}</td>${lot ? `<td>${lotteryOf(t)}</td><td>${lotteryVs(t, "") || "–"}</td>` : ""}</tr>`).join("")}</tbody></table></div>`;
  }
  // A card or page leaves a slot; org.js calls fill once it's on screen, so BK's cards never wait for C-store traffic
  const slot = (kind, codes) => `<div data-cssales="${kind}" data-codes="${esc(codes.join(","))}"><div class="foot"><span>Loading traffic…</span></div></div>`;
  function fill(el) {
    el.querySelectorAll("[data-cssales]").forEach(s => html(s.dataset.cssales, s.dataset.codes.split(",").filter(Boolean)).then(h => { s.innerHTML = h; if (root.LMSort) root.LMSort.dress(s.closest("[data-sortable]") || s.closest(".org")); })
      .catch(e => { console.warn("C-store sales", e); s.innerHTML = `<div class="foot"><span>Couldn't load traffic. Reload to try again.</span></div>`; }));
  }
  if (root.addEventListener) root.addEventListener("leadmi-cs-sales", () => { idx = null; mem = {}; fill(document); });
  if (root.document) root.document.addEventListener("click", e => { const b = e.target.closest && e.target.closest("[data-cschart]"); if (b) pick(b.dataset.cschart); });
  root.LMCSales = { load, index, whole, through, firstCount, readDoc: readYear, traffic, typical, slot, fill, week, weekly, weekHtml, chart, together, byDay, weekTotals, ordersVs, lastWeek, lastYear };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMCSales;
})(typeof window !== "undefined" ? window : globalThis);
