/* LeadMi: which week the Sales tab is showing, and the controls that step it back and forward.
   One pick for the whole tab: it stays as you open a Director, a District Manager or a store, and covers Burger Kings and C-stores alike.
   Weeks run Sunday to Saturday; `mon` is the week's first day, a Sunday.
   No pick means the latest: this week for Burger Kings (home.js), the last full week for C-stores (cstore-sales.js).
   C-stores can also show a whole calendar month (`month`, its first day); Burger Kings always go by the week.
   Last year is always 364 days back, so Sundays line up with Sundays. A month's last year is the same month. Forward stops a year ahead: past that, last year hasn't happened yet either. */
(function (root) {
  "use strict";
  const AHEAD = 52;   // weeks
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const add = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const weekOf = iso => add(iso, -new Date(iso + "T12:00:00Z").getUTCDay());   // the Sunday it starts on. Payroll, overtime and labor weeks start on Monday and don't use this
  const today = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  const fmt = (iso, o) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", Object.assign({ timeZone: "UTC" }, o));
  const MD = { month: "short", day: "numeric" };
  // "Dec 14 – 20, 2026", "Nov 30 – Dec 6, 2026", "Dec 28, 2026 – Jan 3, 2027"
  function span(mon) {
    const end = add(mon, 6), y = mon.slice(0, 4), y2 = end.slice(0, 4);
    return `${fmt(mon, MD)}${y === y2 ? "" : ", " + y} – ${mon.slice(0, 7) === end.slice(0, 7) ? +end.slice(8) : fmt(end, MD)}, ${y2}`;
  }
  const weeksFrom = (now, mon) => Math.round((Date.parse(mon) - Date.parse(now)) / 6048e5);
  function away(n) {
    if (!n) return "This week"; if (n === -1) return "Last week"; if (n === 1) return "Next week";
    const k = Math.abs(n), way = n < 0 ? "ago" : "ahead"; return k % 52 ? `${k} weeks ${way}` : `${k / 52} year${k === 52 ? "" : "s"} ${way}`;
  }
  // where each button goes, or "" when there's nothing there. mon: the week on screen; first: the oldest day of sales loaded; now: this week's first day
  function steps(mon, first, now) {
    const to = n => { const m = add(mon, n * 7); return (n < 0 ? first && add(m, 6) >= first : weeksFrom(now, m) <= AHEAD) ? m : ""; };
    const end = add(now, AHEAD * 7), nextYear = to(52) || end;   // within a year of the end, the year button goes to the end
    return { backYear: to(-52), back: to(-1), next: to(1), nextYear: nextYear > mon ? nextYear : "" };
  }
  /* One store's week beside the same week a year and two years before. at(iso) -> that day's sales, 0 for none.
     The change counts only days with sales in both years. Holidays fall on different weekdays each year, so they're left out of it on both sides. */
  function week(at, mon, holiday) {
    const w = { v: 0, l: 0, l2: 0, cmp: 0, cmpL: 0, days: [] };
    for (let k = 0; k < 7; k++) {
      const iso = add(mon, k), ly = add(iso, -364), v = at(iso), l = at(ly), l2 = at(add(iso, -728)), ok = v > 0 && l > 0 && !holiday(iso) && !holiday(ly);
      w.days.push({ iso, v, l, l2, cmp: ok ? v : 0, cmpL: ok ? l : 0 });
      w.v += v; w.l += l; w.l2 += l2; if (ok) { w.cmp += v; w.cmpL += l; }
    }
    return w;
  }
  function sum(L) {
    const t = { v: 0, l: 0, l2: 0, cmp: 0, cmpL: 0, n: L.length, compared: 0, nl: 0, nl2: 0, days: [] };   // nl, nl2: stores with sales last year and two years ago
    L.forEach(w => { ["v", "l", "l2", "cmp", "cmpL"].forEach(j => t[j] += w[j]); if (w.cmpL) t.compared++; if (w.l) t.nl++; if (w.l2) t.nl2++;
      w.days.forEach((d, k) => { const o = t.days[k] || (t.days[k] = { iso: d.iso, v: 0, l: 0, l2: 0, cmp: 0, cmpL: 0 }); ["v", "l", "l2", "cmp", "cmpL"].forEach(j => o[j] += d[j]); }); });
    return t;
  }
  const change = w => w.cmpL > 0 ? w.cmp / w.cmpL - 1 : null;

  /* ---------- the pick and its controls ---------- */
  let picked = null, month = null, focus = "";   // focus: the button just pressed, so the keyboard stays on it after the redraw
  const thisWeek = () => weekOf(today());
  function css() {
    if (document.getElementById("whenCss")) return;
    const s = document.createElement("style"); s.id = "whenCss"; s.textContent = `
      .when { display: flex; align-items: center; gap: 4px; min-width: 0; }
      .when button { height: 32px; min-width: 32px; padding: 0 9px; border: 1px solid var(--line-2); border-radius: 8px; background: var(--surface); color: var(--navy); font: inherit; font-size: .78rem; font-weight: 700; white-space: nowrap; cursor: pointer; }
      .when button:hover:not(:disabled) { background: var(--tint); border-color: var(--navy); } .when button:disabled { opacity: .35; cursor: default; }
      .when button:focus-visible { outline: 2px solid var(--navy); outline-offset: -2px; }
      .when .wl { width: 196px; text-align: center; line-height: 1.2; white-space: nowrap; } .when .wl b { display: block; font-size: .84rem; color: var(--ink); font-variant-numeric: tabular-nums; } .when .wl > span { font-size: .7rem; color: var(--muted); }
      [data-whenrow]:empty { display: none; } [data-whenrow] { margin: 10px 0; }
      .when .now { margin-left: 6px; border-color: var(--navy); }
      .when .ws { display: none; }
      @media (max-width: 620px) { .when .ws { display: inline; } .when { width: 100%; } .when .wd { display: none; } .when .wl { flex: 1 1 0; width: auto; min-width: 0; } .when .wl b { font-size: .76rem; } .when button { min-width: 34px; padding: 0 6px; } .when .now { margin-left: 0; } }`;
    document.head.appendChild(s);
  }
  // mon: the week on screen; first: the oldest day of sales these stores have; latest: what "no pick" shows here; what: "traffic" for C-stores
  // "Back to this week" keeps its place when it's hidden, so the arrows never move under a thumb
  function bar(mon, first, latest, what) {
    css();
    const now = thisWeek(), S = steps(mon, first, now);
    const b = (k, to, html, label, none) => `<button type="button" data-step="${k}" data-when="${to}"${to ? "" : " disabled"} aria-label="${label}" title="${to ? `${label}: ${esc(span(to))}` : none}">${html}</button>`;
    const old = `No older ${what || "sales"} loaded`, far = "Goes up to one year ahead";
    return `<div class="when" role="group" aria-label="Week shown">${b("backYear", S.backYear, `«<span class="wd"> Year</span>`, "Back one year", old)}${b("back", S.back, `‹<span class="wd"> Week</span>`, "Back one week", old)}
      <div class="wl" aria-live="polite"><b><span class="wd">${esc(span(mon))}</span><span class="ws">${esc(span(mon).replace(/, \d{4} –/, " –"))}</span></b><span>${away(weeksFrom(now, mon))}</span></div>
      ${b("next", S.next, `<span class="wd">Week </span>›`, "Forward one week", far)}${b("nextYear", S.nextYear, `<span class="wd">Year </span>»`, "Forward one year", far)}<button type="button" class="now" data-step="now" data-when=""${mon === latest ? ` disabled style="visibility:hidden"` : ""}>${latest === now ? `<span class="wd">Back to this week</span><span class="ws">Now</span>` : `<span class="wd">Back to latest</span><span class="ws">Latest</span>`}</button></div>`;
  }
  /* ---------- C-stores: a week or a whole month ---------- */
  const monthOf = iso => iso.slice(0, 8) + "01", addMonths = (m, n) => { const k = +m.slice(0, 4) * 12 + +m.slice(5, 7) - 1 + n; return `${Math.floor(k / 12)}-${String(k % 12 + 1).padStart(2, "0")}-01`; };
  const monthName = m => fmt(m, { month: "long", year: "numeric" });
  // The switch, shown by the buttons and again on the table of weeks or months. to: the last day with counts; latest: the last full week.
  // Each side opens on what's on screen now: a week's month, and a month's last full week.
  function units(to, latest) {
    const w = picked || latest, cap = monthOf(to), end = add(w, 6), m = month || (end > to ? cap : monthOf(end));
    const wk = m === monthOf(end) ? w : m === cap ? latest : add(weekOf(addMonths(m, 1)), -7);
    const b = (u, when, l) => `<button type="button" data-step="${u}" data-unit="${u}" data-when="${when}" class="${(u === "month") === !!month ? "on" : ""}" aria-pressed="${(u === "month") === !!month}">${l}</button>`;
    return `<div class="seg" role="group" aria-label="Show weeks or months">${b("week", wk === latest ? "" : wk, "Week")}${b("month", m, "Month")}</div>`;
  }
  // the controls for C-stores. Months stop at the newest one with counts
  function traffic(first, latest, to) {
    const wrap = h => `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px">${units(to, latest)}${h}</div>`; if (!month) return wrap(bar(picked || latest, first, latest, "traffic"));
    css(); const cap = monthOf(to), back = n => { const m = addMonths(month, -n); return m >= monthOf(first) ? m : ""; }, on = n => { const m = addMonths(month, n); return month >= cap ? "" : m > cap ? cap : m; };
    const b = (k, when, html, label) => `<button type="button" data-step="${k}" data-unit="month" data-when="${when}"${when ? "" : " disabled"} aria-label="${label}" title="${when ? `${label}: ${monthName(when)}` : k.startsWith("back") ? "No older traffic loaded" : "No newer traffic loaded"}">${html}</button>`;
    const n = Math.round((Date.parse(monthOf(today())) - Date.parse(month)) / 2629746e3), away = !n ? "This month" : n === 1 ? "Last month" : n % 12 ? `${n} months ago` : `${n / 12} year${n === 12 ? "" : "s"} ago`;
    return wrap(`<div class="when" role="group" aria-label="Month shown">${b("backYear", back(12), `«<span class="wd"> Year</span>`, "Back one year")}${b("back", back(1), `‹<span class="wd"> Month</span>`, "Back one month")}
      <div class="wl" aria-live="polite"><b>${monthName(month)}</b><span>${away}</span></div>
      ${b("next", on(1), `<span class="wd">Month </span>›`, "Forward one month")}${b("nextYear", on(12), `<span class="wd">Year </span>»`, "Forward one year")}<button type="button" class="now" data-step="now" data-unit="month" data-when="${cap}"${month === cap ? ` disabled style="visibility:hidden"` : ""}><span class="wd">Back to latest</span><span class="ws">Latest</span></button></div>`);
  }
  // puts the controls on the Sales tab and gives the keyboard back to the button that was pressed
  function show(view, html) {   // an opened store has its own spot, since opening one scrolls past the tools row
    const spot = view.querySelector("[data-whenrow]"), tools = view.querySelector("#homeTools"), el = spot || tools; if (!el) return;
    if (spot && tools) tools.innerHTML = ""; el.innerHTML = html; if (!focus) return;
    const b = el.querySelector(`[data-step="${focus}"]:not(:disabled)`) || el.querySelector("button:not(:disabled)"); focus = ""; if (b) b.focus({ preventScroll: true });
  }
  // before el is redrawn: remember which button has the keyboard
  const hold = el => { const a = document.activeElement; if (a && a.dataset && a.dataset.step && el.contains(a)) focus = a.dataset.step; };
  // a click anywhere on the Sales tab; true when it was one of these buttons
  function click(e) {
    const b = e.target.closest && e.target.closest("[data-when]"); if (!b || b.disabled) return false;
    if (b.dataset.unit === "month") month = b.dataset.when; else { picked = b.dataset.when || null; month = null; }
    focus = b.dataset.step; return true;
  }
  root.LMSalesWhen = { week: () => picked, month: () => month, set: (m, mo) => { picked = m || null; month = mo || null; }, thisWeek, weekOf, add, span, away, steps, compare: week, sum, change, bar, units, traffic, monthOf, addMonths, monthName, show, hold, click };
  if (typeof module !== "undefined" && module.exports) module.exports = root.LMSalesWhen;
})(typeof window !== "undefined" ? window : globalThis);
