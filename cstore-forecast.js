/* LeadMi: the next 7 days at a C-store: transactions, the weather's part in them, and suggested hours. On an opened C-store's Sales tab.

   A day's transactions = the store's usual count for that weekday (its last 4, newest counting most: Forecast.recentAt in home.js) × the weather
     Weather   1 − 10% × the chance of rain − 0.5% for each °F the high is below normal (15° at most). Only today and the next 2 days: past
               that a forecast is too often wrong to help. The 4 past days have their own weather taken out first, so a wet week doesn't pull
               down a dry one. Without that step the forecast ran 2 to 3% low. Days 4 to 7 use the past days as they were, usual weather and all.
     Holidays  × how the store's sales moved on the same holiday last year. Dec 23, Dec 26 and Jan 2 move half as much as they did last year.
     Ice       only a warning. There have been a few ice storms in 3 years, so nobody can say by how much to cut; stores may close.
   Suggested hours use the saved C-store labor rule (cstore-labor.js) on the store's average day by hour, scaled to the day's transactions.

   Tested on days the forecast hadn't seen, with the forecasts NOAA really issued. Average daily miss without weather and with it, on the first 3 days:
   customer counts Oct 12 – Dec 21, 2026: 7.8% and 7.4%; inside sales Mar 2024 – Dec 2026: about 8.9% and 8.3%.

   Reads the daily records cstore-sales.js keeps, and NOAA's forecast through api/weather.js, which is asked for a date and nothing else.
   Without the weather it forecasts from the counts alone, and says so. */
(function (root) {
  "use strict";
  const API = "https://dpm-leadmi.vercel.app/api/weather", RAIN = 0.10, COLD = 0.005, COLD_MAX = 15, WX_DAYS = 3, STALE = 28, FAR = 45;
  const HALF = ["12-23", "12-26", "01-02"];   // days beside a holiday that move with it
  const F = () => root.Forecast || (typeof require === "function" ? require("./home.js") : null);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const add = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const gap = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
  const lab = (iso, o) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", Object.assign({ timeZone: "UTC" }, o));
  const nf = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }), signed = p => (p > 0 ? "+" : p < 0 ? "−" : "") + Math.abs(p) + "%";

  /* ---------- working it out (also used by the tests) ---------- */
  // w: [chance of rain %, °F above or below normal, ice] -> the share of customers that come anyway
  const effect = w => w ? 1 - RAIN * w[0] / 100 - COLD * Math.min(COLD_MAX, Math.max(0, -w[1])) : 1;
  // a day beside a holiday isn't a usual day, so it doesn't set the level
  const beside = iso => !!(F().holidayOf(add(iso, 1)) || F().holidayOf(add(iso, -1)));
  // {iso: number} -> the shape home.js reads. wx: {iso: w}, to take each day's weather out
  function series(vals, wx) {
    const S = new Map(); S.skip = new Set();
    Object.entries(vals).forEach(([iso, v]) => { if (v > 0) { S.set(iso, { t: v / effect((wx || {})[iso]) }); if (beside(iso)) S.skip.add(iso); } });
    return S;
  }
  const last = vals => Object.keys(vals).filter(d => vals[d] > 0).sort().pop() || "";
  // last year's holiday against the store's level then, from inside sales. null when it isn't known. A missed or catch-up day says nothing.
  function lift(days, iso) {
    const half = HALF.includes(iso.slice(5)), name = F().holidayOf(iso); if (!name && !half) return null;
    const ref = name ? F().holidayLastYear(iso) : (+iso.slice(0, 4) - 1) + iso.slice(4), x = days[ref]; if (!ref || !x || x.s || !(x.i > 0)) return null;
    const vals = {}; for (let k = 1; k <= 90; k++) { const d = add(ref, -k), y = days[d]; if (y && !y.s && y.i > 0) vals[d] = y.i; }
    const l = F().recentAt(series(vals), ref, add(ref, -1)); if (!l) return null;
    const v = Math.min(2.5, Math.max(0.2, x.i / l)); return { v: half && !name ? Math.sqrt(v) : v, name: name || "" };
  }
  /* days: the store's daily records {iso: {t, i, s}}; wx: {iso: w}; today: the first day to forecast.
     -> { asOf, days: [{iso, t, base, w, wf, lift, holiday}] }, or { asOf, why } when the counts can't carry a forecast */
  function forecast(days, wx, today) {
    const vals = {}; Object.entries(days || {}).forEach(([d, x]) => { if (x && x.t > 0 && d < today) vals[d] = +x.t; });
    const asOf = last(vals); if (!asOf) return { asOf, why: "none" };
    if (gap(asOf, today) > STALE) return { asOf, why: "old" };
    const dry = series(vals, wx), asIs = series(vals), out = [];
    for (let k = 0; k < 7; k++) {
      const iso = add(today, k), w = k < WX_DAYS ? (wx || {})[iso] || null : null, base = F().recentAt(w ? dry : asIs, iso, asOf), wf = effect(w), l = lift(days, iso);
      out.push({ iso, base, w, wf, lift: l, holiday: F().holidayOf(iso), t: base == null ? null : base * wf * (l ? l.v : 1) });
    }
    return out.some(d => d.t != null) ? { asOf, days: out } : { asOf, why: "few" };
  }
  // one day's hours by the labor rule. h: the store's average day by hour, s: {min, per}. A store keeps its usual open hours.
  function hours(h, t, s) { const day = h.reduce((a, v) => a + v, 0); if (!(day > 0) || t == null) return null; return h.reduce((a, v) => a + (v >= 1 ? s.min + v * t / day / s.per : 0), 0); }
  // {run: st} from api/weather.js -> {iso: w} at the airport nearest the store. The newest run that covers a day wins.
  function near(runs, ll) {
    const out = {}; if (!ll) return out;
    const mi = p => { const r = Math.PI / 180; return 69 * Math.hypot(p[0] - ll[0], (p[1] - ll[1]) * Math.cos(ll[0] * r)); };
    Object.keys(runs).sort().forEach(run => {
      const L = Object.values(runs[run] || {}).map(a => [mi(a.ll), a]).sort((a, b) => a[0] - b[0]); if (!L.length || L[0][0] > FAR) return;
      L[0][1].d.forEach((w, k) => { out[add(run, k + 1)] = w; });
    });
    return out;
  }

  /* ---------- reading it ---------- */
  const RUNS = {}, KEY = "leadmi_wx";
  let saved = null;
  const box = () => { if (!saved) { try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { saved = {}; } } return saved; };
  // one morning's NOAA run, or null. A posted run never changes, so this browser keeps it.
  function run(day) {
    if (box()[day]) return Promise.resolve(box()[day]);
    return RUNS[day] || (RUNS[day] = (async () => {
      const c = typeof AbortController !== "undefined" ? new AbortController() : null, t = c && setTimeout(() => c.abort(), 12000);
      try { const r = await fetch(`${API}?run=${day}`, c ? { signal: c.signal } : {}); if (!r.ok) return null; const st = (await r.json()).st || null; if (st) box()[day] = st; return st; }
      catch (e) { return null; } finally { clearTimeout(t); }
    })().then(v => { if (!v) setTimeout(() => { delete RUNS[day]; }, 3e5); return v; }));   // not posted yet, or no answer: ask again in 5 minutes
  }
  async function weather(asOf, today) {
    const want = [today]; for (let d = add(today, -1); d >= add(asOf, -36) && want.length < 70; d = add(d, -1)) want.push(d);
    const got = {}, q = want.slice(); await Promise.all(Array.from({ length: 6 }, async () => { while (q.length) { const d = q.shift(), st = await run(d); if (st) got[d] = st; } }));
    const old = add(today, -75); Object.keys(box()).forEach(d => { if (d < old) delete saved[d]; });
    try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (e) {}
    return got;
  }
  const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

  /* ---------- showing it ---------- */
  function words(w) {   // the weather worth a word on a tile
    if (!w) return ""; if (w[2]) return "Ice or snow"; const L = [];
    if (w[0] >= 30) L.push(`Rain ${w[0]}%`); if (w[1] <= -6) L.push(`${-w[1]}° colder`); return L.join(" · ");
  }
  function tip(d, s, hrs) {
    if (d.t == null) return "Too few counts on this weekday to say.";
    const L = [`Usual ${lab(d.iso, { weekday: "long" })}: about ${nf.format(d.base)}, from the last 4.`];
    if (d.lift) L.push(`${d.holiday || "Beside a holiday"}: ${signed(Math.round((d.lift.v - 1) * 100))}, ${d.holiday ? "as sales moved last year" : "half of last year's move"}.`);
    else if (d.holiday) L.push(`${d.holiday}: last year isn't known here, so this is a usual day.`);
    if (d.w) { const p = Math.round((d.wf - 1) * 100); L.push(`Weather: ${d.w[0]}% chance of rain, high ${d.w[1] ? `${Math.abs(d.w[1])}° ${d.w[1] < 0 ? "below" : "above"} normal` : "normal"}: ${p ? signed(p) : "no change"}.`); }
    if (d.w && d.w[2]) L.push("Ice or snow likely. Sales can fall far below this, and stores may close.");
    if (hrs != null) L.push(`Hours: ${s.min} every open hour, plus 1 for every ${s.per} transactions.`);
    return L.join("\n");
  }
  function css() {
    if (document.getElementById("csfCss")) return; const s = document.createElement("style"); s.id = "csfCss";
    s.textContent = `.csf{margin:10px 0 18px}.csf-t{font-weight:700;margin-bottom:2px}.csf-d{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px;margin:8px 0}@media(max-width:700px){.csf-d{grid-template-columns:repeat(4,minmax(0,1fr))}}
      .csf-c{border:1px solid var(--line);border-radius:8px;padding:7px 8px;font-size:.74rem;background:var(--surface);min-width:0}.csf-c.ice{border-color:var(--red,#c8102e)}.csf-c b{display:block;color:var(--navy)}.csf-n{font-size:1.05rem;font-weight:800;margin-top:2px;font-variant-numeric:tabular-nums}.csf-c .s{color:var(--muted)}.csf-c .w{font-weight:700;margin-top:3px}`;
    document.head.appendChild(s);
  }
  function view(R, h, s, note) {
    const wrap = x => `<div class="csf"><div class="csf-t">Next 7 days</div>${x}</div>`, sub = x => `<div class="sub">${x}</div>`;
    if (R.why) return R.why === "none" ? "" : wrap(sub(R.why === "old" ? `The newest transaction counts are from ${lab(R.asOf, { month: "short", day: "numeric" })}. Load newer ones in Sales → Import to see a forecast.` : "Not enough daily counts for a forecast yet."));
    const L = R.days.map(d => Object.assign({ hrs: h && s ? hours(h, d.t, s) : null }, d)), sum = k => L.reduce((a, d) => a + (d[k] || 0), 0), whole = L.every(d => d.t != null), old = gap(R.asOf, L[0].iso) - 1;
    const tile = (d, k) => { const w = words(d.w); return `<div class="csf-c${d.w && d.w[2] ? " ice" : ""}" tabindex="0" data-tip="${esc(tip(d, s, d.hrs))}"><b>${k ? lab(d.iso, { weekday: "short" }) + " " + +d.iso.slice(8) : "Today"}</b><div class="csf-n">${d.t == null ? "–" : nf.format(d.t)}</div><div class="s">${d.hrs == null ? "&nbsp;" : nf.format(d.hrs) + " hours"}</div>${d.holiday ? `<div class="w">${esc(d.holiday)}</div>` : ""}${w ? `<div class="w">${w}</div>` : ""}</div>`; };
    return wrap(sub(`${whole ? `About ${nf.format(sum("t"))} transactions${h && s ? ` and ${nf.format(sum("hrs"))} suggested hours` : ""}. ` : ""}A guide, not a schedule.`) + `<div class="csf-d">${L.map(tile).join("")}</div>`
      + sub(`Counts through ${lab(R.asOf, { month: "short", day: "numeric" })}${old > 7 ? ` (<b>${old} days old</b>, load newer ones for a better forecast)` : ""}. ${note || ""}`));
  }
  // first: called with the forecast from the counts alone, to show while the weather is on its way
  // gm: for a GM's page (gmview.js), transactions and weather only, without suggested hours
  async function html(code, first, gm) {
    const X = root.LMCSales, today = todayIso(), y = +today.slice(0, 4), r = root.LMCStore && LMCStore.find(code), days = (await X.load([code], [y - 2, y - 1, y, y + 1].map(String)))[code] || {};
    let R = forecast(days, {}, today); if (R.why) return gm ? `<div class="sub">No forecast right now. The newest counts are too old or too few.</div>` : view(R);
    const [tr, s] = await Promise.all([X.traffic([code]), root.LMCLabor && !gm ? LMCLabor.config() : null]), h = tr[code] && tr[code].h;
    if (r && r.ll) { first(view(R, h, s, "Adding the weather…")); R = forecast(days, near(await weather(R.asOf, today), r.ll), today); }
    return view(R, h, s, R.days.some(d => d.w) ? "Weather changes only the first 3 days. Forecast from NOAA." : "The weather didn't load, so it isn't counted.");
  }
  const slot = (code, gm) => `<div data-csforecast="${esc(code)}"${gm ? " data-gm" : ""}></div>`;
  function fill(el) {
    el.querySelectorAll("[data-csforecast]").forEach(s => { css(); html(s.dataset.csforecast, h => { s.innerHTML = h; }, "gm" in s.dataset).then(h => { s.innerHTML = h; }).catch(e => { console.warn("C-store forecast", e); s.innerHTML = `<div class="sub">Couldn't load the forecast. Reload to try again.</div>`; }); });
  }
  if (root.addEventListener) ["leadmi-cs-sales", "leadmi-cs-labor"].forEach(k => root.addEventListener(k, () => fill(document)));
  root.LMCForecast = { effect, forecast, hours, lift, near, view, slot, fill };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMCForecast;
})(typeof window !== "undefined" ? window : globalThis);
