/* LeadMi: C-store sales on the Sales tab.
   Saved by the sales import (sales.js, csDailyDocs) as sales_daily/{code}_{YYYY}, one record per C-store per year.
   Traffic (transactions) comes first, because C-store labor goes by it; without counts, only the dollars show.
   Inside sales, lottery and money orders are shown side by side and never added together: which of them count toward labor isn't decided.
   A day with no inside sales, or one nobody entered, is a gap, not a slow day. A catch-up day holds the
   missed days before it, so a week with both is whole. A week still missing a day, or holding last week's, isn't compared with last year.
   Each browser keeps the years it has read and reads one again only after an import that changed that year (sales_index.cstore.yearAt). */
(function (root) {
  "use strict";
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const add = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const day = iso => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const nf = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }), usd = v => "$" + nf.format(v);
  const WEEKS = 8, KEYS = ["t", "i", "lo", "li", "mc", "ma", "mf"];

  /* ---------- working it out (also used by the tests) ---------- */
  // the last full week, Monday to Sunday, in history that ends on `to`: its Monday
  const lastWeek = to => { const dow = new Date(to + "T12:00:00Z").getUTCDay(); return add(to, -dow - 6); };
  const lastYear = mon => add(mon, -364);   // the same week last year, Monday against Monday
  // one store's week. days: { "2026-12-14": {t, i, lo, li, mc, ma, mf, s} }
  // nol, nom: days with sales but no lottery or money order report loaded.
  // tgaps counts days without a transaction count. It's separate from the dollar gaps: a day can have one without the other.
  function week(days, mon) {
    const w = { t: 0, tgaps: 0, nol: 0, nom: 0, i: 0, lo: 0, li: 0, mc: 0, ma: 0, mf: 0, gaps: 0, late: 0 };
    const at = k => (days || {})[add(mon, k)], missed = x => !!x && (x.s === "z" || x.s === "n");
    for (let k = 0; k < 7; k++) {
      const x = at(k);
      if (!x || x.i == null || missed(x)) w.gaps++;
      else if (x.s === "c") { let b = k - 1; while (missed(at(b))) b--; if (b < -1 || k === 0) w.late++; else w.gaps -= k - 1 - b; }   // the missed days' money is in this week after all, unless some were last week's
      if (!x || !x.t) w.tgaps++;
      if (x && x.i != null) { if (x.lo == null) w.nol++; if (x.ma == null) w.nom++; }
      if (x) KEYS.forEach(j => w[j] += +x[j] || 0);
    }
    return w;
  }
  // several stores' week together, and the change from last year over the stores with both weeks complete
  function together(byCode, codes, mon) {
    const t = { t: 0, tgaps: 0, nol: 0, nom: 0, i: 0, lo: 0, li: 0, mc: 0, ma: 0, mf: 0, gaps: 0, n: 0, now: 0, was: 0, compared: 0, tnow: 0, twas: 0, tcompared: 0 };
    codes.forEach(c => {
      const w = week(byCode[c], mon); if (w.gaps === 7 && w.tgaps === 7) return;
      const y = week(byCode[c], lastYear(mon)); t.n++; t.gaps += w.gaps; t.tgaps += w.tgaps; t.nol += w.nol; t.nom += w.nom; KEYS.forEach(j => t[j] += w[j]);
      if (!w.gaps && !w.late && !y.gaps && !y.late) { t.now += w.i; t.was += y.i; t.compared++; }
      if (!w.tgaps && !y.tgaps) { t.tnow += w.t; t.twas += y.t; t.tcompared++; }
    });
    t.vs = t.was > 0 ? t.now / t.was - 1 : null; t.tvs = t.twas > 0 ? t.tnow / t.twas - 1 : null;
    // A few missing days show as missing. With more than a tenth of the days gone the total would only look like a drop, so it isn't shown.
    t.counted = t.t > 0 && t.tgaps <= 0.1 * 7 * t.n;
    return t;
  }

  // Traffic totals for a whole period -> what an average day looks like. first: the store's first day in the daily sales, when it opened partway through.
  // The newest period wins; of periods ending the same day, the longest. They can overlap, so they're never added together.
  function typical(doc, first) {
    const p = Object.values((doc && doc.traffic) || {}).sort((a, b) => a.to < b.to ? 1 : a.to > b.to ? -1 : a.from < b.from ? -1 : 1)[0]; if (!p) return null;
    const from = first && first > p.from && first <= p.to ? first : p.from, days = Math.round((Date.parse(p.to) - Date.parse(from)) / 864e5) + 1, h = p.h.map(v => v / days);
    return { from, to: p.to, days, h, day: h.reduce((a, b) => a + b, 0) };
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

  // { code: typical day } for the C-stores with traffic loaded. D: their daily sales, if loaded, for the day a store opened
  async function traffic(codes, D) {
    const W = await whole(), X = W.cstoreTraffic || {}, I = W.cstore || {}, out = {};
    await Promise.all(codes.filter(c => (X.stores || {})[c]).map(async c => {
      const id = c + "_traffic", k = id + "|" + X.at, d = await (mem[k] || (mem[k] = readYear(id, X.at).catch(e => { delete mem[k]; throw e; })));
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
  // a week with only some of its lottery or money orders loaded shows none of it, since a part would look like a drop
  const lotto = t => t.nol ? "–" : usd(t.lo + t.li), money = t => t.nom ? "–" : usd(t.ma);
  const extras = t => [!t.nol && `Lottery <b>${lotto(t)}</b>`, !t.nom && `Money orders <b>${money(t)}</b>`].filter(Boolean);
  const missing = n => n ? `${n} ${n === 1 ? "day" : "days"} missing` : "";
  // On a card: lottery on the left, money orders on the right, then any missing days on a line of their own. Nothing breaks mid-phrase; what doesn't fit moves down whole.
  const extrasLine = t => { const L = extras(t); return L.length ? `<div class="foot" style="flex-wrap:wrap;row-gap:1px">${L.map(x => `<span>${x}</span>`).join("")}</div>` : ""; };
  const missingLine = (n, what) => n ? `<div class="foot"><span>${n} ${n === 1 ? "day" : "days"} of ${what} missing</span></div>` : "";
  const span = mon => `${day(mon)} to ${day(add(mon, 6))}`;
  const yearsFor = mons => mons.flatMap(m => [m, add(m, 6), lastYear(m), add(lastYear(m), 6)]).map(d => d.slice(0, 4));
  const NONE = `<div class="foot"><span>No sales loaded yet</span></div>`;
  const tile = (l, v, s) => `<div class="stat"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${s}</div></div>`;
  const avgTile = t => tile("Transactions a day", nf.format(t.day), `average, ${day(t.from)} to ${day(t.to)}`);
  const avgLine = (t, codes) => `<div class="foot"><span class="tmtip" tabindex="0" data-tip="${esc(`An average day, ${day(t.from)} to ${day(t.to)}, not last week's count.\n${COVERS}${t.n < codes.length ? `\nFrom ${t.n} of ${codes.length} stores.` : ""}`)}">Transactions a day <b>${nf.format(t.day)}</b></span><span>average</span></div>`;
  const COVERS = "Counts sales with something other than gas in them. Pay-at-the-pump and gas-only customers aren't counted.";
  const hour = h => (h % 12 || 12) + (h < 12 ? "am" : "pm");
  // an average day, hour by hour: one bar per hour, the busiest one named above
  function hours(t) {
    const top = Math.max(...t.h, 0.1), peak = t.h.indexOf(Math.max(...t.h)), n = v => v < 10 ? String(Math.round(v * 10) / 10) : nf.format(v);
    return `<div style="margin:0 0 16px"><div class="l" style="font-weight:700;margin-bottom:2px">Average transactions by hour</div>
      <div class="sub" style="margin-bottom:10px">Busiest at ${hour(peak)}, about ${n(t.h[peak])} an hour. Average day, ${day(t.from)} to ${day(t.to)}. ${COVERS}</div>
      <div style="display:flex;gap:2px;align-items:flex-end;height:120px;border-bottom:1px solid var(--line)">${t.h.map((v, h) => `<div tabindex="0" role="img" aria-label="${hour(h)}: ${n(v)} transactions" data-tip="${hour(h)} to ${hour((h + 1) % 24)}: about ${n(v)} transactions" style="flex:1;height:100%;display:flex;align-items:flex-end"><div style="width:100%;height:${(v / top * 100).toFixed(1)}%;background:var(--navy);opacity:${h === peak ? 1 : .55};border-radius:4px 4px 0 0"></div></div>`).join("")}</div>
      <div class="sub" aria-hidden="true" style="display:flex;margin-top:4px">${[0, 3, 6, 9, 12, 15, 18, 21].map(h => `<span style="flex:1">${hour(h)}</span>`).join("")}</div></div>`;
  }
  async function html(kind, codes) {
    const I = await index(), mine = codes.filter(c => (I.stores || {})[c]);
    if (!mine.length) {
      const t = addUp(await traffic(codes)); if (!t) return NONE;
      return kind === "card" ? avgLine(t, codes) : `<div class="strip" style="margin-top:10px">${avgTile(t)}</div>${hours(t)}`;
    }
    const mon = lastWeek(I.to);
    if (kind === "card") {
      const D = await load(mine, yearsFor([mon])), t = together(D, mine, mon), avg = addUp(await traffic(codes, D)); if (!t.n) return avg ? avgLine(avg, codes) : NONE;
      const some = n => n < codes.length ? `\nCompared with last year at ${n} of ${codes.length} stores, the ones with both weeks complete.` : "";
      const line = (label, tip, v, ch, n) => `<div class="foot" style="flex-wrap:wrap;row-gap:1px"><span class="tmtip" tabindex="0" data-tip="${esc(`${span(mon)}.\n${tip}`)}">${label} last week <b>${v}</b></span><span>${ch == null ? "" : `<span class="tmtip" tabindex="0" data-tip="${esc(`${label} vs the same week last year.` + some(n))}">${vs(ch, " vs LY")}</span>`}</span></div>`;
      if (t.counted) return line("Transactions", "How many sales were rung up.", nf.format(t.t), t.tvs, t.tcompared) + `<div class="foot"><span>Inside sales <b>${usd(t.i)}</b></span></div>` + extrasLine(t) + missingLine(t.tgaps, "transactions");
      return (avg ? avgLine(avg, codes) : "") + line("Inside sales", "TXBL + NonTXBL. Gas isn't counted.", usd(t.i), t.vs, t.compared) + extrasLine(t) + missingLine(t.gaps, "sales");
    }
    const mons = Array.from({ length: WEEKS }, (_, k) => add(mon, -7 * k)), D = await load(mine, yearsFor(mons)), T = mons.map(m => Object.assign({ mon: m }, together(D, mine, m))), a = T[0], avg = addUp(await traffic(codes, D));
    const seen = T.some(t => t.counted), change = (v, n) => [vs(v, " vs last year"), missing(n)].filter(Boolean).join(" · ") || "&nbsp;";   // seen: these weeks have transaction counts
    return `<div class="strip" style="margin-top:10px">${a.counted ? tile("Transactions", nf.format(a.t), change(a.tvs, a.tgaps)) : avg ? avgTile(avg) : ""}${tile("Inside sales", usd(a.i), change(a.vs, a.gaps))}${tile("Lottery", lotto(a), a.nol ? "not loaded for this week" : `online ${usd(a.lo)} · instant ${usd(a.li)}`)}${tile("Money orders", money(a), a.nom ? "not loaded for this week" : `${nf.format(a.mc)} sold · ${usd(a.mf)} in fees`)}</div>
      <div class="sub" style="margin:0 0 10px">${span(mon)}. Inside sales are TXBL + NonTXBL. Gas isn't counted.</div>${avg ? hours(avg) : ""}
      <div class="tbl-wrap"><table class="t cs-weeks"><thead><tr><th class="l">Week</th>${seen ? "<th>Transactions</th><th>vs last year</th>" : ""}<th>Inside sales</th><th>vs last year</th><th>Lottery</th><th>Money orders</th><th>Fees</th></tr></thead><tbody>${T.filter(t => t.n).map(t => `<tr><td class="l">${span(t.mon)}${t.gaps || (seen && t.tgaps) ? `<div class="sub">${seen ? [t.tgaps && "transactions: " + missing(t.tgaps), t.gaps && "sales: " + missing(t.gaps)].filter(Boolean).join(" · ") : missing(t.gaps)}</div>` : ""}</td>${seen ? `<td>${t.counted ? nf.format(t.t) : "–"}</td><td>${(t.counted && vs(t.tvs, "")) || "–"}</td>` : ""}<td>${usd(t.i)}</td><td>${vs(t.vs, "") || "–"}</td><td>${lotto(t)}</td><td>${money(t)}</td><td>${t.nom ? "–" : usd(t.mf)}</td></tr>`).join("")}</tbody></table></div>`;
  }
  // A card or page leaves a slot; org.js calls fill once it's on screen, so BK's cards never wait for C-store sales
  const slot = (kind, codes) => `<div data-cssales="${kind}" data-codes="${esc(codes.join(","))}"><div class="foot"><span>Loading sales…</span></div></div>`;
  function fill(el) {
    el.querySelectorAll("[data-cssales]").forEach(s => html(s.dataset.cssales, s.dataset.codes.split(",").filter(Boolean)).then(h => { s.innerHTML = h; })
      .catch(e => { console.warn("C-store sales", e); s.innerHTML = `<div class="foot"><span>Couldn't load sales. Reload to try again.</span></div>`; }));
  }
  if (root.addEventListener) root.addEventListener("leadmi-cs-sales", () => { idx = null; mem = {}; fill(document); });
  root.LMCSales = { load, index, whole, readDoc: readYear, traffic, typical, slot, fill, week, together, lastWeek, lastYear };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMCSales;
})(typeof window !== "undefined" ? window : globalThis);
