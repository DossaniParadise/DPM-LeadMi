/* LeadMi: C-store sales on the Sales tab.
   Saved by the sales import (sales.js, csDailyDocs) as sales_daily/{code}_{YYYY}, one record per C-store per year.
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
  const WEEKS = 8, KEYS = ["i", "lo", "li", "mc", "ma", "mf"];

  /* ---------- working it out (also used by the tests) ---------- */
  // the last full week, Monday to Sunday, in history that ends on `to`: its Monday
  const lastWeek = to => { const dow = new Date(to + "T12:00:00Z").getUTCDay(); return add(to, -dow - 6); };
  const lastYear = mon => add(mon, -364);   // the same week last year, Monday against Monday
  // one store's week. days: { "2026-12-14": {i, lo, li, mc, ma, mf, s} }
  function week(days, mon) {
    const w = { i: 0, lo: 0, li: 0, mc: 0, ma: 0, mf: 0, gaps: 0, late: 0 };
    const at = k => (days || {})[add(mon, k)], missed = x => !!x && (x.s === "z" || x.s === "n");
    for (let k = 0; k < 7; k++) {
      const x = at(k);
      if (!x || missed(x)) w.gaps++;
      else if (x.s === "c") { let b = k - 1; while (missed(at(b))) b--; if (b < -1 || k === 0) w.late++; else w.gaps -= k - 1 - b; }   // the missed days' money is in this week after all, unless some were last week's
      if (x) KEYS.forEach(j => w[j] += +x[j] || 0);
    }
    return w;
  }
  // several stores' week together, and the change from last year over the stores with both weeks complete
  function together(byCode, codes, mon) {
    const t = { i: 0, lo: 0, li: 0, mc: 0, ma: 0, mf: 0, gaps: 0, n: 0, now: 0, was: 0, compared: 0 };
    codes.forEach(c => {
      const w = week(byCode[c], mon); if (w.gaps === 7) return;
      const y = week(byCode[c], lastYear(mon)); t.n++; t.gaps += w.gaps; KEYS.forEach(j => t[j] += w[j]);
      if (!w.gaps && !w.late && !y.gaps && !y.late) { t.now += w.i; t.was += y.i; t.compared++; }
    });
    t.vs = t.was > 0 ? t.now / t.was - 1 : null;
    return t;
  }

  /* ---------- reading it ---------- */
  let idx = null, asked = null, mem = {}, dbp = null;
  const idb = () => dbp || (dbp = new Promise(res => { try { const r = indexedDB.open("leadmi-cs-sales", 1); r.onupgradeneeded = () => r.result.createObjectStore("docs"); r.onsuccess = () => res(r.result); r.onerror = () => res(null); } catch (e) { res(null); } }));
  const kept = async id => { const d = await idb(); if (!d) return null; return new Promise(res => { try { const q = d.transaction("docs").objectStore("docs").get(id); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); } catch (e) { res(null); } }); };
  const keep = async (id, v) => { const d = await idb(); if (d) try { d.transaction("docs", "readwrite").objectStore("docs").put(v, id); } catch (e) {} };
  function index() {
    if (idx) return Promise.resolve(idx);
    const I = root.LeadMiSalesIndex; if (I) return Promise.resolve(idx = I.cstore || {});
    return asked || (asked = FS.getDoc(FS.doc(FS.db, "config", "sales_index")).then(s => idx = (s.exists() && s.data().cstore) || {}).finally(() => { asked = null; }));
  }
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

  /* ---------- showing it ---------- */
  const pct = v => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(Math.round(v * 100)) + "%";
  const vs = (t, words) => t.vs == null ? "" : `<b class="c-${root.LMTone ? root.LMTone.ly(t.vs) : ""}">${pct(t.vs)}</b>${words}`;
  const gaps = t => t.gaps ? `${t.gaps} ${t.gaps === 1 ? "day" : "days"} missing` : "";
  const span = mon => `${day(mon)} to ${day(add(mon, 6))}`;
  const yearsFor = mons => mons.flatMap(m => [m, add(m, 6), lastYear(m), add(lastYear(m), 6)]).map(d => d.slice(0, 4));
  const NONE = `<div class="foot"><span>No sales loaded yet</span></div>`;
  async function html(kind, codes) {
    const I = await index(), mine = codes.filter(c => (I.stores || {})[c]); if (!mine.length) return NONE;
    const mon = lastWeek(I.to);
    if (kind === "card") {
      const t = together(await load(mine, yearsFor([mon])), mine, mon); if (!t.n) return NONE;
      const some = t.compared < codes.length ? `\nCompared with last year at ${t.compared} of ${codes.length} stores, the ones with both weeks complete.` : "";
      return `<div class="foot"><span class="tmtip" tabindex="0" data-tip="${esc(`${span(mon)}.\nTXBL + NonTXBL. Gas isn't counted.`)}">Inside sales last week <b>${usd(t.i)}</b></span><span>${t.vs == null ? "" : `<span class="tmtip" tabindex="0" data-tip="${esc("Inside sales vs the same week last year." + some)}">${vs(t, " vs LY")}</span>`}</span></div>
        <div class="foot"><span>Lottery <b>${usd(t.lo + t.li)}</b> · Money orders <b>${usd(t.ma)}</b></span><span>${gaps(t)}</span></div>`;
    }
    const mons = Array.from({ length: WEEKS }, (_, k) => add(mon, -7 * k)), D = await load(mine, yearsFor(mons)), T = mons.map(m => Object.assign({ mon: m }, together(D, mine, m))), a = T[0];
    const tile = (l, v, s) => `<div class="stat"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${s}</div></div>`;
    return `<div class="strip" style="margin-top:10px">${tile("Inside sales", usd(a.i), [vs(a, " vs last year"), gaps(a)].filter(Boolean).join(" · ") || "&nbsp;")}${tile("Lottery", usd(a.lo + a.li), `online ${usd(a.lo)} · instant ${usd(a.li)}`)}${tile("Money orders", usd(a.ma), `${nf.format(a.mc)} sold · ${usd(a.mf)} in fees`)}</div>
      <div class="sub" style="margin:0 0 10px">${span(mon)}. Inside sales are TXBL + NonTXBL. Gas isn't counted.</div>
      <div class="tbl-wrap"><table class="t cs-weeks"><thead><tr><th class="l">Week</th><th>Inside sales</th><th>vs last year</th><th>Lottery</th><th>Money orders</th><th>Fees</th></tr></thead><tbody>${T.filter(t => t.n).map(t => `<tr><td class="l">${span(t.mon)}${t.gaps ? `<div class="sub">${gaps(t)}</div>` : ""}</td><td>${usd(t.i)}</td><td>${vs(t, "") || "–"}</td><td>${usd(t.lo + t.li)}</td><td>${usd(t.ma)}</td><td>${usd(t.mf)}</td></tr>`).join("")}</tbody></table></div>`;
  }
  // A card or page leaves a slot; org.js calls fill once it's on screen, so BK's cards never wait for C-store sales
  const slot = (kind, codes) => `<div data-cssales="${kind}" data-codes="${esc(codes.join(","))}"><div class="foot"><span>Loading sales…</span></div></div>`;
  function fill(el) {
    el.querySelectorAll("[data-cssales]").forEach(s => html(s.dataset.cssales, s.dataset.codes.split(",").filter(Boolean)).then(h => { s.innerHTML = h; })
      .catch(e => { console.warn("C-store sales", e); s.innerHTML = `<div class="foot"><span>Couldn't load sales. Reload to try again.</span></div>`; }));
  }
  if (root.addEventListener) root.addEventListener("leadmi-cs-sales", () => { idx = null; mem = {}; fill(document); });
  root.LMCSales = { load, index, slot, fill, week, together, lastWeek, lastYear };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMCSales;
})(typeof window !== "undefined" ? window : globalThis);
